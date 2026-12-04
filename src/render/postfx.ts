import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoBlending,
  OneFactor,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  ZeroFactor,
  type Blending,
  type IUniform,
  Vector4,
  type WebGLRenderer,
} from 'three';
import { HAZE_MAX, type HazeSource } from './heatHaze';

/**
 * The picture is first drawn into a high-range (half-float, linear-light) image instead of straight to the screen. Two things need that:
 *  - bloom: only things brighter than the screen can show (the sun, reheat flame, flares, glints on the sea) should glow, and they can only be told
 *    apart from white paper-bright objects if the over-bright values are kept;
 *  - a soft highlight shoulder: instead of clipping flat at white, the brightest values roll off, which is what film and cameras do.
 * Everything below ~0.8 passes through unchanged, so the look of the ordinary scene is the same as before.
 */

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
}

export const DEFAULT_POST: PostOptions = { samples: 4, bloom: true, bloomStrength: 0.35, bloomLevels: 6, haze: true };

/**
 * How much brighter than the screen's white the hottest things (the sun, reheat flame, flares, fire) are drawn when the high-range image is in use.
 * One shared value that those shaders read; it stays 1 when drawing straight to the screen, where anything brighter would just clip.
 */
export const HDR_GAIN: IUniform<number> = { value: 1 };
export const HDR_GAIN_ON = 3;

/** Whether this browser can draw into a half-float image (WebGL2 with float colour buffers), tested on a throwaway canvas before the real one exists. */
export function postSupported(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    return !!gl && (!!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float'));
  } catch {
    return false;
  }
}

/** Brightness (linear, 1 = full white on screen) where highlights start to roll off. */
export const SHOULDER_START = 0.82;
/** Brightness above which things start to glow. */
export const BLOOM_THRESHOLD = 0.9;
export const BLOOM_KNEE = 0.35;

// ---- Pure maths shared with the shader (and tested) ----

/** The highlight roll-off the composite pass uses, for one colour channel: unchanged up to `start`, then eases towards 1 without ever reaching it. */
export function shoulder(x: number, start = SHOULDER_START): number {
  if (x <= start) return x;
  const room = 1 - start;
  return start + room * (1 - Math.exp(-(x - start) / room));
}

/** How much of a pixel of brightness `b` goes into the glow: nothing below the threshold, a smooth ramp over the knee, then everything above. */
export function bloomContribution(b: number, threshold = BLOOM_THRESHOLD, knee = BLOOM_KNEE): number {
  if (b <= 0) return 0;
  let soft = Math.min(Math.max(b - threshold + knee, 0), 2 * knee);
  soft = (soft * soft) / (4 * knee + 1e-4);
  return Math.max(soft, b - threshold) / Math.max(b, 1e-4);
}

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

// The 13-tap downsample from "Next Generation Post Processing in Call of Duty: Advanced Warfare" (taps in the source's pixels).
// With FIRST defined it also takes out everything below the glow threshold and weights taps by 1/(1+brightness), so one very bright
// pixel cannot make the glow flicker as it moves ("Karis average").
const DOWN_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;
  float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  vec3 tap(vec2 o) {
    vec3 c = texture2D(tSrc, vUv + o * uTexel).rgb;
    #ifdef FIRST
    float b = max(c.r, max(c.g, c.b));
    float soft = clamp(b - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    c *= max(soft, b - uThreshold) / max(b, 1e-4);
    #endif
    return min(c, vec3(64.0));
  }
  void main() {
    vec3 a = tap(vec2(-2.0, 2.0)), b = tap(vec2(0.0, 2.0)), c = tap(vec2(2.0, 2.0));
    vec3 d = tap(vec2(-2.0, 0.0)), e = tap(vec2(0.0, 0.0)), f = tap(vec2(2.0, 0.0));
    vec3 g = tap(vec2(-2.0, -2.0)), h = tap(vec2(0.0, -2.0)), i = tap(vec2(2.0, -2.0));
    vec3 j = tap(vec2(-1.0, 1.0)), k = tap(vec2(1.0, 1.0)), l = tap(vec2(-1.0, -1.0)), m = tap(vec2(1.0, -1.0));
    vec3 g0 = (a + b + d + e) * 0.25;
    vec3 g1 = (b + c + e + f) * 0.25;
    vec3 g2 = (d + e + g + h) * 0.25;
    vec3 g3 = (e + f + h + i) * 0.25;
    vec3 g4 = (j + k + l + m) * 0.25;
    #ifdef FIRST
    float w0 = 0.125 / (1.0 + lum(g0)), w1 = 0.125 / (1.0 + lum(g1)), w2 = 0.125 / (1.0 + lum(g2)), w3 = 0.125 / (1.0 + lum(g3)), w4 = 0.5 / (1.0 + lum(g4));
    gl_FragColor = vec4((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
    #else
    gl_FragColor = vec4(g0 * 0.125 + g1 * 0.125 + g2 * 0.125 + g3 * 0.125 + g4 * 0.5, 1.0);
    #endif
  }`;

// A 3x3 tent filter, added onto the next larger level (so each level carries the glow of all the smaller ones).
const UP_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  uniform float uWeight;
  varying vec2 vUv;
  void main() {
    vec3 s = texture2D(tSrc, vUv + vec2(-1.0, 1.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(1.0, 1.0) * uTexel).rgb
           + texture2D(tSrc, vUv + vec2(-1.0, -1.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(1.0, -1.0) * uTexel).rgb;
    vec3 t = texture2D(tSrc, vUv + vec2(0.0, 1.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(0.0, -1.0) * uTexel).rgb
           + texture2D(tSrc, vUv + vec2(-1.0, 0.0) * uTexel).rgb + texture2D(tSrc, vUv + vec2(1.0, 0.0) * uTexel).rgb;
    vec3 c = texture2D(tSrc, vUv).rgb;
    gl_FragColor = vec4((s + t * 2.0 + c * 4.0) * (1.0 / 16.0) * uWeight, 1.0);
  }`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uBloom;
  uniform float uCover; // 1 when the cockpit has been drawn over the world (its solid parts then carry alpha 1 and keep the glow off them)
  uniform float uExposure;
  uniform float uShoulder;
  uniform vec2 uRes;
  uniform float uTime;
  uniform vec4 uSunGlare; // xy screen UV (0..1), z intensity (0..1), w aspect (w/h)
  uniform vec3 uSunColor;
  uniform float uHazeCount;
  uniform vec4 uHazeA[${HAZE_MAX}]; // nozzle x, y, far end x, y (pixels)
  uniform vec4 uHazeB[${HAZE_MAX}]; // half-width at the nozzle, at the far end, largest shift (pixels)
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  #ifdef HAZE
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // How far (pixels) the picture is shifted at this pixel by the hot air behind each nozzle: a slim cone, strongest a little way back from the nozzle
  // and fading out towards its far end and its edges, filled with noise that drifts away along the flow.
  vec2 hazeShift(vec2 px) {
    vec2 sum = vec2(0.0);
    for (int i = 0; i < ${HAZE_MAX}; i++) {
      if (float(i) >= uHazeCount) break;
      vec4 A = uHazeA[i];
      vec4 B = uHazeB[i];
      vec2 ab = A.zw - A.xy;
      float len = max(length(ab), 1.0);
      vec2 ap = px - A.xy;
      float t = clamp(dot(ap, ab) / (len * len), 0.0, 1.0);
      float r = mix(B.x, B.y, t);
      float d = length(ap - ab * t);
      float w = (1.0 - smoothstep(0.35, 1.0, d / r)) * (1.0 - t) * smoothstep(0.0, 0.12, t);
      if (w <= 0.0) continue;
      float across = (ap.x * ab.y - ap.y * ab.x) / len;
      vec2 q = vec2(t * len / (r * 1.6), across / (r * 1.6)) * 1.4 - vec2(uTime * 2.2, 0.0);
      sum += (vec2(vnoise(q), vnoise(q + vec2(31.7, 17.3))) - 0.5) * 2.0 * B.z * w;
    }
    return sum;
  }
  #endif
  // Fitted ACES Filmic tone-mapping curve (Krzysztof Narkowicz) — replaces flat linear 2004 look with deep shadows,
  // punchy micro-contrast, and smooth photographic highlight roll-off.
  vec3 acesFilm(vec3 x) {
    const float a = 2.51;
    const float b = 0.03;
    const float c = 2.43;
    const float d = 0.59;
    const float e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }
  void main() {
    vec2 uv = vUv;
    bool hazed = false;
    #ifdef HAZE
    if (uHazeCount > 0.5) {
      vec2 sh = hazeShift(gl_FragCoord.xy);
      if (dot(sh, sh) > 1e-4) { uv += sh / uRes; hazed = true; }
    }
    #endif
    vec4 scene = texture2D(tScene, uv);
    vec3 c = scene.rgb;
    // Subtle Contrast-Adaptive Sharpening (CAS) brings out terrain micro-relief, cockpit lettering, and distant ships cleanly.
    if (!hazed) {
      vec2 px = 1.0 / max(uRes, vec2(1.0));
      vec3 nN = texture2D(tScene, uv + vec2(0.0, px.y)).rgb;
      vec3 nS = texture2D(tScene, uv - vec2(0.0, px.y)).rgb;
      vec3 nE = texture2D(tScene, uv + vec2(px.x, 0.0)).rgb;
      vec3 nW = texture2D(tScene, uv - vec2(px.x, 0.0)).rgb;
      vec3 mn = min(c, min(min(nN, nS), min(nE, nW)));
      vec3 mx = max(c, max(max(nN, nS), max(nE, nW)));
      vec3 amp = clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0);
      float w = -0.14 * sqrt(max(amp.r, max(amp.g, amp.b)));
      c = max((c + (nN + nS + nE + nW) * w) / (1.0 + 4.0 * w), vec3(0.0));
    }
    c *= uExposure * 1.12;
    float gate = 1.0 - uCover * clamp(scene.a, 0.0, 1.0);
    #ifdef BLOOM
    // The glow is of the world only. Where the cockpit is solid it must not show through.
    c += texture2D(tBloom, vUv).rgb * uBloom * gate;
    #endif
    // Subtle optical sun-glare corona + delicate horizontal anamorphic lens streak when facing the sun (occluded cleanly by cockpit frames).
    if (uSunGlare.z > 0.002) {
      vec2 sd = vUv - uSunGlare.xy;
      vec2 sdAsp = vec2(sd.x * uSunGlare.w, sd.y);
      float sunR = length(sdAsp);
      float corona = exp(-sunR * 3.4) * 0.22 + exp(-sunR * 11.0) * 0.18;
      float streak = exp(-abs(sd.y) * 32.0) * exp(-abs(sd.x) * 2.4) * 0.20;
      // Faint opposing iris ghost rings along the optical lens axis
      vec2 ghostD = (vUv - (vec2(1.0) - uSunGlare.xy)) * vec2(uSunGlare.w, 1.0);
      float ghost = exp(-pow((length(ghostD) - 0.11) * 26.0, 2.0)) * 0.045;
      c += uSunColor * (corona + streak + ghost) * uSunGlare.z * gate;
    }
    // Blend gentle highlight shoulder into ACES Filmic tone mapping for rich cinematic contrast without crushing night/cockpit gauges.
    float room = 1.0 - uShoulder;
    vec3 over = max(c - uShoulder, 0.0);
    vec3 shouldered = min(c, vec3(uShoulder)) + room * (1.0 - exp(-over / room));
    vec3 filmic = acesFilm(c * 0.92);
    c = mix(shouldered, filmic, 0.72);
    // North Atlantic Cold War subtle color grade: cool slate shadows, crisp sunlit highlights, gentle saturation boost.
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, 1.09);
    vec3 shadowTint = vec3(0.96, 0.985, 1.03);
    vec3 hiTint = vec3(1.025, 1.005, 0.975);
    c *= mix(shadowTint, hiTint, smoothstep(0.15, 0.75, luma));
    // Soft optical camera vignette (~11% at extreme corners)
    vec2 centered = vUv * 2.0 - 1.0;
    c *= 1.0 - dot(centered, centered) * 0.055;
    c = clamp(c, 0.0, 1.0);
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
    // A hair of noise stops the long smooth sky gradients from showing bands.
    gl_FragColor.rgb += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 17.0) - 1.0) * (1.0 / 255.0);
  }`;

/**
 * The main image and what is done to it before it reaches the screen. Use: `begin()` before each thing drawn into the picture (the world, then the
 * cockpit over it), `finish()` once at the end of the frame. When `PostFx.create` returns null (turned off, or this browser cannot draw to a
 * high-range image) the game just draws straight to the screen as it always did.
 */
export class PostFx {
  readonly options: PostOptions;
  /** Brightness multiplier applied before the highlight shoulder (used for day/night exposure). */
  exposure = 1;
  private readonly renderer: WebGLRenderer;
  private readonly sceneTarget: WebGLRenderTarget;
  private levels: WebGLRenderTarget[] = [];
  private readonly quadScene = new Scene();
  private readonly quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly downFirst: ShaderMaterial;
  private readonly down: ShaderMaterial;
  private readonly up: ShaderMaterial;
  private readonly composite: ShaderMaterial;
  /** Sets the alpha of the main image to 0 and leaves its colour alone (see `captureGlow`). */
  private readonly clearCover: ShaderMaterial;
  private readonly size = new Vector2();
  private glowKept = false;

  private constructor(renderer: WebGLRenderer, options: PostOptions) {
    this.renderer = renderer;
    this.options = options;
    const tri = new BufferGeometry();
    tri.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const common = { depthTest: false, depthWrite: false, fog: false } as const;
    const mk = (fragmentShader: string, uniforms: Record<string, IUniform>, defines: Record<string, string> = {}, blending: Blending = NoBlending) =>
      new ShaderMaterial({ vertexShader: FULLSCREEN_VERT, fragmentShader, uniforms, defines, blending, ...common });
    this.downFirst = mk(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new Vector2() }, uThreshold: { value: BLOOM_THRESHOLD }, uKnee: { value: BLOOM_KNEE } }, { FIRST: '1' });
    this.down = mk(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new Vector2() }, uThreshold: { value: 0 }, uKnee: { value: 0.01 } });
    this.up = mk(UP_FRAG, { tSrc: { value: null }, uTexel: { value: new Vector2() }, uWeight: { value: 1 } }, {}, AdditiveBlending);
    this.composite = mk(
      COMPOSITE_FRAG,
      {
        tScene: { value: null }, tBloom: { value: null }, uBloom: { value: options.bloomStrength }, uCover: { value: 0 }, uExposure: { value: 1 }, uShoulder: { value: SHOULDER_START },
        uRes: { value: new Vector2(2, 2) }, uTime: { value: 0 },
        uSunGlare: { value: new Vector4(0.5, 0.5, 0, 1.77) }, uSunColor: { value: new Vector3(1, 0.88, 0.65) },
        uHazeCount: { value: 0 },
        uHazeA: { value: Array.from({ length: HAZE_MAX }, () => new Vector4()) }, uHazeB: { value: Array.from({ length: HAZE_MAX }, () => new Vector4()) },
      },
      { ...(options.bloom ? { BLOOM: '1' } : {}), ...(options.haze ? { HAZE: '1' } : {}) },
    );
    this.clearCover = new ShaderMaterial({
      vertexShader: FULLSCREEN_VERT, fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }', blending: CustomBlending,
      blendSrc: ZeroFactor, blendDst: OneFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: ZeroFactor, ...common,
    });
    this.quad = new Mesh(tri, this.downFirst);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.sceneTarget = new WebGLRenderTarget(4, 4, { type: HalfFloatType, format: RGBAFormat, samples: options.samples, depthBuffer: true, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false });
    // Nothing later reads the depth, so the (costly) copy of it out of the anti-aliased image is skipped.
    this.sceneTarget.resolveDepthBuffer = false;
    this.resize();
  }

  /** Returns null when the browser cannot draw into a half-float image (the game then draws directly, as before). */
  static create(renderer: WebGLRenderer, options: Partial<PostOptions> = {}): PostFx | null {
    const ext = renderer.extensions;
    if (!ext.has('EXT_color_buffer_float') && !ext.has('EXT_color_buffer_half_float')) return null;
    try {
      const fx = new PostFx(renderer, { ...DEFAULT_POST, ...options });
      HDR_GAIN.value = HDR_GAIN_ON;
      return fx;
    } catch {
      return null;
    }
  }

  /** Match the screen's drawing size (call after the renderer is resized). */
  resize(): void {
    this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(this.size.x, 2);
    const h = Math.max(this.size.y, 2);
    this.sceneTarget.setSize(w, h);
    for (const l of this.levels) l.dispose();
    this.levels = [];
    if (!this.options.bloom) return;
    let lw = w;
    let lh = h;
    for (let i = 0; i < this.options.bloomLevels; i++) {
      lw = Math.max(Math.floor(lw / 2), 2);
      lh = Math.max(Math.floor(lh / 2), 2);
      this.levels.push(new WebGLRenderTarget(lw, lh, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false }));
      if (lw <= 4 && lh <= 4) break;
    }
  }

  /**
   * The hot air to shimmer this frame (screen cones from `hazeSource`, at most HAZE_MAX) and a clock in seconds for the drift of the noise.
   * Does nothing when the shimmer is turned off.
   */
  setHaze(sources: readonly HazeSource[], timeS: number): void {
    if (!this.options.haze) return;
    const u = this.composite.uniforms;
    const n = Math.min(sources.length, HAZE_MAX);
    const a = u.uHazeA!.value as Vector4[];
    const b = u.uHazeB!.value as Vector4[];
    for (let i = 0; i < n; i++) {
      const s = sources[i]!;
      a[i]!.set(s.x0, s.y0, s.x1, s.y1);
      b[i]!.set(s.r0, s.r1, s.amp, 0);
    }
    u.uHazeCount!.value = n;
    u.uTime!.value = timeS;
  }

  /** Set screen-space optical sun glare position (UV 0..1), strength (0..1) and RGB tint. */
  setSunGlare(uvX: number, uvY: number, strength: number, r = 1, g = 0.88, b = 0.65): void {
    const aspect = this.sceneTarget.width / Math.max(this.sceneTarget.height, 1);
    (this.composite.uniforms.uSunGlare!.value as Vector4).set(uvX, uvY, Math.max(0, Math.min(1, strength)), aspect);
    (this.composite.uniforms.uSunColor!.value as Vector3).set(r, g, b);
  }

  /** Direct the next drawing into the main image. Call before the world and again before the cockpit. */
  begin(): void {
    this.renderer.setRenderTarget(this.sceneTarget);
  }

  /**
   * Work out the glow from what has been drawn so far and keep it for `finish`. Call after the world is drawn and before the cockpit goes over it, so
   * the cockpit's own shiny edges (a sun glint on the HUD frame) do not glow, and the world's glow stays off the cockpit's solid parts.
   */
  captureGlow(): void {
    this.makeGlow();
    this.glowKept = true;
    // The alpha of the main image becomes "how much of this pixel is cockpit": cleared to 0 here, and the cockpit's solid surfaces write 1 (its glass
    // writes its small opacity). `finish` keeps the glow off the pixels where it is 1, so the world's glow does not shine through the solid cockpit.
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    this.draw(this.clearCover, this.sceneTarget);
    r.autoClear = auto;
  }

  /** Glow, tone-map and put the picture on the screen. */
  finish(): void {
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    const src = this.sceneTarget.texture;
    this.composite.uniforms.tScene!.value = src;
    if (this.options.bloom && this.levels.length) {
      if (!this.glowKept) this.makeGlow();
      this.composite.uniforms.tBloom!.value = this.levels[0]!.texture;
    }
    this.composite.uniforms.uCover!.value = this.glowKept ? 1 : 0;
    this.glowKept = false;
    (this.composite.uniforms.uRes!.value as Vector2).set(this.sceneTarget.width, this.sceneTarget.height);
    this.composite.uniforms.uExposure!.value = this.exposure;
    this.composite.uniforms.uBloom!.value = this.options.bloomStrength;
    this.draw(this.composite, null);
    r.autoClear = auto;
  }

  /** The glow image: the bright parts of the main image, blurred over several half-size steps. */
  private makeGlow(): void {
    if (!this.options.bloom || !this.levels.length) return;
    const r = this.renderer;
    const auto = r.autoClear;
    r.autoClear = false;
    const src = this.sceneTarget.texture;
    let input: WebGLRenderTarget | null = null;
    for (let i = 0; i < this.levels.length; i++) {
      const out = this.levels[i]!;
      const mat = i === 0 ? this.downFirst : this.down;
      const from = input ? input.texture : src;
      const fw = input ? input.width : this.sceneTarget.width;
      const fh = input ? input.height : this.sceneTarget.height;
      mat.uniforms.tSrc!.value = from;
      (mat.uniforms.uTexel!.value as Vector2).set(1 / fw, 1 / fh);
      this.draw(mat, out);
      input = out;
    }
    for (let i = this.levels.length - 2; i >= 0; i--) {
      const from = this.levels[i + 1]!;
      this.up.uniforms.tSrc!.value = from.texture;
      (this.up.uniforms.uTexel!.value as Vector2).set(1 / from.width, 1 / from.height);
      this.up.uniforms.uWeight!.value = 1;
      this.draw(this.up, this.levels[i]!);
    }
    r.autoClear = auto;
  }

  private draw(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  dispose(): void {
    this.sceneTarget.dispose();
    for (const l of this.levels) l.dispose();
    for (const m of [this.downFirst, this.down, this.up, this.composite]) m.dispose();
    this.quad.geometry.dispose();
  }
}
