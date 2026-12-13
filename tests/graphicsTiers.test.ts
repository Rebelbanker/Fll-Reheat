import { describe, expect, it } from 'vitest';
import {
  GRAPHICS_TIERS,
  graphicsProfileToParams,
  isFoliageTier,
  normalizeGraphicsTier,
  resolveGraphicsProfile,
  sanitizeGraphicsOverrides,
  selectTierFromBenchmark,
} from '../src/mission/graphics';

describe('4-tier graphics fidelity ladder', () => {
  it('defines four ascending tiers and normalizes legacy preset aliases', () => {
    expect(GRAPHICS_TIERS).toEqual(['low', 'medium', 'high', 'ultra']);
    expect(normalizeGraphicsTier('fast')).toBe('low');
    expect(normalizeGraphicsTier('balanced')).toBe('medium');
    expect(normalizeGraphicsTier('best')).toBe('high');
    expect(normalizeGraphicsTier('ultra')).toBe('ultra');
    expect(normalizeGraphicsTier('invalid')).toBeNull();
  });

  it('resolves tier profiles with M1 floor up through M2 Max Ultra showcase', () => {
    const low = resolveGraphicsProfile('low');
    expect(low).toMatchObject({ clouds: 'low', shadows: 'low', ocean: 'low', scenery: 'low', foliage: 'low', resolutionScale: 0.75, bloom: false });

    const med = resolveGraphicsProfile('medium');
    expect(med).toMatchObject({ clouds: 'medium', shadows: 'medium', ocean: 'medium', scenery: 'medium', foliage: 'medium', resolutionScale: 1.0, bloom: true });

    const high = resolveGraphicsProfile('high');
    expect(high).toMatchObject({ clouds: 'high', shadows: 'high', ocean: 'high', scenery: 'high', foliage: 'high', resolutionScale: 1.0 });

    const ultra = resolveGraphicsProfile('ultra');
    expect(ultra).toMatchObject({ clouds: 'ultra', shadows: 'ultra', ocean: 'high', scenery: 'high', foliage: 'ultra', resolutionScale: 1.0 });
  });

  it('merges sanitized Advanced overrides cleanly including foliage density', () => {
    expect(isFoliageTier('off')).toBe(true);
    expect(isFoliageTier('ultra')).toBe(true);
    expect(isFoliageTier('extreme')).toBe(false);

    const ov = sanitizeGraphicsOverrides({ clouds: 'high', shadows: 'off', foliage: 'ultra', resolutionScale: 0.85, bogus: 123 });
    expect(ov).toEqual({ clouds: 'high', shadows: 'off', foliage: 'ultra', resolutionScale: 0.85 });

    const merged = resolveGraphicsProfile('medium', ov);
    expect(merged.tier).toBe('medium');
    expect(merged.clouds).toBe('high');
    expect(merged.shadows).toBe('off');
    expect(merged.ocean).toBe('medium');
    expect(merged.foliage).toBe('ultra');
    expect(merged.resolutionScale).toBe(0.85);

    const params = graphicsProfileToParams('medium', ov);
    expect(params.foliage).toBe('ultra');
  });
});

describe('GPU benchmark tier selector', () => {
  it('picks the highest ~60 FPS tier and NEVER auto-selects Ultra', () => {
    const m2Max = selectTierFromBenchmark(2.8, true);
    expect(m2Max.recommended).toBe('high');
    expect(m2Max.ultraViable).toBe(true);

    const midGpu = selectTierFromBenchmark(10.2, true);
    expect(midGpu.recommended).toBe('medium');
    expect(midGpu.ultraViable).toBe(false);

    const m1OrLow = selectTierFromBenchmark(18.5, true);
    expect(m1OrLow.recommended).toBe('low');
    expect(m1OrLow.ultraViable).toBe(false);

    const glFallback = selectTierFromBenchmark(3.0, false);
    expect(glFallback.recommended).toBe('high');
    expect(glFallback.ultraViable).toBe(false);
  });
});
