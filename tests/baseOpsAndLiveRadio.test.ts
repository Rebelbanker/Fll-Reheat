import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  AtcTrafficBoard,
  Engagement,
  RadioChatterDirector,
  Rng,
  SIM_DT,
  baseTrafficInitialPose,
  createAiBaseTrafficState,
  flatRunwayWorld,
  flatWorld,
  loadoutEffect,
  runwayFrame,
  startAirborne,
  startOnRunway,
  stepAiBaseTraffic,
  targetDataFromAircraft,
  type AiRunwayRef,
  type BattleEnvironment,
  type CombatEvent,
  type GroundTarget,
} from '../src/sim';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Phase 3 — Visual-Range QRA Launches, ATO Base Traffic & Live Radio/ATC', () => {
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
  const bieg = airfieldById('BIEG')!;
  const biegRw = bieg.runways[0]!;
  const biegRef: AiRunwayRef = {
    airfieldId: 'BIEG',
    name: bieg.name,
    faction: 'soviet',
    operational: true,
    runway: biegRw,
  };

  const qraScrambleCases: ReadonlyArray<{ label: string; afId: 'BIKF' | 'BIEG' | 'BIHN'; team: 'blue' | 'red'; acId: string; cs: string }> = [
    { label: 'BIKF Lightning F.6', afId: 'BIKF', team: 'blue', acId: 'lightning-f6', cs: 'LIGHTNING QRA' },
    { label: 'BIEG MiG-29', afId: 'BIEG', team: 'red', acId: 'mig-29', cs: 'FULCRUM QRA' },
    { label: 'BIHN MiG-23MLD', afId: 'BIHN', team: 'red', acId: 'mig-23mld', cs: 'FLOGGER QRA' },
  ];

  for (const c of qraScrambleCases) {
    it(`1. Visual-range QRA scramble executes real 6-DOF runway takeoff roll with ATC (${c.label})`, () => {
      const af = airfieldById(c.afId)!;
      const rw = af.runways[0]!;
      const rwf = runwayFrame(rw);
      const rwWorld = flatRunwayWorld(rw, rwf.z0);
      const tsr2 = aircraftById('tsr2');
      const { effect } = loadoutEffect(tsr2, 'clean', weapons);
      // Park player 5 km abeam threshold (within 28 km visual QRA range, NOT obstructing the runway centerline)
      const playerSim = startAirborne(tsr2, rwWorld, {
        x: rwf.x0 - rwf.uy * 5_000,
        y: rwf.y0 + rwf.ux * 5_000,
        altitudeMslM: rwf.z0 + 1_200,
        headingRad: rwf.heading,
        speedMs: 220,
        fuelKg: 9000,
        stores: effect,
      });
      const eng = new Engagement({
        env: FLAT_ENV,
        player: playerSim.state,
        playerSignatures: tsr2.signatures ?? null,
        playerStoresRcsM2: effect.rcsM2,
        stores: effect.stores,
        groundAt: (x, y) => rwWorld.groundHeight(x, y),
        playerAircraftId: 'tsr2',
        runways: [{
          airfieldId: af.id,
          name: af.name,
          faction: c.team === 'blue' ? 'nato' : 'soviet',
          operational: true,
          runway: rw,
        }],
        hostileWeapons: weapons,
        seed: 777,
      });

      // Add an opposing radar + track so NATO/Soviet IADS detects an intruder within ALERT_RADIUS_M (165 km) and orders a QRA scramble
      if (c.team === 'blue') {
        const awacsSpec = aircraftById('e-3a');
        const su27Spec = aircraftById('su-27s');
        eng.addTarget(
          targetDataFromAircraft(awacsSpec, 290, 'MAGIC 01'),
          { px: rwf.x0, py: rwf.y0 + 15_000, headingRad: 0, legM: 40_000, turnRadiusM: 5_000, z: 8_000, right: true },
          0,
          'blue',
        );
        eng.addTarget(
          targetDataFromAircraft(su27Spec, 420, 'FLANKER 9'),
          { px: rwf.x0 + 45_000, py: rwf.y0, headingRad: -Math.PI / 2, legM: 60_000, turnRadiusM: 4_000, z: 4_500, right: true },
          0,
          'red',
        );
      } else {
        const ewrType = groundTypes.find((g) => g.id === 'ewr-spoon-rest') ?? groundTypes.find((g) => g.kind === 'radar')!;
        eng.strike.addGround([{
          uid: `red-ewr-${af.id}`,
          type: ewrType,
          pos: { x: af.x + 300, y: af.y + 300, z: rwf.z0 },
          headingRad: 0,
          damage: 0,
          destroyed: false,
        }]);
      }

      eng.initQra([{
        airfieldId: af.id,
        airfieldName: af.name,
        team: c.team,
        aircraftId: c.acId,
        callsignPrefix: c.cs,
        runway: rw,
        count: 2,
        operational: true,
      }], groundTypes, { aircraftLookup: (id) => aircraftById(id) });

      const takeoffEvents: CombatEvent[] = [];
      const qraTargets: Set<string> = new Set();
      let scrambled = false;
      let bothHandedOver = false;
      for (let t = 0; t < 185; t += SIM_DT) {
        eng.step(SIM_DT);
        for (const ev of eng.events.splice(0)) {
          if (ev.kind === 'aiTakeoff') {
            takeoffEvents.push(ev);
            qraTargets.add(ev.targetId);
          }
          if (ev.kind === 'qraScramble') scrambled = true;
        }
        if (scrambled && qraTargets.size === 2) {
          const qs = eng.targets.filter((tg) => qraTargets.has(tg.id));
          if (qs.length === 2 && !qs[0]!.takeoff && !qs[1]!.takeoff) {
            bothHandedOver = true;
            break;
          }
        }
      }

      const qs = eng.targets.filter((tg) => qraTargets.has(tg.id));
      expect(scrambled, `${c.acId} @ ${af.id} should scramble`).toBe(true);
      expect(takeoffEvents.length, `${c.acId} @ ${af.id} should emit aiTakeoff for both QRA jets`).toBe(2);
      expect(bothHandedOver, `${c.acId} @ ${af.id} should rotate, climb & hand over to fighterAi`).toBe(true);
      expect(qs[0]!.down).toBe(false);
      expect(qs[1]!.down).toBe(false);
      expect(qs[0]!.entity.pos.z).toBeGreaterThan(rwf.z0 + 120);
      expect(eng.atc.occupantOf(af.id, eng.time)).toBeNull();
    }, 15_000);
  }

  it('1b. Distant QRA scramble (> 28 km) still spawns airborne climbout directly without runway roll', () => {
    const rwf = runwayFrame(bikfRw);
    const rwWorld = flatRunwayWorld(bikfRw, rwf.z0);
    const tsr2 = aircraftById('tsr2');
    const farPlayer = startAirborne(tsr2, rwWorld, {
      x: rwf.x0 + 85_000,
      y: rwf.y0,
      altitudeMslM: 3_000,
      headingRad: 0,
      speedMs: 220,
      fuelKg: 9000,
    });
    const engFar = new Engagement({
      env: FLAT_ENV,
      player: farPlayer.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => rwWorld.groundHeight(x, y),
      playerAircraftId: 'tsr2',
      runways: [bikfRef],
      hostileWeapons: weapons,
    });
    const ewrNato = groundTypes.find((g) => g.kind === 'radar' && g.faction === 'nato')!;
    engFar.strike.addGround([{
      uid: 'far-bikf-radome',
      type: ewrNato,
      pos: { x: bikf.x + 200, y: bikf.y + 200, z: rwf.z0 },
      headingRad: 0,
      damage: 0,
      destroyed: false,
    }]);
    engFar.addTarget(
      targetDataFromAircraft(aircraftById('su-27s'), 420, 'FLANKER 8'),
      { px: rwf.x0 + 45_000, py: rwf.y0, headingRad: -Math.PI / 2, legM: 60_000, turnRadiusM: 4_000, z: 4_500, right: true },
      0,
      'red',
    );
    engFar.initQra([{
      airfieldId: 'BIKF',
      airfieldName: bikf.name,
      team: 'blue',
      aircraftId: 'lightning-f6',
      callsignPrefix: 'LIGHTNING QRA',
      runway: bikfRw,
      count: 2,
      operational: true,
    }], groundTypes, { aircraftLookup: (id) => aircraftById(id) });

    let farScrambled = false;
    const farQraIds: string[] = [];
    for (let t = 0; t < 115; t += SIM_DT) {
      engFar.step(SIM_DT);
      for (const ev of engFar.events.splice(0)) {
        if (ev.kind === 'qraScramble') farScrambled = true;
      }
      if (farScrambled) {
        for (const tg of engFar.targets) {
          if (tg.data.id === 'lightning-f6') farQraIds.push(tg.id);
        }
        break;
      }
    }
    expect(farScrambled).toBe(true);
    expect(farQraIds.length).toBe(2);
    expect(engFar.targets.find((tg) => tg.id === farQraIds[0])!.takeoff).toBeNull();
  }, 15_000);

  it('2. Visual-range ATO arrival executes 3-degree final, ATC go-around on late runway incursion, flare, rollout, and turnaround', () => {
    const rwf = runwayFrame(bikfRw);
    const rwWorld = flatRunwayWorld(bikfRw, rwf.z0);
    const c141 = aircraftById('c-141b');
    const tsr2 = aircraftById('tsr2');

    // Start player abeam runway (runway CLEAR) so REACH 41 is cleared straight-in on final
    const playerSim = startAirborne(tsr2, rwWorld, {
      x: rwf.x0 - rwf.uy * 3_500,
      y: rwf.y0 + rwf.ux * 3_500,
      altitudeMslM: rwf.z0 + 400,
      headingRad: rwf.heading,
      speedMs: 200,
      fuelKg: 8000,
    });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: playerSim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => rwWorld.groundHeight(x, y),
      playerAircraftId: 'tsr2',
      runways: [bikfRef],
      hostileWeapons: weapons,
    });

    const reach = eng.addTarget(
      targetDataFromAircraft(c141, 260, 'REACH 41'),
      { px: rwf.x0 - rwf.ux * 9_500, py: rwf.y0 - rwf.uy * 9_500, headingRad: rwf.heading, legM: 40_000, turnRadiusM: 4_000, z: rwf.z0 + 500, right: true },
      20_000,
      'blue',
      { baseOps: { airfieldId: 'BIKF', mode: 'arrival', startDelayS: 0 } },
    );

    const approachNotices: string[] = [];
    let enteredFinal = false;
    let wentAround = false;
    let landed = false;

    // Fly approach until REACH 41 is cleared on final inside ~4 km, THEN occupy the runway -> triggers ATC go-around inside 2.5 km!
    for (let t = 0; t < 150; t += SIM_DT) {
      eng.step(SIM_DT);
      for (const ev of eng.events.splice(0)) {
        if (ev.kind === 'aiApproach') {
          approachNotices.push(ev.phase);
          if (ev.phase === 'final') enteredFinal = true;
          if (ev.phase === 'go-around') wentAround = true;
        }
      }
      if (enteredFinal && reach.baseTraffic?.phase === 'final') {
        const dThr = Math.hypot(reach.entity.pos.x - rwf.x0, reach.entity.pos.y - rwf.y0);
        if (dThr < 3_500) {
          playerSim.state.pos = { x: rwf.x0 + rwf.ux * 250, y: rwf.y0 + rwf.uy * 250, z: rwf.z0 + 2 };
          eng.syncPlayer(playerSim.state, 0);
        }
      }
      if (wentAround) break;
    }
    expect(enteredFinal).toBe(true);
    expect(wentAround).toBe(true);
    expect(approachNotices).toContain('final');
    expect(reach.baseTraffic?.phase).toBe('go-around');

    // Now move player clear of the runway -> REACH 41 flies go-around climbout, rejoins approach, flares, rolls out & parks in turnaround!
    playerSim.state.pos = { x: rwf.x0 - rwf.uy * 3_500, y: rwf.y0 + rwf.ux * 3_500, z: rwf.z0 + 400 };
    eng.syncPlayer(playerSim.state, 0);

    for (let t = 0; t < 340; t += 0.1) {
      eng.step(0.1);
      for (const ev of eng.events.splice(0)) {
        if (ev.kind === 'aiLanded' && ev.targetId === reach.id) landed = true;
      }
      if (landed) break;
    }
    expect(landed).toBe(true);
    expect(reach.baseTraffic?.phase).toBe('turnaround');
    expect(reach.down).toBe(false);
    expect(eng.atc.occupantOf('BIKF', eng.time)).toBeNull();
  }, 15_000);

  it('3. Departing transport starts at hold-short off centerline, waits for occupied runway, then lines up, rolls, and climbs out', () => {
    const rwf = runwayFrame(bikfRw);
    const rwWorld = flatRunwayWorld(bikfRw, rwf.z0);
    const c130 = aircraftById('c-130h');
    const tsr2 = aircraftById('tsr2');

    // Player sitting on threshold at startDelayS = 2 -> HERKY 12 is hold-short clear of strip and waits
    const playerOnRwy = startOnRunway(tsr2, rwWorld, bikfRw, { alongM: 90, fuelKg: 8000 });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: playerOnRwy.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => rwWorld.groundHeight(x, y),
      playerAircraftId: 'tsr2',
      runways: [bikfRef],
      hostileWeapons: weapons,
    });

    const herky = eng.addTarget(
      targetDataFromAircraft(c130, 220, 'HERKY 12'),
      { px: -28_000, py: 6_000, headingRad: Math.PI / 2, legM: 55_000, turnRadiusM: 3_500, z: 1_200, right: true },
      8_000,
      'blue',
      { baseOps: { airfieldId: 'BIKF', mode: 'departure', startDelayS: 2 } },
    );

    // Must start parked off centerline on the apron edge
    expect(herky.baseTraffic?.phase).toBe('hold-short');
    const sepAtSpawn = Math.hypot(herky.entity.pos.x - playerOnRwy.state.pos.x, herky.entity.pos.y - playerOnRwy.state.pos.y);
    expect(sepAtSpawn).toBeGreaterThan(45);

    let sawHoldShort = false;
    for (let t = 0; t < 5; t += SIM_DT) {
      eng.step(SIM_DT);
      for (const ev of eng.events.splice(0)) {
        if (ev.kind === 'aiApproach' && ev.phase === 'hold-short') sawHoldShort = true;
      }
    }
    expect(sawHoldShort).toBe(true);
    expect(herky.baseTraffic?.phase).toBe('hold-short');

    // Clear the runway -> HERKY 12 lines up, rolls, climbs out, and enters cruise!
    playerOnRwy.state.pos = { x: rwf.x0 - rwf.uy * 4_000, y: rwf.y0 + rwf.ux * 4_000, z: rwf.z0 + 500 };
    eng.syncPlayer(playerOnRwy.state, 0);

    let tookOff = false;
    let reachedCruise = false;
    for (let t = 0; t < 90; t += SIM_DT) {
      eng.step(SIM_DT);
      for (const ev of eng.events.splice(0)) {
        if (ev.kind === 'aiTakeoff' && ev.targetId === herky.id) tookOff = true;
      }
      if (tookOff && herky.baseTraffic?.phase === 'cruise') {
        reachedCruise = true;
        break;
      }
    }
    expect(tookOff).toBe(true);
    expect(reachedCruise).toBe(true);
    expect(herky.entity.pos.z).toBeGreaterThan(rwf.z0 + 350);
  });

  it('4. Cratered Soviet runway prevents VTA departure and aborts VTA arrivals cleanly', () => {
    const rwf = runwayFrame(biegRw);
    const rwWorld = flatRunwayWorld(biegRw, rwf.z0);
    const an12 = aircraftById('an-12');
    const tsr2 = aircraftById('tsr2');
    const playerNearBieg = startAirborne(tsr2, rwWorld, {
      x: rwf.x0 - rwf.uy * 4_000,
      y: rwf.y0 + rwf.ux * 4_000,
      altitudeMslM: rwf.z0 + 900,
      headingRad: 0,
      speedMs: 210,
      fuelKg: 7000,
    });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: playerNearBieg.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => rwWorld.groundHeight(x, y),
      playerAircraftId: 'tsr2',
      runways: [biegRef],
      hostileWeapons: weapons,
    });
    const rwType = groundTypes.find((g) => g.kind === 'runway')!;
    const crateredRw: GroundTarget = {
      uid: 'bieg-rw-crater',
      type: rwType,
      pos: { x: bieg.x, y: bieg.y, z: rwf.z0 },
      headingRad: 0,
      damage: 1,
      destroyed: true,
    };
    eng.strike.addGround([crateredRw]);

    const cub = eng.addTarget(
      targetDataFromAircraft(an12, 215, 'CUB 04'),
      { px: bieg.x, py: bieg.y, headingRad: 0, legM: 40_000, turnRadiusM: 3_500, z: 2_000, right: true },
      0,
      'red',
      { baseOps: { airfieldId: 'BIEG', mode: 'departure', startDelayS: 0 } },
    );

    for (let t = 0; t < 15; t += SIM_DT) eng.step(SIM_DT);
    expect(cub.baseTraffic?.phase).toBe('hold-short');

    // Also verify stepAiBaseTraffic aborts final onto go-around immediately when runwayCratered turns true
    const atc = new AtcTrafficBoard();
    const bt = createAiBaseTrafficState(biegRef, 'il-76md', { mode: 'arrival', startDelayS: 0 });
    bt.phase = 'final';
    const pose0 = baseTrafficInitialPose({ ...bt, alongM: -1800, acrossM: 0 } as typeof bt, () => rwf.z0);
    pose0.pos.z = rwf.z0 + 180;
    pose0.vel = { x: rwf.ux * 72, y: rwf.uy * 72, z: -3.5 };
    const res = stepAiBaseTraffic(bt, { pos: pose0.pos, vel: pose0.vel }, {
      atc,
      actorId: 'candid-test',
      timeS: 20,
      dt: 0.1,
      groundAt: () => rwf.z0,
      viewerPos: playerNearBieg.state.pos,
      runwayCratered: true,
    });
    expect(res.atcNotice).toBe('go-around');
    expect(bt.phase).toBe('go-around');
  });

  it('5. RadioChatterDirector synthesizes truthful live-flight calls, ATC traffic events, and Approach runway conflict warnings', () => {
    const rc = new RadioChatterDirector();

    // Live takeoff & approach ATC calls fire cleanly with rate-limiting
    rc.notifyAiTakeoff(10, {
      name: 'HERKY 12 (Lockheed C-130H Hercules)',
      team: 'blue',
      airfieldId: 'BIKF',
      airfieldName: 'Keflavik',
      runwayId: '10',
      distToPlayerM: 2_000,
    });
    rc.notifyAiApproach(25, {
      name: 'REACH 41 (Lockheed C-141B Starlifter)',
      team: 'blue',
      airfieldId: 'BIKF',
      airfieldName: 'Keflavik',
      runwayId: '10',
      phase: 'final',
      distToPlayerM: 12_000,
    });
    const evCalls = rc.drainCallouts();
    expect(evCalls).toHaveLength(2);
    expect(evCalls[0]!.callsign).toBe('BIKF TWR');
    expect(evCalls[0]!.text).toContain('HERKY 12');
    expect(evCalls[1]!.callsign).toBe('BIKF APP');
    expect(evCalls[1]!.text).toContain('REACH 41');

    // Step with liveFlights + occupied homeRunwayStatus + airborne MAGIC 01
    rc.step({
      timeS: 75,
      playerCallsign: 'Vulcan 1',
      playerPos: { x: 22_000, y: 0, z: 1_200 },
      playerVel: { x: -190, y: 0, z: 0 },
      playerSpeedMs: 190,
      playerThrottle: 0.65,
      playerWeightOnWheels: false,
      playerCrashed: false,
      hasBeenAirborne: true,
      inCombat: false,
      hostilitiesOpen: true,
      weatherLabel: 'Fair',
      windFromDeg: 270,
      windKt: 12,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0, runwayId: '10' },
      friendlyAirfields: [{ id: 'BIKF', name: 'Keflavik', x: 0, y: 0 }],
      friendlyCallsigns: ['MAGIC 01', 'EAGLE 1', 'REACH 41'],
      awacsActive: true,
      homeRunwayStatus: { airfieldId: 'BIKF', occupantCallsign: 'REACH 41 (C-141B)', phase: 'final' },
      liveFlights: [
        {
          id: 'f15-1',
          callsign: 'EAGLE 1 (F-15C)',
          aircraftId: 'f-15c',
          team: 'blue',
          pos: { x: 90_000, y: 80_000, z: 7_620 },
          vel: { x: 0, y: 240, z: 0 },
        },
        {
          id: 'il76-1',
          callsign: 'CANDID 21 (Il-76MD)',
          aircraftId: 'il-76md',
          team: 'red',
          pos: { x: 350_000, y: 150_000, z: 2_600 },
          vel: { x: -130, y: 0, z: 0 },
        },
      ],
    });

    const out = rc.drainCallouts();
    const app = out.find((c) => c.callsign === 'BIKF APP');
    expect(app).toBeDefined();
    expect(app!.text).toContain('Traffic REACH 41 on short final');

    const chatter = out.find((c) => c.category === 'chatter');
    expect(chatter).toBeDefined();
    // Truthful angels 25 from 7,620 m & picture clean since Il-76MD is > 80 NM away from EAGLE 1!
    expect(chatter!.text).toContain('angels 25');
    expect(chatter!.text).toContain('picture clean');

    // Combat suppresses chatter
    rc.step({
      timeS: 165,
      playerCallsign: 'Vulcan 1',
      playerPos: { x: 80_000, y: 0, z: 2_200 },
      playerVel: { x: 240, y: 0, z: 0 },
      playerSpeedMs: 240,
      playerThrottle: 0.9,
      playerWeightOnWheels: false,
      playerCrashed: false,
      hasBeenAirborne: true,
      inCombat: true,
      hostilitiesOpen: true,
      weatherLabel: 'Fair',
      windFromDeg: 270,
      windKt: 12,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0, runwayId: '10' },
      friendlyAirfields: [{ id: 'BIKF', name: 'Keflavik', x: 0, y: 0 }],
      friendlyCallsigns: ['MAGIC 01', 'EAGLE 1'],
      awacsActive: true,
      liveFlights: [
        {
          id: 'il76-1',
          callsign: 'CANDID 21 (Il-76MD)',
          aircraftId: 'il-76md',
          team: 'red',
          pos: { x: 350_000, y: 150_000, z: 2_600 },
          vel: { x: -130, y: 0, z: 0 },
        },
      ],
    });
    expect(rc.drainCallouts().filter((c) => c.category === 'chatter')).toHaveLength(0);
    // Keep Rng imported clean usage check
    expect(new Rng(1).next()).toBeGreaterThanOrEqual(0);
  });
});
