/** A lookup table: ascending x values paired with y values. Stored in JSON as [[x, y], [x, y], ...]. */
export type Table = ReadonlyArray<readonly [number, number]>;

/** Linear interpolation, clamped to the first and last entries (no extrapolation). */
export function lookup(table: Table, x: number): number {
  const n = table.length;
  const first = table[0];
  const last = table[n - 1];
  if (!first || !last) return 0;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < n; i++) {
    const b = table[i]!;
    if (x <= b[0]) {
      const a = table[i - 1]!;
      const t = (x - a[0]) / (b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * t;
    }
  }
  return last[1];
}
