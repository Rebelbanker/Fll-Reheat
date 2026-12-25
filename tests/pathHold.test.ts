import { describe, expect, it } from 'vitest';
import { DEG, PathHold, SIM_DT, Simulation, neutralInput, startAirborne, trimThrottle, type ControlInput, type World } from '../src/sim';
import { KT, loadSpec } from './helpers';

const spec = loadSpec();
const free = { climbTaken: false, bankTaken: false };
const sea = (windAt?: World['windAt']): World => ({
  groundHeight: () => 0, groundNormal: () => ({ x: 0, y: 0, z: 1 }), surfaceAt: () => ({ kind: 'grass', rollingExtra: 0, frictionScale: 1 }), wind: { x: 0, y: 0, z: 0 }, windAt,
}) as World;

/** Fly the TSR-2 through the automatic trim, the way the game's frame loop does. */
function fly(kt: number, altM: number, seconds: number, input: (t: number) => Partial<ControlInput>, each: (sim: Simulation, hold: PathHold, t: number) => void, windAt?: World['windAt']): Simulation {
  const start = { x: 0, y: 0, altitudeMslM: altM, headingRad: 0, speedMs: kt * KT, fuelKg: 7000 };
  const throttle = trimThrottle(spec, sea(), start);
  const sim = startAirborne(spec, sea(windAt), { ...start, throttle });
  const hold = new PathHold();
  for (let i = 0; i < seconds / SIM_DT; i++) {
    const t = i * SIM_DT;
    sim.step(hold.step(sim.state, spec, { ...neutralInput(), throttle, gearDown: false, ...input(t) }, free, SIM_DT));
    each(sim, hold, t);
  }
  return sim;
}
const altitudeBand = () => {
  const band = { lo: Infinity, hi: -Infinity };
  return { band, see: (sim: Simulation) => { band.lo = Math.min(band.lo, sim.state.pos.z); band.hi = Math.max(band.hi, sim.state.pos.z); } };
};

describe('automatic trim: hands off, the climb angle and bank stay as they were left', () => {
  it('keeps height while the speed changes, in gusts, and through a flap change', () => {
    const cases: Array<[string, number, (t: number) => Partial<ControlInput>, World['windAt'], number]> = [
      ['opening the throttle', 420, (t) => (t > 5 ? { throttle: 0.8 } : {}), undefined, 7],
      ['gusts', 420, () => ({}), (_x, _y, _z, t) => ({ x: 3 * Math.sin(t * 0.9), y: 3 * Math.sin(t * 0.5), z: 2 * Math.sin(t * 0.7) }), 12],
      ['raising take-off flap', 240, (t) => ({ flapSetting: t < 12 ? 1 : 0, throttle: 0.4 }), undefined, 25],
    ];
    for (const [name, kt, input, wind, bandM] of cases) {
      const { band, see } = altitudeBand();
      fly(kt, 1500, 40, input, see, wind);
      expect(band.hi - band.lo, name).toBeLessThan(bandM);
    }
  });
});

describe('landing configuration', () => {
  it('holds level at 160 kt with 55 % fuel, wheels, full flap and airbrakes out, well clear of the angle-of-attack limit', () => {
    const sim = new Simulation(spec, sea(), { pos: { x: 0, y: 0, z: 900 }, heading: 0, speed: 162 * KT, fuelKg: 0.55 * spec.mass.fuelCapacityKg, gearDown: true, flapSetting: 2, throttle: 0.48 });
    const hold = new PathHold();
    const input = { ...neutralInput(), gearDown: true, flapSetting: 2, speedBrake: true, throttle: 0.48 };
    for (let i = 0; i < 20 / SIM_DT; i++) sim.step(hold.step(sim.state, spec, input, free, SIM_DT));
    expect(Math.abs(sim.state.vel.z), 'climb or sink, m/s').toBeLessThan(1.5);
    expect(sim.state.data.alpha / DEG, 'angle of attack').toBeLessThan(5);
  });
});
