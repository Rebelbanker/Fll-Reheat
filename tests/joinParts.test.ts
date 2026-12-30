import { BoxGeometry, Box3, Group, Mesh, MeshBasicMaterial } from 'three';
import { expect, it } from 'vitest';
import { joinParts } from '../src/render/joinParts';

it('draws fixed parts together, in the same places, and leaves named parts alone', () => {
  const paint = new MeshBasicMaterial();
  const root = new Group();
  const tilted = new Group();
  tilted.position.set(5, 0, 0);
  tilted.rotation.z = Math.PI / 2;
  tilted.scale.x = -1;
  const wheel = new Mesh(new BoxGeometry(1, 2, 3), paint);
  wheel.position.set(1, 0, 0);
  tilted.add(wheel);
  const missile = new Mesh(new BoxGeometry(1, 1, 1), paint);
  missile.name = 'missile';
  root.add(new Mesh(new BoxGeometry(2, 2, 2), paint), tilted, missile);
  const before = new Box3().setFromObject(root);
  joinParts(root);
  const meshes: Mesh[] = [];
  root.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
  expect(meshes).toHaveLength(2);
  expect(missile.parent).toBe(root);
  const after = new Box3().setFromObject(root);
  expect(after.min.distanceTo(before.min) + after.max.distanceTo(before.max)).toBeLessThan(1e-6);
  // Every triangle still faces away from its own box, the mirrored one too.
  const p = meshes.find((m) => m !== missile)!.geometry.attributes.position!;
  const n = meshes.find((m) => m !== missile)!.geometry.attributes.normal!;
  for (let i = 0; i < p.count; i += 3) {
    const e = [0, 1, 2].map((k) => p.getComponent(i + 1, k) - p.getComponent(i, k));
    const f = [0, 1, 2].map((k) => p.getComponent(i + 2, k) - p.getComponent(i, k));
    const cross = [e[1]! * f[2]! - e[2]! * f[1]!, e[2]! * f[0]! - e[0]! * f[2]!, e[0]! * f[1]! - e[1]! * f[0]!];
    expect(cross[0]! * n.getX(i) + cross[1]! * n.getY(i) + cross[2]! * n.getZ(i)).toBeGreaterThan(0);
  }
});
