import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { countermeasureLibrary, fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { CombatView } from '../src/render/combatView';
import {
  Engagement,
  NATO_SAM_CATALOG,
  Rng,
  RwrSystem,
  SAM_CATALOG,
  SamDefenseDirector,
  SIM_DT,
  attitudeFromEuler,
  avoidSamThreatRings,
  createFighterAi,
  evaluateSamWez,
  fighterAiSpecFor,
  flatWorld,
  neutralInput,
  startAirborne,
  stepFighterAi,
  targetDataFromAircraft,
  trimThrottle,
  type BattleEnvironment,
  type Decoy,
  type GroundTarget,
  type TargetData,
} from '../src/sim';
import { stepAiCrews } from '../src/sim/combat/aiCrewCm';
import { newCmState } from '../src/sim/combat/engagementTypes';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: -0.5, z: 0.7 },
};

function makeGroundUnit(typeId: string, uid: string, x: number, y: number, z = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === typeId);
  if (!type) throw new Error(`Missing ground type ${typeId}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

function makeAircraft(id: string, x: number, y: number, z: number, vx = 0, vy = 260) {
  const spec = aircraftById('tsr2');
  return {
    id,
    pos: { x, y, z },
    vel: { x: vx, y: vy, z: 0 },
    q: attitudeFromEuler(0, 0, Math.atan2(vx, vy)),
    signatures: spec.signatures ?? null,
    engine: { power: 0.85, reheat: 0 },
    mach: 0.85,
    gearDown: 0,
    bayOpen: 0,
    storesRcsM2: 0,
    ecmDb: 0,
    seed: 11,
  };
}

describe('SAM Guidance, VLS Cold-Launch, Salvo/Defect Rates & Smart NATO AI', () => {
  it('ejects SA-10/SA-N-6 vertically unlit during VLS cold-launch and ignites booster after clearance', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const tel = makeGroundUnit('sa-10-tel', 'tel-1', 0, 0);
    const radar = makeGroundUnit('sa-10-radar', 'rdr-1', 120, 0);
    const player = makeAircraft('me', 0, 26_000, 4_500, 0, -280);

    let time = 0;
    let launchSawColdLaunch = false;
    let ignitedLater = false;
    for (let i = 0; i < 700; i++) { // past the SA-10's 22 s published reaction time
      time += 0.05;
      sam.step(0.05, time, player, [tel, radar], [], FLAT_ENV, () => 0, new Rng(1 + i));
      const m = sam.missiles[0];
      if (m) {
        if (!m.st.motorOn && m.coldLaunchS && m.coldLaunchS > 0 && m.st.vel.z > 20) {
          launchSawColdLaunch = true;
        }
        if (launchSawColdLaunch && m.st.motorOn && m.st.speedMs > 200) {
          ignitedLater = true;
          break;
        }
      }
    }
    expect(launchSawColdLaunch).toBe(true);
    expect(ignitedLater).toBe(true);
  });

  it('intercepts non-maneuvering cruising targets inside lethal WEZ using PN + lofting + airframe box fuzing', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const tel = makeGroundUnit('sa-11-telar', 'sa11-1', 0, 0);
    const target = makeAircraft('me', 0, 18_000, 4_000, 0, -250);
    const tsr2 = aircraftById('tsr2');

    let hit = false;
    let sawLoftClimb = false;
    let time = 0;
    for (let i = 0; i < 3_000; i++) { // past the SA-11's 22 s published reaction time
      const dt = 0.02;
      time += dt;
      target.pos.y += target.vel.y * dt;
      const evs = sam.step(dt, time, target, [tel], [], FLAT_ENV, () => 0, new Rng(101 + i), undefined, tsr2.damage ?? null);
      for (const m of sam.missiles) {
        if (m.st.pos.z > target.pos.z * 0.7 && m.st.vel.z > 120) sawLoftClimb = true;
      }
      if (evs.some((e) => e.kind === 'samHit')) {
        hit = true;
        break;
      }
    }
    expect(sawLoftClimb).toBe(true);
    expect(hit).toBe(true);
  });

  it('fires 2-missile shoot-shoot salvos in Rne (~2.4 s apart) while respecting per-target cap', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    sam.lethalityScale = 1.0; // Normal/Veteran difficulty uses 2-round salvos
    const tel = makeGroundUnit('sa-11-telar', 'sa11-salvo', 0, 0);
    const target = makeAircraft('me', 0, 18_000, 5_000, 0, -240);

    const launchTimes: number[] = [];
    let time = 0;
    for (let i = 0; i < 500; i++) {
      time += 0.05;
      target.pos.y += target.vel.y * 0.05;
      const evs = sam.step(0.05, time, target, [tel], [], FLAT_ENV, () => 0, new Rng(77));
      for (const e of evs) {
        if (e.kind === 'samLaunch') launchTimes.push(e.time);
      }
      if (launchTimes.length >= 2 && sam.missiles.length <= 2) break;
    }
    expect(launchTimes.length).toBe(2);
    const spacing = launchTimes[1]! - launchTimes[0]!;
    expect(spacing).toBeGreaterThanOrEqual(2.0);
    expect(spacing).toBeLessThanOrEqual(3.5);
    expect(sam.missiles.length).toBeLessThanOrEqual(2);
  });

  it('produces realistic 1986 defect modes across seeded launches with older SA-6 failing more than SA-10', () => {
    const rngSa6 = new Rng(1986);
    const rngSa10 = new Rng(1986);
    const sa6Defects = { ignition: 0, guidance: 0, 'fuze-dud': 0, 'fuze-early': 0 };
    const sa10Defects = { ignition: 0, guidance: 0, 'fuze-dud': 0, 'fuze-early': 0 };

    const stepDefectSample = (typeId: 'sa-6-tel' | 'sa-10-tel', radarId: 'sa-6-radar' | 'sa-10-radar', rng: Rng, counts: typeof sa6Defects) => {
      for (let trial = 0; trial < 90; trial++) {
        const sam = new SamDefenseDirector();
        sam.enabled = true;
        sam.enableDefects = true;
        const tel = makeGroundUnit(typeId, `tel-${trial}`, 0, 0);
        const rdr = makeGroundUnit(radarId, `rdr-${trial}`, 80, 0);
        const target = makeAircraft('me', 0, 16_000, 4_200, 0, -260);
        let time = 0;
        for (let step = 0; step < 900; step++) {
          const dt = 0.04;
          time += dt;
          target.pos.y += target.vel.y * dt;
          const evs = sam.step(dt, time, target, [tel, rdr], [], FLAT_ENV, () => 0, rng);
          let resolved = false;
          for (const e of evs) {
            if (e.kind === 'samMiss' && e.defect && e.defect !== 'none') {
              counts[e.defect]++;
              resolved = true;
            } else if (e.kind === 'samHit') {
              resolved = true;
            }
          }
          if (resolved) break;
        }
      }
    };

    stepDefectSample('sa-6-tel', 'sa-6-radar', rngSa6, sa6Defects);
    stepDefectSample('sa-10-tel', 'sa-10-radar', rngSa10, sa10Defects);

    const sa6Total = Object.values(sa6Defects).reduce((a, b) => a + b, 0);
    const sa10Total = Object.values(sa10Defects).reduce((a, b) => a + b, 0);
    expect(sa6Total).toBeGreaterThan(2);
    expect(sa6Total).toBeGreaterThanOrEqual(sa10Total);
    const sa10Spec = SAM_CATALOG['sa-10-tel']!;
    const wezIn = evaluateSamWez(sa10Spec, { x: 0, y: 0, z: 0 }, { x: 0, y: 18_000, z: 4_000 }, { x: 0, y: -260, z: 0 });
    expect(wezIn.inRne).toBe(true);
    const wezOut = evaluateSamWez(sa10Spec, { x: 0, y: 0, z: 0 }, { x: 0, y: 90_000, z: 4_000 }, { x: 0, y: -260, z: 0 });
    expect(wezOut.inWez).toBe(false);
  });

  it('engages ALL live NATO aircraft (not only player) when allied SEAD/escort flights enter WEZ', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const tel = makeGroundUnit('sa-11-telar', 'sa11-multi', 0, 0);
    // Player is far outside range at 130 km; allied BANSHEE SEAD flight enters 18 km WEZ
    const farPlayer = makeAircraft('me', 0, 130_000, 3_000, 0, -250);
    const banshee = makeAircraft('banshee-1', 0, 18_000, 3_800, 0, -250);

    let launchedAtAlly = false;
    let time = 0;
    for (let i = 0; i < 700; i++) { // past the SA-11's 22 s published reaction time
      time += 0.05;
      const evs = sam.step(
        0.05,
        time,
        farPlayer,
        [tel],
        [],
        FLAT_ENV,
        () => 0,
        new Rng(12),
        [{ id: 'banshee-1', obj: banshee }],
      );
      if (evs.some((e) => e.kind === 'samLaunch' && e.targetId === 'banshee-1')) {
        launchedAtAlly = true;
        break;
      }
    }
    expect(launchedAtAlly).toBe(true);
  });

  it('steers NATO AI around unsuppressed SAM rings and executes beam+dive+ECM+chaff evasion when spiked/shot at', () => {
    // 1. avoidSamThreatRings detours high-altitude flight around a SAM ring, skips detour below radar floor or for strike target uid
    const zones = [{ uid: 'sa11-1', pos: { x: 0, y: 30_000, z: 0 }, maxRangeM: 22_000, minAltM: 200 }];
    const highGoal = avoidSamThreatRings({ x: 0, y: 0, z: 3_500 }, { x: 0, y: 60_000, z: 3_500 }, zones, () => 0);
    expect(Math.abs(highGoal.x)).toBeGreaterThan(5_000); // deflected around ring shoulder
    const lowGoal = avoidSamThreatRings({ x: 0, y: 0, z: 120 }, { x: 0, y: 60_000, z: 120 }, zones, () => 0);
    expect(lowGoal.x).toBe(0); // under floor -> stays on direct course
    const seadGoal = avoidSamThreatRings({ x: 0, y: 0, z: 3_500 }, { x: 0, y: 30_000, z: 0 }, zones, () => 0, { ignoreUid: 'sa11-1' });
    expect(seadGoal.x).toBe(0); // pressing SEAD shot against that site -> stays on target

    // 2. Blue Lightning F.6 fighter AI breaks perpendicular (beams) and dives low when missileThreatIsSam is true
    const lSpec = fighterAiSpecFor('lightning-f6')!;
    const fState = createFighterAi({ x: 0, y: 18_000, z: 4_500 }, 0, 290, { x: 0, y: 0, z: 2200 }, false, lSpec, aircraftById('lightning-f6'));
    const evade: Parameters<typeof stepFighterAi>[1] = {
      dt: 0.2,
      hostilitiesOpen: true,
      playerPos: { x: 50_000, y: 50_000, z: 3_000 },
      playerVel: { x: 0, y: -250, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      hasHostileTarget: true,
      playerRcsM2: 6,
      playerEcmDb: 0,
      carrierPos: null,
      missileThreatClosing: true,
      missileThreatPos: { x: 0, y: 10_000, z: 2_000 },
      missileThreatIsSam: true,
      samEmitterPos: { x: 0, y: 0, z: 0 },
      samThreatZones: zones,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    };
    // A real aeroplane takes a moment to roll and get the nose down.
    let out = stepFighterAi(fState, evade);
    for (let i = 0; i < 10; i++) out = stepFighterAi(fState, evade);
    expect(fState.mode).toBe('defensive');
    expect(out).toBeDefined();
    expect(fState.vel.z).toBeLessThan(0); // diving toward radar clutter floor

    // 3. Non-fighter NATO AI target (BANSHEE SEAD / TSR-2) in Engagement evades an active SAM with beam, dive, ECM & chaff
    const world = flatWorld();
    const tsr2Spec = aircraftById('tsr2');
    const opts = { x: 0, y: -150_000, altitudeMslM: 2_000, headingRad: 0, speedMs: 260, fuelKg: 6000 };
    const thr = trimThrottle(tsr2Spec, world, opts);
    const sim = startAirborne(tsr2Spec, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2Spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
    });
    eng.samDefense.enabled = true;
    eng.samDefense.enableDefects = false;
    eng.strike.addGround([makeGroundUnit('sa-11-telar', 'sa11-live', 0, 0)]);
    const resolvedFit = fitFor(tsr2Spec.countermeasures, 'tsr2');
    const bansheeData: TargetData = {
      id: 'tsr2',
      name: 'BANSHEE 1 (TSR-2 SEAD)',
      speedKias: 420,
      cruiseMs: 250,
      power: { power: 0.85, reheat: 0 },
      signatures: tsr2Spec.signatures!,
      countermeasures: resolvedFit,
      damage: tsr2Spec.damage,
      enginesM: [[-4, -0.7, 0], [-4, 0.7, 0]],
    };
    const banshee = eng.addTarget(
      bansheeData,
      { px: 0, py: 19_000, headingRad: Math.PI, legM: 20_000, turnRadiusM: 3_500, z: 3_600, right: true },
      0,
      'blue',
    );
    const startAlt = banshee.entity.pos.z;
    for (let i = 0; i < 400; i++) { // past the SA-11's published reaction time
      eng.step(0.1);
    }
    // Check that SA-11 fired at banshee and banshee responded with samEvade (ECM, dive, beam, chaff)
    expect(eng.events.some((e) => e.kind === 'samLaunch' && e.targetId === banshee.id)).toBe(true);
    expect(banshee.samEvade).toBeTruthy();
    expect(banshee.entity.pos.z).toBeLessThan(startAlt - 150);
    expect(eng.b.decoys.some((d) => d.ownerId === banshee.id && d.kind === 'chaff') || eng.events.some((e) => e.kind === 'dispense' && e.ownerId === banshee.id)).toBe(true);

    // 4. stepAiCrews queues chaff against incoming SAM missiles when crew profile is present
    const aiCrewFit = {
      ...resolvedFit!,
      crew: {
        seeRangeM: 12_000,
        trailS: 6.0,
        reactionS: 0.4,
        seeRatePerS: 2.0,
        minVisibility: 0.15,
        aspect: { front: 1, side: 1, rear: 0.8 },
        program: { salvos: 2, flaresPerSalvo: 1, chaffPerSalvo: 2, intervalS: 0.5 },
      },
    };
    const cmMap = new Map([[banshee.id, newCmState(aiCrewFit)]]);
    stepAiCrews({
      targets: [banshee],
      missiles: [],
      samMissiles: [{ id: 'sam-99', team: 'red', targetId: banshee.id, pos: { x: 0, y: 12_000, z: 2_500 }, ageS: 1.0 }],
      cm: cmMap,
      b: eng.b,
      events: eng.events,
      time: eng.time + 2.0,
      enemySkill: 1.0,
      isAlive: () => true,
      dispense: () => true,
    });
    expect(cmMap.get(banshee.id)!.queue.some((q) => q.kind === 'chaff')).toBe(true);
  });

  it('couples Sky Guardian 200 RWR levels truthfully to SamDefenseDirector lock/launch/EMCON suppression & runs CombatView SAM VFX cleanly', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    const tel = makeGroundUnit('sa-10-tel', 'sa10-tel-rwr', 0, 0);
    const radar = makeGroundUnit('sa-10-radar', 'sa10-rdr-rwr', 90, 0);
    const ground = [tel, radar];

    const rwr = new RwrSystem();
    const player = { pos: { x: 0, y: 30_000, z: 4_000 }, q: attitudeFromEuler(0, 0, Math.PI) };

    // 1. Site searching (not locking yet) -> RWR shows 'search'
    rwr.step(0.25, player, [], ground, [], FLAT_ENV, true, new Set(), false, sam.rwrState(ground, 1.0, 'me'));
    expect(rwr.threats.some((t) => t.id === tel.uid && t.level === 'search')).toBe(true);

    // 2. Site actively locking player -> RWR escalates to 'lock'
    sam.step(0.6, 1.6, makeAircraft('me', 0, 30_000, 4_000, 0, -250), ground, [], FLAT_ENV, () => 0, new Rng(5));
    rwr.step(0.25, player, [], ground, [], FLAT_ENV, true, new Set(), false, sam.rwrState(ground, 1.6, 'me'));
    expect(rwr.threats.some((t) => t.id === tel.uid && t.level === 'lock')).toBe(true);

    // 3. SEAD EMCON suppresses site -> both TEL and dedicated FCR radar disappear from RWR emissions!
    sam.suppressArea(0, 0, 2_000, 2.0, 25, ground);
    rwr.step(0.25, player, [], ground, [], FLAT_ENV, true, new Set(), false, sam.rwrState(ground, 2.0, 'me'));
    expect(rwr.threats.some((t) => t.id === tel.uid || t.id === radar.uid)).toBe(false);

    // 4. CombatView.onEvent processes SAM launch/hit/miss cleanly
    const view = new CombatView(null, 1);
    expect(() => {
      view.onEvent({ kind: 'samLaunch', time: 1, missileId: 's1', shooterUid: tel.uid, targetId: 'me', systemName: 'SA-10 Grumble', symbol: '10', pos: { x: 0, y: 0, z: 4 }, relBearingDeg: 0 }, 1);
      view.onEvent({ kind: 'natoSamLaunch', time: 1.5, missileId: 'n1', shooterUid: 'hawk-1', targetId: 'red-1', systemName: 'MIM-23B I-HAWK', pos: { x: 500, y: 0, z: 4 } }, 1.5);
      view.onEvent({ kind: 'samHit', time: 6, missileId: 's1', targetId: 'me', systemName: 'SA-10 Grumble', pos: { x: 0, y: 1000, z: 3000 }, damage: 95 }, 6);
      view.onEvent({ kind: 'natoSamHit', time: 6.5, missileId: 'n1', targetId: 'red-1', systemName: 'MIM-23B I-HAWK', pos: { x: 500, y: 1000, z: 3000 }, damage: 90 }, 6.5);
      view.onEvent({ kind: 'samMiss', time: 7, missileId: 's1', targetId: 'me', systemName: 'SA-10 Grumble', pos: { x: 0, y: 1200, z: 10 }, reason: 'impacted terrain (terrain-masked)' }, 7);
    }).not.toThrow();
  });

  it('exposes liveFriendlyThreatZones for NATO SAMs (respecting holdFire/radar) and supports Soviet chaff seduction of I-HAWK', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.holdFire = false;
    const hawk = makeGroundUnit('ihawk-launcher', 'nato-hawk-1', 0, 0);
    const hawkRadar = makeGroundUnit('ihawk-radar', 'nato-hawk-rdr', 60, 0);
    const sa11 = makeGroundUnit('sa-11-telar', 'red-sa11', 25_000, 0);

    const zones = sam.liveFriendlyThreatZones([hawk, hawkRadar, sa11], 1.0);
    expect(zones).toHaveLength(1);
    expect(zones[0]!.uid).toBe('nato-hawk-1');
    expect(zones[0]!.maxRangeM).toBe(NATO_SAM_CATALOG['ihawk-launcher']!.maxRangeM);

    // Hold fire or destroyed supporting radar hides NATO SAM zones
    sam.holdFire = true;
    expect(sam.liveFriendlyThreatZones([hawk, hawkRadar], 1.0)).toHaveLength(0);
    sam.holdFire = false;
    hawkRadar.destroyed = true;
    expect(sam.liveFriendlyThreatZones([hawk, hawkRadar], 1.0)).toHaveLength(0);
    hawkRadar.destroyed = false;

    // stepFriendlySams forwards Soviet chaff decoys into stepOneSamMissile
    const beamingBackfire = makeAircraft('red-backfire', 0, 12_000, 3_500, 260, 0);
    const cmLib = countermeasureLibrary();
    const chaffSpec = cmLib.get('app-50-chaff')!;
    const sovietChaff: Decoy = {
      id: 'app-chaff-1',
      ownerId: 'red-backfire',
      kind: 'chaff',
      spec: chaffSpec,
      pos: { x: -160, y: 12_000, z: 3_480 },
      vel: { x: 0, y: 0, z: -1 },
      ageS: 1.0,
      done: false,
    };
    sam.friendlyMissiles.push({
      id: 'nato-sam-chaff',
      team: 'blue',
      shooterUid: hawk.uid,
      targetId: 'red-backfire',
      spec: {
        ...NATO_SAM_CATALOG['ihawk-launcher']!,
        reliability: { ignitionFailProb: 0, guidanceFailProb: 0, fuzeFailProb: 0 },
      },
      st: { pos: { x: 0, y: 3_000, z: 2_200 }, vel: { x: 0, y: 720, z: 120 }, speedMs: 730, mach: 2.15, gLoad: 1, massKg: 420, t: 3.0, motorOn: false },
      prevPos: { x: 0, y: 3_000, z: 2_200 },
      guideU: { x: 0, y: 1, z: 0 },
      guideOmega: { x: 0, y: 0, z: 0 },
      done: false,
      lostTrackS: 0,
    });
    let seduced = false;
    for (let i = 0; i < 200; i++) {
      sam.stepFriendlySams(0.02, 3.0 + i * 0.02, [{ id: 'red-backfire', obj: beamingBackfire }], [hawk, hawkRadar], FLAT_ENV, () => 0, new Rng(15 + i), [sovietChaff]);
      if (sam.friendlyMissiles[0]?.decoyedChaffId === 'app-chaff-1') {
        seduced = true;
        break;
      }
    }
    expect(seduced).toBe(true);
  });

  it('has Soviet fighters avoid NATO SAM rings, notch/dive against NATO I-HAWK & CW BVR missiles, and respect dispenser history', () => {
    const world = flatWorld();
    const tsr2 = aircraftById('tsr2');
    const mig29Spec = aircraftById('mig-29');
    const yak38Spec = aircraftById('yak-38');
    const opts = { x: 0, y: -150_000, altitudeMslM: 2_500, headingRad: 0, speedMs: 250, fuelKg: 7000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      hostileWeapons: weaponLibrary(),
      hostilitiesOpen: true,
      seed: 21,
    });
    eng.samDefense.enabled = true;
    eng.samDefense.holdFire = false;

    const hawk = makeGroundUnit('ihawk-launcher', 'nato-hawk-2', 0, 0);
    const hawkRdr = makeGroundUnit('ihawk-radar', 'nato-hawk-rdr-2', 60, 0);
    eng.strike.addGround([hawk, hawkRdr]);

    const migData = targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1');
    const mig = eng.addTarget(
      { ...migData, countermeasures: fitFor(mig29Spec.countermeasures, 'MiG-29') },
      { px: 0, py: 28_000, headingRad: Math.PI, legM: 40_000, turnRadiusM: 4_000, z: 4_800, right: true },
      0,
      'red',
    );
    const yakData = targetDataFromAircraft(yak38Spec, 360, 'FORGER 1');
    const yak = eng.addTarget(
      { ...yakData, countermeasures: fitFor(yak38Spec.countermeasures, 'Yak-38') },
      { px: 4_000, py: 26_000, headingRad: Math.PI, legM: 30_000, turnRadiusM: 3_000, z: 4_200, right: true },
      0,
      'red',
    );

    // Before launch: MiG-29 CAP orbits with NATO SAM threat zones active (turns tangentially away from straight radial path to 0,0)
    const startX = mig.entity.pos.x;
    for (let i = 0; i < 60; i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(0.1);
    }
    expect(Math.abs(mig.entity.pos.x - startX)).toBeGreaterThan(200);

    // Inject active NATO I-HAWK missile against MiG-29 & Yak-38M -> both enter 'defensive' dive+beam; MiG-29 dispenses chaff, Yak-38M dispenses 0
    eng.samDefense.friendlyMissiles.push(
      {
        id: 'nato-sam-mig',
        team: 'blue',
        shooterUid: hawk.uid,
        targetId: mig.id,
        spec: NATO_SAM_CATALOG['ihawk-launcher']!,
        st: { pos: { x: mig.entity.pos.x, y: mig.entity.pos.y - 12_000, z: 2_500 }, vel: { x: 0, y: 700, z: 100 }, speedMs: 707, mach: 2.1, gLoad: 1, massKg: 420, t: 2.0, motorOn: false },
        prevPos: { x: mig.entity.pos.x, y: mig.entity.pos.y - 12_000, z: 2_500 },
        guideU: { x: 0, y: 1, z: 0 },
        guideOmega: { x: 0, y: 0, z: 0 },
        done: false,
        lostTrackS: 0,
      },
      {
        id: 'nato-sam-yak',
        team: 'blue',
        shooterUid: hawk.uid,
        targetId: yak.id,
        spec: NATO_SAM_CATALOG['ihawk-launcher']!,
        // No warning receiver on the Yak: his missile has to be close, and not hidden under his own airframe in the turn.
        st: { pos: { x: yak.entity.pos.x - 3_000, y: yak.entity.pos.y - 3_500, z: 5_000 }, vel: { x: 0, y: 700, z: 100 }, speedMs: 707, mach: 2.1, gLoad: 1, massKg: 420, t: 2.0, motorOn: false },
        prevPos: { x: yak.entity.pos.x - 3_000, y: yak.entity.pos.y - 3_500, z: 5_000 },
        guideU: { x: 0, y: 1, z: 0 },
        guideOmega: { x: 0, y: 0, z: 0 },
        done: false,
        lostTrackS: 0,
      },
    );

    // Very quick pilots: this test is about the evasion and the dispensers, not how long they take to notice.
    eng.enemySkill = 3;
    const migZBefore = mig.entity.pos.z;
    for (let i = 0; i < 60; i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT * 4);
    }
    expect(mig.fighterAi?.mode).toBe('defensive');
    expect(yak.fighterAi?.mode).toBe('defensive');
    expect(mig.entity.pos.z).toBeLessThan(migZBefore);
    expect(eng.events.some((e) => e.kind === 'dispense' && e.ownerId === mig.id && e.decoy === 'chaff')).toBe(true);
    expect(eng.events.some((e) => e.kind === 'dispense' && e.ownerId === yak.id)).toBe(false);
  });

  it('has non-fighter Soviet raiders (Tu-22M3) avoid NATO SAM rings and evade with SPS-151 7 dB ECM & APP-50 chaff', () => {
    const world = flatWorld();
    const tsr2 = aircraftById('tsr2');
    const backfireSpec = aircraftById('tu-22m3');
    const opts = { x: 0, y: -150_000, altitudeMslM: 2_500, headingRad: 0, speedMs: 250, fuelKg: 7000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      hostileWeapons: weaponLibrary(),
      hostilitiesOpen: true,
      seed: 33,
    });
    eng.samDefense.enabled = true;
    eng.samDefense.holdFire = false;

    const hawk = makeGroundUnit('ihawk-launcher', 'nato-hawk-3', 0, 30_000);
    const hawkRdr = makeGroundUnit('ihawk-radar', 'nato-hawk-rdr-3', 60, 30_000);
    eng.strike.addGround([hawk, hawkRdr]);

    const bfData = targetDataFromAircraft(backfireSpec, 420, 'BACKFIRE 1');
    const bf = eng.addTarget(
      { ...bfData, countermeasures: fitFor(backfireSpec.countermeasures, 'Tu-22M3') },
      { px: 0, py: -5_000, headingRad: 0, legM: 80_000, turnRadiusM: 5_000, z: 4_500, right: true },
      30_000,
      'red',
    );
    expect(bf.fighterAi).toBeNull();

    // Cruising northward toward NATO HAWK ring at y=30 km -> Backfire detects ring ahead and detours laterally
    for (let i = 0; i < 60; i++) {
      eng.step(0.1);
    }
    expect(Math.abs(bf.entity.pos.x)).toBeGreaterThan(100);

    // When NATO I-HAWK actually fires at it inside 25 km, Backfire enters samEvade, lights SPS-151 7 dB ECM, descends, and drops chaff
    eng.samDefense.friendlyMissiles.push({
      id: 'nato-sam-bf',
      team: 'blue',
      shooterUid: hawk.uid,
      targetId: bf.id,
      spec: NATO_SAM_CATALOG['ihawk-launcher']!,
      st: { pos: { x: bf.entity.pos.x, y: bf.entity.pos.y + 16_000, z: 2_500 }, vel: { x: 0, y: -700, z: 100 }, speedMs: 707, mach: 2.1, gLoad: 1, massKg: 420, t: 2.0, motorOn: false },
      prevPos: { x: bf.entity.pos.x, y: bf.entity.pos.y + 16_000, z: 2_500 },
      guideU: { x: 0, y: -1, z: 0 },
      guideOmega: { x: 0, y: 0, z: 0 },
      done: false,
      lostTrackS: 0,
    });
    const zBefore = bf.entity.pos.z;
    for (let i = 0; i < 40; i++) {
      eng.step(0.1);
    }
    expect(bf.samEvade?.active).toBe(true);
    expect(bf.entity.ecmDb).toBeGreaterThanOrEqual(7);
    expect(bf.entity.pos.z).toBeLessThan(zBefore - 40);
    expect(eng.events.some((e) => e.kind === 'dispense' && e.ownerId === bf.id && e.decoy === 'chaff')).toBe(true);
  });
});
