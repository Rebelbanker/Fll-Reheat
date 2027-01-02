import {
  DataTexture, FloatType, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RenderTarget,
  RGBAFormat, RepeatWrapping, Vector2, Vector4, type Texture,
} from 'three';
import { NodeMaterial, QuadMesh, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import {
  cos, exp, float, floor, Fn, If, int, ivec2, length, localId, max, mix, outputStruct, round, select, sin, smoothstep, sqrt, storage, struct, uniformTexture,
  uniform, vec2, vec4, viewportCoordinate, workgroupArray, workgroupBarrier, workgroupId,
} from 'three/tsl';
import {
  FOAM_DECAY_S, foamPersistGain, LOOP_S, LOOP_W0, SeaSpectrum, buildCascade, calibrateFftFoam, cascadeLayouts, slopeTailTable,
  type CascadeData, type FftQuality,
} from './oceanFftMath';
import { FOAM_SOFT, type SeaState } from './oceanSpectrum';
import type { TslVal } from './tsl/noiseNodes';

const REDRAW_S = [1 / 24, 1 / 36, 1 / 50];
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
  private job: Generator<void> | null = null;

  private quad: QuadMesh;
  private spectrumMat: NodeMaterial;
  private stageMat: NodeMaterial;
  private stage4Mat: NodeMaterial;
  private assembleMat: NodeMaterial;

  private useCompute = false;
  private uCascadeBase = uniform(0);
  private h0Attr: StorageBufferAttribute | null = null;
  private mid0Attr: StorageBufferAttribute | null = null;
  private mid1Attr: StorageBufferAttribute | null = null;
  private out0Attr: StorageBufferAttribute | null = null;
  private out1Attr: StorageBufferAttribute | null = null;
  private horizCompute: Parameters<WebGPURenderer['compute']>[0] | null = null;
  private vertCompute: Parameters<WebGPURenderer['compute']>[0] | null = null;
  private assembleComputeMat: NodeMaterial | null = null;

  private uH0 = uniformTexture(dummyFloatTex);
  private uTile = uniform(1.0);
  private uTime = uniform(0.0);
  /** How the squeeze is averaged along the crests before it makes foam: CascadeData.gather. */
  private uGather = uniform(new Vector4(0, 0, 1, 0));

  private uIn0 = uniformTexture(dummyFloatTex);
  private uIn1 = uniformTexture(dummyFloatTex);
  /** Whole numbers: since three.js r188 a whole number divided by a float keeps its fraction, which made the sea flat. */
  private uNs = uniform(1, 'int');
  private uHoriz = uniform(1);

  private uF0 = uniformTexture(dummyFloatTex);
  private uF1 = uniformTexture(dummyFloatTex);
  private uPrev = uniformTexture(dummyFloatTex);
  private uChop = uniform(1.0);
  private uThr = uniform(0.0);
  private uDecay = uniform(0.0);

  /** How far the water has carried the foam since this cascade was last drawn, in grid cells (three.js x, z). */
  private uDriftCells = uniform(new Vector2());
  private driftX = 0;
  private driftZ = 0;

  /** The foam of the last picture, taken from upstream: foam left behind by a crest drifts with the water, and frays a little as it goes. */
  private lastFoam(p: TslVal): TslVal {
    const from = vec2(p).sub(this.uDriftCells);
    const cell = floor(from);
    const f = from.sub(cell);
    const last = int(this.n - 1);
    const at = (i: number, j: number): TslVal => this.uPrev.load(ivec2(int(cell.x).add(i).bitAnd(last), int(cell.y).add(j).bitAnd(last))).w;
    return mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y);
  }

  /** The speed of the water at the surface, metres per second (three.js x, z). */
  setDrift(x: number, z: number): void {
    this.driftX = x;
    this.driftZ = z;
  }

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
          const across = kx.mul(this.uGather.x).add(kz.mul(this.uGather.y));
          const down = kx.mul(this.uGather.y).sub(kz.mul(this.uGather.x)).mul(this.uGather.w);
          const part = exp(across.mul(across).add(down.mul(down)).negate()).mul(this.uGather.z).div(kl);
          const m1 = kz.sub(kx.mul(kx).mul(part));
          const z1 = vec2(h.y.negate(), h.x).mul(m1);
          const z2 = cmulNode(vec2(kz.mul(kz).negate().mul(part), kx.mul(kz).negate().mul(part)), h);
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

    // Pass 2b: Radix-4 Stockham inverse FFT butterfly stage (cuts N=256 from 16 passes to 8 with identical output)
    const quartN = int(n / 4);
    const stage4Fn = Fn(() => {
      const p = ivec2(viewportCoordinate.xy);
      const x = select(this.uHoriz.equal(1), p.x, p.y);
      const fourNs = this.uNs.mul(4);
      const g = x.div(fourNs);
      const r = x.sub(g.mul(fourNs));
      const q = r.div(this.uNs);
      const k = r.sub(q.mul(this.uNs));
      const j = g.mul(this.uNs).add(k);
      const coord = (off: TslVal) => select(this.uHoriz.equal(1), ivec2(j.add(off), p.y), ivec2(p.x, j.add(off)));
      const i0 = coord(int(0));
      const i1 = coord(quartN);
      const i2 = coord(quartN.mul(2));
      const i3 = coord(quartN.mul(3));
      const ang = float(6.28318530718).mul(float(k)).div(float(fourNs));
      const w1 = vec2(cos(ang), sin(ang));
      const w2 = cmulNode(w1, w1);
      const w3 = cmulNode(w2, w1);

      const bfly4 = (v0: TslVal, v1: TslVal, v2: TslVal, v3: TslVal): TslVal => {
        const x1 = cmulNode(v1, w1);
        const x2 = cmulNode(v2, w2);
        const x3 = cmulNode(v3, w3);
        const t0 = v0.add(x2);
        const t1 = v0.sub(x2);
        const t2 = x1.add(x3);
        const d13 = x1.sub(x3);
        const t3 = vec2(d13.y.negate(), d13.x);
        return select(q.equal(0), t0.add(t2), select(q.equal(1), t1.add(t3), select(q.equal(2), t0.sub(t2), t1.sub(t3))));
      };

      const a0 = this.uIn0.load(i0);
      const a1 = this.uIn0.load(i1);
      const a2 = this.uIn0.load(i2);
      const a3 = this.uIn0.load(i3);
      const b0 = this.uIn1.load(i0);
      const b1 = this.uIn1.load(i1);
      const b2 = this.uIn1.load(i2);
      const b3 = this.uIn1.load(i3);

      return FftMrt(
        vec4(bfly4(a0.xy, a1.xy, a2.xy, a3.xy), bfly4(a0.zw, a1.zw, a2.zw, a3.zw)),
        vec4(bfly4(b0.xy, b1.xy, b2.xy, b3.xy), vec2(0.0, 0.0)),
      );
    });
    this.stage4Mat = new NodeMaterial();
    this.stage4Mat.depthTest = false;
    this.stage4Mat.depthWrite = false;
    this.stage4Mat.fog = false;
    const stage4Res = (stage4Fn() as unknown as ReturnType<typeof vec4>).toVar();
    const stage4Fields = stage4Res as unknown as { get(k: string): TslVal };
    this.stage4Mat.fragmentNode = outputStruct(stage4Fields.get('o0'), stage4Fields.get('o1'));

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
      const prev = this.lastFoam(p).mul(this.uDecay);
      return vec4(a.xyz, max(prev, fresh));
    })();

    this.quad = new QuadMesh(this.spectrumMat);
    const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;
    const isPow2 = n > 0 && (n & (n - 1)) === 0;
    if (isWebGPU && isPow2 && n <= 256) {
      this.initWebGpuCompute(n);
    }
    this.setSeaState(state);
  }

  private initWebGpuCompute(n: number): void {
    try {
      const stages = Math.round(Math.log2(n));
      const halfN = int(n / 2);
      const uN = int(n);
      const totalCells = n * n;
      const cascadeCount = this.layouts.length;

      this.h0Attr = new StorageBufferAttribute(new Float32Array(cascadeCount * totalCells * 4), 4);
      this.mid0Attr = new StorageBufferAttribute(new Float32Array(totalCells * 4), 4);
      this.mid1Attr = new StorageBufferAttribute(new Float32Array(totalCells * 4), 4);
      this.out0Attr = new StorageBufferAttribute(new Float32Array(totalCells * 4), 4);
      this.out1Attr = new StorageBufferAttribute(new Float32Array(totalCells * 4), 4);

      const h0Read = storage(this.h0Attr, 'vec4', cascadeCount * totalCells).toReadOnly();
      const mid0RW = storage(this.mid0Attr, 'vec4', totalCells);
      const mid1RW = storage(this.mid1Attr, 'vec4', totalCells);
      const mid0Read = storage(this.mid0Attr, 'vec4', totalCells).toReadOnly();
      const mid1Read = storage(this.mid1Attr, 'vec4', totalCells).toReadOnly();
      const out0RW = storage(this.out0Attr, 'vec4', totalCells);
      const out1RW = storage(this.out1Attr, 'vec4', totalCells);
      const out0Read = storage(this.out0Attr, 'vec4', totalCells).toReadOnly();
      const out1Read = storage(this.out1Attr, 'vec4', totalCells).toReadOnly();

      const runSharedFftStages = (
        idx: TslVal,
        smA0: ReturnType<typeof workgroupArray>,
        smA1: ReturnType<typeof workgroupArray>,
        smB0: ReturnType<typeof workgroupArray>,
        smB1: ReturnType<typeof workgroupArray>,
      ): [ReturnType<typeof workgroupArray>, ReturnType<typeof workgroupArray>] => {
        for (let s = 0; s < stages; s++) {
          const ns = 1 << s;
          const twoNs = ns * 2;
          const src0 = s % 2 === 0 ? smA0 : smB0;
          const src1 = s % 2 === 0 ? smA1 : smB1;
          const dst0 = s % 2 === 0 ? smB0 : smA0;
          const dst1 = s % 2 === 0 ? smB1 : smA1;
          const g = idx.div(twoNs);
          const r = idx.sub(g.mul(twoNs));
          const k = r.sub(r.div(ns).mul(ns));
          const j = g.mul(ns).add(k);
          const ang = float(6.28318530718).mul(float(k)).div(float(twoNs));
          const w = vec2(cos(ang), sin(ang));
          const bflySign = select(r.greaterThanEqual(ns), float(-1.0), float(1.0));
          const a0 = src0.element(j);
          const b0 = src0.element(j.add(halfN));
          const a1 = src1.element(j);
          const b1 = src1.element(j.add(halfN));
          dst0.element(idx).assign(vec4(a0.xy.add(cmulNode(b0.xy, w).mul(bflySign)), a0.zw.add(cmulNode(b0.zw, w).mul(bflySign))));
          dst1.element(idx).assign(a1.add(cmulNode(b1, w).mul(bflySign)));
          workgroupBarrier();
        }
        return stages % 2 === 0 ? [smA0, smA1] : [smB0, smB1];
      };

      // Compute pass 1: spectrum synthesis + all horizontal Stockham radix-2 FFT stages in workgroup shared memory.
      this.horizCompute = Fn(() => {
        const smA0 = workgroupArray('vec4', n);
        const smA1 = workgroupArray('vec2', n);
        const smB0 = workgroupArray('vec4', n);
        const smB1 = workgroupArray('vec2', n);
        const x = int(localId.x);
        const y = int(workgroupId.x);
        const cell = y.mul(uN).add(x);

        const spec0 = vec4(0.0).toVar();
        const spec1 = vec2(0.0).toVar();
        const onAxis = x.equal(halfN).or(y.equal(halfN));
        If(onAxis.not(), () => {
          const kx = select(x.lessThan(halfN), float(x), float(x.sub(uN))).mul(float(6.28318530718).div(this.uTile));
          const kz = select(y.lessThan(halfN), float(y), float(y.sub(uN))).mul(float(6.28318530718).div(this.uTile));
          const kl = length(vec2(kx, kz));
          If(kl.greaterThanEqual(1e-6), () => {
            const h0 = h0Read.element(this.uCascadeBase.add(cell));
            const w = max(1.0, round(sqrt(kl.mul(9.81)).div(LOOP_W0))).mul(LOOP_W0);
            const ph = w.mul(this.uTime);
            const e = vec2(cos(ph), sin(ph));
            const h = cmulNode(h0.xy, vec2(e.x, e.y.negate())).add(cmulNode(h0.zw, e));
            const z0 = float(1.0).sub(kx).mul(h);
            const across = kx.mul(this.uGather.x).add(kz.mul(this.uGather.y));
            const down = kx.mul(this.uGather.y).sub(kz.mul(this.uGather.x)).mul(this.uGather.w);
            const part = exp(across.mul(across).add(down.mul(down)).negate()).mul(this.uGather.z).div(kl);
            const m1 = kz.sub(kx.mul(kx).mul(part));
            const z1 = vec2(h.y.negate(), h.x).mul(m1);
            const z2 = cmulNode(vec2(kz.mul(kz).negate().mul(part), kx.mul(kz).negate().mul(part)), h);
            spec0.assign(vec4(z0, z1));
            spec1.assign(z2);
          });
        });

        smA0.element(x).assign(spec0);
        smA1.element(x).assign(spec1);
        workgroupBarrier();

        const [fin0, fin1] = runSharedFftStages(x, smA0, smA1, smB0, smB1);
        mid0RW.element(cell).assign(fin0.element(x));
        mid1RW.element(cell).assign(vec4(fin1.element(x), 0.0, 0.0));
      })().compute(totalCells, [n]);

      // Compute pass 2: all vertical Stockham radix-2 FFT stages in workgroup shared memory.
      this.vertCompute = Fn(() => {
        const smA0 = workgroupArray('vec4', n);
        const smA1 = workgroupArray('vec2', n);
        const smB0 = workgroupArray('vec4', n);
        const smB1 = workgroupArray('vec2', n);
        const y = int(localId.x);
        const x = int(workgroupId.x);
        const cell = y.mul(uN).add(x);

        smA0.element(y).assign(mid0Read.element(cell));
        smA1.element(y).assign(mid1Read.element(cell).xy);
        workgroupBarrier();

        const [fin0, fin1] = runSharedFftStages(y, smA0, smA1, smB0, smB1);
        out0RW.element(cell).assign(fin0.element(y));
        out1RW.element(cell).assign(vec4(fin1.element(y), 0.0, 0.0));
      })().compute(totalCells, [n]);

      this.assembleComputeMat = new NodeMaterial();
      this.assembleComputeMat.depthTest = false;
      this.assembleComputeMat.depthWrite = false;
      this.assembleComputeMat.fog = false;
      this.assembleComputeMat.fragmentNode = Fn(() => {
        const p = ivec2(viewportCoordinate.xy);
        const cell = p.y.mul(uN).add(p.x);
        const a = out0Read.element(cell);
        const b = out1Read.element(cell);
        const jac = float(1.0).add(this.uChop.mul(a.w)).mul(float(1.0).add(this.uChop.mul(b.x)))
          .sub(this.uChop.mul(this.uChop).mul(b.y).mul(b.y));
        const fresh = float(1.0).sub(smoothstep(this.uThr.sub(FOAM_SOFT), this.uThr.add(FOAM_SOFT), jac));
        const prev = this.lastFoam(p).mul(this.uDecay);
        return vec4(a.xyz, max(prev, fresh));
      })();

      this.useCompute = true;
    } catch {
      this.useCompute = false;
    }
  }

  get isComputePath(): boolean {
    return this.useCompute;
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
    this.h0 = this.cascades.map((c, idx) => {
      if (this.h0Attr) {
        (this.h0Attr.array as Float32Array).set(c.h0, idx * this.n * this.n * 4);
      }
      const t = new DataTexture(c.h0, c.layout.n, c.layout.n, RGBAFormat, FloatType);
      t.minFilter = NearestFilter;
      t.magFilter = NearestFilter;
      t.needsUpdate = true;
      return t;
    });
    if (this.h0Attr) {
      this.h0Attr.clearUpdateRanges();
      this.h0Attr.needsUpdate = true;
    }
    this.tail = slopeTailTable(this.spectrum);
    const cal = calibrateFftFoam(this.cascades, 1, state.windMs);
    this.foamThreshold = cal.threshold;
    this.foamTarget = cal.target * foamPersistGain(state.windMs);
    this.primed = false;
    this.job = null;
  }

  /** Is a follow() still being worked in? */
  get busy(): boolean {
    return this.job !== null;
  }

  /**
   * Change to a nearby sea without a jump. Every wave keeps its random phase (the draw is the same for every sea state), so the same waves
   * only grow, shrink or lean a little; the foam already on the water stays. The work (about 20 ms) is spread one piece per update().
   * `done` is called when the new sea is in use.
   */
  follow(state: SeaState, done: () => void): void {
    this.job = this.rework(state, done);
  }

  private *rework(state: SeaState, done: () => void): Generator<void> {
    const spectrum = new SeaSpectrum(state);
    yield;
    const next: CascadeData[] = [];
    for (const l of this.layouts) {
      next.push(buildCascade(spectrum, l));
      yield;
    }
    const cal = calibrateFftFoam(next, 1, state.windMs, 3000);
    yield;
    const tail = slopeTailTable(spectrum);
    yield;
    this.spectrum = spectrum;
    this.cascades = next;
    this.tail = tail;
    this.foamThreshold = cal.threshold;
    this.foamTarget = cal.target * foamPersistGain(state.windMs);
    for (let idx = 0; idx < next.length; idx++) {
      const c = next[idx]!;
      const size = this.n * this.n * 4;
      if (this.useCompute && this.h0Attr) {
        (this.h0Attr.array as Float32Array).set(c.h0, idx * size);
        // Ranges pile up until a cascade is drawn (three.js clears them after the upload), so none is lost.
        this.h0Attr.addUpdateRange(idx * size, size);
        this.h0Attr.needsUpdate = true;
      } else {
        const t = this.h0[idx]!;
        (t.image.data as Float32Array).set(c.h0);
        t.needsUpdate = true;
      }
      if (idx < next.length - 1) yield;
    }
    done();
  }

  private draw(rt: RenderTarget, material: NodeMaterial): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(rt);
    this.quad.render(this.renderer);
  }

  private drawCascade(c: number, timeS: number, foamKeep: number, sinceS: number): void {
    const n = this.n;
    const layout = this.layouts[c]!;
    const cells = (sinceS * n) / layout.tileM;
    const gather = this.cascades[c]!.gather;
    this.uGather.value.set(gather.x, gather.z, gather.gain, gather.along);
    this.uDriftCells.value.set(this.driftX * cells, this.driftZ * cells);
    const wrappedTime = ((timeS % LOOP_S) + LOOP_S) % LOOP_S;
    if (this.useCompute && this.horizCompute && this.vertCompute && this.assembleComputeMat) {
      this.uCascadeBase.value = c * n * n;
      this.uTile.value = layout.tileM;
      this.uTime.value = wrappedTime;
      this.renderer.compute(this.horizCompute);
      this.renderer.compute(this.vertCompute);

      const next = 1 - this.cur[c]!;
      this.uPrev.value = this.out[c]![this.cur[c]!]!.texture;
      this.uThr.value = layout.foam ? this.foamThreshold : -100;
      this.uDecay.value = foamKeep;
      this.draw(this.out[c]![next]!, this.assembleComputeMat);
      this.cur[c] = next;
      return;
    }

    this.uH0.value = this.h0[c]!;
    this.uTile.value = layout.tileM;
    this.uTime.value = wrappedTime;
    this.draw(this.fftA, this.spectrumMat);

    let src = this.fftA;
    let dst = this.fftB;
    for (const horizontal of [1, 0]) {
      let ns = 1;
      while (ns * 4 <= n) {
        this.uIn0.value = src.textures[0]!;
        this.uIn1.value = src.textures[1]!;
        this.uNs.value = ns;
        this.uHoriz.value = horizontal;
        this.draw(dst, this.stage4Mat);
        [src, dst] = [dst, src];
        ns *= 4;
      }
      if (ns < n) {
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
    if (this.job?.next().done) this.job = null;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    r.autoClear = false;
    const decayPerS = Math.pow(1 / 3, 1 / FOAM_DECAY_S);
    try {
      if (!this.primed) {
        for (let t = timeS - PRIME_S; t < timeS; t += PRIME_STEP_S) {
          for (let c = 0; c < this.cascadeCount; c++) this.drawCascade(c, t, Math.pow(decayPerS, PRIME_STEP_S), PRIME_STEP_S);
        }
        for (let c = 0; c < this.cascadeCount; c++) {
          this.drawCascade(c, timeS, 1, 0);
          this.lastDraw[c] = timeS;
        }
        this.primed = true;
        this.lastTime = timeS;
        return;
      }
      if (timeS === this.lastTime) return;
      this.lastTime = timeS;
      // Stagger updates strictly to at most 1 cascade per frame (most overdue first) so low FPS never compounds into a 3-cascade spike
      let bestC = -1;
      let bestRatio = 0;
      let bestSince = 0;
      for (let c = 0; c < this.cascadeCount; c++) {
        const since = timeS - this.lastDraw[c]!;
        const period = REDRAW_S[c]!;
        if (since >= period || since < 0) {
          const ratio = since < 0 ? 10 : since / period;
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestC = c;
            bestSince = since;
          }
        }
      }
      if (bestC >= 0) {
        this.drawCascade(bestC, timeS, bestSince > 0 ? Math.pow(decayPerS, bestSince) : 1, Math.max(0, bestSince));
        this.lastDraw[bestC] = timeS;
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
    this.stage4Mat.dispose();
    this.assembleMat.dispose();
    this.assembleComputeMat?.dispose();
  }
}
