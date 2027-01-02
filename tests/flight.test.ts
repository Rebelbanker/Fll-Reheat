// Flight-model tests on the real TSR-2 file, the real airfield and the real terrain. The numbers asserted here
// are the "plausible window" for the TSR-2 (see content/aircraft/tsr2/aircraft.json for which figures are cited
// and which are estimated).
import { describe, expect, it } from 'vitest';
import {
  DEG, SIM_DT, Simulation, atmosphere, flatRunwayWorld, groundEffectFactors, loadoutEffect, makeTakeoffPilot, neutralInput, run,
  runwayCoords, runwayFrame, startOnRunway, transonicBuffet, windmillingDragAreaM2,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { arrivalS, blastDb, hear } from '../src/ui/worldSound';
import { FT, loadSpec, loadWorld, runway } from './helpers';

const spec = loadSpec();
const world = loadWorld();
const rw = runwayFrame(runway);
const weapons = weaponLibrary();

function takeoff(opts = {}, seconds = 75) {
  const sim = startOnRunway(spec, world, runway);
  const { controller, log } = makeTakeoffPilot(runway, opts);
  for (let i = 0; i < seconds / SIM_DT && !sim.state.crashed; i++) sim.step(controller(sim));
  return { sim, log };
}

function airborne(alt: number, mach: number, throttle: number, aircraft = spec, startY = -60000): Simulation {
  const a = atmosphere(alt);
  return new Simulation(aircraft, flatRunwayWorld(runway, 0), { pos: { x: 0, y: startY, z: alt }, heading: 0, speed: mach * a.soundSpeed, throttle, gearDown: false, flapSetting: 0 });
}

describe('determinism and numerical health', () => {
  it('gives identical results when run twice', () => {
    const a = takeoff({}, 30).sim.state;
    const b = takeoff({}, 30).sim.state;
    expect(a.pos).toEqual(b.pos);
    expect(a.vel).toEqual(b.vel);
    expect(a.q).toEqual(b.q);
    expect(a.fuelKg).toBe(b.fuelKg);
  });

  it('never produces NaN or runaway values under rough handling', () => {
    // A seeded pseudo-random pilot who slams the controls around at several speeds and heights.
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
    for (const [alt, mach] of [[300, 0.6], [3000, 0.9], [9000, 1.6], [1500, 0.3]] as Array<[number, number]>) {
      const sim = airborne(alt, mach, 1);
      let stick = neutralInput();
      for (let i = 0; i < 30 / SIM_DT; i++) {
        if (i % 50 === 0) stick = { ...neutralInput(), pitch: rnd(), roll: rnd(), yaw: rnd() * 0.5, throttle: 0.5 + 0.5 * rnd(), gearDown: false, assist: rnd() > -0.8 };
        sim.step(stick);
        const s = sim.state;
        const nums = [s.pos.x, s.pos.y, s.pos.z, s.vel.x, s.vel.y, s.vel.z, s.omega.x, s.omega.y, s.omega.z, s.q.w, s.q.x, s.q.y, s.q.z, s.fuelKg, s.data.alpha, s.data.nz];
        for (const n of nums) expect(Number.isFinite(n)).toBe(true);
        expect(Math.abs(s.data.nz)).toBeLessThan(15);
        if (s.crashed) break;
      }
    }
  });
});

describe('take-off from Keflavik', () => {
  const { sim, log } = takeoff();
  const d = sim.state.data;

  it('lifts off within the runway, inside a believable ground roll', () => {
    expect(sim.state.crashed).toBeNull();
    expect(log.liftoffDistanceM).not.toBeNull();
    expect(log.liftoffDistanceM!).toBeGreaterThan(400);
    expect(log.liftoffDistanceM!).toBeLessThan(900);
    expect(log.liftoffDistanceM!).toBeLessThan(rw.length - 1000);
  });

  it('climbs away and retracts its gear', () => {
    expect(d.altitudeAgl / FT).toBeGreaterThan(2500);
    expect(sim.state.gearPos).toBe(0);
    expect(sim.state.flapPos).toBeLessThan(0.01);
    expect(d.nz).toBeGreaterThan(0.5);
    expect(d.nz).toBeLessThan(1.6);
  });

  it('does not swing its nose from side to side with 24 Mavericks and a crosswind', () => {
    const heavy = loadoutEffect(spec, 'mer-tankbuster', weapons).effect;
    const windy = { ...flatRunwayWorld(runway, 0), wind: { x: 3, y: 0, z: 0 } };
    const jet = startOnRunway(spec, windy, runway, { stores: heavy });
    const { controller } = makeTakeoffPilot(runway);
    let late = 0;
    for (let i = 0; i < 60 / SIM_DT; i++) {
      jet.step(controller(jet));
      if (i > 45 / SIM_DT) late = Math.max(late, Math.abs(jet.state.data.beta / DEG));
    }
    expect(jet.state.crashed).toBeNull();
    expect(jet.state.data.weightOnWheels).toBe(false);
    expect(late).toBeLessThan(1);
  });

  it('stays near the centreline', () => {
    const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
    expect(Math.abs(c.across)).toBeLessThan(60);
  });
});

describe('performance in the air', () => {
  it('holds its altitude hands-off in level flight', () => {
    const sim = airborne(3000, 0.8, 0.85);
    const fuel = sim.state.fuelKg;
    run(sim, 30, () => ({ ...neutralInput(), throttle: 0.85, gearDown: false }));
    expect(Math.abs(sim.state.pos.z - 3000)).toBeLessThan(120);
    // The lift for one g at this speed takes a small nose-up angle, and the engines have burnt what they say they burn.
    expect(sim.state.data.alpha / DEG).toBeGreaterThan(0.75);
    expect(sim.state.data.alpha / DEG).toBeLessThan(1.25);
    expect(fuel - sim.state.fuelKg).toBeGreaterThan(20);
    expect((fuel - sim.state.fuelKg) / (30 * sim.state.data.fuelFlowKgS)).toBeCloseTo(1, 0);
  });

  it('rolls towards a shot-up wing', () => {
    const roll = (side: 'liftLeft' | 'liftRight'): number => {
      const sim = airborne(3000, 0.8, 0.85);
      sim.fx[side] = 0.6;
      run(sim, 1, () => ({ ...neutralInput(), throttle: 0.85, gearDown: false, assist: false }));
      return sim.state.data.roll / DEG;
    };
    expect(roll('liftLeft')).toBeLessThan(-5);
    expect(roll('liftRight')).toBeGreaterThan(5);
  });

  it('models ground effect, transonic buffet without TSR-2 Mach tuck, windmilling drag, and auto-rudder trim', () => {
    const geLow = groundEffectFactors(2.2, spec.geometry.spanM);
    const geHigh = groundEffectFactors(500, spec.geometry.spanM);
    expect(geLow.inducedScale).toBeLessThan(0.8);
    expect(geLow.liftScale).toBeGreaterThan(1.05);
    expect(geHigh).toEqual({ liftScale: 1, inducedScale: 1 });

    expect(spec.aero.cm0Mach).toBeUndefined();
    expect(transonicBuffet(0.99, 15000)).toBeGreaterThan(0.25);
    expect(transonicBuffet(0.75, 15000)).toBe(0);
    expect(windmillingDragAreaM2(spec, 0.8)).toBeGreaterThan(0.2);

    // Engine-out in flight: windmilling adds drag and asymmetric yaw, which assist auto-trims without pedals
    const sim = airborne(4000, 0.82, 0.8);
    sim.fx.thrust[1] = 0;
    run(sim, 6, () => ({ ...neutralInput(), throttle: 0.8, gearDown: false, assist: true }));
    expect(Math.abs(sim.state.data.beta / DEG)).toBeLessThan(1.5);
    expect(Math.abs(sim.state.betaInt)).toBeGreaterThan(0.002);
  });
});

describe('crashing', () => {
  it('reports a crash when flown into the ground fast', () => {
    const a = atmosphere(300);
    const sim = new Simulation(spec, world, { pos: { x: rw.x0 + rw.ux * 3000, y: rw.y0 + rw.uy * 3000, z: 250 }, heading: rw.heading, pitch: -15 * DEG, speed: 0.8 * a.soundSpeed, gearDown: false, throttle: 0.8, flapSetting: 0 });
    for (let i = 0; i < 20 / SIM_DT && !sim.state.crashed; i++) sim.step({ ...neutralInput(), throttle: 0.8, gearDown: false, assist: false });
    expect(sim.state.crashed).not.toBeNull();
    expect(typeof sim.state.crashed).toBe('string');
  });

  it('hears a bang late, never when the jet outruns it, and hardly at all from far away', () => {
    const at = { x: 0, y: 0, z: 0 };
    const ears = (y: number, vy: number) => ({ pos: { x: 0, y, z: 0 }, vel: { x: 0, y: vy, z: 0 }, right: { x: 1, y: 0, z: 0 } });
    expect(arrivalS(at, ears(1005, 0))).toBeCloseTo(3, 5);
    expect(arrivalS(at, ears(1000, 235))).toBeCloseTo(10, 5);
    expect(arrivalS(at, ears(1000, 400))).toBeNull();
    expect(arrivalS(at, ears(-1470, 400))).toBeCloseTo(2, 5);
    expect(hear(at, blastDb(200), ears(500, 0))!.gain).toBeGreaterThan(2 * hear(at, blastDb(200), ears(5000, 0))!.gain);
    expect(hear({ x: 500, y: 0, z: 0 }, blastDb(200), ears(0, 0))!.pan).toBeCloseTo(0.85, 5);
  });
});
