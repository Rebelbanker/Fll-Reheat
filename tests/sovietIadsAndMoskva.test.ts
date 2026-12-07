import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import {
  NAVAL_RADAR_SPECS,
  NavalRadarNetwork,
  Rng,
  SAM_CATALOG,
  SamDefenseDirector,
  SovietIads,
  attitudeFromEuler,
  evaluateSamWez,
  sovietBranchForFighterId,
  sovietBranchForGroundType,
  type BattleEnvironment,
  type GroundTarget,
  type NavalTrackedAircraft,
  type SensedObject,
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

function makeJet(id: string, aircraftId: string, opts: {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  isPlayer?: boolean;
}): NavalTrackedAircraft {
  const spec = aircraftById(aircraftId);
  const vx = opts.vx ?? 320;
  const vy = opts.vy ?? 0;
  const obj: SensedObject = {
    id,
    pos: { x: opts.x, y: opts.y, z: opts.z },
    vel: { x: vx, y: vy, z: 0 },
    q: attitudeFromEuler(Math.atan2(vx, vy), 0, 0),
    signatures: spec.signatures ?? null,
    engine: { power: 0.9, reheat: 0 },
    mach: Math.hypot(vx, vy) / 340,
    gearDown: 0,
    bayOpen: 0,
    storesRcsM2: 0.5,
    ecmDb: 0,
    seed: 17,
  };
  return {
    id,
    name: spec.name,
    isPlayer: Boolean(opts.isPlayer),
    obj,
    alive: true,
  };
}

describe('1986 Soviet IADS, Moskva High-Cover Distraction & Ukraine Operational Calibration', () => {
  it('models all Soviet naval, PVO, and Army search radars and triggers Moskva distraction when high cover distracts operators', () => {
    expect(NAVAL_RADAR_SPECS['sa-11-radar']?.branch).toBe('army');
    expect(NAVAL_RADAR_SPECS['sa-6-radar']?.branch).toBe('army');
    expect(NAVAL_RADAR_SPECS['ewr-bar-lock']?.branch).toBe('pvo');
    expect(NAVAL_RADAR_SPECS['ship-slava']?.branch).toBe('vmf');

    const slava = makeGround('ship-slava', 'slava-1', 0, 0, 0);
    const barLock = makeGround('ewr-bar-lock', 'ewr-1', 0, 0, 0);
    const snowDrift = makeGround('sa-11-radar', 'sd-1', 0, 0, 0);

    // Low Mach 1 TSR-2 at 95 m ASL (300 ft TFR), 52 km West (inside sea/horizon clutter on Slava/Bar Lock/Snow Drift)
    const lowTsr2 = makeJet('me', 'tsr2', { x: -52_000, y: 0, z: 95, vx: 330, vy: 0, isPlayer: true });
    // RAF BAC Lightning F.6 high cover at 25,000 ft (7,600 m), 38 km North (> 35 deg off-bearing)
    const highLightning = makeJet('escort-1', 'lightning-f6', { x: 0, y: 38_000, z: 7_600, vx: 0, vy: -290, isPlayer: false });

    // 1. Alone (no high cover distraction): Slava, Bar Lock, and Snow Drift detect the low TSR-2 at 52 km
    for (const unit of [slava, barLock, snowDrift]) {
      const net = new NavalRadarNetwork();
      net.step(0.5, 1.0, [unit], [lowTsr2], FLAT_ENV, () => 0, true);
      expect(net.playerStatus.detected, `${unit.type.id} should detect solitary TSR-2`).toBe(true);
    }

    // 2. With high-cover Lightning distracting operators: low TSR-2 is masked as 'distracted'!
    for (const unit of [slava, barLock, snowDrift]) {
      const net = new NavalRadarNetwork();
      net.step(0.5, 1.0, [unit], [lowTsr2, highLightning], FLAT_ENV, () => 0, true);
      expect(net.playerStatus.detected, `${unit.type.id} should fixate on high-cover Lightning`).toBe(false);
      expect(net.playerStatus.bestBlockedBy).toBe('distracted');
      expect(net.playerStatus.distractedByName).toContain('Lightning');
    }

    // 3. Climbing out of low altitude (to 1,500 m) breaks the distraction mask
    const medTsr2 = makeJet('me', 'tsr2', { x: -52_000, y: 0, z: 1_500, vx: 330, vy: 0, isPlayer: true });
    const netClimb = new NavalRadarNetwork();
    netClimb.step(0.5, 1.0, [slava], [medTsr2, highLightning], FLAT_ENV, () => 0, true);
    expect(netClimb.playerStatus.detected).toBe(true);
  });

  it('locks Soviet SAM engagement sector onto high-cover targets (Moskva Top Dome & SA-11), blinding off-axis low-level threats', () => {
    const slava = makeGround('ship-slava', 'slava-1', 0, 0, 0); // Top Dome ±60° sector
    const highNorth = makeJet('escort-1', 'lightning-f6', { x: 0, y: 24_000, z: 7_500, vx: 0, vy: -260 });
    const lowWest = makeJet('me', 'tsr2', { x: -24_000, y: 0, z: 220, vx: 330, vy: 0, isPlayer: true });

    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;

    // Step 2 s with North Lightning + West TSR-2: Top Dome locks onto North Lightning and rejects West (-90°) TSR-2!
    let t = 0;
    for (let i = 0; i < 40; i++) {
      t += 0.05;
      sam.step(0.05, t, lowWest.obj, [slava], [], FLAT_ENV, () => 0, new Rng(1 + i), [
        { id: highNorth.id, obj: highNorth.obj },
      ]);
    }
    const slavaState = sam.sites.get('slava-1')!;
    expect(slavaState.lockedTargetId).toBe('escort-1');
    expect(slavaState.sectorLockedOutIds?.has('me')).toBe(true);

    // Same physics on Army SA-11 (±28° sector)
    const sa11 = makeGround('sa-11-telar', 'sa11-1', 0, 0, 0);
    const samArmy = new SamDefenseDirector();
    samArmy.enabled = true;
    samArmy.enableDefects = false;
    const closeWest = makeJet('me', 'tsr2', { x: -16_000, y: 0, z: 250, vx: 330, vy: 0, isPlayer: true });
    let t2 = 0;
    for (let i = 0; i < 40; i++) {
      t2 += 0.05;
      samArmy.step(0.05, t2, closeWest.obj, [sa11], [], FLAT_ENV, () => 0, new Rng(10 + i), [
        { id: highNorth.id, obj: highNorth.obj },
      ]);
    }
    const sa11State = samArmy.sites.get('sa11-1')!;
    expect(sa11State.lockedTargetId).toBe('escort-1');
    expect(sa11State.sectorLockedOutIds?.has('me')).toBe(true);
  });

  it('requires real mechanical dish rotation and 2 sweeps to confirm low-level cluttered pop-up targets', () => {
    const p18 = makeGround('ewr-spoon-rest', 'p18-1', 0, 0, 0); // 10 s scanPeriodS
    const lowPop = makeJet('me', 'tsr2', { x: -30_000, y: 0, z: 120, vx: 340, vy: 0, isPlayer: true });
    const net = new NavalRadarNetwork();

    // Brief 4.0 s low-level pop-up (below 2-sweep 10 s period): cannot confirm a low clutter contact!
    let t = 0;
    for (let i = 0; i < 8; i++) {
      t += 0.5;
      net.step(0.5, t, [p18], [lowPop], FLAT_ENV, () => 0, false);
    }
    expect(net.lastConfirmedReports).toHaveLength(0);
    expect(net.playerStatus.tracked).toBe(false);

    // Stay exposed through 2 full 10 s rotations (22 s total): 2 distinct sweeps confirm the low-level track
    let confirmedEver = false;
    for (let i = 0; i < 36; i++) {
      t += 0.5;
      net.step(0.5, t, [p18], [lowPop], FLAT_ENV, () => 0, false);
      if (net.lastConfirmedReports.length > 0) confirmedEver = true;
    }
    expect(confirmedEver).toBe(true);
    expect(net.playerStatus.tracked).toBe(true);
  });

  it('enforces 3 siloed 1986 Soviet C2 branches with realistic relay latency, stale turning vectors, and node destruction', () => {
    expect(sovietBranchForGroundType('ship-kirov')).toBe('vmf');
    expect(sovietBranchForGroundType('ewr-bar-lock')).toBe('pvo');
    expect(sovietBranchForGroundType('sa-10-tel')).toBe('pvo');
    expect(sovietBranchForGroundType('sa-11-telar')).toBe('army');
    expect(sovietBranchForGroundType('zsu-23-4')).toBe('army');
    expect(sovietBranchForFighterId('yak-38')).toBe('vmf');
    expect(sovietBranchForFighterId('mig-29')).toBe('pvo');

    const iads = new SovietIads();
    const kirovPos = { x: 80_000, y: 0, z: 0 };
    // Confirmed Kirov ('vmf') detection at t = 10 s
    iads.ingestReports([
      {
        targetId: 'me',
        targetName: 'BAC TSR-2',
        isPlayer: true,
        pos: { x: 20_000, y: 0, z: 3000 },
        vel: { x: 340, y: 0, z: 0 },
        sourceUid: 'kirov-1',
        sourceName: 'Kirov',
        radarName: 'MR-800 Top Pair',
        sourcePos: kirovPos,
        sourceBranch: 'vmf',
        rangeM: 60_000,
        snr: 6.0,
        clutterKind: 'none',
        confirmed: true,
        timeS: 10,
      },
    ], 10);

    // At t = 12 s (+2 s): Kiev same-ship / VMF CAP is fast (~1 s sameShip), PVO (32 s) & Army (36 s) are STILL blind!
    expect(iads.tracksForBranch('vmf', 12, kirovPos, undefined, 'kirov-1')).toHaveLength(1);
    expect(iads.tracksForBranch('pvo', 12)).toHaveLength(0);
    expect(iads.tracksForBranch('army', 12)).toHaveLength(0);

    // At t = 17 s (+7 s): VMF task-force ships have track (6 s), inland Army ZSU-23-4 still blind
    expect(iads.tracksForBranch('vmf', 17)).toHaveLength(1);
    expect(iads.tracksForBranch('army', 17)).toHaveLength(0);

    // At t = 47 s (+37 s): Army finally gets cross-branch HQ voice track, and dead-reckoning has drifted East!
    const armyTracks = iads.tracksForBranch('army', 47);
    expect(armyTracks).toHaveLength(1);
    expect(armyTracks[0]!.isCrossBranch).toBe(true);
    expect(armyTracks[0]!.pos.x).toBeGreaterThan(20_000 + 340 * 35);

    // Killing Kirov ('kirov-1') prunes pending reports and blinds VMF after aged track decay
    iads.pruneDeadNodes(new Set<string>(), 25);
    expect(iads.tracksForBranch('vmf', 25, kirovPos, undefined, 'kirov-1')).toHaveLength(0);
  });

  it('applies SAM cold-surprise, ordnance saturation, 1986 IFF corridor hesitation, and tighter receding SHORAD WEZ', () => {
    // Receding Mach 1.1 TSR-2 shrinks SA-8 tail-chase WEZ below 0.58 * maxRangeM
    const sa8Spec = SAM_CATALOG['sa-8-telar']!;
    const wezRecede = evaluateSamWez(sa8Spec, { x: 0, y: 0, z: 0 }, { x: 0, y: 5500, z: 400 }, { x: 0, y: 375, z: 0 });
    expect(wezRecede.rMaxEff).toBeLessThan(sa8Spec.maxRangeM * 0.55);

    // Uncued SA-8 takes longer to launch than EWR/Army-cued SA-8, and Soviet fighter in lane triggers IFF hesitation
    const sa8 = makeGround('sa-8-telar', 'sa8-1', 0, 0, 0);
    const tsr2Target = makeJet('me', 'tsr2', { x: 0, y: 7_000, z: 500, vx: 0, vy: -260, isPlayer: true });

    const runSam = (opts: { cued: boolean; withIffBandit: boolean; withOrd: boolean }) => {
      const sam = new SamDefenseDirector();
      sam.enabled = true;
      sam.enableDefects = false;
      let t = 0;
      let firstLaunchS: number | null = null;
      let sawIff = false;
      for (let i = 0; i < 1_000; i++) { // past the SA-8's 26 s published reaction time
        t += 0.05;
        const ev = sam.step(0.05, t, tsr2Target.obj, [sa8], [], FLAT_ENV, () => 0, new Rng(1 + i), [], null, {
          isSiteCued: () => opts.cued,
          redAircraftPositions: opts.withIffBandit ? [{ x: 100, y: 8_200, z: 550 }] : [],
          incomingOrdnancePositions: opts.withOrd ? [{ x: 500, y: 6_000, z: 100 }] : [],
          alertPositions: [],
        });
        if (sam.sites.get('sa8-1')?.iffHesitating) sawIff = true;
        if (firstLaunchS === null && ev.some((e) => e.kind === 'samLaunch')) {
          firstLaunchS = t;
          break;
        }
      }
      return { firstLaunchS, sawIff };
    };

    const cued = runSam({ cued: true, withIffBandit: false, withOrd: false });
    const cold = runSam({ cued: false, withIffBandit: false, withOrd: false });
    const iffDelayed = runSam({ cued: true, withIffBandit: true, withOrd: false });
    const ordDelayed = runSam({ cued: true, withIffBandit: false, withOrd: true });

    expect(cued.firstLaunchS).not.toBeNull();
    expect(cold.firstLaunchS!).toBeGreaterThan(cued.firstLaunchS! + 4.5);
    expect(iffDelayed.sawIff).toBe(true);
    expect(iffDelayed.firstLaunchS!).toBeGreaterThan(cued.firstLaunchS! + 2.0);
    expect(ordDelayed.firstLaunchS!).toBeGreaterThan(cued.firstLaunchS! + 2.0);
  });
});
