// The pedals must turn the nose the way they are pushed: input.yaw + is the right pedal, in the air and on the ground, on every aircraft.
import { describe, expect, it } from 'vitest';
import { aircraftLibrary } from '../src/data/aircraft';
import { SIM_DT, flatRunwayWorld, neutralInput, Simulation, type AircraftSpec, type ControlInput } from '../src/sim';
import { KT, runway } from './helpers';

const world = flatRunwayWorld(runway, 0);

const run = (sim: Simulation, seconds: number, input: Partial<ControlInput>) => {
  const full: ControlInput = { ...neutralInput(), gearDown: false, flapSetting: 0, throttle: 0.7, ...input };
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) sim.step(full);
};
const airborne = (s: AircraftSpec, speedMs: number, altM = 1500) =>
  new Simulation(s, world, { pos: { x: 0, y: -80000, z: altM }, heading: 0, speed: speedMs, throttle: 0.7, gearDown: false, flapSetting: 0 });

describe('rudder direction', () => {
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
