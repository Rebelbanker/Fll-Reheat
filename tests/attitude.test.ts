import { describe, expect, it } from 'vitest';
import { DEG, attitudeFromEuler, bodyAxes, eulerFromQuat } from '../src/sim';

describe('attitude', () => {
  it('points the nose at the heading (clockwise from north)', () => {
    const north = bodyAxes(attitudeFromEuler(0, 0, 0)).f;
    expect(north.y).toBeCloseTo(1, 6);
    const east = bodyAxes(attitudeFromEuler(90 * DEG, 0, 0)).f;
    expect(east.x).toBeCloseTo(1, 6);
    const south = bodyAxes(attitudeFromEuler(180 * DEG, 0, 0)).f;
    expect(south.y).toBeCloseTo(-1, 6);
  });

  it('puts the nose above the horizon for positive pitch', () => {
    expect(bodyAxes(attitudeFromEuler(0, 10 * DEG, 0)).f.z).toBeCloseTo(Math.sin(10 * DEG), 6);
  });

  it('drops the right wing for positive roll', () => {
    expect(bodyAxes(attitudeFromEuler(0, 0, 30 * DEG)).r.z).toBeLessThan(-0.4);
  });

  it('round-trips angles', () => {
    for (const [h, p, r] of [[0, 0, 0], [45, 10, -20], [270, -30, 60], [10, 80, 5], [359, 2, 179]] as Array<[number, number, number]>) {
      const e = eulerFromQuat(attitudeFromEuler(h * DEG, p * DEG, r * DEG));
      const wrap = (x: number) => ((x / DEG + 540) % 360) - 180;
      expect(wrap(e.heading - h * DEG)).toBeCloseTo(0, 3);
      expect(e.pitch / DEG).toBeCloseTo(p, 3);
      expect(wrap(e.roll - r * DEG)).toBeCloseTo(0, 3);
    }
  });
});
