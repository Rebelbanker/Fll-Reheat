import { describe, expect, it } from 'vitest';
import { SHADOW_FULL_SUN, SHADOW_MAX_LENGTH, SHADOW_NO_SUN, SHADOW_FRAG, SHADOW_VERT, shadowQuad, treeShadowLength, treeShadowMaterial, treeShadowSun, setTreeShadowSun } from '../src/render/treeShadow';

// Tree shadows: a streak on the ground away from the sun, as long as the tree is tall over the tangent of the sun's height, faint when the sun is low
// or behind cloud, and gone at night.

const sunAt = (elevDeg: number, azimuthDeg: number) => {
  const e = (elevDeg * Math.PI) / 180;
  const a = (azimuthDeg * Math.PI) / 180; // compass bearing of the sun: 0 north, 90 east
  // three.js axes: x east, y up, z south.
  return { x: Math.cos(e) * Math.sin(a), y: Math.sin(e), z: -Math.cos(e) * Math.cos(a) };
};

describe('tree shadow geometry', () => {
  it('falls away from the sun', () => {
    // Sun in the east: the shadow runs west (-x).
    const east = treeShadowSun(sunAt(30, 90), 1);
    expect(east.dirX).toBeCloseTo(-1, 6);
    expect(Math.abs(east.dirZ)).toBeLessThan(1e-6);
    // Sun in the south (z positive in three.js): the shadow runs north (-z).
    const south = treeShadowSun(sunAt(30, 180), 1);
    expect(south.dirZ).toBeCloseTo(-1, 6);
    expect(Math.hypot(south.dirX, south.dirZ)).toBeCloseTo(1, 6);
  });

  it('is as long as the tree is tall over tan(sun height)', () => {
    for (const elev of [15, 25, 45, 60]) {
      const s = treeShadowSun(sunAt(elev, 200), 1);
      expect(treeShadowLength(10, s)).toBeCloseTo(10 / Math.tan((elev * Math.PI) / 180), 4);
    }
    // 45 degrees: as long as the tree is tall.
    expect(treeShadowLength(12, treeShadowSun(sunAt(45, 0), 1))).toBeCloseTo(12, 4);
  });

  it('is capped for a very low sun', () => {
    const s = treeShadowSun(sunAt(2, 90), 1);
    expect(s.lengthPerM).toBe(SHADOW_MAX_LENGTH);
  });

  it('fades with a low sun, vanishes at night and under cloud', () => {
    expect(treeShadowSun(sunAt(-5, 90), 1).strength).toBe(0);
    expect(treeShadowSun({ x: 1, y: SHADOW_NO_SUN, z: 0 }, 1).strength).toBe(0);
    expect(treeShadowSun({ x: 1, y: SHADOW_FULL_SUN, z: 0 }, 1).strength).toBe(1);
    const mid = treeShadowSun(sunAt(4, 90), 1).strength;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(treeShadowSun(sunAt(40, 90), 0).strength).toBe(0);
    expect(treeShadowSun(sunAt(40, 90), 0.5).strength).toBeCloseTo(0.5, 6);
    expect(treeShadowSun(sunAt(40, 90), 3).strength).toBe(1);
  });

  it('copes with the sun straight overhead', () => {
    const s = treeShadowSun({ x: 0, y: 1, z: 0 }, 1);
    expect(Number.isFinite(s.dirX + s.dirZ + s.lengthPerM)).toBe(true);
    expect(s.lengthPerM).toBe(0);
  });
});

describe('tree shadow drawing', () => {
  it('shares one material, set from the sun, with no fog and no depth writing', () => {
    const m = treeShadowMaterial();
    expect(m.transparent).toBe(true);
    expect(m.depthWrite).toBe(false);
    setTreeShadowSun(m, treeShadowSun(sunAt(30, 120), 0.8));
    const u = m.uniforms.uTS!.value as { x: number; y: number; z: number; w: number };
    expect(Math.hypot(u.x, u.y)).toBeCloseTo(1, 6);
    expect(u.z).toBeCloseTo(1 / Math.tan((30 * Math.PI) / 180), 4);
    expect(u.w).toBeCloseTo(0.8, 6);
  });

  it('reads the tree matrix, the slope and the sun in the shader', () => {
    expect(SHADOW_VERT).toContain('instanceMatrix');
    expect(SHADOW_VERT).toContain('aSlope');
    expect(SHADOW_VERT).toContain('uTS');
    expect(SHADOW_FRAG).toContain('discard');
  });

  it('is one quad', () => {
    const g = shadowQuad();
    expect(g.getAttribute('position').count).toBe(4);
    expect(g.index!.count).toBe(6);
  });
});
