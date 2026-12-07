import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { newCampaign } from '../src/campaign/state';
import { resolveCampaignTurn } from '../src/campaign/turnResolver';
import { FogOfWarTracker } from '../src/mission/fogOfWar';
import { canRadarDetectAir } from '../src/sim/avionics/awacs';
import { AirborneRadar } from '../src/sim/avionics/radar';
import { WsoDirector } from '../src/sim/avionics/wso';
import { Rng } from '../src/sim/battle/rng';
import { aircraftHasRwr } from '../src/sim/combat/aiCrewCm';
import { Engagement, flatWorld, startAirborne, targetDataFromAircraft } from '../src/sim';
import {
  F15C_FIGHTER_SPEC,
  LIGHTNING_F6_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  createFighterAi,
  evaluateFighterIrst,
  evaluateFighterRadar,
  evaluateFighterRwrWarning,
  evaluateFighterVisual,
  selectFighterTarget,
  stepFighterAi,
} from '../src/sim/combat/fighterAi';
import { NavalGunSystem } from '../src/sim/combat/navalGuns';
import { NAVAL_RADAR_SPECS, evaluateShipRadar } from '../src/sim/combat/navalRadar';
import { NatoIads } from '../src/sim/combat/natoIads';
import { SamDefenseDirector, SAM_CATALOG } from '../src/sim/combat/samSite';
import { newMissileFlight } from '../src/sim/combat/missileFlight';
import { SovietIads } from '../src/sim/combat/sovietIads';
import { RwrSystem } from '../src/sim/avionics/rwr';
import { attitudeFromEuler, type BattleEnvironment, type GroundTarget, type LosTerrain, type SensedObject, type Vec3 } from '../src/sim';

function makeGround(id: string, uid: string, x = 0, y = 0, z = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  expect(type, `Missing ground type ${id}`).toBeDefined();
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

function makeAirObj(id: string, aircraftId: string, pos: Vec3, vel: Vec3, reheat = 0, ecmDb = 0): SensedObject {
  const spec = aircraftById(aircraftId);
  const hdg = Math.atan2(vel.x, vel.y);
  return {
    id,
    pos: { ...pos },
    vel: { ...vel },
    q: attitudeFromEuler(hdg, 0, 0),
    mach: Math.hypot(vel.x, vel.y, vel.z) / 340,
    engine: { power: 0.85, reheat },
    gearDown: 0,
    bayOpen: 0,
    signatures: spec.signatures ?? null,
    storesRcsM2: 0,
    ecmDb,
    seed: 23,
  };
}

/** Narrow 300 m-wide east-west ridge at x in [-150, +150], y >= -500 (open valley south at y = -2000). */
function makeNarrowRidgeLos(peakM = 950, halfWidthM = 150): LosTerrain {
  return {
    postM: 64,
    heightAt(x: number, y: number): number {
      if (y < -500) return 0;
      const ax = Math.abs(x);
      if (ax > halfWidthM) return 0;
      return peakM * (1 - ax / halfWidthM);
    },
  };
}

describe('Terrain Masking, Mountain LOS & Pack Bugfix Regression Suite', () => {
  it('1. narrow 300 m ridge masks navalRadar (LOS & fallback), fighterAi sensors, AWACS, IADS, AAA & FogOfWar while clear valley sees cleanly', () => {
    const ridgeLos = makeNarrowRidgeLos(950, 150);
    const ridgeEnv: BattleEnvironment = { los: ridgeLos, air: null, sunDir: { x: 0.3, y: -0.4, z: 0.8 } };
    const clearEnv: BattleEnvironment = { los: makeNarrowRidgeLos(0, 150), air: null, sunDir: { x: 0.3, y: -0.4, z: 0.8 } };

    // A) Naval / P-37 Bar Lock EWR (with env.los AND without env.los groundAt fallback)
    const ewr = makeGround('ewr-bar-lock', 'ewr-1', -4_000, 1_000, 0);
    const target = makeAirObj('tsr-1', 'tsr2', { x: 4_000, y: 1_000, z: 320 }, { x: -270, y: 0, z: 0 });
    const barSpec = NAVAL_RADAR_SPECS['ewr-bar-lock']!;
    expect(evaluateShipRadar(ewr, target, ridgeEnv, (x, y) => ridgeLos.heightAt(x, y), barSpec)?.blockedBy).toBe('terrain');
    expect(evaluateShipRadar(ewr, target, { los: null, air: null, sunDir: ridgeEnv.sunDir }, (x, y) => ridgeLos.heightAt(x, y), barSpec)?.blockedBy).toBe('terrain');
    expect(evaluateShipRadar(ewr, target, clearEnv, () => 0, barSpec)?.detected).toBe(true);

    // B) Fighter AI radar, IRST, visual, and SPO-15 RWR
    const fPos: Vec3 = { x: -3_000, y: 1_000, z: 260 };
    const tPos: Vec3 = { x: 3_000, y: 1_000, z: 260 };
    const fFwd: Vec3 = { x: 1, y: 0, z: 0 };
    expect(evaluateFighterRadar(F15C_FIGHTER_SPEC.radar!, fPos, { x: 250, y: 0, z: 0 }, fFwd, tPos, { x: 0, y: 250, z: 0 }, {
      los: ridgeLos,
      groundAt: (x, y) => ridgeLos.heightAt(x, y),
    }).blockedBy).toBe('terrain');
    expect(evaluateFighterIrst(MIG29_FIGHTER_SPEC.irst!, fPos, fFwd, tPos, { x: 0, y: 250, z: 0 }, {
      targetInReheat: true,
      los: ridgeLos,
      groundAt: (x, y) => ridgeLos.heightAt(x, y),
    }).blockedBy).toBe('terrain');
    expect(evaluateFighterVisual(F15C_FIGHTER_SPEC, fPos, fFwd, tPos, {
      los: ridgeLos,
      groundAt: (x, y) => ridgeLos.heightAt(x, y),
    }).blockedBy).toBe('terrain');
    expect(evaluateFighterRwrWarning('mig-29', tPos, fPos, fFwd, true, true, ridgeLos).detected).toBe(false);
    expect(evaluateFighterRwrWarning('mig-29', tPos, fPos, fFwd, true, true, makeNarrowRidgeLos(0, 150)).detected).toBe(true);

    // C) AWACS / GCI & Soviet A-50 Mainstay
    expect(canRadarDetectAir(
      { x: -3_000, y: 1_000, z: 250 },
      { id: 't1', name: 'T1', aircraftId: 'tsr2', team: 'blue', alive: true, pos: tPos, vel: { x: 0, y: 270, z: 0 } },
      { isAwacs: true, maxRangeM: 300_000, los: ridgeLos },
    )).toBe(false);
    const sovIads = new SovietIads();
    const clearIads = new SovietIads();
    for (const s of [sovIads, clearIads]) {
      const envUse = s === sovIads ? ridgeEnv : clearEnv;
      s.stepAwacs(
        1.0,
        5.0,
        [{ id: 'a50', name: 'MAINSTAY 1', obj: makeAirObj('a50', 'a-50', { x: -4_000, y: 1_000, z: 260 }, { x: 0, y: 210, z: 0 }), alive: true }],
        [{ id: 'blue-1', name: 'VULCAN 1', isPlayer: true, obj: makeAirObj('blue-1', 'tsr2', { x: 4_000, y: 1_000, z: 240 }, { x: -270, y: 0, z: 0 }), alive: true }],
        envUse,
        (x, y) => envUse.los!.heightAt(x, y),
        true,
      );
    }
    expect(sovIads.vectorForFighter({ x: -3_000, y: 1_000, z: 2_000 }, { x: -3_000, y: 1_000, z: 2_000 }, { branch: 'pvo', aircraftId: 'mig-29', timeS: 8.0, maxAlertRadiusM: 300_000, maxLeashM: 250_000, fighterSpeedMs: 280 })).toBeNull();
    expect(clearIads.vectorForFighter({ x: -3_000, y: 1_000, z: 2_000 }, { x: -3_000, y: 1_000, z: 2_000 }, { branch: 'pvo', aircraftId: 'mig-29', timeS: 8.0, maxAlertRadiusM: 300_000, maxLeashM: 250_000, fighterSpeedMs: 280 })).not.toBeNull();

    // D) NavalGunSystem optical/radar AAA cannot lock behind the 300 m peak
    const guns = new NavalGunSystem();
    const shilka = makeGround('zsu-23-4', 'shilka-ridge', -900, 1_000, 0);
    const behind = { ...makeAirObj('me', 'tsr2', { x: 900, y: 1_000, z: 260 }, { x: 0, y: 250, z: 0 }), alive: true, nz: 1 };
    for (let i = 0; i < 10; i++) {
      guns.step(0.5, [shilka], behind, [], true, ridgeLos, (x, y) => ridgeLos.heightAt(x, y), [], { sunDir: ridgeEnv.sunDir });
    }
    expect(guns.activeRadarLockUids('me').size).toBe(0);

    // E) FogOfWarTracker authoritativeSensors blocks visual reveal across narrow 300 m peak
    const fow = new FogOfWarTracker();
    const snapBlocked = fow.update({
      simTimeS: 5,
      playerX: -2_000,
      playerY: 1_000,
      playerZ: 250,
      playerHeadingRad: Math.PI / 2,
      playerRadarRangeM: 0,
      playerRadarMode: 'OFF',
      radarContactIds: new Set(),
      rwrThreatIds: new Set(),
      friendlyAircraft: [],
      friendlyAirfields: [],
      contacts: [{ id: 't1', kind: 'ship', name: 'Target', x: 2_000, y: 1_000, z: 250, team: 'red' }],
      authoritativeSensors: true,
      playerVisualRadiusM: 12_000,
      envLos: ridgeLos,
    });
    expect(snapBlocked.liveHostileCount).toBe(0);
  });

  it('2. breaks SARH SAM missile seeker guidance on ridge mask and catches fast-projectile midpoint ridge impacts', () => {
    const ridgeLos = makeNarrowRidgeLos(1_100, 80); // 160 m sharp knife-edge wall at x = 0!
    const env: BattleEnvironment = { los: ridgeLos, air: null, sunDir: { x: 0.4, y: -0.4, z: 0.8 } };
    const site = makeGround('sa-11-telar', 'sa11-1', -4_000, 1_000, 200);
    const targetObj = makeAirObj('me', 'tsr2', { x: 2_500, y: 1_000, z: 180 }, { x: 0, y: 240, z: 0 });
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;

    // Seed an airborne SA-11 SARH missile right on the west side of the ridge heading East into the knife-edge peak
    sam.step(0.5, 1.0, targetObj, [site], [], { los: null, air: null, sunDir: env.sunDir }, () => 0, new Rng(1));
    // Inject a live SARH missile at x = -40, z = 450, vx = +1000 m/s: at dt = 0.1 s it goes to x = +60 (crosses x = 0 peak at 1100 m!)
    const sa11Spec = SAM_CATALOG['sa-11-telar']!;
    sam.missiles.push({
      id: 'sam-test',
      targetId: 'me',
      shooterUid: site.uid,
      spec: sa11Spec,
      st: { ...newMissileFlight(sa11Spec.flight, { x: -40, y: 1_000, z: 450 }, { x: 1000, y: 0, z: 0 }), t: 2.0 },
      prevPos: { x: -140, y: 1_000, z: 450 },
      guideU: { x: 1, y: 0, z: 0 },
      guideUTruth: { x: 1, y: 0, z: 0 },
      guideOmega: { x: 0, y: 0, z: 0 },
      guideNoise: { x: 0, y: 0, z: 0 },
      defectKind: 'none',
      defectTriggered: false,
      done: false,
      lostTrackS: 0,
    });

    const evs = sam.step(0.1, 2.1, targetObj, [site], [], env, (x, y) => ridgeLos.heightAt(x, y), new Rng(2));
    // Midpoint at x = 10 has terrain height ~962 m > z = 450 m, AND seeker LOST track across ridge -> immediate mountain impact!
    expect(sam.missiles.length).toBe(0);
    expect(evs.some((e) => e.kind === 'samMiss' && e.reason.includes('terrain'))).toBe(true);

    // Same midpoint tunneling check for NavalGunSystem fast 1,000 m/s shells at dt = 0.1 s
    const guns = new NavalGunSystem();
    guns.projectiles.push({
      id: 901,
      shipUid: 'test-gun',
      faction: 'soviet',
      weapon: 'ZSU-23-4',
      kind: 'dp-flak',
      pos: { x: -45, y: 1_000, z: 450 },
      vel: { x: 1000, y: 0, z: 0 },
      ageS: 0.1,
      maxLifeS: 4,
      caliberMm: 23,
      damagePoints: 10,
      flakRadiusM: 0,
    });
    guns.step(0.1, [], { ...targetObj, alive: true, nz: 1 }, [], true, ridgeLos, (x, y) => ridgeLos.heightAt(x, y));
    expect(guns.projectiles.length).toBe(0);
  });

  it('3. avoids sloped-hillside self-occlusion on radomes, SAMs & ground targets', () => {
    // Gentle 12% hill rising eastward around a hilltop radar at (0, 0)
    const hillLos: LosTerrain = {
      postM: 64,
      heightAt(x: number, _y: number): number {
        return Math.max(0, 300 - Math.abs(x) * 0.12);
      },
    };
    const radome = makeGround('nato-radome', 'h1', 0, 0, hillLos.heightAt(0, 0));
    const tu16 = makeAirObj('jam', 'tu-16k', { x: 15_000, y: 0, z: 2_500 }, { x: -220, y: 0, z: 0 });
    const tu22 = makeAirObj('red-1', 'tu-22m3', { x: 30_000, y: 0, z: 2_600 }, { x: -300, y: 0, z: 0 });
    const nato = new NatoIads();
    nato.step(1.0, 1.0, [radome], [{ id: 'red-1', name: 'BACKFIRE 1', isPlayer: false, obj: tu22, alive: true }], { los: hillLos, air: null, sunDir: { x: 0.3, y: -0.4, z: 0.8 } }, (x, y) => hillLos.heightAt(x, y), [], true, [{ id: 'jam', pos: tu16.pos, powerDb: 7 }]);
    // Even with Tu-16K jamming evaluated from mastHeightM on a hillside, 30 km giant Backfire still resolves cleanly once NADGE relay latency elapses!
    expect(nato.tracks(8.0).length).toBe(1);

    // WSO Maverick LOS to ground vehicle on hillside is clear
    const wso = new WsoDirector('tsr2');
    const bmp = makeGround('bmp-2', 'bmp-hill', 5_000, 0, hillLos.heightAt(5_000, 0));
    const radar = new AirborneRadar('tsr2');
    const rwr = new RwrSystem();
    const weapons = weaponLibrary();
    const host = {
      pos: { x: 0, y: 0, z: 1_500 },
      vel: { x: 250, y: 0, z: 0 },
      q: attitudeFromEuler(Math.PI / 2, 0, 0),
      sunElevDeg: 35,
    };
    const wsoSt = wso.step(0.3, host, {
      radar,
      rwr,
      stores: [],
      ground: [bmp],
      airThreats: [],
      env: { los: hillLos, air: null, sunDir: { x: 0.4, y: -0.4, z: 0.8 } },
      designatedUid: 'bmp-hill',
      selectedAgWeapon: weapons.get('agm-65d') ?? null,
      lgbInFlight: false,
    });
    expect(wsoSt.weaponLock.locked).toBe(true);
  });

  it('4. enables A-50 Mainstay GCI without EWRs, HVA retrograde, RCS/ECM scaling & campaign debrief bonus', () => {
    const tsr2 = aircraftById('tsr2');
    const mig29 = aircraftById('mig-29');
    const a50Spec = aircraftById('a-50');
    const weapons = weaponLibrary();
    const world = flatWorld();
    const sim = startAirborne(tsr2, world, { x: -45_000, y: 0, altitudeMslM: 6000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.4, y: -0.4, z: 0.8 } },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });
    // Zero ground EWRs or ships — ONLY A-50 Mainstay (< 72 km so retrograde triggers cleanly) + MiG-29!
    eng.addTarget(targetDataFromAircraft(a50Spec, 210, 'MAINSTAY 1'), { px: 15_000, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 4000, z: 9200, right: true }, 0, 'red');
    const mig = eng.addTarget(targetDataFromAircraft(mig29, 320, 'FULCRUM 1'), { px: 0, py: 0, headingRad: -Math.PI / 2, legM: 25_000, turnRadiusM: 3000, z: 5000, right: true }, 15_000, 'red');
    for (let i = 0; i < 65; i++) {
      eng.syncPlayer(sim.state, 0);
      eng.step(0.5);
    }
    expect(mig.fighterAi!.gciAlerted).toBe(true);
    expect(mig.fighterAi!.gciRadarName).toContain('Shmel-M');

    // A-50 Mainstay retrogrades East when Blue aircraft closes < 72 km
    const a50Obj = eng.targets.find((t) => t.data.id === 'a-50')!;
    expect(a50Obj.entity.vel.x).toBeGreaterThan(80);

    // SovietIads A-50 scales detection range by target RCS / Sky Shadow ECM
    const iads = new SovietIads();
    const aw = [{ id: 'a50', name: 'MAINSTAY 1', obj: makeAirObj('a50', 'a-50', { x: 0, y: 0, z: 9500 }, { x: 0, y: 210, z: 0 }), alive: true }];
    const cleanF15 = makeAirObj('b1', 'f-15c', { x: 255_000, y: 0, z: 7500 }, { x: -290, y: 0, z: 0 }, 0, 0);
    const jammedF15 = makeAirObj('b1', 'f-15c', { x: 255_000, y: 0, z: 7500 }, { x: -290, y: 0, z: 0 }, 0, 7);
    iads.stepAwacs(1.0, 5.0, aw, [{ id: 'b1', name: 'EAGLE 1', isPlayer: false, obj: cleanF15, alive: true }], { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, () => 0, true);
    expect(iads.vectorForFighter({ x: 50_000, y: 0, z: 5000 }, { x: 50_000, y: 0, z: 5000 }, { branch: 'pvo', aircraftId: 'mig-29', timeS: 8.0, maxAlertRadiusM: 320_000, maxLeashM: 320_000, fighterSpeedMs: 280 })).not.toBeNull();
    const iadsJam = new SovietIads();
    iadsJam.stepAwacs(1.0, 5.0, aw, [{ id: 'b1', name: 'EAGLE 1', isPlayer: false, obj: jammedF15, alive: true }], { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, () => 0, true);
    expect(iadsJam.vectorForFighter({ x: 50_000, y: 0, z: 5000 }, { x: 50_000, y: 0, z: 5000 }, { branch: 'pvo', aircraftId: 'mig-29', timeS: 8.0, maxAlertRadiusM: 320_000, maxLeashM: 320_000, fighterSpeedMs: 280 })).toBeNull();

    // Campaign debrief grants A-50 bonus & deducts inventory permanently across computeNatoAirSuperiorityPct
    const camp = newCampaign('normal', 99);
    camp.sovietAir['a-50'].available = 2;
    const baseReport = {
      missionId: 'test-a50',
      kind: 'AIRFIELD-STRIKE' as const,
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF' as const,
      airKills: 0,
      wingmanKills: 0,
      wingmanLost: false,
    };
    const withoutKill = resolveCampaignTurn(camp, baseReport);
    const after = resolveCampaignTurn(camp, { ...baseReport, airKills: 1, destroyedAirIds: ['a-50'] });
    expect(after.sovietAir['a-50'].available).toBe(1);
    expect(after.natoAirSuperiorityPct).toBeGreaterThan(withoutKill.natoAirSuperiorityPct);
    expect(after.lastDebrief?.theaterEvents.some((l) => l.includes('A-50 Mainstay'))).toBe(true);
  });

  it('5. fixes Lightning rangeIndex/zero-RWR, ALARM passive SA-13 block, FOW X-ray block, Tu-16K strobe & AI EW', () => {
    // A) Lightning F.6 radar clamps rangeIndex = 3 -> 2 (40 NM) & aircraftHasRwr === false
    const ai23 = new AirborneRadar('lightning-f6');
    ai23.rangeIndex = 3;
    expect(ai23.rangeIndex).toBe(2);
    expect(ai23.rangeNm).toBe(40);
    expect(aircraftHasRwr('lightning-f6')).toBe(false);

    // B) selectFighterTarget ignores un-locked 85 km TWS sweep when GCI is off (matches stepFighterAi)
    const migSt = createFighterAi({ x: 0, y: 0, z: 5000 }, -Math.PI / 2, 260, { x: 0, y: 0, z: 5000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    const pick85 = selectFighterTarget(migSt, [{
      id: 'me',
      name: 'TSR-2',
      pos: { x: -85_000, y: 0, z: 5000 },
      vel: { x: 270, y: 0, z: 0 },
      inReheat: false,
      rcsM2: 5,
      ecmDb: 0,
      isFighter: false,
      isPlayer: true,
      isHighValue: true,
      targetRadarEmitting: true,
      targetRadarLockingMe: false,
      targetFwd: { x: 1, y: 0, z: 0 },
    }], {
      hostilitiesOpen: true,
      gciVector: null,
      los: null,
      groundAt: () => 0,
    });
    expect(pick85).toBeNull();

    // C) Player WSO refuses BAe ALARM lock on passive-IR SA-13 Gopher
    const wso = new WsoDirector('tsr2');
    const sa13 = makeGround('sa-13-telar', 'sa13-1', 15_000, 0, 0);
    const rwr = new RwrSystem();
    const arm = weaponLibrary().get('alarm')!;
    const st = wso.step(0.3, {
      pos: { x: 0, y: 0, z: 1200 },
      vel: { x: 250, y: 0, z: 0 },
      q: attitudeFromEuler(Math.PI / 2, 0, 0),
      sunElevDeg: 35,
    }, {
      radar: new AirborneRadar('tsr2'),
      rwr,
      stores: [],
      ground: [sa13],
      airThreats: [],
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      designatedUid: 'sa13-1',
      selectedAgWeapon: arm,
      lgbInFlight: false,
    });
    expect(st.weaponLock.locked).toBe(false);
    expect(st.weaponLock.cueText).toContain('PASSIVE IR');

    // D) FogOfWarTracker authoritativeSensors never lets friendly fighters X-ray hidden ground targets
    const fow = new FogOfWarTracker();
    const snap = fow.update({
      simTimeS: 10,
      playerX: -90_000,
      playerY: 0,
      playerZ: 500,
      playerHeadingRad: Math.PI / 2,
      playerRadarRangeM: 0,
      playerRadarMode: 'OFF',
      radarContactIds: new Set(),
      rwrThreatIds: new Set(),
      friendlyAircraft: [{ id: 'escort-1', name: 'LIGHTNING 1', x: 1_000, y: 0, z: 8_500 }],
      friendlyAirfields: [],
      contacts: [{ id: 'sa13-hidden', kind: 'sam', name: 'SA-13', x: 4_000, y: 0, z: 0, team: 'red' }],
      authoritativeSensors: true,
      iadsAirIds: new Set(),
      playerVisualRadiusM: 12_000,
      envLos: null,
    });
    expect(snap.liveHostileCount).toBe(0);

    // E) Tu-16K Badger-H populates AirborneRadar.jammingStrobes & attenuates F-15C AN/APG-63 radar
    const vixen = new AirborneRadar('tsr2');
    vixen.rangeIndex = 4; // 160 NM
    const jammerObj = makeAirObj('tu16', 'tu-16k', { x: 90_000, y: 0, z: 7500 }, { x: -220, y: 0, z: 0 });
    vixen.step(0.3, { pos: { x: 0, y: 0, z: 7500 }, vel: { x: 250, y: 0, z: 0 }, q: attitudeFromEuler(Math.PI / 2, 0, 0) }, [{ id: 'tu16', name: 'BADGER-H', obj: jammerObj }], [], { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, true, [{ id: 'tu16', pos: jammerObj.pos, powerDb: 7 }]);
    expect(vixen.jammingStrobes.length).toBe(1);
    expect(Math.abs(vixen.jammingStrobes[0]!.azDeg)).toBeLessThan(2);

    const clearF15Radar = evaluateFighterRadar(
      F15C_FIGHTER_SPEC.radar!,
      { x: 0, y: 0, z: 7500 },
      { x: 280, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 95_000, y: 0, z: 7500 },
      { x: -270, y: 0, z: 0 },
      { los: null, groundAt: () => 0 },
    );
    const jammedF15Radar = evaluateFighterRadar(
      F15C_FIGHTER_SPEC.radar!,
      { x: 0, y: 0, z: 7500 },
      { x: 280, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 95_000, y: 0, z: 7500 },
      { x: -270, y: 0, z: 0 },
      { los: null, groundAt: () => 0, jammers: [{ id: 'tu16', pos: jammerObj.pos, powerDb: 7 }] },
    );
    expect(jammedF15Radar.snr).toBeLessThan(clearF15Radar.snr * 0.45);
    expect(LIGHTNING_F6_FIGHTER_SPEC.aircraftId).toBe('lightning-f6');
  });

  it('6. prevents AI fighters and non-fighter strike/bomber tracks from flying through 1,200 m mountains', () => {
    const mtnWall = (x: number, _y: number): number => {
      const dist = Math.abs(x - 1_500);
      return dist <= 1_800 ? 1_200 * (1 - dist / 1_800) : 0;
    };

    // A) AI MiG-29 flying East directly toward a 1,200 m mountain wall climbs OVER it cleanly
    const mig = createFighterAi({ x: -1_200, y: 0, z: 400 }, Math.PI / 2, 270, { x: -1_200, y: 0, z: 400 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    let minAgl = Infinity;
    for (let i = 0; i < 240; i++) {
      stepFighterAi(mig, {
        dt: 0.1,
        hostilitiesOpen: false,
        playerPos: { x: 20_000, y: 0, z: 400 },
        playerVel: { x: 0, y: 0, z: 0 },
        playerInReheat: false,
        playerAlive: true,
        hasHostileTarget: false,
        playerRcsM2: 5,
        playerEcmDb: 0,
        carrierPos: null,
        sarhMissileInFlight: false,
        missileThreatClosing: false,
        missileThreatPos: null,
        missileThreatIsIr: false,
        missileThreatIsSam: false,
        samEmitterPos: null,
        los: null,
        groundAt: mtnWall,
        skill: 1.0,
      });
      minAgl = Math.min(minAgl, mig.pos.z - mtnWall(mig.pos.x, mig.pos.y));
    }
    expect(minAgl).toBeGreaterThanOrEqual(45);
    expect(mig.pos.x).toBeGreaterThan(2_000);

    // B) Non-fighter low-level Su-24M racetrack flying across the 1,200 m peak climbs instead of clipping rock
    const tsr2 = aircraftById('tsr2');
    const su24 = aircraftById('su-24m');
    const sim = startAirborne(tsr2, flatWorld(), { x: -40_000, y: 0, altitudeMslM: 5000, headingRad: Math.PI / 2, speedMs: 260, fuelKg: 7000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.3, y: -0.3, z: 0.9 } },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: mtnWall,
      hostileWeapons: weaponLibrary(),
      hostilitiesOpen: false,
      playerAircraftId: 'tsr2',
    });
    const fencer = eng.addTarget(
      targetDataFromAircraft(su24, 240, 'FENCER 1'),
      { px: 1_500, py: 0, headingRad: Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 380, right: true },
      0,
      'red',
    );
    fencer.entity.pos = { x: -1_000, y: 0, z: 420 };
    fencer.entity.vel = { x: 240, y: 0, z: 0 };
    let fencerMinAgl = Infinity;
    for (let i = 0; i < 200; i++) {
      eng.syncPlayer(sim.state, 0);
      eng.step(0.1);
      fencerMinAgl = Math.min(fencerMinAgl, fencer.entity.pos.z - mtnWall(fencer.entity.pos.x, fencer.entity.pos.y));
    }
    expect(fencerMinAgl).toBeGreaterThanOrEqual(45);
  });

  it('7. masks TVM/command SAM uplinks behind ridges & dampens AAA acoustics behind mountains', () => {
    const ridgeLos = makeNarrowRidgeLos(950, 150);
    const ridgeEnv: BattleEnvironment = { los: ridgeLos, air: null, sunDir: { x: 0.3, y: -0.4, z: 0.8 } };
    // High target is visible above the ridge from low SA-8 launcher (-4 km), while the SA-8 missile dropped behind ridge at (+1.2 km, z = 120)
    const sa8 = makeGround('sa-8-telar', 'sa8-1', -4_000, 1_000, 0);
    const highTarget = makeAirObj('me', 'tsr2', { x: 4_000, y: 1_000, z: 3_500 }, { x: 0, y: 270, z: 0 });
    const sa8Spec = SAM_CATALOG['sa-8-telar']!;
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    sam.missiles.push({
      id: 'sa8-uplink-test',
      targetId: 'me',
      shooterUid: sa8.uid,
      spec: sa8Spec,
      st: { ...newMissileFlight(sa8Spec.flight, { x: 1_200, y: 1_000, z: 120 }, { x: 200, y: 0, z: 250 }), t: 2.0 },
      prevPos: { x: 1_180, y: 1_000, z: 95 },
      guideU: { x: 0.7, y: 0, z: 0.7 },
      guideUTruth: { x: 0.7, y: 0, z: 0.7 },
      guideOmega: { x: 0, y: 0, z: 0 },
      guideNoise: { x: 0, y: 0, z: 0 },
      defectKind: 'none',
      defectTriggered: false,
      done: false,
      lostTrackS: 0,
    });
    sam.step(0.1, 2.1, highTarget, [sa8], [], ridgeEnv, (x, y) => ridgeLos.heightAt(x, y), new Rng(5));
    expect(sam.missiles[0]!.lostTrackS).toBeGreaterThan(0);

    // Unalerted ZSU-23-4 crew behind a 950 m mountain ridge does not acoustically wake on a low jet at 1.8 km
    const guns = new NavalGunSystem();
    const shilka = makeGround('zsu-23-4', 'shilka-acoustic', -900, 1_000, 0);
    const jetBehindMtn = { ...makeAirObj('me', 'tsr2', { x: 900, y: 1_000, z: 200 }, { x: 0, y: 310, z: 0 }), alive: true, nz: 1 };
    guns.step(0.5, [shilka], jetBehindMtn, [], true, ridgeLos, (x, y) => ridgeLos.heightAt(x, y));
    expect((guns as unknown as { unitAlertS: Map<string, number> }).unitAlertS.size).toBe(0);
  });

  it('8. sustains BAe ALARM parachute loiter when EMCON-dark, wires H-3 Stokksnes + E-3A EW, and gives player Lightning F.6 zero RWR', () => {
    // A) Player Lightning F.6 has zero RWR threats even under active MiG-29 lock
    const lf6 = aircraftById('lightning-f6');
    const mig29 = aircraftById('mig-29');
    const weapons = weaponLibrary();
    const sim = startAirborne(lf6, flatWorld(), { x: -18_000, y: 0, altitudeMslM: 5000, headingRad: Math.PI / 2, speedMs: 290, fuelKg: 3500 });
    const engL = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.3, y: -0.3, z: 0.9 } },
      player: sim.state,
      playerSignatures: lf6.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'lightning-f6',
    });
    const m29 = engL.addTarget(targetDataFromAircraft(mig29, 320, 'FULCRUM 1'), { px: 0, py: 0, headingRad: -Math.PI / 2, legM: 25_000, turnRadiusM: 3000, z: 5000, right: true }, 0, 'red');
    m29.fighterAi!.radarEmitting = true;
    m29.fighterAi!.radarLocked = true;
    for (let i = 0; i < 10; i++) {
      engL.syncPlayer(sim.state, 0);
      engL.step(0.1);
    }
    expect(engL.rwr.threats.length).toBe(0);

    // B) BAe ALARM in parachute 'memory' loiter after motor burnout survives past minSpeedMs instead of premature self-destruct
    const tsr2 = aircraftById('tsr2');
    const simT = startAirborne(tsr2, flatWorld(), { x: -30_000, y: 0, altitudeMslM: 4000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const engT = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.3, y: -0.3, z: 0.9 } },
      player: simT.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });
    const sa11 = makeGround('sa-11-telar', 'sa11-alarm', 0, 0, 0);
    engT.strike.ground.push(sa11);
    engT.samDefense.suppressArea(0, 0, 2000, 0, 60, engT.strike.ground);
    const alarmSpec = weapons.get('alarm')!;
    const alarmSt = newMissileFlight({
      launchMassKg: alarmSpec.physical.massKg,
      propellantKg: alarmSpec.motor!.propellantKg,
      boostThrustN: alarmSpec.motor!.boostThrustN,
      boostTimeS: alarmSpec.motor!.boostTimeS,
      sustainThrustN: alarmSpec.motor!.sustainThrustN,
      sustainTimeS: alarmSpec.motor!.sustainTimeS,
      refAreaM2: alarmSpec.aero!.refAreaM2,
      cdMach: alarmSpec.aero!.cdMach,
      cnAlphaPerRad: alarmSpec.aero!.cnAlphaPerRad ?? 20,
      cnMax: alarmSpec.aero!.cnMax ?? 10,
      maxG: alarmSpec.aero!.maxG,
      navGain: alarmSpec.guidance!.navGain,
      maxFlightS: 45,
      minSpeedMs: 150,
    }, { x: 0, y: 0, z: 4_500 }, { x: 18, y: 0, z: -20 });
    alarmSt.t = 50; // Past nominal 45 s flight limit, motor burned out, speed < 150 m/s
    alarmSt.motorOn = false;
    alarmSt.speedMs = 27;
    engT.missiles.push({
      id: 'alarm-chute',
      team: 'blue',
      stationId: 'pylon-1',
      fuzeAtS: 0,
      fooledBy: null,
      weapon: alarmSpec,
      fs: {
        launchMassKg: alarmSpec.physical.massKg,
        propellantKg: alarmSpec.motor!.propellantKg,
        boostThrustN: alarmSpec.motor!.boostThrustN,
        boostTimeS: alarmSpec.motor!.boostTimeS,
        sustainThrustN: alarmSpec.motor!.sustainThrustN,
        sustainTimeS: alarmSpec.motor!.sustainTimeS,
        refAreaM2: alarmSpec.aero!.refAreaM2,
        cdMach: alarmSpec.aero!.cdMach,
        cnAlphaPerRad: 20,
        cnMax: 10,
        maxG: 16,
        navGain: 3.5,
        maxFlightS: 45,
        minSpeedMs: 150,
      },
      st: alarmSt,
      prevPos: { ...alarmSt.pos },
      seeker: {
        id: 'sk-alarm',
        targetId: 'sa11-alarm',
        state: { mode: 'memory', pointing: { x: 0, y: 0, z: -1 }, aim: { x: 0, y: 0, z: 0 }, rate: { x: 0, y: 0, z: 0 }, lostS: 0, reason: 'emitter dark' },
        spec: alarmSpec.seeker!,
      } as unknown as Engagement['missiles'][number]['seeker'],
      guide: { u: { x: 0, y: 0, z: -1 }, uTruth: { x: 0, y: 0, z: -1 }, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      groundTargetUid: 'sa11-alarm',
      groundTargetName: 'SA-11',
      groundTargetPos: { x: 0, y: 0, z: 500 },
      done: false,
      outcome: null,
      closestM: Infinity,
    });
    engT.syncPlayer(simT.state, 0);
    engT.step(0.1);
    expect(engT.missiles.length).toBe(1);
    expect(engT.missiles[0]!.st.vel.z).toBeGreaterThanOrEqual(-23);

    // C) Fresh campaign spawns H-3 Stokksnes radome & NatoIads E-3A honors Tu-16K EW
    const camp = newCampaign('normal', 42);
    const hasH3 = camp.formations.some((fm) => fm.units.some((u) => u.uid === 'nato-bihn-radome-h3'));
    expect(hasH3).toBe(true);

    const natoClear = new NatoIads();
    const natoJam = new NatoIads();
    const e3 = [{ id: 'e3', name: 'MAGIC 01', obj: makeAirObj('e3', 'e-3a', { x: 0, y: 0, z: 9500 }, { x: 0, y: 210, z: 0 }), alive: true }];
    const farRed = [{ id: 'fencer', name: 'FENCER 1', isPlayer: false, obj: makeAirObj('fencer', 'mig-29', { x: 420_000, y: 0, z: 6000 }, { x: -270, y: 0, z: 0 }), alive: true }];
    natoClear.step(1.0, 5.0, [], farRed, { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, () => 0, e3, true, []);
    natoJam.step(1.0, 5.0, [], farRed, { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, () => 0, e3, true, [{ id: 'tu16', pos: { x: 90_000, y: 0, z: 7500 }, powerDb: 7 }]);
    expect(natoClear.tracks(8.0).length).toBe(1);
    expect(natoJam.tracks(8.0).length).toBe(0);
  });
});
