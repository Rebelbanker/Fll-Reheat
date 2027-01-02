import {
  CompressedArrayTexture, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, NoColorSpace,
  NormalBlending, type PerspectiveCamera, PlaneGeometry, RGBA_BPTC_Format, UnsignedByteType, Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, dot, exp, float, floor, Fn, instancedBufferAttribute, int, max, mix, mod, positionGeometry,
  pow, smoothstep, texture, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { loadBinary } from '../data/binary';
import { freeBytes, inflate } from '../world/blobs';
import packedUrl from '../../content/fx/blasts.bin?url';
import tables from '../../content/fx/blasts.json';
import type { SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node, type TslVal } from './tsl/noiseNodes';

// Explosions as picture sequences (ADR-100). tools/fx/bake_explosions.py works out real fire, smoke, thrown earth and spray ahead of time; here
// each blast is one square with 64 frames, lit by the game's own sun and sky from the light stored for each side. All blasts are one draw call
// and one texture. Where the graphics chip cannot read BC7 pictures nothing is loaded, and explosionFx.ts draws its older puffs instead.

export type BlastKind = 'air' | 'ground' | 'water';
const KINDS: readonly BlastKind[] = ['air', 'ground', 'water'];
const FRAMES = 64;
const GRID = 8;
const CELL = 256;
/** Mip levels in the file: 2048 down to 64 (a frame is then 8 pixels). */
const LEVELS = 6;
const MAX_BLASTS = 48;
/** Radius of the blast (metres, as the game counts it) that the pictures were made for. */
const BAKED_RADIUS_M: Record<BlastKind, number> = { air: 21, ground: 22, water: 20 };

export interface BlastLook {
  kind: BlastKind;
  radiusM: number;
  /** How much of the fire shows: 1 fuel burning, less for a bare warhead. */
  fire?: number;
  /** 0 black soot .. 1 white. */
  shade?: number;
}

interface Blast extends Required<BlastLook> {
  pos: Vector3;
  bornS: number;
  rate: number;
  scale: number;
  flip: number;
  roll: number;
  windX: number;
  windZ: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

/** From a few seconds in, the smoke rolls on ever more slowly, so that it hangs in the air longer than the pictures last at full speed. */
const SLOW_FROM_S = 2.5;
const SLOWING = 0.18;
const pictureTime = (s: number): number => (s <= SLOW_FROM_S ? s : SLOW_FROM_S + Math.log1p((s - SLOW_FROM_S) * SLOWING) / SLOWING);

/** Where a blast is in its sequence `t` seconds (of the picture's own time) after it began. */
export function blastFrame(kind: BlastKind, t: number): { frame: number; mix: number; span: number; up: number; done: number } {
  const { t: times, span, up } = tables[kind];
  const last = times[FRAMES - 1]!;
  let i = 0;
  while (i < FRAMES - 2 && times[i + 1]! <= t) i++;
  const k = Math.min(1, Math.max(0, (t - times[i]!) / (times[i + 1]! - times[i]!)));
  return { frame: i, mix: k, span: span[i]! + (span[i + 1]! - span[i]!) * k, up: up[i]! + (up[i + 1]! - up[i]!) * k, done: t / last };
}

export class BlastPictures {
  readonly mesh: InstancedMesh;
  wind: SmokeWind | null = null;
  private readonly live: Blast[] = [];
  private readonly place = new Float32Array(MAX_BLASTS * 4);
  private readonly play = new Float32Array(MAX_BLASTS * 4);
  private readonly crop = new Float32Array(MAX_BLASTS * 4);
  private readonly look = new Float32Array(MAX_BLASTS * 4);
  private readonly lean = new Float32Array(MAX_BLASTS * 4);
  private readonly attrs: InstancedBufferAttribute[];
  private readonly toCam = new Vector3();

  private constructor(pictures: CompressedArrayTexture) {
    this.attrs = [this.place, this.play, this.crop, this.look, this.lean].map((a) => new InstancedBufferAttribute(a, 4).setUsage(DynamicDrawUsage));
    const [aPlace, aPlay, aCrop, aLook, aLean] = this.attrs.map((a) => vec4(instancedBufferAttribute(a) as unknown as TslVal)) as [TslVal, TslVal, TslVal, TslVal, TslVal];

    const vQ = varying(vec2(0, 0), 'vBlastQ');
    const vPlay = varying(vec4(0), 'vBlastPlay');
    const vCrop = varying(vec4(0), 'vBlastCrop');
    const vLook = varying(vec4(0), 'vBlastLook');
    const vSun = varying(vec3(0), 'vBlastSun');
    const vDist = varying(float(0), 'vBlastDist');

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.blending = NormalBlending;
    mat.vertexNode = Fn(() => {
      const q = positionGeometry.xy;
      // Upright squares that turn to the viewer: right is level, up stays as near to straight up as the view allows.
      const view = cameraViewMatrix;
      const toEye = vec3(aLean.z, float(0), aLean.w);            // level direction to the camera
      const right = vec3(toEye.z, 0.0, toEye.x.negate());
      const tilt = aLook.w;                                       // sine of how far the camera looks down on the blast
      const level = pow(max(float(1.0).sub(tilt.mul(tilt)), 0.0), 0.5);
      const face = vec3(toEye.x.mul(level), tilt, toEye.z.mul(level));
      const up = vec3(toEye.x.mul(tilt).negate(), level, toEye.z.mul(tilt).negate());
      const cr = aPlay.w.cos();
      const sr = aPlay.w.sin();
      const r2 = right.mul(cr).add(up.mul(sr));
      const u2 = up.mul(cr).sub(right.mul(sr));
      const size = aPlace.w;
      const flip = aPlay.z.sign();
      const height = q.y.add(0.5);
      const world = aPlace.xyz.add(r2.mul(q.x.mul(size))).add(u2.mul(q.y.mul(size)))
        .add(vec3(aLean.x, 0.0, aLean.y).mul(height));
      const mv = view.mul(vec4(world, 1.0));
      vQ.assign(vec2(q.x.mul(flip), q.y));
      vPlay.assign(aPlay);
      vCrop.assign(aCrop);
      vLook.assign(aLook);
      const s = atmoUniforms.sunDir;
      vSun.assign(vec3(dot(s, r2).mul(flip), dot(s, u2), dot(s, face)));
      vDist.assign(mv.z.negate());
      return cameraProjectionMatrix.mul(mv);
    })();

    mat.fragmentNode = Fn(() => {
      const kind = int(vPlay.z.abs().sub(1.0).add(0.5));
      const seed = vPlay.w.mul(7.0).add(vPlay.z);
      // Fine curls the pictures are too small to hold: the edge is pushed about a little and eaten into where the smoke is thin.
      const rough = vec2(vnoise2Node(vQ.mul(19.0).add(seed)), vnoise2Node(vQ.mul(19.0).sub(seed).add(31.7))).sub(0.5);
      const q = vQ.add(rough.mul(0.011));
      const at = (frame: TslVal, ratio: TslVal, shift: TslVal): TslVal => {
        const local = vec2(q.x.mul(ratio), q.y.mul(ratio).add(shift));
        const inside = clamp(vec2(local.x.add(0.5), float(0.5).sub(local.y)), 0.5 / CELL, 1 - 0.5 / CELL);
        const cell = vec2(mod(frame, GRID), floor(frame.div(GRID)));
        return cell.add(inside).div(GRID);
      };
      const frame = floor(vPlay.x.add(0.5));
      const uvA = at(frame, vCrop.x, vCrop.y);
      const uvB = at(frame.add(1.0), vCrop.z, vCrop.w);
      const read = (part: number): TslVal => mix(
        texture(pictures, uvA).depth(kind.mul(2).add(part)), texture(pictures, uvB).depth(kind.mul(2).add(part)), vPlay.y);
      const one = read(0).toVar();
      const two = read(1).toVar();
      const fine = vnoise2Node(vQ.mul(47.0).add(seed)).mul(0.6).add(rough.x.add(0.5).mul(0.4));
      const cover = clamp(one.x.sub(float(1.0).sub(one.x).mul(fine).mul(0.32)), 0.0, 1.0).toVar();
      // Where it stands on the ground or the sea it thins out unevenly, not along a ruled line.
      const foot = mix(smoothstep(0.015, 0.13, vQ.y.add(0.5).sub(rough.x.mul(0.07))), 1.0, float(kind.equal(0)));
      cover.mulAssign(foot);
      const heat = clamp(one.y.mul(vLook.y).mul(foot), 0.0, 1.0);
      const alpha = max(cover, heat.mul(0.9)).mul(vLook.x);
      Discard(alpha.lessThan(0.004));

      const beam = smoothstep(-0.06, 0.12, atmoUniforms.sunDir.y); // at night `sunDir` is the moon
      const day = clamp(atmoUniforms.skyLight.x, 0.0, 1.0);
      const thin = pow(float(1.0).sub(cover), 2.0);
      const lit = clamp(vSun.x, 0.0, 1.0).mul(two.x).add(clamp(vSun.x.negate(), 0.0, 1.0).mul(two.y))
        .add(clamp(vSun.y, 0.0, 1.0).mul(one.z)).add(clamp(vSun.z, 0.0, 1.0).mul(two.z))
        .add(clamp(vSun.z.negate(), 0.0, 1.0).mul(thin.mul(1.1).add(0.06)));
      const sun = pow(lit, 1.45).mul(1.25); // deeper folds
      const sky = mix(atmoUniforms.horizon, atmoUniforms.zenith, one.z.mul(0.45)).mul(float(0.1).add(pow(one.z, 1.3).mul(0.62)));
      const soot = mix(vec3(0.035, 0.033, 0.032), vec3(0.88, 0.9, 0.93), vLook.z);
      const earth = select3(kind.equal(1), vec3(1.1, 1.0, 0.88), vec3(1.0));
      const body = soot.mul(earth).mul(atmoUniforms.sunTint.mul(sun.mul(1.25).mul(beam)).add(sky.mul(0.95)));
      // Burning gas: deep red through orange to near white, bright enough for the glow of the lens.
      // In the dark the eye is wide open, and what is only just glowing would show as flat red.
      const burn = vec3(heat.mul(2.8), pow(heat, 1.7).mul(1.7), pow(heat, 3.8).mul(1.0)).mul(mix(0.95, atmoUniforms.hdrGain.mul(2.6), heat)).mul(mix(smoothstep(0.03, 0.22, heat), float(1.0), day));
      const haze = float(1.0).sub(exp(vDist.mul(-0.000042))).mul(0.76);
      const col = mix(body.mul(float(1.0).sub(clamp(heat.mul(1.6), 0.0, 0.92))), atmoUniforms.horizon, haze).add(burn.mul(float(1.0).sub(haze.mul(0.6))));
      return vec4(col, clamp(alpha, 0.0, 0.985));
    })();

    this.mesh = new InstancedMesh(new PlaneGeometry(1, 1), mat, MAX_BLASTS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11.5;
    const identity = new Matrix4();
    for (let i = 0; i < MAX_BLASTS; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.count = 1; // one square of no size: the shader is ready before the first bang
  }

  /** The pictures and their shader; null where the chip cannot read them. `half`: a quarter of the memory (Low). */
  static async load(half: boolean): Promise<BlastPictures | null> {
    if (typeof DecompressionStream === 'undefined') return null;
    const raw = await inflate(new Uint8Array(await loadBinary(packedUrl, 'explosion pictures')));
    const layers = KINDS.length * 2;
    const mipmaps: Array<{ data: Uint8Array; width: number; height: number }> = [];
    let at = 0;
    for (let l = 0; l < LEVELS; l++) {
      const s = (GRID * CELL) >> l;
      const bytes = (s / 4) ** 2 * 16 * layers;
      if (l > 0 || !half) mipmaps.push({ data: raw.slice(at, at + bytes), width: s, height: s });
      at += bytes;
    }
    if (at !== raw.length) throw new Error('The explosion pictures have the wrong size.');
    freeBytes(raw);
    const size = mipmaps[0]!.width;
    const t = new CompressedArrayTexture(mipmaps, size, size, layers, RGBA_BPTC_Format, UnsignedByteType);
    t.colorSpace = NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.needsUpdate = true;
    t.onUpdate = () => {
      for (const m of mipmaps) freeBytes(m.data);
      t.onUpdate = null;
    };
    return new BlastPictures(t);
  }

  /** Starts a blast at `pos` (three.js axes; for ground and water the point on the surface). */
  add(pos: Vector3, nowS: number, look: BlastLook): void {
    if (this.live.length >= MAX_BLASTS / 2) this.live.shift(); // half: a ground blast seen from above needs two squares
    const scale = (look.radiusM / BAKED_RADIUS_M[look.kind]) * (0.92 + Math.random() * 0.16);
    const w = this.wind?.at(pos.x, -pos.z, pos.y + 20 * scale);
    this.live.push({
      fire: 1, shade: 0.12, ...look, pos: pos.clone(), bornS: nowS, scale,
      rate: 1 / Math.sqrt(scale), // big blasts roll more slowly
      flip: Math.random() < 0.5 ? -1 : 1, roll: look.kind === 'air' ? (Math.random() - 0.5) * 1.1 : 0,
      windX: w?.x ?? 0, windZ: -(w?.y ?? 0),
    });
  }

  update(nowS: number, camera: PerspectiveCamera): void {
    for (let i = this.live.length - 1; i >= 0; i--) {
      const b = this.live[i]!;
      if (blastFrame(b.kind, pictureTime((nowS - b.bornS) * b.rate)).done >= 1) this.live.splice(i, 1);
    }
    const eye = camera.position;
    this.live.sort((a, b) => b.pos.distanceToSquared(eye) - a.pos.distanceToSquared(eye));
    let n = 0;
    for (const b of this.live) {
      const age = nowS - b.bornS;
      if (age < 0) continue;
      const t = pictureTime(age * b.rate);
      this.toCam.copy(eye).sub(b.pos);
      const down = this.toCam.y / Math.max(this.toCam.length(), 1);
      if (b.kind === 'air') n = this.put(n, b, 'air', t, age, down, 1);
      else {
        // The sequence was made looking level. From steeply above, the round one that has no up or down takes over.
        const top = smooth(0.6, 0.86, down);
        if (top < 1) n = this.put(n, b, b.kind, t, age, down, 1 - top);
        if (top > 0) n = this.put(n, b, 'air', t, age, down, top);
      }
    }
    if (n === 0) this.place.fill(0, 0, 4);
    this.mesh.count = Math.max(1, n);
    for (const a of this.attrs) a.needsUpdate = true;
  }

  private put(n: number, b: Blast, kind: BlastKind, t: number, blown: number, down: number, share: number): number {
    const f = blastFrame(kind, t);
    const { span, up } = tables[kind];
    const size = f.span * b.scale;
    const flat = Math.hypot(this.toCam.x, this.toCam.z) || 1;
    const ex = this.toCam.x / flat;
    const ez = this.toCam.z / flat;
    const level = Math.sqrt(Math.max(0, 1 - down * down));
    // The middle of the square: straight above the burst along the square's own up, and for the view from above, on top of the ground.
    const lift = kind === 'air' && b.kind !== 'air' ? size * 0.3 : f.up * b.scale - (kind === 'air' ? 0 : size * 0.02);
    const tilt = kind === 'air' ? 0 : down;
    const o = n * 4;
    this.place[o] = b.pos.x - ex * tilt * lift;
    this.place[o + 1] = b.pos.y + lift * (kind === 'air' ? 1 : level);
    this.place[o + 2] = b.pos.z - ez * tilt * lift;
    this.place[o + 3] = size;
    this.play[o] = f.frame;
    this.play[o + 1] = f.mix;
    this.play[o + 2] = (KINDS.indexOf(kind) + 1) * b.flip;
    this.play[o + 3] = kind === 'air' ? b.roll : 0;
    for (let k = 0; k < 2; k++) {
      this.crop[o + k * 2] = f.span / span[f.frame + k]!;
      this.crop[o + k * 2 + 1] = (f.up - up[f.frame + k]!) / span[f.frame + k]!;
    }
    this.look[o] = share * (1 - smooth(0.58, 1, f.done));
    this.look[o + 1] = b.kind === 'water' ? 0 : b.fire * (1 - smooth(2.2, 5.5, t)); // the last of the glow is too faint for the pictures: it came out in squares
    this.look[o + 2] = b.shade;
    this.look[o + 3] = down;
    // The foot of a cloud on the ground hardly moves (new dust keeps rising there); its top goes with the wind.
    this.lean[o] = b.windX * blown * 0.4;
    this.lean[o + 1] = b.windZ * blown * 0.4;
    this.lean[o + 2] = ex;
    this.lean[o + 3] = ez;
    if (kind === 'air') { // the whole cloud goes along
      this.place[o]! += b.windX * blown;
      this.place[o + 2]! += b.windZ * blown;
      this.lean[o] = this.lean[o + 1] = 0;
    } else {
      this.place[o]! += b.windX * blown * 0.2;
      this.place[o + 2]! += b.windZ * blown * 0.2;
    }
    return n + 1;
  }
}

const select3 = (test: TslVal, a: TslVal, b: TslVal): TslVal => mix(b, a, float(test));
