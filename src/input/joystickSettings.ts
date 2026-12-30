import { PRESS_ACTIONS, VIEW_HOLD_ACTIONS, type KeyEvent } from './sf2Keymap';

// What the player chose on the Joystick page: which lever moves what, dead zone, curve and buttons. Pure data and checks,
// no browser code, so tests run it in Node. Anything not chosen stays automatic (see GamepadControls).

export const AXIS_ROLES = ['roll', 'pitch', 'yaw', 'throttle'] as const;
export type AxisRole = (typeof AXIS_ROLES)[number];

export interface AxisChoice {
  /** Device key: the name the browser gives it, plus " #2" for a second one of the same name. */
  device: string;
  axis: number;
  invert: boolean;
}

/** Actions that only a stick or pad has: they stand for several keys at once, or last while the button is held. */
export const STICK_ACTIONS = ['none', 'fireGun', 'countermeasures', 'speedBrakeShift', 'wheelBrakesHold', 'viewUp', 'viewDown', 'viewLeft', 'viewRight'] as const;
export type StickAction = (typeof STICK_ACTIONS)[number];
/** Keys that KeyboardControls carries out itself, so a button cannot pass them on. */
const KEYBOARD_ONLY = ['wheelBrakes', 'throttleIdle', 'throttleMilitary', 'throttleReheat', 'invertPitch'];
export const PRESS_EVENTS = PRESS_ACTIONS.filter((a) => !KEYBOARD_ONLY.includes(a)) as readonly KeyEvent[];
export type ButtonAction = KeyEvent | StickAction | (typeof VIEW_HOLD_ACTIONS)[number];

const BUTTON_ACTIONS = new Set<string>([...PRESS_EVENTS, ...STICK_ACTIONS, ...VIEW_HOLD_ACTIONS]);
export const isButtonAction = (a: unknown): a is ButtonAction => typeof a === 'string' && BUTTON_ACTIONS.has(a);

export interface JoystickSettings {
  /** Missing = automatic, null = not used. */
  axes: Partial<Record<AxisRole, AxisChoice | null>>;
  /** Device key, then control ("b0" = first button, "h9u" = hat on axis 9 pushed up), then action. Missing = the standard layout. */
  buttons: Record<string, Record<string, ButtonAction>>;
  /** Share of the travel around the centre that does nothing, 0..0.3. */
  deadzone: number;
  /** The flight computer: automatic = full envelope while the stick flies, guarded while the keys do. */
  handling: 'auto' | 'guarded' | 'full';
  /** 0 = straight line, 1 = very soft around the centre. */
  curve: number;
}

export const MAX_DEADZONE = 0.3;
export const defaultJoystickSettings = (): JoystickSettings => ({ axes: {}, buttons: {}, deadzone: 0.08, curve: 0.45, handling: 'auto' });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const inRange = (v: unknown, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : fallback);

/** Reads saved settings, dropping whatever is damaged or no longer exists, so an old save can never break the controls. */
export function readJoystickSettings(raw: unknown): JoystickSettings {
  const out = defaultJoystickSettings();
  if (!isRecord(raw)) return out;
  out.deadzone = inRange(raw.deadzone, MAX_DEADZONE, out.deadzone);
  out.curve = inRange(raw.curve, 1, out.curve);
  if (raw.handling === 'guarded' || raw.handling === 'full') out.handling = raw.handling;
  const axes = isRecord(raw.axes) ? raw.axes : {};
  for (const role of AXIS_ROLES) {
    const a = axes[role];
    if (a === null) out.axes[role] = null;
    else if (isRecord(a) && typeof a.device === 'string' && Number.isInteger(a.axis) && (a.axis as number) >= 0) {
      out.axes[role] = { device: a.device, axis: a.axis as number, invert: a.invert === true };
    }
  }
  for (const [device, map] of Object.entries(isRecord(raw.buttons) ? raw.buttons : {})) {
    if (!isRecord(map)) continue;
    const good = Object.entries(map).filter((e): e is [string, ButtonAction] => /^(b\d+|h\d+[udlr])$/.test(e[0]) && isButtonAction(e[1]));
    if (good.length) out.buttons[device] = Object.fromEntries(good);
  }
  return out;
}

const STORE_KEY = 'sf2.joystick';

export function loadJoystickSettings(): JoystickSettings {
  try {
    return readJoystickSettings(JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null'));
  } catch {
    return defaultJoystickSettings(); // private window, or a damaged save
  }
}

export function saveJoystickSettings(s: JoystickSettings): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch { /* private window: the choices last until the page closes */ }
}
