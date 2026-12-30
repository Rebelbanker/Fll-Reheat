import { describe, expect, it } from 'vitest';
import { julianDay, moonPosition } from '../src/sim/moon';

const KEF = [63.98, -22.6] as const;
const at = (month: number, day: number, hour: number) => moonPosition(julianDay(1986, month, day, hour), ...KEF);

describe('the moon of March 1986', () => {
  it('was new on the 10th, half on the 18th and full on the 26th', () => {
    expect(at(3, 10, 14.9).lit).toBeLessThan(0.01);
    expect(at(3, 18, 16.6).lit).toBeGreaterThan(0.45);
    expect(at(3, 18, 16.6).lit).toBeLessThan(0.55);
    expect(at(3, 26, 3).lit).toBeGreaterThan(0.99);
  });
});
