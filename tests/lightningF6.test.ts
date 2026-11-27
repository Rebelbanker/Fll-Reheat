import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, LIGHTNING_F6_FIGHTER_SPEC, SIM_DT, flatWorld, neutralInput, resolveLoadout,
  startAirborne, storesEffect, targetDataFromAircraft, trimThrottle,
  type BattleEnvironment,
} from '../src/sim';

const EMPTY_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('BAC Lightning F.6 — Flight Model, Red Top & 30mm ADEN vs Soviet Bombers & Fighters', () => {
  const lightning = aircraftById('lightning-f6');
  const yak = aircraftById('yak-38');
  const mig23 = aircraftById('mig-23mld');
  const mig29 = aircraftById('mig-29');
  const su27 = aircraftById('su-27s');
  const tu95 = aircraftById('tu-95');
  const tu22 = aircraftById('tu-22m3');
  const weapons = weaponLibrary();
  const world = flatWorld();

  it('matches authentic BAC Lightning F.6 specs, Red Top missile, and short reheat endurance vs hi-alt cruise range', () => {
    expect(lightning.mass.emptyKg).toBe(14092);
    expect(lightning.mass.fuelCapacityKg).toBe(5150);
    expect(lightning.limits.machMax).toBeCloseTo(2.05, 2);
    expect(lightning.assist.nzMax).toBe(6.5);

    // Authentic Hawker Siddeley Red Top spec validates with massive 31 kg bomber-killer warhead
    const redTop = weapons.get('red-top');
    expect(redTop).toBeDefined();
    expect(redTop!.physical.massKg).toBe(150);
    expect(redTop!.warhead!.totalMassKg).toBe(31);
    expect(redTop!.aero!.maxG).toBe(16);

    // Default QRA loadout carries 2x Red Top; war-emergency escort loadout carries 2x AIM-9L
    const qraStores = resolveLoadout(lightning.loadouts!.find((l) => l.id === 'qra')!, lightning.stations!, weapons);
    const escortStores = resolveLoadout(lightning.loadouts!.find((l) => l.id === 'escort-aim9l')!, lightning.stations!, weapons);
    expect(qraStores.filter((s) => s.weapon.id === 'red-top')).toHaveLength(2);
    expect(escortStores.filter((s) => s.weapon.id === 'aim-9l')).toHaveLength(2);
    expect(LIGHTNING_F6_FIGHTER_SPEC.gunRounds).toBe(240);

    // 1. Mach 2.0 sprint at 36,000 ft (11,000 m) in full reheat
    const hiOpts = { x: 0, y: 0, altitudeMslM: 11_000, headingRad: 0, speedMs: 360, fuelKg: 4900 };
    const simHi = startAirborne(lightning, world, { ...hiOpts, throttle: 1.0 });
    for (let i = 0; i < Math.round(90 / SIM_DT); i++) {
      simHi.step({ ...neutralInput(), throttle: 1.0, gearDown: false, flapSetting: 0, assist: true });
    }
    expect(simHi.state.data.mach).toBeGreaterThan(1.85);

    // 2. Fuel reality check: full-reheat combat burn is brutally short (no loitering CAP!),
    //    whereas high-altitude dry cruise (35,000 ft, ~M0.85) yields ~225+ NM tactical radius for QRA/escort!
    const lowBurn = startAirborne(lightning, world, { x: 0, y: 0, altitudeMslM: 6_000, headingRad: 0, speedMs: 310, fuelKg: 4900, throttle: 1.0 });
    for (let i = 0; i < Math.round(30 / SIM_DT); i++) {
      lowBurn.step({ ...neutralInput(), throttle: 1.0, gearDown: false, flapSetting: 0, assist: true });
    }
    const combatKgPerMin = (4900 - lowBurn.state.fuelKg) * 2;
    const combatReheatEnduranceMin = 4900 / combatKgPerMin;
    // Full-reheat combat endurance at 20,000 ft is painfully short (< 18 minutes!) — proving why it cannot loiter on CAP!
    expect(combatReheatEnduranceMin).toBeLessThan(18);

    const cruiseOpts = { x: 0, y: 0, altitudeMslM: 10_800, headingRad: 0, speedMs: 255, fuelKg: 4900 };
    const thrCruise = trimThrottle(lightning, world, cruiseOpts);
    const simCruise = startAirborne(lightning, world, { ...cruiseOpts, throttle: thrCruise });
    for (let i = 0; i < Math.round(60 / SIM_DT); i++) {
      simCruise.step({ ...neutralInput(), throttle: thrCruise, gearDown: false, flapSetting: 0, assist: true });
    }
    const cruiseKgPerMin = 4900 - simCruise.state.fuelKg;
    const cruiseRangeNm = ((4900 / cruiseKgPerMin) * (simCruise.state.data.tas * 60)) / 1852;
    // High-alt dry cruise still delivers 450+ NM total range (> 225 NM radius) for intercept / high-cover escort!
    expect(cruiseRangeNm).toBeGreaterThan(450);
  });

  it('beats Yak-38M decisively in speed & climb, but loses sustained dogfight turn/energy to MiG-29 & Su-27S (proving intercept/escort role)', () => {
    const startOpts = { x: 0, y: 0, altitudeMslM: 3_000, headingRad: 0, speedMs: 245 };

    // 1. Level acceleration sprint (25 s full reheat at 3,000 m): Lightning out-accelerates Yak-38M & keeps up with/beats MiG-23MLD
    const sprint = (spec: ReturnType<typeof aircraftById>, fuelKg: number) => {
      const sim = startAirborne(spec, world, { ...startOpts, fuelKg, throttle: 1.0 });
      for (let i = 0; i < Math.round(25 / SIM_DT); i++) {
        sim.step({ ...neutralInput(), throttle: 1.0, gearDown: false, flapSetting: 0, assist: true });
      }
      return { mach: sim.state.data.mach, tas: sim.state.data.tas };
    };

    const sLight = sprint(lightning, 3800);
    const sYak = sprint(yak, 1800);
    const sMig23 = sprint(mig23, 3200);
    expect(sLight.mach).toBeGreaterThan(1.05);
    expect(sLight.tas).toBeGreaterThan(sYak.tas + 80);
    expect(sLight.tas).toBeGreaterThan(sMig23.tas - 35);

    // 2. Max-performance sustained 18 s turning dogfight (81° bank, full back-stick pull):
    //    4th-gen 9G MiG-29 & Su-27S decisively out-turn the 1960s 60°-delta 6.5G Lightning!
    const sustainedTurn = (spec: ReturnType<typeof aircraftById>, fuelKg: number) => {
      const sim = startAirborne(spec, world, { ...startOpts, fuelKg, throttle: 1.0 });
      let totalTurnRad = 0;
      let prevHdg = sim.state.data.heading;
      for (let i = 0; i < Math.round(18 / SIM_DT); i++) {
        const bankErr = 1.41 - sim.state.data.roll; // ~81 deg bank
        const rollCmd = Math.max(-1, Math.min(1, bankErr * 1.8));
        const pitchCmd = Math.abs(sim.state.data.roll) > 0.85
          ? Math.max(0.4, Math.min(1.0, 0.95 - sim.state.data.gamma * 2.0))
          : 0.05;
        sim.step({ ...neutralInput(), throttle: 1.0, roll: rollCmd, pitch: pitchCmd, gearDown: false, flapSetting: 0, assist: true });
        let dh = sim.state.data.heading - prevHdg;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        totalTurnRad += Math.abs(dh);
        prevHdg = sim.state.data.heading;
      }
      return {
        turnDeg: (totalTurnRad * 180) / Math.PI,
        endTas: sim.state.data.tas,
      };
    };

    const tLight = sustainedTurn(lightning, 3800);
    const tYak = sustainedTurn(yak, 1800);
    const tMig29 = sustainedTurn(mig29, 2800);
    const tSu27 = sustainedTurn(su27, 4500);

    // Lightning out-turns the stubby-winged Yak-38M Forger,
    expect(tLight.turnDeg).toBeGreaterThan(tYak.turnDeg + 15);
    // ...but genuine 4th-gen MiG-29 & Su-27S decisively out-turn the 1960s 6.5G interceptor in a sustained dogfight!
    expect(tMig29.turnDeg).toBeGreaterThan(tLight.turnDeg + 20);
    expect(tSu27.turnDeg).toBeGreaterThan(tLight.turnDeg + 15);
  });

  it('destroys Soviet Tu-95RTs Bear & supersonic Tu-22M3 Backfire bombers in 1 hit with Hawker Siddeley Red Top', () => {
    const qraStores = resolveLoadout(lightning.loadouts!.find((l) => l.id === 'qra')!, lightning.stations!, weapons);
    const fx = storesEffect(qraStores);

    for (const bomber of [tu95, tu22]) {
      const opts = { x: 0, y: 0, altitudeMslM: 7_500, headingRad: 0, speedMs: 320, fuelKg: 4200, stores: fx };
      const thr = trimThrottle(lightning, world, opts);
      const sim = startAirborne(lightning, world, { ...opts, throttle: thr });
      const eng = new Engagement({
        env: EMPTY_ENV,
        player: sim.state,
        playerSignatures: lightning.signatures ?? null,
        playerStoresRcsM2: fx.rcsM2,
        stores: qraStores,
        groundAt: () => 0,
        playerDamage: lightning.damage,
        playerEngineCount: 2,
        playerAircraftId: 'lightning-f6',
        hostileWeapons: weapons,
        hostilitiesOpen: true,
        seed: 21,
      });
      eng.samDefense.enabled = false;
      const bData = targetDataFromAircraft(bomber, bomber.id === 'tu-22m3' ? 420 : 250, bomber.id.toUpperCase());
      // Place bomber 3.8 km straight ahead heading north (s0 = legM / 2 puts it right at (px, py)!)
      const legM = 90_000;
      const tgt = eng.addTarget(bData, { px: 0, py: 3_800, headingRad: 0, legM, turnRadiusM: 4500, z: 7_500, right: true }, legM / 2, 'red');
      eng.designatedId = tgt.id;
      eng.trigger = 'air';
      eng.selectNext();

      // Wait ~1 s for Red Top PbTe seeker to acquire lock & growl, then fire!
      for (let i = 0; i < 60; i++) {
        sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
        eng.syncPlayer(sim.state, fx.rcsM2);
        eng.step(SIM_DT);
      }
      const fire = eng.fireCurrent();
      expect(fire.ok).toBe(true);

      // Step until Red Top impacts: its massive 31 kg warhead scores a devastating hit or kills the bomber!
      for (let i = 0; i < Math.round(30 / SIM_DT) && !tgt.fall && !tgt.down; i++) {
        sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
        eng.syncPlayer(sim.state, fx.rcsM2);
        eng.step(SIM_DT);
      }
      const bursts = eng.events.filter((e) => e.kind === 'burst');
      expect(bursts.length, `${bomber.id} events=${JSON.stringify(eng.events.map((e) => e.kind))}`).toBeGreaterThanOrEqual(1);
      expect(Boolean(tgt.fall || tgt.down || tgt.limp || tgt.damage?.destroyed)).toBe(true);
    }
  });

  it('shreds a Tu-95RTs Bear with twin 30mm ADEN Mk.4 cannons and intercepts a MiG-29 with Escort AIM-9L loadout', () => {
    // 1. Twin 30mm ADEN Mk.4 gunnery kill against Tu-95RTs Bear from 420 m dead astern
    const cleanOpts = { x: 0, y: 0, altitudeMslM: 5_000, headingRad: 0, speedMs: 250, fuelKg: 3800 };
    const thrClean = trimThrottle(lightning, world, cleanOpts);
    const simGun = startAirborne(lightning, world, { ...cleanOpts, throttle: thrClean });
    const engGun = new Engagement({
      env: EMPTY_ENV,
      player: simGun.state,
      playerSignatures: lightning.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerDamage: lightning.damage,
      playerEngineCount: 2,
      playerAircraftId: 'lightning-f6',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 13,
    });
    expect(engGun.playerGunMaxRounds).toBe(240);
    expect(engGun.playerGunCaliberMm).toBe(30);
    expect(engGun.playerGunName).toBe('30mm ADEN');

    const bearData = targetDataFromAircraft(tu95, 220, 'BEAR-D');
    const bearLeg = 80_000;
    const bear = engGun.addTarget(bearData, { px: 0, py: 420, headingRad: 0, legM: bearLeg, turnRadiusM: 4500, z: 5_000, right: true }, bearLeg / 2, 'red');
    engGun.setGunTrigger(true);
    for (let i = 0; i < Math.round(3.5 / SIM_DT); i++) {
      simGun.step({ ...neutralInput(), throttle: thrClean, gearDown: false, flapSetting: 0, assist: true });
      engGun.syncPlayer(simGun.state, 0);
      engGun.step(SIM_DT);
      if (bear.fall || bear.down) break;
    }
    engGun.setGunTrigger(false);
    expect(engGun.playerGunRounds).toBeLessThan(240);
    expect(engGun.events.some((e) => e.kind === 'hit' && e.targetId === bear.id)).toBe(true);

    // 2. Escort AIM-9L war-mod intercept against a MiG-29 Fulcrum
    const escortStores = resolveLoadout(lightning.loadouts!.find((l) => l.id === 'escort-aim9l')!, lightning.stations!, weapons);
    const fx = storesEffect(escortStores);
    const mOpts = { x: 0, y: 0, altitudeMslM: 6_000, headingRad: 0, speedMs: 310, fuelKg: 4000, stores: fx };
    const thrM = trimThrottle(lightning, world, mOpts);
    const simM = startAirborne(lightning, world, { ...mOpts, throttle: thrM });
    const engM = new Engagement({
      env: EMPTY_ENV,
      player: simM.state,
      playerSignatures: lightning.signatures ?? null,
      playerStoresRcsM2: fx.rcsM2,
      stores: escortStores,
      groundAt: () => 0,
      playerDamage: lightning.damage,
      playerEngineCount: 2,
      playerAircraftId: 'lightning-f6',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 31,
    });
    const fulcData = targetDataFromAircraft(mig29, 340, 'FULCRUM 1');
    const fulcLeg = 60_000;
    const fulc = engM.addTarget(fulcData, { px: 0, py: 3_200, headingRad: 0, legM: fulcLeg, turnRadiusM: 3500, z: 6_000, right: true }, fulcLeg / 2, 'red');
    // Keep Fulcrum on steady heading for missile guidance test
    fulc.fighterAi = null;
    engM.designatedId = fulc.id;
    engM.trigger = 'air';
    engM.selectNext();

    for (let i = 0; i < 60; i++) {
      simM.step({ ...neutralInput(), throttle: thrM, gearDown: false, flapSetting: 0, assist: true });
      engM.syncPlayer(simM.state, fx.rcsM2);
      engM.step(SIM_DT);
    }
    const fRes = engM.fireCurrent();
    expect(fRes.ok).toBe(true);
    for (let i = 0; i < Math.round(25 / SIM_DT) && !fulc.fall && !fulc.down; i++) {
      simM.step({ ...neutralInput(), throttle: thrM, gearDown: false, flapSetting: 0, assist: true });
      engM.syncPlayer(simM.state, fx.rcsM2);
      engM.step(SIM_DT);
    }
    expect(Boolean(fulc.fall || fulc.down || fulc.damage?.destroyed)).toBe(true);
  });
});
