import { BufferAttribute, BufferGeometry, CanvasTexture, Color, Mesh, MeshLambertMaterial, RepeatWrapping, SRGBColorSpace, Group, PlaneGeometry } from 'three';
import { clamp, smoothstep, type World } from '../sim';
import { fbm } from './noise';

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
  mossDry: new Color('#7a7655'),
  lava: new Color('#3d3a37'),
  lavaLight: new Color('#55504a'),
  rock: new Color('#4a4743'),
  shore: new Color('#403e3a'),
  snow: new Color('#d9dde0'),
};

/** Land colour from height, slope and a few layers of noise. Returns linear-space colour in `out`. */
function landColour(out: Color, h: number, slope: number, x: number, y: number): Color {
  const big = fbm(x / 1800, y / 1800, 3, 3);
  const mid = fbm(x / 260, y / 260, 3, 7);
  const fine = fbm(x / 40, y / 40, 2, 11);
  // Lava fields (dark) versus moss and grass (greener, lighter): large patches, ragged edges.
  const mossAmount = clamp((big - 0.38) * 3.2 + (mid - 0.5) * 1.4, 0, 1);
  out.copy(C.lava).lerp(C.lavaLight, fine);
  out.lerp(C.moss, mossAmount * 0.85);
  out.lerp(C.mossDry, clamp((mid - 0.55) * 2.5, 0, 1) * mossAmount * 0.5);
  out.lerp(C.shore, 1 - smoothstep(0, 5, h));
  out.lerp(C.rock, smoothstep(0.12, 0.35, slope));
  out.lerp(C.snow, smoothstep(280, 340, h + (mid - 0.5) * 60) * 0.5);
  const shade = 0.88 + 0.24 * fine;
  out.multiplyScalar(shade);
  return out;
}

export function detailTexture(): CanvasTexture {
  const n = 256;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      // Tileable by wrapping the noise lattice: blend four offset samples.
      const u = i / n;
      const v = j / n;
      const f = (x: number, y: number) => fbm(x, y, 4, 21);
      const s = 8;
      const a = f(u * s, v * s);
      const b = f(u * s - s, v * s);
      const c = f(u * s, v * s - s);
      const d = f(u * s - s, v * s - s);
      const val = (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
      const g = Math.round(clamp(0.62 + val * 0.55, 0, 1) * 255);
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
export function buildTerrain(world: World, meta: TerrainMeta): Group {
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
      landColour(tmp, h, slope, positions[i * 3]!, -positions[i * 3 + 2]!);
    }
    colours[i * 3] = tmp.r;
    colours[i * 3 + 1] = tmp.g;
    colours[i * 3 + 2] = tmp.b;
  }
  geometry.setAttribute('color', new BufferAttribute(colours, 3));

  const material = new MeshLambertMaterial({ vertexColors: true, map: detailTexture() });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  group.add(mesh);

  // The surrounding skirt: coarse ground beyond the real tile that fades down to the sea, so the map edge is not a cliff.
  group.add(buildSkirt(world, half));

  // Sea: drawn first and kept out of the depth buffer (see the note at the top of this file).
  const sea = new Mesh(
    new PlaneGeometry(400000, 400000).rotateX(-Math.PI / 2),
    new MeshLambertMaterial({ color: new Color(SEA_COLOUR), depthTest: false, depthWrite: false }),
  );
  sea.position.y = 0;
  sea.renderOrder = -500; // after the sky (-1000), before everything else
  sea.frustumCulled = false;
  group.add(sea);

  return group;
}

function buildSkirt(world: World, half: number): Mesh {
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
    const ex = clamp(x, -half + 1, half - 1);
    const ey = clamp(y, -half + 1, half - 1);
    const edge = world.groundHeight(ex, ey);
    const out = Math.max(Math.abs(x) - half, Math.abs(y) - half, 0);
    const fade = 1 - smoothstep(0, 22000, out);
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
      else landColour(tmp, h + 3, 0.05, x, y);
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
  const mesh = new Mesh(g, new MeshLambertMaterial({ vertexColors: true }));
  mesh.frustumCulled = false;
  return mesh;
}
