import {
  BufferAttribute, BufferGeometry, CompressedArrayTexture, DoubleSide, DynamicDrawUsage, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, NoColorSpace,
  NormalBlending, type PerspectiveCamera, RGBA_BPTC_Format, UnsignedByteType, Vector3, Vector4,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, dot, exp, float, floor, Fn, int, max, mix, mod, positionGeometry, pow, smoothstep,
  texture, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { loadBinary } from '../data/binary';
import { freeBytes, inflate } from '../world/blobs';
import packedUrl from '../../content/fx/jetfire.bin?url';
import { type SmokeWind, WIND_LAYER_M } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { gnoise2Node, vnoise2Node, type TslVal } from './tsl/noiseNodes';
import type { WreckFire } from './wreckFires';

// Fire on aircraft in the air (build jetfire1). Two strips for each fire, laid along the way the burning part came: flames torn back by the air, as
// pictures that go round without a seam (made by tools/fx/jetfire), and the smoke they leave, which hangs in the air and drifts off with
// the wind. A strip has no gaps at any speed and bends with the aircraft's path. All flames are one draw call and all smoke another, so a burning
// aircraft far away costs next to nothing. Below `SLOW_MS` the fire stands up again and is handed to wreckFires.ts.

const FRAMES = 32;
const ACROSS = 4;
const ROWS = 8;
const CELL_W = 512;
const CELL_H = 128;
const LEVELS = 5;
/** What one picture shows, in the units it was made in: 16 long, 4 high, with the burning part 1.1 from the left. */
const FOOT = 1.1 / 16;
const FRAME_S = 0.0217;
const MADE_AT_MS = 20;

const MOST = 20;
const SLOW_MS = 28;
const FLAME_STEPS = 10;
const FLAME_VERTS = (FLAME_STEPS + 1) * 2 + 4;
const SMOKE_STEPS = 64;
const SMOKE_VERTS = (SMOKE_STEPS + 1) * 2;
/** How fast the smoke rises, m/s: hardly when it is torn off and thinned by fast air, and quickly over a fire that stands still. */
const RISE_FAST = 1.1;
const RISE_SLOW = 6;
/** Every step of the aircraft is kept this long, for the flames; after that a point every 0.3 s is enough for the smoke. */
const FINE_S = 0.35;
const COARSE_S = 0.3;
/** From here fires get no light of the explosions' lamps, and their smoke is drawn with every second point. */
const FAR_M = 6000;

/** What burns. `size`: length of the aircraft; the rest: length and height of the picture, and life and first width of the smoke, as shares of it. */
const KINDS = {
  engine: { long: 0.85, high: 0.2, smokeS: 7, foot: 0.05 },
  part: { long: 0.6, high: 0.16, smokeS: 6, foot: 0.04 },
  fuel: { long: 1.9, high: 0.42, smokeS: 10, foot: 0.095 },
  wreck: { long: 4.4, high: 1, smokeS: 15, foot: 0.2 },
} as const;
export type AirFireKind = keyof typeof KINDS;

/** Fast air draws the flames out long and thin: at 400 knots they are less than half as thick as in slow flight. */
const slim = (speed: number): number => 1 / (1 + (speed / 190) ** 1.5);

interface PathPoint { x: number; y: number; z: number; t: number; wx: number; wz: number; up: number; fine: boolean }
interface Burning {
  key: number; kind: AirFireKind; sizeM: number; speed: number; since: number; seen: number; at: Vector3;
  /** Newest first. */
  path: PathPoint[];
}

export class AirFires {
  readonly group = new Group();
  private readonly flames: Mesh;
  private readonly smoke: Mesh;
  private readonly fires = new Map<string, Burning>();
  private readonly fp = new Float32Array(MOST * FLAME_VERTS * 3);
  private readonly fu = new Float32Array(MOST * FLAME_VERTS * 4);
  private readonly fl = new Float32Array(MOST * FLAME_VERTS * 4);
  private readonly fs = new Float32Array(MOST * FLAME_VERTS * 3);
  private readonly sp = new Float32Array(MOST * SMOKE_VERTS * 3);
  private readonly su = new Float32Array(MOST * SMOKE_VERTS * 4);
  private readonly sl = new Float32Array(MOST * SMOKE_VERTS * 3);
  private readonly uNow = uniform(0);
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly p = new Vector3();
  private readonly sun = new Vector3();
  /** Their own clock, in the time of the flight: it stands still in a pause and keeps up with the aircraft when the flight runs fast or slow. */
  private now = 0;
  /** Fires slow enough to stand up (wreckFires.ts draws them), and those near enough to light up what is around them. */
  readonly upright: WreckFire[] = [];
  readonly lights: WreckFire[] = [];

  private constructor(pictures: CompressedArrayTexture, private readonly wind: SmokeWind) {
    this.flames = new Mesh(strips(MOST, FLAME_STEPS, 1, { position: [this.fp, 3], aForm: [this.fu, 4], aLook: [this.fl, 4], aSun: [this.fs, 3] }), flameMaterial(pictures));
    this.smoke = new Mesh(strips(MOST, SMOKE_STEPS, 0, { position: [this.sp, 3], aForm: [this.su, 4], aLook: [this.sl, 3] }), smokeMaterial(this.uNow as unknown as TslVal));
    this.flames.frustumCulled = this.smoke.frustumCulled = false;
    this.smoke.renderOrder = 11.1;
    this.flames.renderOrder = 11.5;
    this.group.add(this.smoke, this.flames);
  }

  static async load(wind: SmokeWind): Promise<AirFires | null> {
    if (typeof DecompressionStream === 'undefined') return null;
    const raw = await inflate(new Uint8Array(await loadBinary(packedUrl, 'aircraft fire pictures')));
    const mipmaps: Array<{ data: Uint8Array; width: number; height: number }> = [];
    let at = 0;
    for (let l = 0; l < LEVELS; l++) {
      const w = (ACROSS * CELL_W) >> l, h = (ROWS * CELL_H) >> l;
      const bytes = (w / 4) * (h / 4) * 16 * 2;
      mipmaps.push({ data: raw.slice(at, at + bytes), width: w, height: h });
      at += bytes;
    }
    if (at !== raw.length) throw new Error('The aircraft fire pictures have the wrong size.');
    freeBytes(raw);
    const t = new CompressedArrayTexture(mipmaps, mipmaps[0]!.width, mipmaps[0]!.height, 2, RGBA_BPTC_Format, UnsignedByteType);
    t.colorSpace = NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.needsUpdate = true;
    t.onUpdate = () => {
      for (const m of mipmaps) freeBytes(m.data);
      t.onUpdate = null;
    };
    return new AirFires(t, wind);
  }

  /** This burns now, at `p` (drawing axes). Call it every frame while it does; its smoke stays behind when the calls stop. */
  burn(key: string, kind: AirFireKind, sizeM: number, p: Vector3, speed: number): void {
    const nowS = this.now;
    let f = this.fires.get(key);
    if (f && f.at.distanceTo(p) > 800) f = undefined; // it jumped: a new flight
    if (!f) {
      f = { key: [...key].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9973, 7), kind, sizeM, speed, since: nowS, seen: nowS, at: p.clone(), path: [] };
      // A burning aircraft that is now destroyed: the new smoke begins inside the last of the old, so there is no gap.
      if (kind === 'wreck') for (const [k, o] of this.fires) if (k.startsWith(`${key}:`) && nowS - o.seen < 0.5) { f.path = o.path.filter((q) => nowS - q.t < 1).map((q) => ({ ...q })); break; }
      this.fires.set(key, f);
    }
    f.kind = kind;
    f.sizeM = sizeM;
    f.speed = speed;
    f.seen = nowS;
    f.at.copy(p);
    const last = f.path[0];
    if (!last || nowS > last.t + (Math.hypot(last.x - p.x, last.y - p.y, last.z - p.z) > 0.4 ? 0.028 : COARSE_S)) {
      // The wind is known in layers: between two of them it changes evenly, or the smoke would be torn where they meet.
      const layer = Math.max(0, p.y) / WIND_LAYER_M, under = Math.floor(layer);
      const lo = this.wind.at(p.x, -p.z, under * WIND_LAYER_M), hi = this.wind.at(p.x, -p.z, (under + 1) * WIND_LAYER_M);
      const wx = lo.x + (hi.x - lo.x) * (layer - under), wy = lo.y + (hi.y - lo.y) * (layer - under);
      f.path.unshift({ x: p.x, y: p.y, z: p.z, t: nowS, wx, wz: -wy, up: speed < SLOW_MS ? RISE_SLOW : RISE_FAST, fine: true });
      // Points that have grown old enough are thinned out.
      for (let i = 1; i < f.path.length; i++) {
        const q = f.path[i]!;
        if (!q.fine || nowS - q.t < FINE_S) continue;
        const older = f.path[i + 1];
        if (older && q.t - older.t < COARSE_S) f.path.splice(i--, 1);
        else q.fine = false;
      }
    }
  }

  clear(): void {
    this.fires.clear();
  }

  /** Draws them; after that, `dt` seconds of the flight have gone by. */
  update(dt: number, camera: PerspectiveCamera, pxScale: number): void {
    const nowS = this.now;
    this.now += dt;
    this.uNow.value = nowS % 10_000;
    this.upright.length = this.lights.length = 0;
    const eye = camera.position;
    const list: Burning[] = [];
    for (const [key, f] of this.fires) {
      const life = KINDS[f.kind].smokeS;
      while (f.path.length > 0 && (nowS - f.path[f.path.length - 1]!.t > life || f.path.length > 200)) f.path.pop();
      if (f.path.length === 0) this.fires.delete(key);
      else list.push(f);
    }
    list.sort((p, q) => q.at.distanceToSquared(eye) - p.at.distanceToSquared(eye));
    let n = 0, m = 0;
    for (const f of list.slice(-MOST)) {
      const alight = f.seen === nowS;
      const grown = Math.min(1, 0.45 + (nowS - f.since) / 5);
      const size = f.sizeM * grown * (0.88 + 0.24 * ((f.key % 101) / 101));
      const near = f.at.distanceTo(eye);
      if (alight) {
        const k = KINDS[f.kind];
        const asWreck = (size * k.high) / 7;
        if (f.speed < SLOW_MS) this.upright.push({ key: f.key, x: f.at.x, y: f.at.y, z: f.at.z, size: asWreck, heat: 1 });
        else if (near < FAR_M) this.lights.push({ key: f.key, x: f.at.x, y: f.at.y - 2 * asWreck, z: f.at.z, size: asWreck, heat: 1 });
        if (f.speed >= SLOW_MS) this.layFlame(n++, f, size, near, eye, nowS, pxScale);
      }
      if (this.laySmoke(m, f, size, near, eye, nowS, alight)) m++;
    }
    show(this.flames, n, FLAME_STEPS + 1);
    show(this.smoke, m, SMOKE_STEPS);
  }

  /** The point `back` metres behind the fire along the way it came, into `out`; past the end of what is known it goes straight on. */
  private behind(f: Burning, back: number, out: Vector3): Vector3 {
    out.copy(f.at);
    let left = back;
    for (const q of f.path) {
      const d = Math.hypot(q.x - out.x, q.y - out.y, q.z - out.z);
      if (d >= left && d > 0) return out.lerp(this.c.set(q.x, q.y, q.z), left / d);
      left -= d;
      out.set(q.x, q.y, q.z);
    }
    const end = f.path[f.path.length - 1]!, before = f.path[Math.max(0, f.path.length - 2)]!;
    this.c.set(end.x - before.x, end.y - before.y, end.z - before.z);
    if (this.c.lengthSq() < 1e-4) this.c.set(0, 1, 0);
    return out.addScaledVector(this.c.normalize(), left);
  }

  private layFlame(n: number, f: Burning, size: number, near: number, eye: Vector3, nowS: number, pxScale: number): void {
    const k = KINDS[f.kind];
    const long = size * k.long * Math.min(1.7, 0.6 + f.speed / 230);
    const thick = size * k.high * slim(f.speed);
    const px = near / Math.min(1100, Math.max(1, pxScale)); // metres to a pixel, or to what the eye makes out on a finer screen
    const high = Math.max(thick, px * 5);
    // The real flicker is far too fast to see; past this rate it is only a blur.
    const rate = Math.min(50, (f.speed / MADE_AT_MS) * (16 / long) / FRAME_S);
    const frame = (nowS * rate + f.key) % FRAMES;
    const whole = Math.floor(frame);
    const flip = f.key % 2 ? 1 : -1;
    const sun = this.sun.copy(atmoUniforms.sunDir.value as Vector3);
    let v = n * FLAME_VERTS;
    for (let i = 0; i <= FLAME_STEPS; i++) {
      const u = i / FLAME_STEPS;
      const back = (u - FOOT) * long;
      const along = this.b;
      this.behind(f, Math.max(0, back) + Math.max(0.3, long * 0.04), along);
      this.behind(f, Math.max(0, back), this.p);
      along.sub(this.p).normalize();
      if (back < 0) this.p.addScaledVector(along, back);
      const face = this.a.subVectors(eye, this.p).normalize();
      const side = this.c.crossVectors(face, along);
      const across = side.length();
      side.multiplyScalar(1 / Math.max(across, 1e-3));
      for (const s of [-1, 1]) {
        this.fp[v * 3] = this.p.x + side.x * s * high * 0.5;
        this.fp[v * 3 + 1] = this.p.y + side.y * s * high * 0.5;
        this.fp[v * 3 + 2] = this.p.z + side.z * s * high * 0.5;
        this.fu.set([u, 0.5 + 0.5 * s * flip, 0, Math.min(1, across * 2.5)], v * 4);
        this.fl.set([whole, frame - whole, 1, (f.key % 89) * 1.7], v * 4);
        this.fs.set([sun.dot(along), sun.dot(side) * flip, sun.dot(face)], v * 3);
        v++;
      }
    }
    // Seen from ahead or behind, a strip is a line: a round flame fills in. From far away it is the spark that is left.
    const at = this.behind(f, long * 0.08, this.p);
    const along = this.behind(f, long * 0.08 + 1, this.b).sub(at).normalize();
    const face = this.a.subVectors(eye, at).normalize();
    const end = Math.abs(along.dot(face));
    const tiny = Math.min(1, (px * 6) / thick);
    const strength = Math.max(Math.max(0, end - 0.78) / 0.22, tiny);
    // By day it is a speck; in the dark it is seen for tens of kilometres, the larger the brighter.
    const dark = 1 - Math.min(1, Math.max(0, (atmoUniforms.skyLight.value as Vector4).x));
    const wide = Math.max(thick * 0.24, px * (1.6 + dark * (1 + 2.4 * Math.min(1, thick / px))));
    const right = this.c.crossVectors(Math.abs(face.y) > 0.98 ? this.sun.set(1, 0, 0) : this.sun.set(0, 1, 0), face).normalize();
    const up = this.sun.crossVectors(face, right);
    at.addScaledVector(face, thick * 0.2 + size * tiny * 0.7); // far away it must not hide behind the aircraft
    for (const [s, t] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      this.fp.set([at.x + (right.x * s + up.x * t) * wide, at.y + (right.y * s + up.y * t) * wide, at.z + (right.z * s + up.z * t) * wide], v * 3);
      this.fu.set([0.5 + 0.5 * s, 0.5 + 0.5 * t, 1, strength], v * 4);
      this.fl.set([whole, frame - whole, 1 - 0.6 * tiny * (1 - dark), (f.key % 89) * 1.7 + Math.floor(nowS * 24)], v * 4);
      this.fs.set([0, 0, 0], v * 3);
      v++;
    }
  }

  private laySmoke(m: number, f: Burning, size: number, near: number, eye: Vector3, nowS: number, alight: boolean): boolean {
    const k = KINDS[f.kind];
    const from = alight && f.speed >= SLOW_MS ? size * k.long * Math.min(1.7, 0.6 + f.speed / 230) * 0.42 : 0;
    const joinS = from > 0 ? from / f.speed : alight ? (size * k.high * 0.5) / RISE_SLOW : 0;
    const stride = near > FAR_M ? 2 : 1;
    const pts = f.path;
    let v = m * SMOKE_VERTS;
    const first = v;
    let roll = 0, used = 0;
    const was = this.b, now = this.p;
    const narrow = slim(f.speed);
    let wide = size * k.foot * narrow;
    // The first point keeps up with the fire; the rest lie where the gas was left.
    const total = Math.min(SMOKE_STEPS, Math.ceil(pts.length / stride));
    if (total < 2) return false;
    const headS = nowS - pts[0]!.t;
    const oldest = nowS - pts[pts.length - 1]!.t;
    for (let i = -1; i < total && used <= SMOKE_STEPS; i++) {
      const q = i < 0 ? null : pts[Math.min(pts.length - 1, i * stride)]!;
      const age = q ? nowS - q.t : from > 0 ? joinS : 0;
      if (q) {
        if (alight && Math.hypot(q.x - f.at.x, q.y - f.at.y, q.z - f.at.z) < from) continue;
        now.set(q.x + q.wx * age, q.y + q.up * age, q.z + q.wz * age);
      } else if (alight) this.behind(f, from, now);
      else continue;
      // Towards an older point about as far off as the smoke is wide: a shorter look makes wide smoke fold over itself where its path bends.
      const along = this.a;
      for (let j = Math.max(0, i) * stride + stride; ; j += stride) {
        const o = pts[Math.min(pts.length - 1, j)]!;
        const oAge = nowS - o.t;
        along.set(o.x + o.wx * oAge - now.x, o.y + o.up * oAge - now.y, o.z + o.wz * oAge - now.z);
        if (j >= pts.length - 1 || along.lengthSq() > wide * wide * 2) break;
      }
      if (along.lengthSq() < 1e-3) along.copy(used ? this.sun : this.c.set(0, 1, 0));
      along.normalize();
      this.sun.copy(along);
      const before = wide;
      const spread = narrow + (1 - narrow) * Math.min(1, age / 8);
      wide = size * k.foot * spread * (0.85 + 1.25 * Math.sqrt(age)) + 0.3 * age;
      if (used) roll += (2 * was.distanceTo(now)) / (before + wide) * 0.5;
      was.copy(now);
      // Where the fire went out, the smoke ends in a wisp.
      const half = alight ? wide : wide * Math.min(1, 0.1 + (age - headS) / 0.6);
      const side = this.c.subVectors(eye, now).cross(along);
      const l = side.length() || 1;
      const share = Math.max(age / k.smokeS, 1 - (oldest - age) / Math.min(1.5, oldest + 0.01), alight ? 0 : 1 - (age - headS) / 0.5);
      for (const s of [-1, 1]) {
        this.sp[v * 3] = now.x + (side.x / l) * s * half;
        this.sp[v * 3 + 1] = now.y + (side.y / l) * s * half;
        this.sp[v * 3 + 2] = now.z + (side.z / l) * s * half;
        this.su.set([s, share, roll, age], v * 4);
        this.sl.set([(f.key % 97) * 7.31, joinS, ((atmoUniforms.sunDir.value as Vector3).dot(side) / l)], v * 3);
        v++;
      }
      used++;
    }
    if (used < 2) return false;
    // The rest of the strip folds up in its last point.
    for (let e = first + used * 2; e < first + SMOKE_VERTS; e++) {
      this.sp.copyWithin(e * 3, (v - 1) * 3, v * 3);
      this.su.copyWithin(e * 4, (v - 1) * 4, v * 4);
      this.sl.copyWithin(e * 3, (v - 1) * 3, v * 3);
    }
    return true;
  }
}

/** `most` strips of `steps` steps, each followed by `quads` loose quads. */
function strips(most: number, steps: number, quads: number, data: Record<string, [Float32Array, number]>): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, [array, width]] of Object.entries(data)) g.setAttribute(name, new BufferAttribute(array, width).setUsage(DynamicDrawUsage));
  const index: number[] = [];
  const verts = (steps + 1) * 2 + quads * 4;
  for (let f = 0; f < most; f++) {
    const at = f * verts;
    for (let i = 0; i < steps; i++) index.push(at + i * 2, at + i * 2 + 1, at + i * 2 + 2, at + i * 2 + 1, at + i * 2 + 3, at + i * 2 + 2);
    for (let q = 0; q < quads; q++) {
      const o = at + (steps + 1) * 2 + q * 4;
      index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
  }
  g.setIndex(index);
  return g;
}

function show(mesh: Mesh, fires: number, quads: number): void {
  // One strip is always drawn, folded up when there is no fire, so that the shader is ready before the first one.
  if (fires === 0) (mesh.geometry.getAttribute('position').array as Float32Array).fill(0, 0, (quads + 2) * 6);
  mesh.geometry.setDrawRange(0, Math.max(1, fires) * quads * 6);
  for (const a of Object.values(mesh.geometry.attributes)) a.needsUpdate = true;
}

function flameMaterial(pictures: CompressedArrayTexture): NodeMaterial {
  const aForm = attribute('aForm', 'vec4') as unknown as TslVal; // along, across, 0 strip or 1 round, strength
  const aLook = attribute('aLook', 'vec4') as unknown as TslVal; // frame, share of the next, heat, seed
  const vForm = varying(vec4(0), 'vAirForm');
  const vLook = varying(vec4(0), 'vAirLook');
  const vSun = varying(vec3(0), 'vAirSun');
  const vDist = varying(float(0), 'vAirDist');
  const mat = new NodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.fog = false;
  mat.side = DoubleSide;
  mat.blending = NormalBlending;
  mat.vertexNode = Fn(() => {
    vForm.assign(aForm);
    vLook.assign(aLook);
    vSun.assign(attribute('aSun', 'vec3') as unknown as TslVal);
    const mv = cameraViewMatrix.mul(vec4(positionGeometry, 1.0));
    vDist.assign(mv.z.negate());
    return cameraProjectionMatrix.mul(mv);
  })();
  mat.fragmentNode = Fn(() => {
    const beam = smoothstep(-0.06, 0.12, atmoUniforms.sunDir.y); // at night `sunDir` is the moon
    const day = clamp(atmoUniforms.skyLight.x, 0.0, 1.0);
    const inside = vec2(clamp(vForm.x, 2 / CELL_W, 1 - 2 / CELL_W), clamp(vForm.y.oneMinus(), 2 / CELL_H, 1 - 2 / CELL_H));
    const at = (frame: TslVal): TslVal => vec2(mod(frame, float(ACROSS)), floor(frame.div(ACROSS))).add(inside).div(vec2(ACROSS, ROWS));
    const frame = floor(vLook.x.add(0.5));
    const uvA = at(frame);
    const uvB = at(mod(frame.add(1.0), float(FRAMES)));
    const read = (part: TslVal): TslVal => mix(texture(pictures, uvA).depth(part), texture(pictures, uvB).depth(part), vLook.y);
    const one = read(int(0)).toVar();
    const two = read(int(1)).toVar();
    // The round flame: hot in the middle, ragged at the rim.
    const q = vForm.xy.sub(0.5).mul(2.0);
    const rim = dot(q, q).add(vnoise2Node(q.mul(2.3).add(vLook.w)).sub(0.5).mul(1.3));
    const round = pow(clamp(float(1.0).sub(rim), 0.0, 1.0), 1.6).mul(smoothstep(1.0, 0.5, dot(q, q)));
    const isRound = smoothstep(0.4, 0.6, vForm.z);
    const heat = clamp(mix(one.y.mul(one.y), round.mul(0.85), isRound).mul(vLook.z), 0.0, 1.0).toVar();
    const cover = mix(one.x, round.mul(0.5), isRound);
    const near = smoothstep(1.0, 7.0, vDist);
    const alpha = clamp(max(cover, heat.mul(0.9)).mul(vForm.w).mul(near), 0.0, 0.985);
    Discard(alpha.lessThan(0.004));
    const lit = clamp(vSun.x, 0.0, 1.0).mul(two.x).add(clamp(vSun.x.negate(), 0.0, 1.0).mul(two.y)).add(abs(vSun.y).mul(one.z)).add(clamp(vSun.z, 0.0, 1.0).mul(two.z));
    const sky = mix(atmoUniforms.horizon, atmoUniforms.zenith, one.z.mul(0.45)).mul(float(0.1).add(pow(one.z, 1.3).mul(0.62)));
    const body = vec3(0.05, 0.048, 0.046).mul(atmoUniforms.sunTint.mul(pow(lit, 1.45).mul(1.56).mul(beam)).add(sky.mul(0.95)));
    // As in blastPictures.ts: in the dark, what only just glows would show as flat red.
    const burn = vec3(heat.mul(2.8), pow(heat, mix(1.35, 1.7, day)).mul(1.7), pow(heat, 3.8)).mul(mix(0.95, atmoUniforms.hdrGain.mul(2.6), heat))
      .mul(mix(pow(smoothstep(0.06, 0.6, heat), 1.8), float(1.0), day));
    const haze = float(1.0).sub(exp(vDist.mul(-0.000042))).mul(0.76);
    return vec4(mix(body.mul(float(1.0).sub(clamp(heat.mul(1.6), 0.0, 0.92))), atmoUniforms.horizon, haze).add(burn.mul(float(1.0).sub(haze.mul(0.6)))), alpha);
  })();
  return mat;
}

/** Black, torn smoke: the look of SmokeColumns on a strip that lies in the air. */
function smokeMaterial(uNow: TslVal): NodeMaterial {
  const aForm = attribute('aForm', 'vec4') as unknown as TslVal; // across, share of its life, roll, age
  const aLook = attribute('aLook', 'vec3') as unknown as TslVal; // seed, age at which the flames turn into it (0: no flames), sun from the side
  const vForm = varying(vec4(0), 'vAirSmoke');
  const vLook = varying(vec3(0), 'vAirSmokeLook');
  const vDist = varying(float(0), 'vAirSmokeDist');
  const mat = new NodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.fog = false;
  mat.side = DoubleSide;
  mat.vertexNode = Fn(() => {
    vForm.assign(aForm);
    vLook.assign(aLook);
    const mv = cameraViewMatrix.mul(vec4(positionGeometry, 1.0));
    vDist.assign(mv.z.negate());
    return cameraProjectionMatrix.mul(mv);
  })();
  mat.fragmentNode = Fn(() => {
    const s = vForm.x;
    const t = vForm.y;
    const p = vec2(s.mul(1.3).add(vLook.x), vForm.z.mul(1.1));
    const n1 = gnoise2Node(p);
    const n2 = gnoise2Node(p.mul(2.1).add(vec2(3.7, uNow.mul(0.12))));
    const n3 = gnoise2Node(p.mul(4.7).add(vec2(9.1, uNow.mul(-0.2))));
    const billow = n1.mul(0.5).add(n2.mul(0.32)).add(n3.mul(0.18));
    const edge = abs(s.add(n1.sub(0.5).mul(0.7))).add(float(0.5).sub(billow).mul(mix(0.9, 1.9, t)));
    const body = float(1.0).sub(smoothstep(0.12, 1.0, edge)).mul(smoothstep(1.0, 0.7, abs(s)));
    const burning = smoothstep(0.0, 0.002, vLook.y);
    const begin = mix(float(1.0), smoothstep(0.0, 1.0, vForm.w.div(max(vLook.y, 0.001)).sub(1.0).mul(1.2)), burning);
    const alpha = clamp(body.mul(1.6).mul(pow(clamp(t.oneMinus(), 0.0, 1.0), 1.2)).mul(begin).mul(smoothstep(4.0, 30.0, vDist)), 0.0, 0.93);
    Discard(alpha.lessThanEqual(0.004));
    const sunUp = clamp(atmoUniforms.sunDir.y.mul(2.2).add(0.28), 0.05, 1.0);
    const lit = clamp(float(0.5).add(s.mul(vLook.z).mul(0.55)).add(billow.sub(0.5).mul(1.9)), 0.0, 1.0);
    const light = mix(mix(atmoUniforms.zenith, atmoUniforms.horizon, 0.6).mul(0.5), mix(atmoUniforms.horizon, atmoUniforms.sunTint, 0.4).mul(1.5), lit.mul(sunUp));
    const grey = dot(light, vec3(0.2126, 0.7152, 0.0722));
    const soot = mix(0.03, 0.13, t);
    // The flames shine into the first of the smoke.
    const glow = vec3(0.5, 0.17, 0.035).mul(exp(vForm.w.div(max(vLook.y, 0.001)).mul(-1.1))).mul(burning).mul(billow).mul(mix(0.014, 0.5, clamp(atmoUniforms.skyLight.x, 0.0, 1.0)));
    const col = mix(light, vec3(grey, grey, grey), 0.5).mul(vec3(1.0, 0.96, 0.92)).mul(soot).add(glow);
    const haze = float(1.0).sub(exp(vDist.mul(-0.000032))).mul(0.8);
    return vec4(mix(col, atmoUniforms.horizon, haze), alpha);
  })();
  return mat;
}
