import { describe, expect, it } from 'vitest';
import { SPECIES } from '../src/world/trees';
import { FOLIAGE_TINT, treeGeometry, treeModelBudget } from '../src/render/treeModels';
import { buildingBoxGeometry, buildingHouseGeometry } from '../src/render/worldBuildings';

function srgbHexToLuma(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  const r = ((v >> 16) & 255) / 255;
  const g = ((v >> 8) & 255) / 255;
  const b = (v & 255) / 255;
  return r * 0.299 + g * 0.587 + b * 0.114;
}

describe('photorealistic scenery realism invariants', () => {
  it('builds recessed parapet flat-roof blocks within unit [±0.5, 0..1] bounds', () => {
    const geo = buildingBoxGeometry();
    const pos = geo.getAttribute('position');
    const nrm = geo.getAttribute('normal');
    expect(pos.count).toBe(13 * 6); // inner roof + 4 copings + 4 inner parapets + 4 outer walls
    let hasRecessedDeck = false;
    let hasTopCoping = false;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      expect(x).toBeGreaterThanOrEqual(-0.501);
      expect(x).toBeLessThanOrEqual(0.501);
      expect(y).toBeGreaterThanOrEqual(-0.001);
      expect(y).toBeLessThanOrEqual(1.001);
      expect(z).toBeGreaterThanOrEqual(-0.501);
      expect(z).toBeLessThanOrEqual(0.501);
      if (nrm.getY(i) > 0.9 && Math.abs(y - 0.965) < 1e-4) hasRecessedDeck = true;
      if (nrm.getY(i) > 0.9 && Math.abs(y - 1.0) < 1e-4) hasTopCoping = true;
    }
    expect(hasRecessedDeck).toBe(true);
    expect(hasTopCoping).toBe(true);
  });

  it('builds gabled Icelandic houses with slight roof overhang and grounded walls', () => {
    const geo = buildingHouseGeometry();
    const pos = geo.getAttribute('position');
    let maxOverhangX = 0;
    let maxOverhangZ = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      expect(y).toBeGreaterThanOrEqual(-0.001);
      expect(y).toBeLessThanOrEqual(1.001);
      maxOverhangX = Math.max(maxOverhangX, Math.abs(pos.getX(i)));
      maxOverhangZ = Math.max(maxOverhangZ, Math.abs(pos.getZ(i)));
    }
    expect(maxOverhangX).toBeGreaterThan(0.52);
    expect(maxOverhangZ).toBeGreaterThan(0.53);
    expect(maxOverhangX).toBeLessThan(0.60);
    expect(maxOverhangZ).toBeLessThan(0.60);
  });

  it('keeps sub-arctic tree FOLIAGE_TINT muted (no neon greens) while staying within triangle budget', () => {
    const budget = treeModelBudget(false);
    for (const sp of [SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const) {
      expect(budget[sp][0]).toBeLessThan(260);
      expect(budget[sp][1]).toBeLessThan(budget[sp][0]);
      const g0 = treeGeometry(sp, 0, true);
      expect(g0.getAttribute('position').count / 3).toBeLessThan(360);
      for (const hex of FOLIAGE_TINT[sp]) {
        const luma = srgbHexToLuma(hex);
        expect(luma).toBeGreaterThan(0.05);
        expect(luma).toBeLessThan(0.42);
      }
    }
  });
});
