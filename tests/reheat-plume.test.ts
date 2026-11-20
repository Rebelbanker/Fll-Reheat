import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EXHAUST_RADIUS_M, PLUME_LENGTH_FULL_M, plumeExpansion, plumeLengthM } from '../src/render/reheatPlume';
import { loadSpec } from './helpers';

const spec = loadSpec();

describe('reheat plume: how it changes', () => {
  it('is its normal shape at sea level and swells as the air thins, up to a limit', () => {
    expect(plumeExpansion(1)).toBeCloseTo(1, 6);
    let last = 1;
    for (const delta of [0.8, 0.6, 0.4, 0.26, 0.12, 0.05]) {
      const e = plumeExpansion(delta);
      expect(e).toBeGreaterThanOrEqual(last);
      last = e;
    }
    expect(plumeExpansion(0.26)).toBeGreaterThan(1.2); // about 10,000 m
    expect(plumeExpansion(0.001)).toBeLessThanOrEqual(1.5);
  });

  it('is longest in full reheat, short when only just lit, and longer at height', () => {
    expect(plumeLengthM(1, 1)).toBeCloseTo(PLUME_LENGTH_FULL_M, 6);
    expect(plumeLengthM(0.05, 1)).toBeLessThan(0.45 * PLUME_LENGTH_FULL_M);
    let last = 0;
    for (const r of [0.05, 0.25, 0.5, 0.75, 1]) {
      const l = plumeLengthM(r, 1);
      expect(l).toBeGreaterThan(last);
      last = l;
    }
    expect(plumeLengthM(1, plumeExpansion(0.26))).toBeGreaterThan(1.4 * plumeLengthM(1, 1));
  });
});

// The flames must start at the model's real nozzle rings. Place the model exactly as src/render/hull.ts does, then look at its vertices round each
// engine's exit point. (Same fit as tests/gear-stowage.test.ts; body axes here: x right, y up, z forward.)
const glb = readFileSync(new URL('../content/aircraft/tsr2/tsr2.glb', import.meta.url));
const jl = glb.readUInt32LE(12);
const j = JSON.parse(glb.subarray(20, 20 + jl).toString('utf8'));
const bin = glb.subarray(20 + jl + 8);
const pa = j.accessors[j.meshes[0].primitives[0].attributes.POSITION];
const bv = j.bufferViews[pa.bufferView];
const off = (bv.byteOffset ?? 0) + (pa.byteOffset ?? 0);
const stride = bv.byteStride ?? 12;
const raw = new Float32Array(pa.count * 3);
for (let i = 0; i < pa.count; i++) for (let k = 0; k < 3; k++) raw[i * 3 + k] = bin.readFloatLE(off + i * stride + k * 4);
let minZ = 1e9, maxZ = -1e9;
for (let i = 0; i < raw.length; i += 3) { minZ = Math.min(minZ, raw[i + 2]!); maxZ = Math.max(maxZ, raw[i + 2]!); }
const scale = spec.geometry.lengthM / (maxZ - minZ);
let mnx = 1e9, mxx = -1e9, mxy = -1e9, mnz = 1e9;
for (let i = 0; i < raw.length; i += 3) {
  const x = -raw[i]! * scale, y = raw[i + 1]! * scale, z = -raw[i + 2]! * scale;
  mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mxy = Math.max(mxy, y); mnz = Math.min(mnz, z);
}
const ox = -(mnx + mxx) / 2, oy = spec.visual!.topAboveCgM - mxy, oz = -spec.visual!.noseToCgM - mnz;
const verts: Array<[number, number, number]> = [];
for (let i = 0; i < raw.length; i += 3) verts.push([-raw[i]! * scale + ox, raw[i + 1]! * scale + oy, -(-raw[i + 2]! * scale + oz)]);

describe('reheat plume: placement on the supplied model', () => {
  const exits = spec.visual!.exhaustM;
  const radius = spec.visual!.exhaustRadiusM ?? DEFAULT_EXHAUST_RADIUS_M;

  it('has one flame per engine, level and mirrored about the centreline', () => {
    expect(exits).toHaveLength(spec.propulsion.engineCount);
    expect(exits[0]![1]).toBeCloseTo(-exits[1]![1], 6);
    expect(exits[0]![0]).toBeCloseTo(exits[1]![0], 6);
    expect(exits[0]![2]).toBeCloseTo(exits[1]![2], 6);
  });

  it('starts each flame in the middle of a ring of the model: the rim is all round it, at the exit plane, and the flame is a little narrower than the rim', () => {
    for (const [fwd, right, down] of exits) {
      const cx = right, cy = -down, cz = fwd; // body axes: x right, y up, z forward (aft is negative)
      // Vertices in a thin slab at the exit plane that sit at about the rim radius: there must be a good ring of them, all round.
      const ring = verts.filter(([x, y, z]) => Math.abs(z - cz) < 0.12 && Math.abs(Math.hypot(x - cx, y - cy) - 0.74) < 0.1 && Math.abs(x) > 0.12);
      expect(ring.length).toBeGreaterThan(80);
      // Round the full circle (eight sectors), apart from the side where the two rings meet at the centreline.
      const sectors = new Set(ring.map(([x, y]) => Math.floor(((Math.atan2(y - cy, x - cx) + Math.PI) / (2 * Math.PI)) * 8)));
      expect(sectors.size).toBeGreaterThanOrEqual(6);
      // The rim's mean radius is the nozzle: the flame sits inside it.
      const meanR = ring.reduce((a, [x, y]) => a + Math.hypot(x - cx, y - cy), 0) / ring.length;
      expect(radius).toBeLessThan(meanR + 0.02);
      expect(radius).toBeGreaterThan(meanR - 0.15);
    }
  });

  it('has nothing of the airframe in the way of the first few metres of flame', () => {
    for (const [fwd, right, down] of exits) {
      const cx = right, cy = -down, cz = fwd;
      const inTheWay = verts.filter(([x, y, z]) => z < cz - 0.15 && z > cz - 6 && Math.hypot(x - cx, y - cy) < radius * 0.9);
      expect(inTheWay.length).toBe(0);
    }
  });
});
