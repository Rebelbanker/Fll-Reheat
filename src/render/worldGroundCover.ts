import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshLambertMaterial,
  Vector2,
  Vector4,
} from 'three';
import type { World } from '../sim';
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
import { travelDirection } from './oceanSpectrum';
import { newTreeSway, swayStrength } from './treeMaterial';
import type { WeatherUniforms } from './weatherUniforms';

// GPU-instanced procedural 3D ground cover across Iceland:
// streams 800 m patches around the aircraft populated with volcanic basalt boulders,
// mossy lava hummocks ("hraun"), sub-arctic dwarf birch/willow scrub, and arctic heather tussocks.

interface CoverPatch {
  px: number;
  py: number;
  cx: number;
  cy: number;
  meshes: InstancedMesh[];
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

/** Merge several non-indexed BufferGeometries that share `position`, `normal`, and `color` (4-float RGBA). */
function mergeGeoms(parts: BufferGeometry[]): BufferGeometry {
  let totalVerts = 0;
  for (const g of parts) totalVerts += g.getAttribute('position').count;
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const col = new Float32Array(totalVerts * 4);
  let off = 0;
  for (const g of parts) {
    const p = g.getAttribute('position') as BufferAttribute;
    const n = g.getAttribute('normal') as BufferAttribute;
    const c = g.getAttribute('color') as BufferAttribute;
    pos.set(p.array as Float32Array, off * 3);
    nrm.set(n.array as Float32Array, off * 3);
    col.set(c.array as Float32Array, off * 4);
    off += p.count;
    g.dispose();
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  out.setAttribute('color', new BufferAttribute(col, 4));
  return out;
}

/** Faceted angular Icelandic volcanic basalt boulder (1 m height, 1 m width nominal; base embedded to y = -0.24). */
function buildRockGeometry(): BufferGeometry {
  const base = new IcosahedronGeometry(0.5, 1).toNonIndexed();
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
    const g = new IcosahedronGeometry(1, 1).toNonIndexed();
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
    parts.push(g);
  }
  return mergeGeoms(parts);
}

/** Gnarled low sub-arctic dwarf birch / willow scrub bush (multi-lobe asymmetric crown, 1 m nominal height). */
function buildScrubGeometry(): BufferGeometry {
  const puffs: Array<[number, number, number, number, number]> = [
    [0.0, 0.56, 0.0, 0.34, 0.42],
    [0.24, 0.44, 0.12, 0.28, 0.34],
    [-0.22, 0.42, 0.16, 0.27, 0.33],
    [0.06, 0.38, -0.23, 0.28, 0.32],
  ];
  const parts: BufferGeometry[] = [];
  for (let p = 0; p < puffs.length; p++) {
    const [ox, oy, oz, rx, ry] = puffs[p]!;
    const g = new IcosahedronGeometry(1, 0).toNonIndexed();
    const pos = g.getAttribute('position') as BufferAttribute;
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const qx = Math.round(x * 100);
      const qy = Math.round(y * 100);
      const qz = Math.round(z * 100);
      const jitter = 0.80 + 0.42 * geomHash((qx * 73856093) ^ (qy * 19349663) ^ (qz * 83492791) ^ (p * 521));
      x = ox + x * rx * jitter;
      z = oz + z * rx * jitter;
      y = Math.max(-0.12, oy + y * ry * jitter);
      pos.setXYZ(i, x, y, z);
    }
    g.computeVertexNormals();
    const nrm = g.getAttribute('normal') as BufferAttribute;
    const col = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const y = pos.getY(i);
      const ny = Math.max(0, nrm.getY(i));
      const ao = 0.34 + 0.66 * Math.min(1, Math.max(0, y / 0.95));
      col[i * 4] = ao * (0.94 + 0.10 * ny);
      col[i * 4 + 1] = ao * (0.96 + 0.10 * ny);
      col[i * 4 + 2] = ao * (0.86 + 0.08 * ny);
      col[i * 4 + 3] = Math.min(1, Math.max(0, (ny - 0.55) / 0.45));
    }
    g.setAttribute('color', new BufferAttribute(col, 4));
    parts.push(g);
  }
  return mergeGeoms(parts);
}

/** Low splayed arctic heather & sedge tussock clump (compact 3D splayed rosette, 18 tris). */
function buildTussockGeometry(): BufferGeometry {
  const blades = 6;
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 + (geomHash(b * 37) - 0.5) * 0.25;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tx = -sa;
    const tz = ca;
    const w0 = 0.16;
    const rOut = 0.42 + 0.14 * geomHash(b * 91 + 5);
    const hTop = 0.72 + 0.28 * geomHash(b * 53 + 11);
    // Two triangles forming a splayed wedge pointing outwards & up
    const x0 = ca * 0.06 - tx * w0;
    const z0 = sa * 0.06 - tz * w0;
    const x1 = ca * 0.06 + tx * w0;
    const z1 = sa * 0.06 + tz * w0;
    const xt = ca * rOut;
    const zt = sa * rOut;
    const nx = ca * 0.5;
    const ny = 0.866;
    const nz = sa * 0.5;
    // Front face
    pos.push(x0, -0.08, z0, x1, -0.08, z1, xt, hTop, zt);
    nrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    col.push(0.46, 0.45, 0.40, 0, 0.46, 0.45, 0.40, 0, 1.08, 1.06, 0.92, 0.6);
    // Back face so visible from every approach angle without needing DoubleSide
    pos.push(x1, -0.08, z1, x0, -0.08, z0, xt, hTop, zt);
    nrm.push(-nx, ny, -nz, -nx, ny, -nz, -nx, ny, -nz);
    col.push(0.46, 0.45, 0.40, 0, 0.46, 0.45, 0.40, 0, 1.08, 1.06, 0.92, 0.6);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  return g;
}

const COVER_PALETTE = {
  rock: [new Color('#212327'), new Color('#46484b')] as const,
  lavaMound: [new Color('#313622'), new Color('#4f5434')] as const,
  scrub: [new Color('#2c3520'), new Color('#4c472d')] as const,
  tussock: [new Color('#423f26'), new Color('#645337')] as const,
};

function makeCoverMaterial(
  sway: ReturnType<typeof newTreeSway>,
  fadeRange: { value: Vector2 },
  wxLight: { value: Vector4 },
  withSway: boolean,
  key: string,
): MeshLambertMaterial {
  const mat = new MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSway = sway;
    shader.uniforms.uCoverFade = fadeRange;
    shader.uniforms.uWxLight = wxLight;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aSnowMix;
        uniform vec4 uSway;
        uniform vec2 uCoverFade;
        varying float vCoverPres;`,
      )
      .replace(
        '#include <color_vertex>',
        `vec3 covCol = color.rgb * instanceColor;
        // High-altitude snow dusting on upward-facing facets (color.a holds top-face weight).
        covCol = mix(covCol, vec3(0.86, 0.90, 0.95), clamp(aSnowMix * color.a * 0.92, 0.0, 0.92));
        vColor = vec4(covCol, 1.0);`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = instanceMatrix * vec4(transformed, 1.0);
        vec3 coverOrg = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        ${withSway ? `
        float bend = clamp(position.y, 0.0, 1.0);
        bend *= bend;
        float sw = uSway.z;
        float t = uSway.w;
        float ph = coverOrg.x * 0.41 + coverOrg.z * 0.57;
        float gust = 0.5 + 0.5 * sin(t * 0.65 - dot(coverOrg.xz, uSway.xy) * 0.018);
        float swayAmp = (0.06 + 0.05 * sin(t * 4.2 + ph)) * sw * (0.4 + 0.6 * gust) * instanceMatrix[1][1] * bend;
        mvPosition.x += uSway.x * swayAmp;
        mvPosition.z += uSway.y * swayAmp;
        ` : ''}
        float cd = distance(coverOrg.xz, cameraPosition.xz);
        vCoverPres = 1.0 - smoothstep(uCoverFade.x, uCoverFade.y, cd);
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec4 uWxLight;
        varying float vCoverPres;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float covIgn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (vCoverPres <= covIgn) discard;
        // Darken props subtly in rain & under heavy overcast to blend seamlessly with wet terrain.
        float covWet = clamp(uWxLight.w, 0.0, 1.0);
        diffuseColor.rgb *= mix(1.0, 0.78, covWet * 0.55) * mix(0.74, 1.0, clamp(uWxLight.y, 0.0, 1.0));`,
      );
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

export class WorldGroundCover {
  readonly group = new Group();
  private sway = newTreeSway();
  private wxLight: { value: Vector4 };
  private rangeFar: number;
  private rangeNear: number;
  private density: number;
  private fadeMain: { value: Vector2 };
  private fadeTussock: { value: Vector2 };
  private rockGeo: BufferGeometry;
  private moundGeo: BufferGeometry;
  private scrubGeo: BufferGeometry;
  private tussockGeo: BufferGeometry;
  private rockMat: MeshLambertMaterial;
  private moundMat: MeshLambertMaterial;
  private scrubMat: MeshLambertMaterial;
  private tussockMat: MeshLambertMaterial;
  private patches = new Map<string, CoverPatch>();
  private stat: GroundCoverStats = { patches: 0, drawn: 0, instances: 0, triangles: 0 };

  constructor(
    private data: LoadedWorld,
    private sim: World,
    private fields: Map<number, LandCoverField>,
    private exclusions: readonly CoverExclusion[] = [],
    profile: SceneryProfile = SCENERY_PROFILES.medium,
    weatherUniforms?: WeatherUniforms,
  ) {
    this.wxLight = weatherUniforms?.uWxLight ?? { value: new Vector4(0.6, 1, 0.3, 0) };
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

    this.rockMat = makeCoverMaterial(this.sway, this.fadeMain, this.wxLight, false, 'sf2-cover-rock');
    this.moundMat = makeCoverMaterial(this.sway, this.fadeMain, this.wxLight, false, 'sf2-cover-mound');
    this.scrubMat = makeCoverMaterial(this.sway, this.fadeMain, this.wxLight, profile.treeSway, 'sf2-cover-scrub');
    this.tussockMat = makeCoverMaterial(this.sway, this.fadeTussock, this.wxLight, profile.treeSway, 'sf2-cover-tussock');
  }

  /** Set live wind from the weather rig so dwarf birch scrub & heather tussocks sway in gusts. */
  setWind(fromDeg: number, speedMs: number, timeS: number): void {
    const [dx, dy] = travelDirection(fromDeg);
    this.sway.value.set(dx, -dy, swayStrength(speedMs), timeS);
  }

  private buildMesh(
    buf: Float32Array,
    count: number,
    cx: number,
    cy: number,
    geo: BufferGeometry,
    mat: MeshLambertMaterial,
    palette: readonly [Color, Color],
  ): InstancedMesh | null {
    if (count === 0) return null;
    // Clone thin geometry wrapper so each InstancedMesh owns its own per-instance aSnowMix attribute without duplicating vertex buffers.
    const instGeo = new BufferGeometry();
    instGeo.setAttribute('position', geo.getAttribute('position'));
    instGeo.setAttribute('normal', geo.getAttribute('normal'));
    instGeo.setAttribute('color', geo.getAttribute('color'));
    const snow = new Float32Array(count);

    const mesh = new InstancedMesh(instGeo, mat, count);
    mesh.userData.tris = geo.getAttribute('position').count / 3;
    const m = mesh.instanceMatrix.array as Float32Array;
    const cols = new Float32Array(count * 3);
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

      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const k = i * 16;
      m[k] = cs * w; m[k + 1] = 0; m[k + 2] = -sn * w; m[k + 3] = 0;
      m[k + 4] = 0; m[k + 5] = ht; m[k + 6] = 0; m[k + 7] = 0;
      m[k + 8] = sn * w; m[k + 9] = 0; m[k + 10] = cs * w; m[k + 11] = 0;
      m[k + 12] = wx - cx; m[k + 13] = h - 0.12; m[k + 14] = -(wy - cy); m[k + 15] = 1;

      tmp.copy(dark).lerp(light, tint);
      cols[i * 3] = tmp.r;
      cols[i * 3 + 1] = tmp.g;
      cols[i * 3 + 2] = tmp.b;
    }

    instGeo.setAttribute('aSnowMix', new InstancedBufferAttribute(snow, 1));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new InstancedBufferAttribute(cols, 3);
    mesh.position.set(cx, 0, -cy);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.computeBoundingSphere();
    this.group.add(mesh);
    return mesh;
  }

  private fillPatch(px: number, py: number): CoverPatch {
    const x0 = px * COVER_PATCH_M;
    const y0 = py * COVER_PATCH_M;
    const cx = x0 + COVER_PATCH_M * 0.5;
    const cy = y0 + COVER_PATCH_M * 0.5;
    const g = this.data.grid;
    const smooth = (x: number, y: number) => this.sim.groundHeight(x, y);

    const plan = generateGroundCoverPatch({
      x0,
      y0,
      heightAt: (x, y) => meshHeightAt(g, smooth, x, y),
      landByteAt: (x, y) => sampleLandByte(x, y, g, this.fields),
      density: this.density,
      exclusions: this.exclusions,
    });

    const meshes: InstancedMesh[] = [];
    const add = (m: InstancedMesh | null) => {
      if (m) meshes.push(m);
    };
    add(this.buildMesh(plan.rock, plan.nRock, cx, cy, this.rockGeo, this.rockMat, COVER_PALETTE.rock));
    add(this.buildMesh(plan.lavaMound, plan.nLavaMound, cx, cy, this.moundGeo, this.moundMat, COVER_PALETTE.lavaMound));
    add(this.buildMesh(plan.scrub, plan.nScrub, cx, cy, this.scrubGeo, this.scrubMat, COVER_PALETTE.scrub));
    add(this.buildMesh(plan.tussock, plan.nTussock, cx, cy, this.tussockGeo, this.tussockMat, COVER_PALETTE.tussock));

    return { px, py, cx, cy, meshes, empty: meshes.length === 0 };
  }

  private dropPatch(patch: CoverPatch): void {
    for (const m of patch.meshes) {
      this.group.remove(m);
      m.geometry.dispose();
      m.dispose();
    }
  }

  /** Stream ground cover patches around the camera. At most `maxNew` patches are built per frame to prevent hitches. */
  update(camera: { x: number; y?: number; z: number }, maxNew = 2): void {
    // High-altitude fast-skip: above 2,200 m AGL ground cover props have completely dissolved out.
    const cx = camera.x;
    const cy = -camera.z;
    const altAgl = (camera.y ?? 0) - this.sim.groundHeight(cx, cy);
    if (altAgl > this.rangeFar + 400) {
      for (const patch of this.patches.values()) {
        for (const m of patch.meshes) m.visible = false;
      }
      this.stat = { patches: this.patches.size, drawn: 0, instances: 0, triangles: 0 };
      return;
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
        const id = `${px}:${py}`;
        const existing = this.patches.get(id);
        if (!existing) {
          wanted.push({ id, px, py, d });
          continue;
        }
        for (const m of existing.meshes) {
          m.visible = true;
          drawn++;
          instances += m.count;
          triangles += m.count * (m.userData.tris as number);
        }
      }
    }

    wanted.sort((a, b) => a.d - b.d);
    for (let i = 0; i < wanted.length && i < maxNew; i++) {
      const w = wanted[i]!;
      const patch = this.fillPatch(w.px, w.py);
      this.patches.set(w.id, patch);
      for (const m of patch.meshes) {
        drawn++;
        instances += m.count;
        triangles += m.count * (m.userData.tris as number);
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
        this.dropPatch(patch);
        this.patches.delete(id);
      } else if (d > this.rangeFar) {
        for (const m of patch.meshes) m.visible = false;
      }
    }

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
