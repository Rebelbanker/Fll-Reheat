import { interp } from './geom';

// The shape of the TSR-2's canopy and windscreen, measured from the supplied 3D model (cross-sections cut through its
// mesh every half metre round the cockpit; numbers in metres in the aircraft frame: forward of the centre of gravity,
// height above it, and the half-width of the skin at that height). The cockpit's glazing and frames follow these
// sections, so from inside, the canopy sits where the outside of the model says it is.

/** [forward, top of the skin, [[height, half-width], ...]] */
const HULL_SECTIONS: ReadonlyArray<readonly [number, number, ReadonlyArray<readonly [number, number]>]> = [
  [4.5, 0.07, [[0.0, 0.36], [-0.1, 0.47], [-0.2, 0.56], [-0.3, 0.62], [-0.4, 0.66], [-0.5, 0.68], [-0.6, 0.69], [-0.7, 0.70], [-0.9, 0.70]]],
  [5.0, 0.053, [[0.0, 0.33], [-0.1, 0.45], [-0.2, 0.53], [-0.3, 0.60], [-0.4, 0.64], [-0.5, 0.66], [-0.6, 0.67], [-0.7, 0.68], [-0.9, 0.69]]],
  [5.5, 0.017, [[0.0, 0.25], [-0.1, 0.39], [-0.2, 0.48], [-0.3, 0.54], [-0.4, 0.57], [-0.5, 0.59], [-0.6, 0.62], [-0.7, 0.63], [-0.9, 0.65]]],
  [6.0, -0.045, [[-0.1, 0.29], [-0.2, 0.40], [-0.3, 0.47], [-0.4, 0.52], [-0.5, 0.55], [-0.6, 0.57], [-0.7, 0.59], [-0.9, 0.61]]],
  [6.5, -0.115, [[-0.2, 0.30], [-0.3, 0.38], [-0.4, 0.47], [-0.5, 0.50], [-0.6, 0.52], [-0.7, 0.54], [-0.9, 0.56]]],
  [7.0, -0.302, [[-0.3, 0.18], [-0.4, 0.29], [-0.5, 0.38], [-0.6, 0.44], [-0.7, 0.47], [-0.8, 0.49], [-0.9, 0.51]]],
];

/** Top of the skin on the centreline, sampled every 0.2 m (finer than the sections). */
const TOP_LINE: ReadonlyArray<readonly [number, number]> = [
  [4.0, 0.084], [4.5, 0.07], [5.0, 0.053], [5.4, 0.03], [5.6, 0.006], [5.8, -0.018], [6.0, -0.045], [6.2, -0.072], [6.4, -0.101], [6.6, -0.131], [6.8, -0.188], [7.0, -0.302], [7.2, -0.419], [7.4, -0.496],
];

/** Height of the skin's top on the centreline at `fx` metres forward of the centre of gravity. */
export const hullTop = (fx: number): number => interp(TOP_LINE, fx);

function sectionHalfWidth(sec: (typeof HULL_SECTIONS)[number], up: number): number {
  const [, top, rows] = sec;
  const first = rows[0]!;
  const firstUp = Math.min(first[0], top - 0.01);
  if (up >= top) return 0;
  if (up >= firstUp) {
    const t = (top - up) / Math.max(1e-3, top - firstUp);
    return first[1] * (0.55 + 0.45 * t);
  }
  const table = [...rows].reverse().map(([h, w]) => [h, w] as const);
  return interp(table, up);
}

/** Half-width of the skin at `fx` forward of the centre of gravity and `up` above it (0 above the top). */
export function hullHalfWidth(fx: number, up: number): number {
  const s = HULL_SECTIONS;
  if (fx <= s[0]![0]) return sectionHalfWidth(s[0]!, up);
  for (let i = 1; i < s.length; i++) {
    if (fx <= s[i]![0]) {
      const a = s[i - 1]!;
      const b = s[i]!;
      const t = (fx - a[0]) / (b[0] - a[0]);
      // Interpolate at the same depth below each section's own top, so the narrowing nose does not cut the profile.
      const depth = hullTop(fx) - up;
      const wa = sectionHalfWidth(a, a[1] - depth);
      const wb = sectionHalfWidth(b, b[1] - depth);
      return wa + (wb - wa) * t;
    }
  }
  return sectionHalfWidth(s[s.length - 1]!, up);
}
