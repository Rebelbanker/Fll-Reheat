import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh,
  NearestFilter, RedFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector2, Vector3, Vector4,
} from 'three';
import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, Fn, fwidth, If, length, max, mix, normalize, positionLocal,
  positionWorld, pow, smoothstep, step, texture, transformNormalToView, uniform, vec2, vec3,
} from 'three/tsl';
import type { World } from '../sim';
import { LC_CELLS, GROUND, decodeLandCover, lcClass, type LandCoverField } from '../world/landcover';
import { createLakeNodes } from './lakeShader';
import { TERRAIN_LEVELS, TERRAIN_LIMIT_M, terrainLevelFor } from '../world/lod';
import { scaledTerrainLimits } from '../world/scenery';
import type { LoadedWorld } from '../world/loadWorld';
import { SHORE_POSTS, SHORE_POST_M, ShoreField, decodeShore } from '../world/shore';
import { buildTileMesh } from '../world/tileMesh';
import type { Ocean } from './ocean';
import { wetGroundReflection } from './wetReflection';
import { DETAIL_SCALES, createGroundDetailNode, groundNoiseTexture, groundNormalTexture, noiseOffset } from './groundDetail';
import { horizonUniforms, horizonVisNode, type TerrainMeshSource } from './horizonShadow';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';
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
  /** (hasShore, hasLand, hasLake, 0) */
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
  detailPending: boolean;
  /** Shoreline map, once decoded (tiles that touch the sea only). */
  shore: ShoreField | null;
  shorePending: boolean;
  shoreTexture: DataTexture | null;
  /** Ground-cover map (what the ground is made of), once decoded; only tiles near the aircraft have one. */
  landTexture: DataTexture | null;
  landPending: boolean;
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
}

export interface TerrainStats {
  tilesVisible: number;
  trianglesBuilt: number;
  detailPhotos: number;
  waiting: number;
}

// A tile that has been out of drawing range (75 km) by a quarter more is forgotten; it is cheap to make again if the aircraft returns.
const FAR_RELEASE_M = 94000;
const DETAIL_PHOTO_MAX_LEVEL = 1;

async function photoTexture(bytes: Uint8Array, anisotropy: number): Promise<Texture> {
  // Rows are stored north first; flipping while decoding puts north at the top of the texture (v = 1), the Three.js convention.
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/webp' }), { imageOrientation: 'flipY' });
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
  private ground: {
    uNoiseTex: ReturnType<typeof texture>;
    uGroundNrmTex: ReturnType<typeof texture>;
    uRelief: ReturnType<typeof uniform<number>>;
    uDetail: ReturnType<typeof uniform<number>>;
    uDelight: ReturnType<typeof uniform<number>>;
  };
  private tileMaterial: MeshPhysicalNodeMaterial;

  constructor(private data: LoadedWorld, private sim: World, private ocean: Ocean, anisotropy = 8, ground: Partial<GroundSettings> = {}) {
    this.anisotropy = anisotropy;
    this.limits = scaledTerrainLimits(TERRAIN_LIMIT_M, ground.reach ?? 1);
    this.noise = groundNoiseTexture();
    this.groundNormal = groundNormalTexture();
    this.blankLand = new DataTexture(new Uint8Array([0]), 1, 1, RedFormat, UnsignedByteType);
    this.blankLand.needsUpdate = true;
    this.ground = {
      uNoiseTex: texture(this.noise),
      uGroundNrmTex: texture(this.groundNormal),
      uRelief: uniform(ground.relief ?? 0.7),
      uDetail: uniform(ground.detail ?? 1),
      uDelight: uniform(ground.delight ?? 0.85),
    };
    // A 1x1 white texture stands in until a photo arrives, so the shader is compiled once with a texture slot and never again.
    this.blank = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.blank.colorSpace = SRGBColorSpace;
    this.blank.needsUpdate = true;

    this.blankShore = new DataTexture(new Uint8Array([255]), 1, 1, RedFormat, UnsignedByteType);
    this.blankShore.needsUpdate = true;

    // The sea: a flat sheet that follows the camera, drawn first and kept out of the depth buffer (see terrain.ts for why).
    this.sea = ocean.sheet();
    this.group.add(this.sea);
    this.tileMaterial = this.makeSharedMaterial();
  }

  /** Change the relief shading or the close-up detail while running. */
  setGround(settings: Partial<GroundSettings>): void {
    if (settings.relief !== undefined) this.ground.uRelief.value = settings.relief;
    if (settings.detail !== undefined) this.ground.uDetail.value = settings.detail;
    if (settings.delight !== undefined) this.ground.uDelight.value = settings.delight;
  }

  private makeSharedMaterial(): MeshPhysicalNodeMaterial {
    const material = new MeshPhysicalNodeMaterial({
      metalness: 0.0,
      roughness: 0.85,
      ior: 1.38,
      envMapIntensity: 0.85,
    });
    const half = this.data.grid.tileM / 2;
    const photoTexNode = texture(this.blank);
    const shoreTexNode = texture(this.blankShore);
    const landTexNode = texture(this.blankLand);
    const uFlags = uniform(new Vector4(0, 0, 0, 0));
    const uTileOriginKm = uniform(new Vector2(0, 0));
    const uNoiseOffUniforms = DETAIL_SCALES.map(() => uniform(new Vector2(0, 0)));

    uFlags.onObjectUpdate(({ object }: { object?: unknown }) => {
      const tile = (object as Mesh | undefined)?.userData?.tile as TileUniformData | undefined;
      if (!tile) return;
      photoTexNode.value = tile.photo;
      shoreTexNode.value = tile.shore;
      landTexNode.value = tile.land;
      uFlags.value.copy(tile.flags);
      uTileOriginKm.value.copy(tile.tileOriginKm);
      for (let k = 0; k < DETAIL_SCALES.length; k++) {
        uNoiseOffUniforms[k]!.value.copy(tile.noiseOff[k]!);
      }
    });

    const uHasShore = uFlags.x;
    const uHasLand = uFlags.y;
    const uHasLake = uFlags.z;
    const uNoiseOffNodes = uNoiseOffUniforms as unknown as TslVal[];

    const aSea = attribute('aSea', 'float');
    const aNrm = attribute('aNrm', 'vec4');
    const tile = positionLocal.xz.toVar();
    const vOcRel = positionWorld.sub(cameraPosition).toVar();
    const viewDist = max(length(vOcRel), 1.0).toVar();
    const toCam = normalize(vOcRel.negate()).toVar();
    const oRel = vOcRel.xz.toVar();
    const oDx = dFdx(oRel).toVar();
    const oDy = dFdy(oRel).toVar();

    const groundEval = createGroundDetailNode(this.data.grid.tileM, {
      uNoiseTex: this.ground.uNoiseTex,
      uGroundNrmTex: this.ground.uGroundNrmTex,
      uLandTex: landTexNode,
      uHasLand,
      uNoiseOff: uNoiseOffNodes,
      uTileOriginKm: uTileOriginKm as unknown as TslVal,
      uRelief: this.ground.uRelief as unknown as TslVal,
      uDetail: this.ground.uDetail as unknown as TslVal,
      vNrm: aNrm.xyz,
    });
    const lakeNodes = createLakeNodes(this.data.grid.tileM, landTexNode, this.ground.uNoiseTex, this.ocean.tsl);

    // Sample shore & lake coverage in uniform control flow for WGSL derivative safety.
    const suv = tile.add(half).div(SHORE_POST_M).add(0.5).div(SHORE_POSTS);
    const shoreRaw = texSampleLod(shoreTexNode, suv, float(0.0)).r.mul(255.0).sub(60.0).toVar();
    const aaShore = max(fwidth(shoreRaw), 0.35).toVar();
    const hasShoreMask = step(0.5, uHasShore).toVar();
    const shoreD = mix(float(1000.0), shoreRaw, hasShoreMask).toVar();
    const water = mix(aSea, smoothstep(aaShore.negate(), aaShore, shoreRaw), hasShoreMask).toVar();
    const wetLand = float(1.0).sub(smoothstep(4.0, 22.0, shoreRaw.negate())).mul(step(shoreRaw, 0.0)).mul(hasShoreMask).toVar();

    const lakeCovRaw = lakeNodes.lakeCoverNode(tile).toVar();
    const lakeCov = lakeCovRaw.mul(step(0.5, uHasLake)).mul(mix(float(1.0), smoothstep(-45.0, -12.0, shoreD), hasShoreMask)).toVar();
    const lakeRimWet = smoothstep(0.08, 0.36, lakeCov).mul(float(1.0).sub(smoothstep(0.38, 0.62, lakeCov))).mul(float(1.0).sub(water)).toVar();
    const edgeWet = max(wetLand, lakeRimWet.mul(0.85)).toVar();

    const wpos = vec2(vOcRel.x, vOcRel.z.negate()).toVar();
    const worldY = positionWorld.y.toVar();
    const groundSun = wxGroundSunVisNode(wpos, worldY).toVar();
    // The satellite photo was taken with the sun about 40 degrees up in the south-south-east, so the slopes facing that way are bright in the
    // picture and the slopes facing away are dark. The game lights the land again with its own sun, which would count the shading twice (and
    // leave the hills lit from the wrong side whenever the game sun is somewhere else). So the shading the photo's sun would have given each
    // slope is divided back out here, using the slope of the 64 m height mesh. Small-scale shadow that the mesh cannot see stays in the photo.
    const photoRaw = photoTexNode.rgb;
    const nTerrain = normalize(aNrm.xyz);
    const acqShade = clamp(dot(nTerrain, vec3(ACQ_SUN.x, ACQ_SUN.y, ACQ_SUN.z)), 0.0, 1.0).mul(1.0 - ACQ_SKY).add(ACQ_SKY);
    const acqFlat = ACQ_SUN.y * (1.0 - ACQ_SKY) + ACQ_SKY;
    const delightGain = mix(float(1.0), clamp(float(acqFlat).div(acqShade), 0.6, 1.7), this.ground.uDelight as unknown as TslVal);
    const photoCol = photoRaw.mul(delightGain).toVar();

    const gd = groundEval(photoCol, tile, viewDist, edgeWet, worldY);
    const landAlbedo = mix(
      gd.albedo,
      max(gd.albedo.mul(vec3(0.76, 0.81, 0.86)), vec3(0.18, 0.17, 0.15)),
      wetLand.mul(0.75),
    ).mul(wxCloudShadowTintNode(groundSun)).toVar();

    const lakeW = smoothstep(0.35, 0.65, lakeCov).mul(float(1.0).sub(water)).toVar();
    const waterMask = clamp(water.add(lakeW), 0.0, 1.0).toVar();
    const landMask = float(1.0).sub(waterMask).toVar();

    material.colorNode = mix(landAlbedo.mul(landMask), mix(vec3(0.85, 0.05, 0.05), vec3(0.9, 0.9, 0.8), horizonVisNode(wpos, worldY)).mul(landMask), horizonUniforms.debug);
    material.roughnessNode = mix(gd.roughness, float(1.0), waterMask);
    // Build G3: puddles (and a faint sheen on flat wet ground) mirror last frame's picture; that replaces most of the painted-sky specular there.
    const wetRefl = wetGroundReflection(vOcRel, gd.normalW, gd.wetMirror.mul(landMask)).toVar();
    material.specularIntensityNode = gd.specWeight.mul(landMask).mul(float(1.0).sub(wetRefl.w.mul(0.6)));
    material.aoNode = landMask;
    material.normalNode = transformNormalToView(normalize(mix(gd.normalW, vec3(0.0, 1.0, 0.0), waterMask)));
    material.receivedShadowNode = Fn(([shadow]: [TslVal]) => shadow.mul(mix(0.14, 1.0, groundSun)).mul(landMask)) as never;
    material.emissiveNode = Fn(() => {
      const mieDist = smoothstep(4000.0, 46000.0, viewDist);
      const sunAlign = pow(max(dot(vOcRel.div(viewDist), normalize(atmoUniforms.sunDir)), 0.0), 5.0);
      const mieInscatter = atmoUniforms.sunTint.mul(mieDist.mul(sunAlign).mul(0.22).mul(wxTslUniforms.light.y)).mul(mix(0.35, 1.0, groundSun));
      const groundAmbientBounce = landAlbedo.mul(wxTslUniforms.amb).mul(wxTslUniforms.light.y).mul(0.22);
      const out = mieInscatter.add(groundAmbientBounce).mul(landMask).add(wetRefl.xyz).toVar();
      If(water.greaterThan(0.002), () => {
        const shallowEstimate = landAlbedo.mul(wxTslUniforms.grade).mul(mix(0.45, 1.0, groundSun));
        out.addAssign(this.ocean.tsl.oceanColor(oRel, oDx, oDy, toCam, shoreD, shallowEstimate).mul(water));
      });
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
        out.addAssign(lakeCol.mul(lakeW));
      });
      return out;
    })();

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
      flags: new Vector4(0, 0, 0, 0),
      tileOriginKm: new Vector2(g.centreX(tx) / 1000, -g.centreY(ty) / 1000),
      noiseOff: offsets,
    };
    const node: TileNode = {
      tx, ty, key, group, meshes: new Array<Mesh | null>(TERRAIN_LEVELS).fill(null), level: -1, uniformData,
      overview: null, overviewPending: false, detail: null, detailPending: false,
      shore: null, shorePending: false, shoreTexture: null,
      landTexture: null, landPending: false,
    };
    this.nodes.set(key, node);
    return node;
  }

  private release(node: TileNode): void {
    for (const m of node.meshes) if (m) m.geometry.dispose();
    node.overview?.dispose();
    node.detail?.dispose();
    node.shoreTexture?.dispose();
    node.landTexture?.dispose();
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
    }, () => {
      node.landPending = false;
    });
  }

  private startDetail(node: TileNode): void {
    const bytes = this.data.streamer.imagery.get(node.key);
    if (!bytes || node.detailPending || node.detail || this.detailLoads >= 2) return;
    node.detailPending = true;
    this.detailLoads++;
    void photoTexture(bytes, this.anisotropy).then((t) => {
      this.detailLoads--;
      node.detailPending = false;
      if (this.nodes.get(node.key) !== node || node.level < 0 || node.level > DETAIL_PHOTO_MAX_LEVEL + 1) {
        t.dispose();
        return;
      }
      node.detail = t;
    });
  }

  private build(node: TileNode, level: number): void {
    const g = this.data.grid;
    const mesh = buildTileMesh(g, node.tx, node.ty, level, (x, y) => this.sim.groundHeight(x, y), node.shore);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    geo.setAttribute('uv', new BufferAttribute(mesh.uvs, 2));
    geo.setAttribute('aSea', new BufferAttribute(mesh.sea, 1));
    geo.setAttribute('aNrm', new BufferAttribute(mesh.normals, 4, true));
    geo.setIndex(new BufferAttribute(mesh.indices, 1));
    geo.computeBoundingSphere();
    const m = new Mesh(geo, this.tileMaterial);
    m.userData.tile = node.uniformData;
    m.receiveShadow = true;
    m.visible = false;
    node.group.add(m);
    node.meshes[level] = m;
    this.generation++;
  }

  /** The tile meshes that are drawn right now (for the mountain-shadow height map). */
  visibleMeshes(): Mesh[] {
    this.group.updateMatrixWorld(true);
    const out: Mesh[] = [];
    for (const node of this.nodes.values()) {
      if (!node.group.visible) continue;
      for (const m of node.meshes) if (m && m.visible) out.push(m);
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
      this.startOverview(node);
      this.startShore(node);
      this.syncLand(node);
      if (level <= DETAIL_PHOTO_MAX_LEVEL) this.startDetail(node);
      else if (node.detail && d > this.limits[DETAIL_PHOTO_MAX_LEVEL]! * 1.4) {
        node.detail.dispose();
        node.detail = null;
      }
      if (!node.meshes[level]) {
        if (this.canBuild(node, level)) wantBuild.push({ node, level, d });
        // The sharp level waits for its fine height tile, which streams in a little behind the aircraft. Until it arrives show a coarse mesh,
        // so a tile that comes into range with nothing built (the start of a flight, or a longer scenery reach) is never a hole in the ground.
        else if (level < 2 && !node.meshes.some((m) => m) && this.canBuild(node, 2)) wantBuild.push({ node, level: 2, d });
      }
    }

    wantBuild.sort((a, b) => a.d - b.d);
    for (const w of wantBuild) {
      if (performance.now() - started > budgetMs) break;
      this.build(w.node, w.level);
    }

    for (const node of this.nodes.values()) {
      if (node.level < 0) continue;
      // Show the wanted level if it exists, otherwise the closest level that does, so a tile never blinks out while it refines.
      let show = -1;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        if (!node.meshes[k]) continue;
        if (show < 0 || Math.abs(k - node.level) < Math.abs(show - node.level)) show = k;
      }
      const ready = node.overview !== null || node.detail !== null;
      node.group.visible = show >= 0 && ready;
      node.uniformData.photo = node.detail ?? node.overview ?? this.blank;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        const m = node.meshes[k];
        if (!m) continue;
        const wasVisible = m.visible;
        m.visible = k === show;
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
        if (!node.meshes[node.level] && this.canBuild(node, node.level)) waiting++;
      }
      if (waiting === 0 && this.detailLoads === 0) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  stats(): TerrainStats {
    let tilesVisible = 0;
    let trianglesBuilt = 0;
    let detailPhotos = 0;
    let waiting = 0;
    for (const node of this.nodes.values()) {
      if (node.group.visible) tilesVisible++;
      if (node.detail) detailPhotos++;
      if (node.overviewPending || node.detailPending) waiting++;
      for (const m of node.meshes) if (m && m.visible) trianglesBuilt += (m.geometry.index?.count ?? 0) / 3;
    }
    return { tilesVisible, trianglesBuilt, detailPhotos, waiting };
  }
}

/** Does this tile's ground-cover map hold any water at all (a few cells or more)? Tiles with none skip the lake code in the shader. */
export function hasInlandWater(field: LandCoverField): boolean {
  let n = 0;
  const b = field.bytes;
  for (let i = 0; i < b.length; i++) if (lcClass(b[i]!) === GROUND.water && ++n >= 6) return true;
  return false;
}
