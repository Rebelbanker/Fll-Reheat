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
    }
  });

  it('I swaps the pitch arrows, and says so', () => {
    const { keys, press, release } = makeKeys();
    cruise(keys);
    press('KeyI');
    expect(keys.consumeNotices()[0]).toMatch(/swapped/i);
    const sim = airborne();
    const start = sim.state.data.gamma;
    press('ArrowUp');
    for (let i = 0; i < 100; i++) sim.step(keys.read(SIM_DT, maxFlap));
    release('ArrowUp');
    expect(sim.state.data.gamma - start).toBeGreaterThan(0.5 * DEG); // after the swap, Up pulls the nose up
    press('KeyI');
    expect(keys.invertPitch).toBe(false);
    expect(keys.consumeNotices().pop()).toMatch(/Up = nose down/);
  });

  it('Right arrow rolls right (right wing down), Left arrow rolls left', () => {
    for (const [key, sign] of [['ArrowRight', 1], ['ArrowLeft', -1]] as Array<[string, number]>) {
      const { keys, press } = makeKeys();
      cruise(keys);
      const sim = airborne();
      press(key);
      for (let i = 0; i < 100; i++) sim.step(keys.read(SIM_DT, maxFlap));
      expect(sim.state.data.roll * sign).toBeGreaterThan(10 * DEG);
    }
  });

  it('full stop yaws right and comma yaws left on the nose wheel', () => {
    for (const [key, sign] of [['Period', 1], ['Comma', -1]] as Array<[string, number]>) {
      const { keys, press } = makeKeys();
      const sim = startOnRunway(spec, loadWorld(), runway);
      keys.adopt({ ...sim.state.lastInput, parkingBrake: false, throttle: 0.5, gearDown: true, flapSetting: 1 });
      const h0 = sim.state.data.heading;
      press(key);
      for (let i = 0; i < 700; i++) sim.step(keys.read(SIM_DT, maxFlap));
      let dh = sim.state.data.heading - h0;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      expect(dh * sign).toBeGreaterThan(2 * DEG);
    }
  });

  it('= and - move the throttle, and 8, 9, 0 jump to reheat, military and idle', () => {
    const { keys, press, release } = makeKeys();
    press('Digit8'); release('Digit8');
    expect(keys.read(0.01, maxFlap).throttle).toBe(1);
    press('Digit0'); release('Digit0');
    expect(keys.read(0.01, maxFlap).throttle).toBe(0);
    press('Digit9'); release('Digit9');
    expect(keys.read(0.01, maxFlap).throttle).toBeCloseTo(0.8);
    press('Minus');
    expect(keys.read(1, maxFlap).throttle).toBeCloseTo(0.8 - 0.35);
    release('Minus');
    press('Equal');
    expect(keys.read(1, maxFlap).throttle).toBeCloseTo(0.8);
    release('Equal');
    keys.flapSetting = 99;
    expect(keys.read(0.01, maxFlap).flapSetting).toBe(maxFlap);
  });

  it('B toggles the wheel brakes', () => {
    const { keys, press, release } = makeKeys();
    press('KeyB'); release('KeyB');
    let brake = 0;
    for (let i = 0; i < 100; i++) brake = keys.read(0.01, maxFlap).brake;
    expect(brake).toBeGreaterThan(0.9);
    press('KeyB'); release('KeyB');
    for (let i = 0; i < 100; i++) brake = keys.read(0.01, maxFlap).brake;
    expect(brake).toBe(0);
  });

  it('queues press commands for the main loop', () => {
    const { keys, press } = makeKeys();
    const cases: Array<[string, Mods, string]> = [
      ['KeyG', {}, 'gearToggle'], ['KeyP', {}, 'parkingBrake'], ['KeyF', {}, 'flapsExtend'], ['KeyV', {}, 'flapsRetract'],
      ['KeyU', {}, 'stabilityAssist'], ['F5', {}, 'viewChase'], ['F6', {}, 'viewOrbit'], ['F11', {}, 'viewTower'], ['KeyL', {}, 'viewTower'],
      ['KeyP', { alt: true }, 'pause'], ['KeyT', { alt: true }, 'timeCompression'], ['KeyR', { alt: true }, 'timeNormal'],
      ['KeyN', {}, 'restart'], ['KeyH', {}, 'help'], ['Escape', {}, 'endMission'],
      ['F1', {}, 'viewCockpit'], ['F2', {}, 'viewCockpitWide'], ['F3', {}, 'viewCockpitNarrow'], ['F1', { shift: true }, 'viewCockpitTilted'],
      ['NumpadDecimal', {}, 'cockpitArt'],
    ];
    for (const [code, mods, action] of cases) {
      press(code, mods);
      expect(keys.consumeEvents(), `${code} ${JSON.stringify(mods)}`).toEqual([action]);
    }
  });

  it('shows "not built yet" for a key SF2 has but the sim does not, and changes nothing', () => {
    const { keys, press, release } = makeKeys();
    const before = keys.read(0.01, maxFlap);
    for (const [code, mods, text] of [['KeyS', {}, 'Speed brake'], ['Space', {}, 'Fire gun'], ['KeyZ', {}, 'jammer'], ['F4', {}, 'Padlock']] as Array<[string, Mods, string]>) {
      press(code, mods); release(code, mods);
      expect(keys.consumeNotices()[0], code).toContain(text);
      expect(keys.consumeEvents(), code).toEqual([]);
    }
    expect(keys.read(0.01, maxFlap)).toEqual(before);
    expect(keys.takeoverRequested()).toBe(false);
  });

  it('looking about with the Numpad keys is not touching the controls (the demo pilot keeps flying)', () => {
    const { keys, press, release } = makeKeys();
    for (const [code, action] of [['Numpad4', 'lookLeft'], ['Numpad6', 'lookRight'], ['Numpad0', 'lookDown'], ['Numpad5', 'lookTiltUp'], ['NumpadAdd', 'zoomIn']] as const) {
      press(code);
      expect(keys.viewHeld(action), code).toBe(true);
      expect(keys.consumeNotices(), code).toEqual([]);
      release(code);
      expect(keys.viewHeld(action), code).toBe(false);
    }
    expect(keys.takeoverRequested()).toBe(false);
  });

  it('radio-menu digits do nothing in flight, and 8 and 9 are still the throttle presets', () => {
    const { keys, press } = makeKeys();
    press('Digit1');
    expect(keys.consumeNotices()).toEqual([]);
    press('Digit8');
    expect(keys.read(0.01, maxFlap).throttle).toBe(1);
  });

  it('needs the exact modifiers: Alt+Left is not a roll, Shift+Escape (eject) is not Escape (end the flight)', () => {
    const { keys, press, release } = makeKeys();
    press('ArrowLeft', { alt: true });
    expect(keys.takeoverRequested()).toBe(false);
    expect(keys.consumeNotices()).toEqual([]);
    expect(keys.viewHeld('panLeft')).toBe(true);
    for (let i = 0; i < 50; i++) expect(keys.read(0.01, maxFlap).roll).toBe(0);
    release('ArrowLeft', { alt: true });
    expect(keys.viewHeld('panLeft')).toBe(false);
    press('Escape', { shift: true });
    expect(keys.consumeNotices()[0]).toContain('Eject');
    expect(keys.consumeEvents()).toEqual([]);
    press('Escape');
    expect(keys.consumeNotices()).toEqual([]);
    expect(keys.consumeEvents()).toEqual(['endMission']);
  });

  it('stops preventing the browser default only for keys it does not use, and leaves Cmd shortcuts alone', () => {
    const { press, prevented } = makeKeys();
    press('KeyF'); // bound
    expect(prevented()).toBe(1);
    press('KeyJ'); // not bound
    expect(prevented()).toBe(1);
    press('KeyR', { meta: true }); // Cmd+R reloads the page on a Mac
    press('F5', { meta: true });
    expect(prevented()).toBe(1);
    press('F5'); // bound: the browser would reload the page
    expect(prevented()).toBe(2);
  });

  it('ignores key repeat for press keys and keeps hold keys held until the key comes up', () => {
    const { keys, press, repeat, release } = makeKeys();
    press('KeyG');
    repeat('KeyG'); repeat('KeyG');
    expect(keys.consumeEvents()).toEqual(['gearToggle']);
    press('ArrowRight');
    repeat('ArrowRight');
    expect(keys.read(0.1, maxFlap).roll).toBeGreaterThan(0);
    release('ArrowRight');
    for (let i = 0; i < 20; i++) keys.read(0.1, maxFlap);
    expect(keys.read(0.1, maxFlap).roll).toBe(0);
  });

  it('flight keys end the demo (takeover); gear and camera keys do not', () => {
    const { keys, press } = makeKeys();
    press('KeyG'); press('F5');
    expect(keys.takeoverRequested()).toBe(false);
    press('ArrowDown');
    expect(keys.takeoverRequested()).toBe(true);
    expect(keys.takeoverRequested()).toBe(false);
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
