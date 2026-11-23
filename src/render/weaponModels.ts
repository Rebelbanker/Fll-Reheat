import { Box3, Group, Mesh, MeshStandardMaterial, Vector3, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';

// Optional bundled 3D .glb weapon models sitting inside content/weapons/<weaponId>/model.glb
// (e.g. converted from Strike Fighters 2 weapon .LODs). Loaded once at startup and cloned by
// sidewinder.ts / combatView.ts whenever an aircraft carries or launches that weapon.

const weaponModelUrls = import.meta.glob('../../content/weapons/*/model.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

const templates = new Map<string, Object3D>();

/** Load every bundled 3D weapon .glb once at startup (safe no-op in headless tests). */
export async function preloadWeaponModels(maxAnisotropy = 4): Promise<void> {
  const loader = new GLTFLoader();
  await Promise.all(
    Object.entries(weaponModelUrls).map(async ([path, url]) => {
      const id = path.split('/').slice(-2, -1)[0];
      if (!id || templates.has(id)) return;
      try {
        const buf = await loadBinary(url, `weapon 3D model (${id})`);
        const gltf = await loader.parseAsync(buf, '');
        gltf.scene.traverse((o) => {
          const m = o as Mesh;
          if (!m.isMesh) return;
          const mat = m.material as MeshStandardMaterial;
          if (mat.map) mat.map.anisotropy = maxAnisotropy;
          mat.roughness = Math.max(mat.roughness ?? 0.55, 0.45);
          mat.needsUpdate = true;
        });
        templates.set(id, gltf.scene);
      } catch (err) {
        console.warn(`Could not load 3D weapon model for "${id}":`, err);
      }
    }),
  );
}

/**
 * Clone a loaded 3D weapon model scaled uniformly to `lengthM` (nose along -z, x right, y up),
 * or return null if this weapon uses its procedural fallback mesh.
 */
export function cloneWeaponModel(weaponId: string, lengthM?: number): Group | null {
  const tpl = templates.get(weaponId);
  if (!tpl) return null;
  const g = new Group();
  const clone = tpl.clone(true);
  if (lengthM && lengthM > 0.2) {
    const box = new Box3().setFromObject(clone);
    const sz = box.getSize(new Vector3());
    if (sz.z > 0.1) clone.scale.setScalar(lengthM / sz.z);
  }
  g.add(clone);
  return g;
}
