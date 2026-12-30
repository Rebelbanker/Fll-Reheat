#!/usr/bin/env python3
"""Writes the Project page CONTROLS.md from content/controls/sf2-default.json, so the page and the data cannot drift apart.

    python3 tools/controls/make_controls_md.py content/controls/sf2-default.json CONTROLS.md
"""
import json
import re
import sys
from datetime import date

SYMBOLS = {
    'Comma': ',', 'Period': '.', 'Minus': '-', 'Equal': '=', 'Backquote': '`', 'Backslash': '\\', 'Quote': "'", 'BracketLeft': '[',
    'BracketRight': ']', 'Semicolon': ';', 'Slash': '/', 'Escape': 'Esc', 'PageUp': 'PgUp', 'PageDown': 'PgDn', 'Insert': 'Ins',
    'Delete': 'Del', 'PrintScreen': 'PrtScrn', 'NumpadDecimal': 'Numpad .', 'NumpadAdd': 'Numpad +', 'NumpadSubtract': 'Numpad -',
    'NumpadMultiply': 'Numpad *', 'NumpadDivide': 'Numpad /', 'NumpadEnter': 'Numpad Enter', 'ArrowUp': 'Up', 'ArrowDown': 'Down',
    'ArrowLeft': 'Left', 'ArrowRight': 'Right',
}


def label(spec: str) -> str:
    """Same wording as formatKey() in src/input/keymap.ts."""
    parts = spec.split('+')
    code = parts.pop()
    mods = ''.join(m + '+' for m in ('Ctrl', 'Alt', 'Shift') if m in parts)
    if re.fullmatch(r'Key[A-Z]', code):
        base = code[3:]
    elif re.fullmatch(r'Digit[0-9]', code):
        base = code[5:]
    elif re.fullmatch(r'Numpad[0-9]', code):
        base = 'Numpad ' + code[6:]
    else:
        base = SYMBOLS.get(code, code)
    return mods + base


def code(text: str) -> str:
    return f'`` {text} ``' if '`' in text else f'`{text}`'


def key_cell(keys: list) -> str:
    first = code(label(keys[0]))
    if len(keys) == 1:
        return first
    return first + ' (also ' + ', '.join(code(label(k)) for k in keys[1:]) + ')'


def main(src: str, out: str) -> None:
    data = json.load(open(src))
    commands = data['commands']
    own = [c for c in commands if c['group'] == 'ours']
    total = len(commands)
    sim = [c for c in commands if 'action' in c]
    reserved = total - len(sim)
    sf2 = total - len(own)
    today = date.today().isoformat()

    lines = []
    w = lines.append
    w('# Full Reheat: Controls and keyboard map')
    w('')
    w(f'Last updated: {today}. Data file: `content/controls/sf2-default.json`. This page is generated from it (`npm run controls-doc`), so change the data file and regenerate rather than editing the tables by hand.')
    w('')
    w(f'This is the Strike Fighters 2 default keyboard layout: {sf2} commands from the manuals plus {len(own)} of our own, {total} in all. **{len(sim)}** have a feature in the sim and **{reserved}** are reserved: the key is mapped now, and the feature can be added later without touching the key list. Pressing a reserved key shows a short "not built yet" message instead of doing nothing.')
    w('')
    w('## Where the list comes from')
    w('')
    for url, name in zip(data['sources'], ['Strike Fighters Gold manual, Default Key Commands', 'Wings Over Israel manual, Default Key Commands (SF2 engine family)']):
        w(f'- [{name}]({url})')
    w('')
    w('The two manuals give the same key list. Every key in them is mapped here, and nothing was added that they do not list, except the group marked "Our own additions" and the alternates shown as "also". Strike Fighters 2 itself shares this engine family, but its own manual was not found online, so SF2-only additions (for example tailhook or wing-sweep keys) are not in this list. If you know a key SF2 has that is missing, tell Claude and it goes into the data file.')
    w('')
    w('## Things that differ from the first build\'s keys')
    w('')
    w('The first build used its own layout. These are the changes:')
    w('')
    w('| Action | Old key | New key |')
    w('| --- | --- | --- |')
    for row in [
        ('Pitch (push / pull)', 'W / S (or Up / Down)', 'Up / Down arrows only (Down pulls the nose up, Up pushes it down; I swaps them)'),
        ('Roll', 'A / D (or Left / Right)', 'Left / Right arrows only'),
        ('Rudder and nose wheel', 'Q / E', ', and .'),
        ('Throttle up / down', 'R / F', '= and -'),
        ('Idle / full military / full reheat', 'Z / X / V', '0 / 9 / 8'),
        ('Flaps', ', and .', 'F extend, V retract'),
        ('Wheel brakes', 'B (hold)', 'B (toggle, as in SF2)'),
        ('Stability assist', 'T', 'U'),
        ('Camera', 'C (cycle)', 'F5 chase, F6 orbit, F11 or L tower'),
        ('Camera reset', 'Backspace', 'Double-click the view (SF2 uses Backspace for weapon select)'),
        ('Pause', 'Space', 'Alt+P (SF2 uses Space to fire the gun)'),
        ('Restart at runway', 'Enter', 'N (SF2 uses Enter to fire weapons)'),
        ('Time compression', 'URL option only', 'Alt+T cycles x2, x4, x8, x1; Alt+R back to x1'),
        ('Gear, parking brake, help', 'G, P, H', 'unchanged'),
    ]:
        w('| ' + ' | '.join(row) + ' |')
    w('')
    w('Throttle: SF2 has no preset keys, so 0, 9 and 8 are our additions for idle, full military power and full reheat. The radio menu uses the digits 1 to 9 only while it is open; it is not built yet, so 8 and 9 work as throttle presets in flight.')
    w('')
    w('## Practical limits: browser and Mac')
    w('')
    for t in [
        'Key names are KeyboardEvent.code values, which are physical key positions on a US-style keyboard.',
        'Modifiers must match exactly: Shift+Escape is eject and does not also trigger Escape. Keys held with Cmd (Mac) are left to the browser.',
        'browserRisk=reserved means the browser may never pass the key to the page, so the alternate key is the one to rely on. browserRisk=intercepts means the browser has its own action (F5 reloads, F6 goes to the address bar, Tab moves focus) and the game calls preventDefault. Whether a browser lets a page override each of these on a real keyboard has not been tested.',
        "On a Mac, F1 to F12 need the fn key unless 'Use F1, F2, etc. keys as standard function keys' is switched on. MacBooks have no numeric keypad, Insert, or PrintScreen.",
        'Keys with a working alternate show it as "also" in the table.',
        'Mouse commands from SF2 (left and right buttons zoom, mouse movement pans) are not part of this keyboard map. In the sim, drag moves the camera, the wheel zooms and double-click resets it.',
        "The Numpad 2 key is not in the manual's list, so it is not mapped.",
    ]:
        w('- ' + t)
    w('')
    w('## The full map')
    w('')
    w('Status: **Sim has it** means the feature exists in the sim. **Reserved** means the key is mapped and the feature is still to build. "hold" keys act while held down; "press" keys act once per press.')
    for gid, gname in data['groups'].items():
        rows = [c for c in commands if c['group'] == gid]
        w('')
        w(f'### {gname}')
        w('')
        w('| Key | Action | Type | Status | Notes |')
        w('| --- | --- | --- | --- | --- |')
        for c in rows:
            status = 'Sim has it' if 'action' in c else 'Reserved'
            w(f"| {key_cell(c['keys'])} | {c['name']} | {c['type']} | {status} | {c.get('note', '')} |")
    w('')
    w('## Wired in (Build 3)')
    w('')
    for t in [
        'One place turns key events into actions: `src/input/keymap.ts` checks and looks up the data file, `src/input/keyboard.ts` applies it.',
        'preventDefault is called on every bound key so the page does not scroll, reload or change focus; Cmd shortcuts are left alone.',
        'A reserved key shows a short "not built yet" message.',
        'The H help screen is generated from the data file, so it always shows the real keys.',
        'Three commands were already possible in the sim and are now on their SF2 keys: Alt+P pause, Alt+T and Alt+R time compression.',
        'A test checks the data (no key used twice, every action known, counts) and the keyboard (every flight key, exact modifiers, reserved keys).',
    ]:
        w('- ' + t)
    w('')
    w('Still open:')
    w('')
    for t in [
        'The pitch arrows: the manual does not say which is which. Alex found the first guess (Up = nose up) backwards, so the default is now Down = nose up (pull back) and Up = nose down (push forward). Press I in the sim to swap them.',
        'Browser-level keys (F5, F6, F11, Ctrl+L, Tab) were not tested on a real keyboard, only with simulated key events.',
        'Later (Phase 13): remapping, gamepad axes, and saving settings in the browser.',
    ]:
        w('- ' + t)
    open(out, 'w').write('\n'.join(lines) + '\n')
    print(f'{out}: {total} commands, {len(sim)} in the sim, {reserved} reserved')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
