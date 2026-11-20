// W0: line of sight (terrain and the Earth's curve), weather on the line, radar cross section and heat, and the seeker that loses and
// regains its target. Plan: claude/WEAPONS-PLAN.md sections 3, 4, 4b and 4c. Synthetic hills and clouds keep the answers exact.
import { describe, expect, it } from 'vitest';
import {
  Battlespace, CLOUD_SIGMA, attitudeFromEuler, DEG, K_RADAR, MaxPyramid, Rng, WEATHER_PRESETS, WeatherSystem, blankObject, heatFrom, horizonDistanceM, lineOfSight,
  newSeeker, observeHeat, observeRadar, radarRangeForRcs, rcsAt, rcsFlicker, stepSeeker, transmission, weatherField, weatherPreset,
  type AtmosphereField, type LosTerrain, type SeekerObservation, type SeekerSpec,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { loadSpec } from './helpers';

const spec = loadSpec();
const sig = spec.signatures!;

// ---- A synthetic world: flat ground at 0 with one round hill ----

function hillTerrain(hx: number, hy: number, heightM: number, radiusM: number, step = 64, half = 40000): LosTerrain & { posts: Float32Array; cols: number } {
  const cols = Math.round((2 * half) / step) + 1;
  const posts = new Float32Array(cols * cols);
  const h = (x: number, y: number) => {
    const r = Math.hypot(x - hx, y - hy);
    return r < radiusM ? heightM * (0.5 + 0.5 * Math.cos((Math.PI * r) / radiusM)) : 0;
  };
  for (let r = 0; r < cols; r++) for (let c = 0; c < cols; c++) posts[r * cols + c] = h(-half + c * step, half - r * step);
  const heightAt = (x: number, y: number) => {
    const c = Math.min(Math.max((x + half) / step, 0), cols - 1.0001);
    const r = Math.min(Math.max((half - y) / step, 0), cols - 1.0001);
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const fc = c - c0;
    const fr = r - r0;
    const i = r0 * cols + c0;
    const top = posts[i]! + (posts[i + 1]! - posts[i]!) * fc;
    const bot = posts[i + cols]! + (posts[i + cols + 1]! - posts[i + cols]!) * fc;
    return top + (bot - top) * fr;
  };
  return { heightAt, postM: step, posts, cols, pyramid: new MaxPyramid(posts, cols, cols, -half, half, step) };
}

describe('line of sight', () => {
  const hill = hillTerrain(0, 0, 300, 1500);
  const noPyr: LosTerrain = { heightAt: hill.heightAt, postM: 64 };

  it('a line over the hill is clear, a line through it is blocked at the hill', () => {
    expect(lineOfSight(hill, { x: -10000, y: 0, z: 100 }, { x: 10000, y: 0, z: 800 }).clear).toBe(true);
    const through = lineOfSight(hill, { x: -10000, y: 0, z: 100 }, { x: 10000, y: 0, z: 100 });
    expect(through.clear).toBe(false);
    expect(through.blockedBy).toBe('terrain');
    expect(Math.abs(through.blockedAtM - 10000)).toBeLessThan(1500);
  });

  it('over flat sea the Earth curve hides a low jet exactly where the radar-horizon formula says', () => {
    const flat: LosTerrain = { heightAt: () => 0, postM: 64 };
    const d = horizonDistanceM(10, 30); // 10 m aerial, jet at 30 m (about 100 ft)
    expect(d / 1000).toBeCloseTo(35.9, 0); // Claude's arithmetic in the plan: about 36 km
    const inside = lineOfSight(flat, { x: 0, y: 0, z: 10 }, { x: 0, y: d - 600, z: 30 }, { k: K_RADAR, marginM: 0 });
    const outside = lineOfSight(flat, { x: 0, y: 0, z: 10 }, { x: 0, y: d + 600, z: 30 }, { k: K_RADAR, marginM: 0 });
    expect(inside.clear).toBe(true);
    expect(outside.clear).toBe(false);
    expect(outside.blockedBy).toBe('horizon');
    // A jet climbing to 300 m is seen again much further out (about 84 km).
    expect(lineOfSight(flat, { x: 0, y: 0, z: 10 }, { x: 0, y: 80000, z: 300 }).clear).toBe(true);
  });

  it('the mid-path bulge of a 40 km line is about 24 m', () => {
    const flat: LosTerrain = { heightAt: () => 0, postM: 64 };
    // Two aerials 24.5 m up, 40 km apart, just see each other; at 23 m they do not.
    expect(lineOfSight(flat, { x: 0, y: 0, z: 24.5 }, { x: 40000, y: 0, z: 24.5 }, { marginM: 0 }).clear).toBe(true);
    expect(lineOfSight(flat, { x: 0, y: 0, z: 23 }, { x: 40000, y: 0, z: 23 }, { marginM: 0 }).clear).toBe(false);
  });

  it('the max-height pyramid gives the same answer as the slow walk on thousands of random lines, with far fewer ground looks', () => {
    const terr = hillTerrain(3000, -2000, 600, 4000);
    const slow: LosTerrain = { heightAt: terr.heightAt, postM: 64 };
    const rng = new Rng(42);
    let looksFast = 0;
    let looksSlow = 0;
    for (let i = 0; i < 3000; i++) {
      const a = { x: (rng.next() - 0.5) * 70000, y: (rng.next() - 0.5) * 70000, z: rng.next() * 900 };
      const b = { x: (rng.next() - 0.5) * 70000, y: (rng.next() - 0.5) * 70000, z: rng.next() * 900 };
      const f = lineOfSight(terr, a, b);
      const s = lineOfSight(slow, a, b);
      expect(f.clear).toBe(s.clear);
      if (!f.clear) expect(f.blockedAtM).toBeCloseTo(s.blockedAtM, 6);
      looksFast += f.samples;
      looksSlow += s.samples;
    }
    expect(looksFast).toBeLessThan(looksSlow / 5);
  });

  it('a pyramid with a safety margin never claims a line is clear when the slow walk says blocked', () => {
    const terr = hillTerrain(0, 0, 400, 2000);
    const coarse = new MaxPyramid(terr.posts, terr.cols, terr.cols, -40000, 40000, 64, 80);
    const t: LosTerrain = { heightAt: terr.heightAt, postM: 64, pyramid: coarse };
    expect(lineOfSight(t, { x: -8000, y: 0, z: 150 }, { x: 8000, y: 0, z: 150 }).clear).toBe(false);
    expect(lineOfSight(noPyr, { x: -8000, y: 0, z: 150 }, { x: 8000, y: 0, z: 150 }).clear).toBe(false);
  });
});

// ---- A synthetic sky: one round cloud of chosen density, optional rain and haze ----

function blobSky(cx: number, cy: number, cz: number, radiusM: number, density: number, rainMmH = 0, haze = 0): AtmosphereField {
  return {
    cloudBands: () => [{ baseM: cz - radiusM, topM: cz + radiusM }],
    cloudExtinctionAt: (x, y, z) => (Math.hypot(x - cx, y - cy, z - cz) < radiusM ? CLOUD_SIGMA * density : 0),
    rainMmH: (x, y) => (Math.hypot(x - cx, y - cy) < radiusM ? rainMmH : 0),
    rainTopM: () => cz + radiusM,
    hazeDensity: () => haze,
  };
}

describe('weather on the line', () => {
  it('thick cloud blinds infrared, light and lasers but hardly touches radar', () => {
    const sky = blobSky(0, 5000, 1000, 600, 1);
    const a = { x: 0, y: 0, z: 1000 };
    const b = { x: 0, y: 10000, z: 1000 };
    const ir = transmission(sky, a, b, 'ir');
    expect(ir.cloudPathM).toBeGreaterThan(1100);
    expect(ir.t).toBeLessThan(1e-4);
    expect(transmission(sky, a, b, 'visible').t).toBeLessThan(1e-4);
    expect(transmission(sky, a, b, 'laser').t).toBeLessThan(1e-4);
    const radar = transmission(sky, a, b, 'radar-x');
    expect(radar.cloudDb).toBeGreaterThan(0.05);
    expect(radar.cloudDb).toBeLessThan(0.5); // ITU-R P.840 at 10 GHz: about 0.09 dB/km per g/m3, 1.2 km of 1 g/m3
  });

  it('a heat-seeker loses a target after about 100-300 m of thick cloud', () => {
    const t = (pathM: number) => transmission(blobSky(0, 0, 1000, 5000, 1), { x: 0, y: 0, z: 1000 }, { x: 0, y: pathM, z: 1000 }, 'ir').t;
    // A target ten times above the lose threshold is lost when the cloud takes away 90% of its signal.
    expect(t(80)).toBeGreaterThan(0.1);
    expect(t(300)).toBeLessThan(0.1);
  });

  it('heavy rain takes a lot out of X-band radar over a long path (ITU-R P.838)', () => {
    const sky = blobSky(0, 10000, 500, 20000, 0, 25);
    const r = transmission(sky, { x: 0, y: 0, z: 400 }, { x: 0, y: 20000, z: 400 }, 'radar-x');
    expect(r.rainDb).toBeGreaterThan(10); // 0.61 dB/km one way at 25 mm/h
    expect(r.rainDb).toBeLessThan(14);
    const s = transmission(sky, { x: 0, y: 0, z: 400 }, { x: 0, y: 20000, z: 400 }, 'radar-s');
    expect(s.rainDb).toBeLessThan(1); // the lower band barely notices
  });

  it('haze dims light far more than infrared', () => {
    const sky = blobSky(0, 0, 9000, 10, 0, 0, 0.00006);
    const a = { x: 0, y: 0, z: 200 };
    const b = { x: 0, y: 15000, z: 200 };
    const vis = transmission(sky, a, b, 'visible');
    const ir = transmission(sky, a, b, 'ir');
    expect(vis.t).toBeLessThan(0.6);
    expect(ir.hazeDb).toBeLessThan(vis.hazeDb / 5);
    // Infrared loses some to water vapour in the damp air near the sea instead.
    expect(ir.vapourDb).toBeGreaterThan(0.5);
    expect(ir.t).toBeGreaterThan(vis.t);
  });

  it('uses the real weather: the storm blinds a long infrared line low down, clear sky does not', () => {
    const at = (id: string) => {
      const ws = new WeatherSystem(weatherPreset(id)!);
      return transmission(weatherField(ws), { x: 0, y: 0, z: 1200 }, { x: 20000, y: 0, z: 1200 }, 'ir').t;
    };
    expect(at('clear')).toBeGreaterThan(0.5);
    expect(at('storm')).toBeLessThan(1e-3);
    expect(WEATHER_PRESETS.length).toBe(6);
  });
});

describe('radar cross section and heat', () => {
  it('the TSR-2 is bigger on radar side-on than nose-on, and the table blends smoothly', () => {
    const nose = rcsAt(sig.radar, 'x', { x: 1, y: 0, z: 0 });
    const side = rcsAt(sig.radar, 'x', { x: 0, y: 1, z: 0 });
    expect(side).toBeGreaterThan(nose * 3);
    const between = rcsAt(sig.radar, 'x', { x: Math.cos(15 * DEG), y: Math.sin(15 * DEG), z: 0 });
    const t = sig.radar.tables[0]!;
    expect(between).toBeGreaterThan(Math.min(t.m2[1]![0]!, t.m2[1]![1]!) * 0.99);
    expect(between).toBeLessThan(Math.max(t.m2[1]![0]!, t.m2[1]![1]!) * 1.01);
    expect(rcsAt(sig.radar, 'x', { x: 1, y: 0, z: 0 }, { gearDown: 1 })).toBeCloseTo(nose + sig.radar.gearDownM2, 6);
  });

  it('detection range grows with the fourth root of the radar cross section', () => {
    expect(radarRangeForRcs(40000, 16) / radarRangeForRcs(40000, 1)).toBeCloseTo(2, 9);
    expect(radarRangeForRcs(40000, 1) / radarRangeForRcs(40000, 1e-4)).toBeCloseTo(10, 6); // 10,000 times smaller: a tenth of the range
  });

  it('the echo flickers around its average (mean about 1, often well below and above), the same every time for the same angle', () => {
    let sum = 0;
    let low = 0;
    let high = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 0.999;
      const f = rcsFlicker({ x: Math.cos(a), y: Math.sin(a), z: 0.1 }, 3, 11);
      sum += f;
      if (f < 0.3) low++;
      if (f > 2) high++;
    }
    expect(sum / n).toBeGreaterThan(0.8);
    expect(sum / n).toBeLessThan(1.2);
    expect(low / n).toBeGreaterThan(0.15); // an exponential spread: about 26% below 0.3
    expect(high / n).toBeGreaterThan(0.08); // about 14% above 2
    expect(rcsFlicker({ x: 0.3, y: 0.9, z: 0.1 }, 3, 11)).toBe(rcsFlicker({ x: 0.3, y: 0.9, z: 0.1 }, 3, 11));
  });

  it('a jet is hot from behind, much cooler from the front, and reheat lights it up', () => {
    const behind = heatFrom(sig.infrared, { x: -1, y: 0, z: 0 }, { power: 1, reheat: 0 }, 0.8);
    const front = heatFrom(sig.infrared, { x: 1, y: 0, z: 0 }, { power: 1, reheat: 0 }, 0.8);
    const reheat = heatFrom(sig.infrared, { x: -1, y: 0, z: 0 }, { power: 1, reheat: 1 }, 0.8);
    expect(front.tailpipe).toBe(0);
    expect(behind.tailpipe + behind.plume).toBeGreaterThan((front.tailpipe + front.plume + front.skin) * 4);
    expect(reheat.plume).toBeGreaterThan(behind.plume * 5);
  });
});

// ---- The seeker ----

const W = weaponLibrary();
const aim9 = W.get('aim-9l')!.seeker!;
const rear = W.get('aim-9-rear-test')!.seeker!;
const DT = 0.02; // 50 times a second, as in flight
const north = { x: 0, y: 1, z: 0 };
const obsOf = (snr: number, dir = north, blocked: string | null = null): SeekerObservation => ({ id: 'T', decoy: false, dir, rangeM: 5000, snr, blocked });

describe('seeker states', () => {
  it('locks after the settling time, loses to memory when blocked, and regains a target that reappears where it is looking', () => {
    const s = newSeeker(north, 'T');
    let t = 0;
    while (s.mode === 'search' && t < 1) { stepSeeker(aim9, s, [obsOf(5)], north, DT, { caged: true }); t += DT; }
    expect(s.mode).toBe('tracking');
    expect(t).toBeGreaterThanOrEqual(aim9.settleS - 1e-9);
    stepSeeker(aim9, s, [obsOf(0, north, 'terrain')], north, DT);
    expect(s.mode).toBe('memory');
    expect(s.reason).toBe('terrain');
    for (let i = 0; i < 10; i++) stepSeeker(aim9, s, [obsOf(0, north, 'terrain')], north, DT); // 0.2 s behind a small hill
    for (let i = 0; i < 12 && s.mode !== 'tracking'; i++) stepSeeker(aim9, s, [obsOf(5)], north, DT);
    expect(s.mode).toBe('tracking');
    expect(s.reason).toBe('reacquired');
  });

  it('a target that turns hard during the gap comes back outside the patch it is looking at, and is lost for good', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9, s, [obsOf(5)], north, DT, { caged: true });
    expect(s.mode).toBe('tracking');
    for (let i = 0; i < 25; i++) stepSeeker(aim9, s, [obsOf(0, north, 'terrain')], north, DT);
    const away = { x: Math.sin(8 * DEG), y: Math.cos(8 * DEG), z: 0 }; // 8 degrees off: outside a 2.5 degree view
    for (let i = 0; i < 100; i++) stepSeeker(aim9, s, [obsOf(5, away)], north, DT);
    expect(s.mode).toBe('lost');
    expect(s.reason).toMatch(/memory ran out \(terrain\)/);
  });

  it('memory keeps looking along the target\'s last motion, so a crossing target that is hidden briefly is regained', () => {
    const s = newSeeker(north, 'T');
    const dirAt = (t: number) => ({ x: Math.sin(10 * DEG * t), y: Math.cos(10 * DEG * t), z: 0 }); // the line turns 10 degrees a second
    let t = 0;
    for (; t < 1.5; t += DT) stepSeeker(aim9, s, [obsOf(5, dirAt(t))], dirAt(t), DT, { caged: true });
    expect(s.mode).toBe('tracking');
    for (; t < 1.9; t += DT) stepSeeker(aim9, s, [obsOf(0, dirAt(t), 'cloud')], dirAt(t), DT); // 0.4 s inside a cloud: 4 degrees of turn
    expect(s.mode).toBe('memory');
    for (let i = 0; i < 15 && s.mode !== 'tracking'; i++, t += DT) stepSeeker(aim9, s, [obsOf(5, dirAt(t))], dirAt(t), DT);
    expect(s.mode).toBe('tracking');
  });

  it('does not flicker: a signal wobbling between the two thresholds keeps the lock', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9, s, [obsOf(3)], north, DT, { caged: true });
    const before = s.changes;
    for (let i = 0; i < 500; i++) stepSeeker(aim9, s, [obsOf(i % 2 ? 0.95 : 0.7)], north, DT);
    expect(s.mode).toBe('tracking');
    expect(s.changes).toBe(before);
    // Dipping below the lose threshold every other update: it goes to memory once and cannot settle back, rather than switching every tick.
    for (let i = 0; i < 100; i++) stepSeeker(aim9, s, [obsOf(i % 2 ? 1.2 : 0.3)], north, DT);
    expect(s.changes - before).toBeLessThanOrEqual(3);
  });

  it('a weak signal (thin cloud, long range) means more jitter, even with the lock held', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9, s, [obsOf(20)], north, DT, { caged: true });
    const strong = s.jitterDeg;
    stepSeeker(aim9, s, [obsOf(0.8)], north, DT);
    expect(s.jitterDeg).toBeGreaterThan(strong * 3);
  });

  it('the sun in view pulls a seeker off; a brighter-than-target decoy is needed to fool the AIM-9L, less to fool the old seeker', () => {
    const sun = (snr: number): SeekerObservation => ({ id: 'sun', decoy: true, dir: north, rangeM: 1e11, snr, blocked: null });
    for (const [spec2, sunSnr, expectDecoy] of [[aim9, 6, false], [aim9, 9, true], [rear, 5.5, true]] as Array<[SeekerSpec, number, boolean]>) {
      const s = newSeeker(north, 'T');
      for (let i = 0; i < 20; i++) stepSeeker(spec2, s, [obsOf(5)], north, DT, { caged: true });
      stepSeeker(spec2, s, [obsOf(5), sun(sunSnr)], north, DT);
      expect(s.mode === 'decoyed').toBe(expectDecoy);
    }
  });

  it('turning past the gimbal limit loses the target', () => {
    const s = newSeeker(north, 'T');
    for (let i = 0; i < 20; i++) stepSeeker(aim9, s, [obsOf(5)], north, DT, { caged: true });
    const side = { x: 1, y: 0, z: 0 }; // the carrier has turned 90 degrees away
    for (let i = 0; i < 5; i++) stepSeeker(aim9, s, [obsOf(5)], side, DT);
    expect(s.mode).toBe('lost');
    expect(s.reason).toBe('gimbal limit');
  });
});

describe('what seekers see of real geometry', () => {
  const target = (pos: { x: number; y: number; z: number }): ReturnType<typeof blankObject> => {
    const o = blankObject('T', sig, pos);
    o.q = qFlying({ x: 0, y: 1, z: 0 });
    return o;
  };
  const env = { los: null, air: null, sunDir: { x: 0, y: -0.9, z: 0.42 } };

  it('the AIM-9L locks a jet from behind and, closer, from the front; the rear-aspect seeker cannot from the front', () => {
    // Seeker at the origin looking north; target flying north (tail towards the seeker) or south (nose towards it).
    const tailOn = target({ x: 0, y: 8000, z: 3000 });
    tailOn.q = qFlying({ x: 0, y: 1, z: 0 });
    const headOn = target({ x: 0, y: 4000, z: 3000 });
    headOn.q = qFlying({ x: 0, y: -1, z: 0 });
    const from = { x: 0, y: 0, z: 3000 };
    expect(observeHeat(aim9, from, tailOn, env).obs.snr).toBeGreaterThan(aim9.acquireSnr);
    expect(observeHeat(aim9, from, headOn, env).obs.snr).toBeGreaterThan(aim9.acquireSnr);
    const r = observeHeat(rear, from, headOn, env).obs;
    expect(r.snr).toBeLessThan(rear.acquireSnr * 0.5);
  });

  it('terrain between them blocks the seeker and says so', () => {
    const terr = hillTerrain(0, 4000, 900, 1500);
    const o = observeHeat(aim9, { x: 0, y: 0, z: 300 }, target({ x: 0, y: 8000, z: 300 }), { ...env, los: terr });
    expect(o.obs.blocked).toBe('terrain');
    expect(o.obs.snr).toBe(0);
  });

  it('a jet flying across a ground radar\'s beam low over the ground hides in the ground echo (the notch); flying at it, it does not', () => {
    const radar = { ...aim9, kind: 'radar' as const, band: 'radar-x' as const, fovDeg: 360, gimbalDeg: 180, refRangeM: 40000, radar: { notchMs: 25, clutterElevDeg: 2, maxRangeM: 150000 } };
    const crossing = target({ x: 0, y: 20000, z: 150 });
    crossing.q = qFlying({ x: 1, y: 0, z: 0 });
    crossing.vel = { x: 200, y: 0, z: 0 };
    const inbound = target({ x: 0, y: 20000, z: 150 });
    inbound.q = qFlying({ x: 0, y: -1, z: 0 });
    inbound.vel = { x: 0, y: -200, z: 0 };
    const from = { x: 0, y: 0, z: 10 };
    expect(observeRadar(radar, from, { x: 0, y: 0, z: 0 }, crossing, env, true).obs.blocked).toBe('notch');
    expect(observeRadar(radar, from, { x: 0, y: 0, z: 0 }, inbound, env, true).obs.blocked).toBeNull();
  });
});

describe('the battlespace', () => {
  it('flies a scripted target exactly on its circle and steps a seeker that follows it, deterministically', () => {
    const run = () => {
      const b = new Battlespace({ los: null, air: null, sunDir: { x: 0, y: -1, z: 0.2 } }, 7);
      b.add({ ...blankObject('drone', sig), name: 'drone', team: 'red', kind: 'target', path: { kind: 'circle', cx: 0, cy: 6000, z: 2000, radiusM: 3000, speedMs: 200, clockwise: true, phaseRad: 0 } });
      b.add({ ...blankObject('me', sig, { x: 0, y: -2000, z: 2000 }), name: 'me', team: 'blue', kind: 'aircraft' });
      const dir = { x: 3000, y: 8000, z: 0 };
      const n = Math.hypot(dir.x, dir.y);
      b.entity('me')!.q = qFlying({ x: dir.x / n, y: dir.y / n, z: 0 });
      const u = b.addSensor({ id: 'seeker', kind: 'heat', spec: aim9, hostId: 'me', targetId: 'drone', everyTicks: 2, caged: true, recage: true });
      for (let i = 0; i < 300; i++) b.step(0.01);
      return { b, u };
    };
    const one = run();
    const two = run();
    const d = one.b.entity('drone')!;
    expect(Math.hypot(d.pos.x, d.pos.y - 6000)).toBeCloseTo(3000, 6);
    expect(Math.hypot(d.vel.x, d.vel.y)).toBeCloseTo(200, 6);
    expect(one.u.state.mode).toBe(two.u.state.mode);
    expect(one.u.state.pointing).toEqual(two.u.state.pointing);
  });
});

/** Body-to-world rotation for a level jet flying along a horizontal unit vector. */
const qFlying = (dir: { x: number; y: number; z: number }) => attitudeFromEuler(Math.atan2(dir.x, dir.y), 0, 0);

describe('the sensor check (Alt+S)', () => {
  it('sets up the jet, a drone circling 5 km ahead, a test radar and a test heat-seeker; the radar sees a jet in the open, the seeker locks the drone, and the panel says so', async () => {
    const { makeSensorCheck, startAirborne, flatRunwayWorld, DRONE_ID, RADAR_ID, SEEKER_ID, syncPlayer } = await import('../src/sim');
    const { sensorPanelLines } = await import('../src/ui/sensorPanel');
    const { parseTarget } = await import('../src/data/targetLoader');
    const { readFileSync } = await import('node:fs');
    const drone = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/drone/target.json', import.meta.url), 'utf8')));
    const runwaySpec = { id: 'x', widthM: 60, ends: [{ id: '10', xM: -1500, yM: 0, elevationM: 40 }, { id: '28', xM: 1500, yM: 0, elevationM: 40 }] as [never, never] };
    const w = flatRunwayWorld(runwaySpec as never, 0);
    const sim = startAirborne(spec, w, { x: 0, y: -15000, altitudeMslM: 1500, headingRad: 0, speedMs: 190, throttle: 0.8 });
    const b = makeSensorCheck({
      env: { los: { heightAt: () => 0, postM: 64 }, air: null, sunDir: { x: -0.55, y: -0.72, z: 0.42 } },
      player: sim.state, playerSignatures: sig, playerStoresRcsM2: 0, radarSite: { x: 0, y: 0, groundM: 40 },
      drone: { signatures: drone.signatures, engine: drone.power, cruiseMs: drone.cruiseMs }, seeker: aim9, groundAt: () => 0,
    });
    expect(b.range('me', DRONE_ID)).toBeLessThan(5000);
    for (let i = 0; i < 200; i++) {
      sim.step({ ...sim.state.lastInput, throttle: 0.8, gearDown: false });
      syncPlayer(b, sim.state, 0);
      b.step(0.01);
    }
    const radar = b.sensors.find((s) => s.id === RADAR_ID)!;
    expect(radar.state.mode).toBe('tracking');
    const lines = sensorPanelLines(b);
    expect(lines[0]).toMatch(/SENSOR CHECK/);
    expect(lines.join('\n')).toMatch(/TRACKING/);
    expect(lines.join('\n')).toMatch(/you look [\d.]+ m2 \(nose-on\)/); // flying north, straight at the radar
    expect(b.sensors.find((s) => s.id === SEEKER_ID)!.state.mode).toBe('tracking');
  });
});
