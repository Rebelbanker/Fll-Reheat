// Where the game's wind carries smoke (ADR-082). Everything that smokes asks here, so all smoke over a place leans the same way as the wind
// the aircraft feels: stronger in fronts, turning with height, sheltered behind mountains, slower close to the land.

export interface WindXY { x: number; y: number }

const CELL_M = 400;
export const WIND_LAYER_M = 40;
/** The wind changes slowly: each answer is kept this long. */
const KEEP_MS = 15_000;

/** The steady wind at places on the map (east, north, height above sea; metres a second), remembered for a while because puffs ask by the hundred. */
export class SmokeWind {
  private readonly known = new Map<number, WindXY>();
  private since = 0;

  constructor(private readonly ask: (x: number, y: number, z: number) => WindXY) {}

  at(x: number, y: number, z: number): WindXY {
    const now = performance.now();
    if (now - this.since > KEEP_MS) {
      this.known.clear();
      this.since = now;
    }
    const key = (Math.round(x / CELL_M) + 4096) * 8192 * 1024 + (Math.round(y / CELL_M) + 4096) * 1024 + Math.min(1023, Math.max(0, Math.round(z / WIND_LAYER_M)));
    let w = this.known.get(key);
    if (!w) {
      w = this.ask(x, y, z);
      this.known.set(key, w);
    }
    return w;
  }
}

/** A point of a column of smoke: metres east, north and up from the fire, reached `t` seconds after leaving it. */
export interface PlumePoint { e: number; n: number; up: number; t: number }

/** Buoyancy of the smoke of a fire, from its heat in megawatts: about 0.7 of the heat goes into the air. */
const BUOYANCY_PER_MW = 6.2;

/**
 * The line that smoke follows. Hot smoke climbs fast at first and slower as it mixes with the air (Briggs' rule for a bent-over plume; in
 * still air the rule for a free column), while the wind of each height carries it along. So smoke of a small fire in a strong wind lies almost
 * flat, and in still air it stands up straight.
 */
export function plumePath(mw: number, topM: number, lastS: number, steps: number, windUp: (up: number) => WindXY): PlumePoint[] {
  const f = BUOYANCY_PER_MW * Math.max(mw, 0.1);
  const out: PlumePoint[] = [{ e: 0, n: 0, up: 0, t: 0 }];
  let wind = windUp(5);
  let mean = Math.max(0.3, Math.hypot(wind.x, wind.y));
  for (let i = 1; i <= steps; i++) {
    const p = out[i - 1]!;
    const t = lastS * (i / steps) ** 1.7;
    const bent = Math.cbrt((4.1 * f * t * t) / mean);
    const free = (4.1 * Math.cbrt(f) * t) ** 0.75;
    const up = Math.min(topM, (bent ** -3 + free ** -3) ** (-1 / 3));
    wind = windUp((p.up + up) / 2);
    mean += (Math.max(0.3, Math.hypot(wind.x, wind.y)) - mean) * 0.3;
    out.push({ e: p.e + wind.x * (t - p.t), n: p.n + wind.y * (t - p.t), up, t });
  }
  return out;
}
