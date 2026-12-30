import { Color, InstancedBufferAttribute, Sprite } from 'three';
import { PointsNodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, cameraProjectionMatrix, clamp, Discard, exp, float, Fn, fract, instancedBufferAttribute, int, length, max, min, mix, pow,
  screenSize, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { atmoUniforms, hazeMeanNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import type { TslVal } from './tsl/noiseNodes';

// Runway lights as points of light that obey the air (TSL PointsNodeMaterial + instanced Sprite quads for WebGPU & WebGL2).

export const LIGHT_MIN_PX = 2;
export const LIGHT_FULL_M = 6000;
export const LIGHT_HAZE_REACH = 1.6;
export const LIGHT_CUTOFF = 0.02;

export function lightGlow(rangeM: number): number {
  return Math.min(1, LIGHT_FULL_M / Math.max(rangeM, 1));
}

export function lightHazeTransmission(rangeM: number, fogDensity: number): number {
  const x = (fogDensity * Math.max(rangeM, 0)) / LIGHT_HAZE_REACH;
  return Math.exp(-x * x);
}

export function lightIntensity(rangeM: number, fogDensity: number): number {
  return lightGlow(rangeM) * lightHazeTransmission(rangeM, fogDensity);
}

export function lightRangeM(fogDensity: number): number {
  let lo = 1;
  let hi = 400000;
  if (lightIntensity(hi, fogDensity) >= LIGHT_CUTOFF) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (lightIntensity(mid, fogDensity) >= LIGHT_CUTOFF) lo = mid;
    else hi = mid;
  }
  return lo;
}

export const LIGHT_COLOURS = {
  edge: new Color('#fff3d0'),
  green: new Color('#31ff6a'),
  red: new Color('#ff3a2a'),
  strobe: new Color('#eef7ff'),
  taxi: new Color('#2f62ff'),
};

const sharedStrobeTime = uniform(0);

export function updateApproachStrobes(nowS: number): void {
  sharedStrobeTime.value = nowS;
}

/** World position lifted slightly beyond 2.5 km to clear coarse 128-512 m terrain LOD undulations and dropped for planet curvature. */
const curvedLightPosNode = (posNode: TslVal) => {
  const rawDist = max(length(posNode.sub(cameraPosition)), 1.0);
  const lodLift = smoothstep(2500.0, 18000.0, rawDist).mul(6.0);
  return vec3(posNode.x, posNode.y.add(lodLift).sub(planetCurvatureDropNode(posNode.xz)), posNode.z);
};

/** 0 in clear bright daylight -> 1 at dusk/night, overcast, or wet/storm conditions. */
const lowVisFactorNode = () =>
  clamp(float(1.0).sub(atmoUniforms.skyLight.x).add(atmoUniforms.overcast.mul(0.75)).add(atmoUniforms.wet.mul(0.85)), 0.0, 1.0);

/** Pixel size node clamping world-size point sprites to `[minPx, maxPx]` logical pixels on both WebGPU & WebGL2. */
const pointPixelSizeNode = (worldPos: TslVal, worldSizeM: TslVal, maxPx: number, minPx = LIGHT_MIN_PX) => {
  const dist = max(length(worldPos.sub(cameraPosition)), 1.0);
  const pxScale = cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y);
  return clamp(worldSizeM.mul(pxScale).div(dist), max(float(LIGHT_MIN_PX), float(minPx)), float(maxPx));
};

/** Haze transmission along the ray to a runway light using the shared physical haze density & ground-haze layer. */
const lightTransmissionNode = (worldPos: TslVal, reachMult: number) => {
  const dist = length(worldPos.sub(cameraPosition));
  const hFactor = float(1.0).add(atmoUniforms.hazeStrength.mul(hazeMeanNode(cameraPosition.y, worldPos.y)));
  const lgF = atmoUniforms.hazeDensity.mul(dist).div(float(LIGHT_HAZE_REACH * reachMult)).mul(hFactor.sqrt());
  return exp(lgF.mul(lgF).negate());
};

/** Material for steady runway edge, threshold, PAPI, and approach barrettes. */
export function runwayLightMaterial(posAttr?: InstancedBufferAttribute, colAttr?: InstancedBufferAttribute): PointsNodeMaterial {
  const posNode = vec3(posAttr ? instancedBufferAttribute(posAttr) : vec3(0, 0, 0));
  const colNode = vec3(colAttr ? instancedBufferAttribute(colAttr) : vec3(1, 1, 1));
  const curvedPos = curvedLightPosNode(posNode);

  const m = new PointsNodeMaterial({
    size: 3.2,
    sizeAttenuation: false,
    fog: false,
    transparent: true,
    depthWrite: false,
  });
  m.positionNode = curvedPos;
  m.sizeNode = vec2(pointPixelSizeNode(curvedPos, float(1.15), 18.0, 2.6));

  m.fragmentNode = Fn(() => {
    const cPos = curvedLightPosNode(posNode);
    const lowVis = lowVisFactorNode();
    const r = length(uv().sub(0.5)).mul(2.0);
    const dist = max(length(cPos.sub(cameraPosition)), 1.0);
    const glow = min(float(1.0), float(LIGHT_FULL_M).div(dist));
    const t = lightTransmissionNode(cPos, 1.0);
    const fadeStart = mix(float(3500.0), float(14000.0), lowVis);
    const fadeEnd = mix(float(9500.0), float(26000.0), lowVis);
    const rangeFade = float(1.0).sub(smoothstep(fadeStart, fadeEnd, dist));
    const dayScale = mix(float(0.32), float(1.0), lowVis);
    const radial = exp(r.mul(r).mul(-2.8)).mul(smoothstep(1.0, 0.15, r));
    const a = glow.mul(t).mul(dayScale).mul(rangeFade).mul(radial);
    Discard(a.lessThan(LIGHT_CUTOFF));
    return vec4(colNode, a);
  })();
  return m;
}

/** Build an instanced `Sprite` drawing all steady runway, PAPI, and approach barrette lights cleanly on WebGPU & WebGL2. */
export function buildRunwayLightSprites(positions: Float32Array, colors: Float32Array): Sprite {
  const count = Math.floor(positions.length / 3);
  const posAttr = new InstancedBufferAttribute(positions, 3);
  const colAttr = new InstancedBufferAttribute(colors, 3);
  const mat = runwayLightMaterial(posAttr, colAttr);
  const sprite = new Sprite(mat);
  sprite.count = count;
  sprite.frustumCulled = false;
  return sprite;
}

/** Material for ALSF-2 2 Hz sequenced "running rabbit" condenser-discharge strobes. */
export function approachStrobeMaterial(posAttr?: InstancedBufferAttribute, phaseAttr?: InstancedBufferAttribute): PointsNodeMaterial {
  const posNode = vec3(posAttr ? instancedBufferAttribute(posAttr) : vec3(0, 0, 0));
  const phaseNode = phaseAttr ? float(instancedBufferAttribute(phaseAttr)) : float(0);
  const curvedPos = curvedLightPosNode(posNode);

  const flashPulse = Fn(() => {
    const stCycle = fract(sharedStrobeTime.mul(2.0));
    const rawDist = abs(stCycle.sub(phaseNode));
    const stDist = min(rawDist, float(1.0).sub(rawDist));
    return exp(pow(stDist.mul(18.0), 2.0).negate());
  });

  const m = new PointsNodeMaterial({
    color: LIGHT_COLOURS.strobe,
    size: 7.5,
    sizeAttenuation: false,
    fog: false,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  m.positionNode = curvedPos;
  m.sizeNode = Fn(() => {
    const cPos = curvedLightPosNode(posNode);
    const lowVis = lowVisFactorNode();
    const dist = max(length(cPos.sub(cameraPosition)), 1.0);
    const strobeFade = float(1.0).sub(smoothstep(mix(float(4000.0), float(12000.0), lowVis), mix(float(10500.0), float(24000.0), lowVis), dist));
    const stPulse = flashPulse();
    const worldSize = float(3.4).mul(float(0.55).add(stPulse.mul(0.85))).mul(mix(float(0.55), float(1.0), strobeFade));
    const pxScale = cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y);
    const px = clamp(worldSize.mul(pxScale).div(dist), float(2.2).mul(strobeFade), float(34.0));
    return vec2(px);
  })();

  m.fragmentNode = Fn(() => {
    const cPos = curvedLightPosNode(posNode);
    const lowVis = lowVisFactorNode();
    const r = length(uv().sub(0.5)).mul(2.0);
    const dist = max(length(cPos.sub(cameraPosition)), 1.0);
    const glow = min(float(1.0), float(LIGHT_FULL_M).div(dist));
    const t = lightTransmissionNode(cPos, 1.25);
    const strobeFade = float(1.0).sub(smoothstep(mix(float(4000.0), float(12000.0), lowVis), mix(float(10500.0), float(24000.0), lowVis), dist));
    const stPulse = flashPulse();
    const vFlash = float(0.08).add(stPulse.mul(1.25));
    const core = exp(r.mul(r).mul(-3.5)).mul(smoothstep(1.0, 0.12, r));
    const dayScale = mix(float(0.35), float(1.0), lowVis);
    const a = glow.mul(t).mul(vFlash).mul(core).mul(strobeFade).mul(dayScale);
    Discard(a.lessThan(LIGHT_CUTOFF));
    const hdrBoost = mix(float(0.35), float(1.05), lowVis).mul(strobeFade);
    const col = vec3(LIGHT_COLOURS.strobe.r, LIGHT_COLOURS.strobe.g, LIGHT_COLOURS.strobe.b)
      .mul(float(0.85).add(vFlash.mul(hdrBoost)));
    return vec4(col, min(float(1.0), a));
  })();
  return m;
}

/** Build an instanced `Sprite` for ALSF-2 sequenced approach strobes. */
export function buildApproachStrobeSprites(positions: Float32Array, phases: Float32Array): Sprite {
  const count = Math.floor(positions.length / 3);
  const posAttr = new InstancedBufferAttribute(positions, 3);
  const phaseAttr = new InstancedBufferAttribute(phases, 1);
  const mat = approachStrobeMaterial(posAttr, phaseAttr);
  const sprite = new Sprite(mat);
  sprite.count = count;
  sprite.frustumCulled = false;
  return sprite;
}
