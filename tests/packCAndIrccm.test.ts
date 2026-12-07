import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { countermeasureLibrary, fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  AirborneRadar,
  Battlespace,
  Engagement,
  GroundWarSystem,
  Rng,
  RwrSystem,
  SAM_CATALOG,
  SamDefenseDirector,
  SIM_DT,
  Strike,
  WsoDirector,
  attitudeFromEuler,
  blankObject,
  canDeployTuchaSmoke,
  effectiveIrDecoyRejection,
  ejectDecoy,
  flatWorld,
  isTargetObscuredBySmoke,
  loadoutEffect,
  newSeeker,
  observeHeat,
  startAirborne,
  stepSeeker,
  targetDataFromAircraft,
  trimThrottle,
  type BattleEnvironment,
  type GroundTarget,
} from '../src/sim';
import { updateAgMissileTarget } from '../src/sim/combat/combatGuidance';
import { flightSpecOf, newMissileFlight } from '../src/sim/combat/missileFlight';

const CLEAR_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

function makeGround(id: string, uid: string, x: number, y: number, z = 10): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id);
  if (!type) throw new Error(`Missing ground type ${id}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

describe('Throttle-Aware IRCCM & Pack C (Ground Friction, Tucha Smoke & Slow SAM Shoot-and-Scoot)', () => {
  const weapons = weaponLibrary();
  const cmLib = countermeasureLibrary();
  const aim9l = weapons.get('aim-9l')!;
  const r73 = weapons.get('r-73')!;
  const r60m = weapons.get('r-60m')!;
  const redTop = weapons.get('red-top')!;
  const tsr2Spec = aircraftById('tsr2');
  const mig29Spec = aircraftById('mig-29');
  const yak38Spec = aircraftById('yak-38');

  it('1. Throttle-aware IRCCM scales AIM-9L/R-73 flare rejection strongly with afterburner vs idle chop while preserving dry cruise & legacy seekers', () => {
    const aim9Spec = aim9l.seeker!;
    const r73Spec = r73.seeker!;

    expect(effectiveIrDecoyRejection(aim9Spec, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 1, irTargetPower: 1 })).toBeCloseTo(3.3, 4);
    expect(effectiveIrDecoyRejection(aim9Spec, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 0, irTargetPower: 0.85 })).toBeCloseTo(aim9Spec.ir!.decoyRejection, 6);
    expect(effectiveIrDecoyRejection(aim9Spec, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 0, irTargetPower: 0.0 })).toBeCloseTo(aim9Spec.ir!.decoyRejection * 0.55, 6);

    expect(effectiveIrDecoyRejection(r73Spec, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 1, irTargetPower: 1 })).toBeGreaterThan(1.9);
    expect(effectiveIrDecoyRejection(r60m.seeker!, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 1, irTargetPower: 1 })).toBeLessThan(1.1);
    expect(effectiveIrDecoyRejection(redTop.seeker!, { id: 't', decoy: false, dir: { x: 0, y: 1, z: 0 }, rangeM: 1500, snr: 10, blocked: null, irTargetReheat: 1, irTargetPower: 1 })).toBeLessThan(1.2);

    // Live Battlespace test: MiG-29 vs AIM-9L with same flare salvo is seduced when throttle is chopped to idle, resists when burner is lit
    const runFlarePass = (reheat: number, power: number): boolean => {
      const b = new Battlespace(CLEAR_ENV, 77);
      const tgt = b.add({
        ...blankObject('bandit', mig29Spec.signatures!, { x: 0, y: 2400, z: 3000 }),
        vel: { x: 240, y: 0, z: 0 },
        q: attitudeFromEuler(Math.PI / 2, 0, 0),
        engine: { power, reheat },
        mach: 0.85,
        name: 'MiG-29',
        team: 'red',
        kind: 'target',
      });
      const shooter = b.add({
        ...blankObject('seeker-host', null, { x: 0, y: 0, z: 3000 }),
        vel: { x: 0, y: 400, z: 0 },
        q: attitudeFromEuler(0, 0, 0),
        name: 'AIM-9L',
        team: 'blue',
        kind: 'missile',
      });
      const u = b.addSensor({ id: 'ir', kind: 'heat', spec: aim9Spec, hostId: shooter.id, targetId: tgt.id, everyTicks: 1, caged: false, recage: false });
      u.state.mode = 'tracking';
      u.state.trackedId = tgt.id;
      u.state.pointing = { x: 0, y: 1, z: 0 };
      u.state.aim = { x: 0, y: 1, z: 0 };
      const flareDispenser = fitFor(mig29Spec.countermeasures, 'MiG-29')!.dispensers.find((d) => d.kind === 'flare')!;
      let decoyed = false;
      for (let i = 0; i < 60; i++) {
        if (i === 8) {
          b.addDecoy(ejectDecoy(`fl-${i}`, 'bandit', flareDispenser, { ...tgt.pos }, { ...tgt.vel }, (v) => v));
        }
        tgt.pos.x += tgt.vel.x * 0.02;
        shooter.pos.y += shooter.vel.y * 0.02;
        b.step(0.02);
        if ((u.state.mode as string) === 'decoyed') { decoyed = true; break; }
      }
      return decoyed;
    };

    const burnerDecoyed = runFlarePass(1.0, 1.0);
    const idleDecoyed = runFlarePass(0.0, 0.05);
    expect(idleDecoyed).toBe(true);
    expect(burnerDecoyed).toBe(false);
  });

  it('2. AI fighters with flares chop reheat on IR defensive breaks while flareless Yak-38M stays full power, and WSO yells "cut reheat" in burner', () => {
    const world = flatWorld();
    const opts = { x: 0, y: -150_000, altitudeMslM: 3000, headingRad: 0, speedMs: 250, fuelKg: 7000 };
    const thr = trimThrottle(tsr2Spec, world, opts);
    const sim = startAirborne(tsr2Spec, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: tsr2Spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 44,
    });

    const mig = eng.addTarget(
      { ...targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1'), countermeasures: fitFor(mig29Spec.countermeasures, 'MiG-29') },
      { px: 0, py: 0, headingRad: 0, legM: 40_000, turnRadiusM: 4000, z: 4000, right: true },
      0,
      'red',
    );
    const yak = eng.addTarget(
      { ...targetDataFromAircraft(yak38Spec, 360, 'FORGER 1'), countermeasures: fitFor(yak38Spec.countermeasures, 'Yak-38') },
      { px: 2000, py: 0, headingRad: 0, legM: 40_000, turnRadiusM: 4000, z: 4000, right: true },
      0,
      'red',
    );

    // Very quick pilots: this test is about what they do with the throttle, not how long they take to notice.
    eng.enemySkill = 3;

    // Inject closing AIM-9L missiles ahead of MiG-29 (flares aboard) and Yak-38M (zero flares aboard)
    const addIrThreat = (targetId: string, tx: number, ty: number, tz: number) => {
      const mId = `blue-ir-${targetId}`;
      const fs = flightSpecOf(aim9l);
      const pos = { x: tx, y: ty + 5000, z: tz };
      const st = newMissileFlight(fs, pos, { x: 0, y: -650, z: 0 });
      eng.b.add({ ...blankObject(mId, null, pos), vel: { ...st.vel }, q: attitudeFromEuler(Math.PI, 0, 0), name: 'AIM-9L', team: 'blue', kind: 'missile' });
      const seeker = eng.b.addSensor({ id: `${mId}-s`, kind: 'heat', spec: aim9l.seeker!, hostId: mId, targetId, everyTicks: 2, caged: false, recage: false });
      eng.missiles.push({
        id: mId, weapon: aim9l, stationId: 'pylon-lo', team: 'blue', fs, st, seeker,
        guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
        prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null,
      });
    };
    addIrThreat(mig.id, mig.entity.pos.x, mig.entity.pos.y, mig.entity.pos.z);
    addIrThreat(yak.id, yak.entity.pos.x, yak.entity.pos.y, yak.entity.pos.z);

    // A pilot has to see the missile and react: not in the first frame, but within a couple of seconds.
    for (let i = 0; i < 150; i++) eng.step(SIM_DT);
    expect(mig.fighterAi?.mode).toBe('defensive');
    expect(yak.fighterAi?.mode).toBe('defensive');
    // The engines are real ones now: they take a couple of seconds to spool down or up.
    for (let i = 0; i < 240; i++) eng.step(SIM_DT);
    expect(mig.fighterAi?.mode).toBe('defensive');
    expect(mig.entity.engine.reheat).toBe(0);
    expect(mig.entity.engine.power).toBeLessThan(0.5);
    expect(yak.fighterAi?.mode).toBe('defensive');
    expect(yak.entity.engine.power).toBeGreaterThan(0.85);

    // WsoDirector calls "cut reheat" when player has afterburner lit against an incoming IR missile
    const wso = new WsoDirector('tsr2');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    wso.step(
      0.1,
      { pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 260, z: 0 }, q: attitudeFromEuler(0, 0, 0), reheat: 1.0 },
      {
        stores: [], ground: [], designatedUid: null, selectedAgWeapon: null, lgbInFlight: false, radar, rwr, env: CLEAR_ENV,
        incomingSams: [{ id: 'r73-1', name: 'R-73', pos: { x: 0, y: -2500, z: 3000 }, kind: 'aam-ir' }],
      },
    );
    const callouts = wso.drainCallouts();
    expect(callouts.some((c) => c.text.includes('cut reheat'))).toBe(true);
  });

  it('3. Land strikes unevenly halt convoy vehicles, pop 81mm Tucha smoke on ~65% of Soviet armor, and degrade TIALD & AGM-65D sensors', () => {
    const t80 = makeGround('t-80bv', 't80-1', 0, 0, 10);
    t80.mobile = true;
    t80.frontId = 'south';
    const bmp = makeGround('bmp-2', 'bmp-1', 60, 0, 10);
    bmp.mobile = true;
    bmp.frontId = 'south';
    const truck = makeGround('truck', 'trk-1', 90, 0, 10);
    truck.mobile = true;
    truck.frontId = 'south';
    const fuel = makeGround('fuel-tank', 'fuel-1', 120, 0, 10);
    expect(canDeployTuchaSmoke(t80)).toBe(true);
    expect(canDeployTuchaSmoke(bmp)).toBe(true);
    expect(canDeployTuchaSmoke(truck)).toBe(false);
    expect(canDeployTuchaSmoke(fuel)).toBe(false);

    const mc1000 = weapons.get('mc-1000')!;
    const strike = new Strike({
      stores: () => [],
      removeStore: () => {},
      emit: () => {},
      groundAt: () => 10,
      windAt: () => ({ x: 0, y: 0, z: 0 }),
      rng: new Rng(2026),
    });
    // Create 12 nearby armored units + 4 mobile trucks to sample probabilistic halt & smoke rates cleanly
    const armorUnits = Array.from({ length: 12 }, (_, idx) => {
      const g = makeGround('t-80bv', `armor-${idx}`, idx * 15, 0, 10);
      g.mobile = true;
      g.frontId = 'south';
      return g;
    });
    const trucks = Array.from({ length: 4 }, (_, idx) => {
      const g = makeGround('truck', `trk-${idx}`, idx * 20, 80, 10);
      g.mobile = true;
      g.frontId = 'south';
      return g;
    });
    strike.addGround([...armorUnits, ...trucks]);
    strike.burstWarhead({ x: 80, y: 20, z: 10 }, mc1000.name, mc1000.warhead!, false, {
      pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false,
    });

    const haltedCount = [...armorUnits, ...trucks].filter((u) => !u.destroyed && (u.haltedRemainingS ?? 0) > 0).length;
    const armorSmoked = armorUnits.filter((u) => !u.destroyed && (u.smokeRemainingS ?? 0) > 0).length;
    const trucksSmoked = trucks.filter((u) => (u.smokeRemainingS ?? 0) > 0).length;
    expect(haltedCount).toBeGreaterThan(0);
    expect(armorSmoked).toBeGreaterThan(0);
    expect(trucksSmoked).toBe(0);

    // Halted unit stays pinned by GroundWarSystem until haltedRemainingS counts down via Strike.step
    const testArmor = armorUnits.find((u) => !u.destroyed && (u.haltedRemainingS ?? 0) > 0)!;
    const pinnedX = testArmor.pos.x;
    const gw = new GroundWarSystem({
      zones: [],
      routes: {
        north: [{ x: 0, y: 0, name: 'N1' }, { x: 20_000, y: 0, name: 'N2' }],
        south: [{ x: -500, y: 0, name: 'S1' }, { x: 20_000, y: 0, name: 'S2' }],
      },
      hostilitiesOpen: true,
    });
    gw.step(2.0, [testArmor], { x: 0, y: 0, z: 500 }, () => 10);
    expect(testArmor.pos.x).toBe(pinnedX);
    for (let i = 0; i < 40; i++) strike.step(1.0, { pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false });
    expect(testArmor.haltedRemainingS).toBe(0);
    gw.step(2.0, [testArmor], { x: 0, y: 0, z: 500 }, () => 10);
    expect(testArmor.pos.x).toBeGreaterThan(pinnedX);

    // Verify smoke blocks TIALD laser, denies AGM-65D lock > 4.5 km, and puts in-flight AGM-65D into memory mode
    const smokedTgt = armorUnits.find((u) => !u.destroyed)!;
    smokedTgt.smokeRemainingS = 25;
    expect(isTargetObscuredBySmoke(smokedTgt, strike.ground)).toBe(true);

    const tialdLoadout = loadoutEffect(tsr2Spec, 'strike-lgb', weapons).effect.stores;
    const casLoadout = loadoutEffect(tsr2Spec, 'cas-maverick', weapons).effect.stores;
    const mavSpec = weapons.get('agm-65d')!;
    const wso = new WsoDirector('tsr2');
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();

    const tialdStatus = wso.step(
      0.1,
      { pos: { x: smokedTgt.pos.x, y: smokedTgt.pos.y - 6_000, z: 2_500 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0) },
      { stores: tialdLoadout, ground: strike.ground, designatedUid: smokedTgt.uid, selectedAgWeapon: mc1000, lgbInFlight: true, radar, rwr, env: CLEAR_ENV },
    );
    expect(tialdStatus.laserOn).toBe(false);
    expect(tialdStatus.laserReason).toBe('SMOKE OBSCURED');

    const mavStatusFar = wso.step(
      0.1,
      { pos: { x: smokedTgt.pos.x, y: smokedTgt.pos.y - 8_000, z: 2_000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0) },
      { stores: casLoadout, ground: strike.ground, designatedUid: smokedTgt.uid, selectedAgWeapon: mavSpec, lgbInFlight: false, radar, rwr, env: CLEAR_ENV },
    );
    expect(mavStatusFar.weaponLock.locked).toBe(false);
    expect(mavStatusFar.weaponLock.cueText).toBe('MAV: SMOKE OBSCURED');

    // In-flight AGM-65D (> 1.5 km) switches to memory & keeps frozen last clear coords instead of tracking through smoke
    const clearPos = { x: smokedTgt.pos.x - 40, y: smokedTgt.pos.y, z: 12 };
    const msl = {
      id: 'agm-smoke',
      weapon: mavSpec,
      stationId: 'pylon-lo',
      fs: flightSpecOf(mavSpec),
      st: newMissileFlight(flightSpecOf(mavSpec), { x: smokedTgt.pos.x, y: smokedTgt.pos.y - 3_500, z: 1200 }, { x: 0, y: 300, z: -30 }),
      seeker: {
        id: 'agm-s', kind: 'radar' as const, spec: mavSpec.seeker!, hostId: 'agm-smoke', targetId: '', everyTicks: 999, caged: false, recage: false,
        state: { ...newSeeker({ x: 0, y: 1, z: -0.1 }, ''), mode: 'tracking' as const }, last: null, sunInView: false,
      },
      guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      prevPos: { x: smokedTgt.pos.x, y: smokedTgt.pos.y - 3_500, z: 1200 },
      done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null,
      groundTargetUid: smokedTgt.uid, groundTargetPos: clearPos,
    };
    updateAgMissileTarget(msl, strike.ground);
    expect(msl.seeker.state.mode).toBe('memory');
    expect(msl.seeker.state.reason).toBe('smoke obscured');
    expect(msl.groundTargetPos).toEqual(clearPos);
  });

  it('4. Mobile SAM TELARs perform slow shoot-and-scoot: delay pack-up, vanish from RWR/WEZ while rolling, and resume firing at new site', () => {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    sam.enableDefects = false;
    const sa11 = makeGround('sa-11-telar', 'sa11-scoot', 0, 0, 10);
    const startX = sa11.pos.x;
    const startY = sa11.pos.y;
    const strike = new Strike({
      stores: () => [],
      removeStore: () => {},
      emit: () => {},
      groundAt: () => 10,
      windAt: () => ({ x: 0, y: 0, z: 0 }),
      rng: new Rng(1986),
    });
    strike.addGround([sa11]);

    // Trigger post-near-miss shoot-and-scoot on a nearby explosion
    const mc1000 = weapons.get('mc-1000')!;
    strike.burstWarhead({ x: 250, y: 0, z: 10 }, mc1000.name, mc1000.warhead!, false, {
      pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false,
    });
    expect(sa11.scoot).toBeDefined();
    expect(sa11.scoot!.active).toBe(false);
    expect(sa11.scoot!.delayS).toBeGreaterThanOrEqual(16);

    // During early pack-up (> 4 s delay remaining), SA-11 stays stationary
    strike.step(2.0, { pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false });
    expect(sa11.pos.x).toBe(startX);

    // Advance until scoot becomes active: FCR turns off (RWR disabled & excluded from threat zones) and moves slowly at ~6.5 m/s
    for (let i = 0; i < 32; i++) {
      strike.step(1.0, { pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false });
      if (sa11.scoot!.active) break;
    }
    expect(sa11.scoot!.active).toBe(true);
    expect(sam.rwrState([sa11], 30, 'me').disabled.has(sa11.uid)).toBe(true);
    expect(sam.liveThreatZones([sa11], 30)).toHaveLength(0);

    // Advance until scoot finishes -> relocated 260-440 m away and radar is back online!
    for (let i = 0; i < 80; i++) {
      strike.step(1.0, { pos: { x: 0, y: -5000, z: 1000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false });
      if (sa11.scoot!.done) break;
    }
    expect(sa11.scoot!.done).toBe(true);
    expect(sa11.scoot!.active).toBe(false);
    const movedM = Math.hypot(sa11.pos.x - startX, sa11.pos.y - startY);
    expect(movedM).toBeGreaterThanOrEqual(240);
    expect(movedM).toBeLessThanOrEqual(450);
    expect(sam.rwrState([sa11], 120, 'me').disabled.has(sa11.uid)).toBe(false);
    expect(sam.liveThreatZones([sa11], 120)).toHaveLength(1);
    expect(SAM_CATALOG['sa-11-telar']).toBeDefined();
  });
});
