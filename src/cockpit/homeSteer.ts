import type { Vec3 } from '../sim';
import { bearingTo } from './avionics';
import { approachPosition, glideHeight, type HitsRunway } from './hits';

// The way home on the head-up display. HOME (the TCN button) points at a gate on the approach, 8 nautical miles out from the best end of the home
// runway; close to the gate it goes over to RUNWAY by itself. RUNWAY (the ILS button) points down the centre line and the 3 degree glide slope.
// Either way the pilot only has to put the flight path marker on the steering cue. Pure geometry: map metres, radians clockwise from north.

export type HomeMode = 'off' | 'home' | 'runway';

export interface HomeSteer {
  mode: 'home' | 'runway';
  /** The airfield's short name. */
  ident: string;
  /** The runway end being flown to ("10"), or null without one. */
  runway: HitsRunway | null;
  /** To the runway threshold, metres and radians. */
  rangeM: number;
  bearing: number;
  /** Where to point the flight path: heading and climb angle, radians. */
  heading: number;
  gamma: number;
  /** The height this wants here, metres above the sea. */
  altitudeM: number;
}

const NM = 1852;
const GATE_M = 8 * NM;
const GATE_CLOSE_M = 2.2 * NM;
const DEG = Math.PI / 180;
/** Never steered lower than this above the ground on the way to the gate, metres. */
const SAFE_AGL_M = 450;

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** The end of the home airfield's longest runway that takes the least turning to line up with; the one in use is kept unless the other is much better. */
export function pickRunway(ends: readonly HitsRunway[], pos: Vec3, current: HitsRunway | null): HitsRunway | null {
  const longest = Math.max(0, ...ends.map((e) => e.lengthM));
  let best: HitsRunway | null = null;
  let cost = Infinity;
  let kept = Infinity;
  for (const e of ends) {
    if (e.lengthM < longest * 0.8) continue;
    const g = gate(e);
    const toGate = Math.hypot(g.x - pos.x, g.y - pos.y);
    const { along } = approachPosition(e, pos);
    // From inside the gate on the approach side there is nothing to go round for.
    const c = along > 0 && along < GATE_M ? Math.abs(approachPosition(e, pos).lateral) : toGate + GATE_M * 0.2;
    if (e === current) kept = c;
    if (c < cost) { cost = c; best = e; }
  }
  return current && kept < cost + 6 * NM ? current : best;
}

const gate = (e: HitsRunway): { x: number; y: number } => ({ x: e.x - Math.sin(e.course) * GATE_M, y: e.y - Math.cos(e.course) * GATE_M });

export class HomeSteering {
  mode: HomeMode = 'off';
  private end: HitsRunway | null = null;
  /** The height to hold until the way down begins: the one flown when it was switched on. */
  private cruiseM: number | null = null;

  /** Key /: off, home, runway, off. Returns what to tell the pilot. */
  cycle(): string {
    return this.set(this.mode === 'off' ? 'home' : this.mode === 'home' ? 'runway' : 'off');
  }

  set(mode: HomeMode): string {
    if (mode === 'off' || this.mode === 'off') this.cruiseM = null;
    this.mode = mode;
    if (mode === 'off') { this.end = null; return 'Steering home OFF'; }
    return mode === 'home' ? 'STEER HOME: put the flight path marker on the cue' : 'STEER TO THE RUNWAY: put the flight path marker on the cue';
  }

  /** Where to fly, or null when it is off. `ends` are the home airfield's approaches. */
  update(pos: Vec3, ground: number, onGround: boolean, field: { x: number; y: number; ident: string }, ends: readonly HitsRunway[]): HomeSteer | null {
    if (this.mode === 'off') return null;
    if (onGround) { this.mode = 'off'; this.end = null; return null; }
    this.end = pickRunway(ends, pos, this.end);
    this.cruiseM ??= pos.z;
    const cruise = Math.max(this.cruiseM, ground + SAFE_AGL_M);
    const toward = (altM: number): number => clamp((altM - pos.z) / 1500, -8 * DEG, 10 * DEG);
    const e = this.end;
    const to = e ?? field;
    const { bearing, rangeM } = bearingTo(pos, to);
    if (!e) return { mode: 'home', ident: field.ident, runway: null, rangeM, bearing, heading: bearing, gamma: toward(cruise), altitudeM: cruise };
    const { along, lateral } = approachPosition(e, pos);
    if (this.mode === 'home') {
      const g = gate(e);
      const near = Math.hypot(g.x - pos.x, g.y - pos.y) < GATE_CLOSE_M;
      const established = along > 0 && along < GATE_M && Math.abs(lateral) < 0.35 * along;
      if (near || established) this.mode = 'runway';
      else {
        const t = bearingTo(pos, g);
        // Hold height until a gentle slope leads down to the gate.
        const gateAlt = glideHeight(e, GATE_M);
        const slope = gateAlt + Math.tan(3 * DEG) * Math.max(0, t.rangeM - GATE_CLOSE_M);
        const altitudeM = Math.max(Math.min(cruise, slope), ground + SAFE_AGL_M);
        return {
          mode: 'home', ident: field.ident, runway: e, rangeM, bearing, heading: t.bearing, gamma: toward(altitudeM), altitudeM,
        };
      }
    }
    // Down the centre line: close on it at up to 35 degrees, ever more gently.
    const heading = e.course - clamp(Math.atan2(lateral, Math.max(900, along * 0.22)), -35 * DEG, 35 * DEG);
    // Below the slope: hold the height flown in at (at least 300 m over the runway) until the slope comes down to meet it. Then down the slope, back
    // on to it from above no steeper than 6 degrees.
    const slope = Math.max(e.z, glideHeight(e, along));
    const level = Math.max(cruise, e.z + 300);
    const onSlope = slope < level + 15;
    const gamma = onSlope ? -3 * DEG + clamp((slope - pos.z) / 1200, -3 * DEG, 5 * DEG) : toward(level);
    return { mode: 'runway', ident: field.ident, runway: e, rangeM, bearing, heading, gamma: along < 150 ? -1 * DEG : gamma, altitudeM: Math.min(slope, level) };
  }
}
