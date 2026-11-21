import { describe, expect, it } from 'vitest';
import {
  DEG, SIM_DT, Simulation, atmosphere, computeAirframeFx, flatRunwayWorld, neutralInput, newDamageState, noFx, type ControlInput, type SimState,
} from '../src/sim';
import { loadSpec, runway } from './helpers';

// Build D1: what damage does to the TSR-2's flight.

const spec = loadSpec();
const dmg = spec.damage!;

function airborne(throttle = 0.8, mach = 0.8, alt = 3000): Simulation {
  const a = atmosphere(alt);
  return new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -60000, z: alt }, heading: 0, speed: mach * a.soundSpeed, throttle, gearDown: false, flapSetting: 0 });
}
const fly = (sim: Simulation, seconds: number, input: Partial<ControlInput> = {}): SimState => {
  for (let i = 0; i < seconds / SIM_DT && !sim.state.crashed; i++) sim.step({ ...neutralInput(), throttle: 0.8, ...input });
  return sim.state;
};
const damaged = (edit: (st: ReturnType<typeof newDamageState>) => void): ReturnType<typeof computeAirframeFx> => {
  const st = newDamageState(dmg);
  edit(st);
  return computeAirframeFx(dmg, st, spec.propulsion.engineCount);
};
const destroy = (st: ReturnType<typeof newDamageState>, id: string): void => {
  const p = st.parts[id]!;
  p.hp = 0;
  p.destroyed = true;
};

describe('the TSR-2 damage block', () => {
  it('loads with every part and its effects', () => {
    expect(dmg.parts.length).toBe(22);
    expect(dmg.parts.filter((p) => p.kind === 'engine').map((p) => p.engine).sort()).toEqual([0, 1]);
    expect(dmg.parts.filter((p) => p.kind === 'fuel').length).toBe(5);
    const fx = computeAirframeFx(dmg, newDamageState(dmg), 2);
    expect(fx).toEqual(noFx(2));
  });
});

describe('a damaged TSR-2 flies differently', () => {
  it('with no damage, setting the effects to "no damage" changes nothing at all', () => {
    const a = airborne();
    const b = airborne();
    b.fx = computeAirframeFx(dmg, newDamageState(dmg), 2);
    fly(a, 10);
    fly(b, 10);
    expect(b.state.pos).toEqual(a.state.pos);
    expect(b.state.q).toEqual(a.state.q);
    expect(b.state.fuelKg).toBe(a.state.fuelKg);
  });

  it('a destroyed left wing drops: the aircraft rolls left; a destroyed right wing rolls it right', () => {
    const left = airborne();
    left.fx = damaged((st) => { destroy(st, 'wing-l-inner'); destroy(st, 'wing-l-outer'); });
    const right = airborne();
    right.fx = damaged((st) => { destroy(st, 'wing-r-inner'); destroy(st, 'wing-r-outer'); });
    const level = airborne();
    fly(level, 4);
    fly(left, 4);
    fly(right, 4);
    expect(Math.abs(level.state.data.roll / DEG)).toBeLessThan(2);
    expect(left.state.data.roll / DEG).toBeLessThan(-15);
    expect(right.state.data.roll / DEG).toBeGreaterThan(15);
  });

  it('a hurt (not destroyed) wing gives a gentler roll than a destroyed one', () => {
    const hurt = airborne();
    hurt.fx = damaged((st) => { st.parts['wing-l-inner']!.hp *= 0.4; });
    const gone = airborne();
    gone.fx = damaged((st) => { destroy(st, 'wing-l-inner'); });
    fly(hurt, 4);
    fly(gone, 4);
    expect(hurt.state.data.roll).toBeLessThan(-0.02);
    expect(Math.abs(hurt.state.data.roll)).toBeLessThan(Math.abs(gone.state.data.roll));
  });

  it('losing wing lift costs lift: the same aircraft sinks faster', () => {
    const level = airborne();
    const hurt = airborne();
    hurt.fx = damaged((st) => { destroy(st, 'wing-l-inner'); destroy(st, 'wing-r-inner'); });
    fly(level, 5);
    fly(hurt, 5);
    expect(hurt.state.vel.z).toBeLessThan(level.state.vel.z - 3);
  });

  it('a dead right engine halves the thrust and pulls the nose toward it (yaw to the right)', () => {
    const both = airborne();
    const one = airborne();
    one.fx = damaged((st) => { destroy(st, 'engine-r'); st.enginesOut.push(1); });
    fly(both, 6);
    fly(one, 6);
    expect(one.state.engines[1]!.thrustN).toBe(0);
    expect(one.state.engines[0]!.thrustN).toBeGreaterThan(30000);
    expect(one.state.data.thrustN).toBeLessThan(both.state.data.thrustN * 0.6);
    expect(one.state.omega.z).toBeGreaterThan(both.state.omega.z + 0.002);
  });

  it('a hurt engine gives part of its thrust', () => {
    const sim = airborne();
    sim.fx = damaged((st) => { st.parts['engine-l']!.hp *= 0.5; });
    const whole = airborne();
    fly(sim, 6);
    fly(whole, 6);
    const r = sim.state.engines[0]!.thrustN / whole.state.engines[0]!.thrustN;
    expect(r).toBeGreaterThan(0.55);
    expect(r).toBeLessThan(0.75);
    expect(sim.state.engines[1]!.thrustN / whole.state.engines[1]!.thrustN).toBeGreaterThan(0.98); // the sound engine is not touched (the flight differs a little)
    expect(sim.state.engines[1]!.thrustN / whole.state.engines[1]!.thrustN).toBeLessThan(1.02);
  });

  it('a holed tank drains fuel on top of what the engines burn', () => {
    const base = airborne();
    const leaky = airborne();
    leaky.fx = damaged((st) => { destroy(st, 'tank-centre'); });
    fly(base, 20);
    fly(leaky, 20);
    expect(base.state.fuelKg - leaky.state.fuelKg).toBeCloseTo(12 * 20, 0);
  });

  it('with the hydraulics gone a full pull builds up far more slowly (the actuators crawl)', () => {
    const ok = airborne();
    const bad = airborne();
    bad.fx = damaged((st) => { destroy(st, 'hyd-1'); destroy(st, 'hyd-2'); });
    fly(ok, 0.5, { pitch: 1 });
    fly(bad, 0.5, { pitch: 1 });
    expect(ok.state.data.nz).toBeGreaterThan(2.5);
    expect(bad.state.data.nz).toBeLessThan(ok.state.data.nz - 1);
  });

  it('with one tailplane gone the roll rate for full stick drops by a quarter or more', () => {
    const ok = airborne();
    const bad = airborne();
    bad.fx = damaged((st) => { destroy(st, 'tailplane-l'); });
    fly(ok, 0.5, { roll: 1 });
    fly(bad, 0.5, { roll: 1 });
    expect(bad.state.omega.x).toBeGreaterThan(0.5);
    expect(bad.state.omega.x).toBeLessThan(ok.state.omega.x * 0.75);
  });

  it('the gear can still be lowered with the hydraulics gone, only slower', () => {
    const sim = airborne(0.3, 0.5, 2000);
    sim.fx = damaged((st) => { destroy(st, 'hyd-1'); destroy(st, 'hyd-2'); });
    fly(sim, 30, { gearDown: true });
    expect(sim.state.gearPos).toBeGreaterThan(0.95);
  });
});
