import {
  Box3, Group, LOD, type Material, type Mesh, MeshStandardMaterial, type Object3D, Quaternion, RepeatWrapping, SRGBColorSpace, Texture, Vector3,
} from 'three';
import { type GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { loadBinary } from '../data/binary';

// The one loader for everything modelled in Blender: aircraft, ships, ground vehicles, weapons and launchers (ADR: docs/adr).
//
// A file holds the same thing at several distances, as top nodes `lod0` (close) to `lod3` (a speck), in metres, x right, y up, -z forward,
// with its origin where the game wants it: nothing here scales or moves a model. Beside them stand markers, `at_<what>_<n>` (an engine's
// nozzle with its radius, a store's hanging point). Parts that move are nodes of their own inside lod0 and lod1, with `axis` and perhaps
// `min` and `max` (degrees) or `spin` in their extras: `gear` (drawn only on the ground), `swing_l` and `swing_r`, `prop_n`, `rotor_n`, `ctl_*`.
//
// Each file is read once. All copies share its shapes, pictures and materials, so one more aircraft costs draw calls and nothing else.
// Ships and vehicles share one set of pictures for the whole family: their files carry none and name the material `skin:<family>`.

export type UnitKind = 'aircraft' | 'targets' | 'weapons' | 'launchers' | 'sams';

/** Pixels across from which each version is drawn: lod0, lod1, lod2; below the last one lod3, if the file has it. */
export const VERSION_PX: readonly [number, number, number] = [220, 60, 15];

const urls: Record<UnitKind, Record<string, string>> = {
  aircraft: import.meta.glob('../../content/aircraft/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>,
  targets: import.meta.glob('../../content/targets/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>,
  weapons: import.meta.glob('../../content/weapons/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>,
  sams: import.meta.glob('../../content/sams/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>,
  launchers: import.meta.glob('../../content/launchers/*/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>,
};
const skinUrls = import.meta.glob('../../content/skins/*/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

export interface UnitMarker {
  name: string;
  at: Vector3;
  /** Nozzle radius (m), where the marker has one. */
  radius?: number;
}

/** What one file holds, shared by every copy. */
export interface UnitModelFile {
  versions: Object3D[];
  markers: UnitMarker[];
}

const files = new Map<string, UnitModelFile | null>();
const waiting = new Map<string, Promise<UnitModelFile | null>>();
const extraUrls = new Map<string, string>();
const skins = new Map<string, Promise<MeshStandardMaterial | null>>();
const settings = { anisotropy: 4, maxPicture: 4096 };

/** Set once at the start: how sharp pictures stay at a slant, and the largest picture kept (Low halves them to save memory). */
export function setUnitModelQuality(anisotropy: number, maxPicture: number): void {
  settings.anisotropy = anisotropy;
  settings.maxPicture = maxPicture;
}

/** A model file from somewhere else (a mod), or null to forget it. */
export function setUnitModelUrl(kind: UnitKind, id: string, url: string | null): void {
  const key = `${kind}/${id}`;
  if (url) extraUrls.set(key, url);
  else extraUrls.delete(key);
  files.delete(key);
  waiting.delete(key);
}

function urlOf(kind: UnitKind, id: string): string | undefined {
  return extraUrls.get(`${kind}/${id}`) ?? urls[kind][`../../content/${kind}/${id}/${id}.glb`];
}

async function trim(tex: Texture | null, max = settings.maxPicture): Promise<void> {
  if (!tex) return;
  tex.anisotropy = settings.anisotropy;
  const img = tex.image as ImageBitmap | undefined;
  if (!img || Math.max(img.width, img.height) <= max || typeof createImageBitmap === 'undefined') return;
  const k = max / Math.max(img.width, img.height);
  tex.image = await createImageBitmap(img, { resizeWidth: Math.round(img.width * k), resizeHeight: Math.round(img.height * k), resizeQuality: 'high' });
  img.close?.();
  tex.needsUpdate = true;
}

/** The pictures a whole family shares: content/skins/<family>/base.webp, normal.webp, orm.webp. */
function familySkin(family: string): Promise<MeshStandardMaterial | null> {
  let p = skins.get(family);
  if (!p) {
    p = (async () => {
      const read = async (name: string, colour: boolean): Promise<Texture> => {
        const url = skinUrls[`../../content/skins/${family}/${name}.webp`];
        if (!url) throw new Error(`no ${name}.webp for ${family}`);
        const blob = await (await fetch(url)).blob();
        const tex = new Texture(await createImageBitmap(blob, { colorSpaceConversion: 'none' }));
        tex.flipY = false;
        tex.wrapS = tex.wrapT = RepeatWrapping;
        if (colour) tex.colorSpace = SRGBColorSpace;
        tex.needsUpdate = true;
        await trim(tex, settings.maxPicture < 1024 ? settings.maxPicture : Math.max(2048, settings.maxPicture)); // one set serves every ship, so it may stay sharp
        return tex;
      };
      const [map, normalMap, orm] = await Promise.all([read('base', true), read('normal', false), read('orm', false)]);
      const m = new MeshStandardMaterial({ name: `skin:${family}`, map, normalMap, aoMap: orm, roughnessMap: orm, metalnessMap: orm, roughness: 1, metalness: 1, vertexColors: true });
      return m;
    })().catch((err: unknown) => {
      console.warn(`Could not load the shared pictures of the ${family}:`, err);
      return null;
    });
    skins.set(family, p);
  }
  return p;
}

/** Sorts a loaded scene into its versions and markers. Null if it is not one of our files (a mod's own model, with no versions). */
export function readUnitModel(scene: Object3D): UnitModelFile | null {
  const versions: Object3D[] = [];
  const markers: UnitMarker[] = [];
  for (const o of [...scene.children]) {
    const v = /^lod(\d)$/.exec(o.name);
    if (v) versions[Number(v[1])] = o;
    else if (o.name.startsWith('at_')) {
      const radius = o.userData.radius as unknown;
      markers.push({ name: o.name, at: o.position.clone(), ...(typeof radius === 'number' ? { radius } : {}) });
    }
  }
  if (!versions[0] || versions.includes(undefined as unknown as Object3D)) return null;
  versions.forEach((v, i) => v.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.castShadow = i < 3;
    m.receiveShadow = i < 2;
  }));
  return { versions, markers };
}

/** Files made smaller by tools/pack-models.mjs are gzipped; plain ones pass through. */
export async function unzip(data: ArrayBuffer): Promise<ArrayBuffer> {
  const b = new Uint8Array(data, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return data;
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** Reads a .glb, plain or made smaller. */
export async function parseModel(data: ArrayBuffer): Promise<GLTF> {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await unzip(data), '');
}

async function read(kind: UnitKind, id: string, url: string): Promise<UnitModelFile | null> {
  const gltf = await parseModel(await loadBinary(url, `3D model (${id})`));
  const file = readUnitModel(gltf.scene);
  if (!file) return null;
  const done = new Set<Material>();
  const jobs: Array<Promise<unknown>> = [];
  for (const v of file.versions) {
    v.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as MeshStandardMaterial;
      const family = /^skin:(.+)$/.exec(mat.name)?.[1];
      if (family) jobs.push(familySkin(family).then((m) => { if (m) mesh.material = m; }));
      else if (!done.has(mat)) {
        done.add(mat);
        if (mat.transparent) { mat.depthWrite = false; mat.envMapIntensity = 1.5; }
        for (const t of new Set([mat.map, mat.normalMap, mat.roughnessMap])) jobs.push(trim(t));
      }
    });
  }
  await Promise.all(jobs);
  return file;
}

/** Loads one model, once; null if there is none or it cannot be read (the caller keeps its plain shape). */
export function loadUnitModel(kind: UnitKind, id: string): Promise<UnitModelFile | null> {
  const key = `${kind}/${id}`;
  let p = waiting.get(key);
  if (!p) {
    const url = urlOf(kind, id);
    p = (url ? read(kind, id, url) : Promise.resolve(null)).catch((err: unknown) => {
      console.warn(`Could not load the 3D model of "${id}"; its plain shape is drawn instead.`, err);
      return null;
    });
    p = p.then((f) => {
      if (waiting.get(key) === p) files.set(key, f);
      return f;
    });
    waiting.set(key, p);
  }
  return p;
}

/** True for a type that has a file which has not been read yet. */
export const unitModelUnread = (kind: UnitKind, id: string): boolean => !files.has(`${kind}/${id}`) && urlOf(kind, id) !== undefined;

/** Loads what a mission needs before it starts. */
export async function loadUnitModels(wanted: Iterable<readonly [UnitKind, string]>): Promise<void> {
  await Promise.all([...wanted].map(([kind, id]) => loadUnitModel(kind, id)));
}

/** Every id of a kind that has a file of its own. */
export function unitModelIds(kind: UnitKind): string[] {
  const out = new Set(Object.keys(urls[kind]).flatMap((p) => {
    const m = /\/([^/]+)\/([^/]+)\.glb$/.exec(p);
    return m && m[1] === m[2] ? [m[1]!] : [];
  }));
  for (const k of extraUrls.keys()) if (k.startsWith(`${kind}/`)) out.add(k.slice(kind.length + 1));
  return [...out];
}

/** One copy of a model, to put in the scene. Only the version last asked for with `show` is drawn. */
export class UnitModel {
  readonly group = new Group();
  readonly versions: Object3D[];
  readonly markers: readonly UnitMarker[];
  private readonly gear: Object3D[] = [];
  private readonly swings: Array<{ o: Object3D; axis: Vector3; min: number; max: number }> = [];
  private readonly spinners: Array<{ o: Object3D; axis: Vector3; rate: number }> = [];
  private shown = -1;

  constructor(file: UnitModelFile) {
    this.markers = file.markers;
    this.versions = file.versions.map((v) => v.clone());
    for (const v of this.versions) {
      v.visible = false;
      this.group.add(v);
      v.traverse((o) => {
        const u = o.userData as { axis?: [number, number, number]; min?: number; max?: number; spin?: unknown; rate?: number };
        if (o.name.startsWith('gear')) {
          this.gear.push(o);
          o.visible = false;
        }
        if (o.name.startsWith('pylon_')) o.visible = false;
        if (!u.axis) return;
        const axis = new Vector3(...u.axis).normalize();
        if (o.name.startsWith('swing_')) this.swings.push({ o, axis, min: u.min ?? 0, max: u.max ?? 0 });
        else if (u.spin) this.spinners.push({ o, axis, rate: u.rate ?? (typeof u.spin === 'number' ? u.spin : o.name.startsWith('rotor') ? 24 : 60) });
      });
    }
    this.show(0);
  }

  /** Draws version n, or the last one there is. */
  show(n: number): void {
    const k = Math.min(n, this.versions.length - 1);
    if (k === this.shown) return;
    this.shown = k;
    this.versions.forEach((v, i) => { v.visible = i === k; });
  }

  /** Picks the version for a model that looks `px` pixels across; it keeps the one it has until the size is 15 % past the limit. */
  showAt(px: number): void {
    let k = VERSION_PX.findIndex((limit, i) => px >= (this.shown <= i && this.shown >= 0 ? limit * 0.85 : limit));
    if (k < 0) k = VERSION_PX.length;
    this.show(k);
  }

  /** True for helicopters. */
  get rotary(): boolean {
    return this.spinners.some((s) => s.o.name.startsWith('rotor'));
  }

  /** Wheels out (on the ground) or away. */
  setGear(down: boolean): void {
    for (const g of this.gear) g.visible = down;
  }

  /** Swinging wings: 0 = spread, 1 = swept right back. */
  setSweep(k: number): void {
    for (const s of this.swings) s.o.quaternion.copy(_q.setFromAxisAngle(s.axis, ((s.min + (s.max - s.min) * k) * Math.PI) / 180));
  }

  /** Turns propellers, rotors and radars by `dt` seconds (only the two close versions have them). */
  turn(dt: number): void {
    if (this.shown > 1) return;
    for (const s of this.spinners) s.o.rotateOnAxis(s.axis, s.rate * dt);
  }

  /** The markers whose name starts so, such as `at_nozzle`. */
  at(prefix: string): UnitMarker[] {
    return this.markers.filter((m) => m.name.startsWith(prefix));
  }
}
const _q = new Quaternion();

/** A copy of a model that has been loaded; null if it has not, or there is none. */
export function makeUnitModel(kind: UnitKind, id: string): UnitModel | null {
  const f = files.get(`${kind}/${id}`);
  return f ? new UnitModel(f) : null;
}

/** How long a model is across (m), for the choice of version: the largest side of its close version. */
export function unitModelSizeM(m: UnitModel): number {
  let r = 1;
  const p = new Vector3();
  m.versions[m.versions.length - 1]!.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.computeBoundingBox();
    mesh.geometry.boundingBox!.getSize(p);
    r = Math.max(r, p.x, p.y, p.z);
  });
  return r;
}

/** A model that stands still and picks its own version by distance (parked aircraft): for a picture 1,000 pixels high and the usual view. */
export function makeStandingModel(kind: UnitKind, id: string, gear = true): LOD | null {
  const m = makeUnitModel(kind, id);
  if (!m) return null;
  const size = unitModelSizeM(m);
  m.setGear(gear);
  const lod = new LOD();
  m.versions.forEach((v, i) => {
    v.visible = true;
    lod.addLevel(v, i === 0 ? 0 : (size * 900) / VERSION_PX[i - 1]!, 0.1);
  });
  return lod;
}

/** Forgets every model (tests, and a change of mods). */
export function clearUnitModels(): void {
  files.clear();
  waiting.clear();
}

/**
 * An aircraft on its wheels, its origin on the ground (`gear`), or flying past (without). It is there at once if its file has been read;
 * otherwise it appears as soon as it has. `plain` makes the simple shape for an aircraft that has no file.
 */
export function standingAircraft(id: string, gear: boolean, plain: () => Object3D | null): Group | null {
  const root = new Group();
  const put = (): boolean => {
    const lod = makeStandingModel('aircraft', id, gear);
    if (!lod) return false;
    if (gear) lod.position.y = standHeightM('aircraft', id);
    root.add(lod);
    return true;
  };
  if (put()) return root;
  if (!urlOf('aircraft', id)) {
    const p = plain();
    if (!p) return null;
    root.add(p);
    return root;
  }
  void loadUnitModel('aircraft', id).then(() => {
    if (put()) return;
    const p = plain();
    if (p) root.add(p);
  });
  return root;
}

/** How high the origin stands above the ground on its wheels (m); 0 while the model has not been read, or has no wheels. */
export function standHeightM(kind: UnitKind, id: string): number {
  const low = new Box3();
  files.get(`${kind}/${id}`)?.versions[0]?.traverse((o) => { if (o.name.startsWith('gear')) low.expandByObject(o); });
  return low.isEmpty() ? 0 : -low.min.y;
}
