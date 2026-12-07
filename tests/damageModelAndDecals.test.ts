import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  DEG,
  Engagement,
  MAX_SURFACE_MARKS,
  MIG29_FIGHTER_SPEC,
  NavalGunSystem,
  PLAYER,
  Rng,
  SIM_DT,
  Simulation,
  applyDirectHit,
  atmosphere,
  attitudeFromEuler,
  computeAirframeFx,
  createFighterAi,
  evaluateWeaponDamage,
  aiWeaponAvailability,
  flatRunwayWorld,
  flatWorld,
  needsLimp,
  neutralInput,
  newDamageState,
  noFx,
  recordSurfaceMark,
  startAirborne,
  startLimp,
  stepFighterAi,
  stepLimp,
  targetDataFromAircraft,
  type BattleEnvironment,
  type GroundTarget,
} from '../src/sim';
import { resolveLoadout } from '../src/sim/weapons';
import { damageWarnings } from '../src/cockpit/damageWarnings';
import { AircraftDamageDecals } from '../src/render/damageDecals';
import { runway } from './helpers';

const CLEAR_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.2, y: 0.2, z: 0.95 },
};

describe('Damage Model (Wings/Controls, Engines/Thrust, Weapons Inop, 3D AAA/Explosions)', () => {
  const weapons = weaponLibrary();
  const world = flatWorld();
  const tsr2 = aircraftById('tsr2');
  const f4j = aircraftById('f-4j');
  const lightning = aircraftById('lightning-f6');
  const mig29Spec = aircraftById('mig-29');

  it('reduces player roll authority and adds asymmetric wing drag yaw when F-4J / Lightning wings are damaged', () => {
    const f4Dmg = f4j.damage!;
    const st = newDamageState(f4Dmg);
    applyDirectHit(f4Dmg, st, 'wing-l-outer', 999, new Rng(1));
    applyDirectHit(f4Dmg, st, 'wing-l-inner', 999, new Rng(1));
    const fx = computeAirframeFx(f4Dmg, st, 2);
    expect(fx.liftLeft).toBe(0);
    expect(fx.liftRight).toBe(1);
    expect(fx.roll).toBeLessThan(0.85);
    expect(fx.dragLeftM2).toBeGreaterThan(0.5);
    expect(fx.dragRightM2).toBe(0);

    // Simulate 3s flight with damaged left wing vs intact jet
    const simIntact = new Simulation(f4j, flatRunwayWorld(runway, 0), {
      pos: { x: 0, y: -20000, z: 3000 },
      heading: 0,
      speed: 260,
      throttle: 0.85,
      gearDown: false,
      flapSetting: 0,
    });
    const simDmg = new Simulation(f4j, flatRunwayWorld(runway, 0), {
      pos: { x: 0, y: -20000, z: 3000 },
      heading: 0,
      speed: 260,
      throttle: 0.85,
      gearDown: false,
      flapSetting: 0,
    });
    simDmg.fx = fx;

    for (let i = 0; i < 50; i++) {
      simIntact.step({ ...neutralInput(), throttle: 0.85, roll: 0.8, assist: false });
      simDmg.step({ ...neutralInput(), throttle: 0.85, roll: 0.8, assist: false });
    }
    expect(simDmg.state.omega.x).toBeLessThan(simIntact.state.omega.x * 0.65);

    // Check wing-level asymmetric drag yaw pulls nose toward damaged left wing (-z yaw rate)
    const simLevelIntact = new Simulation(f4j, flatRunwayWorld(runway, 0), {
      pos: { x: 0, y: -20000, z: 3000 },
      heading: 0,
      speed: 260,
      throttle: 0.85,
      gearDown: false,
      flapSetting: 0,
    });
    const simYawTest = new Simulation(f4j, flatRunwayWorld(runway, 0), {
      pos: { x: 0, y: -20000, z: 3000 },
      heading: 0,
      speed: 260,
      throttle: 0.85,
      gearDown: false,
      flapSetting: 0,
    });
    const stOuterOnly = newDamageState(lightning.damage!);
    applyDirectHit(lightning.damage!, stOuterOnly, 'wing-l', 999, new Rng(2));
    simYawTest.fx = computeAirframeFx(lightning.damage!, stOuterOnly, 2);
    simLevelIntact.step({ ...neutralInput(), throttle: 0.85 });
    simYawTest.step({ ...neutralInput(), throttle: 0.85 });
    expect(simYawTest.state.omega.z).toBeLessThan(simLevelIntact.state.omega.z - 0.001);
  });

  it('kills reheat below 55% engine capability and zeros thrust when player engine is destroyed', () => {
    const tsrDmg = tsr2.damage!;
    const stHalf = newDamageState(tsrDmg);
    stHalf.parts['engine-l']!.hp = stHalf.parts['engine-l']!.maxHp * 0.35; // capability(0.35) < 0.55
    const fxHalf = computeAirframeFx(tsrDmg, stHalf, 2);
    expect(fxHalf.thrust[0]!).toBeLessThan(0.55);

    const stDead = newDamageState(tsrDmg);
    applyDirectHit(tsrDmg, stDead, 'engine-r', 999, new Rng(3));
    const fxDead = computeAirframeFx(tsrDmg, stDead, 2);
    expect(fxDead.thrust[1]).toBe(0);

    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 280, throttle: 1.0 });
    sim.fx = fxHalf;
    for (let i = 0; i < 50; i++) sim.step({ ...neutralInput(), throttle: 1.0, assist: false });
    expect(sim.state.engines[0]!.reheat).toBe(0);
    expect(sim.state.engines[1]!.reheat).toBeGreaterThan(0.5);

    sim.fx = fxDead;
    for (let i = 0; i < 50; i++) sim.step({ ...neutralInput(), throttle: 1.0, assist: false });
    expect(sim.state.engines[1]!.thrustN).toBe(0);
    expect(sim.state.engines[1]!.reheat).toBe(0);
    expect(sim.state.engines[0]!.thrustN).toBeGreaterThan(30_000);
  });

  it('applies wing, control, and engine damage to active AI fighters (zero thrust glide, lost turn authority, no IR hotspot)', () => {
    const fxCtrlLoss = noFx(2);
    fxCtrlLoss.liftLeft = 0.4;
    fxCtrlLoss.roll = 0.25;
    fxCtrlLoss.pitch = 0.35;
    fxCtrlLoss.dragM2 = 1.4;

    const cleanAi = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    const hurtAi = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));

    for (let i = 0; i < 80; i++) {
      const targetAtEast = { x: 4000, y: 2000, z: 5000 };
      stepFighterAi(cleanAi, {
        dt: 0.05,
        hostilitiesOpen: true,
        playerPos: targetAtEast,
        playerVel: { x: 0, y: 200, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      stepFighterAi(hurtAi, {
        dt: 0.05,
        hostilitiesOpen: true,
        playerPos: targetAtEast,
        playerVel: { x: 0, y: 200, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        airframeFx: fxCtrlLoss,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
    }
    expect(Math.abs(hurtAi.headingRad)).toBeLessThan(Math.abs(cleanAi.headingRad));

    // Engagement integration: destroy both engines on AI MiG-29 -> zero thrust glide, loses reheat & IR hotspots
    const sim = startAirborne(f4j, world, { x: 0, y: -30000, altitudeMslM: 5000, headingRad: 0, speedMs: 260, fuelKg: 4000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'f-4j',
      seed: 19,
    });
    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1'),
      { px: 0, py: 0, headingRad: Math.PI, legM: 40000, turnRadiusM: 3000, z: 4000, right: true },
      20000,
      'red',
    );
    const startSpeed = mig.fighterAi!.speedMs;
    const startZ = mig.entity.pos.z;
    eng.hitTargetPart(0, 'engine-1', 999, false);
    eng.hitTargetPart(0, 'engine-2', 999, false);

    for (let i = 0; i < 400; i++) eng.step(0.05); // 20s unpowered glide

    expect(mig.damage!.enginesOut).toEqual([0, 1]);
    expect(mig.entity.engine.power).toBe(0);
    expect(mig.entity.engine.reheat).toBe(0);
    expect(mig.entity.hotSpotsBody).toBeUndefined();
    expect(mig.fighterAi!.speedMs).toBeLessThan(startSpeed - 12);
    expect(mig.entity.pos.z).toBeLessThan(startZ - 100);

    // Racetrack bomber total engine loss triggers limp flight & descends
    const fxAllEngOut = noFx(4);
    fxAllEngOut.thrust = [0, 0, 0, 0];
    expect(needsLimp(fxAllEngOut)).toBe(true);
    const limp = startLimp({ x: 0, y: 0, z: 4000 }, { x: 0, y: 190, z: 0 }, { w: 1, x: 0, y: 0, z: 0 });
    for (let i = 0; i < 1000; i++) stepLimp(limp, fxAllEngOut, 0.05);
    expect(limp.pos.z).toBeLessThan(3500);
    expect(limp.v).toBeLessThan(190);
  });

  it('disables affected player & AI weapons when wings, bay, cannon, or avionics are hit', () => {
    // 1. Player port-wing AIM-9L + mid bay + nose cannon + avionics damage
    const lo = {
      id: 'mixed',
      name: 'Mixed',
      blurb: '',
      stores: [
        { station: 'tip-l', weapon: 'aim-9l' },
        { station: 'bay-1', weapon: 'mc-1000' },
      ],
    };
    const stores = resolveLoadout(lo, tsr2.stations!, weapons);
    const sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 4000, headingRad: 0, speedMs: 260, fuelKg: 4000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores,
      groundAt: () => 0,
      hostileWeapons: weapons,
      playerDamage: tsr2.damage,
      playerAircraftId: 'tsr2',
      seed: 21,
    });

    eng.selectNext(); // pick aim-9l
    expect(eng.airToAir()[0]?.count).toBe(1);

    // Destroy port outer wing -> tip-l missile inoperable
    eng.hitPlayer('wing-l-outer', 999, 'mig-29');
    expect(eng.playerDamage!.inopStations).toContain('tip-l');
    expect(eng.airToAir()).toEqual([]);
    const aaAttempt = eng.fire();
    expect(aaAttempt.ok).toBe(false);
    expect(aaAttempt.message).toMatch(/inoperable/i);

    // Jam bomb bay doors by destroying hyd-1 and hyd-2
    eng.hitPlayer('hyd-1', 999, 'flak');
    eng.hitPlayer('hyd-2', 999, 'flak');
    expect(eng.playerDamage!.bayJammed).toBe(true);
    expect(eng.strike.toggleBay().ok).toBe(false);
    const bombAttempt = eng.strike.pickle(eng.strikePlayer());
    expect(bombAttempt.ok).toBe(false);
    expect(bombAttempt.message).toMatch(/jammed/i);

    // Destroy avionics-bay & heavily damage nose gun zone (without destroying critical fuselage) -> fireControlInop & gunInop
    eng.hitPlayer('avionics-bay', 999, 'missile');
    const fwdMaxHp = eng.playerDamage!.parts['fuselage-fwd']!.maxHp;
    eng.hitPlayer('fuselage-fwd', fwdMaxHp * 0.72, 'cannon', { localPos: { x: 4.5, y: 0, z: 0.9 } });
    expect(eng.playerDamage!.destroyed).toBe(false);
    expect(eng.playerDamage!.fireControlInop).toBe(true);
    expect(eng.playerDamage!.gunInop).toBe(true);

    const warns = damageWarnings(eng.playerSpec, eng.playerDamage, eng.playerFx);
    expect(warns).toContain('WPN INOP');
    expect(warns).toContain('BAY JAM');
    expect(warns).toContain('WPN BUS');
    expect(warns).toContain('GUN INOP');

    // Verify Lightning / F-4J cannon won't fire rounds when gunInop = true
    const simGun = startAirborne(lightning, world, { x: 0, y: 0, altitudeMslM: 4000, headingRad: 0, speedMs: 260 });
    const engGun = new Engagement({
      env: CLEAR_ENV,
      player: simGun.state,
      playerSignatures: lightning.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerDamage: lightning.damage,
      playerAircraftId: 'lightning-f6',
      seed: 31,
    });
    const startRounds = engGun.playerGunRounds;
    const lgFwdHp = engGun.playerDamage!.parts['fuselage-fwd']!.maxHp;
    engGun.hitPlayer('fuselage-fwd', lgFwdHp * 0.72, 'shilka', { localPos: { x: 4.0, y: 0, z: 0.8 } });
    expect(engGun.playerDamage!.destroyed).toBe(false);
    expect(engGun.playerDamage!.gunInop).toBe(true);
    engGun.setGunTrigger(true);
    for (let i = 0; i < 20; i++) engGun.step(0.05);
    expect(engGun.playerGunRounds).toBe(startRounds);
    expect(engGun.playerGunFiring).toBe(false);

    // 2. AI fighter weapon inoperability: losing both wings strips missiles; nose/fwd ruins radar & cannon
    const aiSt = newDamageState(mig29Spec.damage!);
    applyDirectHit(mig29Spec.damage!, aiSt, 'wing-l', 999, new Rng(5));
    expect(aiWeaponAvailability(mig29Spec.damage!, aiSt).irAvailableFrac).toBeCloseTo(0.5, 4);
    applyDirectHit(mig29Spec.damage!, aiSt, 'wing-r', 999, new Rng(5));
    const afterBothWings = aiWeaponAvailability(mig29Spec.damage!, aiSt);
    expect(afterBothWings.irOperable).toBe(false);
    expect(afterBothWings.bvrOperable).toBe(false);
    applyDirectHit(mig29Spec.damage!, aiSt, 'fuselage-fwd', 999, new Rng(5));
    const afterNose = aiWeaponAvailability(mig29Spec.damage!, aiSt);
    expect(afterNose.gunOperable).toBe(false);
    expect(afterNose.radarOperable).toBe(false);
  });

  it('routes direct AAA projectiles via 3D damage boxes (hitting exact wing) and hits both player and AI aircraft', () => {
    const ng = new NavalGunSystem();
    const dummyShip: GroundTarget = {
      uid: 'kashin-1',
      pos: { x: 0, y: 0, z: 0 },
      headingRad: 0,
      destroyed: false,
      damage: 0,
      type: {
        id: 'ship-kashin',
        name: 'Kashin',
        kind: 'ship',
        sizeM: [144, 16, 22],
        killKpa: 120,
        fragHitsToKill: 80,
        presentedM2: 400,
        hard: false,
        scoring: false,
        burns: true,
        faction: 'soviet',
      },
    };

    // Fire a 30mm AK-630 shell straight upward through TSR-2 left wing (body y = -4.0, x = -6.0 -> north/east at hdg 0: E=-4, N=-6)
    ng.projectiles.push({
      id: 99,
      shipUid: 'kashin-1',
      weapon: 'AK-630',
      kind: 'ciws',
      caliberMm: 30,
      pos: { x: -4.0, y: -6.0, z: 998 },
      vel: { x: 0, y: 0, z: 900 },
      ageS: 0.2,
      maxLifeS: 3,
      flakRadiusM: 0,
      damagePoints: 18,
    });

    const qNorth = attitudeFromEuler(0, 0, 0);
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 1000, headingRad: 0, speedMs: 0 });
    const out = ng.step(
      0.01,
      [dummyShip],
      {
        id: 'me',
        pos: { x: 0, y: 0, z: 1000 },
        vel: { x: 0, y: 0, z: 0 },
        nz: 1,
        alive: true,
        q: qNorth,
        team: 'blue',
        damageSpec: tsr2.damage,
      },
      [],
      true,
      null,
      () => 0,
    );
    expect(out.playerHits.length).toBe(1);

    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerDamage: tsr2.damage,
      playerAircraftId: 'tsr2',
      seed: 7,
    });
    eng.applyExternalProjectileHit(out.playerHits[0]!, PLAYER);
    expect(eng.playerDamage!.parts['wing-l-outer']!.hp).toBeLessThan(eng.playerDamage!.parts['wing-l-outer']!.maxHp);
    expect(eng.playerDamage!.parts['wing-r-outer']!.hp).toBe(eng.playerDamage!.parts['wing-r-outer']!.maxHp);
    expect(eng.playerDamage!.marks!.length).toBeGreaterThanOrEqual(1);
    expect(eng.playerDamage!.marks![0]!.kind).toBe('autocannon');

    // Verify flak also generates aiHits on allied AI Lightning F.6
    ng.reset();
    ng.projectiles.push({
      id: 100,
      shipUid: 'kashin-1',
      weapon: 'AK-726',
      kind: 'dp-flak',
      caliberMm: 76.2,
      pos: { x: 500, y: 500, z: 1004 },
      vel: { x: 0, y: 0, z: 600 },
      ageS: 0.6,
      maxLifeS: 2,
      flakRadiusM: 15,
      damagePoints: 22,
    });
    const aiOut = ng.step(
      0.01,
      [dummyShip],
      { id: 'me', pos: { x: 10000, y: 10000, z: 3000 }, vel: { x: 0, y: 0, z: 0 }, nz: 1, alive: true },
      [],
      true,
      null,
      () => 0,
      [{ id: 'lightning-1', pos: { x: 500, y: 500, z: 1000 }, vel: { x: 0, y: 0, z: 0 }, nz: 1, alive: true, team: 'blue', damageSpec: lightning.damage }],
    );
    expect(aiOut.aiHits.length).toBe(1);
    expect(aiOut.aiHits[0]!.targetId).toBe('lightning-1');
    expect(aiOut.aiHits[0]!.kind).toBe('flak');
  });

  it('caps surface marks deterministically and projects conformal exterior decals excluding canopy glass', () => {
    // 1. Ring-buffer cap at 96 marks
    const st = newDamageState(tsr2.damage!);
    for (let i = 0; i < 120; i++) {
      recordSurfaceMark(st, {
        time: i * 0.1,
        partId: 'fuselage-fwd',
        localPos: { x: 2, y: 0.5, z: 0 },
        localDir: { x: 0, y: -1, z: 0 },
        kind: 'bullet',
        caliberMm: 20,
        radiusM: 0.15,
        seed: i + 1,
      });
    }
    expect(st.marks!.length).toBe(MAX_SURFACE_MARKS);
    expect(st.marks![0]!.id).toBe(120 - MAX_SURFACE_MARKS + 1);
    expect(st.marks![MAX_SURFACE_MARKS - 1]!.id).toBe(120);

    // 2. Three.js DecalGeometry projection even when aircraft root sits far in world space (120km) & rotated
    const root = new Group();
    const body = new Group();
    root.add(body);
    const hull = new Group();
    body.add(hull);

    const fuselageMesh = new Mesh(new BoxGeometry(2.0, 2.0, 14.0), new MeshStandardMaterial({ name: 'fuselage', color: 0x555555 }));
    hull.add(fuselageMesh);

    const wingMesh = new Mesh(new BoxGeometry(10.0, 0.35, 3.0), new MeshStandardMaterial({ name: 'wings', color: 0x555555 }));
    wingMesh.position.set(0, 0, 2.0);
    hull.add(wingMesh);

    // Transparent canopy glass must be ignored (strictly exterior airframe only, no canopy cracks!)
    const canopyMesh = new Mesh(
      new SphereGeometry(0.9, 12, 8),
      new MeshStandardMaterial({ name: 'canopy_glass', transparent: true, opacity: 0.35 }),
    );
    canopyMesh.position.set(0, 1.4, -3.5);
    hull.add(canopyMesh);

    root.position.set(120_000, 4_200, -55_000);
    root.rotation.set(0.3, -0.8, 0.25);
    root.updateMatrixWorld(true);

    const decals = new AircraftDamageDecals(root, hull);
    decals.syncMarks([
      {
        id: 1,
        time: 1.0,
        partId: 'fuselage-fwd',
        localPos: { x: 2.0, y: 1.0, z: 0 },
        localDir: { x: 0, y: -1, z: 0 },
        kind: 'autocannon',
        caliberMm: 30,
        radiusM: 0.24,
        seed: 11,
      },
      {
        id: 2,
        time: 2.0,
        partId: 'wing-l',
        localPos: { x: -2.0, y: -3.2, z: 0.17 },
        localDir: { x: 0, y: 0, z: -1 },
        kind: 'blast',
        caliberMm: 100,
        radiusM: 0.55,
        seed: 22,
      },
      {
        id: 3,
        time: 3.0,
        partId: 'cockpit',
        localPos: { x: 3.5, y: 0, z: -1.6 },
        localDir: { x: 0, y: 0, z: 1 },
        kind: 'bullet',
        caliberMm: 20,
        radiusM: 0.16,
        seed: 33,
      },
    ]);

    // Decals attached cleanly onto fuselage/wing, ZERO decals added to transparent canopy glass!
    expect(decals.count).toBeGreaterThanOrEqual(2);
    expect(canopyMesh.children.length).toBe(0);
    // Root transform remained untouched after projection
    expect(root.position.x).toBe(120_000);
    expect(root.position.z).toBe(-55_000);
    // Verify projected vertex is in local hull coordinates (within ~15 m of origin, NOT 120,000 m!)
    const fusDecal = fuselageMesh.children.find((c) => c.name.startsWith('dmg-decal-')) as Mesh | undefined;
    expect(fusDecal).toBeDefined();
    const posAttr = fusDecal!.geometry.attributes.position!;
    const v0 = new Vector3().fromBufferAttribute(posAttr, 0);
    expect(v0.length()).toBeLessThan(12);

    decals.clear();
    expect(decals.count).toBe(0);
    expect(fuselageMesh.children.length).toBe(0);
  });
});
