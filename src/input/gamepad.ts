import { clamp, type ControlInput } from '../sim';
import type { KeyEvent } from './sf2Keymap';
import { layoutFor } from './stickLayouts';
import { AXIS_ROLES, PRESS_EVENTS, defaultJoystickSettings, type AxisChoice, type AxisRole, type ButtonAction, type JoystickSettings } from './joystickSettings';

// Browser Gamepad API input for USB joysticks, HOTAS setups (one plug or several), and Xbox/PlayStation controllers.
// Blends over KeyboardControls: axes only override the keyboard when moved past the dead zone, and buttons emit the same
// KeyEvent stream as key presses. JoystickSettings says which axis and button does what; whatever the player has not
// chosen follows the standard layout on the main device.

/** Rudder twist is coarser than the stick, so it gets a little more dead zone. */
const YAW_EXTRA_DEADZONE = 0.03;
/** The throttle lever takes over from the keys once it has moved this far (raw travel is 2). */
const THROTTLE_TAKEOVER = 0.04;
/** After that, movement smaller than this is sensor noise and leaves a key or autopilot throttle setting alone. */
const THROTTLE_NOISE = 0.012;
/** Old levers stop short of their full range, so the last few percent at each end count as the stop. */
const THROTTLE_END = 0.03;

function shapeAxis(raw: number, deadzone: number, curve: number): number {
  const a = Math.abs(raw);
  if (a <= deadzone) return 0;
  const n = clamp((a - deadzone) / (1 - deadzone), 0, 1);
  // Part straight line, part cubic: fine control near the centre and full deflection at the stops.
  return Math.sign(raw) * ((1 - curve) * n + curve * n * n * n);
}

const leverFraction = (raw: number): number => clamp(((1 - raw) * 0.5 - THROTTLE_END) / (1 - 2 * THROTTLE_END), 0, 1);

const STANDARD_HAT: Record<string, ButtonAction> = { u: 'viewUp', d: 'viewDown', l: 'viewLeft', r: 'viewRight' };
const HAT_WAYS: Partial<Record<string, 'up' | 'down' | 'left' | 'right'>> = { viewUp: 'up', viewDown: 'down', viewLeft: 'left', viewRight: 'right' };
const PRESS_SET = new Set<string>(PRESS_EVENTS);

export interface GamepadSample {
  connected: boolean;
  pitch: number;
  roll: number;
  yaw: number;
  /** Lever position 0..1 while the player moves it, otherwise null. */
  throttleAbs: number | null;
  /** Throttle change this frame from a game controller's triggers. */
  throttleDelta: number;
  gunHeld: boolean;
  wheelBrakes: boolean;
  activeStick: boolean;
}

/** One connected stick, throttle or pad, as the Joystick page shows it. */
export interface StickDevice {
  key: string;
  standard: boolean;
  axes: number[];
  /** Axis numbers that carry a hat (thumb switch) instead of a lever. */
  hats: number[];
  /** Controls pressed now: "b0" for a button, "h9u" for a hat direction. */
  pressed: Set<string>;
  triggers: [number, number];
  buttonCount: number;
}

const NOTHING: GamepadSample = { connected: false, pitch: 0, roll: 0, yaw: 0, throttleAbs: null, throttleDelta: 0, gunHeld: false, wheelBrakes: false, activeStick: false };

export class GamepadControls {
  /** Everything connected, refreshed by poll(). */
  devices: StickDevice[] = [];
  /** True while the Joystick page is on screen, so trying a button there does not fire a weapon. */
  setupOpen = false;
  /** While the command menu is open the thumb hat works the menu and does not look around. */
  menuOpen = false;
  /** Hat pushes meant for the menu, since the last poll. */
  readonly menuHat: Array<'up' | 'down' | 'left' | 'right'> = [];
  private previous = new Map<string, Set<string>>();
  private hatsSeen = new Map<string, Set<number>>();
  private events: KeyEvent[] = [];
  private holds = new Set<string>();
  private lever: { id: string; raw: number; live: boolean } | null = null;
  private shiftUsed = false;
  /** Whether the stick, not the arrow keys, was the last to move the nose or wings. */
  private stickFlies = false;
  private rumbleUntil = 0;

  constructor(public settings: JoystickSettings = defaultJoystickSettings()) {}

  /** The device that gets the standard layout: the one the player steers with, otherwise the first one connected. */
  private get main(): StickDevice | undefined {
    const chosen = this.settings.axes.roll?.device ?? this.settings.axes.pitch?.device;
    return this.devices.find((d) => d.key === chosen) ?? this.devices[0];
  }

  /** Which axis moves `role` now: the player's choice if that device is here, otherwise the standard one. */
  axisFor(role: AxisRole): AxisChoice | null {
    const choice = this.settings.axes[role];
    if (choice === null) return null;
    if (choice && this.devices.some((d) => d.key === choice.device)) return choice;
    const main = this.main;
    const axis = main ? layoutFor(main.key).axis(role, main.axes.length) : 0;
    if (!main || axis >= main.axes.length || main.hats.includes(axis)) return null;
    if (role === 'throttle' && main.standard) return null; // the triggers do it
    // An axis the player gave to another job is no longer free: one lever never moves two things.
    if (AXIS_ROLES.some((r) => this.settings.axes[r]?.device === main.key && this.settings.axes[r]?.axis === axis)) return null;
    return { device: main.key, axis, invert: false };
  }

  /** What a button or hat direction does now. */
  actionFor(device: string, control: string): ButtonAction {
    const own = this.settings.buttons[device]?.[control];
    if (own) return own;
    if (this.main?.key !== device) return 'none';
    return (control[0] === 'h' ? STANDARD_HAT[control.slice(-1)] : layoutFor(device).buttons[control]) ?? 'none';
  }

  private rawAxis(c: AxisChoice | null): number {
    if (!c) return 0;
    const v = this.devices.find((d) => d.key === c.device)?.axes[c.axis] ?? 0;
    return c.invert ? -v : v;
  }

  private readDevices(): void {
    const pads = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    const seen = new Map<string, number>();
    this.devices = [];
    for (const pad of pads) {
      if (!pad?.connected) continue;
      const n = (seen.get(pad.id) ?? 0) + 1;
      seen.set(pad.id, n);
      const key = n > 1 ? `${pad.id} #${n}` : pad.id;
      const axes = [...pad.axes];
      const pressed = new Set<string>();
      pad.buttons.forEach((b, i) => { if (b.pressed) pressed.add(`b${i}`); });
      // Browsers report a hat as an axis that rests outside -1..1; its eight directions run from -1 (up) clockwise to 1.
      const hats = this.hatsSeen.get(key) ?? new Set<number>();
      this.hatsSeen.set(key, hats);
      axes.forEach((v, i) => {
        if (Math.abs(v) > 1.1) hats.add(i);
        else if (hats.has(i)) {
          const dir = Math.round((v + 1) * 3.5);
          if (dir === 7 || dir <= 1) pressed.add(`h${i}u`);
          if (dir >= 1 && dir <= 3) pressed.add(`h${i}r`);
          if (dir >= 3 && dir <= 5) pressed.add(`h${i}d`);
          if (dir >= 5) pressed.add(`h${i}l`);
        }
      });
      this.devices.push({ key, standard: pad.mapping === 'standard', axes, hats: [...hats], pressed, triggers: [pad.buttons[6]?.value ?? 0, pad.buttons[7]?.value ?? 0], buttonCount: pad.buttons.length });
    }
  }

  private readButtons(): void {
    this.holds.clear();
    const all = this.devices.flatMap((d) => [...d.pressed].map((c) => ({ d, c, action: this.actionFor(d.key, c) })));
    const shifted = all.some((p) => p.action === 'speedBrakeShift');
    for (const { d, c, action } of all) {
      const shiftAction = shifted && this.main === d ? layoutFor(d.key).shifted[c] : undefined;
      const fresh = !this.previous.get(d.key)?.has(c);
      if (shiftAction && action !== 'speedBrakeShift') {
        if (fresh && !this.setupOpen) { this.events.push(shiftAction); this.shiftUsed = true; }
      } else if (PRESS_SET.has(action)) {
        if (fresh && !this.setupOpen) this.events.push(action as KeyEvent);
      } else if (action === 'countermeasures') {
        if (fresh && !this.setupOpen) this.events.push('dropFlare', 'dropChaff');
      } else if (this.menuOpen && HAT_WAYS[action]) {
        if (fresh) this.menuHat.push(HAT_WAYS[action]);
      } else if (!this.setupOpen) this.holds.add(action);
    }
    // The airbrake moves on release, and only if the button was not used to reach the second layer.
    for (const d of this.devices) {
      for (const c of this.previous.get(d.key) ?? []) {
        if (d.pressed.has(c) || this.actionFor(d.key, c) !== 'speedBrakeShift') continue;
        if (!this.shiftUsed && !this.setupOpen) this.events.push('speedBrake');
        this.shiftUsed = false;
      }
    }
    this.previous = new Map(this.devices.map((d) => [d.key, d.pressed]));
  }

  private readLever(): number | null {
    const c = this.axisFor('throttle');
    if (!c) { this.lever = null; return null; }
    const id = `${c.device}|${c.axis}|${c.invert}`;
    const raw = this.rawAxis(c);
    if (this.lever?.id !== id) { this.lever = { id, raw, live: false }; return null; }
    if (Math.abs(raw - this.lever.raw) <= (this.lever.live ? THROTTLE_NOISE : THROTTLE_TAKEOVER)) return null;
    this.lever.raw = raw;
    this.lever.live = true;
    return leverFraction(raw);
  }

  /** Where the throttle lever stands now, 0..1, or null without one. */
  leverPosition(): number | null {
    const c = this.axisFor('throttle');
    return c ? leverFraction(this.rawAxis(c)) : null;
  }

  /** A game controller's triggers move the throttle unless the player chose a lever or switched it off. */
  usesTriggers(): boolean {
    return this.main?.standard === true && !this.axisFor('throttle') && this.settings.axes.throttle !== null;
  }

  /** Read every connected device, queue button events, and return the control positions. */
  poll(dt: number): GamepadSample {
    this.menuHat.length = 0;
    this.readDevices();
    this.readButtons();
    const main = this.main;
    if (!main) { this.lever = null; return NOTHING; }
    const { deadzone, curve } = this.settings;
    const roll = shapeAxis(this.rawAxis(this.axisFor('roll')), deadzone, curve);
    // Pulling back reads +1 on standard sticks and means nose up.
    const pitch = shapeAxis(this.rawAxis(this.axisFor('pitch')), deadzone, curve);
    const yaw = shapeAxis(this.rawAxis(this.axisFor('yaw')), deadzone + YAW_EXTRA_DEADZONE, curve);
    const throttleAbs = this.readLever();
    return {
      connected: true, roll, pitch, yaw, throttleAbs,
      throttleDelta: this.usesTriggers() ? (main.triggers[1] - main.triggers[0]) * 0.45 * dt : 0,
      gunHeld: this.holds.has('fireGun'),
      wheelBrakes: this.holds.has('wheelBrakesHold'),
      activeStick: !this.setupOpen && (pitch !== 0 || roll !== 0 || yaw !== 0),
    };
  }

  /** True while a button or hat asks for this view action, with the four hat directions turned into cockpit looks and outside pans. */
  viewHeld(action: string): boolean {
    if (this.holds.has(action)) return true;
    const [u, d, l, r] = ['viewUp', 'viewDown', 'viewLeft', 'viewRight'].map((h) => this.holds.has(h));
    switch (action) {
      case 'panUp': return u!;
      case 'panDown': return d!;
      case 'panLeft': return l!;
      case 'panRight': return r!;
      case 'lookTiltUp': return u! && !l && !r;
      case 'lookDown': return d! && !l && !r;
      case 'lookLeft': return l! && !u && !d;
      case 'lookRight': return r! && !u && !d;
      case 'lookFrontLeft': return l! && u!;
      case 'lookFrontRight': return r! && u!;
      case 'lookRearLeft': return l! && d!;
      case 'lookRearRight': return r! && d!;
      default: return false;
    }
  }

  /** Merge polled axes onto keyboard ControlInput without fighting idle devices. */
  applyToInput(base: ControlInput, sample: GamepadSample): ControlInput {
    if (sample.pitch !== 0 || sample.roll !== 0) this.stickFlies = true;
    else if (!sample.connected || base.pitch !== 0 || base.roll !== 0) this.stickFlies = false;
    const { handling } = this.settings;
    const out: ControlInput = { ...base, fullEnvelope: handling === 'full' || (handling === 'auto' && this.stickFlies) };
    if (!sample.connected) return out;
    if (sample.pitch !== 0) out.pitch = sample.pitch;
    if (sample.roll !== 0) out.roll = sample.roll;
    if (sample.yaw !== 0) out.yaw = sample.yaw;
    if (sample.wheelBrakes) out.brake = 1;
    if (sample.throttleAbs !== null) out.throttle = sample.throttleAbs;
    else if (sample.throttleDelta !== 0) out.throttle = clamp(out.throttle + sample.throttleDelta, 0, 1);
    return out;
  }

  /** Shake a pad or stick that has motors in step with the airframe, 0..1. `now` in ms. Most joysticks have none; nothing happens then. */
  rumble(level: number, now: number): void {
    if (level < 0.05 || now < this.rumbleUntil || !this.main) return;
    this.rumbleUntil = now + 90;
    for (const pad of navigator.getGamepads()) {
      void pad?.vibrationActuator?.playEffect?.('dual-rumble', { duration: 120, strongMagnitude: level * 0.7, weakMagnitude: level })?.catch(() => undefined);
    }
  }

  consumeEvents(): KeyEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }
}
