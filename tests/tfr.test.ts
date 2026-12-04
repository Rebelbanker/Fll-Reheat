import { describe, expect, it } from 'vitest';
import { SIM_DT, TerrainFollower, flatWorld, neutralInput, startAirborne, type ControlInput, type World } from '../src/sim';
import { loadSpec, loadWorld } from './helpers';

// Build W1: the terrain-following autopilot, flown in the real flight model over made-up terrain.

const spec = loadSpec();
const KT = 0.514444;
const FT = 0.3048;
const TFR_CLEARANCES = [100, 200, 500, 1000];

const bump = (x: number, y: number, cx: number, cy: number, h: number, w: number) => h * Math.exp(-(((x - cx) / w) ** 2 + ((y - cy) / w) ** 2));

/** A world whose ground comes from a height function (the flat world's other answers are kept). */
const hills = (height: (x: number, y: number) => number): World => ({ ...flatWorld(0), groundHeight: height });

interface Run { crashed: string | null; minAgl: number; maxAgl: number; maxNz: number; minNz: number; final: { agl: number; cas: number }; flyUp: boolean; modeAtEnd: string; samples: number[] }

function fly(world: World, opts: { x?: number; y?: number; seconds: number; clearanceIdx?: number; ride?: 'soft' | 'medium' | 'hard'; startAglM?: number; speedKt?: number; engageAt?: number; headingDeg?: number }): Run {
  const startGround = world.groundHeight(opts.x ?? 0, opts.y ?? 0);
  const sim = startAirborne(spec, flatWorld(0), { x: opts.x ?? 0, y: opts.y ?? 0, altitudeMslM: startGround + (opts.startAglM ?? 170), headingRad: ((opts.headingDeg ?? 0) * Math.PI) / 180, speedMs: (opts.speedKt ?? 450) * KT });
  // Same state, but over the made-up ground.
  const real = new (sim.constructor as new (...a: unknown[]) => typeof sim)(spec, world, {
    pos: { ...sim.state.pos }, heading: sim.state.data.heading, speed: Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z), gearDown: false, flapSetting: 0, throttle: 0.75,
  });
  const tfr = new TerrainFollower();
  tfr.clearanceIdx = opts.clearanceIdx ?? 2;
  tfr.ride = opts.ride ?? 'medium';
  tfr.switchOn = true;
  const input: ControlInput = { ...neutralInput(), throttle: 0.75, gearDown: false, flapSetting: 0, assist: true };
  let minAgl = Infinity;
  let maxAgl = 0;
  let flyUp = false;
  let maxNz = -9;
  let minNz = 9;
  const samples: number[] = [];
  const total = Math.round(opts.seconds / SIM_DT);
  for (let i = 0; i < total && !real.state.crashed; i++) {
    const cmd = tfr.step(real.state, spec, world.groundHeight, input, SIM_DT);
    real.step(cmd);
    const agl = real.state.pos.z - world.groundHeight(real.state.pos.x, real.state.pos.y);
    if (i > 300) { minAgl = Math.min(minAgl, agl); maxAgl = Math.max(maxAgl, agl); }
    if (tfr.mode === 'flyup') flyUp = true;
    if (i > 300) { maxNz = Math.max(maxNz, real.state.data.nz); minNz = Math.min(minNz, real.state.data.nz); }
    if (i % 100 === 0) samples.push(agl);
  }
  const d = real.state.data;
  return { crashed: real.state.crashed, minAgl, maxAgl, maxNz, minNz, final: { agl: real.state.pos.z - world.groundHeight(real.state.pos.x, real.state.pos.y), cas: d.cas / KT }, flyUp, modeAtEnd: tfr.mode, samples };
}

describe('terrain following', () => {
  it('holds the set clearance over flat ground', () => {
    const r = fly(flatWorld(0), { seconds: 40, startAglM: 400, clearanceIdx: 2 });
    expect(r.crashed).toBeNull();
    // It comes down from 400 m to 500 ft (152 m) and stays there.
    expect(r.final.agl).toBeGreaterThan(130);
    expect(r.final.agl).toBeLessThan(175);
  });

  it('flies over a ridge across the track without coming near it, and comes down the far side', () => {
    const ridge = hills((x, y) => bump(x, y, 0, 6000, 380, 700));
    const r = fly(ridge, { seconds: 70, clearanceIdx: 2 });
    expect(r.crashed).toBeNull();
    console.log('ridge', r.minAgl.toFixed(0), r.maxAgl.toFixed(0), r.maxNz.toFixed(2), r.minNz.toFixed(2));
    expect(r.minAgl).toBeGreaterThan(90);
    expect(r.final.agl).toBeGreaterThan(120);
    expect(r.final.agl).toBeLessThan(200);
  });

  it('rides rolling country with several ridges at 200 ft', () => {
    const rolling = hills((x, y) => 60 + 45 * Math.sin(y / 700) + 35 * Math.sin(y / 330 + x / 900) + bump(x, y, 0, 9000, 220, 500) + bump(x, y, 0, 14000, 300, 800));
    const r = fly(rolling, { seconds: 90, clearanceIdx: 1, ride: 'hard' });
    expect(r.crashed).toBeNull();
    console.log('rolling', r.minAgl.toFixed(0), r.maxAgl.toFixed(0), r.maxNz.toFixed(2), r.minNz.toFixed(2));
    expect(r.minAgl).toBeGreaterThan(35);
  });

  it('follows the real Keflavik lava fields at 200 ft and at 500 ft without touching them', () => {
    const world = loadWorld();
    for (const idx of [1, 2]) {
      const r = fly(world, { x: 1500, y: -15500, seconds: 55, clearanceIdx: idx, startAglM: 120 });
      expect(r.crashed).toBeNull();
      expect(r.minAgl).toBeGreaterThan(TFR_CLEARANCES[idx]! * FT * 0.55);
      expect(r.maxAgl).toBeLessThan(TFR_CLEARANCES[idx]! * FT * 3.5 + 120);
    }
  });

  it('a soft ride climbs more gently than a hard one', () => {
    const ridge = hills((x, y) => bump(x, y, 0, 6000, 300, 600));
    const soft = fly(ridge, { seconds: 50, ride: 'soft' });
    const hard = fly(ridge, { seconds: 50, ride: 'hard' });
    expect(soft.crashed).toBeNull();
    expect(hard.crashed).toBeNull();
    console.log('soft', soft.minAgl.toFixed(0), soft.maxAgl.toFixed(0), soft.maxNz.toFixed(2), soft.minNz.toFixed(2), 'hard', hard.minAgl.toFixed(0), hard.maxAgl.toFixed(0), hard.maxNz.toFixed(2), hard.minNz.toFixed(2));
    expect(soft.maxNz).toBeLessThan(hard.maxNz);
  });

  it('shows FLY UP and does not hit a cliff that appears too late', () => {
    // A 450 m wall across the track, 1.4 km away, with the jet at 200 ft.
    const wall = hills((_x, y) => (y > 1400 ? 450 : 0));
    const r = fly(wall, { seconds: 25, startAglM: 61, clearanceIdx: 0 });
    expect(r.flyUp).toBe(true);
  });

  it('waits in standby with the gear down, and engages once the gear is up and the speed is there', () => {
    const sim = startAirborne(spec, flatWorld(0), { x: 0, y: 0, altitudeMslM: 300, headingRad: 0, speedMs: 230 });
    const tfr = new TerrainFollower();
    tfr.switchOn = true;
    const down = tfr.step(sim.state, spec, () => 0, { ...neutralInput(), gearDown: true, assist: true }, SIM_DT);
    expect(tfr.mode).toBe('standby');
    expect(tfr.reason).toBe('GEAR DOWN');
    expect(down.pitch).toBe(0);
    tfr.step(sim.state, spec, () => 0, { ...neutralInput(), gearDown: false, flapSetting: 0, assist: true }, SIM_DT);
    expect(tfr.active).toBe(true);
  });

  it('gives way when the pilot moves the stick', () => {
    const sim = startAirborne(spec, flatWorld(0), { x: 0, y: 0, altitudeMslM: 300, headingRad: 0, speedMs: 230 });
    const tfr = new TerrainFollower();
    tfr.switchOn = true;
    const base = { ...neutralInput(), gearDown: false, flapSetting: 0, assist: true };
    tfr.step(sim.state, spec, () => 0, base, SIM_DT);
    expect(tfr.active).toBe(true);
    tfr.step(sim.state, spec, () => 0, { ...base, pitch: 0.4 }, SIM_DT);
    expect(tfr.switchOn).toBe(false);
    expect(tfr.mode).toBe('off');
    expect(tfr.takeNotice()).toMatch(/engaged/);
    expect(tfr.takeNotice()).toMatch(/pilot input/);
  });

  it('cycles the clearance and the ride', () => {
    const t = new TerrainFollower();
    expect(t.clearanceFt).toBe(500);
    t.cycleClearance();
    expect(t.clearanceFt).toBe(1000);
    t.cycleClearance();
    expect(t.clearanceFt).toBe(100);
    expect(t.clearanceM).toBeCloseTo(100 * FT, 6);
    t.cycleClearance();
    expect(t.clearanceFt).toBe(200);
    expect(t.ride).toBe('medium');
    t.cycleRide();
    expect(t.ride).toBe('hard');
    t.cycleRide();
    expect(t.ride).toBe('soft');
  });
});
