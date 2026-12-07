import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, NAVAL_GCI_TRACK_MEMORY_S, NAVAL_RADAR_SPECS, NavalGunSystem, NavalRadarNetwork, SIM_DT,
  attitudeFromEuler, evaluateShipRadar, flatWorld, horizonDistanceM, neutralInput,
  resolveLoadout, startAirborne, trimThrottle,
  type BattleEnvironment, type GroundTarget, type LosTerrain, type SensedObject,
} from '../src/sim';

function makeShip(typeId: string, uid: string, x: number, y: number): GroundTarget {
  const type = groundContent().types.find((t) => t.id === typeId);
  if (!type) throw new Error(`Missing ship type ${typeId}`);
  return { uid, type, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
}

function makeTargetObj(opts: {
  x: number; y: number; z: number;
  vx?: number; vy?: number; vz?: number;
  headingRad?: number;
  ecmDb?: number;
  storesRcsM2?: number;
}): SensedObject {
  const tsr2 = aircraftById('tsr2');
  return {
    id: 'me',
    pos: { x: opts.x, y: opts.y, z: opts.z },
    vel: { x: opts.vx ?? 290, y: opts.vy ?? 0, z: opts.vz ?? 0 },
    q: attitudeFromEuler(opts.headingRad ?? Math.PI / 2, 0, 0),
    signatures: tsr2.signatures ?? null,
    engine: { power: 0.9, reheat: 0 },
    mach: 0.9,
    gearDown: 0,
    bayOpen: 0,
    storesRcsM2: opts.storesRcsM2 ?? 0,
    ecmDb: opts.ecmDb ?? 0,
    seed: 1,
  };
}

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Soviet Shipborne Air-Search Radar & Carrier CAP GCI Vectoring', () => {
  const tsr2 = aircraftById('tsr2');
  const yak = aircraftById('yak-38');
  const weapons = weaponLibrary();
  const world = flatWorld();

  it('detects high-altitude TSR-2 at long range (80-100 NM) on Kiev Top Sail & Kirov Top Pair', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 200_000, 0);
    const kirov = makeShip('ship-kirov', 'kirov-1', 200_000, 0);

    // TSR-2 at 25,000 ft (7,620 m), 78 NM (144 km) west of fleet, heading east
    const highTsr2 = makeTargetObj({ x: 56_000, y: 0, z: 7_620, vx: 290, storesRcsM2: 1.5 });
    const kievObs = evaluateShipRadar(kiev, highTsr2, FLAT_ENV, () => 0)!;
    const kirovObs = evaluateShipRadar(kirov, highTsr2, FLAT_ENV, () => 0)!;

    expect(kievObs.detected).toBe(true);
    expect(kievObs.clutterKind).toBe('none');
    expect(kievObs.radarName).toContain('Top Sail');
    expect(kirovObs.detected).toBe(true);
    expect(kirovObs.snr).toBeGreaterThan(kievObs.snr);

    // At 95 NM (176 km): outside Kiev's 165 km instrumented cap, STILL seen by Kirov's 190 km Top Pair!
    const farTsr2 = makeTargetObj({ x: 24_000, y: 0, z: 9_000, vx: 290, storesRcsM2: 1.5 });
    const kievFar = evaluateShipRadar(kiev, farTsr2, FLAT_ENV, () => 0)!;
    const kirovFar = evaluateShipRadar(kirov, farTsr2, FLAT_ENV, () => 0)!;
    expect(kievFar.detected).toBe(false);
    expect(kievFar.blockedBy).toBe('range');
    expect(kirovFar.detected).toBe(true);
  });

  it('hides 200 ft TFR sea-skimming TSR-2 below the 4/3-Earth radar horizon at standoff range (45 NM)', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 200_000, 0);
    const kirov = makeShip('ship-kirov', 'kirov-1', 200_000, 0);
    const kievMast = NAVAL_RADAR_SPECS['ship-kiev']!.mastHeightM;
    const horizonM = horizonDistanceM(kievMast, 61);
    // 40 m mast + 61 m (200 ft) target => ~58.3 km (~31.5 NM) radar horizon
    expect(horizonM).toBeGreaterThan(55_000);
    expect(horizonM).toBeLessThan(62_000);

    // At 45 NM (83.3 km) — comfortably inside Sea Eagle's 60 NM standoff envelope — completely below horizon!
    const lowStandoff = makeTargetObj({ x: 200_000 - 83_300, y: 0, z: 61, vx: 320 });
    const obsKiev = evaluateShipRadar(kiev, lowStandoff, FLAT_ENV, () => 0)!;
    const obsKirov = evaluateShipRadar(kirov, lowStandoff, FLAT_ENV, () => 0)!;
    expect(obsKiev.detected).toBe(false);
    expect(obsKiev.blockedBy).toBe('horizon');
    expect(obsKirov.detected).toBe(false);
    expect(obsKirov.blockedBy).toBe('horizon');
  });

  it('completely occludes shipborne radar behind Icelandic mountain ridges (3D terrain LOS)', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 100_000, 0);
    // 950 m coastal mountain ridge at x = 80 km (between Kiev at 100 km and TSR-2 at 65 km)
    const ridgeHeightAt = (x: number, _y: number) => (x >= 77_000 && x <= 83_000 ? 950 : 0);
    const ridgeLos: LosTerrain = { heightAt: ridgeHeightAt, postM: 200 };
    const ridgeEnv: BattleEnvironment = { los: ridgeLos, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };

    // TSR-2 flying at 450 m, 35 km west of Kiev: well inside range & horizon, but masked behind the 950 m ridge!
    const maskedTsr2 = makeTargetObj({ x: 65_000, y: 0, z: 450, vx: 300 });
    const obsMasked = evaluateShipRadar(kiev, maskedTsr2, ridgeEnv, ridgeHeightAt)!;
    expect(obsMasked.detected).toBe(false);
    expect(obsMasked.blockedBy).toBe('terrain');

    // Climb over the ridge to 2,200 m -> breaks out of terrain mask and gets painted immediately!
    const highTsr2 = makeTargetObj({ x: 65_000, y: 0, z: 2_200, vx: 300 });
    const obsClear = evaluateShipRadar(kiev, highTsr2, ridgeEnv, ridgeHeightAt)!;
    expect(obsClear.detected).toBe(true);
    expect(obsClear.blockedBy).toBeNull();
  });

  it('applies heavy ground clutter overland, sea clutter/ECM degradation, and MTI Doppler notching', () => {
    const kiev = makeShip('ship-kiev', 'kiev-1', 100_000, 0);

    // Coastal plateau at 200 m elevation starting at x <= 55 km; ship at x = 100 km (45 km range, clear LOS)
    const coastGround = (x: number, _y: number) => (x <= 55_000 ? 200 : 0);
    const coastEnv: BattleEnvironment = {
      los: { heightAt: coastGround, postM: 500 },
      air: null,
      sunDir: { x: 0.4, y: 0.5, z: 0.75 },
    };

    // Low-level overland (120 m AGL over 200 m coast = 320 m MSL) at 52 km vs high-alt clear sky (5,000 m) at 52 km
    const lowOverland = makeTargetObj({ x: 48_000, y: 0, z: 320, vx: 290 });
    const highClear = makeTargetObj({ x: 48_000, y: 0, z: 5_000, vx: 290 });

    const obsLand = evaluateShipRadar(kiev, lowOverland, coastEnv, coastGround)!;
    const obsHigh = evaluateShipRadar(kiev, highClear, coastEnv, coastGround)!;

    expect(obsLand.clutterKind).toBe('ground');
    expect(obsLand.clutterLossDb).toBeGreaterThan(12);
    expect(obsHigh.clutterKind).toBe('none');
    expect(obsHigh.detected).toBe(true);
    expect(obsHigh.snr).toBeGreaterThan(obsLand.snr * 15);

    // Active Sky Shadow ECM (-15 dB X-band -> -8.25 dB S-band barrage) significantly degrades ship radar SNR
    const lowSeaClear = makeTargetObj({ x: 55_000, y: 0, z: 90, vx: 290, ecmDb: 0 });
    const lowSeaEcm = makeTargetObj({ x: 55_000, y: 0, z: 90, vx: 290, ecmDb: 15 });
    const obsNoEcm = evaluateShipRadar(kiev, lowSeaClear, FLAT_ENV, () => 0)!;
    const obsEcm = evaluateShipRadar(kiev, lowSeaEcm, FLAT_ENV, () => 0)!;
    expect(obsNoEcm.clutterKind).toBe('sea');
    expect(obsEcm.ecmLossDb).toBeGreaterThan(7);
    expect(obsEcm.snr).toBeLessThan(obsNoEcm.snr * 0.2);

    // MTI Doppler notch: beaming perpendicular (vy = 290, vx = 0) low over sea inside clutter hides from Top Sail
    const beaming = makeTargetObj({ x: 65_000, y: 0, z: 90, vx: 0, vy: 290, headingRad: 0 });
    const obsNotch = evaluateShipRadar(kiev, beaming, FLAT_ENV, () => 0)!;
    expect(obsNotch.detected).toBe(false);
    expect(obsNotch.blockedBy).toBe('notch');
  });

  it('alerts carrier Yak-38M CAP when high-altitude TSR-2 enters shipborne radar coverage, while low TFR standoff stays undetected', () => {
    const kievX = 200_000;
    const kiev = makeShip('ship-kiev', 'kiev-1', kievX, 0);

    // Scenario A: High-altitude TSR-2 at 24,000 ft (7,300 m), 58 NM (107 km) west of Kiev, heading straight east
    const highOpts = { x: kievX - 107_000, y: 0, altitudeMslM: 7_300, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 };
    const thrHigh = trimThrottle(tsr2, world, highOpts);
    const simHigh = startAirborne(tsr2, world, { ...highOpts, throttle: thrHigh });
    const loadout = resolveLoadout(tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!, tsr2.stations!, weapons);

    const engHigh = new Engagement({
      env: FLAT_ENV,
      player: simHigh.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 2.0,
      stores: loadout,
      groundAt: () => 0,
      playerDamage: tsr2.damage,
      playerEngineCount: 2,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 17,
    });
    engHigh.samDefense.enabled = false;
    engHigh.strike.addGround([kiev]);

    // Spawn Yak-38M Forger on carrier CAP orbit around Kiev
    const forgerHigh = engHigh.addTarget(
      {
        id: 'yak-38', name: 'FORGER 1 (Yak-38M)', airframe: yak, signatures: yak.signatures!,
        power: { power: 0.9, reheat: 0 }, cruiseMs: 210, speedKias: 330, damage: yak.damage,
      },
      { px: kievX - 10_000, py: 5_000, headingRad: 0, legM: 20_000, turnRadiusM: 3000, z: 3500, right: true },
      5_000,
      'red',
    );
    const startX = forgerHigh.fighterAi!.pos.x;

    // Step 4 seconds (enough to confirm GCI track & alert CAP)
    const wsoCalls: string[] = [];
    for (let i = 0; i < Math.round(4 / SIM_DT); i++) {
      simHigh.step({ ...neutralInput(), throttle: thrHigh, gearDown: false, flapSetting: 0, assist: true });
      engHigh.syncPlayer(simHigh.state, 2.0);
      engHigh.step(SIM_DT);
      wsoCalls.push(...engHigh.wso.drainMessages());
    }

    expect(engHigh.navalRadar.playerStatus.detected).toBe(true);
    expect(engHigh.navalRadar.playerStatus.tracked).toBe(true);
    expect(forgerHigh.fighterAi!.gciAlerted).toBe(true);
    expect(forgerHigh.fighterAi!.mode).toBe('intercept');
    expect(wsoCalls.some((m) => m.includes('Top Sail') || m.includes('carrier CAP'))).toBe(true);

    // Step 15 more seconds: alerted Forger turns west and flies out from Kiev toward the incoming TSR-2!
    for (let i = 0; i < Math.round(15 / SIM_DT); i++) {
      simHigh.step({ ...neutralInput(), throttle: thrHigh, gearDown: false, flapSetting: 0, assist: true });
      engHigh.syncPlayer(simHigh.state, 2.0);
      engHigh.step(SIM_DT);
    }
    // (A real turn: rolling in and coming round 90 degrees takes about ten of those seconds.)
    expect(forgerHigh.fighterAi!.pos.x).toBeLessThan(startX - 1_200);

    // Scenario B: Same approach range (45 NM / 83 km — inside Sea Eagle launch range!) at 200 ft (61 m) TFR!
    const lowOpts = { x: kievX - 83_000, y: 0, altitudeMslM: 61, headingRad: Math.PI / 2, speedMs: 300, fuelKg: 7000 };
    const thrLow = trimThrottle(tsr2, world, lowOpts);
    const simLow = startAirborne(tsr2, world, { ...lowOpts, throttle: thrLow });

    const engLow = new Engagement({
      env: FLAT_ENV,
      player: simLow.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 2.0,
      stores: loadout,
      groundAt: () => 0,
      playerDamage: tsr2.damage,
      playerEngineCount: 2,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 17,
    });
    engLow.samDefense.enabled = false;
    engLow.strike.addGround([makeShip('ship-kiev', 'kiev-2', kievX, 0)]);
    const forgerLow = engLow.addTarget(
      {
        id: 'yak-38', name: 'FORGER 1 (Yak-38M)', airframe: yak, signatures: yak.signatures!,
        power: { power: 0.9, reheat: 0 }, cruiseMs: 210, speedKias: 330, damage: yak.damage,
      },
      { px: kievX - 10_000, py: 5_000, headingRad: 0, legM: 20_000, turnRadiusM: 3000, z: 3500, right: true },
      5_000,
      'red',
    );

    for (let i = 0; i < Math.round(5 / SIM_DT); i++) {
      simLow.step({ ...neutralInput(), throttle: thrLow, gearDown: false, flapSetting: 0, assist: true });
      engLow.syncPlayer(simLow.state, 2.0);
      engLow.step(SIM_DT);
    }

    // Completely below radar horizon: shipborne radar blind, carrier CAP stays calmly on CAP!
    expect(engLow.navalRadar.playerStatus.detected).toBe(false);
    expect(engLow.navalRadar.playerStatus.tracked).toBe(false);
    expect(engLow.navalRadar.playerStatus.bestBlockedBy).toBe('horizon');
    expect(forgerLow.fighterAi!.gciAlerted).toBe(false);
    expect(forgerLow.fighterAi!.mode).toBe('cap');
  });

  it('coasts GCI track memory briefly when player masks below horizon, then drops lock and blinds GCI if radar ships are sunk', () => {
    const net = new NavalRadarNetwork();
    const kiev = makeShip('ship-kiev', 'kiev-1', 200_000, 0);
    const kashin = makeShip('ship-kashin', 'kashin-1', 180_000, 10_000);
    const ships = [kiev, kashin];

    // 1. Detected high at 50 NM (92 km) west of Kiev
    const playerHigh = makeTargetObj({ x: 108_000, y: 0, z: 6_000, vx: 280 });
    net.step(0.5, 1.0, ships, [{ id: 'me', name: 'TSR-2', isPlayer: true, obj: playerHigh, alive: true }], FLAT_ENV, () => 0, true);
    expect(net.playerStatus.detected).toBe(true);
    expect(net.playerStatus.tracked).toBe(true);
    const vec1 = net.vectorForFighter({ x: 190_000, y: 5000, z: 3500 }, kiev.pos, { maxLeashM: 68_500, fighterSpeedMs: 220 });
    expect(vec1).not.toBeNull();
    expect(vec1!.fresh).toBe(true);
    // Barrier intercept point is clamped inside 88% of Forger's 68.5 km leash!
    expect(Math.hypot(vec1!.interceptPos.x - kiev.pos.x, vec1!.interceptPos.y - kiev.pos.y)).toBeLessThanOrEqual(68_500 * 0.89);

    // 2. Player dives to 200 ft (61 m) below radar horizon -> track coasts on GCI memory!
    const playerMasked = makeTargetObj({ x: 108_000, y: 0, z: 61, vx: 280 });
    net.step(1.0, 2.0, ships, [{ id: 'me', name: 'TSR-2', isPlayer: true, obj: playerMasked, alive: true }], FLAT_ENV, () => 0, true);
    expect(net.playerStatus.detected).toBe(false);
    expect(net.playerStatus.tracked).toBe(true);
    expect(net.playerStatus.coasting).toBe(true);
    const vecCoast = net.vectorForFighter({ x: 190_000, y: 5000, z: 3500 }, kiev.pos, { maxLeashM: 68_500, fighterSpeedMs: 220 });
    expect(vecCoast).not.toBeNull();
    expect(vecCoast!.fresh).toBe(false);

    // 3. Stay hidden past NAVAL_GCI_TRACK_MEMORY_S (20 s) -> GCI drops track completely!
    net.step(NAVAL_GCI_TRACK_MEMORY_S + 1, 2.0 + NAVAL_GCI_TRACK_MEMORY_S + 1, ships, [
      { id: 'me', name: 'TSR-2', isPlayer: true, obj: playerMasked, alive: true },
    ], FLAT_ENV, () => 0, true);
    expect(net.playerStatus.tracked).toBe(false);
    expect(net.vectorForFighter({ x: 190_000, y: 5000, z: 3500 }, kiev.pos, { maxLeashM: 68_500, fighterSpeedMs: 220 })).toBeNull();

    // 4. Sinking ALL Soviet radar warships blinds the entire Naval GCI network even against high-alt targets!
    kiev.destroyed = true;
    kashin.destroyed = true;
    net.step(0.5, 30.0, ships, [{ id: 'me', name: 'TSR-2', isPlayer: true, obj: playerHigh, alive: true }], FLAT_ENV, () => 0, true);
    expect(net.playerStatus.activeRadarShips).toBe(0);
    expect(net.playerStatus.activeGciShips).toBe(0);
    expect(net.playerStatus.detected).toBe(false);
    expect(net.vectorForFighter({ x: 190_000, y: 5000, z: 3500 }, kiev.pos, { maxLeashM: 68_500, fighterSpeedMs: 220 })).toBeNull();
  });

  it('Sea Eagle salvos saturate Soviet Slava/Kiev Bass Tilt AK-630 CIWS without NavalGunSystem double-jeopardy (Moskva reality)', () => {
    // Test a 4-missile Sea Eagle ripple against a live Slava-class cruiser + Sovremenny escort
    // stepping BOTH Engagement (samDefense enabled!) AND NavalGunSystem exactly like main.ts does.
    let totalImpacts = 0;
    let totalIntercepted = 0;
    let totalFired = 0;
    let totalCiwsTracers = 0;
    let sovsDamaged = 0;
    const seeds = [11, 29, 47, 73];

    for (const seed of seeds) {
      const opts = { x: 0, y: 0, altitudeMslM: 150, headingRad: Math.PI / 2, speedMs: 280, fuelKg: 7000 };
      const thr = trimThrottle(tsr2, world, opts);
      const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
      const loadout = resolveLoadout(tsr2.loadouts!.find((l) => l.id === 'maritime-strike')!, tsr2.stations!, weapons);

      const eng = new Engagement({
        env: FLAT_ENV,
        player: sim.state,
        playerSignatures: tsr2.signatures ?? null,
        playerStoresRcsM2: 2.0,
        stores: loadout,
        groundAt: () => 0,
        playerDamage: tsr2.damage,
        playerEngineCount: 2,
        playerAircraftId: 'tsr2',
        hostileWeapons: weapons,
        hostilitiesOpen: true,
        seed,
      });
      eng.samDefense.enabled = true;
      eng.samDefense.holdFire = false;
      eng.strike.masterArm = true;
      eng.trigger = 'ground';
      eng.selectedAgMissile = 'sea-eagle';

      const slava = makeShip('ship-slava', 'slava-1', 20_000, 0);
      const sov = makeShip('ship-sovremenny', 'sov-1', 22_000, 450);
      eng.strike.addGround([slava, sov]);
      eng.strike.designatedUid = slava.uid;

      const guns = new NavalGunSystem();
      // Ripple 4 wing-mounted Sea Eagles (1.0 s spacing)
      let fired = 0;
      for (let step = 0; step < Math.round(95 / SIM_DT); step++) {
        if (fired < 4 && step % Math.round(1.0 / SIM_DT) === 5) {
          const res = eng.fireAgMissile();
          if (res.ok) fired++;
        }
        sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
        eng.syncPlayer(sim.state, 2.0);
        eng.step(SIM_DT);

        const incomingOrdnance = eng.missiles
          .filter((m) => !m.done && m.weapon.class === 'ashm')
          .map((m) => ({ id: `msl:${m.id}`, pos: m.st.pos, vel: m.st.vel, visualCiwsOnly: true }));
        const gunOut = guns.step(
          SIM_DT,
          eng.strike.ground,
          { pos: sim.state.pos, vel: sim.state.vel, nz: sim.state.data.nz, alive: true },
          incomingOrdnance,
          true,
        );
        // NavalGunSystem fires dramatic CIWS tracers at the incoming Sea Eagles, but never double-kills them!
        totalCiwsTracers += gunOut.newShots;
        expect(gunOut.interceptedOrdnanceIds).toHaveLength(0);

        if (fired === 4 && eng.missiles.length === 0) break;
      }

      const impacts = eng.events.filter((e) => e.kind === 'bombBurst').length;
      const intercepted = eng.events.filter((e) => e.kind === 'miss' && e.reason.includes('intercepted')).length;
      totalImpacts += impacts;
      totalIntercepted += intercepted;
      totalFired += fired;
      // Slava-class (Moskva) takes 2 Sea Eagle hits to sink; a 4-missile salvo reliably sinks Slava and spills over onto the escort!
      expect(slava.destroyed).toBe(true);
      if (sov.damage > 0) sovsDamaged++;
    }

    // Across 16 Sea Eagles fired in 4-missile salvos, >= 70% punch through Bass Tilt / AK-630 CIWS & PK-2 chaff
    expect(totalFired).toBe(16);
    expect(totalImpacts / totalFired).toBeGreaterThanOrEqual(0.70);
    expect(totalIntercepted / totalFired).toBeLessThanOrEqual(0.30);
    expect(sovsDamaged).toBeGreaterThanOrEqual(2);
    // And AK-630 CIWS still visibly fired tracers as the missiles closed in!
    expect(totalCiwsTracers).toBeGreaterThan(50);
  }, 15_000);
});
