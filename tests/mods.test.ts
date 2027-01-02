import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addModCampaign, advanceWar, ensureCampaignAccounting, isTheaterPackId, packStorageKey, theaterPackById, type CampaignState, generateMissions, newCampaignForPack, removeModCampaign, resolveCampaignTurn, formatCampaignClockForState } from '../src/campaign/engine';
import { createCampaignSave, parseCampaignSave, serializeCampaignSave } from '../src/campaign/saves';
import { aircraftLibrary } from '../src/data/aircraft';
import { rawCampaigns } from '../src/data/campaigns';
import { makeFlyable } from '../src/data/flyable';
import { weaponLibrary } from '../src/data/weapons';
import { loadMod, loadMods } from '../src/mods/modLoader';
import type { ModFile, ModFolder } from '../src/mods/modFiles';
import { DEG, SIM_DT, flatRunwayWorld, neutralInput, startAirborne, startOnRunway, trimThrottle, registerLauncher, resolveLoadout, rackFor, storesEffect, unregisterLauncher, type StationSpec, type WeaponSpec } from '../src/sim';
import { withSideNames } from '../src/ui/sideNames';
import { runway } from './helpers';

const game = { aircraft: aircraftLibrary(), weapons: weaponLibrary(), campaigns: rawCampaigns() };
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

  it('adds weapons, guns and racks, and hangs them on a jet', async () => {
    const mod = await loadMod(onDisk('example-weapons'), game);
    expect(mod.problems).toEqual([]);
    expect(mod.weapons.map((w) => w.id)).toEqual(['example-bomb', 'example-heatseeker']);
    const [bomb, missile] = mod.weapons as [WeaponSpec, WeaponSpec];
    expect(missile.ai!.shot!.rearRangeM).toBe(9000); // its own
    expect(missile.seeker).toEqual(weaponLibrary().get('aim-9l')!.seeker); // from the one it is based on
    expect(bomb.ai!.run!.stick).toBe(4); // from its class
    expect(mod.guns[0]!.aircraft!.damage).toBeGreaterThan(0);
    const rack = mod.launchers[0]!;
    const pylon = { id: 'p', name: 'Pylon', kind: 'pylon', posM: [0, 3, 1], maxKg: 900, pylonMassKg: 0, pylonDragAreaM2: 0, merMaxCount: 2, racks: [rack.id] } as StationSpec;
    registerLauncher(rack);
    const two = resolveLoadout({ id: 'x', name: 'x', blurb: '', stores: [{ station: 'p', weapon: bomb.id, count: 2 }] }, [pylon], new Map([[bomb.id, bomb]]));
    unregisterLauncher(rack.id);
    expect(storesEffect(two).massKg).toBe(2 * bomb.physical.massKg + rack.massKg);

    // Another mod's jet can use them; our own aircraft go on as before.
    const jet = (gun: string, cas: string) => JSON.stringify({ basedOn: 'su-25', name: 'Jet', stations: [{ ...pylon, racks: [rack.id] }], loadouts: [{ id: 'x', name: 'x', blurb: '', stores: [{ station: 'p', weapon: bomb.id, count: 2 }] }], avionics: { gun: { type: gun, maxRounds: 9 } }, ai: { cas: { defaultFor: 'fixed-wing', bombs: { weapon: cas, count: 2, stick: 1, gapS: 0.2, runAglM: 200 } } } });
    const [, later] = await loadMods([onDisk('example-weapons'), { name: 'later', files: [
      file('aircraft/jet/aircraft.json', jet('example-cannon', 'no-such-bomb')),
      file('guns/example-cannon/gun.json', readFileSync('mods/example-weapons/guns/example-cannon/gun.json', 'utf8')),
    ] }], game);
    expect(later!.problems).toEqual([expect.stringContaining('already a gun')]);
    expect(later!.aircraft[0]!.spec.avionics!.gun!.caliberMm).toBe(25);
    expect(later!.notes).toEqual([expect.stringContaining('no-such-bomb')]);
    registerLauncher(rack);
    expect(rackFor({ ...pylon, racks: undefined }, bomb, 2)!.id).toBe('ter');
    unregisterLauncher(rack.id);

    // A save from before the mod gets its stock; what was used stays used.
    const save = newCampaignForPack('iceland-1986');
    delete save.ordnanceDepot!.jp233;
    save.ordnanceDepot!.alarm = 0;
    expect(ensureCampaignAccounting(save).ordnanceDepot).toMatchObject({ jp233: 36, alarm: 0 });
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

  it('adds a campaign with its own date, and refuses its saves once the mod is gone', async () => {
    const mod = await loadMod(onDisk('example-campaign'), game);
    expect(mod.problems).toEqual([]);
    const { file: f } = mod.campaigns[0]!;
    const pack = addModCampaign(f);
    const first = newCampaignForPack(f.id, { seed: 7 });
    expect(formatCampaignClockForState(first).dateLabel).toBe('7 NOV 1983');
    const m = generateMissions(first)[0]!;
    const next = resolveCampaignTurn(first, { missionId: m.id, kind: m.kind, destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: pack.homeBase, airKills: 0 });
    expect(next.hostilitiesOpen).toBe(true);
    expect(next.taskForces.flatMap((t) => t.ships).some((s) => s.hullName === 'Marshal Ustinov')).toBe(false);
    const saved = serializeCampaignSave(createCampaignSave(next));
    expect(parseCampaignSave(saved).campaign.packId).toBe(f.id);
    removeModCampaign(f.id);
    expect(() => parseCampaignSave(saved)).toThrow(/mod/);
  });

  it('runs wars that are not a landing: an attack by NATO, a war in the air and an exercise', async () => {
    const mod = await loadMod(onDisk('example-scenarios'), game);
    expect(mod.problems).toEqual([]);
    for (const c of mod.campaigns) addModCampaign(c.file);
    const quiet = (c: CampaignState, hours: number): CampaignState => { advanceWar(c, hours, { events: [], impacts: [] }); return c; };

    // Nobody drives on Reykjavík, and no fleet comes.
    const push = quiet(newCampaignForPack('push-east', { seed: 7 }), 12);
    expect(push.taskForces).toEqual([]);
    expect(push.fronts.map((f) => f.id)).toEqual(['coast']);
    expect(push.fronts[0]!.progressPct).toBeLessThanOrEqual(70);
    const air = newCampaignForPack('air-battle', { seed: 7 });
    for (const f of air.formations) for (const u of f.units) u.destroyed = true;
    expect(quiet(air, 1).status).toBe('victory');

    // The exercise: a squadron to choose, flights in their order, and everything back in the evening.
    expect(theaterPackById('training-week').homeBase).toBe('BIKF');
    const week = newCampaignForPack('training-week@27', { seed: 7 });
    expect([theaterPackById(week.packId).homeBase, week.squadron.airframesAvailable]).toEqual(['BIAR', 8]);
    expect(packStorageKey('training-week@27')).toBe(packStorageKey('training-week'));
    expect(generateMissions(week).map((m) => m.title)).toEqual(['Learn the range']);
    for (const f of week.formations) for (const u of f.units) u.destroyed = true;
    week.squadron.airframesAvailable = 3;
    quiet(week, 24);
    expect(week.formations.flatMap((f) => f.units).every((u) => !u.destroyed)).toBe(true);
    expect([week.squadron.airframesAvailable, week.status]).toEqual([8, 'active']);
    expect(withSideNames('THE SOVIETS: the Soviets lost a Soviet jet to NATO.', theaterPackById(week.packId).war.sides)).toBe('RED FORCE: Red force lost a Red jet to Blue.');
    for (const c of mod.campaigns) removeModCampaign(c.file.id);
    expect(isTheaterPackId('training-week@27')).toBe(false);
  });

  it('leaves out a campaign with a mistake and says what it is', async () => {
    const mod = await loadMod({ name: 'wars', files: [
      file('campaigns/no-day/campaign.json', '{ "basedOn": "iceland-1986", "date": "1985-02-30" }'),
      file('campaigns/no-field/campaign.json', '{ "basedOn": "iceland-1986", "bases": { "airhead": "XXXX" } }'),
      file('campaigns/iceland-1986/campaign.json', '{ "basedOn": "iceland-1986" }'),
    ] }, game);
    expect(mod.campaigns).toEqual([]);
    for (const [name, why] of [['no-day', '1985-02-30'], ['no-field', 'XXXX'], ['iceland-1986', 'already']]) expect(mod.problems.some((p) => p.startsWith(`Campaign ${name}:`) && p.includes(why!)), name).toBe(true);
  });
});
