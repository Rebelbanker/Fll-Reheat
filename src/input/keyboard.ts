import { neutralInput, clamp, type ControlInput } from '../sim';
import { type KeyCommand, type Keymap } from './keymap';
import { VIEW_HOLD_ACTIONS, sf2Keymap, type KeyEvent } from './sf2Keymap';

const VIEW_HOLDS = new Set<string>(VIEW_HOLD_ACTIONS);

export type { KeyEvent } from './sf2Keymap';

// Keyboard flight controls on the Strike Fighters 2 layout (content/controls/sf2-default.json lists every key; press H in
// the sim for the ones that work now). Holding a key moves a "virtual stick" towards full deflection over about half a
// second, and letting go lets it spring back to centre. That makes a keyboard usable for smooth flying.
//
// Hold keys (roll, pitch, rudder, throttle) are read each frame. Press keys either change this object's own state
// (throttle presets, wheel brakes, swapping the pitch arrows) or are queued as events for the main loop (gear, flaps,
// cameras, pause, restart). A key the map knows but the sim cannot do yet queues a short "not built yet" notice instead.

/** Blend of linear and cubic response: `linear` is the weight of the linear part (0..1). */
/**
 * Two-stage precision-plateau curve for ON/OFF keyboard axes (|v| in 0..1):
 *   0.00..0.18 -> smooth ramp 0..0.16 (fine micro-taps for pipper & wings-level alignment without overshoot)
 *   0.18..0.68 -> steady precision plateau 0.16..0.34 (controllable, non-accelerating rate -> zero PIO)
 *   0.68..1.00 -> smooth boost to 1.00 (full combat pull & roll rate on deliberate sustained holds)
 */
function keyCurve(v: number): number {
  const a = Math.abs(v);
  let out: number;
  if (a <= 0.18) {
    out = (a / 0.18) * 0.16;
  } else if (a <= 0.68) {
    out = 0.16 + ((a - 0.18) / 0.50) * 0.18;
  } else {
    const t = (a - 0.68) / 0.32;
    out = 0.34 + 0.66 * (t * t);
  }
  return Math.sign(v) * out;
}

/** Blend of linear and cubic response for rudder pedals. */
const expo = (v: number, linear: number): number => Math.sign(v) * (linear * Math.abs(v) + (1 - linear) * Math.abs(v) ** 3);

/** Full pull on the keyboard asks for about 4.5 g, not the aircraft's 6.6 g limit. */
const PITCH_SCALE = 0.72;
/** Full roll on the keyboard caps at ~78% of peak combat roll rate (~86 deg/s TSR-2, ~121 deg/s F-4) to prevent wings-level PIO. */
const ROLL_SCALE = 0.78;

/** Throttle setting for the military-power preset (full dry thrust, just below the reheat detent). */
const MILITARY_THROTTLE = 0.8;

export class KeyboardControls {
  /** Held keys: physical key -> the action it started. Keyed by key so letting go works even if a modifier changed meanwhile. */
  private held = new Map<string, string>();
  private events: KeyEvent[] = [];
  private notices: string[] = [];
  private touchedControls = false;
  private stick = { pitch: 0, roll: 0, yaw: 0, brake: 0 };
  throttle = 0;
  gearDown = true;
  flapSetting = 1;
  parkingBrake = false;
  /** Wheel brakes are a toggle on the SF2 layout (B), unlike the parking brake. */
  wheelBrakes = false;
  /** Airbrakes / speedbrakes (S toggle). */
  speedBrake = false;
  assist = true;
  /** The key file has Down = pull (nose up) and Up = push (nose down). When true the two arrows are swapped. */
  invertPitch = false;

  constructor(target: Window, private keymap: Keymap = sf2Keymap) {
    target.addEventListener('keydown', (e) => {
      // Cmd (Mac) and the Windows key belong to the browser and the system; leave them alone.
      if (e.metaKey) return;
      const command = this.keymap.lookup({ code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey }, 'flight');
      if (!command) return;
      e.preventDefault(); // otherwise the page scrolls, F5 reloads, Tab moves focus, and so on
      if (e.repeat) return;
      this.press(e.code, command);
    });
    target.addEventListener('keyup', (e) => this.held.delete(e.code));
    target.addEventListener('blur', () => this.held.clear());
  }

  private press(code: string, command: KeyCommand): void {
    const action = command.action;
    if (!action) {
      // Mapped, but the feature is not built yet.
      this.notices.push(`${command.name.replace(/\s*\((hold|toggle)\)$/, '')}: not built yet`);
      return;
    }
    if (command.type === 'hold') {
      this.held.set(code, action);
      if (!VIEW_HOLDS.has(action)) this.touchedControls = true;
      return;
    }
    switch (action) {
      case 'throttleIdle': this.throttle = 0; this.touchedControls = true; break;
      case 'throttleMilitary': this.throttle = MILITARY_THROTTLE; this.touchedControls = true; break;
      case 'throttleReheat': this.throttle = 1; this.touchedControls = true; break;
      case 'wheelBrakes': this.wheelBrakes = !this.wheelBrakes; this.touchedControls = true; break;
      case 'invertPitch':
        this.invertPitch = !this.invertPitch;
        this.notices.push(this.invertPitch ? 'Pitch arrows swapped: Up = nose up, Down = nose down' : 'Pitch arrows: Up = nose down, Down = nose up');
        break;
      default: this.events.push(action as KeyEvent);
    }
  }

  private isHeld(action: string): boolean {
    for (const a of this.held.values()) if (a === action) return true;
    return false;
  }

  /** True while a view key (look, pan, zoom) is held down. */
  viewHeld(action: string): boolean {
    return this.isHeld(action);
  }

  /** True while the cannon trigger (`Space`) is held down. */
  gunHeld(): boolean {
    return this.isHeld('fireGun');
  }

  /** True once if the person has pressed a flight control since the last call (used to end the auto-pilot demo). */
  takeoverRequested(): boolean {
    const t = this.touchedControls;
    this.touchedControls = false;
    return t;
  }

  consumeEvents(): KeyEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** Short messages for the screen: "not built yet" for reserved keys, and confirmations. */
  consumeNotices(): string[] {
    const n = this.notices;
    this.notices = [];
    return n;
  }

  /** Hand over from another source (the demo pilot or a restart) so nothing jumps. */
  adopt(input: ControlInput): void {
    this.throttle = input.throttle;
    this.gearDown = input.gearDown;
    this.flapSetting = input.flapSetting;
    this.parkingBrake = input.parkingBrake;
    this.wheelBrakes = input.brake > 0.5;
    this.speedBrake = Boolean(input.speedBrake);
    this.assist = input.assist;
    this.stick = { pitch: 0, roll: 0, yaw: 0, brake: 0 };
  }

  private axis(dt: number, current: number, plus: boolean, minus: boolean, rise: number, fall: number): number {
    const target = (plus ? 1 : 0) - (minus ? 1 : 0);
    if (target === 0) {
      const step = fall * dt;
      return Math.abs(current) <= step ? 0 : current - Math.sign(current) * step;
    }
    // Reversing direction snaps back across zero quickly so corrective taps never keep pushing the old way (which causes PIO).
    if (Math.sign(current) !== 0 && Math.sign(current) !== target) {
      const revRate = Math.max(fall, rise * 2);
      const step = revRate * dt;
      if (Math.abs(current) <= step) {
        const remDt = dt - Math.abs(current) / revRate;
        return clamp(target * rise * remDt, -1, 1);
      }
      return current + target * step;
    }
    return clamp(current + target * rise * dt, -1, 1);
  }

  read(dt: number, maxFlap: number): ControlInput {
    const h = (action: string) => this.isHeld(action);
    const pull = this.invertPitch ? h('pitchDown') : h('pitchUp');
    const push = this.invertPitch ? h('pitchUp') : h('pitchDown');
    // Fast return-to-centre (fall = 24/s, ~40 ms) eliminates post-release coasting lag that causes keyboard PIO,
    // while the precision-plateau curve keeps aiming & wings-leveling steady and sustained holds full-authority.
    this.stick.pitch = this.axis(dt, this.stick.pitch, pull, push, 1.28, 24);
    this.stick.roll = this.axis(dt, this.stick.roll, h('rollRight'), h('rollLeft'), 0.72, 24);
    this.stick.yaw = this.axis(dt, this.stick.yaw, h('rudderRight'), h('rudderLeft'), 2.8, 16);
    this.stick.brake = this.axis(dt, this.stick.brake, this.wheelBrakes, false, 4, 8);
    if (h('throttleUp')) this.throttle = Math.min(1, this.throttle + 0.35 * dt);
    if (h('throttleDown')) this.throttle = Math.max(0, this.throttle - 0.35 * dt);
    this.flapSetting = clamp(this.flapSetting, 0, maxFlap);
    const input = neutralInput();
    input.pitch = keyCurve(this.stick.pitch) * PITCH_SCALE;
    input.roll = keyCurve(this.stick.roll) * ROLL_SCALE;
    input.yaw = expo(this.stick.yaw, 0.45);
    input.brake = this.stick.brake;
    input.throttle = this.throttle;
    input.gearDown = this.gearDown;
    input.flapSetting = this.flapSetting;
    input.parkingBrake = this.parkingBrake;
    input.speedBrake = this.speedBrake;
    input.assist = this.assist;
    return input;
  }
}
