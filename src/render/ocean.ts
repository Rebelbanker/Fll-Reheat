import {
  BufferAttribute, BufferGeometry, Color, DataTexture, FloatType, LessEqualDepth, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, RepeatWrapping, RGFormat,
  RGBAFormat, UnsignedByteType,
  Vector2, Vector3, Vector4, type IUniform, type Texture,
} from 'three';
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  abs, atan, Break, cameraPosition, clamp, cos, dFdx, dFdy, dot, exp, float, Fn, fract, If, int, length, log2, Loop, max, min, mix,
  floor, modelViewProjection, normalize, positionLocal, pow, reflect, sin, smoothstep, sqrt, texture, uniformTexture, uniform, uniformArray, vec2, vec3, vec4,
} from 'three/tsl';
import { spindrift } from '../sim/airEffects';
import { HORIZON, SUN_DIRECTION, SUN_TINT, ZENITH } from './sky';
import { HDR_GAIN } from './postfx';
import {
  FOAM_BOOST, FOAM_COVER_MAX, FOAM_LAW, FOAM_POWER, FOAM_SOFT, FOAM_TRAIL_S, FOAM_TRAIL_WEIGHT, MAX_WAVES,
  buildWaveTable, foamCoverage, travelDirection, type SeaState, type WaveTable, seaStateFromBeaufort,
} from './oceanSpectrum';
import { OceanFft } from './oceanFft';
import { FIELD_N, FIELD_SPAN_M, SeaField, type SeaFieldInput } from './seaField';
import { equalisedFoam } from './foamPicture';
import { PLANET_RADIUS_M, atmoUniforms, evalSkyRadianceNode } from './tsl/atmosphereNodes';
import { gnoise2Node, hash22Node, texBilinearLod0, texSampleGrad, type TslVal } from './tsl/noiseNodes';
import { seaReflectionNode } from './seaReflection';
import { skyMirrorNode, skyMirrorUniforms } from './skyMirror';
import { wxTslUniforms, wxSurfaceSunVisNode } from './tsl/weatherNodes';
import { farClipZ } from './depthDir';

export type OceanQuality = 'low' | 'medium' | 'high';
const WAVES_BY_QUALITY: Record<OceanQuality, number> = { low: 24, medium: 40, high: 56 };

const TAU = Math.PI * 2;
/** Size of one repeat of the foam picture on the water: the patches and the lace inside them. */
const FOAM_COARSE_M = 37;
const FOAM_FINE_M = 24;
/** Turn of the fine foam layer, as whole numbers so that the picture still repeats cleanly. It also shrinks the layer by the square root of 5, to 11 m. */
const FOAM_TURN = [2, 1] as const;
/** Foam streaks lie along the wind: length and width of one repeat of the foam picture for the fine threads, and of the lumps of two sets of noise for the broad lines. */
const STREAK_NARROW_M = [61, 27] as const;
const STREAK_BROAD_M = [[75, 14], [300, 52]] as const;
/** Streaks are drawn in fixed directions this many to the circle, two at a time blended, so they can follow a wind that turns without the pattern sliding. */
const STREAK_DIRECTIONS = 24;
/** Whitecaps too far off for the wave model are drawn one per cell of two grids of these sizes. */
const CAP_CELL_M = [64, 91] as const;
const CAP_LIFE_S = 6;
/** Share of its life that a far whitecap is breaking: it runs downwind with its wave, then leaves its foam lying on the water. */
const CAP_BREAKS = 0.38;
/** Speed of the water at the surface, and so of foam lying on it, as a share of the wind (wind drift, plus the push of the waves). */
const FOAM_DRIFT = 0.04;
/** Steps of the walk along the line of sight over the big waves, by quality (0 = the sea is drawn flat). */
const WAVE_WALK: Record<OceanQuality, number> = { low: 0, medium: 5, high: 8 };
const SURF_SPACING_M = 34;
const SURF_SPEED = 1.1;
const SWASH_RATE = 0.5;

/**
 * Works a value out once and keeps it in a variable of a known type. Unlike a plain toVar(), three.js then need not walk back through the whole
 * sum behind it each time it wants to know its type; in a shader this long that walk took seconds while loading.
 */
const hold = (empty: () => TslVal) => (x: TslVal): TslVal => {
  const v = empty().toVar();
  v.assign(x);
  return v;
};
const held = hold(() => float(0.0));
const held2 = hold(() => vec2(0.0));
const held3 = hold(() => vec3(0.0));
const held4 = hold(() => vec4(0.0));

const dummyFftTex = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
dummyFftTex.needsUpdate = true;

function foamTexture(): DataTexture {
  const size = 256;
  const tex = new DataTexture(equalisedFoam(size), size, size, RGFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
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
  /** The local sea at a place (three.js x, z): foam wind, wind direction times middle waves, long waves (see seaField.ts). */
  seaField: (p: TslVal) => TslVal;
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
  private wind = [1, 0];

  /** The map of local wind and shelter round the camera, and where it lies (three.js x and z of its corner). */
  readonly field = new SeaField();
  private readonly fieldTex: DataTexture;
  private fieldShown = -1;
  private readonly uField = uniform(new Vector4());
  /** xy: how far the gusts have moved (x, z); z: how far blown spray has moved downwind; w: how far foam streaks have. */
  private readonly uDrift = uniform(new Vector4());
  /** How far the water (xy) and the small chop (zw) have moved downwind (x, z). */
  private readonly uWater = uniform(new Vector4());
  /** x: the wind the waves near the camera are built for; y: the share of foam that wind gives. */
  private readonly uSeaWind = uniform(new Vector4(1, 1e-5, 0, 0));
  private target: SeaState | null = null;
  private driven = false;
  private lastTimeS: number | null = null;
  private sprayRun = 0;

  private readonly uFftTex = [uniformTexture(dummyFftTex), uniformTexture(dummyFftTex), uniformTexture(dummyFftTex)];

  constructor(
    state: SeaState = seaStateFromBeaufort(6),
    quality: OceanQuality = 'medium',
    renderer?: WebGPURenderer,
    useFft = true,
    extraUniforms: Record<string, IUniform> = {},
  ) {
    this.state = state;
    this.fieldTex = new DataTexture(this.field.data, FIELD_N, FIELD_N, RGBAFormat, FloatType);
    this.fieldTex.minFilter = NearestFilter;
    this.fieldTex.magFilter = NearestFilter;
    this.fieldTex.generateMipmaps = false;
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
      // Cold, dark North Atlantic water: slate blue-grey, with bottle green only where light comes through a crest. (The light through the crests used to be
      // twice as strong and turquoise, which read as a tropical lagoon.)
      uOcDeep: { value: new Color().setRGB(0.007, 0.018, 0.029) },
      uOcSss: { value: new Color().setRGB(0.016, 0.050, 0.046) },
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
    const fieldTexNode = texture(this.fieldTex);
    const uField = this.uField;
    const uDrift = this.uDrift;
    const uWater = this.uWater;
    const uSeaWind = this.uSeaWind;

    /** The sea at a place (three.js x, z), from the wind map: foam wind, wind direction times middle waves, long waves (see seaField.ts). */
    const seaFieldNode = (p: TslVal): TslVal => texBilinearLod0(fieldTexNode, p.sub(uField.xy).div(FIELD_SPAN_M), FIELD_N);

    /** Lets the foam picture through where it is brighter than 1 - strength: on average exactly `s` of the water turns white. `w` softens the edge. */
    const dissolve = (s: TslVal, t: TslVal, w: TslVal): TslVal => {
      const edge = mix(float(1.0).add(w), w.negate(), s);
      return smoothstep(edge.sub(w), edge.add(w), t);
    };
    /** Foam with body: thick white where it is dense, thinning to a film that the water shows through, instead of a cut-out with hard edges. */
    const froth = (s: TslVal, t: TslVal, w: TslVal): TslVal => dissolve(s, t, w).mul(0.55).add(dissolve(min(s.mul(1.7), 0.62).max(s), t, w.add(0.15)).mul(s.mul(1.6).add(0.12).min(0.45)));

    /**
     * Whitecaps beyond the reach of the wave model, one per cell of a grid: a short curved crest across the wind with a paler patch of old foam
     * upwind of it, that breaks, fades and comes back somewhere else in its cell. `share` is the part of the sea to whiten, `d` the way the wind
     * blows. Crests smaller than a pixel are drawn a pixel wide and that much fainter, so they neither vanish nor sparkle.
     */
    const distantCaps = Fn(([p, d, share, dRx, dRy, lace]: [TslVal, TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const sum = float(0.0).toVar();
      const grow = held(clamp(sqrt(share.div(0.056)), 1.0, 1.8));
      const prob = held(clamp(share.div(quality === 'low' ? 0.04 : 0.07), 0.0, 0.8));
      // Size of a pixel along and across the wind (squared, metres): far off a pixel is long and thin, and only its long side blurs.
      const dc = vec2(d.y.negate(), d.x);
      const px = held2(vec2(dot(dRx, d), dot(dRx, dc)));
      const py = held2(vec2(dot(dRy, d), dot(dRy, dc)));
      const pixel = held(px.mul(px).add(py.mul(py)).mul(0.3));
      /** Low draws its whitecaps this way close by too, where hard edges would show. */
      const nearToo = quality === 'low';
      const grids = CAP_CELL_M;
      grids.forEach((cellM, layer) => {
        // Each row of cells is shifted by its own amount, and the rows wind a little, or the whitecaps would line up in files when seen along the grid.
        const g0 = held2((layer === 0 ? p : vec2(p.x.mul(0.8).sub(p.y.mul(0.6)), p.x.mul(0.6).add(p.y.mul(0.8)))).div(cellM));
        const g = held2(vec2(g0.x, g0.y.add(sin(g0.x.mul(0.43)).mul(0.55)).add(sin(g0.x.mul(0.171).add(1.3)).mul(0.9))));
        const q = held2(vec2(g.x.add(hash22Node(vec2(floor(g.y), layer * 31.7 + 5.3)).x), g.y));
        const dl = layer === 0 ? d : vec2(d.x.mul(0.8).sub(d.y.mul(0.6)), d.x.mul(0.6).add(d.y.mul(0.8)));
        const id = held2(floor(q));
        const own = held2(hash22Node(id.add(layer * 71.7)));
        const clock = held(uParam2.x.div(CAP_LIFE_S).add(own.x.mul(17.0)));
        const turn = held(floor(clock));
        const age = held(clock.sub(turn));
        const h = held2(hash22Node(id.mul(1.37).add(vec2(turn.mul(3.1), turn.mul(1.7)))));
        const h2 = held2(hash22Node(h.mul(311.0).add(id)));
        const inCell = held2(q.sub(id).sub(0.5));
        // While it breaks it runs downwind at the speed of its wave, about half the wind; the way it has come stays white behind it.
        const reach = held(clamp(uSeaWind.x.mul(0.5 * CAP_LIFE_S * CAP_BREAKS), 5.0, 20.0).mul(cellM / 64));
        const run = held(smoothstep(0.0, 1.0, age.div(CAP_BREAKS * 1.25)).mul(reach));
        const off = held2(inCell.sub(h.sub(0.5).mul(0.46)).mul(cellM));
        const along = dot(off, dl).add(reach.mul(0.5)).sub(run);
        const across = held(dot(off, vec2(dl.y.negate(), dl.x)));
        // Many small ones and a few big ones.
        const size = held(mix(nearToo ? 0.55 : 0.4, nearToo ? 1.25 : 1.5, h2.x.mul(h2.x).mul(h2.x)).mul(grow).mul(cellM / 64));
        const bend = own.y.sub(0.4).mul(0.022);
        const a = held(along.add(across.mul(across).mul(bend)).add(across.mul(h.x.sub(0.5)).mul(0.9)).add(lace.sub(0.5).mul(size).mul(nearToo ? 3.8 : 4.0)).add(nearToo ? sin(across.div(size).mul(0.75).add(h.y.mul(40.0))).add(sin(across.div(size).mul(1.9).add(h.x.mul(40.0))).mul(0.6)).mul(size).mul(0.55) : float(0.0)));
        // Close by: a narrow front, and behind it foam that thins out, or it looks like a scrap of paper.
        const wa = nearToo ? size.mul(mix(4.4, 1.5, smoothstep(-1.5, 1.5, a.div(size)))) : size.mul(1.7);
        const wc = size.mul(nearToo ? mix(9.0, 19.0, own.y) : mix(6.0, 13.0, own.y));
        const pa = held(sqrt(wa.mul(wa).add(pixel.x)));
        const pc = held(sqrt(wc.mul(wc).add(pixel.y)));
        const crest = exp(a.mul(a).div(pa.mul(pa)).add(across.mul(across).div(pc.mul(pc))).negate()).mul(wa.mul(wc).div(pa.mul(pc)));
        const wt = size.mul(1.8).add(run.mul(0.6));
        const pt = held(sqrt(wt.mul(wt).add(pixel.x)));
        const b = a.add(run.mul(0.55));
        const trail = exp(b.mul(b).div(pt.mul(pt)).add(across.mul(across).div(pc.mul(pc))).negate()).mul(wt.div(pt)).mul(nearToo ? 0.32 : 0.26);
        const breaking = smoothstep(0.0, 0.07, age).mul(float(1.0).sub(smoothstep(CAP_BREAKS * 0.8, CAP_BREAKS * 1.4, age)));
        const lying = smoothstep(0.04, 0.3, age).mul(float(1.0).sub(smoothstep(0.5, 1.0, age)));
        // Nothing may reach the edge of its cell, where it would be cut off straight.
        const inside = float(1.0).sub(smoothstep(0.4, 0.5, max(abs(inCell.x), abs(inCell.y))));
        const there = smoothstep(prob.add(0.04), prob.sub(0.04), h2.y);
        sum.addAssign(crest.mul(nearToo ? 1.15 : 1.7).mul(breaking).add(trail.mul(lying)).mul(there).mul(inside));
      });
      // Up close the foam picture breaks them into ragged patches.
      const thick = held(float(1.0).sub(exp(sum.mul(-1.5))));
      const ragged = froth(nearToo ? thick.mul(0.85) : thick, lace, float(nearToo ? 0.5 : 0.4)).mul(mix(nearToo ? 0.3 : 0.6, 1.0, lace));
      return mix(ragged, thick, smoothstep(8.0, 60.0, pixel.x.add(pixel.y)));
    });

    const ocFoamUvNode = Fn(([p, scale]: [TslVal, TslVal]) =>
      p.div(scale),
    );

    const ocNoiseNode = Fn(([rel, dRx, dRy]: [TslVal, TslVal, TslVal]) => {
      const uv1 = ocFoamUvNode(rel, float(FOAM_COARSE_M)).add(uFoamUv.xy);
      // The fine layer is turned against the coarse one, so that their repeats never fall together into rows.
      const turned = (v: TslVal): TslVal => vec2(v.x.mul(FOAM_TURN[0]).sub(v.y.mul(FOAM_TURN[1])), v.x.mul(FOAM_TURN[1]).add(v.y.mul(FOAM_TURN[0])));
      const uv2 = turned(ocFoamUvNode(rel, float(FOAM_FINE_M)).add(uFoamUv.zw));
      const t1 = texSampleGrad(foamTexNode, uv1, ocFoamUvNode(dRx, float(FOAM_COARSE_M)), ocFoamUvNode(dRy, float(FOAM_COARSE_M)));
      const t2 = texSampleGrad(foamTexNode, uv2, turned(ocFoamUvNode(dRx, float(FOAM_FINE_M))), turned(ocFoamUvNode(dRy, float(FOAM_FINE_M))));
      return vec4(t1.r, t2.r, t1.g, t2.g);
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

    // Low is for laptops without a fan: it leaves out the second scale of several patterns (gusts, chop, streaks, blown spray).
    const lite = quality === 'low';
    const walkSteps = cascades > 0 ? WAVE_WALK[quality] : 0;

    const oceanColor = Fn(([relFlat, dRx, dRy, toCam, shoreD, shallow]: [TslVal, TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const fp = held(max(length(dRx), length(dRy)));
      const fpMean = held(sqrt(max(length(dRx).mul(length(dRy)), 1e-8)));
      const rel = held2(vec2(relFlat));

      // The sea here: its own wind and its own shelter (see seaField.ts).
      const field = held4(seaFieldNode(relFlat.add(cameraPosition.xz)));
      const uHere = field.x;
      const middle = held(max(length(field.yz), 0.001));
      const dirHere = held2(field.yz.div(middle));
      const long = field.w;

      // Waves with real height: the water is a flat sheet, so from low down each line of sight is walked over the big waves to the first crest it
      // meets. Crests then hide the troughs behind them and slide past each other as the aircraft moves. It fades out where the walk would step
      // over whole waves (far away, seen edge-on) and from high up, where it changes nothing.
      if (walkSteps > 0) {
        const steep = held(length(toCam.xz).div(max(toCam.y, 1e-4)));
        const top = held(uParam.z.mul(0.62).mul(long));
        const walkK = held(float(1.0).sub(smoothstep(9.0, 20.0, steep)).mul(float(1.0).sub(smoothstep(0.7, 1.6, fp))).mul(float(1.0).sub(smoothstep(350.0, 700.0, cameraPosition.y))));
        If(walkK.greaterThan(0.01).and(top.greaterThan(0.15)), () => {
          const lean = held2(toCam.xz.div(max(toCam.y, 1e-4)).mul(walkK));
          const waterAt = (h: TslVal): TslVal =>
            texSampleGrad(this.uFftTex[0]!, relFlat.add(lean.mul(h)).mul(uInvL.x).add(uCamArr.element(int(0))), dRx.mul(uInvL.x), dRy.mul(uInvL.x)).x.mul(long);
          const stepM = held(top.mul(2 / walkSteps));
          const h = held(top);
          const above = held(top.sub(waterAt(top)));
          const hit = held(top.negate());
          const found = float(0.0).toVar();
          Loop(walkSteps, () => {
            If(found.lessThan(0.5), () => {
              const hn = held(h.sub(stepM));
              const gap = held(hn.sub(waterAt(hn)));
              If(gap.lessThanEqual(0.0), () => {
                hit.assign(h.sub(stepM.mul(clamp(above.div(max(above.sub(gap), 1e-4)), 0.0, 1.0))));
                found.assign(1.0);
              }).Else(() => {
                h.assign(hn);
                above.assign(gap);
              });
            });
          });
          rel.addAssign(lean.mul(hit));
        });
      }

      const slope = vec2(0.0).toVar();
      const hgt = float(0.0).toVar();
      const foam = float(0.0).toVar();
      const tail = float(0.0).toVar();
      const longSlope = vec2(0.0).toVar();

      if (cascades > 0) {
        for (let i = 0; i < cascades; i++) {
          const inv = i === 0 ? uInvL.x : i === 1 ? uInvL.y : uInvL.z;
          const samp = texSampleGrad(this.uFftTex[i]!, rel.mul(inv).add(uCamArr.element(int(i))), dRx.mul(inv), dRy.mul(inv)).toVar();
          const here = i === 0 ? long : i === 1 ? middle : float(1.0);
          hgt.addAssign(samp.x.mul(here));
          slope.addAssign(samp.yz.mul(here));
          if (i === 0) {
            foam.assign(samp.w);
            longSlope.assign(samp.yz.mul(here));
          }
          else if (i < foamCascades) {
            // The shorter waves break on the backs of the big ones, near their crests: this also hides that their picture repeats every 200 m or so.
            const onCrest = smoothstep(-1.15, 1.35, hgt.div(max(uParam.z.mul(0.25), 0.15)));
            foam.assign(max(foam, samp.w.mul(onCrest).mul(1.85)));
          }
        }
        slope.mulAssign(1.18);
        foam.assign(min(foam.mul(FOAM_BOOST), 1.3));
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
        foam.assign(min(max(f0, max(f1, f2)).mul(FOAM_BOOST), 1.3));
      }
      if (cascades === 0) longSlope.assign(slope);
      tail.mulAssign(clamp(uHere.div(uSeaWind.x), 0.15, 2.5));

      // The water goes to and fro as each big wave passes, and carries the foam with it: bunched up on the crests, drawn out in the troughs.
      const swing = held2(longSlope.mul(min(uParam.z.mul(4.0), 14.0)));
      const tn = held4(ocNoiseNode(rel.sub(swing.mul(min(float(3.0).div(max(length(swing), 0.01)), 1.0))), dRx, dRy));
      const t1 = held(tn.x);
      const t2 = held(tn.y);
      const tex = held(t1.mul(0.55).add(t2.mul(0.45)));

      slope.addAssign(ocRainRipples(rel, fp));

      // Aperiodic multi-scale wind-gust "cat's paws" + cross-swell chop to break FFT periodicity & calm/gust variation (0 new samplers).
      const pWorld = rel.add(cameraPosition.xz);
      const pGust = pWorld.sub(uDrift.xy);
      const pWater = held2(pWorld.sub(uWater.xy));
      const gustB = held(gnoise2Node(pGust.div(610.0).add(vec2(19.3, 41.7))));
      const gustC = held(gnoise2Node(pWorld.div(1950.0).add(vec2(53.2, 11.9))));
      const catPaw = held(lite
        ? clamp(gustB.mul(0.6).add(gustC.mul(0.4)), 0.0, 1.0)
        : clamp(gnoise2Node(pGust.div(130.0).add(vec2(3.1, 7.4))).mul(0.45).add(gustB.mul(0.35)).add(gustC.mul(0.20)), 0.0, 1.0));
      // Foam comes in groups: more in the gusts, less in the lulls (1 on average).
      const group = held(clamp(catPaw.sub(0.5).mul(4.6).add(1.0), 0.08, 2.4));

      const resolved = held(float(1.0).sub(smoothstep(cascades > 0 ? 1.1 : 1.5, cascades > 0 ? 6.0 : 12.0, fp)));
      // Low's wave model is too coarse (8 m a cell) to show a crest breaking, so there every whitecap is drawn one at a time, save in a storm.
      const crestsSeen = held(lite ? smoothstep(13.5, 19.0, uSeaWind.x).mul(0.8) : float(1.0).sub(smoothstep(cascades > 0 ? 2.2 : 1.5, cascades > 0 ? 7.0 : 12.0, fp)));
      const swellK = held(uParam2.y.mul(long));
      const crossChop = vec2(0.0).toVar();
      If(resolved.greaterThan(0.01), () => {
        // The chop runs downwind like the waves it stands for, the longer one faster.
        const p1 = held2(pWorld.sub(uWater.zw));
        const p2 = held2(pWorld.sub(uWater.zw.mul(1.5)));
        const c1 = vec2(p1.x.mul(0.8387).sub(p1.y.mul(0.5446)), p1.x.mul(0.5446).add(p1.y.mul(0.8387))).div(21.0);
        const c2 = vec2(p2.x.mul(0.6157).add(p2.y.mul(0.7880)), p2.x.mul(-0.7880).add(p2.y.mul(0.6157))).div(53.0);
        const chop = (o1: TslVal, o2: TslVal): TslVal => {
          const a = gnoise2Node(c1.add(o1));
          return lite ? a.mul(0.72) : a.mul(0.58).add(gnoise2Node(c2.add(o2)).mul(0.42));
        };
        const ch0 = held(chop(vec2(0.0), vec2(0.0)));
        const chx = chop(vec2(0.14, 0.0), vec2(0.11, -0.08));
        const chy = chop(vec2(0.0, 0.14), vec2(0.08, 0.11));
        crossChop.assign(vec2(ch0.sub(chx), ch0.sub(chy)).mul(0.32).mul(resolved).mul(mix(float(0.60), float(1.25), swellK)).mul(middle));
      });
      slope.assign(slope.mul(mix(float(0.74), float(1.32), catPaw)).add(crossChop));

      // ---- Foam, by the Beaufort scale. Whitecaps cover a share of the sea that grows with the 3.4th power of the wind (about 0.4 % at force 4,
      // 3 % at force 6, a quarter at force 9). From force 7 the wind draws part of that out into long streaks.
      const cover = held(min(pow(max(uHere, 0.1), FOAM_POWER).mul(1.6 * FOAM_LAW), FOAM_COVER_MAX));
      const inStreaks = held(smoothstep(13.0, 23.0, uHere).mul(0.55));
      const caps = float(1.0).sub(inStreaks);
      // Near: the crests that the wave model says are breaking, dissolving into lace as they age.
      const strength = held(clamp(foam.mul(clamp(cover.div(uSeaWind.y), 0.0, 5.0)).mul(group).mul(caps).mul(mix(0.35, 1.0, smoothstep(-0.1, 0.35, hgt.div(max(uParam.z, 0.5))))), 0.0, 1.0));
      const blur = smoothstep(0.12, 1.5, fp);
      // Bars along the crests, across the wind: a broad breaker is a few ragged lines of foam, not one round sheet. In a storm they run together.
      const windDir = normalize(uWind.xy);
      // Bent and pushed about, so that no two are as wide or as far apart as the next: even bars look like a comb.
      const downwind = held(dot(pWater, windDir));
      const sideways = held(dot(pWater, vec2(windDir.y.negate(), windDir.x)));
      const wobble = sin(sideways.div(9.0).add(sin(downwind.div(13.0)).mul(2.0))).mul(0.45).add(sin(downwind.div(7.7).add(sideways.div(23.0))).mul(0.6)).add(t1.sub(0.5).mul(0.6));
      const bars = held(lite ? float(0.0) : gnoise2Node(vec2(downwind.div(5.6).add(wobble), sideways.div(21.0).add(6.1))).sub(0.5));
      const lumps = held(bars.mul(0.8));
      const barred = held(strength.mul(lite ? float(1.0) : mix(clamp(bars.mul(5.5).add(0.85), 0.1, 1.8), float(1.0), smoothstep(13.0, 20.0, uSeaWind.x).mul(0.8))));
      // Where a crest has just broken the foam is a thick sheet with holes; as it ages it tears into threads. So little foam is thin lines, not dots. In a storm the foam
      // of many breakers lies on top of each other, and the threads close up again.
      const aged = held(float(1.0).sub(smoothstep(0.4, 1.15, strength)));
      const fineness = held(smoothstep(0.1, 1.0, fp));
      const sheet = mix(t1.mul(0.35).add(t2.mul(0.65)), t1, fineness);
      const web = mix(max(tn.z, tn.w.mul(0.94)).mul(0.6).add(tn.z.add(tn.w).mul(0.2)), tn.z, fineness);
      const lace = held(clamp(mix(sheet, web, aged.mul(float(0.85).sub(smoothstep(13.0, 22.0, uSeaWind.x).mul(0.5)))).sub(0.5).mul(1.05).add(lumps).add(0.5), 0.0, 1.0));
      // Even a fresh one keeps holes and thin places, or it looks like a sheet of ice.
      const foamNear = held(froth(float(1.0).sub(exp(barred.mul(-1.75))), lace, mix(0.34, 0.5, blur)).mul(mix(0.5, 1.0, lace)).mul(mix(1.0, 0.72, aged)));
      // Far: one whitecap at a time, then only their average once they are much smaller than a pixel.
      const foamFar = float(0.0).toVar();
      If(crestsSeen.lessThan(0.995), () => {
        // Stronger grouping than near by: from far off whitecaps are seen in flocks, with darker water between.
        const share = held(cover.mul(caps).mul(group.mul(group).mul(0.8)));
        const mean = held(cover.mul(caps).mul(mix(float(1.0), group, 0.5)).mul(0.9));
        foamFar.assign(mean);
        const singly = held(float(1.0).sub(smoothstep(13.0, 44.0, fpMean)));
        If(singly.greaterThan(0.01).and(share.greaterThan(0.0004)), () => {
          foamFar.assign(mix(mean, distantCaps(pWorld, dirHere, share, dRx, dRy, lace).add(max(share.sub(0.1), 0.0).mul(0.6)), singly));
        });
      });
      const foamAmt = held(lite ? max(foamFar, foamNear.mul(crestsSeen)) : mix(foamFar, foamNear, crestsSeen));

      // Streaks along the wind, and in a storm the spray torn off the crests, driven over the water in the same direction but much faster.
      const spray = float(0.0).toVar();
      const thin = float(0.0).toVar();
      If(inStreaks.greaterThan(0.004), () => {
        const turn = held(atan(dirHere.y, dirHere.x).mul(STREAK_DIRECTIONS / TAU));
        const first = held(floor(turn));
        // Low blends two directions only close to the change-over, so most pixels draw one set.
        const second = held(smoothstep(lite ? 0.42 : 0.25, lite ? 0.58 : 0.75, turn.sub(first)));
        // They meander: a straight one looks like a ray of light.
        const wander = held(lite
          ? gustB.sub(0.5).mul(70.0)
          : gnoise2Node(pWorld.div(310.0).add(vec2(8.3, 29.1))).sub(0.5).mul(44.0).add(gnoise2Node(pWorld.div(57.0).add(vec2(3.9, 15.7))).sub(0.5).mul(15.0)));
        const strengthS = held(float(1.0).sub(exp(cover.mul(inStreaks).mul(group).mul(-7.0))).mul(0.34));
        const gale = held(smoothstep(19.0, 32.0, uHere));
        // Up close the lines are torn: laced with bubbles, stretched thin on the faces of the waves and gathered on their backs.
        const broken = held(lace.sub(0.5).mul(0.62).mul(resolved).add(clamp(hgt.div(max(uParam.z, 0.5)), -0.6, 0.6).mul(0.4)));
        const lines = float(0.0).toVar();
        // One set of lines per direction, drawn by the same code in a loop: written out twice it would take the graphics driver longer to load.
        Loop(2, ({ i: set }) => {
          const which = held(float(int(set)));
          const k = first.add(which);
          const weight = held(mix(float(1.0).sub(second), second, which));
          If(weight.greaterThan(0.02), () => {
            const ang = k.mul(TAU / STREAK_DIRECTIONS);
            const ax = held2(vec2(cos(ang), sin(ang)));
            const ac = held2(vec2(ax.y.negate(), ax.x));
            const at = held2(vec2(dot(pWorld, ax), dot(pWorld, ac).add(wander)));
            const gx = held2(vec2(dot(dRx, ax), dot(dRx, ac)));
            const gy = held2(vec2(dot(dRy, ax), dot(dRy, ac)));
            const read = (sizeM: readonly [number, number], shift: TslVal | number): TslVal => {
              const sz = vec2(sizeM[0], sizeM[1]);
              return texSampleGrad(foamTexNode, at.sub(vec2(shift, 0.0)).div(sz), gx.div(sz), gy.div(sz)).r;
            };
            // Neighbouring lines are slid along themselves by different amounts, so the repeats of the picture never line up into bars across the wind.
            const slide = lite ? gustB.mul(90.0) : gnoise2Node(vec2(at.x.div(1300.0), at.y.div(90.0)).add(vec2(1.7, 13.1))).mul(300.0);
            const narrow = held(read(STREAK_NARROW_M, uDrift.w.add(slide)));
            // The broad lines are noise, not a picture, so they never repeat; each set flattens out as a pixel grows to its width.
            const pw = held(max(abs(gx.y), abs(gy.y)));
            const line = (i: 0 | 1): TslVal =>
              gnoise2Node(at.div(vec2(STREAK_BROAD_M[i][0], STREAK_BROAD_M[i][1])).add(vec2(5.3 + 9 * i, 2.9))).sub(0.5)
                .mul(float(1.0).sub(smoothstep(STREAK_BROAD_M[i][1] * 0.3, STREAK_BROAD_M[i][1] * 0.8, pw)));
            const threads = held(narrow.sub(0.5).mul(0.6).mul(float(1.0).sub(smoothstep(0.5, 2.2, fpMean))));
            const t = held(clamp(threads.mul(1.25).add(lite ? line(1).mul(1.2) : line(0).mul(0.95).add(line(1).mul(0.75))).add(broken).add(0.5), 0.0, 1.0));
            lines.addAssign(froth(strengthS, t, mix(0.3, 0.5, smoothstep(0.5, 14.0, fpMean))).mul(weight));
          });
        });
        // Streak foam is thin: water shows through it, and the crests still break white on top.
        // The first hint of them, in a fresh breeze, is left out: it showed as a grey net under the water.
        thin.assign(lines.mul(mix(float(0.42).add(lace.mul(0.4)), float(0.62), blur)).mul(smoothstep(0.003, 0.02, strengthS)));
        spray.assign(gale.mul(mix(float(0.03), float(0.18), catPaw)));
      });
      foamAmt.assign(clamp(foamAmt, 0.0, 1.0));
      // How fresh the foam is: a crest breaking now is bright white, foam lying in streaks is thinner and greyer.
      const fresh = held(foamAmt.div(max(foamAmt.add(thin.mul(0.8)), 0.001)));
      foamAmt.assign(max(foamAmt, thin));

      const shallowW = float(0.0).toVar();
      If(shoreD.lessThan(120.0), () => {
        const sd = max(shoreD, 0.0);
        const wb = ocSwashWidthNode(fp, t1);
        const amp = float(0.8).add(swellK.mul(0.2));
        const swash = float(1.0).sub(smoothstep(wb.mul(0.12), wb, sd)).mul(clamp(float(0.55).add(t2.mul(0.9)), 0.0, 1.0)).mul(amp);
        // Breakers bend in long curves along the shore, with a little raggedness from the foam picture.
        const sdw = sd.add(gnoise2Node(pWorld.div(47.0).add(vec2(2.7, 8.8))).sub(0.5).mul(24.0)).add(t1.sub(0.5).mul(6.0));
        const ph = fract(sdw.div(SURF_SPACING_M).add(uParam2.w));
        const front = pow(float(1.0).sub(ph), 2.5).mul(smoothstep(0.0, 0.13, ph));
        const lineVis = float(1.0).sub(smoothstep(SURF_SPACING_M * 0.15, SURF_SPACING_M * 0.35, fp));
        // The front of each breaker is a sheet of foam; behind it the foam tears into threads, like the whitecaps out at sea.
        const torn = held(tn.z.mul(0.55).add(tn.w.mul(0.45)));
        const gate = smoothstep(0.3, 0.72, mix(tex, torn, smoothstep(0.05, 0.4, ph)).add(float(1.0).sub(ph).mul(0.12)));
        const surfMask = float(1.0).sub(smoothstep(12.0, 72.0, sd));
        const lineFoam = front.mul(surfMask).mul(lineVis).mul(float(0.35).add(swellK.mul(0.65))).mul(gate);
        const zone = float(1.0).sub(smoothstep(0.0, float(34.0).add(fp.mul(1.4)), sd)).mul(float(0.14).add(swellK.mul(0.26)));
        const lacy = smoothstep(0.3, 0.92, torn.mul(0.65).add(tex.mul(0.35)));
        const zoneFoam = clamp(zone.mul(float(0.18).add(lacy.mul(0.95))), 0.0, 1.0);
        foamAmt.assign(max(foamAmt, max(max(swash, lineFoam.mul(0.90)), zoneFoam)));
        shallowW.assign(float(1.0).sub(smoothstep(10.0, 62.0, sd)).mul(0.55));
      });

      const sunVis = wxSurfaceSunVisNode(vec2(rel.x, rel.y.negate()), float(0.0));

      const N = held3(normalize(vec3(slope.x.negate(), 1.0, slope.y.negate())));
      // Screen-space normal variance specular AA (Kaplanyan-style) in uniform control flow
      const dNdx = dFdx(N);
      const dNdy = dFdy(N);
      const varN = held(clamp(dot(dNdx, dNdx).add(dot(dNdy, dNdy)), 0.0, 0.35));
      const NV = held(max(dot(N, toCam), 0.0));
      const R = held3(reflect(toCam.negate(), N));
      R.y.assign(abs(R.y));
      const F0 = float(0.02);
      const F = held(F0.add(float(1.0).sub(F0).mul(pow(float(1.0).sub(NV), 5.0))));
      const paintedSky = oceanSky(R);
      // Build G2: ships, coast, aircraft and the real clouds, looked up in last frame's picture (see seaReflection.ts); the painted sky is the fallback.
      const sky = held3(paintedSky);
      If(F.greaterThan(0.035), () => {
        const rf = seaReflectionNode(vec3(rel.x, cameraPosition.y.negate(), rel.y), R);
        sky.assign(mix(paintedSky, rf.rgb, rf.a));
      }).Else(() => {
        // Looking steeply down the mirror is faint: no search for ships and land, but the same sky. With the painted sky here, blue beside grey cloud, every
        // wave that tilts across the limit flipped its colour: a band of speckles.
        If(skyMirrorUniforms.on.greaterThan(0.5), () => {
          sky.assign(skyMirrorNode(vec3(rel.x, cameraPosition.y.negate(), rel.y), R, true));
        });
      });

      const L = normalize(atmoUniforms.sunDir);
      const sunUp = max(atmoUniforms.sunDir.y, 0.0);
      const crest = held(smoothstep(-1.4, 2.0, hgt.div(max(uParam.z.mul(0.5), 0.3))));
      // Water full of bubbles under and round the foam is paler and greener.
      const bubbles = held(clamp(strength.mul(lite ? crestsSeen.mul(0.55) : 0.55).add(foamAmt.mul(0.25)), 0.0, 0.6).mul(resolved));
      const backLight = pow(max(dot(toCam, L.negate()), 0.0), 3.0).mul(sunVis).mul(1.15);
      const sssGlow = uSss.mul(crest).mul(float(0.22).add(sunUp.mul(0.44)).add(backLight.mul(float(1.0).sub(NV.mul(0.55))).mul(0.90)));
      // Foam and the bed of the shallows lose their brightness with the daylight as fast as the snow on the shore does, and take the colour of dusk.
      // Otherwise the surf shone as a white rim round every coast after sunset.
      const dayFall = held3(mix(vec3(1.0), vec3(1.0, 0.80, 0.86), atmoUniforms.skyLight.y.mul(0.8)).mul(float(0.16).add(atmoUniforms.skyLight.x.mul(atmoUniforms.skyLight.x).mul(0.84))));
      // Beer-Lambert coastal depth absorption: red absorbs first (~0.085/m), green (~0.034/m), blue (~0.020/m)
      const beerTrans = exp(clamp(shoreD, 0.0, 120.0).mul(vec3(-0.085, -0.034, -0.020)));
      const shallowCol = shallow.mul(mix(vec3(0.70, 0.90, 0.88), beerTrans, 0.82)).add(vec3(0.014, 0.048, 0.056).mul(vec3(1.0).sub(beerTrans))).mul(dayFall);
      const body = held3(mix(uDeep.mul(float(0.52).add(sunUp.mul(0.48))).add(sssGlow).add(vec3(0.030, 0.085, 0.088).mul(bubbles)), shallowCol, shallowW)
        .mul(mix(0.24, 1.0, sunVis))
        .mul(wxTslUniforms.light.y)
        .mul(wxTslUniforms.grade));
      const col = held3(body.mul(float(1.0).sub(F)).add(sky.mul(F)));

      const H = normalize(L.add(toCam));
      const NH = held(max(dot(N, H), 0.0));
      const a2 = held(tail.add(0.00012 + 0.0014).mul(mix(0.42, 2.00, catPaw)).add(varN.mul(0.22)));
      const dd = NH.mul(NH).mul(a2.sub(1.0)).add(1.0);
      const D = held(a2.div(dd.mul(dd).mul(3.14159265)));
      const VH = max(dot(toCam, H), 0.0);
      const Fs = F0.add(float(1.0).sub(F0).mul(pow(float(1.0).sub(VH), 5.0)));
      const NL = held(dot(N, L));
      const rawSpec = held3(atmoUniforms.sunTint.mul(uSunPower).mul(D.mul(Fs).mul(smoothstep(0.0, 0.1, NL)).div(max(NV, 0.06).mul(4.0))));
      const specLum = max(rawSpec.r, max(rawSpec.g, rawSpec.b));
      const spec = held3(rawSpec.div(vec3(1.0).add(rawSpec.mul(0.24)))
        .mul(mix(1.0, max(atmoUniforms.hdrGain.mul(0.65), 1.0), smoothstep(0.45, 2.0, specLum)))
        .mul(sunVis));

      // Foam rides on the waves: lit by the slope it lies on, brighter on the crests than down in the troughs.
      const ride = clamp(hgt.div(max(uParam.z, 0.5)), -0.6, 0.6).mul(0.55).add(1.0);
      const foamShade = held3(vec3(0.8, 0.85, 0.88).mul(float(0.45).add(clamp(NL.mul(0.9).add(0.25), 0.0, 1.0).mul(0.55))).mul(ride));
      // Froth is brightest where it is thick; the foam picture gives it some body.
      const foamCol = held3(foamShade.mul(mix(0.86, 1.22, fresh)).mul(mix(float(0.72).add(tex.mul(0.5)), float(1.0), blur)).mul(mix(0.5, 1.0, sunVis)).mul(wxTslUniforms.light.y).mul(wxTslUniforms.grade).mul(dayFall));
      col.assign(mix(col, foamCol, foamAmt.mul(0.92)));
      col.assign(mix(col, foamCol.mul(1.05), spray));
      return col.add(spec.mul(float(1.0).sub(foamAmt)).mul(float(1.0).sub(spray.mul(0.8))));
    });

    this.tsl = {
      uParam, uParam2, uFoamUv, uWind, uSpray, uSunPower, uDeep, uSss, uLake, foamTex: foamTexNode,
      oceanSky,
      seaField: seaFieldNode,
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

  /**
   * Change the sea at once. While the sea follows the wind round the camera (see `follow`) this does nothing: the weather's own change is then
   * picked up through the wind, without a jump.
   */
  setSeaState(state: SeaState): void {
    if (this.driven) return;
    this.applySeaState(state);
    if (this.fft) this.fft.setSeaState(state);
    this.showSeaState();
    this.field.fillUniform(state.windMs, this.wind[0]!, this.wind[1]!);
  }

  /**
   * Keep the sea in step with the wind at the camera, and the map of the sea round it up to date. Call every frame, before `update`.
   * The waves are rebuilt when the wind has changed by a few per cent or a few degrees; each rebuild is a small step, spread over frames.
   */
  follow(state: SeaState, camera: Vector3, dtS: number, input: Omit<SeaFieldInput, 'windMs' | 'swellHsM' | 'swellFromDeg'>): void {
    const at = this.state;
    const turned = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
    if (!this.driven) {
      this.setSeaState(state);
      this.driven = true;
      this.field.fillNow(camera.x, camera.z, { ...input, windMs: state.windMs, swellHsM: state.swellHsM, swellFromDeg: state.swellFromDeg });
      return;
    }
    const wind = Math.abs(state.windMs - at.windMs) / Math.max(at.windMs, 2);
    const swell = Math.abs(state.swellHsM - at.swellHsM) / Math.max(at.swellHsM, 0.5);
    const off = Math.max(wind / 0.03, turned(state.windFromDeg, at.windFromDeg) / 3, swell / 0.04, turned(state.swellFromDeg, at.swellFromDeg) / 4, Math.abs(state.swellPeriodS - at.swellPeriodS) / 0.3);
    if (off > 1 && !this.target) {
      if (this.fft) {
        this.target = { ...state };
        const next = this.target;
        this.fft.follow(next, () => {
          this.state = next;
          this.target = null;
          this.showSeaState();
        });
      } else if (off > 4) {
        this.applySeaState(state);
        this.showSeaState();
      }
    }
    const now = this.state;
    this.field.update(camera.x, camera.z, dtS, { ...input, windMs: now.windMs, swellHsM: now.swellHsM, swellFromDeg: now.swellFromDeg });
  }

  private applySeaState(state: SeaState): void {
    this.state = state;
    if (this.fft) return;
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
  }

  /** Hand the numbers of the present sea to the shader. */
  private showSeaState(): void {
    const state = this.state;
    const t = this.table;
    if (this.fft) {
      const info = this.info();
      this.param.set(1, this.fft.foamThreshold, info.hs, this.fft.foamTarget);
      for (let i = 0; i < 16; i++) this.tailVec[i]!.set(this.fft.tail[i * 4]!, this.fft.tail[i * 4 + 1]!, this.fft.tail[i * 4 + 2]!, this.fft.tail[i * 4 + 3]!);
    } else {
      this.param.set(t.chop, t.foamThreshold, t.hs, t.foamTarget);
    }
    this.param2.y = Math.min(1, Math.max(0.2, state.swellHsM / 3));
    this.uSeaWind.value.set(Math.max(state.windMs, 0.5), Math.max(foamCoverage(state.windMs), 1e-4), 0, 0);
    const [dx, dz] = travelDirection(state.windFromDeg);
    this.wind = [dx, dz];
    // The lakes lay their ripples along this direction from a far origin, so it moves in steps of 15 degrees, not with every small turn.
    const shown = this.uniforms.uOcWind!.value as Vector2;
    if (shown.x * dx + shown.y * dz < Math.cos((11 * Math.PI) / 180)) {
      const [sx, sz] = travelDirection(Math.round(state.windFromDeg / 15) * 15);
      shown.set(sx, sz);
    }
    (this.uniforms.uOcLake!.value as Vector4).x = state.windMs;
    this.uniforms.uOcSpray!.value = spindrift(state.windMs);
    this.tsl.uSpray.value = spindrift(state.windMs);
  }

  /** The present sea near the camera, for things that follow it: wind (m/s), the way it blows (three.js x, z), wave height, and how far blown spray has moved. */
  get surface(): { windMs: number; dirX: number; dirZ: number; hs: number; sprayRunM: number } {
    return { windMs: this.uSeaWind.value.x, dirX: this.wind[0]!, dirZ: this.wind[1]!, hs: this.param.z, sprayRunM: this.sprayRun };
  }

  update(camera: Vector3, timeS: number): void {
    const frac = (v: number) => ((v % 1) + 1) % 1;
    if (this.fft) {
      this.fft.setDrift(this.wind[0]! * this.state.windMs * FOAM_DRIFT, this.wind[1]! * this.state.windMs * FOAM_DRIFT);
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
    // The foam picture drifts with the surface water (4 % of the wind), gusts at a third of the wind, spray at two thirds of it. The distances are
    // added up step by step, so a wind that changes does not shift what is already there.
    const dt = this.lastTimeS === null ? timeS % 600 : Math.min(1, Math.max(0, timeS - this.lastTimeS));
    this.lastTimeS = timeS;
    const [wx, wz] = this.wind as [number, number];
    const run = this.state.windMs * dt;
    const d = this.uDrift.value;
    this.sprayRun = run * 0.65;
    d.set(d.x + wx * run * 0.33, d.y + wz * run * 0.33, d.z + run * 0.65, (d.w + run * FOAM_DRIFT) % STREAK_NARROW_M[0]);
    const w = this.uWater.value;
    const chop = Math.min(this.state.windMs * 0.5, 6) * dt;
    w.set(w.x + wx * run * FOAM_DRIFT, w.y + wz * run * FOAM_DRIFT, w.z + wx * chop, w.w + wz * chop);
    const px = camera.x - w.x;
    const pz = camera.z - w.y;
    this.foamUv.set(frac(px / FOAM_COARSE_M), frac(pz / FOAM_COARSE_M), frac(px / FOAM_FINE_M), frac(pz / FOAM_FINE_M));
    if (this.fieldShown !== this.field.version) {
      this.fieldShown = this.field.version;
      this.fieldTex.image.data = this.field.data;
      this.fieldTex.needsUpdate = true;
      this.uField.value.set(this.field.minX, this.field.minZ, 0, 0);
    }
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
      return vec4(clip.xy, farClipZ(clip.w, 5e-7), clip.w);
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
