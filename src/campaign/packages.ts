import { computeSovietCapZones } from './capZones';
import { natoPosition } from './intel';
import { selectSecondaryMissionTarget } from './missions';
import { liveCount, squadronCanFlyWingman } from './state';
import { theaterPackById } from './theaterPacks';
import type { CampaignState, GeneratedMission, TargetAssignment } from './types';

// The coordinated strike package and its times on target. Who flies which job is in the campaign's forces.json (`strikePackage`).

export type PackageRole = 'strike' | 'sead' | 'escort' | 'recon' | 'sweep';

export interface PackageRoleSlot {
  /** Aircraft spec ID from content/aircraft/<id>/aircraft.json. */
  aircraftId: string;
  aircraftLabel: string;
  loadoutId: string;
  loadoutLabel: string;
  callsignPrefix: string;
  cruiseKt: number;
  cruiseAltFt: number;
  /** Seconds relative to Strike TOT (negative = arrives BEFORE Strike flight). */
  totOffsetS: number;
  aircraftCount: 1 | 2;
}

export interface ScenarioPackageDoctrine {
  packName: string;
  factionName: string;
  description: string;
  roles: {
    strike: PackageRoleSlot;
    sead: PackageRoleSlot;
    escort: PackageRoleSlot;
    recon?: PackageRoleSlot;
  };
}

export interface PackageFlightPlan {
  id: string;
  role: PackageRole;
  callsign: string;
  aircraftId: string;
  aircraftLabel: string;
  loadoutId: string;
  loadoutLabel: string;
  aircraftCount: 1 | 2;
  cruiseKt: number;
  cruiseAltFt: number;
  /** Signed offset from Strike TOT in seconds (e.g. -75 for SEAD arriving 1m15s ahead). */
  totOffsetS: number;
  /** Scheduled mission-elapsed TOT in seconds. */
  totS: number;
  /** True for the player's own flight. */
  isPlayer: boolean;
  taskSummary: string;
  /** Primary target assigned to this flight. */
  primaryTarget: TargetAssignment;
  /** Secondary / opportunity target assigned to this flight. */
  secondaryTarget: TargetAssignment | null;
}

export interface PackageEditOverrides {
  /** Override whether AI SEAD (BANSHEE 1-2) joins the package. */
  includeSead?: boolean;
  /** Override whether AI High-Cover Escort (SWORD 1-2) joins the package. */
  includeEscort?: boolean;
  /** Signed seconds relative to Strike TOT for SEAD push (clamped -180..+30 s). */
  seadTotOffsetS?: number;
  /** Signed seconds relative to Strike TOT for Escort sweep (clamped -120..+60 s). */
  escortTotOffsetS?: number;
  /** Fly 2-ship element (true) or 1-ship solo (false), gated by squadron availability unless sandboxUnlimited. */
  includeWingman?: boolean;
  /** Bypass OOB/depot/peacetime caps inside Campaign Briefing Sandbox mode. */
  sandboxUnlimited?: boolean;
}

export interface StrikePackagePlan {
  packageNumber: number;
  packId: string;
  packName: string;
  factionName: string;
  /** Primary Strike TOT in mission-elapsed seconds. */
  strikeTotS: number;
  /** Outbound strike distance used to compute TOT (nautical miles). */
  outboundNm: number;
  /** True when the player begins in-flight at the planned IP rather than on Keflavik runway. */
  startAtIp: boolean;
  hostilitiesOpen: boolean;
  /** True when the player element includes AI Wingman #2. */
  includeWingman?: boolean;
  /** True when built with Unlimited Sandbox overrides active. */
  sandboxUnlimited?: boolean;
  targetName: string;
  targetX: number;
  targetY: number;
  ipX: number;
  ipY: number;
  flights: PackageFlightPlan[];
}

const NM_M = 1852;

/** Compute realistic Strike TOT (seconds from sortie start) for a given outbound distance and start mode. */
export function computeStrikeTotSeconds(outboundNm: number, cruiseKt: number, startAtIp: boolean): number {
  const safeKt = Math.max(300, cruiseKt);
  if (startAtIp) {
    // Starting in-flight at the IP (~15-30 NM out): give ~2m00s to 3m15s so AI SEAD pushes right ahead of your attack run!
    const ipNm = Math.max(14, Math.min(35, outboundNm));
    return Math.round(Math.max(115, Math.min(220, (ipNm / safeKt) * 3600 + 25)));
  }
  // From the home runway: takeoff/climb allowance (95 s) + outbound transit time at planned cruise speed.
  return Math.round(95 + (Math.max(20, outboundNm) / safeKt) * 3600);
}

export interface BuildStrikePackageOptions {
  /** Instead of the campaign's own. */
  doctrine?: ScenarioPackageDoctrine;
  /** Outbound route distance in nautical miles (from route planner or direct range). */
  outboundNm?: number;
  /** True when launching directly at the Planned IP. */
  startAtIp?: boolean;
  /** Player's chosen aircraft ID & display label (e.g. 'tsr2' / 'BAC TSR-2'). */
  playerAircraftId?: string;
  playerAircraftLabel?: string;
  playerLoadoutId?: string;
  playerLoadoutLabel?: string;
  /** Optional home airfield coordinates when `outboundNm` is omitted. */
  homePos?: { x: number; y: number };
  /** Optional interactive Falcon 4.0 briefing package edits (toggle flights, TOT offsets, wingman, sandbox). */
  overrides?: PackageEditOverrides;
}

type PackageCampaignContext = Pick<CampaignState, 'turn' | 'hostilitiesOpen'>
  & Partial<Pick<CampaignState, 'packId' | 'taskForces' | 'formations' | 'airfields' | 'fronts' | 'sovietAir' | 'natoAirSuperiorityPct' | 'natoAir' | 'squadron'>>;

type PackageMissionContext = Pick<
  GeneratedMission,
  'kind' | 'title' | 'targetName' | 'targetX' | 'targetY' | 'ipX' | 'ipY' | 'transitAltFt' | 'recommendedLoadout'
> & Partial<Pick<GeneratedMission, 'focusId' | 'primaryTarget' | 'secondaryTarget' | 'dmpiUid' | 'dmpiName' | 'with'>>;

function hasFullTheaterData(c: PackageCampaignContext): c is CampaignState {
  return Array.isArray(c.taskForces) && Array.isArray(c.formations) && Array.isArray(c.airfields) && Array.isArray(c.fronts);
}

function selectSeadTargets(
  c: PackageCampaignContext,
  m: PackageMissionContext,
): { primary: TargetAssignment; secondary: TargetAssignment | null } {
  const candidates: Array<{ distM: number; target: TargetAssignment }> = [];

  if (Array.isArray(c.formations)) {
    for (const fm of c.formations) {
      if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || liveCount(fm.units) === 0) continue;
      const at = hasFullTheaterData(c) ? natoPosition(c, fm) : fm;
      const d = Math.hypot(at.x - m.targetX, at.y - m.targetY);
      candidates.push({
        distM: d,
        target: {
          kind: 'SEAD',
          name: fm.name,
          x: at.x,
          y: at.y,
          focusId: fm.id,
          detail: 'BAe ALARM suppression of launchers and radars',
        },
      });
    }
  }

  if (Array.isArray(c.taskForces)) {
    for (const tf of c.taskForces) {
      const alive = liveCount(tf.ships);
      if (alive === 0) continue;
      if (tf.role === 'kug') {
        candidates.push({
          distM: Math.hypot(tf.x - m.targetX, tf.y - m.targetY),
          target: {
            kind: 'SEAD',
            name: `${tf.name} (SA-N-6 Screen)`,
            x: tf.x,
            y: tf.y,
            focusId: tf.id,
            detail: `Force S-300F/SA-N-6 naval fire-control radars into EMCON shutdown (${alive} ships)`,
          },
        });
      } else if (tf.role === 'carrier' && tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed)) {
        candidates.push({
          distM: Math.hypot(tf.x - m.targetX, tf.y - m.targetY) + 15_000,
          target: {
            kind: 'SEAD',
            name: `${tf.name} (SA-N-3 Umbrella)`,
            x: tf.x,
            y: tf.y,
            focusId: tf.id,
            detail: 'Suppress carrier screen SA-N-3 Goblet radars with lofted BAe ALARM',
          },
        });
      }
    }
  }

  candidates.sort((a, b) => a.distM - b.distM);

  const primary: TargetAssignment = (candidates[0] && candidates[0].distM <= 115_000)
    ? candidates[0].target
    : {
        kind: 'SEAD',
        name: `${m.targetName} SAM / Radar Belt`,
        x: m.targetX,
        y: m.targetY,
        focusId: m.focusId,
        detail: 'Primary BAe ALARM radar suppression corridor ahead of Strike TOT',
      };

  const nextCandidate = candidates.find((cand) => cand.target.focusId !== primary.focusId) ?? null;
  let secondary: TargetAssignment | null = nextCandidate ? nextCandidate.target : null;

  if (!secondary && Array.isArray(c.formations)) {
    const col = c.formations.find((fm) => fm.faction === 'soviet' && fm.kind === 'armour-column' && liveCount(fm.units) > 0);
    if (col) {
      secondary = {
        kind: 'SEAD',
        name: `${col.name} (SA-8 / ZSU-23-4 Escort)`,
        x: col.x,
        y: col.y,
        focusId: col.id,
        detail: 'Opportunistic BAe ALARM shot on mobile column SAM/AAA emitters',
      };
    }
  }
  if (!secondary) {
    secondary = {
      kind: 'SEAD',
      name: `${theaterPackById(c.packId).words.coverArea} Popup SAM / EWR Emitters`,
      x: m.targetX,
      y: m.targetY,
      detail: 'Residual ALARM loiter over ingress/egress radar corridor',
    };
  }

  return { primary, secondary };
}

function selectEscortTargets(
  c: PackageCampaignContext,
  m: PackageMissionContext,
): { primary: TargetAssignment; secondary: TargetAssignment | null } {
  const { words } = theaterPackById(c.packId);
  if (!c.hostilitiesOpen) {
    const kpug = c.taskForces?.find((tf) => tf.role === 'carrier' && liveCount(tf.ships) > 0);
    return {
      primary: {
        kind: 'CAP-SWEEP',
        name: `${words.fleet} Peacetime Shadowing Screen`,
        x: m.targetX,
        y: m.targetY,
        focusId: m.focusId,
        detail: 'Weapons Hold high-cover escort monitoring Tu-95RTs Bear-D & Yak-38M probes',
      },
      secondary: kpug ? {
        kind: 'CAP-SWEEP',
        name: `${kpug.name} Yak-38M Deck CAP`,
        x: kpug.x,
        y: kpug.y,
        focusId: kpug.id,
        detail: 'Monitor Kiev Forger launches & hold clear under peacetime ROE',
      } : {
        kind: 'CAP-SWEEP',
        name: `${words.bomberHome} Maritime Patrol Approaches (Tu-95RTs)`,
        x: m.targetX,
        y: m.targetY,
        detail: `Track inbound AV-MF shadowing aircraft ${words.offshore}`,
      },
    };
  }

  const capZones = hasFullTheaterData(c)
    ? computeSovietCapZones(c).map((z) => ({
        zone: z,
        distM: Math.hypot(z.x - m.targetX, z.y - m.targetY),
      })).sort((a, b) => a.distM - b.distM)
    : [];

  const primary: TargetAssignment = capZones[0]
    ? {
        kind: 'CAP-SWEEP',
        name: `${capZones[0].zone.label} (${capZones[0].zone.aircraftLabel})`,
        x: capZones[0].zone.x,
        y: capZones[0].zone.y,
        focusId: capZones[0].zone.id,
        detail: `Sweep ${capZones[0].zone.aircraftLabel} interceptors inside ${Math.round(capZones[0].zone.radiusM / 1852)} NM ring ahead of package`,
      }
    : {
        kind: 'CAP-SWEEP',
        name: `${m.targetName} Corridor CAP Sweep`,
        x: m.targetX,
        y: m.targetY,
        detail: 'High-cover fighter sweep clearing Soviet interceptors ahead of Strike flight',
      };

  let secondary: TargetAssignment | null = null;
  if (capZones[1]) {
    secondary = {
      kind: 'CAP-SWEEP',
      name: `${capZones[1].zone.label} (${capZones[1].zone.aircraftLabel})`,
      x: capZones[1].zone.x,
      y: capZones[1].zone.y,
      focusId: capZones[1].zone.id,
      detail: `Secondary barrier patrol vs. ${capZones[1].zone.aircraftLabel}`,
    };
  } else if (Array.isArray(c.airfields)) {
    const sovietAf = c.airfields.find((a) => a.owner === 'soviet' && a.operational);
    if (sovietAf) {
      secondary = {
        kind: 'INTERCEPT',
        name: `${sovietAf.id} VTA Airlift / Ferry Corridor`,
        x: sovietAf.x,
        y: sovietAf.y,
        focusId: sovietAf.id,
        detail: 'Bounce inbound Soviet Il-76MD / An-22 transports or ferrying fighters',
      };
    }
  }
  if (!secondary) {
    const backfires = c.sovietAir?.['tu-22m3']?.available ?? 0;
    secondary = {
      kind: 'INTERCEPT',
      name: backfires > 0 ? `${words.bomberHome} Tu-22M3 Backfire-C Approach (${backfires} live)` : 'Egress Corridor Rear-Guard Sweep',
      x: m.targetX,
      y: m.targetY,
      detail: backfires > 0
        ? `Intercept inbound ${words.bomberHome} Backfire maritime raiders & screen TSR-2 egress`
        : `Cover Strike & SEAD flights during post-target egress to ${words.homeName}`,
    };
  }

  return { primary, secondary };
}

/**
 * Generate a Falcon 4.0–style Coordinated Multi-Flight Strike Package & TOT Schedule for a campaign mission.
 * The campaign's `strikePackage` says which aircraft fly which job.
 */
export function buildStrikePackage(
  campaign: PackageCampaignContext,
  mission: PackageMissionContext,
  opts: BuildStrikePackageOptions = {},
): StrikePackagePlan {
  const pack = theaterPackById(campaign.packId);
  const doctrine = opts.doctrine ?? pack.forces.strikePackage;
  const startAtIp = Boolean(opts.startAtIp);
  const homeX = opts.homePos?.x ?? pack.forces.airfields[pack.homeBase]!.x;
  const homeY = opts.homePos?.y ?? pack.forces.airfields[pack.homeBase]!.y;

  const directNm = startAtIp
    ? Math.max(15, Math.hypot(mission.targetX - mission.ipX, mission.targetY - mission.ipY) / NM_M)
    : Math.max(25, Math.hypot(mission.targetX - homeX, mission.targetY - homeY) / NM_M);
  const outboundNm = Math.round(opts.outboundNm ?? directNm);

  const playerRole: PackageRole = mission.kind === 'SEAD'
    ? 'sead'
    : mission.kind === 'RECON'
      ? 'recon'
      : mission.kind === 'FIGHTER-SWEEP'
        ? 'sweep'
        : 'strike';
  const basePlayerSlot = playerRole === 'recon'
    ? (doctrine.roles.recon ?? doctrine.roles.strike)
    : playerRole === 'sweep'
      ? doctrine.roles.strike
      : doctrine.roles[playerRole];

  const strikeTotS = computeStrikeTotSeconds(outboundNm, basePlayerSlot.cruiseKt, startAtIp);
  const packageNumber = 100 + campaign.turn * 10 + (mission.kind === 'ANTI-SHIP' ? 1 : mission.kind === 'AIRFIELD-STRIKE' ? 2 : mission.kind === 'SEAD' ? 3 : 4);
  // Who comes along on a flight with a briefing of its own, unless the player has changed it.
  const ask = mission.with && { includeSead: mission.with.includes('sead'), includeEscort: mission.with.includes('escort'), includeWingman: mission.with.includes('wingman') };
  const ov = ask ? { ...ask, ...opts.overrides } : opts.overrides;
  const sandboxUnlimited = Boolean(ov?.sandboxUnlimited);

  const flights: PackageFlightPlan[] = [];

  // 1. Dedicated AI SEAD Element (RAF TSR-2 carrying BAe ALARM) on hot Strike/OCA/Interdiction sorties (or when added in Briefing).
  const defaultSead = campaign.hostilitiesOpen && mission.kind !== 'RECON' && mission.kind !== 'EVACUATION' && mission.kind !== 'SEAD' && mission.kind !== 'FIGHTER-SWEEP';
  const wantSead = ov?.includeSead !== undefined
    ? (mission.kind !== 'EVACUATION' && ov.includeSead && (campaign.hostilitiesOpen || sandboxUnlimited))
    : defaultSead;
  if (wantSead) {
    const sead = doctrine.roles.sead;
    const rawOffset = ov?.seadTotOffsetS !== undefined
      ? Math.max(-180, Math.min(30, Math.round(ov.seadTotOffsetS)))
      : (startAtIp ? Math.max(-55, sead.totOffsetS) : sead.totOffsetS);
    const seadTargets = selectSeadTargets(campaign, mission);
    flights.push({
      id: `pkg-${packageNumber}-sead`,
      role: 'sead',
      callsign: `${sead.callsignPrefix} 1-2`,
      aircraftId: sead.aircraftId,
      aircraftLabel: sead.aircraftLabel,
      loadoutId: sead.loadoutId,
      loadoutLabel: sead.loadoutLabel,
      aircraftCount: sead.aircraftCount,
      cruiseKt: sead.cruiseKt,
      cruiseAltFt: sead.cruiseAltFt,
      totOffsetS: rawOffset,
      totS: Math.max(25, strikeTotS + rawOffset),
      isPlayer: false,
      taskSummary: `Low-level BAe ALARM push ${rawOffset <= 0 ? `${Math.abs(rawOffset)}s ahead of` : `${rawOffset}s after`} TOT — forces Soviet SAM belt into EMCON shutdown`,
      primaryTarget: seadTargets.primary,
      secondaryTarget: seadTargets.secondary,
    });
  }

  // 2. High-Cover Fighter Escort / Sweep Element (RAF BAC Lightning F.6) — gated on live OOB unless Unlimited Sandbox.
  const escortLeft = sandboxUnlimited
    ? 2
    : (campaign.natoAir && doctrine.roles.escort.aircraftId === 'lightning-f6' ? campaign.natoAir['lightning-f6'].available : Infinity);
  const defaultEscort = mission.kind !== 'EVACUATION' && escortLeft > 0;
  const wantEscort = ov?.includeEscort !== undefined
    ? (mission.kind !== 'EVACUATION' && ov.includeEscort && escortLeft > 0)
    : defaultEscort;
  if (wantEscort) {
    const esc = doctrine.roles.escort;
    const rawOffset = ov?.escortTotOffsetS !== undefined
      ? Math.max(-120, Math.min(60, Math.round(ov.escortTotOffsetS)))
      : (startAtIp ? Math.max(-35, esc.totOffsetS) : esc.totOffsetS);
    const escortTargets = selectEscortTargets(campaign, mission);
    flights.push({
      id: `pkg-${packageNumber}-escort`,
      role: 'escort',
      callsign: `${esc.callsignPrefix} 1-2`,
      aircraftId: esc.aircraftId,
      aircraftLabel: esc.aircraftLabel,
      loadoutId: esc.loadoutId,
      loadoutLabel: esc.loadoutLabel,
      aircraftCount: escortLeft === 1 ? 1 : esc.aircraftCount,
      cruiseKt: esc.cruiseKt,
      cruiseAltFt: esc.cruiseAltFt,
      totOffsetS: rawOffset,
      totS: Math.max(15, strikeTotS + rawOffset),
      isPlayer: false,
      taskSummary: mission.kind === 'FIGHTER-SWEEP'
        ? 'Joins your sweep from high cover and engages the Soviet patrol'
        : campaign.hostilitiesOpen
        ? `High-cover sprint-and-slash CAP at ${esc.cruiseAltFt.toLocaleString('en-US')} ft sweeping Soviet interceptors ahead of package`
        : 'Peacetime Weapons Hold high-cover shadow escort monitoring Soviet Bear/Forger approaches',
      primaryTarget: escortTargets.primary,
      secondaryTarget: escortTargets.secondary,
    });
  }

  // 3. Player's Flight (Strike / SEAD / Recon Lead + optional Wingman #2)
  const canFlyWing = sandboxUnlimited || !campaign.squadron || squadronCanFlyWingman(campaign as CampaignState);
  const includeWingman = mission.kind !== 'EVACUATION'
    && basePlayerSlot.aircraftCount === 2
    && canFlyWing
    && (ov?.includeWingman ?? true);

  const playerPrimary: TargetAssignment = mission.primaryTarget ?? {
    kind: mission.kind,
    name: mission.targetName,
    x: mission.targetX,
    y: mission.targetY,
    focusId: mission.focusId,
    dmpiUid: mission.dmpiUid,
    dmpiName: mission.dmpiName,
    detail: playerRole === 'sead'
      ? 'Primary Iron Hand SAM suppression objective'
      : playerRole === 'recon'
        ? 'Primary long-range reconnaissance overflight'
        : playerRole === 'sweep'
          ? `Clear the Soviet patrol over ${pack.words.coverArea}`
          : `Primary strike objective (${mission.kind})`,
  };
  const playerSecondary: TargetAssignment | null = mission.secondaryTarget !== undefined
    ? mission.secondaryTarget
    : (hasFullTheaterData(campaign)
        ? selectSecondaryMissionTarget(campaign, mission.focusId ?? '', mission.targetX, mission.targetY, mission.kind)
        : null);

  flights.push({
    id: `pkg-${packageNumber}-player`,
    role: playerRole,
    callsign: `${basePlayerSlot.callsignPrefix} ${includeWingman ? '1-2' : '1'}`,
    aircraftId: opts.playerAircraftId ?? basePlayerSlot.aircraftId,
    aircraftLabel: opts.playerAircraftLabel ?? basePlayerSlot.aircraftLabel,
    loadoutId: opts.playerLoadoutId ?? mission.recommendedLoadout,
    loadoutLabel: opts.playerLoadoutLabel ?? basePlayerSlot.loadoutLabel,
    aircraftCount: includeWingman ? 2 : 1,
    cruiseKt: basePlayerSlot.cruiseKt,
    cruiseAltFt: mission.transitAltFt,
    totOffsetS: 0,
    totS: strikeTotS,
    isPlayer: true,
    taskSummary: playerRole === 'sead'
      ? 'Primary Iron Hand SAM suppression flight — neutralize emitting radars'
      : playerRole === 'recon'
        ? 'Primary long-range maritime reconnaissance overflight'
        : playerRole === 'sweep'
          ? 'Fighter sweep flight — find and shoot down the Soviet patrol'
          : `Primary strike flight — hit ${mission.targetName} inside SEAD suppression window`,
    primaryTarget: playerPrimary,
    secondaryTarget: playerSecondary,
  });

  // Sort chronologically by scheduled TOT so the briefing reads like a real NATO ATO timeline
  flights.sort((a, b) => a.totOffsetS - b.totOffsetS);

  return {
    packageNumber,
    packId: pack.id,
    packName: doctrine.packName,
    factionName: doctrine.factionName,
    strikeTotS,
    outboundNm,
    startAtIp,
    hostilitiesOpen: campaign.hostilitiesOpen,
    includeWingman,
    sandboxUnlimited,
    targetName: mission.targetName,
    targetX: mission.targetX,
    targetY: mission.targetY,
    ipX: mission.ipX,
    ipY: mission.ipY,
    flights,
  };
}

/** Recalculate all flight TOTs when the pilot edits their route in the Mission Briefing room. */
export function recomputePackageTot(pkg: StrikePackagePlan, outboundNm: number, startAtIp = pkg.startAtIp): StrikePackagePlan {
  const playerFl = pkg.flights.find((f) => f.isPlayer);
  const strikeTotS = computeStrikeTotSeconds(outboundNm, playerFl?.cruiseKt ?? 480, startAtIp);
  return {
    ...pkg,
    strikeTotS,
    outboundNm: Math.round(outboundNm),
    startAtIp,
    flights: pkg.flights.map((f) => ({
      ...f,
      totS: Math.max(15, strikeTotS + f.totOffsetS),
    })),
  };
}

/** Format signed seconds offset as `-01:15`, `+00:00`, or `+00:24`. */
export function formatTotOffset(offsetS: number): string {
  const sign = offsetS < 0 ? '-' : '+';
  const abs = Math.round(Math.abs(offsetS));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
