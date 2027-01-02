import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Euler,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Raycaster,
  Sphere,
  SRGBColorSpace,
  Vector3,
  type Group,
  type Object3D,
} from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import type { SurfaceDamageMark, SurfaceMarkKind } from '../sim';
import { offsetUnits } from './depthDir';

// Exterior conformal battle-damage decals (20-37mm bullet/autocannon holes, flak shrapnel clusters, and blast scorches).
// Strictly exterior skin only — canopy/glass meshes, gear, nav lights, plumes, and stores are excluded.
// Uses procedural offscreen <canvas> textures (zero network/external files) and Three.js DecalGeometry.

function seededRand(seed: number): () => number {
  let s = (seed | 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

interface DecalTexPair {
  map: CanvasTexture;
  bumpMap: CanvasTexture;
}

const materialCache = new Map<SurfaceMarkKind, MeshStandardMaterial>();

function buildProceduralDecalTextures(kind: SurfaceMarkKind): DecalTexPair | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const col = document.createElement('canvas');
  const bmp = document.createElement('canvas');
  col.width = bmp.width = size;
  col.height = bmp.height = size;
  const cg = col.getContext('2d');
  const bg = bmp.getContext('2d');
  if (!cg || !bg) return null;

  const rng = seededRand(
    kind === 'bullet' ? 101 : kind === 'autocannon' ? 202 : kind === 'shrapnel' ? 303 : 404,
  );
  const cx = 64;
  const cy = kind === 'blast' ? 56 : 50;

  bg.fillStyle = 'rgb(128,128,128)';
  bg.fillRect(0, 0, size, size);

  if (kind === 'blast') {
    // Broad irregular soot scorch trailing aft (+y on canvas = -yAxis in tangent plane)
    for (let i = 0; i < 6; i++) {
      const ox = cx + (rng() - 0.5) * 18;
      const oy = cy + i * 7.5;
      const r = 34 - i * 2.5 + rng() * 6;
      const grad = cg.createRadialGradient(ox, oy, 2, ox, oy, r);
      grad.addColorStop(0, `rgba(14, 14, 16, ${0.78 - i * 0.1})`);
      grad.addColorStop(0.55, `rgba(28, 26, 24, ${0.46 - i * 0.06})`);
      grad.addColorStop(1, 'rgba(20, 20, 20, 0)');
      cg.fillStyle = grad;
      cg.beginPath();
      cg.arc(ox, oy, r, 0, Math.PI * 2);
      cg.fill();
    }
    const coreGrad = bg.createRadialGradient(cx, cy, 2, cx, cy, 24);
    coreGrad.addColorStop(0, 'rgb(60,60,60)');
    coreGrad.addColorStop(1, 'rgb(128,128,128)');
    bg.fillStyle = coreGrad;
    bg.beginPath();
    bg.arc(cx, cy, 24, 0, Math.PI * 2);
    bg.fill();
  } else if (kind === 'shrapnel') {
    // Soft soot halo behind tight cluster of jagged fragment punctures
    const halo = cg.createRadialGradient(cx, cy + 4, 4, cx, cy + 6, 48);
    halo.addColorStop(0, 'rgba(18, 18, 20, 0.72)');
    halo.addColorStop(0.55, 'rgba(35, 34, 32, 0.35)');
    halo.addColorStop(1, 'rgba(20, 20, 20, 0)');
    cg.fillStyle = halo;
    cg.beginPath();
    cg.arc(cx, cy + 6, 48, 0, Math.PI * 2);
    cg.fill();

    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + rng() * 0.6;
      const dist = 6 + rng() * 24;
      const px = cx + Math.cos(a) * dist;
      const py = cy + Math.sin(a) * dist;
      const rx = 3 + rng() * 4.5;
      const ry = 2 + rng() * 3;
      const rot = rng() * Math.PI;
      // Torn bare-metal lip
      cg.save();
      cg.translate(px, py);
      cg.rotate(rot);
      cg.fillStyle = 'rgba(205, 212, 218, 0.85)';
      cg.beginPath();
      cg.ellipse(0, 0, rx + 2.2, ry + 2.2, 0, 0, Math.PI * 2);
      cg.fill();
      cg.fillStyle = 'rgba(12, 12, 14, 0.96)';
      cg.beginPath();
      cg.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      cg.fill();
      cg.restore();

      bg.save();
      bg.translate(px, py);
      bg.rotate(rot);
      bg.fillStyle = 'rgb(225,225,225)';
      bg.beginPath();
      bg.ellipse(0, 0, rx + 2.4, ry + 2.4, 0, 0, Math.PI * 2);
      bg.fill();
      bg.fillStyle = 'rgb(20,20,20)';
      bg.beginPath();
      bg.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      bg.fill();
      bg.restore();
    }
  } else {
    // 'bullet' (20mm) or 'autocannon' (23-37mm) puncture + petaled metallic rim + aft airflow oil/soot streak
    const holeR = kind === 'autocannon' ? 16 : 11;
    const streakLen = kind === 'autocannon' ? 58 : 42;
    const streakGrad = cg.createLinearGradient(cx, cy, cx, cy + streakLen);
    streakGrad.addColorStop(0, 'rgba(16, 16, 18, 0.72)');
    streakGrad.addColorStop(0.45, 'rgba(28, 28, 30, 0.36)');
    streakGrad.addColorStop(1, 'rgba(28, 28, 30, 0)');
    cg.fillStyle = streakGrad;
    cg.beginPath();
    cg.ellipse(cx, cy + streakLen * 0.42, holeR * 1.15, streakLen * 0.56, 0, 0, Math.PI * 2);
    cg.fill();

    // Jagged scorch ring
    const scorch = cg.createRadialGradient(cx, cy, holeR * 0.7, cx, cy, holeR * 2.2);
    scorch.addColorStop(0, 'rgba(15, 14, 14, 0.9)');
    scorch.addColorStop(0.55, 'rgba(42, 40, 38, 0.52)');
    scorch.addColorStop(1, 'rgba(25, 25, 25, 0)');
    cg.fillStyle = scorch;
    cg.beginPath();
    cg.arc(cx, cy, holeR * 2.2, 0, Math.PI * 2);
    cg.fill();

    // Petaled bare aluminum lip
    const petals = kind === 'autocannon' ? 12 : 9;
    const drawPolygon = (ctx: CanvasRenderingContext2D, rBase: number, rVar: number, style: string) => {
      ctx.fillStyle = style;
      ctx.beginPath();
      for (let i = 0; i < petals; i++) {
        const a = (i / petals) * Math.PI * 2;
        const r = rBase + (rng() - 0.3) * rVar;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    };
    drawPolygon(cg, holeR * 1.32, 4.5, 'rgba(210, 216, 222, 0.92)');
    drawPolygon(bg, holeR * 1.35, 4.5, 'rgb(230,230,230)');

    // Deep dark ragged entry void
    drawPolygon(cg, holeR * 0.88, 3.2, 'rgba(8, 8, 10, 0.98)');
    drawPolygon(bg, holeR * 0.9, 3.2, 'rgb(18,18,18)');
  }

  const map = new CanvasTexture(col);
  map.colorSpace = SRGBColorSpace;
  map.needsUpdate = true;
  const bumpMap = new CanvasTexture(bmp);
  bumpMap.needsUpdate = true;
  return { map, bumpMap };
}

function getDecalMaterial(kind: SurfaceMarkKind): MeshStandardMaterial {
  let mat = materialCache.get(kind);
  if (mat) return mat;
  const pair = buildProceduralDecalTextures(kind);
  mat = new MeshStandardMaterial({
    ...(pair ? { map: pair.map, bumpMap: pair.bumpMap, bumpScale: 0.018 } : { color: 0x1a1a1c, opacity: 0.85 }),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: offsetUnits(-4),
    side: DoubleSide,
    roughness: kind === 'blast' ? 0.94 : 0.72,
    metalness: kind === 'blast' ? 0.05 : 0.32,
  });
  materialCache.set(kind, mat);
  return mat;
}

/** A burst leaves dozens of marks at once: they appear over the next few frames instead of all in one. */
const MARKS_PER_FRAME = 6;

function collectExteriorHullMeshes(hullRoot: Object3D): Mesh[] {
  const out: Mesh[] = [];
  hullRoot.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const mat = mesh.material as MeshStandardMaterial | undefined;
    const matName = mat?.name || '';
    const meshName = mesh.name || '';
    const isGlass = Boolean(mat?.transparent) || /glass|canopy|wind/i.test(matName) || /glass|canopy|wind/i.test(meshName);
    if (isGlass) return;
    out.push(mesh);
  });
  return out;
}

/** Blocks along the longest side of a hull mesh. */
const PATCHES_LONG = 40;

/** One block of a hull mesh: its triangles as a small mesh of their own, with their own bounds, sharing the hull's points. */
interface SkinPatch extends Mesh {
  userData: { hull: Mesh; index: Uint32Array };
}

/**
 * The hull cut into blocks, so that a ray, or a mark, only looks at the triangles near it. A TSR-2's skin is 120,000 triangles in one
 * mesh: trying them all took a second or more for every hit.
 */
function skinPatches(hull: Mesh): SkinPatch[] {
  const geo = hull.geometry as BufferGeometry;
  const pos = geo.attributes.position;
  if (!pos) return [];
  const idx = geo.index;
  const count = Math.floor((idx ? idx.count : pos.count) / 3);
  if (!geo.boundingBox) geo.computeBoundingBox();
  const side = Math.max(1e-6, ...geo.boundingBox!.getSize(new Vector3()).toArray()) / PATCHES_LONG;
  const low = geo.boundingBox!.min;
  const cell = (sum: number, min: number): number => Math.floor((sum / 3 - min) / side);
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const blocks = new Map<number, { index: number[]; box: Box3 }>();
  for (let t = 0; t < count; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    const key = (cell(a.x + b.x + c.x, low.x) * 64 + cell(a.y + b.y + c.y, low.y)) * 64 + cell(a.z + b.z + c.z, low.z);
    let block = blocks.get(key);
    if (!block) blocks.set(key, (block = { index: [], box: new Box3() }));
    block.index.push(i0, i1, i2);
    block.box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
  }
  return [...blocks.values()].map(({ index, box }) => {
    const g = new BufferGeometry();
    g.setAttribute('position', pos);
    const list = Uint32Array.from(index);
    g.setIndex(new BufferAttribute(list, 1));
    g.boundingBox = box;
    g.boundingSphere = box.getBoundingSphere(new Sphere());
    const patch = new Mesh(g, hull.material) as unknown as SkinPatch;
    patch.matrixWorld = hull.matrixWorld; // the hull's own matrix, so the patch goes wherever a hinged surface goes
    patch.userData = { hull, index: list };
    return patch;
  });
}

/**
 * Conformal exterior 3D battle-damage decal manager for the user's aircraft.
 * Incrementally projects `SurfaceDamageMark` records onto exterior hull meshes via `DecalGeometry`.
 */
export class AircraftDamageDecals {
  private readonly exteriorMeshes: Mesh[];
  /** The skin in blocks, cut up while the aircraft loads, so that the first hit does not wait for it. */
  private readonly patches: SkinPatch[];
  private readonly decals = new Map<number, Mesh>();
  /** Marks that found no skin to sit on. They are not tried again: the answer stays the same, and trying is not free. */
  private readonly missed = new Set<number>();
  private readonly raycaster = new Raycaster();
  private readonly tmpOrigin = new Vector3();
  private readonly tmpDir = new Vector3();
  private readonly tmpNormal = new Vector3();
  private readonly tmpNormalMat = new Matrix4();

  constructor(
    private readonly root: Group,
    private readonly hullRoot: Object3D,
  ) {
    this.exteriorMeshes = collectExteriorHullMeshes(hullRoot);
    this.patches = this.exteriorMeshes.flatMap(skinPatches);
  }

  get count(): number {
    return this.decals.size;
  }

  /** Sync rendered exterior decals cleanly against the sim's ring-capped `SurfaceDamageMark` list. */
  syncMarks(marks: readonly SurfaceDamageMark[] | null | undefined): void {
    const list = marks ?? [];
    if (list.length === 0 && this.decals.size === 0 && this.missed.size === 0) return;

    const activeIds = new Set(list.map((m) => m.id));
    for (const [id, mesh] of this.decals) {
      if (!activeIds.has(id)) {
        mesh.parent?.remove(mesh);
        mesh.geometry.dispose();
        this.decals.delete(id);
      }
    }

    for (const id of this.missed) if (!activeIds.has(id)) this.missed.delete(id);

    const pending = list.filter((m) => !this.decals.has(m.id) && !this.missed.has(m.id)).slice(0, MARKS_PER_FRAME);
    if (pending.length === 0 || this.exteriorMeshes.length === 0) return;

    // Temporarily evaluate at identity root transform so DecalGeometry projects in clean origin-centered aircraft model space
    const savedPos = this.root.position.clone();
    const savedQuat = this.root.quaternion.clone();
    const savedScale = this.root.scale.clone();

    try {
      this.root.position.set(0, 0, 0);
      this.root.quaternion.identity();
      this.root.scale.set(1, 1, 1);
      this.root.updateMatrixWorld(true);

      for (const mark of pending) {
        const decalMesh = this.projectMark(mark);
        if (decalMesh) this.decals.set(mark.id, decalMesh);
        else this.missed.add(mark.id);
      }
    } finally {
      this.root.position.copy(savedPos);
      this.root.quaternion.copy(savedQuat);
      this.root.scale.copy(savedScale);
      this.root.updateMatrixWorld(true);
    }
  }

  clear(): void {
    for (const mesh of this.decals.values()) {
      mesh.parent?.remove(mesh);
      mesh.geometry.dispose();
    }
    this.decals.clear();
    this.missed.clear();
  }

  /** The part of a hull mesh within `reachM` of a point (model space), as a mesh. */
  private skinNear(hull: Mesh, point: Vector3, reachM: number): Mesh {
    const near = new Sphere(point.clone(), reachM).applyMatrix4(new Matrix4().copy(hull.matrixWorld).invert());
    const parts = this.patches.filter((p) => p.userData.hull === hull && p.geometry.boundingBox!.intersectsSphere(near)).map((p) => p.userData.index);
    const index = new Uint32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      index.set(p, at);
      at += p.length;
    }
    const g = new BufferGeometry();
    for (const [name, attribute] of Object.entries(hull.geometry.attributes)) g.setAttribute(name, attribute);
    g.setIndex(new BufferAttribute(index, 1));
    const mesh = new Mesh(g);
    mesh.matrixWorld = hull.matrixWorld;
    return mesh;
  }

  private findSurfaceHit(posModel: Vector3, dirModel: Vector3) {
    // 1. Primary ray along incoming projectile / blast trajectory
    this.tmpDir.copy(dirModel).normalize();
    this.tmpOrigin.copy(posModel).addScaledVector(this.tmpDir, -6.0);
    this.raycaster.set(this.tmpOrigin, this.tmpDir);
    this.raycaster.near = 0.05;
    this.raycaster.far = 14.0;
    const primary = this.raycaster.intersectObjects(this.patches, false);
    if (primary.length > 0 && primary[0]!.face) return primary[0]!;

    // 2. Fallback: probe inward toward centerline/CG and vertical/lateral skin panels if damage box sits proud of skin
    const probes: Vector3[] = [
      new Vector3(-posModel.x, -posModel.y, 0),
      new Vector3(-posModel.x, 0, 0),
      new Vector3(0, -posModel.y, 0),
      new Vector3(0, -1, 0),
      new Vector3(0, 1, 0),
      new Vector3(-1, 0, 0),
      new Vector3(1, 0, 0),
    ];
    let bestHit = null;
    for (const p of probes) {
      if (p.lengthSq() < 1e-5) continue;
      this.tmpDir.copy(p).normalize();
      this.tmpOrigin.copy(posModel).addScaledVector(this.tmpDir, -1.6);
      this.raycaster.set(this.tmpOrigin, this.tmpDir);
      this.raycaster.near = 0.05;
      this.raycaster.far = 4.5;
      const hits = this.raycaster.intersectObjects(this.patches, false);
      if (hits.length > 0 && hits[0]!.face) {
        if (!bestHit || hits[0]!.distance < bestHit.distance) bestHit = hits[0]!;
      }
    }
    return bestHit;
  }

  private projectMark(mark: SurfaceDamageMark): Mesh | null {
    // Convert sim body axes [fwd, right, down] -> Three.js model space [right, -down, -fwd]
    const posModel = new Vector3(mark.localPos.y, -mark.localPos.z, -mark.localPos.x);
    const dirModel = new Vector3(mark.localDir.y, -mark.localDir.z, -mark.localDir.x);
    if (dirModel.lengthSq() < 1e-6) dirModel.set(0, -1, 0);

    const hit = this.findSurfaceHit(posModel, dirModel);
    if (!hit || !hit.face) return null;

    const hitMesh = (hit.object as SkinPatch).userData.hull;
    // Outward normal in model space (= current identity-root world space)
    const nMat = this.tmpNormalMat.copy(hitMesh.matrixWorld).invert().transpose();
    const zAxis = this.tmpNormal.copy(hit.face.normal).transformDirection(nMat).normalize();

    // Tangent basis with +Y pointing roughly forward (so -Y / canvas bottom soot streak trails aft along +Z)
    const fwdRef = new Vector3(0, 0, -1);
    const altRef = new Vector3(1, 0, 0);
    const ref = Math.abs(zAxis.dot(fwdRef)) < 0.92 ? fwdRef : altRef;
    const yAxis = ref.clone().addScaledVector(zAxis, -ref.dot(zAxis)).normalize();
    const xAxis = new Vector3().crossVectors(yAxis, zAxis).normalize();

    const basis = new Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const rng = seededRand(mark.seed);
    const twist = (rng() - 0.5) * 0.45;
    basis.multiply(new Matrix4().makeRotationZ(twist));
    const orientation = new Euler().setFromRotationMatrix(basis);

    const footprint = Math.max(0.18, mark.radiusM * 2.2);
    const depth = Math.max(0.28, footprint * 0.9);
    const reachM = Math.hypot(footprint, footprint, depth) / 2;
    const decalGeo = new DecalGeometry(this.skinNear(hitMesh, hit.point, reachM), hit.point, orientation, new Vector3(footprint, footprint, depth));
    if (!decalGeo.attributes.position || decalGeo.attributes.position.count === 0) {
      decalGeo.dispose();
      return null;
    }

    // Transform DecalGeometry vertices from world(=model) space into hitMesh's local space so it moves with hinged control surfaces
    const invMeshWorld = new Matrix4().copy(hitMesh.matrixWorld).invert();
    decalGeo.applyMatrix4(invMeshWorld);

    const mesh = new Mesh(decalGeo, getDecalMaterial(mark.kind));
    mesh.name = `dmg-decal-${mark.id}`;
    mesh.renderOrder = 4;
    hitMesh.add(mesh);
    return mesh;
  }
}
