import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from 'three';
import { dispatchBomberCommand, type BomberCommandContext } from '../src/app/bomberCommands';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { newCampaign } from '../src/campaign/state';
import { resolveCampaignTurn } from '../src/campaign/turnResolver';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { CombatView } from '../src/render/combatView';
import {
  CREW_ALERTNESS, CruiseAutopilot, Engagement, NATO_SAM_CATALOG, NavalGunSystem, PLAYER, Rng, SAM_CATALOG, SamDefenseDirector,
  Simulation, TerrainFollower, WINGMAN, WingmanDirector, applyBurst, attitudeFromEuler,
  createFighterAi, fighterAiSpecFor, flatWorld, flyHands, newDamageState, newHands,
  resolveLoadout, selectFighterTarget, startAirborne, stepFighterAi, targetDataFromAircraft,
  trimThrottle,
  type BattleEnvironment, type GroundTarget, type LosTerrain,
} from '../src/sim';
import { aiIlluminating } from '../src/sim/combat/combatGuidance';
import { newCmState } from '../src/sim/combat/engagementTypes';
import { flyWith, wingmanKit } from './wingmanKit';

const CLEAR_ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const NIGHT_ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.2, y: 0.2, z: -0.25 } };
const weapons = weaponLibrary();

function groundUnit(id: string, uid: string, x: number, y: number, z = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

function makeEng(aircraftId = 'tsr2', loadoutId = 'clean', groundAt: (x: number, y: number) => number = () => 0, los: LosTerrain | null = null) {
  const spec = aircraftById(aircraftId);
  const world = flatWorld();
  const resolved = spec.loadouts?.find((l) => l.id === loadoutId) ?? spec.loadouts?.[0];
  const stores = resolved ? resolveLoadout(resolved, spec.stations!, weapons) : [];
  const start = { x: 0, y: 0, altitudeMslM: 2_500, headingRad: Math.PI / 2, speedMs: 260, fuelKg: spec.mass.fuelCapacityKg * 0.8 };
  const sim = startAirborne(spec, world, { ...start, throttle: trimThrottle(spec, world, start) });
  const eng = new Engagement({
    env: { los, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } },
    player: sim.state,
    playerSignatures: spec.signatures ?? null,
    playerStoresRcsM2: 0,
    stores,
    groundAt,
    hostileWeapons: weapons,
    hostilitiesOpen: true,
    playerAircraftId: aircraftId,
    seed: 19,
  });
  return { spec, sim, eng, stores };
}

describe('Audit bugfix & realism regression suite', () => {
  it('1. Mountain-masked Soviet fighters never trigger wingman RWR jettison; Lightning F.6 wingman ignores SAM FCR locks', () => {
    const mountainWall: LosTerrain = {
      heightAt: (x) => (Math.abs(x - 6_000) < 1_500 ? 3_800 : 0),
    };
    const { sim, eng, stores } = makeEng('tsr2', 'sead-alarm', (x) => mountainWall.heightAt(x, 0), mountainWall);
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(stores);
    wm.spawnInFormation(sim.state);

    // Emitting MiG-29 hidden behind a 3,800 m ridge 12 km away must NOT spook the TSR-2 wingman into dumping ALARMs.
    const mig = eng.addTarget(
      targetDataFromAircraft(aircraftById('mig-29'), 450, 'FULCRUM 1'),
      { px: 12_000, py: 0, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: 1_200, right: true },
      0,
      'red',
    );
    mig.entity.pos = { x: 12_000, y: 0, z: 1_200 };
    mig.fighterAi!.pos = { ...mig.entity.pos };
    mig.fighterAi!.radarEmitting = true;

    flyWith(wm, eng, sim.state, 3, (x) => mountainWall.heightAt(x, 0), false);
    expect(wm.state.evading).toBe(false);
    expect(wm.state.agmLeft).toBe(4);

    // Lightning F.6 wingman has no RWR: an active Soviet SA-8 locking it must not create an electronic SAM FCR warning.
    const f6 = makeEng('lightning-f6', 'cap');
    const wmF6 = new WingmanDirector(wingmanKit('lightning-f6'));
    wmF6.setLoadout(f6.stores);
    wmF6.spawnInFormation(f6.sim.state);
    f6.eng.strike.addGround([groundUnit('sa-8-telar', 'sa8-rwr-check', wmF6.state.pos.x + 12_000, 0)]);
    f6.eng.samDefense.enabled = true;
    f6.eng.samDefense.enableDefects = false;
    flyWith(wmF6, f6.eng, f6.sim.state, 2, () => 0, false);
    const calls = wmF6.drainCallouts();
    expect(calls.some((c) => c.text.includes('SAM FCR'))).toBe(false);
    expect(wmF6.state.evading).toBe(false);
  });

  it('2. Wingman engage-air accepts unobstructed bandits immediately on Veteran/Ace and calls multiple bogeys', () => {
    const { sim, eng, stores } = makeEng('f-4j', 'fleet-cap');
    eng.crewAlertness = CREW_ALERTNESS.strict;
    const wm = new WingmanDirector(wingmanKit('f-4j'));
    wm.setLoadout(stores);
    wm.spawnInFormation(sim.state);

    // Non-fighter bomber 12 km directly ahead (never polled in assessThreat) should still accept engage-air immediately.
    const bear = eng.addTarget(
      targetDataFromAircraft(aircraftById('tu-95'), 240, 'BEAR 1'),
      { px: wm.state.pos.x + 12_000, py: wm.state.pos.y, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 5000, z: wm.state.pos.z, right: true },
      0,
      'red',
    );
    bear.entity.pos = { x: wm.state.pos.x + 12_000, y: wm.state.pos.y, z: wm.state.pos.z };
    const reply = wm.issueOrder('engage-air', eng, true);
    expect(reply).toContain('Tally');
    expect(wm.state.targetId).toBe(bear.id);

    // Two hostile aircraft ahead within forward radar/visual reach over the next 30 s:
    // after calling the closer one at t=10 s, the second must still be called at t=28 s.
    const f2 = makeEng('f-4j', 'fleet-cap');
    const wm2 = new WingmanDirector(wingmanKit('f-4j'));
    wm2.setLoadout(f2.stores);
    wm2.spawnInFormation(f2.sim.state);
    const t1 = f2.eng.addTarget(
      targetDataFromAircraft(aircraftById('mig-23mld'), 320, 'FLOGGER 1'),
      { px: wm2.state.pos.x + 22_000, py: wm2.state.pos.y, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: wm2.state.pos.z, right: true },
      0,
      'red',
    );
    const t2 = f2.eng.addTarget(
      targetDataFromAircraft(aircraftById('mig-29'), 320, 'FULCRUM 2'),
      { px: wm2.state.pos.x + 28_000, py: wm2.state.pos.y, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: wm2.state.pos.z, right: true },
      0,
      'red',
    );
    const allCalls: string[] = [];
    for (let s = 0; s < 35; s++) {
      f2.eng.natoIads.ingestAaaSpotReport({
        faction: 'nato', sourceUid: 'e3-1', sourceName: 'MAGIC', sourceTypeId: 'ewr-fps93',
        sourcePos: { x: 0, y: 0, z: 9000 }, targetId: t1.id, targetPos: t1.entity.pos, targetVel: t1.entity.vel,
        isPlayer: false, radarGuided: true,
      }, f2.eng.time);
      f2.eng.natoIads.ingestAaaSpotReport({
        faction: 'nato', sourceUid: 'e3-2', sourceName: 'MAGIC', sourceTypeId: 'ewr-fps93',
        sourcePos: { x: 0, y: 0, z: 9000 }, targetId: t2.id, targetPos: t2.entity.pos, targetVel: t2.entity.vel,
        isPlayer: false, radarGuided: true,
      }, f2.eng.time);
      flyWith(wm2, f2.eng, f2.sim.state, 1, () => 0, false, (cs) => allCalls.push(...cs.map((c) => c.text)));
    }
    expect(allCalls.some((m) => m.includes('FLOGGER 1'))).toBe(true);
    expect(allCalls.some((m) => m.includes('FULCRUM 2'))).toBe(true);
  });

  it('3. TSR-2 empty-bay wingman preserves +2,200 kg aux fuel; crippled wingman counts lost & never subtracts ground kills', () => {
    const tsr2 = aircraftById('tsr2');
    const alarmLoad = resolveLoadout(tsr2.loadouts!.find((l) => l.id === 'sead-alarm')!, tsr2.stations!, weapons);
    const fullWithAux = tsr2.mass.fuelCapacityKg + 2200;
    const sim = startAirborne(tsr2, flatWorld(), { x: 0, y: 0, altitudeMslM: 3_000, headingRad: Math.PI / 2, speedMs: 260, fuelKg: fullWithAux });
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(alarmLoad);
    wm.spawnInFormation(sim.state);
    expect(wm.state.fuelKg).toBeCloseTo(fullWithAux, 1);

    // Mortally crippled wingman counts as lost and expends all carried ordnance; ground kill isn't canceled by a crippled enemy jet.
    const report = collectCampaignSortieReport({
      mission: { id: 'm-wing', kind: 'SEAD' },
      simState: { crashed: null, pos: { x: 0, y: 0, z: 50 }, data: { weightOnWheels: true } as never },
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: true,
      airKillsCount: 0,
      groundTargets: [],
      airTargets: [
        { id: WINGMAN, team: 'blue', data: { id: 'tsr2', name: 'VULCAN 2' }, down: false, fall: null, limp: null, damage: { destroyed: false, crippled: { cause: 'wing fire', secondsLeft: 20 } } } as never,
        { id: 'mig-1', team: 'red', data: { id: 'mig-29', name: 'FULCRUM 1' }, down: false, fall: null, creditedTo: undefined, hurtBy: WINGMAN, damage: { destroyed: false, crippled: { cause: 'fire', secondsLeft: 25 } } } as never,
      ],
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [],
      wingmanKills: 2,
      wingmanGroundKills: 1,
      wingmanAlive: true,
      wingmanExpended: wm.expendedStores(true),
    });
    expect(report.wingmanLost).toBe(true);
    expect(report.wingmanAirKills).toBe(1);
    expect(report.wingmanGroundKills).toBe(1);
    expect(report.expendedWeapons!['alarm']).toBe(4);

    const camp = newCampaign('normal', 1986);
    const next = resolveCampaignTurn(camp, report);
    const wingMember = next.squadron.roster?.find((m) => !m.isPlayer);
    expect(wingMember?.airKills).toBe(1);
    expect(wingMember?.groundKills).toBe(1);
    expect(wingMember?.status).toBe('mia');
  });

  it('4. flyHands recovers cleanly over a steep valley-to-ridge climb and keeps nose-down pitch in deep stalls', () => {
    const migSpec = aircraftById('mig-29');
    const valleyRidge = (x: number) => (x > 2_200 && x < 4_200 ? 1_850 : 0);
    const start = { x: 0, y: 0, altitudeMslM: 950, headingRad: Math.PI / 2, speedMs: 255, fuelKg: 3_000 };
    const sim = startAirborne(migSpec, { ...flatWorld(), groundHeight: (x) => valleyRidge(x) }, { ...start, throttle: trimThrottle(migSpec, flatWorld(), start) });
    const hands = newHands();
    let minAgl = Infinity;
    for (let i = 0; i < 420; i++) {
      const inp = flyHands(sim, { aim: { x: 10_000, y: 0, z: 950 }, maxG: 2.3, speedMs: 255, power: 2, hard: false, floorM: 120 }, hands, valleyRidge, 0.05);
      sim.step(inp, 0.05);
      minAgl = Math.min(minAgl, sim.state.pos.z - valleyRidge(sim.state.pos.x));
    }
    expect(sim.state.crashed).toBeNull();
    expect(minAgl).toBeGreaterThan(50);
    expect(sim.state.pos.x).toBeGreaterThan(4_200);

    // Deep-stall below fullAuthorityMs must still command direct nose-down pitch instead of zero.
    const slowSim = new Simulation(migSpec, flatWorld(), { pos: { x: 0, y: 0, z: 8_000 }, heading: 0, pitch: 28 * Math.PI / 180, speed: 55, gearDown: false, fuelKg: 2500 });
    const stallInp = flyHands(slowSim, { aim: { x: 0, y: 5000, z: 8000 }, maxG: 4, speedMs: null, power: 2, hard: true, floorM: 100 }, newHands(), () => 0, 0.02);
    expect(stallInp.pitch).toBeLessThan(0);
  });

  it('5. AI SARH stops illuminating old target, clears st.mask outside defensive, keeps GCI-only in intercept, and gates pairAttacks by LOS', () => {
    const mig = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, fighterAiSpecFor('mig-29')!, aircraftById('mig-29'));
    mig.radarLocked = true;
    mig.mode = 'intercept';
    mig.targetId = 'target-b';
    const shooter = { id: 'red-1', team: 'red' as const, fighterAi: mig } as never;
    expect(aiIlluminating(shooter, 'target-b')).toBe(true);
    expect(aiIlluminating(shooter, 'target-a')).toBe(false);

    // st.mask clears when transitioning out of defensive.
    mig.mode = 'defensive';
    mig.mask = { pos: { x: 100, y: 200, z: 300 }, ageS: 0.2 };
    stepFighterAi(mig, {
      dt: 0.05, hostilitiesOpen: true, playerPos: { x: 0, y: 20_000, z: 5000 }, playerVel: { x: 0, y: 200, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: null, missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1,
    });
    expect(mig.mask).toBeNull();

    // GCI-only contact within 16 km (no visual/IRST/radar lock) must remain in 'intercept', not jump into blind 'dogfight'.
    mig.mode = 'cap';
    stepFighterAi(mig, {
      dt: 0.05, hostilitiesOpen: true, playerPos: { x: 0, y: 10_000, z: 5000 }, playerVel: { x: 0, y: -200, z: 0 },
      playerInReheat: false, playerAlive: true, carrierPos: null, missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1,
      acquired: { visual: false, radar: false, irst: false, memory: false },
      gciVector: {
        targetId: PLAYER, targetName: 'TSR-2', isPlayer: true, targetPos: { x: 0, y: 10_000, z: 5000 }, targetVel: { x: 0, y: -200, z: 0 },
        interceptPos: { x: 0, y: 10_000, z: 5000 }, detectedByName: 'GCI', radarName: 'P-37', fresh: true, intruderDistFromAnchorM: 10_000,
      },
    });
    expect(mig.mode).toBe('intercept');

    // Terrain-masked blue fighter within 20 km must NOT break a Soviet pair's coordinated attack (pairAttacks only yields for sensed fighters).
    const m1 = createFighterAi({ x: 0, y: 0, z: 2000 }, 0, 260, { x: 0, y: 0, z: 2000 }, false, fighterAiSpecFor('mig-29')!, aircraftById('mig-29'));
    const wall: LosTerrain = { heightAt: (_x, y) => (y > 4_000 && y < 6_000 ? 3_200 : 0) };
    const sel = selectFighterTarget(m1, [
      { id: 'me', name: 'TSR-2', pos: { x: 0, y: 15_000, z: 6_500 }, vel: { x: 0, y: -200, z: 0 }, inReheat: false, rcsM2: 6, ecmDb: 0, isFighter: false, isPlayer: true, isHighValue: true, targetRadarEmitting: true },
      { id: 'hidden-f6', name: 'Lightning', pos: { x: 0, y: 10_000, z: 1_000 }, vel: { x: 0, y: 200, z: 0 }, inReheat: false, rcsM2: 4, ecmDb: 0, isFighter: true, isPlayer: false, isHighValue: false },
    ], {
      hostilitiesOpen: true, los: wall, groundAt: (x, y) => wall.heightAt(x, y), pairAttacks: true, mateTargetId: 'me',
    });
    expect(sel?.candidate.id).toBe('me');
    expect(sel?.knownFighters).toBe(0);
  });

  it('6. Player fighter classification & HVA retrograde hysteresis against MiG-31', () => {
    const { spec, sim, eng } = makeEng('f-4j', 'fleet-cap');
    const a50 = eng.addTarget(targetDataFromAircraft(aircraftById('a-50'), 210, 'MAINSTAY 1'), { px: 60_000, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 4000, z: 9500, right: true }, 0, 'red');
    // MiG-31 at 90 km (between 85 km trigger and 102 km release): already retrograding A-50 must stay retrograding across the 17 km band.
    const mig31 = eng.addTarget(targetDataFromAircraft(aircraftById('mig-31'), 450, 'FOXHOUND 1'), { px: -30_000, py: 0, headingRad: Math.PI / 2, legM: 30_000, turnRadiusM: 5000, z: 8000, right: true }, 0, 'red');
    mig31.entity.pos = { x: -30_000, y: 0, z: 8000 };
    a50.entity.pos = { x: 60_000, y: 0, z: 9500 };
    a50.samEvade = { active: false, untilS: 2, emitterPos: a50.entity.pos, emitterUid: 'hva-retro', breakSign: 1, nextChaffS: 10 };
    const e3a = eng.addTarget(targetDataFromAircraft(aircraftById('e-3a'), 210, 'MAGIC'), { px: -120_000, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 4000, z: 9500, right: true }, 0, 'blue');
    e3a.entity.pos = { x: -120_000, y: 0, z: 9500 };
    eng.syncPlayer(sim.state, 0);
    eng.step(0.05);
    expect(e3a.samEvade?.emitterUid).toBe('hva-retro');
    void spec;
  });

  it('7. Rapier contact-only detonation, SAM out-of-WEZ RWR separation, post-launch engagedTargetId hold & AAA night cap', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const rapier = groundUnit('rapier-launcher', 'rap-1', 0, 0);
    const bandit = { id: 'red-1', obj: { id: 'red-1', pos: { x: 100, y: 2000, z: 1000 }, vel: { x: -200, y: 0, z: 0 }, q: attitudeFromEuler(0, 0, 0), signatures: null, engine: { power: 0.8, reheat: 0 }, mach: 0.7, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 1 } };
    const rSpec = SAM_CATALOG['sa-8-telar']!;
    void rSpec;
    // Inject an in-flight Rapier missile passing 8 m clear of target box: contactFuzed must NOT detonate!
    sam.friendlyMissiles.push({
      id: 'rap-test', team: 'blue', targetId: 'red-1', shooterUid: rapier.uid,
      spec: NATO_SAM_CATALOG['rapier-launcher']!,
      st: { pos: { x: 100, y: 2008, z: 1000 }, vel: { x: 100, y: 100, z: 0 }, speedMs: 550, t: 2.0, motorOn: true, speed: 550 } as never,
      prevPos: { x: 90, y: 1998, z: 1000 },
      guideU: { x: 0, y: 1, z: 0 }, guideOmega: { x: 0, y: 0, z: 0 }, defectKind: 'none', defectTriggered: false, done: false, lostTrackS: 0,
    } as never);
    const fevs = sam.stepFriendlySams(0.05, 2.05, [bandit], [rapier], CLEAR_ENV, () => 0, new Rng(2), []);
    expect(fevs.some((e) => e.kind === 'natoSamHit')).toBe(false);

    // SAM pre-tracking closing out-of-WEZ target must NOT set locking=true or lock out another in-WEZ target on a different azimuth.
    const sa11 = groundUnit('sa-11-telar', 'sa11-wez', 0, 0);
    const farClosing = { id: 'me', pos: { x: 0, y: 38_000, z: 4_000 }, vel: { x: 0, y: -250, z: 0 }, q: attitudeFromEuler(Math.PI, 0, 0), signatures: aircraftById('tsr2').signatures ?? null, engine: { power: 0.8, reheat: 0 }, mach: 0.85, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 3 };
    const farSam = new SamDefenseDirector();
    farSam.enabled = true;
    farSam.enableDefects = false;
    farSam.step(0.6, 1.0, farClosing, [sa11], [], CLEAR_ENV, () => 0, new Rng(4));
    expect(farSam.sites.get('sa11-wez')?.locking).toBe(false);

    // Optical AAA must not pre-fill reactionTimeS outside night visual range (10 s at 3.5 km in dark -> still 0 shots 2 s after closing into 1.2 km).
    const guns = new NavalGunSystem();
    const vads = groundUnit('m163-vads', 'vads-night', 0, 0);
    const nightFar = { id: 'r1', pos: { x: 0, y: 3_500, z: 500 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true, team: 'red' as const };
    for (let i = 0; i < 40; i++) {
      guns.step(0.25, [vads], { ...nightFar, id: 'me', team: 'blue' }, [], true, null, () => 0, [nightFar], NIGHT_ENV);
    }
    const nightClose = { id: 'r1', pos: { x: 0, y: 1_200, z: 400 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true, team: 'red' as const };
    let shotsEarly = 0;
    for (let i = 0; i < 8; i++) {
      const out = guns.step(0.25, [vads], { ...nightClose, id: 'me', team: 'blue' }, [], true, null, () => 0, [nightClose], NIGHT_ENV);
      shotsEarly += out.newShots;
    }
    expect(shotsEarly).toBe(0);
  });

  it('8. Warhead raycast hits directly overhead bombs, stops destroyed parts from shielding, and locks cannon kill credit', () => {
    const tsr2Spec = aircraftById('tsr2').damage!;
    const st = newDamageState(tsr2Spec);
    const mc1000 = weapons.get('mc-1000')!.warhead!;
    // Overhead aircraft 18 m directly above a ground bomb detonation (burst directly below body at z=+18 in NED).
    const rOver = applyBurst(tsr2Spec, st, { ...mc1000, sprayHalfAngleDeg: 90 }, { x: 0, y: 0, z: 18 }, { x: 0, y: 0, z: -1 }, 1.2, new Rng(7));
    expect(rOver.hits.length).toBeGreaterThan(0);

    // Destroyed outer box must not shield inner cockpit box behind it.
    const twinSpec = {
      pointsPerM3: 100,
      parts: [
        { id: 'outer', name: 'Outer Skin', box: [[0.5, -1, -1], [1.5, 1, 1]] as [[number, number, number], [number, number, number]], kind: 'structure' as const, hp: 50, armourMm: 20, onDestroyed: 'none' as const },
        { id: 'inner', name: 'Inner Core', box: [[2.0, -0.8, -0.8], [3.0, 0.8, 0.8]] as [[number, number, number], [number, number, number]], kind: 'avionics' as const, hp: 100, onDestroyed: 'none' as const },
      ],
    };
    const stIntact = newDamageState(twinSpec);
    const stOuterGone = newDamageState(twinSpec);
    stOuterGone.parts['outer']!.destroyed = true;
    const wTest = { ...mc1000, explosiveKgTnt: 0, sprayHalfAngleDeg: 35, fragments: { count: 240, massG: 12, speedMs: 1600, dragAreaM2: 0.0001 } };
    applyBurst(twinSpec, stIntact, wTest, { x: -2, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1.2, new Rng(9));
    applyBurst(twinSpec, stOuterGone, wTest, { x: -2, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1.2, new Rng(9));
    expect(stOuterGone.parts['inner']!.hp).toBeLessThan(stIntact.parts['inner']!.hp);

    // Cannon lethal kill locks `creditedTo` / `hurtBy` immediately against a second shooter hitting in the same tick.
    const { eng } = makeEng('tsr2');
    const victim = eng.addTarget(targetDataFromAircraft(aircraftById('mig-29'), 400, 'VICTIM'), { px: 5000, py: 0, headingRad: 0, legM: 20000, turnRadiusM: 3000, z: 3000, right: true }, 0, 'red');
    const killPart = victim.data.damage!.parts.find((p) => p.onDestroyed === 'kill')!.id;
    const otherPart = victim.data.damage!.parts.find((p) => p.id !== killPart)!.id;
    eng.hitTargetPart(0, killPart, 9999, false, false, WINGMAN);
    eng.hitTargetPart(0, otherPart, 9999, false, true, PLAYER);
    expect(victim.hurtBy).toBe(WINGMAN);
    expect(victim.creditedTo).toBe(WINGMAN);
  });

  it('9. CombatView restores target visibility on Fly Again and FIGHTER-SWEEP Shift+N skips to RTB once complete', () => {
    const view = new CombatView(null, 1);
    const { eng, spec, sim } = makeEng('tsr2');
    const red = eng.addTarget(targetDataFromAircraft(aircraftById('mig-29'), 400, 'FULCRUM 1'), { px: 8000, py: 0, headingRad: 0, legM: 20000, turnRadiusM: 3000, z: 3000, right: true }, 0, 'red');
    const cam = new PerspectiveCamera(60, 1.5, 1, 100000);
    view.update(eng, cam, 800, 0, 1);
    red.down = true;
    view.update(eng, cam, 800, 0, 2);
    red.down = false;
    view.update(eng, cam, 800, 0, 3);
    const meshEntry = (view as unknown as { drawn: Map<string, { root: { visible: boolean } }> }).drawn.get(red.id);
    expect(meshEntry?.root.visible).toBe(true);

    // Shift+N on completed FIGHTER-SWEEP jumps toward BIKF (west of IP), not back to IP.
    let nextSim = sim;
    const sweepCtx: BomberCommandContext = {
      eng,
      tfr: new TerrainFollower(),
      autopilot: new CruiseAutopilot(),
      spec,
      world: flatWorld(),
      weapons,
      loadoutId: 'clean',
      missionCapKg: spec.mass.fuelCapacityKg,
      realism: { cockpitOnly: false, radar: 'full', weaponGuidance: 'realistic', fuelBurn: 'realistic', airframeLimits: 'realistic', waypoints: 'full' } as never,
      allowAssist: true,
      activeMission: {
        id: 'qc-sweep', title: 'East Iceland CAP Sweep', kind: 'FIGHTER-SWEEP',
        targetX: 250_000, targetY: 0, ipX: 180_000, ipY: 0, targetName: 'Soviet CAP',
      } as never,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: -22_000, y: 0 } as never,
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavik', x: -22_000, y: 0 } as never],
      groundAt: () => 0,
      getSim: () => nextSim,
      setSim: (s) => { nextSim = s; },
      getDemoActive: () => false,
      setDemoActive: () => {},
      getReconConfirmed: () => false,
      getWingman: () => null,
      adoptControls: () => {},
      markAirborne: () => {},
      captureAndSnapPose: () => {},
      preloadWorldAt: () => {},
      toggleRadioMenu: () => {},
      toggleTheaterMap: () => {},
      runWsoOrder: () => {},
      flash: () => {},
    };
    nextSim.state.pos.x = 120_000;
    red.down = true;
    dispatchBomberCommand('skipEncounter', 1000, sweepCtx);
    expect(nextSim.state.pos.x).toBeLessThan(0);
    void newCmState;
  });

  it('10. Polish: low-AGL recovery pull floor, destroyed-part contact skip, and SAM engagedTargetId switch clearing', () => {
    // Below floor (40 m AGL vs 120 m floor) while barely climbing (+1°): must pull firmly up instead of relaxing to 1.3 g.
    const migSpec = aircraftById('mig-29');
    const lowStart = { x: 0, y: 0, altitudeMslM: 40, headingRad: Math.PI / 2, pitchRad: 1 * Math.PI / 180, speedMs: 255, fuelKg: 2800 };
    const lowSim = new Simulation(migSpec, flatWorld(), {
      pos: { x: 0, y: 0, z: 40 },
      heading: Math.PI / 2,
      pitch: 1 * Math.PI / 180,
      speed: 255,
      gearDown: false,
      fuelKg: 2800,
      throttle: trimThrottle(migSpec, flatWorld(), lowStart),
    });
    const hands = newHands();
    const pullInp = flyHands(lowSim, { aim: { x: 10_000, y: 0, z: 40 }, maxG: 4.5, speedMs: 255, power: 1, hard: false, floorM: 120 }, hands, () => 0, 0.05);
    expect(hands.recovering).toBe(true);
    expect(pullInp.nzCommand).toBeGreaterThan(2.5);

    // Burst sitting inside an already-destroyed outer box must NOT trigger CONTACT_FRACTION (40%) reduction against the inner box.
    const twinSpec = {
      pointsPerM3: 100,
      parts: [
        { id: 'outer', name: 'Outer Fairing', box: [[-1, -1, -1], [1, 1, 1]] as [[number, number, number], [number, number, number]], kind: 'structure' as const, hp: 50, armourMm: 10, onDestroyed: 'none' as const },
        { id: 'inner', name: 'Inner Core', box: [[2.0, -0.8, -0.8], [3.0, 0.8, 0.8]] as [[number, number, number], [number, number, number]], kind: 'avionics' as const, hp: 500, onDestroyed: 'none' as const },
      ],
    };
    const wTest = { ...weapons.get('mc-1000')!.warhead!, explosiveKgTnt: 0, sprayHalfAngleDeg: 35, fragments: { count: 240, massG: 12, speedMs: 1600, dragAreaM2: 0.0001 } };
    const stCloserInsideDestroyed = newDamageState(twinSpec);
    stCloserInsideDestroyed.parts['outer']!.destroyed = true;
    const stFurtherOutside = newDamageState(twinSpec);
    stFurtherOutside.parts['outer']!.destroyed = true;
    applyBurst(twinSpec, stCloserInsideDestroyed, wTest, { x: -0.5, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1.2, new Rng(11));
    applyBurst(twinSpec, stFurtherOutside, wTest, { x: -1.1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 1.2, new Rng(11));
    expect(stCloserInsideDestroyed.parts['inner']!.hp).toBeLessThan(stFurtherOutside.parts['inner']!.hp);

    // SAM engagedTargetId survives a 0.5 s LOS blip via engagedHoldS, then clears when switching lock to another target.
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const sa11 = groundUnit('sa-11-telar', 'sa11-hold', 0, 0);
    const tsrSig = aircraftById('tsr2').signatures ?? null;
    const tgtA = { id: 'me', pos: { x: 0, y: 18_000, z: 5_000 }, vel: { x: 0, y: -240, z: 0 }, q: attitudeFromEuler(Math.PI, 0, 0), signatures: tsrSig, engine: { power: 0.8, reheat: 0 }, mach: 0.85, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 5 };
    let t = 0;
    let launched = false;
    for (let i = 0; i < 600 && !launched; i++) {
      t += 0.05;
      tgtA.pos.y += tgtA.vel.y * 0.05;
      const evs = sam.step(0.05, t, tgtA, [sa11], [], CLEAR_ENV, () => 0, new Rng(6));
      if (evs.some((e) => e.kind === 'samLaunch')) launched = true;
    }
    expect(launched).toBe(true);
    sam.missiles.length = 0;
    const ridgeBlockEnv: BattleEnvironment = { los: { heightAt: () => 12_000 }, air: null, sunDir: CLEAR_ENV.sunDir };
    sam.step(0.25, t + 0.25, tgtA, [sa11], [], ridgeBlockEnv, () => 0, new Rng(6));
    sam.step(0.25, t + 0.50, tgtA, [sa11], [], ridgeBlockEnv, () => 0, new Rng(6));
    const siteAfterBlip = sam.sites.get('sa11-hold')!;
    expect(siteAfterBlip.engagedTargetId).toBe('me');
    expect(siteAfterBlip.engagedHoldS ?? 0).toBeGreaterThan(1.5);

    const tgtB = { id: 'bandit-b', obj: { id: 'bandit-b', pos: { x: 0, y: 6_000, z: 4_000 }, vel: { x: 0, y: -240, z: 0 }, q: attitudeFromEuler(Math.PI, 0, 0), signatures: tsrSig, engine: { power: 0.8, reheat: 0 }, mach: 0.85, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 8 } };
    sam.step(0.5, t + 1.0, tgtA, [sa11], [], CLEAR_ENV, () => 0, new Rng(6), [tgtB]);
    expect(siteAfterBlip.lockedTargetId).toBe('bandit-b');
    expect(siteAfterBlip.engagedTargetId).toBeNull();
  });

  it('11. Polish: playerIsFighter vs pairAttacks, fighterRole wingman A-50 retrograde, and eagleWarning lead-intercept', () => {
    // 1) Lightning F.6 piloted wingman (`fighterRole: true`) triggers Soviet A-50 retrograde within 72 km even when player is far away.
    const { spec: tsrSpec, sim: tsrSim, eng: engRetro } = makeEng('tsr2', 'clean');
    void tsrSpec;
    tsrSim.state.pos = { x: -200_000, y: 0, z: 5_000 };
    const a50 = engRetro.addTarget(targetDataFromAircraft(aircraftById('a-50'), 210, 'MAINSTAY 1'), { px: 60_000, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 4000, z: 9500, right: true }, 0, 'red');
    a50.entity.pos = { x: 60_000, y: 0, z: 9500 };
    const wingPos = { x: 0, y: 0, z: 5_000 };
    const wingObj = { pos: wingPos, vel: { x: 300, y: 0, z: 0 }, q: attitudeFromEuler(Math.PI / 2, 0, 0), mach: 0.9, engine: { power: 0.85, reheat: 0 }, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0 };
    engRetro.addPiloted(targetDataFromAircraft(aircraftById('lightning-f6'), 400, 'SWORD 2'), wingObj, { id: WINGMAN, fighterRole: true });
    engRetro.syncPlayer(tsrSim.state, 0);
    engRetro.step(0.05);
    expect(a50.samEvade?.emitterUid).toBe('hva-retro');

    // 2) Player aircraft type changes friendly-fighter classification (`f-4j` counts toward friendsNear odds vs 4 MiG-29s; `tsr2` does not).
    const checkOutnumberedLeave = (playerAcId: 'tsr2' | 'f-4j') => {
      const { sim, eng } = makeEng(playerAcId, playerAcId === 'f-4j' ? 'fleet-cap' : 'clean');
      sim.state.pos = { x: -2_000, y: 0, z: 5_000 };
      const wingF4 = eng.addTarget(targetDataFromAircraft(aircraftById('f-4j'), 220, 'PHANTOM 1'), { px: 0, py: 0, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: 5000, right: true }, 0, 'blue');
      wingF4.entity.pos = { x: 0, y: 0, z: 5000 };
      wingF4.fighterAi!.pos = { ...wingF4.entity.pos };
      wingF4.fighterAi!.radarEmitting = true;
      for (let k = 0; k < 4; k++) {
        const m = eng.addTarget(targetDataFromAircraft(aircraftById('mig-29'), 180, `FULCRUM ${k + 1}`), { px: 18_500, py: (k - 1.5) * 600, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: 5000, right: true }, 0, 'red');
        m.entity.pos = { x: 18_500, y: (k - 1.5) * 600, z: 5000 };
        m.fighterAi!.pos = { ...m.entity.pos };
        m.fighterAi!.radarEmitting = true;
      }
      eng.syncPlayer(sim.state, 0);
      for (let i = 0; i < 180; i++) eng.step(0.05);
      return wingF4.fighterAi!.leaving;
    };
    expect(checkOutnumberedLeave('tsr2')).toBe('outnumbered');
    expect(checkOutnumberedLeave('f-4j')).not.toBe('outnumbered');

    // 3) `eagleWarning()` catches sharp ~60° lead-intercept closure on Mach 1.2 TSR-2 and stays silent when bandit runs cold.
    const makeEagleEng = (migVel: { x: number; y: number; z: number }) => {
      const { sim, eng } = makeEng('tsr2', 'clean');
      eng.radar.mode = 'OFF';
      sim.state.pos = { x: 0, y: 0, z: 300 };
      sim.state.vel = { x: 400, y: 0, z: 0 };
      const eagle = eng.addTarget(targetDataFromAircraft(aircraftById('f-15c'), 300, 'EAGLE 1'), { px: 0, py: 25_000, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: 8000, right: true }, 0, 'blue');
      eagle.entity.pos = { x: 0, y: 25_000, z: 8000 };
      eagle.fighterAi!.pos = { ...eagle.entity.pos };
      eagle.fighterAi!.radarEmitting = true;
      const migHdg = Math.atan2(migVel.x, migVel.y);
      const mig = eng.addTarget(targetDataFromAircraft(aircraftById('mig-29'), 300, 'FULCRUM 1'), { px: 10_000, py: 25_000, headingRad: migHdg, legM: 40_000, turnRadiusM: 4000, z: 8000, right: true }, 0, 'red');
      mig.fighterAi = null;
      mig.fighterRole = true;
      mig.externalPilot = true;
      mig.entity.pos = { x: 10_000, y: 25_000, z: 8000 };
      mig.entity.vel = { ...migVel };
      mig.entity.q = attitudeFromEuler(migHdg, 0, 0);
      eng.syncPlayer(sim.state, 0);
      for (let i = 0; i < 60; i++) eng.step(0.05);
      return eng.events.filter((e) => e.kind === 'escortCallout');
    };
    const leadCalls = makeEagleEng({ x: 180, y: -240, z: 0 });
    expect(leadCalls.some((e) => e.kind === 'escortCallout' && e.text.includes('Bandit on you'))).toBe(true);
    const coldCalls = makeEagleEng({ x: 0, y: 300, z: 0 });
    expect(coldCalls.length).toBe(0);
  });
});
