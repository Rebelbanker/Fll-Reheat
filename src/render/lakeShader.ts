import { LC_CELLS } from '../world/landcover';

// Inland lakes: water you can tell is water.
//
// The satellite photo of a lake is a dark, flat, matte patch (it shows what a camera saw from space, not what a pilot sees: no sky in it, no sun on
// it). The terrain shader (worldTerrain.ts) now draws every pixel the ground-cover map calls inland water (class 10, one 20 m cell each) as a lake:
// the photo's own colour seen through the water as the body, then the sky and the sun mirrored in a surface that the wind ruffles. Gentle air gives a
// calm mirror with a clean sun glint; a stiff breeze breaks the reflection into ripples and glitter. The sea keeps its own, much bigger, wave model.
//
// The shore: the map is 20 m cells, so its edge is blocky. The share of water among the four nearest cells is blended smoothly (and wobbled by the
// ground noise) to give a soft, ragged edge, and the reflection fades towards it, so the transition into the photo's shallows does not show a seam.

/** Ripple slope (rise over run) the wind raises on a lake: nothing at a dead calm, a lot in a gale. */
export function lakeRippleSlope(windMs: number): number {
  return Math.min(0.3, Math.max(0.012, 0.018 * windMs));
}

/** Share of light a smooth water surface reflects at this angle (Schlick: 2 % looking straight down, all of it at a grazing angle). */
export function lakeFresnel(cosView: number): number {
  const c = Math.min(1, Math.max(0, cosView));
  return 0.02 + 0.98 * Math.pow(1 - c, 5);
}

/** Tile size in metres is needed to turn tile coordinates into ground-cover cells. */
export function lakeGlsl(tileM: number): string {
  const f = (n: number) => n.toFixed(6);
  return /* glsl */ `
uniform float uHasLake;
uniform vec4 uOcLake;   // x wind speed (m/s)

// 1 if the ground-cover cell (column, row) is inland water, else 0.
float lakeCell(vec2 cell) {
  vec2 st = (clamp(cell, 0.0, ${f(LC_CELLS - 1)}) + 0.5) / ${f(LC_CELLS)};
  float cls = mod(floor(texture2D(uLand, st).r * 255.0 + 0.5), 16.0);
  return step(9.5, cls) * step(cls, 10.5);
}

// Smooth water coverage 0..1 at a point given in metres from the tile centre (east, south). Run in uniform control flow (it samples a texture).
float lakeCover(vec2 tile) {
  vec2 q = (tile + ${f(tileM / 2)}) / ${f(tileM / LC_CELLS)} - 0.5;
  vec2 i = floor(q);
  vec2 fr = q - i;
  float a = mix(lakeCell(i), lakeCell(i + vec2(1.0, 0.0)), fr.x);
  float b = mix(lakeCell(i + vec2(0.0, 1.0)), lakeCell(i + vec2(1.0, 1.0)), fr.x);
  return mix(a, b, fr.y);
}

// The lake's own colour. photo: the satellite photo here. wp: ground position (east, north) in metres, and its screen-space steps dWx, dWy.
// toCam: unit vector from the water to the camera. sunVis: how much of the sun reaches the water (cloud shades it). cover: 0..1 water coverage.
vec3 lakeColour(vec3 photo, vec2 wp, vec2 dWx, vec2 dWy, vec3 toCam, float sunVis, float cover) {
  vec2 wd = vec2(uOcWind.x, -uOcWind.y);       // wind direction in (east, north)
  vec2 wn = vec2(-wd.y, wd.x);
  float t = uOcParam2.x;
  // Ripples: short along the wind, long across it, drifting downwind. Two scales; the noise averages to nothing when it is too fine to see.
  vec2 p1 = vec2(dot(wp, wd) - t * 0.35, dot(wp, wn) * 0.45) / 4.7;
  vec2 g1x = vec2(dot(dWx, wd), dot(dWx, wn) * 0.45) / 4.7;
  vec2 g1y = vec2(dot(dWy, wd), dot(dWy, wn) * 0.45) / 4.7;
  vec2 p2 = vec2(dot(wp, wd) - t * 0.6, dot(wp, wn) * 0.5) / 1.9 + vec2(0.37, 0.61);
  vec2 g2x = vec2(dot(dWx, wd), dot(dWx, wn) * 0.5) / 1.9;
  vec2 g2y = vec2(dot(dWy, wd), dot(dWy, wn) * 0.5) / 1.9;
  vec2 s1 = textureGrad(uNoise, p1, g1x, g1y).rg - 0.5;
  vec2 s2 = textureGrad(uNoise, p2, g2x, g2y).gb - 0.5;
  float amp = clamp(0.018 * uOcLake.x, 0.012, 0.3);
  vec2 sl = (s1 * 1.0 + s2 * 0.7) * amp * 2.2;
  // slope in the along/across frame back to (east, north), then the normal in three.js axes (x east, y up, z south).
  vec2 slEN = wd * sl.x + wn * sl.y;
  vec3 N = normalize(vec3(-slEN.x, 1.0, slEN.y));
  vec3 V = normalize(toCam);
  float nv = clamp(dot(N, V), 0.03, 1.0);
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  F *= smoothstep(0.35, 1.0, cover);
  vec3 R = reflect(-V, N);
  R.y = max(R.y, 0.02);
  vec3 L = normalize(uOcSunDir);
  vec3 sky = ocSky(R);
  float day = mix(0.16, 1.0, smoothstep(-0.05, 0.3, L.y));
  // Icelandic glacial turquoise-blue mineral water tint in deeper lakes, blending cleanly into shoreline shallows.
  vec3 glacialDeep = vec3(0.022, 0.075, 0.095);
  vec3 body = mix(photo, glacialDeep, 0.56) * (0.5 + 0.5 * sunVis) * day;
  float s = max(dot(R, L), 0.0);
  vec3 glint = uOcSunTint * (pow(s, 700.0) * 14.0 + pow(s, 70.0) * 0.38) * sunVis * smoothstep(0.0, 0.08, L.y);
  // Subtle wind-blown shoreline lap foam right along the lake edge
  float edgeFoam = smoothstep(0.36, 0.46, cover) * (1.0 - smoothstep(0.48, 0.64, cover)) * clamp(uOcLake.x / 10.0, 0.2, 0.9);
  vec3 waterCol = body * (1.0 - F) + sky * F + glint * F * 1.4;
  return mix(waterCol, vec3(0.76, 0.84, 0.88) * day * (0.55 + 0.45 * sunVis), edgeFoam * 0.26);
}
`;
}
