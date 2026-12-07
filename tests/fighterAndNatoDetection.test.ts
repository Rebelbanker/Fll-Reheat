import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { targetDataFromAircraft } from '../src/sim/combat/aiTraffic';
import { Engagement } from '../src/sim/combat/engagement';
import {
  F15C_FIGHTER_SPEC,
  F4J_FIGHTER_SPEC,
  LIGHTNING_F6_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  NATO_SAM_CATALOG,
  NatoIads,
  NavalGunSystem,
  Rng,
  SEA_HARRIER_FIGHTER_SPEC,
  SamDefenseDirector,
  SovietIads,
  TORNADO_F3_FIGHTER_SPEC,
  attitudeFromEuler,
  createFighterAi,
  evaluateFighterIrst,
  evaluateFighterRadar,
  evaluateFighterVisual,
  fighterAiSpecFor,
  fighterUpFromState,
  flatWorld,
  selectFighterTarget,
  startAirborne,
  stepFighterAi,
  type BattleEnvironment,
  type GroundTarget,
  type NavalTrackedAircraft,
  type SensedObject,
  type Vec3,
} from '../src/sim';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: -0.5, z: 0.7 },
};

function makeGround(id: string, uid: string, x = 0, y = 0, headingRad = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  expect(type, `Missing ground target type ${id}`).toBeDefined();
  return { uid, type, pos: { x, y, z: 0 }, headingRad, damage: 0, destroyed: false };
}

function makeTracked(id: string, aircraftId: string, pos: Vec3, vel: Vec3, team: 'blue' | 'red' = 'red'): NavalTrackedAircraft & { team: 'blue' | 'red' } {
  const spec = aircraftById(aircraftId);
  const hdg = Math.atan2(vel.x, vel.y);
  const obj: SensedObject = {
    id,
    pos: { ...pos },
    vel: { ...vel },
    q: attitudeFromEuler(hdg, 0, 0),
    mach: Math.hypot(vel.x, vel.y, vel.z) / 340,
    engine: { power: 0.78, reheat: 0 },
    gearDown: 0,
    bayOpen: 0,
    signatures: spec.signatures ?? null,
    storesRcsM2: 0,
    ecmDb: 0,
    seed: 13,
  };
  return { id, name: spec.name, isPlayer: false, obj, alive: true, team };
}

/** Synthetic mountain ridge across x = ridgeX to test terrain masking on Blue & Red sensors. */
function ridgeTerrain(ridgeX: number, halfWidthM: number, peakZ: number) {
  return {
    heightAt(x: number, _y: number): number {
      const d = Math.abs(x - ridgeX);
      if (d >= halfWidthM) return 0;
      return peakZ * Math.cos((d / halfWidthM) * (Math.PI / 2));
    },
  };
}

describe('Per-aircraft fighter detection, AAA coarse vectors & symmetric NATO IADS', () => {
  it('lets a 200 ft AGL dry-power TSR-2 pass underneath a cruising MiG-29 unspotted by N019, OLS-29 & cockpit visual', () => {
    const migPos: Vec3 = { x: 0, y: 0, z: 2_500 };
    const migVel: Vec3 = { x: 0, y: 260, z: 0 };
    const migFwd: Vec3 = { x: 0, y: 1, z: 0 };
    const migUp = fighterUpFromState({ headingRad: 0, pitchRad: 0, bankRad: 0 });
    // Dry TSR-2 at 60 m AGL (~200 ft), 800 m forward and directly below MiG-29 (~72 deg depression)
    const tsrPos: Vec3 = { x: 0, y: 800, z: 60 };
    const tsrVel: Vec3 = { x: 0, y: 310, z: 0 };

    const rdr = evaluateFighterRadar(MIG29_FIGHTER_SPEC.radar!, migPos, migVel, migFwd, tsrPos, tsrVel, {
      targetRcsM2: 5.5,
      targetEcmDb: 0,
      los: null,
      groundAt: () => 0,
    });
    expect(rdr.detected).toBe(false);
    expect(rdr.blockedBy).toBe('cone');

    const irst = evaluateFighterIrst(MIG29_FIGHTER_SPEC.irst!, migPos, migFwd, { x: 0, y: 2_400, z: 1_450 }, tsrVel, {
      fighterUp: migUp,
      targetInReheat: false,
      visibilityFrac: 1.0,
      los: null,
      groundAt: () => 0,
    });
    expect(irst.detected).toBe(false);
    expect(irst.blockedBy).toBe('nose-mask');

    const vis = evaluateFighterVisual(MIG29_FIGHTER_SPEC, migPos, migFwd, tsrPos, {
      fighterUp: migUp,
      targetInReheat: false,
      visibilityFrac: 1.0,
      los: null,
      groundAt: () => 0,
    });
    expect(vis.detected).toBe(false);
    expect(vis.blockedBy).toBe('belly-blind');

    // Rolling/banking the MiG-29 sideways toward an offset low TSR-2 uncovers the belly blind zone,
    // yet look-down camouflage still shrinks MiG-29 visual pickup to ~4.16 km (instead of 16 km sky range)!
    const bankedUp = fighterUpFromState({ headingRad: 0, pitchRad: 0, bankRad: Math.PI / 2 });
    const visBankedFar = evaluateFighterVisual(MIG29_FIGHTER_SPEC, { x: 0, y: 0, z: 3_000 }, migFwd, { x: 4_800, y: 1_500, z: 60 }, {
      fighterUp: bankedUp,
      targetInReheat: false,
      visibilityFrac: 1.0,
      los: null,
      groundAt: () => 0,
    });
    expect(visBankedFar.blockedBy).not.toBe('belly-blind');
    expect(visBankedFar.lookDownCamo).toBe(true);
    expect(visBankedFar.maxRangeM).toBeLessThan(4_500);
    expect(visBankedFar.detected).toBe(false);

    const visBankedClose = evaluateFighterVisual(MIG29_FIGHTER_SPEC, { x: 0, y: 0, z: 1_500 }, migFwd, { x: 2_200, y: 800, z: 60 }, {
      fighterUp: bankedUp,
      targetInReheat: false,
      visibilityFrac: 1.0,
      los: null,
      groundAt: () => 0,
    });
    expect(visBankedClose.detected).toBe(true);
  });

  it('distinguishes per-aircraft 1986 sensors: F-15C AN/APG-63 looks down cleanly where Lightning F.6 AI.23B is blind', () => {
    for (const id of ['f-15c', 'tornado-f3', 'f-4j', 'sea-harrier', 'lightning-f6', 'mig-31', 'su-27s', 'mig-29', 'mig-23mld', 'yak-38']) {
      expect(fighterAiSpecFor(id), `Missing FighterAiSpec for ${id}`).not.toBeNull();
    }
    expect(F15C_FIGHTER_SPEC.radar!.name).toContain('AN/APG-63');
    expect(TORNADO_F3_FIGHTER_SPEC.radar!.name).toContain('Foxhunter');
    expect(F4J_FIGHTER_SPEC.radar!.name).toContain('AN/AWG-10');
    expect(SEA_HARRIER_FIGHTER_SPEC.radar!.name).toContain('Blue Fox');

    // Low-level Su-24 at 100 m AGL over rough land vs fighter at 5,500 m looking down
    const shooterPos: Vec3 = { x: 0, y: 0, z: 5_500 };
    const shooterVel: Vec3 = { x: 300, y: 0, z: 0 };
    const shooterFwd: Vec3 = { x: 1, y: 0, z: 0 };
    const lowSu24Vel: Vec3 = { x: -290, y: 0, z: 0 };

    const f15Check = evaluateFighterRadar(
      F15C_FIGHTER_SPEC.radar!,
      shooterPos,
      shooterVel,
      shooterFwd,
      { x: 35_000, y: 0, z: 180 },
      lowSu24Vel,
      { targetRcsM2: 6.5, targetEcmDb: 0, los: null, groundAt: () => 80 },
    );
    expect(f15Check.lookDown).toBe(true);
    expect(f15Check.detected).toBe(true);

    // Same low target at only 12 km defeats Lightning F.6 1960s non-look-down AI.23B Airpass!
    const lightningCheck = evaluateFighterRadar(
      LIGHTNING_F6_FIGHTER_SPEC.radar!,
      shooterPos,
      shooterVel,
      shooterFwd,
      { x: 12_000, y: 0, z: 180 },
      lowSu24Vel,
      { targetRcsM2: 6.5, targetEcmDb: 0, los: null, groundAt: () => 80 },
    );
    expect(lightningCheck.lookDown).toBe(true);
    expect(lightningCheck.detected).toBe(false);
    expect(lightningCheck.blockedBy).toBe('clutter');
  });

  it('converts a brief ZSU-23-4 AAA spot into a delayed coarse GCI vector that makes a MiG-29 search without instant lock', () => {
    const guns = new NavalGunSystem();
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 0, 0);
    const tsr = aircraftById('tsr2');
    const iads = new SovietIads();

    // Unalerted Shilka initially wakes up on overhead Mach 0.95 pass, emits brief AaaSpotReport once crew reacts
    let spots: ReturnType<NavalGunSystem['step']>['spottedContacts'] = [];
    for (let i = 0; i < 60; i++) {
      const t = i * 0.1;
      const out = guns.step(
        0.1,
        [shilka],
        {
          id: 'me',
          pos: { x: 0, y: -600 + 310 * t, z: 120 },
          vel: { x: 0, y: 310, z: 0 },
          nz: 1,
          alive: true,
          q: attitudeFromEuler(0, 0, 0),
          team: 'blue',
          damageSpec: tsr.damage,
        },
        [],
        true,
        null,
        () => 0,
        [],
        { cuedTargets: [] },
      );
      if (out.spottedContacts.length > 0) {
        spots = out.spottedContacts;
        break;
      }
    }
    expect(spots.length).toBeGreaterThan(0);
    expect(spots[0]!.faction).toBe('soviet');

    // Feed Shilka (Army branch) spot report into SovietIads -> delayed 24 s across voice chain to PVO MiG-29!
    iads.ingestAaaSpotReport(spots[0]!, 5.0);
    const migPos: Vec3 = { x: 25_000, y: 20_000, z: 5_000 };
    const anchorPos: Vec3 = { x: 20_000, y: 20_000, z: 0 };

    // Before voice relay matures (15 s), PVO MiG-29 still has no vector
    expect(iads.vectorForFighter(migPos, anchorPos, { branch: 'pvo', timeS: 18.0, maxLeashM: 110_000, fighterSpeedMs: 280 })).toBeNull();

    // After 24 s cross-branch delay (t = 30 s), MiG-29 gets a COARSE corridor search vector (±2,200 m uncertainty)
    const coarseVec = iads.vectorForFighter(migPos, anchorPos, { branch: 'pvo', timeS: 30.0, maxLeashM: 110_000, fighterSpeedMs: 280 });
    expect(coarseVec).not.toBeNull();
    expect(coarseVec!.coarse).toBe(true);
    expect(coarseVec!.uncertaintyM).toBeGreaterThanOrEqual(1_800);
    expect(coarseVec!.searchAltM).toBeGreaterThanOrEqual(1_000);

    // MiG-29 turns toward corridor and switches N019 radar ON (overriding Lazur EMCON) to search,
    // without launching weapons or falsely claiming a radar/IRST/visual lock while TSR-2 is elsewhere!
    const mig = createFighterAi(migPos, 0, 270, anchorPos, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    const farTsrPos: Vec3 = { x: 0, y: 20_000, z: 60 }; // dashed far past old spot
    const stepOut = stepFighterAi(mig, {
      dt: 0.25,
      hostilitiesOpen: true,
      playerPos: farTsrPos,
      playerVel: { x: 0, y: 310, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      carrierPos: null,
      gciVector: coarseVec,
      missileThreatClosing: false,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    });
    expect(mig.mode).toBe('intercept');
    expect(mig.radarEmitting).toBe(true);
    expect(mig.coarseSearchActive).toBe(true);
    expect(mig.radarLocked).toBe(false);
    expect(stepOut.launchMissile).toBe(false);
  });

  it('applies symmetric NATO IADS/AWACS, M163 VADS spot reports & NATO I-HAWK/Rapier SAM realism', () => {
    // 1. NatoIads integrates AN/FPS-93A Radome, E-3A AWACS look-down (terrain-masked!), and M163 VADS spots
    const natoIads = new NatoIads();
    const radome = makeGround('nato-radome', 'h1', 0, 0, 0);
    const e3a = makeTracked('awacs-1', 'e-3a', { x: 10_000, y: 0, z: 9_000 }, { x: 0, y: 210, z: 0 }, 'blue');
    const maskedSu24 = makeTracked('su24-low', 'su-24m', { x: 65_000, y: 0, z: 120 }, { x: -290, y: 0, z: 0 }, 'red');
    // Steep coastal peak right beside Su-24's fjord (ray from E-3A at 9 km passes at ~927 m < 1,800 m peak!)
    const ridge = ridgeTerrain(60_000, 3_500, 1_800);

    natoIads.step(0.5, 10, [radome], [maskedSu24], { los: ridge, air: null, sunDir: FLAT_ENV.sunDir }, (x, y) => ridge.heightAt(x, y), [{ id: e3a.id, name: e3a.name, obj: e3a.obj, alive: true }], true);
    // Terrain ridge blocks even Radome & E-3A from seeing low Su-24 behind the mountain!
    expect(natoIads.tracks(14)).toHaveLength(0);

    // Move Su-24 past mountain in front of M163 VADS -> VADS opens up & sends coarse 8s NATO spot report!
    const guns = new NavalGunSystem();
    const vads = makeGround('m163-vads', 'vads-1', 70_000, 0, 0);
    let natoSpot: ReturnType<NavalGunSystem['step']>['spottedContacts'][number] | null = null;
    for (let i = 0; i < 40; i++) {
      const out = guns.step(
        0.1,
        [vads],
        { id: 'me', pos: { x: -50_000, y: 0, z: 5000 }, vel: { x: 250, y: 0, z: 0 }, nz: 1, alive: true, q: attitudeFromEuler(0, 0, 0), team: 'blue' },
        [],
        true,
        null,
        () => 0,
        [{ id: 'su24-low', pos: { x: 69_200, y: 0, z: 150 }, vel: { x: 290, y: 0, z: 0 }, nz: 1, alive: true, q: attitudeFromEuler(Math.PI / 2, 0, 0), team: 'red' }],
      );
      if (out.spottedContacts.length > 0) {
        natoSpot = out.spottedContacts[0]!;
        break;
      }
    }
    expect(natoSpot).not.toBeNull();
    expect(natoSpot!.faction).toBe('nato');
    natoIads.ingestAaaSpotReport(natoSpot!, 20.0);
    expect(natoIads.tracks(29.0).some((tr) => tr.coarse && tr.targetId === 'su24-low')).toBe(true);

    // 2. NATO SAM realism: I-HAWK sector lockout, cold-surprise when uncued, and Mk XII IFF hesitation
    const rng = new Rng(11);
    const samDir = new SamDefenseDirector();
    samDir.enabled = true;
    samDir.enableDefects = false;
    const hawkl = makeGround('ihawk-launcher', 'hk-l', 0, 0, 0);
    const hawkr = makeGround('ihawk-radar', 'hk-r', 400, 0, 0);
    const northTarget = makeTracked('backfire-n', 'tu-22m3', { x: 0, y: 18_000, z: 4_500 }, { x: 0, y: -320, z: 0 }, 'red');
    const southOffAxis = makeTracked('fencer-s', 'su-24m', { x: 0, y: -14_000, z: 350 }, { x: 0, y: 290, z: 0 }, 'red');
    const friendlyNearNorth: Vec3 = { x: 800, y: 12_000, z: 4_200 };

    const natoCtx = {
      isSiteCued: () => false, // Uncued cold-surprise (+2.5 s)
      blueAircraftPositions: [friendlyNearNorth], // Mk XII IFF corridor (+1.5 s)
    };
    const evs = samDir.stepFriendlySams(
      0.6,
      5.0,
      [{ id: northTarget.id, obj: northTarget.obj }, { id: southOffAxis.id, obj: southOffAxis.obj }],
      [hawkl, hawkr],
      FLAT_ENV,
      () => 0,
      rng,
      [],
      natoCtx,
    );
    expect(evs).toHaveLength(0);
    // Second scan tick once I-HAWK commits to North target: South target is locked out of the ±45° dish sector
    samDir.stepFriendlySams(
      0.6,
      5.6,
      [{ id: northTarget.id, obj: northTarget.obj }, { id: southOffAxis.id, obj: southOffAxis.obj }],
      [hawkl, hawkr],
      FLAT_ENV,
      () => 0,
      rng,
      [],
      natoCtx,
    );
    const hkState = samDir.friendlySites.get('hk-l')!;
    expect(hkState.locking).toBe(true);
    expect(hkState.lockedTargetId).toBe(northTarget.id);
    expect(hkState.iffHesitating).toBe(true);
    expect(hkState.sectorLockedOutIds?.has(southOffAxis.id)).toBe(true);
    // Effective lock requirement = lockTimeS (4.0) + coldSurpriseS (2.5) + Mk XII IFF (1.5) = 8.0 s -> should NOT launch at 0.6 s!
    expect(NATO_SAM_CATALOG['ihawk-launcher']!.sectorHalfDeg).toBe(45);

    // 3. Sensor-gated Blue interceptor in Engagement (with NATO radome present):
    //    Terrain ridge + AI.23B clutter prevent a high-altitude Lightning F.6 from magically targeting a masked low Su-24!
    const tsr = aircraftById('tsr2');
    const lightningSpec = aircraftById('lightning-f6');
    const su24Spec = aircraftById('su-24m');
    const world = flatWorld();
    const sim = startAirborne(tsr, world, { x: -20_000, y: 0, altitudeMslM: 3_000, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const eng = new Engagement({
      env: { los: ridge, air: null, sunDir: FLAT_ENV.sunDir },
      player: sim.state,
      playerSignatures: tsr.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => ridge.heightAt(x, y),
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
      seed: 42,
    });
    eng.strike.ground.push(makeGround('nato-radome', 'h1-eng', -50_000, 0, 0));
    const blueF6 = eng.addTarget(
      targetDataFromAircraft(lightningSpec, 420, 'LIGHTNING 5'),
      { px: 0, py: 0, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 6_500, right: true },
      30_000,
      'blue',
    );
    const hiddenSu24 = eng.addTarget(
      targetDataFromAircraft(su24Spec, 290, 'FENCER 1'),
      { px: 75_000, py: 0, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 120, right: true },
      30_000,
      'red',
    );
    blueF6.fighterAi!.pos = { x: 0, y: 0, z: 6_500 };
    hiddenSu24.fighterAi = undefined;
    hiddenSu24.entity.pos = { x: 75_000, y: 0, z: 120 };

    eng.syncPlayer(sim.state, 0);
    eng.step(0.1);
    expect(blueF6.fighterAi!.targetId).toBeNull();

    // Quick sanity check on selectFighterTarget directly with zero GCI vs AN/APG-63 F-15C
    const f15 = createFighterAi({ x: 0, y: 0, z: 6_000 }, Math.PI / 2, 320, { x: 0, y: 0, z: 0 }, false, F15C_FIGHTER_SPEC, aircraftById('f-15c'));
    const f15Pick = selectFighterTarget(f15, [{
      id: 'su24',
      name: 'Su-24M',
      pos: { x: 35_000, y: 0, z: 150 },
      vel: { x: -290, y: 0, z: 0 },
      inReheat: false,
      rcsM2: 6.5,
      ecmDb: 0,
      isFighter: false,
      isPlayer: false,
      isHighValue: false,
    }], {
      hostilitiesOpen: true,
      gciVector: null, // No AWACS/Radome cue!
      los: null,
      groundAt: () => 50,
    });
    expect(f15Pick).not.toBeNull();
    expect(f15Pick!.detectedBy).toBe('radar');
  });
});
