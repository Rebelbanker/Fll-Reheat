import {
  BufferAttribute, BufferGeometry, Color, DataTexture, LessEqualDepth, LinearFilter, LinearMipmapLinearFilter, Mesh, RedFormat, RepeatWrapping, UnsignedByteType,
  Vector2, Vector3, Vector4, type IUniform, type Texture,
} from 'three';
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  abs, Break, cameraPosition, clamp, cos, dFdx, dFdy, dot, exp, float, Fn, fract, If, int, length, log2, Loop, max, min, mix,
  floor, modelViewProjection, normalize, positionLocal, pow, reflect, sin, smoothstep, sqrt, texture, uniform, uniformArray, vec2, vec3, vec4,
} from 'three/tsl';
import { spindrift } from '../sim/airEffects';
import { HORIZON, SUN_DIRECTION, SUN_TINT, ZENITH } from './sky';
import { HDR_GAIN } from './postfx';
import {
  FOAM_GATE_HI, FOAM_GATE_LO, FOAM_SOFT, FOAM_TEX_BASE, FOAM_TEX_GAIN, FOAM_TRAIL_S, FOAM_TRAIL_WEIGHT, MAX_WAVES,
  buildWaveTable, travelDirection, type SeaState, type WaveTable, seaStateFromBeaufort,
} from './oceanSpectrum';
import { OceanFft } from './oceanFft';
import { FOAM_FFT_BOOST } from './oceanFftMath';
import { PLANET_RADIUS_M, atmoUniforms, evalSkyRadianceNode } from './tsl/atmosphereNodes';
import { gnoise2Node, texSampleGrad, type TslVal } from './tsl/noiseNodes';
import { seaReflectionNode } from './seaReflection';
import { wxTslUniforms, wxSunVisNode } from './tsl/weatherNodes';

export type OceanQuality = 'low' | 'medium' | 'high';
const WAVES_BY_QUALITY: Record<OceanQuality, number> = { low: 24, medium: 40, high: 56 };

const TAU = Math.PI * 2;
const FOAM_COARSE_M = 55;
const FOAM_FINE_M = 7;
const FOAM_STREAK = 2.4;
const SURF_SPACING_M = 34;
const SURF_SPEED = 1.1;
const FOAM_WARP_M = 30;
const SWASH_RATE = 0.5;

const dummyFftTex = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
dummyFftTex.needsUpdate = true;

function foamTexture(): DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size);
  const hash = (x: number, y: number, seed: number): number => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const noise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (i: number, j: number) => hash(((i % period) + period) % period, ((j % period) + period) % period, seed);
    const a = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
    const b = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
    return a * (1 - sy) + b * sy;
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      for (let o = 0; o < 5; o++) {
        sum += amp * noise(u, v, 4 << o, 17 + o);
        norm += amp;
        amp *= 0.55;
      }
      const f = sum / norm;
      const g = Math.min(Math.max((f - 0.3) / 0.4, 0), 1);
      data[j * size + i] = Math.round(g * g * (3 - 2 * g) * 255);
    }
  }
  const tex = new DataTexture(data, size, size, RedFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface OceanInfo {
  mode: 'fft' | 'sines';
  cascades: number;
  grid: number;
  waves: number;
  hs: number;
  foamThreshold: number;
  windMs: number;
}

export interface OceanTslContext {
  uParam: ReturnType<typeof uniform<Vector4>>;
  uParam2: ReturnType<typeof uniform<Vector4>>;
  uFoamUv: ReturnType<typeof uniform<Vector4>>;
  uWind: ReturnType<typeof uniform<Vector2>>;
  uSpray: ReturnType<typeof uniform<number>>;
  uSunPower: ReturnType<typeof uniform<number>>;
  uDeep: ReturnType<typeof uniform<Color>>;
  uSss: ReturnType<typeof uniform<Color>>;
  uLake: ReturnType<typeof uniform<Vector4>>;
  foamTex: ReturnType<typeof texture>;
  oceanSky: (dir: TslVal) => TslVal;
  oceanColor: (rel: TslVal, dRx: TslVal, dRy: TslVal, toCam: TslVal, shoreD: TslVal, shallow: TslVal) => TslVal;
}

export class Ocean {
  readonly uniforms: Record<string, IUniform>;
  readonly waveCount: number;
  readonly fft: OceanFft | null;
  readonly tsl: OceanTslContext;
  table: WaveTable;
  private state: SeaState;
  private waveA: Vector4[];
  private waveB: Vector4[];
  private waveC: Vector4[];
  private param = new Vector4();
  private param2 = new Vector4();
  private foamUv = new Vector4();
  private invL = new Vector3();
  private camUv = [new Vector2(), new Vector2(), new Vector2()];
  private tailVec = Array.from({ length: 16 }, () => new Vector4());
  private drift = [0, 0];
  private wind = [1, 0];

  private readonly uFftTex = [texture(dummyFftTex), texture(dummyFftTex), texture(dummyFftTex)];

  constructor(
    state: SeaState = seaStateFromBeaufort(6),
    quality: OceanQuality = 'medium',
    renderer?: WebGPURenderer,
    useFft = true,
    extraUniforms: Record<string, IUniform> = {},
  ) {
    this.state = state;
    this.waveCount = Math.min(MAX_WAVES, WAVES_BY_QUALITY[quality]);
    this.fft = renderer && useFft && OceanFft.supported(renderer) ? new OceanFft(renderer, quality, state) : null;
    this.waveA = Array.from({ length: this.waveCount }, () => new Vector4());
    this.waveB = Array.from({ length: this.waveCount }, () => new Vector4());
    this.waveC = Array.from({ length: this.waveCount }, () => new Vector4());
    this.table = buildWaveTable(state, this.waveCount);

    const foamTex = foamTexture();
    this.uniforms = {
      uOcParam: { value: this.param },
      uOcParam2: { value: this.param2 },
      uOcFoamUv: { value: this.foamUv },
      uOcWind: { value: new Vector2(1, 0) },
      uOcSunDir: { value: SUN_DIRECTION },
      uOcSunTint: { value: SUN_TINT },
      uOcSunPower: { value: 3.0 },
      uOcHorizon: { value: HORIZON },
      uOcZenith: { value: ZENITH },
      uOcDeep: { value: new Color().setRGB(0.004, 0.019, 0.040) },
      uOcSss: { value: new Color().setRGB(0.016, 0.105, 0.102) },
      uOcHdrGain: HDR_GAIN,
      uOcFoamTex: { value: foamTex },
      uOcLake: { value: new Vector4(state.windMs, 0, 0, 0) },
      uOcSpray: { value: spindrift(state.windMs) },
      ...extraUniforms,
    };

    if (this.fft) {
      const f = this.fft;
      this.uniforms.uOcInvL = { value: this.invL };
      this.uniforms.uOcCam = { value: this.camUv };
      this.uniforms.uOcTail = { value: this.tailVec };
      f.layouts.forEach((l, i) => {
        this.invL.setComponent(i, 1 / l.tileM);
        this.uniforms[`uOcFft${i}`] = { value: null as Texture | null };
      });
    } else {
      this.uniforms.uOcWaveA = { value: this.waveA };
      this.uniforms.uOcWaveB = { value: this.waveB };
      this.uniforms.uOcWaveC = { value: this.waveC };
    }

    // Build shared TSL nodes backed by the exact same mutable Vector/Color instances
    const uParam = uniform(this.param);
    const uParam2 = uniform(this.param2);
    const uFoamUv = uniform(this.foamUv);
    const uWind = uniform(this.uniforms.uOcWind!.value as Vector2);
    const uSpray = uniform(this.uniforms.uOcSpray!.value as number);
    const uSunPower = uniform(this.uniforms.uOcSunPower!.value as number);
    const uDeep = uniform(this.uniforms.uOcDeep!.value as Color);
    const uSss = uniform(this.uniforms.uOcSss!.value as Color);
    const uLake = uniform(this.uniforms.uOcLake!.value as Vector4);
    const foamTexNode = texture(foamTex);

    const ocFoamUvNode = Fn(([p, scale]: [TslVal, TslVal]) =>
      vec2(dot(p, uWind).div(scale.mul(FOAM_STREAK)), dot(p, vec2(uWind.y.negate(), uWind.x)).div(scale)),
    );

    const ocNoiseNode = Fn(([rel, dRx, dRy]: [TslVal, TslVal, TslVal]) => {
      const uv1 = ocFoamUvNode(rel, float(FOAM_COARSE_M)).add(uFoamUv.xy);
      const uv2 = ocFoamUvNode(rel, float(FOAM_FINE_M)).add(uFoamUv.zw);
      const t1 = texSampleGrad(foamTexNode, uv1, ocFoamUvNode(dRx, float(FOAM_COARSE_M)), ocFoamUvNode(dRy, float(FOAM_COARSE_M))).r;
      const t2 = texSampleGrad(foamTexNode, uv2, ocFoamUvNode(dRx, float(FOAM_FINE_M)), ocFoamUvNode(dRy, float(FOAM_FINE_M))).r;
      return vec2(t1, t2);
    });

    const ocSwashWidthNode = Fn(([fp, t1]: [TslVal, TslVal]) => {
      const pulse = float(0.88).add(sin(uParam2.z.add(t1.mul(9.0))).mul(0.12));
      return max(float(4.0).add(uParam2.y.mul(5.0)), max(fp, 0.3).mul(2.6)).mul(float(0.55).add(t1.mul(0.9))).mul(pulse);
    });

    const oceanSky = (dir: TslVal): TslVal => evalSkyRadianceNode(dir, cameraPosition.y, float(0.0));

    const cascades = this.fft?.cascadeCount ?? 0;
    const foamCascades = this.fft?.foamCascadeCount ?? 0;
    const gridN = this.fft?.n ?? 128;

    const uInvL = uniform(this.invL);
    const uCamArr = uniformArray(this.camUv, 'vec2');
    const uTailArr = uniformArray(this.tailVec, 'vec4');
    const uWaveAArr = uniformArray(this.waveA, 'vec4');
    const uWaveBArr = uniformArray(this.waveB, 'vec4');
    const uWaveCArr = uniformArray(this.waveC, 'vec4');

    const ocTailNode = Fn(([kc]: [TslVal]) => {
      const u = clamp(log2(kc).add(8.0).mul(4.0), 0.0, 62.999);
      const idx = int(u);
      const f = u.sub(float(idx));
      const c0 = uTailArr.element(idx.shiftRight(2));
      const i1 = idx.add(1);
      const c1 = uTailArr.element(i1.shiftRight(2));
      const m0 = idx.bitAnd(3);
      const m1 = i1.bitAnd(3);
      const v0 = max(float(0.0), m0.equal(0).select(c0.x, m0.equal(1).select(c0.y, m0.equal(2).select(c0.z, c0.w))));
      const v1 = max(float(0.0), m1.equal(0).select(c1.x, m1.equal(1).select(c1.y, m1.equal(2).select(c1.z, c1.w))));
      return mix(v0, v1, f);
    });

    // Rain on the sea (Build G2): rings spreading from drops, in two staggered grids, as extra surface slope. Only seen from low down (the rings are
    // 0.4 to 0.6 m across), only where it is wet at the camera, and faded out as one pixel covers more than about a quarter of a metre.
    const ocRainRipples = Fn(([rel, fp]: [TslVal, TslVal]) => {
      const out = vec2(0.0).toVar();
      const visK = smoothstep(0.08, 0.6, wxTslUniforms.light.w).mul(float(1.0).sub(smoothstep(0.05, 0.22, fp)));
      If(visK.greaterThan(0.01), () => {
        for (let layer = 0; layer < 2; layer++) {
          const cellM = layer === 0 ? 0.95 : 1.55;
          const q = rel.div(cellM).add(vec2(17.3 * layer, 5.1 * layer));
          const id = floor(q);
          const f = fract(q).sub(0.5);
          const h1 = fract(sin(dot(id, vec2(127.1, 311.7))).mul(43758.5453));
          const h2 = fract(sin(dot(id, vec2(269.5, 183.3))).mul(43758.5453));
          const h3 = fract(sin(dot(id, vec2(419.2, 371.9))).mul(43758.5453));
          const v = f.sub(vec2(h1, h2).sub(0.5).mul(0.3));
          const dist = max(length(v), 1e-4);
          const age = fract(wxTslUniforms.time.mul(0.8 + 0.3 * layer).add(h3));
          const dr = dist.sub(age.mul(0.4)).div(0.05);
          const ring = exp(dr.mul(dr).negate());
          const amp = pow(float(1.0).sub(age), 2.0);
          out.addAssign(v.div(dist).mul(dr.mul(ring).mul(amp).mul(0.3)));
        }
        out.mulAssign(visK);
      });
      return out;
    });

    const oceanColor = Fn(([rel, dRx, dRy, toCam, shoreD, shallow]: [TslVal, TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const fp = max(length(dRx), length(dRy));
      const tn = ocNoiseNode(rel, dRx, dRy);
      const t1 = tn.x;
      const t2 = tn.y;
      const tex = t1.mul(0.55).add(t2.mul(0.45));

      const slope = vec2(0.0).toVar();
      const hgt = float(0.0).toVar();
      const foam = float(0.0).toVar();
      const tail = float(0.0).toVar();

      if (cascades > 0) {
        const warp = tn.sub(0.5).mul(2 * FOAM_WARP_M);
        const fr = rel.add(warp);
        const blurMin = float(3 / gridN);
        const foamMax = float(0.0).toVar();
        for (let i = 0; i < cascades; i++) {
          const inv = i === 0 ? uInvL.x : i === 1 ? uInvL.y : uInvL.z;
          const samp = texSampleGrad(this.uFftTex[i]!, rel.mul(inv).add(uCamArr.element(int(i))), dRx.mul(inv), dRy.mul(inv));
          hgt.addAssign(samp.x);
          slope.addAssign(samp.yz);
          if (i < Math.max(foamCascades, 1)) {
            const gx = dRx.mul(inv);
            const gy = dRy.mul(inv);
            const b = max(1.0, blurMin.div(max(max(length(gx), length(gy)), 1e-9)));
            const wf = texSampleGrad(this.uFftTex[i]!, fr.mul(inv).add(uCamArr.element(int(i))), gx.mul(b), gy.mul(b)).w;
            foamMax.assign(max(foamMax, wf));
          }
        }
        foam.assign(min(foamMax.mul(FOAM_FFT_BOOST), 1.3));
        tail.assign(ocTailNode(float(1.5707963).div(max(fp, 0.002))));
      } else {
        const sq0 = vec3(0.0).toVar();
        const sq1 = vec3(0.0).toVar();
        const sq2 = vec3(0.0).toVar();
        const resVar = float(0.0).toVar();
        const used = int(this.waveCount).toVar();
        Loop(this.waveCount, ({ i }) => {
          const idx = int(i);
          const A = uWaveAArr.element(idx);
          const lam = float(6.2831853).div(A.z);
          If(lam.lessThan(fp.mul(2.0)), () => {
            used.assign(idx);
            Break();
          });
          const vis = smoothstep(fp.mul(2.0), fp.mul(6.0), lam);
          const th = A.z.mul(dot(A.xy, rel)).add(uWaveBArr.element(idx).y);
          const s = sin(th);
          const c = cos(th);
          const ak = A.w.mul(A.z).mul(vis);
          resVar.addAssign(ak.mul(ak).mul(0.5));
          slope.subAssign(A.xy.mul(ak).mul(s));
          hgt.addAssign(A.w.mul(vis).mul(c));
          const C = uWaveCArr.element(idx);
          const q = ak.mul(uParam.x);
          const dd = vec3(A.x.mul(A.x), A.y.mul(A.y), A.x.mul(A.y));
          sq0.addAssign(dd.mul(q.mul(c)));
          sq1.addAssign(dd.mul(q.mul(c.mul(C.x).sub(s.mul(C.y)))));
          sq2.addAssign(dd.mul(q.mul(c.mul(C.z).sub(s.mul(C.w)))));
        });
        If(used.lessThan(this.waveCount), () => {
          tail.assign(uWaveBArr.element(used).z);
        });
        const share = clamp(sqrt(resVar.div(max(uWaveBArr.element(int(0)).z, 1e-6))), 0.25, 1.0);
        const thr = uParam.y.lessThan(-0.5).select(uParam.y, float(1.0).sub(float(1.0).sub(uParam.y).mul(share)));
        const j0 = float(1.0).sub(sq0.x).mul(float(1.0).sub(sq0.y)).sub(sq0.z.mul(sq0.z));
        const j1 = float(1.0).sub(sq1.x).mul(float(1.0).sub(sq1.y)).sub(sq1.z.mul(sq1.z));
        const j2 = float(1.0).sub(sq2.x).mul(float(1.0).sub(sq2.y)).sub(sq2.z.mul(sq2.z));
        const f0 = float(1.0).sub(smoothstep(thr.sub(FOAM_SOFT), thr.add(FOAM_SOFT), j0));
        const f1 = float(1.0).sub(smoothstep(thr.sub(FOAM_SOFT), thr.add(FOAM_SOFT), j1)).mul(FOAM_TRAIL_WEIGHT[1]);
        const f2 = float(1.0).sub(smoothstep(thr.sub(FOAM_SOFT), thr.add(FOAM_SOFT), j2)).mul(FOAM_TRAIL_WEIGHT[2]);
        foam.assign(max(f0, max(f1, f2)));
      }

      slope.addAssign(ocRainRipples(rel, fp));

      // Aperiodic multi-scale wind-gust "cat's paws" + cross-swell chop to break FFT periodicity & calm/gust variation (0 new samplers).
      const pWorld = rel.add(cameraPosition.xz);
      const wAcross = vec2(uWind.y.negate(), uWind.x);
      const windAlong = dot(pWorld, uWind);
      const windCross = dot(pWorld, wAcross);
      const gustA = gnoise2Node(vec2(windAlong.div(210.0).sub(wxTslUniforms.time.mul(0.018)), windCross.div(95.0)).add(vec2(3.1, 7.4)));
      const gustB = gnoise2Node(vec2(windAlong.div(980.0).sub(wxTslUniforms.time.mul(0.006)), windCross.div(380.0)).add(vec2(19.3, 41.7)));
      const gustC = gnoise2Node(vec2(windAlong.div(2600.0), windCross.div(1450.0)).add(vec2(53.2, 11.9)));
      const catPaw = clamp(gustA.mul(0.45).add(gustB.mul(0.35)).add(gustC.mul(0.20)), 0.0, 1.0).toVar();

      const resolved = float(1.0).sub(smoothstep(cascades > 0 ? 1.1 : 1.5, cascades > 0 ? 6.0 : 12.0, fp));
      const swellK = uParam2.y;
      const crossChop = vec2(0.0).toVar();
      If(resolved.greaterThan(0.01), () => {
        const c1 = vec2(pWorld.x.mul(0.8387).sub(pWorld.y.mul(0.5446)), pWorld.x.mul(0.5446).add(pWorld.y.mul(0.8387))).div(21.0);
        const c2 = vec2(pWorld.x.mul(0.6157).add(pWorld.y.mul(0.7880)), pWorld.x.mul(-0.7880).add(pWorld.y.mul(0.6157))).div(53.0);
        const chopPhase = vec2(wxTslUniforms.time.mul(0.38), wxTslUniforms.time.mul(-0.24));
        const ch0 = gnoise2Node(c1.add(chopPhase)).mul(0.58).add(gnoise2Node(c2.sub(chopPhase.mul(0.6))).mul(0.42));
        const chx = gnoise2Node(c1.add(chopPhase).add(vec2(0.14, 0.0))).mul(0.58).add(gnoise2Node(c2.sub(chopPhase.mul(0.6)).add(vec2(0.11, -0.08))).mul(0.42));
        const chy = gnoise2Node(c1.add(chopPhase).add(vec2(0.0, 0.14))).mul(0.58).add(gnoise2Node(c2.sub(chopPhase.mul(0.6)).add(vec2(0.08, 0.11))).mul(0.42));
        crossChop.assign(vec2(ch0.sub(chx), ch0.sub(chy)).mul(0.32).mul(resolved).mul(mix(float(0.60), float(1.25), swellK)));
      });
      slope.assign(slope.mul(mix(float(0.74), float(1.32), catPaw)).add(crossChop));

      const rawFoam = smoothstep(FOAM_GATE_LO, FOAM_GATE_HI, clamp(foam.mul(float(FOAM_TEX_BASE).add(tex.mul(FOAM_TEX_GAIN))), 0.0, 1.3));
      const foamAmt = mix(uParam.w.mul(float(0.5).add(tex)).mul(0.9), rawFoam, resolved).toVar();

      const langmuirWarp = gnoise2Node(vec2(windAlong.div(340.0), windCross.div(180.0))).sub(0.5).mul(26.0);
      const langmuirN = gnoise2Node(vec2(windAlong.div(360.0).sub(wxTslUniforms.time.mul(0.012)), windCross.add(langmuirWarp).div(28.0)).add(vec2(8.3, 29.1)));
      const langmuir = smoothstep(0.66, 0.92, langmuirN).mul(smoothstep(0.25, 0.85, swellK)).mul(float(0.22).add(tex.mul(0.30))).mul(0.24);
      foamAmt.assign(max(foamAmt, langmuir));

      const shallowW = float(0.0).toVar();
      If(shoreD.lessThan(120.0), () => {
        const sd = max(shoreD, 0.0);
        const wb = ocSwashWidthNode(fp, t1);
        const amp = float(0.8).add(swellK.mul(0.2));
        const swash = float(1.0).sub(smoothstep(wb.mul(0.12), wb, sd)).mul(clamp(float(0.55).add(t2.mul(0.9)), 0.0, 1.0)).mul(amp);
        const sdw = sd.add(t1.sub(0.5).mul(18.0));
        const ph = fract(sdw.div(SURF_SPACING_M).add(uParam2.w));
        const front = pow(float(1.0).sub(ph), 2.5).mul(smoothstep(0.0, 0.08, ph));
        const lineVis = float(1.0).sub(smoothstep(SURF_SPACING_M * 0.15, SURF_SPACING_M * 0.35, fp));
        const gate = smoothstep(0.35, 0.6, t1.mul(0.55).add(t2.mul(0.45)).add(float(1.0).sub(ph).mul(0.1)));
        const surfMask = float(1.0).sub(smoothstep(12.0, 72.0, sd));
        const lineFoam = front.mul(surfMask).mul(lineVis).mul(float(0.35).add(swellK.mul(0.65))).mul(gate);
        const zone = float(1.0).sub(smoothstep(0.0, float(34.0).add(fp.mul(1.4)), sd)).mul(float(0.14).add(swellK.mul(0.26)));
        const lacy = smoothstep(0.32, 0.78, t2.mul(0.65).add(t1.mul(0.35)));
        const zoneFoam = clamp(zone.mul(float(0.18).add(lacy.mul(0.95))), 0.0, 1.0);
        foamAmt.assign(max(foamAmt, max(max(swash, lineFoam.mul(0.90)), zoneFoam)));
        shallowW.assign(float(1.0).sub(smoothstep(10.0, 62.0, sd)).mul(0.55));
      });

      const sunVis = wxSunVisNode(vec2(rel.x, rel.y.negate()), float(0.0));

      const N = normalize(vec3(slope.x.negate(), 1.0, slope.y.negate()));
      const NV = max(dot(N, toCam), 0.0);
      const R = reflect(toCam.negate(), N).toVar();
      R.y.assign(abs(R.y));
      const F0 = float(0.02);
      const F = F0.add(float(1.0).sub(F0).mul(pow(float(1.0).sub(NV), 5.0)));
      const paintedSky = oceanSky(R);
      // Build G2: ships, coast, aircraft and the real clouds, looked up in last frame's picture (see seaReflection.ts); the painted sky is the fallback.
      const sky = paintedSky.toVar();
      If(F.greaterThan(0.035), () => {
        const rf = seaReflectionNode(vec3(rel.x, cameraPosition.y.negate(), rel.y), R);
        sky.assign(mix(paintedSky, rf.rgb, rf.a));
      });

      const L = normalize(atmoUniforms.sunDir);
      const sunUp = max(atmoUniforms.sunDir.y, 0.0);
      const crest = smoothstep(-1.4, 2.0, hgt.div(max(uParam.z.mul(0.5), 0.3)));
      const backLight = pow(max(dot(toCam, L.negate()), 0.0), 3.0).mul(sunVis).mul(1.15);
      const sssGlow = uSss.mul(crest).mul(float(0.22).add(sunUp.mul(0.44)).add(backLight.mul(float(1.0).sub(NV.mul(0.55))).mul(0.90)));
      const shallowCol = shallow.mul(vec3(0.58, 0.84, 0.80));
      const body = mix(uDeep.mul(float(0.52).add(sunUp.mul(0.48))).add(sssGlow), shallowCol, shallowW)
        .mul(mix(0.24, 1.0, sunVis))
        .mul(wxTslUniforms.light.y)
        .mul(wxTslUniforms.grade);
      const col = body.mul(float(1.0).sub(F)).add(sky.mul(F)).toVar();

      const H = normalize(L.add(toCam));
      const NH = max(dot(N, H), 0.0);
      const a2 = tail.add(0.00018 + 0.0026).mul(mix(0.45, 2.20, catPaw));
      const dd = NH.mul(NH).mul(a2.sub(1.0)).add(1.0);
      const D = a2.div(dd.mul(dd).mul(3.14159265));
      const VH = max(dot(toCam, H), 0.0);
      const Fs = F0.add(float(1.0).sub(F0).mul(pow(float(1.0).sub(VH), 5.0)));
      const NL = dot(N, L);
      const rawSpec = atmoUniforms.sunTint.mul(uSunPower).mul(D.mul(Fs).mul(smoothstep(0.0, 0.1, NL)).div(max(NV, 0.06).mul(4.0)));
      const specLum = max(rawSpec.r, max(rawSpec.g, rawSpec.b));
      const spec = rawSpec.div(vec3(1.0).add(rawSpec.mul(0.24)))
        .mul(mix(1.0, max(atmoUniforms.hdrGain.mul(0.65), 1.0), smoothstep(0.45, 2.0, specLum)))
        .mul(sunVis);

      const foamShade = vec3(0.8, 0.85, 0.88).mul(float(0.55).add(clamp(NL.mul(0.8).add(0.4), 0.0, 1.0).mul(0.45)));
      const foamCol = foamShade.mul(mix(0.38, 1.0, sunVis)).mul(wxTslUniforms.light.y).mul(wxTslUniforms.grade);
      col.assign(mix(col, foamCol, foamAmt.mul(0.92)));
      const spray = uSpray.mul(float(0.16).add(smoothstep(0.3, 0.85, tex).mul(0.55)))
        .mul(float(0.3).add(clamp(foam, 0.0, 1.0).mul(0.7)))
        .mul(mix(0.65, 1.0, resolved));
      col.assign(mix(col, foamCol.mul(1.05), clamp(spray, 0.0, 0.8)));
      return col.add(spec.mul(float(1.0).sub(foamAmt)).mul(float(1.0).sub(clamp(spray, 0.0, 1.0).mul(0.6))));
    });

    this.tsl = {
      uParam, uParam2, uFoamUv, uWind, uSpray, uSunPower, uDeep, uSss, uLake, foamTex: foamTexNode,
      oceanSky,
      oceanColor: (rel, dRx, dRy, toCam, shoreD, shallow) => oceanColor(rel, dRx, dRy, toCam, shoreD, shallow),
    };

    this.setSeaState(state);
  }

  info(): OceanInfo {
    const base = { windMs: this.state.windMs, waves: this.waveCount, cascades: 0, grid: 0 };
    if (this.fft) {
      const variance = this.fft.cascades.reduce((a, c) => a + c.variance, 0);
      return { ...base, mode: 'fft', cascades: this.fft.cascadeCount, grid: this.fft.n, hs: 4 * Math.sqrt(variance), foamThreshold: this.fft.foamThreshold };
    }
    return { ...base, mode: 'sines', hs: this.table.hs, foamThreshold: this.table.foamThreshold };
  }

  setSeaState(state: SeaState): void {
    this.state = state;
    this.table = buildWaveTable(state, this.waveCount);
    const t = this.table;
    for (let i = 0; i < this.waveCount; i++) {
      const a = this.waveA[i]!;
      const b = this.waveB[i]!;
      const c = this.waveC[i]!;
      if (i < t.count) {
        a.set(t.dirX[i]!, t.dirZ[i]!, t.k[i]!, t.amp[i]!);
        b.set(0, 0, t.tail[i]!, 0);
        const w = t.omega[i]!;
        c.set(Math.cos(w * FOAM_TRAIL_S[1]), Math.sin(w * FOAM_TRAIL_S[1]), Math.cos(w * FOAM_TRAIL_S[2]), Math.sin(w * FOAM_TRAIL_S[2]));
      } else {
        a.set(1, 0, 1e-4, 0);
        b.set(0, 0, 0, 0);
        c.set(1, 0, 1, 0);
      }
    }
    if (this.fft) {
      this.fft.setSeaState(state);
      const info = this.info();
      this.param.set(1, this.fft.foamThreshold, info.hs, this.fft.foamTarget);
      for (let i = 0; i < 16; i++) this.tailVec[i]!.set(this.fft.tail[i * 4]!, this.fft.tail[i * 4 + 1]!, this.fft.tail[i * 4 + 2]!, this.fft.tail[i * 4 + 3]!);
    } else {
      this.param.set(t.chop, t.foamThreshold, t.hs, t.foamTarget);
    }
    this.param2.y = Math.min(1, Math.max(0.2, state.swellHsM / 3));
    const [dx, dz] = travelDirection(state.windFromDeg);
    this.drift = [dx * 0.03 * state.windMs, dz * 0.03 * state.windMs];
    this.wind = [dx, dz];
    (this.uniforms.uOcWind!.value as Vector2).set(dx, dz);
    (this.uniforms.uOcLake!.value as Vector4).x = state.windMs;
    this.uniforms.uOcSpray!.value = spindrift(state.windMs);
    this.tsl.uSpray.value = spindrift(state.windMs);
  }

  update(camera: Vector3, timeS: number): void {
    const frac = (v: number) => ((v % 1) + 1) % 1;
    if (this.fft) {
      this.fft.update(timeS);
      const tex = this.fft.textures();
      this.fft.layouts.forEach((l, i) => {
        const t = tex[i]!;
        (this.uniforms[`uOcFft${i}`] as { value: Texture | null }).value = t;
        this.uFftTex[i]!.value = t;
        this.camUv[i]!.set(frac(camera.x / l.tileM) + 0.5 / l.n, frac(camera.z / l.tileM) + 0.5 / l.n);
      });
    } else {
      const t = this.table;
      for (let i = 0; i < t.count; i++) {
        const ph = t.k[i]! * (t.dirX[i]! * camera.x + t.dirZ[i]! * camera.z) + t.phase[i]! - t.omega[i]! * timeS;
        this.waveB[i]!.y = ((ph % TAU) + TAU) % TAU;
      }
    }
    this.param2.x = timeS % 3600;
    this.param2.z = (SWASH_RATE * timeS) % TAU;
    this.param2.w = frac((timeS * SURF_SPEED) / SURF_SPACING_M);
    const px = camera.x - this.drift[0]! * timeS;
    const pz = camera.z - this.drift[1]! * timeS;
    const [wx, wz] = this.wind as [number, number];
    const along = px * wx + pz * wz;
    const across = -px * wz + pz * wx;
    this.foamUv.set(
      frac(along / (FOAM_COARSE_M * FOAM_STREAK)), frac(across / FOAM_COARSE_M),
      frac(along / (FOAM_FINE_M * FOAM_STREAK)), frac(across / FOAM_FINE_M),
    );
  }

  sheet(): Mesh {
    const drop = dot(positionLocal.xz, positionLocal.xz).div(2.0 * PLANET_RADIUS_M).mul(atmoUniforms.curvature);
    const vOcRel = vec3(positionLocal.x, drop.negate().sub(cameraPosition.y), positionLocal.z).toVarying('vOcSheetRel');
    const mat = new MeshBasicNodeMaterial({
      fog: true,
      depthTest: true,
      depthWrite: false,
      depthFunc: LessEqualDepth,
    });
    mat.positionNode = vec3(positionLocal.x, positionLocal.y.sub(drop), positionLocal.z);
    mat.vertexNode = Fn(() => {
      const clip = modelViewProjection;
      return vec4(clip.xy, clip.w.mul(0.99999950), clip.w);
    })();
    mat.colorNode = Fn(() => {
      const rel = vOcRel.xz;
      return this.tsl.oceanColor(rel, dFdx(rel), dFdy(rel), normalize(vOcRel.negate()), float(1000.0), vec3(0.0));
    })();
    const mesh = new Mesh(buildOceanDiscGeometry(320000, 64, 48), mat);
    mesh.renderOrder = 910;
    mesh.frustumCulled = false;
    return mesh;
  }
}

/** Concentric polar disc geometry (XZ plane, +Y upward CCW) so visual Earth curvature bends cleanly to the horizon. */
export function buildOceanDiscGeometry(radiusM: number, sectors = 64, rings = 48): BufferGeometry {
  const pos: number[] = [0, 0, 0];
  const idx: number[] = [];
  for (let r = 1; r <= rings; r++) {
    const rad = radiusM * Math.pow(r / rings, 2.6);
    for (let s = 0; s <= sectors; s++) {
      const th = (s / sectors) * Math.PI * 2;
      pos.push(rad * Math.cos(th), 0, rad * Math.sin(th));
    }
  }
  const stride = sectors + 1;
  // Center fan: (0, nextSector, thisSector) gives South x East = +Y upward normal.
  for (let s = 0; s < sectors; s++) {
    idx.push(0, 1 + s + 1, 1 + s);
  }
  for (let r = 1; r < rings; r++) {
    const r0 = 1 + (r - 1) * stride;
    const r1 = 1 + r * stride;
    for (let s = 0; s < sectors; s++) {
      const a = r0 + s;
      const b = r0 + s + 1;
      const c = r1 + s;
      const d = r1 + s + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setIndex(idx);
  return geo;
}
