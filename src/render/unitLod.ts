import {
  BufferAttribute, BufferGeometry, Color, Matrix4, Mesh, MeshStandardMaterial, type Material, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Distance levels of detail for units (aircraft, ships, SAM sites, vehicles): build U1, 2026-12-18.
//
// Every unit stays in the simulation, on radar, RWR and AWACS wherever it is; this only decides how it is DRAWN.
// The choice goes by how big the unit looks on screen (pixels across), not by fixed distances, so zooming in still
// brings detail back:
//   'full'   the unit's own model (many parts, each its own draw call, PBR detail maps)
//   'low'    one merged mesh per unit (all parts baked together with their colours as vertex colours: 1 draw call)
//   'dot'    aircraft only: a haze-faded dark speck, the way a real jet looks a few km out
//   'hidden' not drawn at all (still simulated)
// Hysteresis keeps a unit from flickering between levels when it sits on a threshold.

export type UnitLodTier = 'full' | 'low' | 'dot' | 'hidden';

export interface UnitLodOptions {
  /** Pixels across at or above which the full model is drawn. */
  fullPx: number;
  /** Pixels across at or above which the merged low mesh is drawn (below: a dot or nothing). */
  lowPx: number;
  /** Whether the unit becomes a dot below lowPx (aircraft) or is hidden (ground units, ships). */
  dot: boolean;
  /** Farthest distance a dot is drawn (m). */
  dotMaxM: number;
  /** Fraction a size must fall below a threshold before stepping down a level (hysteresis). */
  hysteresis: number;
}

export const AIRCRAFT_LOD: UnitLodOptions = { fullPx: 60, lowPx: 2.5, dot: true, dotMaxM: 60_000, hysteresis: 0.15 };
export const GROUND_LOD: UnitLodOptions = { fullPx: 60, lowPx: 1.5, dot: false, dotMaxM: 0, hysteresis: 0.15 };

let lodEnabled = true;
/** `?unitlod=0` draws every unit with its full model at every distance (the old behaviour), for comparisons. */
export function setUnitLodEnabled(on: boolean): void {
  lodEnabled = on;
}
/** Pixels per metre at 1 m distance for a camera: viewport height in px over 2 tan(fov/2). */
export function pixelScale(viewportPx: number, fovDeg: number): number {
  return viewportPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
}

/** How many pixels across a unit of `sizeM` (its largest dimension) looks at `distM`. */
export function pixelsAcross(sizeM: number, distM: number, pxScale: number): number {
  return (sizeM * pxScale) / Math.max(distM, 1);
}

/** Aircraft dot range: bigger aircraft are seen further (about 1.2 km per metre of size), capped at dotMaxM. */
export function dotRangeM(sizeM: number, opts: UnitLodOptions): number {
  return Math.min(opts.dotMaxM, Math.max(8_000, sizeM * 1_200));
}

/** Pick the level for a unit that looks `px` pixels across at `distM`, given the level it had last frame. */
export function chooseUnitTier(prev: UnitLodTier, px: number, distM: number, sizeM: number, opts: UnitLodOptions): UnitLodTier {
  if (!lodEnabled) return 'full';
  const h = 1 - opts.hysteresis;
  // A level is kept while the size stays above (threshold x h); a step up needs the full threshold.
  const fullAt = prev === 'full' ? opts.fullPx * h : opts.fullPx;
  if (px >= fullAt) return 'full';
  const lowAt = prev === 'full' || prev === 'low' ? opts.lowPx * h : opts.lowPx;
  if (px >= lowAt) return 'low';
  if (opts.dot) {
    const reach = dotRangeM(sizeM, opts);
    const dotReach = prev === 'dot' ? reach / h : reach;
    if (distM <= dotReach) return 'dot';
  }
  return 'hidden';
}

const LOW_MATERIAL = new MeshStandardMaterial({ vertexColors: true, roughness: 0.68, metalness: 0.12 });
/** Grey used for a textured part, whose colour lives in its texture and cannot be read here. */
const TEXTURED_GREY = new Color(0.55, 0.56, 0.57);
const lowGeometryCache = new Map<string, BufferGeometry | null>();

/** A copy in plain numbers: a model's places and directions may be stored in 8 or 16 bits, which cannot be moved about. */
function asFloats(a: BufferGeometry['attributes'][string]): BufferAttribute {
  const out = new BufferAttribute(new Float32Array(a.count * 3), 3);
  for (let i = 0; i < a.count; i++) out.setXYZ(i, a.getX(i), a.getY(i), a.getZ(i));
  return out;
}

function partColour(mat: Material | Material[] | undefined, out: Color): Color | null {
  const m = Array.isArray(mat) ? mat[0] : mat;
  if (!m || m.transparent || !m.visible) return null;
  const c = (m as MeshStandardMaterial).color as Color | undefined;
  out.copy(c ?? TEXTURED_GREY);
  // Painted by vertex colours, the picture under them is nearly white.
  if ((m as MeshStandardMaterial).map && !(m as MeshStandardMaterial).vertexColors) out.multiply(TEXTURED_GREY);
  return out;
}

/**
 * Bake every opaque, visible mesh under `root` into one geometry in root's own axes, with each part's colour as a vertex
 * colour. `skip` leaves out parts (and everything under them) such as wakes, night lights and engine plumes.
 * Returns null if nothing was baked. Pure geometry work: the result can be shared by every unit of the same kind.
 */
export function bakeLowGeometry(root: Object3D, skip: (o: Object3D) => boolean = () => false): BufferGeometry | null {
  root.updateMatrixWorld(true);
  const inv = new Matrix4().copy(root.matrixWorld).invert();
  const rel = new Matrix4();
  const col = new Color();
  const parts: BufferGeometry[] = [];
  const visit = (o: Object3D): void => {
    if (o !== root && (skip(o) || !o.visible)) return;
    const mesh = o as Mesh;
    if (mesh.isMesh && !(mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh && mesh.geometry?.attributes.position) {
      const c = partColour(mesh.material, col);
      if (c) {
        const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        const g = new BufferGeometry();
        g.setAttribute('position', asFloats(src.attributes.position!));
        if (src.attributes.normal) g.setAttribute('normal', asFloats(src.attributes.normal));
        else g.computeVertexNormals();
        rel.multiplyMatrices(inv, mesh.matrixWorld);
        g.applyMatrix4(rel);
        const n = g.attributes.position!.count;
        const colours = new Float32Array(n * 3);
        const paint = (mesh.material as MeshStandardMaterial).vertexColors ? src.attributes.color : undefined;
        for (let i = 0; i < n; i++) {
          colours[i * 3] = c.r * (paint ? paint.getX(i) : 1);
          colours[i * 3 + 1] = c.g * (paint ? paint.getY(i) : 1);
          colours[i * 3 + 2] = c.b * (paint ? paint.getZ(i) : 1);
        }
        g.setAttribute('color', new BufferAttribute(colours, 3));
        parts.push(g);
        src.dispose();
      }
    }
    for (const ch of o.children) visit(ch);
  };
  visit(root);
  if (parts.length === 0) return null;
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) return null;
  merged.computeBoundingSphere();
  return merged;
}

/** The low mesh for one unit: the baked geometry of its kind (made once per `key`, then shared). */
export function makeLowMesh(key: string, root: Object3D, skip?: (o: Object3D) => boolean): Mesh | null {
  let geo = lowGeometryCache.get(key);
  if (geo === undefined) {
    geo = bakeLowGeometry(root, skip);
    lowGeometryCache.set(key, geo);
  }
  if (!geo) return null;
  const m = new Mesh(geo, LOW_MATERIAL);
  m.name = 'unit-lod-low';
  m.userData.unitLodLow = true;
  m.castShadow = true;
  m.receiveShadow = false;
  m.visible = false;
  return m;
}

/** Largest dimension (m) of an object's parts, measured once to size its level choice. */
export function objectSizeM(root: Object3D): number {
  root.updateMatrixWorld(true);
  const inv = new Matrix4().copy(root.matrixWorld).invert();
  let r = 0;
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const bs = mesh.geometry.boundingSphere!;
    const c = bs.center.clone().applyMatrix4(new Matrix4().multiplyMatrices(inv, mesh.matrixWorld));
    const s = mesh.matrixWorld.getMaxScaleOnAxis() / Math.max(root.matrixWorld.getMaxScaleOnAxis(), 1e-6);
    r = Math.max(r, c.length() + bs.radius * s);
  });
  return Math.max(1, r * 2);
}
