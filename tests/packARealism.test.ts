import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { createInitialSovietAirInventory, ensureCampaignAccounting, newCampaign } from '../src/campaign/state';
import { FogOfWarTracker, type FogContactInput } from '../src/mission/fogOfWar';
import { AwacsController, type AwacsStepInput } from '../src/sim/avionics/awacs';
import { AirborneRadar, playerRadarProfileFor } from '../src/sim/avionics/radar';
import { RwrSystem } from '../src/sim/avionics/rwr';
import { Rng } from '../src/sim/battle/rng';
import { buildCampaignAirTraffic } from '../src/sim/combat/aiTraffic';
import {
  MIG29_FIGHTER_SPEC,
  YAK38_FIGHTER_SPEC,
  createFighterAi,
  evaluateFighterRwrWarning,
  stepFighterAi,
} from '../src/sim/combat/fighterAi';
import { NavalGunSystem } from '../src/sim/combat/navalGuns';
import { SamDefenseDirector } from '../src/sim/combat/samSite';
import { StrikePackageDirector } from '../src/sim/combat/strikePackage';
import { attitudeFromEuler, type BattleEnvironment, type GroundTarget, type SensedObject, type Vec3 } from '../src/sim';

const DAY_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: -0.5, z: 0.7 },
};

function makeGround(id: string, uid: string, x = 0, y = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  expect(type, `Missing ground type ${id}`).toBeDefined();
  return { uid, type, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
}

function makeAirObj(id: string, aircraftId: string, pos: Vec3, vel: Vec3): SensedObject {
  const spec = aircraftById(aircraftId);
  const hdg = Math.atan2(vel.x, vel.y);
  return {
    id,
    pos: { ...pos },
    vel: { ...vel },
    q: attitudeFromEuler(hdg, 0, 0),
    mach: Math.hypot(vel.x, vel.y, vel.z) / 340,
    engine: { power: 0.8, reheat: 0 },
    gearDown: 0,
    bayOpen: 0,
    signatures: spec.signatures ?? null,
    storesRcsM2: 0,
    ecmDb: 0,
    seed: 19,
  };
}

describe('Pack A — End-to-End Sensor, Radar, AWACS, Fog-of-War & Berioza EMCON Realism', () => {
  it('1. omits passive-IR SA-13 from RwrSystem & SEAD ALARM kills, uses truthful Gun Dish locks & adds A-50/Tu-22M3 RWR emitters', () => {
    const sa13 = makeGround('sa-13-telar', 'sa13-1', 0, 6_000);
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 1_900);
    const rwr = new RwrSystem();
    const host = { pos: { x: 0, y: 0, z: 2_500 }, q: attitudeFromEuler(0, 0, 0) };

    // SA-13 emits zero RF on RWR; Shilka with empty activeGunLocks stays at 'search' even at 1.9 km
    rwr.step(0.5, host, [], [sa13, shilka], [], DAY_ENV, true, undefined, false, {
      locking: new Set(),
      launching: new Set(),
      suppressed: new Set(),
      disabled: new Set(),
      managed: new Set(),
      activeGunLocks: new Set(),
    });
    expect(rwr.threats.some((th) => th.id === 'sa13-1')).toBe(false);
    const shilkaSearch = rwr.threats.find((th) => th.id === 'shilka-1');
    expect(shilkaSearch?.level).toBe('search');

    // Step NavalGunSystem until ZSU-23-4 Gun Dish acquires player -> activeRadarLockUids reports 'shilka-1' -> RWR escalates to 'lock'
    const guns = new NavalGunSystem();
    const playerTarget = {
      ...makeAirObj('me', 'tsr2', { x: 0, y: 0, z: 900 }, { x: 0, y: 240, z: 0 }),
      alive: true,
      nz: 1,
    };
    for (let i = 0; i < 14; i++) {
      guns.step(0.5, [shilka], playerTarget, [], true, null, () => 0, [], { sunDir: DAY_ENV.sunDir });
    }
    const lockUids = guns.activeRadarLockUids('me');
    expect(lockUids.has('shilka-1')).toBe(true);
    rwr.step(0.5, { pos: { x: 0, y: 0, z: 900 }, q: attitudeFromEuler(0, 0, 0) }, [], [shilka], [], DAY_ENV, true, undefined, false, {
      locking: new Set(),
      launching: new Set(),
      suppressed: new Set(),
      disabled: new Set(),
      managed: new Set(),
      activeGunLocks: lockUids,
    });
    expect(rwr.threats.find((th) => th.id === 'shilka-1')?.level).toBe('lock');

    // Airborne A-50 Mainstay & Tu-22M3 Backfire search radars appear on RWR when simulated with airborne symbols
    rwr.step(0.5, host, [], [], [
      { id: 'a50-1', name: 'A-50 Mainstay', pos: { x: 0, y: 120_000, z: 9_400 }, symbol: 'A50', locking: false, launching: false, maxRangeM: 280_000 },
      { id: 'b22-1', name: 'Tu-22M3 Backfire', pos: { x: 0, y: 60_000, z: 7_400 }, symbol: '22', locking: false, launching: false, maxRangeM: 120_000 },
    ], DAY_ENV, true);
    expect(rwr.threats.some((th) => th.symbol === 'A50')).toBe(true);
    expect(rwr.threats.some((th) => th.symbol === '22')).toBe(true);

    // StrikePackageDirector SEAD MAGNUM excludes passive-IR SA-13 from ARM hard-kill target selection
    const sa13Only = makeGround('sa-13-telar', 'sa13-only', 50_000, 50_000);
    const samDir = new SamDefenseDirector();
    samDir.enabled = true;
    const pkg = new StrikePackageDirector({
      packageNumber: 1,
      packName: 'SEAD Test',
      strikeTotS: 100,
      targetName: 'Soviet Armor',
      targetPos: { x: 50_000, y: 50_000 },
      hostilitiesOpen: true,
      startAtIp: true,
      seadFlight: {
        callsign: 'BANSHEE 1',
        aircraftId: 'tsr2',
        aircraftLabel: 'TSR-2 GR.2',
        totOffsetS: -60,
        totS: 40,
      },
    });
    const res = pkg.step(30, { x: 0, y: 0, z: 500 }, 280, { samDefense: samDir, strike: { ground: [sa13Only] } as unknown as never }, new Rng(3));
    expect(res.seadImpacts).toHaveLength(0);
    expect(sa13Only.destroyed).toBe(false);
  });

  it('2. adds A-50 Mainstay to Soviet air OOB (with legacy save backfill) and spawns it in Phase 2+ traffic', () => {
    const inv = createInitialSovietAirInventory();
    expect(inv['a-50']).toBeDefined();
    expect(inv['a-50'].available).toBe(2);

    const legacyState = newCampaign();
    delete (legacyState.sovietAir as Partial<typeof legacyState.sovietAir>)['a-50'];
    const repaired = ensureCampaignAccounting(legacyState);
    expect(repaired.sovietAir['a-50']?.available).toBe(2);

    const p2Flights = buildCampaignAirTraffic({
      phase: 2,
      hostilitiesOpen: true,
      objectivePos: { x: 400_000, y: 120_000 },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 500_000, y: 140_000 },
      sovietAirheadPos: { x: 420_000, y: 130_000 },
      sovietAir: { 'a-50': 1, 'tu-22m3': 2, 'tu-16k': 1 },
      aircraftLookup: (id) => aircraftById(id),
    });
    expect(p2Flights.some((f) => f.data.id === 'a-50')).toBe(true);

    const p2Depleted = buildCampaignAirTraffic({
      phase: 2,
      hostilitiesOpen: true,
      objectivePos: { x: 400_000, y: 120_000 },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 500_000, y: 140_000 },
      sovietAirheadPos: { x: 420_000, y: 130_000 },
      sovietAir: { 'a-50': 0, 'tu-22m3': 2, 'tu-16k': 1 },
      aircraftLookup: (id) => aircraftById(id),
    });
    expect(p2Depleted.some((f) => f.data.id === 'a-50')).toBe(false);
  });

  it('3. applies per-aircraft player AirborneRadar profiles (Blue Vixen vs AWG-10 vs AI.23B Airpass) & Tu-16K EW jamming', () => {
    expect(playerRadarProfileFor('tsr2').name).toBe('Blue Vixen');
    expect(playerRadarProfileFor('f-4j').name).toBe('AN/AWG-10');
    expect(playerRadarProfileFor('lightning-f6').name).toBe('AI.23B Airpass');

    const vixen = new AirborneRadar('tsr2');
    const airpass = new AirborneRadar('lightning-f6');
    expect(vixen.mode).toBe('TWS');
    expect(airpass.mode).toBe('RWS');
    airpass.setMode('SEA');
    expect(airpass.mode).toBe('RWS'); // Lightning F.6 has no SEA/GMTI mode
    airpass.setMode('TWS');
    expect(airpass.mode).toBe('RWS'); // maps unsupported TWS -> RWS
    airpass.cycleRange(1);
    expect(airpass.rangeNm).toBe(10); // maxRangeIndex 2 (40 NM) wraps back to 10 NM rather than 80/160 NM

    // High-looking Blue Vixen spots low-level MiG-29 in look-down clutter at 24 km where AI.23B Airpass fails
    const host = { pos: { x: 0, y: 0, z: 4_500 }, vel: { x: 260, y: 0, z: 0 }, q: attitudeFromEuler(Math.PI / 2, 0, 0) };
    const lowMig = makeAirObj('mig-1', 'mig-29', { x: 24_000, y: 0, z: 250 }, { x: -240, y: 0, z: 0 });
    vixen.rangeIndex = 2; // 40 NM
    airpass.rangeIndex = 2; // 40 NM
    vixen.step(0.5, host, [{ id: 'mig-1', name: 'MiG-29', obj: lowMig }], [], DAY_ENV, true);
    airpass.step(0.5, host, [{ id: 'mig-1', name: 'MiG-29', obj: lowMig }], [], DAY_ENV, true);
    expect(vixen.contacts.some((c) => c.id === 'mig-1')).toBe(true);
    expect(airpass.contacts.some((c) => c.id === 'mig-1')).toBe(false);

    // Tu-16K barrage EW attenuates Blue Vixen SNR along its ±18° azimuth strobe
    const clearVixen = new AirborneRadar('tsr2');
    const jammedVixen = new AirborneRadar('tsr2');
    clearVixen.rangeIndex = 4;
    jammedVixen.rangeIndex = 4;
    const midBackfire = makeAirObj('b22', 'tu-22m3', { x: 115_000, y: 0, z: 5_000 }, { x: -260, y: 0, z: 0 });
    clearVixen.step(0.5, host, [{ id: 'b22', name: 'Backfire', obj: midBackfire }], [], DAY_ENV, true, []);
    jammedVixen.step(0.5, host, [{ id: 'b22', name: 'Backfire', obj: midBackfire }], [], DAY_ENV, true, [
      { id: 'badger', pos: { x: 95_000, y: 4_000, z: 6_800 }, powerDb: 7 },
    ]);
    expect(clearVixen.contacts.length).toBe(1);
    expect(jammedVixen.contacts.length).toBe(0);
  });

  it('4. aligns AwacsController (activeGciSites, RCS & EW jamming) & authoritative FogOfWarTracker without X-ray leaks', () => {
    const ctrl = new AwacsController();
    const highBear = {
      id: 'bear-east',
      name: 'Tu-95',
      aircraftId: 'tu-95',
      team: 'red' as const,
      pos: { x: 430_000, y: 50_000, z: 7_500 },
      vel: { x: -180, y: 0, z: 0 },
      alive: true,
      rcsM2: 30,
    };
    const baseAwacs: AwacsStepInput = {
      timeS: 10,
      dt: 0.5,
      playerCallsign: 'Vulcan 1',
      playerPos: { x: 0, y: 0, z: 5_000 },
      playerVel: { x: 240, y: 0, z: 0 },
      playerWeightOnWheels: false,
      designatedAirId: null,
      radarLockedId: null,
      contacts: [highBear],
      los: null,
      hostilitiesOpen: true,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0 },
      weatherLabel: 'Clear',
      activeGciSites: [{ id: 'H-3', name: 'Stokksnes', pos: { x: 368_000, y: 42_000, z: 120 }, maxRangeM: 389_000 }],
    };
    ctrl.step(baseAwacs);
    expect(ctrl.trackedContacts().some((c) => c.id === 'bear-east')).toBe(true);

    // If Stokksnes H-3 is destroyed and only distant H-1 remains -> LOKI loses the eastern contact on the next sweep!
    ctrl.step({
      ...baseAwacs,
      timeS: 21,
      dt: 11,
      activeGciSites: [{ id: 'H-1', name: 'Rockville', pos: { x: -6_000, y: 7_500, z: 95 }, maxRangeM: 389_000 }],
    });
    expect(ctrl.trackedContacts().some((c) => c.id === 'bear-east')).toBe(false);

    // Authoritative FogOfWarTracker blocks geometric radar-cone cheats, mountain-occluded visual, and raw AWACS X-ray circles
    const fog = new FogOfWarTracker();
    const unseenShip: FogContactInput = { id: 'ship-1', kind: 'ship', name: 'Slava', x: 30_000, y: 0, z: 25, team: 'red', samRangeM: 68_000 };
    const unseenPlane: FogContactInput = { id: 'air-1', kind: 'air', name: 'MiG-29', x: 180_000, y: 50_000, z: 2_500, team: 'red' };
    const iadsAir: FogContactInput = { id: 'air-2', kind: 'air', name: 'Tu-95', x: 200_000, y: 80_000, z: 7_500, team: 'red' };
    const snap = fog.update({
      simTimeS: 20,
      playerX: 0,
      playerY: 0,
      playerZ: 150,
      playerHeadingRad: Math.PI / 2, // Ship lies straight inside geometric radar cone, yet radarContactIds is empty!
      playerRadarRangeM: 120_000,
      playerRadarMode: 'SEA',
      radarContactIds: new Set(),
      rwrThreatIds: new Set(),
      friendlyAircraft: [{ id: 'e3', name: 'MAGIC 01 E-3A', x: 150_000, y: 50_000, isAwacs: true }],
      friendlyAirfields: [],
      activeGciIds: new Set(),
      contacts: [unseenShip, unseenPlane, iadsAir],
      authoritativeSensors: true,
      iadsAirIds: new Set(['air-2']),
      playerVisualRadiusM: 12_000,
      envLos: { heightAt: () => 0 },
    });
    expect(snap.visibleContacts.some((c) => c.id === 'ship-1')).toBe(false);
    expect(snap.visibleContacts.some((c) => c.id === 'air-1')).toBe(false);
    expect(snap.visibleContacts.some((c) => c.id === 'air-2' && c.source === 'gci')).toBe(true);
  });

  it('5. models SPO-15 Berioza counter-detection breaking Lazur EMCON when player radar radiates vs staying dark in EMCON', () => {
    const emitterPos: Vec3 = { x: 0, y: 0, z: 5_000 };
    const emitterFwd: Vec3 = { x: 0, y: 1, z: 0 };
    const migPos: Vec3 = { x: 0, y: 65_000, z: 5_000 };

    // Inside ±62° cone & radiating -> MiG-29 SPO-15 alerts; Yak-38M (no RWR) stays oblivious; player radar OFF stays dark!
    expect(evaluateFighterRwrWarning('mig-29', migPos, emitterPos, emitterFwd, true, false, null).detected).toBe(true);
    expect(evaluateFighterRwrWarning('mig-29', migPos, emitterPos, emitterFwd, false, false, null).detected).toBe(false);
    expect(evaluateFighterRwrWarning('yak-38', migPos, emitterPos, emitterFwd, true, false, null).detected).toBe(false);
    expect(YAK38_FIGHTER_SPEC.radar).toBeNull();

    // stepFighterAi breaks Lazur EMCON on MiG-29 when vectored at 65 km (> emconSnapRangeM) under player Blue Vixen illumination
    const baseInp = {
      dt: 0.25,
      hostilitiesOpen: true,
      playerPos: emitterPos,
      playerVel: { x: 0, y: 260, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      hasHostileTarget: true,
      playerRcsM2: 4.0,
      carrierPos: null,
      gciVector: {
        targetId: 'me',
        targetName: 'TSR-2',
        isPlayer: true,
        targetPos: emitterPos,
        targetVel: { x: 0, y: 260, z: 0 },
        interceptPos: { x: 0, y: 20_000, z: 5_000 },
        geometry: 'barrier-lead' as const,
        detectedByName: 'P-37 Bar Lock',
        radarName: 'P-37',
        fresh: true,
        intruderDistFromAnchorM: 60_000,
      },
      missileThreatClosing: false,
      playerFwd: emitterFwd,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    };

    const migEmcon = createFighterAi(migPos, Math.PI, 260, { x: 0, y: 80_000, z: 5_000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    stepFighterAi(migEmcon, { ...baseInp, playerRadarEmitting: false, playerRadarLockingMe: false });
    expect(migEmcon.radarEmitting).toBe(false);

    const migAlerted = createFighterAi(migPos, Math.PI, 260, { x: 0, y: 80_000, z: 5_000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    stepFighterAi(migAlerted, { ...baseInp, playerRadarEmitting: true, playerRadarLockingMe: true });
    expect(migAlerted.radarEmitting).toBe(true);
    expect((migAlerted.rwrAlertS ?? 0) > 0).toBe(true);
  });
});
