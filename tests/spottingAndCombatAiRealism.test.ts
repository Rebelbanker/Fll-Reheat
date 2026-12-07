import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { parseTarget } from '../src/data/targetLoader';
import { weaponLibrary } from '../src/data/weapons';
import { AirborneRadar } from '../src/sim/avionics/radar';
import { RwrSystem } from '../src/sim/avionics/rwr';
import { WsoDirector } from '../src/sim/avionics/wso';
import { aircraftHasRwr, stepAiCrews } from '../src/sim/combat/aiCrewCm';
import { targetDataFromAircraft } from '../src/sim/combat/aiTraffic';
import { computeGuidanceCommand, updateAgMissileTarget } from '../src/sim/combat/combatGuidance';
import { stepCombatGuns } from '../src/sim/combat/combatGuns';
import { Engagement } from '../src/sim/combat/engagement';
import { newCmState, type CombatEvent, type CountermeasureState, type MissileInFlight } from '../src/sim/combat/engagementTypes';
import {
  F15C_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  createFighterAi,
  daylightVisualFactor,
  evaluateFighterVisual,
  fighterUpFromState,
  selectFighterTarget,
  stepFighterAi,
  visualSizeFactor,
} from '../src/sim/combat/fighterAi';
import { flightSpecOf, newMissileFlight } from '../src/sim/combat/missileFlight';
import { NavalGunSystem } from '../src/sim/combat/navalGuns';
import { NatoIads } from '../src/sim/combat/natoIads';
import { SAM_CATALOG, SamDefenseDirector } from '../src/sim/combat/samSite';
import { SovietIads } from '../src/sim/combat/sovietIads';
import { WingmanDirector } from '../src/sim/combat/wingman';
import { Rng } from '../src/sim/battle/rng';
import { newSeeker } from '../src/sim/sensors/seeker';
import {
  attitudeFromEuler,
  flatWorld,
  loadoutEffect,
  qRotate,
  scale,
  startAirborne,
  trimThrottle,
  type BattleEnvironment,
  type CountermeasureFit,
  type CountermeasureSpec,
  type Decoy,
  type GroundTarget,
  type NavalTrackedAircraft,
  type SensedObject,
  type Vec3,
} from '../src/sim';
import { wingmanKit } from './wingmanKit';

const WEAPONS = weaponLibrary();
const weaponById = (id: string) => WEAPONS.get(id)!;

const DAY_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: -0.5, z: 0.7 },
};

const NIGHT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.2, y: 0.8, z: -0.35 },
};

function makeGround(id: string, uid: string, x = 0, y = 0, headingRad = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  expect(type, `Missing ground type ${id}`).toBeDefined();
  return { uid, type, pos: { x, y, z: 0 }, headingRad, damage: 0, destroyed: false };
}

function makeObj(id: string, aircraftId: string, pos: Vec3, vel: Vec3, reheat = 0, ecmDb = 0): SensedObject {
  const spec = aircraftById(aircraftId);
  const hdg = Math.atan2(vel.x, vel.y);
  return {
    id,
    pos: { ...pos },
    vel: { ...vel },
    q: attitudeFromEuler(hdg, 0, 0),
    mach: Math.hypot(vel.x, vel.y, vel.z) / 340,
    engine: { power: 0.8, reheat },
    gearDown: 0,
    bayOpen: 0,
    signatures: spec.signatures ?? null,
    storesRcsM2: 0,
    ecmDb,
    seed: 17,
  };
}

function makeTracked(id: string, aircraftId: string, pos: Vec3, vel: Vec3, team: 'blue' | 'red' = 'red'): NavalTrackedAircraft & { team: 'blue' | 'red' } {
  const spec = aircraftById(aircraftId);
  return { id, name: spec.name, isPlayer: false, obj: makeObj(id, aircraftId, pos, vel), alive: true, team };
}

function setupPlayerEng(
  aircraftId: 'tsr2' | 'f-15c',
  loadoutId: string | null,
  x: number,
  y: number,
  altM: number,
  hdgRad: number,
  speedMs: number,
  env: BattleEnvironment = DAY_ENV,
) {
  const spec = aircraftById(aircraftId);
  const world = flatWorld();
  const effect = loadoutId
    ? loadoutEffect(spec, loadoutId, WEAPONS).effect
    : {
        stores: [],
        dragAreaM2: 0,
        massKg: 0,
        momentKgM: { x: 0, y: 0, z: 0 },
        inertia: { ixx: 0, iyy: 0, izz: 0, ixz: 0 },
        cgShiftM: 0,
        rcsM2: 0,
        auxFuelKg: 0,
      };
  const opts = { x, y, altitudeMslM: altM, headingRad: hdgRad, speedMs, fuelKg: 7000, stores: effect };
  const thr = trimThrottle(spec, world, opts);
  const sim = startAirborne(spec, world, { ...opts, throttle: thr });
  const eng = new Engagement({
    env,
    player: sim.state,
    playerSignatures: spec.signatures ?? null,
    playerStoresRcsM2: effect.rcsM2,
    stores: effect.stores,
    groundAt: () => 0,
    playerAircraftId: aircraftId,
  });
  return { sim, eng, effect };
}

function ridgeTerrain(ridgeX: number, halfWidthM: number, peakZ: number) {
  return {
    heightAt(x: number, _y: number): number {
      const d = Math.abs(x - ridgeX);
      if (d >= halfWidthM) return 0;
      return peakZ * Math.cos((d / halfWidthM) * (Math.PI / 2));
    },
  };
}

describe('Realistic Spotting, Wingman/WSO Gating & Living Combat AI (Pack 1 & Pack 2)', () => {
  it('1. models daylight/twilight, target presented area, high-altitude contrails & sun glare across visual sensors', () => {
    expect(daylightVisualFactor(0.6, false)).toBe(1.0);
    expect(daylightVisualFactor(-0.35, false)).toBeLessThan(0.22);
    expect(daylightVisualFactor(-0.35, true)).toBeGreaterThan(daylightVisualFactor(-0.35, false) * 2.5);
    expect(visualSizeFactor(180)).toBeGreaterThan(visualSizeFactor(35));

    const spotterPos: Vec3 = { x: 0, y: 0, z: 4_000 };
    const spotterFwd: Vec3 = { x: 0, y: 1, z: 0 };
    const spotterUp = fighterUpFromState({ headingRad: 0, pitchRad: 0, bankRad: 0 });
    const tgtPos: Vec3 = { x: 0, y: 8_200, z: 4_200 };

    const dayHeavy = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, spotterPos, spotterFwd, tgtPos,
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 180, sunDir: DAY_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    const nightFighter = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, spotterPos, spotterFwd, tgtPos,
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 35, sunDir: NIGHT_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    expect(dayHeavy.detected).toBe(true);
    expect(nightFighter.detected).toBe(false);

    // Sunlit high-alt contrails (>= 7,800 m) extend visual range vs medium altitude
    const contrailCheck = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, { x: 0, y: 0, z: 8_500 }, spotterFwd, { x: 0, y: 16_000, z: 8_600 },
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 45, sunDir: DAY_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    const midCheck = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, { x: 0, y: 0, z: 3_500 }, spotterFwd, { x: 0, y: 16_000, z: 3_600 },
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 45, sunDir: DAY_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    expect(contrailCheck.detected).toBe(true);
    expect(midCheck.detected).toBe(false);

    // Direct sun glare (sunZ > 0.05 and dot > 0.97) cuts visual range with blockedBy = 'glare'
    const glareEnv: BattleEnvironment = { los: null, air: null, sunDir: { x: 0, y: 0.99, z: 0.14 } };
    const noGlare = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, spotterPos, spotterFwd, { x: 0, y: 7_500, z: 4_800 },
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 45, sunDir: DAY_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    const glare = evaluateFighterVisual(
      MIG29_FIGHTER_SPEC, spotterPos, spotterFwd, { x: 0, y: 7_500, z: 4_800 },
      { fighterUp: spotterUp, targetInReheat: false, targetVisualAreaM2: 45, sunDir: glareEnv.sunDir, los: null, groundAt: () => 0 },
    );
    expect(noGlare.detected).toBe(true);
    expect(glare.detected).toBe(false);
    expect(glare.blockedBy).toBe('glare');

    // Optical AAA (no radar track): shrinks effective engagement range at night vs daylight
    const optBattery = { ...makeGround('m163-vads', 'vads-1', 0, 0), headingRad: 0 };
    const redJet = { ...makeObj('red-1', 'mig-23mld', { x: 0, y: 1_900, z: 180 }, { x: 0, y: -250, z: 0 }), alive: true, nz: 1, team: 'red' as const };
    const dummyBlue = { ...redJet, alive: false, nz: 1 };
    const dayGuns = new NavalGunSystem();
    const nightGuns = new NavalGunSystem();
    let daySpotted = 0;
    let nightSpotted = 0;
    for (let i = 0; i < 12; i++) {
      const rDay = dayGuns.step(0.5, [optBattery], dummyBlue, [], true, null, () => 0, [redJet], { sunDir: DAY_ENV.sunDir });
      const rNight = nightGuns.step(0.5, [optBattery], dummyBlue, [], true, null, () => 0, [redJet], { sunDir: NIGHT_ENV.sunDir });
      daySpotted += rDay.spottedContacts.length;
      nightSpotted += rNight.spottedContacts.length;
    }
    expect(daySpotted).toBeGreaterThan(0);
    expect(nightSpotted).toBe(0);
  });

  it('2. gates WingmanDirector threat detection to sensors (no 32 km behind-the-back ESP on Lazur EMCON fighters)', () => {
    const { sim, eng, effect } = setupPlayerEng('tsr2', 'maritime-strike', 10_000, 0, 2_200, Math.PI / 2, 240);
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(effect.stores);
    wm.setRoute([
      { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
      { code: 'TGT', label: 'TGT', kind: 'target', x: 75_000, y: 0, altitudeFt: 500 },
    ]);
    wm.spawnInFormation(sim.state);

    // Place a radar-silent Lazur EMCON MiG-29 BEHIND the wingman at 15 km (out of forward radar/optical arc)
    const mig = eng.addTarget(
      targetDataFromAircraft(aircraftById('mig-29'), 250),
      { px: -5_000, py: 0, headingRad: Math.PI / 2, legM: 20_000, turnRadiusM: 4_000, z: 2_500, right: true },
      0,
      'red',
    );
    mig.fighterAi!.radarEmitting = false;
    mig.entity.pos = { x: -5_000, y: 0, z: 2_500 };

    wm.step(0.25, sim.state, eng, () => 0, true);
    const callouts = wm.drainCallouts().map((c) => c.text);
    expect(wm.state.evading).toBe(false);
    expect(callouts.some((c) => c.includes('Spiked'))).toBe(false);

    // Moving the silent MiG into the wingman's forward scan (18 km ahead) triggers detection as closing bandit (NOT "Spiked")
    mig.entity.pos = { x: 28_000, y: 0, z: 2_500 };
    mig.entity.vel = { x: -240, y: 0, z: 0 };
    // A second or so to pick it up on radar.
    for (let i = 0; i < 6; i++) wm.step(0.25, sim.state, eng, () => 0, true);
    const fwdCalls = wm.drainCallouts().map((c) => c.text);
    expect(wm.state.evading).toBe(true);
    expect(fwdCalls.some((c) => c.includes('Bandit closing') && !c.includes('Spiked'))).toBe(true);
  });

  it('3. enforces WsoDirector visual night/rear-arc limits, optical passive-IR gating & sensor-gated ground designation', () => {
    const qHost = attitudeFromEuler(0, 0, 0);
    const fwd = qRotate(qHost, { x: 1, y: 0, z: 0 });
    const hostFwd = {
      pos: { x: 0, y: 0, z: 2_500 },
      vel: scale(fwd, 260),
      q: qHost,
      weightOnWheels: false,
      reheat: 0,
    };

    const runWsoVisual = (env: BattleEnvironment, banditPos: Vec3, banditVel: Vec3) => {
      const wso = new WsoDirector('tsr2');
      const radar = new AirborneRadar();
      radar.setMode('OFF');
      const rwr = new RwrSystem();
      const callouts: string[] = [];
      const tsrStores = loadoutEffect(aircraftById('tsr2'), 'sead-alarm', WEAPONS).effect.stores;
      for (let i = 0; i < 6; i++) {
        wso.step(0.5, hostFwd, {
          stores: tsrStores,
          ground: [],
          designatedUid: null,
          selectedAgWeapon: null,
          lgbInFlight: false,
          radar,
          rwr,
          env,
          airThreats: [
            {
              id: 'mig-1',
              name: 'MiG-29 Fulcrum',
              pos: banditPos,
              vel: banditVel,
              visualAreaM2: 35,
            },
          ],
          incomingSams: [],
        });
        for (const c of wso.drainCallouts()) callouts.push(c.text);
      }
      return callouts;
    };

    // Daylight forward hostile @ 4.8 km -> called visually ("Bandit, ..."); same geometry at night -> unseen
    const dayCalls = runWsoVisual(
      DAY_ENV,
      { x: fwd.x * 4_800, y: fwd.y * 4_800, z: 2_600 },
      scale(fwd, -240),
    );
    const nightCalls = runWsoVisual(
      NIGHT_ENV,
      { x: fwd.x * 4_800, y: fwd.y * 4_800, z: 2_600 },
      scale(fwd, -240),
    );
    expect(dayCalls.some((t) => t.startsWith('Bandit,'))).toBe(true);
    expect(nightCalls.some((t) => t.startsWith('Bandit,'))).toBe(false);

    // TSR-2 limited rear view blocks unalerted rear visual > 4.5 km
    const rearCalls = runWsoVisual(
      DAY_ENV,
      { x: -fwd.x * 5_800, y: -fwd.y * 5_800, z: 2_600 },
      scale(fwd, 240),
    );
    expect(rearCalls.some((t) => t.includes('Check six!') || t.startsWith('Bandit,'))).toBe(false);

    // Terrain-occluded passive IR missile is NOT called; clear close-in IR missile IS called
    const ridgeLos = { heightAt: ridgeTerrain(1_500, 700, 3_500).heightAt } as unknown as NonNullable<BattleEnvironment['los']>;
    const ridgeEnv: BattleEnvironment = { los: ridgeLos, air: null, sunDir: DAY_ENV.sunDir };
    const lowHost = { ...hostFwd, pos: { x: 3_000, y: 0, z: 600 } };
    const blockedWso = new WsoDirector('tsr2');
    const clearWso = new WsoDirector('tsr2');
    const irRadar = new AirborneRadar();
    irRadar.setMode('OFF');
    blockedWso.step(0.25, lowHost, {
      stores: [],
      ground: [],
      designatedUid: null,
      selectedAgWeapon: null,
      lgbInFlight: false,
      radar: irRadar,
      rwr: new RwrSystem(),
      env: ridgeEnv,
      incomingSams: [{ id: 'ir-1', name: 'R-73', pos: { x: 0, y: 0, z: 600 }, kind: 'aam-ir' }],
    });
    clearWso.step(0.25, lowHost, {
      stores: [],
      ground: [],
      designatedUid: null,
      selectedAgWeapon: null,
      lgbInFlight: false,
      radar: irRadar,
      rwr: new RwrSystem(),
      env: DAY_ENV,
      incomingSams: [{ id: 'ir-1', name: 'R-73', pos: { x: 0, y: 0, z: 600 }, kind: 'aam-ir' }],
    });
    expect(blockedWso.drainCallouts().some((c) => c.text.includes('Missile launch!'))).toBe(false);
    expect(clearWso.drainCallouts().some((c) => c.text.includes('Missile launch!'))).toBe(true);

    // Passive non-emitting ground target beyond 22 km with zero radar contact is NOT auto-designated
    const agWso = new WsoDirector('tsr2');
    const gRadar = new AirborneRadar();
    gRadar.setMode('OFF');
    let designated: string | null = null;
    agWso.step(0.5, hostFwd, {
      stores: loadoutEffect(aircraftById('tsr2'), 'sead-alarm', WEAPONS).effect.stores,
      ground: [makeGround('t-80bv', 'tank-far', fwd.x * 28_000, fwd.y * 28_000)],
      designatedUid: null,
      selectedAgWeapon: weaponById('agm-65d'),
      lgbInFlight: false,
      radar: gRadar,
      rwr: new RwrSystem(),
      env: DAY_ENV,
      designateGround: (uid) => {
        designated = uid;
      },
    });
    expect(designated).toBeNull();
  });

  it('4. gates aiCrewCm SAM RWR warnings with aircraftHasRwr() and scales night missile plume detection', () => {
    expect(aircraftHasRwr('yak-38')).toBe(false);
    expect(aircraftHasRwr('an-12')).toBe(false);
    expect(aircraftHasRwr('an-22')).toBe(false);
    expect(aircraftHasRwr('mi-8')).toBe(false);
    expect(aircraftHasRwr('ka-27')).toBe(false);
    expect(aircraftHasRwr('hh-3e')).toBe(false);
    expect(aircraftHasRwr('mig-29')).toBe(true);
    expect(aircraftHasRwr('tu-22m3')).toBe(true);

    const migSpec = aircraftById('mig-29');
    const yakSpec = aircraftById('yak-38');
    const fitWithCrew: CountermeasureFit = {
      dispensers: [],
      crew: {
        seeRangeM: 3_500,
        seeRatePerS: 10,
        aspect: { rear: 1, side: 1, front: 1 },
        minVisibility: 0.1,
        trailS: 12,
        reactionS: 0.3,
        program: { salvos: 1, intervalS: 1, flaresPerSalvo: 2, chaffPerSalvo: 0 },
      },
    };

    const makeCrewSetup = (spec: typeof migSpec) => {
      const { eng } = setupPlayerEng('f-15c', null, -80_000, 0, 5_000, 0, 240, NIGHT_ENV);
      const t = eng.addTarget(
        targetDataFromAircraft(spec, 240),
        { px: 0, py: 0, headingRad: 0, legM: 10_000, turnRadiusM: 4_000, z: 5_000, right: true },
        0,
        'red',
      );
      const cmMap = new Map<string, CountermeasureState>([[t.id, newCmState(fitWithCrew)]]);
      return { t, cmMap, b: eng.b };
    };

    // Night SAM plume: bright 1.5s motor plume seen at 8.2 km astern (<= 7_500*1.25=9_375), post-burnout 10s coasting smoke unseen!
    const events: CombatEvent[] = [];
    const rBoost = makeCrewSetup(migSpec);
    const rCoast = makeCrewSetup(migSpec);
    const boostAft = qRotate(rBoost.t.entity.q, { x: -1, y: 0, z: 0 });
    const samPos: Vec3 = {
      x: rBoost.t.entity.pos.x + boostAft.x * 8_200,
      y: rBoost.t.entity.pos.y + boostAft.y * 8_200,
      z: rBoost.t.entity.pos.z + boostAft.z * 8_200,
    };
    let boostDispensed = 0;
    let coastDispensed = 0;
    for (let k = 0; k < 6; k++) {
      stepAiCrews({
        targets: [rBoost.t],
        missiles: [],
        samMissiles: [{ id: 'sm-boost', team: 'blue', targetId: 'other', pos: samPos, ageS: 1.5 }],
        cm: rBoost.cmMap,
        b: rBoost.b,
        events,
        time: 5.0 + k * 0.6,
        enemySkill: 1.0,
        isAlive: () => true,
        dispense: () => { boostDispensed++; return true; },
      });
      stepAiCrews({
        targets: [rCoast.t],
        missiles: [],
        samMissiles: [{ id: 'sm-coast', team: 'blue', targetId: 'other', pos: samPos, ageS: 10.0 }],
        cm: rCoast.cmMap,
        b: rCoast.b,
        events,
        time: 5.0 + k * 0.6,
        enemySkill: 1.0,
        isAlive: () => true,
        dispense: () => { coastDispensed++; return true; },
      });
    }
    expect(boostDispensed + rBoost.cmMap.get(rBoost.t.id)!.queue.length).toBeGreaterThan(0);
    expect(coastDispensed + rCoast.cmMap.get(rCoast.t.id)!.queue.length).toBe(0);

    // Non-RWR Yak-38M does NOT get RWR targetedWarn at 20 km beyond visual range, whereas RWR-equipped MiG-29 DOES
    const farSam: Vec3 = { x: 0, y: 20_000, z: 5_000 };
    const rYak = makeCrewSetup(yakSpec);
    const rMig = makeCrewSetup(migSpec);
    stepAiCrews({
      targets: [rYak.t],
      missiles: [],
      samMissiles: [{ id: 'sm-far-y', team: 'blue', targetId: rYak.t.id, pos: farSam, ageS: 1.5 }],
      cm: rYak.cmMap,
      b: rYak.b,
      events,
      time: 5.0,
      enemySkill: 1.0,
      isAlive: () => true,
      dispense: () => true,
    });
    stepAiCrews({
      targets: [rMig.t],
      missiles: [],
      samMissiles: [{ id: 'sm-far-m', team: 'blue', targetId: rMig.t.id, pos: farSam, ageS: 1.5 }],
      cm: rMig.cmMap,
      b: rMig.b,
      events,
      time: 5.0,
      enemySkill: 1.0,
      isAlive: () => true,
      dispense: () => true,
    });
    expect(rYak.cmMap.get(rYak.t.id)!.seen.size).toBe(0);
    expect(rMig.cmMap.get(rMig.t.id)!.seen.has('sm-far-m')).toBe(true);
  });

  it('5. runs bomber tail gunners vs AI interceptors with ECM slowdown, HVA retrograde, damaged RTB & pair mutual defense', () => {
    // 5a. Bomber tail gunner tracks & shoots closing AI Blue interceptor with ECM slowdown and byPlayer = false
    const playerSpec = aircraftById('f-15c');
    const bearSpec = parseTarget(
      JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')),
      'tu-95',
    );
    const bearData = {
      id: bearSpec.id,
      name: bearSpec.name,
      signatures: bearSpec.signatures,
      power: bearSpec.power,
      speedKias: bearSpec.speedKias,
      cruiseMs: bearSpec.cruiseMs,
      damage: bearSpec.damage,
      gun: bearSpec.gun,
      enginesM: bearSpec.enginesM,
    };
    const makeGunEng = (ecmDb: number) => {
      const { sim, eng } = setupPlayerEng('f-15c', null, -80_000, -80_000, 12_000, 0, 240);
      const bear = eng.addTarget(
        bearData,
        { px: 0, py: 0, headingRad: 0, legM: 30_000, turnRadiusM: 6_000, z: 5_000, right: true },
        0,
        'red',
      );
      const aft = qRotate(bear.entity.q, { x: -1, y: 0, z: 0 });
      const interceptorPos = {
        x: bear.entity.pos.x + aft.x * 750,
        y: bear.entity.pos.y + aft.y * 750,
        z: bear.entity.pos.z + aft.z * 750,
      };
      const f15 = eng.addTarget(
        targetDataFromAircraft(playerSpec, 230),
        { px: interceptorPos.x, py: interceptorPos.y, headingRad: 0, legM: 30_000, turnRadiusM: 4_000, z: 5_000, right: true },
        0,
        'blue',
      );
      f15.entity.pos = interceptorPos;
      f15.entity.vel = scale(aft, -210);
      f15.entity.ecmDb = ecmDb;
      return { sim, eng, bear, f15 };
    };

    const clearRun = makeGunEng(0);
    const ecmRun = makeGunEng(12);
    const hitByPlayerFlags: boolean[] = [];
    for (let i = 0; i < 16; i++) {
      stepCombatGuns({
        dt: 0.2,
        time: i * 0.2,
        player: clearRun.sim.state,
        playerPrev: null,
        playerSpec: clearRun.eng.playerSpec,
        playerDamage: clearRun.eng.playerDamage,
        playerGun: {
          trigger: false, rounds: 0, firing: false, acc: 0,
          caliberMm: 20, name: 'M61', muzzleMs: 1030, stepS: 0.1, roundsPerBurst: 5, damage: 10,
        },
        targets: clearRun.eng.targets,
        shells: [],
        strike: clearRun.eng.strike,
        b: clearRun.eng.b,
        events: clearRun.eng.events,
        groundAt: () => 0,
        hitTargetPart: (_idx, _partId, _pts, _inc, byPlayer = true) => hitByPlayerFlags.push(byPlayer),
        hitPlayerParts: () => {},
      });
      stepCombatGuns({
        dt: 0.2,
        time: i * 0.2,
        player: ecmRun.sim.state,
        playerPrev: null,
        playerSpec: ecmRun.eng.playerSpec,
        playerDamage: ecmRun.eng.playerDamage,
        playerGun: {
          trigger: false, rounds: 0, firing: false, acc: 0,
          caliberMm: 20, name: 'M61', muzzleMs: 1030, stepS: 0.1, roundsPerBurst: 5, damage: 10,
        },
        targets: ecmRun.eng.targets,
        shells: [],
        strike: ecmRun.eng.strike,
        b: ecmRun.eng.b,
        events: ecmRun.eng.events,
        groundAt: () => 0,
        hitTargetPart: () => {},
        hitPlayerParts: () => {},
      });
    }
    expect(clearRun.bear.gun!.trackS).toBeGreaterThan(ecmRun.bear.gun!.trackS);
    if (hitByPlayerFlags.length > 0) {
      expect(hitByPlayerFlags.every((f) => f === false)).toBe(true);
    }

    // 5b. Radar-blind BVR fighter with 0 IR left aborts to RTB (whereas healthy radar stays in flight)
    const healthyMig = createFighterAi({ x: 0, y: 0, z: 4_000 }, 0, 260, { x: -50_000, y: 0, z: 4_000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    healthyMig.missilesLeft = 0;
    healthyMig.bvrMissilesLeft = 2;
    const baseStepInp = {
      dt: 0.25,
      hostilitiesOpen: true,
      playerPos: { x: 0, y: 12_000, z: 4_000 },
      playerVel: { x: 0, y: -250, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      carrierPos: null,
      missileThreatClosing: false,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    };
    stepFighterAi(healthyMig, {
      ...baseStepInp,
      weaponAvail: { irAvailableFrac: 0, bvrAvailableFrac: 1, irOperable: true, bvrOperable: true, gunOperable: true, radarOperable: true },
    });
    expect(healthyMig.mode).not.toBe('rtb');

    const mig = createFighterAi({ x: 0, y: 0, z: 4_000 }, 0, 260, { x: -50_000, y: 0, z: 4_000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    mig.missilesLeft = 0;
    mig.bvrMissilesLeft = 2;
    stepFighterAi(mig, {
      ...baseStepInp,
      weaponAvail: { irAvailableFrac: 0, bvrAvailableFrac: 1, irOperable: true, bvrOperable: true, gunOperable: true, radarOperable: false },
    });
    expect(mig.mode).toBe('rtb');

    // 5c. Pair mutual defense: threateningAlly prioritizes shooter attacking wingman/ally
    const f15Ai = createFighterAi({ x: 0, y: 0, z: 5_000 }, 0, 270, { x: 0, y: 0, z: 5_000 }, false, F15C_FIGHTER_SPEC, aircraftById('f-15c'));
    const threatRes = selectFighterTarget(
      f15Ai,
      [
        {
          id: 'farther-killer',
          name: 'MiG-29 Fulcrum',
          pos: { x: 0, y: 22_000, z: 5_000 },
          vel: { x: 0, y: -250, z: 0 },
          inReheat: false,
          rcsM2: 4,
          ecmDb: 0,
          isFighter: true,
          isPlayer: false,
          isHighValue: false,
          threateningAlly: true,
        },
        {
          id: 'closer-harmless',
          name: 'MiG-29 Fulcrum',
          pos: { x: 2_000, y: 16_000, z: 5_000 },
          vel: { x: 0, y: 250, z: 0 },
          inReheat: false,
          rcsM2: 4,
          ecmDb: 0,
          isFighter: true,
          isPlayer: false,
          isHighValue: false,
          threateningAlly: false,
        },
      ],
      { hostilitiesOpen: true, sunDir: DAY_ENV.sunDir, los: null, groundAt: () => 0 },
    );
    expect(threatRes?.candidate.id).toBe('farther-killer');

    // 5d. E-3A HVA retrograde triggers westbound escape when Red fighter closes inside 68 km
    const e3Spec = aircraftById('e-3a');
    const { eng: engHva } = setupPlayerEng('f-15c', null, -80_000, 0, 5_000, 0, 250);
    const e3 = engHva.addTarget(
      targetDataFromAircraft(e3Spec, 210),
      { px: -40_000, py: 0, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 8_000, z: 9_000, right: true },
      0,
      'blue',
    );
    const vxBefore = e3.entity.vel.x;
    const flanker = engHva.addTarget(
      targetDataFromAircraft(aircraftById('su-27s'), 270),
      { px: 5_000, py: 0, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 4_000, z: 7_000, right: true },
      0,
      'red',
    );
    flanker.entity.pos = { x: 5_000, y: 0, z: 7_000 };
    for (let i = 0; i < 40; i++) engHva.step(0.25);
    expect(e3.samEvade?.emitterUid).toBe('hva-retro');
    expect(e3.entity.vel.x).toBeLessThan(vxBefore);
  });

  it('6. runs passive-IR SA-13 Gopher (zero RWR emission + observeHeat acquisition + IR flare seduction)', () => {
    expect(SAM_CATALOG['sa-13-telar']?.guidanceMode).toBe('ir');
    const sa13 = makeGround('sa-13-telar', 'gopher-1', 0, 0);
    const sams = new SamDefenseDirector();
    sams.enabled = true;
    sams.enableDefects = false;

    const jet = makeObj('me', 'f-15c', { x: 0, y: -2_600, z: 900 }, { x: 0, y: 240, z: 0 }, 1.0);
    const rng = new Rng(23);
    let launched = false;
    for (let i = 0; i < 20; i++) {
      const evs = sams.step(0.5, i * 0.5, jet, [sa13], [], DAY_ENV, () => 0, rng);
      if (evs.some((e) => e.kind === 'samLaunch' && e.shooterUid === 'gopher-1')) launched = true;
      const rwr = sams.rwrState([sa13], i * 0.5, 'me');
      expect(rwr.managed.has('gopher-1')).toBe(false);
      expect(rwr.locking.has('gopher-1')).toBe(false);
      expect(rwr.launching.has('gopher-1')).toBe(false);
      if (launched) break;
    }
    expect(launched).toBe(true);

    // Chop throttle and drop hot flares inside 9M37M's seeker FOV -> seduced onto flare
    const msl = sams.missiles[0]!;
    expect(msl.spec.guidanceMode).toBe('ir');
    const idleJet = makeObj('me', 'f-15c', { x: 0, y: -800, z: 900 }, { x: 0, y: 240, z: 0 }, 0);
    idleJet.engine.power = 0.08;
    const flareSpec: CountermeasureSpec = {
      schemaVersion: 1,
      id: 'hot-flare',
      name: 'Hot Flare',
      kind: 'flare',
      flare: { peakHeat: 28, riseS: 0.1, burnS: 4, fadeS: 0.5, dragPerM: 0.03, pressureExponent: 0.5 },
      provenance: [],
    };
    const flare: Decoy = {
      id: 'flare:1',
      kind: 'flare',
      spec: flareSpec,
      pos: { x: msl.st.pos.x + 120, y: idleJet.pos.y - 20, z: idleJet.pos.z - 20 },
      vel: { x: 30, y: 120, z: -8 },
      ageS: 0.4,
      ownerId: 'me',
      done: false,
    };
    msl.st.pos = { x: 0, y: -1_800, z: 900 };
    msl.st.vel = { x: 0, y: 500, z: 0 };
    msl.st.t = 1.0;
    sams.step(0.1, 10.0, idleJet, [sa13], [flare], DAY_ENV, () => 0, rng);
    expect(msl.decoyedFlareId).toBe('flare:1');
  });

  it('7. models Tu-16K barrage EW vs NatoIads, A-50 Mainstay relay, and ALARM EMCON blink/loiter/re-acquire', () => {
    // 7a. Tu-16K barrage jamming degrades AN/FPS-93A radome detection along its 18 deg azimuth strobe
    const radome = makeGround('nato-radome', 'h1', 0, 0);
    const bomberPos: Vec3 = { x: 0, y: 215_000, z: 3_500 };
    const redRaider = makeTracked('backfire-1', 'tu-22m3', bomberPos, { x: 0, y: -260, z: 0 }, 'red');
    const natoClear = new NatoIads();
    const natoJammed = new NatoIads();

    natoClear.step(0.5, 5, [radome], [redRaider], DAY_ENV, () => 0, [], true, []);
    natoJammed.step(0.5, 5, [radome], [redRaider], DAY_ENV, () => 0, [], true, [
      { id: 'badger-ew', pos: { x: 4_000, y: 145_000, z: 7_000 }, powerDb: 7 },
    ]);
    // After 5.5 s NADGE relay latency (at timeS = 12)
    expect(natoClear.tracks(12).length).toBe(1);
    expect(natoJammed.tracks(12).length).toBe(0);

    // 7b. A-50 Mainstay Shmel-M look-down AWACS feeds PVO/VVS SovietIads tracks
    const sIads = new SovietIads();
    const a50Obj = makeObj('a50-1', 'a-50', { x: -40_000, y: 40_000, z: 9_000 }, { x: 0, y: 200, z: 0 });
    const f15 = makeTracked('f15-1', 'f-15c', { x: 10_000, y: 10_000, z: 4_500 }, { x: 250, y: 0, z: 0 }, 'blue');
    sIads.stepAwacs(0.5, 1.0, [{ id: 'a50-1', name: 'A-50 Mainstay', obj: a50Obj, alive: true }], [f15], DAY_ENV, () => 0, true);
    const pvoTracks = sIads.tracksForBranch('pvo', 12.0);
    expect(pvoTracks.length).toBe(1);
    expect(pvoTracks[0]!.radarName).toBe('Shmel-M AWACS');

    // 7c. Soviet SAM EMCON blink under incoming ALARM (~55% per exposure window) + ALARM parachute loiter & re-acquire
    const sa6 = makeGround('sa-6-tel', 'sa6-1', 0, 0);
    const straightFlush = makeGround('sa-6-radar', 'strflush-1', 120, 0);
    const sa8 = makeGround('sa-8-telar', 'sa8-1', 3_000, 0);
    const rng = new Rng(1);
    let blinkCount = 0;
    for (let trial = 1; trial <= 10; trial++) {
      const trialSams = new SamDefenseDirector();
      trialSams.enabled = true;
      const trialRng = new Rng(trial);
      for (let i = 0; i < 15; i++) {
        trialSams.stepArmBlink(
          [{ pos: { x: 0, y: -15_000, z: 2_500 }, vel: { x: 0, y: 450, z: 0 } }],
          i * 0.5,
          0.5,
          [sa6, straightFlush],
          trialRng,
        );
      }
      if (trialSams.isSuppressed('sa6-1', 7.0)) blinkCount++;
    }
    expect(blinkCount).toBeGreaterThan(0);
    expect(blinkCount).toBeLessThan(10);

    const armWeapon = weaponById('alarm');
    const armMissile: MissileInFlight = {
      id: 'alarm-1',
      stationId: 'bay-1',
      shooterId: 'me',
      team: 'blue',
      fuzeAtS: null,
      weapon: armWeapon,
      fs: flightSpecOf(armWeapon),
      st: newMissileFlight(flightSpecOf(armWeapon), { x: 0, y: -4_000, z: 2_800 }, { x: 0, y: 350, z: -20 }),
      prevPos: { x: 0, y: -4_000, z: 2_800 },
      seeker: {
        id: 'alarm-seeker',
        kind: 'radar',
        hostId: 'alarm-1',
        spec: armWeapon.seeker!,
        targetId: '',
        state: newSeeker({ x: 0, y: 1, z: 0 }, null),
        everyTicks: 1,
        caged: false,
        recage: false,
        last: null,
        sunInView: false,
      },
      guide: { u: { x: 0, y: 1, z: 0 }, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      groundTargetUid: 'sa6-1',
      groundTargetPos: { x: 0, y: 0, z: 5 },
      groundTargetName: sa6.type.name,
      closestM: 4_000,
      fooledBy: null,
      done: false,
      outcome: null,
    };

    updateAgMissileTarget(armMissile, [sa6, straightFlush], (uid) => uid === 'sa6-1' || uid === 'strflush-1');
    expect(armMissile.seeker.state.mode).toBe('memory');
    expect(armMissile.seeker.state.reason).toContain('loiter');
    const loiterCmd = computeGuidanceCommand({
      m: armMissile,
      dt: 0.1,
      groundAt: () => 0,
      targets: [],
      isAlive: () => false,
      isPlayerRadarIlluminating: () => false,
      rng,
    });
    expect(loiterCmd.z).toBeGreaterThanOrEqual(9.5);

    const switched = updateAgMissileTarget(armMissile, [sa6, straightFlush, sa8], (uid) => uid === 'sa6-1' || uid === 'strflush-1');
    expect(switched?.uid).toBe('sa8-1');
    expect(armMissile.groundTargetUid).toBe('sa8-1');
    expect(armMissile.seeker.state.mode).toBe('tracking');
    expect(armMissile.seeker.state.reason).toContain('re-acquired');
  });
});
