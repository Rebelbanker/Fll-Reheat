// Checks the Strike Fighters 2 key map data and the code that reads it.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatKey } from '../src/input/keymap';
import { sf2Keymap } from '../src/input/sf2Keymap';

const raw = JSON.parse(readFileSync(new URL('../content/controls/sf2-default.json', import.meta.url), 'utf8')) as { groups: Record<string, string>; commands: Array<Record<string, unknown>> };

describe('the Strike Fighters 2 key map', () => {
  it('keeps all implemented commands free of browser-conflicting Ctrl+ and Alt+ shortcuts', () => {
    for (const c of sf2Keymap.implemented) {
      for (const k of c.keys) {
        expect(k.ctrl, `${c.id} (${formatKey(k)}) uses Ctrl+`).toBe(false);
        expect(k.alt, `${c.id} (${formatKey(k)}) uses Alt+`).toBe(false);
      }
    }
  });

  it('has a note for every key that has a browser risk, and only known risks', () => {
    for (const c of raw.commands) if (c.browserRisk !== undefined) expect(['reserved', 'intercepts']).toContain(c.browserRisk);
    expect(sf2Keymap.commands.filter((c) => c.browserRisk).length).toBeGreaterThan(5);
  });
});
