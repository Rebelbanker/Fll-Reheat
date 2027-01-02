import {
  CompressedArrayTexture, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4, NoColorSpace,
  NormalBlending, type PerspectiveCamera, PlaneGeometry, RGBA_BPTC_Format, UnsignedByteType, Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, dot, exp, float, floor, Fn, instancedBufferAttribute, int, max, mix, mod, positionGeometry, pow,
  smoothstep, texture, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { loadBinary } from '../data/binary';
import { freeBytes, inflate } from '../world/blobs';
import packedUrl from '../../content/fx/fires.bin?url';
import table from '../../content/fx/fires.json';
import type { SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node, type TslVal } from './tsl/noiseNodes';

// Flames on burning wrecks and ships (build fire1, ADR-119) as a picture sequence that goes round without a seam. The fire was worked out ahead of
// time with Fire Pro (MIT, Daniel Greenheck; see tools/fx/wreckfire) and is lit here like the explosions of blastPictures.ts. One draw call for all.

const FRAMES = 64;
const GRID = 8;
const CELL = 256;
const LEVELS = 6;
const MOST = 16;
/** A lorry's flames are about a pixel high from here. */
const SEEN_M = 14_000;

export interface WreckFire {
  key: number;
  /** Foot of the fire, three.js axes as drawn. */
  x: number; y: number; z: number;
  /** Times the size it was made for (a lorry or a tank is 1). */
  size: number;
  /** 1 burning fiercely .. 0 out. */
  heat: number;
}

export class WreckFires {
  readonly mesh: InstancedMesh;
  /** What burns: wrecks of earlier flights (ScarView), what this flight set alight (StrikeView), and aircraft that burn on the ground (AirFires). */
  private readonly from: { earlier: WreckFire[]; now: WreckFire[]; fallen: WreckFire[] } = { earlier: [], now: [], fallen: [] };
  private fires: WreckFire[] = [];
  private readonly place = new Float32Array(MOST * 4);
  private readonly play = new Float32Array(MOST * 4);
  private readonly lean = new Float32Array(MOST * 4);
  /** Share of the next frame. Whole frames and shares go over apart: a frame number worked out per pixel flickers where it changes, and grains show. */
  private readonly blend = new Float32Array(MOST * 4);
  private readonly attrs: InstancedBufferAttribute[];
  private readonly toCam = new Vector3();

  private constructor(pictures: CompressedArrayTexture, private readonly wind: SmokeWind) {
    this.attrs = [this.place, this.play, this.lean, this.blend].map((a) => new InstancedBufferAttribute(a, 4).setUsage(DynamicDrawUsage));
    const [aPlace, aPlay, aLean, aBlend] = this.attrs.map((a) => vec4(instancedBufferAttribute(a) as unknown as TslVal)) as [TslVal, TslVal, TslVal, TslVal];
    const vQ = varying(vec2(0, 0), 'vFireQ');
    const vPlay = varying(vec4(0), 'vFirePlay');
    const vSun = varying(vec3(0), 'vFireSun');
    const vBlend = varying(float(0), 'vFireBlend');
    const vDist = varying(float(0), 'vFireDist');

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.blending = NormalBlending;
    mat.vertexNode = Fn(() => {
      const q = positionGeometry.xy;
      const toEye = vec3(aLean.z, float(0), aLean.w);
      const right = vec3(toEye.z, 0.0, toEye.x.negate());
      const tilt = aPlay.w;
      const level = pow(max(float(1.0).sub(tilt.mul(tilt)), 0.0), 0.5);
      const face = vec3(toEye.x.mul(level), tilt, toEye.z.mul(level));
      const up = vec3(toEye.x.mul(tilt).negate(), level, toEye.z.mul(tilt).negate());
      const flip = aPlay.z.sign();
      const height = q.y.add(0.5);
      // From above a flame looks shorter, but never flat: it is as deep as it is wide.
      const world = aPlace.xyz.add(right.mul(q.x.mul(aPlace.w))).add(up.mul(height.mul(aPlace.w).mul(max(level, 0.6))))
        .add(vec3(aLean.x, 0.0, aLean.y).mul(height.mul(height).mul(0.45).add(height.mul(0.55))))
        .add(face.mul(aPlace.w.mul(0.1))); // in front of the hull it wraps round
      const mv = cameraViewMatrix.mul(vec4(world, 1.0));
      vQ.assign(vec2(q.x.mul(flip), q.y));
      vPlay.assign(aPlay);
      vBlend.assign(aBlend.x);
      const s = atmoUniforms.sunDir;
      vSun.assign(vec3(dot(s, right).mul(flip), dot(s, up), dot(s, face)));
      vDist.assign(mv.z.negate());
      return cameraProjectionMatrix.mul(mv);
    })();

    mat.fragmentNode = Fn(() => {
      const seed = vPlay.z.abs().mul(3.7);
      const rough = vec2(vnoise2Node(vQ.mul(23.0).add(seed)), vnoise2Node(vQ.mul(23.0).sub(seed).add(31.7))).sub(0.5);
      const q = vQ.add(rough.mul(0.006));
      const at = (frame: TslVal): TslVal => {
        const inside = clamp(vec2(q.x.add(0.5), float(0.5).sub(q.y)), 2 / CELL, 1 - 2 / CELL);
        return vec2(mod(frame, float(GRID)), floor(frame.div(GRID))).add(inside).div(GRID);
      };
      const frame = floor(vPlay.x.add(0.5));
      const uvA = at(frame);
      const uvB = at(mod(frame.add(1.0), float(FRAMES)));
      const k = vBlend;
      const read = (part: TslVal): TslVal => mix(texture(pictures, uvA).depth(part), texture(pictures, uvB).depth(part), k);
      const one = read(int(0)).toVar();
      const two = read(int(1)).toVar();
      const heat = clamp(one.y.mul(vPlay.y), 0.0, 1.0);
      const cover = clamp(one.x.mul(smoothstep(0.0, 0.25, vPlay.y)), 0.0, 1.0);
      const alpha = max(cover, heat.mul(0.9));
      Discard(alpha.lessThan(0.004));

      const beam = smoothstep(-0.06, 0.12, atmoUniforms.sunDir.y); // at night `sunDir` is the moon
      const day = clamp(atmoUniforms.skyLight.x, 0.0, 1.0);
      const lit = clamp(vSun.x, 0.0, 1.0).mul(two.x).add(clamp(vSun.x.negate(), 0.0, 1.0).mul(two.y))
        .add(clamp(vSun.y, 0.0, 1.0).mul(one.z)).add(clamp(vSun.z, 0.0, 1.0).mul(two.z));
      const sun = pow(lit, 1.45).mul(1.25);
      const sky = mix(atmoUniforms.horizon, atmoUniforms.zenith, one.z.mul(0.45)).mul(float(0.1).add(pow(one.z, 1.3).mul(0.62)));
      const body = vec3(0.05, 0.048, 0.046).mul(atmoUniforms.sunTint.mul(sun.mul(1.25).mul(beam)).add(sky.mul(0.95)));
      // As in blastPictures.ts: in the dark, what only just glows would show as flat red.
      const burn = vec3(heat.mul(2.8), pow(heat, 1.7).mul(1.7), pow(heat, 3.8)).mul(mix(0.95, atmoUniforms.hdrGain.mul(2.6), heat)).mul(mix(smoothstep(0.02, 0.4, heat), float(1.0), day));
      const haze = float(1.0).sub(exp(vDist.mul(-0.000042))).mul(0.76);
      const col = mix(body.mul(float(1.0).sub(clamp(heat.mul(1.6), 0.0, 0.92))), atmoUniforms.horizon, haze).add(burn.mul(float(1.0).sub(haze.mul(0.6))));
      return vec4(col, clamp(alpha, 0.0, 0.985));
    })();

    this.mesh = new InstancedMesh(new PlaneGeometry(1, 1), mat, MOST);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11.4; // over the smoke column that stands behind the flames
    const identity = new Matrix4();
    for (let i = 0; i < MOST; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.count = 1;
  }

  static async load(half: boolean, wind: SmokeWind): Promise<WreckFires | null> {
    if (typeof DecompressionStream === 'undefined') return null;
    const raw = await inflate(new Uint8Array(await loadBinary(packedUrl, 'fire pictures')));
    const mipmaps: Array<{ data: Uint8Array; width: number; height: number }> = [];
    let at = 0;
    for (let l = 0; l < LEVELS; l++) {
      const s = (GRID * CELL) >> l;
      const bytes = (s / 4) ** 2 * 16 * 2;
      if (l > 0 || !half) mipmaps.push({ data: raw.slice(at, at + bytes), width: s, height: s });
      at += bytes;
    }
    if (at !== raw.length) throw new Error('The fire pictures have the wrong size.');
    freeBytes(raw);
    const size = mipmaps[0]!.width;
    const t = new CompressedArrayTexture(mipmaps, size, size, 2, RGBA_BPTC_Format, UnsignedByteType);
    t.colorSpace = NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.needsUpdate = true;
    t.onUpdate = () => {
      for (const m of mipmaps) freeBytes(m.data);
      t.onUpdate = null;
    };
    return new WreckFires(t, wind);
  }

  set(from: 'earlier' | 'now' | 'fallen', fires: WreckFire[]): void {
    this.from[from] = fires;
  }

  /** The fires drawn in this frame, the nearest last. */
  get drawn(): readonly WreckFire[] {
    return this.fires;
  }

  update(nowS: number, camera: PerspectiveCamera): void {
    const eye = camera.position;
    const far = (f: WreckFire): number => (f.x - eye.x) ** 2 + (f.z - eye.z) ** 2;
    this.fires = [...this.from.earlier, ...this.from.now, ...this.from.fallen].filter((f) => f.heat > 0.02 && far(f) < SEEN_M ** 2).sort((a, b) => far(b) - far(a)).slice(-MOST);
    let n = 0;
    for (const f of this.fires) {
      const span = table.span * f.size;
      this.toCam.set(eye.x - f.x, eye.y - f.y, eye.z - f.z);
      const flat = Math.hypot(this.toCam.x, this.toCam.z) || 1;
      const o = n * 4;
      const seed = Math.abs(Math.sin(f.key * 12.9898) * 43758.5453) % 1;
      this.place[o] = f.x;
      this.place[o + 1] = f.y - span * 0.02;
      this.place[o + 2] = f.z;
      this.place[o + 3] = span;
      // Big fires roll more slowly (Froude's rule: speed goes with the root of the size).
      const at = (((nowS / (table.dt * Math.sqrt(f.size))) % FRAMES) + seed * FRAMES) % FRAMES;
      this.play[o] = Math.floor(at);
      this.blend[o] = at - Math.floor(at);
      this.play[o + 1] = 0.35 + 0.65 * f.heat;
      this.play[o + 2] = (1 + Math.floor(seed * 97)) * (seed < 0.5 ? -1 : 1);
      this.play[o + 3] = Math.max(0, this.toCam.y / Math.max(this.toCam.length(), 1));
      // Flames go with the wind while they rise; the gas climbs about `rise` metres a second.
      const w = this.wind.at(f.x, -f.z, Math.max(0, f.y) + span * 0.4);
      const push = 1 / Math.max(table.rise * Math.sqrt(f.size), Math.hypot(w.x, w.y) / 1.2);
      this.lean[o] = w.x * push * span;
      this.lean[o + 1] = -w.y * push * span;
      this.lean[o + 2] = this.toCam.x / flat;
      this.lean[o + 3] = this.toCam.z / flat;
      n++;
    }
    if (n === 0) this.place.fill(0, 0, 4);
    this.mesh.count = Math.max(1, n);
    for (const a of this.attrs) a.needsUpdate = true;
  }
}
