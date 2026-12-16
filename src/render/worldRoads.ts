import {
  BufferAttribute, BufferGeometry, CanvasTexture, ClampToEdgeWrapping, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh,
  RepeatWrapping, RGBAFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector2,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  cameraPosition, clamp, float, Fn, mix, normalWorldGeometry, positionLocal, positionWorld, smoothstep, texture, uv, vec2, vertexColor,
} from 'three/tsl';
import type { World } from '../sim';
import type { LoadedWorld } from '../world/loadWorld';
import { isBatchInViewSector, quantizeHeadingSector } from '../world/frustumCull';
import { buildRoadMesh, decodeRoads, isMajorRoad, ROAD, type RoadLine } from '../world/roads';
import { meshHeightAt } from '../world/tileMesh';
import { applyPlanetCurvatureLocalNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { gnoise2Node, type TslVal } from './tsl/noiseNodes';
import { wetGroundReflection } from './wetReflection';
import { wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import type { WeatherUniforms } from './weatherUniforms';

// Real roads. Every road line from the map (OpenStreetMap via Overture) becomes a ribbon that lies on the ground: an asphalt or
// gravel surface with edge lines and a dashed centre line on the main roads, and a soft verge that fades into the satellite photo,
// so the photo's own faint ghost of the road is covered and the join does not show. Ribbons are built per tile when the aircraft
// comes within range and dropped when it leaves; small roads (service roads, tracks) only appear close up.

/** Roads are drawn within this distance of the aircraft (the range of the sharpest terrain level, which they are built to sit on). */
export const ROAD_RANGE_M = 6000;
/** Service roads and tracks only within this distance. */
export const ROAD_NEAR_RANGE_M = 2000;
/** Streets are grouped into square blocks this wide, and a block is drawn only when it is within ROAD_NEAR_RANGE_M. */
const NEAR_BLOCK_M = 1600;

type Kind = 'marked' | 'plain' | 'gravel';

interface RoadTextures {
  map: Texture;
  normalMap: DataTexture;
  roughnessMap: DataTexture;
}

function makeRoadTextures(kind: Kind, anisotropy: number): RoadTextures {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const height = new Float32Array(size * size);
  const roughBytes = new Uint8Array(size * size * 4);

  let seed = kind === 'marked' ? 12345 : kind === 'plain' ? 54321 : 98765;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  const smooth01 = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const seamWave = Math.sin(v * Math.PI * 2);
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const o = idx * 4;
      const grain = (rnd() - 0.5) * 2 + (Math.sin(x * 0.43 + y * 0.37) + Math.cos(x * 0.21 - y * 0.59)) * 0.35;
      const coarse = Math.sin(x * 0.08 + y * 0.05) * Math.cos(x * 0.04 - y * 0.09);

      let r = 46;
      let g = 45;
      let b = 42;
      let hVal = 0.5 + grain * 0.06;
      let rough = 225;

      const onRoad = x >= 128 && x < 384;
      // Tire track Gaussian profiles in left & right lanes
      const trackL = Math.exp(-Math.pow((x - 192) / 22, 2));
      const trackR = Math.exp(-Math.pow((x - 320) / 22, 2));
      const tracks = Math.max(trackL, trackR);

      if (kind === 'gravel') {
        if (onRoad) {
          const rutFactor = tracks;
          const crown = Math.exp(-Math.pow((x - 256) / 26, 2));
          const speckle = (rnd() - 0.5) * 28 + coarse * 8;
          const base = 76 + crown * 12 - rutFactor * 16 + speckle;
          r = base * 1.05;
          g = base * 0.96;
          b = base * 0.84;
          hVal = 0.55 - rutFactor * 0.24 + grain * 0.14 + crown * 0.10;
          rough = 242 - rutFactor * 20;
        } else {
          // Dusty basalt-earth verge transitioning outward
          const distEdge = x < 128 ? 128 - x : x - 384;
          const edgeBlend = smooth01(0, 64, distEdge);
          const speckle = (rnd() - 0.5) * 20;
          r = 62 - edgeBlend * 10 + speckle;
          g = 60 - edgeBlend * 8 + speckle;
          b = 49 - edgeBlend * 8 + speckle;
          hVal = 0.48 - edgeBlend * 0.08 + grain * 0.10;
          rough = 246;
        }
      } else if (kind === 'plain') {
        if (onRoad) {
          const speckle = (rnd() - 0.5) * 12 + coarse * 4;
          const base = 42 + tracks * 8 + speckle;
          r = base * 0.98;
          g = base * 1.00;
          b = base * 1.04;
          hVal = 0.46 - tracks * 0.05 + grain * 0.05;
          rough = Math.round(218 - tracks * 32);
        } else if ((x >= 88 && x < 128) || (x >= 384 && x < 424)) {
          // Urban concrete curb (120..128 & 384..392) + concrete sidewalk (88..120 & 392..424)
          const isCurb = (x >= 119 && x < 128) || (x >= 384 && x < 393);
          const slabJoint = y % 64 < 2 ? -14 : 0;
          const speckle = (rnd() - 0.5) * 10;
          const base = (isCurb ? 114 : 92) + slabJoint + speckle;
          r = base * 1.01;
          g = base * 1.00;
          b = base * 0.97;
          hVal = isCurb ? 0.85 : 0.78 + (y % 64 < 2 ? -0.15 : 0) + grain * 0.03;
          rough = 228;
        } else {
          const speckle = (rnd() - 0.5) * 14;
          r = 52 + speckle;
          g = 56 + speckle;
          b = 44 + speckle;
          hVal = 0.50 + grain * 0.07;
          rough = 242;
        }
      } else {
        // Marked Route 1 / arterial Icelandic basalt-aggregate asphalt
        if (onRoad) {
          const speckle = (rnd() - 0.5) * 14 + coarse * 5;
          // Subtle longitudinal dark bitumen tar crack seams
          const crackPos = 224 + seamWave * 4;
          const onCrack = Math.abs(x - crackPos) < 1.3 ? 1 : 0;
          const base = (38 + tracks * 9 + speckle) * (onCrack ? 0.68 : 1);
          r = base * 0.97;
          g = base * 0.99;
          b = base * 1.04;
          hVal = 0.48 - tracks * 0.04 + grain * 0.06 - onCrack * 0.08;
          rough = Math.round(218 - tracks * 38);

          // Narrow crisp weathered white edge lines (5 px) & dashed centerline (5 px, ~38% duty)
          const edgeLine = (x >= 137 && x <= 141) || (x >= 371 && x <= 375);
          const centerDash = x >= 254 && x <= 258 && v >= 0.06 && v <= 0.42;
          if (edgeLine || centerDash) {
            const paintWear = 0.80 + 0.20 * Math.max(-1, Math.min(1, coarse + (rnd() - 0.5) * 0.4));
            r = r + (214 - r) * paintWear;
            g = g + (212 - g) * paintWear;
            b = b + (205 - b) * paintWear;
            rough = Math.round(205);
          }
        } else {
          // Crushed-basalt gravel shoulder fading into dark volcanic verge
          const distEdge = x < 128 ? 128 - x : x - 384;
          const sh = 1 - smooth01(10, 56, distEdge);
          const speckle = (rnd() - 0.5) * 22;
          r = 52 + sh * 18 + speckle;
          g = 51 + sh * 14 + speckle;
          b = 43 + sh * 12 + speckle;
          hVal = 0.45 + sh * 0.05 + grain * 0.11;
          rough = 244;
        }
      }

      d[o] = Math.min(255, Math.max(0, Math.round(r)));
      d[o + 1] = Math.min(255, Math.max(0, Math.round(g)));
      d[o + 2] = Math.min(255, Math.max(0, Math.round(b)));
      d[o + 3] = 255;
      height[idx] = hVal;
      roughBytes[o] = rough;
      roughBytes[o + 1] = rough;
      roughBytes[o + 2] = rough;
      roughBytes[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Tangent-space normal map derived from road aggregate & curbs/ruts heightfield
  const nrmBytes = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);
      const dhdx = (height[y * size + xp]! - height[y * size + xm]!) * 2.2;
      const dhdy = (height[yp * size + x]! - height[ym * size + x]!) * 2.2;
      const len = Math.hypot(dhdx, dhdy, 1);
      const o = (y * size + x) * 4;
      nrmBytes[o] = Math.round((-dhdx / len * 0.5 + 0.5) * 255);
      nrmBytes[o + 1] = Math.round((-dhdy / len * 0.5 + 0.5) * 255);
      nrmBytes[o + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      nrmBytes[o + 3] = 255;
    }
  }

  const configure = <T extends Texture>(t: T, isColor: boolean): T => {
    if (isColor) t.colorSpace = SRGBColorSpace;
    t.wrapS = ClampToEdgeWrapping;
    t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };

  const map = configure(new CanvasTexture(canvas), true);
  const normalMap = configure(new DataTexture(nrmBytes, size, size, RGBAFormat, UnsignedByteType), false);
  const roughnessMap = configure(new DataTexture(roughBytes, size, size, RGBAFormat, UnsignedByteType), false);
  return { map, normalMap, roughnessMap };
}

function lineLength(l: RoadLine): number {
  let len = 0;
  for (let i = 2; i < l.xy.length; i += 2) len += Math.hypot(l.xy[i]! - l.xy[i - 2]!, l.xy[i + 1]! - l.xy[i - 1]!);
  return len;
}

interface RoadTile {
  key: number;
  tx: number;
  ty: number;
  state: 'decoding' | 'ready' | 'built';
  lines: RoadLine[] | null;
  group: Group;
  /** Meshes for roads of every size, and for service roads and tracks (drawn only close). */
  everywhere: Mesh[];
  nearOnly: Mesh[];
}

export interface RoadStats {
  tiles: number;
  meshes: number;
  triangles: number;
}

export class WorldRoads {
  readonly group = new Group();
  private materials: Record<Kind, MeshPhysicalNodeMaterial>;
  private textures: Texture[];
  private tiles = new Map<number, RoadTile>();
  private decoding = 0;

  constructor(private data: LoadedWorld, private sim: World, anisotropy = 8, private reach = 1, _weatherUniforms?: WeatherUniforms) {
    void _weatherUniforms;
    const allTextures: Texture[] = [];
    const make = (kind: Kind): MeshPhysicalNodeMaterial => {
      const texSet = makeRoadTextures(kind, Math.min(anisotropy, 8));
      allTextures.push(texSet.map, texSet.normalMap, texSet.roughnessMap);
      const paved = kind !== 'gravel';
      const mat = new MeshPhysicalNodeMaterial({
        map: texSet.map,
        normalMap: texSet.normalMap,
        normalScale: new Vector2(0.55, 0.55),
        transparent: true,
        depthWrite: false,
        roughness: paved ? 0.84 : 0.94,
        metalness: paved ? 0.03 : 0.0,
        envMapIntensity: paved ? 1.05 : 0.35,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      const mapNode = texture(texSet.map);
      const roughTex = texture(texSet.roughnessMap).sample(uv()).r;
      const rdWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
      const vCol = vertexColor();
      const roadMacro = gnoise2Node(positionWorld.xz.div(22.0)).mul(0.65).add(gnoise2Node(positionWorld.xz.div(85.0)).mul(0.35));
      mat.colorNode = mapNode.sample(uv()).rgb
        .mul(vCol.rgb)
        .mul(mix(0.86, 1.14, roadMacro))
        .mul(mix(1.0, 0.56, rdWet.mul(paved ? 0.85 : 0.45)));
      if (kind === 'plain') {
        mat.opacityNode = vCol.a;
      } else {
        // Organic noise-feathered rural road shoulder dissolve (keeps carriageway opaque while breaking straight tape edges)
        const vergeNoise = gnoise2Node(positionWorld.xz.div(1.9));
        const inVerge = float(1.0).sub(smoothstep(0.85, 0.99, vCol.a));
        mat.opacityNode = smoothstep(float(0.05), float(0.95), vCol.a.add(vergeNoise.sub(0.5).mul(0.45).mul(inVerge)));
      }
      mat.roughnessNode = mix(roughTex, float(paved ? 0.16 : 0.50), rdWet.mul(0.85));
      const vOcRel = positionWorld.sub(cameraPosition);
      const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
      const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), trueY);
      mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
      mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, groundSun))) as never;
      // Build G3: wet paved roads mirror last frame's picture (as a sheen: it is the Fresnel term that makes it strong at low angles).
      if (paved) {
        const rdRefl = wetGroundReflection(vOcRel, normalWorldGeometry, rdWet.mul(0.5)).toVar();
        mat.emissiveNode = rdRefl.xyz;
        mat.specularIntensityNode = float(1.0).sub(rdRefl.w.mul(0.6));
      }
      return mat;
    };
    this.materials = { marked: make('marked'), plain: make('plain'), gravel: make('gravel') };
    this.textures = allTextures;
    this.group.renderOrder = 2;
  }

  get hasRoads(): boolean {
    return this.data.roads.size > 0;
  }

  private release(t: RoadTile): void {
    for (const m of [...t.everywhere, ...t.nearOnly]) m.geometry.dispose();
    this.group.remove(t.group);
    this.tiles.delete(t.key);
  }

  private build(t: RoadTile): void {
    const g = this.data.grid;
    const lines = t.lines!;
    t.lines = null;
    const cx = g.centreX(t.tx);
    const cy = g.centreY(t.ty);
    // Heights of the drawn mesh (flat triangles between posts), not the smooth ground, so ribbons lie on what is seen.
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);
    const ground = (x: number, y: number) => meshHeightAt(g, smooth, cx + x, cy + y);
    const buckets = new Map<string, RoadLine[]>();
    for (const l of lines) {
      if (l.cls >= ROAD.service && lineLength(l) < 25) continue; // driveways and stubs: too small to see
      const kind: Kind = !l.paved ? 'gravel' : l.cls <= ROAD.tertiary ? 'marked' : 'plain';
      // Main roads are drawn out to the full range. Streets and tracks only close in, and in blocks of NEAR_BLOCK_M so that a town on the
      // far side of a tile is not drawn just because the other side of the tile is near.
      const near = !isMajorRoad(l.cls);
      const key = near ? `${kind}:near:${Math.floor(l.xy[0]! / NEAR_BLOCK_M)}:${Math.floor(l.xy[1]! / NEAR_BLOCK_M)}` : `${kind}:all`;
      let list = buckets.get(key);
      if (!list) buckets.set(key, (list = []));
      list.push(l);
    }
    for (const [key, list] of buckets) {
      const [kind, scope] = key.split(':') as [Kind, string];
      const data = buildRoadMesh(list, g.tileM, ground);
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(data.positions, 3));
      geo.setAttribute('uv', new BufferAttribute(data.uvs, 2));
      const colour = new Float32Array(data.alpha.length * 4);
      for (let i = 0; i < data.alpha.length; i++) {
        colour[i * 4] = 1;
        colour[i * 4 + 1] = 1;
        colour[i * 4 + 2] = 1;
        colour[i * 4 + 3] = data.alpha[i]!;
      }
      geo.setAttribute('color', new BufferAttribute(colour, 4));
      geo.setIndex(new BufferAttribute(data.indices, 1));
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const mesh = new Mesh(geo, this.materials[kind]);
      mesh.receiveShadow = true;
      mesh.renderOrder = 2;
      t.group.add(mesh);
      (scope === 'near' ? t.nearOnly : t.everywhere).push(mesh);
    }
    t.state = 'built';
  }

  /** Call every frame with the camera position (three axes). `maxBuild` caps how many tiles are turned into meshes per call. */
  update(camera: { x: number; z: number }, maxBuild = 1, camFwd?: { x: number; z: number }): void {
    const g = this.data.grid;
    const cx = camera.x;
    const cy = -camera.z;
    const sector = camFwd ? quantizeHeadingSector(camFwd.x, -camFwd.z) : null;
    const tileRadiusM = g.tileM * 0.72;
    const ready: Array<{ t: RoadTile; d: number }> = [];
    for (const [key] of this.data.roads) {
      const tx = key % g.nx;
      const ty = Math.floor(key / g.nx);
      const d = g.distanceToTile(tx, ty, cx, cy);
      let t = this.tiles.get(key);
      if (d >= ROAD_RANGE_M * this.reach) {
        if (t && d > ROAD_RANGE_M * this.reach * 1.4) this.release(t);
        else if (t) t.group.visible = false;
        continue;
      }
      if (!t) {
        if (this.decoding >= 2) continue;
        const group = new Group();
        group.position.set(g.centreX(tx), 0, -g.centreY(ty));
        group.visible = false;
        this.group.add(group);
        t = { key, tx, ty, state: 'decoding', lines: null, group, everywhere: [], nearOnly: [] };
        this.tiles.set(key, t);
        this.decoding++;
        const tile = t;
        void decodeRoads(this.data.roads.get(key)!).then(
          (lines) => {
            this.decoding--;
            if (this.tiles.get(key) === tile) {
              tile.lines = lines;
              tile.state = 'ready';
            }
          },
          () => {
            this.decoding--;
          },
        );
      }
      if (t.state === 'ready' && this.data.heights.has(tx, ty)) ready.push({ t, d });
      if (t.state === 'built') {
        const tileVis = sector
          ? isBatchInViewSector(g.centreX(tx) - cx, g.centreY(ty) - cy, tileRadiusM, sector.fwdE, sector.fwdN, 1600)
          : true;
        t.group.visible = tileVis;
        if (tileVis) {
          const sx = t.group.position.x;
          const sz = t.group.position.z;
          for (const m of t.nearOnly) {
            const sphere = m.geometry.boundingSphere!;
            m.visible = Math.hypot(sx + sphere.center.x - camera.x, sz + sphere.center.z - camera.z) - sphere.radius < ROAD_NEAR_RANGE_M * this.reach;
          }
        }
      }
    }
    ready.sort((a, b) => a.d - b.d);
    for (let i = 0; i < ready.length && i < maxBuild; i++) {
      const tile = ready[i]!.t;
      this.build(tile);
      tile.group.visible = sector
        ? isBatchInViewSector(g.centreX(tile.tx) - cx, g.centreY(tile.ty) - cy, tileRadiusM, sector.fwdE, sector.fwdN, 1600)
        : true;
    }
  }

  /** Is there a tile in range that has no entry yet (it was held back by the decode limit)? */
  private pendingTiles(x: number, y: number): boolean {
    const g = this.data.grid;
    for (const key of this.data.roads.keys()) {
      if (this.tiles.has(key)) continue;
      if (g.distanceToTile(key % g.nx, Math.floor(key / g.nx), x, y) < ROAD_RANGE_M * this.reach) return true;
    }
    return false;
  }

  /** Builds everything in range of a point at once. Used before the first frame. */
  async prime(x: number, y: number): Promise<void> {
    const camera = { x, z: -y };
    for (let pass = 0; pass < 600; pass++) {
      this.update(camera, 1000);
      let waiting = 0;
      for (const t of this.tiles.values()) if (t.state !== 'built') waiting++;
      if (waiting === 0 && this.decoding === 0 && !this.pendingTiles(x, y)) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  stats(): RoadStats {
    let meshes = 0;
    let triangles = 0;
    for (const t of this.tiles.values()) {
      for (const m of [...t.everywhere, ...t.nearOnly]) {
        if (!t.group.visible || !m.visible) continue;
        meshes++;
        triangles += (m.geometry.index?.count ?? 0) / 3;
      }
    }
    return { tiles: this.tiles.size, meshes, triangles };
  }
}
