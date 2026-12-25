// Level-of-detail rules, in one place and free of any graphics code so they can be tested.
//
// Why these numbers (see also the note in PROGRESS.md):
// - The scene fog is exponential with density 0.000048, so things are about 40 % visible at 20 km, 13 % at 30 km and under 3 % at 40 km.
//   Nothing beyond about 75 km can be seen at all, which sets how far terrain is drawn.
// - A building 10 m across covers 1 pixel on a 1080 p screen at about 9 km. So small buildings are only worth drawing within a
//   few km, while a 60 m building stays visible out to 30 km or more. Hence four size classes with four draw distances.
// - Every level switch has hysteresis (a 10 % dead band), so a tile on the edge of a threshold does not flicker between two levels.

export const TERRAIN_LEVELS = 4;
/** Metres between mesh posts at each level. Level 0 uses every height post (64 m), level 3 uses every 8th (512 m). */
export const TERRAIN_STEP_M = [64, 128, 256, 512];
/**
 * The far ring (src/render/farRing.ts): beyond level 3 the whole country is one coarse mesh, a post every FAR_RING_STEP_M (10 x 10 cells
 * a tile), out to the horizon, which from high up is hundreds of km away (farTerrainLimitM).
 */
export const FAR_RING_STEP_M = 1280;
const EARTH_R_M = 6371000;
/** The far ring only reaches past level 3 above this camera height. */
export const FAR_RING_MIN_ALT_M = 0;
/** Highest ground in the country (Hvannadalshnjúkur, 2110 m): how far a peak can still stick up over the horizon. */
const PEAK_M = 2110;

/**
 * How far the far ring reaches for a camera `altM` metres up: the distance to the horizon plus how far beyond it the highest peak still shows,
 * capped below the camera's far plane (300 km). At 2 km up that is about 324 km (so capped); below 2 km it stops at level 3's 75 km.
 */
export function farTerrainLimitM(altM: number, capM = 290000): number {
  // Low down the haze hides everything past level 3 anyway, and hundreds of far tiles cost main-thread time (round r18: about 7 ms a
  // frame), so below FAR_RING_MIN_ALT_M the ring stops where level 3 stops.
  if (altM < FAR_RING_MIN_ALT_M) return TERRAIN_LIMIT_M[TERRAIN_LIMIT_M.length - 1]!;
  const h = Math.max(altM, 0);
  const reach = Math.sqrt(2 * EARTH_R_M * h) + Math.sqrt(2 * EARTH_R_M * PEAK_M);
  return Math.min(capM, Math.max(TERRAIN_LIMIT_M[TERRAIN_LIMIT_M.length - 1]! * 1.25, reach));
}
/** Level k is used while the nearest point of the tile is closer than TERRAIN_LIMIT_M[k]. */
export const TERRAIN_LIMIT_M = [6000, 16000, 40000, 75000];
const HYSTERESIS = 0.1;

/**
 * Which mesh level to show for a tile at `dist` metres (nearest point), or -1 if it is too far to draw. `current` is what is shown now (-1 = nothing).
 * `limits` are the distance limits to use (default TERRAIN_LIMIT_M; the scenery tier passes its own, see scenery.ts).
 */
export function terrainLevelFor(dist: number, current: number, limits: readonly number[] = TERRAIN_LIMIT_M): number {
  // One level per limit: the default four, or five when the caller adds the far ring (farTerrainLimitM).
  const last = limits.length - 1;
  const limit = limits;
  if (current < 0) {
    for (let k = 0; k <= last; k++) if (dist < limit[k]!) return k;
    return -1;
  }
  if (dist > limit[last]! * (1 + HYSTERESIS)) return -1;
  let level = current;
  while (level < last && dist > limit[level]! * (1 + HYSTERESIS)) level++;
  while (level > 0 && dist < limit[level - 1]! * (1 - HYSTERESIS)) level--;
  return level;
}

/** Building size classes: 0 = A (5000 m2 and up), 1 = B (800-5000), 2 = C (150-800), 3 = D (under 150). */
export const BUILDING_CLASSES = 4;
export const BUILDING_RANGE_M = [36000, 21000, 11500, 8000];
/** Batch cell size per class: big buildings are rare, so they share big cells and cost few draw calls. */
export const BUILDING_CELL_M = [6400, 3200, 1600, 1600];

export function buildingClassOf(flags: number): number {
  return flags & 3;
}

export function buildingIsPitched(flags: number): boolean {
  return (flags & 4) !== 0;
}

/** Is a batch of buildings of class `cls`, `dist` metres away (nearest point of its cell), worth drawing? `reach` scales the class's range (scenery tier). */
export function buildingBatchVisible(cls: number, dist: number, wasVisible: boolean, reach = 1): boolean {
  const range = BUILDING_RANGE_M[cls]! * reach;
  return dist < (wasVisible ? range * (1 + HYSTERESIS) : range);
}

/** A batch that has been far outside its range for a while gives its GPU memory back. */
export function buildingBatchShouldRelease(cls: number, dist: number, reach = 1): boolean {
  return dist > BUILDING_RANGE_M[cls]! * reach * 1.6;
}

/**
 * Distance-based mountain patches (the near ground mesh). A mountain tile drawn at level 0 is cut into PATCH_GRID x PATCH_GRID patches
 * (3.2 km each), and every patch picks its own spacing from its real 3D distance to the camera (altitude included): 20 m close in, then
 * 40 m, then 80 m. Before, the whole 12.8 km tile took 20 m as soon as its nearest edge came within 500 m, so the tile under the aircraft
 * cost about 800,000 triangles out to 12 km away. The vertex shader slides each patch into its next coarser shape over
 * PATCH_MORPH_START..PATCH_MORPH_END of its switch distance, so by the time it is swapped (with the 10 % dead band) nothing pops.
 */
export const PATCH_GRID = 4;
/** Patch spacing steps in 20 m posts: 1 = 20 m, 2 = 40 m, 4 = 80 m. */
export const PATCH_STRIDES = [1, 2, 4] as const;
export type PatchStride = (typeof PATCH_STRIDES)[number];
/** A patch at stride s is used while its nearest point is closer than PATCH_LIMIT_M (index of s); the coarsest has no limit. */
export const PATCH_LIMIT_M = [1500, 4000];
export const PATCH_MORPH_START = 0.55;
export const PATCH_MORPH_END = 0.85;

/** Distance (m) at which a patch of `stride` turns coarser, times `scale` (?lodnear=); 0 for the coarsest (it never morphs). */
export function patchSwitchDistance(stride: number, scale = 1): number {
  const i = PATCH_STRIDES.indexOf(stride as PatchStride);
  return i >= 0 && i < PATCH_LIMIT_M.length ? PATCH_LIMIT_M[i]! * scale : 0;
}

/**
 * The spacing a patch at `dist` metres (nearest point, 3D) should use. `current` = its spacing now (0 = none), `finest` = the finest
 * allowed (1 on High, 2 on Medium or for a flat patch), `scale` stretches the switch distances.
 */
export function patchStrideFor(dist: number, current: number, finest: PatchStride, scale = 1): PatchStride {
  const first = PATCH_STRIDES.indexOf(finest);
  const last = PATCH_STRIDES.length - 1;
  const limit = (i: number) => PATCH_LIMIT_M[i]! * scale;
  let level = PATCH_STRIDES.indexOf(current as PatchStride);
  if (level < 0) {
    level = first;
    while (level < last && dist >= limit(level)) level++;
    return PATCH_STRIDES[level]!;
  }
  if (level < first) level = first;
  while (level < last && dist > limit(level) * (1 + HYSTERESIS)) level++;
  while (level > first && dist < limit(level - 1) * (1 - HYSTERESIS)) level--;
  return PATCH_STRIDES[level]!;
}

/**
 * Build C2b: the 10 m near mesh. A 20 m patch whose nearest point comes within FINE_LIMIT_M (3D) splits into 2 x 2 children of 1.6 km,
 * each at 10 m (from world/d10/) while it is within FINE_LIMIT_M, otherwise at 20 m (the same surface as the big patch, so the split
 * itself never shows). A 10 m child blends into its 20 m shape over the same PATCH_MORPH_* fractions before it is swapped back.
 */
export const FINE_LIMIT_M = 700;
/** The 10 m near tiles are kept loaded for tiles whose nearest edge is within this distance (2D) of the aircraft. */
export const FINE_RADIUS_M = 2500;

/** Should a 1.6 km child (or a 20 m patch, for splitting) at `dist` metres (3D, nearest point) be at 10 m? `fineNow` = it is now. */
export function wantsFine(dist: number, fineNow: boolean, scale = 1): boolean {
  const limit = FINE_LIMIT_M * scale;
  return fineNow ? dist <= limit * (1 + HYSTERESIS) : dist < limit * (1 - HYSTERESIS);
}
