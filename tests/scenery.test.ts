import { describe, expect, it } from 'vitest';
import { applyGraphicsParam, GRAPHICS_PRESETS } from '../src/mission/mission';
import {
  SCENERY_LEVELS, SCENERY_PROFILES, isSceneryLevel, sceneryFromParams, scaledTerrainLimits, treeFadeRange, treeFarLevelWanted,
} from '../src/world/scenery';
import { BUILDING_RANGE_M, TERRAIN_LIMIT_M, buildingBatchShouldRelease, buildingBatchVisible, terrainLevelFor } from '../src/world/lod';
import { GROUND, LC_CELLS, LandCoverField } from '../src/world/landcover';
import { SPECIES, plantTrees } from '../src/world/trees';
import { treeGeometry, treeModelBudget } from '../src/render/treeModels';
import { newTreeRange, treeMaterial, newTreeSway, treePresence, TREE_END_FROM_M, TREE_END_TO_M, TREE_FADE_FROM_M, TREE_FADE_TO_M } from '../src/render/treeMaterial';
import { treeShadowMaterial } from '../src/render/treeShadow';

const q = (s: string) => new URLSearchParams(s);
const ALL = [SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const;

describe('scenery tiers', () => {
  const { low, medium, high } = SCENERY_PROFILES;

  it('has a profile for every level, named by its own key', () => {
    for (const l of SCENERY_LEVELS) expect(SCENERY_PROFILES[l].level).toBe(l);
    expect(SCENERY_LEVELS).toEqual(['low', 'medium', 'high']);
  });

  it('keeps medium exactly what the game has always drawn', () => {
    expect(medium).toMatchObject({ treeDensity: 1, treeNearM: 800, treeFarM: 3000, treeRich: false, treeSway: true, treeShadows: true, terrainReach: 1, buildingReach: 1 });
    expect([TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M]).toEqual([700, 800, 2700, 3000]);
  });

  it('gets steadily richer from low to high', () => {
    for (const key of ['treeDensity', 'treeNearM', 'treeFarM', 'terrainReach', 'buildingReach'] as const) {
      expect(low[key], key).toBeLessThan(medium[key]);
      expect(medium[key], key).toBeLessThan(high[key]);
    }
    expect(low.treeRich).toBe(false);
    expect(high.treeRich).toBe(true);
    expect(low.treeSway).toBe(false);
    expect(low.treeShadows).toBe(false);
    expect(high.treeSway && high.treeShadows).toBe(true);
  });

  it('has no dense near level on the low tier, and keeps the sparse trees in reach of the low tier\'s own ground', () => {
    expect(low.treeNearM).toBe(0);
    expect(low.treeFarM).toBeGreaterThan(0);
  });

  it('reads ?scenery= and falls back to medium', () => {
    expect(sceneryFromParams(q('scenery=high'))).toBe(high);
    expect(sceneryFromParams(q('scenery=low'))).toBe(low);
    expect(sceneryFromParams(q(''))).toBe(medium);
    expect(sceneryFromParams(q('scenery=ultra'))).toBe(medium);
    expect(isSceneryLevel('medium')).toBe(true);
    expect(isSceneryLevel('best')).toBe(false);
    expect(isSceneryLevel(null)).toBe(false);
  });

  it('follows the graphics level, with ?scenery= winning when the address names it', () => {
    expect(sceneryFromParams(applyGraphicsParam(q('gfx=fast')))).toBe(low);
    expect(sceneryFromParams(applyGraphicsParam(q('gfx=balanced')))).toBe(medium);
    expect(sceneryFromParams(applyGraphicsParam(q('gfx=best')))).toBe(high);
    expect(sceneryFromParams(applyGraphicsParam(q('gfx=best&scenery=low')))).toBe(low);
    expect(sceneryFromParams(applyGraphicsParam(q('gfx=fast&scenery=high')))).toBe(high);
    for (const g of ['fast', 'best'] as const) expect(isSceneryLevel(GRAPHICS_PRESETS[g].scenery)).toBe(true);
  });
});

describe('fade distances', () => {
  it('works out the standard bands from the near and far range', () => {
    expect(treeFadeRange(800, 3000)).toEqual([700, 800, 2700, 3000]);
    expect(treeFadeRange(1000, 4500)).toEqual([875, 1000, 4050, 4500]);
  });

  it('puts the far trees fully in from the aircraft outwards when there is no near level', () => {
    const r = treeFadeRange(0, 2000);
    for (const d of [0, 1, 50, 500, 1800]) expect(treePresence(1, d, r)).toBe(1);
    expect(treePresence(1, 2000, r)).toBe(0);
    expect(treePresence(0, 10, r)).toBe(0);
  });

  it('keeps the two levels adding to 1 across the band of any tier', () => {
    for (const t of Object.values(SCENERY_PROFILES)) {
      if (t.treeNearM <= 0) continue;
      const r = treeFadeRange(t.treeNearM, t.treeFarM);
      for (let d = r[0]; d <= r[1]; d += 7) expect(treePresence(0, d, r) + treePresence(1, d, r)).toBeCloseTo(1, 10);
    }
  });

  it('hands the tier\'s range to the tree and shadow shaders through one shared uniform', () => {
    const range = newTreeRange(1000, 4500);
    expect(range.value.toArray()).toEqual([875, 1000, 4050, 4500]);
    const m = treeMaterial(0, newTreeSway(), range);
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: '#include <common>\n#include <color_vertex>\n#include <project_vertex>', fragmentShader: '#include <common>\n#include <color_fragment>' };
    m.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.uTreeRange).toBe(range);
    expect(shader.vertexShader).toContain('uniform vec4 uTreeRange');
    expect(shader.vertexShader).not.toContain('700.0'); // no distance is baked into the shader any more
    const shadow = treeShadowMaterial(1, undefined, range);
    expect(shadow.uniforms.uTreeRange).toBe(range);
    expect(shadow.vertexShader).toContain('uTreeRange');
    expect(shadow.vertexShader).not.toContain('2700.0');
  });

  it('builds a still near material (no sway) for the low tier, with its own shader key', () => {
    const windy = treeMaterial(0, newTreeSway(), newTreeRange(), true);
    const still = treeMaterial(0, newTreeSway(), newTreeRange(), false);
    expect((still as unknown as { defines: Record<string, string> }).defines).not.toHaveProperty('TREE_SWAY');
    expect((windy as unknown as { defines: Record<string, string> }).defines).toHaveProperty('TREE_SWAY');
    expect(still.customProgramCacheKey()).not.toBe(windy.customProgramCacheKey());
  });
});

describe('planting by density', () => {
  const field = new LandCoverField(new Uint8Array(LC_CELLS * LC_CELLS).fill(GROUND.forest | (7 << 4) | 128));
  const count = (density: number, level: 0 | 1 = 0) => {
    const p = plantTrees(field, 5, 9, 0, 0, 40, level, density);
    return p.nConifer + p.nBroad;
  };

  it('defaults to the standard planting', () => {
    const a = plantTrees(field, 5, 9, 0, 0, 40, 0);
    const b = plantTrees(field, 5, 9, 0, 0, 40, 0, 1);
    expect(Array.from(a.conifer)).toEqual(Array.from(b.conifer));
  });

  it('plants about density times as many trees', () => {
    const base = count(1);
    expect(count(0.5) / base).toBeGreaterThan(0.42);
    expect(count(0.5) / base).toBeLessThan(0.58);
    expect(count(1.4) / base).toBeGreaterThan(1.3);
    expect(count(1.4) / base).toBeLessThan(1.5);
    expect(count(1.4, 1) / count(1, 1)).toBeGreaterThan(1.25);
  });

  it('keeps the trees of a thinner planting where the thicker planting has them', () => {
    const thin = plantTrees(field, 5, 9, 0, 0, 40, 0, 0.5);
    const thick = plantTrees(field, 5, 9, 0, 0, 40, 0, 1.4);
    const key = (buf: Float32Array, i: number) => `${buf[i * 7]!.toFixed(3)},${buf[i * 7 + 1]!.toFixed(3)}`;
    const inThick = new Set<string>();
    for (let i = 0; i < thick.nConifer; i++) inThick.add(key(thick.conifer, i));
    let shared = 0;
    for (let i = 0; i < thin.nConifer; i++) if (inThick.has(key(thin.conifer, i))) shared++;
    expect(shared / thin.nConifer).toBeGreaterThan(0.9);
  });

  it('never overruns its buffer at the highest density', () => {
    const p = plantTrees(field, 1, 1, 0, 0, 80, 0, 2);
    expect(p.nConifer + p.nBroad).toBeGreaterThan(0);
  });
});

describe('rich tree models', () => {
  it('has a richer near model than the standard one for every species, and shares them', () => {
    for (const sp of ALL) {
      const std = treeGeometry(sp, 0, false).getAttribute('position').count / 3;
      const rich = treeGeometry(sp, 0, true).getAttribute('position').count / 3;
      expect(rich, `species ${sp}`).toBeGreaterThan(std * 1.3);
      expect(rich, `species ${sp}`).toBeLessThan(std * 2);
      expect(treeGeometry(sp, 0, true)).toBe(treeGeometry(sp, 0, true));
      expect(treeGeometry(sp, 0, true)).not.toBe(treeGeometry(sp, 0, false));
    }
  });

  it('keeps rich trees within the tree\'s unit box and standing on the ground', () => {
    for (const sp of ALL) {
      const p = treeGeometry(sp, 0, true).getAttribute('position');
      let minY = 9, maxY = -9, maxR = 0;
      for (let i = 0; i < p.count; i++) {
        minY = Math.min(minY, p.getY(i));
        maxY = Math.max(maxY, p.getY(i));
        maxR = Math.max(maxR, Math.hypot(p.getX(i), p.getZ(i)));
      }
      expect(minY).toBeGreaterThanOrEqual(-0.01);
      expect(maxY).toBeLessThanOrEqual(1.001);
      expect(maxY).toBeGreaterThan(0.85);
      expect(maxR).toBeLessThan(0.75);
    }
  });

  it('asks for the same far model whether or not rich is set', () => {
    for (const sp of ALL) expect(treeGeometry(sp, 1, true)).toBe(treeGeometry(sp, 1, false));
  });

  it('keeps the richest near tree to a sensible budget (from about fifty to about a hundred and fifty triangles)', () => {
    const b = treeModelBudget(true);
    for (const sp of ALL) {
      expect(b[sp][0]).toBeGreaterThan(40);
      expect(b[sp][0]).toBeLessThan(150);
    }
  });
});

describe('terrain and building reach', () => {
  it('scales the two sharp terrain levels and leaves the coarse ones', () => {
    const lim = scaledTerrainLimits(TERRAIN_LIMIT_M, 1.5);
    expect(lim[0]).toBe(9000);
    expect(lim[1]).toBe(24000);
    expect(lim[2]).toBe(TERRAIN_LIMIT_M[2]);
    expect(lim[3]).toBe(TERRAIN_LIMIT_M[3]);
    expect(scaledTerrainLimits(TERRAIN_LIMIT_M, 1)).toEqual([...TERRAIN_LIMIT_M]);
    for (const r of [0.8, 1, 1.5]) {
      const l = scaledTerrainLimits(TERRAIN_LIMIT_M, r);
      for (let k = 1; k < 4; k++) expect(l[k]!).toBeGreaterThan(l[k - 1]!);
    }
  });

  it('picks mesh levels from the tier\'s own limits', () => {
    const high = scaledTerrainLimits(TERRAIN_LIMIT_M, 1.5);
    const low = scaledTerrainLimits(TERRAIN_LIMIT_M, 0.8);
    expect(terrainLevelFor(8000, -1)).toBe(1);
    expect(terrainLevelFor(8000, -1, high)).toBe(0);
    expect(terrainLevelFor(5500, -1)).toBe(0);
    expect(terrainLevelFor(5500, -1, low)).toBe(1);
    expect(terrainLevelFor(5000, -1, TERRAIN_LIMIT_M)).toBe(terrainLevelFor(5000, -1));
  });

  it('keeps the hysteresis against the tier\'s limits', () => {
    const high = scaledTerrainLimits(TERRAIN_LIMIT_M, 1.5);
    expect(terrainLevelFor(high[0]! * 1.05, 0, high)).toBe(0);
    expect(terrainLevelFor(high[0]! * 1.15, 0, high)).toBe(1);
  });

  it('draws buildings farther out on a higher reach, and releases them later', () => {
    const r = BUILDING_RANGE_M[3]!;
    expect(buildingBatchVisible(3, r * 1.2, false)).toBe(false);
    expect(buildingBatchVisible(3, r * 1.2, false, 1.4)).toBe(true);
    expect(buildingBatchVisible(3, r * 0.8, false, 0.7)).toBe(false);
    expect(buildingBatchShouldRelease(3, r * 1.7)).toBe(true);
    expect(buildingBatchShouldRelease(3, r * 1.7, 1.4)).toBe(false);
  });
});

describe('far trees in batches that straddle the near range', () => {
  const B = 1600;
  it('builds the far level for a batch whose near edge is inside the dense range but whose far corner is well outside it', () => {
    // High tier: near range 1000 m. A batch 700 m away (near edge) reaches about 2.9 km at its far corner; its trees past 1 km were missing.
    expect(treeFarLevelWanted(700, 700 + B * Math.SQRT2, 1000, 4500, false)).toBe(true);
    // The same for the medium tier (800 m near range) and a batch 500 m away.
    expect(treeFarLevelWanted(500, 500 + B * Math.SQRT2, 800, 3000, false)).toBe(true);
  });
  it('builds it for a batch right under the aircraft, where the dense trees fade out at 875-1000 m and the far ones must fade in', () => {
    expect(treeFarLevelWanted(0, B / Math.SQRT2 + 100, 1000, 4500, false)).toBe(true);
  });
  it('skips it only when every tree in the batch is inside where the far level has not started to appear', () => {
    expect(treeFarLevelWanted(0, 700, 1000, 4500, false)).toBe(false);
    expect(treeFarLevelWanted(0, 790, 1000, 4500, false)).toBe(false);
  });
  it('stops at the far range, with a 10 % dead band once visible', () => {
    expect(treeFarLevelWanted(4500, 6100, 1000, 4500, false)).toBe(false);
    expect(treeFarLevelWanted(4600, 6200, 1000, 4500, true)).toBe(true);
    expect(treeFarLevelWanted(4960, 6500, 1000, 4500, true)).toBe(false);
  });
  it('with no dense level (low tier) the far trees start at the aircraft', () => {
    expect(treeFarLevelWanted(0, 300, 0, 2000, false)).toBe(true);
  });
  it('is a superset of the old nearest-edge rule, so no batch that used to get far trees loses them', () => {
    for (const nearM of [0, 800, 1000]) {
      for (let d = 0; d < 5000; d += 97) {
        const old = (nearM <= 0 || d > nearM * 0.8) && d < 4500;
        if (old) expect(treeFarLevelWanted(d, d + B * Math.SQRT2, nearM, 4500, false)).toBe(true);
      }
    }
  });
});
