import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  FrontSide,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Vector2,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Discard,
  attribute,
  cameraPosition,
  clamp,
  distance,
  dot,
  float,
  Fn,
  max,
  mix,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  vertexColor,
  viewportCoordinate,
} from 'three/tsl';
import type { World } from '../sim';
import type { AirfieldSurfaceMask } from '../world/airfieldMask';
import {
  COVER_PATCH_M,
  COVER_STRIDE,
  generateGroundCoverPatch,
  sampleLandByte,
  type CoverExclusion,
} from '../world/groundCover';
import type { LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import { SCENERY_PROFILES, type SceneryProfile } from '../world/scenery';
import { meshHeightAt } from '../world/tileMesh';
import { ATLAS_UV, getFloraAtlas } from './floraAtlas';
import { travelDirection } from './oceanSpectrum';
import { isBatchInViewSector, quantizeHeadingSector } from '../world/frustumCull';
import { applyPlanetCurvatureInstancedNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { coverageAlpha, coverageCutoffThreshold, ignNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { newTreeSway, swayStrength } from './treeMaterial';
import type { WeatherUniforms } from './weatherUniforms';

// GPU-instanced procedural 3D ground cover across Iceland:
// streams 800 m patches around the aircraft populated with volcanic basalt boulders,
// mossy lava hummocks ("hraun"), sub-arctic dwarf birch/willow scrub, and arctic heather tussocks.

type CoverKind = 0 | 1 | 2 | 3;

interface CoverKindData {
  kind: CoverKind;
  count: number;
  /** Local matrices whose `[12..14]` hold world `(wx, h - 0.12, -wy)`. */
  matrices: Float32Array;
  colors: Float32Array;
  snow: Float32Array;
  coverH: Float32Array;
}

interface CoverPool {
  kind: CoverKind;
  mesh: InstancedMesh;
  geo: BufferGeometry;
  baseGeo: BufferGeometry;
  mat: MeshStandardNodeMaterial;
  tris: number;
  cap: number;
  snowAttr: InstancedBufferAttribute;
  coverHAttr: InstancedBufferAttribute;
}

interface CoverPatch {
  px: number;
  py: number;
  cx: number;
  cy: number;
  kinds: Array<CoverKindData | null>;
  visible: boolean;
  empty: boolean;
}

export interface GroundCoverStats {
  patches: number;
  drawn: number;
  instances: number;
  triangles: number;
}

/** Deterministic PRNG for building procedural prop geometries once at startup. */
function geomHash(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Merge several non-indexed BufferGeometries that share `position`, `normal`, `color` (RGBA), and `uv`. */
function mergeGeoms(parts: BufferGeometry[]): BufferGeometry {
  let totalVerts = 0;
  for (const g of parts) totalVerts += g.getAttribute('position').count;
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 4);
  const uvs = new Float32Array(totalVerts * 2);
  let off = 0;
  for (const g of parts) {
    const p = g.getAttribute('position') as BufferAttribute;
    const n = g.getAttribute('normal') as BufferAttribute;
    const c = g.getAttribute('color') as BufferAttribute;
    const u = g.getAttribute('uv') as BufferAttribute;
    pos.set(p.array as Float32Array, off * 3);
    nrm.set(n.array as Float32Array, off * 3);
    col.set(c.array as Float32Array, off * 4);
    uvs.set(u.array as Float32Array, off * 2);
    off += p.count;
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  out.setAttribute('color', new BufferAttribute(col, 4));
  out.setAttribute('uv', new BufferAttribute(uvs, 2));
  return out;
}

/** Map local xz coords cleanly into `ATLAS_UV.basaltMoss` for seamless volcanic basalt & moss grain. */
function assignBasaltUvs(geom: BufferGeometry): void {
  const pos = geom.getAttribute('position') as BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const du = u1 - u0;
  const dv = v1 - v0;
  for (let i = 0; i < pos.count; i++) {
    const u = Math.min(1, Math.max(0, pos.getX(i) * 0.72 + 0.5));
    const v = Math.min(1, Math.max(0, pos.getZ(i) * 0.72 + 0.5));
    uvs[i * 2] = u0 + u * du;
    uvs[i * 2 + 1] = v0 + v * dv;
  }
  geom.setAttribute('uv', new BufferAttribute(uvs, 2));
}

/** Faceted angular Icelandic volcanic basalt boulder (1 m height, 1 m width nominal; base embedded to y = -0.24). */
function buildRockGeometry(): BufferGeometry {
  const raw = new IcosahedronGeometry(0.5, 1);
  const base = raw.index ? raw.toNonIndexed() : raw;
  const pos = base.getAttribute('position') as BufferAttribute;
  const count = pos.count;
  // Quantise vertex positions so shared corners deform identically before flat-normal computation.
  for (let i = 0; i < count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const qx = Math.round(x * 100);
    const qy = Math.round(y * 100);
    const qz = Math.round(z * 100);
    const key = qx * 73856093 ^ qy * 19349663 ^ qz * 83492791;
    const r = 0.78 + 0.40 * geomHash(key);
    x *= r * 1.08;
    z *= r * 0.96;
    // Flatten underside and push crest up to [−0.22 .. 1.0]
    y = y < 0 ? y * 0.44 : y * (1.55 + 0.35 * geomHash(key + 7));
    pos.setXYZ(i, x, y, z);
  }
  base.computeVertexNormals();
  const nrm = base.getAttribute('normal') as BufferAttribute;
  const col = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i);
    const ny = Math.max(0, nrm.getY(i));
    const ao = 0.52 + 0.48 * Math.min(1, Math.max(0, (y + 0.15) / 1.05));
    const top = Math.min(1, Math.max(0, (ny - 0.35) / 0.55));
    col[i * 4] = ao;
    col[i * 4 + 1] = ao * 1.01;
    col[i * 4 + 2] = ao * 1.04;
    col[i * 4 + 3] = top; // snow-cap weight
  }
  base.setAttribute('color', new BufferAttribute(col, 4));
  assignBasaltUvs(base);
  return base;
}

/** Billowing Icelandic mossy lava hummock ("hraun"): dark basalt skirt crowned with plump olive-moss cushion lobes. */
function buildLavaMoundGeometry(): BufferGeometry {
  const lobes: Array<[number, number, number, number, number]> = [
    [0, 0.36, 0, 0.54, 0.62],
    [0.24, 0.24, 0.14, 0.34, 0.42],
    [-0.22, 0.22, -0.12, 0.32, 0.40],
  ];
  const parts: BufferGeometry[] = [];
  for (let l = 0; l < lobes.length; l++) {
    const [ox, oy, oz, rx, ry] = lobes[l]!;
    const rawG = new IcosahedronGeometry(1, 1);
    const g = rawG.index ? rawG.toNonIndexed() : rawG;
    const pos = g.getAttribute('position') as BufferAttribute;
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const qx = Math.round(x * 100);
      const qy = Math.round(y * 100);
      const qz = Math.round(z * 100);
      const h = 0.86 + 0.28 * geomHash((qx * 73856093) ^ (qy * 19349663) ^ (qz * 83492791) ^ (l * 997));
      x = ox + x * rx * h;
      z = oz + z * rx * h;
      y = y < -0.15 ? -0.22 : oy + y * ry * h;
      pos.setXYZ(i, x, y, z);
    }
    g.computeVertexNormals();
    const nrm = g.getAttribute('normal') as BufferAttribute;
    const col = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const y = pos.getY(i);
      const ny = Math.max(0, nrm.getY(i));
      // Dark volcanic basalt base transitioning into plush mossy cushion top
      const mossMix = Math.min(1, Math.max(0, (y - 0.10) / 0.48)) * (0.4 + 0.6 * ny);
      const baseAo = 0.36 + 0.64 * mossMix;
      col[i * 4] = baseAo * (0.85 + 0.15 * mossMix);
      col[i * 4 + 1] = baseAo * (0.86 + 0.22 * mossMix);
      col[i * 4 + 2] = baseAo * (0.88 - 0.16 * mossMix);
      col[i * 4 + 3] = Math.min(1, Math.max(0, (ny - 0.45) / 0.5));
    }
    g.setAttribute('color', new BufferAttribute(col, 4));
    assignBasaltUvs(g);
    parts.push(g);
  }
  return mergeGeoms(parts);
}

/** Gnarled low sub-arctic dwarf birch / willow scrub bush built of crossed botanical birch-sprig cards (18 tris). */
function buildScrubGeometry(): BufferGeometry {
  const cards = 3;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.birch;

  for (let c = 0; c < cards; c++) {
    const ang = (c / cards) * Math.PI + 0.22;
    const ox = (geomHash(c * 71 + 3) - 0.5) * 0.14;
    const oz = (geomHash(c * 113 + 9) - 0.5) * 0.14;
    const hw = 0.48 + 0.12 * geomHash(c * 41);
    const ht = 0.85 + 0.20 * geomHash(c * 97);
    const dx = Math.cos(ang) * hw;
    const dz = Math.sin(ang) * hw;
    const nx = -Math.sin(ang) * 0.45;
    const ny = 0.89;
    const nz = Math.cos(ang) * 0.45;

    pos.push(
      ox - dx, -0.06, oz - dz, ox + dx, -0.06, oz + dz, ox + dx, ht, oz + dz,
      ox - dx, -0.06, oz - dz, ox + dx, ht, oz + dz, ox - dx, ht, oz - dz,
    );
    for (let v = 0; v < 6; v++) nrm.push(nx, ny, nz);
    uvs.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
    col.push(
      0.34, 0.35, 0.32, 0.0,
      0.34, 0.35, 0.32, 0.0,
      1.04, 1.04, 0.94, 0.45,
      0.34, 0.35, 0.32, 0.0,
      1.04, 1.04, 0.94, 0.45,
      1.04, 1.04, 0.94, 0.45,
    );
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

/** Low splayed arctic heather & sedge tussock clump (slender botanical rosette, UV-textured). */
function buildTussockGeometry(): BufferGeometry {
  const blades = 9;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const uvs: number[] = [];
  const { u0, v0, u1, v1 } = ATLAS_UV.basaltMoss;
  const uMid = (u0 + u1) * 0.5;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (geomHash(b * 37) - 0.5) * 0.32;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const w0 = 0.055;
    const rOut = 0.36 + 0.14 * geomHash(b * 91 + 5);
    const hTop = 0.62 + 0.28 * geomHash(b * 53 + 11);
    const x0 = ca * 0.04 - tx * w0;
    const z0 = sa * 0.04 - tz * w0;
    const x1 = ca * 0.04 + tx * w0;
    const z1 = sa * 0.04 + tz * w0;
    const xt = ca * rOut;
    const zt = sa * rOut;
    const nx = ca * 0.35;
    const ny = 0.93;
    const nz = sa * 0.35;
    pos.push(x0, -0.06, z0, x1, -0.06, z1, xt, hTop, zt);
    nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    uvs.push(u0, v0, u1, v0, uMid, v1);
    col.push(0.38, 0.38, 0.34, 0, 0.38, 0.38, 0.34, 0, 1.08, 1.06, 0.94, 0.6);
    pos.push(x1, -0.06, z1, x0, -0.06, z0, xt, hTop, zt);
    nrm.push(-nx, ny, -nz, -nx, ny, -nz, -nx, ny, -nz);
    uvs.push(u1, v0, u0, v0, uMid, v1);
    col.push(0.38, 0.38, 0.34, 0, 0.38, 0.38, 0.34, 0, 1.08, 1.06, 0.94, 0.6);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  return g;
}

const COVER_PALETTE = {
  rock: [new Color('#26292e'), new Color('#474a4f')] as const,
  lavaMound: [new Color('#2a311e'), new Color('#42482c')] as const,
  scrub: [new Color('#27351b'), new Color('#444f29')] as const,
  tussock: [new Color('#3c3e24'), new Color('#554f30')] as const,
};

function makeCoverMaterial(
  sway: ReturnType<typeof newTreeSway>,
  fadeRange: { value: Vector2 },
  withSway: boolean,
  alphaTestCards = false,
): MeshStandardNodeMaterial {
  const uSway = uniform(sway.value);
  const uCoverFade = uniform(fadeRange.value);
  const mat = new MeshStandardNodeMaterial({
    roughness: 0.88,
    metalness: 0.0,
    side: alphaTestCards ? DoubleSide : FrontSide,
  });
  mat.onBeforeRender = () => {
    uSway.value.copy(sway.value);
    uCoverFade.value.copy(fadeRange.value);
  };

  const aSnowMix = attribute('aSnowMix', 'float');
  const aCoverH = attribute('aCoverH', 'vec3'); // worldX, worldY(north), instanceHeight
  const coverOrgXZ = vec2(aCoverH.x, aCoverH.y.negate());

  if (withSway) {
    mat.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const bend = clamp(positionGeometry.y, 0.0, 1.0);
      const b2 = bend.mul(bend);
      const sw = uSway.z;
      const t = uSway.w;
      const ph = coverOrgXZ.x.mul(0.41).add(coverOrgXZ.y.mul(0.57));
      const gust = float(0.5).add(sin(t.mul(0.65).sub(dot(coverOrgXZ, uSway.xy).mul(0.018))).mul(0.5));
      const swayAmp = float(0.06).add(sin(t.mul(4.2).add(ph)).mul(0.05)).mul(sw).mul(float(0.4).add(gust.mul(0.6))).mul(aCoverH.z).mul(b2);
      p.x.addAssign(uSway.x.mul(swayAmp));
      p.z.addAssign(uSway.y.mul(swayAmp));
      return applyPlanetCurvatureInstancedNode(p, coverOrgXZ, aCoverH.z);
    })();
  } else {
    mat.positionNode = applyPlanetCurvatureInstancedNode(positionLocal, coverOrgXZ, aCoverH.z);
  }

  const vCoverPres = float(1.0).sub(smoothstep(uCoverFade.x, uCoverFade.y, distance(coverOrgXZ, cameraPosition.xz))).toVarying('vCoverPres');
  const vSnow = aSnowMix.toVarying('vCoverSnow');
  const vCovUv = uv().toVarying('vCoverUv');
  const vCol = vertexColor();
  const atlas = getFloraAtlas();
  const cOcRel = positionWorld.sub(cameraPosition);
  const cTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(cOcRel.x, cOcRel.z.negate()), cTrueY).toVar();
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  mat.colorNode = Fn(() => {
    const texSample = texture(atlas.colorTex, vCovUv).toVar();
    const cardCover = (alphaTestCards ? coverageAlpha(texSample.a, 0.32) : float(1.0)).toVar();
    if (alphaTestCards) {
      Discard(cardCover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
    }
    const detailSample = texture(atlas.detailTex, vCovUv).toVar();

    // NodeMaterial auto-multiplies colorNode by vInstanceColor when InstancedMesh has instanceColor;
    // un-tint pure alpine snow dusting so dark volcanic palette doesn't muddy bright snow caps.
    const instCol = varyingProperty('vec3', 'vInstanceColor');
    const snowUntint = vec3(0.86, 0.90, 0.95).div(max(instCol, vec3(0.02)));
    const snowW = clamp(vSnow.mul(vCol.a).mul(0.92), 0.0, 0.92);
    const texturedRgb = vCol.rgb.mul(texSample.rgb).mul(detailSample.b).mul(1.16);
    const covCol = mix(texturedRgb, snowUntint, snowW).mul(wxCloudShadowTintNode(cloudVis)).toVar();

    if (alphaTestCards || withSway) {
      const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
      const sss = pow(clamp(dot(viewDir.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0)
        .mul(clamp(wxTslUniforms.light.y, 0.0, 1.0))
        .mul(cloudVis)
        .mul(0.38);
      covCol.addAssign(covCol.mul(vec3(0.65, 0.85, 0.25)).mul(sss));
    }

    const covWet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
    return vec4(
      covCol.mul(mix(1.0, 0.78, covWet.mul(0.55))).mul(mix(0.74, 1.0, clamp(wxTslUniforms.light.y, 0.0, 1.0))),
      cardCover,
    );
  })();
  mat.alphaToCoverage = alphaTestCards;

  mat.opacityNode = Fn(() => {
    const covIgn = ignNode(viewportCoordinate.xy);
    Discard(vCoverPres.lessThanEqual(covIgn));
    return float(1.0);
  })();

  return mat;
}

export class WorldGroundCover {
  readonly group = new Group();
  private sway = newTreeSway();
  private rangeFar: number;
  private rangeNear: number;
  private density: number;
  private fadeMain: { value: Vector2 };
  private fadeTussock: { value: Vector2 };
  private rockGeo: BufferGeometry;
  private moundGeo: BufferGeometry;
  private scrubGeo: BufferGeometry;
  private tussockGeo: BufferGeometry;
  private rockMat: MeshStandardNodeMaterial;
  private moundMat: MeshStandardNodeMaterial;
  private scrubMat: MeshStandardNodeMaterial;
  private tussockMat: MeshStandardNodeMaterial;
  private patches = new Map<string, CoverPatch>();
  private pools: [CoverPool, CoverPool, CoverPool, CoverPool];
  private poolOriginX = Number.NaN;
  private poolOriginY = Number.NaN;
  private stat: GroundCoverStats = { patches: 0, drawn: 0, instances: 0, triangles: 0 };

  constructor(
    private data: LoadedWorld | null,
    private sim: World,
    private fields: Map<number, LandCoverField> | null,
    private exclusions: readonly CoverExclusion[] = [],
    profile: SceneryProfile = SCENERY_PROFILES.medium,
    _weatherUniforms?: WeatherUniforms,
    private airfieldMask?: AirfieldSurfaceMask,
  ) {
    void _weatherUniforms;
    // Range & density tuned per scenery tier so frame rate stays locked high.
    if (profile.level === 'low') {
      this.rangeFar = 680;
      this.rangeNear = 460;
      this.density = 0.55;
    } else if (profile.level === 'high') {
      this.rangeFar = 1450;
      this.rangeNear = 960;
      this.density = 1.3;
    } else {
      this.rangeFar = 1080;
      this.rangeNear = 720;
      this.density = 1.0;
    }
    this.fadeMain = { value: new Vector2(this.rangeFar * 0.78, this.rangeFar) };
    this.fadeTussock = { value: new Vector2(this.rangeNear * 0.72, this.rangeNear) };

    this.rockGeo = buildRockGeometry();
    this.moundGeo = buildLavaMoundGeometry();
    this.scrubGeo = buildScrubGeometry();
    this.tussockGeo = buildTussockGeometry();

    this.rockMat = makeCoverMaterial(this.sway, this.fadeMain, false, false);
    this.moundMat = makeCoverMaterial(this.sway, this.fadeMain, false, false);
    this.scrubMat = makeCoverMaterial(this.sway, this.fadeMain, profile.treeSway, true);
    this.tussockMat = makeCoverMaterial(this.sway, this.fadeTussock, profile.treeSway, false);

    this.pools = [
      this.createPool(0, this.rockGeo, this.rockMat, 12288),
      this.createPool(1, this.moundGeo, this.moundMat, 12288),
      this.createPool(2, this.scrubGeo, this.scrubMat, 12288),
      this.createPool(3, this.tussockGeo, this.tussockMat, 12288),
    ];
  }

  private createPool(kind: CoverKind, baseGeo: BufferGeometry, mat: MeshStandardNodeMaterial, cap: number): CoverPool {
    const geo = new BufferGeometry();
    geo.setAttribute('position', baseGeo.getAttribute('position'));
    geo.setAttribute('normal', baseGeo.getAttribute('normal'));
    geo.setAttribute('color', baseGeo.getAttribute('color'));
    geo.setAttribute('uv', baseGeo.getAttribute('uv'));
    const snowAttr = new InstancedBufferAttribute(new Float32Array(cap), 1);
    const coverHAttr = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    geo.setAttribute('aSnowMix', snowAttr);
    geo.setAttribute('aCoverH', coverHAttr);
    const mesh = new InstancedMesh(geo, mat, cap);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.group.add(mesh);
    return {
      kind,
      mesh,
      geo,
      baseGeo,
      mat,
      tris: baseGeo.getAttribute('position').count / 3,
      cap,
      snowAttr,
      coverHAttr,
    };
  }

  private ensurePoolCap(kind: CoverKind, needed: number): CoverPool {
    const cur = this.pools[kind];
    if (needed <= cur.cap) return cur;
    this.group.remove(cur.mesh);
    cur.geo.dispose();
    cur.mesh.dispose();
    const next = this.createPool(kind, cur.baseGeo, cur.mat, Math.max(cur.cap * 2, needed));
    this.pools[kind] = next;
    return next;
  }

  /** Set live wind from the weather rig so dwarf birch scrub & heather tussocks sway in gusts. */
  setWind(fromDeg: number, speedMs: number, timeS: number): void {
    const [dx, dy] = travelDirection(fromDeg);
    this.sway.value.set(dx, -dy, swayStrength(speedMs), timeS);
  }

  private buildKindData(
    kind: CoverKind,
    buf: Float32Array,
    count: number,
    palette: readonly [Color, Color],
  ): CoverKindData | null {
    if (count === 0) return null;
    const matrices = new Float32Array(count * 16);
    const colors = new Float32Array(count * 3);
    const snow = new Float32Array(count);
    const coverH = new Float32Array(count * 3);
    const tmp = new Color();
    const [dark, light] = palette;

    for (let i = 0; i < count; i++) {
      const o = i * COVER_STRIDE;
      const wx = buf[o]!;
      const wy = buf[o + 1]!;
      const h = buf[o + 2]!;
      const w = buf[o + 3]!;
      const ht = buf[o + 4]!;
      const yaw = buf[o + 5]!;
      const tint = buf[o + 6]!;
      snow[i] = buf[o + 7]!;
      coverH[i * 3] = wx;
      coverH[i * 3 + 1] = wy;
      coverH[i * 3 + 2] = ht;

      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const k = i * 16;
      matrices[k] = cs * w; matrices[k + 1] = 0; matrices[k + 2] = -sn * w; matrices[k + 3] = 0;
      matrices[k + 4] = 0; matrices[k + 5] = ht; matrices[k + 6] = 0; matrices[k + 7] = 0;
      matrices[k + 8] = sn * w; matrices[k + 9] = 0; matrices[k + 10] = cs * w; matrices[k + 11] = 0;
      matrices[k + 12] = wx; matrices[k + 13] = h - 0.12; matrices[k + 14] = -wy; matrices[k + 15] = 1;

      tmp.copy(dark).lerp(light, tint);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    return { kind, count, matrices, colors, snow, coverH };
  }

  private fillPatch(px: number, py: number): CoverPatch {
    const x0 = px * COVER_PATCH_M;
    const y0 = py * COVER_PATCH_M;
    const cx = x0 + COVER_PATCH_M * 0.5;
    const cy = y0 + COVER_PATCH_M * 0.5;
    const g = this.data?.grid ?? null;
    const fMap = this.fields;
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);

    const plan = generateGroundCoverPatch({
      x0,
      y0,
      heightAt: g ? (x, y) => meshHeightAt(g, smooth, x, y) : smooth,
      landByteAt: g && fMap ? (x, y) => sampleLandByte(x, y, g, fMap) : undefined,
      density: this.density,
      exclusions: this.airfieldMask ? undefined : this.exclusions,
      isExcluded: this.airfieldMask ? (x, y) => this.airfieldMask!.isClearedForObstacles(x, y) : undefined,
    });

    const kinds: Array<CoverKindData | null> = [
      this.buildKindData(0, plan.rock, plan.nRock, COVER_PALETTE.rock),
      this.buildKindData(1, plan.lavaMound, plan.nLavaMound, COVER_PALETTE.lavaMound),
      this.buildKindData(2, plan.scrub, plan.nScrub, COVER_PALETTE.scrub),
      this.buildKindData(3, plan.tussock, plan.nTussock, COVER_PALETTE.tussock),
    ];

    return { px, py, cx, cy, kinds, visible: true, empty: kinds.every((k) => k === null) };
  }

  private rebuildPools(ox: number, oy: number): void {
    const counts: [number, number, number, number] = [0, 0, 0, 0];
    for (const patch of this.patches.values()) {
      if (!patch.visible || patch.empty) continue;
      for (const kd of patch.kinds) {
        if (kd) counts[kd.kind] += kd.count;
      }
    }
    for (const kind of [0, 1, 2, 3] as const) {
      const total = counts[kind];
      const pool = this.ensurePoolCap(kind, total);
      const dstMat = pool.mesh.instanceMatrix.array as Float32Array;
      const dstCol = pool.mesh.instanceColor!.array as Float32Array;
      const dstSnow = pool.snowAttr.array as Float32Array;
      const dstCoverH = pool.coverHAttr.array as Float32Array;
      let off = 0;
      if (total > 0) {
        for (const patch of this.patches.values()) {
          if (!patch.visible || patch.empty) continue;
          const kd = patch.kinds[kind];
          if (!kd) continue;
          dstMat.set(kd.matrices, off * 16);
          for (let i = 0; i < kd.count; i++) {
            const base = (off + i) * 16;
            dstMat[base + 12]! -= ox;
            dstMat[base + 14]! += oy;
          }
          dstCol.set(kd.colors, off * 3);
          dstSnow.set(kd.snow, off);
          dstCoverH.set(kd.coverH, off * 3);
          off += kd.count;
        }
        pool.mesh.instanceMatrix.needsUpdate = true;
        pool.mesh.instanceColor!.needsUpdate = true;
        pool.snowAttr.needsUpdate = true;
        pool.coverHAttr.needsUpdate = true;
      }
      pool.mesh.position.set(ox, 0, -oy);
      pool.mesh.count = total;
      pool.mesh.visible = total > 0;
    }
  }

  /** Stream ground cover patches around the camera. At most `maxNew` patches are built per frame to prevent hitches. */
  update(camera: { x: number; y?: number; z: number }, maxNew = 2, vel?: { vx: number; vy: number }, camFwd?: { x: number; z: number }): void {
    // High-altitude fast-skip: above 2,200 m AGL ground cover props have completely dissolved out.
    const cx = camera.x;
    const cy = -camera.z;
    const leadX = (vel?.vx ?? 0) * 1.1;
    const leadY = (vel?.vy ?? 0) * 1.1;
    const sector = camFwd ? quantizeHeadingSector(camFwd.x, -camFwd.z) : null;
    const altAgl = (camera.y ?? 0) - this.sim.groundHeight(cx, cy);
    if (altAgl > this.rangeFar + 400) {
      for (const patch of this.patches.values()) patch.visible = false;
      for (const pool of this.pools) pool.mesh.visible = false;
      this.stat = { patches: this.patches.size, drawn: 0, instances: 0, triangles: 0 };
      return;
    }

    let dirty = false;
    if (!Number.isFinite(this.poolOriginX) || Math.abs(cx - this.poolOriginX) > 10000 || Math.abs(cy - this.poolOriginY) > 10000) {
      this.poolOriginX = Math.round(cx / 10000) * 10000;
      this.poolOriginY = Math.round(cy / 10000) * 10000;
      dirty = true;
    }

    const rCells = Math.ceil((this.rangeFar + COVER_PATCH_M * 0.5) / COVER_PATCH_M);
    const pxc = Math.floor(cx / COVER_PATCH_M);
    const pyc = Math.floor(cy / COVER_PATCH_M);
    const wanted: Array<{ id: string; px: number; py: number; d: number }> = [];

    let drawn = 0;
    let instances = 0;
    let triangles = 0;

    for (let dy = -rCells; dy <= rCells; dy++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const px = pxc + dx;
        const py = pyc + dy;
        const bcx = (px + 0.5) * COVER_PATCH_M;
        const bcy = (py + 0.5) * COVER_PATCH_M;
        const d = Math.hypot(
          Math.max(Math.abs(cx - bcx) - COVER_PATCH_M * 0.5, 0),
          Math.max(Math.abs(cy - bcy) - COVER_PATCH_M * 0.5, 0),
        );
        if (d > this.rangeFar) continue;
        const inView = sector ? isBatchInViewSector(bcx - cx, bcy - cy, COVER_PATCH_M * 0.71, sector.fwdE, sector.fwdN, 300) : true;
        const id = `${px}:${py}`;
        const existing = this.patches.get(id);
        if (!inView) {
          if (existing?.visible) {
            existing.visible = false;
            if (!existing.empty) dirty = true;
          }
          continue;
        }
        if (!existing) {
          // Prioritize patches in front of a fast-moving jet
          const dSort = Math.hypot(bcx - (cx + leadX), bcy - (cy + leadY));
          wanted.push({ id, px, py, d: dSort });
          continue;
        }
        if (!existing.visible) {
          existing.visible = true;
          if (!existing.empty) dirty = true;
        }
        for (const kd of existing.kinds) {
          if (!kd) continue;
          drawn++;
          instances += kd.count;
          triangles += kd.count * this.pools[kd.kind].tris;
        }
      }
    }

    wanted.sort((a, b) => a.d - b.d);
    for (let i = 0; i < wanted.length && i < maxNew; i++) {
      const w = wanted[i]!;
      const patch = this.fillPatch(w.px, w.py);
      this.patches.set(w.id, patch);
      if (!patch.empty) dirty = true;
      for (const kd of patch.kinds) {
        if (!kd) continue;
        drawn++;
        instances += kd.count;
        triangles += kd.count * this.pools[kd.kind].tris;
      }
    }

    // Hide patches beyond range and release ones far behind the aircraft.
    const dropDist = this.rangeFar * 1.55 + COVER_PATCH_M;
    for (const [id, patch] of this.patches) {
      const d = Math.hypot(
        Math.max(Math.abs(cx - patch.cx) - COVER_PATCH_M * 0.5, 0),
        Math.max(Math.abs(cy - patch.cy) - COVER_PATCH_M * 0.5, 0),
      );
      if (d > dropDist) {
        if (patch.visible && !patch.empty) dirty = true;
        this.patches.delete(id);
      } else if (d > this.rangeFar && patch.visible) {
        patch.visible = false;
        if (!patch.empty) dirty = true;
      }
    }

    if (dirty) this.rebuildPools(this.poolOriginX, this.poolOriginY);
    this.stat = { patches: this.patches.size, drawn, instances, triangles };
  }

  /** Build all ground cover patches around the starting point before the first frame. */
  prime(x: number, y: number): void {
    this.update({ x, y: this.sim.groundHeight(x, y) + 50, z: -y }, 100);
  }

  stats(): GroundCoverStats {
    return this.stat;
  }
}
