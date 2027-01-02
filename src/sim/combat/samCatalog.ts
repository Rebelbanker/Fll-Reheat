// The missile systems of both sides: what the figures mean. The figures themselves are in content/sams/<launcher>/sam.json.

import { clamp } from '../vec';
import { type SeekerSpec } from '../sensors/seeker';
import type { WarheadSpec } from './damage';
import { type MissileFlightSpec } from './missileFlight';

// Live Soviet & NATO SAM battery simulation (pure sim, deterministic).
// Uses observeRadar() with Earth curvature, terrain masking, low-altitude surface clutter, rain,
// multipath jitter, Sky Shadow ECM, chaff seduction, Doppler notching, optical EO backup (SHORAD),
// vertical cold-launch VLS profiles, midcourse lofting, truth-differentiated PN, shoot-shoot salvo
// doctrine, and historical 1986 mechanical/guidance/fuze defect probabilities.

export type SamGuidanceMode = 'tvm' | 'sarh' | 'command' | 'command-eo' | 'ir';
export type SamDefectKind = 'none' | 'ignition' | 'guidance' | 'fuze-dud' | 'fuze-early';

/** A vertical-launch missile starts tipping over this long after its motor lights, at this rate. Estimated. */
export const VLS_TIP_START_S = 0.3;
export const VLS_TIP_RATE_DEG_S = 55;

export interface SamLoftSpec {
  /** Minimum slant range (m) to trigger midcourse energy lofting. */
  minRangeM: number;
  /** Peak upward loft pitch angle (degrees) during midcourse climb. */
  apexAngleDeg: number;
  /** Slant range (m) at which loft tapers off into terminal PN dive. */
  diveRangeM: number;
}

export interface SamReliabilitySpec {
  ignitionFailProb: number;
  guidanceFailProb: number;
  fuzeFailProb: number;
}

export interface SamOpticalBackupSpec {
  /** Typical steady pointing error of an operator following the target by hand, milliradians seen from the launcher. */
  errorMrad: number;
  /** How far behind a turning target the operator's aim trails, seconds. */
  lagS: number;
}

export interface SamSystemSpec {
  id: string;
  name: string;
  symbol: string;
  guidanceMode: SamGuidanceMode;
  /** ECM/chaff rejection capability (0.35 early 1960s .. 0.85 modern phased-array). */
  eccmLevel: number;
  /** True for cold-launch vertical canister VLS (SA-10 / SA-N-6). */
  verticalLaunch?: boolean;
  /** Midcourse lofting profile for medium/long-range missiles. */
  loft?: SamLoftSpec;
  /** Simultaneous distinct targets engaged per battery/ship. */
  channels: number;
  /** Missiles per salvo (2 for shoot-shoot doctrine, reduced to 1 on Cadet). */
  salvoSize: 1 | 2;
  /** Seconds between 1st and 2nd missile in a salvo. */
  salvoSpacingS: number;
  /** Maximum engagement ceiling altitude MSL (m). */
  maxAltM: number;
  /** Physical missile dimensions (m) for 3D rendering. */
  lengthM: number;
  diameterM: number;
  /** Its model in flight: a folder of content/sams/. */
  looks?: { model?: string };
  reliability: SamReliabilitySpec;
  /** Radar unit typeId that must survive for this launcher to fire (null for self-contained TELARs & ships). */
  requiresRadarType: string | null;
  minRangeM: number;
  maxRangeM: number;
  /** Time to settle a fresh launch solution on a target already engaged (follow-up shots). */
  lockTimeS: number;
  /** Detection to first launch, from published figures. The same at every difficulty. */
  reactionTimeS: number;
  /** Detection to first launch when a command post or radar network has already given it the target. */
  reactionCuedTimeS?: number;
  reloadS: number;
  ammo: number;
  /**
   * What the crew can still do through the daylight optical sight once jamming or chaff has spoilt the radar picture. Without this a
   * 'command-eo' system tracks perfectly by eye.
   */
  opticalBackup?: SamOpticalBackupSpec;
  /** Share of heat-seeking rounds no flare will fool, in daylight (as `flareProofChance` on the air-launched heat missiles). */
  flareProofChance?: number;
  /**
   * Share of radar-guided rounds that follow the target's reflection in the sea when it flies at 60 m or lower, fading to none at 180 m.
   * Estimated: Sea Dart hit with 2 of 19 rounds against low aircraft in 1982, against 4 of 5 higher up.
   */
  seaImageChance?: number;
  /** Half-angle engagement sector of this system's fire-control radar / phased array face (deg). */
  sectorHalfDeg?: number;
  /** Mechanical rotation / re-orientation speed of fire-control dish between sectors (deg/s). */
  dishSlewDegS?: number;
  /** Additional crew/radar reaction time when caught cold without same-branch IADS cueing (s). */
  coldSurpriseS?: number;
  /** Optional receding-target WEZ clamp floor (default 0.58; lower for short-burn SHORAD vs Mach 1 egress). */
  recedingRangeFloor?: number;
  /** Maximum target elevation angle above the horizon (deg, overhead cone-of-silence limit). */
  maxElevDeg?: number;
  radar: SeekerSpec;
  flight: MissileFlightSpec;
  proximityM: number;
  warheadDamage: number;
  /** What actually goes off. */
  warhead: WarheadSpec;
  /** A second, close-in system on the same ship, which takes over when a jet comes in below this height and nothing higher needs the first. */
  closeIn?: { belowAglM: number; spec: SamSystemSpec };
  /** No proximity fuze: when it goes off it has hit the airframe (Rapier). */
  contactFuzed?: boolean;
}

/** Jamming this strong (dB) spoils the radar picture enough that an SA-8 crew has to follow the target through the optical sight. Estimated. */
export const JAM_SPOILS_DB = 3;
/** Jamming this strong (dB) helps chaff as much as jamming can. Estimated. */
export const JAM_FULL_CHAFF_DB = 9;


/**
 * How well chaff works for a jet that holds its course towards or away from the radar. Low down the radar already has the surface behind the
 * jet to deal with; high in clear air the chaff just drops behind and the tracker stays on the jet, unless the jet also turns. Estimated.
 */
export const steadyChaff = (altM: number): number => 0.75 - 0.6 * clamp((altM - 1_000) / 2_000, 0, 1);

/** A SAM's radar starts working a closing target this many times farther out than it can shoot. Estimated. */
export const SAM_TRACK_RANGE_FACTOR = 2;

/** Soviet launchers and warships by ground-unit id, and NATO's. Empty until the data layer has read content/sams/ (src/data/armoury.ts). */
export const SAM_CATALOG: Record<string, SamSystemSpec> = {};
export const NATO_SAM_CATALOG: Record<string, SamSystemSpec> = {};

/** The whole catalogue at once, as read from content/sams/. */
export function fillSamCatalog(soviet: Readonly<Record<string, SamSystemSpec>>, nato: Readonly<Record<string, SamSystemSpec>>): void {
  for (const [into, from] of [[SAM_CATALOG, soviet], [NATO_SAM_CATALOG, nato]] as const) {
    for (const k of Object.keys(into)) delete into[k];
    Object.assign(into, from);
  }
}

export const samSpecOf = (groundTypeId: string): SamSystemSpec | undefined => SAM_CATALOG[groundTypeId] ?? NATO_SAM_CATALOG[groundTypeId];

/** A launcher that only looks for heat: nothing for a warning receiver to hear or an anti-radar missile to home on. */
export const isSilentSam = (groundTypeId: string): boolean => samSpecOf(groundTypeId)?.guidanceMode === 'ir';

/** How far the missiles of this unit reach, metres: its own, or for a battery's radar those of the launchers it serves. 0 for anything else. */
export function samReachM(groundTypeId: string): number {
  const own = samSpecOf(groundTypeId);
  if (own) return own.maxRangeM;
  const served = [...Object.values(SAM_CATALOG), ...Object.values(NATO_SAM_CATALOG)]
    .filter((s) => s.requiresRadarType === groundTypeId || groundTypeId.startsWith(`${s.id}-`));
  return Math.max(0, ...served.map((s) => s.maxRangeM));
}
