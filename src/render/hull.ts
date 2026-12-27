import { Box3, Group, Mesh, MeshStandardMaterial, SRGBColorSpace, TextureLoader, type Object3D, type Texture } from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { clamp, float, mix, uniform } from 'three/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';
import type { AircraftSpec } from '../sim';
import { aircraftSkinMaps } from './pbrTextures';

/** Shared weather response uniforms for exterior aircraft airframes (rain wet clearcoat & sheen). */
export const aircraftWeatherUniforms = {
  rain: uniform(0),
};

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
  const wet = clamp(aircraftWeatherUniforms.rain, 0.0, 1.0);
  const upgraded = new Map<MeshStandardMaterial, MeshStandardMaterial | MeshPhysicalNodeMaterial>();
  scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const srcMat = mesh.material as MeshStandardMaterial;
    const cached = upgraded.get(srcMat);
    if (cached) {
      mesh.material = cached;
      return;
    }

    const isGlass = srcMat.transparent || /glass|canopy|wind/i.test(srcMat.name || '');
    const isMetal = (srcMat.metalness ?? 0) >= 0.45;
    let mat: MeshStandardMaterial | MeshPhysicalNodeMaterial = srcMat;

    if (!isGlass) {
      const phys = new MeshPhysicalNodeMaterial({
        name: srcMat.name,
        color: srcMat.color.clone(),
        map: srcMat.map,
        normalMap: srcMat.normalMap,
        normalScale: srcMat.normalScale?.clone(),
        bumpMap: srcMat.bumpMap ?? (!srcMat.normalMap ? skinMaps.bumpMap : null),
        bumpScale: !srcMat.normalMap && !srcMat.bumpMap ? 0.008 : srcMat.bumpScale,
        roughnessMap: srcMat.roughnessMap,
        metalnessMap: srcMat.metalnessMap,
        aoMap: srcMat.aoMap,
        aoMapIntensity: srcMat.aoMapIntensity,
        emissive: srcMat.emissive.clone(),
        emissiveMap: srcMat.emissiveMap,
        emissiveIntensity: srcMat.emissiveIntensity,
        roughness: srcMat.roughness ?? 0.52,
        metalness: srcMat.metalness ?? 0.15,
        side: srcMat.side,
        envMapIntensity: Math.max(srcMat.envMapIntensity ?? 1, isMetal ? 1.3 : 1.05),
        clearcoat: isMetal ? 0.14 : 0.24,
        clearcoatRoughness: isMetal ? 0.34 : 0.30,
      });
      // Wet-rain dielectric water film: boosts clearcoat reflectivity and sharpens specular in rain
      phys.clearcoatNode = mix(float(isMetal ? 0.14 : 0.24), float(0.86), wet);
      phys.clearcoatRoughnessNode = mix(float(isMetal ? 0.34 : 0.30), float(0.08), wet);
      mat = phys;
    } else {
      mat.roughness = Math.min(mat.roughness ?? 0.15, 0.08);
      mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 1, 1.55);
    }

    if (options.envMap) mat.envMap = options.envMap;
    for (const tex of [mat.map, mat.normalMap, mat.metalnessMap, mat.roughnessMap, mat.bumpMap]) {
      if (tex) tex.anisotropy = options.maxAnisotropy;
    }
    mat.needsUpdate = true;
    upgraded.set(srcMat, mat);
    mesh.material = mat;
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
  const updated = new Set<MeshStandardMaterial | MeshPhysicalNodeMaterial>();
  hull.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as MeshStandardMaterial | MeshPhysicalNodeMaterial;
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
