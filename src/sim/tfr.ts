import type { AircraftSpec } from './aircraft';
import { holdLoadFactor, type ControlInput } from './controls';
import type { SimState } from './sim';
import { DEG, G0, clamp } from './vec';

// Terrain following (build W1): the TSR-2's party piece. A forward-looking radar measures the ground ahead along the path the aircraft is about
// to fly, and the autopilot flies the pitch axis so the jet rides the terrain at a set clearance: it climbs the ski-toe ahead of a ridge, goes
// over the top and drops down the far side. The pilot keeps the roll, the rudder and the throttle (and so steers).
//
// How it works, in plain terms:
//  1. Every fifth of a second it samples the ground height along the path the jet will follow (curving if the jet is banked), at points from
//     a few hundred metres out to about 14 seconds ahead, taking the highest of the centre and a point 100 m either side.
//  2. For each point it works out the climb angle that would clear it by the chosen clearance, a little early (the "lead"), because the jet
//     takes a second or two to start pulling. The steepest of these is the wanted flight-path angle, limited by the ride setting.
//  3. It turns the difference between the wanted and the actual flight-path angle into a load factor, and the load factor into a stick position
//     relative to "hold the flight path" (the assist's own reference), so the existing flight control system does the flying.
//  4. As a last resort, if even a full pull from now would not clear the ground, it shows FLY UP and pulls hard.
//
// None of the numbers come from a TSR-2 manual: the real set was a tangle of 1960s analogue electronics and the aircraft never entered service.
// They are plausible stand-ins for a 1980s update (claude/BUILD-W1-tfr-and-bombing.md says which are guesses). Pure TypeScript, deterministic.

export const TFR_CLEARANCES_FT = [100, 200, 500, 1000] as const;
export type TfrRide = 'soft' | 'medium' | 'hard';
export const TFR_RIDES: readonly TfrRide[] = ['soft', 'medium', 'hard'];

/** Lowest indicated airspeed it will work at (knots): below this the aircraft cannot pull the loads a ridge needs. */
export const TFR_MIN_CAS_KT = 250;

const KT = 0.514444;
const FT = 0.3048;

interface RideSpec {
  /** Steepest climb and dive it will command, degrees. */
  climbMaxDeg: number;
  diveMaxDeg: number;
  /** Load-factor limits (g) while it is flying. */
  nMax: number;
  nMin: number;
  /** How quickly it closes on the wanted flight-path angle (seconds). */
  tauS: number;
  /** How early it starts to pull for a rise ahead (seconds of flying). */
  leadS: number;
}

export const TFR_RIDE: Record<TfrRide, RideSpec> = {
  soft: { climbMaxDeg: 14, diveMaxDeg: 5, nMax: 2.2, nMin: 0.4, tauS: 2.0, leadS: 2.6 },
  medium: { climbMaxDeg: 22, diveMaxDeg: 8, nMax: 3.2, nMin: 0.0, tauS: 1.4, leadS: 1.9 },
  hard: { climbMaxDeg: 30, diveMaxDeg: 12, nMax: 4.2, nMin: -0.5, tauS: 1.0, leadS: 1.3 },
};

/** Load factor the "fly up" pull asks for, and the climb angle it settles at. */
const FLY_UP_N = 4.6;
const FLY_UP_GAMMA = 35 * DEG;

export type TfrMode = 'off' | 'standby' | 'on' | 'flyup';

/** How many points the radar scan has, and how often it is redone (seconds). */
const SAMPLES = 36;
const SCAN_EVERY_S = 0.2;
/** The scan looks this many metres either side of the path. */
const SCAN_WIDTH_M = 100;

/** Effective Ku-band TFR look-ahead range (m), degraded in heavy rain/snow clutter. */
export function tfrEffectiveRangeM(speedMs: number, precip = 0): number {
  const base = clamp(speedMs * 14, 3500, 9000);
  const rainFactor = 1 / (1 + 1.5 * clamp(precip, 0, 1));
  return Math.max(2200, base * rainFactor);
}

/**
 * Line-of-sight radar shadow masking for terrain-following scans:
 * valleys hidden behind a ridge crest are masked at the grazing ray (or crest height when looking up)
 * until the aircraft crests the ridge or a taller distant peak rises above the grazing line.
 */
export function applyTfrRadarShadow(
  altM: number,
  dists: Float32Array,
  rawHeights: Float32Array,
  outHeights: Float32Array,
  outShadowed?: Uint8Array,
): number {
  let maxSlope = -Infinity;
  let crestH = 0;
  let shadowedCount = 0;
  for (let i = 0; i < dists.length; i++) {
    const d = Math.max(1, dists[i]!);
    const hRaw = Math.max(0, rawHeights[i]!);
    const slope = (hRaw - altM) / d;
    if (slope >= maxSlope) {
      maxSlope = slope;
      crestH = hRaw;
      outHeights[i] = hRaw;
      if (outShadowed) outShadowed[i] = 0;
    } else {
      shadowedCount++;
      if (outShadowed) outShadowed[i] = 1;
      const rayH = altM + maxSlope * d;
      outHeights[i] = Math.max(0, maxSlope <= 0 ? rayH : crestH);
    }
  }
  return shadowedCount;
}

export class TerrainFollower {
  /** The pilot's TFR switch. When on but not allowed to work yet (gear down, too slow) it waits in standby. */
  switchOn = false;
  clearanceIdx = 2;
  ride: TfrRide = 'medium';
  /** What it is doing now, and when it is waiting, why. */
  mode: TfrMode = 'off';
  reason = '';
  /** The flight-path angle it is asking for, radians (for the displays). */
  gammaCmd = 0;
  /** The lowest the jet is forecast to be above the ground in the next few seconds (m), for the displays and the tests. */
  forecastClearanceM = Infinity;
  /** Current Ku-band radar look-ahead range (m) after precipitation attenuation. */
  effectiveRangeM = 9000;
  /** True when heavy precipitation reduces TFR look-ahead range. */
  rainDegraded = false;
  /** Number of scan samples currently in radar shadow behind terrain crests. */
  shadowedCount = 0;

  private notices: string[] = [];
  private quietEngage = false;
  private stick = 0;
  private sinceScan = 1e9;
  private dist = new Float32Array(SAMPLES);
  private rawHeight = new Float32Array(SAMPLES);
  private height = new Float32Array(SAMPLES);
  private shadowed = new Uint8Array(SAMPLES);
  private flyUpHold = 0;
  private gammaHold = 0;

  get clearanceFt(): number { return TFR_CLEARANCES_FT[this.clearanceIdx]!; }
  get clearanceM(): number { return this.clearanceFt * FT; }

  /** True while it is steering the pitch axis. */
  get active(): boolean { return this.mode === 'on' || this.mode === 'flyup'; }

  takeNotice(): string | null { return this.notices.shift() ?? null; }

  toggle(): string {
    this.switchOn = !this.switchOn;
    if (!this.switchOn) {
      this.reset();
      return 'Terrain following OFF';
    }
    return `Terrain following ON, ${this.clearanceFt} ft ${this.ride} ride`;
  }

  /** `quiet`: no "engaged" message, for a caller that tells the pilot himself. */
  setSwitch(on: boolean, quiet = false): void {
    if (on !== this.switchOn) this.toggle();
    this.quietEngage = on && quiet;
  }

  cycleClearance(): string {
    this.clearanceIdx = (this.clearanceIdx + 1) % TFR_CLEARANCES_FT.length;
    return `TFR clearance ${this.clearanceFt} ft`;
  }

  cycleRide(): string {
    this.ride = TFR_RIDES[(TFR_RIDES.indexOf(this.ride) + 1) % TFR_RIDES.length]!;
    return `TFR ride ${this.ride}`;
  }

  /** Put it back to rest (switch off, no demand). */
  reset(): void {
    this.mode = 'off';
    this.reason = '';
    this.stick = 0;
    this.gammaCmd = 0;
    this.gammaHold = 0;
    this.flyUpHold = 0;
    this.sinceScan = 1e9;
    this.forecastClearanceM = Infinity;
    this.effectiveRangeM = 9000;
    this.rainDegraded = false;
    this.shadowedCount = 0;
  }

  /** Why it cannot work right now, or null when it can. */
  private inhibit(s: SimState, input: ControlInput): string | null {
    if (s.crashed) return 'CRASHED';
    if (s.data.weightOnWheels) return 'ON GROUND';
    if (s.gearPos > 0.05 || input.gearDown) return 'GEAR DOWN';
    if (s.flapPos > 0.1) return 'FLAPS';
    if (!input.assist) return 'ASSIST OFF';
    if (s.data.cas < TFR_MIN_CAS_KT * KT) return `BELOW ${TFR_MIN_CAS_KT} KT`;
    return null;
  }

  /** Redo the scan: ground heights along the path the jet will follow, masked for radar shadow and rain attenuation. */
  private scan(s: SimState, groundAt: (x: number, y: number) => number, speed: number, precip: number): void {
    const vh = Math.hypot(s.vel.x, s.vel.y);
    const track = vh > 5 ? Math.atan2(s.vel.x, s.vel.y) : s.data.heading;
    const turnRate = clamp((G0 * Math.tan(clamp(s.data.roll, -1.2, 1.2))) / Math.max(speed, 80), -0.12, 0.12);
    const rangeM = tfrEffectiveRangeM(speed, precip);
    this.effectiveRangeM = rangeM;
    let x = s.pos.x;
    let y = s.pos.y;
    let d = 0;
    for (let i = 0; i < SAMPLES; i++) {
      // Closer samples are denser: the next few seconds matter most.
      const dNext = rangeM * Math.pow((i + 1) / SAMPLES, 1.4);
      const step = dNext - d;
      const heading = track + (turnRate * (d + step / 2)) / Math.max(speed, 80);
      x += Math.sin(heading) * step;
      y += Math.cos(heading) * step;
      d = dNext;
      const px = Math.cos(heading) * SCAN_WIDTH_M;
      const py = -Math.sin(heading) * SCAN_WIDTH_M;
      this.dist[i] = d;
      this.rawHeight[i] = Math.max(0, groundAt(x, y), groundAt(x + px, y + py), groundAt(x - px, y - py));
    }
    this.shadowedCount = applyTfrRadarShadow(s.pos.z, this.dist, this.rawHeight, this.height, this.shadowed);
  }

  /** The wanted flight-path angle (radians): the steepest line that clears every point ahead by the clearance. */
  private wantedGamma(s: SimState, lead: RideSpec, speed: number, groundHere: number): number {
    const clr = this.clearanceM;
    const alt = s.pos.z;
    let need = Math.atan2(groundHere + clr - alt, speed * 3);
    for (let i = 0; i < SAMPLES; i++) {
      const eff = Math.max(this.dist[i]! - speed * lead.leadS, speed * 1.0);
      need = Math.max(need, Math.atan2(this.height[i]! + clr - alt, eff));
    }
    return clamp(need, -lead.diveMaxDeg * DEG, lead.climbMaxDeg * DEG);
  }

  /**
   * What would happen if the pilot pulled as hard as the jet can from this instant: the lowest height above the scanned ground on the way
   * (metres). If it is under a third of the clearance, the pull is already too late for a gentle recovery.
   */
  private fullPullClearance(s: SimState, speed: number): number {
    let z = s.pos.z;
    let gamma = s.data.gamma;
    let along = 0;
    let worst = Infinity;
    const dt = 0.2;
    for (let t = 0; t < 14; t += dt) {
      if (t > 0.3 && gamma < FLY_UP_GAMMA) gamma = Math.min(FLY_UP_GAMMA, gamma + ((G0 * (FLY_UP_N - Math.cos(gamma))) / speed) * dt);
      z += speed * Math.sin(gamma) * dt;
      along += speed * Math.cos(gamma) * dt;
      // The scanned ground at this distance (first sample at or beyond it).
      let h = this.height[SAMPLES - 1]!;
      for (let i = 0; i < SAMPLES; i++) if (this.dist[i]! >= along) { h = this.height[i]!; break; }
      if (along > this.dist[SAMPLES - 1]!) break;
      worst = Math.min(worst, z - h);
    }
    return worst;
  }

  /**
   * One simulation step. Takes the pilot's input and returns the input to fly: the same, with the pitch stick replaced while the autopilot
   * is working. `groundAt` gives the ground height (m above sea level) at a place; `precip` (0..1) attenuates Ku-band radar look-ahead.
   */
  step(s: SimState, _spec: AircraftSpec, groundAt: (x: number, y: number) => number, input: ControlInput, dt: number, precip = 0): ControlInput {
    if (!this.switchOn) {
      if (this.mode !== 'off') this.reset();
      return input;
    }
    // The pilot takes over by moving the stick (the same rule as the autopilot in Strike Fighters 2).
    if (this.active && Math.abs(input.pitch) > 0.12) {
      this.switchOn = false;
      this.reset();
      this.notices.push('Terrain following OFF: pilot input');
      return input;
    }
    const block = this.inhibit(s, input);
    if (block) {
      if (this.active) this.notices.push(`Terrain following standby: ${block.toLowerCase()}`);
      this.mode = 'standby';
      this.reason = block;
      this.stick = 0;
      this.sinceScan = 1e9;
      this.gammaHold = s.data.gamma;
      return input;
    }
    if (!this.active) {
      if (!this.quietEngage) this.notices.push(`Terrain following engaged, ${this.clearanceFt} ft`);
      this.quietEngage = false;
      this.stick = 0;
      this.gammaHold = s.data.gamma;
    }
    this.reason = '';

    const ride = TFR_RIDE[this.ride];
    const speed = Math.max(Math.hypot(s.vel.x, s.vel.y, s.vel.z), 60);
    this.rainDegraded = precip > 0.35;
    this.sinceScan += dt;
    if (this.sinceScan >= SCAN_EVERY_S) {
      this.sinceScan = 0;
      this.scan(s, groundAt, speed, precip);
      const forecast = this.fullPullClearance(s, speed);
      this.forecastClearanceM = forecast;
      // Fly-up: even a full pull from now would leave less than a third of the set clearance (never less than 30 m to ask for).
      if (forecast < Math.max(30, this.clearanceM / 3)) this.flyUpHold = 1.5;
    }
    this.flyUpHold = Math.max(0, this.flyUpHold - dt);

    // The wanted flight-path angle rises at once and falls slowly (so the jet does not dive into the valley before the next ridge).
    const groundHere = Math.max(0, groundAt(s.pos.x, s.pos.y));
    if (Math.abs(s.data.roll) > 68 * DEG && s.pos.z - groundHere < 450) {
      this.flyUpHold = Math.max(this.flyUpHold, 1.0);
    }
    const wanted = this.wantedGamma(s, ride, speed, groundHere);
    if (wanted > this.gammaHold) this.gammaHold = wanted;
    else this.gammaHold += (wanted - this.gammaHold) * (1 - Math.exp(-dt / 0.8));

    const gamma = s.data.gamma;
    let nTarget: number;
    const cosPhi = Math.max(Math.cos(s.data.roll), 0.5);
    const nHold = holdLoadFactor(s.data.roll, gamma);
    if (this.flyUpHold > 0) {
      this.mode = 'flyup';
      this.gammaCmd = FLY_UP_GAMMA;
      nTarget = FLY_UP_N;
    } else {
      this.mode = 'on';
      this.gammaCmd = this.gammaHold;
      const gammaDot = (this.gammaHold - gamma) / ride.tauS;
      nTarget = clamp(nHold + (speed * gammaDot) / (G0 * cosPhi), ride.nMin, ride.nMax);
    }

    // The load factor as a stick position relative to "hold the flight path", the way the assist reads it.
    const nzMax = s.data.gLimit;
    const nzMin = _spec.assist.nzMin;
    const up = Math.max(nzMax - nHold, 0.5);
    const down = Math.max(nHold - nzMin, 0.5);
    const want = nTarget >= nHold ? (nTarget - nHold) / up : (nTarget - nHold) / down;
    // Slew limit so engaging does not jolt the aircraft.
    const maxStep = (this.mode === 'flyup' ? 12 : 3) * dt;
    this.stick += clamp(clamp(want, -1, 1) - this.stick, -maxStep, maxStep);
    // During emergency FLY UP, actively roll wings level so the 4.6 G pull climbs over the ridge instead of turning into a valley wall!
    let rollOut = input.roll;
    if (this.mode === 'flyup' && Math.abs(s.data.roll) > 0.14) {
      rollOut = clamp(-s.data.roll * 1.6, -0.85, 0.85);
    }
    return { ...input, pitch: this.stick, roll: rollOut };
  }
}
