import { Box3, Group, Mesh, MeshStandardMaterial, SRGBColorSpace, TextureLoader, type Object3D, type Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';
import type { AircraftSpec } from '../sim';
import { aircraftSkinMaps } from './pbrTextures';

// The aircraft's 3D body (fuselage, wings, fin, tail) comes from a model file supplied by Alex. Everything that moves
// (landing gear, afterburner flames) is still built in code and attached around it by aircraftModel.ts.
//
// The model file has no idea how big it is or where the centre of gravity is, so aircraft.json's "visual" block says:
// turn it this much, scale it so its length matches the real aircraft, and slide it so the nose is noseToCgM ahead of
// the centre of gravity and the fin tip is topAboveCgM above it. Model axes here: x right, y up, -z forward.

export interface HullOptions {
  /** Optional static envMap; leave unset to inherit live `scene.environment`. */
  envMap?: Texture | null;
  maxAnisotropy: number;
}

export async function loadHull(url: string, spec: AircraftSpec, options: HullOptions): Promise<Object3D> {
  const buffer = await loadBinary(url, '3D model');
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  return fitHull(gltf.scene, spec, options);
}

export function fitHull(scene: Object3D, spec: AircraftSpec, options: HullOptions): Object3D {
  const visual = spec.visual;
  if (!visual) throw new Error('This aircraft file has no "visual" section, so there is no model to place.');

  const fitted = new Group();
  fitted.add(scene);

  scene.rotation.y = (visual.yawDeg * Math.PI) / 180;
  scene.updateMatrixWorld(true);
  const raw = new Box3().setFromObject(scene);
  const scale = spec.geometry.lengthM / (raw.max.z - raw.min.z);
  scene.scale.setScalar(scale);
  scene.updateMatrixWorld(true);
  const box = new Box3().setFromObject(scene);
  scene.position.set(-(box.min.x + box.max.x) / 2, visual.topAboveCgM - box.max.y, -visual.noseToCgM - box.min.z);

  const skinMaps = aircraftSkinMaps();
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as MeshStandardMaterial;
    if (options.envMap) mat.envMap = options.envMap;
    // Enhance PBR specular depth & subtle riveted panel micro-relief on GLB hulls lacking bespoke normal maps
    const isGlass = mat.transparent || /glass|canopy|wind/i.test(mat.name || '');
    if (!mat.normalMap && !mat.bumpMap && !isGlass) {
      mat.bumpMap = skinMaps.bumpMap;
      mat.bumpScale = 0.008;
    }
    if (isGlass) {
      mat.roughness = Math.min(mat.roughness ?? 0.15, 0.08);
      mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.55);
    } else if ((mat.metalness ?? 0) >= 0.45) {
      mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.3);
    } else {
      mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.05);
    }
    for (const tex of [mat.map, mat.normalMap, mat.metalnessMap, mat.roughnessMap, mat.bumpMap]) {
      if (tex) tex.anisotropy = options.maxAnisotropy;
    }
    mat.needsUpdate = true;
  });
  return fitted;
}

/** Swap alternate squadron skin diffuse textures onto matching GLB material names (e.g. `fuselage.jpg`, `wings.jpg`). */
export async function applyHullSkin(hull: Object3D, skinTextures: Record<string, string>, maxAnisotropy = 4): Promise<void> {
  const entries = Object.entries(skinTextures);
  if (entries.length === 0) return;
  const loader = new TextureLoader();
  const loaded = new Map<string, Texture>();
  await Promise.all(
    entries.map(async ([name, url]) => {
      try {
        const tex = await loader.loadAsync(url);
        tex.flipY = false; // glTF UV convention
        tex.colorSpace = SRGBColorSpace;
        tex.anisotropy = maxAnisotropy;
        tex.needsUpdate = true;
        loaded.set(name.toLowerCase(), tex);
      } catch (err) {
        console.warn(`Could not load skin texture "${name}":`, err);
      }
    }),
  );
  const updated = new Set<MeshStandardMaterial>();
  hull.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as MeshStandardMaterial;
    if (updated.has(mat)) return;
    const hit = loaded.get((mat.name || '').toLowerCase());
    if (hit) {
      if (mat.map && mat.map !== hit) mat.map.dispose();
      mat.map = hit;
      mat.needsUpdate = true;
      updated.add(mat);
    }
  });
}
