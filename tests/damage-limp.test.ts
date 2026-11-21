import { describe, expect, it } from 'vitest';
import { LIMP_DEFAULTS, attitudeFromEuler, needsLimp, noFx, startLimp, stepLimp, type AirframeFx } from '../src/sim';

// Build D1: a hurt aircraft that is still flying.

const start = () => startLimp({ x: 0, y: 0, z: 3000 }, { x: 0, y: 190, z: 0 }, attitudeFromEuler(0, 0, 0));
function fly(fx: AirframeFx, seconds: number) {
  const s = start();
  for (let t = 0; t < seconds; t += 0.01) stepLimp(s, fx, 0.01);
  return { s };
}

describe('limp flight', () => {
  it('an undamaged aircraft just keeps going straight and level at its speed', () => {
    const { s } = fly(noFx(4), 120);
    expect(Math.abs(s.pos.z - 3000)).toBeLessThan(2);
    expect(s.v).toBeCloseTo(190, 0);
    expect(Math.abs(s.heading)).toBeLessThan(1e-6);
    expect(needsLimp(noFx(4))).toBe(false);
  });

  it('a lost left wing banks it to the left, spirals it down and speeds it up', () => {
    const fx = noFx(4);
    fx.liftLeft = 0;
    expect(needsLimp(fx)).toBe(true);
    const { s } = fly(fx, 40);
    expect(s.bank).toBeLessThan(-0.9);
    expect(s.pos.z).toBeLessThan(3000 - 600);
    expect(s.heading).toBeLessThan(-0.5);
    expect(s.v).toBeGreaterThan(190);
  });

  it('a lost right wing does the mirror image', () => {
    const fx = noFx(4);
    fx.liftRight = 0;
    const { s } = fly(fx, 40);
    expect(s.bank).toBeGreaterThan(0.9);
    expect(s.heading).toBeGreaterThan(0.5);
  });

  it('half a wing banks it less than a whole wing', () => {
    const half = noFx(4);
    half.liftLeft = 0.5;
    const whole = noFx(4);
    whole.liftLeft = 0;
    expect(Math.abs(fly(half, 30).s.bank)).toBeLessThan(Math.abs(fly(whole, 30).s.bank));
    expect(needsLimp(half)).toBe(true);
  });

  it('with half its engines gone it slows and settles into a glide', () => {
    const fx = noFx(4);
    fx.thrust = [1, 0, 0, 1];
    expect(needsLimp(fx)).toBe(false); // the racetrack handles lost engines (it just slows)
    const { s } = fly(fx, 200);
    expect(s.v).toBeLessThan(190);
    expect(s.pos.z).toBeLessThan(3000);
    expect(s.gamma).toBeLessThan(0);
  });

  it('with no tailplane the nose drops', () => {
    const fx = noFx(4);
    fx.pitch = 0;
    expect(needsLimp(fx)).toBe(true);
    const { s } = fly(fx, 30);
    expect(s.gamma).toBeLessThan(-0.15);
  });

  it('is deterministic and keeps its numbers finite for a long, steep spiral', () => {
    const fx = noFx(4);
    fx.liftLeft = 0;
    fx.yaw = 0;
    const a = fly(fx, 120).s;
    const b = fly(fx, 120).s;
    expect(a).toEqual(b);
    expect(Number.isFinite(a.pos.x + a.pos.y + a.pos.z + a.v)).toBe(true);
    expect(LIMP_DEFAULTS.liftToDrag).toBeGreaterThan(5);
  });
});
