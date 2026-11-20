import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Box3, Vector3 } from 'three';
import { buildAircraftModel } from '../src/render/aircraftModel';
import { AIM9L, makeAim9L, makeStore } from '../src/render/sidewinder';
import { resolveLoadout, storesToDraw } from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { loadSpec } from './helpers';

const spec = loadSpec();
// Since W0 the wingtip Sidewinders come from the default loadout (two AIM-9L on the wingtip rails), not from a fixed drawing list.
const stores = storesToDraw(resolveLoadout(spec.loadouts![0]!, spec.stations!, weaponLibrary()));

// The supplied model's vertices, placed exactly as src/render/hull.ts does (yaw 180, scaled to the length, nose 12.1 m ahead of
// the centre of gravity, fin tip 3.6 m above it), in the aircraft model's axes: x right, y up, nose towards -z.
function hullVertices(): Vector3[] {
  const glb = readFileSync(new URL('../content/aircraft/tsr2/tsr2.glb', import.meta.url));
  const jl = glb.readUInt32LE(12);
  const j = JSON.parse(glb.subarray(20, 20 + jl).toString('utf8'));
  const bin = glb.subarray(20 + jl + 8);
  const a = j.accessors[j.meshes[0].primitives[0].attributes.POSITION];
  const bv = j.bufferViews[a.bufferView];
  const off = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const raw: Vector3[] = [];
  for (let i = 0; i < a.count; i++) raw.push(new Vector3(bin.readFloatLE(off + i * stride), bin.readFloatLE(off + i * stride + 4), bin.readFloatLE(off + i * stride + 8)));
  const turned = raw.map((v) => new Vector3(-v.x, v.y, -v.z)); // yaw 180
  const box = new Box3().setFromPoints(turned);
  const s = spec.geometry.lengthM / (box.max.z - box.min.z);
  const scaled = turned.map((v) => v.multiplyScalar(s));
  const b2 = new Box3().setFromPoints(scaled);
  const o = new Vector3(-(b2.min.x + b2.max.x) / 2, spec.visual!.topAboveCgM - b2.max.y, -spec.visual!.noseToCgM - b2.min.z);
  return scaled.map((v) => v.add(o));
}

describe('wingtip AIM-9L Sidewinders (Build 12, from the loadout since W0)', () => {
  it('are in the default loadout: one on each wing, mirrored', () => {
    expect(stores).toHaveLength(2);
    const [l, r] = [stores.find((s) => s.mountM[1] < 0)!, stores.find((s) => s.mountM[1] > 0)!];
    expect(l.mountM[0]).toBeCloseTo(r.mountM[0], 6);
    expect(l.mountM[2]).toBeCloseTo(r.mountM[2], 6);
    expect(l.mountM[1]).toBeCloseTo(-r.mountM[1], 6);
    expect(spec.loadouts![0]!.id).toBe('sidewinders');
  });

  it('are drawn at the published size: 2.87 m long, 127 mm body, 0.63 m rear-wing span', () => {
    const box = new Box3().setFromObject(makeAim9L());
    const size = box.getSize(new Vector3());
    expect(Math.abs(size.x - AIM9L.lengthM)).toBeLessThan(0.03);
    expect(Math.abs(size.y - AIM9L.finSpanM)).toBeLessThan(0.01);
    expect(Math.abs(size.z - AIM9L.finSpanM)).toBeLessThan(0.01);
  });

  it('are added to the aircraft model, with or without the supplied hull', () => {
    const model = buildAircraftModel(spec, undefined, stores);
    const names = new Set<string>();
    model.root.traverse((o) => names.add(o.name));
    for (const s of stores) expect(names.has(s.name)).toBe(true);
  });

  it('hang from the rail touching the real wingtip, and nothing of the missile is inside the wing', () => {
    const hull = hullVertices();
    const tipRight = Math.max(...hull.map((v) => v.x));
    for (const st of stores) {
      const right = st.mountM[1] > 0;
      const g = makeStore(st);
      g.position.set(st.mountM[1], -st.mountM[2], -st.mountM[0]);
      g.updateMatrixWorld(true);
      const inv = g.children[0]!.matrixWorld.clone().invert(); // the missile's own frame: x forward, y up, z right
      const R = AIM9L.diameterM / 2;
      const L = AIM9L.lengthM;
      const half = AIM9L.finSpanM / 2;
      let inBody = 0, inRearFins = 0, inCanards = 0, inRail = 0;
      for (const v of hull) {
        const p = v.clone().applyMatrix4(inv);
        const d = L / 2 - p.x; // distance back from the nose
        const radial = Math.hypot(p.y, p.z);
        if (d > 0 && d < L && radial < R) inBody++;
        const onFinPlane = Math.min(Math.abs(p.y), Math.abs(p.z)) < 0.015 && radial > R;
        if (onFinPlane && d > 2.14 && d < 2.8 && radial < half) inRearFins++;
        if (onFinPlane && d > 0.6 && d < 0.9 && radial < AIM9L.canardSpanM / 2) inCanards++;
        const inboardSide = right ? p.z < -R && p.z > -R - 0.04 : p.z > R && p.z < R + 0.04;
        if (inboardSide && d > 1.0 && d < 2.15 && Math.abs(p.y) < 0.085) inRail++;
      }
      expect(inBody).toBe(0);
      expect(inRearFins).toBe(0);
      expect(inCanards).toBe(0);
      expect(inRail).toBeLessThan(25); // the rail plate only just touches the tip's outermost edge
      // The inner face of the rail plate is within 2 cm of the real wingtip edge.
      const plateInner = Math.abs(st.mountM[1]) - (R + 0.04);
      expect(Math.abs(plateInner - tipRight)).toBeLessThan(0.02);
    }
  });

  it('stay well clear of the runway with the gear down and the struts fully compressed', () => {
    const main = spec.gear.units.find((u) => u.name === 'main-left')!;
    const groundBelowCg = main.attachM[2] + main.freeLengthM - main.strokeM;
    for (const st of stores) {
      const lowestPoint = st.mountM[2] + AIM9L.finSpanM / 2; // the lower rear fin tip
      expect(groundBelowCg - lowestPoint).toBeGreaterThan(1.0);
    }
  });
});
