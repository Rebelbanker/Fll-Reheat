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
/** Level k is used while the nearest point of the tile is closer than TERRAIN_LIMIT_M[k]. */
export const TERRAIN_LIMIT_M = [6000, 16000, 40000, 75000];
const HYSTERESIS = 0.1;

/**
 * Which mesh level to show for a tile at `dist` metres (nearest point), or -1 if it is too far to draw. `current` is what is shown now (-1 = nothing).
 * `limits` are the distance limits to use (default TERRAIN_LIMIT_M; the scenery tier passes its own, see scenery.ts).
 */
export function terrainLevelFor(dist: number, current: number, limits: readonly number[] = TERRAIN_LIMIT_M): number {
  const last = TERRAIN_LEVELS - 1;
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
