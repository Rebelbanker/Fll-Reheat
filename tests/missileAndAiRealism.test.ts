import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement,
  MIG23_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  SIM_DT,
  attitudeFromEuler,
  createFighterAi,
  evaluateMissileWez,
  flatWorld,
  selectFighterTarget,
  startAirborne,
  stepFighterAi,
  targetDataFromAircraft,
  type BattleEnvironment,
  type LosTerrain,
  type Vec3,
} from '../src/sim';
import { resolveLoadout } from '../src/sim/weapons';
import { segmentIntersectsBox } from '../src/sim/combat/combatGuidance';

const CLEAR_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.2, y: 0.2, z: 0.95 },
};

describe('AA missile fuzing, Sky Flash warhead, and terminal PN guidance', () => {
  const weapons = weaponLibrary();
  const world = flatWorld();
  const tsr2 = aircraftById('tsr2');
  const f4j = aircraftById('f-4j');
  const mig23Spec = aircraftById('mig-23mld');
  const mig29Spec = aircraftById('mig-29');

  it('prevents high-Mach tunneling through thin wings via exact swept segment-vs-box intersection', () => {
    const wingBox: [[number, number, number], [number, number, number]] = [[-2, -6, -0.2], [1, -1, 0.2]];
    // Fast Mach 4 missile moving 14 m in one 10 ms tick straight across the 0.4 m thick wing
    const hitT = segmentIntersectsBox(wingBox, { x: -0.5, y: -3.5, z: -7.0 }, { x: -0.5, y: -3.5, z: 7.0 });
    expect(hitT).not.toBeNull();
    expect(hitT!).toBeCloseTo(0.4857, 3);
  });

  it('gives Sky Flash realistic annular fragmentation (not 1 single fragment) and reliably destroys/cripples head-on MiG-29', () => {
    const sf = weapons.get('skyflash')!;
    expect(sf.warhead!.fragments.count).toBeGreaterThanOrEqual(800);

    const lo = {
      id: 'bvr',
      name: 'BVR',
      blurb: '',
      stores: [{ station: 'pylon-li', weapon: 'skyflash' }],
    };
    const stores = resolveLoadout(lo, f4j.stations!, weapons);
    const sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 6000, headingRad: Math.PI / 2, speedMs: 320, fuelKg: 5000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures ?? null,
      playerStoresRcsM2: 0.5,
      stores,
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: false,
      playerAircraftId: 'f-4j',
      seed: 13,
    });

    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1'),
      { px: 16_000, py: 0, headingRad: -Math.PI / 2, legM: 100_000, turnRadiusM: 3000, z: 6000, right: true },
      50_000,
      'red',
    );
    mig.fighterAi = null; // steady head-on target without CAP orbit or chaff spoofing

    eng.selectNext();
    eng.designateNext(true);
    eng.radar.selectedId = mig.id;
    eng.radar.lockSelected();

    let fired = false;
    let burstHit = false;
    const evLog: unknown[] = [];
    for (let i = 0; i < Math.round(25 / SIM_DT); i++) {
      sim.state.pos.x += sim.state.vel.x * SIM_DT;
      eng.syncPlayer(sim.state, 0.5);
      eng.step(SIM_DT);
      if (!fired && eng.radar.isIlluminating(mig.id)) {
        expect(eng.fire().ok).toBe(true);
        fired = true;
      }
      for (const ev of eng.events.splice(0)) {
        evLog.push(ev);
        if (ev.kind === 'burst' && ev.targetId === mig.id) burstHit = true;
      }
      if (burstHit) break;
    }
    expect(fired).toBe(true);
    expect(burstHit, JSON.stringify(evLog)).toBe(true);
    expect(mig.damage!.destroyed || mig.limp !== null || mig.fall !== null).toBe(true);
  });

  it('triggers unarmed kinetic impact instead of ghosting through an airframe at point-blank range', () => {
    const lo = { id: 'ir', name: 'IR', blurb: '', stores: [{ station: 'pylon-li', weapon: 'aim-9l' }] };
    const stores = resolveLoadout(lo, f4j.stations!, weapons);
    const sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 5000, headingRad: Math.PI / 2, speedMs: 300, fuelKg: 4000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures ?? null,
      playerStoresRcsM2: 0,
      stores,
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: false,
      playerAircraftId: 'f-4j',
      seed: 5,
    });
    // Target sitting directly 25 m ahead of the missile rail (before 0.5 s arming timer expires!)
    const target = eng.addTarget(
      targetDataFromAircraft(mig23Spec, 300, 'FLOGGER 1'),
      { px: 28, py: 0, headingRad: Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 5000, right: true },
      15_000,
      'red',
    );
    // The missile leaves the left inboard pylon, 2.2 m left of and 1.2 m below the player: put the target squarely in its path.
    target.fighterAi!.pos = { x: 28, y: 2.2, z: 4999 };
    target.fighterAi!.headingRad = Math.PI / 2;

    eng.selectNext();
    eng.designateNext(true);
    expect(eng.fire().ok).toBe(true);

    let kineticOutcome = false;
    for (let i = 0; i < 40; i++) {
      sim.state.pos.x += sim.state.vel.x * SIM_DT;
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
      if (eng.events.some((e) => e.kind === 'miss' && e.reason.includes('kinetic impact'))) {
        kineticOutcome = true;
        break;
      }
    }
    expect(kineticOutcome).toBe(true);
  });

  it('catches crossing targets smoothly with AIM-9L and checks player TSR-2 airframe boxes (not just CG sphere)', () => {
    const lo = { id: 'ir', name: 'IR', blurb: '', stores: [{ station: 'pylon-li', weapon: 'aim-9l' }] };
    const stores = resolveLoadout(lo, f4j.stations!, weapons);
    const sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 5000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 4000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures ?? null,
      playerStoresRcsM2: 0,
      stores,
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: false,
      playerAircraftId: 'f-4j',
      seed: 21,
    });
    // Crossing MiG-23MLD 2.8 km ahead moving North at 260 m/s
    const mig = eng.addTarget(
      targetDataFromAircraft(mig23Spec, 360, 'FLOGGER 1'),
      { px: 2_800, py: -200, headingRad: 0, legM: 40_000, turnRadiusM: 3000, z: 5000, right: true },
      20_000,
      'red',
    );
    mig.fighterAi!.pos = { x: 2_800, y: -200, z: 5000 };
    mig.fighterAi!.headingRad = 0;

    eng.selectNext();
    eng.designateNext(true);
    let fired = false;
    let burst = false;
    for (let i = 0; i < Math.round(14 / SIM_DT); i++) {
      sim.state.pos.x += sim.state.vel.x * SIM_DT;
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
      if (!fired && eng.rail?.state.mode === 'tracking') {
        expect(eng.fire().ok).toBe(true);
        fired = true;
      }
      if (eng.events.some((e) => e.kind === 'burst' && e.targetId === mig.id)) {
        burst = true;
        break;
      }
    }
    expect(fired).toBe(true);
    expect(burst).toBe(true);

    // Player TSR-2 wing/nose box hit check: enemy R-60M sweeping across the player's nose/tail (12 m from CG, outside old 8 m sphere!)
    const simTsr = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 5000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const engP = new Engagement({
      env: CLEAR_ENV,
      player: simTsr.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerDamage: tsr2.damage,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 9,
    });
    const attacker = engP.addTarget(
      targetDataFromAircraft(mig29Spec, 380, 'FULCRUM 2'),
      { px: -1_800, py: 12, headingRad: Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 5000, right: true },
      15_000,
      'red',
    );
    attacker.fighterAi!.pos = { x: -1_800, y: 12, z: 5000 };
    attacker.fighterAi!.headingRad = Math.PI / 2;
    attacker.fighterAi!.speedMs = 340;
    attacker.fighterAi!.missileCooldownS = 0;
    attacker.fighterAi!.shotAcquireS = 1.5;
    attacker.fighterAi!.bvrMissilesLeft = 0; // force close-in R-73 IR shot against offset wing/tail box!
    let playerBurst = false;
    const pEvLog: unknown[] = [];
    for (let i = 0; i < Math.round(10 / SIM_DT); i++) {
      simTsr.state.pos.x += simTsr.state.vel.x * SIM_DT;
      engP.syncPlayer(simTsr.state, 0);
      engP.step(SIM_DT);
      for (const ev of engP.events.splice(0)) {
        pEvLog.push(ev);
        if (ev.kind === 'burst' && ev.targetId === 'me') playerBurst = true;
      }
      if (playerBurst) break;
    }
    expect(playerBurst, JSON.stringify(pEvLog)).toBe(true);
  });
});

describe('Realistic multi-target enemy fighter acquisition, dynamic WEZ, F-pole crank, and cannon lead', () => {
  const weapons = weaponLibrary();
  const world = flatWorld();
  const tsr2 = aircraftById('tsr2');
  const lightningSpec = aircraftById('lightning-f6');
  const mig29Spec = aircraftById('mig-29');

  it('acquires and switches cleanly among player and friendly aircraft using real sensors (no terrain wallhack)', () => {
    const ridge: LosTerrain = {
      heightAt: (x, _y) => (Math.abs(x - 10_000) < 2_500 ? 3_500 : 10),
    };
    const mig = createFighterAi({ x: 25_000, y: 0, z: 4_500 }, -Math.PI / 2, 320, { x: 25_000, y: 0, z: 4_500 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));

    // Player hidden behind 3,500 m mountain ridge at x=0, z=400; friendly Lightning visible at x=5000, z=5000!
    const sel = selectFighterTarget(
      mig,
      [
        {
          id: 'me',
          name: 'TSR-2',
          pos: { x: 0, y: 0, z: 400 },
          vel: { x: 300, y: 0, z: 0 },
          inReheat: false,
          rcsM2: 6,
          ecmDb: 0,
          isFighter: false,
          isPlayer: true,
          isHighValue: true,
        },
        {
          id: 'lightning-1',
          name: 'SWORD 1',
          pos: { x: 14_000, y: 500, z: 4_800 },
          vel: { x: 320, y: 0, z: 0 },
          inReheat: true,
          rcsM2: 5.5,
          ecmDb: 0,
          isFighter: true,
          isPlayer: false,
          isHighValue: false,
        },
      ],
      {
        hostilitiesOpen: true,
        gciVector: null, // GCI currently has no track
        los: ridge,
        groundAt: (x, y) => ridge.heightAt(x, y),
      },
    );
    expect(sel).not.toBeNull();
    expect(sel!.candidate.id).toBe('lightning-1');
  });

  it('holds fire on futile low-alt tail chases and engages high-Pk head-on baskets with F-pole crank', () => {
    // 1. Futile low-alt tail chase: MiG-29 at 8 km behind a Mach 1.2 TSR-2 pulling away -> WEZ refuses R-27R!
    const chaseWez = evaluateMissileWez({
      weaponId: 'r-27r',
      isSarh: true,
      shooterPos: { x: 0, y: 0, z: 200 },
      shooterVel: { x: 300, y: 0, z: 0 },
      shooterFwd: { x: 1, y: 0, z: 0 },
      shooterG: 1.0,
      targetPos: { x: 20_000, y: 0, z: 200 },
      targetVel: { x: 400, y: 0, z: 0 },
      targetInReheat: true,
    });
    expect(chaseWez.inEnvelope && chaseWez.pkScore >= 0.45).toBe(false);

    // 2. High-altitude head-on basket: MiG-29 fires R-27R then cranks off-axis (F-pole) while illuminating!
    const mig = createFighterAi({ x: 20_000, y: 0, z: 6_500 }, -Math.PI / 2, 360, { x: 20_000, y: 0, z: 6_500 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    let launched = false;
    let crankHeadingRad = -Math.PI / 2;
    for (let i = 0; i < 65; i++) {
      const out = stepFighterAi(mig, {
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { x: i * 30, y: 0, z: 6_500 },
        playerVel: { x: 300, y: 0, z: 0 },
        playerInReheat: false,
        playerAlive: true,
        playerRcsM2: 6.5,
        playerEcmDb: 0,
        carrierPos: null,
        sarhMissileInFlight: launched,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      if (out.launchMissile) launched = true;
      if (launched) crankHeadingRad = mig.headingRad;
    }
    expect(launched).toBe(true);
    // Heading should have cranked away from pure dead-west (-PI/2 = -1.5708) while holding illumination
    expect(Math.abs(crankHeadingRad - (-Math.PI / 2))).toBeGreaterThan(0.12);
  });

  it('executes realistic multi-target Engagement where red pair deconflicts player & Lightning escort and fixed cannon lead hits', () => {
    const sim = startAirborne(tsr2, world, { x: -16_000, y: 0, altitudeMslM: 5_000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
      seed: 17,
    });

    const escort = eng.addTarget(
      targetDataFromAircraft(lightningSpec, 420, 'SWORD 1'),
      { px: -12_000, py: 3_500, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 5_400, right: true },
      20_000,
      'blue',
      { escortPlayer: true, weaponIdOverride: 'aim-9l' },
    );
    escort.fighterAi!.pos = { x: -12_000, y: 3_500, z: 5_400 };
    escort.fighterAi!.headingRad = Math.PI / 2;

    const r1 = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 400, 'FULCRUM 1'),
      { px: 4_000, py: -500, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 5_200, right: true },
      20_000,
      'red',
    );
    const r2 = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 400, 'FULCRUM 2'),
      { px: 4_600, py: 3_200, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 5_200, right: true },
      20_000,
      'red',
    );
    r1.fighterAi!.pos = { x: 4_000, y: -500, z: 5_200 };
    r1.fighterAi!.headingRad = -Math.PI / 2;
    r2.fighterAi!.pos = { x: 4_600, y: 3_200, z: 5_200 };
    r2.fighterAi!.headingRad = -Math.PI / 2;

    for (let i = 0; i < 40; i++) {
      sim.state.pos.x += sim.state.vel.x * 0.1;
      eng.syncPlayer(sim.state, 1.0);
      eng.step(0.1);
    }
    const targetsChosen = new Set([r1.fighterAi!.targetId, r2.fighterAi!.targetId]);
    expect(targetsChosen.size).toBe(2);
    expect(targetsChosen.has('me')).toBe(true);
    expect(targetsChosen.has(escort.id)).toBe(true);

    // Fixed relative-velocity nose cannon lead test: shooter behind & closing on steady target at 480 m fires shells accurately
    const shooter = createFighterAi({ x: 0, y: 0, z: 3_000 }, Math.PI / 2, 290, { x: 0, y: 0, z: 3_000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    shooter.mode = 'dogfight';
    shooter.missilesLeft = 0;
    shooter.bvrMissilesLeft = 0;
    const shells: Array<{ pos: Vec3; vel: Vec3 }> = [];
    for (let i = 0; i < 20; i++) {
      const tPos = { x: 480 + i * 0.05 * 220, y: 0, z: 3_000 };
      const out = stepFighterAi(shooter, {
        dt: 0.05,
        hostilitiesOpen: true,
        playerPos: tPos,
        playerVel: { x: 220, y: 0, z: 0 },
        playerInReheat: false,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      shells.push(...out.fireGunShells);
    }
    expect(shells.length).toBeGreaterThan(0);
    // Shells must travel faster than target along +x and stay tightly on the boresight vector
    const s0 = shells[0]!;
    expect(s0.vel.x).toBeGreaterThan(800);
    expect(Math.abs(s0.vel.y)).toBeLessThan(35);
  });
});
