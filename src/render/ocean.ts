import {
  Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, Mesh, PlaneGeometry, RedFormat, RepeatWrapping, ShaderMaterial, UniformsLib,
  UniformsUtils, UnsignedByteType, Vector2, Vector3, Vector4, type IUniform, type Texture, type WebGLRenderer,
} from 'three';
import { spindrift } from '../sim/airEffects';
import { HORIZON, SUN_DIRECTION, SUN_TINT, ZENITH } from './sky';
import { HDR_GAIN } from './postfx';
import { cloudCommonGlsl } from './cloudShader';
import {
  FOAM_GATE_HI, FOAM_GATE_LO, FOAM_SOFT, FOAM_TEX_BASE, FOAM_TEX_GAIN, FOAM_TRAIL_S, FOAM_TRAIL_WEIGHT, MAX_WAVES, buildWaveTable, travelDirection, type SeaState, type WaveTable, seaStateFromBeaufort,
} from './oceanSpectrum';
import { OceanFft } from './oceanFft';
import { FOAM_FFT_BOOST } from './oceanFftMath';

// The ocean, drawn per pixel. The water surface is a flat sheet; every pixel reads the surface's lean, height and foam from the FFT sea
// (src/render/oceanFft.ts: tens of thousands of random waves added up on the graphics card, three tiles of different sizes laid over
// each other so no pattern repeats), lights it with the sky and sun, and paints foam where waves pile up and break and along the shore.
// If the graphics card cannot run the FFT, the same shader adds up a few dozen sine waves instead (src/render/oceanSpectrum.ts).
// The same function colours the open-sea sheet and the water pixels of the coastal terrain tiles, so the two match exactly
// and no seam shows where the sea meets the land mesh.
//
// Two things keep it clean at a distance. Waves too small for a pixel to resolve are folded into a rougher highlight instead of
// shimmering. And foam far away is shown as an average whitening rather than as flickering specks.

export type OceanQuality = 'low' | 'medium' | 'high';
const WAVES_BY_QUALITY: Record<OceanQuality, number> = { low: 24, medium: 40, high: 56 };

const TAU = Math.PI * 2;
/** Foam texture scales (metres per repeat across the wind) and how much longer the patches are along the wind. */
const FOAM_COARSE_M = 55;
const FOAM_FINE_M = 7;
const FOAM_STREAK = 2.4;
const f3 = (v: number) => v.toFixed(3);

/** Surf lines running in over the shallows: spacing (m) and speed (m/s). */
const SURF_SPACING_M = 34;
const SURF_SPEED = 1.1;
/** How far (m) the foam lookup is shifted by noise, to break up the repeat of a wave tile. */
const FOAM_WARP_M = 30;
/** The swash at the water's edge swells and fades slowly; radians per second. */
const SWASH_RATE = 0.5;

/** Uniforms, sky and noise helpers shared by both ways of making waves. */
function commonGlsl(): string {
  return /* glsl */ `
${cloudCommonGlsl()}
uniform vec4 uOcParam;         // x chop, y foam threshold, z significant wave height, w foam coverage
uniform vec4 uOcParam2;        // x time (s, wraps hourly), y swell strength 0..1, z swash phase (rad), w surf-line phase (cycles)
uniform vec4 uOcFoamUv;        // texture shifts so foam drifts with the water: xy coarse, zw fine
uniform vec2 uOcWind;          // unit vector the wind blows towards (three x, z)
uniform float uOcSpray;        // 0..1: how much of the surface the wind is tearing spray off (spindrift)
uniform vec3 uOcSunDir;
uniform vec3 uOcSunTint;
uniform float uOcSunPower;
uniform vec3 uOcHorizon;
uniform vec3 uOcZenith;
uniform vec3 uOcDeep;
uniform vec3 uOcSss;
uniform float uOcHdrGain;
uniform sampler2D uOcFoamTex;

vec3 ocSky(vec3 dir) {
  float h = max(dir.y, 0.0);
  vec3 col = mix(uOcHorizon, uOcZenith, pow(clamp(h * 1.18, 0.0, 1.0), 0.50));
  col += uOcHorizon * exp(-h * 13.0) * 0.12;
  float s = max(dot(dir, uOcSunDir), 0.0);
  return col + uOcSunTint * (pow(s, 6.0) * 0.12 + pow(s, 24.0) * 0.24);
}

// Foam texture coordinates: turned to the wind and stretched along it, so bubbles lie in streaks downwind.
vec2 ocFoamUv(vec2 p, float scale) {
  return vec2(dot(p, uOcWind) / (scale * ${FOAM_STREAK.toFixed(2)}), dot(p, vec2(-uOcWind.y, uOcWind.x)) / scale);
}

vec3 ocFoamColour(float nl) {
  return vec3(0.8, 0.85, 0.88) * (0.55 + 0.45 * clamp(nl * 0.8 + 0.4, 0.0, 1.0));
}

// The two bubble noises (coarse, fine) at a point. World-anchored: the shifts in uOcFoamUv carry the camera's world position, so
// nothing here depends on where the camera happens to be. Explicit gradients keep it legal inside any branch.
vec2 ocNoise(vec2 rel, vec2 dRx, vec2 dRy) {
  vec2 uv1 = ocFoamUv(rel, ${FOAM_COARSE_M.toFixed(1)}) + uOcFoamUv.xy;
  vec2 uv2 = ocFoamUv(rel, ${FOAM_FINE_M.toFixed(1)}) + uOcFoamUv.zw;
  float t1 = textureGrad(uOcFoamTex, uv1, ocFoamUv(dRx, ${FOAM_COARSE_M.toFixed(1)}), ocFoamUv(dRy, ${FOAM_COARSE_M.toFixed(1)})).r;
  float t2 = textureGrad(uOcFoamTex, uv2, ocFoamUv(dRx, ${FOAM_FINE_M.toFixed(1)}), ocFoamUv(dRy, ${FOAM_FINE_M.toFixed(1)})).r;
  return vec2(t1, t2);
}

// Width of the foam where the water meets the shore, in metres. It never gets narrower than 2.6 pixels, so it stays a clear white
// line from high up instead of shrinking to nothing, and it is tied to the shore and the world (not to the camera), so it holds still.
float ocSwashWidth(float fp, float t1) {
  float pulse = 0.88 + 0.12 * sin(uOcParam2.z + 9.0 * t1); // slow, and out of step from place to place along the coast
  return max(4.0 + 5.0 * uOcParam2.y, 2.6 * max(fp, 0.3)) * (0.55 + 0.9 * t1) * pulse;
}

// The film of foam on the wet sand just above the water's edge (shoreD <= 0). It meets the swash on the water side exactly.
float ocShoreFilm(vec2 rel, vec2 dRx, vec2 dRy, float shoreD) {
  float fp = max(length(dRx), length(dRy));
  vec2 t = ocNoise(rel, dRx, dRy);
  float wl = max(0.9, 1.3 * max(fp, 0.3)) * (0.5 + t.x);
  float amp = 0.8 + 0.2 * uOcParam2.y;
  return smoothstep(-wl, 0.0, shoreD) * clamp(0.55 + 0.9 * t.y, 0.0, 1.0) * amp;
}
`;
}

/** The waves as a sum of a few dozen sines per pixel (the fallback, for graphics cards that cannot do the FFT sea). */
function wavesSumGlsl(n: number): string {
  return /* glsl */ `
#define OC_N ${n}
uniform vec4 uOcWaveA[OC_N];   // x,y direction (three x,z), z wave number, w amplitude
uniform vec4 uOcWaveB[OC_N];   // y phase now, z slope variance of this wave and all shorter ones
uniform vec4 uOcWaveC[OC_N];   // cos and sin of the phase step to 0.9 s and to 1.8 s earlier (foam trail)

// slope: how the surface leans, hgt: height, foam: strength 0..1 before the bubble texture, tail: slope variance the pixel cannot resolve
void ocWaves(vec2 rel, float fp, out vec2 slope, out float hgt, out float foam, out float tail) {
  slope = vec2(0.0);
  hgt = 0.0;
  vec3 sq0 = vec3(0.0);
  vec3 sq1 = vec3(0.0);
  vec3 sq2 = vec3(0.0);
  float resVar = 0.0; // slope variance the resolved waves carry (see the foam threshold below)
  int used = OC_N;
  for (int i = 0; i < OC_N; i++) {
    vec4 A = uOcWaveA[i];
    float lam = 6.2831853 / A.z;
    if (lam < 2.0 * fp) { used = i; break; }
    float vis = smoothstep(2.0 * fp, 6.0 * fp, lam);
    float th = A.z * dot(A.xy, rel) + uOcWaveB[i].y;
    float s = sin(th);
    float c = cos(th);
    float ak = A.w * A.z * vis;
    resVar += 0.5 * ak * ak;
    slope -= ak * A.xy * s;
    hgt += A.w * vis * c;
    vec4 C = uOcWaveC[i];
    float q = ak * uOcParam.x;
    vec3 dd = vec3(A.x * A.x, A.y * A.y, A.x * A.y);
    sq0 += (q * c) * dd;
    sq1 += (q * (c * C.x - s * C.y)) * dd;
    sq2 += (q * (c * C.z - s * C.w)) * dd;
  }
  tail = used < OC_N ? uOcWaveB[used].z : 0.0; // slope variance of the waves skipped
  // Foam where the surface is squeezed together (Jacobian below the threshold), now and a moment ago.
  // The breaking threshold was set for the whole table of waves. A pixel that cannot resolve the short ones sees less squeeze,
  // so the threshold is scaled by the share of the squeeze it can see (squeeze is nearly Gaussian, so this keeps the foam area the same).
  float share = clamp(sqrt(resVar / max(uOcWaveB[0].z, 1e-6)), 0.25, 1.0);
  float thr = uOcParam.y < -0.5 ? uOcParam.y : 1.0 - (1.0 - uOcParam.y) * share;
  float j0 = (1.0 - sq0.x) * (1.0 - sq0.y) - sq0.z * sq0.z;
  float j1 = (1.0 - sq1.x) * (1.0 - sq1.y) - sq1.z * sq1.z;
  float j2 = (1.0 - sq2.x) * (1.0 - sq2.y) - sq2.z * sq2.z;
  foam = max(1.0 - smoothstep(thr - ${f3(FOAM_SOFT)}, thr + ${f3(FOAM_SOFT)}, j0),
         max(${f3(FOAM_TRAIL_WEIGHT[1])} * (1.0 - smoothstep(thr - ${f3(FOAM_SOFT)}, thr + ${f3(FOAM_SOFT)}, j1)),
             ${f3(FOAM_TRAIL_WEIGHT[2])} * (1.0 - smoothstep(thr - ${f3(FOAM_SOFT)}, thr + ${f3(FOAM_SOFT)}, j2))));
}
`;
}

/** The waves as pictures made by the FFT (see oceanFft.ts): a few texture reads per pixel. */
function wavesFftGlsl(cascades: number, foamCascades: number, grid: number): string {
  const read = (i: number) => /* glsl */ `
  vec4 f${i} = textureGrad(uOcFft${i}, rel * uOcInvL[${i}] + uOcCam[${i}], dRx * uOcInvL[${i}], dRy * uOcInvL[${i}]);`;
  const lines = Array.from({ length: cascades }, (_, i) => read(i)).join('');
  const sum = (field: string) => Array.from({ length: cascades }, (_, i) => `f${i}.${field}`).join(' + ');
  const foamIdx = Array.from({ length: Math.max(foamCascades, 1) }, (_, i) => i);
  const foamReads = foamIdx
    .map((i) => `vec2 gx${i} = dRx * uOcInvL[${i}]; vec2 gy${i} = dRy * uOcInvL[${i}]; float b${i} = ocBlur(gx${i}, gy${i}); float w${i} = textureGrad(uOcFft${i}, fr * uOcInvL[${i}] + uOcCam[${i}], gx${i} * b${i}, gy${i} * b${i}).w;`)
    .join('\n  ');
  const foamMax = foamIdx.map((i) => `w${i}`).reduce((a, b) => `max(${a}, ${b})`);
  return /* glsl */ `
${Array.from({ length: cascades }, (_, i) => `uniform sampler2D uOcFft${i};`).join('\n')}
uniform vec3 uOcInvL;          // 1 / tile length of each cascade
uniform vec2 uOcCam[3];        // where the camera is inside each cascade's tile (0..1), plus half a texel
uniform vec4 uOcTail[16];      // slope variance of the waves shorter than 2^(-8 + i/4) rad/m

float ocTail(float kc) {
  float u = clamp((log2(kc) + 8.0) * 4.0, 0.0, 62.999);
  int i = int(u);
  float f = u - float(i);
  return mix(uOcTail[i >> 2][i & 3], uOcTail[(i + 1) >> 2][(i + 1) & 3], f);
}

// warp: metres to shift the foam lookup by (a slow world-anchored noise), so that the foam of a repeating tile does not show as a lattice.
// Foam is read a little blurred (never sharper than ~3 texels), so thin slivers where the squeeze is just past the threshold
// swell into patches instead of drawing outlines.
float ocBlur(vec2 gx, vec2 gy) {
  return max(1.0, ${(3 / grid).toFixed(6)} / max(max(length(gx), length(gy)), 1e-9));
}

void ocWaves(vec2 rel, vec2 dRx, vec2 dRy, float fp, vec2 warp, out vec2 slope, out float hgt, out float foam, out float tail) {
  ${lines}
  slope = vec2(${sum('y')}, ${sum('z')});
  hgt = ${sum('x')};
  vec2 fr = rel + warp;
  ${foamReads}
  foam = min(${foamMax} * ${FOAM_FFT_BOOST.toFixed(2)}, 1.3);
  tail = ocTail(1.5707963 / max(fp, 0.002)); // waves shorter than about 4 pixels
}
`;
}

/** The water shader code shared by the sea sheet and the terrain material. `n` waves for the fallback, or `cascades` > 0 for the FFT sea. */
export function oceanGlsl(n: number, cascades = 0, foamCascades = cascades, grid = 128): string {
  const surfF = SURF_SPACING_M.toFixed(1);
  return /* glsl */ `
${commonGlsl()}
${cascades > 0 ? wavesFftGlsl(cascades, foamCascades, grid) : wavesSumGlsl(n)}

// rel: metres from the camera in the water plane (east, south). dRx and dRy: how rel changes one pixel right and down.
// toCam: unit vector from the water to the camera. shoreD: metres to the water's edge (1000 = no shore near).
// shallow: the satellite photo's colour here, shown through the shallows.
vec3 oceanColour(vec2 rel, vec2 dRx, vec2 dRy, vec3 toCam, float shoreD, vec3 shallow) {
  float fp = max(length(dRx), length(dRy)); // metres one pixel covers
  vec2 slope;
  float hgt;
  float foam;
  float tail;
  vec2 tn = ocNoise(rel, dRx, dRy);
  float t1 = tn.x;
  float t2 = tn.y;
  float tex = 0.55 * t1 + 0.45 * t2;
  ${cascades > 0 ? `ocWaves(rel, dRx, dRy, fp, (tn - 0.5) * ${(2 * FOAM_WARP_M).toFixed(1)}, slope, hgt, foam, tail);` : 'ocWaves(rel, fp, slope, hgt, foam, tail);'}
  float resolved = 1.0 - smoothstep(${cascades > 0 ? '1.1, 6.0' : '1.5, 12.0'}, fp);
  float foamAmt = smoothstep(${f3(FOAM_GATE_LO)}, ${f3(FOAM_GATE_HI)}, clamp(foam * (${f3(FOAM_TEX_BASE)} + ${f3(FOAM_TEX_GAIN)} * tex), 0.0, 1.3));
  foamAmt = mix(uOcParam.w * (0.5 + tex) * 0.9, foamAmt, resolved);

  // The shore. Three things, all tied to the shore line and the world, none to the camera:
  //  - the swash: a white band right at the water's edge, never thinner than a few pixels, wider where the swell is bigger;
  //  - surf lines: broken lines of white running in over the shallows (only where a pixel is small enough to show them);
  //  - the surf zone: patchy whitewater in the band the waves break across. It stands in for the lines from far away.
  float sd = max(shoreD, 0.0);
  float swellK = uOcParam2.y;
  float wb = ocSwashWidth(fp, t1);
  float amp = 0.8 + 0.2 * swellK;
  float swash = (1.0 - smoothstep(0.12 * wb, wb, sd)) * clamp(0.55 + 0.9 * t2, 0.0, 1.0) * amp;
  float sdw = sd + (t1 - 0.5) * 18.0; // wobbled, so the lines are not contours of the distance map
  float ph = fract(sdw / ${surfF} + uOcParam2.w);
  float front = pow(1.0 - ph, 2.5) * smoothstep(0.0, 0.08, ph); // sharp leading edge, long fading tail
  float lineVis = 1.0 - smoothstep(${(SURF_SPACING_M * 0.15).toFixed(1)}, ${(SURF_SPACING_M * 0.35).toFixed(1)}, fp);
  float gate = smoothstep(0.35, 0.6, 0.55 * t1 + 0.45 * t2 + 0.1 * (1.0 - ph));
  float surfMask = 1.0 - smoothstep(25.0, 140.0, sd);
  float lineFoam = front * surfMask * lineVis * (0.35 + 0.65 * swellK) * gate;
  float zone = (1.0 - smoothstep(0.0, 110.0 + 2.0 * fp, sd)) * (0.16 + 0.3 * swellK);
  float zoneFoam = clamp(zone * (0.5 + 1.1 * tex), 0.0, 1.0);
  foamAmt = max(foamAmt, max(max(swash, lineFoam * 0.85), zoneFoam));
  float shallowW = (1.0 - smoothstep(20.0, 110.0, sd)) * 0.7;

  // Cloud shadow on the water: the sun does not reach shaded water, so no glitter and a darker body.
  float sunVis = wxSunVis(vec2(rel.x, -rel.y), 0.0);

  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  float NV = max(dot(N, toCam), 0.0);
  vec3 R = reflect(-toCam, N);
  R.y = abs(R.y);
  float F0 = 0.02;
  float F = F0 + (1.0 - F0) * pow(1.0 - NV, 5.0);
  vec3 sky = ocSky(R);

  vec3 L = normalize(uOcSunDir);
  float sunUp = max(uOcSunDir.y, 0.0);
  float crest = smoothstep(-1.4, 2.0, hgt / max(uOcParam.z * 0.5, 0.3));
  // Backlit North Atlantic emerald-turquoise subsurface scattering glowing through translucent wave crests toward the sun
  float backLight = pow(max(dot(toCam, -L), 0.0), 3.0) * sunVis;
  vec3 sssGlow = uOcSss * crest * (0.20 + 0.42 * sunUp + 0.85 * backLight * (1.0 - NV * 0.55));
  vec3 body = uOcDeep * (0.52 + 0.48 * sunUp) + sssGlow;
  body = mix(body, shallow * 0.9, shallowW);
  body *= mix(0.48, 1.0, sunVis) * uWxLight.y * uWxGrade;
  vec3 col = body * (1.0 - F) + sky * F;

  // Sun glitter: a rough-surface highlight (GGX) with HDR peak boost so sun-path facets trigger cinematic Karis bloom.
  vec3 H = normalize(L + toCam);
  float NH = max(dot(N, H), 0.0);
  float a2 = 0.00018 + tail + 0.0032;
  float dd = NH * NH * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159265 * dd * dd);
  float VH = max(dot(toCam, H), 0.0);
  float Fs = F0 + (1.0 - F0) * pow(1.0 - VH, 5.0);
  float NL = dot(N, L);
  vec3 spec = uOcSunTint * uOcSunPower * (D * Fs * smoothstep(0.0, 0.1, NL) / (4.0 * max(NV, 0.06)));
  float specLum = max(spec.r, max(spec.g, spec.b));
  spec = (spec / (1.0 + 0.24 * spec)) * mix(1.0, max(uOcHdrGain * 0.65, 1.0), smoothstep(0.45, 2.0, specLum)) * sunVis;

  vec3 foamCol = ocFoamColour(NL) * mix(0.62, 1.0, sunVis) * uWxLight.y * uWxGrade;
  col = mix(col, foamCol, foamAmt * 0.92);
  // Spindrift: in a gale the wind tears the tops off breaking waves and drives the spray along the surface in streaks (the bubble noise is already
  // stretched along the wind), thickest where the sea is breaking. Far away the streaks blur into a general whitening.
  float spray = uOcSpray * (0.16 + 0.55 * smoothstep(0.3, 0.85, tex)) * (0.3 + 0.7 * clamp(foam, 0.0, 1.0)) * mix(0.65, 1.0, resolved);
  col = mix(col, foamCol * 1.05, clamp(spray, 0.0, 0.8));
  return col + spec * (1.0 - foamAmt) * (1.0 - 0.6 * clamp(spray, 0.0, 1.0));
}
`;
}

/** The sea sheet's own shaders. Fog is the scene's, so the sea fades into the haze like the land does. */
const SHEET_VERTEX = /* glsl */ `
varying vec3 vOcRel;
#include <fog_pars_vertex>
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // The sea sheet is centred on (camera.x, 0, camera.z), so local position.xz is already camera-relative with full precision even 800+ km offshore.
  vOcRel = vec3(position.x, -cameraPosition.y, position.z);
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const sheetFragment = (n: number, cascades: number, foamCascades: number, grid: number) => /* glsl */ `
${oceanGlsl(n, cascades, foamCascades, grid)}
varying vec3 vOcRel;
#include <fog_pars_fragment>
void main() {
  vec2 rel = vOcRel.xz;
  vec3 col = oceanColour(rel, dFdx(rel), dFdy(rel), normalize(-vOcRel), 1000.0, vec3(0.0));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** A seamless tileable bubbly noise in 0..1 (several octaves of periodic value noise). Sampled twice at different scales for foam. */
function foamTexture(): DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size);
  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const noise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (i: number, j: number) => hash(((i % period) + period) % period, ((j % period) + period) % period, seed);
    const a = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
    const b = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
    return a * (1 - sy) + b * sy;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      for (let o = 0; o < 5; o++) {
        sum += amp * noise(u, v, 4 << o, 17 + o);
        norm += amp;
        amp *= 0.55;
      }
      const f = sum / norm;
      // Push towards patches and gaps, like clumps of bubbles.
      const g = Math.min(Math.max((f - 0.3) / 0.4, 0), 1);
      data[j * size + i] = Math.round(g * g * (3 - 2 * g) * 255);
    }
  }
  const tex = new DataTexture(data, size, size, RedFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface OceanInfo {
  mode: 'fft' | 'sines';
  /** FFT: number of cascades and grid size. Sines: number of waves. */
  cascades: number;
  grid: number;
  waves: number;
  hs: number;
  foamThreshold: number;
  windMs: number;
}

export class Ocean {
  readonly uniforms: Record<string, IUniform>;
  readonly waveCount: number;
  readonly glsl: string;
  /** The FFT sea, or null where the graphics card cannot make it (the shader then adds up sine waves instead). */
  readonly fft: OceanFft | null;
  table: WaveTable;
  private state: SeaState;
  private waveA: Vector4[];
  private waveB: Vector4[];
  private waveC: Vector4[];
  private param = new Vector4();
  private param2 = new Vector4();
  private foamUv = new Vector4();
  private invL = new Vector3();
  private camUv = [new Vector2(), new Vector2(), new Vector2()];
  private tailVec = Array.from({ length: 16 }, () => new Vector4());
  /** Drift of the surface water along the wind, m/s. */
  private drift = [0, 0];
  private wind = [1, 0];

  /** Pass the renderer to get the FFT sea (it needs float render targets); without it, or with `useFft` false, the sine-wave sea is used. */
  constructor(state: SeaState = seaStateFromBeaufort(6), quality: OceanQuality = 'medium', renderer?: WebGLRenderer, useFft = true, extraUniforms: Record<string, IUniform> = {}) {
    this.state = state;
    this.waveCount = Math.min(MAX_WAVES, WAVES_BY_QUALITY[quality]);
    this.fft = renderer && useFft && OceanFft.supported(renderer) ? new OceanFft(renderer, quality, state) : null;
    this.glsl = oceanGlsl(this.waveCount, this.fft?.cascadeCount ?? 0, this.fft?.foamCascadeCount ?? 0, this.fft?.n ?? 128);
    this.waveA = Array.from({ length: this.waveCount }, () => new Vector4());
    this.waveB = Array.from({ length: this.waveCount }, () => new Vector4());
    this.waveC = Array.from({ length: this.waveCount }, () => new Vector4());
    this.table = buildWaveTable(state, this.waveCount);
    this.uniforms = {
      uOcParam: { value: this.param },
      uOcParam2: { value: this.param2 },
      uOcFoamUv: { value: this.foamUv },
      uOcWind: { value: new Vector2(1, 0) },
      uOcSunDir: { value: SUN_DIRECTION },
      uOcSunTint: { value: SUN_TINT },
      uOcSunPower: { value: 3.0 },
      uOcHorizon: { value: HORIZON },
      uOcZenith: { value: ZENITH },
      uOcDeep: { value: new Color().setRGB(0.009, 0.040, 0.068) },
      uOcSss: { value: new Color().setRGB(0.024, 0.115, 0.125) },
      uOcHdrGain: HDR_GAIN,
      uOcFoamTex: { value: foamTexture() },
      // Lakes (lakeShader.ts) are ruffled by the same wind as the sea: x is its speed in m/s.
      uOcLake: { value: new Vector4(state.windMs, 0, 0, 0) },
      uOcSpray: { value: spindrift(state.windMs) },
      // The weather's uniforms (cloud layers and shadows) ride along, so the sea sheet and the terrain's water pixels see them too.
      ...extraUniforms,
    };
    if (this.fft) {
      const f = this.fft;
      this.uniforms.uOcInvL = { value: this.invL };
      this.uniforms.uOcCam = { value: this.camUv };
      this.uniforms.uOcTail = { value: this.tailVec };
      f.layouts.forEach((l, i) => {
        this.invL.setComponent(i, 1 / l.tileM);
        this.uniforms[`uOcFft${i}`] = { value: null as Texture | null };
      });
    } else {
      this.uniforms.uOcWaveA = { value: this.waveA };
      this.uniforms.uOcWaveB = { value: this.waveB };
      this.uniforms.uOcWaveC = { value: this.waveC };
    }
    this.setSeaState(state);
  }

  info(): OceanInfo {
    const base = { windMs: this.state.windMs, waves: this.waveCount, cascades: 0, grid: 0 };
    if (this.fft) {
      const variance = this.fft.cascades.reduce((a, c) => a + c.variance, 0);
      return { ...base, mode: 'fft', cascades: this.fft.cascadeCount, grid: this.fft.n, hs: 4 * Math.sqrt(variance), foamThreshold: this.fft.foamThreshold };
    }
    return { ...base, mode: 'sines', hs: this.table.hs, foamThreshold: this.table.foamThreshold };
  }

  /** Re-makes the sea for a new wind or swell (cheap enough to do on a key press). */
  setSeaState(state: SeaState): void {
    this.state = state;
    this.table = buildWaveTable(state, this.waveCount);
    const t = this.table;
    for (let i = 0; i < this.waveCount; i++) {
      const a = this.waveA[i]!;
      const b = this.waveB[i]!;
      const c = this.waveC[i]!;
      if (i < t.count) {
        a.set(t.dirX[i]!, t.dirZ[i]!, t.k[i]!, t.amp[i]!);
        b.set(0, 0, t.tail[i]!, 0);
        const w = t.omega[i]!;
        c.set(Math.cos(w * FOAM_TRAIL_S[1]), Math.sin(w * FOAM_TRAIL_S[1]), Math.cos(w * FOAM_TRAIL_S[2]), Math.sin(w * FOAM_TRAIL_S[2]));
      } else {
        a.set(1, 0, 1e-4, 0);
        b.set(0, 0, 0, 0);
        c.set(1, 0, 1, 0);
      }
    }
    if (this.fft) {
      this.fft.setSeaState(state);
      const info = this.info();
      this.param.set(1, this.fft.foamThreshold, info.hs, this.fft.foamTarget);
      for (let i = 0; i < 16; i++) this.tailVec[i]!.set(this.fft.tail[i * 4]!, this.fft.tail[i * 4 + 1]!, this.fft.tail[i * 4 + 2]!, this.fft.tail[i * 4 + 3]!);
    } else {
      this.param.set(t.chop, t.foamThreshold, t.hs, t.foamTarget);
    }
    // Foam gathers into the surf lines of a swell: stronger with a bigger swell.
    this.param2.y = Math.min(1, Math.max(0.2, state.swellHsM / 3));
    const [dx, dz] = travelDirection(state.windFromDeg);
    this.drift = [dx * 0.03 * state.windMs, dz * 0.03 * state.windMs];
    this.wind = [dx, dz];
    (this.uniforms.uOcWind!.value as Vector2).set(dx, dz);
    (this.uniforms.uOcLake!.value as Vector4).x = state.windMs;
    this.uniforms.uOcSpray!.value = spindrift(state.windMs);
  }

  /** Call every frame: `camera` in three.js axes, `timeS` is a steady clock in seconds (the waves move with it). */
  update(camera: Vector3, timeS: number): void {
    const frac = (v: number) => ((v % 1) + 1) % 1;
    if (this.fft) {
      this.fft.update(timeS);
      const tex = this.fft.textures();
      this.fft.layouts.forEach((l, i) => {
        (this.uniforms[`uOcFft${i}`] as { value: Texture | null }).value = tex[i]!;
        // Where the camera sits inside the repeating tile, worked out in double precision, plus half a texel (texel j is at j / n).
        this.camUv[i]!.set(frac(camera.x / l.tileM) + 0.5 / l.n, frac(camera.z / l.tileM) + 0.5 / l.n);
      });
    } else {
      const t = this.table;
      for (let i = 0; i < t.count; i++) {
        // The phase is worked out here in double precision, from the camera's world position, so waves stay put in the world
        // however far from the origin the camera is; the shader only sees positions measured from the camera.
        const ph = t.k[i]! * (t.dirX[i]! * camera.x + t.dirZ[i]! * camera.z) + t.phase[i]! - t.omega[i]! * timeS;
        this.waveB[i]!.y = ((ph % TAU) + TAU) % TAU;
      }
    }
    this.param2.x = timeS % 3600;
    this.param2.z = (SWASH_RATE * timeS) % TAU;
    this.param2.w = frac((timeS * SURF_SPEED) / SURF_SPACING_M);
    // The foam texture is laid along the wind (see ocFoamUv in the shader); its shift is the same mapping applied to where the camera is,
    // less the water's slow drift, worked out here in double precision.
    const px = camera.x - this.drift[0]! * timeS;
    const pz = camera.z - this.drift[1]! * timeS;
    const [wx, wz] = this.wind as [number, number];
    const along = px * wx + pz * wz;
    const across = -px * wz + pz * wx;
    this.foamUv.set(
      frac(along / (FOAM_COARSE_M * FOAM_STREAK)), frac(across / FOAM_COARSE_M),
      frac(along / (FOAM_FINE_M * FOAM_STREAK)), frac(across / FOAM_FINE_M),
    );
  }

  /** The open-sea sheet. It follows the camera (move it with `follow`) and is drawn first, without the depth buffer (see terrain.ts). */
  sheet(): Mesh {
    const material = new ShaderMaterial({
      uniforms: UniformsUtils.merge([UniformsLib.fog, this.uniforms]),
      vertexShader: SHEET_VERTEX,
      fragmentShader: sheetFragment(this.waveCount, this.fft?.cascadeCount ?? 0, this.fft?.foamCascadeCount ?? 0, this.fft?.n ?? 128),
      fog: true,
      depthTest: false,
      depthWrite: false,
    });
    // UniformsUtils.merge clones its inputs; point the clones back at ours so one update drives every user of the ocean.
    for (const name of Object.keys(this.uniforms)) material.uniforms[name] = this.uniforms[name]!;
    const mesh = new Mesh(new PlaneGeometry(600000, 600000).rotateX(-Math.PI / 2), material);
    mesh.renderOrder = -500; // after the sky (-1000), before everything else
    mesh.frustumCulled = false;
    return mesh;
  }
}
