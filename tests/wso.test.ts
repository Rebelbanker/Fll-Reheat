import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  AirborneRadar,
  Engagement,
  RwrSystem,
  SIM_DT,
  Simulation,
  TerrainFollower,
  WsoDirector,
  attitudeFromEuler,
  bomberStatus,
  flatRunwayWorld,
  loadoutEffect,
  neutralInput,
  resolveLoadout,
  storesEffect,
  wsoProfileFor,
  type GroundTarget,
  type SensedObject,
  type SensorEnvironment,
} from '../src/sim';
import { runway } from './helpers';

const weapons = weaponLibrary();
const tsr2 = aircraftById('tsr2');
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
  it('assigns authentic RAF WSO profile to TSR-2 GR.2 and a USN/USMC RIO profile to the F-4J', () => {
    const gr2 = wsoProfileFor('tsr2');
    const phantom = wsoProfileFor('f-4j');

    expect(gr2.callsign).toBe('WSO');
    expect(gr2.radarName).toBe('Blue Vixen');
    expect(gr2.ecmName).toBe('Sky Shadow');
    expect(gr2.hasBombBay).toBe(true);

    expect(phantom.callsign).toBe('RIO');
    expect(phantom.radarName).toBe('AN/AWG-10');
    expect(phantom.ecmName).toBe('ALQ-101');
    expect(phantom.hasBombBay).toBe(false);
    expect(phantom.primaryRole).toBe('intercept');
  });

  it('resolves TSR-2 precision laser loadout and F-4J Wild Weasel ALQ-101 ECM loadout cleanly', () => {
    const tsrLgb = tsr2.loadouts!.find((l) => l.id === 'strike-lgb');
    expect(tsrLgb).toBeDefined();
    const tsrStores = resolveLoadout(tsrLgb!, tsr2.stations!, weapons);
    expect(tsrStores.some((s) => s.weapon.id === 'paveway-ii-1000')).toBe(true);
    expect(tsrStores.some((s) => s.weapon.id === 'tiald')).toBe(true);
    expect(tsrStores.some((s) => s.weapon.id === 'sky-shadow')).toBe(true);

    const f4Sead = f4j.loadouts!.find((l) => l.id === 'sead-wild-weasel');
    expect(f4Sead).toBeDefined();
    const f4Stores = resolveLoadout(f4Sead!, f4j.stations!, weapons);
    expect(f4Stores.some((s) => s.weapon.id === 'sky-shadow' && s.station.id === 'centerline')).toBe(true);
  });
});

describe('proactive WSO / RIO realistic backseat duties', () => {
  it('auto-activates ECM on SAM lock/launch, calls break direction, and dispenses chaff against close incoming SAMs', () => {
    const wso = new WsoDirector('tsr2');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    const stores = loadoutEffect(tsr2, 'sead-alarm', weapons).effect.stores;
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
    expect(calls.some((c) => c.text.includes('Sky Shadow ECM on'))).toBe(true);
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
    expect(msgs1.some((m) => m.startsWith('RIO: Bandit') && m.includes(',000 ft'))).toBe(true);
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

  it('Sea Eagle automatically locks hostile warships on SEA radar (ignoring land/friendly units), exposes HUD lock, tracks moving ships, and re-acquires if its target sinks', () => {
    const loadout = tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!;
    const carried = resolveLoadout(loadout, tsr2.stations!, weapons);
    const effect = storesEffect(carried);
    const world = flatRunwayWorld(runway, 0);
    const sim = new Simulation(tsr2, world, {
      pos: { x: 0, y: 0, z: 1200 },
      heading: (30 * Math.PI) / 180,
      speed: 255,
      throttle: 0.72,
      gearDown: false,
      flapSetting: 0,
      stores: effect,
    });
    const eng = new Engagement({
      env: flatEnv,
      stores: carried,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
    });
    const decoyTruck = makeTarget('truck-1', 'truck', 0, 4000, 5);
    const friendlyUnit = makeTarget('nato-1', 'ihawk-launcher', 500, 5000, 5);
    const kashin: GroundTarget = { ...makeTarget('ship-kashin-1', 'ship-kashin', 0, 32_000, 0), headingRad: Math.PI / 2 };
    const escort: GroundTarget = { ...makeTarget('ship-krivak-1', 'ship-krivak', 1800, 33_200, 0), headingRad: Math.PI / 2 };
    eng.strike.addGround([decoyTruck, friendlyUnit, kashin, escort]);
    eng.samDefense.enabled = false;
    eng.strike.masterArm = true;

    for (let i = 0; i < 100; i++) {
      sim.step({ ...neutralInput(), throttle: 0.72, gearDown: false });
      eng.syncPlayer(sim.state, effect.rcsM2);
      eng.step(SIM_DT);
    }

    // Blue Vixen auto-switched to SEA mode at >= 80 NM range, ignoring land/NATO targets and locking onto Soviet Kashin
    expect(eng.radar.mode).toBe('SEA');
    expect(eng.radar.rangeNm).toBeGreaterThanOrEqual(80);
    expect(eng.radar.contacts.every((c) => c.kind === 'ship')).toBe(true);
    expect(eng.wso.status.weaponLock.locked).toBe(true);
    expect(eng.wso.status.weaponLock.targetUid).toBe('ship-kashin-1');

    // HUD/cockpit BomberStatus exposes the Sea Eagle lock & live ship coordinates
    const status = bomberStatus(new TerrainFollower(), eng);
    expect(status.agMissile).not.toBeNull();
    expect(status.agMissile!.id).toBe('sea-eagle');
    expect(status.agMissile!.locked).toBe(true);
    expect(status.agMissile!.targetUid).toBe('ship-kashin-1');

    // Fire a salvo of two Sea Eagles 4 seconds apart against the moving Kashin destroyer (~20 kt)
    const r1 = eng.fireCurrent();
    expect(r1.ok).toBe(true);
    expect(eng.missiles[0]!.seeker.state.mode).toBe('tracking');

    for (let i = 0; i < 400; i++) {
      eng.step(SIM_DT);
    }
    const r2 = eng.fireCurrent();
    expect(r2.ok).toBe(true);
    expect(eng.missiles).toHaveLength(2);

    // Step until both Sea Eagles finish: #1 sinks the moving Kashin destroyer, #2's active seeker re-acquires and sinks the escort Krivak!
    for (let i = 0; i < 200 / SIM_DT && eng.missiles.length > 0; i++) {
      eng.step(SIM_DT);
    }
    expect(kashin.destroyed).toBe(true);
    expect(escort.destroyed).toBe(true);
  });

  it('fires TSR-2 Sea Eagles in balanced order (port inner, starboard inner, port outer, starboard outer, then 2 internal bay) with automatic bomb bay open/close', () => {
    const loadout = tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!;
    const carried = resolveLoadout(loadout, tsr2.stations!, weapons);
    const effect = storesEffect(carried);
    const world = flatRunwayWorld(runway, 0);
    const sim = new Simulation(tsr2, world, {
      pos: { x: 0, y: 0, z: 1500 },
      heading: 0,
      speed: 255,
      throttle: 0.72,
      gearDown: false,
      flapSetting: 0,
      stores: effect,
    });
    const eng = new Engagement({
      env: flatEnv,
      stores: carried,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
    });
    const kiev: GroundTarget = { ...makeTarget('ship-kiev-1', 'ship-kiev', 0, 45_000, 0), headingRad: Math.PI / 2 };
    eng.strike.addGround([kiev]);
    eng.samDefense.enabled = false;
    eng.strike.masterArm = true;

    for (let i = 0; i < 60; i++) {
      sim.step({ ...neutralInput(), throttle: 0.72, gearDown: false });
      eng.syncPlayer(sim.state, effect.rcsM2);
      eng.step(SIM_DT);
    }

    expect(eng.agMissilesOnBoard().find((m) => m.id === 'sea-eagle')?.count).toBe(6);
    expect(eng.agMissilesOnBoard().find((m) => m.id === 'sea-eagle')?.inBay).toBe(2);

    const launchStations: string[] = [];
    const drainLaunches = () => {
      for (const e of eng.events.splice(0)) {
        if (e.kind === 'launch') launchStations.push(e.stationId);
      }
    };

    // 1-4: Wing pylons fire immediately with bay doors shut in strict balanced order
    for (let k = 0; k < 4; k++) {
      const r = eng.fireCurrent();
      expect(r.ok).toBe(true);
      drainLaunches();
      expect(eng.strike.bayDoor).toBe(0);
      expect(eng.strike.bayCommand).toBe('closed');
    }
    expect(launchStations).toEqual(['pylon-li', 'pylon-ri', 'pylon-lo', 'pylon-ro']);

    // 5-6: Internal bay Sea Eagles automatically open the bomb bay doors, fire bay-3 then bay-4, and close the doors automatically!
    const r5 = eng.fireCurrent();
    expect(r5.ok).toBe(true);
    expect(r5.message).toMatch(/bay doors opening/i);
    expect(eng.strike.bayCommand).toBe('open');

    const r6 = eng.fireCurrent();
    expect(r6.ok).toBe(true);
    expect(eng.pendingAgCount).toBe(2);

    // Step 2.6 s: bay doors finish opening (~1.6 s), both bay-3 and bay-4 launch cleanly
    for (let i = 0; i < Math.round(2.6 / SIM_DT); i++) {
      eng.step(SIM_DT);
      drainLaunches();
    }
    expect(eng.strike.bayDoor).toBeGreaterThanOrEqual(0.95);
    expect(launchStations).toEqual(['pylon-li', 'pylon-ri', 'pylon-lo', 'pylon-ro', 'bay-3', 'bay-4']);
    expect(eng.agMissilesOnBoard().find((m) => m.id === 'sea-eagle')).toBeUndefined();

    // Step 4.0 s: bomb bay doors automatically command closed and finish retracting to 0
    for (let i = 0; i < Math.round(4.0 / SIM_DT); i++) {
      eng.step(SIM_DT);
    }
    expect(eng.strike.bayCommand).toBe('closed');
    expect(eng.strike.bayDoor).toBe(0);
  });
});
