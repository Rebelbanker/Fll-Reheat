// Flight-model tests on the real TSR-2 file, the real airfield and the real terrain. The numbers asserted here
// are the "plausible window" for the TSR-2 (see content/aircraft/tsr2/aircraft.json for which figures are cited
// and which are estimated).
import { describe, expect, it } from 'vitest';
import {
  DEG, SIM_DT, Simulation, atmosphere, flatRunwayWorld, makeTakeoffPilot, neutralInput, run, runwayCoords, runwayFrame, startOnRunway,
  type ControlInput,
} from '../src/sim';
import { FT, KT, loadSpec, loadWorld, runway, withoutBreakup } from './helpers';

const spec = loadSpec();
const world = loadWorld();
const rw = runwayFrame(runway);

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

describe('parked on the runway', () => {
  it('sits still on its wheels with the brake on, nose slightly up, loads adding up to its weight', () => {
    const sim = startOnRunway(spec, world, runway);
    const park: ControlInput = { ...neutralInput(), parkingBrake: true, gearDown: true, flapSetting: 1 };
    for (let i = 0; i < 60 / SIM_DT; i++) sim.step(park);
    const s = sim.state;
    expect(Math.hypot(s.vel.x, s.vel.y, s.vel.z)).toBeLessThan(0.05);
    expect(s.data.weightOnWheels).toBe(true);
    expect(s.crashed).toBeNull();
    expect(s.data.pitch / DEG).toBeGreaterThan(0.5);
    expect(s.data.pitch / DEG).toBeLessThan(4);
    const total = s.gear.reduce((a, g) => a + g.load, 0);
    expect(total / (s.data.massKg * 9.80665)).toBeGreaterThan(0.97);
    expect(total / (s.data.massKg * 9.80665)).toBeLessThan(1.03);
    const nose = s.gear[0]!.load;
    expect(nose / total).toBeGreaterThan(0.05);
    expect(nose / total).toBeLessThan(0.25);
  });

  it('starts on the runway in Iceland at the right height', () => {
    const sim = startOnRunway(spec, world, runway);
    const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
    expect(Math.abs(c.across)).toBeLessThan(1);
    expect(c.along).toBeGreaterThan(50);
    expect(sim.state.data.altitudeAgl).toBeGreaterThan(2.5);
    expect(sim.state.data.altitudeAgl).toBeLessThan(4);
    expect(sim.state.data.altitudeMsl).toBeGreaterThan(30);
    expect(sim.state.data.altitudeMsl).toBeLessThan(60);
  });
});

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

  it('leaves the ground at a believable speed (130-175 kt)', () => {
    expect(log.liftoffSpeedMs! / KT).toBeGreaterThan(130);
    expect(log.liftoffSpeedMs! / KT).toBeLessThan(175);
  });

  it('rotates before it lifts off', () => {
    expect(log.rotateTime!).toBeLessThan(log.liftoffTime!);
    expect(log.liftoffTime! - log.rotateTime!).toBeLessThan(5);
  });

  it('climbs away and retracts its gear', () => {
    expect(d.altitudeAgl / FT).toBeGreaterThan(2500);
    expect(sim.state.gearPos).toBe(0);
    expect(sim.state.flapPos).toBeLessThan(0.01);
    expect(d.nz).toBeGreaterThan(0.5);
    expect(d.nz).toBeLessThan(1.6);
  });

  it('stays near the centreline', () => {
    const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
    expect(Math.abs(c.across)).toBeLessThan(60);
  });

  it('burns a sensible amount of fuel', () => {
    const burned = spec.mass.defaultFuelKg - sim.state.fuelKg;
    expect(burned).toBeGreaterThan(300);
    expect(burned).toBeLessThan(2500);
  });
});

describe('tail-strike protection', () => {
  it('does not let a full, held pull on the stick scrape the tail during rotation (assist on)', () => {
    const sim = startOnRunway(spec, world, runway);
    let maxPitch = 0;
    for (let i = 0; i < 28 / SIM_DT && !sim.state.crashed; i++) {
      const d = sim.state.data;
      const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
      let herr = rw.heading - d.heading;
      while (herr > Math.PI) herr -= 2 * Math.PI;
      while (herr < -Math.PI) herr += 2 * Math.PI;
      const inp: ControlInput = { ...neutralInput(), throttle: 1, gearDown: true, flapSetting: 1, parkingBrake: sim.state.time < 0.5, pitch: d.cas > 70 ? 1 : 0 };
      inp.yaw = Math.max(-1, Math.min(1, herr * 2.5 + c.across * 0.025 - sim.state.omega.z * 0.5));
      sim.step(inp);
      if (d.weightOnWheels) maxPitch = Math.max(maxPitch, d.pitch / DEG);
    }
    expect(sim.state.crashed).toBeNull();
    expect(maxPitch).toBeLessThan(spec.assist.groundPitchLimitDeg + 1.5);
  });
});

describe('braking', () => {
  it('stops inside the runway after a rejected take-off at 120 kt', () => {
    const sim = startOnRunway(spec, world, runway);
    let rejected = false;
    for (let i = 0; i < 90 / SIM_DT; i++) {
      const cas = sim.state.data.cas;
      if (cas > 60) rejected = true;
      const inp: ControlInput = { ...neutralInput(), gearDown: true, flapSetting: 1, throttle: rejected ? 0 : 1, brake: rejected ? 1 : 0, parkingBrake: sim.state.time < 0.5 };
      const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
      let herr = rw.heading - sim.state.data.heading;
      while (herr > Math.PI) herr -= 2 * Math.PI;
      while (herr < -Math.PI) herr += 2 * Math.PI;
      inp.yaw = Math.max(-1, Math.min(1, herr * 2.5 + c.across * 0.025 - sim.state.omega.z * 0.5));
      sim.step(inp);
      if (rejected && sim.state.data.groundSpeed < 0.5) break;
    }
    const c = runwayCoords(rw, sim.state.pos.x, sim.state.pos.y);
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.data.groundSpeed).toBeLessThan(1);
    expect(c.along).toBeLessThan(rw.length);
    expect(c.along).toBeGreaterThan(400);
  });
});

describe('performance in the air', () => {
  it('keeps accelerating past Mach 1.5 at sea level on reheat if the airframe is allowed to, up to the inlet temperature limit (about Mach 1.7)', () => {
    // Thrust against drag only. A real pilot is stopped at 800 knots indicated (Mach 1.21 here) by the structure; tests/structure.test.ts.
    // Start far enough back that the 150 s run does not cross the raised runway plane (33 to 51 m) at 30 m height.
    const sim = airborne(30, 0.95, 1, withoutBreakup(spec), -150000);
    run(sim, 150, (s) => ({ ...neutralInput(), throttle: 1, gearDown: false, pitch: Math.max(-0.5, Math.min(0.5, (30 - s.state.pos.z) * 0.004 - s.state.vel.z * 0.03)) }));
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.data.mach).toBeGreaterThan(1.5);
    expect(sim.state.data.mach).toBeLessThan(1.75);
  });

  it('is held back by the Mach limiter at height', () => {
    const sim = airborne(11000, 2.2, 1);
    run(sim, 120, (s) => ({ ...neutralInput(), throttle: 1, gearDown: false, pitch: Math.max(-0.5, Math.min(0.5, (11000 - s.state.pos.z) * 0.004 - s.state.vel.z * 0.03)) }));
    expect(sim.state.data.mach).toBeGreaterThan(2.15);
    expect(sim.state.data.mach).toBeLessThan(2.4);
  });

  it('holds its altitude hands-off in level flight', () => {
    const sim = airborne(3000, 0.8, 0.85);
    run(sim, 30, () => ({ ...neutralInput(), throttle: 0.85, gearDown: false }));
    expect(Math.abs(sim.state.pos.z - 3000)).toBeLessThan(120);
  });

  it('rolls at about 100 degrees a second at 400 kt', () => {
    const sim = airborne(3000, 0.7, 0.9);
    let peak = 0;
    run(sim, 1.5, () => ({ ...neutralInput(), throttle: 0.9, gearDown: false, roll: 1 }));
    peak = Math.abs(sim.state.omega.x) / DEG;
    expect(peak).toBeGreaterThan(80);
    expect(peak).toBeLessThan(130);
  });

  it('holds height in a 60-degree turn with the stick off', () => {
    const sim = airborne(3000, 0.7, 0.95);
    run(sim, 25, (s) => {
      const d = s.state.data;
      const roll = s.state.time < 1.5 ? 0 : Math.max(-1, Math.min(1, (60 * DEG - d.roll) * 2));
      return { ...neutralInput(), throttle: 0.95, gearDown: false, roll };
    });
    expect(Math.abs(sim.state.data.roll / DEG - 60)).toBeLessThan(3);
    expect(Math.abs(sim.state.pos.z - 3000)).toBeLessThan(150);
    expect(sim.state.data.nz).toBeGreaterThan(1.8);
    expect(sim.state.data.nz).toBeLessThan(2.2);
  });

  it('stays inside its g and angle-of-attack limits on a full pull', () => {
    const sim = airborne(1000, 0.85, 1);
    let maxNz = 0;
    let maxAlpha = 0;
    for (let i = 0; i < 8 / SIM_DT; i++) {
      sim.step({ ...neutralInput(), throttle: 1, gearDown: false, pitch: 1 });
      maxNz = Math.max(maxNz, sim.state.data.nz);
      maxAlpha = Math.max(maxAlpha, sim.state.data.alpha / DEG);
    }
    expect(maxNz).toBeLessThan(spec.assist.nzMax + 0.5);
    expect(maxAlpha).toBeLessThan(spec.assist.alphaLimitDeg + 3);
    expect(maxNz).toBeGreaterThan(2);
  });

  it('does not roll the aircraft into the ground when rolling through inverted', () => {
    const sim = airborne(3000, 0.7, 0.9);
    run(sim, 4, (s) => ({ ...neutralInput(), throttle: 0.9, gearDown: false, roll: s.state.time < 3.3 ? 1 : 0 }));
    expect(3000 - sim.state.pos.z).toBeLessThan(150);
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

  it('reports a crash on a very hard landing (gear down, 8 m/s sink)', () => {
    const sim = new Simulation(spec, world, { pos: { x: rw.x0 + rw.ux * 1500, y: rw.y0 + rw.uy * 1500, z: world.groundHeight(rw.x0 + rw.ux * 1500, rw.y0 + rw.uy * 1500) + 12 }, heading: rw.heading, pitch: 3 * DEG, speed: 75, gearDown: true, throttle: 0.4, flapSetting: 2 });
    sim.state.vel.z = -14;
    for (let i = 0; i < 10 / SIM_DT && !sim.state.crashed; i++) sim.step({ ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 2, assist: false });
    expect(sim.state.crashed).not.toBeNull();
  });
});
