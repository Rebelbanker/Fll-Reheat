import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { countermeasureLibrary } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement,
  MIG23_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  MIG31_FIGHTER_SPEC,
  NAVAL_RADAR_SPECS,
  SU27_FIGHTER_SPEC,
  YAK38_FIGHTER_SPEC,
  atmosphere,
  createFighterAi,
  evaluateFighterRadar,
  fighterAiSpecFor,
  flatWorld,
  resolveFit,
  resolveLoadout,
  startAirborne,
  stepFighterAi,
  targetDataFromAircraft,
  type BattleEnvironment,
  type GroundTarget,
  type LosTerrain,
  type Vec3,
} from '../src/sim';

function flatEnv(los: LosTerrain | null = null): BattleEnvironment {
  return {
    air: null,
    los,
    sunDir: { x: 0.3, y: 0.3, z: 0.9 },
  };
}

function makeGroundTarget(typeId: string, uid: string, x: number, y: number, z = 20): GroundTarget {
  const type = groundContent().types.find((t) => t.id === typeId);
  if (!type) throw new Error(`Missing ground target type ${typeId}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

function ridgeTerrain(ridgeX: number, halfWidthM: number, peakM: number): LosTerrain {
  return {
    heightAt(x: number, _y: number): number {
      const dx = Math.abs(x - ridgeX);
      if (dx >= halfWidthM) return 15; // rugged Iceland coastal land
      return 15 + peakM * Math.cos((dx / halfWidthM) * (Math.PI / 2));
    },
  };
}

describe('1986 Soviet Interceptor Weapons, Radars, Flight Models & Doctrine', () => {
  const weapons = weaponLibrary();
  const cmLib = countermeasureLibrary();
  const world = flatWorld();

  it('loads all 1980s Soviet air-to-air missiles with realistic combat performance (not paper brochures)', () => {
    const r24r = weapons.get('r-24r');
    const r27r = weapons.get('r-27r');
    const r33 = weapons.get('r-33');
    const r73 = weapons.get('r-73');
    const r60m = weapons.get('r-60m');

    expect(r24r?.class).toBe('aam-sarh');
    expect(r24r?.physical.massKg).toBe(243);
    expect(r24r?.warhead?.totalMassKg).toBe(35);
    expect(r24r?.aero?.maxG).toBe(18);
    expect(r24r?.seeker?.radar?.clutterLossDb).toBeGreaterThanOrEqual(8);
    expect(r24r?.seeker?.radar?.notchMs).toBeGreaterThanOrEqual(30);

    expect(r27r?.class).toBe('aam-sarh');
    expect(r27r?.physical.massKg).toBe(253);
    expect(r27r?.warhead?.totalMassKg).toBe(39);
    expect(r27r?.aero?.maxG).toBe(22);
    expect(r27r?.motor?.boostTimeS).toBeLessThanOrEqual(6.5); // short boost then rapid coast bleed

    expect(r33?.class).toBe('aam-sarh');
    expect(r33?.physical.massKg).toBe(490);
    expect(r33?.warhead?.totalMassKg).toBe(47);
    expect(r33?.aero?.maxG).toBeLessThanOrEqual(8); // strict bomber-killer 8 G limit!

    expect(r73?.class).toBe('aam-ir');
    expect(r73?.physical.massKg).toBe(105);
    expect(r73?.seeker?.gimbalDeg).toBeGreaterThanOrEqual(45);
    expect(r73?.aero?.maxG).toBeGreaterThanOrEqual(30);

    expect(r60m?.class).toBe('aam-ir');

    // Every Soviet interceptor maps to its distinct spec
    expect(fighterAiSpecFor('yak-38')).toBe(YAK38_FIGHTER_SPEC);
    expect(fighterAiSpecFor('mig-23mld')).toBe(MIG23_FIGHTER_SPEC);
    expect(fighterAiSpecFor('mig-29')).toBe(MIG29_FIGHTER_SPEC);
    expect(fighterAiSpecFor('su-27s')).toBe(SU27_FIGHTER_SPEC);
    expect(fighterAiSpecFor('mig-31')).toBe(MIG31_FIGHTER_SPEC);
  });

  it('models 1980s Soviet airborne radar physics: look-down ground clutter, terrain masking, Doppler notch, and Sky Shadow ECM', () => {
    const fighterPos: Vec3 = { x: 0, y: 0, z: 5000 };
    const fighterVel: Vec3 = { x: 320, y: 0, z: 0 };
    const fighterFwd: Vec3 = { x: 1, y: 0, z: 0 };
    const landGround = () => 80; // Icelandic highland floor

    // 1. Clear high-altitude head-on target at 22 km: MiG-23MLD Sapfir-23 & MiG-29 N019 both lock cleanly
    const highTgtPos: Vec3 = { x: 22_000, y: 0, z: 5200 };
    const highTgtVel: Vec3 = { x: -340, y: 0, z: 0 };
    const sapfirHigh = evaluateFighterRadar(MIG23_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, highTgtPos, highTgtVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: landGround,
    });
    const rubinHigh = evaluateFighterRadar(MIG29_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, highTgtPos, highTgtVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: landGround,
    });
    expect(sapfirHigh.detected).toBe(true);
    expect(rubinHigh.detected).toBe(true);

    // 2. TSR-2 hugging 200 ft (60 m AGL) over rugged Iceland land at 22 km: Sapfir-23 and N019 lose lock in ground clutter!
    const lowTgtPos: Vec3 = { x: 22_000, y: 0, z: 140 }; // 60 m above 80 m terrain
    const sapfirLow = evaluateFighterRadar(MIG23_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, lowTgtPos, highTgtVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: landGround,
    });
    const rubinLow = evaluateFighterRadar(MIG29_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, lowTgtPos, highTgtVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: landGround,
    });
    expect(sapfirLow.lookDown).toBe(true);
    expect(sapfirLow.detected).toBe(false);
    expect(sapfirLow.blockedBy).toBe('clutter');
    expect(rubinLow.detected).toBe(false);
    expect(rubinLow.blockedBy).toBe('clutter');

    // 3. Sky Shadow 9 dB X-band ECM slashes even high-altitude lock range until burn-through!
    const sapfirJammed = evaluateFighterRadar(MIG23_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, highTgtPos, highTgtVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 9,
      los: null,
      groundAt: landGround,
    });
    expect(sapfirJammed.detected).toBe(false);

    // 4. Doppler beaming notch perpendicular to interceptor radar defeats look-down N019 lock even at 12 km
    const beamPos: Vec3 = { x: 12_000, y: 0, z: 400 };
    const beamVel: Vec3 = { x: 0, y: 310, z: 0 }; // 0 m/s radial component -> inside 28 m/s notch!
    const rubinNotch = evaluateFighterRadar(MIG29_FIGHTER_SPEC.radar!, fighterPos, fighterVel, fighterFwd, beamPos, beamVel, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: () => 0,
    });
    expect(rubinNotch.detected).toBe(false);
    expect(rubinNotch.blockedBy).toBe('notch');

    // 5. Mountain ridge between MiG-31 Zaslon and target blocks detection via 3D terrain occlusion
    const mountainLos = ridgeTerrain(20_000, 3_000, 1_500);
    const zaslonMasked = evaluateFighterRadar(
      MIG31_FIGHTER_SPEC.radar!,
      { x: 0, y: 0, z: 1_100 },
      fighterVel,
      fighterFwd,
      { x: 35_000, y: 0, z: 220 },
      highTgtVel,
      { targetRcsM2: 8.0, targetEcmDb: 0, los: mountainLos, groundAt: (x, y) => mountainLos.heightAt(x, y) },
    );
    expect(zaslonMasked.detected).toBe(false);
    expect(zaslonMasked.blockedBy).toBe('terrain');
  });

  it('gives supersonic interceptors realistic Mach acceleration while keeping Yak-38M strictly subsonic and MiG-29 short-legged', () => {
    const mig31 = createFighterAi({ x: 0, y: 0, z: 9500 }, 0, 290, { x: 0, y: 0, z: 9500 }, false, MIG31_FIGHTER_SPEC, aircraftById('mig-31'));
    const yak38 = createFighterAi({ x: 0, y: 0, z: 3500 }, 0, 220, { x: 0, y: 0, z: 3500 }, true, YAK38_FIGHTER_SPEC, aircraftById('yak-38'));
    const mig29 = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));

    let maxMig31Mach = 0;
    let maxMig31G = 0;
    let maxYakMach = 0;

    for (let i = 0; i < 600; i++) {
      // High-altitude intruder far to the north so interceptors sprint at full reheat, on a controller's vector
      stepFighterAi(mig31, {
        gciVector: {
          targetId: 'intruder', targetName: 'intruder', isPlayer: true,
          targetPos: { x: 0, y: 95_000, z: 9500 }, targetVel: { x: 0, y: 300, z: 0 }, interceptPos: { x: 0, y: 95_000, z: 9500 },
          detectedByName: 'test controller', radarName: 'test radar', fresh: true, intruderDistFromAnchorM: 95_000,
        },
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { x: 0, y: 95_000, z: 9500 },
        playerVel: { x: 0, y: 300, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      const m31 = mig31.speedMs / atmosphere(mig31.pos.z).soundSpeed;
      maxMig31Mach = Math.max(maxMig31Mach, m31);
      maxMig31G = Math.max(maxMig31G, mig31.lastG);

      stepFighterAi(yak38, {
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { x: 0, y: 25_000, z: 3500 },
        playerVel: { x: 0, y: 240, z: 0 },
        playerInReheat: false,
        playerAlive: true,
        carrierPos: { x: 0, y: 0, z: 0 },
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      const myak = yak38.speedMs / atmosphere(yak38.pos.z).soundSpeed;
      maxYakMach = Math.max(maxYakMach, myak);
    }

    expect(maxMig31Mach).toBeGreaterThan(1.5);
    expect(maxMig31Mach).toBeLessThanOrEqual(MIG31_FIGHTER_SPEC.maxMach + 0.01);
    expect(maxMig31G).toBeLessThanOrEqual(MIG31_FIGHTER_SPEC.maxG + 0.05);
    expect(maxYakMach).toBeLessThanOrEqual(0.91);

    // MiG-29 short-legged fuel/leash reality: beyond its 110 km leash from airhead, it must RTB
    mig29.pos = { x: 0, y: 120_000, z: 5000 };
    stepFighterAi(mig29, {
      dt: 0.2,
      hostilitiesOpen: true,
      playerPos: { x: 0, y: 135_000, z: 5000 },
      playerVel: { x: 0, y: -280, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      carrierPos: null,
      missileThreatClosing: false,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    });
    expect(mig29.mode).toBe('rtb');
    expect(MIG29_FIGHTER_SPEC.maxLeashM).toBeLessThan(SU27_FIGHTER_SPEC.maxLeashM);
  });

  it('vectors forward airhead MiG-29 via land P-37 Bar Lock EWR GCI and blinds GCI when the EWR is destroyed', () => {
    const tsr2 = aircraftById('tsr2');
    const mig29Spec = aircraftById('mig-29');
    expect(NAVAL_RADAR_SPECS['ewr-bar-lock']?.canVectorFighters).toBe(true);

    // Player flying high (7,500 m) 95 km west of Soviet airhead EWR (beyond MiG-29's own 56 km N019 radar!)
    const sim = startAirborne(tsr2, world, { x: -95_000, y: 0, altitudeMslM: 7500, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const eng = new Engagement({
      env: flatEnv(),
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.2,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });

    const ewr = makeGroundTarget('ewr-bar-lock', 'ewr-1', 0, 0, 20);
    eng.strike.ground.push(ewr);

    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 390, 'FULCRUM 1'),
      { px: -5_000, py: 0, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 5000, right: true },
      15_000,
      'red',
    );
    expect(mig.fighterAi).not.toBeNull();

    // Step 4 seconds so Bar Lock EWR confirms track and vectors Fulcrum 1!
    for (let i = 0; i < 40; i++) {
      eng.syncPlayer(sim.state, 1.2);
      eng.step(0.1);
    }
    expect(eng.navalRadar.playerStatus.detected).toBe(true);
    expect(eng.navalRadar.playerStatus.tracked).toBe(true);
    expect(mig.fighterAi!.gciAlerted).toBe(true);
    expect(mig.fighterAi!.mode).toBe('intercept');

    // Now destroy the Bar Lock EWR and advance past GCI 20 s track memory: Fulcrum 1 loses GCI and returns to CAP!
    ewr.destroyed = true;
    for (let i = 0; i < 240; i++) {
      eng.syncPlayer(sim.state, 1.2);
      eng.step(0.1);
    }
    expect(eng.navalRadar.playerStatus.tracked).toBe(false);
    expect(mig.fighterAi!.gciAlerted).toBe(false);
    expect(mig.fighterAi!.mode).toBe('cap');
  });

  it('fires R-27R SARH with RWR "29" launch & WSO Fox One warning, omits radar-less Yak-38M from RWR, and defeats SARH when shooter dies', () => {
    const tsr2 = aircraftById('tsr2');
    const mig29Spec = aircraftById('mig-29');
    const yakSpec = aircraftById('yak-38');

    // Player TSR-2 carrying SEAD loadout (includes Sky Shadow ECM pod) + chaff at 6,000 m flying East toward MiG-29
    const seadSpec = tsr2.loadouts!.find((l) => l.id === 'sead-alarm')!;
    const stores = resolveLoadout(seadSpec, tsr2.stations!, weapons);
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 6000, headingRad: Math.PI / 2, speedMs: 290, fuelKg: 7000 });
    const eng = new Engagement({
      env: flatEnv(),
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.5,
      stores,
      groundAt: () => 0,
      playerCountermeasures: tsr2.countermeasures ? resolveFit(tsr2.countermeasures, cmLib) : undefined,
      playerDamage: tsr2.damage,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });

    // Add a radar-less Yak-38M nearby (must NOT appear as a radar threat on RWR!)
    eng.addTarget(
      targetDataFromAircraft(yakSpec, 330, 'FORGER 1'),
      { px: 8_000, py: 25_000, headingRad: 0, legM: 20_000, turnRadiusM: 2500, z: 3500, right: true },
      10_000,
      'red',
    );

    // Add MiG-29 directly ahead pointing West at player (19 km head-on, high altitude -> clear N019 lock & R-27R shot!)
    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1'),
      { px: 19_000, py: 0, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 6000, right: true },
      15_000,
      'red',
    );
    mig.fighterAi!.pos = { x: 19_000, y: 0, z: 6000 };
    mig.fighterAi!.headingRad = -Math.PI / 2;

    let launchedR27 = false;
    let sawRwr29Launch = false;
    let sawFoxOneCallout = false;
    const chaffBefore = eng.countermeasuresLeft().chaff;

    for (let i = 0; i < 60; i++) {
      sim.state.pos.x += sim.state.vel.x * 0.1;
      eng.syncPlayer(sim.state, 1.5);
      eng.step(0.1);

      if (eng.events.some((e) => e.kind === 'enemyMissileLaunch' && e.weapon.includes('R-27R'))) {
        launchedR27 = true;
      }
      if (eng.rwr.threats.some((th) => th.symbol === '29' && th.level === 'launch')) {
        sawRwr29Launch = true;
      }
      // Radar-less Yak-38M must NEVER emit an AI radar contact on RWR!
      expect(eng.rwr.threats.some((th) => th.name.includes('Yak-38'))).toBe(false);

      const msgs = eng.wso.drainMessages();
      if (msgs.some((m) => m.includes('Fox One') || m.includes('R-27R'))) {
        sawFoxOneCallout = true;
      }
      if (launchedR27 && sawRwr29Launch && sawFoxOneCallout) break;
    }

    expect(launchedR27).toBe(true);
    expect(sawRwr29Launch).toBe(true);
    expect(sawFoxOneCallout).toBe(true);
    expect(eng.rwr.ecmOn).toBe(true); // WSO automatically fired up Sky Shadow ECM!
    expect(eng.countermeasuresLeft().chaff).toBeLessThanOrEqual(chaffBefore);

    // Now kill the illuminating MiG-29! The in-flight R-27R must lose illumination and self-defeat cleanly!
    const r27 = eng.missiles.find((m) => !m.done && m.team === 'red' && m.weapon.id === 'r-27r');
    expect(r27).toBeDefined();
    mig.damage!.destroyed = true;

    for (let i = 0; i < 30; i++) {
      sim.state.pos.x += sim.state.vel.x * 0.1;
      eng.syncPlayer(sim.state, 1.5);
      eng.step(0.1);
      if (r27!.done) break;
    }
    expect(r27!.done).toBe(true);
    expect(r27!.outcome).toContain('lost illumination');
  });

  it('flies MiG-31 Foxhound as a high-altitude BVR barrier (fires R-33 long-range and extends supersonically instead of dogfighting)', () => {
    const mig31 = createFighterAi({ x: 35_000, y: 0, z: 9500 }, -Math.PI / 2, 480, { x: 40_000, y: 0, z: 9500 }, false, MIG31_FIGHTER_SPEC, aircraftById('mig-31'));

    // 1. At 35 km head-on at 9,500 m, Zaslon locks and fires an R-33 (AA-9 Amos) after initial 3 s settle cooldown
    let firedWeapon: string | null = null;
    for (let i = 0; i < 45; i++) {
      const out = stepFighterAi(mig31, {
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { x: 0, y: 0, z: 9200 },
        playerVel: { x: 300, y: 0, z: 0 },
        playerInReheat: false,
        playerAlive: true,
        playerRcsM2: 7.5,
        playerEcmDb: 0,
        carrierPos: null,
        sarhMissileInFlight: false,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      if (out.launchMissile) {
        firedWeapon = out.launchWeaponId;
        break;
      }
    }
    expect(firedWeapon).toBe('r-33');
    expect(mig31.bvrMissilesLeft).toBe(3);

    // 2. If an enemy fighter closes inside 8 km (with no SARH currently in flight), MiG-31 extends instead of dogfighting!
    stepFighterAi(mig31, {
      dt: 0.1,
      hostilitiesOpen: true,
      playerPos: { x: mig31.pos.x - 7_500, y: 0, z: 9200 },
      playerVel: { x: 350, y: 0, z: 0 },
      playerInReheat: true,
      playerAlive: true,
      playerRcsM2: 7.5,
      playerEcmDb: 0,
      carrierPos: null,
      sarhMissileInFlight: false,
      missileThreatClosing: false,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    });
    expect(mig31.mode).toBe('extend');
    expect(mig31.mode).not.toBe('dogfight');
  });

  it('lets a low-level Mach 1.1+ TSR-2 on 200 ft TFR with Sky Shadow ECM evade MiG-23MLD look-down SARH shots', () => {
    const mig23 = createFighterAi({ x: 18_000, y: 0, z: 5000 }, -Math.PI / 2, 340, { x: 25_000, y: 0, z: 5000 }, false, MIG23_FIGHTER_SPEC, aircraftById('mig-23mld'));
    let anyBvrFired = false;

    // TSR-2 dashing east at 380 m/s (~Mach 1.12), 60 m AGL over 50 m land with 9 dB Sky Shadow ECM
    const tsrPos: Vec3 = { x: 0, y: 0, z: 110 };
    const tsrVel: Vec3 = { x: 380, y: 0, z: 0 };
    for (let i = 0; i < 80; i++) {
      tsrPos.x += tsrVel.x * 0.1;
      const out = stepFighterAi(mig23, {
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { ...tsrPos },
        playerVel: tsrVel,
        playerInReheat: true,
        playerAlive: true,
        playerRcsM2: 6.0,
        playerEcmDb: 9,
        carrierPos: null,
        sarhMissileInFlight: false,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 50,
        skill: 1.0,
      });
      if (out.launchWeaponId === 'r-24r') anyBvrFired = true;
    }

    expect(anyBvrFired).toBe(false);
    expect(mig23.bvrMissilesLeft).toBe(MIG23_FIGHTER_SPEC.bvrMissiles);
  });
});
