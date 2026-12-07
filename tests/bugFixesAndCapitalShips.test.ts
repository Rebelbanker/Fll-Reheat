import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, GROUND_AAA_PROFILES, NavalGunSystem, Rng, SIM_DT, SamDefenseDirector,
  TerrainFollower, WingmanDirector, attitudeFromEuler, burstOnGround, flatWorld,
  neutralInput, startAirborne, trimThrottle,
  type BattleEnvironment, type Decoy, type GroundTarget, type LosTerrain,
} from '../src/sim';
import {
  isKievAlive, newCampaign, resolveCampaignTurn, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { wingmanKit } from './wingmanKit';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

function makeGround(id: string, uid: string, x: number, y: number, z = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id);
  if (!type) throw new Error(`Missing ground type ${id}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

describe('Comprehensive Combat Bug Fixes & Capital Ship Burning Withdrawal', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();
  const world = flatWorld();

  it('1. Wingman strictly ignores NATO friendly & neutral units when ordered to attack', () => {
    const opts = { x: 0, y: 0, altitudeMslM: 1200, headingRad: 0, speedMs: 220, fuelKg: 6000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0, stores: [], groundAt: () => 0, playerAircraftId: 'tsr2',
    });
    const friendly = makeGround('ihawk-launcher', 'nato-hawk-1', 0, 2_000, 0);
    const neutral = makeGround('fuel-tank', 'neutral-fuel-1', 0, 2_500, 0);
    const soviet = makeGround('sa-11-telar', 'red-sam-1', 0, 12_000, 0);
    eng.strike.addGround([friendly, neutral, soviet]);

    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.spawnInFormation(sim.state);
    // Even with a friendly unit closer (and even if accidentally designated!), wingman refuses friendlies and picks Soviet SAM!
    eng.strike.designatedUid = friendly.uid;
    wm.issueOrder('attack-target', eng, true);
    expect(wm.state.targetId).toBe(soviet.uid);
    expect(wm.state.targetId).not.toBe(friendly.uid);
    expect(wm.state.targetId).not.toBe(neutral.uid);
  });

  it('2 & 3. Hostile SAMs use swept-segment proximity fuze (no Mach 4 tunneling) and are persistently seduced by chaff even without ECM', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    const site = makeGround('sa-10-tel', 'sa10-1', 0, 0, 0);
    const radar = makeGround('sa-10-radar', 'sa10-r', 50, 0, 0);

    // Build an in-flight Mach 4 SA-10 closing head-on at 1,350 m/s vs Mach 1.1 TSR-2 (370 m/s -> 1,720 m/s closure = 34.4 m/step!)
    const player = {
      id: 'me', pos: { x: 0, y: 10_000, z: 3000 }, vel: { x: 0, y: -370, z: 0 },
      q: attitudeFromEuler(Math.PI, 0, 0), signatures: tsr2.signatures ?? null,
      engine: { power: 0.9, reheat: 0 }, mach: 1.1, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 1,
    };
    const rng = new Rng(42);
    // Start missile 16 m south of player moving north at 1,350 m/s -> after 0.02 s step it passes through y=10,000 to y=10,011 (18.4 m past player at end of step!)
    // At end of step point-to-point distance would be 25.8 m (> 24 m proximityM!), ONLY swept closestApproach catches the 0 m pass!
    sam.missiles.push({
      id: 'sam-tunnel',
      shooterUid: site.uid,
      targetId: 'me',
      spec: {
        id: 'sa-10', name: 'SA-10', symbol: '10', requiresRadarType: 'sa-10-radar',
        guidanceMode: 'tvm', eccmLevel: 0.85, channels: 4, salvoSize: 2, salvoSpacingS: 2.5,
        maxAltM: 25_000, lengthM: 7.25, diameterM: 0.51,
        reliability: { ignitionFailProb: 0, guidanceFailProb: 0, fuzeFailProb: 0 },
        minRangeM: 3000, maxRangeM: 68_000, reactionTimeS: 4, lockTimeS: 4, reloadS: 14, ammo: 4,
        radar: {
          kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2, settleS: 0.4,
          acquireSnr: 1, loseSnr: 0.45, noiseDeg: 0.2, refRangeM: 65_000, radar: { notchMs: 20, clutterElevDeg: 2, maxRangeM: 80_000 },
        },
        flight: {
          launchMassKg: 1480, propellantKg: 860, boostThrustN: 0, boostTimeS: 0, sustainThrustN: 0, sustainTimeS: 0,
          refAreaM2: 0.01, cdMach: [[0, 0.01]], cnAlphaPerRad: 20, cnMax: 12, maxG: 20, navGain: 3.8, maxFlightS: 65, minSpeedMs: 100,
        },
        proximityM: 24, warheadDamage: 95,
      },
      st: { pos: { x: 0, y: 9_984, z: 3000 }, vel: { x: 0, y: 1_350, z: 0 }, speedMs: 1_350, mach: 4.1, gLoad: 1, massKg: 620, t: 5.0, motorOn: false },
      prevPos: { x: 0, y: 9_984, z: 3000 },
      guideU: { x: 0, y: 1, z: 0 },
      guideOmega: { x: 0, y: 0, z: 0 },
      done: false,
      lostTrackS: 0,
    });
    const evs = sam.step(0.02, 5.0, player, [site, radar], [], FLAT_ENV, () => 0, rng);
    expect(evs.some((e) => e.kind === 'samHit')).toBe(true);

    // Chaff seduction works WITHOUT ECM (ecmDb === 0) when beaming and persists across multiple ticks!
    const sam2 = new SamDefenseDirector();
    sam2.enabled = true;
    const beamingPlayer = { ...player, pos: { x: 0, y: 8_000, z: 3000 }, vel: { x: 260, y: 0, z: 0 }, ecmDb: 0 };
    const chaff: Decoy = {
      id: 'chaff-1', ownerId: 'me', kind: 'chaff',
      spec: {
        schemaVersion: 1, id: 'rr-170', kind: 'chaff', name: 'RR-170',
        chaff: { rcsM2: { x: 35, s: 20, vhf: 5 }, bloomS: 0.5, holdS: 4, decayS: 4, slowS: 0.5, fallMs: 1, lifeS: 10 },
        provenance: [],
      },
      pos: { x: -180, y: 8_000, z: 2980 }, vel: { x: 0, y: 0, z: -1 }, ageS: 1.0, done: false,
    };
    sam2.missiles.push({
      id: 'sam-chaff',
      shooterUid: site.uid,
      targetId: 'me',
      spec: {
        id: 'sa-10', name: 'SA-10', symbol: '10', requiresRadarType: 'sa-10-radar',
        guidanceMode: 'tvm', eccmLevel: 0.85, channels: 4, salvoSize: 2, salvoSpacingS: 2.5,
        maxAltM: 25_000, lengthM: 7.25, diameterM: 0.51,
        reliability: { ignitionFailProb: 0, guidanceFailProb: 0, fuzeFailProb: 0 },
        minRangeM: 3000, maxRangeM: 68_000, reactionTimeS: 4, lockTimeS: 4, reloadS: 14, ammo: 4,
        radar: {
          kind: 'radar', band: 'radar-x', fovDeg: 360, gimbalDeg: 90, trackRateDegS: 40, memoryS: 2, settleS: 0.4,
          acquireSnr: 1, loseSnr: 0.45, noiseDeg: 0.2, refRangeM: 65_000, radar: { notchMs: 20, clutterElevDeg: 2, maxRangeM: 80_000 },
        },
        flight: {
          launchMassKg: 1480, propellantKg: 860, boostThrustN: 0, boostTimeS: 0, sustainThrustN: 0, sustainTimeS: 0,
          refAreaM2: 0.01, cdMach: [[0, 0.01]], cnAlphaPerRad: 20, cnMax: 12, maxG: 20, navGain: 3.8, maxFlightS: 65, minSpeedMs: 100,
        },
        proximityM: 24, warheadDamage: 95,
      },
      st: { pos: { x: 0, y: 2_000, z: 2000 }, vel: { x: 0, y: 700, z: 120 }, speedMs: 710, mach: 2.1, gLoad: 1, massKg: 620, t: 3.0, motorOn: false },
      prevPos: { x: 0, y: 2_000, z: 2000 },
      guideU: { x: 0, y: 1, z: 0 },
      guideOmega: { x: 0, y: 0, z: 0 },
      done: false,
      lostTrackS: 0,
    });
    let seducedAtSomePoint = false;
    for (let i = 0; i < 200; i++) {
      sam2.step(0.02, 3.0 + i * 0.02, beamingPlayer, [site, radar], [chaff], FLAT_ENV, () => 0, new Rng(7 + i));
      if (sam2.missiles[0]?.decoyedChaffId === 'chaff-1') {
        seducedAtSomePoint = true;
        expect(sam2.missiles[0]!.decoyedUntilS!).toBeGreaterThan(3.0 + i * 0.02 + 1.5);
        break;
      }
    }
    expect(seducedAtSomePoint).toBe(true);
  });

  it('4 & 6. Naval AAA respects mountain terrain occlusion and land-based ZSU-23-4 Shilkas fire live 23mm AAA', () => {
    const guns = new NavalGunSystem();
    const kirov = makeGround('ship-kirov', 'kirov-1', 0, 0, 0);
    // 600 m fjord cliff between Kirov (0,0) and low-flying player (0, 2500, z=200)
    const cliffAt = (_x: number, y: number) => (y >= 1_100 && y <= 1_400 ? 600 : 0);
    const cliffLos: LosTerrain = { heightAt: cliffAt, postM: 100 };
    const maskedPlayer = { pos: { x: 0, y: 2_500, z: 200 }, vel: { x: 250, y: 0, z: 0 }, nz: 1, alive: true };

    let blockedShots = 0;
    for (let i = 0; i < 250; i++) {
      blockedShots += guns.step(0.02, [kirov], maskedPlayer, [], true, cliffLos, cliffAt).newShots;
    }
    expect(blockedShots).toBe(0);

    // Live land-based ZSU-23-4 Shilka fires 23mm AZP-23 tracers when player flies within 2.6 km with clear LOS!
    expect(GROUND_AAA_PROFILES['zsu-23-4']).toBeDefined();
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 0, 0);
    const clearPlayer = { pos: { x: 0, y: 1_600, z: 350 }, vel: { x: 220, y: 0, z: 0 }, nz: 1, alive: true };
    let shilkaShots = 0;
    for (let i = 0; i < 1_300; i++) { // 26 s: past the Shilka's 20 s reaction time
      shilkaShots += guns.step(0.02, [shilka], clearPlayer, [], true, null, () => 0).newShots;
    }
    expect(shilkaShots).toBeGreaterThan(10);
  });

  it('7. TSR-2 TFR FLY UP actively rolls wings level when banked into a steep ridge', () => {
    const tfr = new TerrainFollower();
    tfr.switchOn = true;
    tfr.clearanceIdx = 0; // 200 ft
    const opts = { x: 0, y: 0, altitudeMslM: 90, headingRad: 0, speedMs: 280, fuelKg: 6000 };
    const sim = startAirborne(tsr2, world, { ...opts, throttle: 0.85 });
    // Force steep 55° right bank straight toward a sudden 700 m mountain wall 1.2 km ahead!
    sim.state.data.roll = 0.96;
    const steepWall = (_x: number, y: number) => (y > 900 ? 700 : 0);
    const out = tfr.step(sim.state, tsr2, steepWall, { ...neutralInput(), gearDown: false, assist: true, throttle: 0.85 }, SIM_DT);
    expect(tfr.mode).toBe('flyup');
    // Roll command opposes the positive right bank to level the wings!
    expect(out.roll).toBeLessThan(-0.3);
  });

  it('5. Capital ships survive 1 Sea Eagle hit (catching fire & withdrawing NE over several turns Zulu time) and sink on multi-hit salvos', () => {
    const seaEagleWh = weapons.get('sea-eagle')!.warhead!;
    const kiev = makeGround('ship-kiev', 'kpug-kiev', 100_000, 0, 0);
    const slava = makeGround('ship-slava', 'kug-slava', 100_000, 0, 0);
    const rng = new Rng(1);

    // 1 Sea Eagle SAP hit on 41,370-ton Kiev: ~30% damage -> NOT sunk, but BURNING & WITHDRAWING!
    burstOnGround(kiev, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    expect(kiev.destroyed).toBe(false);
    expect(kiev.damage).toBeGreaterThan(0.25);
    expect(kiev.damage).toBeLessThan(0.45);
    expect(kiev.burning).toBe(true);
    expect(kiev.withdrawing).toBe(true);

    // 3 more hits (total 4) sink Kiev outright!
    burstOnGround(kiev, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    burstOnGround(kiev, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    burstOnGround(kiev, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    expect(kiev.destroyed).toBe(true);

    // Slava-class (Moskva): 1 hit sets her heavily on fire & withdrawing; 2nd hit sinks her!
    burstOnGround(slava, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    expect(slava.destroyed).toBe(false);
    expect(slava.burning).toBe(true);
    expect(slava.withdrawing).toBe(true);
    burstOnGround(slava, { x: 100_000, y: 0, z: 5 }, seaEagleWh, 1.225, rng, true);
    expect(slava.destroyed).toBe(true);

    // Campaign persistence: 1 hit on Kiev forces her to withdraw burning NE across subsequent turns Zulu time!
    let camp = newCampaign('normal', 1986);
    // Turn 1 recon goes hot
    camp = resolveCampaignTurn(camp, {
      missionId: 't1', kind: 'RECON', destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(isKievAlive(camp)).toBe(true);

    // Turn 2: Player hits Kiev with 1 Sea Eagle (31% dmg, burning) -> Kiev withdraws NE & flight deck out of action!
    camp = resolveCampaignTurn(camp, {
      missionId: 't2', kind: 'ANTI-SHIP', destroyedUids: [],
      damagedUnits: [{ uid: 'kpug-kiev', damage: 0.31, burning: true }],
      reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(isKievAlive(camp)).toBe(false); // flight deck out of action!
    const kievUnit1 = camp.taskForces.flatMap((t) => t.ships).find((s) => s.uid === 'kpug-kiev')!;
    expect(kievUnit1.destroyed).toBe(false);
    expect(kievUnit1.burning).toBe(true);
    expect(kievUnit1.withdrawing).toBe(true);
    expect(kievUnit1.headingDeg).toBe(48);
    const x1 = kievUnit1.worldX!;
    const y1 = kievUnit1.worldY!;

    // Spawning the world on Turn 3 places Kiev burning, underway, and sailing NE!
    const spawned = spawnCampaignWorldTargets(camp, () => 0, groundContent().types);
    const spawnedKiev = spawned.find((g) => g.uid === 'kpug-kiev')!;
    expect(spawnedKiev).toBeDefined();
    expect(spawnedKiev.burning).toBe(true);
    expect(spawnedKiev.withdrawing).toBe(true);
    expect(spawnedKiev.type.name).toContain('BURNING');

    // Turn 3 Zulu time advances -> Kiev continues burning and sailing NE toward Kola!
    camp = resolveCampaignTurn(camp, {
      missionId: 't3', kind: 'ANTI-SHIP', destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    const kievUnit2 = camp.taskForces.flatMap((t) => t.ships).find((s) => s.uid === 'kpug-kiev')!;
    expect(kievUnit2.destroyed).toBe(false);
    expect(kievUnit2.burning).toBe(true);
    expect(kievUnit2.worldX!).toBeGreaterThan(x1 + 20_000);
    expect(kievUnit2.worldY!).toBeGreaterThan(y1 + 18_000);
    expect(kievUnit2.damage!).toBeGreaterThan(0.35);
  });
});
