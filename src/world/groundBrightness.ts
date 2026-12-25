/** How much light the ground throws back, 0 to 1: about 0.06 for the sea, 0.1 for lava, 0.2 for dead grass and 0.7 for lying snow. */
export function groundBrightness(heightM: number, snowlineM: number, drab: number): number {
  if (heightM <= 0.5) return 0.06;
  const t = Math.min(1, Math.max(0, (heightM - (snowlineM - 60)) / 200));
  const snow = t * t * (3 - 2 * t);
  const bare = 0.12 + 0.05 * (1 - drab);
  return bare + (0.7 - bare) * snow;
}

export interface MapBounds {
  west: number;
  east: number;
  south: number;
  north: number;
}

export interface GroundBrightnessMap {
  bounds: MapBounds;
  size: number;
  /** Row 0 is the south edge. */
  data: Float32Array;
  /** Mean over the land, and the share of the map that is land. */
  landMean: number;
  landShare: number;
}

/** Samples `at` on a `size` x `size` grid and smooths it once, since light from the ground reaches a cloud base from some kilometres around. */
export function makeGroundBrightnessMap(at: (x: number, north: number) => number, bounds: MapBounds, size: number): GroundBrightnessMap {
  const raw = new Float32Array(size * size);
  let land = 0;
  let sum = 0;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const v = at(bounds.west + ((i + 0.5) / size) * (bounds.east - bounds.west), bounds.south + ((j + 0.5) / size) * (bounds.north - bounds.south));
    raw[j * size + i] = v;
    if (v > 0.07) {
      land++;
      sum += v;
    }
  }
  const data = new Float32Array(size * size);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let s = 0;
    let w = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di;
      const b = j + dj;
      if (a < 0 || b < 0 || a >= size || b >= size) continue;
      const k = (di ? 1 : 2) * (dj ? 1 : 2);
      s += raw[b * size + a]! * k;
      w += k;
    }
    data[j * size + i] = s / w;
  }
  return { bounds, size, data, landMean: land ? sum / land : 0, landShare: land / (size * size) };
}

export function readGroundBrightness(m: GroundBrightnessMap, x: number, north: number): number {
  const c = (v: number): number => Math.min(m.size - 1, Math.max(0, v));
  const px = c(((x - m.bounds.west) / (m.bounds.east - m.bounds.west)) * m.size - 0.5);
  const py = c(((north - m.bounds.south) / (m.bounds.north - m.bounds.south)) * m.size - 0.5);
  const i = Math.min(m.size - 2, Math.floor(px));
  const j = Math.min(m.size - 2, Math.floor(py));
  const at = (a: number, b: number): number => m.data[b * m.size + a]!;
  const u = px - i;
  const v = py - j;
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}
