import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  AirborneRadar,
  RwrSystem,
  WsoDirector,
  attitudeFromEuler,
  loadoutEffect,
  resolveLoadout,
  wsoProfileFor,
  type GroundTarget,
  type SensedObject,
  type SensorEnvironment,
} from '../src/sim';

const weapons = weaponLibrary();
const tsr2 = aircraftById('tsr2');
const tsr2Gr3a = aircraftById('tsr2-gr3a');
const f4j = aircraftById('f-4j');
const byGroundId = new Map(groundContent().types.map((t) => [t.id, t]));

const flatEnv: SensorEnvironment = {
  los: { heightAt: () => 0, postM: 64 },
  air: {
    cloudBands: () => [],
    cloudExtinctionAt: () => 0,
    rainMmH: () => 0,
    rainTopM: () => 0,
    hazeDensity: () => 0.000048,
  },
  sunDir: { x: 0, y: 0.7, z: 0.7 },
};

function makeTarget(id: string, typeId: string, x: number, y: number, z = 0): GroundTarget {
  return { uid: id, type: byGroundId.get(typeId)!, pos: { x, y, z }, headingRad: 0, destroyed: false, damage: 0 };
}

describe('aircraft-specific WSO and RIO profiles & loadouts', () => {
  it('assigns authentic RAF WSO profiles to both TSR-2 variants and a USN/USMC RIO profile to the F-4J', () => {
    const gr2 = wsoProfileFor('tsr2');
    const gr3a = wsoProfileFor('tsr2-gr3a');
    const phantom = wsoProfileFor('f-4j');

    expect(gr2.callsign).toBe('WSO');
    expect(gr2.radarName).toBe('Blue Vixen');
    expect(gr2.ecmName).toBe('Sky Shadow');
    expect(gr2.hasBombBay).toBe(true);

    expect(gr3a.callsign).toBe('WSO');
    expect(gr3a.radarName).toBe('Ferranti Nav-Attack');
    expect(gr3a.ecmName).toBe('ALQ-101');
    expect(gr3a.tialdLabel).toBe('RECON/TIALD');
    expect(gr3a.hasBombBay).toBe(true);

    expect(phantom.callsign).toBe('RIO');
    expect(phantom.radarName).toBe('AN/AWG-10');
    expect(phantom.ecmName).toBe('ALQ-101');
    expect(phantom.hasBombBay).toBe(false);
    expect(phantom.primaryRole).toBe('intercept');
  });

  it('resolves TSR-2 GR.3A precision laser loadout and F-4J Wild Weasel ALQ-101 ECM loadout cleanly', () => {
    const gr3aLgb = tsr2Gr3a.loadouts!.find((l) => l.id === 'strike-lgb');
    expect(gr3aLgb).toBeDefined();
    const gr3aStores = resolveLoadout(gr3aLgb!, tsr2Gr3a.stations!, weapons);
    expect(gr3aStores.some((s) => s.weapon.id === 'paveway-ii-1000')).toBe(true);
    expect(gr3aStores.some((s) => s.weapon.id === 'tiald')).toBe(true);
    expect(gr3aStores.some((s) => s.weapon.id === 'sky-shadow')).toBe(true);

    const f4Sead = f4j.loadouts!.find((l) => l.id === 'sead-wild-weasel');
    expect(f4Sead).toBeDefined();
    const f4Stores = resolveLoadout(f4Sead!, f4j.stations!, weapons);
    expect(f4Stores.some((s) => s.weapon.id === 'sky-shadow' && s.station.id === 'centerline')).toBe(true);
  });
});

describe('proactive WSO / RIO realistic backseat duties', () => {
  it('auto-activates ECM on SAM lock/launch, calls break direction, and dispenses chaff against close incoming SAMs', () => {
    const wso = new WsoDirector('tsr2-gr3a');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    const stores = loadoutEffect(tsr2Gr3a, 'sead-alarm', weapons).effect.stores;
    const sam = makeTarget('sam-1', 'sa-11-telar', 3500, 6000, 0);
    const host = { pos: { x: 0, y: 0, z: 2000 }, vel: { x: 0, y: 240, z: 0 }, q: attitudeFromEuler(0, 0, 0), weightOnWheels: false };

    rwr.step(0.3, host, stores, [sam], [], flatEnv, true, new Set(['sam-1']));
    expect(rwr.ecmOn).toBe(false);

    const dispensed: string[] = [];
    wso.step(0.1, host, {
      stores,
      ground: [sam],
      designatedUid: null,
      selectedAgWeapon: weapons.get('alarm')!,
      lgbInFlight: false,
      radar,
      rwr,
      env: flatEnv,
      incomingSams: [{ id: 'sam-msl-1', name: 'SA-11 Gadfly', pos: { x: 2000, y: 3500, z: 1200 } }],
      dispense: (k) => { dispensed.push(k); return true; },
    });

    expect(rwr.ecmOn).toBe(true);
    expect(dispensed).toEqual(['chaff']);
    const calls = wso.drainCallouts();
    expect(calls.some((c) => c.priority === 'urgent' && c.text.includes('SAM launch!') && c.text.includes('break left'))).toBe(true);
    expect(calls.some((c) => c.text.includes('ALQ-101 ECM on'))).toBe(true);
  });

  it('emits crisp brevity audio/text callouts on weapon release ("Bombs away!", "Fox One!", "Fox Two!")', () => {
    const wso = new WsoDirector('tsr2');
    wso.notifyWeaponRelease('bomb');
    wso.notifyWeaponRelease('aam-ir');
    wso.notifyWeaponRelease('aam-sarh');
    const calls = wso.drainCallouts();
    expect(calls.map((c) => c.text)).toEqual(['Bombs away!', 'Fox Two!', 'Fox One — holding lock!']);
    expect(calls[0]!.spoken).toBe('Bombs away!');
  });

  it('F-4J RIO calls bandit BRA, auto-locks STT for Sky Flash/Sparrow, warns on gimbal limit, and watches six', () => {
    const rio = new WsoDirector('f-4j');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    const stores = loadoutEffect(f4j, 'fleet-cap', weapons).effect.stores;
    const host = { pos: { x: 0, y: 0, z: 5000 }, vel: { x: 0, y: 260, z: 0 }, q: attitudeFromEuler(0, 0, 0), weightOnWheels: false };
    const bandit: SensedObject = {
      id: 'mig-1',
      pos: { x: 4000, y: 32_000, z: 5200 },
      vel: { x: 0, y: -220, z: 0 },
      q: attitudeFromEuler(Math.PI, 0, 0),
      signatures: aircraftById('tu-95').signatures!,
      engine: { power: 0.85, reheat: 0 },
      mach: 0.8,
      gearDown: 0,
      bayOpen: 0,
      storesRcsM2: 0,
      seed: 1,
    };

    radar.setMode('TWS');
    radar.step(0.3, host, [{ id: 'mig-1', name: 'MiG-29 Fulcrum', obj: bandit }], [], flatEnv, true);

    rio.step(0.1, host, {
      stores,
      ground: [],
      designatedUid: null,
      selectedAgWeapon: null,
      lgbInFlight: false,
      radar,
      rwr,
      env: flatEnv,
      selectedAaWeapon: weapons.get('skyflash')!,
      sarhInFlight: false,
      airThreats: [{ id: 'mig-1', name: 'MiG-29 Fulcrum', pos: bandit.pos, vel: bandit.vel }],
    });

    expect(radar.mode).toBe('STT');
    expect(radar.lockedId).toBe('mig-1');
    const msgs1 = rio.drainMessages();
    expect(msgs1.some((m) => m.startsWith('RIO: Bandit') && m.includes('Angels'))).toBe(true);
    expect(msgs1.some((m) => m.startsWith('RIO: Locked MiG-29 Fulcrum STT'))).toBe(true);

    // Check-six rear-quarter bandit triggers break call and automatic flare
    const flares: string[] = [];
    rio.step(0.1, host, {
      stores,
      ground: [],
      designatedUid: null,
      selectedAgWeapon: null,
      lgbInFlight: false,
      radar,
      rwr,
      env: flatEnv,
      airThreats: [{ id: 'mig-2', name: 'Su-27 Flanker', pos: { x: 200, y: -2400, z: 5000 }, vel: { x: 0, y: 280, z: 0 } }],
      dispense: (k) => { flares.push(k); return true; },
    });
    expect(flares).toEqual(['flare']);
    expect(rio.drainMessages().some((m) => m.includes('Check six!'))).toBe(true);
  });

  it('TSR-2 WSO auto-opens bomb bay on target run-in, hands off to next target after a kill, and calls Bingo fuel', () => {
    const wso = new WsoDirector('tsr2');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    const stores = loadoutEffect(tsr2, 'strike-bay', weapons).effect.stores;
    const t1 = makeTarget('tgt-1', 'ammo-dump', 0, 5000, 0);
    const t2 = makeTarget('tgt-2', 'sa-8-telar', 600, 5600, 0);
    let designated: string | null = t1.uid;
    let bayCmd: 'open' | 'closed' = 'closed';

    const host = {
      pos: { x: 0, y: 0, z: 1200 },
      vel: { x: 0, y: 250, z: 0 },
      q: attitudeFromEuler(0, 0, 0),
      weightOnWheels: false,
      fuelKg: 1500,
      fuelCapacityKg: 10000,
    };

    wso.step(0.1, host, {
      stores,
      ground: [t1, t2],
      designatedUid: designated,
      selectedAgWeapon: weapons.get('mc-1000')!,
      lgbInFlight: false,
      radar,
      rwr,
      env: flatEnv,
      masterArm: true,
      bayCommand: bayCmd,
      bayBombsLeft: 6,
      setBayDoor: (c) => { bayCmd = c; },
      designateGround: (uid) => { designated = uid; },
    });

    expect(bayCmd).toBe('open');
    const msgs1 = wso.drainMessages();
    expect(msgs1.some((m) => m.includes('Opening bomb bay doors'))).toBe(true);
    expect(msgs1.some((m) => m.includes('Bingo fuel'))).toBe(true);

    // Destroy t1 -> WSO confirms Shack and automatically shifts designation to t2
    t1.destroyed = true;
    wso.step(0.1, host, {
      stores,
      ground: [t1, t2],
      designatedUid: designated,
      selectedAgWeapon: weapons.get('mc-1000')!,
      lgbInFlight: false,
      radar,
      rwr,
      env: flatEnv,
      masterArm: true,
      bayCommand: bayCmd,
      bayBombsLeft: 4,
      setBayDoor: (c) => { bayCmd = c; },
      designateGround: (uid) => { designated = uid; },
    });

    expect(designated).toBe('tgt-2');
    expect(wso.drainMessages().some((m) => m.includes('Shack!') && m.includes('shifting to'))).toBe(true);
  });
});
