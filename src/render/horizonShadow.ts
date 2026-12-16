import {
  BufferGeometry, Color, DataTexture, DoubleSide, FloatType, HalfFloatType, NearestFilter, Mesh, OrthographicCamera, RGBAFormat, Scene, Vector2, Vector3,
} from 'three';
import { MeshBasicNodeMaterial, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { abs, float, Fn, If, Loop, max, min, mix, positionWorld, pow, smoothstep, texture, uniform, vec4, length } from 'three/tsl';
import { texBilinearLod0, type TslVal } from './tsl/noiseNodes';

// Mountain shadows (Build G1).
//
// The terrain is lit by one sun, but the sun's shadow map (src/render/sunShadow.ts) only reaches a few kilometres, and the cloud
// shadows (tsl/weatherNodes.ts) say nothing about hills. So a mountain used to cast no shadow on the valley behind it.
//
// This keeps a "height map" of the land around the aircraft: a top-down picture, 98 km across at 96 m a pixel, where each pixel is the
// height of the ground. The picture is redrawn from the terrain meshes the game already has (so it always matches what is on the screen,
// whatever level of detail each tile is at), but only now and then: when the aircraft has flown several kilometres, or new tiles have
// appeared. Every ground-lit surface (terrain, trees, grass, roads, buildings, runways) then walks a ray from itself towards the sun
// over that picture. If the ground rises above the ray, the surface is in the shadow of a hill. The edge is soft, a little wider the
// further away the hill is, like a real sun that is half a degree wide.

/** Pixels across the height map. */
const RASTER = 1024;
/** Metres per pixel. */
const TEXEL_M = 96;
const EXTENT_M = RASTER * TEXEL_M;
/** The highest ground in Iceland is 2110 m; a ray that has climbed above this cannot meet a hill any more. */
const TOP_M = 2250;
/** Furthest a shadow is followed, horizontally (the map has ±49 km, and the aircraft may be off its middle). */
const REACH_M = 36000;
/** Steps of the ray (spaced further apart the further out they are). */
const STEPS = 22;
/** Re-centre the map when the aircraft is this far from its middle. */
const RECENTRE_M = 0.12 * EXTENT_M;
/** Never redraw more often than this because tiles streamed in or changed detail level. */
const MIN_REDRAW_S = 2.0;

const blank = new DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, RGBAFormat, FloatType);
blank.needsUpdate = true;

/** Shared with every ground material: the height map, where it is, and where the sun is. */
export const horizonUniforms = {
  map: texture(blank),
  /** Camera position (east, north) minus the map's middle, in metres. */
  camOff: uniform(new Vector2(0, 0)),
  /** The sun as a unit vector: east, north, up. */
  sun: uniform(new Vector3(0, 0, 1)),
  /** 1 when mountain shadows are on. */
  on: uniform(0),
  /** 1 paints the terrain by how much sun reaches it (red = hill shadow), for checking the shadows by eye. */
  debug: uniform(0),
};

/**
 * How much of the sun reaches a point once hills are taken into account (1 = sunlit, 0 = in a hill's shadow).
 * `relEn` is the point's (east, north) from the camera, `worldY` its height.
 */
export const horizonVisNode = Fn(([relEn, worldY]: [TslVal, TslVal]) => {
  const vis = float(1.0).toVar();
  const s = horizonUniforms.sun;
  const sunUp = s.z;
  If(horizonUniforms.on.greaterThan(0.5).and(sunUp.greaterThan(0.004)), () => {
    const hLen = max(length(s.xy), 0.02);
    const tTop = max(float(TOP_M).sub(worldY), 0.0).div(sunUp);
    const tMax = min(tTop, float(REACH_M).div(hLen)).toVar();
    const t0 = float(80.0);
    If(tMax.greaterThan(t0), () => {
      const ratio = pow(tMax.div(t0), float(1.0 / (STEPS - 1)));
      const t = t0.toVar();
      Loop(STEPS, () => {
        const p = relEn.add(s.xy.mul(t));
        const uv = p.add(horizonUniforms.camOff).div(EXTENT_M).add(0.5);
        const h = texBilinearLod0(horizonUniforms.map, uv, RASTER).x;
        const hd = t.mul(hLen);
        const ray = worldY.add(sunUp.mul(t)).add(2.0).add(hd.mul(0.004));
        const w = hd.mul(0.03).add(10.0);
        const v = smoothstep(w.negate(), w, ray.sub(h));
        const edge = max(abs(uv.x.sub(0.5)), abs(uv.y.sub(0.5)));
        vis.assign(min(vis, mix(v, float(1.0), smoothstep(0.455, 0.5, edge))));
        t.mulAssign(ratio);
      });
    });
  });
  return vis;
});

/** Something that can hand over the terrain meshes currently on show. */
export interface TerrainMeshSource {
  /** Bumps whenever a tile is built or a tile changes level of detail. */
  readonly generation: number;
  visibleMeshes(): Mesh[];
}

export class HorizonShadow {
  private rt: RenderTarget;
  private scene = new Scene();
  private cam = new OrthographicCamera(-EXTENT_M / 2, EXTENT_M / 2, EXTENT_M / 2, -EXTENT_M / 2, 1, 6000);
  private material: MeshBasicNodeMaterial;
  private proxies: Mesh[] = [];
  private originE = 0;
  private originN = 0;
  private haveMap = false;
  private lastGeneration = -1;
  private lastDrawS = -1e9;
  private clockS = 0;
  /** Redraws so far, for the check tools. */
  draws = 0;

  constructor(private renderer: WebGPURenderer, private terrain: TerrainMeshSource) {
    this.rt = new RenderTarget(RASTER, RASTER, { type: HalfFloatType, format: RGBAFormat, depthBuffer: true, generateMipmaps: false });
    // Nearest: read with texBilinearLod0 (four texel reads blended by hand) so this map costs no sampler slot in the ground shader.
    this.rt.texture.minFilter = NearestFilter;
    this.rt.texture.magFilter = NearestFilter;
    this.material = new MeshBasicNodeMaterial({ side: DoubleSide });
    this.material.colorNode = vec4(positionWorld.y, 0.0, 0.0, 1.0);
    this.material.fog = false;
    this.material.toneMapped = false;
    this.scene.matrixAutoUpdate = false;
    // Looking straight down with north at the top of the picture (north is -z in the game's own axes).
    this.cam.up.set(0, 0, -1);
    horizonUniforms.map.value = this.rt.texture;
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
    horizonUniforms.sun.value.set(sunDir.x, -sunDir.z, sunDir.y);
    if (!this.enabled) return;
    this.clockS += dt;
    const far = Math.hypot(camEast - this.originE, camNorth - this.originN) > RECENTRE_M;
    const changed = this.terrain.generation !== this.lastGeneration && this.clockS - this.lastDrawS >= MIN_REDRAW_S;
    if (!this.haveMap || far || changed) this.redraw(camEast, camNorth);
    horizonUniforms.camOff.value.set(camEast - this.originE, camNorth - this.originN);
  }

  /** Draw the height of the land around (east, north) into the map. */
  private redraw(camEast: number, camNorth: number): void {
    const meshes = this.terrain.visibleMeshes();
    if (meshes.length === 0) return;
    // Snap the map to whole pixels, so the picture does not shimmer as the aircraft moves.
    this.originE = Math.round(camEast / TEXEL_M) * TEXEL_M;
    this.originN = Math.round(camNorth / TEXEL_M) * TEXEL_M;
    this.cam.position.set(this.originE, 4500, -this.originN);
    this.cam.lookAt(this.originE, 0, -this.originN);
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
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    const prevColor = r.getClearColor(new Color() as never) as unknown as Color;
    const prevAlpha = r.getClearAlpha();
    try {
      r.autoClear = true;
      r.setClearColor(0x000000, 0);
      r.setRenderTarget(this.rt);
      r.render(this.scene, this.cam);
    } finally {
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAuto;
      r.setClearColor(prevColor, prevAlpha);
    }
    this.haveMap = true;
    this.lastGeneration = this.terrain.generation;
    this.lastDrawS = this.clockS;
    this.draws++;
  }

  /** For the check tools: the map's height (metres) at an east/north point, read back from the GPU. */
  async debugHeightAt(east: number, north: number): Promise<number | null> {
    if (!this.haveMap) return null;
    const px = Math.floor((east - this.originE) / TEXEL_M + RASTER / 2);
    const py = Math.floor((north - this.originN) / TEXEL_M + RASTER / 2);
    if (px < 0 || py < 0 || px >= RASTER || py >= RASTER) return null;
    const data = (await this.renderer.readRenderTargetPixelsAsync(this.rt, px, py, 1, 1)) as Uint16Array | Float32Array;
    const v = data[0] ?? 0;
    return data instanceof Uint16Array ? halfToFloat(v) : v;
  }

  info(): { draws: number; originE: number; originN: number; haveMap: boolean; generation: number } {
    return { draws: this.draws, originE: this.originE, originN: this.originN, haveMap: this.haveMap, generation: this.lastGeneration };
  }

  dispose(): void {
    this.rt.dispose();
    this.material.dispose();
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
