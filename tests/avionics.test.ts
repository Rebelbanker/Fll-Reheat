// The numbers the cockpit shows (src/cockpit/avionics.ts): where the HUD draws the horizon and the flight path marker,
// the bearing and range to the beacon, the engine readouts, the caution lamps and the terrain-following profile.
import { describe, expect, it } from 'vitest';
import { DEG, SIM_DT, Simulation, attitudeFromEuler, flatRunwayWorld, startOnRunway, type SimState } from '../src/sim';
import {
  BINGO_KG, FUEL_LOW_KG, bearingTo, cautionLights, compass3, engineReadout, flightPathMarker, groundTrack, headingDelta, ladderRung, mapHeights,
  pullUp, radarAltitudeFt, tangentPoint, terrainProfile, tfrDemand, toBody,
} from '../src/cockpit/avionics';
import { loadSpec, loadWorld, runway, KT, FT } from './helpers';

const spec = loadSpec();

function flying(opts: { heading?: number; pitch?: number; roll?: number; climbDeg?: number; speed?: number; z?: number } = {}): SimState {
  const world = flatRunwayWorld(runway, 0);
  const sim = new Simulation(spec, world, { pos: { x: 0, y: -40000, z: opts.z ?? 3000 }, heading: opts.heading ?? 0, speed: opts.speed ?? 200, throttle: 0.8, gearDown: false, flapSetting: 0 });
  const s = sim.state;
  const h = opts.heading ?? 0;
  s.q = attitudeFromEuler(h, opts.pitch ?? 0, opts.roll ?? 0);
  const g = (opts.climbDeg ?? 0) * DEG;
  const v = opts.speed ?? 200;
  s.vel = { x: Math.sin(h) * Math.cos(g) * v, y: Math.cos(h) * Math.cos(g) * v, z: Math.sin(g) * v };
  return s;
}

describe('HUD geometry', () => {
  it('puts a direction straight ahead on the boresight and ones to the right and above where they belong', () => {
    expect(tangentPoint({ f: 1, r: 0, d: 0 })).toEqual({ x: 0, y: -0 });
    const p = tangentPoint({ f: 1, r: Math.tan(10 * DEG), d: -Math.tan(5 * DEG) })!;
    expect(p.x).toBeCloseTo(Math.tan(10 * DEG), 9);
    expect(p.y).toBeCloseTo(Math.tan(5 * DEG), 9);
    expect(tangentPoint({ f: -1, r: 0, d: 0 })).toBeNull();
  });

  it('draws the flight path marker below the boresight by the angle of attack in level flight', () => {
    const s = flying({ pitch: 6 * DEG, climbDeg: 0 });
    const fpm = flightPathMarker(s);
    expect(fpm.valid).toBe(true);
    expect(Math.atan(fpm.y) / DEG).toBeCloseTo(-6, 6);
    expect(fpm.x).toBeCloseTo(0, 9);
  });

  it('cages the marker on the ground at walking pace', () => {
    const sim = startOnRunway(spec, flatRunwayWorld(runway, 0), runway);
    expect(flightPathMarker(sim.state).valid).toBe(false);
  });

  it('lays the horizon rung through the real horizon, tilted by the bank', () => {
    // Nose 4 degrees up, wings level: the horizon is 4 degrees below the boresight.
    const level = flying({ pitch: 4 * DEG });
    const h = ladderRung(level.q, 0, groundTrack(level), Math.tan(20 * DEG))!;
    expect(Math.atan(h.c.y) / DEG).toBeCloseTo(-4, 6);
    expect(h.a.y).toBeCloseTo(h.b.y, 9);
    // In a 30 degree right bank the horizon runs up to the right (the world turns the other way), at 30 degrees.
    const banked = flying({ roll: 30 * DEG });
    const b = ladderRung(banked.q, 0, groundTrack(banked), Math.tan(10 * DEG))!;
    const slope = Math.atan2(b.b.y - b.a.y, b.b.x - b.a.x) / DEG;
    expect(slope).toBeCloseTo(30, 4);
  });

  it('puts the 10 degree rung 10 degrees above the horizon', () => {
    const s = flying();
    const r = ladderRung(s.q, 10 * DEG, groundTrack(s), 0.1)!;
    expect(Math.atan(r.c.y) / DEG).toBeCloseTo(10, 6);
  });

  it('turns world directions into the aircraft frame', () => {
    const s = flying({ heading: 90 * DEG });
    const east = toBody(s.q, { x: 1, y: 0, z: 0 });
    expect(east.f).toBeCloseTo(1, 9);
    const north = toBody(s.q, { x: 0, y: 1, z: 0 });
    expect(north.r).toBeCloseTo(-1, 9); // north is on the left when heading east
  });
});

describe('navigation helpers', () => {
  it('gives the bearing and range to a point', () => {
    const b = bearingTo({ x: 0, y: 0 }, { x: 1000, y: 1000 });
    expect(b.bearing / DEG).toBeCloseTo(45, 9);
    expect(b.rangeM).toBeCloseTo(Math.SQRT2 * 1000, 6);
    expect(bearingTo({ x: 0, y: 0 }, { x: -1, y: 0 }).bearing / DEG).toBeCloseTo(270, 9);
  });

  it('measures turns the short way round and writes headings as pilots do', () => {
    expect(headingDelta(350 * DEG, 10 * DEG) / DEG).toBeCloseTo(20, 9);
    expect(headingDelta(10 * DEG, 350 * DEG) / DEG).toBeCloseTo(-20, 9);
    expect(compass3(5 * DEG)).toBe('005');
    expect(compass3(0)).toBe('360');
    expect(compass3(271.4 * DEG)).toBe('271');
  });

  it('reads zero radar altitude on the wheels', () => {
    const sim = startOnRunway(spec, flatRunwayWorld(runway, 0), runway);
    expect(radarAltitudeFt(sim.state)).toBeLessThan(3);
    const air = flying({ z: 3000 });
    expect(radarAltitudeFt(air)).toBeGreaterThan(9000);
  });
});

describe('engine readouts', () => {
  it('stays in believable ranges from idle to full reheat', () => {
    const idle = engineReadout({ n: 0.3, reheat: 0, thrustN: 0, fuelFlowKgS: 0.25 });
    const full = engineReadout({ n: 1, reheat: 1, thrustN: 0, fuelFlowKgS: 4 });
    expect(idle.rpmPct).toBeCloseTo(55, 6);
    expect(full.rpmPct).toBeCloseTo(100, 6);
    expect(idle.jptC).toBeLessThan(full.jptC);
    expect(full.jptC).toBeLessThan(800);
    expect(full.reheat).toBe(true);
    expect(idle.reheat).toBe(false);
    expect(full.ffKgMin).toBeCloseTo(240, 6);
    expect(full.nozPct).toBeGreaterThan(idle.nozPct);
  });
});

describe('caution and warning panel', () => {
  it('always has 24 lamps in the same order, with no lamp lit twice by mistake', () => {
    const sim = startOnRunway(spec, flatRunwayWorld(runway, 0), runway);
    const lights = cautionLights(sim.state, spec);
    expect(lights.length).toBe(24);
    expect(new Set(lights.map((l) => l.id)).size).toBe(24);
    expect(lights.map((l) => l.label).slice(0, 4)).toEqual(['L GEN', 'R GEN', 'HYD 1', 'HYD 2']);
  });

  it('lights the parking brake and nose-wheel steering on the ramp, and nothing red', () => {
    const sim = startOnRunway(spec, flatRunwayWorld(runway, 0), runway);
    sim.step({ ...sim.state.lastInput, parkingBrake: true, throttle: 0, gearDown: true, flapSetting: 1 });
    const on = cautionLights(sim.state, spec).filter((l) => l.on).map((l) => l.id);
    expect(on).toContain('park_brk');
    expect(on).toContain('nws');
    expect(cautionLights(sim.state, spec).some((l) => l.on && l.level === 'warning')).toBe(false);
  });

  it('warns of low fuel, reheat and an unsafe gear', () => {
    const s = flying();
    s.fuelKg = FUEL_LOW_KG - 1;
    s.engines[0]!.reheat = 0.5;
    s.gearPos = 0.5;
    const on = new Set(cautionLights(s, spec).filter((l) => l.on).map((l) => l.id));
    expect(on.has('fuel_low')).toBe(true);
    expect(on.has('bingo')).toBe(true);
    expect(on.has('reheat_l')).toBe(true);
    expect(on.has('reheat_r')).toBe(false);
    expect(on.has('gear')).toBe(true);
    s.fuelKg = BINGO_KG + 1;
    expect(cautionLights(s, spec).find((l) => l.id === 'bingo')!.on).toBe(false);
  });

  it('calls PULL UP when the ground is a few seconds away, and not on a normal approach', () => {
    const s = flying({ z: 300, climbDeg: -10, speed: 220 });
    s.data.altitudeAgl = 150; // 38 m/s down: about 4 seconds to go
    s.data.verticalSpeed = s.vel.z;
    s.data.cas = 220;
    expect(pullUp(s)).toBe(true);
    s.data.verticalSpeed = -2;
    expect(pullUp(s)).toBe(false);
    const approach = flying({ z: 150, climbDeg: -3, speed: 80 });
    approach.gearPos = 1;
    approach.data.altitudeAgl = 60;
    approach.data.verticalSpeed = -4.5;
    approach.data.cas = 80;
    expect(pullUp(approach)).toBe(false);
  });
});

describe('terrain-following radar and moving map', () => {
  const world = loadWorld();
  const ground = (x: number, y: number) => world.groundHeight(x, y);

  it('samples the ground ahead along the track and asks for a climb when it rises above the set clearance', () => {
    // Heading north from the sea south of the field towards the rising ground of the peninsula, low.
    const s = flying({ heading: 0, z: 60 });
    s.pos = { x: 0, y: -12000, z: 60 };
    const range = 6 * 1852;
    const p = terrainProfile(ground, s, range, 40);
    expect(p.length).toBe(40);
    for (const h of p) expect(h).toBeGreaterThanOrEqual(0);
    const highest = Math.max(...p);
    const demand = tfrDemand(p, range, s.data.altitudeMsl, 500 * FT);
    if (highest + 500 * FT > s.data.altitudeMsl) expect(demand).toBeGreaterThan(0);
    // Far above everything the demand is a dive (negative): the TFR would let the aircraft come down.
    expect(tfrDemand(p, range, 5000, 500 * FT)).toBeLessThan(0);
  });

  it('lays out the map north up, row 0 at the north edge', () => {
    const n = 8;
    const sloped = (x: number, y: number) => 1000 + y * 0.01 + x * 0;
    const h = mapHeights(sloped, 0, 0, 4000, n);
    expect(h[0]!).toBeGreaterThan(h[(n - 1) * n]!);
    expect(h[0]!).toBeCloseTo(1000 + 3500 * 0.01, 6);
    // Sea and voids read as zero.
    expect(mapHeights(() => -5, 0, 0, 1000, 2)[0]).toBe(0);
  });

  it('keeps flying sensibly with the numbers it reads (a few seconds of climb, no NaN)', () => {
    const world0 = flatRunwayWorld(runway, 0);
    const sim = new Simulation(spec, world0, { pos: { x: 0, y: -40000, z: 2000 }, heading: 0, speed: 180, throttle: 0.85, gearDown: false, flapSetting: 0 });
    for (let i = 0; i < 300; i++) sim.step({ ...sim.state.lastInput, pitch: 0.1, throttle: 0.85, gearDown: false, flapSetting: 0, parkingBrake: false });
    const fpm = flightPathMarker(sim.state);
    expect(Number.isFinite(fpm.x) && Number.isFinite(fpm.y)).toBe(true);
    expect(sim.state.data.cas / KT).toBeGreaterThan(200);
    expect(SIM_DT).toBeGreaterThan(0);
  });
});
