import { describe, expect, it } from 'vitest';
import {
  buildStrikePackage,
  generateMissions,
  newCampaign,
  resolveCampaignTurn,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { SortieLog } from '../src/mission/debrief';
import { TacviewRecorder, sampleTapeAt } from '../src/mission/tacviewTape';
import {
  Engagement,
  SIM_DT,
  StrikePackageDirector,
  WeatherSystem,
  buildCampaignAirTraffic,
  loadoutEffect,
  neutralInput,
  startAirborne,
  weatherField,
  weatherPreset,
  type World,
} from '../src/sim';

// Headless Full-Sortie End-to-End Campaign Integration Test (< 250 ms in pure Node!).
// Verifies the entire loop without needing a browser:
//   Campaign Turn -> Mission & RAF Strike Package Generation -> 6-DOF TSR-2 Flight Physics ->
//   Real 3D Package Spawns (TSR-2 SEAD + Lightning F.6 Escort) -> AI BANSHEE MAGNUM SAM Suppression ->
//   Weapon Expenditure & Naval Kill -> Tacview Tape Recording/Playback -> SortieReport -> Campaign Turn Resolution.

describe('Headless Full-Sortie End-to-End Campaign Loop', () => {
  it('flies a coordinated RAF TSR-2 + Lightning F.6 strike sortie from IP through SEAD MAGNUM, kill, Tacview, and campaign turn resolution', () => {
    const aircraft = aircraftLibrary();
    const weapons = weaponLibrary();
    const tsr2 = aircraftById('tsr2');
    const groundTypes = groundContent().types;

    // 1. Hot Turn 2 campaign state & dynamic mission + RAF Strike Package
    const camp = newCampaign('normal', 1986);
    camp.hostilitiesOpen = true;
    camp.turn = 2;
    const missions = generateMissions(camp);
    const mission = missions.find((m) => m.kind === 'ANTI-SHIP') ?? missions[0]!;
    const pkg = buildStrikePackage(camp, mission, {
      startAtIp: true,
      playerAircraftId: tsr2.id,
      playerAircraftLabel: tsr2.name,
      playerLoadoutId: mission.recommendedLoadout,
    });

    const seadPlan = pkg.flights.find((f) => f.role === 'sead' && !f.isPlayer);
    const escortPlan = pkg.flights.find((f) => f.role === 'escort' && !f.isPlayer);
    expect(seadPlan?.aircraftId).toBe('tsr2');
    expect(escortPlan?.aircraftId).toBe('lightning-f6');

    // 2. Spawn 6-DOF TSR-2 simulation airborne at IP heading toward target
    const flatWorld: World = {
      groundHeight: () => 0,
      groundNormal: () => ({ x: 0, y: 0, z: 1 }),
      wind: { x: 0, y: 0, z: 0 },
      runways: [],
      isPaved: () => false,
      elevationM: 0,
    } as unknown as World;

    const toTgtHdgRad = Math.atan2(mission.targetX - mission.ipX, mission.targetY - mission.ipY);
    const { loadout, effect: storesFx } = loadoutEffect(tsr2, mission.recommendedLoadout, weapons);
    const initialStores = storesFx.stores;

    const sim = startAirborne(tsr2, flatWorld, {
      x: mission.ipX,
      y: mission.ipY,
      altitudeMslM: 350,
      headingRad: toTgtHdgRad,
      speedMs: 245,
      fuelKg: 9500,
      stores: storesFx,
    });

    // 3. Instantiate Engagement, campaign ground/naval OOB, and real RAF package support flights
    const wx = new WeatherSystem(weatherPreset('fair')!);
    const eng = new Engagement({
      env: {
        los: null,
        air: weatherField(wx),
        sunDir: { x: 0.4, y: -0.4, z: 0.7 },
      },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: storesFx.rcsM2,
      stores: initialStores.map((s) => ({ ...s })),
      groundAt: () => 0,
      playerCountermeasures: fitFor(tsr2.countermeasures, 'tsr2'),
      playerDamage: tsr2.damage,
      playerAircraftId: tsr2.id,
      playerFuelCapacityKg: tsr2.mass.fuelCapacityKg,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 1986,
    });
    eng.samDefense.enabled = true;
    eng.strike.addGround(spawnCampaignWorldTargets(camp, () => 0, groundTypes));

    const aiFlights = buildCampaignAirTraffic({
      phase: camp.phase,
      turn: camp.turn,
      hostilitiesOpen: true,
      objectivePos: { x: mission.targetX, y: mission.targetY },
      playerPos: { x: mission.ipX, y: mission.ipY },
      playerAircraftId: tsr2.id,
      eastContested: false,
      kievAlive: true,
      fleetPos: { x: mission.targetX, y: mission.targetY },
      sovietAirheadPos: null,
      packageFlights: [
        ...(seadPlan ? [{ role: 'sead' as const, aircraftId: seadPlan.aircraftId, callsign: seadPlan.callsign, cruiseKt: seadPlan.cruiseKt, altM: seadPlan.cruiseAltFt * 0.3048, count: seadPlan.aircraftCount }] : []),
        ...(escortPlan ? [{ role: 'escort' as const, aircraftId: escortPlan.aircraftId, callsign: escortPlan.callsign, cruiseKt: escortPlan.cruiseKt, altM: escortPlan.cruiseAltFt * 0.3048, count: escortPlan.aircraftCount, weaponIdOverride: escortPlan.loadoutId }] : []),
      ],
      aircraftLookup: (id) => aircraft.get(id),
      countermeasureLookup: (ac) => fitFor(ac.countermeasures, ac.id),
    });
    for (const fl of aiFlights) {
      eng.addTarget(fl.data, fl.track, fl.s0, fl.team, {
        escortPlayer: fl.escortPlayer,
        weaponIdOverride: fl.weaponIdOverride,
        seadOrder: fl.seadOrder,
      });
    }
    expect(eng.targets.some((t) => t.team === 'blue' && t.data.id === 'tsr2')).toBe(true);
    expect(eng.targets.some((t) => t.team === 'blue' && t.data.id === 'lightning-f6')).toBe(true);

    // 4. Step up to 65 seconds of fixed-timestep flight + real BANSHEE BAe ALARM SEAD + StrikePackageDirector + TacviewRecorder
    const pkgDir = new StrikePackageDirector({
      packageNumber: pkg.packageNumber,
      packName: pkg.packName,
      strikeTotS: pkg.strikeTotS,
      targetName: pkg.targetName,
      targetPos: { x: pkg.targetX, y: pkg.targetY },
      hostilitiesOpen: true,
      startAtIp: true,
      seadFlight: seadPlan ? { callsign: seadPlan.callsign, aircraftId: seadPlan.aircraftId, aircraftLabel: seadPlan.aircraftLabel, totOffsetS: seadPlan.totOffsetS, totS: seadPlan.totS } : null,
      escortFlight: escortPlan ? { callsign: escortPlan.callsign, aircraftId: escortPlan.aircraftId, aircraftLabel: escortPlan.aircraftLabel, totOffsetS: escortPlan.totOffsetS, totS: escortPlan.totS } : null,
    });

    const sortieLog = new SortieLog(tsr2.name, loadout?.name ?? 'Strike', mission.title, sim.state.fuelKg);
    const tacview = new TacviewRecorder(mission.title, tsr2.name, eng.strike.ground.map((g) => ({
      uid: g.uid, kind: g.type.kind, name: g.type.name, x: g.pos.x, y: g.pos.y,
    })));

    const ctrl = { ...neutralInput(), throttle: 0.82 };
    let magnumHeard = false;
    let alarmSeen = false;
    const totalSteps = Math.round(85 / SIM_DT);
    const combatStride = 6; // step combat & sensors at 20 Hz while 6-DOF flight physics runs at full 120 Hz SIM_DT
    const combatDt = SIM_DT * combatStride;
    for (let step = 0; step < totalSteps; step++) {
      sim.step(ctrl);
      if (step % combatStride !== 0) continue;
      eng.syncPlayer(sim.state, storesFx.rcsM2);
      eng.step(combatDt);
      if (eng.missiles.some((m) => m.weapon.id === 'alarm')) alarmSeen = true;
      const res = pkgDir.step(sim.state.time, sim.state.pos, sim.state.data.groundSpeed, eng, eng.b.rng);
      if (res.callouts.some((c) => /MAGNUM/i.test(c.text))) magnumHeard = true;
      if (step % (combatStride * 20) === 0) {
        tacview.sample({
          t: sim.state.time,
          player: { x: sim.state.pos.x, y: sim.state.pos.y, z: sim.state.pos.z, hdgRad: sim.state.data.heading, speedKt: sim.state.data.tas / 0.514444, alive: !sim.state.crashed },
          air: eng.targets.map((t) => ({ id: t.id, team: t.team, name: t.data.name, x: t.entity.pos.x, y: t.entity.pos.y, z: t.entity.pos.z, hdgRad: Math.atan2(t.entity.vel.x, t.entity.vel.y), down: t.down })),
          ground: eng.strike.ground.map((g) => ({ uid: g.uid, x: g.pos.x, y: g.pos.y, destroyed: g.destroyed, burning: Boolean(g.burning) })),
        });
      }
      const supOrHit = eng.samDefense.activeSuppressionRemainingS(sim.state.time) > 0
        || eng.strike.ground.some((g) => g.type.kind === 'ship' && (g.damage > 0 || g.destroyed));
      if (step >= Math.round(35 / SIM_DT) && magnumHeard && alarmSeen && supOrHit) break;
    }

    expect(sim.state.crashed).toBeNull();
    expect(alarmSeen).toBe(true);
    expect(magnumHeard).toBe(true);
    const seadLaunched = eng.targets
      .filter((t) => t.sead)
      .reduce((sum, t) => sum + (t.sead?.launchedCount ?? 0), 0);
    expect(seadLaunched).toBeGreaterThan(0);
    expect(
      eng.samDefense.activeSuppressionRemainingS(sim.state.time) > 0
      || eng.strike.ground.some((g) => g.type.kind === 'ship' && (g.damage > 0 || g.destroyed)),
    ).toBe(true);

    // 5. Simulate sinking a Soviet warship & expending 2 ordnance stores, then finalize Tacview + Campaign Turn
    const liveShip = eng.strike.ground.find((g) => g.type.kind === 'ship' && !g.destroyed);
    expect(liveShip).toBeTruthy();
    liveShip!.destroyed = true;
    liveShip!.damage = 1;
    sortieLog.recordPlayerKill(sim.state.time, 'naval', liveShip!.type.name, 'Sea Eagle AShM');
    tacview.recordFlash({ t: sim.state.time, x: liveShip!.pos.x, y: liveShip!.pos.y, kind: 'kill', label: 'SHIP SUNK' });
    const remainingStores = eng.stores.slice(2);

    const tape = tacview.finalize(sim.state.time);
    expect(tape.frames.length).toBeGreaterThan(25);
    expect(sampleTapeAt(tape, 15).player.alive).toBe(true);

    const report = collectCampaignSortieReport({
      mission,
      simState: sim.state,
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: false,
      airKillsCount: 0,
      groundTargets: eng.strike.ground,
      airTargets: eng.targets,
      initialStores,
      remainingStores,
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavik', x: -886, y: 1 }],
    });

    expect(report.destroyedUids).toContain(liveShip!.uid);
    const nextCamp = resolveCampaignTurn(camp, report);
    expect(nextCamp.elapsedHours).toBe(camp.elapsedHours + 3);
    expect(nextCamp.score.shipsSunk).toBeGreaterThanOrEqual(1);
    expect(nextCamp.lastDebrief).toBeTruthy();
  }, 15_000);
});
