import { Color, DataTexture, DataUtils, HalfFloatType, NearestFilter, RGBAFormat, Vector3, Vector4 } from 'three';
import {
  abs, acos, asin, cameraPosition, clamp, dot, exp, float, floor, Fn, If, int, length, max, min, mix, modelWorldMatrix, normalize, pow,
  smoothstep, sqrt, step, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { ANCHOR_SUN_ELEVATION_DEG, fillSkyViewLut, SKY_LUT_H, SKY_LUT_W } from '../skyModel';
import { hash13Node, texBilinearLod0Rect, vnoise2Node, type TslVal } from './noiseNodes';

// Physical Hillaire (2020) Rayleigh/Mie + Ozone Atmospheric Scattering & Aerial Perspective Registry (TSL).
//
// Calibrated to high-latitude North Atlantic / Iceland (64°N) optics:
//   - Deep polar cobalt zenith transitioning smoothly to luminous sea-level Rayleigh-Mie horizon airglow
//   - Physically based Chapman optical depth transmittance (Rayleigh + Mie + Ozone) for authentic golden-amber
//     low-sun scattering, Belt of Venus anti-solar twilight arch, and seamless horizon blending
//   - Altitude-stratified aerial perspective shared uniformly by sky, volumetric clouds, terrain, ocean, and airframes.

export const PLANET_RADIUS_M = 6371000;

export const ATMO_HORIZON = new Color('#b8c6d6');
export const ATMO_ZENITH = new Color('#4d7cb8');
export const ATMO_BELOW = new Color('#8f9eae');
export const ATMO_SUN_TINT = new Color(1.0, 0.86, 0.62);
export const ATMO_SUN_DIR = new Vector3(-0.55, 0.42, 0.72).normalize();
export const ATMO_SKY_LIGHT = new Vector4(1, 0, 0, 1);

export const SKY_VIEW_LUT_DATA = new Float32Array(SKY_LUT_W * SKY_LUT_H * 4);
export const SKY_VIEW_LUT_HALF = new Uint16Array(SKY_LUT_W * SKY_LUT_H * 4);

/** Packs CPU float32 Sky-View LUT radiances into the 16-bit half-float texture buffer for fast GPU reads. */
export function syncSkyViewLutHalf(): void {
  for (let i = 0; i < SKY_VIEW_LUT_DATA.length; i++) {
    SKY_VIEW_LUT_HALF[i] = DataUtils.toHalfFloat(SKY_VIEW_LUT_DATA[i]!);
  }
}

fillSkyViewLut(SKY_VIEW_LUT_DATA, ANCHOR_SUN_ELEVATION_DEG, 0, 1);
syncSkyViewLutHalf();
export const SKY_VIEW_LUT_TEX = new DataTexture(SKY_VIEW_LUT_HALF, SKY_LUT_W, SKY_LUT_H, RGBAFormat, HalfFloatType);
// Nearest: read with texBilinearLod0Rect so the Sky-View LUT costs 0 sampler slots in terrain/ground shaders.
SKY_VIEW_LUT_TEX.minFilter = NearestFilter;
SKY_VIEW_LUT_TEX.magFilter = NearestFilter;
SKY_VIEW_LUT_TEX.generateMipmaps = false;
SKY_VIEW_LUT_TEX.needsUpdate = true;

export const atmoUniforms = {
  sunDir: uniform(ATMO_SUN_DIR),
  sunTint: uniform(ATMO_SUN_TINT),
  horizon: uniform(ATMO_HORIZON),
  zenith: uniform(ATMO_ZENITH),
  below: uniform(ATMO_BELOW),
  skyLight: uniform(ATMO_SKY_LIGHT), // x: day, y: twilight, z: night, w: beam
  sunStrength: uniform(1.0),
  overcast: uniform(0.0),
  wet: uniform(0.0),
  hdrGain: uniform(1.0),
  hazeDensity: uniform(0.000048),
  hazeStrength: uniform(2.2),
  hazeScaleM: uniform(320.0),
  /** 1 enables physical C5b LUT/aerial perspective & seamless horizon match; 0 uses legacy painted tables (`?atmo=painted`). */
  skyMatch: uniform(1.0),
  /** 1 applies visual Earth curvature drop (-d² / 2R) on terrain, ocean, scenery & distant entities; 0 disables (`?curve=0`). */
  curvature: uniform(1.0),
  skyLutTex: texture(SKY_VIEW_LUT_TEX),
  time: uniform(0.0),
};

/** Pure CPU Earth curvature vertical drop in metres at horizontal offset `(dxM, dzM)` from the camera. */
export function planetCurvatureDropM(dxM: number, dzM: number, enabled = true): number {
  return enabled ? (dxM * dxM + dzM * dzM) / (2 * PLANET_RADIUS_M) : 0;
}

/** TSL Earth curvature vertical drop in metres for a world XZ coordinate relative to camera XZ. */
export const planetCurvatureDropNode = Fn(([worldXZ]: [TslVal]) => {
  const dXZ = worldXZ.sub(cameraPosition.xz);
  return dot(dXZ, dXZ).div(2.0 * PLANET_RADIUS_M).mul(atmoUniforms.curvature);
});

/** Drops a local vertex downward in world Y by -d²/(2R), compensating cleanly for upright Y scale on InstancedMeshes. */
export const applyPlanetCurvatureLocalNode = Fn(([localPos]: [TslVal]) => {
  const worldPos = modelWorldMatrix.mul(vec4(localPos, 1.0)).xyz;
  const drop = planetCurvatureDropNode(worldPos.xz);
  const scaleY = max(length(modelWorldMatrix.element(int(1)).xyz), 0.001);
  return vec3(localPos.x, localPos.y.sub(drop.div(scaleY)), localPos.z);
});

/**
 * Drops a pre-instanceMatrix unit-space vertex downward in world Y by -d²/(2R) using the instance's true
 * world XZ (`instWorldXZ`, Three.js x east / z south) and vertical scale (`instScaleY`), so subsequent
 * `instanceMatrix` scaling produces the exact world-space curvature drop at every distance and in shadow passes.
 */
export const applyPlanetCurvatureInstancedNode = Fn(([localPos, instWorldXZ, instScaleY]: [TslVal, TslVal, TslVal]) => {
  const drop = planetCurvatureDropNode(instWorldXZ);
  return vec3(localPos.x, localPos.y.sub(drop.div(max(instScaleY, 0.001))), localPos.z);
});

// Hillaire (2020) sea-level scattering/absorption coefficients (per metre) scaled for artistic Cold War North Atlantic fidelity
const RAYLEIGH_BETA = vec3(5.8e-6, 13.5e-6, 33.1e-6);
const MIE_BETA = float(3.996e-6);
const OZONE_BETA = vec3(0.65e-6, 1.881e-6, 0.085e-6);

/** Approximate Chapman air-mass factor along a ray with elevation sin(el) = mu at altitude altM. */
export const chapmanPathNode = Fn(([altM, mu, scaleH]: [TslVal, TslVal, TslVal]) => {
  const R = float(6371000.0);
  const r = R.add(max(altM, 0.0));
  const rho = exp(max(altM, 0.0).negate().div(scaleH));
  const muPos = max(mu, 0.015);
  const x = r.div(scaleH).mul(0.5).sqrt();
  // Smooth horizon-safe Chapman approximation (remains finite down to negative horizon dips)
  const zenithPath = scaleH.div(muPos.add(float(0.15).mul(pow(max(float(93.885).sub(muPos.mul(90.0)), 0.1), -1.253))));
  const flatPath = scaleH.mul(x.mul(1.77245385)).min(scaleH.mul(38.0));
  const pathLen = mix(flatPath, zenithPath, smoothstep(0.0, 0.18, mu));
  return rho.mul(pathLen);
});

/** Physical transmittance T(altM, dirY) through Rayleigh + Mie + Ozone atmosphere. */
export const hillaireTransmittanceNode = Fn(([altM, dirY]: [TslVal, TslVal]) => {
  const optR = chapmanPathNode(altM, dirY, float(8000.0));
  const optM = chapmanPathNode(altM, dirY, float(1200.0)).mul(float(1.0).add(atmoUniforms.overcast.mul(0.65)));
  const ozAlt = abs(max(altM, 0.0).sub(25000.0)).div(15000.0);
  const optO = exp(ozAlt.negate()).mul(float(8000.0).div(max(dirY, 0.08)));
  const tau = RAYLEIGH_BETA.mul(optR).add(vec3(MIE_BETA.mul(1.11).mul(optM))).add(OZONE_BETA.mul(optO));
  return exp(tau.negate());
});

/** Cornette-Shanks / Rayleigh & Mie phase functions. */
const rayleighPhaseNode = Fn(([cosTheta]: [TslVal]) =>
  float(3.0 / (16.0 * Math.PI)).mul(float(1.0).add(cosTheta.mul(cosTheta))),
);

const mieHGNode = Fn(([cosTheta, g]: [TslVal, TslVal]) => {
  const g2 = g.mul(g);
  const denom = pow(max(float(1.0).add(g2).sub(g.mul(2.0).mul(cosTheta)), 0.012), 1.5);
  return float(1.0).sub(g2).div(denom.mul(4.0 * Math.PI));
});

/** Wispy high-altitude Arctic cirrus ice filaments (~10 km ceiling). */
const arcticCirrusNode = Fn(([d]: [TslVal]) => {
  const res = float(0.0).toVar();
  If(d.y.greaterThan(0.025), () => {
    const pUv = d.xz.div(d.y.add(0.18)).mul(1.45);
    const warp = vec2(vnoise2Node(pUv.mul(1.4).add(3.1)), vnoise2Node(pUv.mul(1.4).add(vec2(9.2, 5.7)))).sub(0.5);
    const p = pUv.mul(vec2(1.8, 0.55)).add(warp.mul(0.85));
    const f = vnoise2Node(p.mul(2.2)).mul(0.55)
      .add(vnoise2Node(p.mul(4.9).add(4.3)).mul(0.30))
      .add(vnoise2Node(p.mul(10.4).add(1.7)).mul(0.15));
    res.assign(
      smoothstep(0.56, 0.86, f)
        .mul(smoothstep(0.025, 0.20, d.y))
        .mul(float(1.0).sub(smoothstep(0.68, 0.96, d.y))),
    );
  });
  return res;
});

/** Procedural night starfield over the hemisphere. */
const starfieldNode = Fn(([d]: [TslVal]) => {
  const p = d.mul(220.0);
  const id = floor(p);
  const on = step(0.985, hash13Node(id));
  const mag = hash13Node(id.add(11.7)).mul(0.7).add(0.3);
  const frac = p.sub(id).sub(0.5);
  return on.mul(mag).mul(smoothstep(0.32, 0.0, length(frac)));
});

/**
 * Shared Hillaire physical sky radiance for a view ray `dir` at camera altitude `camAltM`.
 * Used by sky dome, ocean reflections, terrain reflections, and volumetric cloud ambient/haze.
 */
export const evalSkyRadianceNode = Fn(([dirIn, camAltM, withExtras]: [TslVal, TslVal, TslVal]) => {
  const d = normalize(dirIn);
  const h = d.y;
  const sunDir = normalize(atmoUniforms.sunDir);
  const cosS = dot(d, sunDir);
  const s = max(cosS, 0.0);
  const day = atmoUniforms.skyLight.x;
  const twilight = atmoUniforms.skyLight.y;
  const night = atmoUniforms.skyLight.z;
  const hv = d.xz.div(max(length(d.xz), 1e-4));
  const sv = sunDir.xz.div(max(length(sunDir.xz), 1e-4));
  const skyGrad = vec3(0.0).toVar();

  // Samplerless 128x64 Hillaire Sky-View LUT in physical mode; legacy analytic curve only when ?atmo=painted.
  If(atmoUniforms.skyMatch.greaterThan(0.5), () => {
    const cosAz = clamp(dot(hv, sv), -0.99995, 0.99995);
    const uAz = acos(cosAz).div(Math.PI);
    // Never look up the LUT right on the horizon seam: the rows just below it are the pale ground-lit half and bleed a pale stripe
    // into the horizon band (visible at dusk and dawn as a bright line under a dark red sky).
    const el = asin(clamp(max(h, 0.004), -0.99995, 0.99995));
    const elSign = step(0.0, el).mul(2.0).sub(1.0);
    const vEl = float(0.5).add(float(0.5).mul(elSign).mul(max(sqrt(abs(el).div(Math.PI * 0.5).add(1e-8)).sub(1e-4), 0.0)));
    const lutRgb = texBilinearLod0Rect(atmoUniforms.skyLutTex, vec2(uAz, vEl), SKY_LUT_W, SKY_LUT_H).rgb;
    const clearLut = mix(lutRgb, atmoUniforms.below, smoothstep(-0.02, -0.18, h));
    const weatherGrad = mix(
      mix(atmoUniforms.horizon, atmoUniforms.zenith, pow(clamp(h, 0.0, 1.0), 0.5)),
      atmoUniforms.below,
      smoothstep(0.0, -0.14, h),
    );
    const ovMix = clamp(atmoUniforms.overcast.mul(0.85).add(atmoUniforms.wet.mul(0.35)), 0.0, 0.92);
    const dayVis = smoothstep(0.0, 0.22, day.add(twilight.mul(0.75)));
    const tightCorona = atmoUniforms.sunTint.mul(pow(s, 32.0).mul(0.20)).mul(atmoUniforms.sunStrength).mul(float(1.0).sub(ovMix));
    skyGrad.assign(mix(clearLut, weatherGrad, max(ovMix, float(1.0).sub(dayVis))).add(tightCorona));
  }).Else(() => {
    const altThin = exp(max(camAltM, 0.0).negate().div(14000.0));
    const zenCol = mix(atmoUniforms.zenith.mul(0.52), atmoUniforms.zenith, altThin);
    const horizCol = mix(atmoUniforms.horizon.mul(0.86), atmoUniforms.horizon, altThin);
    const baseGrad = mix(horizCol, zenCol, pow(clamp(h.mul(1.18), 0.0, 1.0), 0.48)).toVar();
    const rayPh = rayleighPhaseNode(cosS);
    const horizonBand = exp(abs(h).negate().mul(12.5)).mul(0.18).mul(day).mul(altThin);
    baseGrad.addAssign(horizCol.mul(horizonBand).mul(float(0.82).add(rayPh.mul(2.2))));
    baseGrad.assign(mix(baseGrad, atmoUniforms.below, smoothstep(0.0, -0.14, h)));

    const sunAz = dot(hv, sv);
    const toSun = pow(max(sunAz, 0.0), 2.1);
    const antiSun = pow(max(sunAz.negate(), 0.0), 1.6);
    const transSun = hillaireTransmittanceNode(max(camAltM, 0.0), max(sunDir.y, 0.02));
    const warmScatter = mix(vec3(1.0, 0.44, 0.17), transSun.mul(vec3(1.15, 0.56, 0.24)), 0.45);
    baseGrad.addAssign(
      warmScatter.mul(twilight).mul(toSun).mul(exp(max(h, 0.0).negate().mul(5.2))).mul(0.72).mul(smoothstep(-0.1, 0.0, h)),
    );
    const venusBand = exp(pow(h.sub(0.085).mul(14.0), 2.0).negate()).mul(antiSun).mul(twilight).mul(0.24);
    baseGrad.addAssign(vec3(0.86, 0.48, 0.56).mul(venusBand));

    const mieBroad = mieHGNode(cosS, float(0.62)).mul(0.45).mul(exp(max(h, 0.0).negate().mul(2.2)));
    const mieTight = pow(s, 28.0).mul(0.28);
    skyGrad.assign(baseGrad.add(atmoUniforms.sunTint.mul(mieBroad.add(mieTight)).mul(atmoUniforms.sunStrength)));
  });

  If(withExtras.greaterThan(0.5), () => {
    // High-altitude Arctic cirrus filaments
    const cir = arcticCirrusNode(d).mul(float(0.35).add(atmoUniforms.sunStrength.mul(0.65))).mul(float(0.25).add(day.mul(0.75)));
    If(cir.greaterThan(0.002), () => {
      const cirCol = mix(
        atmoUniforms.horizon.mul(1.12),
        vec3(1.0, 0.95, 0.88).mul(float(0.72).add(atmoUniforms.sunTint.mul(0.45))),
        float(0.55).add(pow(s, 3.0).mul(0.35)),
      );
      const cirTinted = mix(cirCol, vec3(1.0, 0.56, 0.32), twilight.mul(0.65));
      skyGrad.assign(mix(skyGrad, cirTinted, clamp(cir.mul(0.40), 0.0, 0.40)));
    });
    // Crisp HDR solar disc + stars at night
    const sunDisc = pow(s, 820.0).mul(2.15).mul(atmoUniforms.hdrGain);
    skyGrad.addAssign(atmoUniforms.sunTint.mul(sunDisc).mul(atmoUniforms.sunStrength));
    skyGrad.addAssign(vec3(0.85, 0.9, 1.0).mul(starfieldNode(d)).mul(night).mul(smoothstep(0.0, 0.12, h)).mul(2.0));
  });

  return skyGrad;
});

/**
 * Average of exp(-h / scaleM) along a straight ray from camera height hc to target height hp for an arbitrary scale height.
 */
export const hazeMeanScaleNode = Fn(([hc, hp, scaleM]: [TslVal, TslVal, TslVal]) => {
  const k = float(1.0).div(max(scaleM, float(1.0)));
  const a = max(hc, 0.0);
  const b = max(hp, 0.0);
  const d = b.sub(a).mul(k);
  const mid = exp(a.add(b).mul(-0.5).mul(k));
  const exact = exp(a.negate().mul(k)).sub(exp(b.negate().mul(k))).div(max(abs(d), 0.01).mul(step(0.0, d).mul(2.0).sub(1.0)));
  return mix(mid, exact, smoothstep(0.008, 0.02, abs(d)));
});

/**
 * Average of exp(-h / scaleM) along a straight ray from camera height hc to target height hp.
 * Exact TSL mirror of `hazeMean` in `groundHaze.ts` so physical aerial perspective and sea-mist stay unified.
 */
export const hazeMeanNode = Fn(([hc, hp]: [TslVal, TslVal]) => hazeMeanScaleNode(hc, hp, atmoUniforms.hazeScaleM));

/**
 * Low-altitude drifting Icelandic valley & fjord mist (`~95 m` scale height), strongest in damp weather and twilight.
 * Returns `vec4(mistColor.rgb, mistAlpha)`.
 */
export const evalValleyMistNode = Fn(([worldXZ, viewDir, distM, camAltM, targetAltM]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
  const lowBand = hazeMeanScaleNode(camAltM, targetAltM, float(95.0));
  const mistUv = worldXZ.mul(0.00024).add(vec2(atmoUniforms.time.mul(0.0008), atmoUniforms.time.mul(0.0004))).toVar();
  const patchNoise = vnoise2Node(mistUv).mul(0.65).add(vnoise2Node(mistUv.mul(2.3).add(vec2(5.7, 9.1))).mul(0.35));
  const patch = mix(float(0.35), float(1.35), patchNoise);
  const wxBoost = float(0.22)
    .add(atmoUniforms.wet.mul(0.45))
    .add(atmoUniforms.overcast.mul(0.26))
    .add(atmoUniforms.skyLight.y.mul(0.32))
    .mul(smoothstep(0.01, 0.25, atmoUniforms.hazeStrength));
  const nearGate = smoothstep(220.0, 2400.0, distM);
  const mistAlpha = clamp(
    float(1.0).sub(exp(distM.mul(0.00014).mul(lowBand).mul(patch).mul(wxBoost).negate())).mul(nearGate),
    0.0,
    0.58,
  );
  const mistBase = mix(atmoUniforms.horizon, vec3(0.80, 0.87, 0.94), 0.32);
  const sunAlign = pow(max(dot(normalize(viewDir), normalize(atmoUniforms.sunDir)), 0.0), 4.0);
  const mistCol = mistBase.add(atmoUniforms.sunTint.mul(sunAlign).mul(0.30).mul(atmoUniforms.sunStrength)).toVar();
  // At dusk, dawn and night the mist is lit by the dim twilight sky, not the daytime pale blue-white above: a fixed pale mist over the low land and
  // the sea made a bright grey band right under the dark red horizon sky (the Mac pictures of 2026-12-16, views at tod 18.2 and 5.9). So the
  // mist takes the sky's own colour just above the horizon in that direction when the sun is low.
  const skyW = max(smoothstep(0.05, 0.5, atmoUniforms.skyLight.y), atmoUniforms.skyLight.z).mul(atmoUniforms.skyMatch).toVar();
  If(skyW.greaterThan(0.01), () => {
    const nd = normalize(viewDir);
    const skyH = evalSkyRadianceNode(vec3(nd.x, 0.015, nd.z), camAltM, float(0.0));
    mistCol.assign(mix(mistCol, skyH, skyW));
  });
  return vec4(mistCol, mistAlpha);
});

/**
 * Shared physical aerial-perspective color + transmittance factor along a ray of distance `distM`
 * from `camAltM` to `targetAltM` along unit direction `viewDir` (camera -> point).
 * Returns vec4(aerialColor.rgb, opacityFactor 0..1).
 */
export const evalAerialPerspectiveNode = Fn(([viewDir, distM, camAltM, targetAltM]: [TslVal, TslVal, TslVal, TslVal]) => {
  const hFactor = float(1.0).add(atmoUniforms.hazeStrength.mul(hazeMeanNode(camAltM, targetAltM)));
  const d = atmoUniforms.hazeDensity;
  const fogFactor = float(1.0).sub(exp(d.mul(d).mul(distM).mul(distM).mul(hFactor).negate()));

  // Stratify aerial color: high mountain ridges scatter cooler Rayleigh blue, low valleys pool sea-mist,
  // and looking toward the sun adds warm Mie forward in-scattering.
  const altBlue = smoothstep(120.0, 1100.0, max(targetAltM, 0.0)).mul(smoothstep(3000.0, 26000.0, distM));
  const baseAerial = mix(atmoUniforms.horizon, atmoUniforms.horizon.mul(vec3(0.86, 0.94, 1.11)), altBlue.mul(0.65));
  const sunAlign = pow(max(dot(normalize(viewDir), normalize(atmoUniforms.sunDir)), 0.0), 5.0);
  const mieIn = atmoUniforms.sunTint.mul(smoothstep(4000.0, 48000.0, distM).mul(sunAlign).mul(0.24).mul(atmoUniforms.sunStrength));
  const aerialCol = baseAerial.add(mieIn).toVar();
  // Far away the haze IS the sky's horizon band: the sea (flat, so every pixel within a few rows of the horizon is hundreds of km off) and distant ridges
  // meet the sky dome with no step. The plain horizon colour above lacks the band's airglow and aureole and sat 5 to 6 percent darker than the sky.
  // Rays that graze the horizon (far sea, far flat land) must also take the sky's horizon colour whatever the distance: the sea 87 km out is
  // still seen through only a short stretch of air, so distance alone left a pale band under the (dusk) sky.
  // (The sea's drawn horizon is curved down by the camera's horizon dip, so "grazing" means within a little of that dip.)
  const dipA = sqrt(max(camAltM, 0.0).mul(2.0).div(PLANET_RADIUS_M));
  const grazeW = float(1.0).sub(smoothstep(0.0, 0.012, normalize(viewDir).y.negate().sub(dipA))).mul(smoothstep(8000.0, 30000.0, distM));
  const twiWA = max(smoothstep(0.05, 0.5, atmoUniforms.skyLight.y), atmoUniforms.skyLight.z);
  const farMatch = max(mix(smoothstep(45000.0, 210000.0, distM), smoothstep(6000.0, 60000.0, distM), twiWA), grazeW).mul(atmoUniforms.skyMatch);
  If(farMatch.greaterThan(0.001), () => {
    // Sample just above the horizon, not on it: the sky-view LUT seam sits at exactly 0 and blends in the dark/pale below-horizon rows.
    const skyAtHorizon = evalSkyRadianceNode(vec3(viewDir.x, 0.006, viewDir.z), camAltM, float(0.0));
    aerialCol.assign(mix(aerialCol, skyAtHorizon, farMatch));
  });
  return vec4(aerialCol, clamp(fogFactor, 0.0, 1.0));
});

/**
 * Physical per-channel Hillaire (2020) Rayleigh + Mie aerial perspective integrated along the camera-to-surface segment.
 * Preserves legacy `evalAerialPerspectiveNode` mix when `?atmo=painted` (`skyMatch <= 0.5`).
 */
export const applyPhysicalAerialNode = Fn(([baseColor, viewDir, distM, camAltM, targetAltM]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
  const outCol = vec3(baseColor).toVar();
  If(atmoUniforms.skyMatch.greaterThan(0.5), () => {
    const d = normalize(viewDir);
    const cosS = dot(d, normalize(atmoUniforms.sunDir));
    const meanR = hazeMeanScaleNode(camAltM, targetAltM, float(8000.0));
    const meanM = hazeMeanScaleNode(camAltM, targetAltM, float(1200.0));
    const hazeRatio = clamp(atmoUniforms.hazeDensity.div(0.000048), 0.35, 6.0);
    const strengthGain = mix(0.45, 1.0, clamp(atmoUniforms.hazeStrength.div(2.2), 0.0, 2.0));
    const mieWeather = hazeRatio.mul(strengthGain).mul(float(1.0).add(atmoUniforms.overcast.mul(4.0)).add(atmoUniforms.wet.mul(42.0)));
    const optR = distM.mul(meanR).mul(mix(1.0, 1.35, atmoUniforms.overcast.mul(0.5)));
    const optM = distM.mul(meanM).mul(mieWeather);
    const tau = RAYLEIGH_BETA.mul(optR).add(vec3(MIE_BETA.mul(1.11).mul(optM))).toVar();
    const T = exp(tau.negate()).toVar();

    const sunFwd = pow(max(cosS, 0.0), 4.0);
    const baseHoriz = atmoUniforms.horizon;
    const rayCool = baseHoriz.mul(vec3(0.94, 0.98, 1.05));
    const scatterCol = mix(rayCool, baseHoriz.add(atmoUniforms.sunTint.mul(0.24).mul(atmoUniforms.sunStrength)), sunFwd.mul(0.85)).toVar();

    // Only sample the Sky-View LUT past 25 km where ridges and the far ocean merge into the physical horizon band.
    const dipB = sqrt(max(camAltM, 0.0).mul(2.0).div(PLANET_RADIUS_M));
    const grazeW = float(1.0).sub(smoothstep(0.0, 0.012, d.y.negate().sub(dipB))).mul(smoothstep(8000.0, 30000.0, distM));
    const farMatch = max(smoothstep(25000.0, 180000.0, distM), grazeW).toVar();
    // The haze COLOUR is the weather palette's horizon colour, blended into the sky's horizon colour only far out (25 to 180 km) by day. At dusk and dawn
    // the palette colour is a bright pink-grey (157,121,115) while the sky just above the horizon is a dim deep orange (140,45,0), so the land and sea
    // 5 to 80 km out (the rows just under the horizon line) formed a pale band under a dark red sky. So at twilight and night (`twiW`) the haze colour
    // follows the sky's own colour from a few hundred metres. By day `twiW` is 0 and this is exactly the old blend.
    const twiW = max(smoothstep(0.05, 0.5, atmoUniforms.skyLight.y), atmoUniforms.skyLight.z);
    const colMatch = max(mix(smoothstep(25000.0, 180000.0, distM), smoothstep(400.0, 14000.0, distM), twiW), grazeW).toVar();
    If(colMatch.greaterThan(0.001), () => {
      const skyAtHorizon = evalSkyRadianceNode(vec3(d.x, 0.006, d.z), camAltM, float(0.0));
      scatterCol.assign(mix(scatterCol, skyAtHorizon, colMatch));
    });

    // Distant land should fade to grey haze, not saturated blue: take most of the colour out of the haze in daylight and let
    // the three colour channels thicken together (pure Rayleigh makes blue saturate first and the far ground goes deep blue).
    const lumS = dot(scatterCol, vec3(0.299, 0.587, 0.114));
    const dayK = clamp(atmoUniforms.skyLight.x, 0.0, 1.0);
    scatterCol.assign(mix(scatterCol, vec3(lumS), dayK.mul(0.4)));
    const opacityRaw = clamp(vec3(1.0).sub(T), vec3(0.0), vec3(1.0));
    const opAvg = opacityRaw.x.add(opacityRaw.y).add(opacityRaw.z).div(3.0);
    const opacity = mix(opacityRaw, vec3(opAvg), 0.65);
    const effOpacity = mix(opacity, vec3(1.0), farMatch).toVar();
    outCol.assign(baseColor.mul(vec3(1.0).sub(effOpacity)).add(scatterCol.mul(effOpacity)));
  }).Else(() => {
    const aerial = evalAerialPerspectiveNode(viewDir, distM, camAltM, targetAltM);
    outCol.assign(aerial.w.mix(baseColor, aerial.rgb));
  });
  return outCol;
});
