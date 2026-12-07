import { describe, expect, it } from 'vitest';
import {
  CruiseAutopilot, DEG, Engagement, SIM_DT, WingmanDirector, attitudeFromEuler, flatWorld, neutralInput, startAirborne, trimThrottle,
  type BattleEnvironment, type CombatEvent,
} from '../src/sim';
import { flyWith, wingmanKit } from './wingmanKit';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';

const TEST_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('airbrake, sea impact plumes, moving fleet, autopilot, F-4J gunpod & AI wingman', () => {
  const tsr2 = aircraftById('tsr2');
  const f4j = aircraftById('f-4j');
  const world = flatWorld();
  const seaWorld = { ...world, groundHeight: () => 0 };

  it('speedbrake extends smoothly and produces real aerodynamic deceleration in flight', () => {
    const opts = { x: 0, y: 0, altitudeMslM: 2000, headingRad: 0, speedMs: 240, fuelKg: 8000 };
    const thr = trimThrottle(tsr2, world, opts);
    const clean = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const braked = startAirborne(tsr2, world, { ...opts, throttle: thr });
    for (let i = 0; i < 600; i++) {
      clean.step({ ...neutralInput(), throttle: thr, gearDown: false, speedBrake: false });
      braked.step({ ...neutralInput(), throttle: thr, gearDown: false, speedBrake: true });
    }
    expect(braked.state.speedBrakePos).toBeGreaterThan(0.99);
    expect(braked.state.data.cd).toBeGreaterThan(clean.state.data.cd + 0.05);
    expect(braked.state.data.tas).toBeLessThan(clean.state.data.tas - 15);
  });

  it('produces water plumes with zero dirt craters on sea impacts and advances live ships underway', () => {
    const sim = startAirborne(tsr2, seaWorld, { x: 0, y: 0, altitudeMslM: 1200, headingRad: 0, speedMs: 220, throttle: 0.7 });
    const eng = new Engagement({
      env: TEST_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures!,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
    });
    const kirovType = groundContent().types.find((t) => t.id === 'ship-kirov')!;
    eng.strike.addGround([{ uid: 'kirov-1', type: kirovType, pos: { x: 10_000, y: 5000, z: 0 }, headingRad: (270 * Math.PI) / 180, damage: 0, destroyed: false }]);
    const startX = eng.strike.ground[0]!.pos.x;

    // Step 10 seconds -> ship steams west (-x) at ~12 m/s (~120 m)
    for (let i = 0; i < 1000; i++) eng.step(SIM_DT);
    expect(eng.strike.ground[0]!.pos.x).toBeLessThan(startX - 100);

    // Bomb burst on open sea -> water: true and NO dirt crater left floating on the ocean!
    const bomb = weaponLibrary().get('mc-1000')!;
    eng.events.length = 0;
    eng.strike.burstWarhead({ x: 2000, y: 2000, z: 0 }, bomb.name, bomb.warhead!, false, {
      pos: sim.state.pos, vel: sim.state.vel, q: sim.state.q, omega: sim.state.omega, weightOnWheels: false,
    });
    const burst = eng.events.find((e): e is Extract<CombatEvent, { kind: 'bombBurst' }> => e.kind === 'bombBurst');
    expect(burst?.water).toBe(true);
    expect(eng.strike.craters.length).toBe(0);
  });

  it('cruise autopilot holds heading/altitude, wing leveler levels bank, and manual stick disengages cleanly', () => {
    const opts = { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 220, fuelKg: 8000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    // Bank the jet 25° right
    sim.state.q = attitudeFromEuler(0, sim.state.data.pitch, 25 * DEG);
    const ap = new CruiseAutopilot();

    // Wing leveler rolls bank back near 0°
    ap.toggleWingLeveler(sim.state);
    expect(ap.badge()).toBe('AP LVL');
    for (let i = 0; i < 500; i++) {
      const inp = ap.step(sim.state, { ...neutralInput(), throttle: thr, gearDown: false });
      sim.step(inp);
    }
    expect(Math.abs(sim.state.data.roll / DEG)).toBeLessThan(3);

    // Cruise autopilot steers toward a 25° waypoint heading and holds altitude
    const wpHdg = 25 * DEG;
    ap.toggleCruise(sim.state, wpHdg, 'WP1');
    expect(ap.badge()).toBe('AP NAV/ALT');
    for (let i = 0; i < 3000; i++) {
      const inp = ap.step(sim.state, { ...neutralInput(), throttle: thr, gearDown: false }, { waypointHeadingRad: wpHdg });
      sim.step(inp);
    }
    const hdgDeg = ((sim.state.data.heading / DEG) + 360) % 360;
    expect(Math.abs(hdgDeg - 25)).toBeLessThan(5);
    expect(Math.abs(sim.state.data.altitudeMsl - ap.holdAltitudeM)).toBeLessThan(120);

    // Manual stick override disengages autopilot
    ap.step(sim.state, { ...neutralInput(), roll: 0.6, throttle: thr, gearDown: false });
    expect(ap.mode).toBe('off');
  });

  it('equips F-4J with 1200-round 20mm Vulcan gunpod firing ballistic tracer shells, while TSR-2 remains gunless', () => {
    const f4Sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 2000, headingRad: 0, speedMs: 220, throttle: 0.7 });
    const f4Eng = new Engagement({
      env: TEST_ENV,
      player: f4Sim.state,
      playerSignatures: f4j.signatures!,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'f-4j',
    });
    expect(f4Eng.playerGunMaxRounds).toBe(1200);
    f4Eng.setGunTrigger(true);
    for (let i = 0; i < 50; i++) f4Eng.step(SIM_DT); // 0.5 s burst
    expect(f4Eng.playerGunFiring).toBe(true);
    expect(f4Eng.playerGunRounds).toBeLessThan(1200);
    expect(f4Eng.shells.length).toBeGreaterThan(5);

    const tsrSim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 2000, headingRad: 0, speedMs: 220, throttle: 0.7 });
    const tsrEng = new Engagement({
      env: TEST_ENV,
      player: tsrSim.state,
      playerSignatures: tsr2.signatures!,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
    });
    expect(tsrEng.playerGunMaxRounds).toBe(0);
    tsrEng.setGunTrigger(true);
    for (let i = 0; i < 20; i++) tsrEng.step(SIM_DT);
    expect(tsrEng.playerGunFiring).toBe(false);
    expect(tsrEng.shells.length).toBe(0);
  });

  it('spawns AI Wingman in formation, respects Weapons Hold ROE, and executes attack orders when Weapons Free', () => {
    const sim = startAirborne(f4j, world, { x: 0, y: 0, altitudeMslM: 2500, headingRad: 0, speedMs: 230, throttle: 0.75 });
    const eng = new Engagement({
      env: TEST_ENV,
      player: sim.state,
      playerSignatures: f4j.signatures!,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'f-4j',
    });
    const samType = groundContent().types.find((t) => t.kind === 'sam')!;
    eng.strike.addGround([{ uid: 'sam-1', type: samType, pos: { x: 0, y: 8000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    eng.strike.designatedUid = 'sam-1';

    const wm = new WingmanDirector(wingmanKit('f-4j'));
    wm.state.weapons.push({ weaponId: 'agm-65d', name: 'AGM-65D Maverick', weaponClass: 'agm-tv', count: 2 });
    wm.state.agmLeft = 2;
    expect(wm.state.callsign).toBe('DEVIL 2');
    wm.spawnInFormation(sim.state);
    expect(wm.state.active).toBe(true);

    // Peacetime Weapons Hold refuses attack order
    const holdMsg = wm.issueOrder('attack-target', eng, false);
    expect(holdMsg).toMatch(/Weapons Hold/i);

    // Weapons Free accepts attack order and rolls in on designated SAM
    const atkMsg = wm.issueOrder('attack-target', eng, true);
    expect(atkMsg).toContain(samType.name);
    expect(wm.state.targetId).toBe('sam-1');
    const calls: string[] = [];
    flyWith(wm, eng, sim.state, 30, () => 0, true, (cs) => { for (const c of cs) calls.push(c.text); });
    expect(eng.strike.ground[0]!.destroyed).toBe(true);
    expect(calls.some((t) => /destroyed|Weapons away/i.test(t))).toBe(true);
  });
});
