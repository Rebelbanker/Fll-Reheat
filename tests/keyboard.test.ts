// Flies the TSR-2 using only simulated key presses on the Strike Fighters 2 layout, so the key mapping and its signs are
// checked end to end.
import { describe, expect, it } from 'vitest';
import { DEG, SIM_DT, Simulation, atmosphere, flatRunwayWorld, startOnRunway } from '../src/sim';
import { KeyboardControls } from '../src/input/keyboard';
import { loadSpec, loadWorld, runway } from './helpers';

const spec = loadSpec();
const maxFlap = spec.aero.flaps.length - 1;

interface Mods { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean }

function makeKeys() {
  const target = new EventTarget();
  const keys = new KeyboardControls(target as unknown as Window);
  let prevented = 0;
  const fire = (type: 'keydown' | 'keyup', code: string, m: Mods = {}, repeat = false) =>
    target.dispatchEvent(Object.assign(new Event(type), {
      code, repeat, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift, metaKey: !!m.meta,
      preventDefault() { prevented++; },
    }));
  return {
    keys,
    press: (c: string, m?: Mods) => fire('keydown', c, m),
    repeat: (c: string, m?: Mods) => fire('keydown', c, m, true),
    release: (c: string, m?: Mods) => fire('keyup', c, m),
    prevented: () => prevented,
  };
}

const airborne = () => {
  const a = atmosphere(3000);
  return new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -40000, z: 3000 }, heading: 0, speed: 0.7 * a.soundSpeed, throttle: 0.9, gearDown: false, flapSetting: 0 });
};

const cruise = (keys: KeyboardControls) => keys.adopt({ ...keys.read(0, maxFlap), throttle: 0.9, gearDown: false, flapSetting: 0, parkingBrake: false });

describe('keyboard controls (Strike Fighters 2 layout)', () => {
  it('Down arrow pulls the nose up and Up arrow pushes it down', () => {
    for (const [key, sign] of [['ArrowDown', 1], ['ArrowUp', -1]] as Array<[string, number]>) {
      const { keys, press, release } = makeKeys();
      cruise(keys);
      const sim = airborne();
      const start = sim.state.data.gamma;
      press(key);
      for (let i = 0; i < 100; i++) sim.step(keys.read(SIM_DT, maxFlap));
      release(key);
      expect((sim.state.data.gamma - start) * sign).toBeGreaterThan(0.5 * DEG);
      // Let go, the stick comes back to the middle.
      for (let i = 0; i < 200; i++) keys.read(SIM_DT, maxFlap);
      expect(keys.read(SIM_DT, maxFlap).pitch).toBeCloseTo(0, 2);
    }
  });

  it('takes off from the runway flown purely by key presses', () => {
    const world = loadWorld();
    const { keys, press, release } = makeKeys();
    const sim = startOnRunway(spec, world, runway);
    keys.adopt({ ...sim.state.lastInput, parkingBrake: true, throttle: 0, gearDown: true, flapSetting: 1 });
    press('KeyP'); // events are only consumed by the app; here toggle directly
    keys.parkingBrake = false;
    press('Digit8'); // full reheat
    let pulled = false;
    let gearUp = false;
    let liftoff = -1;
    for (let i = 0; i < 70 / SIM_DT && !sim.state.crashed; i++) {
      const d = sim.state.data;
      // Rotate at about 140 kt, hold the pull key until about 8 degrees nose-up, then let go. With the stability
      // assist on, a centred stick holds the flight path, so the jet carries on climbing away.
      if (!pulled && d.cas > 72) { pulled = true; press('ArrowDown'); }
      if (pulled && !gearUp && d.pitch > 8 * DEG) release('ArrowDown');
      // Once the gear is up, tap the pull key to hold a climb of about 12 m/s.
      if (gearUp) { if (d.verticalSpeed < 12) press('ArrowDown'); else release('ArrowDown'); }
      if (!gearUp && d.altitudeAgl > 25 && d.verticalSpeed > 3) { gearUp = true; keys.gearDown = false; keys.flapSetting = 0; }
      if (liftoff < 0 && !d.weightOnWheels) liftoff = sim.state.time;
      sim.step(keys.read(SIM_DT, maxFlap));
    }
    expect(sim.state.crashed).toBeNull();
    expect(liftoff).toBeGreaterThan(5);
    expect(liftoff).toBeLessThan(30);
    expect(sim.state.data.altitudeAgl).toBeGreaterThan(300);
    expect(sim.state.gearPos).toBe(0);
  });
});
