// The key map as data. `content/controls/sf2-default.json` lists every Strike Fighters 2 key command; this file checks
// that list and answers "which command is this key press?". Pure TypeScript with no browser code, so tests run it in Node.
//
// Keys are KeyboardEvent.code values (physical key positions on a US keyboard), optionally prefixed with Ctrl+, Alt+ or
// Shift+. Modifiers must match exactly: Shift+Escape is a different command from Escape.

export type CommandType = 'hold' | 'press';
export type KeyContext = 'flight' | 'radioMenu';
export type BrowserRisk = 'reserved' | 'intercepts';

export interface KeySpec {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export interface KeyCommand {
  id: string;
  group: string;
  name: string;
  /** "hold" commands act while the key is down; "press" commands act once per press. */
  type: CommandType;
  keys: KeySpec[];
  context: KeyContext;
  /** Name of the sim feature this key drives. A command without one is reserved: mapped, but not built yet. */
  action?: string;
  note?: string;
  browserRisk?: BrowserRisk;
}

/** Which actions the app implements, so a typo in the data is caught at start-up instead of silently doing nothing. */
export interface KnownActions {
  hold: readonly string[];
  press: readonly string[];
}

/** A problem in the key map data, worded for a person (it ends up in the error screen). */
export class KeymapError extends Error {}

const CODE_PATTERN =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Arrow(Up|Down|Left|Right)|Numpad([0-9]|Decimal|Add|Subtract|Multiply|Divide|Enter)|Comma|Period|Minus|Equal|Backquote|Backslash|Quote|BracketLeft|BracketRight|Semicolon|Slash|Backspace|Enter|Escape|Space|Tab|PageUp|PageDown|Home|End|Insert|Delete|PrintScreen)$/;

const SYMBOL_LABELS: Record<string, string> = {
  Comma: ',', Period: '.', Minus: '-', Equal: '=', Backquote: '`', Backslash: '\\', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Slash: '/', Escape: 'Esc', PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Ins', Delete: 'Del', PrintScreen: 'PrtScrn',
  NumpadDecimal: 'Numpad .', NumpadAdd: 'Numpad +', NumpadSubtract: 'Numpad -', NumpadMultiply: 'Numpad *', NumpadDivide: 'Numpad /',
  NumpadEnter: 'Numpad Enter', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
};

/** Reads "Ctrl+Shift+KeyA" style text. Modifiers may come in any order; the result is the same either way. */
export function parseKeySpec(text: string): KeySpec {
  const parts = text.split('+');
  const code = parts.pop() ?? '';
  const spec: KeySpec = { code, ctrl: false, alt: false, shift: false };
  for (const mod of parts) {
    const flag = mod === 'Ctrl' ? 'ctrl' : mod === 'Alt' ? 'alt' : mod === 'Shift' ? 'shift' : null;
    if (!flag) throw new KeymapError(`The key "${text}" starts with "${mod}", which is not a modifier. Use Ctrl, Alt or Shift.`);
    if (spec[flag]) throw new KeymapError(`The key "${text}" lists ${mod} twice.`);
    spec[flag] = true;
  }
  if (!CODE_PATTERN.test(code)) throw new KeymapError(`The key "${text}" ends with "${code}", which is not a key name the app knows (for example KeyA, Digit1, ArrowUp, F5, Comma).`);
  return spec;
}

/** One string per key combination, used to compare and look up. */
export const keySignature = (k: KeySpec): string => `${k.ctrl ? 'Ctrl+' : ''}${k.alt ? 'Alt+' : ''}${k.shift ? 'Shift+' : ''}${k.code}`;

/** What to show a person for a key, for example "Ctrl+L", "Up", ",", "F5". */
export function formatKey(k: KeySpec): string {
  const base = /^Key[A-Z]$/.test(k.code) ? k.code.slice(3) : /^Digit[0-9]$/.test(k.code) ? k.code.slice(5) : /^Numpad[0-9]$/.test(k.code) ? 'Numpad ' + k.code.slice(6) : (SYMBOL_LABELS[k.code] ?? k.code);
  return `${k.ctrl ? 'Ctrl+' : ''}${k.alt ? 'Alt+' : ''}${k.shift ? 'Shift+' : ''}${base}`;
}

export class Keymap {
  private byKey = new Map<string, KeyCommand>();
  private byAction = new Map<string, KeyCommand>();

  constructor(readonly commands: KeyCommand[], readonly groups: Record<string, string>) {
    for (const c of commands) {
      for (const k of c.keys) this.byKey.set(`${c.context}|${keySignature(k)}`, c);
      if (c.action) this.byAction.set(c.action, c);
    }
  }

  /** The command for this key press, or undefined. Modifiers must match exactly. */
  lookup(key: KeySpec, context: KeyContext = 'flight'): KeyCommand | undefined {
    return this.byKey.get(`${context}|${keySignature(key)}`);
  }

  forAction(action: string): KeyCommand | undefined {
    return this.byAction.get(action);
  }

  /** Key names for an action, for hints on screen. Several keys read "F11 / L". */
  labelFor(action: string): string {
    const c = this.byAction.get(action);
    return c ? c.keys.map(formatKey).join(' / ') : '?';
  }

  /** Commands the sim already has. */
  get implemented(): KeyCommand[] {
    return this.commands.filter((c) => c.action);
  }

  /** Commands that are mapped but not built yet. */
  get reserved(): KeyCommand[] {
    return this.commands.filter((c) => !c.action);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks the data and builds a Keymap. Throws a KeymapError that says what is wrong and where. */
export function parseKeymap(raw: unknown, known?: KnownActions): Keymap {
  if (!isRecord(raw)) throw new KeymapError('The key map file is not a JSON object.');
  const groups = raw.groups;
  if (!isRecord(groups) || Object.values(groups).some((g) => typeof g !== 'string')) throw new KeymapError('The key map needs a "groups" list of names.');
  if (!Array.isArray(raw.commands) || raw.commands.length === 0) throw new KeymapError('The key map needs a "commands" list.');

  const commands: KeyCommand[] = [];
  const ids = new Set<string>();
  const actions = new Map<string, KeyCommand>();
  const owners = new Map<string, KeyCommand>();

  raw.commands.forEach((item: unknown, index: number) => {
    const where = `Key map command number ${index + 1}`;
    if (!isRecord(item)) throw new KeymapError(`${where} is not an object.`);
    const id = item.id;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_]*$/.test(id)) throw new KeymapError(`${where} needs an "id" in lower-case letters, digits and underscores.`);
    if (ids.has(id)) throw new KeymapError(`Two key map commands are both called "${id}".`);
    ids.add(id);
    const group = item.group;
    if (typeof group !== 'string' || !(group in groups)) throw new KeymapError(`Command "${id}" is in the group "${String(group)}", which is not in the "groups" list.`);
    if (typeof item.name !== 'string' || item.name === '') throw new KeymapError(`Command "${id}" needs a "name".`);
    const type = item.type;
    if (type !== 'hold' && type !== 'press') throw new KeymapError(`Command "${id}" has type "${String(type)}"; it must be "hold" or "press".`);
    const context = item.context ?? 'flight';
    if (context !== 'flight' && context !== 'radioMenu') throw new KeymapError(`Command "${id}" has context "${String(context)}"; it must be "flight" or "radioMenu".`);
    if (!Array.isArray(item.keys) || item.keys.length === 0 || item.keys.some((k) => typeof k !== 'string')) throw new KeymapError(`Command "${id}" needs a "keys" list of key names.`);
    const keys = (item.keys as string[]).map((text) => {
      try {
        return parseKeySpec(text);
      } catch (e) {
        throw new KeymapError(`Command "${id}": ${(e as Error).message}`);
      }
    });
    if (item.action !== undefined && typeof item.action !== 'string') throw new KeymapError(`Command "${id}" has an "action" that is not text.`);
    if (item.browserRisk !== undefined && item.browserRisk !== 'reserved' && item.browserRisk !== 'intercepts') throw new KeymapError(`Command "${id}" has browserRisk "${String(item.browserRisk)}"; it must be "reserved" or "intercepts".`);
    const command: KeyCommand = { id, group, name: item.name, type, keys, context, action: item.action as string | undefined, note: item.note as string | undefined, browserRisk: item.browserRisk as BrowserRisk | undefined };

    for (const k of keys) {
      const sig = `${context}|${keySignature(k)}`;
      const other = owners.get(sig);
      if (other) throw new KeymapError(`The key ${formatKey(k)} is used by both "${other.id}" and "${id}".`);
      owners.set(sig, command);
    }
    if (command.action) {
      const other = actions.get(command.action);
      if (other) throw new KeymapError(`The action "${command.action}" is given to both "${other.id}" and "${id}".`);
      actions.set(command.action, command);
    }
    commands.push(command);
  });

  if (known) {
    for (const [action, c] of actions) {
      const wanted = known.hold.includes(action) ? 'hold' : known.press.includes(action) ? 'press' : null;
      if (!wanted) throw new KeymapError(`Command "${c.id}" uses the action "${action}", which the app does not have.`);
      if (wanted !== c.type) throw new KeymapError(`Command "${c.id}" is a "${c.type}" key but the action "${action}" works as a "${wanted}" key.`);
    }
    for (const action of [...known.hold, ...known.press]) {
      if (!actions.has(action)) throw new KeymapError(`The app has an action "${action}" but no key is set for it.`);
    }
  }
  return new Keymap(commands, groups as Record<string, string>);
}
