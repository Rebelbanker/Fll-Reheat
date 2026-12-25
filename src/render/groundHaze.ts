import { cameraPosition, Fn, length, output, positionWorld, vec4 } from 'three/tsl';
import { applyPhysicalAerialNode, atmoUniforms, evalValleyMistNode, hazeSkyAtHorizonNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';

// Ground haze & physical aerial perspective.
//
// Preserves the exact mathematical contract (`hazeMean`, `hazeFactor`, `hazyFog`) tested by `tests/groundHaze.test.ts`
// while replacing the legacy WebGL ShaderChunk monkey-patching with a native Three.js `Scene.fogNode` built in TSL.

/** Scale height of the layer, metres: the haze density falls to 1/e of its sea-level value at this height. */
export const HAZE_SCALE_M = 320;
/** How much the fog's density squared is multiplied by at sea level, over the fog's own (1 + A). */
export const HAZE_STRENGTH = 2.2;

/** The average of exp(-h / scale) for a straight ray from height `hc` to height `hp` (metres above sea level; below the sea counts as at it). */
export function hazeMean(hc: number, hp: number, scaleM = HAZE_SCALE_M): number {
  const k = 1 / scaleM;
  const a = Math.max(hc, 0);
  const b = Math.max(hp, 0);
  const d = (b - a) * k;
  if (Math.abs(d) < 0.01) return Math.exp(-0.5 * (a + b) * k);
  return (Math.exp(-a * k) - Math.exp(-b * k)) / d;
}

/** How much the fog's density squared is multiplied by along that ray (1 = no extra haze). */
export function hazeFactor(hc: number, hp: number, strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): number {
  return 1 + strength * hazeMean(hc, hp, scaleM);
}

/** Fog amount (0..1) of the scene fog with the layer: FogExp2's law with its density squared scaled by `hazeFactor`. */
export function hazyFog(density: number, depthM: number, hc: number, hp: number, strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): number {
  return 1 - Math.exp(-density * density * depthM * depthM * hazeFactor(hc, hp, strength, scaleM));
}

/** Configure the shared ground-haze parameters used by the TSL `Scene.fogNode`. */
export function installGroundHaze(strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): boolean {
  const s = Number.isFinite(strength) && strength > 0 ? strength : 0;
  const sc = Number.isFinite(scaleM) && scaleM >= 20 ? scaleM : HAZE_SCALE_M;
  atmoUniforms.hazeStrength.value = s;
  atmoUniforms.hazeScaleM.value = sc;
  return s > 0;
}

/**
 * TSL `Scene.fogNode` applying drifting low-level Icelandic valley mist and Hillaire Rayleigh/Mie aerial perspective
 * cleanly to every `NodeMaterial` / `MeshStandardNodeMaterial` in the scene.
 */
export function createGroundHazeFogNode() {
  return Fn(() => {
    const rel = positionWorld.sub(cameraPosition);
    const dist = length(rel);
    const trueTargetY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
    const skyAtHorizon = hazeSkyAtHorizonNode(rel, dist, cameraPosition.y).toVar();
    const mist = evalValleyMistNode(positionWorld.xz, rel, dist, cameraPosition.y, trueTargetY, skyAtHorizon);
    const afterMist = mist.w.mix(output.rgb, mist.rgb);
    return vec4(applyPhysicalAerialNode(afterMist, rel, dist, cameraPosition.y, trueTargetY, skyAtHorizon), output.a);
  })();
}
