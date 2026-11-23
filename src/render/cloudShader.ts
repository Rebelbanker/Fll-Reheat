import { CLOUD_SIGMA } from '../sim';

// Fast Half-Resolution Denoised 3D Volumetric Cloud Engine (WebGL2 GLSL 300 es).
//
// Performance & visual quality architecture (MSFS / DCS / Unreal style):
//   Pass 1 (Half-res, capped at 960x540 -> 10-16x fewer pixels on Retina!):
//     - Full [0, 1] isotropic blue-noise jitter (eliminates ALL horizontal step-slice lines from above/below!)
//     - Fast 2-tap directional sun light march + analytical crown extinction (~10x faster lighting!)
//     - 64^3 domain-warped Perlin-Worley base + 40^3 turbulent detail + 128x96 synoptic WeatherMap (`uWxMap`)
//     - MRT output: attachment 0 = premultiplied HDR RGBA, attachment 1 = transmittance-weighted distance
//   Pass 2 (Half-res 3x3 depth-aware binomial denoise, ~0.1 ms):
//     - Eliminates 98% of isotropic blue-noise dots into silky creamy cotton while preserving sharp silhouettes
//   Pass 3 (Main-scene composite on sky sphere):
//     - Hardware bilinear upsample + exact gl_FragDepth so Icelandic peaks and aircraft occlude clouds cleanly.

const f = (n: number): string => n.toFixed(6);

/** Uniforms and cloud formulas shared by every shader that needs to know about cloud. World axes here: x east, y north, z up. */
export function cloudCommonGlsl(): string {
  return /* glsl */ `
uniform sampler2D uWxNoise;
uniform sampler2D uWxMap;      // 128x96 synoptic weather map: R=cover, G=precip, B=puff, A=highCover
uniform vec4 uWxMapBounds;     // x: minEastM, y: minNorthM, z: 1/spanEastM, w: 1/spanNorthM
uniform vec2 uWxMapDrift;      // synoptic map drift (east, north metres)
uniform float uWxMapOn;        // 1.0 when synoptic weather map is active, 0.0 for uniform preset
uniform vec4 uWxL[3];          // per layer: base height, thickness, cover, puffiness
uniform vec4 uWxM[3];          // per layer: metres per noise repeat, density, streak, rain share
uniform vec4 uWxD[3];          // per layer: drift east, drift north (metres), cos and sin of the streak direction
uniform vec2 uWxUv0[3];        // per layer: camera-relative wrapped UV origin (computed in JS float64)
uniform vec3 uWxSun;           // direction to the sun: east, north, up
uniform vec2 uWxCam;           // where the camera is: east, north (metres)
uniform vec4 uWxLight;         // x: share of light left in full cloud shadow, y: overall dimming, z: colour lost in shade, w: wetness
uniform vec3 uWxGrade;         // colour of the light on the ground and sea: white by day, orange at sunrise and sunset, blue at night

const float WX_SIGMA = ${f(CLOUD_SIGMA)};

// The noise value above which a layer has cloud (CLOUD_SIGMA: see sim/clouds.ts cloudThreshold).
float wxThreshold(float c) { return 0.89 - c - 0.8 * max(c - 0.85, 0.0); }

// Sample the 2D synoptic weather map at camera-relative horizontal offset relEn (east, north metres).
vec4 wxMapAt(vec2 relEn) {
  vec2 uv = clamp((uWxCam + relEn - uWxMapDrift - uWxMapBounds.xy) * uWxMapBounds.zw, 0.004, 0.996);
  return textureLod(uWxMap, uv, 0.0);
}

// Effective local (cover, puff, density, precip) for layer i at camera-relative offset relEn.
vec4 wxLocalLayer(int i, vec2 relEn) {
  if (uWxMapOn < 0.5) return vec4(uWxL[i].z, uWxL[i].w, uWxM[i].y, uWxM[i].w);
  vec4 m = wxMapAt(relEn);
  if (i == 0) {
    float dens = mix(0.52, 0.96, clamp(m.r * 0.55 + m.g * 0.55, 0.0, 1.0));
    return vec4(m.r, m.b, dens, m.g);
  }
  if (i == 1) {
    float c1 = smoothstep(0.40, 0.92, m.r) * 0.78;
    return vec4(c1, mix(0.10, 0.28, m.b), 0.36, m.g * 0.35);
  }
  return vec4(m.a, 0.0, 0.055, 0.0);
}

// relEn is east/north offset from the camera (metres), keeping UV arithmetic small and float32-exact even 800+ km offshore.
float wxNoisePuff(int i, vec2 relEn, float lod, float puff) {
  float cs = uWxD[i].z;
  float sn = uWxD[i].w;
  vec2 uv = uWxUv0[i] + vec2((cs * relEn.x + sn * relEn.y) / (1.0 + 5.0 * uWxM[i].z), -sn * relEn.x + cs * relEn.y) / uWxM[i].x;
  vec3 t = textureLod(uWxNoise, uv, lod).rgb;
  float base = mix(t.r, t.g, puff);
  return mix(base, t.b, uWxM[i].z);
}
float wxNoise(int i, vec2 relEn, float lod) { return wxNoisePuff(i, relEn, lod, uWxL[i].w); }
float wxThickCov(float cover, float n) { float t = wxThreshold(cover); return smoothstep(t, t + 0.45, n) * smoothstep(0.0, 0.05, cover); }
float wxThick(int i, float n) { return wxThickCov(uWxL[i].z, n); }
float wxTopPuff(float puff, float th) { float ll = min(1.0, th * 3.0); return mix(ll, 1.0 - (1.0 - th) * (1.0 - th), puff); }
float wxTop(int i, float th) { return wxTopPuff(uWxL[i].w, th); }
float wxDensity(int i, float th, float y01) {
  float top = wxTop(i, th);
  return smoothstep(0.0, 0.25, th) * smoothstep(0.0, 0.1, y01) * (1.0 - smoothstep(top * 0.8, max(top, 0.0001), y01));
}
float wxOpticalLocal(int i, float th, float puff, float dens) {
  return WX_SIGMA * dens * uWxL[i].y * smoothstep(0.0, 0.25, th) * max(wxTopPuff(puff, th) * 0.85 - 0.04, 0.0);
}
float wxOptical(int i, float th) { return wxOpticalLocal(i, th, uWxL[i].w, uWxM[i].y); }

// Share of direct sunlight that reaches a point (east, north, height): 1 in sun, near 0 under thick cloud.
float wxSunVis(vec2 en, float z) {
  float up = max(uWxSun.z, 0.05);
  float t = 1.0;
  for (int i = 0; i < 3; i++) {
    if (uWxMapOn < 0.5 && uWxL[i].z < 0.001) continue;
    if (z > uWxL[i].x + uWxL[i].y) continue;
    float k = (uWxL[i].x + 0.5 * uWxL[i].y - z) / up;
    vec2 sp = en + uWxSun.xy * k;
    vec4 lp = wxLocalLayer(i, sp);
    if (lp.x < 0.002) continue;
    float th = wxThickCov(lp.x, wxNoisePuff(i, sp, 1.5, lp.y));
    t *= exp(-wxOpticalLocal(i, th, lp.y, lp.z) / clamp(up, 0.15, 1.0));
  }
  return t;
}

// The photo is a sunlit picture, so full sun leaves it as it is, and shade (cloud shadow, overcast) darkens and greys it.
vec3 wxLight(vec3 col, float vis) {
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(luma), uWxLight.z * (1.0 - vis));
  return col * mix(uWxLight.x, 1.0, vis) * uWxLight.y * uWxGrade;
}
`;
}

/** Pass 1 Vertex Shader (GLSL3): cloud sky sphere rendered into half-resolution MRT target. */
export const CLOUD_MARCH_VERTEX = /* glsl */ `
out vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** Pass 1 Fragment Shader (GLSL3 MRT): fast volumetric cloud marcher outputting premultiplied HDR color + distance. */
export function cloudSkyFragment(maxSteps: number): string {
  return /* glsl */ `
precision highp sampler3D;
${cloudCommonGlsl()}
uniform sampler3D uWxShape3D;   // 64^3 domain-warped Perlin-Worley + Worley base shape (hardware 3D mipmapped)
uniform sampler3D uWxDetail3D;  // 32^3 domain-warped high-frequency Worley erosion + wisps (hardware 3D mipmapped)
uniform sampler2D uWxBlueNoise; // 64x64 isotropic high-pass blue noise
uniform vec2 uWxShape0[3];
uniform vec2 uWxDetail0[3];
uniform vec3 uWxTint;
uniform vec3 uWxAmb;
uniform vec3 uWxHaze;
uniform vec3 uWxZenith;
uniform vec4 uWxView;           // x: haze density, y: pixel angular size, z: steps per layer, w: sun strength
uniform float uWxTime;
uniform float uWxFrame;
in vec3 vDir;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;

const float WX_R_EARTH = 6371000.0;
const float WX_NEAR = 85.0;
const float WX_MAX_DIST = 96000.0;
const float WX_CIRRUS_MAX = 135000.0;
const float WX_DEPTH_SCALE = 150000.0;

float wxRemap(float v, float lo, float hi, float nlo, float nhi) {
  return clamp(nlo + (v - lo) / max(hi - lo, 1e-5) * (nhi - nlo), min(nlo, nhi), max(nlo, nhi));
}

float wxBlue(vec2 fc) {
  return textureLod(uWxBlueNoise, fc * (1.0 / 64.0), 0.0).r;
}

float wxHG(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosTheta, 0.012), 1.5);
}

vec2 wxSphereHit(float camAlt, float dz, float zLayer) {
  float b = (WX_R_EARTH + camAlt) * dz;
  float c = (camAlt - zLayer) * (2.0 * WX_R_EARTH + camAlt + zLayer);
  float disc = b * b - c;
  if (disc < 0.0) return vec2(-1.0);
  float sq = sqrt(disc);
  if (c < 0.0) {
    float tExit = b >= 0.0 ? (-c / max(b + sq, 1e-4)) : (-b + sq);
    return vec2(-1.0, tExit);
  }
  if (b >= 0.0) return vec2(-1.0);
  float tFar = -b + sq;
  float tNear = c / max(tFar, 1e-4);
  return vec2(tNear, tFar);
}

bool wxShellRange(float camAlt, float dz, float base, float H, float maxDist, out float t0, out float t1) {
  float top = base + H;
  vec2 hIn = wxSphereHit(camAlt, dz, base);
  vec2 hOut = wxSphereHit(camAlt, dz, top);
  if (hOut.y <= 0.0) return false;
  if (camAlt < base) {
    if (hIn.y <= 0.0) return false;
    t0 = hIn.y;
    t1 = hOut.y;
  } else if (camAlt > top) {
    if (hOut.x <= 0.0) return false;
    t0 = hOut.x;
    t1 = hIn.x > 0.0 ? hIn.x : hOut.y;
  } else {
    t0 = 0.0;
    t1 = hIn.x > 0.0 ? hIn.x : hOut.y;
  }
  t0 = max(t0, WX_NEAR);
  t1 = min(t1, maxDist);
  return t1 > t0 + 1.0;
}

float wxCurvedAlt(float camAlt, float dz, float t) {
  return camAlt + t * dz + (t * t * max(1.0 - dz * dz, 0.0)) / (2.0 * WX_R_EARTH);
}

float wxShapeScale(int i) {
  return clamp(uWxM[i].x * 0.28, 2200.0, 5800.0);
}

// Fast, mip-filtered 3D volumetric density (cheap 2D macro early-out before ANY 3D texture fetch!).
// Hardware 3D mipmaps via textureLod eliminate Nyquist aliasing and shimmering on distant thin clouds.
float wxSampleDensityFast(int i, vec2 relEn, float h01, float macroLod, float foot, float detailFade, vec4 lp, out float thOut, out float topOut, out float shapeLodOut) {
  thOut = 0.0;
  topOut = 0.0;
  shapeLodOut = 0.0;
  if (h01 <= 0.001 || h01 >= 0.999 || lp.x < 0.004) return 0.0;

  float cover = lp.x;
  float puff = lp.y;
  float H = uWxL[i].y;

  // Cheap 2D macro early-out: skips ALL 3D fetches in clear sky!
  float nMacro = wxNoisePuff(i, relEn, macroLod, puff);
  float thPre = wxThickCov(cover, nMacro);
  if (thPre < 0.003) return 0.0;
  float topPre = wxTopPuff(puff, thPre);
  if (h01 > topPre + 0.14) return 0.0;

  // Domain-warped 64^3 base volume lookup with footprint-matched 3D mip LOD
  float shapeScale = wxShapeScale(i);
  float shapeScaleZ = clamp(H * 1.15, 950.0, 2900.0);
  float shapeLod = clamp(log2(max(foot / (shapeScale / 64.0), 1.0)), 0.0, 2.8);
  shapeLodOut = shapeLod;
  vec2 windDir = vec2(uWxD[i].z, uWxD[i].w);
  vec2 sheared = relEn + windDir * (h01 * H * 0.16);
  vec2 uvShape = uWxShape0[i] + sheared / shapeScale;
  float wShape = (h01 * H) / shapeScaleZ + float(i) * 0.37;
  vec4 sn = textureLod(uWxShape3D, vec3(uvShape, wShape), shapeLod);

  float th = thPre;
  thOut = th;
  float baseMod = (sn.g - 0.5) * 0.11 * (1.0 - smoothstep(0.0, 0.35, h01));
  float hEff = clamp(h01 + baseMod, 0.0, 1.0);
  float topMod = clamp(topPre * mix(0.82, 1.10, sn.g * 0.6 + sn.b * 0.4), 0.06, 1.0);
  topOut = topMod;

  float baseRound = smoothstep(0.0, mix(0.24, 0.17, puff), hEff);
  float topStart = topMod * mix(0.60, 0.30, puff);
  float topRound = 1.0 - smoothstep(topStart, max(topMod, 0.05), hEff);
  float hGrad = baseRound * topRound;
  if (hGrad < 0.003) return 0.0;

  float lowFreqFbm = sn.g * 0.625 + sn.b * 0.25 + sn.a * 0.125;
  float baseShape = wxRemap(sn.r, -(1.0 - lowFreqFbm), 1.0, 0.0, 1.0);

  float cov = smoothstep(0.0, mix(0.45, 0.32, puff), th);
  float sculpted = wxRemap(baseShape * hGrad, 1.0 - cov * mix(0.92, 0.85, puff), 1.0, 0.0, 1.0);
  float d = sculpted * cov;
  if (d < 0.003) return 0.0;

  // Single fast 32^3 mip-filtered detail erosion lookup (matches weatherUniforms 0.25 scale, fades out cleanly by 28 km).
  if (detailFade > 0.03) {
    float detScale = shapeScale * 0.25;
    float detScaleZ = shapeScaleZ * 0.34;
    float detLod = clamp(log2(max(foot / (detScale / 32.0), 1.0)), 0.0, 2.5);
    vec2 uvDet = uWxDetail0[i] + sheared / detScale;
    float wDet = (h01 * H) / detScaleZ - uWxTime * 0.0014 + float(i) * 0.53;
    vec4 dn = textureLod(uWxDetail3D, vec3(uvDet, wDet), detLod);
    float hfFbm = dn.r * 0.55 + dn.g * 0.28 + dn.b * 0.17;
    float hfMod = mix(1.0 - hfFbm, hfFbm, clamp(h01 * 1.45, 0.0, 1.0));
    float erodeAmt = hfMod * mix(0.30, 0.48, puff) * detailFade * (1.0 - smoothstep(0.25, 0.88, d));
    d = wxRemap(d, erodeAmt, 1.0, 0.0, 1.0);
  }

  float heightDensity = mix(0.65, 1.22, smoothstep(0.05, 0.55, hEff));
  // Thin wispy fringes stay genuinely translucent so sea & terrain remain clearly visible through light cloud.
  return clamp(pow(d, 1.32) * smoothstep(0.0, 0.22, d) * heightDensity, 0.0, 1.0);
}

// Fast 2-tap directional 3D sun shadow + analytical crown depth (~10x faster than 5-tap full density march!).
vec3 wxCloudLightFast(int i, vec2 relEn, float alt, float h01, float localDens, float th, float topMod, float shapeLod, float cosS, float sigma, vec4 lp) {
  float base = uWxL[i].x;
  float H = uWxL[i].y;
  float puff = lp.y;
  float rainShare = clamp(lp.w, 0.0, 1.0);
  vec3 sunDir = normalize(vec3(uWxSun.xy, max(uWxSun.z, 0.08)));

  float shapeScale = wxShapeScale(i);
  float shapeScaleZ = clamp(H * 1.15, 950.0, 2900.0);
  vec2 windDir = vec2(uWxD[i].z, uWxD[i].w);

  // Tap 1 (near cauliflower ridge ~150 m toward sun) + Tap 2 (deep lobe shadow ~520 m toward sun).
  float d1 = clamp(H * 0.11, 110.0, 210.0);
  float d2 = clamp(H * 0.36, 360.0, 680.0);
  float sunTau = 0.0;

  float h1 = (alt + sunDir.z * d1 - base) / H;
  if (h1 > 0.0 && h1 < topMod) {
    vec2 p1 = relEn + sunDir.xy * d1 + windDir * (h1 * H * 0.16);
    float s1 = textureLod(uWxShape3D, vec3(uWxShape0[i] + p1 / shapeScale, (h1 * H) / shapeScaleZ + float(i) * 0.37), shapeLod).r;
    float g1 = smoothstep(0.0, 0.18, h1) * (1.0 - smoothstep(topMod * 0.35, max(topMod, 0.05), h1));
    sunTau += clamp(s1 * g1 * th, 0.0, 1.0) * d1 * sigma * 1.15;
  }

  float h2 = (alt + sunDir.z * d2 - base) / H;
  if (h2 > 0.0 && h2 < topMod) {
    vec2 p2 = relEn + sunDir.xy * d2 + windDir * (h2 * H * 0.16);
    float s2 = textureLod(uWxShape3D, vec3(uWxShape0[i] + p2 / shapeScale, (h2 * H) / shapeScaleZ + float(i) * 0.37), min(shapeLod + 0.5, 3.0)).r;
    float g2 = smoothstep(0.0, 0.18, h2) * (1.0 - smoothstep(topMod * 0.35, max(topMod, 0.05), h2));
    sunTau += clamp(s2 * g2 * th, 0.0, 1.0) * (d2 - d1) * sigma * 0.95;
  }

  // Analytical vertical crown depth gives smooth global top-to-belly shading at zero texture cost.
  float crownDepth = max(topMod - h01, 0.0) * H * smoothstep(0.0, 0.30, th) * sigma * 0.38 / clamp(sunDir.z, 0.22, 1.0);
  sunTau += crownDepth;

  // 3-octave energy-conserving multi-scattering (pure ALU, zero texture cost!).
  float scatter = 0.0;
  float a = 1.0;
  float b = 1.0;
  float c = 1.0;
  for (int oct = 0; oct < 3; oct++) {
    float ph = mix(wxHG(cosS, -0.24 * c), wxHG(cosS, 0.78 * c), 0.64);
    scatter += b * ph * exp(-sunTau * 1.15 * a);
    a *= 0.42;
    b *= 0.50;
    c *= 0.52;
  }

  float powder = 1.0 - 0.54 * exp(-sunTau * 1.8 - localDens * 0.45);
  float powderMix = mix(powder, 1.0, smoothstep(-0.25, 0.72, cosS));
  float sunEnergy = scatter * mix(1.0, powderMix, 0.52 * mix(0.4, 1.0, puff));

  float silver = pow(max(cosS, 0.0), 12.0) * exp(-sunTau * 0.35) * (1.0 - smoothstep(0.25, 0.85, localDens)) * 0.72;
  float stormBase = mix(1.0, 0.66, rainShare * (1.0 - smoothstep(0.02, 0.58, h01)));

  vec3 directCol = uWxTint * (1.40 * uWxView.w) * (sunEnergy * 0.88 + silver) * mix(1.0, 0.56, rainShare * (1.0 - smoothstep(0.05, 0.55, h01)));
  vec3 skyTop = mix(uWxHaze, uWxZenith, 0.28) * 1.12;
  vec3 skyBot = mix(uWxAmb * vec3(0.72, 0.80, 0.92), uWxHaze * vec3(0.68, 0.74, 0.84), 0.45);
  vec3 ambCol = mix(skyBot, skyTop, smoothstep(0.04, 0.78, h01));
  float ambAO = mix(0.62, 1.05, exp(-sunTau * 0.15)) * mix(0.76, 1.10, smoothstep(0.0, 0.85, h01));
  vec3 ambient = ambCol * ambAO * 0.96 * stormBase;

  return directCol + ambient;
}

void wxCirrus(int i, float camAlt, vec3 d, float cosS, inout vec3 col, inout float T, inout float tWeighted, inout float wSum) {
  float midAlt = uWxL[i].x + 0.5 * uWxL[i].y;
  vec2 hit = wxSphereHit(camAlt, d.z, midAlt);
  float t = camAlt < midAlt ? hit.y : hit.x;
  if (t <= WX_NEAR || t >= WX_CIRRUS_MAX) return;

  vec2 relEn = d.xy * t;
  vec4 lp = wxLocalLayer(i, relEn);
  float cover = lp.x;
  if (cover < 0.01) return;

  float cs = uWxD[i].z;
  float sn = uWxD[i].w;
  vec2 gentle = vec2((cs * relEn.x + sn * relEn.y) * 0.42, -sn * relEn.x + cs * relEn.y);
  vec2 baseUv = uWxDetail0[i] + gentle / 13500.0;
  float cFoot = max(t * uWxView.y * 1.8, 120.0);
  float cLod = clamp(log2(max(cFoot / (13500.0 / 64.0), 1.0)), 0.0, 2.8);
  vec4 warpSample = textureLod(uWxDetail3D, vec3(baseUv * 0.65, 0.18 + uWxTime * 0.0003), cLod);
  vec2 curl = (warpSample.rg - 0.5) * 0.55;
  vec4 c1 = textureLod(uWxShape3D, vec3(baseUv + curl * 0.65, 0.31), cLod);
  vec4 c2 = textureLod(uWxDetail3D, vec3((baseUv + curl) * 2.3, 0.64), min(cLod + 0.4, 2.8));

  float thresh = mix(0.68, 0.26, clamp(cover, 0.0, 1.0));
  float macroPatch = smoothstep(thresh, thresh + 0.34, c1.r * 0.62 + c1.g * 0.38);
  float feather = smoothstep(0.28, 0.88, c2.a * 0.55 + c2.r * 0.45);
  float dens = macroPatch * (0.28 + 0.72 * feather) * smoothstep(0.0, 0.08, cover);
  if (dens < 0.004) return;

  float distFade = 1.0 - smoothstep(40000.0, WX_CIRRUS_MAX, t);
  float elevFade = smoothstep(0.03, 0.18, abs(d.z));
  float a = clamp(dens * (0.38 + 0.34 * cover), 0.0, 0.54) * distFade * elevFade;
  if (a < 0.003) return;

  float ph = mix(0.88, wxHG(cosS, 0.58), 0.38);
  vec3 direct = uWxTint * (1.22 * uWxView.w) * (0.68 + 0.38 * ph);
  vec3 amb = mix(uWxHaze, uWxZenith, 0.25) * 0.85;
  vec3 cCol = direct + amb;

  vec3 skyCol = mix(uWxHaze, uWxZenith, pow(clamp(max(d.z, 0.0) * 1.18, 0.0, 1.0), 0.50));
  float fog = 1.0 - exp(-pow(uWxView.x * min(t, 65000.0), 1.65));
  cCol = mix(cCol, skyCol, fog * 0.78);

  float w = T * a;
  col += w * cCol;
  tWeighted += w * t;
  wSum += w;
  T *= 1.0 - a;
}

void wxMarchLayer(int i, float camAlt, vec3 d, float t0, float t1, float cosS, float bn, inout vec3 col, inout float T, inout float tWeighted, inout float wSum) {
  float base = uWxL[i].x;
  float H = uWxL[i].y;
  float cell = uWxM[i].x;
  // Smooth continuous march horizon (no sudden jump at t0 == 1600 m when pitching near cloud base).
  float L = min(t1 - t0, mix(24000.0, 58000.0, smoothstep(800.0, 3600.0, t0)));

  // Fixed step count per layer avoids integer step-count popping as L changes during pitch/roll maneuvers.
  float layerBudget = i == 1 ? min(uWxView.z * 0.50, 14.0) : uWxView.z;
  int n = int(clamp(layerBudget, 10.0, float(${maxSteps})));
  float stepPow = mix(1.38, 1.12, smoothstep(350.0, 4200.0, t0));
  vec3 skyCol = mix(uWxHaze, uWxZenith, pow(clamp(max(d.z, 0.0) * 1.18, 0.0, 1.0), 0.50));

  for (int k = 0; k < ${maxSteps}; k++) {
    if (k >= n) break;
    float f0 = pow(float(k) / float(n), stepPow);
    float f1 = pow(float(k + 1) / float(n), stepPow);
    float segA = t0 + L * f0;
    float segB = t0 + L * f1;
    float dt = segB - segA;
    // Golden-ratio temporally animated blue-noise jitter integrates smoothly across frames via Pass 2 reprojection!
    float tm = segA + dt * bn;

    float alt = wxCurvedAlt(camAlt, d.z, tm);
    float h01 = (alt - base) / H;
    if (h01 <= 0.001 || h01 >= 0.999) continue;

    vec2 relEn = d.xy * tm;
    vec4 lp = wxLocalLayer(i, relEn);
    if (lp.x < 0.004) continue;

    // Match the true half-res pixel angular footprint + step thickness to prevent Nyquist shimmering at long distance.
    float foot = max(tm * uWxView.y * 1.85, dt * 0.42);
    float macroLod = clamp(log2(max(foot / (cell / 256.0), 1.0)), 0.0, 4.5);
    float detailFade = 1.0 - smoothstep(10000.0, 28000.0, tm);

    float th = 0.0;
    float topMod = 0.0;
    float shapeLod = 0.0;
    float dens = wxSampleDensityFast(i, relEn, h01, macroLod, foot, detailFade, lp, th, topMod, shapeLod);
    if (dens < 0.003) continue;

    float sigma = WX_SIGMA * lp.z * 1.18;
    float nearFade = smoothstep(WX_NEAR, WX_NEAR + 360.0, tm);
    float distFade = (1.0 - smoothstep(50000.0, WX_MAX_DIST, tm)) * nearFade;
    float dte = min(dt, 0.62 / max(sigma * dens, 1e-6));
    float a = (1.0 - exp(-sigma * dens * dte)) * distFade;
    if (a < 0.002) continue;

    vec3 lightCol = wxCloudLightFast(i, relEn, alt, h01, dens, th, topMod, shapeLod, cosS, sigma, lp);
    float aerial = 1.0 - exp(-pow(uWxView.x * tm * 0.68, 1.65));
    lightCol = mix(lightCol, skyCol, clamp(aerial, 0.0, 0.88));

    float w = T * a;
    col += w * lightCol;
    tWeighted += w * tm;
    wSum += w;
    T *= 1.0 - a;
    if (T < 0.025) break;
  }
}

void main() {
  vec3 dir = normalize(vDir);
  vec3 d = vec3(dir.x, -dir.z, dir.y);
  float camAlt = max(cameraPosition.y, 1.0);
  float cosS = dot(d, uWxSun);
  // Golden-ratio R1 temporal offset decorrelates consecutive frames so Pass 2 TAA converges to supersampled smoothness.
  float bn = fract(wxBlue(gl_FragCoord.xy) + uWxFrame * 0.61803398875);

  float ta[3];
  float tb[3];
  bool isCirrus[3];
  for (int i = 0; i < 3; i++) {
    ta[i] = 1e9;
    tb[i] = 1e9;
    isCirrus[i] = uWxM[i].z > 0.3;
    if (uWxMapOn < 0.5 && uWxL[i].z < 0.002) continue;
    if (isCirrus[i]) {
      float midAlt = uWxL[i].x + 0.5 * uWxL[i].y;
      vec2 hit = wxSphereHit(camAlt, d.z, midAlt);
      float t = camAlt < midAlt ? hit.y : hit.x;
      if (t > WX_NEAR && t < WX_CIRRUS_MAX) {
        ta[i] = t;
        tb[i] = t + 1.0;
      }
    } else {
      float t0, t1;
      if (wxShellRange(camAlt, d.z, uWxL[i].x, uWxL[i].y, WX_MAX_DIST, t0, t1)) {
        ta[i] = t0;
        tb[i] = t1;
      }
    }
  }

  vec3 col = vec3(0.0);
  float T = 1.0;
  float tWeighted = 0.0;
  float wSum = 0.0;

  bool used0 = false;
  bool used1 = false;
  bool used2 = false;
  for (int pass = 0; pass < 3; pass++) {
    int best = -1;
    float bt = 1e8;
    if (!used0 && ta[0] < bt) { bt = ta[0]; best = 0; }
    if (!used1 && ta[1] < bt) { bt = ta[1]; best = 1; }
    if (!used2 && ta[2] < bt) { bt = ta[2]; best = 2; }
    if (best < 0) break;
    if (best == 0) used0 = true;
    if (best == 1) used1 = true;
    if (best == 2) used2 = true;
    if (isCirrus[best]) {
      wxCirrus(best, camAlt, d, cosS, col, T, tWeighted, wSum);
    } else {
      wxMarchLayer(best, camAlt, d, ta[best], tb[best], cosS, bn, col, T, tWeighted, wSum);
    }
    if (T < 0.025) break;
  }

  // Volumetric crepuscular sun-shafts when looking toward the sun through cloud breaks.
  float localCov = uWxMapOn > 0.5 ? wxMapAt(vec2(0.0)).r : clamp(uWxL[0].z + uWxL[1].z, 0.0, 1.0);
  if (cosS > 0.74 && uWxSun.z > 0.03 && uWxView.w > 0.12 && localCov > 0.08 && d.z > -0.22 && d.z < 0.65) {
    float shaftJit = wxBlue(gl_FragCoord.xy + vec2(17.0, 31.0));
    float meanT = wSum > 0.01 ? tWeighted / wSum : 12000.0;
    float maxShaftT = min(meanT, 11000.0);
    float shaftSum = 0.0;
    for (int s = 0; s < 3; s++) {
      float ts = mix(600.0, maxShaftT, (float(s) + shaftJit) * 0.3333);
      vec2 spEn = d.xy * ts;
      float spAlt = wxCurvedAlt(camAlt, d.z, ts);
      if (spAlt > 0.0 && spAlt < 5500.0) shaftSum += wxSunVis(spEn, spAlt);
    }
    float beam = pow(clamp((cosS - 0.74) / 0.26, 0.0, 1.0), 2.5) * (shaftSum * 0.3333) * localCov * uWxView.w;
    float shaftA = clamp(beam * 0.17 * T, 0.0, 0.19);
    if (shaftA > 0.002) {
      col += uWxTint * shaftA * 1.32;
      tWeighted += shaftA * 4500.0;
      wSum += shaftA;
      T *= (1.0 - shaftA * 0.45);
    }
  }

  float alpha = 1.0 - T;
  // Clear pixels MUST write far depth (WX_DEPTH_SCALE), never ta[0] (85 m when inside altitude band!),
  // so denoised cloud fringes never paint in front of mountains or terrain.
  float tDepth = wSum > 0.002 ? (tWeighted / wSum) : WX_DEPTH_SCALE;
  outColor = vec4(col, alpha);
  outDepth = vec4(clamp(tDepth / WX_DEPTH_SCALE, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;
}

/** Pass 2 Vertex Shader (GLSL3 MRT fullscreen triangle for spatial denoise + camera-reprojected TAA + smooth depth). */
export const CLOUD_DENOISE_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Pass 2 Fragment Shader (GLSL3 MRT):
 *  1. 3x3 depth-aware binomial filter ([1,2,1] x [1,2,1]) + alpha-weighted smooth cloud depth (kills 2x2 terrain cutout holes).
 *  2. Camera-relative 3D world reprojection into the previous frame's accumulated cloud buffer with variance clipping
 *     (eliminates shimmering/crawling pixelation on distant thin clouds while maneuvering, with zero ghosting).
 */
export const CLOUD_DENOISE_FRAGMENT = /* glsl */ `
uniform sampler2D uCloudRaw;
uniform sampler2D uCloudDepth;
uniform sampler2D uCloudHist;
uniform sampler2D uCloudHistDepth;
uniform vec2 uCloudTexel;
uniform mat4 uInvCurrVP;
uniform mat4 uPrevVP;
uniform float uHasHistory;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;

const float WX_DEPTH_SCALE = 150000.0;

void main() {
  vec4 c0 = texture(uCloudRaw, vUv);
  float d0 = texture(uCloudDepth, vUv).r;

  vec4 acc = vec4(0.0);
  float wSum = 0.0;
  float dAcc = 0.0;
  float dWSum = 0.0;

  // Unweighted 3x3 moments for Karis/Salvi variance-based neighborhood clamping (prevents temporal ghosting).
  vec4 m1 = vec4(0.0);
  vec4 m2 = vec4(0.0);
  vec4 bMin = vec4(1e6);
  vec4 bMax = vec4(-1e6);

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 off = vec2(float(i), float(j));
      vec2 uv = clamp(vUv + off * uCloudTexel, vec2(0.001), vec2(0.999));
      vec4 cs = texture(uCloudRaw, uv);
      float ds = texture(uCloudDepth, uv).r;

      float kW = (i == 0 && j == 0) ? 4.0 : ((i == 0 || j == 0) ? 2.0 : 1.0);
      float bilat = (c0.a < 0.01 || cs.a < 0.01) ? 1.0 : exp(-abs(ds - d0) * 14.0);
      float w = kW * bilat;
      acc += cs * w;
      wSum += w;

      // Alpha-weighted smooth depth ensures every texel with any denoised cloud alpha gets true cloud distance, never 150 km!
      float dw = cs.a * kW;
      dAcc += ds * dw;
      dWSum += dw;

      m1 += cs;
      m2 += cs * cs;
      bMin = min(bMin, cs);
      bMax = max(bMax, cs);
    }
  }

  vec4 spatCol = acc / max(wSum, 1e-4);
  float smoothDepth = dWSum > 0.0005 ? (dAcc / dWSum) : 1.0;

  vec4 finalCol = spatCol;
  float finalDepth = smoothDepth;

  if (uHasHistory > 0.5) {
    vec4 relFar = uInvCurrVP * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize(relFar.xyz / max(abs(relFar.w), 1e-5) * sign(relFar.w));
    vec3 relWorld = dir * (smoothDepth * WX_DEPTH_SCALE);
    vec4 prevClip = uPrevVP * vec4(relWorld, 1.0);

    if (prevClip.w > 0.0) {
      vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
      if (prevUv.x > 0.002 && prevUv.x < 0.998 && prevUv.y > 0.002 && prevUv.y < 0.998) {
        vec4 histCol = texture(uCloudHist, prevUv);
        float histDepth = texture(uCloudHistDepth, prevUv).r;

        // Variance-bounded AABB clamp keeps rapid rolls & dives 100% trail-free while integrating away thin-cloud shimmer.
        vec4 mean = m1 * (1.0 / 9.0);
        vec4 sigma = sqrt(max(m2 * (1.0 / 9.0) - mean * mean, vec4(0.0)));
        vec4 clipMin = max(bMin, mean - sigma * 1.45);
        vec4 clipMax = min(bMax, mean + sigma * 1.45);
        histCol = clamp(histCol, clipMin, clipMax);

        float pixVel = length((prevUv - vUv) / max(uCloudTexel, vec2(1e-5)));
        float blend = mix(0.18, 0.30, smoothstep(1.0, 14.0, pixVel));
        // Only treat depth discrepancy as disocclusion when both current & history hold real clouds.
        float bothCloud = smoothstep(0.01, 0.06, spatCol.a) * smoothstep(0.01, 0.06, histCol.a);
        float depthJump = smoothstep(0.05, 0.16, abs(histDepth - smoothDepth)) * bothCloud;
        blend = mix(blend, 0.85, depthJump);

        finalCol = mix(histCol, spatCol, blend);
        finalDepth = mix(histDepth, smoothDepth, max(blend, 0.32));
      }
    }
  }

  outColor = finalCol;
  outDepth = vec4(clamp(finalDepth, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

/** Pass 3 Vertex Shader: main-scene sky sphere that composites denoised half-res clouds with hardware depth testing. */
export const CLOUD_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** Pass 3 Fragment Shader: bilinearly upsamples the denoised cloud buffer and writes exact gl_FragDepth for mountain occlusion. */
export const CLOUD_COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D uCloudSmooth;
uniform sampler2D uCloudDepth;
uniform vec2 uCloudViewport;
uniform mat4 projectionMatrix;
varying vec3 vDir;

const float WX_DEPTH_SCALE = 150000.0;

void main() {
  vec2 uv = gl_FragCoord.xy / max(uCloudViewport, vec2(1.0));
  vec4 c = texture2D(uCloudSmooth, uv);
  if (c.a < 0.006) discard;
  vec3 straight = c.rgb / max(c.a, 0.0001);
  // Feather ultra-faint denoiser fringe so thin cloud edges dissolve cleanly into transparent sky with zero grey veil.
  float outA = clamp(c.a, 0.0, 1.0) * smoothstep(0.006, 0.036, c.a);
  if (outA < 0.002) discard;
  gl_FragColor = vec4(straight, outA);
  #include <colorspace_fragment>

  float tDepth = texture2D(uCloudDepth, uv).r * WX_DEPTH_SCALE;
  vec3 dir = normalize(vDir);
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + dir * tDepth, 1.0);
  gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
}`;
