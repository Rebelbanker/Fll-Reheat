import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aircraftLibrary } from '../src/data/aircraft';
import { makeFlyable } from '../src/data/flyable';
import { weaponLibrary } from '../src/data/weapons';
import { loadMod } from '../src/mods/modLoader';
import type { ModFile, ModFolder } from '../src/mods/modFiles';
import { DEG, SIM_DT, flatRunwayWorld, neutralInput, startAirborne, startOnRunway, trimThrottle } from '../src/sim';
import { runway } from './helpers';

const game = { aircraft: aircraftLibrary(), weapons: weaponLibrary() };
const world = flatRunwayWorld(runway, 0);

const file = (path: string, text: string): ModFile => ({ path, size: text.length, read: async () => new TextEncoder().encode(text) });

function onDisk(name: string): ModFolder {
  const root = join('mods', name);
  return { name, files: readdirSync(root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => {
    const full = join(d.parentPath, d.name);
    return file(full.slice(root.length + 1).replace(/\\/g, '/'), readFileSync(full, 'utf8'));
  }) };
}

describe('drop-in mods', () => {
  it('flies an aircraft written in the Strike Fighters 2 layout', async () => {
    const mod = await loadMod(onDisk('example-swallow'), game);
    expect(mod.problems).toEqual([]);
    const spec = makeFlyable(mod.aircraft[0]!.spec);
    expect(spec.mass.emptyKg).toBe(6900);
    expect(spec.loadouts!.map((l) => l.id)).toEqual(['airtoair', 'attack', 'clean']);

    const parked = startOnRunway(spec, world, runway);
    for (let i = 0; i < 2 / SIM_DT; i++) parked.step({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 0, parkingBrake: true, assist: true });
    expect(parked.state.data.weightOnWheels).toBe(true);

    const opts = { x: 0, y: -30000, altitudeMslM: 3000, headingRad: 0, speedMs: 210 };
    const throttle = trimThrottle(spec, world, opts);
    const sim = startAirborne(spec, world, { ...opts, throttle });
    const fly = (s: number, pitch: number): void => { for (let i = 0; i < s / SIM_DT; i++) sim.step({ ...neutralInput(), pitch, throttle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true }); };
    fly(6, 0);
    expect(Math.abs(sim.state.pos.z - 3000)).toBeLessThan(100);
    expect(Math.abs(sim.state.data.roll / DEG)).toBeLessThan(5);
    fly(1.5, 1);
    // Its file says 7.33 g at most; at this speed its wing can give about 5.
    expect(sim.state.data.nz).toBeGreaterThan(3);
    expect(sim.state.data.nz).toBeLessThan(7.8);
  });

  it('leaves out what is broken, says why, and keeps the rest', async () => {
    const mod = await loadMod({ name: 'mixed', files: [
      file('aircraft/good/aircraft.json', '{ "basedOn": "mig-29", "name": "Good" }'),
      file('aircraft/typo/aircraft.json', '{ "basedOn": "mig-29", '),
      file('aircraft/unknown/aircraft.json', '{ "basedOn": "no-such-jet" }'),
      file('aircraft/no-mass/aircraft.json', '{ "basedOn": "mig-29", "mass": { "emptyKg": -5 } }'),
      file('aircraft/tsr2/aircraft.json', '{ "basedOn": "tsr2" }'),
      file('Objects/Aircraft/Hollow/Hollow.ini', '[AircraftData]\nAircraftDataFile=Hollow_data.ini'),
    ] }, game);
    expect(mod.aircraft.map((a) => a.spec.id)).toEqual(['good']);
    for (const name of ['typo', 'unknown', 'no-mass', 'tsr2', 'Hollow']) expect(mod.problems.some((p) => p.startsWith(`Aircraft ${name}:`)), name).toBe(true);
  });

  it('composes modular sibling files and cross-variant modules pointers with basedOn', async () => {
    const mod = await loadMod({ name: 'tomcats', files: [
      file('aircraft/f-14b/aircraft.json', JSON.stringify({
        basedOn: 'f-14a',
        name: 'F-14B Super Tomcat',
        propulsion: { dryThrustSeaLevelN: 72000, reheatThrustSeaLevelN: 120000 },
        provenance: [{ fields: ['propulsion.*'], status: 'estimated', note: 'F110-GE-400 upgrade.' }],
      })),
      file('aircraft/f-14b/loadouts.json', JSON.stringify({
        schemaVersion: 1,
        stations: [
          { id: 'tun-l', name: 'Left tunnel rail', kind: 'pylon', posM: [0, -0.6, 0.5], maxKg: 400, pylonMassKg: 25, pylonDragAreaM2: 0.012 },
          { id: 'tun-r', name: 'Right tunnel rail', kind: 'pylon', posM: [0, 0.6, 0.5], maxKg: 400, pylonMassKg: 25, pylonDragAreaM2: 0.012 },
        ],
        loadouts: [{ id: 'custom-cap', name: '2x AIM-7M', blurb: 'Test B load', stores: [{ station: 'tun-l', weapon: 'aim-7m' }, { station: 'tun-r', weapon: 'aim-7m' }] }],
        provenance: [{ fields: ['stations.*', 'loadouts.*'], status: 'estimated', note: 'F-14B rails.' }],
      })),
      file('aircraft/f-14d/aircraft.json', JSON.stringify({
        basedOn: 'f-14a',
        name: 'F-14D Super Tomcat',
        modules: { loadouts: '../f-14b/loadouts.json' },
        propulsion: { dryThrustSeaLevelN: 72000, reheatThrustSeaLevelN: 120000 },
        provenance: [{ fields: ['propulsion.*', 'modules.*'], status: 'estimated', note: 'F-14D with F110 and shared loadouts.' }],
      })),
      file('aircraft/f-14d/avionics.json', JSON.stringify({
        hasRwr: true,
        crewCount: 2,
        radar: {
          name: 'AN/APG-71',
          rwrSymbol: '14',
          refRangeM: 165000,
          maxRangeM: 240000,
          fovDeg: 65,
          elFovDeg: 50,
          lookDownClutterDb: 7.0,
          trackSnrDb: 4.5,
          notchMs: 20,
          ecmVulnScale: 0.65,
        },
        provenance: [{ fields: ['*'], status: 'estimated', note: 'APG-71 digital upgrade.' }],
      })),
    ] }, game);
    expect(mod.problems).toEqual([]);
    const b = mod.aircraft.find((a) => a.spec.id === 'f-14b')?.spec;
    const d = mod.aircraft.find((a) => a.spec.id === 'f-14d')?.spec;
    expect(b?.loadouts?.[0]?.id).toBe('custom-cap');
    expect(b?.avionics?.radar?.name).toBe('AN/AWG-9');
    expect(d?.loadouts?.[0]?.id).toBe('custom-cap');
    expect(d?.avionics?.radar?.name).toBe('AN/APG-71');
  });
});
