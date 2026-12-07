// Single-aircraft measurements of today's AI: how far each type spots things, and how it flies. Speeds and fuel in the second table are
// what the AI pilot actually reaches in the flight model; `perf.ts` works out what the aeroplane itself could do.
import { aircraftById } from '../../src/data/aircraft';
import {
  atmosphere, createFighterAi, fighterAiSpecFor, selectFighterTarget, stepFighterAi,
  type FighterAiState, type FighterAiStepInput, type FighterTargetCandidate, type Vec3,
} from '../../src/sim';
import { kt } from './common';

export const FIGHTER_TYPES = ['yak-38', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31', 'lightning-f6', 'f-15c', 'f-4j', 'tornado-f3', 'sea-harrier'];

function fighter(typeId: string, pos: Vec3, speedMs: number): FighterAiState {
  return createFighterAi({ ...pos }, 0, speedMs, { ...pos }, false, fighterAiSpecFor(typeId)!, aircraftById(typeId));
}

// ---- Spotting ----

export interface SightGeometry {
  id: string;
  label: string;
  ownAltM: number;
  targetAltM: number;
  /** Where the target is from the fighter (which heads north): 0 ahead, 90 right, 180 behind. */
  bearingDeg: number;
  /** The target's heading: 180 is straight at a fighter that has it ahead. */
  targetHeadingDeg: number;
}

export const SIGHT_GEOMETRIES: SightGeometry[] = [
  { id: 'head-on', label: 'Ahead, coming at it, both 5,000 m', ownAltM: 5000, targetAltM: 5000, bearingDeg: 0, targetHeadingDeg: 180 },
  { id: 'tail', label: 'Ahead, flying away, both 5,000 m', ownAltM: 5000, targetAltM: 5000, bearingDeg: 0, targetHeadingDeg: 0 },
  { id: 'beam', label: '45° right, crossing, both 5,000 m', ownAltM: 5000, targetAltM: 5000, bearingDeg: 45, targetHeadingDeg: 270 },
  { id: 'look-down', label: 'Target at 60 m, fighter at 5,000 m, head-on', ownAltM: 5000, targetAltM: 60, bearingDeg: 0, targetHeadingDeg: 180 },
  { id: 'low-low', label: 'Both 150 m, head-on', ownAltM: 150, targetAltM: 150, bearingDeg: 0, targetHeadingDeg: 180 },
  { id: 'behind', label: 'Directly behind, same height', ownAltM: 5000, targetAltM: 5000, bearingDeg: 180, targetHeadingDeg: 0 },
];

export interface SightResult { type: string; geometry: string; rangeKm: number; by: string }

/** The farthest range (searched inwards in 250 m steps) at which a fighter with no controller picks up a silent TSR-2. */
export function spotting(typeId: string, g: SightGeometry): SightResult {
  const tsr2 = aircraftById('tsr2');
  const rcsM2 = tsr2.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5;
  const visualAreaM2 = tsr2.signatures?.visual?.presentedAreaM2?.side;
  const ai = fighter(typeId, { x: 0, y: 0, z: g.ownAltM }, 260);
  ai.radarEmitting = true;
  const b = (g.bearingDeg * Math.PI) / 180;
  const h = (g.targetHeadingDeg * Math.PI) / 180;
  for (let r = 150_000; r >= 250; r -= 250) {
    const c: FighterTargetCandidate = {
      id: 't', name: 'TSR-2', pos: { x: Math.sin(b) * r, y: Math.cos(b) * r, z: g.targetAltM },
      vel: { x: Math.sin(h) * 280, y: Math.cos(h) * 280, z: 0 }, inReheat: false, rcsM2, ecmDb: 0,
      isFighter: false, isPlayer: true, isHighValue: true, visualAreaM2,
    };
    const seen = selectFighterTarget(ai, [c], { hostilitiesOpen: true, los: null, groundAt: () => 0, sunDir: { x: 0.4, y: 0.5, z: 0.75 } });
    if (seen) return { type: typeId, geometry: g.id, rangeKm: r / 1000, by: seen.detectedBy };
  }
  return { type: typeId, geometry: g.id, rangeKm: 0, by: 'not seen' };
}

// ---- What the AI pilot makes of the aeroplane ----

export interface PerfResult {
  type: string;
  /** Fastest speed reached while chasing a contact at the same height for five minutes, true airspeed. */
  lowKt: number;
  highKt: number;
  highMach: number;
  chaseBurnKgMin: number;
  /** Furthest it strayed from the height it was chasing at, once settled (m). */
  lowStrayM: number;
  highStrayM: number;
  /** Speed while patrolling with nothing to chase, one to two minutes in. */
  cruiseKt: number;
  cruiseBurnKgMin: number;
  startFuelKg: number;
  enduranceMin: number;
  breakTurnDegS: number;
  breakSpeedLostKt: number;
  climbMs: number;
}

const base = (): Omit<FighterAiStepInput, 'playerPos' | 'playerVel' | 'gciVector' | 'hasHostileTarget'> => ({
  dt: 0.1, hostilitiesOpen: true, playerInReheat: false, playerAlive: true, carrierPos: null,
  missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1.0,
});

/** One step chasing a controller's contact that stays the same distance ahead. Home moves with it, so the leash never pulls it back. */
function chaseStep(ai: FighterAiState, targetAltM: number, aheadM: number): void {
  ai.homePos = { ...ai.pos };
  const pos = { x: ai.pos.x, y: ai.pos.y + aheadM, z: targetAltM };
  const vel = { x: 0, y: 200, z: 0 };
  stepFighterAi(ai, {
    ...base(), playerPos: pos, playerVel: vel, hasHostileTarget: true,
    gciVector: {
      targetId: 't', targetName: 't', isPlayer: true, targetPos: pos, targetVel: vel, interceptPos: pos,
      detectedByName: 'lab', radarName: 'lab', fresh: true, intruderDistFromAnchorM: aheadM,
    },
  });
}

function levelSpeed(typeId: string, altM: number): { kt: number; mach: number; burn: number; strayM: number } {
  const ai = fighter(typeId, { x: 0, y: 0, z: altM }, altM > 5000 ? 270 : 220);
  const fuel0 = ai.fuelKg;
  let top = 0;
  let burn = 0;
  let stray = 0;
  for (let i = 0; i < 3000; i++) {
    ai.fuelKg = fuel0;
    chaseStep(ai, altM, 60_000);
    burn += fuel0 - ai.fuelKg;
    top = Math.max(top, ai.speedMs);
    if (i > 300) stray = Math.max(stray, Math.abs(ai.pos.z - altM));
  }
  return { kt: kt(top), mach: top / atmosphere(altM).soundSpeed, burn: (burn / 300) * 60, strayM: stray };
}

export function performance(typeId: string): PerfResult {
  const low = levelSpeed(typeId, 150);
  const high = levelSpeed(typeId, 9000);

  // Patrolling with nothing to chase.
  const cap = fighter(typeId, { x: 0, y: 0, z: 5000 }, 220);
  const startFuelKg = cap.fuelKg;
  const idle = { ...base(), playerPos: { x: 0, y: 900_000, z: 5000 }, playerVel: { x: 0, y: 0, z: 0 }, hasHostileTarget: false, gciVector: null };
  for (let i = 0; i < 600; i++) stepFighterAi(cap, idle);
  const before = cap.fuelKg;
  let speed = 0;
  for (let i = 0; i < 600; i++) { stepFighterAi(cap, idle); speed += cap.speedMs; }
  const cruiseBurn = before - cap.fuelKg;

  // A break turn against a missile from behind.
  const br = fighter(typeId, { x: 0, y: 0, z: 1500 }, 400 * 0.514444);
  const v0 = br.speedMs;
  let turned = 0;
  let hdg = br.headingRad;
  for (let i = 0; i < 60; i++) {
    stepFighterAi(br, {
      ...base(), playerPos: { x: 0, y: -3000, z: 1500 }, playerVel: { x: 0, y: 250, z: 0 }, hasHostileTarget: true, gciVector: null,
      missileThreatClosing: true, missileThreatPos: { x: br.pos.x + 200, y: br.pos.y - 3000, z: br.pos.z },
    });
    turned += Math.abs(Math.atan2(Math.sin(br.headingRad - hdg), Math.cos(br.headingRad - hdg)));
    hdg = br.headingRad;
  }

  // Climbing after a contact far above.
  const cl = fighter(typeId, { x: 0, y: 0, z: 500 }, 250);
  const fuelC = cl.fuelKg;
  let climb = 0;
  let z = cl.pos.z;
  for (let i = 0; i < 1200; i++) {
    cl.fuelKg = fuelC;
    chaseStep(cl, 12_000, 20_000);
    if (i % 10 === 9) { climb = Math.max(climb, cl.pos.z - z); z = cl.pos.z; }
  }

  return {
    type: typeId, lowKt: low.kt, highKt: high.kt, highMach: high.mach, chaseBurnKgMin: low.burn, lowStrayM: low.strayM, highStrayM: high.strayM,
    cruiseKt: kt(speed / 600), cruiseBurnKgMin: cruiseBurn, startFuelKg, enduranceMin: cruiseBurn > 0 ? startFuelKg / cruiseBurn : 0,
    breakTurnDegS: (turned * 180) / Math.PI / 6, breakSpeedLostKt: kt(v0 - br.speedMs), climbMs: climb,
  };
}
