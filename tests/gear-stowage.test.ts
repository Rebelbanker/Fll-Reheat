import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { makeGear } from '../src/render/aircraftModel';
import { loadSpec } from './helpers';

const spec = loadSpec();

// The supplied model has no gear bays, so the stowed gear can only be judged against its skin. Everything below places the
// model exactly as src/render/hull.ts does, then shoots a ray in from the side at each point of the folded gear to find where
// the skin is at that height and distance along the fuselage.
const glb = readFileSync(new URL('../content/aircraft/tsr2/tsr2.glb', import.meta.url));
const jl = glb.readUInt32LE(12);
const j = JSON.parse(glb.subarray(20, 20 + jl).toString('utf8'));
const bin = glb.subarray(20 + jl + 8);
const prim = j.meshes[0].primitives[0];
const acc = (i: number) => { const a = j.accessors[i]; const bv = j.bufferViews[a.bufferView]; return { a, bv, off: (bv.byteOffset ?? 0) + (a.byteOffset ?? 0) }; };
const pa = acc(prim.attributes.POSITION);
const raw = new Float32Array(pa.a.count * 3);
const stride = pa.bv.byteStride ?? 12;
for (let i = 0; i < pa.a.count; i++) for (let k = 0; k < 3; k++) raw[i * 3 + k] = bin.readFloatLE(pa.off + i * stride + k * 4);
const ia = acc(prim.indices);
const idx = ia.a.componentType === 5125 ? new Uint32Array(ia.a.count) : new Uint16Array(ia.a.count);
for (let i = 0; i < ia.a.count; i++) idx[i] = ia.a.componentType === 5125 ? bin.readUInt32LE(ia.off + i * 4) : bin.readUInt16LE(ia.off + i * 2);
// Place it as hull.ts does (yaw 180, scale to length, nose 12.1 ahead of the CG, top 3.6 above it), in body coordinates x = right, y = up, z = forward.
let minZ = 1e9, maxZ = -1e9; for (let i = 0; i < raw.length; i += 3) { minZ = Math.min(minZ, raw[i + 2]!); maxZ = Math.max(maxZ, raw[i + 2]!); }
const s = spec.geometry.lengthM / (maxZ - minZ);
let mnx = 1e9, mxx = -1e9, mxy = -1e9, mnz = 1e9;
for (let i = 0; i < raw.length; i += 3) { const x = -raw[i]! * s, y = raw[i + 1]! * s, z = -raw[i + 2]! * s; mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mxy = Math.max(mxy, y); mnz = Math.min(mnz, z); }
const ox = -(mnx + mxx) / 2, oy = spec.visual!.topAboveCgM - mxy, oz = -spec.visual!.noseToCgM - mnz;
const pos = new Float32Array(raw.length);
for (let i = 0; i < raw.length; i += 3) {
  const mx = -raw[i]! * s + ox, my = raw[i + 1]! * s + oy, mz = -raw[i + 2]! * s + oz; // model axes: x right, y up, z aft
  pos[i] = mx; pos[i + 1] = my; pos[i + 2] = -mz; // body: x right, y up, z forward
}
const g = new BufferGeometry();
g.setAttribute('position', new BufferAttribute(pos, 3));
g.setIndex(new BufferAttribute(idx, 1));
g.computeBoundingBox(); g.computeBoundingSphere();
const hull = new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }));
hull.updateMatrixWorld(true);
const ray = new Raycaster();
(ray as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
const cache = new Map<string, number>();
/** Distance of the skin from the centreline at this forward position and height, looking in from the right. */
const skin = (fx: number, up: number): number => {
  const key = `${Math.round(fx * 20)}_${Math.round(up * 20)}`;
  const c = cache.get(key); if (c !== undefined) return c;
  ray.set(new Vector3(4, up, fx), new Vector3(-1, 0, 0));
  const hit = ray.intersectObject(hull, false)[0];
  const v = hit ? hit.point.x : 0;
  cache.set(key, v); return v;
};



/** How far the folded gear sticks out beyond the skin (metres; negative = inside), worst point, for one unit at one stage of the fold. */
function worstOvershoot(unitName: string, retract: number): number {
  const u = spec.gear.units.find((x) => x.name === unitName)!;
  const rig = makeGear(u);
  rig.update(0.2, retract, 0);
  rig.group.updateMatrixWorld(true);
  const v = new Vector3();
  let worst = -9;
  rig.group.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const p = o.geometry.attributes.position!;
    for (let i = 0; i < p.count; i += 3) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      const fx = -v.z, up = v.y;
      if (up < -2.2) continue; // below the belly of the model, nothing to compare with
      const sk = skin(fx, up);
      if (sk === 0) continue;
      worst = Math.max(worst, Math.abs(v.x) - sk);
    }
  });
  return worst;
}

describe('TSR-2 landing gear stowage', () => {
  it('has the folded main legs and bogies inside the skin of the supplied model', () => {
    expect(worstOvershoot('main-left', 0.96)).toBeLessThan(0.05);
    expect(worstOvershoot('main-right', 0.96)).toBeLessThan(0.05);
  });

  it('has the folded nose gear inside the skin of the supplied model', () => {
    expect(worstOvershoot('nose', 0.96)).toBeLessThan(0.05);
  });

  it('shows the main gear outside the skin when it is down (so the check above can tell the two apart)', () => {
    expect(worstOvershoot('main-left', 0)).toBeGreaterThan(0.5);
  });
});
