import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { computeAwacsOrbits } from '../src/campaign/capZones';
import { createCampaignAtStage } from '../src/campaign/presets';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  AI_DT,
  AtcTrafficBoard,
  DEG,
  Engagement,
  QraDirector,
  Rng,
  SIM_DT,
  WingmanDirector,
  buildCampaignAirTraffic,
  computeBingoJokerKg,
  createAiLandingState,
  flatRunwayWorld,
  flatWorld,
  loadoutEffect,
  runwayFrame,
  startAirborne,
  startOnRunway,
  stepAiLanding,
  targetDataFromAircraft,
  trimThrottle,
  type AiRunwayRef,
  type BattleEnvironment,
  type GroundTarget,
} from '../src/sim';
import { wingmanKit } from './wingmanKit';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Stage 2a & Stage 4 — Airfield Ops, QRA, Seeded Patrols, AWACS & Fuel Discipline', () => {
  const weapons = weaponLibrary();
  const groundTypes = groundContent().types;
  const bikf = airfieldById('BIKF')!;
  const bikfRw = bikf.runways[0]!;
  const bikfRef: AiRunwayRef = {
    airfieldId: 'BIKF',
    name: bikf.name,
    faction: 'nato',
    operational: true,
    runway: bikfRw,
  };

  const bikfFrame = runwayFrame(bikfRw);

  it('1. Wingman executes real 6-DOF staggered runway takeoff roll after leader rolls', () => {
    const tsr2 = aircraftById('tsr2');
    const rwWorld = flatRunwayWorld(bikfRw, bikfFrame.z0);
    const { effect } = loadoutEffect(tsr2, 'clean', weapons);
    const leaderSim = startOnRunway(tsr2, rwWorld, bikfRw, { fuelKg: 9500, stores: effect });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: leaderSim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      stores: effect.stores,
      groundAt: (x, y) => rwWorld.groundHeight(x, y),
      playerAircraftId: 'tsr2',
      runways: [bikfRef],
      hostileWeapons: weapons,
    });

    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setRunways([bikfRef], 'BIKF');
    wm.setLoadout(effect.stores);
    wm.spawnOnRunway(leaderSim.state, bikfRw, { groundAt: (x, y) => rwWorld.groundHeight(x, y) });

    expect(wm.state.onTakeoffRoll).toBe(true);
    expect(wm.state.alive).toBe(true);
    const d0 = Math.hypot(wm.state.pos.x - leaderSim.state.pos.x, wm.state.pos.y - leaderSim.state.pos.y);
    expect(d0).toBeGreaterThan(20);
    expect(d0).toBeLessThan(120);

    // While leader stays stationary with brakes set, wingman holds on the runway.
    for (let i = 0; i < Math.round(3 / SIM_DT); i++) {
      wm.step(SIM_DT, leaderSim.state, eng, (x, y) => rwWorld.groundHeight(x, y), true);
    }
    expect(wm.state.onTakeoffRoll).toBe(true);
    expect(wm.state.speedMs).toBeLessThan(8);

    // Leader starts rolling -> wingman releases brakes, rotates cleanly, climbs above 150 m AGL, and hands over.
    wm.releaseTakeoffBrakes();
    for (let i = 0; i < Math.round(50 / SIM_DT); i++) {
      wm.step(SIM_DT, leaderSim.state, eng, (x, y) => rwWorld.groundHeight(x, y), true);
      eng.step(SIM_DT);
      eng.events.length = 0;
      if (!wm.state.onTakeoffRoll && wm.state.pos.z > 180) break;
    }

    expect(wm.state.alive).toBe(true);
    expect(wm.state.onTakeoffRoll).toBe(false);
    expect(wm.state.pos.z).toBeGreaterThan(150);
  });

  it('2. Both TSR-2 and MiG-29 execute full 6-DOF approach, flare, touchdown, and full-stop rollout (< 5 kt)', () => {
    const rwf = runwayFrame(bikfRw);

    for (const [id, finalSpeedMs] of [['tsr2', 95], ['mig-29', 82]] as const) {
      const spec = aircraftById(id);
      const rwWorld = flatRunwayWorld(bikfRw, bikfFrame.z0);
      // Start 9.2 km out along final approach bearing, on 3-degree glideslope
      const distOutM = 9_200;
      const startX = rwf.x0 - rwf.ux * distOutM;
      const startY = rwf.y0 - rwf.uy * distOutM;
      const startZ = rwf.z0 + distOutM * Math.tan(3 * DEG) + 30;
      const sim = startAirborne(spec, rwWorld, {
        x: startX,
        y: startY,
        altitudeMslM: startZ,
        headingRad: rwf.heading,
        speedMs: finalSpeedMs,
        fuelKg: spec.mass.fuelCapacityKg * 0.25,
      });
      const atc = new AtcTrafficBoard();
      const landing = createAiLandingState(bikfRef, 270, 0);
      landing.phase = 'final';

      const maxSteps = Math.round(160 / AI_DT);
      for (let i = 0; i < maxSteps; i++) {
        const inp = stepAiLanding(sim, landing, atc, id, i * AI_DT, (x, y) => rwWorld.groundHeight(x, y), AI_DT);
        sim.step(inp, AI_DT);
        if ((landing.phase as string) === 'parked' || sim.state.crashed) break;
      }

      expect(sim.state.crashed).toBeNull();
      expect(landing.phase).toBe('parked');
      expect(sim.state.data.weightOnWheels).toBe(true);
      expect(sim.state.data.tas).toBeLessThan(2.6);
    }
  });

  it('3. AtcTrafficBoard triggers a go-around when another aircraft occupies the landing runway', () => {
    const spec = aircraftById('mig-29');
    const rwf = runwayFrame(bikfRw);
    const rwWorld = flatRunwayWorld(bikfRw, bikfFrame.z0);
    const sim = startAirborne(spec, rwWorld, {
      x: rwf.x0 - rwf.ux * 1_600,
      y: rwf.y0 - rwf.uy * 1_600,
      altitudeMslM: rwf.z0 + 1_600 * Math.tan(3 * DEG) + 15,
      headingRad: rwf.heading,
      speedMs: 82,
      fuelKg: 1200,
    });
    const atc = new AtcTrafficBoard();
    atc.claim('BIKF', 'occupying-leader', 'runway', 10);

    const landing = createAiLandingState(bikfRef, 270, 0);
    landing.phase = 'final';
    stepAiLanding(sim, landing, atc, 'approach-2', 10.5, (x, y) => rwWorld.groundHeight(x, y), AI_DT);
    expect(landing.phase).toBe('go-around');
  });

  it('4. QraDirector supports stealth bombing before launch, IADS scramble launches, and cratered-runway suppression', () => {
    const bieg = airfieldById('BIEG')!;
    const biegRw = bieg.runways[0]!;
    const qraCfg = {
      airfieldId: 'BIEG',
      airfieldName: bieg.name,
      team: 'red' as const,
      aircraftId: 'mig-29',
      callsignPrefix: 'FULCRUM QRA',
      runway: biegRw,
      count: 2,
      operational: true,
    };

    // (a) Stealth / no IADS tracks: stays 'ready' with parked targets intact
    const qra = new QraDirector();
    const parked = qra.spawnParkedQra([qraCfg], groundTypes, () => 0);
    expect(parked).toHaveLength(2);
    expect(parked.every((p) => p.type.kind === 'aircraft' && p.qraAircraftId === 'mig-29')).toBe(true);

    const rng = new Rng(123);
    const spawned: unknown[] = [];
    const ground: GroundTarget[] = [...parked];
    const idleNotices = qra.step(1.0, 10, {
      ground,
      natoTrackPositions: [],
      sovietTrackPositions: [],
      groundAt: () => 0,
      rng,
      aircraftLookup: (id) => aircraftById(id),
      onSpawn: (sp) => spawned.push(sp),
    });
    expect(idleNotices).toHaveLength(0);
    expect(qra.getAlerts()[0]?.state).toBe('ready');

    // (b) Destroy both parked QRA aircraft before scramble -> neutralized & debrief credits 2 destroyed Soviet MiG-29s
    for (const p of parked) p.destroyed = true;
    qra.step(1.0, 11, {
      ground,
      natoTrackPositions: [],
      sovietTrackPositions: [{ x: bieg.x + 25_000, y: bieg.y, z: 5_000 }],
      groundAt: () => 0,
      rng,
      aircraftLookup: (id) => aircraftById(id),
      onSpawn: (sp) => spawned.push(sp),
    });
    expect(qra.getAlerts()[0]?.state).toBe('neutralized');
    expect(spawned).toHaveLength(0);

    const dummyPlayer = startAirborne(aircraftById('tsr2'), flatWorld(), {
      x: 0,
      y: 0,
      altitudeMslM: 500,
      headingRad: 0,
      speedMs: 200,
      fuelKg: 5000,
    });
    const report = collectCampaignSortieReport({
      mission: { id: 'm1', kind: 'AIRFIELD-STRIKE' },
      simState: dummyPlayer.state,
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: true,
      airKillsCount: 0,
      groundTargets: ground,
      airTargets: [],
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavík', x: 0, y: 0 }],
    });
    expect((report.destroyedAirIds ?? []).filter((id) => id === 'mig-29')).toHaveLength(2);

    // (c) Fresh QRA pair: Soviet IADS track near BIEG triggers 45–90 s countdown then launches airborne pair & removes apron jets
    const qraLive = new QraDirector();
    const parked2 = qraLive.spawnParkedQra([qraCfg], groundTypes, () => 0);
    const ground2: GroundTarget[] = [...parked2];
    let launches = 0;
    for (let t = 0; t < 100; t += 0.5) {
      const notices = qraLive.step(0.5, t, {
        ground: ground2,
        natoTrackPositions: [],
        sovietTrackPositions: [{ x: bieg.x + 30_000, y: bieg.y, z: 4_000 }],
        groundAt: () => 0,
        rng: new Rng(77),
        aircraftLookup: (id) => aircraftById(id),
        onSpawn: () => { launches += 1; },
      });
      if (notices.length > 0) break;
    }
    expect(launches).toBe(2);
    expect(ground2).toHaveLength(0);
    expect(qraLive.getAlerts()[0]?.state).toBe('airborne');

    // (d) Cratered runway suppresses ready QRA immediately
    const qraCrater = new QraDirector();
    const parked3 = qraCrater.spawnParkedQra([qraCfg], groundTypes, () => 0);
    const runwayType = groundTypes.find((g) => g.kind === 'runway')!;
    const crateredRw: GroundTarget = {
      uid: 'bieg-rw',
      type: runwayType,
      pos: { x: bieg.x, y: bieg.y, z: 0 },
      headingRad: 0,
      damage: 1,
      destroyed: true,
    };
    qraCrater.step(1.0, 10, {
      ground: [...parked3, crateredRw],
      natoTrackPositions: [],
      sovietTrackPositions: [{ x: bieg.x + 15_000, y: bieg.y, z: 3_000 }],
      groundAt: () => 0,
      rng,
      aircraftLookup: (id) => aircraftById(id),
      onSpawn: () => { throw new Error('Should not launch from cratered runway'); },
    });
    expect(qraCrater.getAlerts()[0]?.state).toBe('neutralized');
  });

  it('5. Seeded CAP traffic randomizes racetrack phase/fuel & externalQra avoids double-spawning, while AWACS reacts to fronts', () => {
    const campEarly = createCampaignAtStage('stage-1-200nm');
    const campMid = createCampaignAtStage('stage-3-beachhead');
    // Push northern front sharply west to test E-3A pullback
    for (const f of campMid.fronts) {
      if (f.active) f.progressPct = 85;
    }
    const awEarly = computeAwacsOrbits(campEarly);
    const awMid = computeAwacsOrbits(campMid);
    expect(awEarly.nato).not.toBeNull();
    expect(awMid.nato).not.toBeNull();
    expect(awMid.nato!.x).toBeLessThanOrEqual(awEarly.nato!.x);
    expect(awEarly.soviet).toBeNull();
    expect(awMid.soviet).not.toBeNull();

    const flights = buildCampaignAirTraffic({
      phase: 2,
      turn: 5,
      hostilitiesOpen: true,
      objectivePos: { x: 380_000, y: 60_000 },
      playerPos: { x: 0, y: 0 },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 400_000, y: 30_000 },
      sovietAirheadPos: { x: 381_000, y: 169_000 },
      sovietAirheadStage: 'fighter-ops',
      biarSovietFighterOps: true,
      seed: 42,
      externalQra: true,
      awacsOrbits: awMid,
      aircraftLookup: (id) => aircraftById(id),
    });

    expect(flights.some((f) => f.role === 'QRA Bear Intercept')).toBe(false);
    const capFlights = flights.filter((f) => f.role.includes('CAP') || f.role.includes('Interceptor'));
    expect(capFlights.length).toBeGreaterThan(0);
    for (const cf of capFlights) {
      expect(cf.initialFuelFrac).toBeGreaterThanOrEqual(0.55);
      expect(cf.initialFuelFrac).toBeLessThanOrEqual(0.95);
    }
  });

  it('6. Distance-based Joker/Bingo/diversion, [R] RTB order, empty-tank flameout, and landed exclusion from splashes', () => {
    const tsr2 = aircraftById('tsr2');
    const cap = tsr2.mass.fuelCapacityKg;
    const closeEst = computeBingoJokerKg(tsr2, { x: 25_000, y: 0, z: 3_000 }, cap * 0.8, cap, 0, [bikfRef], 'BIKF');
    const farEst = computeBingoJokerKg(tsr2, { x: 420_000, y: 100_000, z: 3_000 }, cap * 0.8, cap, 0, [bikfRef], 'BIKF');
    expect(farEst.bingoKg).toBeGreaterThan(closeEst.bingoKg);
    expect(farEst.jokerKg).toBeGreaterThan(farEst.bingoKg);

    const world = flatWorld();
    const { effect } = loadoutEffect(tsr2, 'clean', weapons);
    const opts = { x: 250_000, y: 20_000, altitudeMslM: 3_500, headingRad: Math.PI / 2, speedMs: 250, fuelKg: 9_000, stores: effect };
    const thr = trimThrottle(tsr2, world, opts);
    const player = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: player.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      stores: effect.stores,
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      runways: [bikfRef],
      hostileWeapons: weapons,
    });

    // Joker then Bingo callouts
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setRunways([bikfRef], 'BIKF');
    wm.setLoadout(effect.stores);
    wm.spawnInFormation(player.state);
    const est = computeBingoJokerKg(tsr2, wm.state.pos, 9_000, cap, effect.dragAreaM2, [bikfRef], 'BIKF');
    wm.setFuelKg(est.jokerKg - 20);
    wm.step(SIM_DT, player.state, eng, () => 0, true);
    const jokerMsg = wm.drainCallouts().map((c) => c.text).join(' ');
    expect(jokerMsg.toLowerCase()).toContain('joker');

    wm.setFuelKg(est.bingoKg - 20);
    wm.step(SIM_DT, player.state, eng, () => 0, true);
    const bingoMsg = wm.drainCallouts().map((c) => c.text).join(' ');
    expect(bingoMsg.toLowerCase()).toContain('bingo');
    expect(wm.state.order).toBe('rtb');

    // Empty tanks flame out (no 6% reserve floor) -> airborne wingman lost cleanly
    wm.setFuelKg(0.5);
    wm.step(SIM_DT, player.state, eng, () => 0, true);
    expect(wm.state.alive).toBe(false);
    expect(wm.state.condition).toBe('lost');

    // Manual [R] RTB order on fresh wingman
    const wm2 = new WingmanDirector(wingmanKit('tsr2'));
    wm2.setRunways([bikfRef], 'BIKF');
    wm2.spawnInFormation(player.state);
    const ack = wm2.issueOrder('rtb', eng, true);
    expect(ack.toLowerCase()).toContain('keflavik');
    expect(wm2.state.order).toBe('rtb');

    // Landed AI target is excluded from splashed OOB losses
    const migSpec = aircraftById('mig-29');
    const red = eng.addTarget(
      targetDataFromAircraft(migSpec, 420, 'FULCRUM 1'),
      { px: 0, py: 0, headingRad: 0, legM: 40_000, turnRadiusM: 4_000, z: 3_000, right: true },
      0,
      'red',
    );
    red.landed = true;
    red.down = true;
    const deb = collectCampaignSortieReport({
      mission: { id: 'm2', kind: 'FIGHTER-SWEEP' },
      simState: player.state,
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: false,
      airKillsCount: 0,
      groundTargets: [],
      airTargets: eng.targets,
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavík', x: 0, y: 0 }],
    });
    expect(deb.destroyedAirIds).not.toContain('mig-29');
  });
});
