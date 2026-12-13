import { Color, InstancedBufferAttribute, Sprite } from 'three';
import { PointsNodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, cameraProjectionMatrix, clamp, Discard, exp, float, Fn, fract, instancedBufferAttribute, int, length, max, min, pow,
  screenSize, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { atmoUniforms, hazeMeanNode } from './tsl/atmosphereNodes';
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
};

const sharedStrobeTime = uniform(0);

export function updateApproachStrobes(nowS: number): void {
  sharedStrobeTime.value = nowS;
}

/** Pixel size node clamping world-size point sprites to `[LIGHT_MIN_PX, maxPx]` logical pixels on both WebGPU & WebGL2. */
const pointPixelSizeNode = (worldPos: TslVal, worldSizeM: TslVal, maxPx: number) => {
  const dist = max(length(worldPos.sub(cameraPosition)), 1.0);
  const pxScale = cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y);
  return clamp(worldSizeM.mul(pxScale).div(dist), float(LIGHT_MIN_PX), float(maxPx));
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

  const m = new PointsNodeMaterial({
    size: 3.2,
    sizeAttenuation: false,
    fog: false,
    transparent: true,
    depthWrite: true,
  });
  m.positionNode = posNode;
  m.sizeNode = vec2(pointPixelSizeNode(posNode, float(1.15), 18.0));

  m.fragmentNode = Fn(() => {
    const r = length(uv().sub(0.5)).mul(2.0);
    const dist = max(length(posNode.sub(cameraPosition)), 1.0);
    const glow = min(float(1.0), float(LIGHT_FULL_M).div(dist));
    const t = lightTransmissionNode(posNode, 1.0);
    const a = glow.mul(t).mul(float(1.0).sub(smoothstep(0.15, 0.95, r)));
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
  m.positionNode = posNode;
  m.sizeNode = Fn(() => {
    const stPulse = flashPulse();
    return vec2(pointPixelSizeNode(posNode, float(3.8).mul(float(0.55).add(stPulse.mul(0.95))), 38.0));
  })();

  m.fragmentNode = Fn(() => {
    const r = length(uv().sub(0.5)).mul(2.0);
    const dist = max(length(posNode.sub(cameraPosition)), 1.0);
    const glow = min(float(1.0), float(LIGHT_FULL_M).div(dist));
    const t = lightTransmissionNode(posNode, 1.25);
    const stPulse = flashPulse();
    const vFlash = float(0.08).add(stPulse.mul(1.45));
    const core = exp(r.mul(r).mul(-4.5));
    const a = glow.mul(t).mul(vFlash).mul(core);
    Discard(a.lessThan(LIGHT_CUTOFF));
    const col = vec3(LIGHT_COLOURS.strobe.r, LIGHT_COLOURS.strobe.g, LIGHT_COLOURS.strobe.b)
      .mul(float(1.0).add(vFlash.mul(1.4)));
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
