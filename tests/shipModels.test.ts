import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { Box3, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { groundContent } from '../src/data/ground';
import { readUnitModel, unzip } from '../src/render/unitModels';
import { gunOf } from '../src/sim/combat/navalGuns';

it('every ship has a model of the size the game gives it, and its guns stand on it', async () => {
  const ships = groundContent().types.filter((t) => t.kind === 'ship' && existsSync(`content/targets/${t.id}/${t.id}.glb`));
  expect(ships.length).toBe(readdirSync('content/targets').filter((d) => /^(ship|civ)-/.test(d)).length);
  for (const t of ships) {
    const b = readFileSync(`content/targets/${t.id}/${t.id}.glb`);
    const file = readUnitModel((await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await unzip(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer), '')).scene)!;
    expect(file.versions.length, t.id).toBe(4);
    for (const v of file.versions) expect(Math.abs(new Box3().setFromObject(v).getSize(new Vector3()).z / t.sizeM[0] - 1), t.id).toBeLessThan(0.05);
    for (const side of [-1, 1]) {
      const g = gunOf(t.id, 'ciws', 1, side);
      if (g) expect(g[1] * side, t.id).toBeGreaterThanOrEqual(0);
      if (g) expect(Math.abs(g[0]), t.id).toBeLessThan(t.sizeM[0] / 2);
    }
  }
});
