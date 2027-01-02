import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Box3, type Mesh, type Object3D, Texture, TextureLoader, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { aircraftLibrary } from '../src/data/aircraft';
import { parseModel, readUnitModel, UnitModel } from '../src/render/unitModels';

const DIR = resolve('content/aircraft');
// Pictures cannot be read without a browser, and this test is about shapes.
(globalThis as { self?: unknown }).self ??= globalThis;
TextureLoader.prototype.load = ((_url: string, done?: (t: Texture) => void) => { const t = new Texture(); done?.(t); return t; }) as never;

const triangles = (o: Object3D): number => {
  let n = 0;
  o.traverse((c) => { const g = (c as Mesh).geometry; if (g) n += (g.index?.count ?? g.attributes.position!.count) / 3; });
  return n;
};

describe('Blender aircraft', () => {
  it('have the real size, a nozzle for every engine, and ever simpler versions', async () => {
    for (const [id, spec] of aircraftLibrary()) {
      const path = `${DIR}/${id}/${id}.glb`;
      if (!existsSync(path)) continue;
      const b = readFileSync(path);
      const model = new UnitModel(readUnitModel((await parseModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer)).scene)!);
      const counts = model.versions.map(triangles);
      expect(counts.every((n, i) => i === 0 || n < counts[i - 1]!), `${id} ${counts}`).toBe(true);
      const size = new Box3().setFromObject(model.versions[2]!).getSize(new Vector3());
      // Swing wings stand at mid-sweep, and published lengths differ by the nose probe.
      const swings = model.versions[0]!.getObjectByName('swing_l') !== undefined;
      expect(Math.abs(size.z / spec.geometry.lengthM - 1), `${id} length ${size.z}`).toBeLessThan(0.08);
      if (!swings) expect(Math.abs(size.x / spec.geometry.spanM - 1), `${id} span ${size.x}`).toBeLessThan(0.05);
      if (spec.propulsion.engineCount && model.at('at_nozzle').length) expect(model.at('at_nozzle').length, id).toBeGreaterThanOrEqual(spec.propulsion.engineCount);
    }
  });
});
