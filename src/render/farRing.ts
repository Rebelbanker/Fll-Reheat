import { BufferAttribute, BufferGeometry, CanvasTexture, DataTexture, RedFormat, UnsignedByteType, ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, Mesh, SRGBColorSpace } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, cameraPosition, float, max, mix, normalLocal, positionLocal, smoothstep, texture, uv, vec3 } from 'three/tsl';
import { SNOW_SKY_GAIN, SNOW_SUN_GAIN } from './tsl/snowLight';
import { desertTone } from './groundDetail';
import type { TslVal } from './tsl/noiseNodes';
import type { WorldGrid } from '../world/grid';
import { SHORE_OFFSET, SHORE_POSTS, decodeShore } from '../world/shore';
import { applyPlanetCurvatureLocalNode } from './tsl/atmosphereNodes';
import { dropAfterFirstDraw, dropAfterUpload } from './gpuOnly';

// The far ring: the whole country beyond the level 3 tiles, out to the horizon, as ONE mesh and ONE draw call.
//
// From high up the horizon is hundreds of km away, but the tile terrain (worldTerrain.ts) stops at about 75 km, so before this the land
// simply ended. Drawing the far tiles as tile terrain worked (round r18) but every tile is its own mesh with the full terrain shader, and
// some 800 of them cost about 7 ms of main-thread time a frame. Here every land tile is built at three levels (20, 10 and 5 cells a side: 640, 1280 and 2560 m cells; nearer tiles use the finer one) in one
// shared geometry, coloured from a country-wide atlas of 64 px copies of the tiles' overview photos, lit by the scene's sun and sky and hazed
// by the scene's fog node (the same aerial perspective as the tile terrain), and bent by the planet's curvature. The index buffer holds only
// the tiles the tile terrain is not drawing, and is rebuilt when that set changes.

/** Pixels across each tile's square in the coast atlas: the real shoreline's distance map shrunk to 100 m a pixel (the full map is 16 m). */
export const COAST_PX = 128;
/** Pixels across each tile's square in the atlas. */
export const FAR_ATLAS_PX = 64;
/** Water posts at or below this height (m) are sea; triangles with all three corners at sea are left out, the sea sheet shows through. */
const WET = 0.05;

/** Cells per tile edge at each far-ring level: 640 m, 1280 m and 2560 m cells. Nearer tiles use finer cells, the horizon uses very few triangles. */
export const FAR_LEVEL_CELLS = [20, 10, 5] as const;
/** A tile is drawn at level 0 inside this distance (m), level 1 inside the second, else level 2 (see `farLevelFor`). */
export const FAR_LEVEL_LIMIT_M = [130000, 210000] as const;

/** Which far-ring level a tile at `dist` metres wants, with a 10% dead band around each limit so a tile does not flicker between levels. */
export function farLevelFor(dist: number, current: number): number {
  let level = 0;
  for (let k = 0; k < FAR_LEVEL_LIMIT_M.length; k++) {
    const lim = FAR_LEVEL_LIMIT_M[k]!;
    const eff = current > k ? lim * 0.9 : current >= 0 && current <= k ? lim * 1.1 : lim;
    if (dist >= eff) level = k + 1;
  }
  return level;
}

export interface FarRingGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** Per level, per tile key: [first index, index count] into `tileIndices`. */
  ranges: Map<number, [number, number]>[];
  tileIndices: Uint32Array;
  /** Per post: (u, v) in the coast atlas (the tile's whole square). */
  coastUvs: Float32Array;
  /** The true ground height of each post (the colour step's snow line wants it; positions are curved at draw time). */
  heights: Float32Array;
}

/** Builds the far ring geometry for every land tile at every level (pure, testable). World axes in, three axes out (x east, y up, z south). */
export function buildFarRingGeometry(grid: WorldGrid, height: (x: number, y: number) => number, coastal: ReadonlySet<number> = new Set()): FarRingGeometry {
  const tiles = [...grid.land.values()];
  const perTileOf = (cells: number) => (cells + 1) * (cells + 1) + 4 * cells; // grid posts plus a skirt post under every edge post
  const total = tiles.length * FAR_LEVEL_CELLS.reduce((a, c) => a + perTileOf(c), 0);
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const heights = new Float32Array(total);
  const coastUvs = new Float32Array(total * 2);
  const idx: number[] = [];
  const ranges: Map<number, [number, number]>[] = FAR_LEVEL_CELLS.map(() => new Map());
  const { imgPx, imgBorder } = grid.index;
  const photo = imgPx + 2 * imgBorder;
  const ground = (x: number, y: number) => Math.max(height(x, y), 0);
  let cursor = 0;
  FAR_LEVEL_CELLS.forEach((CELLS, level) => {
    const n = CELLS + 1;
    const perTile = perTileOf(CELLS);
    const step = grid.tileM / CELLS;
    const skirt = 10 + 0.45 * step;
    tiles.forEach((t) => {
      const base = cursor;
      cursor += perTile;
      const west = grid.west(t.tx);
      const north = grid.north(t.ty);
      const wet = new Uint8Array(perTile);
      const put = (i: number, x: number, y: number, h: number, nx: number, ny: number, nz: number, u: number, v: number) => {
        positions[i * 3] = x;
        positions[i * 3 + 1] = h;
        positions[i * 3 + 2] = -y;
        heights[i] = h;
        coastUvs[i * 2] = (t.tx + (x - west) / grid.tileM) / grid.nx;
        coastUvs[i * 2 + 1] = (t.ty + (north - y) / grid.tileM) / grid.ny; // data row 0 = north (no flip)
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[i * 3] = nx / len;
        normals[i * 3 + 1] = ny / len;
        normals[i * 3 + 2] = nz / len;
        // The tile's photo square in the atlas (rows north first, canvas top = v 1), inset by the photo's border like the tile UVs.
        uvs[i * 2] = (t.tx + u) / grid.nx;
        uvs[i * 2 + 1] = 1 - (t.ty + (1 - v)) / grid.ny;
      };
      for (let r = 0; r < n; r++) {
        const y = north - r * step;
        for (let c = 0; c < n; c++) {
          const x = west + c * step;
          const raw = height(x, y);
          const h = Math.max(raw, 0);
          const i = r * n + c;
          wet[i] = raw <= WET ? 1 : 0;
          const u = (imgBorder + (imgPx * (x - west)) / grid.tileM) / photo;
          const v = 1 - (imgBorder + (imgPx * (north - y)) / grid.tileM) / photo;
          const dx = (ground(x + step, y) - ground(x - step, y)) / (2 * step);
          const dn = (ground(x, y + step) - ground(x, y - step)) / (2 * step);
          put(base + i, x, y, h, -dx, 1, dn, u, v);
        }
      }
      // Skirt posts: the edge posts again, hanging down, so the ring never shows a gap against a neighbour of another level.
      const edge: number[] = [];
      for (let c = 0; c < n; c++) edge.push(c);
      for (let r = 1; r < n; r++) edge.push(r * n + n - 1);
      for (let c = n - 2; c >= 0; c--) edge.push((n - 1) * n + c);
      for (let r = n - 2; r >= 1; r--) edge.push(r * n);
      edge.forEach((from, k) => {
        const to = base + n * n + k;
        const f = base + from;
        positions[to * 3] = positions[f * 3]!;
        // Never hang below sea level by more than a few metres: a deep curtain under a coast showed as a white spike where the sea sheet
        // does not cover it from high up. Over land the curtain still reaches the sea, which is far more than any seam between levels.
        positions[to * 3 + 1] = wet[from] ? positions[f * 3 + 1]! - 1 : Math.max(positions[f * 3 + 1]! - skirt, -3);
        positions[to * 3 + 2] = positions[f * 3 + 2]!;
        heights[to] = heights[f]!;
        coastUvs.copyWithin(to * 2, f * 2, f * 2 + 2);
        normals.copyWithin(to * 3, f * 3, f * 3 + 3);
        uvs.copyWithin(to * 2, f * 2, f * 2 + 2);
        wet[n * n + k] = wet[from]!;
      });
      const first = idx.length;
      // A sea post next to a land post (one cell, any direction) keeps its triangles: the real shoreline (the coast atlas, in the pixel
      // shader) trims them to the true coast, which is how small islands and bays that fall between posts still come out right.
      const nearLand = new Uint8Array(n * n);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          for (let dr = -1; dr <= 1 && !nearLand[r * n + c]; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const rr = r + dr;
              const cc = c + dc;
              const isWet = rr >= 0 && rr < n && cc >= 0 && cc < n ? wet[rr * n + cc] === 1 : height(west + cc * step, north - rr * step) <= WET;
              if (!isWet) {
                nearLand[r * n + c] = 1;
                break;
              }
            }
          }
        }
      }
      // A tile that has a shoreline map keeps every triangle: the map decides in the pixel shader what is land, so a small island that falls between
      // the posts (the Westman Islands) still comes out. Other tiles drop their all-sea triangles as before.
      const keepAll = coastal.has(grid.key(t.tx, t.ty));
      const tri = (a: number, b: number, c: number) => {
        if (!keepAll && wet[a] && wet[b] && wet[c] && !(nearLand[a] || nearLand[b] || nearLand[c])) return;
        idx.push(base + a, base + b, base + c);
      };
      for (let r = 0; r < n - 1; r++) {
        for (let c = 0; c < n - 1; c++) {
          const a = r * n + c;
          const b = a + 1;
          const d = a + n;
          const e = d + 1;
          tri(a, d, b);
          tri(b, d, e);
        }
      }
      // A skirt only closes a seam against a neighbouring land tile. Along an edge whose neighbour is open sea (or off the map) it would hang
      // as a tall curtain below the coast, seen from the side as a white spike.
      const nb = (dx: number, dy: number) => grid.land.has(grid.key(t.tx + dx, t.ty + dy));
      const sideLand = [nb(0, -1), nb(1, 0), nb(0, 1), nb(-1, 0)]; // north, east, south, west
      for (let k = 0; k < edge.length; k++) {
        const k2 = (k + 1) % edge.length;
        const p = edge[k]!;
        const q = edge[k2]!;
        const side = k < n - 1 ? 0 : k < 2 * (n - 1) ? 1 : k < 3 * (n - 1) ? 2 : 3;
        if (!sideLand[side]) continue;
        if (wet[p] && wet[q]) continue;
        tri(p, q, n * n + k);
        tri(q, n * n + k2, n * n + k);
      }
      ranges[level]!.set(grid.key(t.tx, t.ty), [first, idx.length - first]);
    });
  });
  return { positions, normals, uvs, ranges, tileIndices: Uint32Array.from(idx), heights, coastUvs };
}

export class FarRing {
  readonly mesh: Mesh;
  /** What is still needed once the chip has the posts: which triangles belong to which tile. */
  private geo: Pick<FarRingGeometry, 'ranges' | 'tileIndices'>;
  /** Tiles drawn now and the level each is drawn at. */
  private shown = new Map<number, number>();
  private atlasStarted = false;

  /** `snowline` is the terrain's snow line uniform (metres where snow half covers the ground), so the far land is as white as the near. */
  constructor(private grid: WorldGrid, private height: (x: number, y: number) => number, private overview: Map<number, Uint8Array>, snowline?: TslVal, private shore: Map<number, Uint8Array> = new Map(), desert = false) {
    const geo = buildFarRingGeometry(grid, height, new Set(shore.keys()));
    this.geo = { ranges: geo.ranges, tileIndices: geo.tileIndices };
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(geo.positions, 3));
    g.setAttribute('normal', new BufferAttribute(geo.normals, 3));
    g.setAttribute('uv', new BufferAttribute(geo.uvs, 2));
    // The true ground height for the snow line: positionLocal in the colour step already has the planet-curvature drop in it (hundreds of metres
    // far out), which put all far land below the snow line.
    g.setAttribute('aGroundH', new BufferAttribute(geo.heights, 1));
    g.setAttribute('aCoastUv', new BufferAttribute(geo.coastUvs, 2));
    g.setIndex(new BufferAttribute(new Uint32Array(0), 1));
    // The coast atlas: every tile's shoreline distance map shrunk to COAST_PX a side. Inland tiles stay 'land' (byte = the offset + 30 m inland).
    const cw = grid.nx * COAST_PX;
    const ch = grid.ny * COAST_PX;
    const coastData = new Uint8Array(cw * ch).fill(SHORE_OFFSET - 30);
    // A coastal tile reads as sea until its shoreline map is decoded (a few frames), so its sea-covering triangles do not show as a slab of land.
    for (const key of shore.keys()) {
      const tx = key % grid.nx;
      const ty = Math.floor(key / grid.nx);
      for (let r = 0; r < COAST_PX; r++) coastData.fill(255, (ty * COAST_PX + r) * cw + tx * COAST_PX, (ty * COAST_PX + r) * cw + (tx + 1) * COAST_PX);
    }
    this.coast = { data: coastData, tex: new DataTexture(coastData, cw, ch, RedFormat, UnsignedByteType) };
    this.coast.tex.minFilter = LinearFilter;
    this.coast.tex.magFilter = LinearFilter;
    this.coast.tex.wrapS = ClampToEdgeWrapping;
    this.coast.tex.wrapT = ClampToEdgeWrapping;
    this.coast.tex.generateMipmaps = false;
    this.coast.tex.needsUpdate = true;
    const canvas = document.createElement('canvas');
    canvas.width = grid.nx * FAR_ATLAS_PX;
    canvas.height = grid.ny * FAR_ATLAS_PX;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#8c969c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    tex.anisotropy = 4;
    this.atlas = { canvas, ctx, tex };
    const material = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
    // The photos are summer pictures; the tile terrain lays snow over them above the snow line, so the ring does too (a plain version:
    // by height, shed on steep slopes), or the far land would turn green-brown where it meets the white near land.
    const photoCol = desert ? desertTone(texture(tex, uv()).rgb as unknown as TslVal) : texture(tex, uv()).rgb;
    const line = snowline ? float(snowline) : float(715.0);
    // Snow cover: by height around the line, plus a floor on gentle ground when the line is low (March: 68 m), where the near lowland is mostly
    // snow-covered too, so the far flats do not turn dark grey-blue beside it.
    const half = float(175.0);
    const snow = smoothstep(line.sub(half), line.add(half), attribute('aGroundH', 'float'))
      .mul(float(1.0).sub(smoothstep(0.55, 0.8, float(1.0).sub(normalLocal.y))))
      .mul(0.9);
    const gentle = float(1.0).sub(smoothstep(0.2, 0.5, float(1.0).sub(normalLocal.y)));
    const winterFloor = float(1.0).sub(smoothstep(150.0, 700.0, line)).mul(0.95).mul(gentle);
    const cover = max(snow, winterFloor);
    // Snow is lit as on the near land (SNOW_SUN_GAIN and SNOW_SKY_GAIN: more sun, less sky), or a straight line shows where the far land begins. The ring
    // takes no shadows, so the sun's share is put into the colour and taken out of the sky's again through the ambient term.
    material.colorNode = mix(photoCol, vec3(0.815, 0.87, 0.94).mul(SNOW_SUN_GAIN), cover);
    material.aoNode = mix(float(1.0), float(SNOW_SKY_GAIN / SNOW_SUN_GAIN), cover);
    // The real coastline: land only where the shoreline map says land (distance <= 0 m), to the map's 100 m pixel, however coarse the mesh is. The
    // mesh keeps its all-sea triangles out; this trims the coarse cells that straddle the coast. Alpha-tested, so no sorting.
    const shoreM = texture(this.coast.tex, attribute('aCoastUv', 'vec2')).r.mul(255.0).sub(float(SHORE_OFFSET));
    material.opacityNode = float(1.0).sub(smoothstep(float(-60.0), float(60.0), shoreM));
    material.alphaTest = 0.5;
    // Flat lowland and coast sit at about 0 m, exactly where the sea sheet is: at 100+ km the depth buffer cannot tell them apart and the ring
    // showed rows of dark sea-coloured slits along its triangle edges. So the ring rises with distance (nothing at 40 km, 64 m at 200 km, which at
    // that range is far below a pixel); its skirts hang well below, so the lift opens no gap.
    const flatDist = positionLocal.xz.sub(cameraPosition.xz).length();
    const lifted = positionLocal.add(vec3(0.0, max(flatDist.sub(40000.0), 0.0).mul(0.0004), 0.0));
    material.positionNode = applyPlanetCurvatureLocalNode(lifted);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false; // one mesh for the whole country: there is nothing to cull
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
    this.mesh.name = 'farRing';
    dropAfterFirstDraw(this.mesh, ['position', 'normal', 'uv', 'aGroundH', 'aCoastUv']); // 25 MB
  }

  private coast: { data: Uint8Array; tex: DataTexture };
  private coastStarted = false;
  private atlas: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: CanvasTexture };

  /**
   * The shoreline maps mark everything outside the elevation data as land (the north, south and east edges of the world, and a few lakes
   * the model has no data for), where the heights say sea. Those slabs showed as flat white land, with straight square edges, far out
   * to sea. A patch of "shore says land, heights say sea" larger than a small island, or touching the tile edge, is turned back into sea
   * in the shoreline map (in place, before it goes into the atlas). Small ones (islets the elevation model lacks) stay.
   */
  private trimFalseLand(key: number, bytes: Uint8Array): void {
    const G = 64;
    const tx = key % this.grid.nx;
    const ty = Math.floor(key / this.grid.nx);
    const west = this.grid.west(tx);
    const north = this.grid.north(ty);
    const cell = this.grid.tileM / G;
    const bad = new Uint8Array(G * G);
    let any = false;
    for (let r = 0; r < G; r++) {
      const sr = Math.min(SHORE_POSTS - 1, Math.floor(((r + 0.5) * SHORE_POSTS) / G));
      for (let c = 0; c < G; c++) {
        const sc = Math.min(SHORE_POSTS - 1, Math.floor(((c + 0.5) * SHORE_POSTS) / G));
        if (bytes[sr * SHORE_POSTS + sc]! > SHORE_OFFSET) continue; // sea by the shoreline map
        if (this.height(west + (c + 0.5) * cell, north - (r + 0.5) * cell) <= WET) { bad[r * G + c] = 1; any = true; }
      }
    }
    if (!any) return;
    const label = new Int32Array(G * G).fill(-1);
    const stack: number[] = [];
    const drop = new Uint8Array(G * G);
    for (let i0 = 0; i0 < G * G; i0++) {
      if (!bad[i0] || label[i0]! >= 0) continue;
      const members: number[] = [];
      let touchesEdge = false;
      stack.push(i0);
      label[i0] = i0;
      while (stack.length) {
        const i = stack.pop()!;
        members.push(i);
        const r = (i / G) | 0;
        const c = i % G;
        if (r === 0 || c === 0 || r === G - 1 || c === G - 1) touchesEdge = true;
        if (r > 0 && bad[i - G] && label[i - G]! < 0) { label[i - G] = i0; stack.push(i - G); }
        if (r < G - 1 && bad[i + G] && label[i + G]! < 0) { label[i + G] = i0; stack.push(i + G); }
        if (c > 0 && bad[i - 1] && label[i - 1]! < 0) { label[i - 1] = i0; stack.push(i - 1); }
        if (c < G - 1 && bad[i + 1] && label[i + 1]! < 0) { label[i + 1] = i0; stack.push(i + 1); }
      }
      if (members.length >= 30 || (touchesEdge && members.length >= 8)) for (const m of members) drop[m] = 1;
    }
    const px = SHORE_POSTS / G;
    for (let r = 0; r < SHORE_POSTS; r++) {
      const gr = Math.min(G - 1, Math.floor(r / px));
      for (let c = 0; c < SHORE_POSTS; c++) {
        if (drop[gr * G + Math.min(G - 1, Math.floor(c / px))]) bytes[r * SHORE_POSTS + c] = 255;
      }
    }
  }

  /** Decodes every coastal tile's shoreline map (once, when the ring is first needed), a few at a time, into the coast atlas. */
  private async fillCoast(order: Map<number, number>): Promise<void> {
    // Tiles nearest the camera first, so the visible coast is the first to come right.
    const keys = [...this.shore.keys()].sort((a, b) => (order.get(a) ?? 1e12) - (order.get(b) ?? 1e12));
    const { data, tex } = this.coast;
    const cw = this.grid.nx * COAST_PX;
    for (let i = 0; i < keys.length; i += 16) {
      await Promise.all(keys.slice(i, i + 16).map(async (key) => {
        try {
          const field = await decodeShore(this.shore.get(key)!);
          const tx = key % this.grid.nx;
          const ty = Math.floor(key / this.grid.nx);
          const bytes = field.bytes;
          this.trimFalseLand(key, bytes);
          for (let r = 0; r < COAST_PX; r++) {
            const sr = Math.min(SHORE_POSTS - 1, Math.floor(((r + 0.5) * SHORE_POSTS) / COAST_PX));
            const row = (ty * COAST_PX + r) * cw + tx * COAST_PX;
            for (let c = 0; c < COAST_PX; c++) {
              const sc = Math.min(SHORE_POSTS - 1, Math.floor(((c + 0.5) * SHORE_POSTS) / COAST_PX));
              data[row + c] = bytes[sr * SHORE_POSTS + sc]!;
            }
          }
        } catch (e) {
          (globalThis as Record<string, unknown>).__coastErr = String(e);
        }
      }));
      (globalThis as Record<string, unknown>).__coastDone = i + 16;
      // The whole atlas is uploaded again on each update (22 MB), so only every 48 tiles and at the end.
      const last = i + 16 >= keys.length;
      if (last) {
        dropAfterUpload(tex);
        this.coast.data = new Uint8Array(0);
      }
      if ((i + 16) % 48 === 0 || last) tex.needsUpdate = true;
      await new Promise((r) => setTimeout(r, 0)); // a few tiles a turn, so the main thread keeps drawing
    }
  }

  /** Paints every tile's overview photo into the atlas (once, the first time the ring is needed), a few at a time. */
  private async paintAtlas(): Promise<void> {
    const keys = [...this.overview.keys()];
    const { ctx, tex } = this.atlas;
    for (let i = 0; i < keys.length; i += 16) {
      await Promise.all(keys.slice(i, i + 16).map(async (key) => {
        const bytes = this.overview.get(key);
        if (!bytes) return;
        try {
          const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/webp' }), {
            resizeWidth: FAR_ATLAS_PX, resizeHeight: FAR_ATLAS_PX, resizeQuality: 'high',
          });
          const tx = key % this.grid.nx;
          const ty = Math.floor(key / this.grid.nx);
          ctx.drawImage(bmp, tx * FAR_ATLAS_PX, ty * FAR_ATLAS_PX);
          bmp.close();
        } catch {
          // A tile whose photo does not decode keeps the plain fill.
        }
      }));
    }
    tex.needsUpdate = true;
  }

  /** Draw exactly these tiles (key -> distance in m from the camera), each at the level its distance wants; hidden when the map is empty. Cheap when nothing changed. */
  setTiles(dists: Map<number, number>): void {
    this.mesh.visible = dists.size > 0;
    if (dists.size > 0 && !this.atlasStarted) {
      this.atlasStarted = true;
      void this.paintAtlas();
    }
    if (dists.size > 0 && !this.coastStarted) {
      this.coastStarted = true;
      void this.fillCoast(dists);
    }
    const next = new Map<number, number>();
    for (const [k, d] of dists) next.set(k, farLevelFor(d, this.shown.get(k) ?? -1));
    if (next.size === this.shown.size && [...next].every(([k, l]) => this.shown.get(k) === l)) return;
    this.shown = next;
    let count = 0;
    for (const [k, l] of next) count += this.geo.ranges[l]!.get(k)?.[1] ?? 0;
    const out = new Uint32Array(count);
    let o = 0;
    for (const [k, l] of next) {
      const r = this.geo.ranges[l]!.get(k);
      if (!r) continue;
      out.set(this.geo.tileIndices.subarray(r[0], r[0] + r[1]), o);
      o += r[1];
    }
    this.mesh.geometry.setIndex(new BufferAttribute(out, 1));
  }

  get triangles(): number {
    return this.mesh.visible ? (this.mesh.geometry.index?.count ?? 0) / 3 : 0;
  }
}
