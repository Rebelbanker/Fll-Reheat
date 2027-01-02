import type { AircraftSpec } from '../aircraft';
import { Rng } from '../battle/rng';
import type { CountermeasureFit, CrewSpec } from '../countermeasures';
import type { AiCasRole } from './aiCas';
import type { AiSeadOrder } from './aiSead';
import type { TargetData } from './engagement';
import { trackLength, turnRadius, type Racetrack } from './targetFlight';

// Dynamic AI air traffic generator for Operation Northern Watch (pure sim, deterministic).
// Strictly enforces 1986 Kola-to-Iceland (~1,100 NM) combat radius reality:
//  - NATO Living Airspace: West-arriving C-141B/C-130H/VC10 cargo, RAF BAC Lightning F.6 QRA pair
//    intercepting Tu-95RTs Bears, a friendly fighter patrol (Lightnings, then USAF F-15Cs once NATO relief has
//    arrived), E-3A AWACS and a P-3C well out to the west. No F-15C or F-4J flies before relief (ADR-011).
//  - Soviet Phase 1 Offshore (before an East Iceland airfield is captured & operational):
//      ONLY shipborne Yak-38M Forger (279th OKShAP off Kiev) + Ka-27 helos + Kola long-range
//      Tu-95RTs Bear-D, Tu-16K/P Badger EW/strike, and Tu-22M3 Backfire-C. NO Su-27 / MiG-29!
//  - Soviet Airfield-Gated Tactical Air (ONLY while BIEG or BIHN is Soviet-held AND operational):
//      Forward-deployed MiG-29, Su-27S, Su-25, Mi-24V operating out of the East Iceland airhead!
//      Destroying the captured Eastern airfields shuts down Soviet tactical fighter & CAS cover.

export interface AiFlightSpawn {
  team: 'blue' | 'red';
  role: string;
  data: TargetData;
  track: Racetrack;
  s0: number;
  /** True when this blue RAF Lightning F.6 pair is tasked to fly high-cover hit-and-run escort for the player's TSR-2! */
  escortPlayer?: boolean;
  /** Optional A/A missile override (a weapon id). */
  weaponIdOverride?: string;
  /** Optional initial fuel fraction (0.55..0.95) for mid-sortie CAP randomization (Stage 2a). */
  initialFuelFrac?: number;
  /** Optional home airfield ID for 6-DOF RTB landing. */
  rtbAirfieldId?: string;
  /** Optional visual-range base operations (arrival/departure runway traffic at airfield). */
  baseOps?: { airfieldId: string; mode: 'arrival' | 'departure'; startDelayS?: number };
  /** Optional Close Air Support role for Su-25 / Mi-24V / post-relief TSR-2 flights. */
  casRole?: AiCasRole;
  /** Optional physical BAe ALARM SEAD flight orders (package SEAD TSR-2). */
  seadOrder?: AiSeadOrder;
}

export interface CampaignAwacsOrbitSpec {
  x: number;
  y: number;
  headingDeg: number;
  legM: number;
  altM: number;
}

const KT = 0.514444;

/** Synthesize a realistic defensive crew countermeasure program when an AI aircraft carries real dispensers. */
function withDefaultAiCrew(fit: CountermeasureFit | undefined, spec: AircraftSpec): CountermeasureFit | undefined {
  if (!fit || fit.dispensers.length === 0) return undefined;
  if (fit.crew) return fit;
  const hasFlare = fit.dispensers.some((d) => d.kind === 'flare' && d.count > 0);
  const hasChaff = fit.dispensers.some((d) => d.kind === 'chaff' && d.count > 0);
  if (!hasFlare && !hasChaff) return undefined;
  const heavy = spec.mass.emptyKg >= 22_000;
  const crew: CrewSpec = {
    seeRangeM: heavy ? 7500 : 6500,
    seeRatePerS: heavy ? 1.35 : 1.5,
    aspect: heavy ? { rear: 0.95, side: 0.35, front: 0.1 } : { rear: 0.85, side: 0.55, front: 0.35 },
    minVisibility: 0.25,
    trailS: 9,
    reactionS: heavy ? 1.5 : 1.15,
    program: {
      salvos: heavy ? 5 : 4,
      intervalS: 0.55,
      flaresPerSalvo: hasFlare ? 2 : 0,
      chaffPerSalvo: hasChaff ? (hasFlare ? 1 : 2) : 0,
    },
  };
  return { ...fit, crew };
}

/** Build TargetData directly from any AircraftSpec so every AI aircraft uses its real signatures, speed, damage boxes & countermeasures. */
export function targetDataFromAircraft(
  spec: AircraftSpec,
  cruiseKt: number,
  callsign?: string,
  countermeasures?: CountermeasureFit,
): TargetData {
  return {
    id: spec.id,
    name: callsign ? `${callsign} (${spec.name})` : spec.name,
    signatures: spec.signatures ?? {
      radar: {
        tables: [{ band: 'x', azDeg: [0, 90, 180], elDeg: [-90, 0, 90], m2: [[20, 40, 20], [12, 35, 14], [20, 40, 20]] }],
        gearDownM2: 3, bayOpenM2: 4, flickerCorrelationDeg: 4,
      },
      infrared: {
        tailpipe: { idle: 0.3, military: 1.4, reheat: 3.5 },
        plume: { idle: 0.1, military: 0.5, reheat: 5.0 },
        skinPerMach2: 0.12,
      },
      visual: { presentedAreaM2: { front: 10, side: 35, top: 65 } },
    },
    power: { power: 0.78, reheat: 0 },
    speedKias: cruiseKt,
    cruiseMs: cruiseKt * KT,
    damage: spec.damage,
    enginesM: spec.visual?.exhaustM,
    countermeasures: withDefaultAiCrew(countermeasures, spec),
    airframe: spec,
  };
}

/** The role of a pair that covers something (campaign/fighterTasking.ts) starts with this. */
export const JOB_CAP = 'Cover CAP: ';

/** How each type patrols. */
const PATROL_PAIR: Readonly<Record<string, { family: string; kt: number; legM: number; altM: number }>> = {
  'mig-23mld': { family: 'FLOGGER', kt: 390, legM: 54_000, altM: 5000 },
  'mig-29': { family: 'FULCRUM', kt: 390, legM: 56_000, altM: 4600 },
  'su-27s': { family: 'FLANKER', kt: 400, legM: 72_000, altM: 6200 },
  'mig-31': { family: 'FOXHOUND', kt: 440, legM: 72_000, altM: 8800 },
  'f-5e': { family: 'BANDIT', kt: 380, legM: 40_000, altM: 4500 },
  'f-15c': { family: 'EAGLE', kt: 420, legM: 64_000, altM: 7000 },
};

/**
 * Generate the living friendly + hostile AI flights flying across Iceland during a campaign turn.
 * `sovietAirheadPos`: non-null when Soviet forces hold an operational (undestroyed) airfield (`BIEG`/`BIHN`/`BIAR`).
 * `sovietAirheadStage`: controls staged Cold War logistics:
 *   - 'seized': VTA Il-76MD & An-22 supply airlift only (NO MiGs/Su-27s yet!)
 *   - 'supplying': VTA airlift + Su-25 / Mi-24V + ferried MiG-23MLD
 *   - 'fighter-ops' (default when unspecified for backwards compat): full Su-27S / MiG-29 / Su-25 / Mi-24V (+ MiG-31 if BIAR held)
 */
export function buildCampaignAirTraffic(opts: {
  phase: number;
  /** Current campaign turn (1-based). On Turn 3+ (once Soviet airheads contest the sky), RAF Lightning F.6 escorts launch with the TSR-2! */
  turn?: number;
  hostilitiesOpen: boolean;
  objectivePos: { x: number; y: number };
  /** Optional player spawn/departure position (m) for positioning Turn 3+ Lightning F.6 strike escorts in high cover. */
  playerPos?: { x: number; y: number };
  playerAircraftId?: string;
  eastContested: boolean;
  kievAlive: boolean;
  /** Kiev's jets in the air (2 when missing); four puts a second pair low over the landing side. */
  kievJets?: number;
  fleetPos: { x: number; y: number } | null;
  /** A map without a sea: nobody hunts submarines there. */
  inland?: boolean;
  /** The flight plan says who comes along, and there is no escort in it. */
  noEscort?: boolean;
  sovietAirheadPos: { x: number; y: number } | null;
  sovietAirheadStage?: 'none' | 'seized' | 'supplying' | 'fighter-ops' | 'cratered';
  biarSovietFighterOps?: boolean;
  /** Optional persistent Soviet Air OOB counts by aircraft id (when supplied, 0 = permanently depleted and never spawns!). */
  sovietAir?: Readonly<Record<string, number>>;
  /**
   * NATO aircraft still on strength by aircraft id (Lightnings, the AWACS, transports). A type left out is not counted;
   * one at 0 never spawns. Without the whole map nothing is counted.
   */
  natoAir?: Readonly<Record<string, number>>;
  /** True once NATO's emergency airlift has arrived. Only then do USAF F-15Cs fly over Iceland. */
  natoReliefArrived?: boolean;
  /** Optional progressive Soviet CAP rings computed from campaign state so 3D CAP orbits match the live tactical CAP rings. */
  sovietCapZones?: ReadonlyArray<{ tier: 'carrier' | 'ferry' | 'forward' | 'barrier'; x: number; y: number; radiusM: number }>;
  /** The Soviet fighter pairs from the captured airfields: what each covers and where it waits. Missing: one pair of every type at the CAP ring. */
  fighterPatrols?: ReadonlyArray<{ id: string; aircraftId: string; airfieldId: string; x: number; y: number }> | null;
  /** Optional coordinated ATO strike package support flights (e.g. RAF TSR-2 ALARM SEAD + RAF Lightning F.6 high-cover escort). */
  packageFlights?: ReadonlyArray<{
    role: 'sead' | 'escort';
    aircraftId: string;
    callsign: string;
    cruiseKt: number;
    altM: number;
    count: number;
    weaponIdOverride?: string;
  }>;
  /** Optional seeded patrol randomization (Stage 2a): randomizes racetrack phase and mid-mission CAP fuel (55–95%). */
  seed?: number;
  /** When true, QRA Lightnings are owned physically on the apron by QraDirector (reserve budget without spawning airborne). */
  externalQra?: boolean;
  /** Optional campaign-computed AWACS orbits (`E-3A` & `A-50`) replacing fixed station coords. */
  awacsOrbits?: { nato?: CampaignAwacsOrbitSpec | null; soviet?: CampaignAwacsOrbitSpec | null };
  /** Optional home airfield IDs for returning Soviet tactical fighters (e.g., BIEG / BIHN / BIAR). */
  sovietHomeAirfieldId?: string;
  aircraftLookup: (id: string) => AircraftSpec | undefined;
  /** Optional resolver turning an aircraft's CountermeasureFitSpec into a live CountermeasureFit (undefined if aircraft has no dispensers). */
  countermeasureLookup?: (spec: AircraftSpec) => CountermeasureFit | undefined;
}): AiFlightSpawn[] {
  const flights: AiFlightSpawn[] = [];
  const rng = opts.seed !== undefined ? new Rng(opts.seed) : null;
  const sovietRemaining = new Map<string, number>();
  if (opts.sovietAir) {
    for (const [k, v] of Object.entries(opts.sovietAir)) sovietRemaining.set(k, Math.max(0, Math.floor(v)));
  }
  const hasSoviet = (acId: string): boolean => {
    if (!opts.sovietAir) return true;
    const left = sovietRemaining.get(acId) ?? 0;
    if (left <= 0) return false;
    sovietRemaining.set(acId, left - 1);
    return true;
  };
  const natoRemaining = new Map<string, number>();
  for (const [k, v] of Object.entries(opts.natoAir ?? {})) natoRemaining.set(k, Math.max(0, Math.floor(v)));
  const hasNato = (acId: string): boolean => {
    const left = natoRemaining.get(acId);
    if (left === undefined) return true;
    if (left <= 0) return false;
    natoRemaining.set(acId, left - 1);
    return true;
  };
  const add = (
    acId: string, team: 'blue' | 'red', role: string, callsign: string,
    cruiseKt: number, px: number, py: number, headingDeg: number, legM: number, altM: number, s0: number,
    extra?: {
      escortPlayer?: boolean;
      weaponIdOverride?: string;
      initialFuelFrac?: number;
      rtbAirfieldId?: string;
      baseOps?: { airfieldId: string; mode: 'arrival' | 'departure'; startDelayS?: number };
      casRole?: AiCasRole;
      seadOrder?: AiSeadOrder;
    },
  ) => {
    if (team === 'red' && !hasSoviet(acId)) return;
    // Lightnings are shared out below, so that the escort gets them before anyone else.
    if (team === 'blue' && acId !== 'lightning-f6' && !hasNato(acId)) return;
    const spec = opts.aircraftLookup(acId);
    if (!spec) return;
    const tas = cruiseKt * KT * 1.12;
    const cm = opts.countermeasureLookup ? opts.countermeasureLookup(spec) : undefined;
    const track: Racetrack = {
      px, py, headingRad: (headingDeg * Math.PI) / 180, legM, turnRadiusM: Math.max(2200, turnRadius(tas)), z: altM, right: true,
    };
    let finalS0 = s0;
    let initialFuelFrac = extra?.initialFuelFrac;
    const isCapRole = role.includes('CAP') || role.includes('Interceptor') || role.includes('QRA');
    if (rng && isCapRole) {
      finalS0 = rng.next() * Math.max(1, trackLength(track));
      if (initialFuelFrac === undefined) initialFuelFrac = 0.55 + rng.next() * 0.40;
    }
    const defaultRtb = extra?.rtbAirfieldId ?? (team === 'blue' ? 'BIKF' : opts.sovietHomeAirfieldId);
    // What it carries in the campaign, if its file names something else for that.
    const missile = extra?.weaponIdOverride ?? spec.ai?.fighter?.campaignMissileWeaponId;
    flights.push({
      team,
      role,
      data: targetDataFromAircraft(spec, cruiseKt, callsign, cm),
      track,
      s0: finalS0,
      ...(extra ?? {}),
      ...(missile ? { weaponIdOverride: missile } : {}),
      ...(initialFuelFrac !== undefined ? { initialFuelFrac } : {}),
      ...(defaultRtb ? { rtbAirfieldId: defaultRtb } : {}),
    });
  };
  // Soviet fighters go about in pairs: the second sits off the leader's quarter, and the engagement links them as a section.
  const addPair = (
    acId: string, role: string, family: string, cruiseKt: number, px: number, py: number, headingDeg: number,
    legM: number, altM: number, s0: number, rtbAirfieldId?: string, no = 1,
  ) => {
    const fuelFrac = rng ? 0.55 + rng.next() * 0.40 : undefined;
    add(acId, 'red', role, `${family} ${no}`, cruiseKt, px, py, headingDeg, legM, altM, s0, {
      initialFuelFrac: fuelFrac,
      rtbAirfieldId,
    });
    add(acId, 'red', `${role} Wing`, `${family} ${no + 1}`, cruiseKt, px - 900, py - 700, headingDeg, legM, altM + 120, s0 - 600, {
      initialFuelFrac: fuelFrac !== undefined ? Math.max(0.52, fuelFrac - 0.02) : undefined,
      rtbAirfieldId,
    });
  };

  // Who gets the Lightnings there are: the strike escort first, then the Bear alert pair, then the standing patrol.
  const hasPkgEscort = Boolean(opts.packageFlights?.some((pf) => pf.role === 'escort'));
  const deployEscort = !hasPkgEscort && !opts.noEscort && opts.hostilitiesOpen && ((opts.turn ?? 0) >= 3 || opts.phase >= 2) && (opts.playerAircraftId ?? 'tsr2') === 'tsr2';
  const relief = opts.natoReliefArrived ?? false;
  let lightnings = natoRemaining.get('lightning-f6') ?? Infinity;
  const share = (wanted: number): number => {
    const n = Math.min(wanted, lightnings);
    lightnings -= n;
    return n;
  };
  const escortWanted = (opts.packageFlights ?? [])
    .filter((pf) => pf.role === 'escort' && pf.aircraftId === 'lightning-f6')
    .reduce((n, pf) => n + Math.max(1, Math.min(2, pf.count)), deployEscort ? 2 : 0);
  let escortLeft = share(escortWanted);
  const qraCount = share(2);
  const patrolCount = relief ? 0 : share(2);

  // ---- NATO Living Airspace ----
  // 1. West-arriving transatlantic cargo flights approaching Keflavik from the West (with visual-range base ops at BIKF)
  add('c-141b', 'blue', 'Atlantic Heavy Airlift', 'REACH 41', 260, -24_000, -1_500, 90, 55_000, 1400, 14_000, {
    baseOps: { airfieldId: 'BIKF', mode: 'arrival', startDelayS: 8 },
  });
  add('c-130h', 'blue', 'Tactical Resupply', 'HERKY 12', 220, -28_000, 6000, 95, 55_000, 1200, 8000, {
    baseOps: { airfieldId: 'BIKF', mode: 'departure', startDelayS: 32 },
  });
  add('vc10-c1', 'blue', 'RAF Strategic Transport', 'ASCOT 07', 270, -95_000, -14_000, 80, 90_000, 3200, 12_000, {
    baseOps: { airfieldId: 'BIKF', mode: 'arrival', startDelayS: 140 },
  });

  // 2. RAF BAC Lightning F.6 QRA intercepting probing Soviet Tu-95RTs Bears
  if (!opts.externalQra) {
    if (qraCount >= 1) add('lightning-f6', 'blue', 'QRA Bear Intercept', 'LIGHTNING 1', 420, 45_000, 28_000, 75, 75_000, 5200, 15_000);
    if (qraCount >= 2) add('lightning-f6', 'blue', 'QRA Wingman', 'LIGHTNING 2', 420, 44_200, 27_400, 75, 75_000, 5250, 14_200);
  }

  // 2b. Coordinated Strike Package Support Flights (pluggable by scenario doctrine:
  //     in Operation Northern Watch 1986, RAF TSR-2 ALARM SEAD + RAF Lightning F.6 High-Cover Escort!).
  if (opts.packageFlights && opts.packageFlights.length > 0) {
    const px0 = opts.playerPos?.x ?? 25_000;
    const py0 = opts.playerPos?.y ?? 10_000;
    const toObjX = opts.objectivePos.x - px0;
    const toObjY = opts.objectivePos.y - py0;
    const hdgDeg = ((Math.atan2(toObjX, toObjY) * 180) / Math.PI + 360) % 360;
    const norm = Math.max(1, Math.hypot(toObjX, toObjY));
    const ux = toObjX / norm;
    const uy = toObjY / norm;
    const rx = uy;
    const ry = -ux;

    for (const pf of opts.packageFlights) {
      const baseCall = pf.callsign.split(' ')[0] ?? 'PACKAGE';
      const n = Math.max(1, Math.min(2, pf.count));
      if (pf.role === 'sead') {
        // SEAD element flies low-level 18 km ahead of the player's corridor straight toward the SAM belt!
        const leadDist = Math.min(norm * 0.45, 18_000);
        const sx = px0 + ux * leadDist;
        const sy = py0 + uy * leadDist;
        const legM = Math.max(38_000, Math.min(75_000, norm * 0.7));
        for (let i = 0; i < n; i++) {
          const lat = i === 0 ? -1200 : 1200;
          add(
            pf.aircraftId,
            'blue',
            i === 0 ? 'Package SEAD Lead (ALARM)' : 'Package SEAD Wing',
            `${baseCall} ${i + 1}`,
            pf.cruiseKt,
            sx + rx * lat - ux * i * 900,
            sy + ry * lat - uy * i * 900,
            hdgDeg,
            legM,
            Math.max(220, pf.altM + i * 60),
            legM * 0.5 - i * 900,
            {
              seadOrder: {
                targetPos: { x: opts.objectivePos.x, y: opts.objectivePos.y },
                homePos: { x: px0, y: py0 },
                alarms: 2,
                cruiseMs: pf.cruiseKt * KT * 1.05,
                ingressAglM: Math.max(240, pf.altM + i * 50),
              },
            },
          );
        }
      } else if (pf.role === 'escort') {
        // High-cover Fighter Escort sweeps 10 km ahead/flanking the strike corridor at ~6,700 m
        const ex = px0 + ux * Math.min(norm * 0.35, 11_000);
        const ey = py0 + uy * Math.min(norm * 0.35, 11_000);
        for (let i = 0; i < n; i++) {
          if (pf.aircraftId === 'lightning-f6' && escortLeft-- <= 0) break;
          const lat = i === 0 ? 2400 : -2400;
          add(
            pf.aircraftId,
            'blue',
            i === 0 ? 'Package Escort Lead' : 'Package Escort Wing',
            `${baseCall} ${i + 1}`,
            pf.cruiseKt,
            ex + rx * lat - ux * i * 1100,
            ey + ry * lat - uy * i * 1100,
            hdgDeg,
            46_000,
            Math.max(4500, pf.altM + i * 280),
            22_500 - i * 800,
            {
              escortPlayer: true,
              weaponIdOverride: pf.weaponIdOverride,
            },
          );
        }
      }
    }
  }

  // Fallback legacy Turn 3+ RAF Lightning F.6 Strike Escort when caller does not supply an explicit package list
  if (deployEscort) {
    const px0 = opts.playerPos?.x ?? 25_000;
    const py0 = opts.playerPos?.y ?? 10_000;
    const toObjX = opts.objectivePos.x - px0;
    const toObjY = opts.objectivePos.y - py0;
    const hdgDeg = ((Math.atan2(toObjX, toObjY) * 180) / Math.PI + 360) % 360;
    const norm = Math.max(1, Math.hypot(toObjX, toObjY));
    // Position high-cover escort 10 km ahead/flanking the TSR-2's corridor at 6,800 m
    const ex = px0 + (toObjX / norm) * 10_000;
    const ey = py0 + (toObjY / norm) * 10_000;
    if (escortLeft >= 1) {
      add('lightning-f6', 'blue', 'TSR-2 Strike Escort Lead', 'LIGHTNING 3', 440, ex, ey + 2500, hdgDeg, 45_000, 6800, 22_500, {
        escortPlayer: true,
      });
    }
    if (escortLeft >= 2) {
      add('lightning-f6', 'blue', 'TSR-2 Strike Escort Wing', 'LIGHTNING 4', 440, ex - 1200, ey - 2500, hdgDeg, 45_000, 7100, 22_500, {
        escortPlayer: true,
      });
    }
  }

  // 3. The friendly fighter patrol: RAF Lightnings until NATO relief arrives, then USAF 57th FIS F-15Cs.
  if (relief) {
    add('f-15c', 'blue', '57th FIS CAP', 'EAGLE 1', 390, 95_000, 80_000, 45, 90_000, 7600, 20_000);
    add('f-15c', 'blue', '57th FIS CAP Wing', 'EAGLE 2', 390, 94_100, 79_300, 45, 90_000, 7720, 19_400);
    if (opts.hostilitiesOpen && opts.eastContested) {
      // A second TSR-2 squadron, sent from Britain with the relief: its losses are not the player's squadron's.
      add('tsr2', 'blue', 'Allied CAS Strike Lead', 'DAGGER 1', 360, opts.objectivePos.x - 14_000, opts.objectivePos.y + 4_000, 85, 42_000, 950, 4_000, { casRole: 'fixed-wing' });
      add('tsr2', 'blue', 'Allied CAS Strike Wing', 'DAGGER 2', 360, opts.objectivePos.x - 15_200, opts.objectivePos.y + 2_200, 85, 42_000, 1020, 3_200, { casRole: 'fixed-wing' });
    }
  } else {
    // Short-legged, so they stay nearer home than the Eagles will.
    if (patrolCount >= 1) add('lightning-f6', 'blue', 'Standing CAP', 'LIGHTNING 5', 420, 45_000, 55_000, 45, 50_000, 6800, 12_000);
    if (patrolCount >= 2) add('lightning-f6', 'blue', 'Standing CAP Wing', 'LIGHTNING 6', 420, 44_100, 54_300, 45, 50_000, 6920, 11_400);
  }

  // The E-3A (campaign-placed orbit), and a P-3C from Greenland that stays well to the west and out of the war.
  const e3Orbit = opts.awacsOrbits?.nato;
  if (e3Orbit !== null) {
    add(
      'e-3a', 'blue', 'NATO AWACS', 'MAGIC 01', 290,
      e3Orbit?.x ?? 60_000, e3Orbit?.y ?? 110_000, e3Orbit?.headingDeg ?? 15, e3Orbit?.legM ?? 70_000, e3Orbit?.altM ?? 9200, 0,
    );
  }
  if (!opts.inland) add('p-3c', 'blue', 'Maritime Patrol', 'TRIDENT 4', 240, -230_000, 60_000, 270, 120_000, 2800, 25_000);

  // ---- Soviet Dynamic Air Operations (Strictly 1986 Range- & Airfield-Gated!) ----
  // 4. Long-range Kola AV-MF maritime recon (Tu-95RTs Bear-D — even during Turn 1 Cold War shadowing!)
  add('tu-95', 'red', 'AV-MF Maritime Recon', 'BEAR-D 01', 210, 115_000, 42_000, 255, 110_000, 5100, 22_000);

  // 5. Shipborne aviation off Kiev (279th OKShAP 2-ship Yak-38M Forger element + Ka-27PL) — ONLY if Kiev is afloat!
  //    Stays VERY close over Kiev and the naval task force (tight 12 km racetrack inside the 15-18 NM fleet umbrella).
  const carrierCap = opts.sovietCapZones?.find((z) => z.tier === 'carrier');
  if (opts.fleetPos && opts.kievAlive) {
    const cx = carrierCap ? carrierCap.x : opts.fleetPos.x - 2_500;
    const cy = carrierCap ? carrierCap.y : opts.fleetPos.y + 1_500;
    add('yak-38', 'red', '279th OKShAP Fleet CAP Lead', 'FORGER 1', 325, cx - 2_200, cy + 2_200, 180, 12_000, 2900, 3000);
    add('yak-38', 'red', '279th OKShAP Fleet CAP Wing', 'FORGER 2', 325, cx - 3_200, cy + 1_200, 180, 12_000, 3050, 2400);
    if ((opts.kievJets ?? 2) >= 4) addPair('yak-38', 'Landing Area CAP', 'FORGER', 325, cx - 9_000, cy + 6_000, 270, 12_000, 1800, 1000);
    add('ka-27', 'red', 'Kiev OTH Radar / ASW', 'HELIX 04', 110, opts.fleetPos.x - 8_000, opts.fleetPos.y - 3_500, 270, 16_000, 650, 2000);
  }

  // 6. Long-range Kola AV-MF strikes, EW & AEW (Tu-22M3 Backfire-C, Tu-16K/P Badger, Phase 2+ A-50 Mainstay)
  if (opts.hostilitiesOpen && opts.fleetPos) {
    add('tu-22m3', 'red', '57th MRAD Maritime Strike', 'BACKFIRE 1', 380, opts.fleetPos.x - 50_000, opts.fleetPos.y - 25_000, 265, 110_000, 7400, 15_000);
    add('tu-16k', 'red', '987th MRAP Standoff EW', 'BADGER-H 1', 280, opts.fleetPos.x - 32_000, opts.fleetPos.y + 28_000, 250, 80_000, 6800, 10_000);
    const a50Orbit = opts.awacsOrbits?.soviet;
    if ((opts.phase >= 2 || opts.biarSovietFighterOps) && a50Orbit !== null) {
      add(
        'a-50', 'red', '144th ODRLO AEW', 'MAINSTAY 1', 300,
        a50Orbit?.x ?? (opts.fleetPos.x + 65_000), a50Orbit?.y ?? (opts.fleetPos.y + 55_000),
        a50Orbit?.headingDeg ?? 225, a50Orbit?.legM ?? 95_000, a50Orbit?.altM ?? 9400, 12_000,
      );
    }
  }

  // 7. VTA Heavy Airlift (Il-76MD / An-22 / An-12) supplying operational Soviet-held airheads only
  if (opts.hostilitiesOpen && opts.sovietAirheadPos) {
    const ah = opts.sovietAirheadPos;
    const redBase = opts.sovietHomeAirfieldId;
    add('il-76md', 'red', 'VTA VDV Heavy Airlift', 'CANDID 21', 250, ah.x + 55_000, ah.y - 18_000, 260, 85_000, 2600, 12_000,
      redBase ? { baseOps: { airfieldId: redBase, mode: 'arrival', startDelayS: 5 } } : undefined);
    add('an-22', 'red', 'VTA Oversize Airhead Supply', 'COCK 09', 235, ah.x + 70_000, ah.y + 15_000, 265, 90_000, 3100, 10_000,
      redBase ? { baseOps: { airfieldId: redBase, mode: 'arrival', startDelayS: 95 } } : undefined);
    add('an-12', 'red', 'Tactical Airlift', 'CUB 04', 215, ah.x + 25_000, ah.y - 30_000, 270, 65_000, 2100, 8000,
      redBase ? { baseOps: { airfieldId: redBase, mode: 'departure', startDelayS: 20 } } : undefined);
  } else if (opts.hostilitiesOpen && !opts.sovietAir && (opts.eastContested || opts.phase >= 2)) {
    add('il-76md', 'red', 'VTA VDV Heavy Airlift', 'CANDID 21', 250, 440_000, 115_000, 260, 85_000, 2600, 12_000);
  }

  // 8. AIRFIELD-GATED & PROGRESSIVE CAP-ZONE Soviet Tactical Air:
  //    Kola is 1,100 NM away! 'seized' has NO fighters yet; 'supplying' and
  //    'fighter-ops' bring what the theater pack bases there (`airheadAir`; `sovietAir` holds the counts, and 0 never flies),
  //    advancing safely westward with the live Soviet CAP ring while staying clear of Western NATO I-HAWK belts.
  const stage = opts.sovietAirheadStage ?? 'fighter-ops';
  const ferryCap = opts.sovietCapZones?.find((z) => z.tier === 'ferry');
  const forwardCap = opts.sovietCapZones?.find((z) => z.tier === 'forward');
  const barrierCap = opts.sovietCapZones?.find((z) => z.tier === 'barrier');
  if (opts.hostilitiesOpen && opts.sovietAirheadPos && (stage === 'supplying' || stage === 'fighter-ops')) {
    const ah = opts.sovietAirheadPos;
    add('su-25', 'red', 'Forward Ground Attack', 'FROGFOOT 1', 300, opts.objectivePos.x - 8000, opts.objectivePos.y, 265, 38_000, 1200, 5000, { casRole: 'fixed-wing' });
    add('mi-24v', 'red', 'Airhead Assault Gunship', 'HIND 1', 120, opts.objectivePos.x - 6000, opts.objectivePos.y - 4000, 270, 22_000, 450, 2000, { casRole: 'gunship' });
    if (opts.fighterPatrols) {
      const up = new Map<string, number>();
      for (const st of opts.fighterPatrols) {
        const p = PATROL_PAIR[st.aircraftId];
        if (!p) continue;
        const no = up.get(st.aircraftId) ?? 1;
        up.set(st.aircraftId, no + 2);
        // The job is the role, so that a pair keeps its place on the timetable for as long as the job lasts.
        addPair(st.aircraftId, `${JOB_CAP}${st.id}`, p.family, p.kt, st.x, st.y, 250, p.legM, p.altM, 8000, st.airfieldId, no);
      }
    } else if (stage === 'supplying') {
      const fx = ferryCap ? ferryCap.x : ah.x - 18_000;
      const fy = ferryCap ? ferryCap.y : ah.y + 10_000;
      addPair('mig-23mld', 'Forward Ferry CAP', 'FLOGGER', 390, fx, fy, 250, 54_000, 5000, 8000);
    } else {
      const fx = forwardCap ? forwardCap.x : ah.x - 15_000;
      const fy = forwardCap ? forwardCap.y : ah.y + 12_000;
      addPair('mig-29', 'Forward Airhead CAP', 'FULCRUM', 390, fx + 6_000, fy + 8_000, 250, 56_000, 4600, 8000);
      addPair('su-27s', 'Airhead Escort CAP', 'FLANKER', 400, fx - 12_000, fy - 12_000, 240, 72_000, 6200, 14_000);
      if (opts.biarSovietFighterOps) {
        const bx = barrierCap ? barrierCap.x : 185_000;
        const by = barrierCap ? barrierCap.y : 175_000;
        addPair('mig-31', 'BIAR High-Alt Interceptor', 'FOXHOUND', 440, bx, by, 240, 92_000, 8800, 12_000, 'BIAR');
      } else if ((opts.sovietAir?.['mig-31'] ?? 0) > 0) {
        addPair('mig-31', 'Airhead High-Alt CAP', 'FOXHOUND', 440, fx + 6_000, fy + 8_000, 250, 72_000, 8800, 12_000);
      }
    }
  }

  return flights;
}
