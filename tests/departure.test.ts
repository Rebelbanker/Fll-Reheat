import { describe, expect, it } from 'vitest';
import { DEG, PathHold, SIM_DT, Simulation, flatRunwayWorld, neutralInput, type ControlInput } from '../src/sim';
import { KT, loadSpec, runway } from './helpers';

const spec = loadSpec();
const FREE = { climbTaken: false, bankTaken: false };

/** Settles level at 7 km, pulls hard for 3 s, adds `sideways` until 10 s, lets go, and pulls out once the nose has stopped swinging. */
function pullHard(setup: Partial<ControlInput>, sideways: Partial<ControlInput>, fuelKg = 6000, ice = 0) {
  const sim = new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -40000, z: 7000 }, heading: 0, speed: 336 * KT, fuelKg, gearDown: false, flapSetting: 0, throttle: 0.6 });
  const base: ControlInput = { ...neutralInput(), throttle: 0.6, assist: true, ...setup };
  for (let i = 0; i < 3 / SIM_DT; i++) sim.step(base);
  const hold = new PathHold();
  const out = { maxAlpha: 0, maxBuffet: 0, maxSpin: 0, lostFt: 0, spinAtEnd: 0, crashed: false };
  let zLetGo = 0;
  for (let i = 0; i < 45 / SIM_DT && !sim.state.crashed; i++) {
    const t = i * SIM_DT;
    const s = sim.state;
    if (ice) s.icing = { ...s.icing, severity: ice };
    const c: ControlInput = { ...base, ...(t < 10 ? { pitch: ice ? 0.7 : 1, ...(t > 3 ? sideways : {}) } : {}) };
    if (t < 10) zLetGo = s.pos.z;
    else if (Math.abs(s.departure.spin) < 0.3 && s.data.alpha < 18 * DEG && Math.abs(s.omega.z) < 0.3) {
      c.roll = Math.max(-1, Math.min(1, -s.data.roll * 0.8));
      c.pitch = Math.abs(s.data.roll) < 0.6 ? Math.max(-0.3, Math.min(0.6, (0.03 - s.data.gamma) * 3)) : 0;
    }
    sim.step(hold.step(s, spec, c, FREE, SIM_DT));
    out.maxAlpha = Math.max(out.maxAlpha, s.data.alpha / DEG);
    out.maxBuffet = Math.max(out.maxBuffet, s.data.buffet);
    out.maxSpin = Math.max(out.maxSpin, Math.abs(s.departure.spin));
    out.lostFt = Math.max(out.lostFt, (zLetGo - s.pos.z) / 0.3048);
  }
  out.spinAtEnd = Math.abs(sim.state.departure.spin);
  out.crashed = Boolean(sim.state.crashed);
  return out;
}

describe('near and past the stall', () => {
  it('never spins under the guarded computer, whatever the stick does', () => {
    for (const sideways of [{}, { roll: 1 }, { yaw: 1 }, { roll: -1, yaw: 1 }]) {
      const r = pullHard({}, sideways);
      expect(r.maxSpin, JSON.stringify(sideways)).toBe(0);
      expect(r.maxAlpha, JSON.stringify(sideways)).toBeLessThan(spec.assist.alphaLimitDeg + 2);
      expect(r.crashed).toBe(false);
    }
  });
});
