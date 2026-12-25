import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, DataTexture, Group, LinearFilter, Mesh,
  RepeatWrapping, RGBAFormat, SRGBColorSpace, Texture, UnsignedByteType,
} from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  cameraPosition, clamp, dot, float, Fn, length, mix, normalWorldGeometry, normalize, positionLocal, positionWorld, smoothstep, texture,
  transformNormalToView, uv, vec2, vec3, vec4, vertexColor,
} from 'three/tsl';
import { clamp as mathClamp, smoothstep as mathSmoothstep, type ClimatePreset, type World } from '../sim';
import { groundNoiseTexture, groundNormalTexture } from './groundDetail';
import { fbm } from './noise';
import { buildOceanDiscGeometry } from './ocean';
import { getEnvTexture } from './textureLoader';
import type { WeatherUniforms } from './weatherUniforms';
import { applyPlanetCurvatureLocalNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { stochasticTileNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';

export interface TerrainMeta {
  size: number;
  post_spacing_m: number;
  half_size_m: number;
}

const WATER_LEVEL = 0.05;
export const SEA_COLOUR = '#2f5368';

// How the sea is drawn, and why: the sea is one huge flat sheet at height 0. Earlier it sat in the same depth buffer as
// the land, with the sea bed pushed 6 m below it. The depth buffer cannot tell surfaces a few metres apart once they are
// more than about 8 km away, so far-off sea bed, low coast and the sea sheet fought for the same pixels and flickered.
// Now the sea sheet is drawn FIRST and does not use the depth buffer at all. The land is drawn on top of it, open water has
// no land triangles (the sheet shows through), and any land vertex at or below sea level sits at exactly 0 in the sea colour.
// Nothing is left for the depth buffer to get wrong.

const C = {
  moss: new Color('#5d6446'),
  mossDry: new Color('#6d6958'),
  lava: new Color('#26272a'),
  lavaLight: new Color('#3f4045'),
  rock: new Color('#34363b'),
  shore: new Color('#1d1e22'),
  snow: new Color('#dce5f0'),
};

/** Land colour from height, slope, noise, and active theater ClimatePreset. Returns linear-space colour in `out`. */
function landColour(out: Color, h: number, slope: number, x: number, y: number, climate?: ClimatePreset): Color {
  const big = fbm(x / 1800, y / 1800, 3, 3);
  const mid = fbm(x / 260, y / 260, 3, 7);
  const fine = fbm(x / 40, y / 40, 2, 11);
  const mossAmount = mathClamp((big - 0.38) * 3.2 + (mid - 0.5) * 1.4, 0, 1);
  const drab = climate?.drab ?? 0;
  out.copy(C.lava).lerp(C.lavaLight, fine);
  out.lerp(C.moss, mossAmount * 0.85 * (1 - drab * 0.72));
  out.lerp(C.mossDry, Math.max(drab * 0.45, mathClamp((mid - 0.55) * 2.5, 0, 1) * mossAmount * 0.5));
  out.lerp(C.shore, 1 - mathSmoothstep(0, 8, h));
  out.lerp(C.rock, mathSmoothstep(0.12, 0.35, slope));
  const snowline = climate?.snowlineM ?? 310;
  const ridgeShed = 1 - mathSmoothstep(0.12, 0.32, slope);
  const shoreShed = mathSmoothstep(2, 18, h);
  const drift = (big - 0.5) * 110 + (mid - 0.5) * 55;
  const snowCov = mathSmoothstep(snowline - 85, snowline + 115, h + drift) * ridgeShed * shoreShed;
  out.lerp(C.snow, snowCov * 0.92);
  const shade = 0.88 + 0.24 * fine;
  out.multiplyScalar(shade);
  return out;
}

export function detailTexture(): Texture {
  const preloaded = getEnvTexture('standalone-terrain-detail');
  if (preloaded) return preloaded;
  // Truly periodic torus-mapped value fBM (zero bilinear corner variance drop or tile seam).
  const n = 256;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  const hash = (x: number, y: number, seed: number): number => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const pNoise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const m = period - 1;
    const a = hash(x0 & m, y0 & m, seed) * (1 - sx) + hash((x0 + 1) & m, y0 & m, seed) * sx;
    const b = hash(x0 & m, (y0 + 1) & m, seed) * (1 - sx) + hash((x0 + 1) & m, (y0 + 1) & m, seed) * sx;
    return a + (b - a) * sy;
  };
  for (let j = 0; j < n; j++) {
    const v = j / n;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const val = pNoise(u, v, 8, 21) * 0.50 + pNoise(u, v, 16, 43) * 0.28 + pNoise(u, v, 32, 67) * 0.14 + pNoise(u, v, 64, 91) * 0.08;
      const g = Math.round(mathClamp(0.76 + (val - 0.5) * 0.42, 0, 1) * 255);
      const k = (j * n + i) * 4;
      img.data[k] = g;
      img.data[k + 1] = g;
      img.data[k + 2] = g;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new CanvasTexture(canvas);
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Terrain mesh built from the same height function the physics uses, so what you see is what you land on. */
export function buildTerrain(world: World, meta: TerrainMeta, _weatherUniforms?: WeatherUniforms, climate?: ClimatePreset): Group {
  const group = new Group();
  const n = meta.size;
  const step = meta.post_spacing_m;
  const half = meta.half_size_m;
  const positions = new Float32Array(n * n * 3);
  const colours = new Float32Array(n * n * 3);
  const uvs = new Float32Array(n * n * 2);
  const heights = new Float32Array(n * n);
  const DETAIL_M = 60;

  for (let r = 0; r < n; r++) {
    const y = half - r * step;
    for (let c = 0; c < n; c++) {
      const x = -half + c * step;
      const i = r * n + c;
      const h = world.groundHeight(x, y);
      heights[i] = h;
      positions[i * 3] = x;
      positions[i * 3 + 1] = h <= WATER_LEVEL ? 0 : h;
      positions[i * 3 + 2] = -y;
      uvs[i * 2] = x / DETAIL_M;
      uvs[i * 2 + 1] = y / DETAIL_M;
    }
  }

  const wet = (i: number) => heights[i]! <= WATER_LEVEL;
  const index = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  const addTriangle = (p: number, q: number, s: number) => {
    // Open water gets no land triangle: the sea sheet underneath shows through.
    if (wet(p) && wet(q) && wet(s)) return;
    index[k++] = p; index[k++] = q; index[k++] = s;
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      // Counter-clockwise seen from above (rows run north to south, so north is -z in three).
      addTriangle(a, d, b);
      addTriangle(b, d, e);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(new BufferAttribute(index.slice(0, k), 1));
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal');

  const tmp = new Color();
  for (let i = 0; i < n * n; i++) {
    const h = heights[i]!;
    if (h <= WATER_LEVEL) {
      tmp.set(SEA_COLOUR);
      normals.setXYZ(i, 0, 1, 0); // lit exactly like the sea sheet so the shore blends in
    } else {
      const slope = 1 - normals.getY(i);
      landColour(tmp, h, slope, positions[i * 3]!, -positions[i * 3 + 2]!, climate);
    }
    colours[i * 3] = tmp.r;
    colours[i * 3 + 1] = tmp.g;
    colours[i * 3 + 2] = tmp.b;
  }
  geometry.setAttribute('color', new BufferAttribute(colours, 3));

  const noiseMap = groundNoiseTexture();
  const normalMap = groundNormalTexture();
  const material = new MeshStandardNodeMaterial({
    roughness: 0.84,
    metalness: 0.04,
    envMapIntensity: 0.9,
  });
  void _weatherUniforms;
  const noiseTexNode = texture(noiseMap);
  const puddleNrmNode = texture(normalMap);
  const preloadedStandalone = getEnvTexture('standalone-terrain-detail');
  // Linear value matching sRGB 0.74 (0.74^2.2 = 0.515) so fallback ratio = 1.0 exactly.
  const fallbackStandalone = new DataTexture(new Uint8Array([189, 189, 189, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  fallbackStandalone.wrapS = RepeatWrapping;
  fallbackStandalone.wrapT = RepeatWrapping;
  fallbackStandalone.minFilter = LinearFilter;
  fallbackStandalone.magFilter = LinearFilter;
  fallbackStandalone.needsUpdate = true;
  const standaloneTexNode = texture(preloadedStandalone ?? fallbackStandalone);
  const hasStandalone = preloadedStandalone ? 1.0 : 0.0;
  const vMapUv = uv();

  // Four rotated world-space detail scales (1 UV unit = 60 m): 2.6 m micro, 11 m fine, 46 m meso, 210 m macro
  const uvMicro = vec2(vMapUv.x.mul(22.15).sub(vMapUv.y.mul(6.46)), vMapUv.x.mul(6.46).add(vMapUv.y.mul(22.15)));
  const uvFine = vec2(vMapUv.x.mul(4.92).add(vMapUv.y.mul(2.38)), vMapUv.y.mul(4.92).sub(vMapUv.x.mul(2.38)));
  const uvMeso = vec2(vMapUv.x.mul(1.04).sub(vMapUv.y.mul(0.78)), vMapUv.x.mul(0.78).add(vMapUv.y.mul(1.04))).add(vec2(0.31, 0.57));
  const uvMacro = vec2(vMapUv.x.mul(0.093).sub(vMapUv.y.mul(0.270)), vMapUv.x.mul(0.270).add(vMapUv.y.mul(0.093))).add(vec2(0.73, 0.19));

  const nMicro = noiseTexNode.sample(uvMicro).toVar();
  const nFine = noiseTexNode.sample(uvFine).toVar();
  const nMeso = noiseTexNode.sample(uvMeso).toVar();
  const nMacro = noiseTexNode.sample(uvMacro).toVar();

  const sf2NrmMicro = puddleNrmNode.sample(uvMicro.mul(1.12)).toVar();
  const sf2NrmFine = puddleNrmNode.sample(uvFine.mul(1.05)).toVar();
  const sf2NrmMeso = puddleNrmNode.sample(uvMeso).toVar();

  const camDist = length(positionWorld.sub(cameraPosition)).toVar();
  const micro = float(1.0).sub(smoothstep(45.0, 480.0, camDist)).toVar();
  const near = float(1.0).sub(smoothstep(140.0, 1800.0, camDist)).toVar();
  const mid = float(1.0).sub(smoothstep(900.0, 9500.0, camDist)).toVar();

  const sf2Wet = clamp(wxTslUniforms.light.w, 0.0, 1.0).toVar();
  const sf2Puddle = smoothstep(0.54, 0.80, sf2NrmMeso.a.mul(0.55).add(sf2NrmFine.a.mul(0.30)).add(sf2NrmMicro.a.mul(0.15)))
    .mul(sf2Wet)
    .mul(smoothstep(0.92, 0.99, normalWorldGeometry.y))
    .toVar();
  const slopeBasalt = smoothstep(0.95, 0.78, normalWorldGeometry.y).toVar();

  const macroTone = mix(0.84, 1.16, nMacro.r.mul(0.55).add(nMeso.r.mul(0.45))).toVar();
  const grain = float(1.0)
    .add(nMicro.r.sub(0.5).mul(0.42).mul(micro))
    .add(nFine.g.sub(0.5).mul(0.30).mul(near))
    .add(nMeso.b.sub(0.5).mul(0.20).mul(mid))
    .toVar();
  const clumpTone = mix(0.86, 1.14, nFine.a.mul(0.58).add(nMeso.a.mul(0.42))).toVar();
  const cavityAo = mix(1.0, mix(0.72, 1.10, sf2NrmMicro.b.mul(0.55).add(sf2NrmFine.b.mul(0.45))), near.mul(0.75).add(mid.mul(0.25))).toVar();
  const tussockTint = mix(
    vec3(0.91, 0.95, 0.89),
    vec3(1.12, 1.07, 0.88),
    clamp(nFine.a.mul(0.60).add(nMeso.g.mul(0.40)), 0.0, 1.0),
  ).toVar();

  const vCol = vertexColor().rgb;
  const vLum = dot(vCol, vec3(0.299, 0.587, 0.114));
  const preSnow = smoothstep(0.42, 0.74, vLum);
  // Linearized sRGB 0.74 mean is ~0.515; transfer pure luminance micro-relief contrast cleanly without shifting winter frost hues.
  const nbSample = stochasticTileNode(standaloneTexNode, positionWorld.xz, 55.0, 163.0, vec4(0.515, 0.515, 0.515, 1.0)).rgb;
  const nbLum = dot(nbSample, vec3(0.299, 0.587, 0.114));
  const nbBare = vec3(clamp(nbLum.div(0.515), 0.72, 1.28));
  const nbSnow = vec3(clamp(nbLum.div(0.515), 0.90, 1.12));
  const nbDetailRatio = mix(vec3(1.0), mix(nbBare, nbSnow, preSnow), hasStandalone);
  const baseCol = vCol.mul(nbDetailRatio).mul(tussockTint).mul(macroTone).mul(grain).mul(clumpTone).mul(cavityAo).toVar();
  const basaltTex = vec3(0.64, 0.66, 0.70).mul(mix(0.84, 1.16, nFine.b));
  const cliffTint = mix(baseCol, baseCol.mul(basaltTex), slopeBasalt.mul(0.70)).toVar();

  const sf2Lum = baseCol.r.mul(0.299).add(baseCol.g.mul(0.587)).add(baseCol.b.mul(0.114));
  const sf2Snow = smoothstep(0.45, 0.78, sf2Lum);
  const sf2Crust = smoothstep(0.46, 0.76, nMeso.r).mul(sf2Snow).mul(climateTslUniforms.winterCrust);
  const vOcRel = positionWorld.sub(cameraPosition);
  const trueAlt = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueAlt);
  const sf2ShadowTint = mix(vec3(1.0), vec3(0.78, 0.90, 1.08), sf2Snow.mul(float(1.0).sub(groundSun)).mul(0.65));
  material.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
  material.colorNode = cliffTint
    .mul(wxCloudShadowTintNode(groundSun))
    .mul(sf2ShadowTint)
    .mul(mix(1.0, 0.70, sf2Wet.mul(0.55).add(sf2Puddle.mul(0.35))));
  const dryRough = mix(float(0.86), mix(float(0.58), float(0.28), sf2Crust), sf2Snow);
  material.roughnessNode = mix(dryRough, float(0.14), clamp(sf2Wet.mul(0.55).add(sf2Puddle.mul(0.68)), 0.0, 0.92));

  const sf2Slope = sf2NrmMicro.rg
    .mul(2.0)
    .sub(1.0)
    .mul(micro.mul(0.95))
    .add(sf2NrmFine.rg.mul(2.0).sub(1.0).mul(near.mul(0.70).add(0.22)))
    .add(sf2NrmMeso.rg.mul(2.0).sub(1.0).mul(mid.mul(0.42)))
    .mul(float(1.0).sub(sf2Puddle.mul(0.88)))
    .toVar();
  material.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(vec3(sf2Slope.x, 0.0, sf2Slope.y))));
  material.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.16, 1.0, groundSun))) as never;

  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  group.add(mesh);

  // The surrounding skirt: coarse ground beyond the real tile that fades down to the sea, so the map edge is not a cliff.
  group.add(buildSkirt(world, half, climate));

  // Sea: drawn first and kept out of the depth buffer (see the note at the top of this file).
  const seaMat = new MeshBasicNodeMaterial({ color: new Color(SEA_COLOUR), depthTest: false, depthWrite: false, fog: true });
  seaMat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
  const sea = new Mesh(
    buildOceanDiscGeometry(240000, 48, 36),
    seaMat,
  );
  sea.position.y = 0;
  sea.renderOrder = -500; // after the sky (-1000), before everything else
  sea.frustumCulled = false;
  group.add(sea);

  return group;
}

function buildSkirt(world: World, half: number, climate?: ClimatePreset): Mesh {
  const cell = 1000;
  const reach = 90000;
  const n = Math.round((reach * 2) / cell) + 1;
  const verts: number[] = [];
  const cols: number[] = [];
  const idx: number[] = [];
  const vi = new Int32Array(n * n).fill(-1);
  const wetVertex = new Uint8Array(n * n);
  const tmp = new Color();
  const inside = (x: number, y: number) => Math.abs(x) < half - cell && Math.abs(y) < half - cell;
  const heightAt = (x: number, y: number): number => {
    const ex = mathClamp(x, -half + 1, half - 1);
    const ey = mathClamp(y, -half + 1, half - 1);
    const edge = world.groundHeight(ex, ey);
    const out = Math.max(Math.abs(x) - half, Math.abs(y) - half, 0);
    const fade = 1 - mathSmoothstep(0, 22000, out);
    // Land beyond the tile sinks to sea level and is then treated as open water (the same rule as inside the tile).
    return edge > WATER_LEVEL ? edge * fade * 0.8 - (1 - fade) * 4 : 0;
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const x = -reach + c * cell;
      const y = reach - r * cell;
      const h = heightAt(x, y);
      vi[r * n + c] = verts.length / 3;
      const isWet = h <= WATER_LEVEL;
      wetVertex[r * n + c] = isWet ? 1 : 0;
      verts.push(x, isWet ? 0 : Math.max(h - 1.5, WATER_LEVEL + 0.1), -y);
      if (isWet) tmp.set(SEA_COLOUR);
      else landColour(tmp, h + 3, 0.05, x, y, climate);
      cols.push(tmp.r, tmp.g, tmp.b);
    }
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const x = -reach + c * cell + cell / 2;
      const y = reach - r * cell - cell / 2;
      if (inside(x, y)) continue;
      const a = vi[r * n + c]!;
      const b = vi[r * n + c + 1]!;
      const d = vi[(r + 1) * n + c]!;
      const e = vi[(r + 1) * n + c + 1]!;
      const w = (cell: number) => wetVertex[cell]!;
      const ia = r * n + c, ib = ia + 1, id = ia + n, ie = id + 1;
      if (!(w(ia) && w(id) && w(ib))) idx.push(a, d, b);
      if (!(w(ib) && w(id) && w(ie))) idx.push(b, d, e);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(verts), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(cols), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const skirtNormals = g.getAttribute('normal');
  for (let i = 0; i < n * n; i++) if (wetVertex[i]) skirtNormals.setXYZ(vi[i]!, 0, 1, 0);
  const skirtMat = new MeshStandardNodeMaterial({ vertexColors: true });
  skirtMat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
  const mesh = new Mesh(g, skirtMat);
  mesh.frustumCulled = false;
  return mesh;
}
