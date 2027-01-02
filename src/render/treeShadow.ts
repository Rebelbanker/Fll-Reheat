import { BufferAttribute, BufferGeometry, DoubleSide, Vector4 } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, distance, float, Fn, length, max,
  mix, modelWorldMatrix, positionGeometry, smoothstep, step, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { newTreeRange, type TreeRange } from './treeMaterial';
import { offsetUnits } from './depthDir';

export const SHADOW_MAX_LENGTH = 6;
export const SHADOW_NO_SUN = 0.02;
export const SHADOW_FULL_SUN = 0.14;
export const SHADOW_DARKNESS = 0.5;
/** How dark a leafless tree's shadow is against a full one's. */
const BARE_SHADOW = 0.4;

export interface TreeShadowSun {
  dirX: number;
  dirZ: number;
  lengthPerM: number;
  strength: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function treeShadowSun(sun: { x: number; y: number; z: number }, sunVisible: number): TreeShadowSun {
  const horizontal = Math.hypot(sun.x, sun.z);
  const dirX = horizontal > 1e-6 ? -sun.x / horizontal : 0;
  const dirZ = horizontal > 1e-6 ? -sun.z / horizontal : 1;
  const lengthPerM = Math.min(SHADOW_MAX_LENGTH, horizontal / Math.max(sun.y, 1e-3));
  const strength = smooth(SHADOW_NO_SUN, SHADOW_FULL_SUN, sun.y) * Math.min(1, Math.max(0, sunVisible));
  return { dirX, dirZ, lengthPerM, strength };
}

export const treeShadowLength = (heightM: number, s: TreeShadowSun): number => heightM * s.lengthPerM;

export function shadowQuad(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
  g.computeBoundingSphere();
  return g;
}

export type TreeShadowMaterial = NodeMaterial & {
  uniforms: { uTS: { value: Vector4 }; uTreeRange: TreeRange };
};

/**
 * TSL material for instanced ground-projected tree shadows.
 * Reads `aTreePose` (xyz batch-local tree foot, w height m) and `aSlope` (xy ground rise/m, z crown width m, below zero for a tree without leaves, whose shadow is thinner).
 */
export function treeShadowMaterial(
  level: 0 | 1 = 0,
  uTS: { value: Vector4 } = { value: new Vector4(0, 1, 1, 0) },
  range: TreeRange = newTreeRange(),
): TreeShadowMaterial {
  const uTSNode = uniform(uTS.value);
  const uRangeNode = uniform(range.value);

  const aTreePose = attribute('aTreePose', 'vec4');
  const aSlope = attribute('aSlope', 'vec3');
  const vLoc = varying(vec2(0, 0), 'vTreeShLoc');
  const vSize = varying(vec2(1, 1), 'vTreeShSize');
  const vFade = varying(float(0), 'vTreeShFade');

  const mat = new NodeMaterial() as TreeShadowMaterial;
  mat.side = DoubleSide;
  mat.transparent = true;
  mat.depthWrite = false;
  mat.depthTest = true;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -2;
  mat.polygonOffsetUnits = offsetUnits(-2);
  mat.fog = false;
  mat.uniforms = { uTS, uTreeRange: range };

  mat.onBeforeRender = () => {
    uTSNode.value.copy(uTS.value);
    uRangeNode.value.copy(range.value);
  };

  mat.vertexNode = Fn(() => {
    const h = aTreePose.w;
    const w = abs(aSlope.z);
    const r = w.mul(0.5);
    const len = max(h.mul(uTSNode.z), r);
    const base = aTreePose.xyz;
    const u = mix(r.mul(-1.15), len.add(r.mul(0.3)), positionGeometry.x);
    const v = positionGeometry.y.mul(r).mul(1.2);
    const d = uTSNode.xy;
    const p = d.mul(u).add(vec2(d.y.negate(), d.x).mul(v));
    const local = vec3(base.x.add(p.x), base.y.add(0.52).add(aSlope.x.mul(p.x)).add(aSlope.y.mul(p.y)), base.z.add(p.y));
    const world = modelWorldMatrix.mul(vec4(local, 1.0));
    const baseWorld = modelWorldMatrix.mul(vec4(base, 1.0));
    const dist = distance(baseWorld.xz, cameraPosition.xz);
    const s = smoothstep(uRangeNode.x, uRangeNode.y, dist);
    const presence = level === 1
      ? s.mul(float(1.0).sub(smoothstep(uRangeNode.z, uRangeNode.w, dist)))
      : float(1.0).sub(s);
    vFade.assign(uTSNode.w.mul(presence).mul(mix(1.0, BARE_SHADOW, step(aSlope.z, 0.0))));
    vLoc.assign(vec2(u, v));
    vSize.assign(vec2(r, len));
    return cameraProjectionMatrix.mul(cameraViewMatrix).mul(world);
  })();

  mat.fragmentNode = Fn(() => {
    Discard(vFade.lessThanEqual(0.003));
    const r = vSize.x;
    const len = vSize.y;
    const circ = float(1.0).sub(smoothstep(r.mul(0.55), r, length(vLoc)));
    const t = clamp(vLoc.x.div(len), 0.0, 1.0);
    const halfW = mix(r, r.mul(0.12), t);
    const streak = float(1.0).sub(smoothstep(halfW.mul(0.45), halfW, abs(vLoc.y)))
      .mul(step(0.0, vLoc.x))
      .mul(float(1.0).sub(smoothstep(0.7, 1.0, t)))
      .mul(mix(1.0, 0.8, t));
    const a = max(circ, streak).mul(vFade).mul(SHADOW_DARKNESS);
    Discard(a.lessThanEqual(0.003));
    return vec4(0.008, 0.012, 0.014, a);
  })();

  return mat;
}

export function setTreeShadowSun(material: TreeShadowMaterial, s: TreeShadowSun): void {
  material.uniforms.uTS.value.set(s.dirX, s.dirZ, s.lengthPerM, s.strength);
}
