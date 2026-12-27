import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import layout from '../content/aircraft/tsr2/gr4-cockpit.json';

// The Blender cockpit: the layout file and the model file come from the same script (tools/cockpit/build_gr4.py) and must match.

const glb = readFileSync(new URL('../content/aircraft/tsr2/gr4-cockpit.glb', import.meta.url));
const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')) as { nodes: Array<{ name: string }>; materials: Array<{ name: string }> };
const nodes = new Set(doc.nodes.map((n) => n.name));

describe('TSR-2 GR.4 cockpit model', () => {
  it('gives every control its own name and its own object to turn', () => {
    const ids = layout.controls.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Lit windows and the chaff and flare counters are drawn by the game, so they have no solid part.
    const solid = layout.controls.filter((c) => c.kind !== 'lamp_push' && c.kind !== 'pad');
    expect(solid.filter((c) => !nodes.has(`ctl_${c.id}`)).map((c) => c.id)).toEqual([]);
  });

  it('has the pilot\'s legs and arms in the parts the game bends', () => {
    // A part under another name would just stay still, or not show.
    expect(['thigh', 'shin', 'boot', 'uarm', 'farm', 'hand'].flatMap((p) => ['l', 'r'].map((s) => `mv_${p}_${s}`)).filter((n) => !nodes.has(n))).toEqual([]);
  });

  it('leaves the runway in sight over the nose on an approach', () => {
    // Everything in front of the pilot stays at least 16 degrees below the eye: the flare is flown at about 13.
    for (const id of ['ufc', 'centre', 'wingL', 'wingR'] as const) {
      const p = layout.panels[id];
      const y = p.center[1]! + p.up[1]! * p.h / 2;
      const ahead = -(p.center[2]! + p.up[2]! * p.h / 2);
      expect(Math.atan2(-y, ahead) * 180 / Math.PI, id).toBeGreaterThan(16);
    }
  });

  it('only asks the game for actions it knows', () => {
    // A `do:` action is a key command, an aircraft command, one of the systems' or one that main.ts answers itself
    // (the heading knob becomes headingLeft or headingRight).
    const known = ['../src/input/sf2Keymap.ts', '../src/app/bomberCommands.ts', '../src/app/flightSystems.ts', '../src/main.ts'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
    for (const c of layout.controls) if (c.action?.startsWith('do:')) expect(known.includes(`'${c.action.slice(3)}'`) || known.includes(`'${c.action}'`) || c.action === 'do:heading', c.id).toBe(true);
  });
});
