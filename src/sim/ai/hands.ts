import type { AircraftSpec } from '../aircraft';
import { liftCoefficient } from '../aero';
import { atmosphere } from '../atmosphere';
import type { ControlInput } from '../controls';
import type { Simulation } from '../sim';
import { DEG, G0, Vec3, clamp } from '../vec';

// The AI pilot's "hands": turns an intention (go there, this fast, pulling no more than this) into stick and throttle for the same
// flight model the player flies (src/sim/sim.ts, assist on). It decides nothing about who to fight or where to go; that is the
// pilot's "head" (combat/fighterAi.ts today). It does look after the aircraft: it will not fly into the ground or let itself stall,
// whatever the head asks for.

export interface FlightIntent {
  /** World point to fly toward (metres). */
  aim: Vec3;
  /** Most g the pilot is prepared to pull for this. */
  maxG: number;
  /** Hold this true airspeed (m/s), or null to set `power` directly. */
  speedMs: number | null;
  /** Throttle when not holding a speed: 0 idle, 1 full dry (military) power, 2 full reheat. */
  power: number;
  /** Steep climbs and dives allowed (a fight), or gentle ones (cruising). */
  hard: boolean;
  /** Lowest height above the ground or sea the pilot will accept (m). */
  floorM: number;
  /**
   * Height above the floor (m) inside which he will not push over, only pull. 250 unless told otherwise; terrain following
   * asks for much less, or he would ride over every crest and never come down the other side.
   */
  pushBandM?: number;
  /**
   * The highest ground near a point, for looking ahead. Far from the player `groundAt` reads a smoothed map that shaves up to about
   * 80 m off sharp ridges, and the real ridge appears when its tile loads, a few seconds in front of him.
   */
  highestAt?: GroundFn;
  /** He may roll inverted and pull through: a split-S to a target behind and below, or to get down quickly. */
  mayInvert?: boolean;
}

export interface HandsState {
  /** Memory of the speed hold: the steady throttle demand it has settled on (0 to 2, as `power`). */
  speedI: number;
  /** True while pulling away from the ground, until it is safe again. */
  recovering: boolean;
  /** Part way through an inverted pull: rolling onto his back, then pulling. Absent or null when upright. */
  invert?: { phase: 'roll' | 'pull'; kind: 'split-s' | 'dive'; t: number; lowest: number } | null;
}

export const newHands = (): HandsState => ({ speedI: 0.7, recovering: false });

export type GroundFn = (x: number, y: number) => number;

/** Seconds ahead along the track at which the ground is sampled: close enough together that a sharp ridge cannot hide between two of them. */
const LOOK_S = [0.7, 1.4, 2.1, 2.8, 3.5, 4.3, 5.1, 6, 7, 8, 9, 10, 11.2, 12.4, 13.7, 15];

const wrapPi = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
};

/** Throttle demand (0 idle, 1 military, 2 full reheat) as a lever position for this aircraft. */
export function leverFor(spec: AircraftSpec, demand: number): number {
  const p = spec.propulsion;
  if (demand <= 1) return clamp(demand, 0, 1) * p.militaryDetent;
  return p.reheatDetent + clamp(demand - 1, 0, 1) * (1 - p.reheatDetent);
}

/** The true airspeed below which this aircraft, at this weight and height, can no longer hold level flight inside its AoA limit (m/s). */
export function stallSpeedMs(spec: AircraftSpec, massKg: number, altitudeM: number): number {
  const air = atmosphere(Math.max(0, altitudeM));
  const clMax = Math.max(0.4, liftCoefficient(spec, 0.3, spec.assist.alphaLimitDeg * DEG, 0));
  return Math.sqrt((2 * massKg * G0) / (air.density * spec.geometry.wingAreaM2 * clMax));
}

export function flyHands(sim: Simulation, intent: FlightIntent, hands: HandsState, groundAt: GroundFn, dt: number): ControlInput {
  const spec = sim.spec;
  const s = sim.state;
  const d = s.data;
  const as = spec.assist;

  const V = Math.max(40, Math.hypot(s.vel.x, s.vel.y, s.vel.z));
  const gamma = Math.asin(clamp(s.vel.z / V, -1, 1));
  const track = Math.hypot(s.vel.x, s.vel.y) > 1 ? Math.atan2(s.vel.x, s.vel.y) : d.heading;
  const phi = d.roll;
  const mass = sim.massKg;
  const weight = mass * G0;

  // ---- Where to point the flight path ----
  const dx = intent.aim.x - s.pos.x;
  const dy = intent.aim.y - s.pos.y;
  const dz = intent.aim.z - s.pos.z;
  const horiz = Math.hypot(dx, dy);
  const wantTrack = horiz > 1 ? Math.atan2(dx, dy) : track;
  const gammaMax = (intent.hard ? 45 : 10) * DEG;
  const gammaMin = (intent.hard ? -40 : -10) * DEG;
  let gammaDes = clamp(Math.atan2(dz, Math.max(horiz, intent.hard ? 150 : 1500)), gammaMin, gammaMax);

  // ---- What the wing and the airframe can give right now ----
  const clAlphaLimit = Math.max(0.3, liftCoefficient(spec, d.mach, as.alphaLimitDeg * DEG, 0));
  const nAero = (clAlphaLimit * d.qbar * spec.geometry.wingAreaM2) / weight;
  let nAvail = clamp(Math.min(intent.maxG, as.nzMax, 0.95 * nAero), 1.05, as.nzMax);

  // ---- Keep flying speed ----
  const vStall = stallSpeedMs(spec, mass, s.pos.z);
  let demandFloor = 0;
  if (V < 1.3 * vStall) {
    // Too slow to manoeuvre: unload, lower the nose and put the power on.
    gammaDes = Math.min(gammaDes, -6 * DEG);
    nAvail = Math.min(nAvail, 1.3);
    demandFloor = 2;
  } else if (V < 1.45 * vStall) {
    gammaDes = Math.min(gammaDes, 4 * DEG);
    demandFloor = 1;
  } else if (V < 1.7 * vStall) {
    gammaDes = Math.min(gammaDes, 10 * DEG);
  }
  // A slim delta bleeds speed fast in a hard turn: below about three times the stall speed, ease to a turn the engines can hold.
  if (spec.aero.inducedHard) nAvail = Math.min(nAvail, 2.2 + (as.nzMax - 2.2) * clamp((V / vStall - 2.6) / 1.0, 0, 1));
  // A cruising aircraft does not trade away its speed to climb.
  if (intent.speedMs !== null && gammaDes > 0) {
    const slack = clamp((V - 0.75 * intent.speedMs) / (0.15 * intent.speedMs), 0.25, 1);
    gammaDes *= slack;
  }

  // ---- Keep off the ground ----
  const speedH = Math.hypot(s.vel.x, s.vel.y);
  const ux = speedH > 1 ? s.vel.x / speedH : Math.sin(track);
  const uy = speedH > 1 ? s.vel.y / speedH : Math.cos(track);
  const under = Math.max(0, groundAt(s.pos.x, s.pos.y));
  const agl = s.pos.z - under;
  let peak = under;
  let needGamma = -Math.PI / 2;
  for (const t of LOOK_S) {
    const dist = V * t;
    const px = s.pos.x + ux * dist;
    const py = s.pos.y + uy * dist;
    const h = Math.max(0, groundAt(px, py), intent.highestAt ? intent.highestAt(px, py) : 0);
    if (h > peak) peak = h;
    // The climb needed to pass over this point with the floor to spare.
    needGamma = Math.max(needGamma, Math.atan2(h + intent.floorM - s.pos.z, dist));
  }
  const nPull = clamp(0.9 * nAero, 1.3, Math.min(as.nzMax, 6));
  // Height a recovery started now would still lose: while rolling upright, then in the pull itself.
  const rollMax = as.rollRateMaxDegPerS * DEG;
  const tRoll = Math.abs(phi) / Math.max(0.3, 0.6 * rollMax) + 0.8;
  let loss = 0;
  if (gamma < 0) {
    loss = -s.vel.z * tRoll + ((V * V) / (G0 * Math.max(0.3, nPull - Math.cos(gamma)))) * (1 - Math.cos(gamma));
  }
  const margin = s.pos.z - under - loss - intent.floorM * 0.6;
  const needClimb = Math.min(needGamma, 35 * DEG);
  const rising = needClimb > gamma + 12 * DEG;
  const threatAhead = rising && (agl < intent.floorM + 600 || s.pos.z < peak + intent.floorM + 450);
  if (margin < 0 || threatAhead) hands.recovering = true;
  else if (hands.recovering && margin > 60 && gamma >= Math.max(0, needClimb - 3 * DEG) && !rising) hands.recovering = false;

  // Never aim lower than clears the ground ahead.
  const floorGamma = Math.max(needGamma, Math.atan2(intent.floorM - agl, V * 5));
  if (gammaDes < floorGamma) gammaDes = Math.min(floorGamma, 35 * DEG);

  // ---- Turn and climb wanted, as a lift vector ----
  const trackErr = wrapPi(wantTrack - track);
  const cosG = Math.max(0.3, Math.cos(gamma));
  const maxLat = G0 * Math.sqrt(Math.max(0, nAvail * nAvail - 1));
  const gain = intent.hard ? 1.4 : 0.35;
  const aLatWant = clamp(trackErr * gain * V * cosG, -maxLat, maxLat);
  const gammaErr = gammaDes - gamma;
  const aVert = clamp(gammaErr * (intent.hard ? 1.2 : 0.5) * V, intent.hard ? -1.0 * G0 : -0.5 * G0, (nAvail - cosG) * G0);
  // Ordinary flying stays upright: keep a little lift upward, and push gently when a steeper dive is wanted (inverted pulls are below).
  const nearGround = agl < intent.floorM + (intent.pushBandM ?? 250);
  const lupMin = nearGround ? G0 * cosG : 0.15 * G0;
  const lup = clamp(G0 * cosG + aVert, lupMin, nAvail * G0);
  // Staying up comes first; the turn takes what is left.
  const latRoom = Math.sqrt(Math.max(0, (nAvail * G0) ** 2 - lup * lup));
  const lright = clamp(aLatWant, -latRoom, latRoom);
  let phiDes = Math.atan2(lright, lup);
  let nDes = Math.hypot(lright, lup) / G0;

  // ---- Rolling inverted ----
  // Height the pull from inverted would take from here, with a margin: he starts only with that much to spare, and gives up inside it.
  const nInv = clamp(Math.min(intent.maxG, 0.9 * nAero, as.nzMax), 0.8, 7);
  const pullLoss = (g: number): number => ((V * V) / (G0 * nInv)) * (1 + Math.cos(g)) * 1.15 + 200;
  const spare = Math.min(agl, s.pos.z - peak) - intent.floorM;
  if (!hands.invert && intent.mayInvert && intent.hard && !hands.recovering && demandFloor === 0 && Math.abs(phi) < 100 * DEG) {
    const wantDive = Math.atan2(dz, Math.max(horiz, 150));
    const behindBelow = Math.abs(trackErr) > 135 * DEG && dz < -500;
    const steepDive = Math.abs(trackErr) < 50 * DEG && wantDive - gamma < -30 * DEG && dz < -1200;
    // Fast, a split-S costs too much height and speed.
    if ((behindBelow || steepDive) && V < 4.2 * vStall && gamma > -20 * DEG && spare > pullLoss(gamma) + (behindBelow ? 0 : -0.3 * pullLoss(gamma))) {
      hands.invert = { phase: 'roll', kind: behindBelow ? 'split-s' : 'dive', t: 0, lowest: gamma };
    }
  }
  const inv = hands.invert;
  if (inv) {
    inv.t += dt;
    inv.lowest = Math.min(inv.lowest, gamma);
    const done = inv.kind === 'split-s'
      ? inv.lowest < -45 * DEG && gamma > -25 * DEG
      : gamma <= Math.max(gammaMin, Math.atan2(dz, Math.max(horiz, 150))) + 6 * DEG;
    // Height still needed to get level, whichever way up he is.
    const cosTerm = Math.abs(phi) > Math.PI * 0.5 || inv.lowest > -65 * DEG
      ? (1 + Math.cos(gamma))
      : (gamma < 0 ? (1 - Math.cos(gamma)) : 0);
    const need = cosTerm > 0 ? ((V * V) / (G0 * nInv)) * cosTerm * 1.2 + 200 : 0;
    if (done || inv.t > 20 || !intent.mayInvert || spare < need || needGamma > 5 * DEG) {
      hands.invert = null;
    } else {
      hands.recovering = false;
      if (inv.phase === 'roll' && (Math.abs(wrapPi(Math.PI - phi)) < 35 * DEG || gamma < -50 * DEG)) inv.phase = 'pull';
    }
  }

  if (hands.recovering) {
    phiDes = 0;
    const minRecoveryGamma = Math.max(needClimb, margin < 0 ? 8 * DEG : 0);
    nDes = gamma < minRecoveryGamma ? nPull : Math.min(nPull, 1.3);
  }

  let phiErr = wrapPi(phiDes - phi);
  // Onto his back first; once pulling, leave the wings alone (bank angle flips as the nose goes through the vertical).
  if (hands.invert) phiErr = hands.invert.phase === 'roll' ? wrapPi((phi >= 0 ? Math.PI : -Math.PI) - phi) : 0;
  const pCmd = clamp(3.0 * phiErr, -rollMax, rollMax);
  const roll = clamp(pCmd / Math.max(rollMax, 0.1), -1, 1);
  // Do not pull hard until the lift points roughly the right way.
  const align = clamp(Math.cos(Math.min(Math.abs(phiErr), Math.PI / 2)), 0, 1);
  const nIdle = clamp(cosG * Math.cos(phi), 0, 1);
  let nzCommand = nDes * align * align + nIdle * (1 - align * align);
  if (hands.invert) nzCommand = hands.invert.phase === 'pull' ? nInv : 0.2;

  // ---- Throttle ----
  let demand: number;
  let brake = false;
  if (intent.speedMs !== null) {
    const err = intent.speedMs - V;
    // Reheat only joins in when well short of the speed, or when dry power has proved not to be enough.
    const ceiling = err > 30 || hands.speedI >= 0.99 ? 2 : 1;
    hands.speedI = clamp(hands.speedI + 0.006 * err * dt, 0, ceiling);
    demand = clamp(hands.speedI + 0.04 * err, 0, ceiling);
    brake = err < -30 && demand <= 0.02;
  } else {
    demand = clamp(intent.power, 0, 2);
    hands.speedI = clamp(demand, 0, 1);
  }
  demand = Math.max(demand, demandFloor);
  if (hands.recovering && demandFloor === 0 && gamma < -10 * DEG && V > 2.5 * vStall) demand = Math.min(demand, 1);
  if (hands.invert) {
    // Throttled right back going down, or the speed runs away.
    demand = hands.invert.kind === 'split-s' ? 0.2 : 0.4;
    brake = V > 3 * vStall;
  }

  // In deep or high-altitude stalls where qbar/speed fade assisted nzCommand out, retain direct nose-down elevator authority.
  const pitchFallback = (V < as.fullAuthorityMs * 1.05 || d.qbar < 700)
    && (d.alpha > 0.7 * as.alphaLimitDeg * DEG || V < 1.15 * vStall)
    ? -0.6
    : 0;

  return {
    pitch: pitchFallback,
    roll,
    yaw: 0,
    throttle: leverFor(spec, demand),
    brake: 0,
    parkingBrake: false,
    gearDown: false,
    flapSetting: 0,
    speedBrake: brake,
    assist: true,
    nzCommand,
  };
}
