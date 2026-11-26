import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, PlaneGeometry, ShaderMaterial, UniformsLib, UniformsUtils, Vector3,
} from 'three';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, SUN_TINT } from './sky';

// Physically-grounded GPU water interaction for Soviet Northern Fleet ships underway:
//   1. Animated Kelvin 19.47° V-wake (divergent echelon crests + transverse stern ripples + wave-slope sun/sky shading),
//      turbulent twin-screw stern propeller boil with turquoise subsurface bubble tint, hull waterline wash collar,
//      and aerated bow mustache foam — all streaming ASTERN (+z) from the bow stem (-z).
//   2. Curved 3D bow-wave spray sheets ("bone in her teeth") rising at the stem (-L/2) and curling outward & ASTERN (+z).
//
// Ship-local axes (matching shipMeshes.ts & strikeView.ts):
//   -z = forward (bow stem at z = -L/2)
//   +z = astern  (transom stern at z = +L/2, wake trails to z = +6*L)
//   +x = starboard, -x = port, y = 0 = waterline.

export const KELVIN_TAN = Math.tan(Math.asin(1 / 3)); // tan(19.4712°) = 1 / sqrt(8) ≈ 0.35355

/** Shared live uniforms updated once per frame from StrikeView.update(). */
const SHARED = {
  uTime: { value: 0 },
  uSunDir: { value: new Vector3().copy(SUN_DIRECTION) },
  uSunTint: { value: new Color().copy(SUN_TINT) },
  uHorizon: { value: new Color().copy(HORIZON) },
  uDay: { value: SKY_LIGHT.day },
};

/** Advance animated water flow and sync sun/sky lighting across all active ship wakes. */
export function updateShipWakes(nowS: number): void {
  SHARED.uTime.value = nowS % 3600;
  SHARED.uSunDir.value.copy(SUN_DIRECTION);
  SHARED.uSunTint.value.copy(SUN_TINT);
  SHARED.uHorizon.value.copy(HORIZON);
  SHARED.uDay.value = SKY_LIGHT.day;
}

/** Realistic underway steaming speed (m/s) by ship class (14–24 knots). */
export function shipUnderwaySpeedMs(shipId: string): number {
  if (shipId === 'ship-kirov' || shipId === 'ship-slava' || shipId === 'ship-sovremenny' || shipId === 'ship-udaloy' || shipId === 'ship-kashin' || shipId === 'ship-krivak') return 12.0; // ~23 kt
  if (shipId === 'ship-kiev' || shipId === 'ship-kresta2' || shipId === 'ship-sverdlov') return 10.5; // ~20 kt
  if (shipId === 'ship-alligator' || shipId === 'ship-ropucha') return 8.8; // ~17 kt
  return 7.8; // ~15 kt (Ro-Ro, Chilikin oiler, Balzam AGI)
}

const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.07 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}
`;

const WAKE_VERT = /* glsl */ `
#include <fog_pars_vertex>
varying vec2 vLocal;
varying vec3 vWorldPos;
varying vec3 vShipFwd;
varying vec3 vShipRight;

void main() {
  vLocal = position.xz;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  // Ship forward (-z) and starboard (+x) in world space for physically oriented wave-slope lighting
  vShipFwd = normalize((modelMatrix * vec4(0.0, 0.0, -1.0, 0.0)).xyz);
  vShipRight = normalize((modelMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const WAKE_FRAG = /* glsl */ `
#include <fog_pars_fragment>
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunTint;
uniform vec3 uHorizon;
uniform float uDay;
uniform float uLength;
uniform float uBeam;
uniform float uSpeed;
uniform float uPhase;

varying vec2 vLocal;
varying vec3 vWorldPos;
varying vec3 vShipFwd;
varying vec3 vShipRight;

${NOISE_GLSL}

// Smooth ship waterline half-beam as a function of distance astern of bow stem s = z + L/2.
float hullHalfBeam(float s, float L, float W) {
  float t = clamp(s / L, 0.0, 1.0);
  float bowFlare = smoothstep(0.0, 0.24, t);
  bowFlare = pow(bowFlare, 0.68);
  float sternTaper = 1.0 - 0.18 * smoothstep(0.80, 1.0, t);
  return W * 0.47 * bowFlare * sternTaper;
}

void main() {
  float L = uLength;
  float W = uBeam;
  // s = distance ASTERN from bow stem (-L/2). s = 0 at bow, s = L at stern, s > L trailing behind ship!
  float s = vLocal.y + L * 0.5;
  float ax = abs(vLocal.x);
  float sideSign = vLocal.x >= 0.0 ? 1.0 : -1.0;

  if (s < -6.0 || s > L * 6.1) discard;

  // Mask interior of hull so wake plane never clips through low weather/tank decks.
  float hBeam = hullHalfBeam(s, L, W);
  float insideHull = smoothstep(0.02 * L, 0.07 * L, s) * (1.0 - smoothstep(0.94 * L, 0.99 * L, s))
                   * (1.0 - smoothstep(hBeam * 0.72, hBeam * 0.92, ax));
  float hullMask = 1.0 - insideHull;
  if (hullMask < 0.01) discard;

  // Flow coordinate moving ASTERN (+s) at ship speed: water parcels stream from bow toward stern!
  float flow = uTime * uSpeed;
  float sFlow = s - flow;

  // Multi-scale aerated foam & bubble turbulence streaming astern
  float nCoarse = fbm3(vec2(vLocal.x * 0.095 + uPhase, sFlow * 0.032));
  float nMid = fbm3(vec2(vLocal.x * 0.24 - uPhase * 0.7, sFlow * 0.105));
  float nFine = vnoise(vec2(vLocal.x * 0.62, sFlow * 0.34));
  float foamTex = clamp(nCoarse * 0.45 + nMid * 0.38 + nFine * 0.17, 0.0, 1.0);

  // ---- 1. Bow Wave Cutwater Surge & Flared Mustache (sweeping OUTWARD and ASTERN from s = 0) ----
  float bowEnv = smoothstep(-2.8, 1.5, s) * (1.0 - smoothstep(0.18 * L, 0.52 * L, s));
  // Outer bow-wave shoulder line flares outward as s increases astern
  float bowLine = hBeam + max(s, 0.0) * 0.24;
  float bowDist = ax - bowLine;
  float bowBand = exp(-pow(max(bowDist, 0.0) / max(3.2, W * 0.28 + s * 0.08), 1.65))
                * smoothstep(-W * 0.18, 0.8, bowDist + 1.4);
  // Crisp leading spray crest right along the bow cutwater
  float bowCrest = exp(-pow((bowDist - 0.6) / max(1.6, W * 0.10), 2.0)) * (1.0 - smoothstep(0.05 * L, 0.26 * L, s));
  float bowFoam = bowEnv * (bowBand * (0.48 + 0.65 * nMid) + bowCrest * 0.72);
  // Small bright stem splash right at s ≈ 0, ax ≈ 0
  float stemSplash = exp(-((s - 1.0) * (s - 1.0)) / max(14.0, W * W * 0.12) - (ax * ax) / max(10.0, W * W * 0.10)) * (0.7 + 0.3 * nFine);
  bowFoam = clamp(bowFoam + stemSplash * 0.85, 0.0, 1.0);

  // ---- 2. Hull Waterline Wash Collar (s = 0..L hugging both sides of hull) ----
  float alongHull = smoothstep(0.0, 0.06 * L, s) * (1.0 - smoothstep(0.95 * L, 1.08 * L, s));
  float dSide = ax - hBeam;
  float collar = alongHull * exp(-pow(max(dSide, 0.0) / max(3.0, W * 0.20), 1.4)) * smoothstep(-2.0, 0.4, dSide);
  float hullFoam = collar * (0.34 + 0.58 * foamTex);

  // ---- 3. Turbulent Twin-Screw Propeller Boil & Centerline Scar (s = 0.92 L .. 5.8 L) ----
  float sStern = max(0.0, s - L * 0.94);
  float aftStart = smoothstep(L * 0.88, L * 1.02, s);
  float aftDecay = exp(-sStern / (L * 2.15)) * (1.0 - smoothstep(L * 4.4, L * 5.8, s));
  // Wake scar widens smoothly behind the stern by turbulent diffusion
  float scarHalfW = W * 0.36 + sqrt(sStern + 1.0) * 0.55;
  float xNorm = ax / max(scarHalfW, 1.0);
  // Twin-screw churn lanes near stern merging into a unified streaky foam ribbon astern
  float twinLanes = 0.76 + 0.28 * exp(-pow((ax - W * 0.17) / max(2.2, W * 0.13), 2.0)) * exp(-sStern / (L * 0.75));
  float coreShape = exp(-pow(xNorm, 2.2)) * twinLanes;
  // Fresh churning whitewater near the propellers, breaking into lacy streaky foam further astern
  float nearBoil = exp(-sStern / (L * 0.72));
  float lacy = smoothstep(0.28 + 0.26 * (1.0 - nearBoil), 0.78, foamTex + 0.28 * nearBoil);
  float sternFoam = aftStart * aftDecay * coreShape * (0.28 * nearBoil + 0.88 * lacy);
  // Turquoise subsurface entrained micro-bubble glow flanking & under the propeller boil
  float turquoise = aftStart * exp(-sStern / (L * 1.9)) * exp(-pow(ax / max(scarHalfW * 1.32, 1.0), 2.0)) * (0.45 + 0.55 * nCoarse);

  // ---- 4. True 19.47° Kelvin V-Wake (Feathered Divergent Echelon Wavelets + Transverse Stern Waves) ----
  float sKel = max(0.0, s - L * 0.03);
  // Subtle swell domain-warp breaks up geometric straightness so the wake lives in the ocean swell
  float swellWarp = (nCoarse - 0.5) * (4.0 + sKel * 0.028);
  // Kelvin V-cusp flares strictly ASTERN at tan(19.47°) ≈ 0.3536
  float xCusp = hBeam * 0.48 + sKel * ${KELVIN_TAN.toFixed(5)} + swellWarp;
  float kelvinFade = smoothstep(0.02 * L, 0.20 * L, s) * exp(-sKel / (L * 2.55)) * (1.0 - smoothstep(L * 4.3, L * 5.8, s));

  // Smooth wedge envelope peaking along the 19.47° Kelvin cusp and tapering naturally inward (no double-stripe lines!)
  float cuspWidth = max(7.5, W * 0.42 + sKel * 0.095);
  float distFromCusp = ax - xCusp;
  // Steep falloff outside the Kelvin angle, broad feathered decay inside the wedge
  float outerCut = exp(-pow(max(distFromCusp, 0.0) / max(5.0, cuspWidth * 0.52), 2.0));
  float innerFill = exp(-pow(min(distFromCusp, 0.0) / max(12.0, cuspWidth * 1.45), 1.8));
  float wedgeEnv = outerCut * innerFill * smoothstep(hBeam * 0.65, hBeam * 1.15 + 6.0, ax);

  // Feathered divergent echelon wavelets angled ~33° from centerline (herringbone Kelvin crests propagating astern)
  float kDiv = 6.28318 / max(14.0, W * 0.72);
  float divPhase = kDiv * (sKel * 0.76 - ax * 1.24 - flow * 0.78 + swellWarp * 0.65) + uPhase * 3.0;
  float divWave = sin(divPhase);
  float divCrest = pow(max(0.0, divWave), 2.6);
  // Secondary higher-frequency chop along the cusp shoulder
  float divChop = pow(max(0.0, sin(divPhase * 1.85 + nMid * 2.4)), 3.0);
  // Breaking white foam caps appear primarily along the steepest cusp crests near the ship, fading to pure lit water waves further aft
  float cuspPeak = exp(-pow(distFromCusp / max(5.5, cuspWidth * 0.55), 2.0));
  float foamDecay = exp(-sKel / (L * 1.55));
  float kelvinFoam = kelvinFade * foamDecay * wedgeEnv
                   * ((divCrest * 0.68 + divChop * 0.34) * (0.45 + 0.55 * cuspPeak))
                   * smoothstep(0.26, 0.76, nMid * 0.72 + nFine * 0.28 + 0.14 * cuspPeak);

  // Transverse stern waves curving gently across the inside of the Kelvin V behind the stern
  float insideV = 1.0 - smoothstep(xCusp * 0.76, xCusp * 1.04, ax);
  float transEnv = smoothstep(L * 0.90, L * 1.25, s) * insideV * exp(-sStern / (L * 2.1)) * (1.0 - smoothstep(L * 4.0, L * 5.5, s));
  float kTrans = 6.28318 / max(22.0, L * 0.20);
  float sCurved = sStern + (ax * ax) / max(sKel * 2.6, 55.0) + swellWarp * 0.5;
  float transWave = sin(kTrans * (sCurved - flow * 0.65) + uPhase);

  // ---- 5. Simulated 3D Wave-Slope Shading (dark troughs + sunlit water ridges, not flat paint!) ----
  float slopeRight = sideSign * wedgeEnv * kelvinFade * cos(divPhase) * 0.52;
  float slopeFwd = (transEnv * cos(kTrans * (sCurved - flow * 0.65) + uPhase) * 0.28)
                 - wedgeEnv * kelvinFade * cos(divPhase) * 0.28;
  vec3 N = normalize(vec3(0.0, 1.0, 0.0) + vShipRight * slopeRight + vShipFwd * slopeFwd);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 Ldir = normalize(uSunDir);
  float NdotL = clamp(dot(N, Ldir), 0.0, 1.0);
  vec3 H = normalize(Ldir + V);
  float spec = pow(max(dot(N, H), 0.0), 48.0) * (0.35 + 0.65 * uDay);

  // Wave relief visibility (subtle dark trough + sunlit crest even where foam has dissipated)
  float waveRelief = clamp(wedgeEnv * kelvinFade * 0.95 + transEnv * 0.50, 0.0, 1.0);
  float ridgeHighlight = (divWave * wedgeEnv * kelvinFade + transWave * transEnv * 0.55);

  // ---- 6. Combine Foam, Turquoise Subsurface Boil, and Lit Wave Slopes ----
  float totalFoam = clamp(bowFoam * 1.05 + hullFoam * 0.90 + sternFoam * 1.05 + kelvinFoam * 0.78, 0.0, 1.0);

  // Physically shaded Atlantic colors synced with sky/sun time-of-day
  float dayLit = mix(0.14, 1.0, uDay);
  vec3 sunCol = mix(uHorizon, uSunTint, 0.55) * (0.55 + 0.65 * NdotL);
  vec3 foamCol = vec3(0.86, 0.91, 0.94) * dayLit * (0.48 + 0.52 * sunCol) + uSunTint * (spec * 0.22);
  vec3 turqCol = mix(vec3(0.10, 0.26, 0.32), vec3(0.22, 0.55, 0.60), uDay) * (0.55 + 0.45 * NdotL);
  vec3 waterCrestCol = mix(vec3(0.03, 0.09, 0.15), uHorizon * 0.56, 0.45 + 0.50 * clamp(ridgeHighlight, -1.0, 1.0)) * dayLit
                     + uSunTint * (spec * 0.65 * waveRelief);

  // Blend water slope relief -> subsurface turquoise boil -> bright surface foam
  float turqWeight = clamp(turquoise * 0.72, 0.0, 0.76);
  float reliefAlpha = waveRelief * (0.06 + 0.32 * abs(ridgeHighlight));
  float alpha = clamp(max(max(totalFoam * 0.92, turqWeight * 0.76), reliefAlpha), 0.0, 0.95) * hullMask;

  // Soft outer fade near quad margins so no edge can ever appear
  float edgeX = 1.0 - smoothstep(uLength * 2.1, uLength * 2.45, ax);
  alpha *= edgeX;
  if (alpha < 0.01) discard;

  vec3 col = mix(waterCrestCol, turqCol, smoothstep(0.04, 0.55, turqWeight));
  col = mix(col, foamCol, smoothstep(0.08, 0.72, totalFoam));

  gl_FragColor = vec4(col, alpha);
  #include <fog_fragment>
}
`;

const BOW_VERT = /* glsl */ `
#include <fog_pars_vertex>
varying vec2 vUv;
varying vec3 vNormalW;
void main() {
  vUv = uv;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const BOW_FRAG = /* glsl */ `
#include <fog_pars_fragment>
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunTint;
uniform vec3 uHorizon;
uniform float uDay;
uniform float uSpeed;
uniform float uPhase;

varying vec2 vUv;
varying vec3 vNormalW;

${NOISE_GLSL}

void main() {
  // vUv.x: 0 at bow stem -> 1 sweeping astern along bow shoulder
  // vUv.y: 0 at waterline -> 1 at curling top spray crest
  float u = vUv.x;
  float v = vUv.y;

  // Frothy spray streaks rushing ASTERN (+u) and UPWARD (+v) along the bow wave curl
  float tFlow = uTime * (0.28 + uSpeed * 0.045);
  float n1 = fbm3(vec2(u * 5.5 - tFlow * 1.4 + uPhase, v * 3.8 - tFlow * 0.65));
  float n2 = vnoise(vec2(u * 13.0 - tFlow * 2.6, v * 9.0 - tFlow * 1.1));
  float froth = n1 * 0.65 + n2 * 0.35;

  // Smooth feathered envelope: starts sharply at the stem, arches tall, feathers cleanly into spray at top & aft
  float alongMask = smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.55, 1.0, u));
  // Ragged spray edge along the top crest (v -> 1)
  float crestEdge = 1.0 - smoothstep(0.45 + 0.35 * froth, 0.98, v);
  float baseBlend = smoothstep(0.0, 0.14, v);
  float alpha = alongMask * crestEdge * (0.35 + 0.65 * baseBlend) * (0.48 + 0.68 * froth) * 0.82;
  if (alpha < 0.015) discard;

  float ndl = clamp(dot(normalize(vNormalW), normalize(uSunDir)) * 0.5 + 0.5, 0.0, 1.0);
  float dayLit = mix(0.15, 1.0, uDay);
  vec3 baseCol = mix(vec3(0.48, 0.69, 0.74), vec3(0.92, 0.96, 0.98), smoothstep(0.15, 0.62, v + froth * 0.25));
  vec3 lit = baseCol * dayLit * (0.55 + 0.45 * mix(uHorizon, uSunTint, 0.45) * (0.65 + 0.45 * ndl));

  gl_FragColor = vec4(lit, clamp(alpha, 0.0, 0.88));
  #include <fog_fragment>
}
`;

/**
 * Build one curved 3D bow-wave spray ribbon (`side = -1` port, `+1` starboard).
 * Starts at the bow stem (`z = -L * 0.50`, `x = 0`) and sweeps strictly ASTERN (`+z`) and OUTWARD (`side * |x|`).
 */
export function buildBowWaveGeometry(L: number, W: number, peakHeightM: number, side: -1 | 1): BufferGeometry {
  const segU = 18;
  const segV = 5;
  const cols = segU + 1;
  const rows = segV + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  const zStart = -L * 0.515;
  const zSpan = L * 0.35; // sweeps aft from -0.515 L to -0.165 L (strictly astern!)

  for (let iu = 0; iu <= segU; iu++) {
    const u = iu / segU; // 0 = bow stem, 1 = aft end of bow wave
    const zBase = zStart + u * zSpan;
    // Hull bow waterline flares smoothly outward as u increases astern
    const bowFlare = Math.pow(Math.min(1, u / 0.72), 0.72);
    const xBase = side * (W * 0.10 + W * 0.37 * bowFlare + u * W * 0.20);
    // Arch height peaks ~30% back from stem where the flared bow throws water highest
    const hProfile = Math.sin(Math.pow(u, 0.72) * Math.PI) * peakHeightM;

    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV; // 0 = waterline, 1 = curling crest
      const idx = iu * rows + iv;
      // Water sheet rises up and curls outward & slightly backward away from the hull
      const y = 0.04 + hProfile * Math.sin(v * Math.PI * 0.68);
      const curlOut = side * (v * v * (0.9 + W * 0.16 * (0.35 + u)));
      const curlAft = v * v * (1.2 + u * 2.4);

      positions[idx * 3] = xBase + curlOut;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = zBase + curlAft;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }

  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * rows + iv;
      const b = (iu + 1) * rows + iv;
      const c = (iu + 1) * rows + (iv + 1);
      const d = iu * rows + (iv + 1);
      if (side > 0) {
        indices.push(a, b, c, a, c, d);
      } else {
        indices.push(a, c, b, a, d, c);
      }
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Create the complete underway water interaction group for a ship (Kelvin V-wake surface + port/starboard 3D bow waves).
 * Tagged with `userData.isWake = true` so `StrikeView` keeps it flat on the sea while the hull pitches/rolls
 * and hides it cleanly if the ship is sunk.
 */
export function buildShipWaterInteraction(shipId: string, L: number, W: number, freeboard: number): Group {
  const wakeGroup = new Group();
  wakeGroup.name = 'ship-wake';
  wakeGroup.userData.isWake = true;

  const speedMs = shipUnderwaySpeedMs(shipId);
  const phase = (L * 0.17 + W * 0.53) % 10;

  // 1. Flat animated Kelvin V-wake + propeller boil surface mesh
  const wakeLength = L * 6.55; // spans [-0.65 L .. +5.90 L]
  const wakeWidth = Math.max(W * 6.0, L * 4.9);
  const wakeGeo = new PlaneGeometry(wakeWidth, wakeLength, 1, 1);
  wakeGeo.rotateX(-Math.PI / 2);
  // Shift quad center astern so local z covers [-0.65 L .. +5.90 L]
  wakeGeo.translate(0, 0.22, L * 2.625);

  const wakeMat = new ShaderMaterial({
    vertexShader: WAKE_VERT,
    fragmentShader: WAKE_FRAG,
    // Keep SHARED uniform objects by reference (UniformsUtils.merge deep-clones!) so updateShipWakes() drives all ships.
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.fog),
      uTime: SHARED.uTime,
      uSunDir: SHARED.uSunDir,
      uSunTint: SHARED.uSunTint,
      uHorizon: SHARED.uHorizon,
      uDay: SHARED.uDay,
      uLength: { value: L },
      uBeam: { value: W },
      uSpeed: { value: speedMs },
      uPhase: { value: phase },
    },
    transparent: true,
    depthWrite: false,
    fog: true,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const wakeMesh = new Mesh(wakeGeo, wakeMat);
  wakeMesh.userData.isWake = true;
  wakeMesh.renderOrder = 2;
  wakeMesh.frustumCulled = false;
  wakeGroup.add(wakeMesh);

  // 2. Curved 3D port & starboard bow-wave spray ribbons ("bone in her teeth")
  const peakH = Math.min(3.3, Math.max(1.3, freeboard * 0.34 * (speedMs / 10.5)));
  const bowMat = new ShaderMaterial({
    vertexShader: BOW_VERT,
    fragmentShader: BOW_FRAG,
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.fog),
      uTime: SHARED.uTime,
      uSunDir: SHARED.uSunDir,
      uSunTint: SHARED.uSunTint,
      uHorizon: SHARED.uHorizon,
      uDay: SHARED.uDay,
      uSpeed: { value: speedMs },
      uPhase: { value: phase },
    },
    transparent: true,
    depthWrite: false,
    fog: true,
    side: DoubleSide,
  });

  for (const side of [-1, 1] as const) {
    const bowMesh = new Mesh(buildBowWaveGeometry(L, W, peakH, side), bowMat);
    bowMesh.userData.isWake = true;
    bowMesh.renderOrder = 3;
    wakeGroup.add(bowMesh);
  }

  return wakeGroup;
}
