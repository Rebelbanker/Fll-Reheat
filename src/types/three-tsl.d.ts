/**
 * Loose types for three.js's shader language, used instead of its own (tsconfig.json, `paths`). Only the type checker reads this; the game runs the real one.
 *
 * Since r188 three.js types every shader value exactly (a float, a vec3, an array element of unknown kind), which our shader helpers, written to take
 * whichever they are given, can't follow without thousands of casts. Names are still checked, and `tools/wgsl-check.mjs` compiles every shader.
 * Using a new function of three/tsl? Add its name here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Shader = any;

/** A number, vector, colour or matrix the game hands to the shaders: `value` is checked, the rest is shader maths. */
export interface Uniform<V> { value: V; [maths: string]: Shader }
export function uniform<V>(value: V, type?: string): Uniform<V>;

type Steps = Record<string, Shader>;
export function Loop(steps: Shader, body: (at: Steps) => void): void;

export const
  abs: Shader, acos: Shader, add: Shader, agxToneMapping: Shader, asin: Shader, atan: Shader, attribute: Shader, Break: Shader, cameraFar: Shader,
  cameraNear: Shader, cameraPosition: Shader, cameraProjectionMatrix: Shader, cameraViewMatrix: Shader, cameraWorldMatrix: Shader, clamp: Shader,
  cos: Shader, cross: Shader, dFdx: Shader, dFdy: Shader, Discard: Shader, distance: Shader, dot: Shader, exp: Shader, exp2: Shader, float: Shader,
  floor: Shader, Fn: Shader, fract: Shader, frontFacing: Shader, fwidth: Shader, getScreenPosition: Shader, getViewPosition: Shader, If: Shader,
  instancedBufferAttribute: Shader, instancedMesh: Shader, instanceIndex: Shader, int: Shader, ivec2: Shader, ivec3: Shader, length: Shader,
  lightShadowMatrix: Shader, localId: Shader, log2: Shader, materialEmissive: Shader, max: Shader, min: Shader, mix: Shader,
  mod: Shader, modelViewMatrix: Shader, modelViewProjection: Shader, modelWorldMatrix: Shader, mul: Shader, mx_noise_float: Shader,
  normalGeometry: Shader, normalize: Shader, normalLocal: Shader, normalView: Shader, normalWorld: Shader, normalWorldGeometry: Shader,
  output: Shader, outputStruct: Shader, positionGeometry: Shader, positionLocal: Shader, positionView: Shader, positionViewDirection: Shader,
  positionWorld: Shader, pow: Shader, reference: Shader, reflect: Shader, renderGroup: Shader, roughness: Shader, round: Shader, screenSize: Shader,
  select: Shader, shadowPositionWorld: Shader, sign: Shader, sin: Shader, smoothstep: Shader, sqrt: Shader, step: Shader, storage: Shader,
  struct: Shader, subBuild: Shader, texture: Shader, texture3D: Shader, textureStore: Shader, transformNormalToView: Shader, uniformArray: Shader, uniformTexture: Shader,
  uv: Shader, varying: Shader, varyingProperty: Shader, vec2: Shader, vec3: Shader, vec4: Shader, vertexColor: Shader, vertexIndex: Shader,
  viewportCoordinate: Shader, viewportUV: Shader, viewZToPerspectiveDepth: Shader, viewZToReversedPerspectiveDepth: Shader, workgroupArray: Shader,
  workgroupBarrier: Shader, workgroupId: Shader;
