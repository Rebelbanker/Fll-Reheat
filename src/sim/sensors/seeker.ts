import { DEG, Vec3, add, clamp, cross, dot, length, normalize, scale } from '../vec';
import type { Band } from './transmission';

// The seeker: one small state machine shared by every sensor that follows a target (a missile's heat-seeker, a semi-active missile's
// radar receiver, a laser seeker, a pod camera, a radar's track). It is told, many times a second, what it can see from where it is now; it
// decides whether it is still following its target. Plan: claude/WEAPONS-PLAN.md section 4b.
//
// The rule that makes losing and regaining realistic: a 1980s seeker cannot search for a target after it has lost it. It keeps looking where
// the target should be (its eye held steady in space and moved on along the target's last known motion) and gets the target back only if the
// target reappears inside that small patch of sky.
//
// How decoys fool it (build CM1): a seeker of this era cannot tell two sources in its patch of sky apart. A spinning-reticle heat-seeker, or
// a radar's angle tracker inside its range and Doppler gates, steers for the middle of everything it sees there, weighted by how bright each
// is. A flare brighter than the engines drags that middle towards itself; as the flare falls behind, the fainter source drops out of the
// patch and the seeker is left on the flare. If the target is brighter, it is the flare that drops out. A decoy's weight is divided by the
// seeker's decoyRejection (its counter-countermeasures: 1 for none).

export type SeekerKind = 'ir' | 'sarh' | 'laser' | 'tv' | 'radar';

/** A seeker's numbers, from a weapon's (or radar's) data file. All estimated unless the file says otherwise. */
export interface SeekerSpec {
  kind: SeekerKind;
  band: Band;
  /** Width of the patch it looks at, degrees (full angle). */
  fovDeg: number;
  /**
   * How close together (degrees, full angle) two things must be for it to see them as one and steer for their middle. Default: the whole
   * patch (fovDeg), right for a heat-seeker; a search radar's patch is the whole sky but its beam is narrow.
   */
  beamDeg?: number;
  /** How far off the nose its eye can turn, degrees. */
  gimbalDeg: number;
  /** How fast its eye can turn, degrees per second. */
  trackRateDegS: number;
  /** How long it keeps looking where the target should be after losing it, seconds. */
  memoryS: number;
  /** How long a target must be seen again, strongly enough, before it counts as regained, seconds. */
  settleS: number;
  /** Signal-to-noise needed to lock (and to regain), and below which a held lock is lost. lose < acquire, so it does not flicker. */
  acquireSnr: number;
  loseSnr: number;
  /** Tracking jitter at the lose threshold, degrees (smaller when the signal is strong). */
  noiseDeg: number;
  /** Range (metres) at which the reference target gives a signal of 1 in clear air (infrared: heat 1; radar: 1 m2). */
  refRangeM: number;
  /** Heat-seekers: which parts of the target's heat it can see, how strongly the sun shows, how bright a decoy must be to pull it away. */
  ir?: { sees: { tailpipe: number; plume: number; skin: number }; sunSnr: number; sunConeDeg: number; decoyRejection: number; flareProofChance?: number };
  /**
   * Radars: the speed (towards the radar) below which a target over the ground hides in the ground echo, and the range limit. A Doppler radar
   * also tells things apart whose speeds towards it differ by more than dopplerGateMs; a pulse radar, things farther apart in range than
   * rangeGateM. Chaff moves with the air, so it only fools a Doppler radar when the target flies across the beam.
   * Optional 1980s low-altitude effects: clutterLossDb (SNR loss against surface clutter), multipathAltM/multipathNoiseDeg (angle jitter and
   * lobe fading near the ground/sea), and minAltM (hard minimum engagement floor).
   */
  radar?: {
    notchMs: number;
    clutterElevDeg: number;
    maxRangeM: number;
    heightM?: number;
    dopplerGateMs?: number;
    rangeGateM?: number;
    clutterLossDb?: number;
    multipathAltM?: number;
    multipathNoiseDeg?: number;
    minAltM?: number;
    /** How badly a jammer hurts this radar: 1 = the jammer's full strength (default), less for radars that resist it, 0 = not at all. */
    jamFactor?: number;
  };
}

export type SeekerMode = 'search' | 'tracking' | 'memory' | 'lost' | 'decoyed';

/** What the seeker could see of one thing this update. */
export interface SeekerObservation {
  /** What it is: the target's id, 'sun', 'flare:3'. */
  id: string;
  decoy: boolean;
  /** Unit vector from the seeker towards it, world axes. */
  dir: Vec3;
  rangeM: number;
  /** Signal-to-noise (0 when blocked). */
  snr: number;
  /** Why it cannot be seen at all: 'terrain', 'horizon', 'cloud', 'notch', 'multipath', 'range', 'aspect', or null. */
  blocked: string | null;
  /** Extra tracking angle jitter from low-altitude ground/sea multipath reflections, degrees. */
  multipathDeg?: number;
  /** Extra tracking angle jitter from active ECM jamming against a radar seeker, degrees. */
  jamJitterDeg?: number;
  /** Target engine afterburner setting [0..1] for throttle-aware IRCCM flare rejection. */
  irTargetReheat?: number;
  /** Target dry military engine throttle setting [0..1] for throttle-aware IRCCM flare rejection. */
  irTargetPower?: number;
}

export interface SeekerState {
  mode: SeekerMode;
  /** Where its eye looks, unit vector, world axes. */
  pointing: Vec3;
  /**
   * Where its error signal says the thing it follows is, this update (unit vector, world axes): the bright-weighted middle of what it sees in
   * its patch. Guidance steers on this. Equal to the target's direction when nothing else is there.
   */
  aim: Vec3;
  /** Estimated turn rate of the line to what it follows (rad/s, world axes): used to keep looking in the right place in memory. */
  rate: Vec3;
  /** What it follows now (the target, or a decoy), and what it was told to follow. */
  trackedId: string | null;
  targetId: string | null;
  /** Time in the current mode, seconds. */
  modeTimeS: number;
  /** How long the candidate it may lock has been seen (search, memory, lost). */
  settleS: number;
  candidateId: string | null;
  /** Plain-English reason for the latest change ('reacquired', 'terrain', 'cloud', 'memory ran out', ...). */
  reason: string;
  /** The signal of what it follows, latest update. */
  snr: number;
  /** Angle between the eye and the carrier's nose, degrees. */
  offBoresightDeg: number;
  /** Tracking jitter this update, degrees. */
  jitterDeg: number;
  /** How many times the mode has changed (tests use it to check there is no flicker). */
  changes: number;
}

export const angleBetween = (a: Vec3, b: Vec3): number => Math.acos(clamp(dot(a, b) / ((length(a) * length(b)) || 1), -1, 1));

/** Turn unit vector `v` towards `to` by at most `maxRad`. */
export function rotateTowards(v: Vec3, to: Vec3, maxRad: number): Vec3 {
  const ang = angleBetween(v, to);
  if (ang <= maxRad || ang < 1e-9) return normalize(to);
  const axis = cross(v, to);
  const n = length(axis);
  if (n < 1e-12) return v;
  return rotateAbout(v, scale(axis, 1 / n), maxRad);
}

/** Rotate `v` about unit `axis` by `ang` radians (Rodrigues). */
export function rotateAbout(v: Vec3, axis: Vec3, ang: number): Vec3 {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const kxv = cross(axis, v);
  const kdv = dot(axis, v);
  return normalize(add(add(scale(v, c), scale(kxv, s)), scale(axis, kdv * (1 - c))));
}

export function newSeeker(boresight: Vec3, targetId: string | null): SeekerState {
  return {
    mode: 'search', pointing: normalize(boresight), aim: normalize(boresight), rate: { x: 0, y: 0, z: 0 }, trackedId: null, targetId, modeTimeS: 0, settleS: 0,
    candidateId: null, reason: 'searching', snr: 0, offBoresightDeg: 0, jitterDeg: 0, changes: 0,
  };
}

/** Tracking jitter for a signal: the spec's figure at the lose threshold, shrinking with stronger signal down to a terminal glint floor. */
export function trackingJitterDeg(spec: SeekerSpec, snr: number): number {
  return spec.noiseDeg * Math.max(0.35, Math.sqrt(spec.loseSnr / Math.max(snr, spec.loseSnr * 0.05)));
}

/**
 * Effective IR flare rejection factor combining baseline seeker IRCCM with live target throttle state.
 * Keeping afterburners lit boosts modern IRCCM discrimination (AIM-9L/R-73); chopping toward idle cuts it.
 * Dry military cruise (reheat === 0, power >= 0.45) stays at exact baseline `decoyRejection`.
 */
export function effectiveIrDecoyRejection(spec: SeekerSpec, targetObs?: SeekerObservation): number {
  if (spec.kind !== 'ir' || !spec.ir) return 1;
  const baseRej = spec.ir.decoyRejection;
  if (!targetObs || (targetObs.irTargetReheat === undefined && targetObs.irTargetPower === undefined)) {
    return baseRej;
  }
  const reheat = clamp(targetObs.irTargetReheat ?? 0, 0, 1);
  const power = clamp(targetObs.irTargetPower ?? 0.85, 0, 1);
  if (baseRej <= 1.05) {
    return baseRej * (1 + reheat * 0.15);
  }
  if (reheat > 0.05) {
    return baseRej * (1 + reheat * (baseRej - 1) * 2.4);
  }
  if (power < 0.45) {
    return baseRej * (0.55 + 0.45 * clamp(power / 0.45, 0, 1));
  }
  return baseRej;
}

export interface SeekerStepOptions {
  /** Held on the carrier's nose until it locks (a missile on the rail before the pilot uncages it). */
  caged?: boolean;
  /** When lost, go back to the nose and search again (a seeker still on the rail). A missile in flight does not. */
  recage?: boolean;
}

function setMode(s: SeekerState, mode: SeekerMode, reason: string): void {
  if (s.mode !== mode) s.changes++;
  s.mode = mode;
  s.reason = reason;
  s.modeTimeS = 0;
  s.settleS = 0;
  s.candidateId = null;
}

/**
 * Advance the seeker by `dt` seconds. `obs` is what it could see this update (its target, plus any decoys); `boresight` is the carrier's nose
 * (unit, world axes). Mutates and returns the state.
 */
export function stepSeeker(spec: SeekerSpec, s: SeekerState, obs: SeekerObservation[], boresight: Vec3, dt: number, opts: SeekerStepOptions = {}): SeekerState {
  const halfFov = (spec.fovDeg / 2) * DEG;
  const gimbal = spec.gimbalDeg * DEG;
  const maxTurn = spec.trackRateDegS * DEG * dt;
  const inView = (o: SeekerObservation) => angleBetween(s.pointing, o.dir) <= halfFov && angleBetween(boresight, o.dir) <= gimbal;
  const seen = (o: SeekerObservation, thr: number) => o.blocked === null && o.snr >= thr;
  const why = (o: SeekerObservation | undefined): string =>
    !o ? 'gone' : o.blocked ?? (o.snr < spec.loseSnr ? 'weak signal' : !inView(o) ? 'outside view' : 'lost');

  const primaryRealObs = obs.find((x) => !x.decoy && x.blocked === null && x.snr > 0);
  const effRej = effectiveIrDecoyRejection(spec, primaryRealObs);

  // Look for something to lock: the strongest thing in view above the lock threshold, which must stay there for the settling time.
  const lockCandidate = (): SeekerObservation | null => {
    let best: SeekerObservation | null = null;
    for (const o of obs) {
      if (!seen(o, spec.acquireSnr) || !inView(o)) continue;
      // While reacquiring after a loss, the real target wins over a decoy of similar strength.
      const score = o.decoy ? o.snr : o.snr * effRej;
      const bestScore = best ? (best.decoy ? best.snr : best.snr * effRej) : -1;
      if (score > bestScore) best = o;
    }
    return best;
  };
  const trySettle = (onLock: (o: SeekerObservation) => void) => {
    const c = lockCandidate();
    if (!c) {
      s.settleS = 0;
      s.candidateId = null;
      return;
    }
    if (c.id !== s.candidateId) {
      s.candidateId = c.id;
      s.settleS = 0;
    }
    s.settleS += dt;
    if (s.settleS >= spec.settleS - 1e-9) onLock(c);
  };
  const lockOn = (o: SeekerObservation, reason: string) => {
    s.trackedId = o.id;
    s.aim = o.dir;
    s.pointing = rotateTowards(s.pointing, o.dir, Math.max(maxTurn, halfFov));
    s.rate = { x: 0, y: 0, z: 0 };
    setMode(s, o.decoy ? 'decoyed' : 'tracking', o.decoy ? o.id.split(':')[0]! : reason);
    s.snr = o.snr;
  };

  s.modeTimeS += dt;
  switch (s.mode) {
    case 'search': {
      if (opts.caged !== false) s.pointing = normalize(boresight);
      trySettle((o) => lockOn(o, 'locked'));
      break;
    }
    case 'tracking':
    case 'decoyed': {
      // Everything it cannot tell apart from what it follows: what it can see inside its beam around where it looks (a radar's range and
      // Doppler gates were applied when it looked; anything it can tell apart arrives blocked). The thing it follows may have moved a little
      // beyond the edge since the last look.
      const blendHalf = ((spec.beamDeg ?? spec.fovDeg) / 2) * DEG;
      const weight = (x: SeekerObservation) => (x.decoy ? x.snr / effRej : x.snr);
      const blend = obs.filter((x) => {
        if (x.blocked !== null || x.snr <= 0) return false;
        const terminalMargin = (!x.decoy && x.id === s.trackedId && x.rangeM < 260)
          ? Math.min(8 * DEG, (1 - x.rangeM / 260) * 8 * DEG)
          : 0;
        const cap = blendHalf + (x.id === s.trackedId ? maxTurn + terminalMargin : 0);
        return angleBetween(s.pointing, x.dir) <= cap;
      });
      const total = blend.reduce((a, x) => a + x.snr, 0);
      if (blend.length === 0 || total < spec.loseSnr) {
        const o = obs.find((x) => x.id === s.trackedId);
        s.snr = o?.snr ?? 0;
        setMode(s, 'memory', s.mode === 'decoyed' ? 'decoy faded' : why(o));
        break;
      }
      let sum: Vec3 = { x: 0, y: 0, z: 0 };
      let decoyWeight = 0;
      let realWeight = 0;
      let bestDecoy: SeekerObservation | null = null;
      let bestReal: SeekerObservation | null = null;
      for (const x of blend) {
        sum = add(sum, scale(x.dir, weight(x)));
        if (x.decoy) {
          decoyWeight += weight(x);
          if (!bestDecoy || weight(x) > weight(bestDecoy)) bestDecoy = x;
        } else {
          realWeight += weight(x);
          if (!bestReal || weight(x) > weight(bestReal)) bestReal = x;
        }
      }
      // The decoys in its patch count together (it cannot tell them apart from each other either): a salvo of flares or a few chaff cartridges
      // can outweigh a target that each one alone could not.
      const best = (decoyWeight > realWeight ? bestDecoy : bestReal) ?? blend[0]!;
      s.aim = length(sum) > 1e-12 ? normalize(sum) : best.dir;
      // Follow that middle. The turn rate of the line is filtered, so memory keeps looking in a sensible place.
      const before = s.pointing;
      const terminalSlewBoost = (!best.decoy && best.id === s.trackedId && best.rangeM < 220)
        ? 1 + (1 - best.rangeM / 220) * 1.1
        : 1;
      s.pointing = rotateTowards(s.pointing, s.aim, maxTurn * terminalSlewBoost);
      const turn = cross(before, s.pointing);
      const k = clamp(dt / 0.25, 0, 1);
      s.rate = add(scale(s.rate, 1 - k), scale(turn, k / Math.max(dt, 1e-6)));
      s.snr = total;
      const extraDeg = blend.reduce((m, x) => Math.max(m, Math.hypot(x.multipathDeg ?? 0, x.jamJitterDeg ?? 0)), 0);
      s.jitterDeg = Math.hypot(trackingJitterDeg(spec, total), extraDeg);
      if (angleBetween(boresight, s.pointing) > gimbal) {
        setMode(s, 'lost', 'gimbal limit');
        break;
      }
      // What it is on now: the decoys outweighing the target pull it away (it is on the strongest of them); the target outweighing them again
      // (the flare has dropped out of the patch or burnt down) brings it back.
      s.trackedId = best.id;
      if (best.decoy && s.mode === 'tracking') setMode(s, 'decoyed', best.id.split(':')[0]!);
      else if (!best.decoy && s.mode === 'decoyed') setMode(s, 'tracking', 'back on target');
      break;
    }
    case 'memory': {
      // Keep looking where it should be: the eye moves on at the last measured turn rate.
      const w = length(s.rate);
      if (w > 1e-9) s.pointing = rotateAbout(s.pointing, scale(s.rate, 1 / w), Math.min(w * dt, maxTurn));
      if (angleBetween(boresight, s.pointing) > gimbal) {
        setMode(s, 'lost', 'gimbal limit');
        break;
      }
      const lostReason = s.reason;
      trySettle((o) => lockOn(o, 'reacquired'));
      if (s.mode === 'memory' && s.modeTimeS > spec.memoryS) setMode(s, 'lost', `memory ran out (${lostReason})`);
      else if (s.mode === 'memory') s.reason = lostReason;
      break;
    }
    case 'lost': {
      if (opts.recage) {
        setMode(s, 'search', 'searching');
        s.pointing = normalize(boresight);
        break;
      }
      // The eye stays where it was (held steady in space); something that happens to wander into it can still be locked.
      const lostReason = s.reason;
      trySettle((o) => lockOn(o, 'reacquired by chance'));
      if (s.mode === 'lost') s.reason = lostReason;
      break;
    }
  }
  s.offBoresightDeg = angleBetween(boresight, s.pointing) / DEG;
  return s;
}
