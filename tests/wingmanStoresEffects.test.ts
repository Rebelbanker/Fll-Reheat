import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport, type CollectSortieReportInput } from '../src/app/debriefCollector';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, WINGMAN, WingmanDirector, flatWorld, loadoutEffect, startAirborne, targetDataFromAircraft, trimThrottle,
  type BattleEnvironment, type WingmanWaypoint,
} from '../src/sim';
import { flyWith, wingmanKit } from './wingmanKit';

// What the wingman carries counts: his pod jams, what hangs outside shows on radar, and what he uses comes out of the depot.

const ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const weapons = weaponLibrary();
const flat = () => 0;

const ROUTE: WingmanWaypoint[] = [
  { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
  { code: 'IP', label: 'IP', kind: 'ip', x: 60_000, y: 0, altitudeFt: 1500 },
  { code: 'RTB', label: 'BIKF', kind: 'rtb', x: 0, y: 0, altitudeFt: 3000 },
];

function setup(loadoutId: string) {
  const spec = aircraftById('tsr2');
  const world = flatWorld();
  const { effect } = loadoutEffect(spec, loadoutId, weapons);
  const start = { x: 0, y: 0, altitudeMslM: 1_500, headingRad: Math.PI / 2, speedMs: 250, fuelKg: spec.mass.fuelCapacityKg * 0.7, stores: effect };
  const sim = startAirborne(spec, world, { ...start, throttle: trimThrottle(spec, world, start) });
  const eng = new Engagement({
    env: ENV, player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: effect.rcsM2,
    stores: effect.stores, groundAt: flat, playerAircraftId: 'tsr2',
  });
  const wm = new WingmanDirector(wingmanKit('tsr2'));
  wm.setLoadout(effect.stores);
  wm.setRoute(ROUTE);
  wm.spawnInFormation(sim.state);
  const calls: string[] = [];
  const fly = (seconds: number) => flyWith(wm, eng, sim.state, seconds, flat, false, (cs) => { for (const c of cs) calls.push(c.text); });
  const me = () => eng.b.entity(WINGMAN)!;
  return { sim, eng, wm, calls, fly, me, effect };
}

function addMig(s: ReturnType<typeof setup>, rangeM: number) {
  const w = s.wm.state.pos;
  const mig = s.eng.addTarget(
    targetDataFromAircraft(aircraftById('mig-29'), 480),
    { px: w.x + rangeM, py: w.y, headingRad: -Math.PI / 2, legM: 60_000, turnRadiusM: 6_000, z: 2_500, right: true }, 0, 'red',
  );
  mig.entity.pos = { x: w.x + rangeM, y: w.y, z: 2_500 };
  mig.entity.vel = { x: -250, y: 0, z: 0 };
  mig.fighterAi!.pos = { ...mig.entity.pos };
  mig.fighterAi!.vel = { ...mig.entity.vel };
  return mig;
}

describe('Wingman radar return', () => {
  it('carries the return of what hangs outside him, and loses most of it when he jettisons', () => {
    const s = setup('sead-alarm');
    s.fly(1);
    const loaded = s.me().storesRcsM2;
    expect(loaded).toBeCloseTo(s.effect.rcsM2, 6);
    addMig(s, 12_000);
    s.fly(5);
    expect(s.wm.state.agmLeft).toBe(0);
    expect(s.me().storesRcsM2).toBeLessThan(loaded);
    expect(s.me().storesRcsM2).toBeGreaterThan(0); // Sidewinders, pods and the empty pylons stay
  });
});

describe('Wingman jamming pod', () => {
  it('stays quiet until a radar is on him', () => {
    const s = setup('sead-alarm');
    s.fly(5);
    expect(s.me().ecmDb ?? 0).toBe(0);
    expect(s.calls.some((c) => c.includes('Sky Shadow'))).toBe(false);
  });

  it('switches on when a SAM radar tracks him, says so once, and stays on', () => {
    const s = setup('sead-alarm');
    const type = groundContent().types.find((g) => g.id === 'sa-8-telar')!;
    s.eng.strike.addGround([{ uid: 'sa8', type, pos: { x: 8_000, y: 1_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    s.eng.samDefense.enabled = true;
    s.eng.samDefense.enableDefects = false;
    s.fly(40);
    expect(s.me().ecmDb).toBe(9);
    expect(s.calls.filter((c) => c.includes('Sky Shadow'))).toEqual(['Sky Shadow on — jamming.']);
  });

  it('does nothing for a load without the pod', () => {
    const s = setup('sidewinders');
    const type = groundContent().types.find((g) => g.id === 'sa-8-telar')!;
    s.eng.strike.addGround([{ uid: 'sa8', type, pos: { x: 8_000, y: 1_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    s.eng.samDefense.enabled = true;
    s.eng.samDefense.enableDefects = false;
    s.fly(40);
    expect(s.me().ecmDb ?? 0).toBe(0);
  });
});

describe('Wingman and the weapon depot', () => {
  it('has used nothing while everything is still on him, and never counts pods', () => {
    const s = setup('sead-alarm');
    s.fly(2);
    expect(s.wm.expendedStores()).toEqual({});
  });

  it('counts what he jettisons', () => {
    const s = setup('sead-alarm');
    addMig(s, 12_000);
    s.fly(5);
    expect(s.wm.expendedStores()).toEqual({ alarm: 4 });
  });

  it('counts the whole load if he is lost', () => {
    const s = setup('sead-alarm');
    s.fly(2);
    s.eng.crashPiloted(WINGMAN, 'test');
    s.fly(30);
    expect(s.wm.state.alive).toBe(false);
    expect(s.wm.expendedStores()).toEqual({ alarm: 4, 'aim-9l': 2 });
  });

  it('is added to the player’s own in the sortie report', () => {
    const { effect } = loadoutEffect(aircraftById('tsr2'), 'sead-alarm', weapons);
    const input: CollectSortieReportInput = {
      mission: { id: 'm', kind: 'SEAD' },
      simState: { crashed: null, pos: { x: 0, y: 0, z: 0 }, data: { weightOnWheels: false } as CollectSortieReportInput['simState']['data'] },
      endReason: 'menu' as CollectSortieReportInput['endReason'],
      capturedAtAirfield: null, evacuationCompleted: false, reconConfirmed: false, airKillsCount: 0,
      groundTargets: [], airTargets: [], friendlyLandingFields: [],
      initialStores: effect.stores,
      remainingStores: effect.stores.filter((c, i) => !(c.weapon.id === 'alarm' && i === effect.stores.findIndex((x) => x.weapon.id === 'alarm'))),
      wingmanAlive: true,
      wingmanExpended: { alarm: 4, 'aim-9l': 1 },
    };
    expect(collectCampaignSortieReport(input).expendedWeapons).toMatchObject({ alarm: 5, 'aim-9l': 1 });
  });
});
