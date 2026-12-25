import { describe, expect, it } from 'vitest';
import { SIM_DT, TerrainFollower, flatWorld, neutralInput, startAirborne, type ControlInput, type World } from '../src/sim';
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
});
