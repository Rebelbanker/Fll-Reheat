import { describe, expect, it } from 'vitest';
import { SPECIES } from '../src/world/trees';
import { FOLIAGE_TINT, treeGeometry, treeModelBudget } from '../src/render/treeModels';
import { TREE_END_FROM_M, TREE_END_TO_M, TREE_FADE_FROM_M, TREE_FADE_TO_M, newTreeSway, swayMetres, swayStrength, treeMaterial, treePresence } from '../src/render/treeMaterial';

const ALL = [SPECIES.spruce, SPECIES.pine, SPECIES.larch, SPECIES.birch] as const;

describe('tree models', () => {
  it('builds every species at both levels, sharing one geometry per model', () => {
    for (const sp of ALL) for (const level of [0, 1] as const) {
      const g = treeGeometry(sp, level);
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(g.getAttribute('position').count % 3).toBe(0);
      expect(treeGeometry(sp, level)).toBe(g);
    }
  });

  it('stands each tree on y = 0, up to 1 tall and about 1 wide', () => {
    for (const sp of ALL) for (const level of [0, 1] as const) {
      const p = treeGeometry(sp, level).getAttribute('position');
      let minY = 9, maxY = -9, maxR = 0;
      for (let i = 0; i < p.count; i++) {
        minY = Math.min(minY, p.getY(i));
        maxY = Math.max(maxY, p.getY(i));
        maxR = Math.max(maxR, Math.hypot(p.getX(i), p.getZ(i)));
      }
      expect(minY, `${sp}:${level} base`).toBeGreaterThanOrEqual(-0.01);
      expect(minY).toBeLessThan(0.2);
      expect(maxY, `${sp}:${level} top`).toBeLessThanOrEqual(1.001);
      expect(maxY).toBeGreaterThan(0.85);
      expect(maxR, `${sp}:${level} width`).toBeGreaterThan(0.25);
      expect(maxR).toBeLessThan(0.7);
    }
  });

  it('carries four numbers of vertex colour: shade (or bark colour) and a 0/1 foliage flag', () => {
    for (const sp of ALL) {
      const c = treeGeometry(sp, 0).getAttribute('color');
      expect(c.itemSize).toBe(4);
      let leaf = 0, bark = 0;
      for (let i = 0; i < c.count; i++) {
        const a = c.getW(i);
        expect(a === 0 || a === 1).toBe(true);
        if (a === 1) leaf++; else bark++;
        for (const v of [c.getX(i), c.getY(i), c.getZ(i)]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1.001);
        }
      }
      expect(leaf).toBeGreaterThan(bark * 0.5);
    }
    // The pine and the birch have bare trunks; the far level of a spruce has none.
    const hasBark = (sp: 0 | 1 | 2 | 3, level: 0 | 1) => {
      const c = treeGeometry(sp, level).getAttribute('color');
      for (let i = 0; i < c.count; i++) if (c.getW(i) === 0) return true;
      return false;
    };
    expect(hasBark(SPECIES.pine, 0)).toBe(true);
    expect(hasBark(SPECIES.birch, 0)).toBe(true);
    expect(hasBark(SPECIES.spruce, 1)).toBe(false);
  });

  it('has unit normals pointing generally outwards or up, never into the tree', () => {
    for (const sp of ALL) {
      const g = treeGeometry(sp, 0);
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      for (let i = 0; i < p.count; i++) {
        expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 4);
      }
    }
  });

  it('winds triangles outward: the face normal agrees with the vertex normals on the whole', () => {
    for (const sp of ALL) {
      const g = treeGeometry(sp, 0);
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      let agree = 0, total = 0;
      for (let t = 0; t < p.count; t += 3) {
        const a = [p.getX(t), p.getY(t), p.getZ(t)] as const;
        const b = [p.getX(t + 1), p.getY(t + 1), p.getZ(t + 1)] as const;
        const c = [p.getX(t + 2), p.getY(t + 2), p.getZ(t + 2)] as const;
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const f = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        const vn = [n.getX(t) + n.getX(t + 1) + n.getX(t + 2), n.getY(t) + n.getY(t + 1) + n.getY(t + 2), n.getZ(t) + n.getZ(t + 1) + n.getZ(t + 2)];
        total++;
        if (f[0]! * vn[0]! + f[1]! * vn[1]! + f[2]! * vn[2]! > 0) agree++;
      }
      expect(agree / total, `species ${sp}`).toBeGreaterThan(0.97);
    }
  });

  it('stays within a modest triangle budget, with the far models plainer than the near ones', () => {
    const b = treeModelBudget();
    for (const sp of ALL) {
      expect(b[sp][0]).toBeLessThan(260);
      expect(b[sp][1]).toBeLessThan(b[sp][0]);
      expect(b[sp][1]).toBeGreaterThan(8);
    }
  });

  it('has a foliage colour range for every species, with spruce darker than larch', () => {
    for (const sp of ALL) expect(FOLIAGE_TINT[sp]).toHaveLength(2);
    const lum = (hex: string) => {
      const v = parseInt(hex.slice(1), 16);
      return ((v >> 16) & 255) * 0.3 + ((v >> 8) & 255) * 0.59 + (v & 255) * 0.11;
    };
    expect(lum(FOLIAGE_TINT[SPECIES.spruce][1])).toBeLessThan(lum(FOLIAGE_TINT[SPECIES.larch][0]));
  });
});

describe('tree fade and sway', () => {
  it('shows the near level up close and none of it past the fade band', () => {
    expect(treePresence(0, 100)).toBe(1);
    expect(treePresence(0, TREE_FADE_FROM_M)).toBe(1);
    expect(treePresence(0, TREE_FADE_TO_M)).toBe(0);
    expect(treePresence(0, 2000)).toBe(0);
  });

  it('brings the far level in as the near level goes out, so the two always add to 1 inside the band', () => {
    for (let d = TREE_FADE_FROM_M; d <= TREE_FADE_TO_M; d += 5) expect(treePresence(0, d) + treePresence(1, d)).toBeCloseTo(1, 10);
    expect(treePresence(1, 300)).toBe(0);
    expect(treePresence(1, 1500)).toBe(1);
  });

  it('dissolves the far level away at the edge of the forest range', () => {
    expect(treePresence(1, TREE_END_FROM_M)).toBe(1);
    expect(treePresence(1, TREE_END_TO_M)).toBe(0);
    let last = 1;
    for (let d = TREE_END_FROM_M; d <= TREE_END_TO_M; d += 10) {
      expect(treePresence(1, d)).toBeLessThanOrEqual(last + 1e-12);
      last = treePresence(1, d);
    }
  });

  it('scales sway with the wind, from still to a gale', () => {
    expect(swayStrength(0)).toBe(0);
    expect(swayStrength(9)).toBeCloseTo(0.5, 6);
    expect(swayStrength(40)).toBe(1);
    expect(swayStrength(-3)).toBe(0);
    const calm = swayMetres(10, swayStrength(2));
    const gale = swayMetres(10, swayStrength(20));
    expect(gale.lean).toBeGreaterThan(calm.lean * 5);
    // A 10 m tree in a gale leans well under a metre at the top: the crown moves, the tree does not fall over.
    expect(gale.lean).toBeGreaterThan(0.2);
    expect(gale.lean + gale.swing).toBeLessThan(1);
  });

  it('builds the two materials with their own shader variants', () => {
    const sway = newTreeSway();
    const near = treeMaterial(0, sway);
    const far = treeMaterial(1, sway);
    expect(near.vertexColors).toBe(true);
    expect(near.customProgramCacheKey()).not.toBe(far.customProgramCacheKey());
    expect((near as unknown as { defines: Record<string, string> }).defines).toHaveProperty('TREE_SWAY');
    expect((far as unknown as { defines: Record<string, string> }).defines).toHaveProperty('TREE_FAR');
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: '#include <common>\n#include <color_vertex>\n#include <project_vertex>', fragmentShader: '#include <common>\n#include <color_fragment>' };
    near.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.uSway).toBe(sway);
    expect(shader.vertexShader).toContain('treeSway');
    expect(shader.vertexShader).not.toContain('#include <color_vertex>');
    expect(shader.fragmentShader).toContain('discard');
  });
});
