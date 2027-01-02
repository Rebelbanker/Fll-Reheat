import { rcsAt, rcsFlicker } from '../signatures';
import {
  EARTH_RADIUS_M, K_RADAR, horizonDistanceM, lineOfSight,
  type LosResult, type LosTerrain,
} from '../sensors/lineOfSight';
import type { SensedObject, SensorEnvironment } from '../sensors/observe';
import { jammingLossDb } from '../sensors/jamming';
import { transmission } from '../sensors/transmission';
import { DEG, clamp, dot, length, normalize, qRotateInv, scale, sub, type Vec3 } from '../vec';
import type { GroundTarget } from './groundTargets';

// Authentic 1986 Soviet Northern Fleet Shipborne Air-Search Radar & Naval GCI Fighter-Control Network.
// Models per-warship 3D surveillance radars (MR-600 Voskhod "Top Sail", MR-800 "Top Pair", MR-710 "Top Steer",
// MR-350 "Strut Pair", MR-500 "Big Net", MR-310 "Head Net-C", MR-200 "Top Trough") with:
//  - 4/3-Earth radar horizon & 3D Iceland terrain occlusion (mountains, fjords, headlands)
//  - Ground clutter & coastal mountain backdrop attenuation (heavy loss against low-level overland raiders)
//  - Sea clutter & multipath fade against 200 ft TFR sea-skimmers (worsening in rain/squalls)
//  - Mechanical MTI Doppler notch when beaming inside clutter
//  - The target's jammer, against a missile battery's own radar only (jamming.ts)
//  - Fleet-wide track fusion, 20 s coasting track memory, and GCI barrier/lead-intercept fighter vectoring.
// Pure simulation module — zero Three.js or DOM imports.

export type SovietRadarBranch = 'vmf' | 'pvo' | 'army';

export interface NavalRadarSpec {
  shipTypeId: string;
  radarName: string;
  /** Soviet branch owning this sensor (VMF Navy ships, PVO/VVS air-defense, Army ground formations). */
  branch?: SovietRadarBranch;
  /** Radar antenna mast height above sea level (metres). */
  mastHeightM: number;
  /** Maximum instrumented air-search range (metres). */
  maxRangeM: number;
  /** Reference detection range (metres) against a 1 m² RCS target in clear sky (SNR = 1). */
  refRangeM: number;
  /** 360° antenna rotation period (seconds). */
  scanPeriodS: number;
  /** Elevation angle below which sea/horizon clutter degrades SNR (degrees). */
  clutterElevDeg: number;
  /** Peak sea-clutter SNR loss at grazing incidence over open ocean (dB). */
  seaClutterLossDb: number;
  /** Peak land/mountain ground-clutter SNR loss when target is low over land or backed by hills (dB). */
  groundClutterLossDb: number;
  /** Altitude AGL/ASL below which surface multipath reflections fade the return (metres). */
  multipathAltM: number;
  /** Minimum detectable altitude above surface (metres). */
  minAltM: number;
  /** MTI zero-Doppler blind radial speed inside surface clutter (m/s). */
  notchMs: number;
  /** Whether this ship carries a fighter-direction / GCI control suite (Kiev, Kirov, Slava, destroyers/frigates). */
  canVectorFighters: boolean;
  /** RF operating band (defaults to 'radar-s'). */
  band?: 'radar-vhf' | 'radar-s' | 'radar-x';
  /** Maximum target elevation angle above the horizon (deg, overhead cone-of-silence limit). */
  maxElevDeg?: number;
  /** Maximum instrumented search ceiling MSL (m). */
  maxAltM?: number;
  /** How badly a jammer hurts it (as `jamFactor` on a seeker). None given: a long-range search radar, not affected. */
  jamFactor?: number;
}

export const NAVAL_RADAR_SPECS: Readonly<Record<string, NavalRadarSpec>> = {
  'ship-kiev': {
    shipTypeId: 'ship-kiev',
    radarName: 'MR-600 Top Sail / Top Steer',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 40,
    maxRangeM: 165_000,
    refRangeM: 96_000,
    scanPeriodS: 5.0,
    clutterElevDeg: 2.2,
    seaClutterLossDb: 10,
    groundClutterLossDb: 19,
    multipathAltM: 95,
    minAltM: 12,
    notchMs: 22,
    canVectorFighters: true,
  },
  'ship-kirov': {
    shipTypeId: 'ship-kirov',
    radarName: 'MR-800 Top Pair / Top Steer',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 42,
    maxRangeM: 190_000,
    refRangeM: 112_000,
    scanPeriodS: 4.5,
    clutterElevDeg: 1.9,
    seaClutterLossDb: 9,
    groundClutterLossDb: 17,
    multipathAltM: 80,
    minAltM: 10,
    notchMs: 20,
    canVectorFighters: true,
  },
  'ship-slava': {
    shipTypeId: 'ship-slava',
    radarName: 'MR-800 Top Pair / Top Steer',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 36,
    maxRangeM: 175_000,
    refRangeM: 102_000,
    scanPeriodS: 4.5,
    clutterElevDeg: 2.0,
    seaClutterLossDb: 9,
    groundClutterLossDb: 17,
    multipathAltM: 85,
    minAltM: 10,
    notchMs: 20,
    canVectorFighters: true,
  },
  'ship-kresta2': {
    shipTypeId: 'ship-kresta2',
    radarName: 'MR-600 Top Sail / Head Net-C',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 32,
    maxRangeM: 145_000,
    refRangeM: 86_000,
    scanPeriodS: 5.5,
    clutterElevDeg: 2.3,
    seaClutterLossDb: 11,
    groundClutterLossDb: 20,
    multipathAltM: 100,
    minAltM: 15,
    notchMs: 24,
    canVectorFighters: true,
  },
  'ship-sovremenny': {
    shipTypeId: 'ship-sovremenny',
    radarName: 'MR-710M Top Steer (Fregat-M)',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 30,
    maxRangeM: 130_000,
    refRangeM: 80_000,
    scanPeriodS: 4.5,
    clutterElevDeg: 2.1,
    seaClutterLossDb: 10,
    groundClutterLossDb: 18,
    multipathAltM: 85,
    minAltM: 12,
    notchMs: 22,
    canVectorFighters: true,
  },
  'ship-udaloy': {
    shipTypeId: 'ship-udaloy',
    radarName: 'MR-350 Strut Pair / Fregat-M',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 28,
    maxRangeM: 120_000,
    refRangeM: 76_000,
    scanPeriodS: 4.5,
    clutterElevDeg: 2.0,
    seaClutterLossDb: 9,
    groundClutterLossDb: 17,
    multipathAltM: 80,
    minAltM: 12,
    notchMs: 20,
    canVectorFighters: true,
  },
  'ship-kashin': {
    shipTypeId: 'ship-kashin',
    radarName: 'MR-500 Big Net / Head Net-C',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 28,
    maxRangeM: 125_000,
    refRangeM: 78_000,
    scanPeriodS: 6.0,
    clutterElevDeg: 2.5,
    seaClutterLossDb: 12,
    groundClutterLossDb: 21,
    multipathAltM: 105,
    minAltM: 15,
    notchMs: 25,
    canVectorFighters: true,
  },
  'ship-krivak': {
    shipTypeId: 'ship-krivak',
    radarName: 'MR-310A Head Net-C',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 24,
    maxRangeM: 95_000,
    refRangeM: 60_000,
    scanPeriodS: 6.0,
    clutterElevDeg: 2.6,
    seaClutterLossDb: 12,
    groundClutterLossDb: 22,
    multipathAltM: 110,
    minAltM: 15,
    notchMs: 26,
    canVectorFighters: true,
  },
  'ship-sverdlov': {
    shipTypeId: 'ship-sverdlov',
    radarName: 'MR-200 Top Trough',
    branch: 'vmf',
    band: 'radar-s',
    maxElevDeg: 50,
    maxAltM: 30_000,
    mastHeightM: 30,
    maxRangeM: 85_000,
    refRangeM: 54_000,
    scanPeriodS: 7.0,
    clutterElevDeg: 2.8,
    seaClutterLossDb: 14,
    groundClutterLossDb: 24,
    multipathAltM: 120,
    minAltM: 20,
    notchMs: 28,
    canVectorFighters: false,
  },
  // Land-based Soviet airhead Early Warning & GCI radars (vector forward-deployed MiG-23MLD / MiG-29 / Su-27S / MiG-31!)
  'ewr-bar-lock': {
    shipTypeId: 'ewr-bar-lock',
    radarName: 'P-37 Bar Lock EWR',
    branch: 'pvo',
    band: 'radar-s',
    maxElevDeg: 40,
    maxAltM: 30_000,
    mastHeightM: 14,
    maxRangeM: 340_000,
    refRangeM: 170_000,
    // 2026-12-18 range review: refRangeM raised from 130 km to the published look-up figure; clutter losses raised 4.7 dB so low-level detection stays as before.
    scanPeriodS: 8.0,
    clutterElevDeg: 2.6,
    seaClutterLossDb: 15.7,
    groundClutterLossDb: 24.7,
    multipathAltM: 100,
    minAltM: 18,
    notchMs: 26,
    canVectorFighters: true,
  },
  'ewr-spoon-rest': {
    shipTypeId: 'ewr-spoon-rest',
    radarName: 'P-18 Spoon Rest VHF EWR',
    branch: 'pvo',
    band: 'radar-vhf',
    maxElevDeg: 35,
    maxAltM: 32_000,
    mastHeightM: 12,
    maxRangeM: 260_000,
    refRangeM: 150_000,
    // 2026-12-18 range review: refRangeM raised from 108 km to the published look-up figure; clutter losses raised 5.7 dB so low-level detection stays as before.
    scanPeriodS: 10.0,
    clutterElevDeg: 3.0,
    seaClutterLossDb: 17.7,
    groundClutterLossDb: 27.7,
    multipathAltM: 120,
    minAltM: 25,
    notchMs: 30,
    canVectorFighters: true,
  },
  'sa-10-radar': {
    shipTypeId: 'sa-10-radar',
    radarName: '30N6 Flap Lid / Big Bird',
    branch: 'pvo',
    band: 'radar-x',
    maxElevDeg: 75,
    maxAltM: 28_000,
    mastHeightM: 16,
    maxRangeM: 300_000,
    refRangeM: 190_000,
    // 2026-12-18 range review: refRangeM raised from 92 km to the published look-up figure; clutter losses raised 12.6 dB so low-level detection stays as before.
    scanPeriodS: 5.0,
    clutterElevDeg: 2.0,
    seaClutterLossDb: 21.6,
    groundClutterLossDb: 29.6,
    multipathAltM: 75,
    minAltM: 15,
    notchMs: 22,
    canVectorFighters: true,
  },
  // Army tactical SAM Target Acquisition Radars (Snow Drift / Straight Flush)
  'sa-11-radar': {
    shipTypeId: 'sa-11-radar',
    radarName: '9S18 Snow Drift TAR',
    branch: 'army',
    band: 'radar-s',
    maxElevDeg: 55,
    maxAltM: 25_000,
    mastHeightM: 10,
    maxRangeM: 160_000,
    refRangeM: 75_000,
    // 2026-12-18 range review: refRangeM raised from 64 km to the published look-up figure; clutter losses raised 2.8 dB so low-level detection stays as before.
    scanPeriodS: 4.5,
    clutterElevDeg: 2.3,
    seaClutterLossDb: 12.8,
    groundClutterLossDb: 20.8,
    multipathAltM: 80,
    minAltM: 20,
    notchMs: 24,
    canVectorFighters: false,
  },
  'sa-6-radar': {
    shipTypeId: 'sa-6-radar',
    radarName: '1S91 Straight Flush TAR',
    jamFactor: 1.1,
    branch: 'army',
    band: 'radar-x',
    maxElevDeg: 65,
    maxAltM: 18_000,
    mastHeightM: 9,
    maxRangeM: 75_000,
    refRangeM: 48_000,
    scanPeriodS: 4.0,
    clutterElevDeg: 2.8,
    seaClutterLossDb: 12,
    groundClutterLossDb: 21,
    multipathAltM: 95,
    minAltM: 30,
    notchMs: 28,
    canVectorFighters: false,
  },
};

export type ShipRadarBlockReason =
  | 'range'
  | 'elevation'
  | 'horizon'
  | 'terrain'
  | 'notch'
  | 'clutter'
  | 'multipath'
  | 'snr'
  | 'distracted'
  | null;

export type ShipRadarClutterKind = 'none' | 'sea' | 'ground';

export interface ShipRadarObservation {
  detected: boolean;
  shipUid: string;
  shipName: string;
  radarName: string;
  canVectorFighters: boolean;
  rangeM: number;
  elevDeg: number;
  snr: number;
  rcsM2: number;
  clutterKind: ShipRadarClutterKind;
  clutterLossDb: number;
  ecmLossDb: number;
  blockedBy: ShipRadarBlockReason;
  /** Name of the high-cover/bright contact distracting operators when `blockedBy === 'distracted'`. */
  distractedByName?: string | null;
  los: LosResult | null;
}

export interface NavalTrackedAircraft {
  id: string;
  name: string;
  isPlayer: boolean;
  obj: SensedObject;
  alive: boolean;
}

export interface RadarRawDetection {
  targetId: string;
  targetName: string;
  isPlayer: boolean;
  pos: Vec3;
  vel: Vec3;
  sourceUid: string;
  sourceName: string;
  radarName: string;
  sourcePos: Vec3;
  sourceBranch: SovietRadarBranch;
  rangeM: number;
  snr: number;
  clutterKind: ShipRadarClutterKind;
  confirmed: boolean;
  timeS: number;
}

export interface NavalGciTrack {
  targetId: string;
  targetName: string;
  isPlayer: boolean;
  /** Latest tracked (or dead-reckoned while coasting) position in world metres. */
  pos: Vec3;
  /** Latest tracked velocity vector (m/s). */
  vel: Vec3;
  detectedByUid: string;
  detectedByName: string;
  radarName: string;
  detectingShipPos: Vec3;
  sourceBranch?: SovietRadarBranch;
  rangeFromShipM: number;
  snr: number;
  clutterKind: ShipRadarClutterKind;
  firstDetectedS: number;
  lastSeenS: number;
  /** True if illuminated on the most recent radar sweep; false while coasting on GCI memory. */
  fresh: boolean;
  /** Seconds elapsed since the last live radar return. */
  coastingS: number;
  /** True once correlated over consecutive sweeps (ready to vector CAP fighters). */
  confirmed: boolean;
}

export interface NavalGciVector {
  targetId: string;
  targetName: string;
  isPlayer: boolean;
  /** Last known (or coasted) target position from shipborne/EWR/airborne radar. */
  targetPos: Vec3;
  /** Last known target velocity from shipborne/EWR/airborne radar. */
  targetVel: Vec3;
  /** Recommended GCI intercept point (stern-conversion arc or forward barrier lead, clamped inside fighter leash!). */
  interceptPos: Vec3;
  /** Tactical intercept geometry ordered by Soviet GCI ('stern-conversion' vs 'barrier-lead'). */
  geometry?: 'stern-conversion' | 'barrier-lead';
  detectedByName: string;
  radarName: string;
  /** True if live radar track; false if coasting on GCI memory (target recently masked!). */
  fresh: boolean;
  /** Distance from the defended carrier/anchor to the tracked intruder (m). */
  intruderDistFromAnchorM: number;
  /** True when vector originates from a brief AAA/visual spot report rather than locked radar GCI. */
  coarse?: boolean;
  /** Positional uncertainty radius (m) of a coarse spot report. */
  uncertaintyM?: number;
  /** Recommended corridor search altitude (m MSL) for a coarse intercept vector. */
  searchAltM?: number;
}

export interface PlayerNavalRadarStatus {
  /** True if any Soviet warship radar currently has a live return on the player. */
  detected: boolean;
  /** True if the Soviet fleet has a confirmed GCI track (live or coasting) on the player. */
  tracked: boolean;
  /** True if Soviet GCI is coasting on memory after the player ducked below horizon/terrain. */
  coasting: boolean;
  detectingShipUid: string | null;
  detectingShipName: string | null;
  radarName: string | null;
  rangeM: number;
  snr: number;
  clutterKind: ShipRadarClutterKind;
  clutterLossDb: number;
  bestBlockedBy: ShipRadarBlockReason;
  /** High-cover target currently distracting Soviet radar operators when `bestBlockedBy === 'distracted'`. */
  distractedByName?: string | null;
  /** Number of living Soviet warships with active air-search radars. */
  activeRadarShips: number;
  /** Number of living Soviet warships capable of vectoring defending fighters. */
  activeGciShips: number;
}

/** How long Soviet Naval GCI coasts a track after a target dives behind terrain or below the radar horizon. */
export const NAVAL_GCI_TRACK_MEMORY_S = 20.0;
/** Brief track-correlation delay before GCI scrambles CAP (prevents single-glint false alarms). */
export const NAVAL_GCI_CONFIRM_S = 1.5;
/** Default shipborne GCI scan interval (seconds). */
const SCAN_STEP_S = 0.5;
/** Sample distances behind a target to check for coastal mountains / fjord walls creating a ground-clutter backdrop. */
const BACKDROP_SAMPLES_M = [2_500, 6_000, 12_000] as const;

/** Evaluate whether a single Soviet warship's air-search radar detects a target aircraft. */
export function evaluateShipRadar(
  ship: GroundTarget,
  target: SensedObject,
  env: SensorEnvironment,
  groundAt: (x: number, y: number) => number,
  specOverride?: NavalRadarSpec,
): ShipRadarObservation | null {
  if (ship.destroyed || ship.burning || ship.withdrawing || (!specOverride && ship.type.faction === 'nato')) return null;
  const spec = specOverride ?? NAVAL_RADAR_SPECS[ship.type.id];
  if (!spec) return null;

  const mastPos: Vec3 = {
    x: ship.pos.x,
    y: ship.pos.y,
    z: Math.max(0, ship.pos.z) + spec.mastHeightM,
  };
  const d = sub(target.pos, mastPos);
  const R = length(d);
  const horiz = Math.hypot(d.x, d.y);
  const dir = scale(d, 1 / Math.max(R, 1e-6));
  const geomElevDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
  const curveDropDeg = (horiz / (2 * K_RADAR * EARTH_RADIUS_M)) / DEG;
  const grazingElevDeg = geomElevDeg - curveDropDeg;

  const baseObs = (blockedBy: ShipRadarBlockReason, extra: Partial<ShipRadarObservation> = {}): ShipRadarObservation => ({
    detected: false,
    shipUid: ship.uid,
    shipName: ship.type.name,
    radarName: spec.radarName,
    canVectorFighters: spec.canVectorFighters,
    rangeM: R,
    elevDeg: grazingElevDeg,
    snr: 0,
    rcsM2: 0,
    clutterKind: 'none',
    clutterLossDb: 0,
    ecmLossDb: 0,
    blockedBy,
    los: null,
    ...extra,
  });

  if (R < 100 || R > spec.maxRangeM || (spec.maxAltM !== undefined && target.pos.z > spec.maxAltM)) {
    return baseObs('range');
  }
  if (geomElevDeg > (spec.maxElevDeg ?? 80)) {
    return baseObs('elevation');
  }

  // 1. 4/3-Earth Radar Horizon (always enforced, even on flat-sea worlds without a DEM LosTerrain)
  const targetAltMsl = Math.max(0, target.pos.z);
  const horizonM = horizonDistanceM(mastPos.z, targetAltMsl, K_RADAR);
  if (horiz > horizonM) {
    return baseObs('horizon');
  }

  // 2. 3D Iceland Terrain Occlusion (mountains, fjords, headlands, and curved-Earth ray walk)
  let los: LosResult | null = null;
  if (env.los) {
    los = lineOfSight(env.los, mastPos, target.pos, { k: K_RADAR });
    if (!los.clear) {
      return baseObs(los.blockedBy ?? 'terrain', { los });
    }
  } else {
    // Fallback terrain check using groundAt when caller supplies groundAt without an env.los object
    const steps = clamp(Math.ceil(horiz / 200), 8, 400);
    const kR = 2 * K_RADAR * EARTH_RADIUS_M;
    for (let i = 1; i < steps; i++) {
      const f = i / steps;
      const s = horiz * f;
      const px = mastPos.x + (d.x * f);
      const py = mastPos.y + (d.y * f);
      const rayZ = mastPos.z + (d.z * f) - (s * (horiz - s)) / kR;
      const g = Math.max(0, groundAt(px, py));
      if (rayZ < g + 0.5) {
        return baseObs(g > 1 ? 'terrain' : 'horizon');
      }
    }
  }

  // 3. Target altitude above local surface (ground or sea)
  const targetGround = Math.max(0, env.los ? env.los.heightAt(target.pos.x, target.pos.y) : groundAt(target.pos.x, target.pos.y));
  const targetAgl = Math.max(0, target.pos.z - targetGround);
  if (targetAgl < spec.minAltM) {
    return baseObs('multipath', { los });
  }

  // 4. Target band-specific RCS (aspect-dependent airframe + external stores + bay doors + gear)
  const band = spec.band ?? 'radar-s';
  const rcsBand = band === 'radar-vhf' ? 'vhf' : band === 'radar-x' ? 'x' : 's';
  let sigma = 6.0;
  if (target.signatures) {
    const toRadarBody = qRotateInv(target.q, scale(dir, -1));
    const rSig = target.signatures.radar;
    sigma = rcsAt(rSig, rcsBand, toRadarBody, {
      gearDown: target.gearDown,
      bayOpen: target.bayOpen,
      storesM2: target.storesRcsM2,
      storesProfile: target.storesRcs,
    });
    // Search radars integrate multiple pulses per dwell, smoothing Swerling flicker slightly
    const flicker = rcsFlicker(toRadarBody, rSig.flickerCorrelationDeg, target.seed);
    sigma *= 0.85 + 0.15 * flicker;
  }

  // 5. Radar range equation + two-way band atmospheric transmission
  const trans = transmission(env.air, mastPos, target.pos, band);
  const rr = R / spec.refRangeM;
  let snr = (sigma * trans.t * trans.t) / Math.max(rr * rr * rr * rr, 1e-12);

  // 6. Ground Clutter vs. Sea Clutter (including coastal mountain/fjord backdrop behind the aircraft!)
  const rain = env.air ? clamp(env.air.rainMmH(target.pos.x, target.pos.y, target.pos.z) / 25, 0, 1) : 0;
  const overLand = targetGround > 2.0;

  // Check whether the radar beam continuing past the aircraft strikes elevated terrain (fjord walls / coastal ridges)
  let backdropSeverity = 0;
  if (horiz > 500 && grazingElevDeg < spec.clutterElevDeg + 3.0) {
    const ux = d.x / horiz;
    const uy = d.y / horiz;
    for (const backDist of BACKDROP_SAMPLES_M) {
      const bx = target.pos.x + ux * backDist;
      const by = target.pos.y + uy * backDist;
      const bg = Math.max(0, env.los ? env.los.heightAt(bx, by) : groundAt(bx, by));
      if (bg <= 5) continue;
      const rayZBehind = mastPos.z + ((horiz + backDist) / horiz) * d.z;
      // Within ~1.5° beamwidth below/above target line, terrain fills the same range/elevation cell with bright ground return
      const beamHalfM = Math.max(180, (horiz + backDist) * Math.tan(1.5 * DEG));
      if (bg >= rayZBehind - beamHalfM) {
        const sev = bg >= target.pos.z - 80 ? 1.0 : clamp((bg - (rayZBehind - beamHalfM)) / Math.max(beamHalfM, 1), 0.35, 0.95);
        if (sev > backdropSeverity) backdropSeverity = sev;
      }
    }
  }

  let clutterKind: ShipRadarClutterKind = 'none';
  let clutterLossDb = 0;
  if ((overLand && targetAgl < 750) || backdropSeverity > 0.35) {
    clutterKind = 'ground';
    const aglFrac = overLand ? clamp(1 - targetAgl / 750, 0, 1) : 0;
    const elevFrac = clamp(1 - Math.max(0, grazingElevDeg) / (spec.clutterElevDeg + 2.5), 0.25, 1);
    const clutterFrac = clamp(Math.max(aglFrac * 0.9 + 0.1 * elevFrac, backdropSeverity * 0.92), 0.2, 1);
    clutterLossDb = spec.groundClutterLossDb * clutterFrac * (1 + 0.25 * rain);
  } else if (grazingElevDeg < spec.clutterElevDeg || targetAgl < 220) {
    clutterKind = 'sea';
    const elevFrac = clamp(1 - Math.max(0, grazingElevDeg) / Math.max(spec.clutterElevDeg, 0.5), 0, 1);
    const altFrac = clamp(1 - targetAgl / 220, 0, 1);
    const clutterFrac = clamp(Math.max(elevFrac, altFrac), 0, 1);
    clutterLossDb = spec.seaClutterLossDb * clutterFrac * (1 + 0.45 * rain);
  }

  if (clutterLossDb > 0) {
    snr *= 10 ** (-clutterLossDb / 10);
  }

  // 7. MTI Zero-Doppler Notch (beaming perpendicular to ship radar inside land or sea clutter)
  if (clutterKind !== 'none' && clutterLossDb >= 4.0) {
    const speed = length(target.vel);
    const radialMs = Math.abs(dot(target.vel, dir));
    if (speed > 40 && radialMs < spec.notchMs) {
      return baseObs('notch', {
        los, rcsM2: sigma, clutterKind, clutterLossDb,
      });
    }
  }

  // 8. Low-Altitude Multipath Fade (destructive sea-surface reflection interference)
  if (targetAgl < spec.multipathAltM) {
    const mp = clamp(1 - targetAgl / spec.multipathAltM, 0, 1);
    snr *= 1 - 0.72 * mp * mp;
  }

  // 9. The target's jammer. Long-range search radars work below the frequencies it covers, so only a battery's own radar feels it.
  const ecmLossDb = jammingLossDb(target.ecmDb, target.pos, target.vel, mastPos, spec.jamFactor ?? 0);
  if (ecmLossDb > 0) snr *= 10 ** (-ecmLossDb / 10);

  const detected = snr >= 1.0;
  return {
    detected,
    shipUid: ship.uid,
    shipName: ship.type.name,
    radarName: spec.radarName,
    canVectorFighters: spec.canVectorFighters,
    rangeM: R,
    elevDeg: grazingElevDeg,
    snr,
    rcsM2: sigma,
    clutterKind,
    clutterLossDb,
    ecmLossDb,
    blockedBy: detected ? null : (clutterLossDb >= 6 ? 'clutter' : 'snr'),
    los,
  };
}

const TWO_PI = Math.PI * 2;
const AZ_DIFF = (a: number, b: number): number => {
  let d = (a - b) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
};
const hashAzRad = (uid: string): number => {
  let h = 2166136261;
  for (let i = 0; i < uid.length; i++) {
    h ^= uid.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * TWO_PI;
};
const isAzSwept = (prevAz: number, sweptDelta: number, bearingAz: number, halfBeamRad: number): boolean => {
  const rel = (((bearingAz - prevAz) % TWO_PI) + TWO_PI) % TWO_PI;
  return rel <= sweptDelta + halfBeamRad || TWO_PI - rel <= halfBeamRad;
};
const blockPriority = (b: ShipRadarBlockReason): number =>
  b === 'distracted' ? 3 : b === 'horizon' ? 1 : b === 'range' ? 0 : 2;

/**
 * Fleet-wide Soviet Shipborne Air-Search Radar & Naval GCI Fighter Control Network.
 * Aggregates radar returns from all living Soviet warships & ground EWR/TAR sites, models
 * rotating mechanical beams, 2-sweep clutter correlation, Moskva high-cover operator distraction,
 * and track memory.
 */
export class NavalRadarNetwork {
  readonly tracks = new Map<string, NavalGciTrack>();
  /** Latest confirmed per-radar branch-tagged detections for SovietIads relay ingestion. */
  readonly lastConfirmedReports: RadarRawDetection[] = [];
  /** Scans made so far. Whatever adds its own tracks after a scan (the MiG-31 relay) needs to run once per scan, not once per step. */
  scans = 0;

  playerStatus: PlayerNavalRadarStatus = {
    detected: false,
    tracked: false,
    coasting: false,
    detectingShipUid: null,
    detectingShipName: null,
    radarName: null,
    rangeM: Infinity,
    snr: 0,
    clutterKind: 'none',
    clutterLossDb: 0,
    bestBlockedBy: null,
    distractedByName: null,
    activeRadarShips: 0,
    activeGciShips: 0,
  };

  private scanAccumS = 0;
  private initialized = false;
  private readonly radarSweepState = new Map<string, { azRad: number; lastStepS: number }>();
  private readonly contactSweeps = new Map<string, { hits: number; firstS: number; lastS: number }>();

  reset(): void {
    this.tracks.clear();
    this.lastConfirmedReports.length = 0;
    this.radarSweepState.clear();
    this.contactSweeps.clear();
    this.scanAccumS = 0;
    this.initialized = false;
    this.playerStatus = {
      detected: false,
      tracked: false,
      coasting: false,
      detectingShipUid: null,
      detectingShipName: null,
      radarName: null,
      rangeM: Infinity,
      snr: 0,
      clutterKind: 'none',
      clutterLossDb: 0,
      bestBlockedBy: null,
      distractedByName: null,
      activeRadarShips: 0,
      activeGciShips: 0,
    };
  }

  /** Step shipborne/EWR/TAR surveillance radars and update raw + confirmed GCI tracks. */
  step(
    dt: number,
    timeS: number,
    ships: ReadonlyArray<GroundTarget>,
    natoAircraft: ReadonlyArray<NavalTrackedAircraft>,
    env: SensorEnvironment,
    groundAt: (x: number, y: number) => number,
    force = false,
  ): void {
    // Advance dead-reckoning for any coasting tracks every sim tick so fighter vectors stay smooth
    for (const tr of this.tracks.values()) {
      if (!tr.fresh) {
        tr.pos = {
          x: tr.pos.x + tr.vel.x * dt,
          y: tr.pos.y + tr.vel.y * dt,
          z: Math.max(50, tr.pos.z + tr.vel.z * dt),
        };
        tr.coastingS += dt;
      }
    }

    this.scanAccumS += dt;
    if (!force && this.initialized && this.scanAccumS < SCAN_STEP_S) return;
    const sweepDt = this.initialized ? Math.max(dt, this.scanAccumS) : SCAN_STEP_S;
    this.initialized = true;
    this.scanAccumS = 0;
    this.scans++;
    this.lastConfirmedReports.length = 0;

    // Collect living Soviet warships & ground EWR/TAR units with active air-search radars
    const radarShips: Array<{ ship: GroundTarget; spec: NavalRadarSpec; branch: SovietRadarBranch }> = [];
    let activeGciShips = 0;
    for (const g of ships) {
      if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
      const spec = NAVAL_RADAR_SPECS[g.type.id];
      if (!spec) continue;
      const branch: SovietRadarBranch = spec.branch ?? (g.type.kind === 'ship' ? 'vmf' : 'pvo');
      radarShips.push({ ship: g, spec, branch });
      if (spec.canVectorFighters) activeGciShips++;
    }

    // 1. Evaluate every live aircraft per radar and apply Moskva high-cover distraction + mechanical sweep gating
    const liveAc = natoAircraft.filter((ac) => ac.alive);
    const acAgl = new Map<string, number>();
    for (const ac of liveAc) {
      const tgtGround = Math.max(0, env.los ? env.los.heightAt(ac.obj.pos.x, ac.obj.pos.y) : groundAt(ac.obj.pos.x, ac.obj.pos.y));
      acAgl.set(ac.id, Math.max(0, ac.obj.pos.z - tgtGround));
    }

    interface PerAcRadarEval {
      ship: GroundTarget;
      spec: NavalRadarSpec;
      branch: SovietRadarBranch;
      obs: ShipRadarObservation;
      illuminated: boolean;
      confirmed: boolean;
    }
    const evalByAc = new Map<string, PerAcRadarEval[]>();
    for (const ac of liveAc) evalByAc.set(ac.id, []);

    for (const { ship, spec, branch } of radarShips) {
      const effPeriod = branch === 'vmf' && spec.scanPeriodS <= 5.5 ? spec.scanPeriodS * 0.5 : spec.scanPeriodS;
      let sw = this.radarSweepState.get(ship.uid);
      if (!sw) {
        sw = { azRad: hashAzRad(ship.uid), lastStepS: timeS };
        this.radarSweepState.set(ship.uid, sw);
      }
      const prevAz = sw.azRad;
      const sweptDelta = (TWO_PI / Math.max(effPeriod, 1.0)) * sweepDt;
      sw.azRad = (prevAz + sweptDelta) % TWO_PI;
      sw.lastStepS = timeS;

      const perRadar: Array<{ ac: NavalTrackedAircraft; obs: ShipRadarObservation; targetAgl: number; bearingRad: number }> = [];
      for (const ac of liveAc) {
        const obs = evaluateShipRadar(ship, ac.obj, env, groundAt, spec);
        if (!obs) continue;
        const bearingRad = Math.atan2(ac.obj.pos.x - ship.pos.x, ac.obj.pos.y - ship.pos.y);
        perRadar.push({ ac, obs, targetAgl: acAgl.get(ac.id) ?? 0, bearingRad });
      }

      // Moskva Search-Radar Distraction: high-prominence clear-sky contacts (e.g. high-cover Lightning F.6)
      // fixate operators, suppressing low-flying (< 450 m AGL) returns (+9 dB same sector, +14 dB >= 35 deg off).
      const distractions = perRadar.filter(
        (e) => e.obs.detected && e.obs.clutterKind === 'none' && (e.targetAgl >= 1_200 || e.obs.snr >= 8.0),
      );
      if (distractions.length >= 1) {
        distractions.sort((a, b) => b.obs.snr - a.obs.snr);
        const primary = distractions[0]!;
        for (const e of perRadar) {
          if (!e.obs.detected) continue;
          if (distractions.some((d) => d.ac.id === e.ac.id)) continue;
          if (e.targetAgl >= 450) continue;
          const distRef = primary.ac.id !== e.ac.id ? primary : distractions[1];
          if (!distRef) continue;
          const azDiffDeg = Math.abs(AZ_DIFF(e.bearingRad, distRef.bearingRad)) / DEG;
          let fixDb = azDiffDeg >= 35 ? 16.0 : 9.0;
          if (distractions.length >= 2) fixDb += 2.0;
          e.obs.snr *= 10 ** (-fixDb / 10);
          if (e.obs.snr < 1.0) {
            e.obs.detected = false;
            e.obs.blockedBy = 'distracted';
            e.obs.distractedByName = distRef.ac.name;
          }
        }
      }

      // Rotating dish beam sweep gating & 2-sweep low-level clutter confirmation
      for (const e of perRadar) {
        let illuminated = e.obs.detected;
        let obsConfirmed = e.obs.detected && force;
        const csKey = `${ship.uid}:${e.ac.id}`;

        if (!force) {
          if (e.obs.detected) {
            const fastHighClear = e.obs.clutterKind === 'none' && e.targetAgl >= 1_200 && e.obs.snr >= 6.0 && spec.canVectorFighters;
            if (fastHighClear) {
              const csPrev = this.contactSweeps.get(csKey);
              const cs = csPrev ?? { hits: 1, firstS: timeS, lastS: timeS };
              cs.lastS = timeS;
              this.contactSweeps.set(csKey, cs);
              illuminated = true;
              obsConfirmed = timeS - cs.firstS >= NAVAL_GCI_CONFIRM_S || e.obs.snr >= 8.0;
            } else {
              const halfBeamRad = (e.obs.clutterKind === 'none' ? 12 : 6) * DEG;
              const swept = isAzSwept(prevAz, sweptDelta, e.bearingRad, halfBeamRad);
              let cs = this.contactSweeps.get(csKey);
              if (swept) {
                if (!cs || timeS - cs.lastS > effPeriod * 2.4) {
                  cs = { hits: 1, firstS: timeS, lastS: timeS };
                } else if (timeS - cs.lastS >= effPeriod * 0.55) {
                  cs = { hits: cs.hits + 1, firstS: cs.firstS, lastS: timeS };
                }
                this.contactSweeps.set(csKey, cs);
              }
              illuminated = Boolean(cs && timeS - cs.lastS <= effPeriod * 1.15);
              const clearHighVmf = e.obs.clutterKind === 'none' && e.targetAgl >= 600 && e.obs.snr >= 1.5 && branch === 'vmf';
              const clearStrong = e.obs.clutterKind === 'none' && e.obs.snr >= 12.0 && cs && timeS - cs.firstS >= NAVAL_GCI_CONFIRM_S;
              obsConfirmed = Boolean(
                illuminated && cs && (cs.hits >= 2 || (clearHighVmf && cs.hits >= 1) || clearStrong),
              );
            }
          } else {
            // Immediately drop stale sweep correlation if target disappears into mask/distraction/notch
            this.contactSweeps.delete(csKey);
            illuminated = false;
            obsConfirmed = false;
          }
        }

        evalByAc.get(e.ac.id)!.push({
          ship,
          spec,
          branch,
          obs: e.obs,
          illuminated,
          confirmed: obsConfirmed,
        });
      }
    }

    const aliveIds = new Set<string>();
    let playerObsBest: ShipRadarObservation | null = null;
    let playerBestBlocked: ShipRadarObservation | null = null;

    for (const ac of liveAc) {
      aliveIds.add(ac.id);
      const list = evalByAc.get(ac.id) ?? [];

      let bestDet: PerAcRadarEval | null = null;
      let bestBlock: ShipRadarObservation | null = null;

      for (const item of list) {
        if (item.obs.detected && item.illuminated) {
          if (!bestDet || item.obs.snr > bestDet.obs.snr) {
            bestDet = item;
          }
          if (item.confirmed) {
            this.lastConfirmedReports.push({
              targetId: ac.id,
              targetName: ac.name,
              isPlayer: ac.isPlayer,
              pos: { ...ac.obj.pos },
              vel: { ...ac.obj.vel },
              sourceUid: item.ship.uid,
              sourceName: item.ship.type.name,
              radarName: item.obs.radarName,
              sourcePos: { ...item.ship.pos },
              sourceBranch: item.branch,
              rangeM: item.obs.rangeM,
              snr: item.obs.snr,
              clutterKind: item.obs.clutterKind,
              confirmed: true,
              timeS,
            });
          }
        } else if (ac.isPlayer && !item.obs.detected) {
          if (
            !bestBlock
            || blockPriority(item.obs.blockedBy) > blockPriority(bestBlock.blockedBy)
            || (blockPriority(item.obs.blockedBy) === blockPriority(bestBlock.blockedBy) && item.obs.rangeM < bestBlock.rangeM)
          ) {
            bestBlock = item.obs;
          }
        }
      }

      if (ac.isPlayer) {
        playerObsBest = bestDet?.obs ?? null;
        playerBestBlocked = bestBlock;
      }

      const prev = this.tracks.get(ac.id);
      if (bestDet) {
        const { obs, ship, branch, confirmed: detConfirmed } = bestDet;
        const firstDetectedS = prev ? prev.firstDetectedS : timeS;
        const dwellS = timeS - firstDetectedS;
        const confirmed = Boolean(prev?.confirmed || force || detConfirmed || (obs.snr >= 8.0 && obs.clutterKind === 'none' && dwellS >= NAVAL_GCI_CONFIRM_S));
        this.tracks.set(ac.id, {
          targetId: ac.id,
          targetName: ac.name,
          isPlayer: ac.isPlayer,
          pos: { ...ac.obj.pos },
          vel: { ...ac.obj.vel },
          detectedByUid: ship.uid,
          detectedByName: ship.type.name,
          radarName: obs.radarName,
          detectingShipPos: { ...ship.pos },
          sourceBranch: branch,
          rangeFromShipM: obs.rangeM,
          snr: obs.snr,
          clutterKind: obs.clutterKind,
          firstDetectedS,
          lastSeenS: timeS,
          fresh: true,
          coastingS: 0,
          confirmed,
        });
      } else if (prev) {
        // Target disappeared (dove behind terrain / below horizon / notched / distracted / ECM): coast on track memory!
        prev.fresh = false;
        prev.coastingS = Math.max(prev.coastingS, timeS - prev.lastSeenS);
        // Drop track if memory expired, if it was never confirmed, or if ALL radar units have been destroyed
        if (prev.coastingS >= NAVAL_GCI_TRACK_MEMORY_S || !prev.confirmed || radarShips.length === 0) {
          this.tracks.delete(ac.id);
        }
      }
    }

    // Prune tracks for aircraft that are no longer alive/present
    for (const id of [...this.tracks.keys()]) {
      if (!aliveIds.has(id)) this.tracks.delete(id);
    }

    // Refresh player-facing radar status diagnostics
    const playerTrack = [...this.tracks.values()].find((t) => t.isPlayer) ?? null;
    this.playerStatus = {
      detected: Boolean(playerObsBest?.detected),
      tracked: Boolean(playerTrack?.confirmed),
      coasting: Boolean(playerTrack?.confirmed && !playerTrack.fresh),
      detectingShipUid: playerObsBest?.shipUid ?? playerTrack?.detectedByUid ?? null,
      detectingShipName: playerObsBest?.shipName ?? playerTrack?.detectedByName ?? null,
      radarName: playerObsBest?.radarName ?? playerTrack?.radarName ?? null,
      rangeM: playerObsBest?.rangeM ?? playerBestBlocked?.rangeM ?? Infinity,
      snr: playerObsBest?.snr ?? 0,
      clutterKind: playerObsBest?.clutterKind ?? playerBestBlocked?.clutterKind ?? 'none',
      clutterLossDb: playerObsBest?.clutterLossDb ?? playerBestBlocked?.clutterLossDb ?? 0,
      bestBlockedBy: playerObsBest?.detected ? null : (playerBestBlocked?.blockedBy ?? null),
      distractedByName: playerObsBest?.detected ? null : (playerBestBlocked?.distractedByName ?? null),
      activeRadarShips: radarShips.length,
      activeGciShips,
    };
  }

  /**
   * Inject an airborne mini-GCI track from a live MiG-31 Foxhound (APD-518 datalink + RP-31 Zaslon PESA)
   * so radar-silent low-level MiG-23MLD / MiG-29 / Su-27S interceptors receive stern-conversion vectors
   * even when land EWRs are destroyed!
   */
  injectAirborneGciTrack(opts: {
    sourceId: string;
    sourceName: string;
    radarName: string;
    sourcePos: Vec3;
    sourceBranch?: SovietRadarBranch;
    targetId: string;
    targetName: string;
    isPlayer: boolean;
    targetPos: Vec3;
    targetVel: Vec3;
    timeS: number;
  }): void {
    const prev = this.tracks.get(opts.targetId);
    const rangeM = length(sub(opts.targetPos, opts.sourcePos));
    this.tracks.set(opts.targetId, {
      targetId: opts.targetId,
      targetName: opts.targetName,
      isPlayer: opts.isPlayer,
      pos: { ...opts.targetPos },
      vel: { ...opts.targetVel },
      detectedByUid: opts.sourceId,
      detectedByName: opts.sourceName,
      radarName: opts.radarName,
      detectingShipPos: { ...opts.sourcePos },
      sourceBranch: opts.sourceBranch ?? 'pvo',
      rangeFromShipM: rangeM,
      snr: 12,
      clutterKind: 'none',
      firstDetectedS: prev ? prev.firstDetectedS : opts.timeS,
      lastSeenS: opts.timeS,
      fresh: true,
      coastingS: 0,
      confirmed: true,
    });
    // Airborne MiG-31 APD-518 datalink provides an active PVO GCI control channel even without surface EWRs.
    if (this.playerStatus.activeGciShips < 1) {
      this.playerStatus = { ...this.playerStatus, activeGciShips: 1 };
    }
  }

  /**
   * Compute a Soviet-style GCI defensive intercept vector (Lazur datalink) for a fighter defending `anchorPos`.
   * Applies authentic 1980s PVO/VVS stern-conversion geometry (Zavodny Manevr) when the interceptor has speed
   * margin to swing behind the intruder's tail for an IRST/IR ambush, or forward barrier lead against supersonic sprinters.
   */
  vectorForFighter(
    fighterPos: Vec3,
    anchorPos: Vec3,
    opts: {
      /** Maximum distance from the defended carrier/anchor to alert CAP fighters (m). Default 140 km (~75 NM). */
      maxAlertRadiusM?: number;
      /** Fighter's maximum combat leash from `anchorPos` (m). Intercept barrier is clamped inside 88% of leash. */
      maxLeashM: number;
      /** Fighter's approximate intercept speed (m/s) for lead calculation. */
      fighterSpeedMs: number;
      /** When true, prefer Soviet stern-conversion arc onto the target's rear quarter (if target isn't sprinting supersonically). */
      preferSternConversion?: boolean;
    },
  ): NavalGciVector | null {
    if (this.playerStatus.activeGciShips <= 0) return null;
    const maxAlert = opts.maxAlertRadiusM ?? 140_000;

    let best: NavalGciTrack | null = null;
    let bestScore = Infinity;
    let bestAnchorDist = Infinity;

    for (const tr of this.tracks.values()) {
      if (!tr.confirmed) continue;
      const distAnchor = Math.hypot(tr.pos.x - anchorPos.x, tr.pos.y - anchorPos.y);
      if (distAnchor > maxAlert) continue;

      // Closing speed toward the defended carrier/anchor
      const toAnchorX = anchorPos.x - tr.pos.x;
      const toAnchorY = anchorPos.y - tr.pos.y;
      const closingMs = distAnchor > 1 ? (tr.vel.x * toAnchorX + tr.vel.y * toAnchorY) / distAnchor : 0;

      // Outside immediate defense ring (> 42 NM), only scramble CAP if the intruder is actually closing toward the defended zone!
      const minClosing = maxAlert > 160_000 ? 15 : 40;
      if (distAnchor > 78_000 && closingMs < minClosing) continue;

      // Threat priority: closer + inbound faster + slightly higher priority on fast strike aircraft closing on the carrier
      const closingBias = closingMs > 60 ? 0.72 : closingMs > 0 ? 0.88 : 1.15;
      const freshBias = tr.fresh ? 1.0 : 1.15;
      const score = distAnchor * closingBias * freshBias;
      if (score < bestScore) {
        bestScore = score;
        best = tr;
        bestAnchorDist = distAnchor;
      }
    }

    if (!best) return null;

    const distFighter = Math.hypot(best.pos.x - fighterPos.x, best.pos.y - fighterPos.y);
    const tgtHorizSpd = Math.hypot(best.vel.x, best.vel.y);
    // Soviet stern-conversion (Zavodny Manevr): when the fighter is within ~10–65 km of a subsonic/low-transonic target,
    // GCI vectors it onto an offset point ~4.5 km behind the target's tail so it rolls out in the rear quarter for
    // a clutter-free IRST/IR ambush without head-on Western ECM burn-through! Against supersonic sprinters (>340 m/s),
    // GCI reverts to forward lead-pursuit barrier intercept so the fighter doesn't fall into a hopeless tail-chase.
    let ix: number;
    let iy: number;
    let iz: number;
    let geometry: 'stern-conversion' | 'barrier-lead' = 'barrier-lead';

    if (opts.preferSternConversion && tgtHorizSpd > 60 && tgtHorizSpd < 340 && distFighter > 8_500 && distFighter < 68_000) {
      geometry = 'stern-conversion';
      const tvx = best.vel.x / tgtHorizSpd;
      const tvy = best.vel.y / tgtHorizSpd;
      // Lateral side closest to the fighter so it arcs cleanly behind the tail rather than crossing the target's nose
      const relX = fighterPos.x - best.pos.x;
      const relY = fighterPos.y - best.pos.y;
      const rightX = tvy;
      const rightY = -tvx;
      const sideSign = (relX * rightX + relY * rightY) >= 0 ? 1 : -1;
      const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.3, 240), 2.0, 18.0);
      const projX = best.pos.x + best.vel.x * leadT * 0.55;
      const projY = best.pos.y + best.vel.y * leadT * 0.55;
      const behindDist = clamp(distFighter * 0.14, 3_200, 6_000);
      const sideOffset = clamp(distFighter * 0.08, 1_400, 3_200);
      ix = projX - tvx * behindDist + rightX * sideOffset * sideSign;
      iy = projY - tvy * behindDist + rightY * sideOffset * sideSign;
      // Offset ~600 m below/above to clear look-down clutter on approach
      iz = clamp(best.pos.z + (best.pos.z > 2500 ? -450 : 600), 450, 10_500);
    } else {
      const leadT = clamp(distFighter / Math.max(opts.fighterSpeedMs * 1.45, 220), 1.0, 22.0);
      ix = best.pos.x + best.vel.x * leadT * 0.65;
      iy = best.pos.y + best.vel.y * leadT * 0.65;
      iz = clamp(best.pos.z + 400, 450, 10_500);
    }

    // Barrier clamp: if the threat is spotted far out (e.g. 65 NM high), vector CAP out along the inbound bearing
    // to ~88% of its fuel leash so it forms a forward defensive screen between the intruder and anchor without
    // oscillating against its hard RTB leash!
    const barrierR = opts.maxLeashM * 0.88;
    const bx = ix - anchorPos.x;
    const by = iy - anchorPos.y;
    const bDist = Math.hypot(bx, by);
    if (bDist > barrierR && bDist > 1) {
      const f = barrierR / bDist;
      ix = anchorPos.x + bx * f;
      iy = anchorPos.y + by * f;
    }

    return {
      targetId: best.targetId,
      targetName: best.targetName,
      isPlayer: best.isPlayer,
      targetPos: { ...best.pos },
      targetVel: { ...best.vel },
      interceptPos: { x: ix, y: iy, z: iz },
      geometry,
      detectedByName: best.detectedByName,
      radarName: best.radarName,
      fresh: best.fresh,
      intruderDistFromAnchorM: bestAnchorDist,
    };
  }
}
