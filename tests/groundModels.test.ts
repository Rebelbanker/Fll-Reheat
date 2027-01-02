import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { groundContent } from '../src/data/ground';
import { bakeLowGeometry } from '../src/render/unitLod';
import { UnitModel, parseModel, readUnitModel } from '../src/render/unitModels';

const DIR = process.env.GROUND_MODELS ?? resolve('content/targets');
const paint = new MeshStandardMaterial({ vertexColors: true });
const meshes = (o: Object3D): Mesh[] => {
  const out: Mesh[] = [];
  o.traverse((c) => { if ((c as Mesh).isMesh) out.push(c as Mesh); });
  return out;
};
const tris = (o: Object3D): number => meshes(o).reduce((n, m) => n + m.geometry.index!.count / 3, 0);

describe('Blender ground vehicles', () => {
  it('each has three versions, each cheaper than the last, and a middle one that a wreck can be made of', async () => {
    const ids = groundContent().types.filter((t) => t.kind !== 'ship').map((t) => t.id);
    for (const id of existsSync(DIR) ? readdirSync(DIR).filter((i) => ids.includes(i) && existsSync(`${DIR}/${i}/${i}.glb`)) : []) {
      const b = readFileSync(`${DIR}/${id}/${id}.glb`);
      const gltf = await parseModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer);
      const model = new UnitModel(readUnitModel(gltf.scene)!);
      const [near, mid, far] = model.versions.map(tris);
      expect(near! > mid! && mid! > far! && far! < 2_000, `${id} ${near} ${mid} ${far}`).toBe(true);
      for (const m of meshes(model.group)) m.material = paint;
      const aerial = model.versions[1]!.getObjectByName('ctl_radar');
      const was = aerial?.rotation.y;
      model.show(1);
      model.turn(0.1);
      if (aerial) expect(aerial.rotation.y, id).not.toBe(was);
      const wreck = bakeLowGeometry(model.group)!;
      expect(wreck.attributes.position!.count / 3, id).toBe(mid);
      wreck.computeBoundingBox();
      expect(wreck.boundingBox!.min.y, id).toBeGreaterThan(-0.15);
    }
  });
});
