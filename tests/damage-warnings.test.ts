import { describe, expect, it } from 'vitest';
import { damageWarnings } from '../src/cockpit/damageWarnings';
import { Rng, applyDirectHit, computeAirframeFx, newDamageState, noFx, type DamageSpec } from '../src/sim';
import { parseAircraft } from '../src/data/aircraftLoader';
import raw from '../content/aircraft/tsr2/aircraft.json';

// The words on the caution panel (build D1) follow the damage: nothing when sound, fire first, then engines, hydraulics, leaks.

const spec = parseAircraft(raw as never).damage as DamageSpec;
const fresh = () => newDamageState(spec);
const words = (st: ReturnType<typeof fresh>) => damageWarnings(spec, st, computeAirframeFx(spec, st, 2));

describe('damage warnings', () => {
  it('says nothing about a sound aircraft, and nothing without a damage model', () => {
    expect(words(fresh())).toEqual([]);
    expect(damageWarnings(undefined, undefined, noFx(2))).toEqual([]);
  });

  it('reports a dead engine, a hydraulic system, a fuel leak and a hurt wing', () => {
    const st = fresh();
    const rng = new Rng(3);
    applyDirectHit(spec, st, 'engine-l', 5000, rng);
    applyDirectHit(spec, st, 'hyd-1', 5000, rng);
    applyDirectHit(spec, st, 'tank-wing-r', st.parts['tank-wing-r']!.maxHp * 0.6, rng);
    applyDirectHit(spec, st, 'wing-l-outer', 5000, rng);
    const w = words(st);
    expect(w).toContain('ENGINE L OUT');
    expect(w).toContain('HYD 1');
    expect(w).toContain('FUEL LEAK');
    expect(w).toContain('WING DAMAGE');
  });

  it('puts a fire first', () => {
    const st = fresh();
    const rng = new Rng(5);
    for (let i = 0; i < 60 && !Object.values(st.parts).some((p) => p.burning); i++) applyDirectHit(spec, st, 'tank-centre', 6, rng, true);
    applyDirectHit(spec, st, 'engine-r', 5000, rng);
    const w = words(st);
    expect(w[0]).toMatch(/^FIRE /);
    expect(w.some((x) => x.startsWith('ENGINE'))).toBe(true);
  });

  it('is silent once the aircraft is destroyed (the screen says that)', () => {
    const st = fresh();
    applyDirectHit(spec, st, 'fuselage-mid', 100000, new Rng(1));
    st.destroyed = true;
    expect(words(st)).toEqual([]);
  });
});
