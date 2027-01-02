import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById } from '../src/data/airfields';
import { weaponLibrary } from '../src/data/weapons';
import {
  AI_DT,
  AtcTrafficBoard,
  DEG,
  Engagement,
  SIM_DT,
  WingmanDirector,
  computeBingoJokerKg,
  homeTrip,
  createAiLandingState,
  flatRunwayWorld,
  flatWorld,
  loadoutEffect,
  runwayFrame,
  startAirborne,
  stepAiLanding,
  targetDataFromAircraft,
  trimThrottle,
  type AiRunwayRef,
  type BattleEnvironment,
  scriptedBurnKgS, scriptedTripHome,
} from '../src/sim';
import { wingmanKit } from './wingmanKit';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Stage 2a & Stage 4 — Airfield Ops, QRA, Seeded Patrols, AWACS & Fuel Discipline', () => {
  const weapons = weaponLibrary();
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

  it('6. Distance-based Joker/Bingo/diversion, [R] RTB order, empty-tank flameout, and landed exclusion from splashes', () => {
    const tsr2 = aircraftById('tsr2');
    const cap = tsr2.mass.fuelCapacityKg;
    const closeEst = computeBingoJokerKg(tsr2, { x: 25_000, y: 0, z: 3_000 }, cap * 0.8, cap, 0, [bikfRef], 'BIKF');
    const farEst = computeBingoJokerKg(tsr2, { x: 420_000, y: 100_000, z: 3_000 }, cap * 0.8, cap, 0, [bikfRef], 'BIKF');
    expect(farEst.bingoKg).toBeGreaterThan(closeEst.bingoKg);
    expect(farEst.jokerKg).toBeGreaterThan(farEst.bingoKg);
    // AI fighters: a long way home is flown higher and needs more fuel, and never more than the tanks hold.
    const ltg = aircraftById('lightning-f6');
    const near = homeTrip(ltg, 40_000, 3_000);
    const far = homeTrip(ltg, 250_000, 3_000);
    expect(far.fuelKg).toBeGreaterThan(near.fuelKg);
    expect(far.altM).toBeGreaterThan(near.altM);
    expect(far.fuelKg).toBeLessThan(ltg.mass.fuelCapacityKg * 0.6);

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

  it('7. Helicopters, attack jets and bombers burn fuel: low on fuel they go home and land, and slowly or high up they burn less', () => {
    const tsr2 = aircraftById('tsr2');
    const bieg = { ...bikfRef, faction: 'soviet' as const };
    const mid = { x: (bikfRw.ends[0].xM + bikfRw.ends[1].xM) / 2, y: (bikfRw.ends[0].yM + bikfRw.ends[1].yM) / 2 };
    const player = startAirborne(tsr2, flatWorld(), { x: mid.x + 4_000, y: mid.y, altitudeMslM: 4_000, headingRad: 0, speedMs: 240, fuelKg: 9_000, throttle: 0.7 });
    const eng = new Engagement({
      env: FLAT_ENV, player: player.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0,
      playerAircraftId: 'tsr2', runways: [bieg], hostileWeapons: weapons, hostilitiesOpen: true,
    });
    const send = (id: string, kt: number, km: number, casRole: 'gunship' | 'fixed-wing') => eng.addTarget(
      targetDataFromAircraft(aircraftById(id), kt, id),
      { px: mid.x + km * 1000, py: mid.y, headingRad: 1, legM: 10_000, turnRadiusM: 3_000, z: 500, right: true }, 0, 'red', { casRole, initialFuelFrac: 0.2 },
    );
    const flights = [send('mi-24v', 120, 20, 'gunship'), send('su-25', 300, 60, 'fixed-wing')];
    const home = (t: (typeof flights)[number]) => t.baseTraffic?.phase === 'turnaround';
    for (let i = 0; i < 1800 / 0.05 && !flights.every(home); i++) eng.step(0.05);
    for (const t of flights) {
      expect(home(t)).toBe(true);
      expect(t.tanks!.fuelKg).toBeGreaterThan(0);
    }
    const hind = aircraftById('mi-24v');
    const burn = (speedMs: number) => scriptedBurnKgS(hind, 1_000, { altM: 300, speedMs, power: 0.8, reheat: 0, loaded: false });
    expect(burn(40)).toBeLessThan(burn(0));
    expect(burn(40)).toBeLessThan(burn(80));
    expect(scriptedTripHome(aircraftById('tu-95'), null, 5_000, 0).fuelKg).toBeLessThan(84_000 * 0.5);
  });
});
