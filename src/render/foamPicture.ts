// The picture of sea foam: a web of bubbles round clear holes, thicker in some places than others. No graphics code here, so it can be tested.
//
// Its brightness is evened out so that every value from 0 to 1 is equally common. The ocean shader lets the picture through where it is
// brighter than 1 - strength, so a foam strength of 0.2 whitens exactly a fifth of the water, starting with the threads of the web.

/**
 * A size x size picture that tiles, two bytes per pixel. First the body of fresh foam; second old foam, torn into curling threads. The brightest
 * parts of a plain noise are round peaks, so a little foam drawn from it is a scatter of dots; the brightest parts of the second picture are lines.
 * (Threads along the contour lines of a noise, and the erosion of old foam into them, follow beautiful-water, MIT licence, see ATTRIBUTION.md.)
 */
export function equalisedFoam(size: number): Uint8Array<ArrayBuffer> {
  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const wrap = (i: number, n: number) => ((i % n) + n) % n;
  const noise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (i: number, j: number) => hash(wrap(i, period), wrap(j, period), seed);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  /** 1 on the walls between cells, falling to 0 in their middles. */
  const web = (u: number, v: number, cells: number, seed: number): number => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    let d1 = 9;
    let d2 = 9;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = wrap(x0 + i, cells);
        const cy = wrap(y0 + j, cells);
        const dx = x0 + i + hash(cx, cy, seed) - x;
        const dy = y0 + j + hash(cx, cy, seed + 1) - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) d2 = d;
      }
    }
    return 1 - Math.min(1, (d2 - d1) * 1.6);
  };
  const n = size * size;
  const raw = new Float32Array(n);
  const torn = new Float32Array(n);
  const thread = (v: number, width: number) => Math.max(0, 1 - Math.abs(v - 0.5) / width);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      // Bend the web so its walls are not straight.
      const bu = u + (noise(u, v, 8, 31) - 0.5) * 0.09 + (noise(u, v, 24, 33) - 0.5) * 0.02;
      const bv = v + (noise(u, v, 8, 32) - 0.5) * 0.09 + (noise(u, v, 24, 34) - 0.5) * 0.02;
      const patches = noise(u, v, 4, 17) * 0.5 + noise(u, v, 9, 18) * 0.32 + noise(u, v, 21, 19) * 0.18;
      raw[j * size + i] = patches * 1.25 + web(bu, bv, 11, 41) * 0.24 + web(bu, bv, 27, 51) * 0.15 + noise(u, v, 40, 21) * 0.14 + noise(u, v, 85, 20) * 0.14;
      const big = noise(bu, bv, 7, 61) * 0.6 + noise(bu, bv, 15, 62) * 0.28 + noise(bu, bv, 33, 63) * 0.12;
      const small = noise(bu, bv, 13, 64) * 0.6 + noise(bu, bv, 29, 65) * 0.4;
      torn[j * size + i] = (thread(big, 0.16) * 0.62 + thread(small, 0.2) * 0.34) * (0.45 + noise(u, v, 6, 66) * 0.55 + noise(u, v, 17, 67) * 0.35) + noise(u, v, 64, 68) * 0.13;
    }
  }
  const out = new Uint8Array(n * 2);
  rank(raw, out, 0);
  rank(torn, out, 1);
  return out;
}

/** Writes each value's rank among all of them, 0 to 255, to every second byte of `out`. Counts how many are darker, in fine steps: much quicker than sorting. */
function rank(raw: Float32Array, out: Uint8Array, channel: number): void {
  const n = raw.length;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of raw) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const steps = 1 << 16;
  const count = new Uint32Array(steps);
  const step = (v: number) => Math.min(steps - 1, Math.floor(((v - lo) / (hi - lo)) * steps));
  for (const v of raw) count[step(v)]!++;
  let below = 0;
  for (let k = 0; k < steps; k++) {
    const here = count[k]!;
    count[k] = below + (here >> 1);
    below += here;
  }
  for (let i = 0; i < n; i++) out[i * 2 + channel] = Math.min(255, Math.floor((count[step(raw[i]!)]! / n) * 256));
}
