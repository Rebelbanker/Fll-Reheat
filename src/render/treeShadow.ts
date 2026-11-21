import { BufferAttribute, BufferGeometry, DoubleSide, ShaderMaterial, Vector4 } from 'three';
import { newTreeRange, type TreeRange } from './treeMaterial';

// Tree shadows on the ground.
//
// The ground is a satellite photo, an unlit picture that cannot take a real shadow, so a forest used to throw none: trees stood on the photo like
// models on a printed map. Each tree now draws its own soft shadow, a flat shape on the ground running away from the sun: a round patch under the
// crown and, behind it, a tapering streak as long as the tree is tall times the cotangent of the sun's height. It is drawn from the same instance
// data as the tree (position, height, crown width), so it costs one extra quad per tree and nothing to place.
//
// The shadow lies on a plane tilted to the slope at the tree's foot (a per-tree slope), so on a hillside it follows the ground instead of floating
// or sinking. It fades out at the far edge of the forest range, with a low or hidden sun, and under cloud.

/** The longest a shadow gets, in tree heights (the sun is never treated as lower than about 9 degrees for this: beyond that, shadows are lost in the haze anyway). */
export const SHADOW_MAX_LENGTH = 6;
/** Below this sun height (sine of the elevation) there is no shadow; between it and SHADOW_FULL_SUN it fades in. */
export const SHADOW_NO_SUN = 0.02;
export const SHADOW_FULL_SUN = 0.14;
/** How dark a shadow is at most (alpha of black), in full sun. */
export const SHADOW_DARKNESS = 0.5;

export interface TreeShadowSun {
  /** Unit horizontal direction the shadow falls (three.js x east, z south). */
  dirX: number;
  dirZ: number;
  /** Shadow length per metre of tree height (cotangent of the sun's elevation, limited). */
  lengthPerM: number;
  /** 0..1 how strongly shadows show now (sun height and the cloud in front of it). */
  strength: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The shadow's direction, length and strength for a sun (unit vector towards it, three.js axes) and the share of its light that reaches the ground (0..1). */
export function treeShadowSun(sun: { x: number; y: number; z: number }, sunVisible: number): TreeShadowSun {
  const horizontal = Math.hypot(sun.x, sun.z);
  const dirX = horizontal > 1e-6 ? -sun.x / horizontal : 0;
  const dirZ = horizontal > 1e-6 ? -sun.z / horizontal : 1;
  const lengthPerM = Math.min(SHADOW_MAX_LENGTH, horizontal / Math.max(sun.y, 1e-3));
  const strength = smooth(SHADOW_NO_SUN, SHADOW_FULL_SUN, sun.y) * Math.min(1, Math.max(0, sunVisible));
  return { dirX, dirZ, lengthPerM, strength };
}

/** Length in metres of the shadow of a tree this tall. */
export const treeShadowLength = (heightM: number, s: TreeShadowSun): number => heightM * s.lengthPerM;

/** A unit quad: x 0..1 along the shadow, y -1..1 across it (the shader turns this into metres). */
export function shadowQuad(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  g.setIndex(new BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
  g.computeBoundingSphere();
  return g;
}

/** A shadow is drawn as far as its own tree is (the shared fade range, see treeMaterial.ts), faded over the last part. */

export const SHADOW_VERT = /* glsl */ `
uniform vec4 uTS;      // x,y: unit direction the shadow falls (three x, z); z: length per metre of height; w: strength 0..1
uniform vec4 uTreeRange; // the trees' fade distances: near level out, far level in (x, y); far level out (z, w)
attribute vec2 aSlope; // ground rise per metre towards +x (east) and +z (south) at the tree's foot
varying vec2 vLoc;
varying vec2 vSize;    // crown radius and shadow length, metres
varying float vFade;
void main() {
  float h = instanceMatrix[1][1];
  float w = length(instanceMatrix[0].xyz);
  float r = 0.5 * w;
  float len = max(h * uTS.z, r);
  vec3 base = instanceMatrix[3].xyz;
  float u = mix(-r * 1.15, len + r * 0.3, position.x);
  float v = position.y * r * 1.2;
  vec2 d = uTS.xy;
  vec2 p = d * u + vec2(-d.y, d.x) * v;
  vec3 local = vec3(base.x + p.x, base.y + 0.52 + aSlope.x * p.x + aSlope.y * p.y, base.z + p.y);
  vec4 world = modelMatrix * vec4(local, 1.0);
  gl_Position = projectionMatrix * viewMatrix * world;
  // The shadow fades with its tree: the near level's shadows go out where the far level's come in, so the overlap is not twice as dark.
  float dist = distance((modelMatrix * vec4(base, 1.0)).xz, cameraPosition.xz);
  float s = smoothstep(uTreeRange.x, uTreeRange.y, dist);
  #ifdef TREE_FAR
    float presence = s * (1.0 - smoothstep(uTreeRange.z, uTreeRange.w, dist));
  #else
    float presence = 1.0 - s;
  #endif
  vFade = uTS.w * presence;
  vLoc = vec2(u, v);
  vSize = vec2(r, len);
}`;

export const SHADOW_FRAG = /* glsl */ `
varying vec2 vLoc;
varying vec2 vSize;
varying float vFade;
void main() {
  if (vFade <= 0.003) discard;
  float r = vSize.x;
  float len = vSize.y;
  // The crown's footprint, and behind it a streak that narrows to nothing at the tip.
  float circ = 1.0 - smoothstep(0.55 * r, r, length(vLoc));
  float t = clamp(vLoc.x / len, 0.0, 1.0);
  float halfW = mix(r, 0.12 * r, t);
  float streak = (1.0 - smoothstep(0.45 * halfW, halfW, abs(vLoc.y))) * step(0.0, vLoc.x) * (1.0 - smoothstep(0.7, 1.0, t)) * mix(1.0, 0.8, t);
  float a = max(circ, streak) * vFade * ${SHADOW_DARKNESS.toFixed(3)};
  if (a <= 0.003) discard;
  gl_FragColor = vec4(0.008, 0.012, 0.014, a);
}`;

/** The material the tree-shadow meshes of one level share. Pass the same `uTS` to both levels' materials (it is set once a frame from `treeShadowSun`) and the same `range` the tree materials use. */
export function treeShadowMaterial(level: 0 | 1 = 0, uTS: { value: Vector4 } = { value: new Vector4(0, 1, 1, 0) }, range: TreeRange = newTreeRange()): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: SHADOW_VERT,
    fragmentShader: SHADOW_FRAG,
    defines: level === 1 ? { TREE_FAR: '' } : {},
    uniforms: { uTS, uTreeRange: range },
    // Seen from above the flat quad can face either way round, so draw both sides.
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    fog: false,
  });
}

/** Sets the shared material's uniform from the sun. */
export function setTreeShadowSun(material: ShaderMaterial, s: TreeShadowSun): void {
  (material.uniforms.uTS!.value as Vector4).set(s.dirX, s.dirZ, s.lengthPerM, s.strength);
}
