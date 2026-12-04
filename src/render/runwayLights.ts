import { Color, PointsMaterial } from 'three';

// Runway lights as points of light that obey the air.
//
// Before this they were plain points with the fog switched off: a point smaller than a pixel is drawn one pixel wide at full brightness, so a
// runway 40 km away in thick haze, or on the far side of a cloud, still showed as a crisp string of dots. A light a long way off should
// (1) get fainter with distance, (2) be dimmed by the haze exactly as the rest of the scene is (and by the thicker fog inside cloud), and
// (3) be hidden by cloud in front of it, which the cloud pass does for us as long as the lights write depth like any other opaque thing.
//
// The numbers below are shared between the shader and the tests (src/render/runwayLights.ts is the one place they live).

/** The smallest a light is ever drawn, in pixels (a smaller point would flicker in and out as the aircraft moves). */
export const LIGHT_MIN_PX = 2;
/** Up to this range a light shines at full strength; beyond it the strength falls off in proportion to 1/range (a point source's glow, not its 1/range² physics: the eye adds the rest). */
export const LIGHT_FULL_M = 6000;
/** Lights show through haze further than the ground does: the sight range for a light is this many times the range for the scene. */
export const LIGHT_HAZE_REACH = 1.6;

/** How bright a light looks at this range in perfectly clear air (0..1). */
export function lightGlow(rangeM: number): number {
  return Math.min(1, LIGHT_FULL_M / Math.max(rangeM, 1));
}

/** The share of a light that gets through the haze (the scene's exp-squared fog, stretched by LIGHT_HAZE_REACH). */
export function lightHazeTransmission(rangeM: number, fogDensity: number): number {
  const x = (fogDensity * Math.max(rangeM, 0)) / LIGHT_HAZE_REACH;
  return Math.exp(-x * x);
}

/** How bright a light looks at this range in air with this fog density (0..1): glow times haze. */
export function lightIntensity(rangeM: number, fogDensity: number): number {
  return lightGlow(rangeM) * lightHazeTransmission(rangeM, fogDensity);
}

/** Below this strength a light is not drawn at all (matches the discard in the shader). */
export const LIGHT_CUTOFF = 0.02;

/** The range in metres beyond which a light is not drawn at all in air of this fog density. */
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

/** The pieces added to three's point-sprite shaders (exported so a test can check the shader and the functions above use the same numbers). */
export const LIGHT_GLSL = {
  defines: `#define LG_MIN_PX ${LIGHT_MIN_PX.toFixed(1)}\n#define LG_FULL_M ${LIGHT_FULL_M.toFixed(1)}\n#define LG_REACH ${LIGHT_HAZE_REACH.toFixed(2)}\n#define LG_CUTOFF ${LIGHT_CUTOFF.toFixed(3)}`,
  vertex: `
    float lgD = max(-mvPosition.z, 1.0);
    gl_PointSize = max(gl_PointSize, LG_MIN_PX);
    vLgGlow = min(1.0, LG_FULL_M / lgD);`,
  fragment: `
    {
      float lgR = length(gl_PointCoord - 0.5) * 2.0;
      float lgT = 1.0;
      #if defined( USE_FOG ) && defined( FOG_EXP2 )
        float lgF = fogDensity * vFogDepth / LG_REACH;
        #ifdef SF2_GROUND_HAZE
          lgF *= sqrt( sf2HazeFactor() ); // the low haze layer (groundHaze.ts) dims the lights as it dims everything else
        #endif
        lgT = exp(-lgF * lgF);
      #endif
      float lgA = vLgGlow * lgT * (1.0 - smoothstep(0.35, 1.0, lgR));
      if (lgA < LG_CUTOFF) discard;
      gl_FragColor.a = lgA;
    }`,
};

/** The material for the lights: round points that dim with distance, haze and cloud (see the top of this file). */
export function runwayLightMaterial(): PointsMaterial {
  const m = new PointsMaterial({ size: 3.2, sizeAttenuation: true, vertexColors: true, fog: true, transparent: true, depthWrite: true });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${LIGHT_GLSL.defines}\nvarying float vLgGlow;`)
      .replace('#include <fog_vertex>', `#include <fog_vertex>${LIGHT_GLSL.vertex}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${LIGHT_GLSL.defines}\nvarying float vLgGlow;`)
      .replace('#include <fog_fragment>', LIGHT_GLSL.fragment);
  };
  m.customProgramCacheKey = () => 'sf2-runway-lights';
  return m;
}

/** Colours of the three kinds of light (kept here so the airfield and the tests agree). */
export const LIGHT_COLOURS = {
  edge: new Color('#fff3d0'),
  green: new Color('#31ff6a'),
  red: new Color('#ff3a2a'),
  strobe: new Color('#eef7ff'),
};

/** Shared live clock uniform for all ALSF-2 sequenced approach strobes ("running rabbit"). */
const sharedStrobeTime = { value: 0 };

/** Update all ALSF-2 sequenced approach flashers once per frame. */
export function updateApproachStrobes(nowS: number): void {
  sharedStrobeTime.value = nowS;
}

/**
 * High-intensity ALSF-2 sequenced condenser-discharge approach strobes ("running rabbit"):
 * each strobe carries an `aPhase` attribute in [0..1] (0 at outer 600 m marker, 1 near threshold)
 * so a dazzling white flash races down the approach centerline into the runway twice per second (2 Hz).
 */
export function approachStrobeMaterial(): PointsMaterial {
  const m = new PointsMaterial({
    color: LIGHT_COLOURS.strobe,
    size: 7.5,
    sizeAttenuation: true,
    fog: true,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uStrobeTime = sharedStrobeTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${LIGHT_GLSL.defines}\nattribute float aPhase;\nuniform float uStrobeTime;\nvarying float vLgGlow;\nvarying float vFlash;`,
      )
      .replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>${LIGHT_GLSL.vertex}
        // 2 Hz ICAO/NATO ALSF-2 running-rabbit sequence racing from outer approach (0) -> threshold (1)
        float stCycle = fract(uStrobeTime * 2.0);
        float stDist = abs(stCycle - aPhase);
        stDist = min(stDist, 1.0 - stDist);
        float stPulse = exp(-pow(stDist * 18.0, 2.0));
        vFlash = 0.08 + 1.45 * stPulse;
        gl_PointSize = max(gl_PointSize * (0.55 + 0.95 * stPulse), LG_MIN_PX);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${LIGHT_GLSL.defines}\nvarying float vLgGlow;\nvarying float vFlash;`)
      .replace(
        '#include <fog_fragment>',
        `{
          float lgR = length(gl_PointCoord - 0.5) * 2.0;
          float lgT = 1.0;
          #if defined( USE_FOG ) && defined( FOG_EXP2 )
            float lgF = fogDensity * vFogDepth / (LG_REACH * 1.25);
            #ifdef SF2_GROUND_HAZE
              lgF *= sqrt( sf2HazeFactor() );
            #endif
            lgT = exp(-lgF * lgF);
          #endif
          float core = exp(-lgR * lgR * 4.5);
          float lgA = vLgGlow * lgT * vFlash * core;
          if (lgA < LG_CUTOFF) discard;
          gl_FragColor.rgb *= (1.0 + vFlash * 1.4);
          gl_FragColor.a = min(1.0, lgA);
        }`,
      );
  };
  m.customProgramCacheKey = () => 'sf2-alsf2-strobes';
  return m;
}
