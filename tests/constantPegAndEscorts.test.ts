import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement,
  MIG23_FIGHTER_SPEC,
  MIG29_FIGHTER_SPEC,
  NavalRadarNetwork,
  SIM_DT,
  buildCampaignAirTraffic,
  createFighterAi,
  evaluateFighterIrst,
  evaluateFighterRadar,
  flatWorld,
  isInCockpitBlindSix,
  startAirborne,
  stepFighterAi,
  targetDataFromAircraft,
  type BattleEnvironment,
  type GroundTarget,
  type Vec3,
} from '../src/sim';

const FLAT_ENV: BattleEnvironment = {
  air: null,
  los: null,
  sunDir: { x: 0.3, y: 0.3, z: 0.9 },
};

function makeGroundTarget(typeId: string, uid: string, x: number, y: number, z = 20): GroundTarget {
  const type = groundContent().types.find((t) => t.id === typeId);
  if (!type) throw new Error(`Missing ground target type ${typeId}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

describe('Constant Peg 1980s Soviet Tactics & Team-vs-Team RAF Lightning F.6 Escorts', () => {
  const weapons = weaponLibrary();
  const world = flatWorld();

  it('models Constant Peg Flogger (MiG-23/27) cramped cockpit blind-six, narrow vertical radar arc, and silent IR bounce lag', () => {
    const fPos: Vec3 = { x: 0, y: 0, z: 4000 };
    const fFwd: Vec3 = { x: 0, y: 1, z: 0 }; // flying due North

    // Threat at 6 o'clock (35° off dead-six): inside MiG-23/27's ±52° blind cone, OUTSIDE MiG-29's ±28° bubble canopy blind cone!
    const sixQuarter: Vec3 = { x: Math.sin((35 * Math.PI) / 180) * 3000, y: -Math.cos((35 * Math.PI) / 180) * 3000, z: 4200 };
    expect(isInCockpitBlindSix(fPos, fFwd, sixQuarter, MIG23_FIGHTER_SPEC.cockpit!.rearBlindHalfAngleDeg)).toBe(true);
    expect(isInCockpitBlindSix(fPos, fFwd, sixQuarter, MIG29_FIGHTER_SPEC.cockpit!.rearBlindHalfAngleDeg)).toBe(false);

    // Narrow ±22° vertical elevation bar on Sapfir-23MLA blocks high-diving bandit 32° above nose even inside azimuth cone!
    const highDiver: Vec3 = { x: 0, y: 10_000, z: 4000 + Math.tan((32 * Math.PI) / 180) * 10_000 };
    const sapfirEl = evaluateFighterRadar(MIG23_FIGHTER_SPEC.radar!, fPos, { x: 0, y: 300, z: 0 }, fFwd, highDiver, { x: 0, y: -300, z: -80 }, {
      targetRcsM2: 6.0,
      targetEcmDb: 0,
      los: null,
      groundAt: () => 0,
    });
    expect(sapfirEl.detected).toBe(false);
    expect(sapfirEl.blockedBy).toBe('cone');

    // Silent IR missile (Red Top / AIM-9L) closing from inside MiG-23's blind six without GCI:
    // Flogger does NOT break instantaneously — suffers realistic ~2.2 s cockpit reaction delay!
    const flogger = createFighterAi(fPos, 0, 290, { x: 0, y: 0, z: 4000 }, false, MIG23_FIGHTER_SPEC, aircraftById('mig-23mld'));
    stepFighterAi(flogger, {
      dt: 0.5,
      hostilitiesOpen: true,
      playerPos: { x: 0, y: -3_000, z: 4300 },
      playerVel: { x: 0, y: 420, z: 0 },
      playerInReheat: true,
      playerAlive: true,
      carrierPos: null,
      gciVector: null, // GCI blinded!
      missileThreatClosing: true,
      missileThreatPos: { x: 0, y: -2_200, z: 4200 },
      missileThreatIsIr: true,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    });
    expect(flogger.mode).not.toBe('defensive'); // still hasn't seen the silent bounce at 0.5 s!

    for (let i = 0; i < 20; i++) {
      stepFighterAi(flogger, {
        dt: 0.15,
        hostilitiesOpen: true,
        playerPos: { x: 0, y: -3_000, z: 4300 },
        playerVel: { x: 0, y: 420, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        gciVector: null,
        missileThreatClosing: true,
        missileThreatPos: { x: 0, y: -1_500, z: 4100 },
        missileThreatIsIr: true,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
    }
    expect(flogger.mode).toBe('defensive'); // finally reacts after blind-six delay!
  });

  it('executes Soviet Lazur GCI radar-off EMCON ambush (dark RWR!) & stern-conversion geometry, snapping radar ON inside firing basket', () => {
    const tsr2 = aircraftById('tsr2');
    const mig29Spec = aircraftById('mig-29');

    // Player TSR-2 flying subsonic East (275 m/s) at 6,000 m, 45 km West of MiG-29 & P-37 Bar Lock EWR
    const sim = startAirborne(tsr2, world, { x: -45_000, y: 0, altitudeMslM: 6000, headingRad: Math.PI / 2, speedMs: 275, fuelKg: 7000 });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.2,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });

    const ewr = makeGroundTarget('ewr-bar-lock', 'ewr-1', 0, 0, 20);
    eng.strike.ground.push(ewr);

    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 400, 'FULCRUM 1'),
      { px: 0, py: 8_000, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 5500, right: true },
      15_000,
      'red',
    );
    mig.fighterAi!.pos = { x: 0, y: 8_000, z: 5500 };

    // 1. At 45 km under Bar Lock GCI, Fulcrum 1 intercepts under Lazur radar-OFF EMCON -> ZERO '29' ping on RWR!
    for (let i = 0; i < 35; i++) {
      eng.syncPlayer(sim.state, 1.2);
      eng.step(0.1);
    }
    expect(mig.fighterAi!.gciAlerted).toBe(true);
    expect(mig.fighterAi!.mode).toBe('intercept');
    expect(mig.fighterAi!.radarEmitting).toBe(false);
    expect(eng.rwr.threats.some((th) => th.symbol === '29')).toBe(false);

    // Verify GCI ordered stern-conversion geometry against subsonic intruder vs barrier-lead against Mach 1.15 sprinter
    const vecSub = eng.navalRadar.vectorForFighter(mig.fighterAi!.pos, { x: 0, y: 0, z: 0 }, {
      maxAlertRadiusM: 175_000,
      maxLeashM: 110_000,
      fighterSpeedMs: 320,
      preferSternConversion: true,
    });
    expect(vecSub?.geometry).toBe('stern-conversion');

    // Against supersonic sprinter (385 m/s), GCI switches automatically to barrier-lead!
    const netFast = new NavalRadarNetwork();
    netFast.injectAirborneGciTrack({
      sourceId: 'ewr', sourceName: 'Bar Lock', radarName: 'P-37', sourcePos: { x: 0, y: 0, z: 20 },
      targetId: 'me', targetName: 'TSR-2', isPlayer: true,
      targetPos: { x: -40_000, y: 0, z: 6000 }, targetVel: { x: 385, y: 0, z: 0 }, timeS: 1,
    });
    const vecFast = netFast.vectorForFighter({ x: 0, y: 8000, z: 5500 }, { x: 0, y: 0, z: 0 }, {
      maxAlertRadiusM: 175_000,
      maxLeashM: 110_000,
      fighterSpeedMs: 320,
      preferSternConversion: true,
    });
    expect(vecFast?.geometry).toBe('barrier-lead');

    // 2. Once Fulcrum 1 closes inside its 26 km EMCON snap-on range, its N019 radar snaps ON and lights up RWR '29'!
    mig.fighterAi!.pos = { x: -24_000, y: 0, z: 6000 };
    mig.fighterAi!.headingRad = -Math.PI / 2;
    for (let i = 0; i < 6; i++) {
      eng.syncPlayer(sim.state, 1.2);
      eng.step(0.1);
    }
    expect(mig.fighterAi!.radarEmitting).toBe(true);
    expect(eng.rwr.threats.some((th) => th.symbol === '29')).toBe(true);
  });

  it('models passive Soviet IRST (OLS-29) ambush against afterburners and mixed-pair SARH + IR salvo double-tap', () => {
    const fPos: Vec3 = { x: 0, y: 0, z: 5000 };
    const fFwd: Vec3 = { x: 1, y: 0, z: 0 };

    // Tail-aspect target at 24 km: OLS-29 cannot see dry power (18 km max), but LOCKS hot afterburner (18 * 1.75 = 31.5 km)!
    const dryCheck = evaluateFighterIrst(MIG29_FIGHTER_SPEC.irst!, fPos, fFwd, { x: 24_000, y: 0, z: 5000 }, { x: 280, y: 0, z: 0 }, {
      targetInReheat: false,
      visibilityFrac: 1.0,
      los: null,
    });
    const reheatCheck = evaluateFighterIrst(MIG29_FIGHTER_SPEC.irst!, fPos, fFwd, { x: 24_000, y: 0, z: 5000 }, { x: 280, y: 0, z: 0 }, {
      targetInReheat: true,
      visibilityFrac: 1.0,
      los: null,
    });
    const cloudCheck = evaluateFighterIrst(MIG29_FIGHTER_SPEC.irst!, fPos, fFwd, { x: 24_000, y: 0, z: 5000 }, { x: 280, y: 0, z: 0 }, {
      targetInReheat: true,
      visibilityFrac: 0.4, // heavy Icelandic cloud/rain kills IRST range!
      los: null,
    });
    expect(dryCheck.detected).toBe(false);
    expect(reheatCheck.detected).toBe(true);
    expect(cloudCheck.detected).toBe(false);

    // Mixed-pair SARH + IR salvo ("Double-Tap"): MiG-29 at 7.5 km fires R-27R, then ripples R-73 ~2.4 s later!
    const mig29 = createFighterAi({ x: 7_500, y: 0, z: 5000 }, -Math.PI / 2, 320, { x: 15_000, y: 0, z: 5000 }, false, MIG29_FIGHTER_SPEC, aircraftById('mig-29'));
    const fired: Array<{ t: number; weapon: string }> = [];
    for (let i = 0; i < 80; i++) {
      const out = stepFighterAi(mig29, {
        dt: 0.1,
        hostilitiesOpen: true,
        playerPos: { x: 0, y: 0, z: 5000 },
        playerVel: { x: 260, y: 0, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        playerRcsM2: 6.5,
        playerEcmDb: 0,
        carrierPos: null,
        sarhMissileInFlight: fired.some((f) => f.weapon === 'r-27r'),
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      if (out.launchMissile && out.launchWeaponId) {
        fired.push({ t: i * 0.1, weapon: out.launchWeaponId });
      }
      if (fired.length >= 2) break;
    }
    expect(fired.length).toBe(2);
    expect(fired[0]!.weapon).toBe('r-27r');
    expect(fired[1]!.weapon).toBe('r-73');
    expect(fired[1]!.t - fired[0]!.t).toBeLessThan(3.2); // rippled double-tap, NOT 12 s wait!
  });

  it('relays airborne GCI from MiG-31 Foxhound to radar-silent MiG-23MLDs and disrupts welded-wing wingmen when lead dies', () => {
    const tsr2 = aircraftById('tsr2');
    const mig31Spec = aircraftById('mig-31');
    const mig23Spec = aircraftById('mig-23mld');

    const sim = startAirborne(tsr2, world, { x: -45_000, y: 0, altitudeMslM: 7500, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.5,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
    });

    // Zero ground EWRs or ships — ONLY a high-alt MiG-31 Foxhound locking the TSR-2 at 45 km + a 2-ship MiG-23MLD pair!
    const fox = eng.addTarget(
      targetDataFromAircraft(mig31Spec, 450, 'FOXHOUND 1'),
      { px: 0, py: 0, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 4000, z: 9500, right: true },
      20_000,
      'red',
    );
    fox.fighterAi!.pos = { x: 0, y: 0, z: 9500 };
    fox.fighterAi!.headingRad = -Math.PI / 2;

    const flLead = eng.addTarget(
      targetDataFromAircraft(mig23Spec, 390, 'FLOGGER 1'),
      { px: 10_000, py: 5_000, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 4500, right: true },
      15_000,
      'red',
    );
    const flWing = eng.addTarget(
      targetDataFromAircraft(mig23Spec, 390, 'FLOGGER 2'),
      { px: 11_200, py: 4_200, headingRad: -Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 4550, right: true },
      15_000,
      'red',
    );
    expect(flWing.elementLeadId).toBe(flLead.id); // auto-linked welded-wing Soviet pair!

    // The radar needs a couple of seconds to find and lock before it can pass anything on.
    for (let i = 0; i < 35; i++) {
      eng.syncPlayer(sim.state, 1.5);
      eng.step(0.1);
    }
    // MiG-31 Zaslon locks player and relays APD-518 GCI track to FLOGGER 1 & 2 (which stay radar-silent > 22 km)!
    expect(fox.fighterAi!.radarLocked).toBe(true);
    expect(flLead.fighterAi!.gciAlerted).toBe(true);
    expect(flLead.fighterAi!.gciRadarName).toContain('Zaslon');
    expect(flLead.fighterAi!.radarEmitting).toBe(false);

    // Splash FLOGGER 1 -> welded-wing FLOGGER 2 suffers brief disorientation!
    flLead.damage!.destroyed = true;
    eng.syncPlayer(sim.state, 1.5);
    eng.step(0.1);
    expect(flWing.fighterAi!.disorientedS).toBeGreaterThan(2.5);
  });

  it('spawns Turn 3+ RAF Lightning F.6 escorts that bounce Soviet interceptors team-vs-team and RTB at bingo fuel', () => {
    const lookup = (id: string) => aircraftById(id);

    // Turn 1 peacetime: NO strike escort spawned
    const turn1 = buildCampaignAirTraffic({
      phase: 1,
      turn: 1,
      hostilitiesOpen: false,
      objectivePos: { x: 250_000, y: 50_000 },
      playerPos: { x: 0, y: 0 },
      playerAircraftId: 'tsr2',
      eastContested: false,
      kievAlive: true,
      fleetPos: { x: 350_000, y: 80_000 },
      sovietAirheadPos: null,
      aircraftLookup: lookup,
    });
    expect(turn1.some((f) => f.escortPlayer)).toBe(false);

    // Turn 3 wartime TSR-2 strike: 2-ship RAF Lightning F.6 high-cover escort spawns with AIM-9L war-mod!
    const turn3 = buildCampaignAirTraffic({
      phase: 2,
      turn: 3,
      hostilitiesOpen: true,
      objectivePos: { x: 250_000, y: 50_000 },
      playerPos: { x: 20_000, y: 5_000 },
      playerAircraftId: 'tsr2',
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 350_000, y: 80_000 },
      sovietAirheadPos: { x: 310_000, y: 60_000 },
      aircraftLookup: lookup,
    });
    const escorts = turn3.filter((f) => f.escortPlayer);
    expect(escorts).toHaveLength(2);
    expect(escorts[0]!.data.id).toBe('lightning-f6');
    expect(escorts[0]!.weaponIdOverride).toBe('aim-9l');

    // Live team-vs-team combat: RAF Lightning F.6 escort bounces a Soviet MiG-23MLD from high six, fires AIM-9L, and splashes it!
    const tsr2 = aircraftById('tsr2');
    const lightningSpec = aircraftById('lightning-f6');
    const mig23Spec = aircraftById('mig-23mld');
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 300, headingRad: Math.PI / 2, speedMs: 310, fuelKg: 7000 });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 1.0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'tsr2',
      seed: 19,
    });

    const lightning = eng.addTarget(
      targetDataFromAircraft(lightningSpec, 480, 'LIGHTNING 3'),
      { px: 2_000, py: 0, headingRad: Math.PI / 2, legM: 30_000, turnRadiusM: 3000, z: 5400, right: true },
      15_000,
      'blue',
      { escortPlayer: true, weaponIdOverride: 'aim-9l' },
    );
    lightning.fighterAi!.pos = { x: 2_000, y: 0, z: 5400 };
    lightning.fighterAi!.headingRad = Math.PI / 2;
    lightning.fighterAi!.speedMs = 430;
    lightning.fighterAi!.missileCooldownS = 0;

    // Soviet MiG-23MLD flying East directly in front of Lightning 3 (Lightning sits in MiG-23's blind six!)
    const flogger = eng.addTarget(
      targetDataFromAircraft(mig23Spec, 380, 'FLOGGER 1'),
      { px: 6_200, py: 0, headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 3000, z: 4800, right: true },
      20_000,
      'red',
    );
    flogger.fighterAi!.pos = { x: 6_200, y: 0, z: 4800 };
    flogger.fighterAi!.headingRad = Math.PI / 2;
    flogger.fighterAi!.speedMs = 290;

    let sawEscortCallout = false;
    let lightningFired = false;
    let floggerKilledOrHurt = false;

    // Step at authentic 50 Hz SIM_DT so AIM-9L guidance and 30mm ADEN ballistics run at full fidelity!
    for (let i = 0; i < Math.round(18 / SIM_DT); i++) {
      sim.state.pos.x += sim.state.vel.x * SIM_DT;
      eng.syncPlayer(sim.state, 1.0);
      eng.step(SIM_DT);

      if (eng.events.some((e) => e.kind === 'escortCallout')) sawEscortCallout = true;
      if (lightning.fighterAi!.missilesLeft < 2) lightningFired = true;
      if (flogger.fall || flogger.down || flogger.damage?.destroyed) {
        floggerKilledOrHurt = true;
        break;
      }
    }

    expect(sawEscortCallout).toBe(true);
    expect(lightningFired).toBe(true);
    expect(floggerKilledOrHurt).toBe(true);

    // Bingo fuel check: drain Lightning's ventral fuel below bingo -> switches cleanly to 'rtb' toward Keflavik!
    lightning.fighterAi!.fuelKg = lightning.fighterAi!.spec.bingoFuelKg - 50;
    eng.syncPlayer(sim.state, 1.0);
    eng.step(0.1);
    expect(lightning.fighterAi!.mode).toBe('rtb');
    expect(eng.events.some((e) => e.kind === 'escortCallout' && e.text.includes('Bingo fuel'))).toBe(true);
  });
});
