// Checks the Strike Fighters 2 key map data and the code that reads it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KeymapError, formatKey, parseKeySpec, parseKeymap } from '../src/input/keymap';
import { HOLD_ACTIONS, PRESS_ACTIONS, sf2Keymap } from '../src/input/sf2Keymap';

const raw = JSON.parse(readFileSync(new URL('../content/controls/sf2-default.json', import.meta.url), 'utf8')) as { groups: Record<string, string>; commands: Array<Record<string, unknown>> };

const tiny = (commands: unknown[]) => ({ groups: { g: 'G' }, commands });
const cmd = (over: Record<string, unknown> = {}) => ({ id: 'a', group: 'g', name: 'A', type: 'press', keys: ['KeyA'], ...over });

describe('the Strike Fighters 2 key map', () => {
  it('has the 128 SF2 commands from the manuals plus our own 20 additions', () => {
    const own = sf2Keymap.commands.filter((c) => c.group === 'ours');
    expect(sf2Keymap.commands.length - own.length).toBe(128);
    expect(own.map((c) => c.id)).toEqual([
      'throttle_idle', 'throttle_military', 'throttle_reheat', 'parking_brake', 'stability_assist', 'help', 'invert_pitch',
      'tfr_toggle', 'tfr_clearance', 'tfr_ride', 'hits_toggle', 'bay_doors', 'master_arm', 'fuze_toggle', 'sensor_check',
      'master_mode_cycle', 'cue_wso', 'hud_flir', 'cockpit_nvis', 'fire_extinguish',
    ]);
    expect(sf2Keymap.commands.length).toBe(148);
  });

  it('knows which commands the sim has and which are reserved', () => {
    expect(sf2Keymap.implemented.length).toBe(HOLD_ACTIONS.length + PRESS_ACTIONS.length);
    expect(sf2Keymap.implemented.length).toBe(109);
    expect(sf2Keymap.reserved.length).toBe(39);
  });

  it('binds TSR.2 GR.4 cockpit switches to browser-safe shortcuts', () => {
    expect(sf2Keymap.lookup({ code: 'KeyZ', ctrl: false, alt: false, shift: true })?.action).toBe('masterModeCycle');
    expect(sf2Keymap.lookup({ code: 'KeyC', ctrl: false, alt: false, shift: true })?.action).toBe('cueWso');
    expect(sf2Keymap.lookup({ code: 'KeyF', ctrl: false, alt: false, shift: true })?.action).toBe('hudFlirToggle');
    expect(sf2Keymap.lookup({ code: 'KeyG', ctrl: false, alt: false, shift: true })?.action).toBe('cockpitNvisToggle');
    expect(sf2Keymap.lookup({ code: 'KeyH', ctrl: false, alt: false, shift: true })?.action).toBe('extinguishFire');
  });

  it('keeps all implemented commands free of browser-conflicting Ctrl+ and Alt+ shortcuts', () => {
    for (const c of sf2Keymap.implemented) {
      for (const k of c.keys) {
        expect(k.ctrl, `${c.id} (${formatKey(k)}) uses Ctrl+`).toBe(false);
        expect(k.alt, `${c.id} (${formatKey(k)}) uses Alt+`).toBe(false);
      }
    }
  });

  it('puts the cockpit views and head moves on browser-safe keys with SF2 aliases', () => {
    const key = (action: string) => sf2Keymap.labelFor(action);
    expect(key('viewCockpit')).toBe('1 / F1');
    expect(key('viewCockpitWide')).toBe('2 / F2');
    expect(key('viewCockpitNarrow')).toBe('3 / F3');
    expect(key('viewCockpitTilted')).toBe('Shift+F1');
    expect(key('lookLeft')).toBe('Numpad 4');
    expect(key('lookDown')).toBe('Numpad 0');
    expect(key('lookTiltUp')).toBe('Numpad 5');
    expect(key('panLeft')).toBe('Shift+Left');
    expect(key('cockpitArt')).toBe('7 / Numpad .');
    expect(key('zoomIn')).toBe('Numpad + / Shift+=');
    expect(key('padlock')).toBe('Shift+V / F4');
  });

  it('puts the core flight controls where SF2 does, with browser-safe remaps for Alt/Ctrl/F-keys', () => {
    const key = (action: string) => sf2Keymap.labelFor(action);
    expect(key('rollLeft')).toBe('Left');
    expect(key('rollRight')).toBe('Right');
    expect(key('pitchUp')).toBe('Down'); // Down arrow pulls the nose up
    expect(key('pitchDown')).toBe('Up');
    expect(key('rudderLeft')).toBe(',');
    expect(key('rudderRight')).toBe('.');
    expect(key('throttleUp')).toBe('=');
    expect(key('throttleDown')).toBe('-');
    expect(key('flapsExtend')).toBe('F');
    expect(key('flapsRetract')).toBe('V');
    expect(key('wheelBrakes')).toBe('B');
    expect(key('gearToggle')).toBe('G');
    expect(key('pause')).toBe('Shift+P');
    expect(key('skipEncounter')).toBe('Shift+N');
    expect(key('theaterMap')).toBe('Shift+M');
    expect(key('timeCompression')).toBe('O');
    expect(key('timeNormal')).toBe('Shift+O');
    expect(key('viewChase')).toBe('4 / F5');
    expect(key('viewOrbit')).toBe('5 / F6');
    expect(key('viewTower')).toBe('L / F11');
  });

  it('implements speed brake (S), 20mm gunpod (Space), autopilot (A / Shift+A), and ECM jammer (Z)', () => {
    for (const [code, id, action] of [
      ['KeyS', 'speed_brake', 'speedBrake'],
      ['Space', 'fire_gun', 'fireGun'],
      ['KeyA', 'autopilot', 'autopilot'],
      ['KeyZ', 'ecm_jammer', 'ecmJammer'],
    ] as const) {
      const c = sf2Keymap.lookup({ code, ctrl: false, alt: false, shift: false });
      expect(c?.id).toBe(id);
      expect(c?.action).toBe(action);
    }
    const wl = sf2Keymap.lookup({ code: 'KeyA', ctrl: false, alt: false, shift: true });
    expect(wl?.id).toBe('wing_leveler');
    expect(wl?.action).toBe('wingLeveler');
  });

  it('flares and chaff are on the SF2 keys, X and C (build CM1)', () => {
    for (const [code, id, action] of [['KeyX', 'drop_flare', 'dropFlare'], ['KeyC', 'drop_chaff', 'dropChaff']] as const) {
      const c = sf2Keymap.lookup({ code, ctrl: false, alt: false, shift: false });
      expect(c?.id).toBe(id);
      expect(c?.action).toBe(action);
    }
  });

  it('matches modifiers exactly', () => {
    const k = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => sf2Keymap.lookup({ code, ctrl: !!mods.ctrl, alt: !!mods.alt, shift: !!mods.shift })?.id;
    expect(k('Escape')).toBe('end_mission');
    expect(k('Escape', { shift: true })).toBe('eject');
    expect(k('ArrowLeft')).toBe('roll_left');
    expect(k('ArrowLeft', { shift: true })).toBe('pan_left');
    expect(k('Equal')).toBe('throttle_up');
    expect(k('Equal', { shift: true })).toBe('zoom_in');
    expect(k('KeyQ')).toBe('target_enemy_air_closest');
    expect(k('KeyQ', { shift: true })).toBe('target_ground_closest');
    expect(k('KeyN')).toBe('nav_lights');
    expect(k('KeyN', { shift: true })).toBe('skip_encounter');
    expect(k('KeyW')).toBe('waypoint_next');
    expect(k('KeyW', { shift: true })).toBe('waypoint_prev');
    expect(k('KeyX', { shift: true })).toBe('eject');
    expect(k('F10')).toBe('view_flyby');
    expect(k('F7')).toBe('view_ground_next');
    expect(k('F8')).toBe('view_target_enlarged');
    expect(k('F8', { shift: true })).toBe('view_los_target');
  });

  it('keeps the radio menu digits apart from flight view & throttle presets', () => {
    expect(sf2Keymap.lookup({ code: 'Digit8', ctrl: false, alt: false, shift: false }, 'flight')?.id).toBe('throttle_reheat');
    expect(sf2Keymap.lookup({ code: 'Digit8', ctrl: false, alt: false, shift: false }, 'radioMenu')?.id).toBe('radio_8');
    expect(sf2Keymap.lookup({ code: 'Digit1', ctrl: false, alt: false, shift: false }, 'flight')?.id).toBe('view_cockpit_front');
    expect(sf2Keymap.lookup({ code: 'Digit1', ctrl: false, alt: false, shift: false }, 'radioMenu')?.id).toBe('radio_1');
  });

  it('writes key names the way people read them', () => {
    expect(formatKey(parseKeySpec('Ctrl+KeyL'))).toBe('Ctrl+L');
    expect(formatKey(parseKeySpec('Alt+Shift+KeyT'))).toBe('Alt+Shift+T');
    expect(formatKey(parseKeySpec('Shift+Digit1'))).toBe('Shift+1');
    expect(formatKey(parseKeySpec('Numpad8'))).toBe('Numpad 8');
    expect(formatKey(parseKeySpec('PageUp'))).toBe('PgUp');
    expect(formatKey(parseKeySpec('Backquote'))).toBe('`');
  });

  it('has a note for every key that has a browser risk, and only known risks', () => {
    for (const c of raw.commands) if (c.browserRisk !== undefined) expect(['reserved', 'intercepts']).toContain(c.browserRisk);
    expect(sf2Keymap.commands.filter((c) => c.browserRisk).length).toBeGreaterThan(5);
  });
});

describe('key map checking', () => {
  it('accepts a small good map', () => {
    expect(parseKeymap(tiny([cmd(), cmd({ id: 'b', name: 'B', keys: ['Shift+KeyA'] })])).commands.length).toBe(2);
  });

  const bad: Array<[string, unknown, RegExp]> = [
    ['not an object', 5, /not a JSON object/],
    ['no commands', { groups: {}, commands: [] }, /"commands" list/],
    ['an unknown group', tiny([cmd({ group: 'x' })]), /group "x"/],
    ['a repeated id', tiny([cmd(), cmd({ keys: ['KeyB'] })]), /both called "a"/],
    ['the same key twice', tiny([cmd(), cmd({ id: 'b', keys: ['KeyA'] })]), /KeyA|A is used by both/],
    ['a wrong type', tiny([cmd({ type: 'tap' })]), /"hold" or "press"/],
    ['a made-up key name', tiny([cmd({ keys: ['KeyAA'] })]), /not a key name/],
    ['a made-up modifier', tiny([cmd({ keys: ['Cmd+KeyA'] })]), /not a modifier/],
    ['a repeated modifier', tiny([cmd({ keys: ['Ctrl+Ctrl+KeyA'] })]), /twice/],
    ['no keys', tiny([cmd({ keys: [] })]), /"keys" list/],
  ];
  for (const [what, data, message] of bad) {
    it(`rejects ${what} with a plain message`, () => {
      expect(() => parseKeymap(data)).toThrow(KeymapError);
      expect(() => parseKeymap(data)).toThrow(message);
    });
  }

  it('rejects an action the app does not have, one of the wrong kind, and one with no key', () => {
    const known = { hold: ['up'], press: ['go'] };
    expect(() => parseKeymap(tiny([cmd({ action: 'nope' })]), known)).toThrow(/does not have/);
    expect(() => parseKeymap(tiny([cmd({ action: 'up' })]), known)).toThrow(/works as a "hold" key/);
    expect(() => parseKeymap(tiny([cmd({ action: 'go' })]), known)).toThrow(/action "up" but no key/);
  });

  it('allows the same key in different contexts', () => {
    const map = parseKeymap(tiny([cmd(), cmd({ id: 'b', context: 'radioMenu' })]));
    expect(map.lookup({ code: 'KeyA', ctrl: false, alt: false, shift: false }, 'flight')?.id).toBe('a');
    expect(map.lookup({ code: 'KeyA', ctrl: false, alt: false, shift: false }, 'radioMenu')?.id).toBe('b');
  });
});
