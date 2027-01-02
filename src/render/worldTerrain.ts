import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, Group, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh,
  NearestFilter, RedFormat, RGBAFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector2, Vector3, Vector4,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, floor, Fn, If, length, log2, max, min, mix, normalize, positionLocal,
  positionWorld, pow, smoothstep, sqrt, step, struct, texture, transformNormalToView, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import type { World } from '../sim';
import { LC_CELLS, GROUND, decodeLandCover, lcClass, type LandCoverField } from '../world/landcover';
import { createLakeNodes } from './lakeShader';
import { FINE_LIMIT_M, FINE_RADIUS_M, PATCH_LIMIT_M, PATCH_GRID, PATCH_MORPH_END, wantsFine, PATCH_MORPH_START, TERRAIN_LEVELS, TERRAIN_LIMIT_M, FAR_RING_MIN_ALT_M, farTerrainLimitM, patchStrideFor, patchSwitchDistance, terrainLevelFor, type PatchStride } from '../world/lod';
import { scaledTerrainLimits } from '../world/scenery';
import type { LoadedWorld } from '../world/loadWorld';
import { SHORE_POSTS, SHORE_POST_M, ShoreField, decodeShore } from '../world/shore';
import type { LayoutIndex } from '../world/airfieldLayout';
import { DETAIL_GRID, FINE_GRID, MOUNTAIN_RELIEF_THRESHOLD_M, buildTileMesh, finePostBlend } from '../world/tileMesh';
import { buildMountainSubTileMeshAsync, buildTileMeshAsync } from '../world/tileMeshWorker';
import { loadMaterialArray, placeholderMaterialArray } from './materialArray';
import { makeApron } from './apron';
import { FarRing } from './farRing';
import { dropAfterUpload } from './gpuOnly';
import { applyRoads } from './roadMap';
import { DETAIL_POSTS, DETAIL_STEP_M, FINE_POSTS, FINE_STEP_M, decodeFineHeights } from '../world/detail';
import { decodeDetailReliefAsync } from '../world/detailWorker';
import { sortDryFirst, waterTable } from '../world/waterCells';
import type { Ocean } from './ocean';
import { wetGroundReflection } from './wetReflection';
import { DETAIL_SCALES, createGroundDetailNode, desertWarm, groundNoiseTexture, groundNormalTexture, noiseOffset } from './groundDetail';
import { SNOW_SKY_GAIN, SNOW_SUN_GAIN } from './tsl/snowLight';
import { renderScaleUniforms } from './tsl/renderScale';
import { horizonUniforms, horizonVisNode, type TerrainMeshSource } from './horizonShadow';
import { applyPlanetCurvatureLocalNode, atmoUniforms } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, hash22Node, ridged2Node, texBilinearLod0, texSampleLod, texTrilinear, texTrilinearNoSampler, type TslVal } from './tsl/noiseNodes';
import { EROSION, erodedNormal } from './tsl/erosionFilter';
import { wxCloudShadowTintNode, wxTslUniforms, wxGroundSunVisNode } from './tsl/weatherNodes';

// The whole country as tiles. Each land tile (12.8 km square) is a mesh at one of four levels of detail, picked by distance
// (see src/world/lod.ts). Land is textured with a satellite photo: a small overview photo for every tile, and a sharp detail photo
// (8.3 m per pixel) for the tiles near the aircraft, which the streamer loads and drops as the aircraft moves.
// The photo (Sentinel-2) has its acquisition sun's shading baked in. Build G1 divides that out per slope (`uDelight`, ?delight=) before the game sun and the hill shadows (horizonShadow.ts) light it. On top of the photo the shader adds
// relief shading from the height data and close-up detail chosen by the ground-cover map (see groundDetail.ts), then the fog.
//
// The coast. A tile that touches the sea also has a shoreline map (src/world/shore.ts): the distance to the water's edge on a 16 m grid.
// The pixel shader reads it to decide, per pixel, what is water and what is land, so the edge is as sharp and smooth as the map
// rather than as coarse as the mesh. Water pixels are painted by the ocean shader (src/render/ocean.ts), the same code that paints
// the open-sea sheet underneath, with surf and the photo's shallows near the edge. Land pixels just above the edge are darkened to look wet.

interface TileUniformData {
  photo: Texture;
  shore: Texture;
  land: Texture;
  /** 20 m normals and hollowness (Build C2, see src/world/detail.ts), or a flat 1x1 stand-in. */
  relief: Texture;
  /** (hasShore, hasLand, hasLake, hasRelief) */
  flags: Vector4;
  tileOriginKm: Vector2;
  noiseOff: Vector2[];
}

interface TileNode {
  tx: number;
  ty: number;
  key: number;
  group: Group;
  meshes: Array<Mesh | null>;
  /** Level wanted by distance (with hysteresis), -1 when too far to draw. */
  level: number;
  uniformData: TileUniformData;
  overview: Texture | null;
  overviewPending: boolean;
  detail: Texture | null;
  /** Pixels across the photo held in `detail` (0 = the full 1536 px photo, MID_PHOTO_PX = the mid size, -1 none, -2 full but due to be redrawn smaller). */
  detailPx: number;
  detailPending: boolean;
  /** Shoreline map, once decoded (tiles that touch the sea only). */
  shore: ShoreField | null;
  shorePending: boolean;
  shoreTexture: DataTexture | null;
  /** Summed table of the squares with water in them (waterCells.ts), or null until needed. */
  waterTable: Uint32Array | null;
  /** Ground-cover map (what the ground is made of), once decoded; only tiles near the aircraft have one. */
  landTexture: DataTexture | null;
  landPending: boolean;
  /** The 20 m normal + erosion + height relief map (`RGBA16F`), once decoded; only tiles near the aircraft have one. */
  reliefTexture: DataTexture | null;
  reliefPending: boolean;
  /** Decoded 20 m post heights (`DETAIL_POSTS × DETAIL_POSTS`), used to build adaptive mountain sub-meshes. */
  detailHeights: Float32Array | null;
  /** Vertical 20 m elevation span (`maxH - minH`) in metres. */
  reliefSpanM: number;
  /** True when the 20 m tile spans at least `MOUNTAIN_RELIEF_THRESHOLD_M` (35 m) of vertical relief. */
  isMountain: boolean;
  /**
   * Distance-based mountain patches (see PATCH_GRID in lod.ts): PATCH_GRID^2 meshes of 3.2 km, each at its own spacing, drawn instead of the
   * 64 m tile mesh once every patch has one. A patch keeps its old mesh until the new spacing is built, so it never blinks.
   */
  patches: Array<Mesh | null>;
  /** Spacing (in 20 m posts) of the mesh in each patch slot, 0 = none. */
  patchStride: number[];
  /** Spacing each patch wants now (with hysteresis), 0 = none. */
  patchWant: number[];
  /** Spacing being built for each patch in the worker, 0 = none. */
  patchPending: number[];
  /** Lowest and highest 20 m height of each patch (2 per patch), for its 3D distance to the camera. */
  patchHeights: Float32Array | null;
  /** Bumped whenever the patches are thrown away, so late worker results are dropped. */
  patchTag: number;
  /** 10 m near heights (world/d10/), decoded while the tile is near; null when absent. */
  fineHeights: Float32Array | null;
  finePending: boolean;
  /** Per patch: split into 2 x 2 children of 1.6 km (each 10 m or 20 m) because it is close. */
  patchSplit: boolean[];
  /** The children, 4 per patch (index qi * 4 + b * 2 + a), their spacing in metres (0 = none), wanted spacing and spacing being built. */
  children: Array<Mesh | null>;
  childM: number[];
  childWant: number[];
  childPending: number[];
  /** Async Web Worker build flags per LOD level. */
  meshPending: boolean[];
}

/** Where the sun was when the satellite photo was taken (compass direction and height in degrees), as a direction towards it in the game's axes (x east, y up, z south). */
const sunAt = ([az, up]: readonly [number, number]) => {
  const [a, e] = [(az * Math.PI) / 180, (up * Math.PI) / 180];
  return { x: Math.sin(a) * Math.cos(e), y: Math.sin(e), z: -Math.cos(a) * Math.cos(e) };
};
/** The photos of the northern maps. */
const NORTHERN_PHOTO_SUN = [160, 40] as const;
/** The part of the photo's brightness that comes from the sky and not from the sun (a slope turned away from the sun is not black). */
const ACQ_SKY = 0.3;

/** A mountain tile gets distance-based patches only with this much relief (the old 40 m quadrant gate); flatter tiles keep the 64 m mesh. */
const PATCH_MIN_RELIEF_M = 110;
/** A patch is allowed 20 m spacing only with this much relief inside it; flatter patches stop at 40 m. */
const PATCH_FINE_RELIEF_M = 40;

/** Lowest and highest 20 m height of each of the PATCH_GRID^2 patches of a tile (2 numbers per patch), from every second post. */
function patchHeightRanges(h20: Float32Array): Float32Array {
  const out = new Float32Array(PATCH_GRID * PATCH_GRID * 2);
  const cells = (DETAIL_POSTS - 1) / PATCH_GRID;
  for (let qy = 0; qy < PATCH_GRID; qy++) {
    for (let qx = 0; qx < PATCH_GRID; qx++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let j = qy * cells; j <= (qy + 1) * cells; j += 2) {
        for (let i = qx * cells; i <= (qx + 1) * cells; i += 2) {
          const v = Math.max(h20[j * DETAIL_POSTS + i]!, 0);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const qi = qy * PATCH_GRID + qx;
      out[qi * 2] = lo;
      out[qi * 2 + 1] = hi;
    }
  }
  return out;
}

export interface GroundSettings {
  /** How strongly the sun lights the shape of the land: 0 = flat photo, 1 = full. */
  relief: number;
  /** How strong the close-up grass / moss / rock detail is: 0 = off. */
  detail: number;
  /** Scales the distance out to which the two sharpest terrain meshes and the sharp satellite photo are used (the scenery tier sets it; 1 = standard). */
  reach: number;
  /** How much of the sun's shading that is baked into the satellite photo is taken back out before the game lights the land: 0 = none, 1 = all of it. */
  delight: number;
  /** Build C2: how strongly the 20 m height detail shapes the lighting and the slope masks near the aircraft (0 = off, only the 64 m mesh). */
  fineRelief: number;
  /** Build C3: 1 draws the real ground material layers (world/mat/) near the aircraft, 0 keeps the photo-and-noise look. */
  materials: number;
  /** Build C4: the altitude in metres where snow half covers the ground (the season, `src/sim/season.ts`). */
  snowlineM: number;
  /** Build C4: how drab snow-free ground looks, 0 = the summer photo .. 1 = deep winter. */
  drab: number;
  /**
   * False leaves the material layers out of the terrain shader altogether. Default true, also under the WebGL2 fallback: the texture-array reads
   * three.js gets wrong there are written by hand (withArrayLayer in tsl/noiseNodes.ts).
   */
  materialsSupported: boolean;
  /**
   * True builds the ground shader without the parts Low has switched off (close-up materials, 20 m relief, wet reflections), so the graphics chip
   * does not carry code it never runs. Switching one of them on later builds the whole shader, once (setGround).
   */
  lean: boolean;
  /** Fine gullies in the light of steep slopes (tsl/erosionFilter.ts): built into the shader only where wanted, High and up. */
  erosion: boolean;
  /** The graphics chip reads BC7 pictures, so the ground materials are loaded in a quarter of the memory. */
  materialsCompressed: boolean;
  /** How far out the stones and cracks of the ground materials have real depth, in metres; 0 = off (groundRelief.ts). */
  reliefReachM: number;
  /** The ground shader draws the roads (roadMap.ts). Fixed when the terrain is made. */
  groundRoads: boolean;
  /** Adaptive 20 m / 40 m mountain sub-mesh density (`'off'` = 64 m base tile only, `'medium'` = 40 m, `'high'` = 20 m). */
  mountainMesh: 'off' | 'medium' | 'high';
  /** Stretches the distances where mountain patches switch from 20 to 40 to 80 m (`?lodnear=`, 1 = standard). */
  patchScale: number;
  /** Build C2b: draw the 10 m near mesh from world/d10/ where it exists (`?fine10=0` turns it off; High mountain mesh only). */
  fineMesh: boolean;
  /** Draw the whole country out to the horizon with a coarse far ring (`?farring=0` keeps the old 75 km edge). */
  farRing: boolean;
  /** Draw the dry ground of coastal and lake tiles with the lean land shader (waterCells.ts; `?drysplit=0`). */
  drySplit: boolean;
  /** Stretches the 10 m near distance (`?finenear=`, 1 = standard, 700 m). */
  fineScale: number;
  /** Compass direction and height of the sun in the satellite photos, degrees. */
  photoSun: readonly [number, number];
  /** Desert ground: see groundDetail.ts. */
  desert: boolean;
  /** Paving and buildings of the airfields: the ground is drawn level with the simulation's under them. */
  airfields?: LayoutIndex;
}

export interface TerrainStats {
  tilesVisible: number;
  trianglesBuilt: number;
  detailPhotos: number;
  /** Tiles drawn with the 20 m height detail (Build C2). */
  fineReliefTiles: number;
  /** The ground material pictures are in. A picture taken before that shows the plain photo ground. */
  materials: boolean;
  waiting: number;
}


/** Strength of the forward sheen on sunlit snow, and of the sparks from single grains (seen out to SNOW_GLITTER_M). */
const SNOW_SHEEN = 0.135;
const SNOW_GLITTER = 2.2;
const SNOW_GLITTER_M = 700;

// A tile that has been out of drawing range (75 km) by a quarter more is forgotten; it is cheap to make again if the aircraft returns.
/** A tile further out than its far-ring limit times this gives its memory back. */
const FAR_RELEASE_K = 1.3;
const DETAIL_PHOTO_MAX_LEVEL = 1;

/** Size of the satellite photo drawn for a tile in the level 2 band (16 to 40 km out): a quarter of the memory of the full 1536 px photo, 16.7 m a pixel. */
const MID_PHOTO_PX = 768;

async function photoTexture(bytes: Uint8Array, anisotropy: number, resizeTo = 0): Promise<Texture> {
  // Rows are stored north first; flipping while decoding puts north at the top of the texture (v = 1), the Three.js convention.
  // `resizeTo` decodes a smaller copy (the tile's UVs are fractions of the picture, so they stay right at any size).
  const bitmap = await createImageBitmap(
    new Blob([bytes as BlobPart], { type: 'image/webp' }),
    resizeTo > 0 ? { imageOrientation: 'flipY', resizeWidth: resizeTo, resizeHeight: resizeTo, resizeQuality: 'high' } : { imageOrientation: 'flipY' },
  );
  const tex = new Texture(bitmap);
  tex.flipY = false;
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

const MTN_SHADOW_DEBUG = typeof location !== 'undefined' && new URLSearchParams(location.search).get('mtnshadow') === 'debug';

export class WorldTerrain implements TerrainMeshSource {
  readonly group = new Group();
  /** Bumps whenever a tile mesh is built or a tile changes level of detail (the mountain-shadow height map redraws when it changes). */
  generation = 0;
  private sea: Mesh;
  private groundRoads: boolean;
  private photoSun: { x: number; y: number; z: number };
  private desert: boolean;
  private blankShore: DataTexture;
  private nodes = new Map<number, TileNode>();
  private blank: Texture;
  private anisotropy: number;
  /** The distance limit of each terrain mesh level, scaled by the scenery tier. */
  private limits: number[];
  private detailLoads = 0;
  private cameraPos = new Vector3();
  /** Decoded ground-cover maps of the tiles near the aircraft, by tile key (the tree planter reads these too). */
  readonly landFields = new Map<number, LandCoverField>();
  private noise: Texture;
  private groundNormal: Texture;
  private blankLand: DataTexture;
  private blankRelief: DataTexture;
  /** The same two stand-ins with smooth filtering, for the land shader. */
  private blankSmooth: DataTexture;
  private blankReliefSmooth: DataTexture;
  private reliefDecodes = 0;
  private meshJobsInFlight = 0;
  private ground: {
    uNoiseTex: ReturnType<typeof texture>;
    uGroundNrmTex: ReturnType<typeof texture>;
    uRelief: ReturnType<typeof uniform<number>>;
    uDetail: ReturnType<typeof uniform<number>>;
    uDelight: ReturnType<typeof uniform<number>>;
    uFineRelief: ReturnType<typeof uniform<number>>;
    /** 1 when the material array is loaded and switched on. */
    uMatOn: ReturnType<typeof uniform<number>>;
    uMatTex: ReturnType<typeof texture>;
    uMatSize: ReturnType<typeof uniform<number>>;
    uMatAvgMip: ReturnType<typeof uniform<number>>;
    uSnowline: ReturnType<typeof uniform<number>>;
    uDrab: ReturnType<typeof uniform<number>>;
    uReliefReach: ReturnType<typeof uniform<number>>;
  };
  private materialsWanted: boolean;
  private materialsSupported: boolean;
  private lean: boolean;
  private erosion: boolean;
  private mountainMesh: 'off' | 'medium' | 'high';
  private patchScale: number;
  /** The far ring (level 4, 1280 m mesh, overview photo) out to the horizon; `?farring=0` turns it off (the old 75 km edge). */
  private farRing: boolean;
  private farOn = false;
  private far: FarRing | null = null;
  private farKeys = new Map<number, number>();
  /** Build C2b: 10 m near mesh on (High mountain mesh and ?fine10 not 0) and its distance scale (?finenear=). */
  private fineMesh: boolean;
  private fineScale: number;
  private fineDecodes = 0;
  private materialsLoaded = false;
  private materialsAsked = false;
  private materialsAnisotropy: number;
  private materialsCompressed: boolean;
  /** Dry ground of coastal and lake tiles is drawn with the land shader (`?drysplit=0` turns it off). */
  private drySplit: boolean;
  private airfields?: LayoutIndex;
  private inlandMaterial: MeshPhysicalNodeMaterial;
  private coastalMaterial: MeshPhysicalNodeMaterial;

  constructor(private data: LoadedWorld, private sim: World, private ocean: Ocean, anisotropy = 8, ground: Partial<GroundSettings> = {}) {
    this.anisotropy = anisotropy;
    this.groundRoads = ground.groundRoads ?? false;
    this.photoSun = sunAt(ground.photoSun ?? NORTHERN_PHOTO_SUN);
    this.desert = ground.desert ?? false;
    this.mountainMesh = ground.mountainMesh ?? 'high';
    this.patchScale = Math.max(0.25, Math.min(4, ground.patchScale ?? 1)) || 1;
    this.fineMesh = (ground.fineMesh ?? true) && this.mountainMesh === 'high';
    this.fineScale = Math.max(0.25, Math.min(4, ground.fineScale ?? 1)) || 1;
    if (this.fineMesh) this.data.streamer.setFineRadius(FINE_RADIUS_M * Math.max(1, this.fineScale));
    this.limits = scaledTerrainLimits(TERRAIN_LIMIT_M, ground.reach ?? 1);
    this.farRing = ground.farRing ?? true;
    this.airfields = ground.airfields;
    this.drySplit = ground.drySplit ?? true;
    this.noise = groundNoiseTexture();
    this.groundNormal = groundNormalTexture();
    this.blankLand = new DataTexture(new Uint8Array([0]), 1, 1, RedFormat, UnsignedByteType);
    this.blankLand.needsUpdate = true;
    // Signed RGBA16F stand-in (nx=0, nz=0, erosion=0, height=0) with NearestFilter to keep WGSL samplerless textureLoad (16/16 limit).
    this.blankRelief = new DataTexture(new Uint16Array([0, 0, 0, 0]), 1, 1, RGBAFormat, HalfFloatType);
    this.blankRelief.minFilter = NearestFilter;
    this.blankRelief.magFilter = NearestFilter;
    this.blankRelief.generateMipmaps = false;
    this.blankRelief.needsUpdate = true;
    this.blankReliefSmooth = this.blankRelief.clone();
    this.blankReliefSmooth.minFilter = LinearFilter;
    this.blankReliefSmooth.magFilter = LinearFilter;
    this.blankReliefSmooth.needsUpdate = true;
    this.ground = {
      uNoiseTex: texture(this.noise),
      uGroundNrmTex: texture(this.groundNormal),
      uRelief: uniform(ground.relief ?? 0.7),
      uDetail: uniform(ground.detail ?? 1),
      uDelight: uniform(ground.delight ?? 0.85),
      uFineRelief: uniform(ground.fineRelief ?? 1),
      uMatOn: uniform(0),
      uSnowline: uniform(ground.snowlineM ?? 715),
      uDrab: uniform(ground.drab ?? 0),
      uReliefReach: uniform(ground.reliefReachM ?? 0),
      // The stand-in has the real array's shape (a 2D array texture with a sampler), so the shader never needs recompiling when it arrives.
      uMatTex: texture(placeholderMaterialArray()),
      uMatSize: uniform(1024),
      uMatAvgMip: uniform(9.0),
    };
    this.materialsWanted = (ground.materials ?? 1) > 0;
    this.materialsSupported = ground.materialsSupported ?? true;
    this.lean = ground.lean ?? false;
    this.erosion = ground.erosion ?? false;
    this.materialsAnisotropy = Math.min(anisotropy, 8);
    this.materialsCompressed = ground.materialsCompressed ?? false;
    if (this.materialsWanted) this.loadMaterials();
    // A 1x1 white texture stands in until a photo arrives, so the shader is compiled once with a texture slot and never again.
    this.blank = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.blank.colorSpace = SRGBColorSpace;
    this.blank.needsUpdate = true;
    this.blankSmooth = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.blankSmooth.colorSpace = SRGBColorSpace;
    this.blankSmooth.minFilter = LinearFilter;
    this.blankSmooth.magFilter = LinearFilter;
    this.blankSmooth.needsUpdate = true;

    this.blankShore = new DataTexture(new Uint8Array([255]), 1, 1, RedFormat, UnsignedByteType);
    this.blankShore.needsUpdate = true;

    // The sea: a flat sheet that follows the camera, drawn first and kept out of the depth buffer (see terrain.ts for why).
    this.sea = ocean.sheet();
    // A map cut out of a continent has land all round instead of sea (apron.ts).
    if (this.data.apron) void makeApron(this.data.apron, this.data.grid, (x, y) => this.sim.groundHeight(x, y), this.ground.uSnowline as unknown as TslVal).then((m) => this.group.add(m));
    else this.group.add(this.sea);
    this.inlandMaterial = this.makeSharedMaterial(false);
    this.coastalMaterial = this.makeSharedMaterial(true);
  }

  /** The photo materials, for things that stand on the ground and are made of the same stone. */
  get photoMaterials(): { texture: Texture; on: boolean } {
    return { texture: this.ground.uMatTex.value, on: Number(this.ground.uMatOn.value) > 0 };
  }

  /** Fetches the ground materials the first time they are wanted: they are the biggest thing the game loads, and Low never draws them. */
  private loadMaterials(): void {
    if (!this.materialsSupported || this.materialsAsked) return;
    this.materialsAsked = true;
    void loadMaterialArray(this.data.source, this.materialsAnisotropy, this.materialsCompressed).then((m) => {
      if (!m) return;
      this.ground.uMatTex.value = m.texture;
      this.ground.uMatSize.value = m.size;
      this.ground.uMatAvgMip.value = Math.max(0, Math.log2(m.size) - 1);
      this.materialsLoaded = true;
      this.ground.uMatOn.value = this.materialsWanted ? 1 : 0;
    }, () => undefined);
  }

  /** Change the relief shading or the close-up detail while running. */
  setGround(settings: Partial<GroundSettings>): void {
    if (settings.relief !== undefined) this.ground.uRelief.value = settings.relief;
    if (settings.detail !== undefined) this.ground.uDetail.value = settings.detail;
    if (settings.delight !== undefined) this.ground.uDelight.value = settings.delight;
    if (settings.fineRelief !== undefined) this.ground.uFineRelief.value = settings.fineRelief;
    if (settings.snowlineM !== undefined) this.ground.uSnowline.value = settings.snowlineM;
    if (settings.reliefReachM !== undefined) this.ground.uReliefReach.value = settings.reliefReachM;
    if (settings.drab !== undefined) this.ground.uDrab.value = settings.drab;
    if (settings.materials !== undefined) {
      this.materialsWanted = settings.materials > 0;
      if (this.materialsWanted) this.loadMaterials();
      this.ground.uMatOn.value = this.materialsWanted && this.materialsLoaded ? 1 : 0;
    }
    if (settings.mountainMesh !== undefined) this.mountainMesh = settings.mountainMesh;
    const erosion = settings.erosion ?? this.erosion;
    if ((settings.lean === false && this.lean) || erosion !== this.erosion) {
      if (settings.lean === false) this.lean = false;
      this.erosion = erosion;
      const old = [this.inlandMaterial, this.coastalMaterial];
      this.inlandMaterial = this.makeSharedMaterial(false);
      this.coastalMaterial = this.makeSharedMaterial(true);
      for (const node of this.nodes.values()) this.syncNodeMaterial(node);
      for (const m of old) m.dispose();
    }
  }

  private materialFor(node: TileNode): MeshPhysicalNodeMaterial {
    return tileNeedsWaterShader(this.data.shore.size, this.data.shore.has(node.key), node.uniformData.flags.z > 0.5)
      ? this.coastalMaterial
      : this.inlandMaterial;
  }

  private syncNodeMaterial(node: TileNode): void {
    // The whole mesh goes back to one shader first (always right, the water one just costs more), then splitDry() sorts it again.
    node.waterTable = null;
    const mat = this.materialFor(node);
    for (const list of [node.meshes, node.patches, node.children]) {
      for (const m of list) {
        if (!m) continue;
        m.geometry.clearGroups();
        m.material = mat;
        m.userData.split = false;
      }
    }
  }

  /**
   * Draws the dry triangles of coastal and lake tiles with the lean land shader (waterCells.ts), a mesh or two a frame. Far tiles (level 3 and up)
   * cover too few pixels to be worth the extra draw call.
   */
  private splitDry(budgetMs: number): void {
    if (!this.drySplit) return;
    const started = performance.now();
    for (const node of this.nodes.values()) {
      if (!node.group.visible || node.level > 2 || this.materialFor(node) !== this.coastalMaterial) continue;
      for (const list of [node.meshes, node.patches, node.children]) {
        for (const m of list) {
          if (!m || !m.visible || m.userData.split) continue;
          if (performance.now() - started > budgetMs) return;
          node.waterTable ??= waterTable(node.shore?.bytes ?? null, node.uniformData.flags.z > 0.5 ? this.landFields.get(node.key)?.bytes ?? null : null);
          const index = m.geometry.index!;
          const total = index.count;
          const dry = sortDryFirst(
            index.array as Uint16Array, m.geometry.getAttribute('position').array as Float32Array, m.geometry.getAttribute('aSea').array as Float32Array,
            node.waterTable, this.data.grid.tileM,
          );
          m.userData.split = true;
          if (dry === 0) continue;
          index.needsUpdate = true;
          if (dry === total) {
            m.material = this.inlandMaterial;
            continue;
          }
          m.geometry.addGroup(0, dry, 0);
          m.geometry.addGroup(dry, total - dry, 1);
          m.material = [this.inlandMaterial, this.coastalMaterial];
        }
      }
    }
  }

  private makeSharedMaterial(withWater: boolean): MeshPhysicalNodeMaterial {
    const material = new MeshPhysicalNodeMaterial({
      metalness: 0.0,
      roughness: 0.85,
      ior: 1.38,
      envMapIntensity: 0.85,
    });
    const half = this.data.grid.tileM / 2;
    // The land shader has samplers to spare, so there the graphics chip blends the photo and the relief itself: one read instead of eight and four.
    const smooth = !withWater;
    const blankPhoto = smooth ? this.blankSmooth : this.blank;
    const blankRelief = smooth ? this.blankReliefSmooth : this.blankRelief;
    const photoTexNode = texture(blankPhoto);
    const shoreTexNode = withWater ? texture(this.blankShore) : null;
    const landTexNode = texture(this.blankLand);
    const reliefTexNode = texture(blankRelief);
    const uFlags = uniform(new Vector4(0, 0, 0, 0));
    const uTileOriginKm = uniform(new Vector2(0, 0));
    const uNoiseOffUniforms = DETAIL_SCALES.map(() => uniform(new Vector2(0, 0)));

    uFlags.onObjectUpdate(({ object }: { object?: unknown }) => {
      const tile = (object as Mesh | undefined)?.userData?.tile as TileUniformData | undefined;
      if (!tile) return;
      photoTexNode.value = tile.photo;
      if (shoreTexNode) shoreTexNode.value = tile.shore;
      landTexNode.value = tile.land;
      reliefTexNode.value = tile.relief;
      uFlags.value.copy(tile.flags);
      uTileOriginKm.value.copy(tile.tileOriginKm);
      for (let k = 0; k < DETAIL_SCALES.length; k++) {
        uNoiseOffUniforms[k]!.value.copy(tile.noiseOff[k]!);
      }
    });

    // three.js looks at the texture in the slot when it builds the shader to choose between a sampler and plain texel reads, so a rebuild in flight
    // (a change in the graphics menu) must find the stand-ins there, not the last tile's picture: the water shader has no sampler left.
    const setup = material.setup.bind(material);
    material.setup = (builder) => {
      photoTexNode.value = blankPhoto;
      reliefTexNode.value = blankRelief;
      setup(builder);
    };

    const uHasShore = uFlags.x;
    const uHasLand = uFlags.y;
    const uHasLake = uFlags.z;
    const uHasRelief = uFlags.w;
    const uNoiseOffNodes = uNoiseOffUniforms as unknown as TslVal[];

    const aSea = attribute('aSea', 'float');
    const aNrm = attribute('aNrm', 'vec4');
    const tile = positionLocal.xz.toVar();
    // Zero-sampler arithmetic steep-rock crag micro-displacement on alpine rock slopes (>75 m ASL), zeroed at coasts, flat ground, towns, runways, and outer rims.
    const worldXZVert = uTileOriginKm.mul(1000.0).add(tile).toVar();
    const camDistVert = length(worldXZVert.sub(cameraPosition.xz)).toVar();
    const slopeVert = float(1.0).sub(clamp(aNrm.y, 0.0, 1.0)).toVar();
    const rimDistVert = min(float(half).sub(abs(tile.x)), float(half).sub(abs(tile.y))).toVar();
    const rimFadeVert = smoothstep(0.0, 320.0, rimDistVert).toVar();
    const cragDistFade = float(1.0).sub(smoothstep(5500.0, 14500.0, camDistVert)).toVar();
    const cragMask = smoothstep(0.14, 0.34, slopeVert)
      .mul(smoothstep(75.0, 165.0, positionLocal.y))
      .mul(float(1.0).sub(clamp(aSea, 0.0, 1.0)))
      .mul(rimFadeVert)
      .mul(cragDistFade)
      .mul(this.ground.uFineRelief as unknown as TslVal);
    const cragRidge = ridged2Node(worldXZVert.div(190.0)).sub(0.45);
    const cragFrac = gnoise2Node(worldXZVert.div(90.0)).sub(0.5);
    const cragDisp = this.lean ? float(0.0) : cragRidge.mul(2.8).add(cragFrac.mul(1.2)).mul(cragMask).toVar();
    // Distance blend of mountain patches (lod.ts PATCH_MORPH_*): slide each post onto the next coarser patch's surface before that swap.
    const aMorph = attribute('aMorph', 'vec2');
    const morphDist = length(vec3(worldXZVert.x, positionLocal.y, worldXZVert.y).sub(cameraPosition)).toVar();
    const morphEnd = max(aMorph.y, 1.0);
    const morphK = smoothstep(morphEnd.mul(PATCH_MORPH_START / PATCH_MORPH_END), morphEnd.add(1.0), morphDist).toVar();
    const morphY = positionLocal.y.add(aMorph.x.mul(morphK)).toVar();
    const dispPos = vec3(positionLocal.x, morphY.add(cragDisp), positionLocal.z).toVar();
    // Tile groups sit at y = 0, so dispPos.y is true uncurved altitude (keeps snowlines, glaciers, and hill shadows exact).
    const trueAlt = dispPos.y.toVarying('vTrueAlt');
    material.positionNode = applyPlanetCurvatureLocalNode(dispPos);
    const vOcRel = positionWorld.sub(cameraPosition).toVar();
    const viewDist = max(length(vOcRel), 1.0).toVar();
    const toCam = normalize(vOcRel.negate()).toVar();
    const oRel = vOcRel.xz.toVar();
    const oDx = dFdx(oRel).toVar();
    const oDy = dFdy(oRel).toVar();

    const nMesh = normalize(aNrm.xyz);
    const tileDx = dFdx(tile).mul(renderScaleUniforms.mip).toVar();
    const tileDy = dFdy(tile).mul(renderScaleUniforms.mip).toVar();
    const photoUv = uv().toVar();
    const photoUvDx = dFdx(photoUv).mul(renderScaleUniforms.mip).toVar();
    const photoUvDy = dFdy(photoUv).mul(renderScaleUniforms.mip).toVar();
    // Made inside the shader function (evalTerrain), never out here: three.js writes the starting value of a variable made outside again before every
    // read, so what the function had worked out was lost. That kept the 20 m normals and the hollowness out of the light until build erosion1.
    const makeGround = () => {
      const nGroundVar = nMesh.toVar();
      const hollowVar = float(0.0).toVar();

      const groundEval = createGroundDetailNode(this.data.grid.tileM, {
        uNoiseTex: this.ground.uNoiseTex,
        uGroundNrmTex: this.ground.uGroundNrmTex,
        uLandTex: landTexNode,
        uHasLand,
        uNoiseOff: uNoiseOffNodes,
        uTileOriginKm: uTileOriginKm as unknown as TslVal,
        uRelief: this.ground.uRelief as unknown as TslVal,
        uDetail: this.ground.uDetail as unknown as TslVal,
        vNrm: nGroundVar,
        vNrmBroad: nMesh,
        vErosion: hollowVar,
        uSnowline: this.ground.uSnowline as unknown as TslVal,
        uDrab: this.ground.uDrab as unknown as TslVal,
        desert: this.desert,
        tileDx,
        tileDy,
        ...(this.materialsSupported && !this.lean ? {
          uMatTex: this.ground.uMatTex,
          uMatOn: this.ground.uMatOn as unknown as TslVal,
          uMatSize: this.ground.uMatSize as unknown as TslVal,
          uMatAvgMip: this.ground.uMatAvgMip as unknown as TslVal,
          toCam,
          uReliefReach: this.ground.uReliefReach as unknown as TslVal,
        } : {}),
      });
      return { nGroundVar, hollowVar, groundEval };
    };
    const lakeNodes = withWater ? createLakeNodes(this.data.grid.tileM, landTexNode, this.ground.uNoiseTex, this.ocean.tsl) : null;

    const TerrainEvalStruct = struct(
      {
        albedo: 'vec3',
        normalW: 'vec3',
        roughness: 'float',
        specWeight: 'float',
        ao: 'float',
        emissive: 'vec3',
        sunVis: 'float',
        landMask: 'float',
        sunGain: 'float',
      },
      'TerrainEvalStruct',
    );

    const evalTerrain = Fn(() => {
      const { nGroundVar, hollowVar, groundEval } = makeGround();
      // The sea's own position and pixel spacing, worked out here, before any branch. Left to the first use, three.js filled the position in inside the land
      // branch only; where that branch begins, 75 m off the shore, neighbouring pixels then disagreed and a dashed white line ran along every coast.
      const seaRel = vOcRel.xz.toVar();
      const seaDx = dFdx(vOcRel.xz).toVar();
      const seaDy = dFdy(vOcRel.xz).toVar();
      const wpos = vec2(vOcRel.x, vOcRel.z.negate()).toVar();
      const worldY = trueAlt.toVar();
      const baseGroundSun = wxGroundSunVisNode(wpos, worldY).toVar();

      const shoreD = float(1000.0).toVar();
      const water = (withWater ? aSea : float(0.0)).toVar();
      const wetLand = float(0.0).toVar();
      const hasShoreMask = withWater ? step(0.5, uHasShore).toVar() : float(0.0);
      if (withWater && shoreTexNode) {
        // Inland tiles skip the 4-tap shore map read; coastal tiles use derivative-free screen-space AA width for WGSL uniformity.
        If(uHasShore.greaterThan(0.5), () => {
          const suv = tile.add(half).div(SHORE_POST_M).add(0.5).div(SHORE_POSTS);
          const shoreRaw = texBilinearLod0(shoreTexNode, suv, SHORE_POSTS).r.mul(255.0).sub(60.0).toVar();
          const aaShore = clamp(max(length(tileDx), length(tileDy)), 0.35, 80.0).toVar();
          shoreD.assign(shoreRaw);
          // The map ends 60 m inland: without the second factor all dry ground of a coastal tile was up to 4 percent water when seen from far away.
          water.assign(smoothstep(aaShore.negate(), aaShore, shoreRaw).mul(smoothstep(-60.0, -46.0, shoreRaw)));
          wetLand.assign(float(1.0).sub(smoothstep(4.0, 22.0, shoreRaw.negate())).mul(step(shoreRaw, 0.0)));
        });
      }

      const landAlbedo = vec3(0.0).toVar();
      const landNormalW = nMesh.toVar();
      const landRoughness = float(1.0).toVar();
      const landSpec = float(0.0).toVar();
      const gullyShade = float(1.0).toVar();
      const snowLight = float(0.0).toVar();
      const groundSun = baseGroundSun.toVar();
      const landExtraEmissive = vec3(0.0).toVar();
      const lakeW = float(0.0).toVar();
      const wetReflW = float(0.0).toVar();

      const evalLandBody = () => {
        const fineW = step(0.5, uHasRelief)
          .mul(this.ground.uFineRelief as unknown as TslVal)
          .mul(float(1.0).sub(smoothstep(18000.0, 28000.0, viewDist)))
          .toVar();
        const rPos = clamp(tile.add(half).div(DETAIL_STEP_M), 0.0, DETAIL_POSTS - 1).toVar();
        const reliefHeight = worldY.toVar();
        if (!this.lean) {
          If(fineW.greaterThan(0.005), () => {
            const rBase = floor(rPos).toVar();
            const rFr = rPos.sub(rBase).toVar();
            const reliefAt = (dx: number, dz: number): TslVal =>
              texSampleLod(reliefTexNode, min(rBase.add(vec2(dx, dz)), vec2(DETAIL_POSTS - 1)).add(0.5).div(DETAIL_POSTS), 0);
            const reliefTexel = (smooth
              ? texSampleLod(reliefTexNode, rPos.add(0.5).div(DETAIL_POSTS), 0)
              : mix(mix(reliefAt(0, 0), reliefAt(1, 0), rFr.x), mix(reliefAt(0, 1), reliefAt(1, 1), rFr.x), rFr.y)).toVar();
            const rxz = reliefTexel.rg.toVar();
            const nFine = vec3(rxz.x, sqrt(max(float(1.0).sub(dot(rxz, rxz)), 0.0)), rxz.y);
            nGroundVar.assign(normalize(mix(nMesh, nFine, fineW)));
            const hollow = reliefTexel.b.toVar();
            hollowVar.assign(hollow.mul(fineW));
            reliefHeight.assign(reliefTexel.a);
            gullyShade.assign(clamp(
              float(1.0).sub(clamp(hollow, 0.0, 1.0).mul(0.54).mul(fineW)).add(clamp(hollow.negate(), 0.0, 1.0).mul(0.08).mul(fineW)),
              0.42,
              1.08,
            ));
          });
        }

        // Fine gullies on steep slopes, in the light only (tsl/erosionFilter.ts). The rock, the snow line and the photo keep the measured slope.
        const gullyTilt = vec3(0.0).toVar();
        if (this.erosion) {
          const pxM = sqrt(length(tileDx).mul(length(tileDy))).mul(1.25);
          const er = erodedNormal(EROSION, tile.add(uTileOriginKm.mul(1000.0)), nGroundVar, pxM, float(1.0).sub(water).mul(mix(0.6, 1.0, smoothstep(300.0, 1600.0, viewDist))));
          gullyTilt.assign(er.normal.sub(nGroundVar));
          hollowVar.subAssign(er.ridge.mul(0.35));
          gullyShade.mulAssign(clamp(float(1.0).add(er.ridge.mul(0.3)), 0.6, 1.1));
        }

        let lakeCov: TslVal = float(0.0);
        let edgeWet: TslVal = float(0.0);
        if (withWater && lakeNodes) {
          const cover = lakeNodes.lakeCoverNode(tile).mul(step(0.5, uHasLake)).toVar();
          // On a coastal tile the ground-cover map calls a strip above the water's edge "water" too. That is the beach between the tides, so it is wet sand.
          // It used to be drawn as a lake: in winter it froze over, and a mirror-like white rim of lake ice lay along most of the coast.
          const tideFlat = smoothstep(0.35, 0.65, cover).mul(smoothstep(-45.0, -12.0, shoreD)).mul(hasShoreMask);
          lakeCov = cover.mul(float(1.0).sub(hasShoreMask)).toVar();
          const lakeRimWet = smoothstep(0.08, 0.36, lakeCov)
            .mul(float(1.0).sub(smoothstep(0.38, 0.62, lakeCov)))
            .mul(float(1.0).sub(water))
            .mul(float(1.0).sub(climateTslUniforms.lakeFreeze.mul(0.92)))
            .toVar();
          edgeWet = max(max(wetLand, tideFlat), lakeRimWet.mul(0.85)).toVar();
          lakeW.assign(smoothstep(0.35, 0.65, lakeCov).mul(float(1.0).sub(water)));
        }

        const photoStored = (smooth ? texTrilinear : texTrilinearNoSampler)(photoTexNode, photoUv, photoUvDx, photoUvDy).rgb;
        const photoRaw = this.desert ? desertWarm(photoStored) : photoStored;
        const acqShade = clamp(dot(nGroundVar, vec3(this.photoSun.x, this.photoSun.y, this.photoSun.z)), 0.0, 1.0).mul(1.0 - ACQ_SKY).add(ACQ_SKY);
        const acqFlat = this.photoSun.y * (1.0 - ACQ_SKY) + ACQ_SKY;
        const delightGain = mix(float(1.0), clamp(float(acqFlat).div(acqShade), 0.6, 1.7), this.ground.uDelight as unknown as TslVal);
        const photoCol = photoRaw.mul(delightGain).toVar();

        const gdLand = groundEval(photoCol, tile, viewDist, edgeWet, worldY);
        const gd = this.groundRoads
          ? { ...gdLand, ...applyRoads(gdLand, oRel, tile.add(uTileOriginKm.mul(1000.0)), tileDx, tileDy, nGroundVar, this.ground.uNoiseTex) }
          : gdLand;
        groundSun.mulAssign(gd.reliefSun);
        const wettedAlbedo = withWater
          ? mix(gd.albedo, max(gd.albedo.mul(vec3(0.79, 0.81, 0.83)), vec3(0.18, 0.17, 0.15)), wetLand.mul(0.75))
          : gd.albedo;
        // Shade is lit by the blue sky already (the hemisphere light), so snow gets only a slight extra tint and darkening here. The ground's own shade tint
        // and a second blue tint used to be multiplied on top of that, which turned shadows on snow bright cobalt.
        const shadeTint = mix(wxCloudShadowTintNode(groundSun), mix(vec3(0.90, 0.94, 1.0), vec3(1.0), groundSun), gd.snowMask);
        landAlbedo.assign(wettedAlbedo.mul(shadeTint));
        snowLight.assign(gd.snowMask);
        landNormalW.assign(this.erosion ? normalize(gd.normalW.add(gullyTilt)) : gd.normalW);
        landRoughness.assign(gd.roughness);
        landSpec.assign(gd.specWeight);

        // Mid-range wind-sculpted sastrugi facets & albedo modulation on snow-covered terrain (0 extra samplers)
        const sasWeight = gd.snowMask.mul(smoothstep(25.0, 90.0, viewDist)).mul(float(1.0).sub(smoothstep(2200.0, 6000.0, viewDist))).toVar();
        If(sasWeight.greaterThan(0.02), () => {
          const wPos = tile.add(uTileOriginKm.mul(1000.0));
          const sUv = vec2(wPos.x.mul(0.85).add(wPos.y.mul(0.52)), wPos.y.mul(0.85).sub(wPos.x.mul(0.52))).mul(0.032);
          const sasA = ridged2Node(sUv);
          const sasB = ridged2Node(sUv.mul(2.1).add(vec2(13.7, 7.1)));
          const sasDiff = sasA.sub(sasB).mul(sasWeight);
          landNormalW.assign(normalize(landNormalW.add(vec3(sasDiff.mul(0.065), 0.0, sasDiff.mul(0.04)))));
          landAlbedo.mulAssign(float(1.0).add(sasA.sub(0.5).mul(0.08).mul(sasWeight)));
        });

        const waterMaskInner = withWater ? clamp(water.add(lakeW), 0.0, 1.0) : float(0.0);
        const landMaskInner = float(1.0).sub(waterMaskInner);
        const wetRefl = (this.lean ? vec4(0.0) : wetGroundReflection(vOcRel, gd.normalW, gd.wetMirror.mul(landMaskInner))).toVar();
        wetReflW.assign(wetRefl.w);

        const mieDist = smoothstep(4000.0, 46000.0, viewDist);
        const sunAlign = pow(max(dot(vOcRel.div(viewDist), normalize(atmoUniforms.sunDir)), 0.0), 5.0);
        const mieExtraWeight = float(1.0).sub(atmoUniforms.skyMatch.mul(0.65));
        const mieInscatter = atmoUniforms.sunTint.mul(mieDist.mul(sunAlign).mul(0.22).mul(wxTslUniforms.light.y)).mul(mix(0.35, 1.0, groundSun)).mul(mieExtraWeight);
        // Bright snow & ice packs scatter noticeably more ambient sky light than dark rock/vegetation; preserve readable twilight relief at dusk
        const snowBounceBoost = float(1.0).add(gd.snowMask.mul(0.95));
        const ambLightScale = max(wxTslUniforms.light.y, atmoUniforms.skyLight.y.mul(0.32).add(atmoUniforms.skyLight.z.mul(0.06)));
        const ambFloor = mix(float(0.045), float(0.085), atmoUniforms.skyLight.y);
        const groundAmbientBounce = landAlbedo.mul(wxTslUniforms.amb).mul(ambLightScale).mul(ambFloor).mul(snowBounceBoost).mul(mix(0.30, 1.0, groundSun));
        landExtraEmissive.assign(mieInscatter.add(groundAmbientBounce).mul(landMaskInner).add(wetRefl.xyz));

        // Subsurface blue-cyan arctic scattering inside shadowed snow troughs
        const sunD = normalize(atmoUniforms.sunDir);
        const nlSnow = clamp(dot(landNormalW, sunD), 0.0, 1.0);
        const snowSss = pow(float(1.0).sub(nlSnow), 2.0)
          .mul(gd.snowMask)
          .mul(float(1.0).sub(groundSun))
          .mul(landMaskInner)
          .mul(wxTslUniforms.light.y)
          .mul(0.11);
        landExtraEmissive.addAssign(vec3(0.45, 0.72, 1.0).mul(snowSss));

        // Sunlight on snow. Ice grains throw light forward, so snow seen towards a low sun has a bright sheen that a matt white surface lacks, and close by,
        // single grains that happen to face the right way flash like sparks. Both need direct sun, so neither shows in a cloud's or a hill's shadow.
        If(gd.snowMask.greaterThan(0.05).and(groundSun.greaterThan(0.05)).and(viewDist.lessThan(30000.0)), () => {
          const viewD = vOcRel.div(viewDist);
          const nl = clamp(dot(landNormalW, sunD), 0.0, 1.0);
          const graze = float(1.0).sub(clamp(dot(landNormalW, toCam), 0.0, 1.0));
          const fwd = clamp(dot(viewD, sunD).mul(0.5).add(0.5), 0.0, 1.0);
          const sunOnSnow = atmoUniforms.sunTint.mul(atmoUniforms.sunStrength).mul(wxTslUniforms.light.y).mul(groundSun).mul(gd.snowMask).mul(landMaskInner).toVar();
          landExtraEmissive.addAssign(sunOnSnow.mul(pow(fwd, 6.0).mul(graze.mul(graze)).mul(nl).mul(SNOW_SHEEN)).mul(float(1.0).sub(smoothstep(12000.0, 30000.0, viewDist))));
          If(viewDist.lessThan(SNOW_GLITTER_M), () => {
            // Cells one to two pixels across at any distance (whole powers of two, so they stay put on the ground), each with one randomly tilted grain.
            const px = sqrt(length(tileDx).mul(length(tileDy))).mul(2.2);
            const cell = pow(2.0, floor(log2(clamp(px, 0.02, 8.0))));
            const at = tile.add(half).div(cell).toVar();
            const id = floor(at).toVar();
            const dot2 = float(1.0).sub(smoothstep(0.15, 0.5, length(at.sub(id).sub(0.5))));
            // The hash loses its randomness on large inputs, so the cell number wraps every 4096 cells.
            const h = hash22Node(id.sub(floor(id.div(4096.0)).mul(4096.0))).sub(0.5);
            const grainN = normalize(landNormalW.add(vec3(h.x, 0.0, h.y).mul(1.1)));
            const halfV = normalize(toCam.add(sunD));
            const spark = smoothstep(0.9965, 0.9995, dot(grainN, halfV));
            landExtraEmissive.addAssign(sunOnSnow.mul(spark).mul(dot2).mul(SNOW_GLITTER).mul(float(1.0).sub(smoothstep(SNOW_GLITTER_M * 0.4, SNOW_GLITTER_M, viewDist))));
          });
        });

        if (withWater && lakeNodes) {
          If(lakeW.greaterThan(0.003), () => {
            const lakeCol = lakeNodes.lakeColourNode(
              photoCol,
              wpos,
              vec2(oDx.x, oDx.y.negate()),
              vec2(oDy.x, oDy.y.negate()),
              toCam,
              groundSun,
              lakeCov,
              vOcRel,
            );
            landExtraEmissive.addAssign(lakeCol.mul(lakeW));
          });
        }
      };

      if (withWater) {
        // Open ocean beyond 75 m from shore skips the entire land shader (relief, 8-tap trilinear photo, hex noise, material array).
        const needLand = water.lessThan(0.998).or(shoreD.lessThan(75.0)).toVar();
        If(needLand, evalLandBody);
      } else {
        // Wrapped in an always-true If on purpose: called bare at the top of the Fn, this land body compiled but drew black ground
        // (the far, inland tiles went dark with a hard edge where the coastal shader's tiles ended). Inside an If it works.
        If(float(1.0).greaterThan(0.5), evalLandBody);
      }

      const waterMask = withWater ? clamp(water.add(lakeW), 0.0, 1.0).toVar() : float(0.0);
      const landMask = float(1.0).sub(waterMask).toVar();
      // Built in only with `?mtnshadow=debug`: it reads the mountain-shadow map a second time.
      const outColor = MTN_SHADOW_DEBUG
        ? mix(
          landAlbedo.mul(landMask),
          mix(vec3(0.85, 0.05, 0.05), vec3(0.9, 0.9, 0.8), horizonVisNode(wpos, worldY)).mul(landMask),
          horizonUniforms.debug,
        )
        : landAlbedo.mul(landMask);
      const outRoughness = mix(landRoughness, float(1.0), waterMask);
      const outSpecWeight = landSpec.mul(landMask).mul(float(1.0).sub(wetReflW.mul(0.6)));
      const outAo = landMask.mul(gullyShade).mul(mix(1.0, SNOW_SKY_GAIN, snowLight));
      const outNormalW = normalize(mix(landNormalW, vec3(0.0, 1.0, 0.0), waterMask));
      const outEmissive = landExtraEmissive.toVar();
      if (withWater) {
        If(water.greaterThan(0.002), () => {
          // The bed that shows through the shallows is dark volcanic sand: the snow on the beach does not go on under water, where it looked like a rim of ice.
          const shoreBed = landAlbedo.mul(min(float(1.0), float(0.11).div(max(max(landAlbedo.r, landAlbedo.g), 0.02))));
          // Only at the very edge does the bed look like the beach. Further out it is the same sand everywhere: what the maps say lies there (snow, grass, lava)
          // changes in straight lines, which showed through the water as an edge between light and dark.
          const bed = mix(shoreBed, vec3(0.085, 0.085, 0.078), smoothstep(0.0, 9.0, shoreD));
          const shallowEstimate = bed.mul(wxTslUniforms.grade).mul(mix(0.45, 1.0, groundSun));
          outEmissive.addAssign(this.ocean.tsl.oceanColor(seaRel, seaDx, seaDy, toCam, shoreD, shallowEstimate).mul(water));
        });
      }
      return TerrainEvalStruct(outColor, outNormalW, outRoughness, outSpecWeight, outAo, outEmissive, groundSun, landMask, mix(float(1.0), float(SNOW_SUN_GAIN), snowLight));
    });

    const terrRes = (evalTerrain() as unknown as ReturnType<typeof vec4>).toVar();
    const terrFields = terrRes as unknown as { get(k: string): TslVal };
    material.colorNode = terrFields.get('albedo');
    material.roughnessNode = terrFields.get('roughness');
    material.specularIntensityNode = terrFields.get('specWeight');
    material.aoNode = terrFields.get('ao');
    material.normalNode = transformNormalToView(terrFields.get('normalW'));
    material.receivedShadowNode = Fn(([shadow]: [TslVal]) => shadow.mul(mix(0.06, 1.0, terrFields.get('sunVis'))).mul(terrFields.get('landMask')).mul(terrFields.get('sunGain'))) as never;
    material.emissiveNode = terrFields.get('emissive');

    return material;
  }

  private create(tx: number, ty: number, key: number): TileNode {
    const g = this.data.grid;
    const group = new Group();
    group.position.set(g.centreX(tx), 0, -g.centreY(ty));
    group.visible = false;
    this.group.add(group);
    const offsets = DETAIL_SCALES.map((_, k) => {
      const [u, v] = noiseOffset(k, g.centreX(tx), -g.centreY(ty));
      return new Vector2(u, v);
    });
    const uniformData: TileUniformData = {
      photo: this.blank,
      shore: this.blankShore,
      land: this.blankLand,
      relief: this.blankRelief,
      flags: new Vector4(0, 0, 0, 0),
      tileOriginKm: new Vector2(g.centreX(tx) / 1000, -g.centreY(ty) / 1000),
      noiseOff: offsets,
    };
    const node: TileNode = {
      tx, ty, key, group, meshes: new Array<Mesh | null>(TERRAIN_LEVELS).fill(null), level: -1, uniformData,
      overview: null, overviewPending: false, detail: null, detailPx: -1, detailPending: false,
      shore: null, shorePending: false, shoreTexture: null, waterTable: null,
      landTexture: null, landPending: false,
      reliefTexture: null, reliefPending: false,
      detailHeights: null, reliefSpanM: 0, isMountain: false,
      patches: new Array<Mesh | null>(PATCH_GRID * PATCH_GRID).fill(null), patchStride: new Array<number>(PATCH_GRID * PATCH_GRID).fill(0),
      patchWant: new Array<number>(PATCH_GRID * PATCH_GRID).fill(0), patchPending: new Array<number>(PATCH_GRID * PATCH_GRID).fill(0),
      patchHeights: null, patchTag: 0,
      fineHeights: null, finePending: false, patchSplit: new Array<boolean>(PATCH_GRID * PATCH_GRID).fill(false),
      children: new Array<Mesh | null>(PATCH_GRID * PATCH_GRID * 4).fill(null), childM: new Array<number>(PATCH_GRID * PATCH_GRID * 4).fill(0),
      childWant: new Array<number>(PATCH_GRID * PATCH_GRID * 4).fill(0), childPending: new Array<number>(PATCH_GRID * PATCH_GRID * 4).fill(0),
      meshPending: new Array<boolean>(TERRAIN_LEVELS).fill(false),
    };
    this.nodes.set(key, node);
    return node;
  }

  private release(node: TileNode): void {
    for (const m of node.meshes) if (m) m.geometry.dispose();
    this.dropPatches(node);
    node.detailHeights = null;
    node.fineHeights = null;
    node.overview?.dispose();
    node.detail?.dispose();
    node.shoreTexture?.dispose();
    node.landTexture?.dispose();
    node.reliefTexture?.dispose();
    this.landFields.delete(node.key);
    this.group.remove(node.group);
    this.nodes.delete(node.key);
  }

  private startOverview(node: TileNode): void {
    const bytes = this.data.overview.get(node.key);
    if (!bytes || node.overviewPending || node.overview) return;
    node.overviewPending = true;
    void photoTexture(bytes, 4).then((t) => {
      node.overview = t;
      node.overviewPending = false;
    });
  }

  /** Unpacks the tile's shoreline map (if it has one) and hands it to the shader. Meshes for the tile wait for it. */
  private startShore(node: TileNode): void {
    const packed = this.data.shore.get(node.key);
    if (!packed || node.shore || node.shorePending) return;
    node.shorePending = true;
    void decodeShore(packed).then((field) => {
      node.shorePending = false;
      if (this.nodes.get(node.key) !== node) return;
      const tex = new DataTexture(field.bytes, SHORE_POSTS, SHORE_POSTS, RedFormat, UnsignedByteType);
      tex.unpackAlignment = 1; // 801 bytes per row is not a multiple of 4
      tex.wrapS = ClampToEdgeWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      tex.minFilter = LinearFilter;
      tex.magFilter = LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      node.shore = field;
      node.shoreTexture = tex;
      node.uniformData.shore = tex;
      node.uniformData.flags.x = 1;
      this.syncNodeMaterial(node);
    });
  }

  /** Unpacks the tile's ground-cover map when the streamer has it, and hands it to the shader; gives it back when the streamer drops it. */
  private syncLand(node: TileNode): void {
    const packed = this.data.streamer.landcover.get(node.key);
    if (!packed) {
      if (node.landTexture) {
        node.landTexture.dispose();
        node.landTexture = null;
        node.uniformData.land = this.blankLand;
        node.uniformData.flags.y = 0;
        node.uniformData.flags.z = 0;
        this.landFields.delete(node.key);
        this.syncNodeMaterial(node);
      }
      return;
    }
    if (node.landTexture || node.landPending) return;
    node.landPending = true;
    void decodeLandCover(packed).then((field) => {
      node.landPending = false;
      if (this.nodes.get(node.key) !== node || !this.data.streamer.landcover.has(node.key)) return;
      const tex = new DataTexture(field.bytes, LC_CELLS, LC_CELLS, RedFormat, UnsignedByteType);
      tex.unpackAlignment = 1;
      tex.wrapS = ClampToEdgeWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      tex.minFilter = NearestFilter;
      tex.magFilter = NearestFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      node.landTexture = tex;
      node.uniformData.land = tex;
      node.uniformData.flags.y = 1;
      node.uniformData.flags.z = hasInlandWater(field) ? 1 : 0;
      this.landFields.set(node.key, field);
      this.syncNodeMaterial(node);
    }, () => {
      node.landPending = false;
    });
  }

  /** Turns the tile's 20 m heights into its `RGBA16F` relief texture (normals + erosion + heightM) off the main thread; frees it when dropped. */
  private syncRelief(node: TileNode): void {
    const packed = this.data.streamer.detail.get(node.key);
    if (!packed) {
      if (node.reliefTexture || node.detailHeights) {
        node.reliefTexture?.dispose();
        node.reliefTexture = null;
        node.detailHeights = null;
        node.patchHeights = null;
        node.reliefSpanM = 0;
        node.isMountain = false;
        this.dropPatches(node);
        node.uniformData.relief = this.blankRelief;
        node.uniformData.flags.w = 0;
      }
      return;
    }
    // Low's shader never reads the relief picture, so there only the heights are kept; leaving Low makes the pictures then.
    if (node.reliefTexture || (this.lean && node.detailHeights) || node.reliefPending || this.reliefDecodes >= 2 || node.level > 2) return;
    node.reliefPending = true;
    this.reliefDecodes++;
    void decodeDetailReliefAsync(packed, this.data.grid.index).then(({ heights, halfRgba }) => {
      this.reliefDecodes--;
      node.reliefPending = false;
      if (this.nodes.get(node.key) !== node || !this.data.streamer.detail.has(node.key)) return;
      let minH = Infinity;
      let maxH = -Infinity;
      for (let i = 0; i < heights.length; i += 4) {
        const v = heights[i]!;
        if (v < minH) minH = v;
        if (v > maxH) maxH = v;
      }
      this.levelAirfields(node, heights, DETAIL_POSTS, DETAIL_STEP_M);
      node.detailHeights = heights;
      node.patchHeights = patchHeightRanges(heights);
      node.reliefSpanM = maxH - minH;
      node.isMountain = node.reliefSpanM >= MOUNTAIN_RELIEF_THRESHOLD_M;
      if (this.lean) return;
      const tex = new DataTexture(halfRgba, DETAIL_POSTS, DETAIL_POSTS, RGBAFormat, HalfFloatType);
      dropAfterUpload(tex);
      tex.wrapS = ClampToEdgeWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      // The land shader reads it smoothly. The water shader blends by hand: it was built with a stand-in with nearest filtering, so its reads are
      // plain texel reads that need no sampler (it is at WebGPU's 16).
      tex.minFilter = LinearFilter;
      tex.magFilter = LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      node.reliefTexture = tex;
      node.uniformData.relief = tex;
      node.uniformData.flags.w = 1;
    }, () => {
      this.reliefDecodes--;
      node.reliefPending = false;
    });
  }

  /** The photo size a tile at its current level should have: full for the two sharpest levels, a mid size for the next, none beyond (the small overview photo covers it). 0 = full. */
  private wantedPhotoPx(node: TileNode): number {
    if (node.level <= DETAIL_PHOTO_MAX_LEVEL) return 0;
    if (node.level === DETAIL_PHOTO_MAX_LEVEL + 1) return MID_PHOTO_PX;
    return -1;
  }

  private startDetail(node: TileNode): void {
    const want = this.wantedPhotoPx(node);
    if (want < 0) return;
    const bytes = this.data.streamer.imagery.get(node.key);
    if (!bytes || node.detailPending || this.detailLoads >= 2) return;
    // Already has the right size (or, for a tile that just moved out to the mid band, keeps its sharp photo until it is well out: see update()).
    if (node.detail && (node.detailPx === want || (want === MID_PHOTO_PX && node.detailPx === 0))) return;
    node.detailPending = true;
    this.detailLoads++;
    void photoTexture(bytes, this.anisotropy, want).then((t) => {
      this.detailLoads--;
      node.detailPending = false;
      if (this.nodes.get(node.key) !== node || node.level < 0 || this.wantedPhotoPx(node) < 0) {
        t.dispose();
        return;
      }
      node.detail?.dispose();
      node.detail = t;
      node.detailPx = want;
    });
  }

  private makeMeshFromData(node: TileNode, mesh: ReturnType<typeof buildTileMesh>, morphEndM = 0): Mesh {
    const geo = new BufferGeometry();
    // (height offset onto the next coarser patch, distance where that blend is complete); zero on whole-tile meshes, which never morph.
    const count = mesh.positions.length / 3;
    const morph = new Float32Array(count * 2);
    if (mesh.morph && morphEndM > 0) {
      for (let i = 0; i < count; i++) {
        morph[i * 2] = mesh.morph[i]!;
        morph[i * 2 + 1] = morphEndM;
      }
    }
    geo.setAttribute('aMorph', new BufferAttribute(morph, 2));
    geo.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geo.setAttribute('uv', new BufferAttribute(mesh.uvs, 2));
    geo.setAttribute('aSea', new BufferAttribute(mesh.sea, 1));
    geo.setAttribute('aNrm', new BufferAttribute(mesh.normals, 4, true));
    geo.setIndex(new BufferAttribute(mesh.indices, 1));
    geo.computeBoundingSphere();
    const m = new Mesh(geo, this.materialFor(node));
    m.userData.tile = node.uniformData;
    m.receiveShadow = true;
    m.visible = false;
    node.group.add(m);
    this.generation++;
    return m;
  }

  /** Takes the survey's bumps out of the ground under paving and airfield buildings. */
  private levelAirfields(node: TileNode, heights: Float32Array, posts: number, stepM: number): void {
    const g = this.data.grid;
    this.airfields?.level(heights, posts, stepM, g.west(node.tx), g.north(node.ty), (x, y) => this.sim.groundHeight(x, y));
  }

  /** Decodes the tile's 10 m near heights while it is a level 0 patch tile and the streamer has them; forgets them otherwise. */
  private syncFine(node: TileNode): void {
    const packed = this.fineMesh && node.level === 0 && this.usesPatches(node) ? this.data.streamer.fine.get(node.key) : undefined;
    if (!packed) {
      if (node.fineHeights) {
        node.fineHeights = null;
        let any = false;
        for (let qi = 0; qi < node.patchSplit.length; qi++) if (this.dropChildren(node, qi)) any = true;
        if (any) this.generation++;
      }
      return;
    }
    if (node.fineHeights || node.finePending || this.fineDecodes >= 1) return;
    node.finePending = true;
    this.fineDecodes++;
    void decodeFineHeights(packed, this.data.grid.index).then((h) => {
      this.fineDecodes--;
      node.finePending = false;
      if (this.nodes.get(node.key) !== node || !this.data.streamer.fine.has(node.key)) return;
      this.levelAirfields(node, h, FINE_POSTS, FINE_STEP_M);
      node.fineHeights = h;
    }, () => {
      this.fineDecodes--;
      node.finePending = false;
    });
  }

  /** The spacing (metres) of the heights a tile's close-up mountain patches are drawn from: 10 or 20, or 0 when it is drawn from the simulation's own 64 m heights. */
  drawnSpacing(key: number): 0 | 10 | 20 {
    const node = this.nodes.get(key);
    if (!node || node.level !== 0 || !this.usesPatches(node) || (this.data.shore.has(node.key) && !node.shore)) return 0;
    return node.fineHeights ? 10 : 20;
  }

  /** The height the close-up ground is drawn at, or null where it is drawn from the simulation's own heights. */
  drawnHeight(x: number, y: number): number | null {
    const g = this.data.grid;
    const tx = g.tileX(x);
    const ty = g.tileY(y);
    const node = this.nodes.get(g.key(tx, ty));
    if (!node || this.drawnSpacing(node.key) === 0) return null;
    const step = node.fineHeights ? FINE_STEP_M : DETAIL_STEP_M;
    const posts = node.fineHeights ? FINE_POSTS : DETAIL_POSTS;
    const h = node.fineHeights ?? node.detailHeights!;
    const u = Math.min(Math.max((x - g.west(tx)) / step, 0), posts - 1.001);
    const v = Math.min(Math.max((g.north(ty) - y) / step, 0), posts - 1.001);
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    const blend = finePostBlend(g, tx, ty, h, (a, b) => this.sim.groundHeight(a, b), node.shore, node.fineHeights ? FINE_GRID : DETAIL_GRID);
    const at = (a: number, b: number): number => blend(a, b).h;
    return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
  }

  /**
   * The height of the close-up patch that is on screen at a spot, or null where none is. Unlike `drawnHeight`, which gives the finest heights
   * that are loaded, this is the surface as it is seen now, triangle by triangle: for what must not sink into it by a hand's breadth.
   * It changes as the camera comes and goes, so ask again every second or so.
   */
  shownHeight(x: number, y: number): number | null {
    const g = this.data.grid;
    const tx = g.tileX(x);
    const ty = g.tileY(y);
    const node = this.nodes.get(g.key(tx, ty));
    if (!node || node.level !== 0) return null;
    const east = Math.min(Math.max(x - g.west(tx), 0), g.tileM - 0.01);
    const south = Math.min(Math.max(g.north(ty) - y, 0), g.tileM - 0.01);
    let size = g.tileM / PATCH_GRID;
    const px = Math.floor(east / size);
    const py = Math.floor(south / size);
    const qi = py * PATCH_GRID + px;
    let mesh = node.patches[qi] ?? null;
    let step = DETAIL_STEP_M * node.patchStride[qi]!;
    let u = east - px * size;
    let v = south - py * size;
    if (!mesh?.visible) {
      size /= 2;
      const kx = Math.min(Math.floor(u / size), 1);
      const ky = Math.min(Math.floor(v / size), 1);
      const k = qi * 4 + ky * 2 + kx;
      mesh = node.children[k] ?? null;
      step = node.childM[k]!;
      u -= kx * size;
      v -= ky * size;
    }
    if (!mesh?.visible || step === 0) return null;
    const cells = Math.round(size / step);
    const c = Math.min(Math.floor(u / step), cells - 1);
    const r = Math.min(Math.floor(v / step), cells - 1);
    const fx = u / step - c;
    const fy = v / step - r;
    const pos = mesh.geometry.getAttribute('position');
    const at = (row: number, col: number): number => pos.getY(row * (cells + 1) + col);
    const nw = at(r, c);
    const ne = at(r, c + 1);
    const sw = at(r + 1, c);
    const se = at(r + 1, c + 1);
    // Each cell is cut along the diagonal with the smaller drop, as in buildMountainSubTileMesh.
    if (Math.abs(nw - se) < Math.abs(ne - sw)) return fx > fy ? nw + (ne - nw) * fx + (se - ne) * fy : nw + (se - sw) * fx + (sw - nw) * fy;
    return fx + fy <= 1 ? nw + (ne - nw) * fx + (sw - nw) * fy : se + (sw - se) * (1 - fx) + (ne - se) * (1 - fy);
  }

  /** Does this tile draw distance-based mountain patches when it is at level 0? */
  private usesPatches(node: TileNode): boolean {
    return this.mountainMesh !== 'off' && node.isMountain && node.reliefSpanM >= PATCH_MIN_RELIEF_M && node.detailHeights !== null && node.patchHeights !== null;
  }

  /** Every patch has a mesh, so the patches can replace the 64 m tile mesh. */
  private patchesReady(node: TileNode): boolean {
    return node.patches.every((m) => m !== null);
  }

  /** Throw away a tile's patches (it left level 0, lost its 20 m heights, or was released). */
  private dropPatches(node: TileNode): void {
    let any = false;
    for (let i = 0; i < node.patches.length; i++) {
      const m = node.patches[i];
      if (m) {
        m.geometry.dispose();
        node.group.remove(m);
        node.patches[i] = null;
        any = true;
      }
      node.patchStride[i] = 0;
      node.patchWant[i] = 0;
    }
    for (let qi = 0; qi < node.patchSplit.length; qi++) if (this.dropChildren(node, qi)) any = true;
    if (any) this.generation++;
    node.patchTag++;
  }

  /** Throw away one patch's 1.6 km children and unsplit it. Returns whether any mesh went. */
  private dropChildren(node: TileNode, qi: number): boolean {
    let any = false;
    for (let k = qi * 4; k < qi * 4 + 4; k++) {
      const m = node.children[k];
      if (m) {
        m.geometry.dispose();
        node.group.remove(m);
        node.children[k] = null;
        any = true;
      }
      node.childM[k] = 0;
      node.childWant[k] = 0;
    }
    node.patchSplit[qi] = false;
    return any;
  }

  private childrenReady(node: TileNode, qi: number): boolean {
    for (let k = qi * 4; k < qi * 4 + 4; k++) if (!node.children[k]) return false;
    return true;
  }

  /** Nearest 3D distance from the camera to child `k` (a 1.6 km quarter of a patch; heights from its parent patch). */
  private childDistance(node: TileNode, k: number, cx: number, cy: number, cz: number): number {
    const g = this.data.grid;
    const qi = k >> 2;
    const size = g.tileM / (PATCH_GRID * 2);
    const ix = (qi % PATCH_GRID) * 2 + (k & 1);
    const iy = Math.floor(qi / PATCH_GRID) * 2 + ((k >> 1) & 1);
    const west = g.west(node.tx) + ix * size;
    const north = g.north(node.ty) - iy * size;
    const dx = Math.max(west - cx, 0, cx - (west + size));
    const dy = Math.max(north - size - cy, 0, cy - north);
    const lo = node.patchHeights![qi * 2]!;
    const hi = node.patchHeights![qi * 2 + 1]!;
    const dz = Math.max(lo - cz, 0, cz - hi);
    return Math.hypot(dx, dy, dz);
  }

  /** Build child `k` at 10 m (from the near pack) or 20 m (from the detail tile). */
  private buildChild(node: TileNode, k: number, metres: 10 | 20): void {
    const src = metres === 10 ? node.fineHeights : node.detailHeights;
    if (!src) return;
    const qi = k >> 2;
    const ix = (qi % PATCH_GRID) * 2 + (k & 1);
    const iy = Math.floor(qi / PATCH_GRID) * 2 + ((k >> 1) & 1);
    const tag = node.patchTag;
    node.childPending[k] = metres;
    this.meshJobsInFlight++;
    void buildMountainSubTileMeshAsync(
      this.data.grid, node.tx, node.ty, src, 8, ix, iy, 1, (x, y) => this.sim.groundHeight(x, y), node.shore, metres === 10 ? FINE_GRID : DETAIL_GRID,
    ).then(
      (mesh) => {
        this.meshJobsInFlight--;
        node.childPending[k] = 0;
        if (this.nodes.get(node.key) !== node || node.patchTag !== tag || node.level !== 0 || !node.patchSplit[qi]) return;
        if (node.childWant[k] !== metres && node.children[k]) return;
        const old = node.children[k];
        // A 10 m child blends into its 20 m shape before FINE_LIMIT_M; a 20 m child into 40 m like any 20 m patch.
        const end = (metres === 10 ? FINE_LIMIT_M * this.fineScale : PATCH_LIMIT_M[0]! * this.patchScale) * PATCH_MORPH_END;
        const m = this.makeMeshFromData(node, mesh, end);
        m.visible = old ? old.visible : false;
        if (old) {
          old.geometry.dispose();
          node.group.remove(old);
        }
        node.children[k] = m;
        node.childM[k] = metres;
      },
      () => {
        this.meshJobsInFlight--;
        node.childPending[k] = 0;
      },
    );
  }

  /** Nearest 3D distance from the camera to patch `qi` of a tile (its square on the ground, between its lowest and highest point). */
  private patchDistance(node: TileNode, qi: number, cx: number, cy: number, cz: number): number {
    const g = this.data.grid;
    const size = g.tileM / PATCH_GRID;
    const west = g.west(node.tx) + (qi % PATCH_GRID) * size;
    const north = g.north(node.ty) - Math.floor(qi / PATCH_GRID) * size;
    const dx = Math.max(west - cx, 0, cx - (west + size));
    const dy = Math.max(north - size - cy, 0, cy - north);
    const lo = node.patchHeights![qi * 2]!;
    const hi = node.patchHeights![qi * 2 + 1]!;
    const dz = Math.max(lo - cz, 0, cz - hi);
    return Math.hypot(dx, dy, dz);
  }

  private buildPatch(node: TileNode, qi: number, stride: PatchStride): void {
    const h20 = node.detailHeights;
    if (!h20) return;
    const tag = node.patchTag;
    node.patchPending[qi] = stride;
    this.meshJobsInFlight++;
    void buildMountainSubTileMeshAsync(
      this.data.grid, node.tx, node.ty, h20, PATCH_GRID, qi % PATCH_GRID, Math.floor(qi / PATCH_GRID), stride,
      (x, y) => this.sim.groundHeight(x, y), node.shore,
    ).then(
      (mesh) => {
        this.meshJobsInFlight--;
        node.patchPending[qi] = 0;
        if (this.nodes.get(node.key) !== node || node.patchTag !== tag || node.level !== 0) return;
        // A patch whose wanted spacing changed while this was built still takes it if it has nothing yet (it is better than a hole).
        if (node.patchWant[qi] !== stride && node.patches[qi]) return;
        const old = node.patches[qi];
        const m = this.makeMeshFromData(node, mesh, patchSwitchDistance(stride, this.patchScale) * PATCH_MORPH_END);
        m.visible = old ? old.visible : false;
        if (old) {
          old.geometry.dispose();
          node.group.remove(old);
        }
        node.patches[qi] = m;
        node.patchStride[qi] = stride;
      },
      () => {
        this.meshJobsInFlight--;
        node.patchPending[qi] = 0;
      },
    );
  }

  private build(node: TileNode, level: number, maxInFlight: number): void {
    const g = this.data.grid;
    if (level >= 2) {
      const mesh = buildTileMesh(g, node.tx, node.ty, level, (x, y) => this.sim.groundHeight(x, y), node.shore);
      node.meshes[level] = this.makeMeshFromData(node, mesh);
      return;
    }
    if (node.meshPending[level] || this.meshJobsInFlight >= maxInFlight) return;
    node.meshPending[level] = true;
    this.meshJobsInFlight++;
    void buildTileMeshAsync(g, node.tx, node.ty, level, (x, y) => this.sim.groundHeight(x, y), node.shore).then(
      (mesh) => {
        this.meshJobsInFlight--;
        node.meshPending[level] = false;
        if (this.nodes.get(node.key) !== node || node.level < 0 || Math.abs(level - node.level) > 1 || node.meshes[level]) return;
        node.meshes[level] = this.makeMeshFromData(node, mesh);
      },
      () => {
        this.meshJobsInFlight--;
        node.meshPending[level] = false;
      },
    );
  }

  /** The tile meshes that are drawn right now (for the mountain-shadow height map). */
  visibleMeshes(): Mesh[] {
    this.group.updateMatrixWorld(true);
    const out: Mesh[] = [];
    for (const node of this.nodes.values()) {
      if (!node.group.visible) continue;
      for (const m of node.meshes) if (m && m.visible) out.push(m);
      for (const m of node.patches) if (m && m.visible) out.push(m);
      for (const m of node.children) if (m && m.visible) out.push(m);
    }
    return out;
  }

  /** Can this level be built yet? The two sharp levels need the fine height tile; the coarse ones never wait. A coastal tile also needs its shoreline map. */
  private canBuild(node: TileNode, level: number): boolean {
    if (this.data.shore.has(node.key) && !node.shore) return false;
    return level >= 2 || this.data.heights.has(node.tx, node.ty);
  }

  /** Call every frame with the camera position (three axes). `budgetMs` caps how much mesh building one frame may do. */
  update(camera: Vector3, budgetMs = 3): void {
    this.cameraPos.copy(camera);
    const cx = camera.x;
    const cy = -camera.z;
    // The far ring reaches the horizon, which from high up is much further out (only changes the limit, never what is built).
    // The far ring (farRing.ts) switches on above FAR_RING_MIN_ALT_M and off again only 400 m lower, so flying along that height does not
    // build and drop it over and over.
    if (this.farRing) this.farOn = camera.y >= FAR_RING_MIN_ALT_M || (this.farOn && camera.y > FAR_RING_MIN_ALT_M - 400);
    this.sea.position.set(cx, 0, camera.z);
    const started = performance.now();
    const g = this.data.grid;
    const wantBuild: Array<{ node: TileNode; level: number; d: number }> = [];
    const wantPatch: Array<{ node: TileNode; qi: number; stride: PatchStride; d: number }> = [];
    const wantChild: Array<{ node: TileNode; k: number; metres: 10 | 20; d: number }> = [];
    const cz = camera.y;

    for (const t of g.land.values()) {
      const key = g.key(t.tx, t.ty);
      const d = g.distanceToTile(t.tx, t.ty, cx, cy);
      let node = this.nodes.get(key);
      const level = terrainLevelFor(d, node?.level ?? -1, this.limits);
      if (level < 0) {
        if (node) {
          node.level = -1;
          node.group.visible = false;
          if (d > this.limits[this.limits.length - 1]! * FAR_RELEASE_K) this.release(node);
        }
        continue;
      }
      node ??= this.create(t.tx, t.ty, key);
      node.level = level;
      this.startOverview(node);
      this.startShore(node);
      this.syncLand(node);
      this.syncRelief(node);
      if (level <= DETAIL_PHOTO_MAX_LEVEL + 1) {
        // A tile that drifted out from the sharp band keeps its full photo until it is well out, then is redrawn at the mid size.
        if (level === DETAIL_PHOTO_MAX_LEVEL + 1 && node.detail && node.detailPx === 0 && d > this.limits[DETAIL_PHOTO_MAX_LEVEL]! * 1.4) node.detailPx = -2;
        this.startDetail(node);
      } else if (node.detail && d > this.limits[DETAIL_PHOTO_MAX_LEVEL + 1]! * 1.15) {
        node.detail.dispose();
        node.detail = null;
        node.detailPx = -1;
      }
      if (!node.meshes[level] && !node.meshPending[level]) {
        if (this.canBuild(node, level)) wantBuild.push({ node, level, d });
        // The sharp level waits for its fine height tile, which streams in a little behind the aircraft. Until it arrives show a coarse mesh,
        // so a tile that comes into range with nothing built (the start of a flight, or a longer scenery reach) is never a hole in the ground.
        else if (level < 2 && !node.meshes.some((m) => m) && this.canBuild(node, 2)) wantBuild.push({ node, level: 2, d });
      }
      this.syncFine(node);
      // Distance-based mountain patches: each 3.2 km patch of a level 0 mountain tile picks its own spacing by its 3D distance.
      if (level === 0 && this.usesPatches(node) && (!this.data.shore.has(node.key) || node.shore)) {
        for (let qi = 0; qi < node.patches.length; qi++) {
          const pd = this.patchDistance(node, qi, cx, cy, cz);
          const lo = node.patchHeights![qi * 2]!;
          const hi = node.patchHeights![qi * 2 + 1]!;
          // 20 m only where the patch has real relief; a flat patch gains nothing from it but triangles.
          const finest: PatchStride = this.mountainMesh === 'high' && hi - lo >= PATCH_FINE_RELIEF_M ? 1 : 2;
          const want = patchStrideFor(pd, node.patchWant[qi]!, finest, this.patchScale);
          node.patchWant[qi] = want;
          if (node.patchStride[qi] !== want && node.patchPending[qi] === 0) wantPatch.push({ node, qi, stride: want, d: pd });
          // Build C2b: a close 20 m patch splits into 1.6 km children, the nearest of them at 10 m.
          const split = want === 1 && node.patchStride[qi] === 1 && node.fineHeights !== null && wantsFine(pd, node.patchSplit[qi]!, this.fineScale);
          if (!split) {
            if (node.patchSplit[qi] && this.dropChildren(node, qi)) this.generation++;
            node.patchSplit[qi] = false;
            continue;
          }
          node.patchSplit[qi] = true;
          for (let k = qi * 4; k < qi * 4 + 4; k++) {
            const kd = this.childDistance(node, k, cx, cy, cz);
            const metres: 10 | 20 = wantsFine(kd, node.childWant[k] === 10, this.fineScale) ? 10 : 20;
            node.childWant[k] = metres;
            if (node.childM[k] !== metres && node.childPending[k] === 0) wantChild.push({ node, k, metres, d: kd });
          }
        }
      } else if (level >= 2 || !this.usesPatches(node)) {
        if (node.patches.some((m) => m)) this.dropPatches(node);
      }
    }

    const maxMeshJobs = budgetMs > 1000 ? 16 : 2;
    wantBuild.sort((a, b) => a.d - b.d);
    for (const w of wantBuild) {
      if (performance.now() - started > budgetMs) break;
      if (w.level < 2 && this.meshJobsInFlight >= maxMeshJobs) continue;
      this.build(w.node, w.level, maxMeshJobs);
    }

    // The 10 m children first (they are what is right under the aircraft), nearest first.
    wantChild.sort((a, b) => a.d - b.d);
    for (const w of wantChild) {
      if (performance.now() - started > budgetMs) break;
      if (this.meshJobsInFlight >= maxMeshJobs) break;
      this.buildChild(w.node, w.k, w.metres);
    }
    // Nearest first; a patch with no mesh at all comes before one that only changes spacing.
    wantPatch.sort((a, b) => (a.node.patches[a.qi] ? 1 : 0) - (b.node.patches[b.qi] ? 1 : 0) || a.d - b.d);
    for (const w of wantPatch) {
      if (performance.now() - started > budgetMs) break;
      if (this.meshJobsInFlight >= maxMeshJobs) break;
      this.buildPatch(w.node, w.qi, w.stride);
    }

    for (const node of this.nodes.values()) {
      if (node.level < 0) continue;
      // Show the wanted level if it exists, otherwise the closest level that does, so a tile never blinks out while it refines.
      // A level 0 mountain tile whose patches are all built draws them instead of its 64 m mesh.
      const usePatch = node.level === 0 && this.usesPatches(node) && this.patchesReady(node);
      let show = usePatch ? 0 : -1;
      if (!usePatch) {
        for (let k = 0; k < TERRAIN_LEVELS; k++) {
          if (!node.meshes[k]) continue;
          if (show < 0 || Math.abs(k - node.level) < Math.abs(show - node.level)) show = k;
        }
      }
      const ready = node.overview !== null || node.detail !== null;
      node.group.visible = show >= 0 && ready;
      node.uniformData.photo = node.detail ?? node.overview ?? this.blank;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        const m = node.meshes[k];
        if (m) {
          const wasVisible = m.visible;
          m.visible = k === show && !usePatch;
          if (m.visible !== wasVisible) this.generation++;
          // Keep only the levels next to the wanted one (so a tile on a threshold does not rebuild every time it crosses it) and give
          // the memory of the rest back; a sharp mesh is about a megabyte, and a long flight would otherwise collect hundreds of them.
          if (Math.abs(k - node.level) > 1 && k !== show) {
            m.geometry.dispose();
            node.group.remove(m);
            node.meshes[k] = null;
          }
        }
      }
      for (let qi = 0; qi < node.patches.length; qi++) {
        const useKids = usePatch && node.patchSplit[qi]! && this.childrenReady(node, qi);
        const pm = node.patches[qi];
        if (pm) {
          const wasVis = pm.visible;
          pm.visible = usePatch && !useKids;
          if (pm.visible !== wasVis) this.generation++;
        }
        for (let k = qi * 4; k < qi * 4 + 4; k++) {
          const cm = node.children[k];
          if (!cm) continue;
          const wasVis = cm.visible;
          cm.visible = useKids;
          if (cm.visible !== wasVis) this.generation++;
        }
      }
    }
    this.splitDry(budgetMs > 1000 ? Infinity : 1);
    this.updateFarRing(cx, cy);
  }

  /** The far ring: every land tile out to the horizon that the tile terrain is not drawing, as one mesh (farRing.ts). */
  private updateFarRing(cx: number, cy: number): void {
    if (!this.farRing) return;
    this.farKeys.clear();
    if (this.farOn) {
      if (!this.far) {
        this.far = new FarRing(this.data.grid, (x, y) => this.sim.groundHeight(x, y), this.data.overview, this.ground.uSnowline as unknown as TslVal, this.data.shore, this.desert);
        this.group.add(this.far.mesh);
      }
      const reach = farTerrainLimitM(Math.max(this.cameraPos.y, 150));
      const g = this.data.grid;
      for (const t of g.land.values()) {
        const key = g.key(t.tx, t.ty);
        if (this.nodes.get(key)?.group.visible) continue;
        const dist = g.distanceToTile(t.tx, t.ty, cx, cy);
        if (dist < reach) this.farKeys.set(key, dist);
      }
    }
    this.far?.setTiles(this.farKeys);
  }

  /** Waits until the tiles around a point are built and photographed, so the first frame is not full of holes. */
  async prime(x: number, y: number, radiusM = 30000): Promise<void> {
    const camera = new Vector3(x, 1500, -y);
    const g = this.data.grid;
    for (let pass = 0; pass < 200; pass++) {
      this.update(camera, 1e6);
      let waiting = 0;
      for (const node of this.nodes.values()) {
        if (node.level < 0 || g.distanceToTile(node.tx, node.ty, x, y) > radiusM) continue;
        if (!node.overview) waiting++;
        if (this.data.shore.has(node.key) && !node.shore) waiting++;
        if (node.level <= DETAIL_PHOTO_MAX_LEVEL && !node.detail && this.data.streamer.imagery.has(node.key)) waiting++;
        if (node.level <= 2 && this.data.streamer.detail.has(node.key) && node.reliefPending) waiting++;
        if (!node.meshes[node.level] && this.canBuild(node, node.level)) waiting++;
        if (node.level === 0 && this.usesPatches(node) && !this.patchesReady(node)) waiting++;
      }
      if (waiting === 0 && this.detailLoads === 0 && this.reliefDecodes === 0 && this.meshJobsInFlight === 0) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  stats(): TerrainStats {
    let tilesVisible = 0;
    let trianglesBuilt = 0;
    let detailPhotos = 0;
    let fineReliefTiles = 0;
    let waiting = 0;
    for (const node of this.nodes.values()) {
      if (node.group.visible) tilesVisible++;
      if (node.detail) detailPhotos++;
      if (node.reliefTexture && node.group.visible) fineReliefTiles++;
      if (node.overviewPending || node.detailPending || node.reliefPending || node.meshPending.some(Boolean)) waiting++;
      for (const m of node.meshes) if (m && m.visible) trianglesBuilt += (m.geometry.index?.count ?? 0) / 3;
      for (const m of node.patches) if (m && m.visible) trianglesBuilt += (m.geometry.index?.count ?? 0) / 3;
      for (const m of node.children) if (m && m.visible) trianglesBuilt += (m.geometry.index?.count ?? 0) / 3;
    }
    return { tilesVisible, trianglesBuilt, detailPhotos, fineReliefTiles, materials: this.materialsLoaded, waiting };
  }
}

/** Does this tile need the full coastal + inland-lake terrain shader (vs the leaner inland-only land shader)? */
export function tileNeedsWaterShader(shoreTableSize: number, hasShoreEntry: boolean, hasInlandWaterFlag: boolean): boolean {
  return shoreTableSize === 0 || hasShoreEntry || hasInlandWaterFlag;
}

/** Does this tile's ground-cover map hold any water at all (a few cells or more)? Tiles with none skip the lake code in the shader. */
export function hasInlandWater(field: LandCoverField): boolean {
  let n = 0;
  const b = field.bytes;
  for (let i = 0; i < b.length; i++) if (lcClass(b[i]!) === GROUND.water && ++n >= 6) return true;
  return false;
}
