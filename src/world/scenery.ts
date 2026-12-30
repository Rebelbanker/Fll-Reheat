// How much scenery to draw. Three tiers, picked by the graphics level on the mission screen (Fast, Balanced, Best) or by the address (`?scenery=low|medium|high`),
// so a strong machine can spend its triangles on forests and far detail while a weak one gets a lighter world.
//
//   low     (Fast)     thinner, simple trees out to 2 km; no swaying, no shadows; the nearest terrain, roads and buildings a little closer in
//   medium  (Balanced) what the game has always drawn: dense trees to 800 m, sparse to 3 km, wind and shadows
//   high    (Best)     denser forests, richer trees close up (more branch layers, rounder crowns), trees out to 4.5 km, and detailed terrain,
//                      roads and buildings out farther
//
// This file is only numbers and the rules for choosing them, so it can be tested without any graphics code.

export type SceneryLevel = 'low' | 'medium' | 'high';
export const SCENERY_LEVELS: readonly SceneryLevel[] = ['low', 'medium', 'high'];

export interface SceneryProfile {
  level: SceneryLevel;
  /** Multiplier on how many trees stand in each patch of forest (1 = the standard planting). */
  treeDensity: number;
  /** The dense, detailed trees are drawn out to this distance in metres (0 = there is no near level, only the sparse trees). */
  treeNearM: number;
  /** The sparse trees are drawn out to this distance in metres. */
  treeFarM: number;
  /** Near trees use the richer models (about 1.5 to 1.7 times the triangles). */
  treeRich: boolean;
  /** Trees within this many metres are drawn with every spray of leaves, and from there out to `treeMidM` with a lighter model of the same tree (0 = neither). */
  treeCloseM: number;
  treeMidM: number;
  /** Near trees bend in the wind. */
  treeSway: boolean;
  /** Every tree throws a shadow on the ground. */
  treeShadows: boolean;
  /** Multiplier on the distances at which the two sharpest terrain meshes (and the satellite detail photo and the roads that sit on them) are used. */
  terrainReach: number;
  /** Multiplier on the distance each class of building is drawn out to. */
  buildingReach: number;
}

export const SCENERY_PROFILES: Record<SceneryLevel, SceneryProfile> = {
  low: { level: 'low', treeDensity: 0.7, treeNearM: 0, treeFarM: 2000, treeRich: false, treeCloseM: 0, treeMidM: 0, treeSway: false, treeShadows: false, terrainReach: 0.8, buildingReach: 0.7 },
  medium: { level: 'medium', treeDensity: 1, treeNearM: 800, treeFarM: 3000, treeRich: false, treeCloseM: 35, treeMidM: 130, treeSway: true, treeShadows: true, terrainReach: 1, buildingReach: 1 },
  high: { level: 'high', treeDensity: 1.4, treeNearM: 1000, treeFarM: 4500, treeRich: true, treeCloseM: 70, treeMidM: 240, treeSway: true, treeShadows: true, terrainReach: 1.5, buildingReach: 1.4 },
};

export function isSceneryLevel(v: string | null | undefined): v is SceneryLevel {
  return v === 'low' || v === 'medium' || v === 'high';
}

/** The profile an address asks for (`?scenery=`); anything else is the standard (medium) one. */
export function sceneryFromParams(params: URLSearchParams): SceneryProfile {
  const v = params.get('scenery');
  return SCENERY_PROFILES[isSceneryLevel(v) ? v : 'medium'];
}

/**
 * The distances (metres) at which a tree level fades. The near level dissolves out over the last eighth of its range as the far level dissolves in;
 * the far level dissolves out over its last tenth. With no near level (`nearM` 0) the far level is fully there from the aircraft outwards.
 * Returns [near fade starts, near fade ends / far fade starts, far fade out starts, far fade out ends].
 */
export function treeFadeRange(nearM: number, farM: number): [number, number, number, number] {
  const far: [number, number] = [farM * 0.9, farM];
  if (nearM <= 0) return [-2, -1, far[0], far[1]];
  return [nearM * 0.875, nearM, far[0], far[1]];
}

/**
 * Whether a tree batch (a 1.6 km square) needs its sparse far trees built and drawn. `dNear` and `dFar` are the distances to the batch's nearest
 * and farthest corner. The trees fade by their own distance in the shader, so what decides it is whether any tree in the batch lies beyond where
 * the dense level has faded out, not how far away the nearest edge is. Using the nearest edge (as the first version did) left a ring of bare
 * ground 1-3 km out wherever a batch straddled the near range, and the bigger near range of the high tier made the ring wider.
 */
export function treeFarLevelWanted(dNear: number, dFar: number, nearM: number, farM: number, wasVisible: boolean): boolean {
  if (dNear >= farM * (wasVisible ? 1.1 : 1)) return false;
  return nearM <= 0 || dFar > nearM * 0.8;
}

/** The terrain mesh distance limits for a reach: the two sharpest levels scale, the two coarse ones stay (they run out into the fog anyway). */
export function scaledTerrainLimits(limits: readonly number[], reach: number): number[] {
  return limits.map((m, k) => (k < 2 ? m * reach : m));
}
