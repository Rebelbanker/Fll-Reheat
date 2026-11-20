import { describe, expect, it } from 'vitest';
import { BLOOM_THRESHOLD, SHOULDER_START, bloomContribution, shoulder } from '../src/render/postfx';

describe('highlight shoulder', () => {
  it('leaves everything below the start untouched, so the ordinary scene looks as it did', () => {
    for (const x of [0, 0.05, 0.3, 0.5, SHOULDER_START]) expect(shoulder(x)).toBeCloseTo(x, 10);
  });
  it('is continuous at the start and rises smoothly (no step, no kink in the slope)', () => {
    const e = 1e-4;
    expect(shoulder(SHOULDER_START + e) - shoulder(SHOULDER_START)).toBeCloseTo(e, 6);
    expect((shoulder(SHOULDER_START + e) - shoulder(SHOULDER_START)) / e).toBeGreaterThan(0.99);
  });
  it('never reaches white, always keeps order (a brighter input is never darker), and never exceeds 1', () => {
    let prev = 0;
    for (let x = 0; x <= 200; x += 0.25) {
      const y = shoulder(x);
      expect(y).toBeGreaterThanOrEqual(prev);
      expect(y).toBeLessThanOrEqual(1);
      prev = y;
    }
    expect(shoulder(1)).toBeLessThan(1);
    expect(shoulder(1)).toBeGreaterThan(0.9);
    expect(shoulder(8)).toBeGreaterThan(0.99);
  });
});

describe('bloom threshold', () => {
  it('lets nothing glow that the screen can show without clipping, well below the threshold', () => {
    expect(bloomContribution(0)).toBe(0);
    expect(bloomContribution(0.3)).toBe(0);
    expect(bloomContribution(0.5)).toBeLessThan(0.01);
  });
  it('ramps in smoothly round the threshold and passes everything above it', () => {
    let prev = 0;
    for (let b = 0.3; b <= 3; b += 0.05) {
      const out = bloomContribution(b) * b;
      expect(out).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = out;
    }
    expect(bloomContribution(4) * 4).toBeCloseTo(4 - BLOOM_THRESHOLD, 5);
  });
});
