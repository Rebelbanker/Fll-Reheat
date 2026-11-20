import { CLOUD_SIGMA } from '../sim';

// The sky's clouds, drawn per pixel. Each cloud layer is a slab of air between two heights (see src/sim/clouds.ts for what fills it).
// For every pixel the shader follows the line of sight through the slab in a handful of steps, adds up how much cloud it passes through
// and how brightly the sun and sky light it, and blends the result over the scene. Because it works on real heights, you can fly under a
// layer, through it, or above it and see the right thing, and the camera is never pinned to a painted sky.
//
// Two pieces of GLSL: `cloudCommonGlsl` (the cloud formulas and the shadow lookup; the terrain and the sea include it too, so a cloud's
// shadow falls on them) and `cloudSkyGlsl` (the line-of-sight march, only used by the cloud mesh).
// The formulas copy src/sim/clouds.ts line for line. Change them together; tests/weather.test.ts checks the shared numbers.

const f = (n: number): string => n.toFixed(6);

/** Uniforms and cloud formulas shared by every shader that needs to know about cloud. World axes here: x east, y north, z up. */
export function cloudCommonGlsl(): string {
  return /* glsl */ `
uniform sampler2D uWxNoise;
uniform vec4 uWxL[3];      // per layer: base height, thickness, cover, puffiness
uniform vec4 uWxM[3];      // per layer: metres per noise repeat, density, streak, rain share
uniform vec4 uWxD[3];      // per layer: drift east, drift north (metres), cos and sin of the streak direction
uniform vec3 uWxSun;       // direction to the sun: east, north, up
uniform vec2 uWxCam;       // where the camera is: east, north (metres)
uniform vec4 uWxLight;     // x: share of light left in full cloud shadow, y: overall dimming, z: colour lost in shade
uniform vec3 uWxGrade;     // colour of the light on the ground and sea: white by day, orange at sunrise and sunset, blue at night

const float WX_SIGMA = ${f(CLOUD_SIGMA)};

// The noise value above which a layer has cloud (CLOUD_SIGMA: see sim/clouds.ts cloudThreshold).
float wxThreshold(float c) { return 0.89 - c - 0.8 * max(c - 0.85, 0.0); }

float wxNoise(int i, vec2 en, float lod) {
  vec2 q = en - uWxD[i].xy;
  float cs = uWxD[i].z;
  float sn = uWxD[i].w;
  vec2 uv = vec2((cs * q.x + sn * q.y) / (1.0 + 5.0 * uWxM[i].z), -sn * q.x + cs * q.y) / uWxM[i].x;
  vec3 t = textureLod(uWxNoise, uv, lod).rgb;
  float base = mix(t.r, t.g, uWxL[i].w);
  return mix(base, t.b, uWxM[i].z);
}
float wxThick(int i, float n) { float t = wxThreshold(uWxL[i].z); return smoothstep(t, t + 0.45, n) * smoothstep(0.0, 0.05, uWxL[i].z); }
float wxTop(int i, float th) { float ll = min(1.0, th * 3.0); return mix(ll, 1.0 - (1.0 - th) * (1.0 - th), uWxL[i].w); }
float wxDensity(int i, float th, float y01) {
  float top = wxTop(i, th);
  return smoothstep(0.0, 0.25, th) * smoothstep(0.0, 0.1, y01) * (1.0 - smoothstep(top * 0.8, max(top, 0.0001), y01));
}
float wxOptical(int i, float th) {
  return WX_SIGMA * uWxM[i].y * uWxL[i].y * smoothstep(0.0, 0.25, th) * max(wxTop(i, th) * 0.85 - 0.04, 0.0);
}

// Share of direct sunlight that reaches a point (east, north, height): 1 in sun, near 0 under thick cloud.
float wxSunVis(vec2 en, float z) {
  float up = max(uWxSun.z, 0.05);
  float t = 1.0;
  for (int i = 0; i < 3; i++) {
    if (uWxL[i].z < 0.001) continue;
    if (z > uWxL[i].x + uWxL[i].y) continue;
    float k = (uWxL[i].x + 0.5 * uWxL[i].y - z) / up;
    float th = wxThick(i, wxNoise(i, en + uWxSun.xy * k, 1.5));
    t *= exp(-wxOptical(i, th) / clamp(up, 0.15, 1.0));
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

/** The mesh that draws the clouds: a sphere round the camera, one fragment per line of sight. */
export const CLOUD_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export function cloudSkyFragment(maxSteps: number): string {
  return /* glsl */ `
${cloudCommonGlsl()}
uniform vec3 uWxTint;     // colour of direct sunlight
uniform vec3 uWxAmb;      // colour of the skylight that lights the cloud from all sides
uniform vec3 uWxHaze;     // colour distant cloud fades to
uniform vec4 uWxView;     // x: haze density for cloud, y: size of a pixel in radians, z: steps per layer, w: how strong the sun is overall
varying vec3 vDir;
uniform mat4 projectionMatrix;   // (three.js only declares it in the vertex shader)

const float WX_TMAX = 140000.0;
const float WX_SEG = 15000.0;      // how far along a line of sight a layer is followed
const float WX_FADE0 = 7000.0;     // cloud farther than this fades into the haze, and is gone by WX_SEG
// Cloud closer than this is left to the fog: an aircraft seen from its chase camera must not be painted over by the cloud it is flying in.
const float WX_NEAR = 90.0;

// Where in each step a pixel takes its sample: smooth noise over about 30 pixels, so the places where the steps change run as irregular, cloud-like
// wiggles instead of ruler-straight bands, plus a trace of fine grain.
float wxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wxJitter(vec2 fc) {
  vec2 q = fc / 29.0;
  vec2 i = floor(q);
  vec2 f = q - i;
  f = f * f * (3.0 - 2.0 * f);
  float coarse = mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), f.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), f.x), f.y);
  float fine = fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
  return clamp(0.12 * coarse + 0.88 * fine, 0.02, 0.98);
}

void wxMarch(int i, vec3 o, vec3 d, float t0, float t1, inout vec3 col, inout float T, inout float tHit) {
  float base = uWxL[i].x;
  float H = uWxL[i].y;
  float cell = uWxM[i].x;
  float dens0 = uWxM[i].y;
  float L = t1 - t0;
  float cosS = dot(d, uWxSun);
  float g = 0.5;
  float hg = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosS, 0.01), 1.5) * 0.0795775;
  float phase = mix(1.0, hg * 12.56637, 0.6);
  float sunUp = clamp(uWxSun.z, 0.15, 1.0);
  // Thin high cloud needs no depth: a few steps do.
  int n = int(min(uWxView.z, uWxM[i].z > 0.3 ? 6.0 : float(${maxSteps})));
  // Each pixel places its samples a little differently (a fixed pattern, not random per frame), so the gaps between samples turn into fine grain
  // instead of bands.
  float jit = wxJitter(gl_FragCoord.xy);
  for (int k = 0; k < ${maxSteps}; k++) {
    if (k >= n) break;
    float a0 = pow(float(k) / float(n), 1.7);
    float a1 = pow(float(k + 1) / float(n), 1.7);
    float tm = t0 + L * (a0 + (a1 - a0) * jit);
    float dt = L * (a1 - a0);
    vec3 p = o + d * tm;
    // Look at the cloud picture only as finely as the steps can follow: a long step cannot see a small puff, so far cloud is smoothed rather than speckled.
    float foot = max(tm * uWxView.y, dt * 0.5);
    float texels = max(foot / (cell / 256.0), 1.0);
    float th = wxThick(i, wxNoise(i, p.xy, log2(texels)));
    if (th < 0.002) continue;
    float y01 = (p.z - base) / H;
    float dens = wxDensity(i, th, y01);
    if (dens < 0.004) continue;
    // Ragged edges: fine grain eats into thin parts of the cloud, not into the dense core. Only where the pixel can actually see that grain
    // (close up); further off it would be random speckle from sample to sample, so it fades out.
    float grain = cell * 0.17 / 256.0;
    float seeGrain = 1.0 - smoothstep(0.5, 2.0, foot / grain);
    if (seeGrain > 0.01) {
      float er = textureLod(uWxNoise, p.xy / (cell * 0.17) + vec2(0.37, 0.71) * float(i + 1), max(log2(foot / grain), 0.0)).a;
      dens *= mix(1.0, smoothstep(0.1, 0.5, er + 0.55 * dens + 0.25 * th), seeGrain);
    }
    if (dens < 0.004) continue;
    float sigma = WX_SIGMA * dens0;
    // A long step through dense cloud would be one solid lump that hides everything behind it and is lit as a single point; count it as a shorter
    // stretch, so the ray carries on and the colour is an average of several steps.
    float dte = min(dt, 0.6 / max(sigma * dens, 1e-6));
    float a = (1.0 - exp(-sigma * dens * dte)) * (1.0 - smoothstep(WX_FADE0, WX_SEG, tm));
    float top = wxTop(i, th);
    // Optical depth of the cloud above this point: how much sun and skylight reach it.
    float above = sigma * H * max(top - y01, 0.0) * smoothstep(0.0, 0.25, th) * 0.85;
    // Light gets well into a cloud before it dims (many scatterings), and a floor keeps a deep point from going black: so brightness changes
    // slowly with depth and a long step does not turn the cloud's edge into a stripe.
    float sunT = 0.35 + 0.65 * exp(-above * 0.08 / sunUp);
    vec3 direct = uWxTint * (uWxView.w * 0.8) * sunT * phase * mix(0.4, 1.0, smoothstep(0.0, 0.5, y01));
    vec3 amb = uWxAmb * 0.8 * (0.55 + 0.45 * exp(-above * 0.15)) * (0.8 + 0.3 * clamp(y01 / max(top, 0.05), 0.0, 1.0));
    col += T * a * (amb + direct);
    if (tHit < 0.0 && T * a > 0.03) tHit = tm;
    T *= 1.0 - a;
    if (T < 0.015) break;
  }
}

void main() {
  vec3 dir = normalize(vDir);
  vec3 d = vec3(dir.x, -dir.z, dir.y);                       // three.js axes (x east, y up, z south) to east, north, up
  vec3 o = vec3(uWxCam, cameraPosition.y);
  // Where the line of sight enters and leaves each layer.
  float ta[3];
  float tb[3];
  for (int i = 0; i < 3; i++) {
    ta[i] = 1e9;
    tb[i] = 1e9;
    if (uWxL[i].z < 0.001) continue;
    float lo = uWxL[i].x;
    float hi = lo + uWxL[i].y;
    float t0 = 0.0;
    float t1 = WX_TMAX;
    if (abs(d.z) > 1e-4) {
      float u = (lo - o.z) / d.z;
      float v = (hi - o.z) / d.z;
      t0 = max(min(u, v), 0.0);
      t1 = max(u, v);
    } else if (o.z < lo || o.z > hi) {
      continue;
    }
    t0 = max(t0, WX_NEAR);
    if (t1 <= t0 || t0 >= WX_TMAX) continue;
    ta[i] = t0;
    tb[i] = min(min(t1, t0 + WX_SEG), WX_TMAX);
  }
  vec3 col = vec3(0.0);
  float T = 1.0;
  float tHit = -1.0;
  // Nearest layer first. (Three layers: pick the smallest entry each time.)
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
    wxMarch(best, o, d, ta[best], tb[best], col, T, tHit);
    if (T < 0.015) break;
  }
  float alpha = 1.0 - T;
  if (alpha < 0.004) discard;
  if (tHit < 0.0) tHit = min(min(ta[0], ta[1]), ta[2]);
  vec3 straight = col / max(alpha, 0.0001);
  float fog = 1.0 - exp(-pow(uWxView.x * tHit, 2.0));
  straight = mix(straight, uWxHaze, fog);
  gl_FragColor = vec4(straight, alpha);
  #include <colorspace_fragment>
  // Depth of where the cloud starts, so terrain in front of it hides it and terrain behind it does not.
  vec4 clip = projectionMatrix * viewMatrix * vec4(cameraPosition + dir * tHit, 1.0);
  gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
}`;
}
