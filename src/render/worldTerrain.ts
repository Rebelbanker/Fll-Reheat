import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, Group, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh,
  NearestFilter, RedFormat, RGBAFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector2, Vector3, Vector4,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, floor, Fn, If, length, Loop, max, min, mix, normalize, positionLocal,
  positionWorld, pow, smoothstep, sqrt, step, struct, texture, transformNormalToView, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import type { World } from '../sim';
import { LC_CELLS, GROUND, decodeLandCover, lcClass, type LandCoverField } from '../world/landcover';
import { createLakeNodes } from './lakeShader';
import { TERRAIN_LEVELS, TERRAIN_LIMIT_M, terrainLevelFor } from '../world/lod';
import { scaledTerrainLimits } from '../world/scenery';
import type { LoadedWorld } from '../world/loadWorld';
import { SHORE_POSTS, SHORE_POST_M, ShoreField, decodeShore } from '../world/shore';
import { MOUNTAIN_RELIEF_THRESHOLD_M, buildTileMesh } from '../world/tileMesh';
import { buildMountainSubTileMeshAsync, buildTileMeshAsync } from '../world/tileMeshWorker';
import { loadMaterialArray, placeholderMaterialArray } from './materialArray';
import { DETAIL_POSTS, DETAIL_STEP_M } from '../world/detail';
import { decodeDetailReliefAsync } from '../world/detailWorker';
import type { Ocean } from './ocean';
import { wetGroundReflection } from './wetReflection';
import { DETAIL_SCALES, createGroundDetailNode, groundNoiseTexture, groundNormalTexture, noiseOffset } from './groundDetail';
import { horizonUniforms, horizonVisNode, type TerrainMeshSource } from './horizonShadow';
import { applyPlanetCurvatureLocalNode, atmoUniforms } from './tsl/atmosphereNodes';
import { gnoise2Node, ridged2Node, texBilinearLod0, texSampleLod, texTrilinearNoSampler, type TslVal } from './tsl/noiseNodes';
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
  /** Adaptive 20 m / 40 m quadrant sub-meshes for levels 0 and 1. */
  subMeshes: Array<Array<Mesh | null>>;
  /** Hysteresis choice for level 0 sub-grid density: 4 (20 m) when <= 500 m, 2 (40 m) beyond 1.4 km. */
  sub0Grid: 2 | 4;
  /** Hysteresis gate for 40 m mountain sub-meshes (on within 3.5 km, off beyond 4.2 km). */
  sub40Active: boolean;
  /** Async Web Worker build flags per LOD level (`meshPending[level]`) and mountain quadrant (`subPending[level][qi]`). */
  meshPending: boolean[];
  subPending: boolean[][];
  subBuildTag: number;
}

/** Where the sun was when the satellite photo was taken (azimuth 160 degrees, 40 degrees up), as a direction towards it in the game's axes (x east, y up, z south). */
const ACQ_SUN = { x: Math.sin((160 * Math.PI) / 180) * Math.cos((40 * Math.PI) / 180), y: Math.sin((40 * Math.PI) / 180), z: -Math.cos((160 * Math.PI) / 180) * Math.cos((40 * Math.PI) / 180) };
/** The part of the photo's brightness that comes from the sky and not from the sun (a slope turned away from the sun is not black). */
const ACQ_SKY = 0.3;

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
   * False under the WebGL2 fallback: three.js writes invalid GLSL for texture-array reads with explicit gradients (textureGradOffset), which
   * would stop the whole terrain shader compiling, so the material layer is left out of it altogether there. Default true.
   */
  materialsSupported: boolean;
  /** Adaptive 20 m / 40 m mountain sub-mesh density (`'off'` = 64 m base tile only, `'medium'` = 40 m, `'high'` = 20 m). */
  mountainMesh: 'off' | 'medium' | 'high';
}

export interface TerrainStats {
  tilesVisible: number;
  trianglesBuilt: number;
  detailPhotos: number;
  /** Tiles drawn with the 20 m height detail (Build C2). */
  fineReliefTiles: number;
  waiting: number;
}

// A tile that has been out of drawing range (75 km) by a quarter more is forgotten; it is cheap to make again if the aircraft returns.
const FAR_RELEASE_M = 94000;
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

export class WorldTerrain implements TerrainMeshSource {
  readonly group = new Group();
  /** Bumps whenever a tile mesh is built or a tile changes level of detail (the mountain-shadow height map redraws when it changes). */
  generation = 0;
  private sea: Mesh;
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
    uSnowline: ReturnType<typeof uniform<number>>;
    uDrab: ReturnType<typeof uniform<number>>;
  };
  private materialsWanted: boolean;
  private materialsSupported: boolean;
  private mountainMesh: 'off' | 'medium' | 'high';
  private materialsLoaded = false;
  private inlandMaterial: MeshPhysicalNodeMaterial;
  private coastalMaterial: MeshPhysicalNodeMaterial;

  constructor(private data: LoadedWorld, private sim: World, private ocean: Ocean, anisotropy = 8, ground: Partial<GroundSettings> = {}) {
    this.anisotropy = anisotropy;
    this.mountainMesh = ground.mountainMesh ?? 'high';
    this.limits = scaledTerrainLimits(TERRAIN_LIMIT_M, ground.reach ?? 1);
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
      // The stand-in has the real array's shape (a 2D array texture with a sampler), so the shader never needs recompiling when it arrives.
      uMatTex: texture(placeholderMaterialArray()),
    };
    this.materialsWanted = (ground.materials ?? 1) > 0;
    this.materialsSupported = ground.materialsSupported ?? true;
    if (this.materialsSupported) void loadMaterialArray(this.data.source, Math.min(anisotropy, 8)).then((m) => {
      if (!m) return;
      this.ground.uMatTex.value = m.texture;
      this.materialsLoaded = true;
      this.ground.uMatOn.value = this.materialsWanted ? 1 : 0;
    }, () => undefined);
    // A 1x1 white texture stands in until a photo arrives, so the shader is compiled once with a texture slot and never again.
    this.blank = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.blank.colorSpace = SRGBColorSpace;
    this.blank.needsUpdate = true;

    this.blankShore = new DataTexture(new Uint8Array([255]), 1, 1, RedFormat, UnsignedByteType);
    this.blankShore.needsUpdate = true;

    // The sea: a flat sheet that follows the camera, drawn first and kept out of the depth buffer (see terrain.ts for why).
    this.sea = ocean.sheet();
    this.group.add(this.sea);
    this.inlandMaterial = this.makeSharedMaterial(false);
    this.coastalMaterial = this.makeSharedMaterial(true);
  }

  /** Change the relief shading or the close-up detail while running. */
  setGround(settings: Partial<GroundSettings>): void {
    if (settings.relief !== undefined) this.ground.uRelief.value = settings.relief;
    if (settings.detail !== undefined) this.ground.uDetail.value = settings.detail;
    if (settings.delight !== undefined) this.ground.uDelight.value = settings.delight;
    if (settings.fineRelief !== undefined) this.ground.uFineRelief.value = settings.fineRelief;
    if (settings.snowlineM !== undefined) this.ground.uSnowline.value = settings.snowlineM;
    if (settings.drab !== undefined) this.ground.uDrab.value = settings.drab;
    if (settings.materials !== undefined) {
      this.materialsWanted = settings.materials > 0;
      this.ground.uMatOn.value = this.materialsWanted && this.materialsLoaded ? 1 : 0;
    }
    if (settings.mountainMesh !== undefined) this.mountainMesh = settings.mountainMesh;
  }

  private materialFor(node: TileNode): MeshPhysicalNodeMaterial {
    return tileNeedsWaterShader(this.data.shore.size, this.data.shore.has(node.key), node.uniformData.flags.z > 0.5)
      ? this.coastalMaterial
      : this.inlandMaterial;
  }

  private syncNodeMaterial(node: TileNode): void {
    const mat = this.materialFor(node);
    for (const m of node.meshes) if (m && m.material !== mat) m.material = mat;
    for (const arr of node.subMeshes) for (const m of arr) if (m && m.material !== mat) m.material = mat;
  }

  private makeSharedMaterial(withWater: boolean): MeshPhysicalNodeMaterial {
    const material = new MeshPhysicalNodeMaterial({
      metalness: 0.0,
      roughness: 0.85,
      ior: 1.38,
      envMapIntensity: 0.85,
    });
    const half = this.data.grid.tileM / 2;
    const photoTexNode = texture(this.blank);
    const shoreTexNode = withWater ? texture(this.blankShore) : null;
    const landTexNode = texture(this.blankLand);
    const reliefTexNode = texture(this.blankRelief);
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
      .mul(this.ground.uFineRelief as unknown as TslVal)
      .toVar();
    const cragRidge = ridged2Node(worldXZVert.div(190.0)).sub(0.45).toVar();
    const cragFrac = gnoise2Node(worldXZVert.div(90.0)).sub(0.5).toVar();
    const cragDisp = cragRidge.mul(2.8).add(cragFrac.mul(1.2)).mul(cragMask).toVar();
    const dispPos = vec3(positionLocal.x, positionLocal.y.add(cragDisp), positionLocal.z).toVar();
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
    const tileDx = dFdx(tile).toVar();
    const tileDy = dFdy(tile).toVar();
    const photoUv = uv().toVar();
    const photoUvDx = dFdx(photoUv).toVar();
    const photoUvDy = dFdy(photoUv).toVar();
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
      tileDx,
      tileDy,
      ...(this.materialsSupported ? { uMatTex: this.ground.uMatTex, uMatOn: this.ground.uMatOn as unknown as TslVal } : {}),
    });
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
      },
      'TerrainEvalStruct',
    );

    const evalTerrain = Fn(() => {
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
          water.assign(smoothstep(aaShore.negate(), aaShore, shoreRaw));
          wetLand.assign(float(1.0).sub(smoothstep(4.0, 22.0, shoreRaw.negate())).mul(step(shoreRaw, 0.0)));
        });
      }

      const landAlbedo = vec3(0.0).toVar();
      const landNormalW = nMesh.toVar();
      const landRoughness = float(1.0).toVar();
      const landSpec = float(0.0).toVar();
      const gullyShade = float(1.0).toVar();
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
        If(fineW.greaterThan(0.005), () => {
          const rBase = floor(rPos).toVar();
          const rFr = rPos.sub(rBase).toVar();
          const reliefAt = (dx: number, dz: number): TslVal =>
            texSampleLod(reliefTexNode, min(rBase.add(vec2(dx, dz)), vec2(DETAIL_POSTS - 1)).add(0.5).div(DETAIL_POSTS), 0);
          const reliefTexel = mix(mix(reliefAt(0, 0), reliefAt(1, 0), rFr.x), mix(reliefAt(0, 1), reliefAt(1, 1), rFr.x), rFr.y).toVar();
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

        const localSun = float(1.0).toVar();
        If(
          fineW.greaterThan(0.05)
            .and(viewDist.lessThan(9000.0))
            .and(withWater ? water.lessThan(0.9) : float(1.0).greaterThan(0.5))
            .and(horizonUniforms.sun.z.greaterThan(0.015))
            .and(horizonUniforms.sun.z.lessThan(0.75))
            .and(dot(nGroundVar, atmoUniforms.sunDir).greaterThan(0.01))
            .and(baseGroundSun.greaterThan(0.04)),
          () => {
            const sunHoriz = horizonUniforms.sun.xy;
            const sunHorizLen = max(length(sunHoriz), 0.001).toVar();
            const sunStepDir = vec2(sunHoriz.x, sunHoriz.y.negate()).div(sunHorizLen).toVar();
            const sunSlope = horizonUniforms.sun.z.div(sunHorizLen).toVar();
            const rayStartH = max(worldY, reliefHeight).toVar();
            const dStep = float(28.0).toVar();
            Loop(5, () => {
              const samplePost = rPos.add(sunStepDir.mul(dStep.div(DETAIL_STEP_M))).toVar();
              const inTile = step(0.0, samplePost.x)
                .mul(step(samplePost.x, DETAIL_POSTS - 1))
                .mul(step(0.0, samplePost.y))
                .mul(step(samplePost.y, DETAIL_POSTS - 1))
                .toVar();
              const sNearest = clamp(floor(samplePost.add(0.5)), 0.0, DETAIL_POSTS - 1).add(0.5).div(DETAIL_POSTS);
              const hSamp = texSampleLod(reliefTexNode, sNearest, 0).a;
              const rayH = rayStartH.add(dStep.mul(sunSlope)).add(2.2).toVar();
              const penumbra = dStep.mul(0.07).add(4.5).toVar();
              const vStep = smoothstep(penumbra.negate(), penumbra, rayH.sub(hSamp)).toVar();
              localSun.assign(min(localSun, mix(float(1.0), vStep, inTile)));
              dStep.mulAssign(1.82);
            });
          },
        );
        groundSun.assign(baseGroundSun.mul(mix(float(1.0), localSun, fineW.mul(0.88))));

        let lakeCov: TslVal = float(0.0);
        let edgeWet: TslVal = float(0.0);
        if (withWater && lakeNodes) {
          lakeCov = lakeNodes.lakeCoverNode(tile)
            .mul(step(0.5, uHasLake))
            .mul(mix(float(1.0), smoothstep(-45.0, -12.0, shoreD), hasShoreMask))
            .toVar();
          const lakeRimWet = smoothstep(0.08, 0.36, lakeCov).mul(float(1.0).sub(smoothstep(0.38, 0.62, lakeCov))).mul(float(1.0).sub(water)).toVar();
          edgeWet = max(wetLand, lakeRimWet.mul(0.85)).toVar();
          lakeW.assign(smoothstep(0.35, 0.65, lakeCov).mul(float(1.0).sub(water)));
        }

        const photoRaw = texTrilinearNoSampler(photoTexNode, photoUv, photoUvDx, photoUvDy).rgb;
        const acqShade = clamp(dot(nGroundVar, vec3(ACQ_SUN.x, ACQ_SUN.y, ACQ_SUN.z)), 0.0, 1.0).mul(1.0 - ACQ_SKY).add(ACQ_SKY);
        const acqFlat = ACQ_SUN.y * (1.0 - ACQ_SKY) + ACQ_SKY;
        const delightGain = mix(float(1.0), clamp(float(acqFlat).div(acqShade), 0.6, 1.7), this.ground.uDelight as unknown as TslVal);
        const photoCol = photoRaw.mul(delightGain).toVar();

        const gd = groundEval(photoCol, tile, viewDist, edgeWet, worldY);
        const wettedAlbedo = withWater
          ? mix(gd.albedo, max(gd.albedo.mul(vec3(0.79, 0.81, 0.83)), vec3(0.18, 0.17, 0.15)), wetLand.mul(0.75))
          : gd.albedo;
        landAlbedo.assign(wettedAlbedo.mul(wxCloudShadowTintNode(groundSun)));
        landNormalW.assign(gd.normalW);
        landRoughness.assign(gd.roughness);
        landSpec.assign(gd.specWeight);

        const waterMaskInner = withWater ? clamp(water.add(lakeW), 0.0, 1.0) : float(0.0);
        const landMaskInner = float(1.0).sub(waterMaskInner);
        const wetRefl = wetGroundReflection(vOcRel, gd.normalW, gd.wetMirror.mul(landMaskInner)).toVar();
        wetReflW.assign(wetRefl.w);

        const mieDist = smoothstep(4000.0, 46000.0, viewDist);
        const sunAlign = pow(max(dot(vOcRel.div(viewDist), normalize(atmoUniforms.sunDir)), 0.0), 5.0);
        const mieExtraWeight = float(1.0).sub(atmoUniforms.skyMatch.mul(0.65));
        const mieInscatter = atmoUniforms.sunTint.mul(mieDist.mul(sunAlign).mul(0.22).mul(wxTslUniforms.light.y)).mul(mix(0.35, 1.0, groundSun)).mul(mieExtraWeight);
        const groundAmbientBounce = landAlbedo.mul(wxTslUniforms.amb).mul(wxTslUniforms.light.y).mul(0.045).mul(mix(0.25, 1.0, groundSun));
        landExtraEmissive.assign(mieInscatter.add(groundAmbientBounce).mul(landMaskInner).add(wetRefl.xyz));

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
      const outColor = mix(
        landAlbedo.mul(landMask),
        mix(vec3(0.85, 0.05, 0.05), vec3(0.9, 0.9, 0.8), horizonVisNode(wpos, worldY)).mul(landMask),
        horizonUniforms.debug,
      );
      const outRoughness = mix(landRoughness, float(1.0), waterMask);
      const outSpecWeight = landSpec.mul(landMask).mul(float(1.0).sub(wetReflW.mul(0.6)));
      const outAo = landMask.mul(gullyShade);
      const outNormalW = normalize(mix(landNormalW, vec3(0.0, 1.0, 0.0), waterMask));
      const outEmissive = landExtraEmissive.toVar();
      if (withWater) {
        If(water.greaterThan(0.002), () => {
          const shallowEstimate = landAlbedo.mul(wxTslUniforms.grade).mul(mix(0.45, 1.0, groundSun));
          outEmissive.addAssign(this.ocean.tsl.oceanColor(oRel, oDx, oDy, toCam, shoreD, shallowEstimate).mul(water));
        });
      }
      return TerrainEvalStruct(outColor, outNormalW, outRoughness, outSpecWeight, outAo, outEmissive, groundSun, landMask);
    });

    const terrRes = (evalTerrain() as unknown as ReturnType<typeof vec4>).toVar();
    const terrFields = terrRes as unknown as { get(k: string): TslVal };
    material.colorNode = terrFields.get('albedo');
    material.roughnessNode = terrFields.get('roughness');
    material.specularIntensityNode = terrFields.get('specWeight');
    material.aoNode = terrFields.get('ao');
    material.normalNode = transformNormalToView(terrFields.get('normalW'));
    material.receivedShadowNode = Fn(([shadow]: [TslVal]) => shadow.mul(mix(0.06, 1.0, terrFields.get('sunVis'))).mul(terrFields.get('landMask'))) as never;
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
      shore: null, shorePending: false, shoreTexture: null,
      landTexture: null, landPending: false,
      reliefTexture: null, reliefPending: false,
      detailHeights: null, reliefSpanM: 0, isMountain: false, subMeshes: [[], []], sub0Grid: 2, sub40Active: false,
      meshPending: new Array<boolean>(TERRAIN_LEVELS).fill(false), subPending: [[], []], subBuildTag: 0,
    };
    this.nodes.set(key, node);
    return node;
  }

  private release(node: TileNode): void {
    for (const m of node.meshes) if (m) m.geometry.dispose();
    for (const arr of node.subMeshes) for (const m of arr) if (m) m.geometry.dispose();
    node.detailHeights = null;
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
      if (node.reliefTexture) {
        node.reliefTexture.dispose();
        node.reliefTexture = null;
        node.detailHeights = null;
        node.reliefSpanM = 0;
        node.isMountain = false;
        node.uniformData.relief = this.blankRelief;
        node.uniformData.flags.w = 0;
      }
      return;
    }
    if (node.reliefTexture || node.reliefPending || this.reliefDecodes >= 2 || node.level > 2) return;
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
      node.detailHeights = heights;
      node.reliefSpanM = maxH - minH;
      node.isMountain = node.reliefSpanM >= MOUNTAIN_RELIEF_THRESHOLD_M;
      const tex = new DataTexture(halfRgba, DETAIL_POSTS, DETAIL_POSTS, RGBAFormat, HalfFloatType);
      tex.wrapS = ClampToEdgeWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      // NearestFilter keeps texSampleLod(..., 0) compiled as samplerless textureLoad (staying at 16/16 WebGPU samplers).
      tex.minFilter = NearestFilter;
      tex.magFilter = NearestFilter;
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

  private makeMeshFromData(node: TileNode, mesh: ReturnType<typeof buildTileMesh>): Mesh {
    const geo = new BufferGeometry();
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

  private subGridFor(node: TileNode, level: number): { subGrid: 2 | 4; stride20: 1 | 2 } | null {
    if (this.mountainMesh === 'off' || level !== 0) return null;
    if (this.mountainMesh === 'high' && node.sub0Grid === 4 && node.reliefSpanM >= 180) return { subGrid: 4, stride20: 1 };
    if (node.sub40Active && node.reliefSpanM >= 110) return { subGrid: 2, stride20: 2 };
    return null;
  }

  private isSubLevelReady(node: TileNode, level: number): boolean {
    const cfg = this.subGridFor(node, level);
    if (!cfg || !node.isMountain) return false;
    const arr = node.subMeshes[level];
    if (!arr || arr.length !== cfg.subGrid * cfg.subGrid) return false;
    return arr.every((m) => m !== null);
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

  private buildSub(node: TileNode, level: number, qx: number, qy: number, subGrid: 2 | 4, stride20: 1 | 2, maxInFlight: number): void {
    const h20 = node.detailHeights;
    if (!h20) return;
    const qi = qy * subGrid + qx;
    const arr = node.subMeshes[level]!;
    const pend = node.subPending[level]!;
    if (arr.length !== subGrid * subGrid) {
      for (const old of arr) if (old) { old.geometry.dispose(); node.group.remove(old); }
      arr.length = subGrid * subGrid;
      arr.fill(null);
      pend.length = subGrid * subGrid;
      pend.fill(false);
      node.subBuildTag++;
    }
    if (arr[qi] || pend[qi] || this.meshJobsInFlight >= maxInFlight) return;
    const tag = node.subBuildTag;
    pend[qi] = true;
    this.meshJobsInFlight++;
    void buildMountainSubTileMeshAsync(
      this.data.grid,
      node.tx,
      node.ty,
      h20,
      subGrid,
      qx,
      qy,
      stride20,
      (x, y) => this.sim.groundHeight(x, y),
      node.shore,
    ).then(
      (mesh) => {
        this.meshJobsInFlight--;
        pend[qi] = false;
        if (this.nodes.get(node.key) !== node || node.subBuildTag !== tag || node.level < 0 || Math.abs(level - node.level) > 1) return;
        if (arr.length !== subGrid * subGrid || arr[qi]) return;
        arr[qi] = this.makeMeshFromData(node, mesh);
      },
      () => {
        this.meshJobsInFlight--;
        pend[qi] = false;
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
      for (const arr of node.subMeshes) for (const m of arr) if (m && m.visible) out.push(m);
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
    this.sea.position.set(cx, 0, camera.z);
    const started = performance.now();
    const g = this.data.grid;
    const wantBuild: Array<{ node: TileNode; level: number; d: number }> = [];
    const wantSub: Array<{ node: TileNode; level: number; qx: number; qy: number; subGrid: 2 | 4; stride20: 1 | 2; d: number }> = [];

    for (const t of g.land.values()) {
      const key = g.key(t.tx, t.ty);
      const d = g.distanceToTile(t.tx, t.ty, cx, cy);
      let node = this.nodes.get(key);
      const level = terrainLevelFor(d, node?.level ?? -1, this.limits);
      if (level < 0) {
        if (node) {
          node.level = -1;
          node.group.visible = false;
          if (d > FAR_RELEASE_M) this.release(node);
        }
        continue;
      }
      node ??= this.create(t.tx, t.ty, key);
      node.level = level;
      if (d <= 500) node.sub0Grid = 4;
      else if (d > 1400) node.sub0Grid = 2;
      if (d <= 3500) node.sub40Active = true;
      else if (d > 4200) node.sub40Active = false;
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
      const subCfg = this.subGridFor(node, level);
      if (subCfg && node.isMountain && node.detailHeights && (!this.data.shore.has(node.key) || node.shore)) {
        const arr = node.subMeshes[level]!;
        const pend = node.subPending[level]!;
        const qCount = subCfg.subGrid * subCfg.subGrid;
        for (let qi = 0; qi < qCount; qi++) {
          if (arr.length === qCount && (arr[qi] || pend[qi])) continue;
          const qx = qi % subCfg.subGrid;
          const qy = Math.floor(qi / subCfg.subGrid);
          wantSub.push({ node, level, qx, qy, subGrid: subCfg.subGrid, stride20: subCfg.stride20, d });
        }
      }
    }

    const maxMeshJobs = budgetMs > 1000 ? 16 : 2;
    wantBuild.sort((a, b) => a.d - b.d);
    for (const w of wantBuild) {
      if (performance.now() - started > budgetMs) break;
      if (w.level < 2 && this.meshJobsInFlight >= maxMeshJobs) continue;
      this.build(w.node, w.level, maxMeshJobs);
    }

    wantSub.sort((a, b) => a.d - b.d || a.level - b.level);
    for (const s of wantSub) {
      if (performance.now() - started > budgetMs) break;
      if (this.meshJobsInFlight >= maxMeshJobs) break;
      this.buildSub(s.node, s.level, s.qx, s.qy, s.subGrid, s.stride20, maxMeshJobs);
    }

    for (const node of this.nodes.values()) {
      if (node.level < 0) continue;
      // Show the wanted level if it exists, otherwise the closest level that does, so a tile never blinks out while it refines.
      let show = -1;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        if (!node.meshes[k] && !this.isSubLevelReady(node, k)) continue;
        if (show < 0 || Math.abs(k - node.level) < Math.abs(show - node.level)) show = k;
      }
      const useSub = show >= 0 && this.isSubLevelReady(node, show);
      const ready = node.overview !== null || node.detail !== null;
      node.group.visible = show >= 0 && ready;
      node.uniformData.photo = node.detail ?? node.overview ?? this.blank;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        const m = node.meshes[k];
        if (m) {
          const wasVisible = m.visible;
          m.visible = k === show && !useSub;
          if (m.visible !== wasVisible) this.generation++;
          // Keep only the levels next to the wanted one (so a tile on a threshold does not rebuild every time it crosses it) and give
          // the memory of the rest back; a sharp mesh is about a megabyte, and a long flight would otherwise collect hundreds of them.
          if (Math.abs(k - node.level) > 1 && k !== show) {
            m.geometry.dispose();
            node.group.remove(m);
            node.meshes[k] = null;
          }
        }
        if (k < 2) {
          const subArr = node.subMeshes[k]!;
          const showSubHere = k === show && useSub;
          const disposeSubHere = Math.abs(k - node.level) > 1 && k !== show;
          for (let qi = 0; qi < subArr.length; qi++) {
            const sm = subArr[qi];
            if (!sm) continue;
            const wasVis = sm.visible;
            sm.visible = showSubHere;
            if (sm.visible !== wasVis) this.generation++;
            if (disposeSubHere) {
              sm.geometry.dispose();
              node.group.remove(sm);
              subArr[qi] = null;
            }
          }
          if (disposeSubHere) {
            subArr.length = 0;
            node.subPending[k]!.length = 0;
            node.subBuildTag++;
          }
        }
      }
    }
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
        if (this.subGridFor(node, node.level) && node.isMountain && node.detailHeights && !this.isSubLevelReady(node, node.level)) waiting++;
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
      for (const arr of node.subMeshes) for (const m of arr) if (m && m.visible) trianglesBuilt += (m.geometry.index?.count ?? 0) / 3;
    }
    return { tilesVisible, trianglesBuilt, detailPhotos, fineReliefTiles, waiting };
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
