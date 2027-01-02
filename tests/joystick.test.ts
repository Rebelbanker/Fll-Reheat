import { afterEach, describe, expect, it, vi } from 'vitest';
import { GamepadControls } from '../src/input/gamepad';
import { defaultJoystickSettings, readJoystickSettings } from '../src/input/joystickSettings';
import { neutralInput } from '../src/sim';

const DT = 1 / 60;

/** A stand-in stick whose levers and buttons the test moves by hand. */
function fakePad(id: string, axes: number[], buttons = 12, mapping = '') {
  return { id, connected: true, mapping, axes, buttons: Array.from({ length: buttons }, () => ({ pressed: false, value: 0 })) };
}
type Pad = ReturnType<typeof fakePad>;
const plugIn = (...pads: Array<Pad | null>): void => { vi.stubGlobal('navigator', { getGamepads: () => pads }); };
const press = (p: Pad, i: number, on: boolean): void => { p.buttons[i] = { pressed: on, value: on ? 1 : 0 }; };

afterEach(() => vi.unstubAllGlobals());

describe('joystick', () => {
  it('works unconfigured: standard axes, buttons, the second set, and a lever that yields to the keys', () => {
    const pad = fakePad('Stick', [0, 0, 0, 1]);
    plugIn(null, pad);
    const g = new GamepadControls();
    expect(g.poll(DT)).toMatchObject({ connected: true, roll: 0, pitch: 0, yaw: 0, throttleAbs: null });
    pad.axes = [1, -1, 0.05, 1];
    expect(g.poll(DT)).toMatchObject({ roll: 1, pitch: -1, yaw: 0, throttleAbs: null, activeStick: true });

    pad.axes = [0, 0, 0, -0.98];
    const s = g.poll(DT);
    expect(s.throttleAbs, 'full power although an old lever stops short').toBe(1);
    expect(g.applyToInput(neutralInput(), s).throttle).toBe(1);
    pad.axes[3] = -0.975;
    expect(g.poll(DT).throttleAbs, 'lever at rest leaves the keys alone').toBeNull();

    press(pad, 0, true); g.poll(DT); g.poll(DT);
    expect(g.consumeEvents(), 'once per press').toEqual(['fireWeapon']);
    press(pad, 0, false); press(pad, 5, true); g.poll(DT);
    press(pad, 2, true); g.poll(DT);
    press(pad, 2, false); press(pad, 5, false); g.poll(DT);
    expect(g.consumeEvents(), 'second set, without the airbrake').toEqual(['masterModeCycle']);
    press(pad, 5, true); g.poll(DT); press(pad, 5, false); g.poll(DT);
    expect(g.consumeEvents()).toEqual(['speedBrake']);

    g.setupOpen = true;
    press(pad, 0, true); press(pad, 1, true);
    expect(g.poll(DT).gunHeld, 'nothing fires on the setup page').toBe(false);
    g.setupOpen = false;
    g.poll(DT);
    expect(g.consumeEvents()).toEqual([]);
  });

  it('flies a HOTAS X at once: throttle on the lever and rudder on the twist, in browsers that number axes with and without gaps', () => {
    for (const [id, rest, twist] of [['T.Flight Hotas X (Vendor: 044f Product: b108)', [0, 0, 1, 0, 0, 0, 0, 0, 0, 1.29], 5], ['44f-b108-T.Flight Hotas X', [0, 0, 1, 0, 0], 3]] as const) {
      const pad = fakePad(id, [...rest]);
      plugIn(pad);
      const g = new GamepadControls();
      g.poll(DT);
      pad.axes[2] = -1;
      expect(g.poll(DT), id).toMatchObject({ throttleAbs: 1, yaw: 0, roll: 0, pitch: 0 });
      pad.axes[twist] = 1;
      expect(g.poll(DT), id).toMatchObject({ throttleAbs: null, yaw: 1 });
      press(pad, 0, true);
      expect(g.poll(DT).gunHeld, 'trigger').toBe(true);
      press(pad, 9, true); press(pad, 5, true); g.poll(DT);
      expect(g.consumeEvents(), 'second set').toEqual(['parkingBrake']);
    }
  });

  it('keeps good saved choices and drops damaged ones', () => {
    const good = { axes: { roll: { device: 'A', axis: 2, invert: true }, yaw: null }, buttons: { A: { b1: 'gearToggle', h9u: 'viewUp' } }, deadzone: 0.1, curve: 0, handling: 'full' };
    expect(readJoystickSettings(JSON.parse(JSON.stringify(good)))).toEqual(good);
    expect(readJoystickSettings({ axes: { roll: { device: 3 }, pitch: 'x' }, buttons: { A: { b1: 'noSuchAction', zz: 'pause' } }, deadzone: 'a', curve: 9 }))
      .toEqual({ ...defaultJoystickSettings(), curve: 1 });
    for (const bad of [null, 5, [], 'x']) expect(readJoystickSettings(bad)).toEqual(defaultJoystickSettings());
  });
});
