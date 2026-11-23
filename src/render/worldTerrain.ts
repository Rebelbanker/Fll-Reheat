import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial,
  NearestFilter, RedFormat, SRGBColorSpace, Texture, UnsignedByteType, Vector2, Vector3,
} from 'three';
import type { World } from '../sim';
import { LC_CELLS, GROUND, decodeLandCover, lcClass, type LandCoverField } from '../world/landcover';
import { lakeGlsl } from './lakeShader';
import { TERRAIN_LEVELS, TERRAIN_LIMIT_M, terrainLevelFor } from '../world/lod';
import { scaledTerrainLimits } from '../world/scenery';
import type { LoadedWorld } from '../world/loadWorld';
import { SHORE_POSTS, SHORE_POST_M, ShoreField, decodeShore } from '../world/shore';
import { buildTileMesh } from '../world/tileMesh';
import type { Ocean } from './ocean';
import { DETAIL_SCALES, groundDetailGlsl, groundNoiseTexture, groundNormalTexture, noiseOffset } from './groundDetail';

// The whole country as tiles. Each land tile (12.8 km square) is a mesh at one of four levels of detail, picked by distance
// (see src/world/lod.ts). Land is textured with a satellite photo: a small overview photo for every tile, and a sharp detail photo
// (8.3 m per pixel) for the tiles near the aircraft, which the streamer loads and drops as the aircraft moves.
// The terrain is drawn unlit (no scene lights): the photo already has the sun's shading baked in. On top of the photo the shader adds
// relief shading from the height data and close-up detail chosen by the ground-cover map (see groundDetail.ts), then the fog.
//
// The coast. A tile that touches the sea also has a shoreline map (src/world/shore.ts): the distance to the water's edge on a 16 m grid.
// The pixel shader reads it to decide, per pixel, what is water and what is land, so the edge is as sharp and smooth as the map
// rather than as coarse as the mesh. Water pixels are painted by the ocean shader (src/render/ocean.ts), the same code that paints
// the open-sea sheet underneath, with surf and the photo's shallows near the edge. Land pixels just above the edge are darkened to look wet.

interface TileNode {
  tx: number;
  ty: number;
  key: number;
  group: Group;
  meshes: Array<Mesh | null>;
  /** Level wanted by distance (with hysteresis), -1 when too far to draw. */
  level: number;
  material: MeshBasicMaterial;
  overview: Texture | null;
  overviewPending: boolean;
  detail: Texture | null;
  detailPending: boolean;
  /** Shoreline map, once decoded (tiles that touch the sea only). */
  shore: ShoreField | null;
  shorePending: boolean;
  shoreTexture: DataTexture | null;
  /** The material's own uniforms, so the shoreline map can be swapped in when it arrives. */
  shoreUniforms: { uShore: { value: Texture }; uHasShore: { value: number } };
  /** Ground-cover map (what the ground is made of), once decoded; only tiles near the aircraft have one. */
  landTexture: DataTexture | null;
  landPending: boolean;
  landUniforms: { uLand: { value: Texture }; uHasLand: { value: number }; uHasLake: { value: number }; uNoiseOff: { value: Vector2[] }; uTileOriginKm: { value: Vector2 } };
}

export interface GroundSettings {
  /** How strongly the sun lights the shape of the land: 0 = flat photo, 1 = full. */
  relief: number;
  /** How strong the close-up grass / moss / rock detail is: 0 = off. */
  detail: number;
  /** Scales the distance out to which the two sharpest terrain meshes and the sharp satellite photo are used (the scenery tier sets it; 1 = standard). */
  reach: number;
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

export class WorldTerrain {
  readonly group = new Group();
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
  private ground: { uNoise: { value: Texture }; uGroundNrm: { value: Texture }; uRelief: { value: number }; uDetail: { value: number } };

  constructor(private data: LoadedWorld, private sim: World, private ocean: Ocean, anisotropy = 8, ground: Partial<GroundSettings> = {}) {
    this.anisotropy = anisotropy;
    this.limits = scaledTerrainLimits(TERRAIN_LIMIT_M, ground.reach ?? 1);
    this.noise = groundNoiseTexture();
    this.groundNormal = groundNormalTexture();
    this.blankLand = new DataTexture(new Uint8Array([0]), 1, 1, RedFormat, UnsignedByteType);
    this.blankLand.needsUpdate = true;
    this.ground = {
      uNoise: { value: this.noise },
      uGroundNrm: { value: this.groundNormal },
      uRelief: { value: ground.relief ?? 0.7 },
      uDetail: { value: ground.detail ?? 1 },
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
  }

  /** Change the relief shading or the close-up detail while running. */
  setGround(settings: Partial<GroundSettings>): void {
    if (settings.relief !== undefined) this.ground.uRelief.value = settings.relief;
    if (settings.detail !== undefined) this.ground.uDetail.value = settings.detail;
  }

  private makeMaterial(shoreUniforms: TileNode['shoreUniforms'], landUniforms: TileNode['landUniforms']): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ map: this.blank });
    const ocean = this.ocean;
    const half = this.data.grid.tileM / 2;
    const ground = this.ground;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uShore = shoreUniforms.uShore;
      shader.uniforms.uHasShore = shoreUniforms.uHasShore;
      shader.uniforms.uLand = landUniforms.uLand;
      shader.uniforms.uHasLand = landUniforms.uHasLand;
      shader.uniforms.uHasLake = landUniforms.uHasLake;
      shader.uniforms.uNoiseOff = landUniforms.uNoiseOff;
      shader.uniforms.uTileOriginKm = landUniforms.uTileOriginKm;
      shader.uniforms.uNoise = ground.uNoise;
      shader.uniforms.uGroundNrm = ground.uGroundNrm;
      shader.uniforms.uRelief = ground.uRelief;
      shader.uniforms.uDetail = ground.uDetail;
      for (const name of Object.keys(ocean.uniforms)) shader.uniforms[name] = ocean.uniforms[name]!;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aSea;\nattribute vec4 aNrm;\nvarying float vSea;\nvarying vec2 vTile;\nvarying vec3 vOcRel;\nvarying vec3 vNrm;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vSea = aSea;
          vNrm = aNrm.xyz;
          vTile = position.xz;
          vOcRel = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vSea;
          varying vec2 vTile;
          varying vec3 vOcRel;
          uniform sampler2D uShore;
          uniform float uHasShore;
          ${ocean.glsl}
          ${groundDetailGlsl(this.data.grid.tileM)}
          ${lakeGlsl(this.data.grid.tileM)}`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          // Water or land, per pixel. With a shoreline map: distance to the water's edge (positive = sea). Without: the mesh's own flag.
          vec2 oRel = vOcRel.xz;
          vec2 oDx = dFdx(oRel);
          vec2 oDy = dFdy(oRel);
          float shoreD = 1000.0;
          float water = vSea;
          float wetLand = 0.0;
          if (uHasShore > 0.5) {
            vec2 suv = ((vTile + ${half.toFixed(1)}) / ${SHORE_POST_M.toFixed(1)} + 0.5) / ${SHORE_POSTS.toFixed(1)};
            shoreD = texture2D(uShore, suv).r * 255.0 - 60.0;
            float aa = max(fwidth(shoreD), 0.35);
            water = smoothstep(-aa, aa, shoreD);
            wetLand = (1.0 - smoothstep(4.0, 22.0, -shoreD)) * step(shoreD, 0.0);
          }
          // Inland lakes (ground class 10), computed early so lake shores get a damp reflective pebble rim too.
          float lakeCov = 0.0;
          if (uHasLake > 0.5) {
            lakeCov = lakeCover(vTile);
            if (uHasShore > 0.5) lakeCov *= smoothstep(-45.0, -12.0, shoreD);
          }
          float lakeRimWet = smoothstep(0.08, 0.36, lakeCov) * (1.0 - smoothstep(0.38, 0.62, lakeCov)) * (1.0 - water);
          float edgeWet = max(wetLand, lakeRimWet * 0.85);
          // Cloud shadow and overcast at ground point before relief, alpine snow & specular sheen.
          vec2 wpos = vec2(vOcRel.x, -vOcRel.z);
          float worldY = cameraPosition.y + vOcRel.y;
          float groundSun = wxSunVis(wpos, worldY);
          vec3 photoCol = diffuseColor.rgb;
          float viewDist = length(vOcRel);
          vec3 landCol = sf2Ground(diffuseColor.rgb, vTile, vOcRel, viewDist, groundSun, edgeWet, worldY);
          landCol = wxLight(landCol, groundSun);
          // Sun-facing Mie atmospheric in-scattering across distant Icelandic mountains & fjords.
          float mieDist = smoothstep(4000.0, 46000.0, viewDist);
          float sunAlign = pow(max(dot(vOcRel / max(viewDist, 1.0), normalize(uOcSunDir)), 0.0), 5.0);
          landCol += uOcSunTint * (mieDist * sunAlign * 0.22 * uWxLight.y);
          if (wetLand > 0.001) {
            // Wet sand and coastal rock: darker and cooler right above the swash line (now also glinting via coastalWet!).
            landCol = mix(landCol, max(landCol * vec3(0.76, 0.81, 0.86), vec3(0.18, 0.17, 0.15)), wetLand * 0.75);
          }
          float lakeW = smoothstep(0.35, 0.65, lakeCov) * (1.0 - water);
          if (water > 0.002) {
            vec3 seaCol = oceanColour(oRel, oDx, oDy, normalize(-vOcRel), shoreD, landCol);
            diffuseColor.rgb = mix(landCol, seaCol, water);
          } else {
            diffuseColor.rgb = landCol;
          }
          if (lakeW > 0.003) {
            vec3 lakeCol = lakeColour(photoCol, wpos, vec2(oDx.x, -oDx.y), vec2(oDy.x, -oDy.y), normalize(-vOcRel), groundSun, lakeCov);
            diffuseColor.rgb = mix(diffuseColor.rgb, lakeCol, lakeW);
          }`,
        );
    };
    material.customProgramCacheKey = () => 'sf2-world-terrain';
    return material;
  }

  private create(tx: number, ty: number, key: number): TileNode {
    const g = this.data.grid;
    const group = new Group();
    group.position.set(g.centreX(tx), 0, -g.centreY(ty));
    group.visible = false;
    this.group.add(group);
    const shoreUniforms = { uShore: { value: this.blankShore as Texture }, uHasShore: { value: 0 } };
    // Where the noise texture lines up under this tile, worked out in double precision here so the detail is the same on both sides of
    // a tile edge and does not shimmer far from the origin.
    const offsets = DETAIL_SCALES.map((_, k) => {
      const [u, v] = noiseOffset(k, g.centreX(tx), -g.centreY(ty));
      return new Vector2(u, v);
    });
    const landUniforms = {
      uLand: { value: this.blankLand as Texture },
      uHasLand: { value: 0 },
      uHasLake: { value: 0 },
      uNoiseOff: { value: offsets },
      uTileOriginKm: { value: new Vector2(g.centreX(tx) / 1000, -g.centreY(ty) / 1000) },
    };
    const node: TileNode = {
      tx, ty, key, group, meshes: new Array<Mesh | null>(TERRAIN_LEVELS).fill(null), level: -1, material: this.makeMaterial(shoreUniforms, landUniforms),
      overview: null, overviewPending: false, detail: null, detailPending: false,
      shore: null, shorePending: false, shoreTexture: null, shoreUniforms,
      landTexture: null, landPending: false, landUniforms,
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
    node.material.dispose();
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
      node.shoreUniforms.uShore.value = tex;
      node.shoreUniforms.uHasShore.value = 1;
    });
  }

  /** Unpacks the tile's ground-cover map when the streamer has it, and hands it to the shader; gives it back when the streamer drops it. */
  private syncLand(node: TileNode): void {
    const packed = this.data.streamer.landcover.get(node.key);
    if (!packed) {
      if (node.landTexture) {
        node.landTexture.dispose();
        node.landTexture = null;
        node.landUniforms.uLand.value = this.blankLand;
        node.landUniforms.uHasLand.value = 0;
        node.landUniforms.uHasLake.value = 0;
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
      node.landUniforms.uLand.value = tex;
      node.landUniforms.uHasLand.value = 1;
      node.landUniforms.uHasLake.value = hasInlandWater(field) ? 1 : 0;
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
    const m = new Mesh(geo, node.material);
    m.visible = false;
    node.group.add(m);
    node.meshes[level] = m;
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
      node.material.map = node.detail ?? node.overview ?? this.blank;
      for (let k = 0; k < TERRAIN_LEVELS; k++) {
        const m = node.meshes[k];
        if (!m) continue;
        m.visible = k === show;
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
