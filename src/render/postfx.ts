import {
  AdditiveBlending, Color, CustomBlending, DataTexture, DepthFormat, DepthTexture, FloatType, HalfFloatType, LinearFilter, Matrix4, NearestFilter, NoBlending, OneFactor, RGBAFormat, Texture,
  UnsignedByteType, UnsignedIntType, Vector2, Vector3, Vector4, ZeroFactor, type IUniform, type PerspectiveCamera,
} from 'three';
import { NodeMaterial, QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import {
  If, Loop, abs, agxToneMapping, clamp, cross, dot, exp, float, floor, Fn, fract, getScreenPosition, getViewPosition, int, length, max, min, mix, normalize, pow, smoothstep, sqrt,
  texture, uniformTexture, uniform, uniformArray, vec2, vec3, vec4, viewportCoordinate, viewportUV,
} from 'three/tsl';
import { HAZE_MAX, type HazeSource } from './heatHaze';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { AutoExposure } from './autoExposure';
import type { ReheatFlames } from './reheatFlames';
import type { WingVapour } from './wingVapour';
import { renderScaleUniforms } from './tsl/renderScale';
import { AirLight, type AirLightFrame } from './airLight';
import { TemporalAA } from './taa';
import { SeaReflection } from './seaReflection';
import { ignNode, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { gpuSection } from './gpuTimer';
import { flushRetired, retireTarget } from './retireTargets';
import { depthDir, isNearerThan, usualDepth } from './depthDir';

/** Maximum number of dynamic deferred point lights (reheat ground pools, flares, explosions) evaluated in composite pass. */
export const DYN_LIGHT_MAX = 6;

export interface DynamicLight {
  x: number;
  y: number;
  z: number;
  radius: number;
  r: number;
  g: number;
  b: number;
}

export type AoQuality = 'off' | 'medium' | 'high' | 'ultra';

export function aoSettingsForQuality(q: AoQuality): {
  enabled: boolean;
  aoStrength: number;
  contactStrength: number;
} {
  switch (q) {
    case 'off':
      return { enabled: false, aoStrength: 0, contactStrength: 0 };
    case 'medium':
      return { enabled: true, aoStrength: 0.52, contactStrength: 0.52 };
    case 'high':
      return { enabled: true, aoStrength: 0.75, contactStrength: 0.72 };
    case 'ultra':
      return { enabled: true, aoStrength: 0.88, contactStrength: 0.84 };
  }
}

export interface PostOptions {
  /** Samples for the anti-aliasing of the main image (0 off). */
  samples: number;
  /** Glow round bright things. */
  bloom: boolean;
  /** How strongly the glow is mixed in (0.0–1.0). */
  bloomStrength: number;
  /** How many half-size steps the glow spreads over; more is a wider, softer glow. */
  bloomLevels: number;
  /** The shimmer of hot air behind the engines. */
  haze: boolean;
  /** Half-resolution GTAO + screen-space contact shadow tier. */
  aoQuality: AoQuality;
  /** Temporal anti-aliasing of the main picture (src/render/taa.ts). */
  taa: boolean;
  /** Share of the screen's size the world is drawn at (see setRenderScale). */
  renderScale: number;
  /** Eye adaptation: the exposure follows how bright the scene is (src/render/autoExposure.ts). */
  autoExposure: boolean;
  /** The sea reflects the last frame's picture: ships, coast, aircraft and clouds (src/render/seaReflection.ts). */
  seaReflections: boolean;
}

export const DEFAULT_POST: PostOptions = { samples: 4, bloom: true, bloomStrength: 0.35, bloomLevels: 6, haze: true, aoQuality: 'high', taa: true, renderScale: 1, autoExposure: true, seaReflections: true };

/**
 * Picks main HDR render-target MSAA count: `1` on HiDPI/Retina/4K (`>= 3M` pixels) when 8-sample Halton TAA
 * is active (eliminating 4x MSAA TBDR tile spill with indistinguishable sharpness), or `4` at 1080p / TAA off.
 */
export function recommendedMsaaSamples(taaEnabled: boolean, drawWidth: number, drawHeight: number): 1 | 4 {
  return taaEnabled && drawWidth * drawHeight >= 3_000_000 ? 1 : 4;
}

/**
 * How much brighter than the screen's white the hottest things (the sun, reheat flame, flares, fire) are drawn when HDR postfx is active.
 */
export const HDR_GAIN: IUniform<number> = { value: 1 };
export const HDR_GAIN_ON = 3;

/** Whether this browser can draw into a half-float image (WebGPU or WebGL2 with float colour buffers). */
export function postSupported(): boolean {
  try {
    if (typeof navigator !== 'undefined' && 'gpu' in navigator && (navigator as { gpu?: unknown }).gpu) return true;
    if (typeof document === 'undefined') return false;
    const gl = document.createElement('canvas').getContext('webgl2');
    return !!gl && (!!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float'));
  } catch {
    return false;
  }
}

/** Brightness (linear, 1 = full white on screen) where highlights start to roll off. */
export const SHOULDER_START = 0.82;
/**
 * Brightness on screen, after eye adaptation, above which things glow, and the soft step around it. The world's own numbers won't do: sunlit snow is 0.8 to
 * 1.3 there and the evening sun hardly more, yet only the sun looks dazzling. So the cut-off is divided by the eye's gain (0.6 on bright snow, 1.8 at night).
 */
export const BLOOM_THRESHOLD = 0.81;
export const BLOOM_KNEE = 0.15;
/** The gain to assume when eye adaptation is off: that of a bright day. */
const BLOOM_GAIN_FIXED = 0.6;

// ---- Pure maths shared with the shader (and tested) ----

export function shoulder(x: number, start = SHOULDER_START): number {
  if (x <= start) return x;
  const room = 1 - start;
  return start + room * (1 - Math.exp(-(x - start) / room));
}

export function bloomContribution(b: number, threshold = BLOOM_THRESHOLD, knee = BLOOM_KNEE): number {
  if (b <= 0) return 0;
  let soft = Math.min(Math.max(b - threshold + knee, 0), 2 * knee);
  soft = (soft * soft) / (4 * knee + 1e-4);
  return Math.max(soft, b - threshold) / Math.max(b, 1e-4);
}

const DUMMY_BLACK = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY_BLACK.needsUpdate = true;

const DUMMY_WHITE = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY_WHITE.needsUpdate = true;

const lumNode = (c: TslVal) => dot(c, vec3(0.2126, 0.7152, 0.0722));

const safeRgb = (c: TslVal, hi = 65000.0): TslVal =>
  vec3(
    c.x.greaterThanEqual(0.0).and(c.x.lessThanEqual(65000.0)).select(min(c.x, float(hi)), float(0.0)),
    c.y.greaterThanEqual(0.0).and(c.y.lessThanEqual(65000.0)).select(min(c.y, float(hi)), float(0.0)),
    c.z.greaterThanEqual(0.0).and(c.z.lessThanEqual(65000.0)).select(min(c.z, float(hi)), float(0.0)),
  );

function makeAoContactMaterial(tDepth: ReturnType<typeof texture>): {
  mat: NodeMaterial;
  uProj: ReturnType<typeof uniform<Matrix4>>;
  uProjInv: ReturnType<typeof uniform<Matrix4>>;
  uSunViewDir: ReturnType<typeof uniform<Vector3>>;
  uAoParams: ReturnType<typeof uniform<Vector4>>;
  uFullRes: ReturnType<typeof uniform<Vector2>>;
} {
  const uProj = uniform(new Matrix4());
  const uProjInv = uniform(new Matrix4());
  const uSunViewDir = uniform(new Vector3(0, 0.5, -0.5));
  const uAoParams = uniform(new Vector4(0.75, 0.72, 1.0, 1.77));
  const uFullRes = uniform(new Vector2(1280, 720));

  // The middle of the depth pixel that holds `at`. A half-size pixel's own middle falls exactly between two depth pixels: which of them the chip then
  // read flipped every few dozen rows, the depth no longer belonged to the place it was turned into, and grey lines ran across the ground and the aircraft.
  // So every depth is read at, and turned back into a place with, the middle of the pixel it came from.
  const pixelMid = (at: TslVal): TslVal => floor(clamp(at, 0.001, 0.999).mul(uFullRes)).add(0.5).div(uFullRes);

  const fragFn = Fn(() => {
    const out = vec4(1.0, 1.0, 1.0, 1.0).toVar();
    const uv0 = pixelMid(viewportUV.add(vec2(0.25).div(uFullRes))).toVar();
    const d0 = tDepth.sample(uv0).r.toVar();

    If(isNearerThan(d0, 2e-5), () => {
      const pInv = uProjInv as unknown as TslVal;
      const proj = uProj as unknown as TslVal;
      const posV = getViewPosition(uv0, d0, pInv).toVar();
      const viewDist = length(posV).toVar();

      If(viewDist.lessThan(1450.0), () => {
        const px = vec2(1.0).div(max(uFullRes, vec2(2.0))).toVar();
        const uvL = clamp(uv0.sub(vec2(px.x, 0.0)), 0.001, 0.999);
        const uvR = clamp(uv0.add(vec2(px.x, 0.0)), 0.001, 0.999);
        const uvU = clamp(uv0.sub(vec2(0.0, px.y)), 0.001, 0.999);
        const uvD = clamp(uv0.add(vec2(0.0, px.y)), 0.001, 0.999);

        const dL = tDepth.sample(uvL).r.toVar();
        const dR = tDepth.sample(uvR).r.toVar();
        const dU = tDepth.sample(uvU).r.toVar();
        const dD = tDepth.sample(uvD).r.toVar();

        const pL = getViewPosition(uvL, dL, pInv);
        const pR = getViewPosition(uvR, dR, pInv);
        const pU = getViewPosition(uvU, dU, pInv);
        const pD = getViewPosition(uvD, dD, pInv);

        const dpdx = abs(dL.sub(d0)).lessThan(abs(dR.sub(d0))).select(posV.sub(pL), pR.sub(posV)).toVar();
        const dpdy = abs(dD.sub(d0)).lessThan(abs(dU.sub(d0))).select(posV.sub(pD), pU.sub(posV)).toVar();
        const nCross = cross(dpdx, dpdy);
        const nRaw = nCross.div(max(length(nCross), 1e-6)).toVar();
        const nrmV = dot(nRaw, posV.negate()).lessThan(0.0).select(nRaw.negate(), nRaw).toVar();

        const j1 = ignNode(viewportCoordinate.xy).toVar();
        const j2 = ignNode(viewportCoordinate.xy.add(vec2(17.3, 31.7))).toVar();

        // 1. Half-res Horizon GTAO (4 directions x 2 radial steps)
        const worldRad = clamp(viewDist.mul(0.055), 0.65, 7.5).toVar();
        const projEdge = getScreenPosition(posV.add(vec3(worldRad, 0.0, 0.0)), proj);
        const uvRadX = clamp(abs(projEdge.x.sub(uv0.x)), 0.004, 0.055).toVar();
        const uvRad = vec2(uvRadX, uvRadX.mul(uAoParams.w)).toVar();

        const aoSum = float(0.0).toVar();
        Loop(4, ({ i: dIdx }) => {
          const ang = float(dIdx).add(j1).mul(Math.PI * 0.5);
          const dir2 = vec2(ang.cos(), ang.sin()).toVar();
          Loop(2, ({ i: sIdx }) => {
            const r = float(sIdx).add(0.35).add(j2.mul(0.30)).mul(0.5);
            const suv = pixelMid(uv0.add(dir2.mul(uvRad).mul(r))).toVar();
            const sd = tDepth.sample(suv).r;
            const sPos = getViewPosition(suv, sd, pInv);
            const diff = sPos.sub(posV).toVar();
            const dist2 = max(dot(diff, diff), 1e-4).toVar();
            const hor = dot(diff, nrmV).div(sqrt(dist2));
            const falloff = clamp(float(1.0).sub(dist2.div(worldRad.mul(worldRad).mul(1.8))), 0.0, 1.0);
            aoSum.addAssign(smoothstep(0.14, 0.85, hor).mul(falloff));
          });
        });

        const aoRaw = clamp(float(1.0).sub(aoSum.div(8.0).mul(1.45)), 0.18, 1.0);
        const aoFade = float(1.0).sub(smoothstep(450.0, 1200.0, viewDist));
        const ao = mix(float(1.0), aoRaw, uAoParams.x.mul(aoFade)).toVar();
        const noV = max(dot(nrmV, posV.negate().div(max(viewDist, 1e-4))), 0.0);
        const specOcc = clamp(pow(ao, float(1.0).add(float(1.25).mul(float(1.0).sub(noV)))), 0.10, 1.0).toVar();

        // 2. Screen-space contact shadows (6 IGN-jittered depth-buffer march steps along sun direction)
        const cs = float(1.0).toVar();
        const sunDot = dot(nrmV, uSunViewDir).toVar();
        If(uAoParams.y.mul(uAoParams.z).greaterThan(0.01).and(sunDot.greaterThan(0.04)).and(viewDist.lessThan(1050.0)), () => {
          const rayLen = clamp(viewDist.mul(0.032), 0.45, 5.5).toVar();
          const thickMin = float(0.025).add(viewDist.mul(0.0012)).toVar();
          const thickMax = clamp(viewDist.mul(0.018), 0.18, 2.2).toVar();
          const rayStart = posV.add(nrmV.mul(clamp(viewDist.mul(0.0035), 0.02, 0.35))).toVar();
          const hit = float(0.0).toVar();

          Loop(6, ({ i }) => {
            const stepT = float(i).add(0.25).add(j2.mul(0.65)).div(6.0);
            const mPos = rayStart.add(uSunViewDir.mul(rayLen.mul(stepT))).toVar();
            const mUv = getScreenPosition(mPos, proj).toVar();
            const inBounds = mUv.x.greaterThan(0.002).and(mUv.x.lessThan(0.998)).and(mUv.y.greaterThan(0.002)).and(mUv.y.lessThan(0.998));
            If(inBounds, () => {
              const sUv = pixelMid(mUv).toVar();
              const md = tDepth.sample(sUv).r;
              const sV = getViewPosition(sUv, md, pInv).toVar();
              // Only something standing out of this surface can shade it: seen at a flat angle, one pixel of the surface itself is metres deep.
              const above = dot(sV.sub(posV), nrmV);
              const dz = sV.z.sub(mPos.z).toVar();
              const sHit = smoothstep(thickMin, thickMin.mul(2.4), dz).mul(float(1.0).sub(smoothstep(thickMax.mul(0.65), thickMax, dz)));
              hit.assign(max(hit, sHit.mul(smoothstep(thickMin.mul(0.35), thickMin, above))));
            });
          });

          const csFade = float(1.0).sub(smoothstep(380.0, 1050.0, viewDist));
          cs.assign(float(1.0).sub(hit.mul(uAoParams.y).mul(uAoParams.z).mul(csFade)));
        });

        out.assign(vec4(ao, cs, clamp(viewDist.div(1500.0), 0.0, 1.0), specOcc));
      });
    });

    return out;
  });

  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.blending = NoBlending;
  mat.fragmentNode = fragFn();
  return { mat, uProj, uProjInv, uSunViewDir, uAoParams, uFullRes };
}

function makeAoBlurMaterial(): {
  mat: NodeMaterial;
  tSrc: ReturnType<typeof texture>;
  uBlurDir: ReturnType<typeof uniform<Vector2>>;
} {
  const tSrc = uniformTexture(DUMMY_WHITE);
  const uBlurDir = uniform(new Vector2(1 / 640, 0));

  const fragFn = Fn(() => {
    const uv0 = clamp(viewportUV, 0.001, 0.999).toVar();
    const center = texSampleLod(tSrc, uv0, 0.0).toVar();
    const acc = vec3(center.r, center.g, center.a).mul(0.32).toVar();
    const wSum = float(0.32).toVar();

    for (const [off, wt] of [
      [-2.0, 0.12],
      [-1.0, 0.22],
      [1.0, 0.22],
      [2.0, 0.12],
    ] as const) {
      const s = texSampleLod(tSrc, clamp(uv0.add(uBlurDir.mul(off)), 0.001, 0.999), 0.0).toVar();
      const dz = s.b.sub(center.b).mul(140.0);
      const w = exp(dz.mul(dz).negate()).mul(wt);
      acc.addAssign(vec3(s.r, s.g, s.a).mul(w));
      wSum.addAssign(w);
    }

    const blurred = acc.div(max(wSum, float(1e-4))).toVar();
    return vec4(blurred.x, blurred.y, center.b, blurred.z);
  });

  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.blending = NoBlending;
  mat.fragmentNode = fragFn();
  return { mat, tSrc, uBlurDir };
}

function makeDownMaterial(eyeGain: TslVal | null): {
  mat: NodeMaterial;
  tSrc: ReturnType<typeof texture>;
  uTexel: ReturnType<typeof uniform<Vector2>>;
} {
  const tSrc = uniformTexture(DUMMY_BLACK);
  const uTexel = uniform(new Vector2(1 / 640, 1 / 360));
  const first = eyeGain !== null;
  let cut: TslVal = float(BLOOM_THRESHOLD);
  let knee: TslVal = float(BLOOM_KNEE);

  const tap = (ox: number, oy: number): TslVal => {
    const c = safeRgb(texSampleLod(tSrc, clamp(viewportUV.add(vec2(ox, oy).mul(uTexel)), 0.001, 0.999), 0.0).rgb, 64.0).toVar();
    if (first) {
      const b = max(c.r, max(c.g, c.b));
      const soft = clamp(b.sub(cut).add(knee), 0.0, knee.mul(2.0));
      const softSq = soft.mul(soft).div(knee.mul(4.0).add(1e-4));
      c.mulAssign(max(softSq, b.sub(cut)).div(max(b, 1e-4)));
    }
    return safeRgb(c, first ? 12.0 : 64.0);
  };

  const fragFn = Fn(() => {
    if (eyeGain) {
      const gain = max(eyeGain, 0.05).toVar();
      cut = float(BLOOM_THRESHOLD).div(gain).toVar();
      knee = float(BLOOM_KNEE).div(gain).toVar();
    }
    const a = tap(-2.0, 2.0);
    const b = tap(0.0, 2.0);
    const c = tap(2.0, 2.0);
    const d = tap(-2.0, 0.0);
    const e = tap(0.0, 0.0);
    const f = tap(2.0, 0.0);
    const g = tap(-2.0, -2.0);
    const h = tap(0.0, -2.0);
    const i = tap(2.0, -2.0);
    const j = tap(-1.0, 1.0);
    const k = tap(1.0, 1.0);
    const l = tap(-1.0, -1.0);
    const m = tap(1.0, -1.0);

    const g0 = a.add(b).add(d).add(e).mul(0.25);
    const g1 = b.add(c).add(e).add(f).mul(0.25);
    const g2 = d.add(e).add(g).add(h).mul(0.25);
    const g3 = e.add(f).add(h).add(i).mul(0.25);
    const g4 = j.add(k).add(l).add(m).mul(0.25);

    if (first) {
      const w0 = float(0.125).div(float(1.0).add(lumNode(g0)));
      const w1 = float(0.125).div(float(1.0).add(lumNode(g1)));
      const w2 = float(0.125).div(float(1.0).add(lumNode(g2)));
      const w3 = float(0.125).div(float(1.0).add(lumNode(g3)));
      const w4 = float(0.5).div(float(1.0).add(lumNode(g4)));
      const outRgb = g0.mul(w0).add(g1.mul(w1)).add(g2.mul(w2)).add(g3.mul(w3)).add(g4.mul(w4)).div(max(w0.add(w1).add(w2).add(w3).add(w4), 1e-4)).toVar();
      // Subtle horizontal anamorphic optical streak strictly on super-HDR sources (> 2.2 linear HDR: flares, reheat, sun)
      const hStreak = (ox: number): TslVal => {
        const s = safeRgb(texSampleLod(tSrc, clamp(viewportUV.add(vec2(ox, 0.0).mul(uTexel)), 0.001, 0.999), 0.0).rgb, 12.0);
        const sb = max(s.r, max(s.g, s.b));
        return s.mul(smoothstep(2.2, 5.5, sb));
      };
      const anam = hStreak(-5.0).mul(0.16).add(hStreak(-2.5).mul(0.28)).add(hStreak(2.5).mul(0.28)).add(hStreak(5.0).mul(0.16));
      outRgb.addAssign(anam.mul(vec3(0.82, 0.92, 1.15)).mul(0.32));
      return vec4(safeRgb(outRgb, 24.0), 1.0);
    }
    return vec4(g0.mul(0.125).add(g1.mul(0.125)).add(g2.mul(0.125)).add(g3.mul(0.125)).add(g4.mul(0.5)), 1.0);
  });

  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.blending = NoBlending;
  mat.fragmentNode = fragFn();
  return { mat, tSrc, uTexel };
}

function makeUpMaterial(): {
  mat: NodeMaterial;
  tSrc: ReturnType<typeof texture>;
  uTexel: ReturnType<typeof uniform<Vector2>>;
} {
  const tSrc = uniformTexture(DUMMY_BLACK);
  const uTexel = uniform(new Vector2(1 / 320, 1 / 180));
  const uWeight = uniform(1.0);

  const sampleOff = (ox: number, oy: number): TslVal =>
    safeRgb(texSampleLod(tSrc, clamp(viewportUV.add(vec2(ox, oy).mul(uTexel)), 0.001, 0.999), 0.0).rgb, 64.0);

  const fragFn = Fn(() => {
    const s = sampleOff(-1, 1).add(sampleOff(1, 1)).add(sampleOff(-1, -1)).add(sampleOff(1, -1));
    const t = sampleOff(0, 1).add(sampleOff(0, -1)).add(sampleOff(-1, 0)).add(sampleOff(1, 0));
    const c = sampleOff(0, 0);
    return vec4(s.add(t.mul(2.0)).add(c.mul(4.0)).mul(1.0 / 16.0).mul(uWeight), 1.0);
  });

  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.blending = AdditiveBlending;
  mat.fragmentNode = fragFn();
  return { mat, tSrc, uTexel };
}

/**
 * High-dynamic-range scene target, engine heat-haze distortion, Karis selective bloom,
 * optical sun corona, Khronos AgX filmic tone mapping, and CAS crispness.
 */
export class PostFx {
  readonly options: PostOptions;
  /** Brightness multiplier applied before AgX / highlight shoulder. */
  exposure = 1;
  private readonly renderer: WebGPURenderer;
  /** The world is drawn into this one, at `renderScale` of the screen's size. */
  private readonly sceneTarget: RenderTarget;
  /** The finished full-size picture when the world is drawn smaller (null otherwise: `sceneTarget` is then the picture). The cockpit is drawn into it at full size. */
  private fullTarget: RenderTarget | null = null;
  private renderScale = 1;
  /** True between endWorld and finish: drawing goes to the full-size picture. */
  private worldDone = false;
  private builtScale = 0;
  private levels: RenderTarget[] = [];
  /** The drawing size the size-dependent targets were last built for. */
  private builtW = 0;
  private builtH = 0;
  private aoRawRT: RenderTarget | null = null;
  private aoBlurHRT: RenderTarget | null = null;
  private aoBlurRT: RenderTarget | null = null;
  private readonly quad: QuadMesh;

  private readonly aoContact: ReturnType<typeof makeAoContactMaterial>;
  private readonly aoBlur: ReturnType<typeof makeAoBlurMaterial>;
  private readonly downFirst: { mat: NodeMaterial; tSrc: ReturnType<typeof texture>; uTexel: ReturnType<typeof uniform<Vector2>> };
  private readonly down: { mat: NodeMaterial; tSrc: ReturnType<typeof texture>; uTexel: ReturnType<typeof uniform<Vector2>> };
  private readonly up: { mat: NodeMaterial; tSrc: ReturnType<typeof texture>; uTexel: ReturnType<typeof uniform<Vector2>> };
  private readonly clearCover: NodeMaterial;
  private readonly compositeMat: NodeMaterial;

  private readonly tScene = uniformTexture(DUMMY_BLACK);
  private readonly tDepth: ReturnType<typeof texture>;
  private readonly tAo = uniformTexture(DUMMY_WHITE);
  private readonly tBloom = uniformTexture(DUMMY_BLACK);
  private readonly uAoOn = uniform(1);
  private readonly uBloomOn = uniform(1);
  private readonly uBloom = uniform(0.35);
  private readonly uCover = uniform(0);
  private readonly uExposure = uniform(1);
  private readonly uShoulder = uniform(SHOULDER_START);
  private readonly uRes = uniform(new Vector2(2, 2));
  private readonly uTime = uniform(0);
  private readonly uSunGlare = uniform(new Vector4(0.5, 0.5, 0, 1.77));
  private readonly uSunColor = uniform(new Color(1, 0.88, 0.65));
  private readonly uCloudVeil = uniform(new Vector4(0.8, 0.84, 0.9, 0.0));
  private readonly uHazeOn = uniform(1);
  private readonly uHazeCount = uniform(0);
  private readonly hazeVecA = Array.from({ length: HAZE_MAX }, () => new Vector4());
  private readonly hazeVecB = Array.from({ length: HAZE_MAX }, () => new Vector4());
  private readonly uHazeA = uniformArray(this.hazeVecA, 'vec4');
  private readonly uHazeB = uniformArray(this.hazeVecB, 'vec4');
  private readonly uDynCount = uniform(0);
  private readonly dynPosVec = Array.from({ length: DYN_LIGHT_MAX }, () => new Vector4());
  private readonly dynColVec = Array.from({ length: DYN_LIGHT_MAX }, () => new Vector4());
  private readonly uDynPos = uniformArray(this.dynPosVec, 'vec4');
  private readonly uDynCol = uniformArray(this.dynColVec, 'vec4');
  private readonly uCamWorldMat = uniform(new Matrix4());
  private readonly uCurrToPrevView = uniform(new Matrix4());
  private readonly uPrevProj = uniform(new Matrix4());
  private readonly uCamWorld = uniform(new Vector3());
  private readonly uMotionBlur = uniform(0);
  private readonly prevWorldInv = new Matrix4();
  private readonly prevProj = new Matrix4();
  private readonly prevCamPos = new Vector3();
  private havePrevCam = false;

  private readonly size = new Vector2();
  private readonly tmpDir = new Vector3();
  private glowKept = false;
  private aoKept = false;
  private readonly taa: TemporalAA;
  private readonly air: AirLight;
  private airFrame: Omit<AirLightFrame, 'camera'> | null = null;
  private wingVapour: WingVapour | null = null;
  private flames: ReheatFlames | null = null;
  private readonly seaRefl: SeaReflection;
  private readonly autoExp: AutoExposure;
  private readonly tGain = uniformTexture(DUMMY_WHITE);
  private readonly uAutoOn = uniform(1);
  private frameDt = 0.016;

  private constructor(renderer: WebGPURenderer, options: PostOptions) {
    this.renderer = renderer;
    this.options = { ...options };
    const aoCfg = aoSettingsForQuality(options.aoQuality);
    this.uAoOn.value = aoCfg.enabled ? 1 : 0;
    this.uBloomOn.value = options.bloom ? 1 : 0;
    this.uBloom.value = options.bloomStrength;
    this.uHazeOn.value = options.haze ? 1 : 0;

    this.sceneTarget = new RenderTarget(4, 4, {
      type: HalfFloatType,
      format: RGBAFormat,
      samples: options.samples,
      depthBuffer: true,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    });
    const depthTex = new DepthTexture(4, 4);
    depthTex.format = DepthFormat;
    depthTex.type = depthDir.reversed ? FloatType : UnsignedIntType; // counted backwards it only helps as a floating-point number
    depthTex.minFilter = NearestFilter;
    depthTex.magFilter = NearestFilter;
    depthTex.generateMipmaps = false;
    this.sceneTarget.depthTexture = depthTex;
    this.sceneTarget.resolveDepthBuffer = true;
    this.tDepth = texture(depthTex);

    this.aoContact = makeAoContactMaterial(this.tDepth);
    this.aoContact.uAoParams.value.set(aoCfg.aoStrength, aoCfg.contactStrength, 1.0, 1.77);
    this.aoBlur = makeAoBlurMaterial();
    this.downFirst = makeDownMaterial(mix(float(BLOOM_GAIN_FIXED), texSampleLod(this.tGain, vec2(0.5, 0.5), 0.0).r, this.uAutoOn));
    this.down = makeDownMaterial(null);
    this.up = makeUpMaterial();

    this.clearCover = new NodeMaterial();
    this.clearCover.depthTest = false;
    this.clearCover.depthWrite = false;
    this.clearCover.fog = false;
    this.clearCover.toneMapped = false;
    this.clearCover.blending = CustomBlending;
    this.clearCover.blendSrc = ZeroFactor;
    this.clearCover.blendDst = OneFactor;
    this.clearCover.blendSrcAlpha = ZeroFactor;
    this.clearCover.blendDstAlpha = ZeroFactor;
    this.clearCover.fragmentNode = Fn(() => vec4(0.0, 0.0, 0.0, 0.0))();

    const compHash = (p: TslVal): TslVal => fract(dot(p, vec2(12.9898, 78.233)).sin().mul(43758.5453));
    const compVnoise = (p: TslVal): TslVal => {
      const i = floor(p);
      const fr = fract(p);
      const u = fr.mul(fr).mul(float(3.0).sub(fr.mul(2.0)));
      return mix(
        mix(compHash(i), compHash(i.add(vec2(1.0, 0.0))), u.x),
        mix(compHash(i.add(vec2(0.0, 1.0))), compHash(i.add(vec2(1.0, 1.0))), u.x),
        u.y,
      );
    };

    const compFn = Fn(() => {
      // viewportUV has (0,0) top-left; convert bottom-left uv for heatHaze & sunGlare screen coords
      const sampUv = viewportUV.toVar();
      const glUv = vec2(viewportUV.x, float(1.0).sub(viewportUV.y));
      const hazed = float(0.0).toVar();
      const dCenter = this.tDepth.sample(viewportUV).r.toVar();

      If(this.uHazeOn.greaterThan(0.5).and(this.uHazeCount.greaterThan(0.5)), () => {
        const pxGl = glUv.mul(this.uRes);
        const shift = vec2(0.0).toVar();
        const cnt = int(this.uHazeCount);
        Loop(HAZE_MAX, ({ i: idx }) => {
          const iNode = int(idx);
          If(iNode.lessThan(cnt), () => {
            const A = this.uHazeA.element(iNode);
            const B = this.uHazeB.element(iNode);
            const ab = A.zw.sub(A.xy);
            const abLen = max(length(ab), 1.0);
            const ap = pxGl.sub(A.xy);
            const t = clamp(dot(ap, ab).div(abLen.mul(abLen)), 0.0, 1.0);
            const r = mix(B.x, B.y, t);
            const d = length(ap.sub(ab.mul(t)));
            const w = float(1.0).sub(smoothstep(0.35, 1.0, d.div(r))).mul(float(1.0).sub(t)).mul(smoothstep(0.0, 0.12, t));
            If(w.greaterThan(0.0), () => {
              const across = ap.x.mul(ab.y).sub(ap.y.mul(ab.x)).div(abLen);
              const q = vec2(t.mul(abLen).div(r.mul(1.6)), across.div(r.mul(1.6))).mul(1.4).sub(vec2(this.uTime.mul(2.2), 0.0));
              const nz = vec2(compVnoise(q), compVnoise(q.add(vec2(31.7, 17.3)))).sub(0.5);
              shift.addAssign(nz.mul(2.0).mul(B.z).mul(w));
            });
          });
        });
        If(dot(shift, shift).greaterThan(1e-4), () => {
          const nextUv = clamp(sampUv.add(vec2(shift.x.div(this.uRes.x), shift.y.negate().div(this.uRes.y))), 0.001, 0.999).toVar();
          const dShift = this.tDepth.sample(nextUv).r;
          // Depth-gate: block heat haze from pulling foreground wing/tail pixels across background sky or runway
          const sameLayer = abs(dShift.sub(dCenter)).lessThan(0.008).or(min(usualDepth(dShift), usualDepth(dCenter)).greaterThan(0.995));
          If(sameLayer, () => {
            sampUv.assign(nextUv);
            hazed.assign(1.0);
          });
        });
      });

      const scene = texSampleLod(this.tScene, sampUv, 0.0);
      const c = safeRgb(scene.rgb, 65000.0).toVar();
      const gate = float(1.0).sub(this.uCover.mul(clamp(scene.a, 0.0, 1.0))).toVar();

      // Reconstruct view & world position once for velocity motion blur + deferred dynamic point lights
      const pInv = this.aoContact.uProjInv as unknown as TslVal;
      const posV = getViewPosition(viewportUV, dCenter, pInv).toVar();
      const isGeom = isNearerThan(dCenter, 5e-5).toVar();

      // Screen-space directional velocity motion blur in HDR linear space (clamped 1.5..10 px, sky & cockpit excluded)
      If(this.uMotionBlur.greaterThan(0.01).and(isGeom).and(gate.greaterThan(0.5)), () => {
        const prevPosV = this.uCurrToPrevView.mul(vec4(posV, 1.0)).xyz;
        const prevUv = getScreenPosition(prevPosV, this.uPrevProj as unknown as TslVal);
        const velUv = viewportUV.sub(prevUv).toVar();
        const velPx = length(velUv.mul(this.uRes)).toVar();
        If(velPx.greaterThan(1.5), () => {
          const clampRatio = min(velPx, 10.0).div(velPx);
          const stepUv = velUv.mul(clampRatio).mul(this.uMotionBlur).mul(0.55);
          const mbJ = ignNode(viewportCoordinate.xy).sub(0.5).mul(0.35);
          const mbAcc = c.toVar();
          for (const fOff of [-0.75, -0.25, 0.25, 0.75] as const) {
            const tapUv = clamp(sampUv.add(stepUv.mul(float(fOff).add(mbJ))), 0.001, 0.999);
            mbAcc.addAssign(texSampleLod(this.tScene, tapUv, 0.0).rgb);
          }
          c.assign(mix(c, mbAcc.mul(0.2), this.uMotionBlur.mul(0.65).mul(gate)));
        });
      });

      // Subtle Contrast-Adaptive Sharpening (CAS)
      If(hazed.lessThan(0.5), () => {
        const px = vec2(1.0).div(max(this.uRes, vec2(1.0)));
        const nN = safeRgb(texSampleLod(this.tScene, clamp(sampUv.add(vec2(0.0, px.y)), 0.001, 0.999), 0.0).rgb, 65000.0);
        const nS = safeRgb(texSampleLod(this.tScene, clamp(sampUv.sub(vec2(0.0, px.y)), 0.001, 0.999), 0.0).rgb, 65000.0);
        const nE = safeRgb(texSampleLod(this.tScene, clamp(sampUv.add(vec2(px.x, 0.0)), 0.001, 0.999), 0.0).rgb, 65000.0);
        const nW = safeRgb(texSampleLod(this.tScene, clamp(sampUv.sub(vec2(px.x, 0.0)), 0.001, 0.999), 0.0).rgb, 65000.0);
        const mn = min(c, min(min(nN, nS), min(nE, nW)));
        const mx = max(c, max(max(nN, nS), max(nE, nW)));
        const amp = clamp(min(mn, vec3(2.0).sub(mx)).div(max(mx, vec3(1e-4))), 0.0, 1.0);
        const w = float(-0.18).mul(sqrt(max(max(amp.r, max(amp.g, amp.b)), 0.0)));
        c.assign(max(c.add(nN.add(nS).add(nE).add(nW).mul(w)).div(max(float(1.0).add(w.mul(4.0)), 0.1)), vec3(0.0)));
      });

      // Subtle radial canopy-edge chromatic dispersion (zero displacement inside central HUD zone)
      const centeredUv = viewportUV.sub(0.5);
      const caEdge = smoothstep(0.32, 0.72, length(centeredUv)).mul(gate).mul(float(1.0).sub(hazed));
      If(caEdge.greaterThan(0.01), () => {
        const caShift = centeredUv.mul(caEdge.mul(0.0018));
        const rEdge = texSampleLod(this.tScene, clamp(sampUv.add(caShift), 0.001, 0.999), 0.0).r;
        const bEdge = texSampleLod(this.tScene, clamp(sampUv.sub(caShift), 0.001, 0.999), 0.0).b;
        c.r.assign(mix(c.r, rEdge, 0.65));
        c.b.assign(mix(c.b, bEdge, 0.65));
      });

      // Deferred depth-reconstructed ground/sea light pools (reheat flame, flares, ordnance bursts)
      If(this.uDynCount.greaterThan(0.5).and(gate.greaterThan(0.05)), () => {
        const surfW = (this.uCamWorldMat as unknown as TslVal).mul(vec4(posV, 1.0)).xyz.toVar();
        const rayW = normalize(surfW.sub(this.uCamWorld)).toVar();
        const seaHit = isGeom.not().and(rayW.y.lessThan(-0.002)).and(this.uCamWorld.y.greaterThan(0.0));
        const seaT = this.uCamWorld.y.negate().div(min(rayW.y, float(-0.002)));
        const validSurf = isGeom.or(seaHit.and(seaT.lessThan(4000.0)));
        If(validSurf, () => {
          If(seaHit, () => {
            surfW.assign(this.uCamWorld.add(rayW.mul(seaT)));
          });
          const dynLight = vec3(0.0).toVar();
          const dCnt = int(this.uDynCount);
          Loop(DYN_LIGHT_MAX, ({ i: idx }) => {
            const iNode = int(idx);
            If(iNode.lessThan(dCnt), () => {
              const pData = this.uDynPos.element(iNode);
              const cData = this.uDynCol.element(iNode);
              const dl = pData.xyz.sub(surfW);
              const d2 = dot(dl, dl);
              const rRatio = clamp(d2.mul(pData.w), 0.0, 1.0);
              const win = float(1.0).sub(rRatio.mul(rRatio));
              const atten = win.mul(win).div(d2.add(42.0));
              const elevFactor = mix(0.32, 1.0, clamp(dl.y.div(sqrt(d2.add(0.25))).add(0.25), 0.0, 1.0));
              dynLight.addAssign(cData.rgb.mul(atten.mul(elevFactor)));
            });
          });
          const albedoMod = mix(vec3(0.22), min(c.mul(1.8), vec3(0.95)), 0.72);
          c.addAssign(min(dynLight.mul(albedoMod), vec3(1.65)).mul(gate));
        });
      });

      c.mulAssign(this.uExposure.mul(1.12).mul(mix(float(1.0), texSampleLod(this.tGain, vec2(0.5, 0.5), 0.0).r, this.uAutoOn)));

      If(this.uAoOn.greaterThan(0.5), () => {
        const aoSample = texSampleLod(this.tAo, viewportUV, 0.0).toVar();
        const aoMult = mix(float(1.0), aoSample.r, gate);
        const csMult = mix(float(1.0), aoSample.g, gate);
        const specOcc = mix(float(1.0), aoSample.a, gate);
        // Jimenez multi-bounce colored AO: approximates indirect light bounces inside snow, airframe & cockpit creases
        const alb = clamp(c, vec3(0.0), vec3(1.0)).toVar();
        const aCoef = alb.mul(2.0404).sub(0.3324);
        const bCoef = alb.mul(-4.7951).add(0.6417);
        const cCoef = alb.mul(2.7552).add(0.6903);
        const multiBounce = clamp(aCoef.mul(aoMult).add(bCoef).mul(aoMult).add(cCoef).mul(aoMult), vec3(0.0), vec3(1.0));
        const hiMask = smoothstep(0.35, 1.4, lumNode(c));
        const occFactor = mix(multiBounce, vec3(aoMult.mul(specOcc)), hiMask.mul(0.55));
        c.mulAssign(occFactor.mul(csMult));
        c.mulAssign(mix(vec3(0.88, 0.93, 1.02), vec3(1.0), csMult));
      });

      If(this.uBloomOn.greaterThan(0.5), () => {
        c.addAssign(safeRgb(texSampleLod(this.tBloom, viewportUV, 0.0).rgb, 32.0).mul(this.uBloom).mul(gate));
      });

      If(this.uSunGlare.z.greaterThan(0.002), () => {
        const sd = glUv.sub(this.uSunGlare.xy);
        const sdAsp = vec2(sd.x.mul(this.uSunGlare.w), sd.y);
        const sunR = length(sdAsp);
        const corona = exp(sunR.negate().mul(3.4)).mul(0.22).add(exp(sunR.negate().mul(11.0)).mul(0.18));
        const streak = exp(abs(sd.y).negate().mul(32.0)).mul(exp(abs(sd.x).negate().mul(2.4))).mul(0.20);
        const ghostD = glUv.sub(vec2(1.0).sub(this.uSunGlare.xy)).mul(vec2(this.uSunGlare.w, 1.0));
        const gRing = length(ghostD).sub(0.11).mul(26.0);
        const ghost = exp(gRing.mul(gRing).negate()).mul(0.045);
        c.addAssign(vec3(this.uSunColor).mul(corona.add(streak).add(ghost)).mul(this.uSunGlare.z).mul(gate));
      });

      // Soft cloud-interior milk-out veil (gated so cockpit instruments stay sharp inside dense cloud)
      c.assign(safeRgb(mix(c, this.uCloudVeil.xyz, this.uCloudVeil.w.mul(gate)), 65000.0));

      // Khronos AgX filmic tone mapping with restrained soft highlight shoulder
      const room = float(1.0).sub(this.uShoulder);
      const over = max(c.sub(this.uShoulder), 0.0);
      const shouldered = min(c, vec3(this.uShoulder)).add(room.mul(float(1.0).sub(exp(over.negate().div(room)))));
      const agx = agxToneMapping(c, float(1.0));
      c.assign(mix(shouldered, agx, 0.92));

      // Restrained filmic S-curve contrast + Cold War North Atlantic temperature grade
      c.assign(mix(c, c.mul(c).mul(float(3.0).sub(c.mul(2.0))), 0.08));
      const luma = lumNode(c);
      c.assign(mix(vec3(luma), c, 1.13));
      c.mulAssign(mix(vec3(0.935, 0.975, 1.045), vec3(1.035, 1.005, 0.965), smoothstep(0.12, 0.72, luma)));

      // Shadow-weighted temporal film grain + soft optical vignette + 1/255 dithering
      const centered = viewportUV.mul(2.0).sub(1.0);
      c.mulAssign(float(1.0).sub(dot(centered, centered).mul(0.055)));
      // The picture is brightened in its dark parts after this, and the grain with it: added as is, it drew a weave of dots over dark water. So it shrinks
      // with the light here, to be equally faint everywhere on the screen. And it is random, not a regular pattern.
      const evenOut = pow(luma.max(0.0).add(0.0005), 0.58).mul(2.4);
      const grainT = floor(fract(this.uTime.mul(0.37)).mul(97.0));
      const grainN = compHash(fract(floor(viewportCoordinate.xy).div(1024.0)).mul(1024.0).add(vec2(grainT, grainT.mul(3.0)))).sub(0.5);
      c.addAssign(grainN.mul(0.0075).mul(evenOut));
      c.assign(clamp(c.add(ignNode(viewportCoordinate.xy).sub(0.5).div(255.0).mul(evenOut)), 0.0, 1.0));
      return vec4(c, 1.0);
    });

    this.compositeMat = new NodeMaterial();
    this.compositeMat.depthTest = false;
    this.compositeMat.depthWrite = false;
    this.compositeMat.fog = false;
    this.compositeMat.toneMapped = false;
    this.compositeMat.blending = NoBlending;
    this.compositeMat.fragmentNode = compFn();

    this.quad = new QuadMesh(this.downFirst.mat);
    this.taa = new TemporalAA(this.tDepth, (m, t) => this.draw(m, t));
    this.air = new AirLight(this.tDepth, (m, t) => this.draw(m, t));
    this.autoExp = new AutoExposure((m, t) => this.draw(m, t));
    this.seaRefl = new SeaReflection((m, t) => this.draw(m, t));
    this.seaRefl.setEnabled(options.seaReflections);
    this.uAutoOn.value = options.autoExposure ? 1 : 0;
    this.setRenderScale(options.renderScale);
    this.resize();
  }

  /** Returns null if HDR target creation fails on this device. */
  static create(renderer: WebGPURenderer, options: Partial<PostOptions> = {}): PostFx | null {
    try {
      const fx = new PostFx(renderer, { ...DEFAULT_POST, ...options });
      HDR_GAIN.value = HDR_GAIN_ON;
      atmoUniforms.hdrGain.value = HDR_GAIN_ON;
      return fx;
    } catch {
      return null;
    }
  }

  /** Set camera cloud-interior veil colour and density (0 in clear air .. ~0.84 inside dense cloud core). */
  setCloudVeil(color: Color, strength: number): void {
    this.uCloudVeil.value.set(color.r, color.g, color.b, Math.max(0, Math.min(0.86, strength)));
  }

  /** Toggle selective bloom live without recreating the post pipeline. */
  setBloom(enabled: boolean, strength = this.options.bloomStrength): void {
    this.options.bloom = enabled;
    this.options.bloomStrength = strength;
    this.uBloomOn.value = enabled ? 1 : 0;
    this.uBloom.value = strength;
    if (enabled !== (this.levels.length > 0)) this.resize();
  }

  /** Update half-res GTAO and screen-space contact shadow tier live without shader recompile. */
  setAoQuality(quality: AoQuality): void {
    this.options.aoQuality = quality;
    const cfg = aoSettingsForQuality(quality);
    this.uAoOn.value = cfg.enabled ? 1 : 0;
    this.aoContact.uAoParams.value.x = cfg.aoStrength;
    this.aoContact.uAoParams.value.y = cfg.contactStrength;
    if (cfg.enabled !== (this.aoRawRT !== null)) this.resize();
  }

  /** Set camera-velocity directional motion blur strength (0 off .. 1 full). */
  setMotionBlur(strength: number): void {
    this.uMotionBlur.value = Math.max(0, Math.min(1, strength));
  }

  /** Provide deferred world-space point lights for ground/ocean glow pools (reheat flame, flares, bursts). */
  setDynamicLights(lights: readonly DynamicLight[]): void {
    const n = Math.min(lights.length, DYN_LIGHT_MAX);
    this.uDynCount.value = n;
    for (let i = 0; i < n; i++) {
      const l = lights[i]!;
      const r = Math.max(l.radius, 1);
      this.dynPosVec[i]!.set(l.x, l.y, l.z, 1 / (r * r));
      this.dynColVec[i]!.set(l.r, l.g, l.b, r);
    }
  }

  /** Provide current camera projection & view-space sun vector for GTAO, contact shadows, motion blur, and dynamic lights. */
  setCameraAndSun(camera: PerspectiveCamera, sunDirWorld: Vector3, sunVisible: number): void {
    this.aoContact.uProj.value.copy(camera.projectionMatrix);
    this.aoContact.uProjInv.value.copy(camera.projectionMatrixInverse);
    this.uCamWorldMat.value.copy(camera.matrixWorld);
    camera.getWorldPosition(this.uCamWorld.value);
    const camCut = this.havePrevCam && this.uCamWorld.value.distanceToSquared(this.prevCamPos) > 400 * 400;
    if (this.havePrevCam && !camCut) {
      this.uCurrToPrevView.value.multiplyMatrices(this.prevWorldInv, camera.matrixWorld);
      this.uPrevProj.value.copy(this.prevProj);
    } else {
      this.uCurrToPrevView.value.identity();
      this.uPrevProj.value.copy(camera.projectionMatrix);
    }
    this.prevWorldInv.copy(camera.matrixWorldInverse);
    this.prevProj.copy(camera.projectionMatrix);
    this.prevCamPos.copy(this.uCamWorld.value);
    this.havePrevCam = true;

    this.tmpDir.copy(sunDirWorld).transformDirection(camera.matrixWorldInverse).normalize();
    this.aoContact.uSunViewDir.value.copy(this.tmpDir);
    const aspect = this.sceneTarget.width / Math.max(this.sceneTarget.height, 1);
    this.aoContact.uAoParams.value.z = Math.max(0, Math.min(1, sunVisible));
    this.aoContact.uAoParams.value.w = aspect;
  }

  /**
   * Match the screen's drawing size and the on/off state of the bloom and ambient-occlusion pictures (call after a renderer resize, a
   * resolution-scale change or a graphics setting). Only what actually changed is rebuilt: rebuilding everything on every call destroyed
   * pictures the GPU was still using, which froze the game when a setting was changed in flight. Replaced targets are retired, not destroyed.
   */
  resize(): void {
    this.renderer.getDrawingBufferSize(this.size);
    const outW = Math.max(this.size.x, 2);
    const outH = Math.max(this.size.y, 2);
    const scale = this.options.taa ? this.renderScale : 1; // only the frame blending can rebuild the full size
    const w = Math.max(Math.round(outW * scale), 2);
    const h = Math.max(Math.round(outH * scale), 2);
    const sizeChanged = outW !== this.builtW || outH !== this.builtH || scale !== this.builtScale;
    if (sizeChanged) {
      this.builtW = outW;
      this.builtH = outH;
      this.builtScale = scale;
      this.sceneTarget.setSize(w, h);
      retireTarget(this.fullTarget);
      this.fullTarget = scale < 1
        ? new RenderTarget(outW, outH, {
          type: HalfFloatType,
          format: RGBAFormat,
          samples: recommendedMsaaSamples(true, outW, outH),
          depthBuffer: true,
          minFilter: LinearFilter,
          magFilter: LinearFilter,
          generateMipmaps: false,
        })
        : null;
      this.taa.resize(w, h, outW, outH);
      this.air.resize(w, h);
      this.seaRefl.resize(w, h);
      renderScaleUniforms.mip.value = scale;
    }
    this.tScene.value = this.picture.texture;
    if (this.sceneTarget.depthTexture) this.tDepth.value = this.sceneTarget.depthTexture;
    this.aoContact.uFullRes.value.set(w, h);
    this.ensureAo(w, h, sizeChanged);
    this.ensureBloom(outW, outH, sizeChanged);
  }

  /** The finished picture: everything after the frame blending reads and draws here. */
  private get picture(): RenderTarget {
    return this.fullTarget ?? this.sceneTarget;
  }

  /** Draw the world at this share of the screen's width and height and rebuild the full size from earlier frames (needs temporal anti-aliasing). Call `resize` after it. */
  setRenderScale(scale: number): void {
    this.renderScale = Math.max(0.4, Math.min(1, scale));
  }

  /** Size the world is drawn at, in pixels. */
  get worldSize(): { w: number; h: number } {
    return { w: this.sceneTarget.width, h: this.sceneTarget.height };
  }

  /** Make the half-size occlusion pictures exist exactly when the quality asks for them, at the current size. */
  private ensureAo(w: number, h: number, sizeChanged: boolean): void {
    const want = aoSettingsForQuality(this.options.aoQuality).enabled;
    const have = this.aoRawRT !== null;
    if (have && want && !sizeChanged) return;
    if (!have && !want) return;
    this.tAo.value = DUMMY_WHITE;
    this.aoBlur.tSrc.value = DUMMY_WHITE;
    retireTarget(this.aoRawRT);
    retireTarget(this.aoBlurHRT);
    retireTarget(this.aoBlurRT);
    this.aoRawRT = null;
    this.aoBlurHRT = null;
    this.aoBlurRT = null;
    if (!want) return;
    const aw = Math.max(Math.floor(w / 2), 2);
    const ah = Math.max(Math.floor(h / 2), 2);
    const aoOpts = {
      type: UnsignedByteType,
      format: RGBAFormat,
      depthBuffer: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: false,
    };
    this.aoRawRT = new RenderTarget(aw, ah, aoOpts);
    this.aoBlurHRT = new RenderTarget(aw, ah, aoOpts);
    this.aoBlurRT = new RenderTarget(aw, ah, aoOpts);
    this.tAo.value = this.aoBlurRT.texture;
  }

  /** Make the bloom chain exist exactly when bloom is on, at the current size. */
  private ensureBloom(w: number, h: number, sizeChanged: boolean): void {
    const want = this.options.bloom;
    const have = this.levels.length > 0;
    if (have && want && !sizeChanged) return;
    if (!have && !want) return;
    this.tBloom.value = DUMMY_BLACK;
    this.downFirst.tSrc.value = DUMMY_BLACK;
    this.down.tSrc.value = DUMMY_BLACK;
    this.up.tSrc.value = DUMMY_BLACK;
    for (const l of this.levels) retireTarget(l);
    this.levels = [];
    if (!want) return;
    let lw = w;
    let lh = h;
    for (let i = 0; i < this.options.bloomLevels; i++) {
      lw = Math.max(Math.floor(lw / 2), 2);
      lh = Math.max(Math.floor(lh / 2), 2);
      this.levels.push(
        new RenderTarget(lw, lh, {
          type: HalfFloatType,
          format: RGBAFormat,
          depthBuffer: false,
          minFilter: LinearFilter,
          magFilter: LinearFilter,
          generateMipmaps: false,
        }),
      );
      if (lw <= 4 && lh <= 4) break;
    }
    if (this.levels.length > 0) this.tBloom.value = this.levels[0]!.texture;
  }

  setHaze(sources: readonly HazeSource[], timeS: number): void {
    if (!this.options.haze) return;
    const n = Math.min(sources.length, HAZE_MAX);
    for (let i = 0; i < n; i++) {
      const s = sources[i]!;
      this.hazeVecA[i]!.set(s.x0, s.y0, s.x1, s.y1);
      this.hazeVecB[i]!.set(s.r0, s.r1, s.amp, 0);
    }
    this.uHazeCount.value = n;
    this.uTime.value = timeS;
  }

  setSunGlare(uvX: number, uvY: number, strength: number, r = 1, g = 0.88, b = 0.65): void {
    const aspect = this.sceneTarget.width / Math.max(this.sceneTarget.height, 1);
    this.uSunGlare.value.set(uvX, uvY, Math.max(0, Math.min(1, strength)), aspect);
    this.uSunColor.value.setRGB(r, g, b);
  }

  /** Sun shafts, cliff mist and blowing snow (airLight.ts): the world picture's size is divided by this for them, 0 = off. They need temporal anti-aliasing. */
  setAirLight(divisor: number): void {
    this.air.setDivisor(divisor);
  }

  /** The wind, haze and average sun for this frame's sun shafts, mist and blowing snow. */
  setAirFrame(f: Omit<AirLightFrame, 'camera'>): void {
    this.airFrame = f;
  }

  /** The world's depth picture (always the same one). */
  get worldDepth(): DepthTexture {
    return this.sceneTarget.depthTexture!;
  }

  /** This frame's cloud distances, for the blending of frames (null without clouds). */
  setClouds(distances: Texture | null): void {
    this.taa.setClouds(distances);
  }

  /** The vapour round the player's aircraft, laid over the finished world. */
  setWingVapour(v: WingVapour | null): void {
    this.wingVapour = v;
  }

  /** The player's reheat flames, laid over the finished world. */
  setFlames(f: ReheatFlames | null): void {
    this.flames = f;
  }

  /** Turn temporal anti-aliasing on or off while running. */
  setTaa(on: boolean): void {
    if (this.options.taa === on) return;
    this.options.taa = on;
    this.taa.reset();
    this.resize();
  }

  /** The camera is nudged a fraction of a pixel for the world draw that follows (then `endWorld` puts it right and blends the frames). */
  beginWorld(camera: PerspectiveCamera): void {
    flushRetired();
    this.seaRefl.beginFrame(camera);
    if (this.options.taa) this.taa.jitter(camera);
  }

  /** Call straight after the world is drawn into the scene target: blends the frames, then measures how bright the picture is. */
  endWorld(camera: PerspectiveCamera): void {
    const auto = this.renderer.autoClear;
    this.renderer.autoClear = false;
    gpuSection('taa');
    if (this.options.taa && this.airFrame) {
      gpuSection('air');
      this.taa.restore(camera);
      this.air.render({ camera, ...this.airFrame });
      gpuSection('taa');
    }
    if (this.options.taa) this.taa.resolve(camera, this.sceneTarget, this.picture);
    this.worldDone = true;
    if (this.flames) {
      gpuSection('flames');
      this.flames.render(this.renderer, camera, this.worldDepth, this.sceneTarget.width, this.sceneTarget.height, (m) => this.draw(m, this.picture));
    }
    if (this.wingVapour) {
      gpuSection('vapour');
      this.wingVapour.render(this.renderer, camera, this.worldDepth, this.sceneTarget.width, this.sceneTarget.height, (m) => this.draw(m, this.picture));
    }
    gpuSection('sea-refl');
    this.seaRefl.capture(camera, this.picture.texture, this.sceneTarget.depthTexture);
    gpuSection('exposure');
    if (this.options.autoExposure) {
      this.autoExp.meter(this.picture.texture, this.exposure, this.frameDt);
      this.tGain.value = this.autoExp.gainTexture;
    }
    this.renderer.autoClear = auto;
  }

  /** Sea reflections on or off while running. */
  setSeaReflections(on: boolean): void {
    this.options.seaReflections = on;
    this.seaRefl.setEnabled(on);
  }

  /** For the check tools: show what each water pixel found in the sea-reflection lookup. */
  setSeaReflectionDebug(on: boolean): void {
    this.seaRefl.setDebug(on);
  }

  /** Water mirrors the clouds, so they must be drawn for it (skyMirror.ts). */
  get wantsSkyMirror(): boolean {
    return this.options.seaReflections;
  }

  /** For the check tools: whether the sea is using last frame's picture right now. */
  get seaReflectionsOn(): boolean {
    return this.seaRefl.isOn;
  }

  /** Eye adaptation on or off while running. */
  setAutoExposure(on: boolean): void {
    if (this.options.autoExposure === on) return;
    this.options.autoExposure = on;
    this.uAutoOn.value = on ? 1 : 0;
    this.autoExp.reset();
  }

  /** Change the eye-adaptation target or strength while running. */
  configureAutoExposure(s: Partial<import('./autoExposure').AutoExposureSettings>): void {
    this.autoExp.configure(s);
  }

  /** Seconds the last frame took (real time), for the speed of eye adaptation. */
  setFrameDt(dt: number): void {
    this.frameDt = dt;
  }

  /** For the check tools: the eye-adaptation gain and the measured average brightness of the last picture. */
  autoExposureInfo(): Promise<{ gain: number; avgLum: number }> {
    return this.autoExp.debugRead((rt) => this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1) as Promise<ArrayBufferView>);
  }

  /** For the check tools: what the sea-reflection picture holds (see SeaReflection.debugStats). */
  seaReflectionStats(): Promise<unknown> {
    return this.seaRefl.debugStats((rt, w, h) => this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h) as Promise<ArrayBufferView>);
  }

  /** Temporal anti-aliasing frames resolved so far (for the check tools). */
  get taaFrames(): number {
    return this.taa.frames;
  }

  begin(): void {
    this.renderer.setRenderTarget(this.worldDone ? this.picture : this.sceneTarget);
  }

  /** The targets the world and the cockpit are drawn into, for preparing their shaders. */
  beginScene(): void {
    this.renderer.setRenderTarget(this.sceneTarget);
  }

  beginOverlay(): void {
    this.renderer.setRenderTarget(this.picture);
  }

  captureGlow(): void {
    this.computeAoContact();
    this.aoKept = true;
    this.makeGlow();
    this.glowKept = true;
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    this.draw(this.clearCover, this.picture);
    r.autoClear = auto;
  }

  finish(): void {
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    this.worldDone = false;
    this.tScene.value = this.picture.texture;
    if (aoSettingsForQuality(this.options.aoQuality).enabled && this.aoBlurRT) {
      if (!this.aoKept) this.computeAoContact();
      this.tAo.value = this.aoBlurRT.texture;
    } else {
      this.tAo.value = DUMMY_WHITE;
    }
    if (this.options.bloom && this.levels.length) {
      if (!this.glowKept) this.makeGlow();
      this.tBloom.value = this.levels[0]!.texture;
    } else {
      this.tBloom.value = DUMMY_BLACK;
    }
    this.uCover.value = this.glowKept ? 1 : 0;
    this.glowKept = false;
    this.aoKept = false;
    this.uRes.value.set(this.picture.width, this.picture.height);
    this.uExposure.value = this.exposure;
    this.uBloom.value = this.options.bloomStrength;
    gpuSection('composite');
    this.draw(this.compositeMat, null);
    r.autoClear = auto;
  }

  private computeAoContact(): void {
    if (!aoSettingsForQuality(this.options.aoQuality).enabled || !this.aoRawRT || !this.aoBlurHRT || !this.aoBlurRT) return;
    gpuSection('ao');
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    const aw = this.aoRawRT.width;
    const ah = this.aoRawRT.height;
    this.draw(this.aoContact.mat, this.aoRawRT);
    this.aoBlur.tSrc.value = this.aoRawRT.texture;
    this.aoBlur.uBlurDir.value.set(1 / aw, 0);
    this.draw(this.aoBlur.mat, this.aoBlurHRT);
    this.aoBlur.tSrc.value = this.aoBlurHRT.texture;
    this.aoBlur.uBlurDir.value.set(0, 1 / ah);
    this.draw(this.aoBlur.mat, this.aoBlurRT);
    r.autoClear = auto;
  }

  private makeGlow(): void {
    if (!this.options.bloom || !this.levels.length) return;
    gpuSection('bloom');
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    const src = this.picture.texture;
    let input: RenderTarget | null = null;
    for (let i = 0; i < this.levels.length; i++) {
      const out = this.levels[i]!;
      const passMat = i === 0 ? this.downFirst : this.down;
      const from = input ? input.texture : src;
      const fw = input ? input.width : this.picture.width;
      const fh = input ? input.height : this.picture.height;
      passMat.tSrc.value = from;
      passMat.uTexel.value.set(1 / fw, 1 / fh);
      this.draw(passMat.mat, out);
      input = out;
    }
    for (let i = this.levels.length - 2; i >= 0; i--) {
      const from = this.levels[i + 1]!;
      this.up.tSrc.value = from.texture;
      this.up.uTexel.value.set(1 / from.width, 1 / from.height);
      this.draw(this.up.mat, this.levels[i]!);
    }
    r.autoClear = auto;
  }

  private draw(material: NodeMaterial, target: RenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  dispose(): void {
    HDR_GAIN.value = 1;
    atmoUniforms.hdrGain.value = 1;
    this.taa.dispose();
    this.air.dispose();
    this.seaRefl.dispose();
    this.autoExp.dispose();
    this.sceneTarget.depthTexture?.dispose();
    this.sceneTarget.dispose();
    this.fullTarget?.dispose();
    this.aoRawRT?.dispose();
    this.aoBlurHRT?.dispose();
    this.aoBlurRT?.dispose();
    for (const l of this.levels) l.dispose();
    for (const m of [this.aoContact.mat, this.aoBlur.mat, this.downFirst.mat, this.down.mat, this.up.mat, this.clearCover, this.compositeMat]) m.dispose();
    this.quad.geometry.dispose();
  }
}

export type { Vector3 };
