// What a bomb does to the trees round it: none are left where the crater is, and beyond it they lie flat, pointing away from the burst, out to
// a ragged edge. Kept free of three.js, so it can be tested. The reach is an estimate: about 25 m for a 1,000 lb bomb that bursts on the surface,
// less for one that goes off buried, a few metres for a bomblet (`r` is the crater's radius as strike.ts records it: 7, 5 and 2 m).

export interface TreeBlast { x: number; y: number; r: number }

const GONE_R = 1.2;
const FELL_R = 3.6;

/** The farthest a tree can stand from the burst and still fall (m). */
export const treeFallReach = (b: TreeBlast): number => b.r * FELL_R * 1.2;

/** A number 0..1 that is always the same for a tree at this place. */
export function treeRoll(x: number, y: number): number {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/** What becomes of a tree at (x, y): 'gone', the way it falls (radians, 0 = east, anticlockwise), or null when it stands. */
export function treeFall(b: TreeBlast, x: number, y: number): 'gone' | number | null {
  const dx = x - b.x;
  const dy = y - b.y;
  const d = Math.hypot(dx, dy);
  if (d < b.r * GONE_R) return 'gone';
  const roll = treeRoll(x, y);
  if (d > b.r * FELL_R * (0.8 + 0.4 * roll)) return null;
  return Math.atan2(dy, dx) + (treeRoll(y, x) - 0.5) * 0.7;
}

/** The instance matrix (column-major, three.js axes) of a felled tree: foot at (x, y), `h` tall, crown `w` wide, tip over ground `rise` m higher. */
export function felledMatrix(out: Float32Array, k: number, x: number, y: number, ground: number, h: number, w: number, dir: number, rise: number): void {
  const ex = Math.cos(dir);
  const ez = -Math.sin(dir);
  // The crown is a cone: its broad foot rests on crushed boughs and its tip touches the ground, so the trunk slopes down a little.
  const lift = w * 0.24;
  const slope = (rise - lift * 0.8) / h;
  const len = Math.hypot(1, slope);
  const up = slope / len;
  const c = 1 / len;
  const flat = w * 0.55;
  out[k] = ez * w; out[k + 1] = 0; out[k + 2] = -ex * w; out[k + 3] = 0;
  out[k + 4] = ex * c * h; out[k + 5] = up * h; out[k + 6] = ez * c * h; out[k + 7] = 0;
  out[k + 8] = ex * up * flat; out[k + 9] = -c * flat; out[k + 10] = ez * up * flat; out[k + 11] = 0;
  out[k + 12] = x; out[k + 13] = ground + lift; out[k + 14] = -y; out[k + 15] = 1;
}
