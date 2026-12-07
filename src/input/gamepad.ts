import { clamp, type ControlInput } from '../sim';
import type { KeyEvent } from './sf2Keymap';

// Browser Gamepad API input for USB joysticks, HOTAS setups, and standard Xbox/PlayStation controllers.
// Blends seamlessly over KeyboardControls: axes only override the keyboard when moved past deadzone,
// and buttons emit the exact same KeyEvent stream as keyboard presses.

const DEADZONE = 0.08;

function shapeAxis(raw: number, deadzone = DEADZONE): number {
  const a = Math.abs(raw);
  if (a <= deadzone) return 0;
  const n = clamp((a - deadzone) / (1 - deadzone), 0, 1);
  // Gentle 55% linear + 45% cubic response for crisp center precision and full deflection at stops
  return Math.sign(raw) * (0.55 * n + 0.45 * n * n * n);
}

export interface GamepadSample {
  connected: boolean;
  name: string;
  pitch: number;
  roll: number;
  yaw: number;
  /** Throttle delta (-1..1) from shoulder triggers, or absolute throttle [0..1] when a HOTAS slider is moved. */
  throttleAbs: number | null;
  throttleDelta: number;
  gunHeld: boolean;
  activeStick: boolean;
}

export class GamepadControls {
  private prevButtons: boolean[] = [];
  private events: KeyEvent[] = [];
  private lastThrottleAxis: number | null = null;
  private throttleTouched = false;
  private rbChordUsed = false;
  connectedName: string | null = null;

  /** Poll the first connected gamepad, queue button events, and return axis values. */
  poll(dt: number): GamepadSample {
    const empty: GamepadSample = {
      connected: false,
      name: '',
      pitch: 0,
      roll: 0,
      yaw: 0,
      throttleAbs: null,
      throttleDelta: 0,
      gunHeld: false,
      activeStick: false,
    };
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return empty;
    const pads = navigator.getGamepads();
    let pad: Gamepad | null = null;
    for (const p of pads) {
      if (p && p.connected) { pad = p; break; }
    }
    if (!pad) {
      this.connectedName = null;
      this.prevButtons = [];
      return empty;
    }
    this.connectedName = pad.id;

    const ax = pad.axes;
    const roll = shapeAxis(ax[0] ?? 0);
    // Pull back (+1 on standard sticks) = nose up (+pitch)
    const pitch = shapeAxis(ax[1] ?? 0);
    // Standard twist / right-stick X axis for rudder
    const yaw = shapeAxis(ax[2] ?? 0, 0.11);

    // Optional HOTAS throttle slider on axis 3 (only takes over once physically moved so idle gamepads don't zero throttle)
    let throttleAbs: number | null = null;
    if (ax.length >= 4 && pad.mapping !== 'standard') {
      const rawT = ax[3] ?? 0;
      if (this.lastThrottleAxis !== null && Math.abs(rawT - this.lastThrottleAxis) > 0.04) {
        this.throttleTouched = true;
      }
      this.lastThrottleAxis = rawT;
      if (this.throttleTouched) {
        throttleAbs = clamp((1 - rawT) * 0.5, 0, 1);
      }
    }

    const pressed = (i: number): boolean => Boolean(pad!.buttons[i]?.pressed);
    const val = (i: number): number => pad!.buttons[i]?.value ?? 0;

    // Standard gamepad RT (7) / LT (6) smoothly adjust throttle
    let throttleDelta = 0;
    if (pad.mapping === 'standard') {
      throttleDelta = (val(7) - val(6)) * 0.45 * dt;
    }

    const rising = (i: number): boolean => pressed(i) && !this.prevButtons[i];
    const falling = (i: number): boolean => !pressed(i) && Boolean(this.prevButtons[i]);

    // Edge-triggered button mappings + RB (5) chord layer for Master Mode / Cue WSO / HUD FLIR / Halon Fire
    if (pressed(5)) {
      if (rising(2)) { this.events.push('masterModeCycle'); this.rbChordUsed = true; }
      if (rising(3)) { this.events.push('cueWso'); this.rbChordUsed = true; }
      if (rising(1)) { this.events.push('hudFlirToggle'); this.rbChordUsed = true; }
      if (rising(0)) { this.events.push('extinguishFire'); this.rbChordUsed = true; }
    } else {
      if (rising(0)) this.events.push('fireWeapon');
      if (rising(2)) this.events.push('targetAirNext');
      if (rising(3)) this.events.push('targetGroundNext');
    }
    if (falling(5)) {
      if (!this.rbChordUsed) this.events.push('speedBrake');
      this.rbChordUsed = false;
    }
    if (rising(4)) { this.events.push('dropFlare'); this.events.push('dropChaff'); }
    if (rising(8)) this.events.push('viewCockpit');
    if (rising(9)) this.events.push('pause');
    if (rising(10)) this.events.push('gearToggle');
    if (rising(11)) this.events.push('padlock');
    if (rising(12)) this.events.push('weaponAgNext');
    if (rising(13)) this.events.push('weaponAaNext');
    if (rising(14)) this.events.push('flapsRetract');
    if (rising(15)) this.events.push('flapsExtend');

    const gunHeld = !pressed(5) && pressed(1);
    this.prevButtons = pad.buttons.map((b) => Boolean(b?.pressed));

    return {
      connected: true,
      name: pad.id,
      pitch,
      roll,
      yaw,
      throttleAbs,
      throttleDelta,
      gunHeld,
      activeStick: Math.abs(pitch) > 0 || Math.abs(roll) > 0 || Math.abs(yaw) > 0,
    };
  }

  /** Merge polled gamepad axes onto keyboard ControlInput without fighting idle devices. */
  applyToInput(base: ControlInput, sample: GamepadSample): ControlInput {
    if (!sample.connected) return base;
    const out: ControlInput = { ...base };
    if (Math.abs(sample.pitch) > 0) out.pitch = sample.pitch;
    if (Math.abs(sample.roll) > 0) out.roll = sample.roll;
    if (Math.abs(sample.yaw) > 0) out.yaw = sample.yaw;
    if (sample.throttleAbs !== null) out.throttle = sample.throttleAbs;
    else if (sample.throttleDelta !== 0) out.throttle = clamp(out.throttle + sample.throttleDelta, 0, 1);
    return out;
  }

  consumeEvents(): KeyEvent[] {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }
}
