import { describe, expect, it } from 'vitest';
import {
  Rng, applyDirectHit, capability, computeAirframeFx, emitsFrom, isDamaged, liftImbalance, liftFraction, newDamageState, noFx,
  partHealth, partLevel, type DamageSpec,
} from '../src/sim';

// Build D1: damage that shows before a part is destroyed, and what it does to the flight.

const spec: DamageSpec = {
  pointsPerM3: 10,
  minEnginesRunning: 1,
  parts: [
    { id: 'wing-l', name: 'left wing', kind: 'structure', box: [[-5, -6, -0.5], [0, -1, 0.5]], onDestroyed: 'none', effects: [{ kind: 'lift', side: -1, share: 1, dragM2: 0.5 }] },
    { id: 'wing-r', name: 'right wing', kind: 'structure', box: [[-5, 1, -0.5], [0, 6, 0.5]], onDestroyed: 'none', effects: [{ kind: 'lift', side: 1, share: 1 }] },
    { id: 'tail-l', name: 'left tailplane', kind: 'control', box: [[-9, -3, -0.2], [-6, -1, 0.2]], onDestroyed: 'none', effects: [{ kind: 'pitch', share: 1 }, { kind: 'roll', share: 1 }] },
    { id: 'tail-r', name: 'right tailplane', kind: 'control', box: [[-9, 1, -0.2], [-6, 3, 0.2]], onDestroyed: 'none', effects: [{ kind: 'pitch', share: 1 }, { kind: 'roll', share: 1 }] },
    { id: 'hyd-1', name: 'hydraulic system 1', kind: 'hydraulic', hp: 40, box: [[-4, -0.5, 0], [-2, 0, 1]], onDestroyed: 'none', effects: [{ kind: 'hydraulics', share: 1 }] },
    { id: 'hyd-2', name: 'hydraulic system 2', kind: 'hydraulic', hp: 40, box: [[-4, 0, 0], [-2, 0.5, 1]], onDestroyed: 'none', effects: [{ kind: 'hydraulics', share: 1 }] },
    { id: 'eng-l', name: 'left engine', kind: 'engine', engine: 0, hp: 100, box: [[-8, -1.5, 0], [-3, -0.3, 1.5]], onDestroyed: 'engine-out', fireChance: 0.5, burnChanceOnHit: 0.4 },
    { id: 'eng-r', name: 'right engine', kind: 'engine', engine: 1, hp: 100, box: [[-8, 0.3, 0], [-3, 1.5, 1.5]], onDestroyed: 'engine-out' },
    { id: 'tank', name: 'centre tank', kind: 'fuel', hp: 200, box: [[-3, -0.5, -0.5], [1, 0.5, 0.5]], onDestroyed: 'fire', fireChance: 0.5, effects: [{ kind: 'leak', leakKgS: 5 }] },
    { id: 'avi', name: 'avionics bay', kind: 'avionics', hp: 30, box: [[1, -0.5, 0], [3, 0.5, 1]], onDestroyed: 'none', effects: [{ kind: 'avionics' }] },
  ],
};
const hit = (st: ReturnType<typeof newDamageState>, id: string, frac: number): void => {
  const ps = st.parts[id]!;
  ps.hp = ps.maxHp * (1 - frac);
  if (ps.hp <= 0) { ps.hp = 0; ps.destroyed = true; }
};

describe('capability', () => {
  it('is 1 when sound, 0 when gone, and falls slowly at first', () => {
    expect(capability(1)).toBe(1);
    expect(capability(0)).toBe(0);
    expect(capability(0.5)).toBeGreaterThan(0.6);
    expect(capability(0.5)).toBeLessThan(0.7);
    expect(capability(0.25)).toBeLessThan(capability(0.5));
  });
});

describe('airframe effects from damage', () => {
  it('an undamaged aircraft has no effects at all', () => {
    const fx = computeAirframeFx(spec, newDamageState(spec), 2);
    expect(fx).toEqual(noFx(2));
    expect(isDamaged(fx)).toBe(false);
  });

  it('a half-lost left wing loses lift on that side only, so the left wing drops (a roll to the left)', () => {
    const st = newDamageState(spec);
    hit(st, 'wing-l', 0.5);
    const fx = computeAirframeFx(spec, st, 2);
    expect(fx.liftLeft).toBeCloseTo(capability(0.5), 6);
    expect(fx.liftRight).toBe(1);
    expect(liftImbalance(fx)).toBeLessThan(-0.1);
    expect(liftFraction(fx)).toBeLessThan(1);
    expect(isDamaged(fx)).toBe(true);
  });

  it('a destroyed wing carries no lift and adds drag', () => {
    const st = newDamageState(spec);
    hit(st, 'wing-r', 1);
    const fx = computeAirframeFx(spec, st, 2);
    expect(fx.liftRight).toBe(0);
    expect(liftImbalance(fx)).toBeGreaterThan(0.4); // right wing gone: rolls right
    const stL = newDamageState(spec);
    hit(stL, 'wing-l', 1);
    expect(computeAirframeFx(spec, stL, 2).dragM2).toBeCloseTo(0.5, 6);
  });

  it('one tailplane gone halves pitch and roll authority; yaw is untouched', () => {
    const st = newDamageState(spec);
    hit(st, 'tail-l', 1);
    const fx = computeAirframeFx(spec, st, 2);
    expect(fx.pitch).toBeCloseTo(0.5, 6);
    expect(fx.roll).toBeCloseTo(0.5, 6);
    expect(fx.yaw).toBe(1);
  });

  it('one hydraulic system gone halves the control rate; both gone leaves a crawl', () => {
    const st = newDamageState(spec);
    hit(st, 'hyd-1', 1);
    expect(computeAirframeFx(spec, st, 2).controlRate).toBeCloseTo(0.5, 6);
    hit(st, 'hyd-2', 1);
    expect(computeAirframeFx(spec, st, 2).controlRate).toBeCloseTo(0.05, 6);
  });

  it('a dead engine gives no thrust; a hurt one gives less; a burning one is flagged', () => {
    const st = newDamageState(spec);
    hit(st, 'eng-r', 0.5);
    st.parts['eng-l']!.burning = true;
    const fx = computeAirframeFx(spec, st, 2);
    expect(fx.thrust[1]).toBeCloseTo(capability(0.5), 6);
    expect(fx.thrust[0]).toBeCloseTo(0.85, 6);
    expect(fx.engineFire).toEqual([true, false]);
    st.enginesOut.push(1);
    expect(computeAirframeFx(spec, st, 2).thrust[1]).toBe(0);
  });

  it('a tank leaks only once it is hurt, more as it gets worse, and fully when destroyed', () => {
    const st = newDamageState(spec);
    expect(computeAirframeFx(spec, st, 2).fuelLeakKgS).toBe(0);
    hit(st, 'tank', 0.2);
    expect(computeAirframeFx(spec, st, 2).fuelLeakKgS).toBe(0);
    hit(st, 'tank', 0.5);
    const mid = computeAirframeFx(spec, st, 2).fuelLeakKgS;
    expect(mid).toBeGreaterThan(0);
    hit(st, 'tank', 0.9);
    const bad = computeAirframeFx(spec, st, 2).fuelLeakKgS;
    expect(bad).toBeGreaterThan(mid);
    hit(st, 'tank', 1);
    expect(computeAirframeFx(spec, st, 2).fuelLeakKgS).toBe(5);
  });

  it('the avionics fade with their bay', () => {
    const st = newDamageState(spec);
    hit(st, 'avi', 0.5);
    expect(computeAirframeFx(spec, st, 2).avionics).toBeCloseTo(capability(0.5), 6);
  });
});

describe('how hurt a part looks', () => {
  it('goes sound, light, heavy, destroyed, and burning beats the rest', () => {
    const st = newDamageState(spec);
    expect(partLevel(st, 'wing-l')).toBe('ok');
    hit(st, 'wing-l', 0.4);
    expect(partLevel(st, 'wing-l')).toBe('light');
    hit(st, 'wing-l', 0.7);
    expect(partLevel(st, 'wing-l')).toBe('heavy');
    hit(st, 'wing-l', 1);
    expect(partLevel(st, 'wing-l')).toBe('destroyed');
    st.parts['wing-l']!.burning = true;
    expect(partLevel(st, 'wing-l')).toBe('burning');
    expect(partHealth(st, 'wing-l')).toBe(0);
  });

  it('engines and tanks show damage early; plain structure only when badly hurt', () => {
    const wing = spec.parts.find((p) => p.id === 'wing-l')!;
    const eng = spec.parts.find((p) => p.id === 'eng-l')!;
    const tank = spec.parts.find((p) => p.id === 'tank')!;
    expect(emitsFrom(wing, 'light')).toBe('none');
    expect(emitsFrom(wing, 'heavy')).toBe('smoke');
    expect(emitsFrom(eng, 'light')).toBe('smoke');
    expect(emitsFrom(tank, 'light')).toBe('vapour');
    expect(emitsFrom(tank, 'burning')).toBe('fire');
    expect(emitsFrom(wing, 'ok')).toBe('none');
  });
});

describe('direct hits (cannon rounds)', () => {
  it('takes points off one part, destroys it at zero, and a destroyed engine goes out', () => {
    const st = newDamageState(spec);
    const rng = new Rng(7);
    const h1 = applyDirectHit(spec, st, 'eng-l', 30, rng)!;
    expect(h1.destroyedNow).toBe(false);
    expect(st.parts['eng-l']!.hp).toBe(70);
    const h2 = applyDirectHit(spec, st, 'eng-l', 80, rng)!;
    expect(h2.destroyedNow).toBe(true);
    expect(st.enginesOut).toContain(0);
    expect(applyDirectHit(spec, st, 'eng-l', 10, rng)).toBeNull();
  });

  it('an incendiary round can set an engine alight without destroying it, and the same seed gives the same fire', () => {
    const fires = (seed: number): number => {
      let n = 0;
      for (let i = 0; i < 200; i++) {
        const st = newDamageState(spec);
        const r = applyDirectHit(spec, st, 'eng-l', 5, new Rng(seed + i), true)!;
        if (r.fireNow) n++;
      }
      return n;
    };
    const n = fires(100);
    expect(n).toBeGreaterThan(50);
    expect(n).toBeLessThan(110);
    expect(fires(100)).toBe(n);
  });
});
