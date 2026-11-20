import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';

// Close-up ground detail and relief shading for the terrain, drawn per pixel by the terrain shader (worldTerrain.ts).
//
// The satellite photo is 8 m per pixel, so flying low over it looks like a blurred print. Two things bring it back to life:
// 1. Relief shading from the real height data: every terrain vertex has a surface normal, and the sun lights it, so hills, craters and
//    valleys read as solid shapes at any distance (the photo's own baked shading is faint at that scale).
// 2. Detail from the ground-cover map (what the ground is: grass, moss, lava rock, gravel, snow ...): small repeating noise at four
//    scales is used to break the photo's colour into tufts, cushions and stones, and the same noise drives a bump map, so the sun
//    picks out every tuft and boulder. The detail only changes the photo's colour up or down around its average, so the overall
//    look of the land stays what the satellite saw. Fine octaves fade out by themselves with distance (mipmaps average them to grey).

/**
 * Metres of ground that one repeat of the noise texture covers, and how much it is turned, for each of the four scales.
 * (The two fine ones are different sizes and turned differently, so averaging them hides that the texture repeats.)
 */
export const DETAIL_SCALES = [
  { metres: 5.0, angle: 0.0 },
  { metres: 3.1, angle: 1.3 },
  { metres: 23.0, angle: 0.9 },
  { metres: 97.0, angle: 2.0 },
] as const;

/** Where on the noise texture (0..1 each way) a point east / south of the origin falls for scale `k`, in double precision. */
export function noiseOffset(k: number, east: number, south: number): [number, number] {
  const { metres, angle } = DETAIL_SCALES[k]!;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const u = (c * east - s * south) / metres;
  const v = (s * east + c * south) / metres;
  return [u - Math.floor(u), v - Math.floor(v)];
}

/**
 * A seamless 256 x 256 noise texture, four independent channels: R and G soft clouds, B ridged cracks, A cell distance (small near
 * the centre of a cell: tufts and pebbles). Mipmapped, so what is too fine to see averages out to neutral grey.
 */
export function groundNoiseTexture(): DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (u: number, v: number, period: number, seed: number): number => {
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
  const fbm = (u: number, v: number, base: number, seed: number, octaves: number): number => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * value(u, v, base << o, seed + o);
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
  const cells = 16;
  const worley = (u: number, v: number): number => {
    const x = u * cells;
    const y = v * cells;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    let best = 8;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const gx = cx + i;
        const gy = cy + j;
        const wx = ((gx % cells) + cells) % cells;
        const wy = ((gy % cells) + cells) % cells;
        const fx = gx + hash(wx, wy, 91);
        const fy = gy + hash(wx, wy, 92);
        best = Math.min(best, (fx - x) ** 2 + (fy - y) ** 2);
      }
    }
    return Math.min(Math.sqrt(best) / 0.75, 1);
  };
  const stretch = (f: number, gain: number) => Math.min(Math.max(0.5 + (f - 0.5) * gain, 0), 1);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      const k = (j * size + i) * 4;
      data[k] = Math.round(stretch(fbm(u, v, 4, 11, 5), 2.2) * 255);
      data[k + 1] = Math.round(stretch(fbm(u, v, 6, 31, 5), 2.2) * 255);
      const ridge = 1 - Math.abs(2 * fbm(u, v, 8, 51, 3) - 1);
      data[k + 2] = Math.round(Math.min(Math.max((ridge - 0.55) / 0.45, 0), 1) * 255);
      data[k + 3] = Math.round(worley(u, v) * 255);
    }
  }
  // Every channel is moved to an average of exactly 0.5, so the detail darkens and lightens the photo equally and its overall look is kept.
  for (let c = 0; c < 4; c++) {
    let sum = 0;
    for (let k = c; k < data.length; k += 4) sum += data[k]!;
    const shift = 127.5 - sum / (size * size);
    for (let k = c; k < data.length; k += 4) data[k] = Math.round(Math.min(Math.max(data[k]! + shift, 0), 255));
  }
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const f = (n: number): string => n.toFixed(6);

/**
 * GLSL: `vec3 sf2Ground(vec3 colour, vec2 tile, vec3 rel, float depth)` returns the shaded and detailed land colour.
 *   colour: the photo's land colour (linear); tile: metres from the tile centre (east, south); rel: position relative to the camera;
 *   depth: distance from the camera. Needs varying vNrm, and the uniforms declared here plus uOcSunDir (from the ocean code).
 * It must be called in uniform control flow (it uses screen-space derivatives), so every pixel of a tile runs it.
 */
export function groundDetailGlsl(tileM: number): string {
  const rot = DETAIL_SCALES.map((s) => `mat2(${f(Math.cos(s.angle))}, ${f(Math.sin(s.angle))}, ${f(-Math.sin(s.angle))}, ${f(Math.cos(s.angle))}) / ${f(s.metres)}`);
  return /* glsl */ `
uniform sampler2D uNoise;
uniform sampler2D uLand;
uniform float uHasLand;
uniform vec2 uNoiseOff[4];
uniform float uRelief;
uniform float uDetail;
varying vec3 vNrm;

const mat2 SF2_ROT_A = ${rot[0]};
const mat2 SF2_ROT_A2 = ${rot[1]};
const mat2 SF2_ROT_B = ${rot[2]};
const mat2 SF2_ROT_C = ${rot[3]};

// Per ground class: 0 none, 1 grass, 2 moss, 3 bare rock, 4 snow, 5 wetland, 6 shrub, 7 forest, 8 field, 9 built-up, 10 inland water.
const float SF2_AMP[11]  = float[11](0.0, 1.00, 1.30, 1.35, 0.22, 0.85, 1.00, 0.90, 0.80, 0.30, 0.0);
const float SF2_BUMP[11] = float[11](0.0, 0.55, 0.95, 1.00, 0.12, 0.35, 0.65, 0.55, 0.25, 0.10, 0.0);
const float SF2_VEG[11]  = float[11](0.0, 1.00, 0.80, 0.00, 0.00, 0.80, 1.00, 0.55, 1.00, 0.00, 0.0);

vec3 sf2Ground(vec3 colour, vec2 tile, vec3 rel, float depth) {
  vec3 N = normalize(vNrm);
  vec3 L = normalize(uOcSunDir);
  float flatLight = max(L.y, 0.08);
  float amp = 0.0;
  float bump = 0.0;
  float veg = 0.0;
  float v = 0.0;
  float h = 0.0;
  vec3 tint = vec3(1.0);
  if (uHasLand > 0.5 && uDetail > 0.0) {
    // Broad patches first; each finer layer is pushed around by the coarser one, so no layer shows its square repeat.
    vec4 gc = texture2D(uNoise, SF2_ROT_C * tile + uNoiseOff[3]);
    vec4 gb = texture2D(uNoise, SF2_ROT_B * tile + uNoiseOff[2] + (gc.rg - 0.5) * 0.30);
    vec4 ga = texture2D(uNoise, SF2_ROT_A * tile + uNoiseOff[0] + (gb.rg - 0.5) * 0.25);
    vec4 gd = texture2D(uNoise, SF2_ROT_A2 * tile + uNoiseOff[1] + (gc.gb - 0.5) * 0.25);
    // The ground-cover map has one cell per 20 m: wobble the lookup so class edges are ragged, not square.
    vec2 warp = (gb.rg - 0.5) * 16.0;
    float code = floor(texture2D(uLand, clamp((tile + warp) / ${f(tileM)} + 0.5, 0.0, 1.0)).r * 255.0 + 0.5);
    int cls = int(mod(code, 16.0) + 0.5);
    // Fine detail takes over close in, broad patchiness carries on out to a few kilometres.
    float near = 1.0 - smoothstep(150.0, 1200.0, depth);
    float far = 1.0 - smoothstep(2500.0, 8000.0, depth);
    amp = SF2_AMP[cls] * uDetail;
    bump = SF2_BUMP[cls] * uDetail;
    veg = SF2_VEG[cls];
    float broad = (gc.r - 0.5) * 0.95 + (gb.g - 0.5) * 0.75;
    float fine = ((ga.r + gd.r) * 0.5 - 0.5) * 1.1 + (0.5 - (ga.a + gd.a) * 0.5) * 1.5;
    float rock = ((ga.a + gd.a) * 0.5 - 0.5) * 1.6 + ((ga.r + gd.r) * 0.5 - 0.5) * 0.7;
    // Rock: stones and cracks. Everything else: tufts, cushions and patches.
    v = (cls == 3 ? rock * near + (gb.r - 0.5) * 0.6 : fine * near + (gb.r - 0.5) * 0.55 * near) + broad * far;
    v -= (cls == 3 ? 0.55 * smoothstep(0.65, 1.0, gb.b) * near : 0.0);
    h = cls == 3 ? ((ga.a + gd.a) * 0.3 + ga.r * 0.25 + gb.b * -0.35 + gb.r * 0.3) : ((1.0 - ga.a) * 0.3 + (1.0 - gd.a) * 0.3 + ga.r * 0.3 + gb.r * 0.25);
    h *= near;
    tint = mix(vec3(1.0), mix(vec3(1.10, 0.97, 0.80), vec3(0.94, 1.05, 0.84), clamp(v * 0.9 + 0.5, 0.0, 1.0)), veg * clamp(amp, 0.0, 1.0));
  }
  colour *= tint * clamp(1.0 + v * amp * 0.6, 0.4, 1.7);

  // Bump: tilt the ground normal by how the detail height changes across the screen, then light it.
  vec3 dpx = dFdx(rel);
  vec3 dpy = dFdy(rel);
  float dhx = dFdx(h);
  float dhy = dFdy(h);
  vec3 r1 = cross(dpy, N);
  vec3 r2 = cross(N, dpx);
  float det = dot(dpx, r1);
  vec3 grad = sign(det) * (dhx * r1 + dhy * r2) * (bump * 0.25);
  vec3 Nb = normalize(abs(det) * N - grad);
  float lit = dot(Nb, L);
  // Light relative to flat ground, so the photo (which already has its own sun in it) is not darkened on average.
  float shade = 1.0 + uRelief * (lit - flatLight) * 1.15;
  return colour * clamp(shade, 0.45, 1.45);
}
`;
}
