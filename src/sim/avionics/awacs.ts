import { registeredAircraftSpec } from '../aircraftRegistry';
import { K_RADAR, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { entityRcsAt, type RadarBand, type Signatures, type StoresRcsProfile } from '../signatures';
import type { Quat, Vec3 } from '../vec';
import type { WsoCallout } from './wso';

// Authentic 1986 NATO Iceland AWACS & GCI Air-Picture Controller:
//  - Primary: MAGIC 01 — 960th AWACS Detachment E-3A Sentry (AN/APY-1 radar, 6 RPM = 10 s sweep,
//    215 NM look-down / 300 NM look-up, 4/3-Earth radar horizon + 3D terrain line-of-sight + Doppler notch).
//  - Fallback: LOKI — Rockville Air Station (Site H-1, 932nd AC&W Sq) + Stokksnes (Site H-3) ground GCI radars
//    (210 NM high-altitude range, real terrain masking behind Vatnajökull/Eastfjords, ~35-45 NM sea-skimmer horizon).
//  - Strictly AIR-PICTURE ONLY (ships are briefed preflight and hunted with own-ship SEA radar).
//  - 100% UHF voice/text brevity (no 1986 Link-16 datalink on TSR-2 / F-4J):
//    BRAA for Bogey Dope / Threats, Bullseye for Picture, Declare (IFF/NCTR), Vector to Home Plate, and Judy.
// Pure simulation module — zero Three.js or DOM imports.

export type AwacsRequest = 'bogeyDope' | 'picture' | 'declare' | 'vectorHome' | 'judy';

export type ControllerSource = 'MAGIC 01' | 'LOKI';

/** Central Iceland (Hofsjökull) Bullseye anchor in map metres (east, north of Keflavík). */
export const ICELAND_BULLSEYE = {
  name: 'HOFSJÖKULL',
  x: 185_000,
  y: 95_000,
} as const;

/** Fixed 1986 Iceland Air Defense System ground GCI radar domes (H-1 Rockville & H-3 Stokksnes). */
export const ICELAND_GCI_SITES: ReadonlyArray<{ id: string; name: string; pos: Vec3; maxRangeM: number }> = [
  { id: 'H-1', name: 'Rockville (H-1)', pos: { x: -6_000, y: 7_500, z: 95 }, maxRangeM: 389_000 },   // 210 NM
  { id: 'H-3', name: 'Stokksnes (H-3)', pos: { x: 368_000, y: 42_000, z: 120 }, maxRangeM: 389_000 }, // 210 NM
];

const NM_M = 1852;
const FT_M = 0.3048;
/** E-3A AN/APY-1 & ground surveillance radar rotation period: 6 RPM = 10 seconds per 360° sweep. */
export const AWACS_SWEEP_PERIOD_S = 10.0;
/** Unasked, the controller tells where the nearest group is this often, and only when it is near enough to matter. */
const PICTURE_EVERY_S = 180;
const PICTURE_WITHIN_NM = 80;
const AWACS_LOOKDOWN_RANGE_M = 215 * NM_M; // ~398 km against low-altitude targets in clutter
const AWACS_LOOKUP_RANGE_M = 300 * NM_M;   // ~556 km against medium/high-altitude targets
const NOTCH_CLUTTER_ALT_M = 3_500;
const NOTCH_RADIAL_MS = 24;

export interface AwacsAirContact {
  id: string;
  name: string;
  aircraftId: string;
  team: 'blue' | 'red' | 'neutral';
  pos: Vec3;
  vel: Vec3;
  alive: boolean;
  /** True when this contact is an active fighter/interceptor (MiG-23/29/Su-27/MiG-31/Yak-38). */
  isFighter?: boolean;
  /** True when a hostile fighter is flying Soviet Lazur radar-off EMCON (invisible to player's RWR!). */
  radarSilent?: boolean;
  /** Optional nominal X-band RCS (m²) for range scaling (relative to 5 m² fighter baseline). */
  rcsM2?: number;
  q?: Quat;
  signatures?: Signatures | null;
  gearDown?: number;
  bayOpen?: number;
  storesRcsM2?: number;
  storesRcs?: StoresRcsProfile;
  mach?: number;
}

export interface AwacsTrackedContact {
  id: string;
  name: string;
  natoName: string;
  team: 'blue' | 'red' | 'neutral';
  pos: Vec3;
  vel: Vec3;
  lastSeenS: number;
  sensor: ControllerSource;
  /** True if detected at high confidence / NCTR range (or IFF friendly). */
  identified: boolean;
  isFighter?: boolean;
  radarSilent?: boolean;
}

export interface AwacsStepInput {
  timeS: number;
  dt: number;
  playerCallsign: string;
  playerPos: Vec3;
  playerVel: Vec3;
  playerWeightOnWheels: boolean;
  designatedAirId: string | null;
  radarLockedId: string | null;
  /** All airborne entities in the theater (including MAGIC 01 if spawned as an 'e-3a' blue contact). */
  contacts: ReadonlyArray<AwacsAirContact>;
  los: LosTerrain | null;
  hostilitiesOpen: boolean;
  homeAirfield: { id: string; name: string; x: number; y: number; /** The runway end in use, as painted on it. */ runwayId?: string };
  weatherLabel: string;
  /** Live NATO ground GCI radomes (defaults to ICELAND_GCI_SITES if omitted). */
  activeGciSites?: ReadonlyArray<{ id: string; name: string; pos: Vec3; maxRangeM: number }>;
  /** Active hostile standoff EW jammers (e.g. Tu-16K Badger-H) degrading sector search range. */
  jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
}

/** 4/3-Earth standard atmospheric radar horizon (metres) between a radar at `h1M` and target at `h2M`. */
export function radarHorizonM(h1M: number, h2M: number): number {
  const a = Math.sqrt(Math.max(5, h1M));
  const b = Math.sqrt(Math.max(5, h2M));
  return 4120 * (a + b);
}

/** NATO reporting name / concise 1986 voice label for an aircraft type ID. */
export function natoReportingName(aircraftId: string, fallback: string): string {
  const fromSpec = registeredAircraftSpec(aircraftId)?.role?.natoReportingName;
  if (fromSpec) return fromSpec;
  return fallback;
}

/** Convert 3-digit heading to NATO spoken digits (e.g. 72 -> "zero seven two"). */
export function speakHeading(deg: number): string {
  const n = ((Math.round(deg) % 360) + 360) % 360;
  const s = String(n).padStart(3, '0');
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
  return `${words[Number(s[0])]} ${words[Number(s[1])]} ${words[Number(s[2])]}`;
}

export function bearingDegFrom(from: { x: number; y: number }, to: { x: number; y: number }): number {
  return (((Math.atan2(to.x - from.x, to.y - from.y) * 180) / Math.PI) % 360 + 360) % 360;
}

export function cardinalTrack(vx: number, vy: number): string {
  const deg = (((Math.atan2(vx, vy) * 180) / Math.PI) % 360 + 360) % 360;
  const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return dirs[Math.round(deg / 45) % 8]!;
}

/** Compute target aspect relative to observer: hot, flanking, beaming, or dragging. */
export function targetAspect(observerPos: Vec3, targetPos: Vec3, targetVel: Vec3): 'hot' | 'flanking' | 'beaming' | 'dragging' {
  const sp = Math.hypot(targetVel.x, targetVel.y);
  if (sp < 25) return 'flanking';
  const toObsX = observerPos.x - targetPos.x;
  const toObsY = observerPos.y - targetPos.y;
  const dist = Math.hypot(toObsX, toObsY);
  if (dist < 1) return 'hot';
  const cosAngle = (targetVel.x * toObsX + targetVel.y * toObsY) / (sp * dist);
  // cosAngle = +1 -> target nose pointed straight at observer (HOT)
  // cosAngle = 0  -> target moving perpendicular (BEAMING)
  // cosAngle = -1 -> target tail pointed at observer (DRAGGING)
  if (cosAngle >= 0.78) return 'hot';
  if (cosAngle <= -0.78) return 'dragging';
  if (Math.abs(cosAngle) <= 0.28) return 'beaming';
  return 'flanking';
}

/** Authentic 1986 hostile altitude brevity (never "Angels", which is friendly-only!). */
export function formatHostileAltitude(altM: number): { text: string; spoken: string } {
  const ft = Math.max(0, altM / FT_M);
  if (ft <= 450) return { text: 'ON THE DECK', spoken: 'on the deck' };
  if (ft <= 1500) return { text: 'LOW', spoken: 'low' };
  const k = Math.max(2, Math.round(ft / 1000));
  return { text: `${k},000 FT`, spoken: `${k} thousand` };
}

/** Authentic 1986 friendly altitude brevity ("Angels" / "Cherubs"). */
export function formatFriendlyAltitude(altM: number): string {
  const ft = Math.max(0, altM / FT_M);
  if (ft < 1000) return `Cherubs ${Math.max(1, Math.round(ft / 100))}`;
  return `Angels ${Math.round(ft / 1000)}`;
}

/** Test whether a single radar sensor detects an airborne contact under real 1986 physics. */
export function canRadarDetectAir(
  sensorPos: Vec3,
  target: AwacsAirContact,
  opts: {
    isAwacs: boolean;
    maxRangeM: number;
    lookDownRangeM?: number;
    los: LosTerrain | null;
    jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
  },
): boolean {
  if (!target.alive) return false;
  const dx = target.pos.x - sensorPos.x;
  const dy = target.pos.y - sensorPos.y;
  const dz = target.pos.z - sensorPos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 500) return false;

  // 1. Instrumented range limit scaled by target aspect RCS (S-band for E-3A AWACS, X-band for ground GCI) and Tu-16K standoff barrage jamming along bearing
  let limit = opts.isAwacs && target.pos.z < 4000
    ? (opts.lookDownRangeM ?? AWACS_LOOKDOWN_RANGE_M)
    : opts.maxRangeM;
  const band: RadarBand = opts.isAwacs ? 's' : 'x';
  const sigma = target.signatures
    ? entityRcsAt(
      {
        pos: target.pos,
        q: target.q ?? { w: 1, x: 0, y: 0, z: 0 },
        signatures: target.signatures,
        gearDown: target.gearDown ?? 0,
        bayOpen: target.bayOpen ?? 0,
        storesRcsM2: target.storesRcsM2 ?? 0,
        storesRcs: target.storesRcs,
        mach: target.mach,
      },
      sensorPos,
      band,
      target.rcsM2 ?? 5.5,
    )
    : target.rcsM2;
  if (sigma !== undefined) {
    limit *= Math.pow(Math.max(0.5, Math.min(250, sigma)) / 5.0, 0.25);
  }
  if (opts.jammers && opts.jammers.length > 0) {
    const ux = dx / dist;
    const uy = dy / dist;
    const uz = dz / dist;
    const jamCos = Math.cos((18 * Math.PI) / 180);
    for (const jm of opts.jammers) {
      const jdx = jm.pos.x - sensorPos.x;
      const jdy = jm.pos.y - sensorPos.y;
      const jdz = jm.pos.z - sensorPos.z;
      const jDist = Math.hypot(jdx, jdy, jdz);
      if (jDist < 500 || jDist > 160_000) continue;
      if (opts.los && !lineOfSight(opts.los, sensorPos, jm.pos, { k: K_RADAR }).clear) continue;
      if ((ux * jdx + uy * jdy + uz * jdz) / jDist >= jamCos) {
        limit *= Math.pow(10, -jm.powerDb / 40);
      }
    }
  }
  if (dist > limit) return false;

  // 2. 4/3-Earth radar horizon
  if (dist > radarHorizonM(sensorPos.z, target.pos.z)) return false;

  // 3. 3D terrain line-of-sight masking (Iceland mountains & glaciers, 4/3-Earth radar refraction)
  if (opts.los && !lineOfSight(opts.los, sensorPos, target.pos, { k: K_RADAR }).clear) return false;

  // 4. Doppler notch / zero-Doppler blind speed against low-altitude clutter
  if (target.pos.z < NOTCH_CLUTTER_ALT_M && dist > 15_000) {
    const radialVel = (target.vel.x * dx + target.vel.y * dy + target.vel.z * dz) / dist;
    const speed = Math.hypot(target.vel.x, target.vel.y);
    if (speed > 40 && Math.abs(radialVel) < NOTCH_RADIAL_MS) return false;
  }

  return true;
}

export class AwacsController {
  /** Currently active controlling station ('MAGIC 01' E-3A AWACS if on station, else 'LOKI' Rockville GCI). */
  activeController: ControllerSource = 'LOKI';
  /** True when the E-3A Sentry MAGIC 01 is live and providing airborne look-down coverage. */
  awacsOnline = false;
  /** True when pilot has called "Judy" (holding routine calls while retaining Pop-Up & Merged alerts). */
  judy = false;

  private readonly tracks = new Map<string, AwacsTrackedContact>();
  private readonly outbox: WsoCallout[] = [];
  private sweepTimerS = 0;
  private initialized = false;
  private checkedIn = false;
  private prevAwacsOnline: boolean | null = null;
  private lastPopUpAt = -1e9;
  private lastThreatAt = -1e9;
  private lastSilentWarnAt = -1e9;
  private lastPictureAt = -1e9;
  private lastMergedAt = -1e9;
  private lastFadeAt = -1e9;
  private hadHostiles = false;
  private readonly announcedPopUps = new Set<string>();
  private readonly announcedMerged = new Set<string>();

  reset(): void {
    this.tracks.clear();
    this.outbox.length = 0;
    this.sweepTimerS = 0;
    this.initialized = false;
    this.checkedIn = false;
    this.prevAwacsOnline = null;
    this.judy = false;
    this.lastPopUpAt = -1e9;
    this.lastThreatAt = -1e9;
    this.lastSilentWarnAt = -1e9;
    this.lastPictureAt = -1e9;
    this.lastMergedAt = -1e9;
    this.lastFadeAt = -1e9;
    this.hadHostiles = false;
    this.announcedPopUps.clear();
    this.announcedMerged.clear();
  }

  /** Drain queued AWACS / GCI radio transmissions for CrewComms voice & subtitle playback. */
  drainCallouts(): WsoCallout[] {
    if (this.outbox.length === 0) return [];
    return this.outbox.splice(0, this.outbox.length);
  }

  /** Current tracked contacts as of the latest 10-second radar sweep. */
  trackedContacts(): ReadonlyArray<AwacsTrackedContact> {
    return [...this.tracks.values()];
  }

  /** Step the 6 RPM (10-second) surveillance sweep and proactive threat/fade/handover calls. */
  step(inp: AwacsStepInput): void {
    // Check live MAGIC 01 E-3A status every tick so loss/handover is immediate
    const awacsUnit = inp.contacts.find((c) => c.alive && c.team === 'blue' && (registeredAircraftSpec(c.aircraftId)?.role?.category === 'awacs' || c.aircraftId === 'e-3a')) ?? null;
    this.awacsOnline = awacsUnit !== null;
    this.activeController = this.awacsOnline ? 'MAGIC 01' : 'LOKI';

    if (this.prevAwacsOnline === true && !this.awacsOnline) {
      this.pushCallout(
        'LOKI',
        `${inp.playerCallsign.toUpperCase()}, LOKI — MAGIC 01 OFF-STATION! ROCKVILLE GCI TAKING CONTROL (LOW-LEVEL BLIND SPOTS EAST).`,
        `${inp.playerCallsign}, Loki. Magic zero one is off station. Rockville G C I taking control. Expect low level radar shadows east of Vatnajokull.`,
        'urgent',
      );
    }
    this.prevAwacsOnline = this.awacsOnline;

    // Run initial sweep immediately so requests work from T+0, then every 10.0 s (real 6 RPM rotodome cadence!)
    this.sweepTimerS -= inp.dt;
    if (!this.initialized || this.sweepTimerS <= 0) {
      this.initialized = true;
      this.sweepTimerS = AWACS_SWEEP_PERIOD_S;
      this.runSweep(inp, awacsUnit);
    }

    // One-time airborne check-in call once player lifts off (or shortly after IP start)
    if (!this.checkedIn && !inp.playerWeightOnWheels && inp.timeS >= 6) {
      this.checkedIn = true;
      const ctrl = this.activeController;
      const hostiles = this.hostileTracks();
      if (!inp.hostilitiesOpen) {
        this.pushCallout(
          ctrl,
          `${inp.playerCallsign.toUpperCase()}, ${ctrl} — RADAR CONTACT, ${formatFriendlyAltitude(inp.playerPos.z).toUpperCase()}. WEAPONS HOLD — VISUAL ID ONLY.`,
          `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, radar contact, ${formatFriendlyAltitude(inp.playerPos.z)}. Weapons hold, visual identification only. ${hostiles.length > 0 ? `${hostiles.length} bogey group tracked.` : 'Picture clean.'}`,
          'normal',
        );
      } else if (hostiles.length > 0) {
        this.emitPicture(inp, false);
      } else {
        this.pushCallout(
          ctrl,
          `${inp.playerCallsign.toUpperCase()}, ${ctrl} — RADAR CONTACT, ${formatFriendlyAltitude(inp.playerPos.z).toUpperCase()}. PICTURE CLEAN.`,
          `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, radar contact, ${formatFriendlyAltitude(inp.playerPos.z)}. Picture clean.`,
          'normal',
        );
      }
    }
  }

  /** Execute an on-demand pilot radio request (`Tab` AWACS / GCI sub-menu). */
  handleRequest(req: AwacsRequest, inp: AwacsStepInput): void {
    // Refresh sweep immediately if uninitialized
    if (!this.initialized) {
      const awacsUnit = inp.contacts.find((c) => c.alive && c.team === 'blue' && (registeredAircraftSpec(c.aircraftId)?.role?.category === 'awacs' || c.aircraftId === 'e-3a')) ?? null;
      this.awacsOnline = awacsUnit !== null;
      this.activeController = this.awacsOnline ? 'MAGIC 01' : 'LOKI';
      this.initialized = true;
      this.sweepTimerS = AWACS_SWEEP_PERIOD_S;
      this.runSweep(inp, awacsUnit);
    }

    if (req === 'judy') {
      this.judy = !this.judy;
      const ctrl = this.activeController;
      this.pushCallout(
        ctrl,
        this.judy
          ? `${inp.playerCallsign.toUpperCase()}, ${ctrl} — ROGER JUDY. HOLDING ROUTINE CALLS (POP-UP & MERGED ONLY).`
          : `${inp.playerCallsign.toUpperCase()}, ${ctrl} — ROGER, RESUMING TACTICAL CONTROL.`,
        this.judy
          ? `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, copy Judy. Holding steering calls.`
          : `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, roger, resuming radar control.`,
        'normal',
      );
      return;
    }

    if (req === 'bogeyDope') {
      this.emitBogeyDope(inp);
      return;
    }

    if (req === 'picture') {
      this.emitPicture(inp, true);
      return;
    }

    if (req === 'declare') {
      this.emitDeclare(inp);
      return;
    }

    if (req === 'vectorHome') {
      this.emitVectorHome(inp);
    }
  }

  private runSweep(inp: AwacsStepInput, awacsUnit: AwacsAirContact | null): void {
    const prevIds = new Set(this.tracks.keys());
    const seenNow = new Set<string>();

    for (const c of inp.contacts) {
      if (!c.alive) continue;
      if (awacsUnit && c.id === awacsUnit.id) continue;

      let detectedBy: ControllerSource | null = null;
      if (awacsUnit && canRadarDetectAir(awacsUnit.pos, c, {
        isAwacs: true,
        maxRangeM: AWACS_LOOKUP_RANGE_M,
        lookDownRangeM: AWACS_LOOKDOWN_RANGE_M,
        los: inp.los,
        jammers: inp.jammers,
      })) {
        detectedBy = 'MAGIC 01';
      } else {
        const gciSites = inp.activeGciSites ?? ICELAND_GCI_SITES;
        for (const site of gciSites) {
          if (canRadarDetectAir(site.pos, c, {
            isAwacs: false,
            maxRangeM: site.maxRangeM,
            los: inp.los,
            jammers: inp.jammers,
          })) {
            detectedBy = 'LOKI';
            break;
          }
        }
      }

      if (!detectedBy) continue;
      seenNow.add(c.id);
      const distPlayer = Math.hypot(c.pos.x - inp.playerPos.x, c.pos.y - inp.playerPos.y);
      this.tracks.set(c.id, {
        id: c.id,
        name: c.name,
        natoName: natoReportingName(c.aircraftId, c.name),
        team: c.team,
        pos: { ...c.pos },
        vel: { ...c.vel },
        lastSeenS: inp.timeS,
        sensor: detectedBy,
        identified: c.team === 'blue' || distPlayer < 120 * NM_M || detectedBy === 'MAGIC 01',
        isFighter: c.isFighter,
        radarSilent: c.radarSilent,
      });

      // Proactive POP-UP warning for newly appearing close-in hostile (< 38 NM)
      if (
        c.team === 'red'
        // A helicopter or a transport is no surprise attack.
        && c.isFighter !== false
        && !prevIds.has(c.id)
        && this.checkedIn
        && !inp.playerWeightOnWheels
        && distPlayer <= 38 * NM_M
        && !this.announcedPopUps.has(c.id)
        && inp.timeS - this.lastPopUpAt >= 20
      ) {
        this.announcedPopUps.add(c.id);
        this.lastPopUpAt = inp.timeS;
        this.emitSingleBraa(inp, this.tracks.get(c.id)!, 'POP-UP', 'urgent');
      }
    }

    // Check for FADE (lost contacts that are still alive in the world, e.g. ducked behind Vatnajökull or notched)
    for (const id of prevIds) {
      if (seenNow.has(id)) continue;
      const old = this.tracks.get(id)!;
      this.tracks.delete(id);
      const stillAlive = inp.contacts.some((c) => c.id === id && c.alive);
      if (
        stillAlive
        && old.team === 'red'
        && old.isFighter !== false
        && this.checkedIn
        && !this.judy
        && inp.timeS - this.lastFadeAt >= 25
      ) {
        const distNm = Math.hypot(old.pos.x - inp.playerPos.x, old.pos.y - inp.playerPos.y) / NM_M;
        if (distNm <= 80) {
          this.lastFadeAt = inp.timeS;
          const brg = Math.round(bearingDegFrom(inp.playerPos, old.pos));
          const alt = formatHostileAltitude(old.pos.z);
          this.pushCallout(
            this.activeController,
            `${inp.playerCallsign.toUpperCase()}, ${this.activeController} — FADE ON ${old.natoName.toUpperCase()}, LAST BRAA ${String(brg).padStart(3, '0')} / ${Math.round(distNm)} NM, ${alt.text}.`,
            `${inp.playerCallsign}, ${this.spokenCtrl(this.activeController)}, fade on ${old.natoName}, last known ${speakHeading(brg)} for ${Math.round(distNm)} miles, ${alt.spoken}.`,
            'normal',
          );
        }
      }
    }

    // Proactive THREAT (< 18 NM hot) and MERGED (< 3 NM) checks
    const hostiles = this.hostileTracks();
    if (this.checkedIn && !inp.playerWeightOnWheels) {
      if (hostiles.length > 0) {
        this.hadHostiles = true;
        const closest = this.closestTrack(inp.playerPos, hostiles);
        if (closest) {
          const distNm = Math.hypot(closest.pos.x - inp.playerPos.x, closest.pos.y - inp.playerPos.y) / NM_M;
          const asp = targetAspect(inp.playerPos, closest.pos, closest.vel);
          if (distNm <= 3.0 && !this.announcedMerged.has(closest.id) && inp.timeS - this.lastMergedAt >= 20) {
            this.announcedMerged.add(closest.id);
            this.lastMergedAt = inp.timeS;
            const alt = formatHostileAltitude(closest.pos.z);
            this.pushCallout(
              this.activeController,
              `${inp.playerCallsign.toUpperCase()}, ${this.activeController} — MERGED! ${closest.natoName.toUpperCase()}, ${alt.text}!`,
              `${inp.playerCallsign}, ${this.spokenCtrl(this.activeController)}, merged! ${closest.natoName}, ${alt.spoken}.`,
              'urgent',
              closest.isFighter !== false,
            );
          } else if (distNm <= 18 && asp === 'hot' && (closest.isFighter !== false || !closest.identified) && !this.judy && inp.timeS - this.lastThreatAt >= 60) {
            this.lastThreatAt = inp.timeS;
            this.emitSingleBraa(inp, closest, 'THREAT', 'urgent', inp.hostilitiesOpen);
          } else if (
            inp.hostilitiesOpen
            && !this.judy
            && inp.timeS - this.lastSilentWarnAt >= 120
          ) {
            // Live E-3A AWACS counter to Soviet Constant Peg Lazur radar-off EMCON & stern-conversion ambushes!
            const silentThreat = hostiles
              .filter((h) => h.isFighter && h.radarSilent)
              .map((h) => ({
                h,
                nm: Math.hypot(h.pos.x - inp.playerPos.x, h.pos.y - inp.playerPos.y) / NM_M,
                asp: targetAspect(inp.playerPos, h.pos, h.vel),
              }))
              .filter((x) => x.nm <= 52 && (x.asp === 'hot' || x.asp === 'flanking'))
              .sort((a, b) => a.nm - b.nm)[0];
            if (silentThreat) {
              this.lastSilentWarnAt = inp.timeS;
              const ctrl = this.activeController;
              const brg = Math.round(bearingDegFrom(inp.playerPos, silentThreat.h.pos));
              const nm = Math.max(1, Math.round(silentThreat.nm));
              const alt = formatHostileAltitude(silentThreat.h.pos.z);
              const text = `${inp.playerCallsign.toUpperCase()}, ${ctrl} — CAUTION RADAR-SILENT ${silentThreat.h.natoName.toUpperCase()}: BRAA ${String(brg).padStart(3, '0')} / ${nm} NM, ${alt.text}, ${silentThreat.asp.toUpperCase()} — POSSIBLE GCI AMBUSH!`;
              const spoken = `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, caution radar silent ${silentThreat.h.natoName}, Bra ${speakHeading(brg)} for ${nm} miles, ${alt.spoken}, ${silentThreat.asp}. Possible G C I ambush.`;
              this.pushCallout(ctrl, text, spoken, 'urgent');
            } else if (inp.timeS >= 45 && distNm <= PICTURE_WITHIN_NM && inp.timeS - this.lastPictureAt >= PICTURE_EVERY_S) {
              // The nearest group only, now and then; the whole picture is there for the asking.
              this.lastPictureAt = inp.timeS;
              this.emitPicture(inp, false);
            }
          }
        }
      } else if (this.hadHostiles && !this.judy) {
        this.hadHostiles = false;
        this.pushCallout(
          this.activeController,
          `${inp.playerCallsign.toUpperCase()}, ${this.activeController} — PICTURE CLEAN. NO HOSTILE AIR CONTACTS.`,
          `${inp.playerCallsign}, ${this.spokenCtrl(this.activeController)}, picture clean.`,
          'normal',
        );
      }
    }
  }

  private hostileTracks(): AwacsTrackedContact[] {
    return [...this.tracks.values()].filter((t) => t.team === 'red');
  }

  private closestTrack(pos: Vec3, list: ReadonlyArray<AwacsTrackedContact>): AwacsTrackedContact | null {
    let best: AwacsTrackedContact | null = null;
    let bestD = Infinity;
    for (const t of list) {
      const d = Math.hypot(t.pos.x - pos.x, t.pos.y - pos.y);
      if (d < bestD) { bestD = d; best = t; }
    }
    return best;
  }

  private spokenCtrl(c: ControllerSource): string {
    return c === 'MAGIC 01' ? 'Magic zero one' : 'Loki';
  }

  private emitSingleBraa(
    inp: AwacsStepInput,
    t: AwacsTrackedContact,
    prefix: 'BOGEY DOPE' | 'POP-UP' | 'THREAT',
    priority: 'normal' | 'urgent',
    breaksSilence = false,
  ): void {
    const ctrl = this.activeController;
    const brg = Math.round(bearingDegFrom(inp.playerPos, t.pos));
    const nm = Math.max(1, Math.round(Math.hypot(t.pos.x - inp.playerPos.x, t.pos.y - inp.playerPos.y) / NM_M));
    const alt = formatHostileAltitude(t.pos.z);
    const asp = targetAspect(inp.playerPos, t.pos, t.vel);
    const cls = inp.hostilitiesOpen ? 'BANDIT' : 'BOGEY';
    const clsSpoken = inp.hostilitiesOpen ? 'bandit' : 'bogey';
    const typeTag = t.identified ? ` (${t.natoName})` : '';
    const typeSpoken = t.identified ? `, ${t.natoName}` : '';
    const text = `${inp.playerCallsign.toUpperCase()}, ${ctrl} — ${prefix}: BRAA ${String(brg).padStart(3, '0')} / ${nm} NM, ${alt.text}, ${asp.toUpperCase()} — ${cls}${typeTag}.`;
    const spoken = `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, ${prefix.toLowerCase()}. Bra ${speakHeading(brg)} for ${nm} miles, ${alt.spoken}, ${asp}. Single ${clsSpoken}${typeSpoken}.`;
    this.pushCallout(ctrl, text, spoken, priority, breaksSilence);
  }

  private emitBogeyDope(inp: AwacsStepInput): void {
    const hostiles = this.hostileTracks();
    const closest = this.closestTrack(inp.playerPos, hostiles);
    if (!closest) {
      const ctrl = this.activeController;
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — PICTURE CLEAN. NO HOSTILE AIR CONTACTS ON SCOPE.`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, picture clean. No contacts on scope.`,
        'normal',
      );
      return;
    }
    this.emitSingleBraa(inp, closest, 'BOGEY DOPE', 'normal');
  }

  private emitPicture(inp: AwacsStepInput, requested: boolean): void {
    const ctrl = this.activeController;
    const hostiles = this.hostileTracks().sort(
      (a, b) => Math.hypot(a.pos.x - inp.playerPos.x, a.pos.y - inp.playerPos.y) - Math.hypot(b.pos.x - inp.playerPos.x, b.pos.y - inp.playerPos.y),
    );
    if (hostiles.length === 0) {
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — PICTURE CLEAN.`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, picture clean.`,
        'normal',
      );
      return;
    }

    const top = hostiles.slice(0, requested ? 3 : 1);
    const cls = inp.hostilitiesOpen ? 'BANDIT' : 'BOGEY';
    const partsText: string[] = [];
    const partsSpoken: string[] = [];
    for (const t of top) {
      const bBrg = Math.round(bearingDegFrom(ICELAND_BULLSEYE, t.pos));
      const bNm = Math.max(1, Math.round(Math.hypot(t.pos.x - ICELAND_BULLSEYE.x, t.pos.y - ICELAND_BULLSEYE.y) / NM_M));
      const alt = formatHostileAltitude(t.pos.z);
      const trk = cardinalTrack(t.vel.x, t.vel.y);
      partsText.push(`BULLSEYE ${String(bBrg).padStart(3, '0')}/${bNm} NM, ${alt.text}, TRK ${trk.toUpperCase()} (${t.natoName})`);
      partsSpoken.push(`Bullseye ${speakHeading(bBrg)} for ${bNm}, ${alt.spoken}, tracking ${trk}, ${t.natoName}`);
    }
    const countWord = hostiles.length === 1 ? `1 ${cls}` : `${hostiles.length} ${cls}S`;
    const text = `${inp.playerCallsign.toUpperCase()}, ${ctrl} — PICTURE (${countWord}): ${partsText.join(' · ')}.`;
    const spoken = `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, picture, ${hostiles.length === 1 ? 'single group' : `${hostiles.length} groups`}. ${partsSpoken.join('. ')}.`;
    this.pushCallout(ctrl, text, spoken, requested ? 'normal' : 'normal');
  }

  private emitDeclare(inp: AwacsStepInput): void {
    const ctrl = this.activeController;
    const id = inp.radarLockedId ?? inp.designatedAirId;
    if (!id) {
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — UNABLE DECLARE, NO AIR CONTACT DESIGNATED.`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, unable declare, no air contact designated.`,
        'normal',
      );
      return;
    }
    const track = this.tracks.get(id);
    if (!track) {
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — CLEAN ON THAT CONTACT (MASKED OR OUTSIDE SURVEILLANCE COVERAGE).`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, clean on that contact, outside radar coverage.`,
        'normal',
      );
      return;
    }
    if (track.team === 'blue') {
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — DECLARED FRIENDLY! NATO ${track.natoName.toUpperCase()} (${track.name}). DO NOT ENGAGE.`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, declared friendly! ${track.natoName}, check fire.`,
        'urgent',
      );
      return;
    }
    if (!inp.hostilitiesOpen) {
      this.pushCallout(
        ctrl,
        `${inp.playerCallsign.toUpperCase()}, ${ctrl} — DECLARED BOGEY (${track.natoName.toUpperCase()}). WEAPONS HOLD — VISUAL ID ONLY.`,
        `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, bogey, ${track.natoName}. Weapons hold, visual ID only.`,
        'normal',
      );
      return;
    }
    this.pushCallout(
      ctrl,
      `${inp.playerCallsign.toUpperCase()}, ${ctrl} — DECLARED HOSTILE BANDIT: ${track.natoName.toUpperCase()} (${track.name}). CLEARED TO ENGAGE.`,
      `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, declared bandit, ${track.natoName}. Cleared to engage.`,
      'normal',
    );
  }

  private emitVectorHome(inp: AwacsStepInput): void {
    const ctrl = this.activeController;
    const brg = Math.round(bearingDegFrom(inp.playerPos, inp.homeAirfield));
    const nm = Math.max(1, Math.round(Math.hypot(inp.homeAirfield.x - inp.playerPos.x, inp.homeAirfield.y - inp.playerPos.y) / NM_M));
    const rwy = inp.homeAirfield.runwayId ? ` RWY ${inp.homeAirfield.runwayId}` : '';
    const text = `${inp.playerCallsign.toUpperCase()}, ${ctrl} — VECTOR HOME PLATE (${inp.homeAirfield.id}): HEADING ${String(brg).padStart(3, '0')}° FOR ${nm} NM${rwy} · ${inp.weatherLabel.toUpperCase()}.`;
    const spoken = `${inp.playerCallsign}, ${this.spokenCtrl(ctrl)}, vector home plate ${inp.homeAirfield.name}, heading ${speakHeading(brg)} for ${nm} miles, weather ${inp.weatherLabel}.`;
    this.pushCallout(ctrl, text, spoken, 'normal');
  }

  private pushCallout(callsign: ControllerSource, text: string, spoken: string, priority: 'normal' | 'urgent', breaksSilence = false): void {
    this.outbox.push({ callsign, text, spoken, priority, ...(breaksSilence ? { breaksSilence } : {}) });
  }
}
