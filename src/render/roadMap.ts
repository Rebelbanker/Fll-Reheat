// Roads as part of the ground (`?roadmap=0` goes back to ribbons laid on top).
//
// Around the aircraft the road lines are drawn from straight above into a small map. It does not hold a picture of the roads: each texel says how far it is
// from the middle of the nearest road, which way that road runs, how far along it is, and what kind of road it is. The ground shader works out the exact
// edges and lane lines from that, so they stay sharp however coarse the map is, and mixes the road into the ground it is already shading. The road therefore
// has the ground's own shape, snow, wetness, shadows and haze, on every mesh detail level, and cannot float above it or sink into it.
//
// Ground vehicles do not use this map: they follow the road lines themselves (src/campaign/routes.ts, sim/combat/groundWar.ts).
import { BufferAttribute, BufferGeometry, Color, DepthTexture, DoubleSide, HalfFloatType, Mesh, NearestFilter, OrthographicCamera, RGBAFormat, Scene, UnsignedShortType, Vector2 } from 'three';
import { NodeMaterial, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import {
  If, abs, attribute, clamp, cos, dot, float, floor, length, max, min, mix, mod, normalize, sin, smoothstep, step, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { LoadedWorld } from '../world/loadWorld';
import { ROAD_INSIDE_SLOPE, ROAD_KIND_STEP_M, RoadIndex, buildRoadStrips, chainLines } from '../world/roadLines';
import { decodeRoads, ROAD, type RoadLine } from '../world/roads';
import { gnoise2Node, texSampleGrad, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

/** Texels along each side of one level of the map, and metres per texel of its three levels. Every set reaches 9.2 km around the aircraft. */
const FULL_MAP = { size: 1536, texelM: [1, 3, 12], snapM: 24 } as const;
/** Low's map: 30 MB on the graphics chip instead of 68. The shader works out the edges itself, so they stay as sharp. */
const SMALL_MAP = { size: 1024, texelM: [1, 4, 18], snapM: 36 } as const;
const LEVELS = 3;
let map: { size: number; texelM: readonly number[]; snapM: number } = FULL_MAP;
/** Choose the small map (Low). Call before the ground's materials and the RoadMap are made; afterwards the size stays. */
export function useSmallRoadMap(small: boolean): void {
  if (!target) map = small ? SMALL_MAP : FULL_MAP;
}
/** The map is drawn again once the aircraft is this far from its middle. */
const RECENTRE_M = 120;
const REACH_M = 9216;

const makeTarget = (): RenderTarget => {
  const SIZE = map.size;
  const rt = new RenderTarget(SIZE * LEVELS, SIZE, { type: HalfFloatType, format: RGBAFormat, depthBuffer: true, generateMipmaps: false });
  // Nearest: read texel by texel, so it takes no sampler slot in the ground shader.
  rt.texture.minFilter = NearestFilter;
  rt.texture.magFilter = NearestFilter;
  // 16 bits are plenty for the roads' ranks: the camera below looks at 40 m of height, so a step is under a millimetre.
  rt.depthTexture = new DepthTexture(SIZE * LEVELS, SIZE, UnsignedShortType);
  return rt;
};

let target: RenderTarget | null = null;
let mapTexture: ReturnType<typeof texture> | null = null;
/** Camera minus the middle of the map: metres east and south. */
const uOffset = uniform(new Vector2(0, 0));
const uOn = uniform(0);

interface Tile {
  key: number;
  state: 'decoding' | 'built' | 'failed';
  mesh: Mesh | null;
  index: RoadIndex | null;
  /** The road lines, in metres from the tile's west and south edge. */
  lines: RoadLine[] | null;
}

export interface RoadMapStats {
  tiles: number;
  triangles: number;
  draws: number;
}

export class RoadMap {
  private scene = new Scene();
  private cam = new OrthographicCamera(-1, 1, 1, -1, 90, 130);
  private material = new NodeMaterial();
  private tiles = new Map<number, Tile>();
  private decoding = 0;
  private dirty = true;
  private have = false;
  private e = 0;
  private n = 0;
  private draws = 0;

  /** `cut` takes out the stretches that a bridge model carries (tile metres, and the tile's west and south edges); without it they are painted on the riverbed. */
  constructor(private renderer: WebGPURenderer, private data: LoadedWorld, private cut: (l: RoadLine, west: number, south: number) => RoadLine[] = (l) => [l]) {
    target ??= makeTarget();
    this.material.side = DoubleSide;
    this.material.toneMapped = false;
    this.material.fog = false;
    // The distance along is kept to one 12 m lane-line cycle: half floats lose the centimetres of anything much longer.
    const road = attribute('road', 'vec4') as unknown as TslVal;
    this.material.fragmentNode = vec4(road.x, road.y, mod(road.z, 12.0), road.w);
    this.scene.matrixAutoUpdate = false;
    // Straight down with north at the top of the picture.
    this.cam.up.set(0, 0, -1);
  }

  set enabled(on: boolean) {
    uOn.value = on && this.have ? 1 : 0;
  }

  private mesh(lines: RoadLine[], tx: number, ty: number): Mesh | null {
    if (lines.length === 0) return null;
    const g = this.data.grid;
    const d = buildRoadStrips(lines, g.tileM);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(d.positions, 3));
    geo.setAttribute('road', new BufferAttribute(d.road, 4));
    geo.setIndex(new BufferAttribute(d.indices, 1));
    const m = new Mesh(geo, this.material);
    m.position.set(g.centreX(tx), 0, -g.centreY(ty));
    m.frustumCulled = false;
    m.updateMatrixWorld(true);
    m.matrixAutoUpdate = false;
    this.scene.add(m);
    return m;
  }

  private drop(t: Tile): void {
    if (t.mesh) {
      this.scene.remove(t.mesh);
      t.mesh.geometry.dispose();
    }
    this.tiles.delete(t.key);
  }

  /** Call every frame before the ground is drawn, with the camera's position (metres east and north). */
  update(east: number, north: number): void {
    const g = this.data.grid;
    for (const [key, packed] of this.data.roads) {
      const tx = key % g.nx;
      const ty = Math.floor(key / g.nx);
      const d = g.distanceToTile(tx, ty, east, north);
      const t = this.tiles.get(key);
      if (t) {
        if (d > REACH_M * 1.8) this.drop(t);
        continue;
      }
      if (d > REACH_M * 1.3 || this.decoding >= 2) continue;
      const tile: Tile = { key, state: 'decoding', mesh: null, index: null, lines: null };
      this.tiles.set(key, tile);
      this.decoding++;
      void decodeRoads(packed).then((all) => {
        this.decoding--;
        if (this.tiles.get(key) !== tile) return;
        const lines = chainLines(all.filter((l) => l.cls < ROAD.service || lineLongerThan(l, 25)));
        tile.mesh = this.mesh(lines.flatMap((l) => this.cut(l, g.west(tx), g.north(ty) - g.tileM)), tx, ty);
        tile.lines = lines;
        tile.index = new RoadIndex(lines);
        tile.state = 'built';
        this.dirty = true;
      }, () => {
        this.decoding--;
        tile.state = 'failed';
      });
    }
    if (this.dirty || !this.have || Math.max(Math.abs(east - this.e), Math.abs(north - this.n)) > RECENTRE_M) this.redraw(east, north);
    uOffset.value.set(east - this.e, this.n - north);
  }

  /** Is this spot (metres east and north) on a road, or right beside one? */
  onRoad(x: number, y: number): boolean {
    const g = this.data.grid;
    const tx = g.tileX(x);
    const ty = g.tileY(y);
    return this.tiles.get(g.key(tx, ty))?.index?.has(x - g.west(tx), y - (g.north(ty) - g.tileM)) ?? false;
  }

  /** The road lines around the aircraft, for what stands beside the roads. */
  *roadTiles(): Generator<{ key: number; west: number; south: number; lines: readonly RoadLine[] | null }> {
    const g = this.data.grid;
    for (const t of this.tiles.values()) yield { key: t.key, west: g.west(t.key % g.nx), south: g.north(Math.floor(t.key / g.nx)) - g.tileM, lines: t.lines };
  }

  private redraw(east: number, north: number): void {
    const rt = target!;
    // Snap to whole texels (snapM is a multiple of all three levels' texels), so nothing crawls as the aircraft moves.
    const { size: SIZE, texelM, snapM } = map;
    this.e = Math.round(east / snapM) * snapM;
    this.n = Math.round(north / snapM) * snapM;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    const prevColor = r.getClearColor(new Color() as never) as unknown as Color;
    const prevAlpha = r.getClearAlpha();
    try {
      r.setClearColor(0x000000, 0);
      this.cam.position.set(this.e, 100, -this.n);
      this.cam.lookAt(this.e, 0, -this.n);
      // The whole picture is wiped at once: since three.js r188 a wipe keeps to the target's own rectangle (scissorTest) in the WebGL fallback.
      rt.scissorTest = false;
      r.setRenderTarget(rt);
      r.clear();
      r.autoClear = false;
      for (let i = 0; i < LEVELS; i++) {
        const half = (SIZE / 2) * texelM[i]!;
        this.cam.left = -half;
        this.cam.right = half;
        this.cam.top = half;
        this.cam.bottom = -half;
        this.cam.updateProjectionMatrix();
        this.cam.updateMatrixWorld(true);
        rt.viewport.set(i * SIZE, 0, SIZE, SIZE);
        rt.scissor.set(i * SIZE, 0, SIZE, SIZE);
        rt.scissorTest = true;
        r.render(this.scene, this.cam);
      }
    } finally {
      r.autoClear = prevAuto;
      r.setClearColor(prevColor, prevAlpha);
      r.setRenderTarget(prevTarget);
    }
    this.have = true;
    this.dirty = false;
    this.draws++;
    uOn.value = 1;
  }

  /** Loads and draws everything around a point. Used before the first frame. */
  async prime(east: number, north: number): Promise<void> {
    for (let pass = 0; pass < 1000; pass++) {
      this.update(east, north);
      const g = this.data.grid;
      let waiting = this.decoding;
      for (const key of this.data.roads.keys()) {
        if (!this.tiles.has(key) && g.distanceToTile(key % g.nx, Math.floor(key / g.nx), east, north) <= REACH_M * 1.3) waiting++;
      }
      if (waiting === 0) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    this.update(east, north);
  }

  stats(): RoadMapStats {
    let triangles = 0;
    for (const t of this.tiles.values()) triangles += (t.mesh?.geometry.index?.count ?? 0) / 3;
    return { tiles: this.tiles.size, triangles, draws: this.draws };
  }
}

function lineLongerThan(l: RoadLine, m: number): boolean {
  let len = 0;
  for (let i = 2; i < l.xy.length; i += 2) len += Math.hypot(l.xy[i]! - l.xy[i - 2]!, l.xy[i + 1]! - l.xy[i - 1]!);
  return len >= m;
}

/** The parts of the shaded ground a road changes. */
export interface GroundSurface {
  albedo: TslVal;
  normalW: TslVal;
  roughness: TslVal;
  specWeight: TslVal;
  snowMask: TslVal;
  wetMirror: TslVal;
  /** Sun left by the small shadows the ground's own bumps cast. */
  reliefSun: TslVal;
}

/** Share of a pixel `px` metres wide that lies within `half` metres of the middle of a strip, `u` metres from it. */
const band = (u: TslVal, half: TslVal, px: TslVal): TslVal =>
  clamp(half.sub(u).div(px).add(0.5), 0.0, 1.0).add(clamp(half.add(u).div(px).add(0.5), 0.0, 1.0)).sub(1.0).max(0.0);

/**
 * Mixes the roads into the ground. `rel` is the point's (east, south) from the camera, `en` its place on the ground for the noise, `dx`/`dy` the ground
 * distance one pixel covers, `nBroad` the slope of the land without its small bumps, `noise` the ground's noise picture.
 */
export function applyRoads(s: GroundSurface, rel: TslVal, en: TslVal, dx: TslVal, dy: TslVal, nBroad: TslVal, noise: ReturnType<typeof texture>): GroundSurface {
  target ??= makeTarget();
  mapTexture ??= texture(target.texture);
  const tex = mapTexture;
  const SIZE = map.size;
  const [texel0, texel1, texel2] = map.texelM as [number, number, number];
  const albedo = s.albedo.toVar();
  const normalW = s.normalW.toVar();
  const roughness = s.roughness.toVar();
  const specWeight = s.specWeight.toVar();
  const snowMask = s.snowMask.toVar();
  const wetMirror = s.wetMirror.toVar();
  const reliefSun = s.reliefSun.toVar();
  const at = rel.add(uOffset as unknown as TslVal).toVar();
  const far = max(abs(at.x), abs(at.y)).toVar();
  If((uOn as unknown as TslVal).greaterThan(0.5).and(far.lessThan(REACH_M - 2 * texel2)), () => {
    const half = SIZE / 2;
    const level = step(half * texel0 - 6, far).add(step(half * texel1 - 12, far)).toVar();
    const texel = mix(mix(float(texel0), float(texel1), min(level, 1.0)), float(texel2), max(level.sub(1.0), 0.0)).toVar();
    const pos = at.div(texel).add(half - 0.5).toVar();
    const base = floor(pos).toVar();
    // Each of the four texels around the point knows one road exactly. Take the road on top here, or else the one whose edge is nearest (as in buildRoadStrips).
    const edge = float(1000.0).toVar();
    const rank = float(1000.0).toVar();
    const best = vec4(0.0).toVar(); // distance to the left of the middle, direction, distance along, 8 x kind + half width
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const cell = base.add(vec2(i, j)).toVar();
      const t = texSampleLod(tex, cell.add(0.5).add(vec2(level.mul(SIZE), 0.0)).div(vec2(SIZE * LEVELS, SIZE)), 0).toVar();
      If(t.w.greaterThan(0.5), () => {
        const d = pos.sub(cell).mul(texel).toVar(); // east, south
        const c = cos(t.y).toVar();
        const sn = sin(t.y).toVar();
        const u = t.x.sub(d.x.mul(sn)).sub(d.y.mul(c)).toVar();
        const k = floor(t.w.div(8.0)).toVar();
        const e = abs(u).sub(t.w.sub(k.mul(8.0))).toVar();
        const r = max(e, 0.0).add(abs(u).mul(ROAD_INSIDE_SLOPE)).add(k.mul(ROAD_KIND_STEP_M)).toVar();
        If(r.lessThan(rank), () => {
          rank.assign(r);
          edge.assign(e);
          best.assign(vec4(u, t.y, t.z.add(d.x.mul(c)).sub(d.y.mul(sn)), t.w));
        });
      });
    }
    // Beyond about 2 km the land beside a road is narrower than a few pixels, and the coarsest map level no longer knows it exactly.
    const wide = float(1.0).sub(smoothstep(1100.0, 2100.0, far)).toVar();
    If(edge.lessThan(mix(float(3.0), float(12.0), wide)), () => {
      const kind = floor(best.w.div(8.0)).toVar();
      const halfW = best.w.sub(kind.mul(8.0)).toVar();
      const isMain = float(1.0).sub(step(0.5, kind)).toVar();
      const isStreet = step(0.5, kind).mul(float(1.0).sub(step(1.5, kind))).toVar();
      const isTrack = step(2.5, kind).toVar();
      const paved = isMain.add(isStreet).toVar();
      const isGravel = float(1.0).sub(paved).sub(isTrack).toVar();
      const left = vec2(sin(best.y).negate(), cos(best.y).negate()).toVar(); // east, south
      const u = best.x.toVar();
      const au = abs(u).toVar();
      const px = max(length(vec2(dot(left, dx), dot(left, dy))), 0.02).toVar();
      const fade = float(1.0).sub(smoothstep(REACH_M * 0.7, REACH_M - 40, far)).toVar();

      // Unevenness from stretches of road down to ragged edges.
      const slow = gnoise2Node(en.div(83.0)).toVar();
      // The ground's own noise picture, read four times, each turned another way: one read alone shows its grid as squares and ladders on a road. Its mip
      // levels average out what is finer than a pixel, or a distant road would break into beads.
      const noiseAt = (deg: number, along: number, across: number): TslVal => {
        const c = Math.cos((deg * Math.PI) / 180);
        const n = Math.sin((deg * Math.PI) / 180);
        const turn = (v: TslVal): TslVal => vec2(v.x.mul(c / along).add(v.y.mul(n / along)), v.y.mul(c / across).sub(v.x.mul(n / across)));
        return texSampleGrad(noise, turn(en), turn(dx), turn(dy));
      };
      const near1 = noiseAt(37, 29, 29).toVar();
      const near2 = noiseAt(-19, 41, 41).toVar();
      const broad = noiseAt(71, 127, 127).toVar();
      const even = float(1.0).sub(smoothstep(0.8, 3.0, max(length(dx), length(dy))).mul(0.8)).toVar();
      const mix2 = (a: TslVal, b: TslVal, gain: number): TslVal => clamp(a.add(b).sub(1.0).mul(gain).add(0.5), 0.0, 1.0);
      // `drift` lies in streaks along one direction, as wind lays snow, so its tongues reach across a road instead of following it.
      const drift = mix(float(0.5), mix2(noiseAt(52, 290, 83).r, broad.g, 0.75), even).toVar();
      const churn = mix2(broad.r, near2.r, 0.75).toVar();
      const mid = mix2(near2.g, near1.r, 0.75).toVar();
      const fine = near1.g.toVar();
      const rag = mid.sub(0.5).mul(1.3).add(fine.sub(0.5).mul(0.8)).toVar();

      const ground = albedo.toVar();
      const snow = snowMask.toVar();
      const bare = mix(ground, vec3(0.135, 0.122, 0.098), smoothstep(0.1, 0.7, snow)).toVar();
      // Gravel is dug up beside the road it lies on, so it takes most of its colour from the ground there.
      const lum = dot(bare, vec3(0.2126, 0.7152, 0.0722)).toVar();
      const gravel = mix(vec3(0.165, 0.152, 0.132), mix(bare, vec3(lum), 0.3).mul(1.2).add(0.012), 0.75).mul(mix(0.80, 1.20, mid)).toVar();

      // 1. The land beside: a bank down from the road and a shallow ditch, turned over when the road was built and thinning out into the land.
      const build = isMain.add(isGravel.mul(0.55)).add(isStreet.mul(0.35)).add(isTrack.mul(0.12)).toVar();
      const out = edge.add(rag.mul(1.4)).add(slow.sub(0.5).mul(3.0)).toVar();
      const reach = mix(float(2.0), float(9.0), build).toVar();
      const beside = float(1.0).sub(smoothstep(0.0, 1.0, out.div(reach))).mul(wide).toVar();
      const shoulder = float(1.0).sub(smoothstep(0.1, 1.5, edge.add(rag.mul(0.8)))).mul(max(paved, isGravel.mul(0.5)));
      const besideCol = mix(bare.mul(mix(0.82, 1.12, mid)), gravel, max(shoulder, beside.mul(beside).mul(0.45)));

      // 2. The road itself. No edge is a straight cut: asphalt crumbles and gathers grit, gravel wanders into the grass.
      const surface = band(u, halfW.add(rag.mul(mix(0.6, 0.28, paved))), max(px, mix(0.7, 0.3, paved))).toVar();
      const near = float(1.0).sub(smoothstep(0.25, 0.9, px)).toVar();
      // Two wheel marks in each lane; on the narrow roads one pair for both directions. Drivers wander, so the marks do, and in places they smear into one.
      const laneU = mix(au, abs(au.sub(halfW.mul(0.5)).add(churn.sub(0.5).mul(0.9))), isMain);
      const wheel = smoothstep(0.85, 0.05, abs(laneU.sub(0.8)).add(rag.mul(0.3))).toVar();
      wheel.assign(mix(float(0.4), wheel, near.mul(mix(1.0, 0.0, smoothstep(0.32, 0.60, churn)))));
      const asphalt = mix(vec3(0.108, 0.105, 0.099), vec3(0.098, 0.096, 0.092), isMain)
        .mul(mix(0.74, 1.20, slow)).mul(mix(0.88, 1.12, churn)).mul(mix(0.86, 1.14, mid)).mul(mix(0.86, 1.14, fine)).mul(mix(1.05, 0.90, wheel)).toVar();
      // Old asphalt is the stone of the land it was made from, dusted with that land: beside dark ground a clean mid grey glares like a runway.
      asphalt.assign(mix(asphalt, mix(vec3(lum), bare, 0.35).mul(0.95).add(0.012), mix(0.62, 0.15, snow)));
      const grit = smoothstep(-1.3, 0.2, edge.add(rag.mul(1.1)).add(churn.sub(0.5).mul(1.2))).mul(paved);
      asphalt.assign(mix(asphalt, gravel, grit.mul(0.7)));
      // Lane lines: worn paint, on the main roads only.
      const wear = mix(0.1, 0.55, smoothstep(0.3, 0.65, mid.mul(0.5).add(churn.mul(0.5)))).mul(isMain);
      const dash = clamp(float(2.2).sub(abs(mod(best.z, 12.0).sub(6.0))).div(max(length(vec2(length(dx), length(dy))), 0.05)).add(0.5), 0.0, 1.0);
      const lines = band(u, float(0.07), px).mul(mix(dash, float(0.37), smoothstep(3.0, 9.0, length(dx).add(length(dy)))))
        .add(band(au.sub(halfW.sub(0.3)), float(0.05), px).mul(0.45)).mul(wear);
      asphalt.assign(mix(asphalt, vec3(0.36, 0.35, 0.325), clamp(lines, 0.0, 1.0)));
      const loose = gravel.mul(mix(0.90, 1.10, slow)).mul(mix(1.0, 1.12, wheel)).toVar();
      // A track is two wheel ruts with the land's own growth between them, and grows over in places.
      const grown = mix(0.75, 1.0, smoothstep(0.3, 0.62, slow.mul(0.6).add(mid.mul(0.4)))).toVar();
      const ruts = mix(band(au.sub(0.85), float(0.28).add(fine.mul(0.12)), max(px, 0.25)), float(0.45), smoothstep(0.5, 2.0, px)).mul(band(u, float(1.5), px)).mul(grown);
      const roadCol = mix(mix(loose, bare.mul(1.38).add(0.012), isTrack.mul(0.5)), asphalt, paved).toVar();
      const roadCov = mix(surface, ruts, isTrack).toVar();

      // From afar a side road is thinner than a pixel. What the eye follows is its hollow, banks and wheel marks together, so it keeps about a pixel's width there.
      const thin = smoothstep(0.25, 1.1, px).mul(float(1.0).sub(isMain)).toVar();
      roadCov.assign(max(roadCov, band(u, max(halfW, px.mul(0.5)), px).mul(mix(0.4, 0.85, grown)).mul(thin)));

      // 3. Snow. Wheels and salt keep the lanes partly open; between them and along the edges lies packed, dirty snow, and drifts cross the open stretches.
      const open = isMain.mul(0.74).add(isStreet.mul(0.62)).add(isGravel.mul(0.44)).add(isTrack.mul(0.40)).toVar();
      const inner = smoothstep(0.0, 1.5, edge.negate().add(rag.mul(0.8)));
      const swept = open.add(wheel.sub(0.4).mul(0.24)).sub(smoothstep(0.42, 0.95, drift.add(rag.mul(0.06))).mul(smoothstep(0.3, 0.8, slow)).mul(0.42).mul(even)).add(churn.sub(0.5).mul(0.32).mul(even)).add(mid.sub(0.5).mul(0.22).mul(even)).add(fine.sub(0.5).mul(0.28)).toVar();
      const clear = clamp(max(smoothstep(0.1, 0.95, swept), paved.mul(0.55)).mul(mix(0.55, 1.0, inner)), 0.0, 1.0).toVar();
      // Packed snow is snow with grit in it: it keeps the light of the snow beside it, only duller.
      const packed = mix(ground.mul(vec3(0.66, 0.65, 0.635)), ground.mul(vec3(0.86, 0.86, 0.86)), smoothstep(0.45, 0.8, drift)).mul(mix(0.84, 1.12, fine));
      const salted = mix(roadCol, vec3(0.20, 0.198, 0.192), paved.mul(0.35));
      const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0).toVar();
      const roadBare = roadCol.mul(mix(1.0, 0.6, wet.mul(mix(0.6, 0.95, paved))));
      const roadSnow = mix(packed, salted.mul(mix(1.0, 0.7, wet)), clear);
      const roadW = roadCov.mul(fade).toVar();

      // 4. Beside a road in snow: spray and grit greying the snow, thinning outwards, stubble and stones through the thin snow of the bank.
      const spray = float(1.0).sub(smoothstep(-0.5, 9.0, edge.add(rag.mul(2.2)).add(drift.sub(0.5).mul(5.0)))).toVar();
      const dirty = ground.mul(mix(vec3(1.0), vec3(0.64, 0.62, 0.585), spray.mul(spray.mul(0.5).add(0.5)).mul(build)));
      const poke = smoothstep(0.52, 0.80, mid.mul(0.5).add(fine.mul(0.28)).add(float(1.0).sub(drift).mul(0.34)))
        .mul(smoothstep(0.3, 1.8, edge)).mul(float(1.0).sub(smoothstep(3.0, 7.5, out))).mul(build).mul(smoothstep(0.36, 0.62, broad.g)).mul(0.75).toVar();
      const besideSnow = mix(dirty, bare, poke);
      const besideBare = mix(ground, besideCol.mul(mix(1.0, 0.72, wet)), max(beside.mul(0.7).mul(mix(0.35, 1.0, build)), shoulder.mul(0.8)));
      const land = mix(ground, mix(besideBare, besideSnow, snow), fade.mul(mix(0.4, 1.0, wide)));
      albedo.assign(mix(land, mix(roadBare, roadSnow, snow), roadW));
      snowMask.assign(snow.mul(float(1.0).sub(max(roadW.mul(clear), poke.mul(wide)))));

      // 5. Shape: the road is smooth and stands on a low bank with a ditch at its foot; in snow the plough's ridge runs along it, broken here and there.
      const covered = max(roadCov, shoulder.mul(0.7)).mul(fade);
      // Hollows and lava cracks were filled in, so none of their shadows lies on the road.
      reliefSun.assign(mix(reliefSun, float(1.0), covered));
      const flat = normalize(mix(normalW, nBroad, covered.mul(mix(0.9, 0.6, snow))));
      const w = edge.add(rag.mul(0.6)).toVar();
      const down = smoothstep(0.6, 1.8, w).mul(float(1.0).sub(smoothstep(3.6, 5.2, w)));
      const up = smoothstep(4.8, 6.2, w).mul(float(1.0).sub(smoothstep(7.0, 9.5, w)));
      const ridge = smoothstep(-0.5, 0.1, w).mul(float(1.0).sub(smoothstep(0.1, 0.7, w))).mul(snow).mul(smoothstep(0.3, 0.6, mid)).mul(clamp(climateTslUniforms.roadSnow, 0.0, 1.0));
      const tilt = down.mul(mix(0.21, 0.06, snow)).sub(up.mul(mix(0.15, 0.03, snow))).mul(clamp(slow.mul(1.1).add(churn.mul(0.5)).sub(0.2), 0.0, 1.2)).sub(ridge.mul(0.22)).mul(build)
        .mul(float(1.0).sub(smoothstep(1.5, 5.0, px))).mul(wide);
      const lean = left.mul(step(0.0, u).mul(2.0).sub(1.0)).mul(tilt);
      normalW.assign(normalize(flat.add(vec3(lean.x, 0.0, lean.y))));
      const roadHard = roadW.mul(mix(float(1.0), clear, snow)).toVar();
      roughness.assign(mix(roughness, mix(mix(float(0.96), float(0.93), paved), mix(float(0.7), float(0.32), paved), wet), roadHard));
      specWeight.assign(mix(specWeight, mix(float(0.08), float(0.13), paved).add(wet.mul(paved).mul(0.4)), roadHard));
      wetMirror.assign(mix(wetMirror, wet.mul(0.35).mul(paved), roadHard));
    });
  });
  return { albedo, normalW, roughness, specWeight, snowMask, wetMirror, reliefSun };
}
