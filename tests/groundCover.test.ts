import { describe, expect, it } from 'vitest';
import {
  COVER_PATCH_M,
  COVER_STRIDE,
  generateGroundCoverPatch,
  inferProceduralGroundClass,
} from '../src/world/groundCover';
import { GROUND } from '../src/world/landcover';
import { createGroundDetailNode, DETAIL_SCALES, groundNormalTexture, noiseOffset } from '../src/render/groundDetail';

describe('procedural ground cover', () => {
  it('infers plausible Icelandic ground classes from elevation and slope when landcover is absent', () => {
    expect(inferProceduralGroundClass(100, 100, 0.5, 0.0)).toBe(GROUND.water);
    expect(inferProceduralGroundClass(100, 100, 950, 0.05)).toBe(GROUND.snow);
    expect(inferProceduralGroundClass(100, 100, 200, 0.35)).toBe(GROUND.bare);
    expect(inferProceduralGroundClass(100, 100, 600, 0.12)).toBe(GROUND.bare);
    const low = inferProceduralGroundClass(4200, 1800, 45, 0.03);
    expect([GROUND.grass, GROUND.moss, GROUND.shrub, GROUND.wetland]).toContain(low);
  });

  it('generates deterministic volcanic boulders, moss hummocks, scrub, and tussocks on lowlands', () => {
    const input = {
      x0: 1600,
      y0: 2400,
      heightAt: (x: number, y: number) => 45 + Math.sin(x * 0.004) * 18 + Math.cos(y * 0.003) * 12,
      density: 1.0,
    };
    const a = generateGroundCoverPatch(input);
    const b = generateGroundCoverPatch(input);
    expect(a.nRock).toBeGreaterThan(0);
    expect(a.nLavaMound).toBeGreaterThan(0);
    expect(a.nScrub).toBeGreaterThan(0);
    expect(a.nTussock).toBeGreaterThan(0);
    expect(a.nRock).toBe(b.nRock);
    expect(Array.from(a.rock)).toEqual(Array.from(b.rock));
    expect(Array.from(a.scrub)).toEqual(Array.from(b.scrub));
  });

  it('respects water, urban cells, and airfield exclusion zones completely', () => {
    // Open sea produces zero ground cover
    const sea = generateGroundCoverPatch({
      x0: 0,
      y0: 0,
      heightAt: () => 0,
    });
    expect(sea.nRock + sea.nLavaMound + sea.nScrub + sea.nTussock).toBe(0);

    // Built-up urban area produces zero rocks/scrub/tussocks
    const urban = generateGroundCoverPatch({
      x0: 0,
      y0: 0,
      heightAt: () => 40,
      landByteAt: () => GROUND.built,
    });
    expect(urban.nRock + urban.nLavaMound + urban.nScrub + urban.nTussock).toBe(0);

    // Airfield exclusion disc keeps every item strictly outside the clearance radius
    const cx = COVER_PATCH_M * 0.5;
    const cy = COVER_PATCH_M * 0.5;
    const radius = 260;
    const plan = generateGroundCoverPatch({
      x0: 0,
      y0: 0,
      heightAt: () => 50,
      landByteAt: () => GROUND.moss,
      exclusions: [{ x: cx, y: cy, radiusM: radius }],
    });
    const checkOutside = (buf: Float32Array, count: number) => {
      for (let i = 0; i < count; i++) {
        const wx = buf[i * COVER_STRIDE]!;
        const wy = buf[i * COVER_STRIDE + 1]!;
        expect(Math.hypot(wx - cx, wy - cy)).toBeGreaterThan(radius);
      }
    };
    checkOutside(plan.rock, plan.nRock);
    checkOutside(plan.lavaMound, plan.nLavaMound);
    checkOutside(plan.scrub, plan.nScrub);
    checkOutside(plan.tussock, plan.nTussock);
  });

  it('places only snow-dusted alpine boulders (no lowland scrub/tussocks) on high snowy mountains', () => {
    const alpine = generateGroundCoverPatch({
      x0: 8000,
      y0: 8000,
      heightAt: (x, y) => 850 + (x - 8000) * 0.24 + Math.sin(y * 0.01) * 15,
      landByteAt: () => GROUND.snow,
    });
    expect(alpine.nRock).toBeGreaterThan(0);
    expect(alpine.nScrub).toBe(0);
    expect(alpine.nTussock).toBe(0);
    expect(alpine.nLavaMound).toBe(0);
  });
});

describe('tiling-free terrain shader', () => {
  it('provides TSL hex-tiling & multi-scale detail constants without fixed periodic stamps', () => {
    expect(typeof createGroundDetailNode).toBe('function');
    expect(DETAIL_SCALES.length).toBeGreaterThanOrEqual(5);
    const [u, v] = noiseOffset(0, 12345.67, -8910.11);
    expect(u).toBeGreaterThanOrEqual(0);
    expect(u).toBeLessThan(1);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(1);
    expect(typeof groundNormalTexture).toBe('function');
  });
});
