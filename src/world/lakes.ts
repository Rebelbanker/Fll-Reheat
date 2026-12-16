// Inland lakes in the height data.
//
// The elevation model (ArcticDEM, via IslandsDEM) has no data over some lakes, and the world builder fills no-data with 0 m (sea level). Over the
// ocean that is right; over a lake at 400 m it leaves a pit that goes down to sea level, drawn as a hole with the sea showing at the bottom
// and, for the flight model, a hole an aircraft could fly into. Most lakes do have a real flat surface in the data and need nothing.
//
// `levelInlandVoids` finds each connected patch of "sea level" posts that is not sea and lifts it to the height of the lake's own shore. A patch is
// not sea when the posts all around it stand well above the water (a lake in a valley), when it does not run off the edge of the array (the sea
// always does: it joins the ocean beyond), and when it is not enormous. Anything that fails any of those tests is left alone, so a bay under
// 100 m cliffs, a lagoon at the coast or a wide river mouth stays sea.

/** Posts at or below this height count as "sea level" (the same number the terrain mesh uses: src/world/tileMesh.ts). */
export const VOID_LEVEL_M = 0.05;
/** A patch is an inland lake only if even the low side of its shore stands at least this high. A coastal lagoon is at 0-5 m; real lakes in Iceland are 30 m and up. */
export const LAKE_MIN_SHORE_M = 12;
/** The shore level is this share of the way up the sorted shore heights (a low percentile, so a single high or low post does not decide it). */
export const LAKE_SHORE_QUANTILE = 0.1;
/** Largest patch that can be a lake, in posts (a fine tile has 40,401; the biggest lake in Iceland is a fifth of a tile). */
export const LAKE_MAX_POSTS = 9000;

export interface LakeFix {
  /** Number of patches lifted. */
  patches: number;
  /** Number of posts changed. */
  posts: number;
}

/**
 * Lifts inland no-data patches of a height array (row-major, `rows` x `cols`) to their lake level, in place.
 * @param minShoreM the lowest shore height that still makes a patch a lake (see LAKE_MIN_SHORE_M).
 * @param maxPosts the biggest patch that can be a lake (see LAKE_MAX_POSTS); the coarse country grid passes a larger number.
 */
export function levelInlandVoids(h: Float32Array, rows: number, cols: number, minShoreM = LAKE_MIN_SHORE_M, maxPosts = LAKE_MAX_POSTS): LakeFix {
  const n = rows * cols;
  if (h.length !== n) throw new Error(`levelInlandVoids: ${h.length} heights for a ${rows} x ${cols} array.`);
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const members: number[] = [];
  const fix: LakeFix = { patches: 0, posts: 0 };
  for (let start = 0; start < n; start++) {
    if (seen[start] || h[start]! > VOID_LEVEL_M) continue;
    // Flood the patch of connected sea-level posts (edge to edge neighbours).
    members.length = 0;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let touchesEdge = false;
    while (top > 0) {
      const i = stack[--top]!;
      members.push(i);
      const r = (i / cols) | 0;
      const c = i - r * cols;
      if (r === 0 || c === 0 || r === rows - 1 || c === cols - 1) touchesEdge = true;
      if (r > 0) { const j = i - cols; if (!seen[j] && h[j]! <= VOID_LEVEL_M) { seen[j] = 1; stack[top++] = j; } }
      if (r < rows - 1) { const j = i + cols; if (!seen[j] && h[j]! <= VOID_LEVEL_M) { seen[j] = 1; stack[top++] = j; } }
      if (c > 0) { const j = i - 1; if (!seen[j] && h[j]! <= VOID_LEVEL_M) { seen[j] = 1; stack[top++] = j; } }
      if (c < cols - 1) { const j = i + 1; if (!seen[j] && h[j]! <= VOID_LEVEL_M) { seen[j] = 1; stack[top++] = j; } }
    }
    if (touchesEdge || members.length > maxPosts) continue;
    // The shore: every post next to the patch (eight neighbours) that is not itself sea level.
    const shore: number[] = [];
    const mark = new Set<number>();
    for (const i of members) {
      const r = (i / cols) | 0;
      const c = i - r * cols;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const j = (r + dr) * cols + (c + dc);
          if (j === i || mark.has(j)) continue;
          if (h[j]! > VOID_LEVEL_M) { mark.add(j); shore.push(h[j]!); }
        }
      }
    }
    if (shore.length < 3) continue;
    shore.sort((a, b) => a - b);
    const level = shore[Math.min(shore.length - 1, Math.floor(shore.length * LAKE_SHORE_QUANTILE))]!;
    if (shore[Math.floor(shore.length * 0.25)]! < minShoreM || level < minShoreM) continue; // a coastal lagoon or a bay: leave it
    for (const i of members) h[i] = level;
    fix.patches++;
    fix.posts += members.length;
  }
  return fix;
}
