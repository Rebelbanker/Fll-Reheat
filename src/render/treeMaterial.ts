import { MeshLambertMaterial, Vector4 } from 'three';
import type { IUniform } from 'three';
import { treeFadeRange } from '../world/scenery';

// How a tree is shaded, faded in and out with distance, and blown by the wind. The tree models (treeModels.ts) carry baked shading in their vertex
// colour; the per-tree colour comes from the instance colour, applied to foliage only (a birch's white bark must not go green).
//
// Distance fade. The forest is drawn at two levels, dense and detailed near the aircraft and sparse with bigger crowns farther out. Swapping them at a
// line would show a ring that moves with the aircraft, so each tree instead dissolves: a screen-door pattern throws away a growing share of its pixels
// over a band of distance, the near level going out as the far level comes in, with the dither of one the opposite of the other's, so between them the
// ground is covered about evenly and nothing needs sorting or blending. The last stretch of the far level dissolves the same way into the bare forest
// colour of the ground.
//
// Wind. A tree bends about its foot: the crown sways far more than the trunk (the movement grows with the square of the height up the tree). There is
// a steady lean downwind, and an oscillation that swells and fades as gusts pass over, each tree a little out of step with its neighbours. Only the near
// level sways (the far trees are too small on the screen for it to show).

/**
 * The standard (medium scenery) distances: near trees dissolve out between 700 and 800 m as far trees dissolve in, and the far trees dissolve out again between
 * 2700 and 3000 m. The scenery tier sets its own (see `treeFadeRange`); the shaders read them from a shared uniform (`newTreeRange`).
 */
export const [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M] = treeFadeRange(800, 3000);

/** What the shaders read: x, y = where the near level dissolves out (and the far level in); z, w = where the far level dissolves out. */
export type TreeRange = IUniform<Vector4>;
export const newTreeRange = (nearM = 800, farM = 3000): TreeRange => ({ value: new Vector4(...treeFadeRange(nearM, farM)) });

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The share (0..1) of a tree's pixels that are drawn at this distance from the camera. Level 0 is the near, detailed set and level 1 the far, sparse set. */
export function treePresence(level: 0 | 1, distM: number, range: readonly [number, number, number, number] = [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M]): number {
  const s = smooth(range[0], range[1], distM);
  if (level === 0) return 1 - s;
  return s * (1 - smooth(range[2], range[3], distM));
}

/** How hard the wind works the trees, 0 (still) to 1 (a gale: about 18 m/s and up). */
export function swayStrength(windMs: number): number {
  return Math.min(1, Math.max(0, windMs / 18));
}

/** Peak sideways movement in metres of the top of a tree of this height in this wind: the steady lean plus the swing on top of it. */
export function swayMetres(heightM: number, strength: number): { lean: number; swing: number } {
  return { lean: 0.045 * heightM * strength, swing: 0.03 * heightM * strength };
}

/** What the wind shader reads: x, y = unit direction the wind blows towards (three x east, z south), z = strength 0..1, w = time in seconds. */
export type TreeSway = IUniform<Vector4>;
export const newTreeSway = (): TreeSway => ({ value: new Vector4(0, 1, 0, 0) });

export const TREE_VERTEX_GLSL = /* glsl */ `
uniform vec4 uSway;
uniform vec4 uTreeRange;
varying float vPresence;
varying float vTreeUp;
varying float vTreeFoliage;
#ifdef TREE_SWAY
  // Offset in metres of a point at height 0..1 up a tree of height treeH, standing at origin org (world metres).
  vec3 treeSway(float up, float treeH, vec3 org) {
    float strength = uSway.z;
    float t = uSway.w;
    // Gust fronts roll across the ground: a slow wave in the tree's position.
    float gust = 0.5 + 0.5 * sin(t * 0.45 - dot(org.xz, uSway.xy) * 0.012 + org.x * 0.002);
    float swell = 0.35 + 0.65 * gust;
    // Taller trees swing slower.
    float freq = 6.2 / sqrt(max(treeH, 2.0));
    float phase = org.x * 0.37 + org.z * 0.53;
    float swing = sin(t * freq + phase) * 0.6 + sin(t * freq * 2.3 + phase * 1.7) * 0.25;
    float bend = up * up;
    float along = (0.045 * strength * swell + 0.03 * strength * swell * swing) * treeH * bend;
    float across = 0.012 * strength * swell * sin(t * freq * 1.4 + phase * 2.1) * treeH * bend;
    return vec3(uSway.x * along - uSway.y * across, 0.0, uSway.y * along + uSway.x * across);
  }
#endif
`;

/** The vertex shader's replacement for the colour and projection chunks. */
const VERTEX_COLOUR = /* glsl */ `
  // Foliage (colour alpha 1) takes the tree's tint; bark (alpha 0) keeps its own colour.
  vColor = vec4(color.rgb * mix(vec3(1.0), instanceColor, color.a), color.a);
  vTreeUp = clamp(position.y, 0.0, 1.0);
  vTreeFoliage = color.a;
`;

const VERTEX_PROJECT = /* glsl */ `
  vec4 mvPosition = instanceMatrix * vec4(transformed, 1.0);
  #ifdef TREE_SWAY
    // After the instance matrix the point is in world axes (the batch mesh is only moved, never turned), so the sway is plain metres.
    vec3 treeOrg = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
    mvPosition.xyz += treeSway(position.y, instanceMatrix[1][1], treeOrg);
  #endif
  {
    vec3 worldOrg = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
    float dd = distance(worldOrg.xz, cameraPosition.xz);
    float s = smoothstep(uTreeRange.x, uTreeRange.y, dd);
    #ifdef TREE_FAR
      vPresence = s * (1.0 - smoothstep(uTreeRange.z, uTreeRange.w, dd));
    #else
      vPresence = 1.0 - s;
    #endif
  }
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
`;

const FRAGMENT_DITHER = /* glsl */ `
  // Screen-door dissolve + vertical crown AO & warm sunlit foliage crown highlights.
  {
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    #ifdef TREE_FAR
      ign = 1.0 - ign;
    #endif
    if (vPresence <= ign) discard;
    float crownAo = mix(0.62, 1.14, smoothstep(0.08, 0.92, vTreeUp));
    diffuseColor.rgb *= mix(1.0, crownAo, vTreeFoliage);
    // Subtle translucent warm green-gold tip highlight on sunlit birch/spruce foliage
    diffuseColor.rgb += diffuseColor.rgb * vec3(0.22, 0.28, 0.06) * smoothstep(0.55, 1.0, vTreeUp) * vTreeFoliage;
  }
`;

/**
 * The material for a tree level. `sway` is the shared wind uniform (see `newTreeSway`) and `range` the shared fade distances (see `newTreeRange`). With
 * `windy` false the near trees stand still (a cheaper shader for the low scenery tier). The vertex colour must be four numbers per vertex (shade
 * 0..1, or bark colour times shade, and the foliage flag); the mesh's instance colour is each tree's foliage colour.
 */
export function treeMaterial(level: 0 | 1, sway: TreeSway, range: TreeRange = newTreeRange(), windy = true): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uSway = sway;
    shader.uniforms.uTreeRange = range;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TREE_VERTEX_GLSL}`)
      .replace('#include <color_vertex>', VERTEX_COLOUR)
      .replace('#include <project_vertex>', VERTEX_PROJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPresence;\nvarying float vTreeUp;\nvarying float vTreeFoliage;')
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAGMENT_DITHER}`);
  };
  (m as unknown as { defines: Record<string, string> }).defines = level === 0 ? (windy ? { TREE_SWAY: '' } : {}) : { TREE_FAR: '' };
  m.customProgramCacheKey = () => `sf2-tree-${level}${level === 0 && !windy ? '-still' : ''}`;
  return m;
}
