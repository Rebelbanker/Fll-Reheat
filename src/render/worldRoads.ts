import {
  BufferAttribute, BufferGeometry, CanvasTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, RepeatWrapping,
  ClampToEdgeWrapping, SRGBColorSpace, Texture,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { cameraPosition, clamp, float, Fn, mix, normalWorldGeometry, positionWorld, texture, uv, vec2, vertexColor } from 'three/tsl';
import type { World } from '../sim';
import type { LoadedWorld } from '../world/loadWorld';
import { buildRoadMesh, decodeRoads, isMajorRoad, ROAD, type RoadLine } from '../world/roads';
import { meshHeightAt } from '../world/tileMesh';
import type { TslVal } from './tsl/noiseNodes';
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

function roadTexture(kind: Kind): CanvasTexture {
  const w = 64;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  // Across: 0-16 verge, 16-48 road, 48-64 verge. Along: one repeat holds one centre dash (the first third) and its gap.
  ctx.fillStyle = kind === 'gravel' ? '#5e5648' : '#4a463e';
  ctx.fillRect(0, 0, w, h);
  const road = kind === 'gravel' ? '#6e6553' : '#34353a';
  ctx.fillStyle = road;
  ctx.fillRect(16, 0, 32, h);
  // Speckle, so it does not look like paint.
  const img = ctx.getImageData(0, 0, w, h);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < img.data.length; i += 4) {
    const k = (rnd() - 0.5) * (kind === 'gravel' ? 34 : 16);
    img.data[i] = Math.min(255, Math.max(0, img.data[i]! + k));
    img.data[i + 1] = Math.min(255, Math.max(0, img.data[i + 1]! + k));
    img.data[i + 2] = Math.min(255, Math.max(0, img.data[i + 2]! + k));
  }
  ctx.putImageData(img, 0, 0);
  if (kind === 'gravel') {
    // Two darker wheel tracks.
    ctx.fillStyle = 'rgba(40,34,26,0.32)';
    ctx.fillRect(21, 0, 5, h);
    ctx.fillRect(38, 0, 5, h);
  } else {
    // Worn lighter band between the wheel paths on a road with no markings.
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(22, 0, 5, h);
    ctx.fillRect(37, 0, 5, h);
  }
  if (kind === 'marked') {
    ctx.fillStyle = '#d9d9d2';
    ctx.fillRect(18, 0, 2, h);
    ctx.fillRect(44, 0, 2, h);
    ctx.fillRect(31, 0, 2, Math.round(h / 3));
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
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
    const make = (kind: Kind): MeshPhysicalNodeMaterial => {
      const map = roadTexture(kind);
      map.anisotropy = anisotropy;
      const paved = kind !== 'gravel';
      const mat = new MeshPhysicalNodeMaterial({
        map,
        transparent: true,
        depthWrite: false,
        roughness: paved ? 0.84 : 0.94,
        metalness: paved ? 0.04 : 0.0,
        envMapIntensity: paved ? 1.15 : 0.35,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      const mapNode = texture(map);
      const rdWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
      const vCol = vertexColor();
      mat.colorNode = mapNode.sample(uv()).rgb.mul(vCol.rgb).mul(mix(1.0, 0.58, rdWet.mul(paved ? 0.85 : 0.45)));
      mat.opacityNode = vCol.a;
      mat.roughnessNode = mix(float(paved ? 0.84 : 0.94), float(paved ? 0.16 : 0.50), rdWet.mul(0.85));
      const vOcRel = positionWorld.sub(cameraPosition);
      const groundSun = wxGroundSunVisNode(vec2(vOcRel.x, vOcRel.z.negate()), positionWorld.y);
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
    this.textures = Object.values(this.materials).map((m) => m.map!);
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
  update(camera: { x: number; z: number }, maxBuild = 1): void {
    const g = this.data.grid;
    const cx = camera.x;
    const cy = -camera.z;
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
        t.group.visible = true;
        const sx = t.group.position.x;
        const sz = t.group.position.z;
        for (const m of t.nearOnly) {
          const sphere = m.geometry.boundingSphere!;
          m.visible = Math.hypot(sx + sphere.center.x - camera.x, sz + sphere.center.z - camera.z) - sphere.radius < ROAD_NEAR_RANGE_M * this.reach;
        }
      }
    }
    ready.sort((a, b) => a.d - b.d);
    for (let i = 0; i < ready.length && i < maxBuild; i++) {
      this.build(ready[i]!.t);
      ready[i]!.t.group.visible = true;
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
