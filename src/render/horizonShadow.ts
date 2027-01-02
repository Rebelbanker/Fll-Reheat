import {
  BufferGeometry, Color, DataTexture, DoubleSide, FloatType, HalfFloatType, LinearFilter, NearestFilter, Mesh, OrthographicCamera, RGBAFormat, RGFormat, Scene, Vector2,
  Vector3, type Texture,
} from 'three';
import { MeshBasicNodeMaterial, NodeMaterial, QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { abs, clamp, float, floor, Fn, If, max, min, mix, positionWorld, smoothstep, step, texture, uniformTexture, uniform, uv, vec2, vec4 } from 'three/tsl';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';

// Mountain shadows (Build G1, rebuilt in sn2).
//
// The terrain is lit by one sun, but the sun's shadow map (src/render/sunShadow.ts) only reaches a few kilometres, and the cloud
// shadows (tsl/weatherNodes.ts) say nothing about hills. So a mountain used to cast no shadow on the valley behind it.
//
// This keeps two "height maps" of the land around the aircraft, top-down pictures where each pixel is the height of the ground: a NEAR one
// (37 km across, 24 m a pixel) and a FAR one (98 km across, 96 m a pixel). They are redrawn from the terrain meshes the game already has
// (so they always match what is on the screen), but only now and then: when the aircraft has flown some kilometres, or new tiles have
// appeared. From them and the sun a "shadow-height" map is worked out: per pixel, how high a point there must be to stand in the sun.
// Every ground-lit surface (terrain, trees, grass, roads, buildings, runways) then compares its own height with that.
//
// ORIENTATION: in all these maps u grows to the EAST and v grows to the SOUTH (row 0 is the north edge), because the camera that draws them
// has north at the top and texture v runs downwards from the top of a render target on both backends. Reading them with v growing north
// mirrors the land north to south and casts every shadow from the wrong hill (that was the bug up to sn1).

/** How one map level is laid out. */
interface MapLevel {
  /** Pixels across. */
  size: number;
  /** Metres per pixel. */
  texelM: number;
}
export const NEAR_MAP: MapLevel = { size: 1536, texelM: 24 };
export const FAR_MAP: MapLevel = { size: 1024, texelM: 96 };
const extentM = (l: MapLevel): number => l.size * l.texelM;
/** The two shadow-height maps sit side by side in one texture (near on the left), so the ground shader binds only one. */
const ATLAS_W = NEAR_MAP.size + FAR_MAP.size;
const ATLAS_H = NEAR_MAP.size;
/** Each pass doubles how far along the sun's direction has been searched: 9 passes look at 512 pixels in a row, one by one, so no ridge is stepped over. */
const DOUBLINGS = 9;
/** Re-centre a map when the aircraft is this share of its width away from its middle. */
const RECENTRE = 0.12;
/** Never redraw the near (far) map more often than this because tiles streamed in or changed detail level. */
const NEAR_REDRAW_S = 3.0;
const FAR_REDRAW_S = 12.0;
/** Work the shadow heights out again once the sun has moved this far (cosine of 0.05 degrees; the sun moves 0.25 degrees a minute). */
const REBAKE_COS = Math.cos((0.05 * Math.PI) / 180);
/** Stands for "nothing in the way" in a shadow-height map (metres; must fit a half float). */
const CLEAR_M = -9000;
/** Half the sun's width (0.267 degrees) in radians: how fast the soft edge of a shadow widens with the distance to the hill. */
const SUN_HALF_WIDTH = 0.00465;

/** Map coordinates (0 to 1) of a point `eastM`, `northM` metres from the middle of a map. See ORIENTATION above. */
export function mapUvOf(eastM: number, northM: number, level: MapLevel): { u: number; v: number } {
  return { u: 0.5 + eastM / extentM(level), v: 0.5 - northM / extentM(level) };
}

/**
 * One pixel's stride along the ground towards the sun: exactly one pixel along the axis the sun leans to most, so only the other axis needs
 * blending. `u`, `v` in map coordinates, `m` the metres covered, `drop` how much lower a hill that far away may be and still shade (m).
 */
export function sunStride(sun: { x: number; y: number; z: number }, level: MapLevel): { u: number; v: number; m: number; drop: number } {
  const flat = Math.max(Math.hypot(sun.x, sun.y), 1e-3);
  const e = sun.x / flat;
  const n = sun.y / flat;
  const k = 1 / Math.max(Math.abs(e), Math.abs(n), 1e-3); // pixels
  const m = k * level.texelM;
  return { u: (e * k) / level.size, v: (-n * k) / level.size, m, drop: m * (Math.max(sun.z, 0.004) / flat) };
}

const blank = new DataTexture(new Float32Array([CLEAR_M, 1, 0, 1]), 1, 1, RGBAFormat, FloatType);
blank.needsUpdate = true;

/** Shared with every ground material: the shadow-height maps, where they are, and where the sun is. */
export const horizonUniforms = {
  /**
   * The shadow heights, near map on the left and far map on the right: R = the height a point there must have to be half in the sun
   * (the top of the hills' shadow), G = half the depth of the soft edge (m).
   */
  vis: uniformTexture(blank),
  /** Camera position (east, north) minus the middle of the near and of the far map, in metres. */
  nearOff: uniform(new Vector2(0, 0)),
  farOff: uniform(new Vector2(0, 0)),
  /** The sun as a unit vector: east, north, up. */
  sun: uniform(new Vector3(0, 0, 1)),
  /** 1 when mountain shadows are on. */
  on: uniform(0),
  /** 1 paints the terrain by how much sun reaches it (red = hill shadow), for checking the shadows by eye. */
  debug: uniform(0),
};

/**
 * Smooth read of one of the two maps in the shared texture: four texel reads blended by hand (nearest filtering, so no sampler slot in the
 * ground shader), kept inside that map's part of the texture.
 */
const readLevel = (mapUv: TslVal, level: MapLevel, left: number): TslVal => {
  const pos = clamp(mapUv.mul(level.size).sub(0.5), 0.0, level.size - 1).toVar();
  const base = floor(pos).toVar();
  const fr = pos.sub(base).toVar();
  const at = (dx: number, dy: number): TslVal =>
    texSampleLod(horizonUniforms.vis, min(base.add(vec2(dx, dy)), float(level.size - 1)).add(vec2(left + 0.5, 0.5)).div(vec2(ATLAS_W, ATLAS_H)), 0).xy;
  return mix(mix(at(0, 0), at(1, 0), fr.x), mix(at(0, 1), at(1, 1), fr.x), fr.y);
};

/** Distance from the middle of a map as a share of its width (0.5 = the edge). */
const edgeOf = (mapUv: TslVal): TslVal => max(abs(mapUv.x.sub(0.5)), abs(mapUv.y.sub(0.5)));
const toMapUv = (en: TslVal, level: MapLevel): TslVal => vec2(en.x, en.y.negate()).div(extentM(level)).add(0.5);

/**
 * How much of the sun reaches a point once hills are taken into account (1 = sunlit, 0 = in a hill's shadow).
 * `relEn` is the point's (east, north) from the camera, `worldY` its height.
 */
export const horizonVisNode = Fn(([relEn, worldY]: [TslVal, TslVal]) => {
  const vis = float(1.0).toVar();
  If(horizonUniforms.on.greaterThan(0.5).and(horizonUniforms.sun.z.greaterThan(0.004)), () => {
    const nearUv = toMapUv(relEn.add(horizonUniforms.nearOff), NEAR_MAP).toVar();
    // 1 on the near map, fading to the far one along its rim.
    const nearW = float(1.0).sub(smoothstep(0.46, 0.495, edgeOf(nearUv))).toVar();
    const lit = (sh: TslVal): TslVal => {
      const hw = max(sh.y, 0.5);
      return smoothstep(hw.negate(), hw, worldY.sub(sh.x));
    };
    const nearV = float(1.0).toVar();
    const farV = float(1.0).toVar();
    If(nearW.greaterThan(0.0), () => {
      nearV.assign(lit(readLevel(nearUv, NEAR_MAP, 0).toVar()));
    });
    If(nearW.lessThan(1.0), () => {
      const farUv = toMapUv(relEn.add(horizonUniforms.farOff), FAR_MAP).toVar();
      farV.assign(mix(lit(readLevel(farUv, FAR_MAP, NEAR_MAP.size).toVar()), float(1.0), smoothstep(0.455, 0.5, edgeOf(farUv))));
    });
    vis.assign(mix(farV, nearV, nearW));
  });
  return vis;
});

/** Something that can hand over the terrain meshes currently on show. */
export interface TerrainMeshSource {
  /** Bumps whenever a tile is built or a tile changes level of detail. */
  readonly generation: number;
  visibleMeshes(): Mesh[];
}

const makeTarget = (w: number, h: number, depthBuffer: boolean, filter: typeof LinearFilter | typeof NearestFilter): RenderTarget => {
  const rt = new RenderTarget(w, h, { type: HalfFloatType, format: RGFormat, depthBuffer, generateMipmaps: false });
  rt.texture.minFilter = filter;
  rt.texture.magFilter = filter;
  return rt;
};

/** 1 inside the map, 0 outside. */
const insideNode = (p: TslVal): TslVal => step(0.0, p.x).mul(step(p.x, 1.0)).mul(step(0.0, p.y)).mul(step(p.y, 1.0));

/** The passes that turn a height map into shadow heights. R = shadow height (m), G = distance to the hill that casts it (m). */
class ShadowHeightPasses {
  private input: ReturnType<typeof texture>;
  private stride = uniform(new Vector2());
  private strideM = uniform(0);
  private strideDrop = uniform(0);
  private first: QuadMesh;
  private doubling: QuadMesh;

  constructor(seed: Texture) {
    // Built on a render target's texture, not a stand-in: on the WebGL fallback three.js decides at build time whether to turn the picture over.
    const input = texture(seed);
    this.input = input;
    const ahead = uv().add(this.stride);
    const start = new NodeMaterial();
    start.fragmentNode = Fn(() => {
      const h = texSampleLod(input, ahead, 0).x;
      return vec4(mix(float(CLEAR_M), h.sub(this.strideDrop), insideNode(ahead)), this.strideM, 0.0, 1.0);
    })();
    this.first = new QuadMesh(start);
    const dbl = new NodeMaterial();
    dbl.fragmentNode = Fn(() => {
      const here = texSampleLod(input, uv(), 0).xy.toVar();
      const there = texSampleLod(input, ahead, 0).xy.toVar();
      const d = mix(float(CLEAR_M), max(there.x.sub(this.strideDrop), CLEAR_M), insideNode(ahead)).toVar();
      return vec4(d.greaterThan(here.x).select(vec2(d, there.y.add(this.strideM)), here), 0.0, 1.0);
    })();
    this.doubling = new QuadMesh(dbl);
    start.toneMapped = false;
    dbl.toneMapped = false;
  }

  /** Runs passes `from` to `to` (0 = the first look one pixel ahead, then the doublings). Returns the target holding the result. */
  run(r: WebGPURenderer, heights: RenderTarget, work: [RenderTarget, RenderTarget], sun: Vector3, level: MapLevel, from: number, to: number): RenderTarget {
    const s = sunStride(sun, level);
    for (let i = from; i <= to; i++) {
      const n = i === 0 ? 1 : 2 ** (i - 1);
      this.input.value = i === 0 ? heights.texture : work[(i + 1) % 2]!.texture;
      this.stride.value.set(s.u * n, s.v * n);
      this.strideM.value = s.m * n;
      this.strideDrop.value = s.drop * n;
      r.setRenderTarget(work[i % 2]!);
      (i === 0 ? this.first : this.doubling).render(r);
    }
    return work[to % 2]!;
  }

  dispose(): void {
    (this.first.material as NodeMaterial).dispose();
    (this.doubling.material as NodeMaterial).dispose();
  }
}

interface MapState {
  level: MapLevel;
  heights: RenderTarget;
  work: [RenderTarget, RenderTarget];
  /** Middle of the height map (east, north). The shadow heights take it over when they are worked out from it. */
  e: number;
  n: number;
  have: boolean;
  generation: number;
  drawnS: number;
  minRedrawS: number;
}

export class HorizonShadow {
  private near: MapState;
  private far: MapState;
  private atlas: RenderTarget;
  private passes: ShadowHeightPasses;
  private compose: QuadMesh;
  private composeStrideNear = uniform(new Vector3());
  private composeReachNear = uniform(0);
  private composeSlope = uniform(0);
  private composeOffset = uniform(new Vector2());
  private composeSoft = uniform(0);
  /** Work still to be done for the map being made, one piece a frame so no frame carries all of it. */
  private jobs: Array<() => void> = [];
  private sunBaked = new Vector3(0, 0, 0);
  private shown = { nearE: 0, nearN: 0, farE: 0, farN: 0 };
  private ready = false;
  /** Shadow-height maps finished so far, for the check tools. */
  bakes = 0;
  /** Height map redraws so far, for the check tools. */
  draws = 0;
  private scene = new Scene();
  private cam = new OrthographicCamera(-1, 1, 1, -1, 1, 6000);
  private material: MeshBasicNodeMaterial;
  private proxies: Mesh[] = [];
  private clockS = 0;

  constructor(private renderer: WebGPURenderer, private terrain: TerrainMeshSource) {
    const state = (level: MapLevel, minRedrawS: number): MapState => ({
      level,
      heights: makeTarget(level.size, level.size, true, LinearFilter),
      work: [makeTarget(level.size, level.size, false, LinearFilter), makeTarget(level.size, level.size, false, LinearFilter)],
      e: 0, n: 0, have: false, generation: -1, drawnS: -1e9, minRedrawS,
    });
    this.near = state(NEAR_MAP, NEAR_REDRAW_S);
    this.far = state(FAR_MAP, FAR_REDRAW_S);
    // Nearest: read with four texel reads blended by hand, so this map costs no sampler slot in the ground shader.
    this.atlas = makeTarget(ATLAS_W, ATLAS_H, false, NearestFilter);
    horizonUniforms.vis.value = this.atlas.texture;
    this.passes = new ShadowHeightPasses(this.near.heights.texture);
    this.compose = new QuadMesh(this.composeMaterial());
    this.material = new MeshBasicNodeMaterial({ side: DoubleSide });
    this.material.colorNode = vec4(positionWorld.y, 0.0, 0.0, 1.0);
    this.material.fog = false;
    this.material.toneMapped = false;
    this.scene.matrixAutoUpdate = false;
    // Looking straight down with north at the top of the picture (north is -z in the game's own axes).
    this.cam.up.set(0, 0, -1);
  }

  /**
   * Puts both maps in the shared texture. The near map also has to know about hills beyond its rim (or beyond its 512 pixels of search):
   * from the point where its own search ends it asks the far map, which has already looked further on from there.
   */
  private composeMaterial(): NodeMaterial {
    const nearTex = texture(this.near.work[DOUBLINGS % 2]!.texture);
    const farTex = texture(this.far.work[DOUBLINGS % 2]!.texture);
    const mat = new NodeMaterial();
    mat.toneMapped = false;
    mat.fragmentNode = Fn(() => {
      const px = uv().mul(vec2(ATLAS_W, ATLAS_H)).toVar();
      const soft = (dist: TslVal, least: number): TslVal => dist.mul(this.composeSoft).add(least);
      const out = vec2(CLEAR_M, 1.0).toVar();
      If(px.x.lessThan(NEAR_MAP.size), () => {
        const nearUv = px.div(NEAR_MAP.size).toVar();
        const own = texSampleLod(nearTex, nearUv, 0).xy.toVar();
        // Metres along the ground to where the ray towards the sun leaves the near map. dirUv = map coordinates per metre.
        const dirUv = this.composeStrideNear.xy;
        const wall = vec2(step(0.0, dirUv.x), step(0.0, dirUv.y));
        const toWall = wall.sub(nearUv).div(dirUv.add(wall.mul(2.0).sub(1.0).mul(1.0e-9))).toVar();
        const t = max(min(min(toWall.x, toWall.y), this.composeReachNear).sub(FAR_MAP.texelM), 0.0).toVar();
        const en = vec2(nearUv.x.sub(0.5), float(0.5).sub(nearUv.y)).mul(extentM(NEAR_MAP)).add(this.composeOffset);
        const dirEn = vec2(dirUv.x, dirUv.y.negate()).mul(extentM(NEAR_MAP));
        const farUv = toMapUv(en.add(dirEn.mul(t)), FAR_MAP).toVar();
        const beyond = texSampleLod(farTex, farUv, 0).xy.toVar();
        const d = mix(float(CLEAR_M), beyond.x.sub(t.mul(this.composeSlope)).max(CLEAR_M), insideNode(farUv)).toVar();
        const best = d.greaterThan(own.x).select(vec2(d, beyond.y.add(t)), own).toVar();
        // The small lift keeps the pixel-sized difference between this map and the real mesh from speckling sunlit slopes.
        out.assign(vec2(best.x.sub(2.0), soft(best.y, 1.5)));
      }).Else(() => {
        const farUv = vec2(px.x.sub(NEAR_MAP.size), px.y).div(FAR_MAP.size).toVar();
        const s = texSampleLod(farTex, min(farUv, vec2(1.0)), 0).xy.toVar();
        out.assign(vec2(s.x.sub(6.0), soft(s.y, 5.0)));
      });
      return vec4(out, 0.0, 1.0);
    })();
    return mat;
  }

  /** The near height map (R = metres above the sea, east right, south down), its middle, and a number that changes with every redraw (for airLight.ts). */
  heightMap(): { texture: Texture; e: number; n: number; draws: number } | null {
    return this.near.have && this.enabled ? { texture: this.near.heights.texture, e: this.near.e, n: this.near.n, draws: this.near.drawnS } : null;
  }

  get enabled(): boolean {
    return horizonUniforms.on.value > 0.5;
  }

  set enabled(on: boolean) {
    horizonUniforms.on.value = on ? 1 : 0;
  }

  set debug(on: boolean) {
    horizonUniforms.debug.value = on ? 1 : 0;
  }

  /** Call every frame with the camera's position (east, north) and the sun's direction in the game's axes (x east, y up, z = -north). */
  update(camEast: number, camNorth: number, sunDir: Vector3, dt: number): void {
    const sun = horizonUniforms.sun.value;
    sun.set(sunDir.x, -sunDir.z, sunDir.y);
    if (!this.enabled) return;
    this.clockS += dt;
    if (this.jobs.length === 0) this.plan(camEast, camNorth, sun);
    if (this.jobs.length > 0) {
      const r = this.renderer;
      const prevTarget = r.getRenderTarget();
      try {
        // The first map is made in one go (there is nothing to show until then); later ones a piece a frame.
        do this.jobs.shift()!();
        while (!this.ready && this.jobs.length > 0);
      } finally {
        r.setRenderTarget(prevTarget);
      }
    }
    horizonUniforms.nearOff.value.set(camEast - this.shown.nearE, camNorth - this.shown.nearN);
    horizonUniforms.farOff.value.set(camEast - this.shown.farE, camNorth - this.shown.farN);
  }

  /** Decide what has to be made again, and queue it. */
  private plan(camEast: number, camNorth: number, sun: Vector3): void {
    const stale = (m: MapState): boolean =>
      !m.have ||
      Math.hypot(camEast - m.e, camNorth - m.n) > RECENTRE * extentM(m.level) ||
      (this.terrain.generation !== m.generation && this.clockS - m.drawnS >= m.minRedrawS);
    const drawNear = stale(this.near);
    const drawFar = stale(this.far);
    const sunMoved = this.sunBaked.dot(sun) < REBAKE_COS;
    if (!drawNear && !drawFar && !sunMoved) return;
    if (!this.ready && this.terrain.visibleMeshes().length === 0) return;
    const s = sun.clone();
    const bake = (m: MapState, from: number, to: number) => () => {
      this.passes.run(this.renderer, m.heights, m.work, s, m.level, from, to);
    };
    if (drawFar) this.jobs.push(() => this.redraw(this.far, camEast, camNorth));
    if (drawNear) this.jobs.push(() => this.redraw(this.near, camEast, camNorth));
    if (drawFar || sunMoved) this.jobs.push(bake(this.far, 0, DOUBLINGS));
    if (drawNear || sunMoved) this.jobs.push(bake(this.near, 0, 4), bake(this.near, 5, DOUBLINGS));
    this.jobs.push(() => this.finish(s));
  }

  /** Draw the height of the land around (east, north) into a map. */
  private redraw(m: MapState, camEast: number, camNorth: number): void {
    const meshes = this.terrain.visibleMeshes();
    if (meshes.length === 0) return;
    // Snap the map to whole pixels, so the picture does not shimmer as the aircraft moves.
    m.e = Math.round(camEast / m.level.texelM) * m.level.texelM;
    m.n = Math.round(camNorth / m.level.texelM) * m.level.texelM;
    const half = extentM(m.level) / 2;
    this.cam.left = -half;
    this.cam.right = half;
    this.cam.top = half;
    this.cam.bottom = -half;
    this.cam.updateProjectionMatrix();
    this.cam.position.set(m.e, 4500, -m.n);
    this.cam.lookAt(m.e, 0, -m.n);
    this.cam.updateMatrixWorld(true);

    // Proxy meshes share the terrain's geometry but have their own material, in their own scene: no lights, no shadow pass.
    for (let i = 0; i < meshes.length; i++) {
      let p = this.proxies[i];
      if (!p) {
        p = new Mesh(new BufferGeometry(), this.material);
        p.matrixAutoUpdate = false;
        p.matrixWorldAutoUpdate = false;
        this.proxies[i] = p;
        this.scene.add(p);
      }
      const src = meshes[i]!;
      p.geometry = src.geometry;
      p.matrix.copy(src.matrixWorld);
      p.matrixWorld.copy(src.matrixWorld);
      p.visible = true;
    }
    for (let i = meshes.length; i < this.proxies.length; i++) this.proxies[i]!.visible = false;

    const r = this.renderer;
    const prevAuto = r.autoClear;
    const prevColor = r.getClearColor(new Color() as never) as unknown as Color;
    const prevAlpha = r.getClearAlpha();
    try {
      r.autoClear = true;
      r.setClearColor(0x000000, 0);
      r.setRenderTarget(m.heights);
      r.render(this.scene, this.cam);
    } finally {
      r.autoClear = prevAuto;
      r.setClearColor(prevColor, prevAlpha);
    }
    m.have = true;
    m.generation = this.terrain.generation;
    m.drawnS = this.clockS;
    this.draws++;
  }

  /** Put both shadow-height maps on show, together with the places they were made for. */
  private finish(sun: Vector3): void {
    const flat = Math.max(Math.hypot(sun.x, sun.y), 1e-3);
    const s = sunStride(sun, NEAR_MAP);
    this.composeStrideNear.value.set(s.u / s.m, s.v / s.m, 0);
    this.composeReachNear.value = s.m * 2 ** DOUBLINGS;
    this.composeSlope.value = Math.max(sun.z, 0.004) / flat;
    this.composeOffset.value.set(this.near.e - this.far.e, this.near.n - this.far.n);
    // Seen from a point in the edge, the hill's top cuts the sun's disc; in height that is the sun's half width over cos^2(elevation).
    this.composeSoft.value = SUN_HALF_WIDTH / (flat * flat);
    this.renderer.setRenderTarget(this.atlas);
    this.compose.render(this.renderer);
    this.shown = { nearE: this.near.e, nearN: this.near.n, farE: this.far.e, farN: this.far.n };
    this.sunBaked.copy(sun);
    this.ready = true;
    this.bakes++;
  }

  /** For the check tools: the near map's height (metres) at an east/north point, read back from the GPU. */
  async debugHeightAt(east: number, north: number): Promise<number | null> {
    const m = this.near;
    if (!m.have) return null;
    const at = mapUvOf(east - m.e, north - m.n, m.level);
    const px = Math.floor(at.u * m.level.size);
    const row = Math.floor(at.v * m.level.size);
    if (px < 0 || row < 0 || px >= m.level.size || row >= m.level.size) return null;
    // A raw read counts rows from the top on WebGPU and from the bottom on the WebGL fallback.
    const topDown = (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
    const data = (await this.renderer.readRenderTargetPixelsAsync(m.heights, px, topDown ? row : m.level.size - 1 - row, 1, 1)) as Uint16Array | Float32Array;
    const v = data[0] ?? 0;
    return data instanceof Uint16Array ? halfToFloat(v) : v;
  }

  info(): { draws: number; bakes: number; originE: number; originN: number; haveMap: boolean; generation: number } {
    return { draws: this.draws, bakes: this.bakes, originE: this.near.e, originN: this.near.n, haveMap: this.ready, generation: this.near.generation };
  }

  dispose(): void {
    for (const m of [this.near, this.far]) for (const t of [m.heights, ...m.work]) t.dispose();
    this.atlas.dispose();
    this.passes.dispose();
    this.material.dispose();
    (this.compose.material as NodeMaterial).dispose();
  }
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}
