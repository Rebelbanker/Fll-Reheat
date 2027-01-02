import { DataTexture, HalfFloatType, LinearFilter, NoBlending, RGBAFormat, UnsignedByteType, Vector2, type Texture } from 'three';
import { NodeMaterial, RenderTarget } from 'three/webgpu';
import { clamp, dot, exp, exp2, float, Fn, log2, max, min, mix, pow, select, step, uniformTexture, uniform, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';

// Eye adaptation (Build G1, "smaller items").
//
// Until now the picture's brightness was set by one formula from the time of day, so a flight from a snow-field into a dark fjord (or out
// from under an overcast) kept the same exposure, and bright cloud tops or a sun-lit glacier blew out while the shadowed side of a
// valley sank. Real cameras and eyes adapt. Each frame this measures the average brightness of the world picture (its geometric
// mean, so a tiny hot sun does not count for much) on the graphics card, compares it with what a well-lit scene looks like, and nudges
// the exposure towards the difference, slowly (a couple of seconds), and only part of the way, so the weather's mood is kept.
//
// Nothing comes back to the CPU; the composite pass reads the current gain from a 1x1 texture.

const DUMMY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY.needsUpdate = true;

/** Blocks the picture is first shrunk to. */
const GRID_X = 32;
const GRID_Y = 18;
/** Taps per block side in the first pass. */
const TAPS = 6;
/** Seconds to settle when the scene gets brighter (the eye closes down fast) and when it gets darker (it opens up slowly). */
const TAU_BRIGHTER_S = 0.8;
const TAU_DARKER_S = 2.4;

export interface AutoExposureSettings {
  /** What a well-exposed scene's average brightness is, in the world picture's own units before exposure. */
  targetLum: number;
  /** 0 = ignore the measurement, 1 = fully correct the exposure. */
  strength: number;
  /** Lowest and highest gain applied on top of the time-of-day exposure. */
  minGain: number;
  maxGain: number;
}

export const DEFAULT_AUTO_EXPOSURE: AutoExposureSettings = { targetLum: 0.18, strength: 0.5, minGain: 0.6, maxGain: 1.8 };

export class AutoExposure {
  readonly settings: AutoExposureSettings = { ...DEFAULT_AUTO_EXPOSURE };
  private readonly grid: RenderTarget;
  private readonly gains: RenderTarget[];
  private flip = 0;
  private snap = true;
  private readonly tScene = uniformTexture(DUMMY);
  private readonly tGrid = uniformTexture(DUMMY);
  private readonly tPrev = uniformTexture(DUMMY);
  private readonly uBase = uniform(1);
  private readonly uDt = uniform(0.016);
  private readonly uSnap = uniform(1);
  private readonly uTarget = uniform(DEFAULT_AUTO_EXPOSURE.targetLum);
  private readonly uStrength = uniform(DEFAULT_AUTO_EXPOSURE.strength);
  private readonly uGainRange = uniform(new Vector2(DEFAULT_AUTO_EXPOSURE.minGain, DEFAULT_AUTO_EXPOSURE.maxGain));
  private readonly gridMat: NodeMaterial;
  private readonly adaptMat: NodeMaterial;
  /** Draws a full-screen pass with `material` into `target`. */
  private readonly draw: (material: NodeMaterial, target: RenderTarget) => void;

  constructor(draw: (material: NodeMaterial, target: RenderTarget) => void) {
    this.draw = draw;
    const opts = { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false };
    this.grid = new RenderTarget(GRID_X, GRID_Y, opts);
    this.grid.texture.minFilter = LinearFilter;
    this.grid.texture.magFilter = LinearFilter;
    this.gains = [0, 1].map(() => {
      const rt = new RenderTarget(1, 1, opts);
      rt.texture.minFilter = LinearFilter;
      rt.texture.magFilter = LinearFilter;
      return rt;
    });
    this.gridMat = this.makeGridMaterial();
    this.adaptMat = this.makeAdaptMaterial();
  }

  /** The 1x1 texture whose red channel is the gain to multiply the picture by (green: the measured average brightness). */
  get gainTexture(): Texture {
    return this.gains[this.flip]!.texture;
  }

  /** Jump to the right exposure at once on the next measurement (after a cut, or when this is switched on). */
  reset(): void {
    this.snap = true;
  }

  configure(s: Partial<AutoExposureSettings>): void {
    Object.assign(this.settings, s);
    this.uTarget.value = this.settings.targetLum;
    this.uStrength.value = this.settings.strength;
    this.uGainRange.value.set(this.settings.minGain, this.settings.maxGain);
  }

  /** Measure the world picture `scene` (HDR, before exposure) and move the gain towards what it needs. `baseExposure` is the time-of-day exposure. */
  meter(scene: Texture, baseExposure: number, dtS: number): void {
    this.tScene.value = scene;
    this.uBase.value = baseExposure;
    this.uDt.value = Math.min(Math.max(dtS, 0), 0.25);
    this.uSnap.value = this.snap ? 1 : 0;
    this.draw(this.gridMat, this.grid);
    this.tGrid.value = this.grid.texture;
    const read = this.gains[this.flip]!;
    const write = this.gains[1 - this.flip]!;
    this.tPrev.value = read.texture;
    this.draw(this.adaptMat, write);
    this.flip = 1 - this.flip;
    this.snap = false;
  }

  /** For the check tools: the current gain and the measured average brightness, read back from the graphics card. */
  async debugRead(readPixels: (rt: RenderTarget) => Promise<ArrayBufferView>): Promise<{ gain: number; avgLum: number }> {
    const d = (await readPixels(this.gains[this.flip]!)) as Uint16Array | Float32Array;
    const f = (v: number): number => (d instanceof Uint16Array ? halfToFloat(v) : v);
    return { gain: f(d[0] ?? 0), avgLum: f(d[1] ?? 0) };
  }

  /** Pass 1: the picture shrunk to 32x18 blocks; each block stores (sum(w * log2(lum)), sum(w)) excluding unshaded black mask pixels. */
  private makeGridMaterial(): NodeMaterial {
    const frag = Fn(() => {
      const acc = float(0.0).toVar();
      const wSum = float(0.0).toVar();
      for (let j = 0; j < TAPS; j++) {
        for (let i = 0; i < TAPS; i++) {
          const off = vec2(((i + 0.5) / TAPS - 0.5) / GRID_X, ((j + 0.5) / TAPS - 0.5) / GRID_Y);
          const c = texSampleLod(this.tScene, clamp(viewportUV.add(off), 0.001, 0.999), 0.0).rgb;
          const w = step(1e-5, c.r.add(c.g).add(c.b));
          const l = min(dot(c, vec3(0.2126, 0.7152, 0.0722)), 16.0);
          acc.addAssign(log2(l.add(0.001)).mul(w));
          wSum.addAssign(w);
        }
      }
      return vec4(acc, wSum, 0.0, 1.0);
    });
    return this.pass(frag());
  }

  /** Pass 2: one pixel. Weighted average of lit blocks gives the scene's brightness; the gain follows it with a delay. */
  private makeAdaptMaterial(): NodeMaterial {
    const frag = Fn(() => {
      const acc = float(0.0).toVar();
      const wAcc = float(0.0).toVar();
      const nx = 16;
      const ny = 9;
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const g = texSampleLod(this.tGrid, vec2((i + 0.5) / nx, (j + 0.5) / ny), 0.0);
          acc.addAssign(g.r);
          wAcc.addAssign(g.g);
        }
      }
      const avgLum = select(
        wAcc.greaterThan(1e-4),
        exp2(acc.div(max(wAcc, 1e-4))),
        this.uTarget.div(max(this.uBase, 1e-4)),
      ).toVar();
      // What the picture would look like at the time-of-day exposure, against what a well-lit scene looks like.
      const wanted = pow(this.uTarget.div(max(avgLum.mul(this.uBase), 1e-4)), this.uStrength);
      const target = clamp(wanted, this.uGainRange.x, this.uGainRange.y).toVar();
      const prev = texSampleLod(this.tPrev, vec2(0.5, 0.5), 0.0).r;
      const tau = mix(float(TAU_DARKER_S), float(TAU_BRIGHTER_S), target.lessThan(prev).select(float(1.0), float(0.0)));
      const k = exp(this.uDt.negate().div(tau));
      const gain = mix(target, prev, k).toVar();
      const gainOut = mix(gain, target, this.uSnap);
      return vec4(gainOut, avgLum, 0.0, 1.0);
    });
    return this.pass(frag());
  }

  private pass(fragment: TslVal): NodeMaterial {
    const mat = new NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.fog = false;
    mat.toneMapped = false;
    mat.blending = NoBlending;
    mat.fragmentNode = fragment;
    return mat;
  }

  dispose(): void {
    this.grid.dispose();
    for (const g of this.gains) g.dispose();
    this.gridMat.dispose();
    this.adaptMat.dispose();
  }
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}
