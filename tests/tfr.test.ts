import { describe, expect, it } from 'vitest';
import {
  SIM_DT, TerrainFollower, applyTfrRadarShadow, createGPhysiology, flatWorld, neutralInput,
  startAirborne, stepGPhysiology, tfrEffectiveRangeM, type ControlInput, type World,
} from '../src/sim';
import { loadSpec, loadWorld } from './helpers';

// Build W1: the terrain-following autopilot, flown in the real flight model over made-up terrain.

const spec = loadSpec();
const KT = 0.514444;
const FT = 0.3048;
const TFR_CLEARANCES = [100, 200, 500, 1000];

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
  it('follows the real Keflavik lava fields at 200 ft and at 500 ft without touching them', () => {
    const world = loadWorld();
    for (const idx of [1, 2]) {
      const r = fly(world, { x: 1500, y: -15500, seconds: 55, clearanceIdx: idx, startAglM: 120 });
      expect(r.crashed).toBeNull();
      expect(r.minAgl).toBeGreaterThan(TFR_CLEARANCES[idx]! * FT * 0.55);
      expect(r.maxAgl).toBeLessThan(TFR_CLEARANCES[idx]! * FT * 3.5 + 120);
    }
  });

  it('models TFR radar shadow masking behind ridges and Ku-band rain attenuation', () => {
    const dists = new Float32Array([600, 1200, 2200, 4000]);
    const raw = new Float32Array([100, 260, 20, 500]);
    const masked = new Float32Array(4);
    const shadowed = new Uint8Array(4);
    const count = applyTfrRadarShadow(300, dists, raw, masked, shadowed);
    expect(count).toBe(1);
    expect(shadowed[2]).toBe(1);
    expect(masked[2]).toBeGreaterThan(200); // grazing ray masks unseen 20 m valley floor
    expect(shadowed[3]).toBe(0);
    expect(masked[3]).toBe(500); // taller distant peak still pokes above grazing line

    expect(tfrEffectiveRangeM(250, 0.9)).toBeLessThan(tfrEffectiveRangeM(250, 0) * 0.7);
    const tfr = new TerrainFollower();
    tfr.switchOn = true;
    const sim = startAirborne(spec, flatWorld(0), { x: 0, y: 0, altitudeMslM: 300, headingRad: 0, speedMs: 250 });
    tfr.step(sim.state, spec, () => 0, { ...neutralInput(), gearDown: false, assist: true }, SIM_DT, 0.8);
    expect(tfr.rainDegraded).toBe(true);
    expect(tfr.effectiveRangeM).toBeLessThan(2600);
  });

  it('models negative-G redout, rapid-onset lag, and the push-pull effect in G-physiology', () => {
    let neg = createGPhysiology();
    for (let i = 0; i < 250; i++) neg = stepGPhysiology(neg, -2.5, 0.01);
    expect(neg.redOut).toBeGreaterThan(0.3);
    expect(neg.pushPullPenaltyG).toBeGreaterThan(1.0);

    let afterNeg = neg;
    let fromLevel = createGPhysiology();
    for (let i = 0; i < 150; i++) {
      afterNeg = stepGPhysiology(afterNeg, 5.0, 0.01);
      fromLevel = stepGPhysiology(fromLevel, 5.0, 0.01);
    }
    expect(afterNeg.greyOut).toBeGreaterThan(fromLevel.greyOut + 0.15);
  });
});
