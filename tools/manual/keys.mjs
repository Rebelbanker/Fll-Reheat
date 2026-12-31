// The keys for tsr2manual.html: a few words for each key cap of the keyboard picture. The full list of commands comes from content/controls/sf2-default.json.
// build-manual.mjs stops with an error when a key that works in the game has no words here, or the words here have no key.

/** Rows of a US keyboard: [code, cap, width]. */
export const ROWS = [
  [['Escape', 'Esc', 1.4], ['F1', 'F1', 1], ['F2', 'F2', 1], ['F3', 'F3', 1], ['F4', 'F4', 1], ['F5', 'F5', 1], ['F6', 'F6', 1], ['F7', 'F7', 1], ['F8', 'F8', 1], ['F9', 'F9', 1], ['F10', 'F10', 1], ['F11', 'F11', 1.6]],
  [[null, '`', 1], ['Digit1', '1', 1], ['Digit2', '2', 1], ['Digit3', '3', 1], ['Digit4', '4', 1], ['Digit5', '5', 1], ['Digit6', '6', 1], ['Digit7', '7', 1], ['Digit8', '8', 1], ['Digit9', '9', 1], ['Digit0', '0', 1], ['Minus', '-', 1], ['Equal', '=', 1], ['Backspace', 'Backspace', 1.6]],
  [['Tab', 'Tab', 1.5], ['KeyQ', 'Q', 1], ['KeyW', 'W', 1], ['KeyE', 'E', 1], [null, 'R', 1], ['KeyT', 'T', 1], [null, 'Y', 1], ['KeyU', 'U', 1], ['KeyI', 'I', 1], ['KeyO', 'O', 1], ['KeyP', 'P', 1], ['BracketLeft', '[', 1], ['BracketRight', ']', 1], ['Backslash', '\\', 1.1]],
  [[null, 'Caps', 1.75], ['KeyA', 'A', 1], ['KeyS', 'S', 1], ['KeyD', 'D', 1], ['KeyF', 'F', 1], ['KeyG', 'G', 1], ['KeyH', 'H', 1], ['KeyJ', 'J', 1], ['KeyK', 'K', 1], ['KeyL', 'L', 1], [null, ';', 1], [null, "'", 1], ['Enter', 'Enter', 1.85]],
  [[null, 'Shift', 2.25], ['KeyZ', 'Z', 1], ['KeyX', 'X', 1], ['KeyC', 'C', 1], ['KeyV', 'V', 1], ['KeyB', 'B', 1], ['KeyN', 'N', 1], ['KeyM', 'M', 1], ['Comma', ',', 1], ['Period', '.', 1], ['Slash', '/', 1], [null, 'Shift', 2.35]],
  [[null, '', 3.2], ['Space', 'Space', 5.4], [null, '', 1.6], ['ArrowLeft', '\u2190', 1.1], ['ArrowUp', '\u2191', 1.1], ['ArrowDown', '\u2193', 1.1], ['ArrowRight', '\u2192', 1.1]],
];

/** Key: words. "Shift+" keys are the lower line on the cap. */
export const SHORT = {
  Escape: 'End flight', 'Shift+Escape': 'Eject',
  F1: 'Cockpit', 'Shift+F1': 'Look up', F2: 'Wide', F3: 'HUD close', F4: 'Padlock', F5: 'Chase', 'Shift+F5': 'From nose', F6: 'Orbit', 'Shift+F6': 'Previous', F7: 'Ground', 'Shift+F7': 'Previous',
  F8: 'Target', 'Shift+F8': 'You + target', F9: 'Weapon', 'Shift+F9': 'Its target', F10: 'Fly-by', F11: 'Tower',
  Digit1: 'Cockpit', Digit2: 'Wide', Digit3: 'HUD close', Digit4: 'Chase', Digit5: 'Orbit', Digit6: 'Weapon', Digit7: 'Hide cockpit', Digit8: 'Reheat', Digit9: 'Full dry', Digit0: 'Idle',
  Minus: 'Throttle -', 'Shift+Minus': 'Zoom out', Equal: 'Throttle +', 'Shift+Equal': 'Zoom in', Backspace: 'Air missile', 'Shift+Backspace': 'Previous',
  Tab: 'Navigator, radio', KeyQ: 'Near aircraft', 'Shift+KeyQ': 'Near ground', KeyW: 'Waypoint', 'Shift+KeyW': 'Previous', KeyE: 'Next ground', 'Shift+KeyE': 'Previous', KeyT: 'Next aircraft', 'Shift+KeyT': 'Previous',
  KeyU: 'Assist', 'Shift+KeyU': 'Speed hold', KeyI: 'Swap pitch', 'Shift+KeyI': 'Anti-ice', KeyO: 'Fast time', 'Shift+KeyO': 'Normal time', KeyP: 'Park brake', 'Shift+KeyP': 'Pause',
  BracketLeft: 'Interval', 'Shift+BracketLeft': 'Previous', BracketRight: 'Ripple', 'Shift+BracketRight': 'Previous', Backslash: 'Bomb type', 'Shift+Backslash': 'Previous',
  KeyA: 'Autopilot', 'Shift+KeyA': 'Wings level', KeyS: 'Airbrakes', 'Shift+KeyS': 'Sensor test', KeyD: 'Bay doors', 'Shift+KeyD': 'Fuze', KeyF: 'Flaps down', 'Shift+KeyF': 'Night vision',
  KeyG: 'Wheels', 'Shift+KeyG': 'Night lights', KeyH: 'Help', 'Shift+KeyH': 'Fire bottle', KeyJ: 'Tunnel', 'Shift+KeyJ': 'Clear stores', KeyK: 'Terrain fol.', 'Shift+KeyK': 'TF height', KeyL: 'Tower', 'Shift+KeyL': 'TF ride',
  Enter: 'Fire, release', 'Shift+Enter': 'Toss bombing',
  KeyZ: 'Jammer', 'Shift+KeyZ': 'Mode', KeyX: 'Flare', 'Shift+KeyX': 'Eject', KeyC: 'Chaff', 'Shift+KeyC': 'Cue nav.', KeyV: 'Flaps up', 'Shift+KeyV': 'Padlock', KeyB: 'Brakes', 'Shift+KeyB': 'Drop tanks',
  KeyN: 'Lights', 'Shift+KeyN': 'Skip ahead', KeyM: 'Master arm', 'Shift+KeyM': 'Map', Comma: 'Rudder left', Period: 'Rudder right', Slash: 'Steer home', 'Shift+Slash': 'Kneeboard',
  Space: 'Gun (not on TSR-2)', 'Shift+Space': 'Brake parachute',
  ArrowLeft: 'Roll', 'Shift+ArrowLeft': 'Look', ArrowRight: 'Roll', 'Shift+ArrowRight': 'Look', ArrowUp: 'Nose dn', 'Shift+ArrowUp': 'Look', ArrowDown: 'Nose up', 'Shift+ArrowDown': 'Look',
};

/** Keys that are not in the keyboard picture (the block to the right of the letters, and the number pad). They are in the list. */
export const NOT_DRAWN = /^(Shift\+)?(Numpad\w+|Home|End|Insert|Delete|PageUp|PageDown)$/;

export const GROUPS = { flight: 'Flying', program: 'Game, autopilot, route', views: 'Views', weapons: 'Weapons and self-defence', radar: 'Radar', targeting: 'Targets', ours: 'Systems of the GR.4' };

export function keyName(k) {
  const names = { Comma: ',', Period: '.', Equal: '=', Minus: '-', Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Escape: 'Esc', PageUp: 'Page Up', PageDown: 'Page Down',
    ArrowLeft: '\u2190', ArrowRight: '\u2192', ArrowUp: '\u2191', ArrowDown: '\u2193', NumpadDecimal: 'Numpad .', NumpadAdd: 'Numpad +', NumpadSubtract: 'Numpad -' };
  const shift = k.startsWith('Shift+');
  const c = shift ? k.slice(6) : k;
  return (shift ? 'Shift+' : '') + (names[c] ?? c.replace(/^Key|^Digit/, '').replace(/^Numpad(\d)/, 'Numpad $1'));
}
