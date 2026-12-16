import { describe, expect, it } from 'vitest';
import { aoForShadows, graphicsProfileToParams, resolveGraphicsProfile, sanitizeGraphicsOverrides } from '../src/mission/graphics';
import { applyChoice, choiceFromParams, defaultChoice } from '../src/mission/mission';

describe('H-menu graphics settings', () => {
  it('keeps the old tier behaviour when nothing is overridden', () => {
    const low = resolveGraphicsProfile('low');
    expect([low.taa, low.seaReflections, low.wetReflections, low.mountainShadows, low.bloom]).toEqual([false, false, false, false, false]);
    expect(low.ao).toBe('off');
    const high = resolveGraphicsProfile('high');
    expect([high.taa, high.seaReflections, high.wetReflections, high.mountainShadows, high.bloom, high.autoExposure]).toEqual([true, true, true, true, true, true]);
    expect(high.ao).toBe(aoForShadows(high.shadows));
  });

  it('applies each effect override, and ambient occlusion follows the chosen shadows unless set', () => {
    const p = resolveGraphicsProfile('high', { taa: false, bloom: false, autoExposure: false, mountainShadows: false, airfx: 'off', maxDpr: 1, shadows: 'medium' });
    expect([p.taa, p.bloom, p.autoExposure, p.mountainShadows, p.airfx, p.maxDpr]).toEqual([false, false, false, false, 'off', 1]);
    expect(p.ao).toBe('medium');
    expect(resolveGraphicsProfile('high', { shadows: 'medium', ao: 'ultra' }).ao).toBe('ultra');
  });

  it('cannot have wet-ground reflections without sea reflections', () => {
    expect(resolveGraphicsProfile('high', { seaReflections: false }).wetReflections).toBe(false);
    expect(resolveGraphicsProfile('low', { seaReflections: true, wetReflections: true }).wetReflections).toBe(true);
  });

  it('throws away bad saved values', () => {
    expect(sanitizeGraphicsOverrides({ taa: 'yes', ao: 'max', airfx: 7, maxDpr: 3 })).toBeUndefined();
    expect(sanitizeGraphicsOverrides({ taa: false, maxDpr: 1.5 })).toEqual({ taa: false, maxDpr: 1.5 });
  });

  it('survives the trip through the web address (choice -> address -> choice)', () => {
    const ov = { taa: false, autoExposure: false, mountainShadows: false, wetReflections: false, ao: 'medium' as const, airfx: 'low' as const, maxDpr: 1 };
    const choice = { ...defaultChoice(), graphics: 'high' as const, graphicsOverrides: ov };
    const back = choiceFromParams(applyChoice(new URLSearchParams(''), choice));
    expect(resolveGraphicsProfile(back.graphics, back.graphicsOverrides)).toEqual(resolveGraphicsProfile('high', ov));
  });

  it('writes off as 0 so the game reads it the old way', () => {
    const p = graphicsProfileToParams('low');
    expect(p.taa).toBe('0');
    expect(p.ao).toBe('0');
    expect(graphicsProfileToParams('high', { airfx: 'off' }).airfx).toBe('0');
  });
});
