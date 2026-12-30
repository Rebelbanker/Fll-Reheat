import { AxisCapture } from '../input/axisCapture';
import type { GamepadControls, GamepadSample, StickDevice } from '../input/gamepad';
import {
  AXIS_ROLES, MAX_DEADZONE, PRESS_EVENTS, defaultJoystickSettings,
  type AxisRole, type ButtonAction, type JoystickSettings, type StickAction,
} from '../input/joystickSettings';
import { VIEW_HOLD_ACTIONS, sf2Keymap } from '../input/sf2Keymap';

// The Joystick page of the H menu: live readings, "move the lever you want", dead zone, curve, and an action for every button.

const ROLE_TEXT: Record<AxisRole, { name: string; ask: string }> = {
  roll: { name: 'Roll', ask: 'Push the stick all the way right and hold it there.' },
  pitch: { name: 'Pitch', ask: 'Pull the stick all the way back and hold it there.' },
  yaw: { name: 'Rudder', ask: 'Twist the stick (or push the pedal) all the way right and hold it there.' },
  throttle: { name: 'Throttle', ask: 'Pull the throttle back, then push it all the way forward and leave it there.' },
};

const STICK_ACTION_NAMES: Record<StickAction, string> = {
  none: 'Nothing',
  fireGun: 'Fire the gun (hold)',
  countermeasures: 'Flare and chaff together',
  speedBrakeShift: 'Airbrakes (hold for the second set)',
  wheelBrakesHold: 'Wheel brakes (hold)',
  viewUp: 'Look up', viewDown: 'Look down', viewLeft: 'Look left', viewRight: 'Look right',
};

/** Every action a button can have, by heading, in the order of the key list. */
function actionGroups(): Array<{ title: string; items: Array<[ButtonAction, string]> }> {
  const groups = new Map<string, Array<[ButtonAction, string]>>();
  const allowed = new Set<string>([...PRESS_EVENTS, ...VIEW_HOLD_ACTIONS]);
  for (const c of sf2Keymap.implemented) {
    if (!allowed.has(c.action!)) continue;
    const title = sf2Keymap.groups[c.group] ?? c.group;
    groups.set(title, [...(groups.get(title) ?? []), [c.action as ButtonAction, c.name]]);
  }
  return [
    { title: 'Stick buttons', items: Object.entries(STICK_ACTION_NAMES) as Array<[ButtonAction, string]> },
    ...[...groups].map(([title, items]) => ({ title, items })),
  ];
}

const controlName = (c: string): string =>
  c[0] === 'h' ? `Hat ${{ u: 'up', d: 'down', l: 'left', r: 'right' }[c.slice(-1)]}` : `Button ${Number(c.slice(1)) + 1}`;

/** The browser's device name without its "(Vendor: … Product: …)" tail. */
const deviceName = (key: string): string => key.replace(/\s*\((?:STANDARD GAMEPAD )?\s*Vendor:[^)]*\)/i, '') || key;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
};

export interface JoystickPanel {
  readonly element: HTMLElement;
  /** Call every frame while the page is on screen. */
  update(sample: GamepadSample, dt: number): void;
  /** The page was left: stop waiting for a lever. */
  cancel(): void;
}

export function createJoystickPanel(gamepad: GamepadControls, save: (s: JoystickSettings) => void): JoystickPanel {
  const root = el('div', 'joy');
  const status = el('p');
  const prompt = el('div', 'joy-prompt');
  prompt.setAttribute('role', 'status');
  prompt.hidden = true;
  const button = (text: string, onClick: () => void): HTMLButtonElement => {
    const b = el('button', 'gfx-mini-btn', text);
    b.type = 'button';
    // Let go of focus, so that Space or Enter later does not press it again.
    b.addEventListener('click', () => { onClick(); b.blur(); });
    return b;
  };

  let capture: AxisCapture | null = null;
  let queue: AxisRole[] = [];
  /** After a step: wait until this lever is near its middle again before asking for the next one. */
  let release: { device: string; axis: number } | null = null;

  const changed = (): void => { save(gamepad.settings); shape = ''; };
  const ask = (roles: AxisRole[]): void => {
    queue = roles.slice(1);
    release = null;
    capture = roles[0] ? new AxisCapture(roles[0]) : null;
  };

  const guided = button('Set up step by step', () => ask([...AXIS_ROLES]));
  const skip = button('Skip', () => ask(queue));
  const stop = button('Cancel', () => ask([]));
  const reset = button('Back to automatic', () => { ask([]); gamepad.settings = defaultJoystickSettings(); changed(); showSliders(); });
  const bar = el('div', 'joy-bar');
  bar.append(guided, skip, stop, reset);

  const axisBox = el('div', 'joy');
  const rows = AXIS_ROLES.map((role) => {
    const row = el('div', 'joy-axis');
    const meter = el('div', 'joy-meter');
    const fill = el('i');
    meter.append(fill);
    const src = el('span', 'joy-src');
    const assign = button('Choose', () => ask([role]));
    const flip = button('Reverse', () => {
      const now = gamepad.axisFor(role);
      if (now) { gamepad.settings.axes[role] = { ...now, invert: !now.invert }; changed(); }
    });
    const off = button('Off', () => {
      if (gamepad.settings.axes[role] === null) delete gamepad.settings.axes[role];
      else gamepad.settings.axes[role] = null;
      changed();
    });
    const btns = el('div', 'joy-btns');
    btns.append(assign, flip, off);
    row.append(el('b', '', ROLE_TEXT[role].name), meter, src, btns);
    axisBox.append(row);
    return { role, fill, src, flip, off };
  });

  const slider = (name: string, max: number, get: () => number, set: (v: number) => void) => {
    const row = el('label', 'joy-slide');
    const input = el('input');
    input.type = 'range';
    input.min = '0';
    input.max = String(max);
    input.step = '0.01';
    const out = el('span', 'joy-src');
    const show = (): void => { input.value = String(get()); out.textContent = `${Math.round(get() * 100)}%`; };
    input.addEventListener('input', () => { set(Number(input.value)); save(gamepad.settings); show(); });
    row.append(el('span', '', name), input, out);
    show();
    return { row, show };
  };
  const dead = slider('Dead zone', MAX_DEADZONE, () => gamepad.settings.deadzone, (v) => { gamepad.settings.deadzone = v; });
  const curve = slider('Soft around the centre', 1, () => gamepad.settings.curve, (v) => { gamepad.settings.curve = v; });
  const showSliders = (): void => { dead.show(); curve.show(); mode.value = gamepad.settings.handling; };

  const buttonBox = el('div', 'joy');
  const groups = actionGroups();
  /** Lines on screen by "device|control", and what they were built for, so they are only rebuilt when something changes. */
  let lines = new Map<string, HTMLElement>();
  let shape = '';
  const controlsOf = (d: StickDevice, count: number): string[] => [
    ...Array.from({ length: count }, (_, i) => `b${i}`),
    ...d.hats.flatMap((h) => ['u', 'd', 'l', 'r'].map((x) => `h${h}${x}`)),
  ];
  const rebuildButtons = (): void => {
    const next = JSON.stringify(gamepad.devices.map((d) => [d.key, d.buttonCount, d.hats, gamepad.actionFor(d.key, 'b0')]));
    if (next === shape) return;
    shape = next;
    lines = new Map();
    buttonBox.replaceChildren(...gamepad.devices.map((d) => {
      const box = el('div', 'joy');
      const grid = el('div', 'joy-buttons');
      for (const c of controlsOf(d, d.buttonCount)) {
        const line = el('label', 'joy-button');
        const select = el('select', 'gfx-select');
        for (const g of groups) {
          const og = el('optgroup');
          og.label = g.title;
          for (const [action, name] of g.items) og.append(new Option(name, action));
          select.append(og);
        }
        select.value = gamepad.actionFor(d.key, c);
        select.addEventListener('change', () => {
          (gamepad.settings.buttons[d.key] ??= {})[c] = select.value as ButtonAction;
          save(gamepad.settings);
          select.blur();
        });
        line.append(el('span', '', controlName(c)), select);
        lines.set(`${d.key}|${c}`, line);
        grid.append(line);
      }
      box.append(el('h3', '', `Buttons on ${deviceName(d.key)}`), grid);
      return box;
    }));
  };

  const modes: Array<[JoystickSettings['handling'], string]> = [
    ['auto', 'Automatic: guarded on the keyboard, full envelope on a stick'],
    ['guarded', 'Guarded: she cannot stall into a spin'],
    ['full', 'Full envelope: more pull, and she spins if you roll hard while pulling'],
  ];
  const mode = el('select', 'gfx-select');
  mode.append(...modes.map(([value, name]) => new Option(name, value)));
  mode.addEventListener('change', () => { gamepad.settings.handling = mode.value as JoystickSettings['handling']; save(gamepad.settings); mode.blur(); });
  const modeRow = el('label', 'joy');
  modeRow.append(el('h3', '', 'Flight computer (keyboard and stick)'), mode);

  const body = el('div', 'joy');
  body.append(bar, prompt, el('h3', '', 'Stick and throttle'), axisBox, dead.row, curve.row, buttonBox);
  root.append(modeRow, status, body);

  showSliders();

  return {
    element: root,
    cancel: () => ask([]),
    update(sample, dt) {
      const { devices } = gamepad;
      body.hidden = devices.length === 0;
      status.textContent = devices.length === 0
        ? 'No joystick found yet. Plug it in, then press any button on it: the browser keeps it hidden until you do.'
        : `Connected: ${devices.map((d) => deviceName(d.key)).join(', ')}. Buttons do nothing in the game while this page is open.`;
      if (devices.length === 0) { ask([]); return; }

      if (release) {
        const raw = devices.find((d) => d.key === release!.device)?.axes[release.axis] ?? 0;
        if (Math.abs(raw) < 0.3) ask(queue);
      } else if (capture) {
        const choice = capture.step(devices, dt);
        if (choice) {
          const { axes } = gamepad.settings;
          // One lever, one job: whatever had this lever before goes without.
          for (const r of AXIS_ROLES) if (axes[r]?.device === choice.device && axes[r]?.axis === choice.axis) axes[r] = null;
          axes[capture.role] = choice;
          changed();
          capture = null;
          if (queue.length) release = { device: choice.device, axis: choice.axis };
        }
      }
      const waiting = capture !== null || release !== null;
      prompt.hidden = !waiting;
      prompt.textContent = capture ? ROLE_TEXT[capture.role].ask : 'Got it. Let the stick go back to the middle.';
      skip.hidden = !capture || queue.length === 0;
      stop.hidden = !waiting;
      guided.hidden = waiting;

      for (const r of rows) {
        const from = gamepad.axisFor(r.role);
        const triggers = r.role === 'throttle' && gamepad.usesTriggers();
        r.src.textContent = from
          ? `${devices.length > 1 ? `${deviceName(from.device)}, ` : ''}axis ${from.axis + 1}${from.invert ? ', reversed' : ''}${gamepad.settings.axes[r.role] ? '' : ' (automatic)'}`
          : triggers ? 'Triggers (automatic)' : 'Not used';
        r.flip.disabled = !from;
        r.off.textContent = gamepad.settings.axes[r.role] === null ? 'Automatic' : 'Off';
        const v = r.role === 'throttle' ? gamepad.leverPosition() ?? 0 : sample[r.role];
        const [left, width] = r.role === 'throttle' ? [0, v] : [0.5 + Math.min(0, v) / 2, Math.abs(v) / 2];
        r.fill.style.left = `${left * 100}%`;
        r.fill.style.width = `${width * 100}%`;
      }
      rebuildButtons();
      for (const d of devices) {
        for (const [id, line] of lines) {
          if (!id.startsWith(`${d.key}|`)) continue;
          const on = d.pressed.has(id.slice(d.key.length + 1));
          if (on && !line.classList.contains('on') && !waiting) line.scrollIntoView({ block: 'nearest' });
          line.classList.toggle('on', on);
        }
      }
    },
  };
}
