// The pedals must turn the nose the way they are pushed: input.yaw + is the right pedal, in the air and on the ground, on every aircraft.
import { describe, expect, it } from 'vitest';
import { aircraftLibrary } from '../src/data/aircraft';
import { DEG, SIM_DT, atmosphere, flatRunwayWorld, neutralInput, Simulation, startOnRunway, type AircraftSpec, type ControlInput } from '../src/sim';
import { KT, loadSpec, runway } from './helpers';

const world = flatRunwayWorld(runway, 0);
const spec = loadSpec();

const run = (sim: Simulation, seconds: number, input: Partial<ControlInput>) => {
  const full: ControlInput = { ...neutralInput(), gearDown: false, flapSetting: 0, throttle: 0.7, ...input };
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) sim.step(full);
};
const airborne = (s: AircraftSpec, speedMs: number, altM = 1500) =>
  new Simulation(s, world, { pos: { x: 0, y: -80000, z: altM }, heading: 0, speed: speedMs, throttle: 0.7, gearDown: false, flapSetting: 0 });
/** Heading change in degrees, positive = turned right. */
const turned = (from: number, to: number) => {
  let d = (to - from) / DEG;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
};

describe('rudder direction', () => {
  for (const assist of [true, false]) {
    for (const mach of [0.3, 0.6, 0.9]) {
      it(`right pedal turns the nose right, left pedal left (assist ${assist ? 'on' : 'off'}, Mach ${mach})`, () => {
        for (const yaw of [0.8, -0.8]) {
          const sim = airborne(spec, mach * atmosphere(1500).soundSpeed);
          run(sim, 2, { assist });
          const h0 = sim.state.data.heading;
          run(sim, 1.5, { assist, yaw });
          expect(turned(h0, sim.state.data.heading) * Math.sign(yaw)).toBeGreaterThan(1);
          expect(sim.state.rudder * Math.sign(yaw)).toBeLessThan(0); // right pedal = trailing edge right = negative
        }
      });
    }
  }

  it('right pedal turns right on the take-off roll, slow and fast', () => {
    for (const kias of [40, 120]) {
      const sim = startOnRunway(spec, world, runway);
      for (let i = 0; i < 6000 && sim.state.data.cas < kias * KT; i++) sim.step({ ...neutralInput(), throttle: 1, flapSetting: 1 });
      const h0 = sim.state.data.heading;
      run(sim, 0.8, { gearDown: true, flapSetting: 1, throttle: 1, yaw: 1 });
      expect(turned(h0, sim.state.data.heading)).toBeGreaterThan(0.5);
    }
  });

  it('every aircraft in the library yaws toward the pedal that is pushed', () => {
    for (const s of aircraftLibrary().values()) {
      const sim = airborne(s, Math.min(300, s.limits.vmoKias * 0.65) * KT * 1.1, 2000);
      run(sim, 1, {});
      const r0 = sim.state.omega.z;
      run(sim, 0.5, { yaw: 0.8 });
      expect(sim.state.omega.z - r0, s.id).toBeGreaterThan(0);
    }
  });
});
