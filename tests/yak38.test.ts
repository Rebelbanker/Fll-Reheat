import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { targetLibrary } from '../src/data/targets';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, SIM_DT, YAK38_FIGHTER_SPEC, createFighterAi, flatWorld, neutralInput, resolveLoadout,
  startAirborne, stepFighterAi, trimThrottle, type BattleEnvironment, type GroundTarget,
} from '../src/sim';

const EMPTY_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Yakovlev Yak-38M Forger — historical flight model, armaments & carrier-defense dogfight AI', () => {
  const yak = aircraftById('yak-38');
  const f4j = aircraftById('f-4j');
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();
  const world = flatWorld();

  it('matches researched 1986 Yak-38M specs (high wing loading, non-afterburning, R-60M AA-8 Aphid loadout)', () => {
    const yakWingLoading = yak.mass.referenceMassKg / yak.geometry.wingAreaM2;
    const f4WingLoading = f4j.mass.referenceMassKg / f4j.geometry.wingAreaM2;
    expect(yak.geometry.wingAreaM2).toBe(18.5);
    expect(yakWingLoading).toBeGreaterThan(500);
    expect(yakWingLoading).toBeGreaterThan(f4WingLoading + 100);
    expect(yak.propulsion.dryThrustSeaLevelN).toBe(66700);
    expect(yak.propulsion.reheatThrustSeaLevelN).toBe(yak.propulsion.dryThrustSeaLevelN); // no afterburner
    expect(yak.limits.machMax).toBeLessThanOrEqual(0.95);

    const r60m = weapons.get('r-60m');
    expect(r60m).toBeDefined();
    expect(r60m!.physical.massKg).toBeCloseTo(43.5, 1);
    expect(r60m!.warhead!.totalMassKg).toBeCloseTo(3.5, 1);
    expect(r60m!.seeker!.gimbalDeg).toBe(20);

    // CAP loadout resolves 2x R-60M cleanly
    const resolved = resolveLoadout(yak.loadouts![0]!, yak.stations!, weapons);
    expect(resolved.filter((c) => c.weapon.id === 'r-60m')).toHaveLength(2);

    // Practice Quick Start target validates cleanly
    const tgt = targetLibrary().get('yak-38');
    expect(tgt).toBeDefined();
    expect(tgt!.kind).toBe('fighter');
  });

  it('TSR-2 easily outruns Yak-38M in level flight (Yak-38 stays strictly subsonic)', () => {
    const opts = { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 220, fuelKg: 2000 };
    const simYak = startAirborne(yak, world, { ...opts, throttle: 1.0 });
    const simTsr = startAirborne(tsr2, world, { ...opts, fuelKg: 6000, throttle: 1.0 });

    for (let i = 0; i < Math.round(35 / SIM_DT); i++) {
      simYak.step({ ...neutralInput(), throttle: 1.0, gearDown: false, flapSetting: 0, assist: true });
      simTsr.step({ ...neutralInput(), throttle: 1.0, gearDown: false, flapSetting: 0, assist: true });
    }
    // Yak-38M stays subsonic (< Mach 0.94); TSR-2 surges far ahead supersonically
    expect(simYak.state.data.mach).toBeLessThan(0.94);
    expect(simTsr.state.data.mach).toBeGreaterThan(1.05);
    expect(simTsr.state.data.tas - simYak.state.data.tas).toBeGreaterThan(75);
  });

  it('F-4J Phantom II decisively out-dogfights Yak-38M in a sustained hard turn (turn rate & specific energy)', () => {
    const startOpts = { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 225 };
    const simYak = startAirborne(yak, world, { ...startOpts, fuelKg: 1800, throttle: 1.0 });
    const simF4 = startAirborne(f4j, world, { ...startOpts, fuelKg: 4200, throttle: 1.0 });

    const runSustainedTurn = (sim: ReturnType<typeof startAirborne>) => {
      let totalTurnRad = 0;
      let prevHdg = sim.state.data.heading;
      const g = 9.80665;
      const startEnergyM = sim.state.pos.z + (sim.state.data.tas * sim.state.data.tas) / (2 * g);
      for (let i = 0; i < Math.round(18 / SIM_DT); i++) {
        // Coordinated 72 deg bank level sustained turn, pulling to hold altitude / high sustained G
        const bankErr = 1.25 - sim.state.data.roll;
        const rollCmd = Math.max(-1, Math.min(1, bankErr * 1.6));
        const pitchCmd = Math.abs(sim.state.data.roll) > 0.75
          ? Math.max(0.25, Math.min(1.0, 0.72 - sim.state.data.gamma * 2.2))
          : 0.05;
        sim.step({ ...neutralInput(), throttle: 1.0, roll: rollCmd, pitch: pitchCmd, gearDown: false, flapSetting: 0, assist: true });
        let dh = sim.state.data.heading - prevHdg;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        totalTurnRad += Math.abs(dh);
        prevHdg = sim.state.data.heading;
      }
      const endEnergyM = sim.state.pos.z + (sim.state.data.tas * sim.state.data.tas) / (2 * g);
      return {
        totalTurnDeg: (totalTurnRad * 180) / Math.PI,
        deltaEnergyM: endEnergyM - startEnergyM,
        endTas: sim.state.data.tas,
      };
    };

    const yakTurn = runSustainedTurn(simYak);
    const f4Turn = runSustainedTurn(simF4);
    // F-4J (twin afterburning J79s + 49.2 m2 wing) turns significantly tighter AND retains far more specific energy than the Yak-38M!
    expect(f4Turn.totalTurnDeg).toBeGreaterThan(yakTurn.totalTurnDeg + 25);
    expect(f4Turn.deltaEnergyM).toBeGreaterThan(yakTurn.deltaEnergyM + 400);
  });

  it('carrier-tethered Yak-38M stays on CAP far from Kiev, intercepts inside 28 NM, and RTBs on bingo or leash', () => {
    const kievPos = { x: 200_000, y: 0, z: 0 };
    const ai = createFighterAi({ x: 195_000, y: 4000, z: 3500 }, 0, 185, kievPos, true, YAK38_FIGHTER_SPEC, aircraftById('yak-38'));

    // Player 50 NM (92 km) west of Kiev -> Forger stays on CAP (no onboard radar, outside Kiev's 28 NM umbrella)
    stepFighterAi(ai, {
      dt: 0.1, hostilitiesOpen: true,
      playerPos: { x: 108_000, y: 0, z: 4000 }, playerVel: { x: 250, y: 0, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: kievPos,
      missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1.0,
    });
    expect(ai.mode).toBe('cap');

    // Player enters within 20 NM (37 km) of Kiev -> Kiev GCI vectors Forger to intercept!
    const kievVector = {
      targetId: 'player', targetName: 'TSR-2', isPlayer: true,
      targetPos: { x: 163_000, y: 0, z: 4000 }, targetVel: { x: 250, y: 0, z: 0 }, interceptPos: { x: 170_000, y: 0, z: 4000 },
      detectedByName: 'Kiev', radarName: 'Top Sail', fresh: true, intruderDistFromAnchorM: 37_000,
    };
    stepFighterAi(ai, {
      gciVector: kievVector,
      dt: 0.1, hostilitiesOpen: true,
      playerPos: { x: 163_000, y: 0, z: 4000 }, playerVel: { x: 250, y: 0, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: kievPos,
      missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1.0,
    });
    expect(ai.mode).toBe('intercept');

    // Drag Forger past its 37 NM carrier leash -> breaks off to RTB to Kiev!
    ai.pos.x = kievPos.x - 75_000;
    stepFighterAi(ai, {
      dt: 0.1, hostilitiesOpen: true,
      playerPos: { x: kievPos.x - 78_000, y: 0, z: 4000 }, playerVel: { x: -250, y: 0, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: kievPos,
      missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1.0,
    });
    expect(ai.mode).toBe('rtb');

    // Reset near carrier but drop fuel to VTOL bingo (520 kg) -> RTB!
    ai.pos.x = kievPos.x - 10_000;
    ai.fuelKg = 520;
    stepFighterAi(ai, {
      dt: 0.1, hostilitiesOpen: true,
      playerPos: { x: kievPos.x - 14_000, y: 0, z: 3500 }, playerVel: { x: 200, y: 0, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: kievPos,
      missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1.0,
    });
    expect(ai.mode).toBe('rtb');
  });

  it('launches real R-60M (AA-8 Aphid) IR missiles in combat inside envelope and holds fire in peacetime', () => {
    const opts = { x: 0, y: 3000, altitudeMslM: 3500, headingRad: 0, speedMs: 210, fuelKg: 5000 };
    const thr = trimThrottle(f4j, world, opts);
    const sim = startAirborne(f4j, world, { ...opts, throttle: thr });

    const eng = new Engagement({
      env: EMPTY_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerDamage: f4j.damage,
      playerEngineCount: 2,
      playerAircraftId: 'f-4j',
      hostileWeapons: weapons,
      hostilitiesOpen: false, // Peacetime first!
      seed: 11,
    });
    const kievType = groundContent().types.find((t) => t.id === 'ship-kiev')!;
    const kiev: GroundTarget = { uid: 'kpug-kiev', type: kievType, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([kiev]);

    // Spawn Yak-38M dead astern 2.5 km behind player heading north (ideal R-60M shot if hostile!)
    eng.addTarget(
      {
        id: 'yak-38', name: 'FORGER 1 (Yak-38M)', airframe: yak, signatures: yak.signatures!, power: { power: 0.9, reheat: 0 },
        cruiseMs: 210, speedKias: 340, damage: yak.damage, enginesM: yak.visual?.exhaustM,
      },
      { px: 0, py: 500, headingRad: 0, legM: 20_000, turnRadiusM: 3000, z: 3500, right: true },
      10_000,
      'red',
    );
    // Align Yak-38M directly behind player at 2.4 km
    const forger = eng.targets[0]!;
    forger.fighterAi!.pos = { x: 0, y: 600, z: 3500 };
    forger.fighterAi!.headingRad = 0;
    forger.fighterAi!.missileCooldownS = 0;

    // 1. Peacetime Turn 1: MUST hold fire!
    for (let i = 0; i < 60; i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
    }
    expect(eng.events.some((e) => e.kind === 'enemyMissileLaunch')).toBe(false);

    // 2. Hostilities open: Forger locks IR seeker and fires an R-60M (AA-8 Aphid)!
    eng.hostilitiesOpen = true;
    forger.fighterAi!.pos = { x: sim.state.pos.x, y: sim.state.pos.y - 2200, z: sim.state.pos.z };
    forger.fighterAi!.headingRad = 0;
    forger.fighterAi!.missileCooldownS = 0;
    for (let i = 0; i < 60; i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
    }
    const launches = eng.events.filter((e) => e.kind === 'enemyMissileLaunch');
    expect(launches.length).toBeGreaterThanOrEqual(1);
    expect(launches[0]!.weapon).toContain('R-60M');
    expect(eng.missiles.some((m) => m.team === 'red' && m.weapon.id === 'r-60m')).toBe(true);
    expect(forger.fighterAi!.missilesLeft).toBe(1);
  });
});
