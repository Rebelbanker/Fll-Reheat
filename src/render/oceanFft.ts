import {
  DataTexture, FloatType, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RenderTarget,
  RGBAFormat, RepeatWrapping, type Texture,
} from 'three';
import { NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu';
import {
  cos, float, Fn, If, int, ivec2, length, max, outputStruct, round, select, sin, smoothstep, sqrt, struct, texture,
  uniform, vec2, vec4, viewportCoordinate,
} from 'three/tsl';
import {
  FOAM_DECAY_S, FOAM_PERSIST_GAIN, LOOP_S, LOOP_W0, SeaSpectrum, buildCascade, calibrateFftFoam, cascadeLayouts, slopeTailTable,
  type CascadeData, type FftQuality,
} from './oceanFftMath';
import { FOAM_SOFT, type SeaState } from './oceanSpectrum';
import type { TslVal } from './tsl/noiseNodes';

const REDRAW_S = [1 / 30, 1 / 45, 1 / 60];
const PRIME_S = 8;
const PRIME_STEP_S = 0.5;

const dummyFloatTex = new DataTexture(new Float32Array([0, 0, 0, 0]), 1, 1, RGBAFormat, FloatType);
dummyFloatTex.needsUpdate = true;

const FftMrt = struct({ o0: 'vec4', o1: 'vec4' }, 'FftMrt');

const cmulNode = Fn(([a, b]: [TslVal, TslVal]) =>
  vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x))),
);

export class OceanFft {
  readonly layouts;
  cascades: CascadeData[] = [];
  tail: Float32Array = new Float32Array(64);
  foamThreshold = -1;
  foamTarget = 0;
  readonly n: number;
  private spectrum!: SeaSpectrum;
  private h0: DataTexture[] = [];
  private fftA: RenderTarget;
  private fftB: RenderTarget;
  private out: RenderTarget[][] = [];
  private cur: number[] = [];
  private lastDraw: number[] = [];
  private primed = false;
  private lastTime = NaN;

  private quad: QuadMesh;
  private spectrumMat: NodeMaterial;
  private stageMat: NodeMaterial;
  private assembleMat: NodeMaterial;

  private uH0 = texture(dummyFloatTex);
  private uTile = uniform(1.0);
  private uTime = uniform(0.0);

  private uIn0 = texture(dummyFloatTex);
  private uIn1 = texture(dummyFloatTex);
  private uNs = uniform(1);
  private uHoriz = uniform(1);

  private uF0 = texture(dummyFloatTex);
  private uF1 = texture(dummyFloatTex);
  private uPrev = texture(dummyFloatTex);
  private uChop = uniform(1.0);
  private uThr = uniform(0.0);
  private uDecay = uniform(0.0);

  static supported(renderer: unknown): boolean {
    return Boolean(renderer);
  }

  constructor(private renderer: WebGPURenderer, readonly quality: FftQuality, state: SeaState) {
    this.layouts = cascadeLayouts(quality);
    this.n = this.layouts[0]!.n;
    const n = this.n;
    const mkMrt = () => {
      const rt = new RenderTarget(n, n, {
        count: 2,
        type: FloatType,
        format: RGBAFormat,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
      rt.textures[0]!.name = 'output';
      rt.textures[1]!.name = 'o1';
      return rt;
    };
    this.fftA = mkMrt();
    this.fftB = mkMrt();

    for (let c = 0; c < this.layouts.length; c++) {
      const l = this.layouts[c]!;
      const mk = () => {
        const rt = new RenderTarget(l.n, l.n, {
          type: HalfFloatType,
          format: RGBAFormat,
          minFilter: LinearMipmapLinearFilter,
          magFilter: LinearFilter,
          depthBuffer: false,
          generateMipmaps: true,
        });
        rt.texture.wrapS = RepeatWrapping;
        rt.texture.wrapT = RepeatWrapping;
        return rt;
      };
      this.out.push([mk(), mk()]);
      this.cur.push(0);
      this.lastDraw.push(-1e9);
    }

    const uN = int(n);
    const halfN = int(n / 2);

    // Pass 1: Spectrum synthesis into MRT (o0 = (z0, z1), o1 = (z2, 0, 0))
    const specFn = Fn(() => {
      const p = ivec2(viewportCoordinate.xy);
      const specOut0 = vec4(0.0).toVar();
      const specOut1 = vec4(0.0).toVar();
      const onAxis = p.x.equal(halfN).or(p.y.equal(halfN));
      If(onAxis.not(), () => {
        const kx = select(p.x.lessThan(halfN), float(p.x), float(p.x.sub(uN))).mul(float(6.28318530718).div(this.uTile));
        const kz = select(p.y.lessThan(halfN), float(p.y), float(p.y.sub(uN))).mul(float(6.28318530718).div(this.uTile));
        const kl = length(vec2(kx, kz));
        If(kl.greaterThanEqual(1e-6), () => {
          const h0 = this.uH0.load(p);
          const w = max(1.0, round(sqrt(kl.mul(9.81)).div(LOOP_W0))).mul(LOOP_W0);
          const ph = w.mul(this.uTime);
          const e = vec2(cos(ph), sin(ph));
          const h = cmulNode(h0.xy, vec2(e.x, e.y.negate())).add(cmulNode(h0.zw, e));
          const z0 = float(1.0).sub(kx).mul(h);
          const m1 = kz.sub(kx.mul(kx).div(kl));
          const z1 = vec2(h.y.negate(), h.x).mul(m1);
          const z2 = cmulNode(vec2(kz.mul(kz).negate().div(kl), kx.mul(kz).negate().div(kl)), h);
          specOut0.assign(vec4(z0, z1));
          specOut1.assign(vec4(z2, 0.0, 0.0));
        });
      });
      return FftMrt(specOut0, specOut1);
    });
    this.spectrumMat = new NodeMaterial();
    this.spectrumMat.depthTest = false;
    this.spectrumMat.depthWrite = false;
    this.spectrumMat.fog = false;
    const specRes = (specFn() as unknown as ReturnType<typeof vec4>).toVar();
    const specFields = specRes as unknown as { get(k: string): TslVal };
    this.spectrumMat.fragmentNode = outputStruct(specFields.get('o0'), specFields.get('o1'));

    // Pass 2: Stockham FFT butterfly stage (ping-pong MRT)
    const stageFn = Fn(() => {
      const p = ivec2(viewportCoordinate.xy);
      const x = select(this.uHoriz.equal(1), p.x, p.y);
      const twoNs = this.uNs.mul(2);
      const g = x.div(twoNs);
      const r = x.sub(g.mul(twoNs));
      const k = r.sub(r.div(this.uNs).mul(this.uNs));
      const j = g.mul(this.uNs).add(k);
      const ia = select(this.uHoriz.equal(1), ivec2(j, p.y), ivec2(p.x, j));
      const ib = select(this.uHoriz.equal(1), ivec2(j.add(halfN), p.y), ivec2(p.x, j.add(halfN)));
      const ang = float(6.28318530718).mul(float(k)).div(float(twoNs));
      const w = vec2(cos(ang), sin(ang));
      const s = select(r.greaterThanEqual(this.uNs), float(-1.0), float(1.0));
      const a0 = this.uIn0.load(ia);
      const b0 = this.uIn0.load(ib);
      const a1 = this.uIn1.load(ia);
      const b1 = this.uIn1.load(ib);
      return FftMrt(
        vec4(a0.xy.add(cmulNode(b0.xy, w).mul(s)), a0.zw.add(cmulNode(b0.zw, w).mul(s))),
        vec4(a1.xy.add(cmulNode(b1.xy, w).mul(s)), a1.zw.add(cmulNode(b1.zw, w).mul(s))),
      );
    });
    this.stageMat = new NodeMaterial();
    this.stageMat.depthTest = false;
    this.stageMat.depthWrite = false;
    this.stageMat.fog = false;
    const stageRes = (stageFn() as unknown as ReturnType<typeof vec4>).toVar();
    const stageFields = stageRes as unknown as { get(k: string): TslVal };
    this.stageMat.fragmentNode = outputStruct(stageFields.get('o0'), stageFields.get('o1'));

    // Pass 3: Assemble height, slope, and persistent Jacobian foam
    this.assembleMat = new NodeMaterial();
    this.assembleMat.depthTest = false;
    this.assembleMat.depthWrite = false;
    this.assembleMat.fog = false;
    this.assembleMat.fragmentNode = Fn(() => {
      const p = ivec2(viewportCoordinate.xy);
      const a = this.uF0.load(p);
      const b = this.uF1.load(p);
      const jac = float(1.0).add(this.uChop.mul(a.w)).mul(float(1.0).add(this.uChop.mul(b.x)))
        .sub(this.uChop.mul(this.uChop).mul(b.y).mul(b.y));
      const fresh = float(1.0).sub(smoothstep(this.uThr.sub(FOAM_SOFT), this.uThr.add(FOAM_SOFT), jac));
      const prev = this.uPrev.load(p).w.mul(this.uDecay);
      return vec4(a.xyz, max(prev, fresh));
    })();

    this.quad = new QuadMesh(this.spectrumMat);
    this.setSeaState(state);
  }

  get cascadeCount(): number {
    return this.layouts.length;
  }

  get foamCascadeCount(): number {
    return this.layouts.filter((l) => l.foam).length;
  }

  textures(): Texture[] {
    return this.out.map((pair, c) => pair[this.cur[c]!]!.texture);
  }

  async readCascadeAsync(c: number): Promise<Float32Array> {
    const n = this.n;
    const rt = this.out[c]![this.cur[c]!]!;
    const data = await this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, n, n);
    return data instanceof Float32Array ? data : new Float32Array(data);
  }

  setSeaState(state: SeaState): void {
    this.spectrum = new SeaSpectrum(state);
    this.cascades = this.layouts.map((l) => buildCascade(this.spectrum, l));
    for (const t of this.h0) t.dispose();
    this.h0 = this.cascades.map((c) => {
      const t = new DataTexture(c.h0, c.layout.n, c.layout.n, RGBAFormat, FloatType);
      t.minFilter = NearestFilter;
      t.magFilter = NearestFilter;
      t.needsUpdate = true;
      return t;
    });
    this.tail = slopeTailTable(this.spectrum);
    const cal = calibrateFftFoam(this.cascades, 1, state.windMs);
    this.foamThreshold = cal.threshold;
    this.foamTarget = cal.target * FOAM_PERSIST_GAIN;
    this.primed = false;
  }

  private draw(rt: RenderTarget, material: NodeMaterial): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(rt);
    this.quad.render(this.renderer);
  }

  private drawCascade(c: number, timeS: number, foamKeep: number): void {
    const n = this.n;
    const layout = this.layouts[c]!;
    this.uH0.value = this.h0[c]!;
    this.uTile.value = layout.tileM;
    this.uTime.value = ((timeS % LOOP_S) + LOOP_S) % LOOP_S;
    this.draw(this.fftA, this.spectrumMat);

    let src = this.fftA;
    let dst = this.fftB;
    for (const horizontal of [1, 0]) {
      for (let ns = 1; ns < n; ns *= 2) {
        this.uIn0.value = src.textures[0]!;
        this.uIn1.value = src.textures[1]!;
        this.uNs.value = ns;
        this.uHoriz.value = horizontal;
        this.draw(dst, this.stageMat);
        [src, dst] = [dst, src];
      }
    }

    const next = 1 - this.cur[c]!;
    this.uF0.value = src.textures[0]!;
    this.uF1.value = src.textures[1]!;
    this.uPrev.value = this.out[c]![this.cur[c]!]!.texture;
    this.uThr.value = this.layouts[c]!.foam ? this.foamThreshold : -100;
    this.uDecay.value = foamKeep;
    this.draw(this.out[c]![next]!, this.assembleMat);
    this.cur[c] = next;
  }

  update(timeS: number): void {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    r.autoClear = false;
    const decayPerS = Math.pow(1 / 3, 1 / FOAM_DECAY_S);
    try {
      if (!this.primed) {
        for (let t = timeS - PRIME_S; t < timeS; t += PRIME_STEP_S) {
          for (let c = 0; c < this.cascadeCount; c++) this.drawCascade(c, t, Math.pow(decayPerS, PRIME_STEP_S));
        }
        for (let c = 0; c < this.cascadeCount; c++) {
          this.drawCascade(c, timeS, 1);
          this.lastDraw[c] = timeS;
        }
        this.primed = true;
        this.lastTime = timeS;
        return;
      }
      if (timeS === this.lastTime) return;
      this.lastTime = timeS;
      for (let c = 0; c < this.cascadeCount; c++) {
        const since = timeS - this.lastDraw[c]!;
        if (since >= REDRAW_S[c]! || since < 0) {
          this.drawCascade(c, timeS, since > 0 ? Math.pow(decayPerS, since) : 1);
          this.lastDraw[c] = timeS;
        }
      }
    } finally {
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAuto;
    }
  }

  dispose(): void {
    this.fftA.dispose();
    this.fftB.dispose();
    for (const pair of this.out) for (const rt of pair) rt.dispose();
    for (const t of this.h0) t.dispose();
    this.quad.geometry.dispose();
    this.spectrumMat.dispose();
    this.stageMat.dispose();
    this.assembleMat.dispose();
  }
}
