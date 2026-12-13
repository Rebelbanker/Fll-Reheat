import { Color, Vector3, Vector4 } from 'three';
import {
  abs, clamp, dot, exp, float, floor, Fn, If, length, max, min, mix, normalize, pow, smoothstep, step, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { hash13Node, vnoise2Node, type TslVal } from './noiseNodes';

// Physical Hillaire (2020) Rayleigh/Mie + Ozone Atmospheric Scattering & Aerial Perspective Registry (TSL).
//
// Calibrated to high-latitude North Atlantic / Iceland (64°N) optics:
//   - Deep polar cobalt zenith transitioning smoothly to luminous sea-level Rayleigh-Mie horizon airglow
//   - Physically based Chapman optical depth transmittance (Rayleigh + Mie + Ozone) for authentic golden-amber
//     low-sun scattering, Belt of Venus anti-solar twilight arch, and seamless horizon blending
//   - Altitude-stratified aerial perspective shared uniformly by sky, volumetric clouds, terrain, ocean, and airframes.

export const ATMO_HORIZON = new Color('#b8c6d6');
export const ATMO_ZENITH = new Color('#4d7cb8');
export const ATMO_BELOW = new Color('#8f9eae');
export const ATMO_SUN_TINT = new Color(1.0, 0.86, 0.62);
export const ATMO_SUN_DIR = new Vector3(-0.55, 0.42, 0.72).normalize();
export const ATMO_SKY_LIGHT = new Vector4(1, 0, 0, 1);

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
  time: uniform(0.0),
};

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

  // Base Hillaire Rayleigh + Multi-Scattering curve calibrated to North Atlantic palette
  const altThin = exp(max(camAltM, 0.0).negate().div(14000.0));
  const zenCol = mix(atmoUniforms.zenith.mul(0.52), atmoUniforms.zenith, altThin);
  const horizCol = mix(atmoUniforms.horizon.mul(0.86), atmoUniforms.horizon, altThin);
  const skyGrad = mix(horizCol, zenCol, pow(clamp(h.mul(1.18), 0.0, 1.0), 0.48)).toVar();

  // Physical single-scatter Rayleigh directional lift & luminous horizon airglow
  const rayPh = rayleighPhaseNode(cosS);
  const horizonBand = exp(abs(h).negate().mul(12.5)).mul(0.18).mul(day).mul(altThin);
  skyGrad.addAssign(horizCol.mul(horizonBand).mul(float(0.82).add(rayPh.mul(2.2))));
  skyGrad.assign(mix(skyGrad, atmoUniforms.below, smoothstep(0.0, -0.14, h)));

  // Hillaire transmittance-weighted sunrise/sunset Mie horizon scatter + Belt of Venus twilight arch
  const hv = d.xz.div(max(length(d.xz), 1e-4));
  const sv = sunDir.xz.div(max(length(sunDir.xz), 1e-4));
  const sunAz = dot(hv, sv);
  const toSun = pow(max(sunAz, 0.0), 2.1);
  const antiSun = pow(max(sunAz.negate(), 0.0), 1.6);
  const transSun = hillaireTransmittanceNode(max(camAltM, 0.0), max(sunDir.y, 0.02));
  const warmScatter = mix(vec3(1.0, 0.44, 0.17), transSun.mul(vec3(1.15, 0.56, 0.24)), 0.45);
  skyGrad.addAssign(
    warmScatter.mul(twilight).mul(toSun).mul(exp(max(h, 0.0).negate().mul(5.2))).mul(0.72).mul(smoothstep(-0.1, 0.0, h)),
  );
  const venusBand = exp(pow(h.sub(0.085).mul(14.0), 2.0).negate()).mul(antiSun).mul(twilight).mul(0.24);
  skyGrad.addAssign(vec3(0.86, 0.48, 0.56).mul(venusBand));

  // Dual-lobe Mie solar aureole (always present on reflections and sky)
  const mieBroad = mieHGNode(cosS, float(0.62)).mul(0.45).mul(exp(max(h, 0.0).negate().mul(2.2)));
  const mieTight = pow(s, 28.0).mul(0.28);
  skyGrad.addAssign(atmoUniforms.sunTint.mul(mieBroad.add(mieTight)).mul(atmoUniforms.sunStrength));

  If(withExtras.greaterThan(0.5), () => {
    // High-altitude Arctic cirrus filaments
    const cir = arcticCirrusNode(d).mul(float(0.35).add(atmoUniforms.sunStrength.mul(0.65))).mul(float(0.25).add(day.mul(0.75)));
    If(cir.greaterThan(0.002), () => {
      const cirCol = mix(
        horizCol.mul(1.12),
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
  const mistCol = mistBase.add(atmoUniforms.sunTint.mul(sunAlign).mul(0.30).mul(atmoUniforms.sunStrength));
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
  const aerialCol = baseAerial.add(mieIn);
  return vec4(aerialCol, clamp(fogFactor, 0.0, 1.0));
});
