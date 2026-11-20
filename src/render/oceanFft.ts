import {
  DataTexture, FloatType, GLSL3, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry,
  RGBAFormat, RepeatWrapping, Scene, ShaderMaterial, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from 'three';
import {
  FOAM_DECAY_S, FOAM_PERSIST_GAIN, LOOP_S, LOOP_W0, SeaSpectrum, buildCascade, calibrateFftFoam, cascadeLayouts, slopeTailTable,
  type CascadeData, type FftQuality,
} from './oceanFftMath';
import { FOAM_SOFT, type SeaState } from './oceanSpectrum';

// The FFT sea on the graphics card. Each cascade makes a picture of the water surface (height, slope, and a foam trail) in a few
// small passes: write the waves' frequency-domain values for this instant, run an inverse FFT along x then along z (one pass per
// butterfly stage, two complex numbers per colour channel pair, three complex numbers in all), then read off the heights, slopes and
// the "squeeze" that makes whitecaps. The result is a texture the water shader samples, so a pixel costs a few texture reads instead
// of a loop over dozens of waves. The maths is in oceanFftMath.ts, which also holds a slow CPU copy that tools/check-fft.mjs compares with.

const VERTEX = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const SPECTRUM_FRAGMENT = /* glsl */ `
uniform sampler2D uH0;
uniform int uN;
uniform float uTile;
uniform float uTime;
uniform float uW0;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int half_ = uN / 2;
  if (p.x == half_ || p.y == half_) { o0 = vec4(0.0); o1 = vec4(0.0); return; }
  float kx = float(p.x < half_ ? p.x : p.x - uN) * (6.28318530718 / uTile);
  float kz = float(p.y < half_ ? p.y : p.y - uN) * (6.28318530718 / uTile);
  float kl = length(vec2(kx, kz));
  if (kl < 1e-6) { o0 = vec4(0.0); o1 = vec4(0.0); return; }
  vec4 h0 = texelFetch(uH0, p, 0);
  float w = max(1.0, round(sqrt(9.81 * kl) / uW0)) * uW0; // tuned so every wave repeats exactly every LOOP_S
  float ph = w * uTime;
  vec2 e = vec2(cos(ph), sin(ph));
  vec2 h = cmul(h0.xy, vec2(e.x, -e.y)) + cmul(h0.zw, e); // a e^{-iwt} + conj(a(-k)) e^{+iwt}
  // Three complex numbers, each two real fields at once (an inverse FFT of A + iB gives A in its real part, B in its imaginary part):
  //  z0 = height + i slope_x, z1 = slope_z + i dDx/dx, z2 = dDz/dz + i dDx/dz   (D = the horizontal displacement of the choppy sea)
  vec2 z0 = (1.0 - kx) * h;
  float m1 = kz - kx * kx / kl;
  vec2 z1 = m1 * vec2(-h.y, h.x);
  vec2 z2 = cmul(vec2(-kz * kz / kl, -kx * kz / kl), h);
  o0 = vec4(z0, z1);
  o1 = vec4(z2, 0.0, 0.0);
}`;

const STAGE_FRAGMENT = /* glsl */ `
uniform sampler2D uIn0;
uniform sampler2D uIn1;
uniform int uN;
uniform int uNs;
uniform int uHoriz;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
// One radix-2 Stockham stage: the same index arithmetic as stockhamStage() in oceanFftMath.ts.
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int x = uHoriz == 1 ? p.x : p.y;
  int g = x / (2 * uNs);
  int r = x - g * 2 * uNs;
  int k = r - (r / uNs) * uNs;
  int j = g * uNs + k;
  ivec2 ia = uHoriz == 1 ? ivec2(j, p.y) : ivec2(p.x, j);
  ivec2 ib = uHoriz == 1 ? ivec2(j + uN / 2, p.y) : ivec2(p.x, j + uN / 2);
  float ang = 6.28318530718 * float(k) / float(2 * uNs);
  vec2 w = vec2(cos(ang), sin(ang));
  float s = r >= uNs ? -1.0 : 1.0;
  vec4 a0 = texelFetch(uIn0, ia, 0);
  vec4 b0 = texelFetch(uIn0, ib, 0);
  vec4 a1 = texelFetch(uIn1, ia, 0);
  vec4 b1 = texelFetch(uIn1, ib, 0);
  o0 = vec4(a0.xy + s * cmul(b0.xy, w), a0.zw + s * cmul(b0.zw, w));
  o1 = vec4(a1.xy + s * cmul(b1.xy, w), a1.zw + s * cmul(b1.zw, w));
}`;

const ASSEMBLE_FRAGMENT = /* glsl */ `
uniform sampler2D uF0;
uniform sampler2D uF1;
uniform sampler2D uPrev;
uniform float uChop;
uniform float uThr;
uniform float uDecay;
layout(location = 0) out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 a = texelFetch(uF0, p, 0); // height, slope x, slope z, dDx/dx
  vec4 b = texelFetch(uF1, p, 0); // dDz/dz, dDx/dz
  float jac = (1.0 + uChop * a.w) * (1.0 + uChop * b.x) - uChop * uChop * b.y * b.y;
  float fresh = 1.0 - smoothstep(uThr - ${FOAM_SOFT.toFixed(3)}, uThr + ${FOAM_SOFT.toFixed(3)}, jac);
  float prev = texelFetch(uPrev, p, 0).w * uDecay;
  outColor = vec4(a.xyz, max(prev, fresh));
}`;

/** Schedule: waves that move slowly are redrawn less often (seconds between redraws of cascade 0, 1, 2). */
const REDRAW_S = [1 / 30, 1 / 45, 1 / 60];
/** How far back, and how finely, the foam trail is built up when the sea starts or changes. */
const PRIME_S = 8;
const PRIME_STEP_S = 0.5;

export class OceanFft {
  readonly layouts;
  cascades: CascadeData[] = [];
  /** Slope variance of waves shorter than 2^(-8 + i/4) rad/m, for the shader's roughness. */
  tail: Float32Array = new Float32Array(64);
  foamThreshold = -1;
  foamTarget = 0;
  readonly n: number;
  private spectrum!: SeaSpectrum;
  private h0: DataTexture[] = [];
  private fftA: WebGLRenderTarget;
  private fftB: WebGLRenderTarget;
  private out: WebGLRenderTarget[][] = [];
  private cur: number[] = [];
  private lastDraw: number[] = [];
  private primed = false;
  private lastTime = NaN;
  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: Mesh;
  private spectrumMat: ShaderMaterial;
  private stageMat: ShaderMaterial;
  private assembleMat: ShaderMaterial;

  static supported(renderer: WebGLRenderer): boolean {
    return renderer.capabilities.isWebGL2 && renderer.extensions.has('EXT_color_buffer_float');
  }

  constructor(private renderer: WebGLRenderer, readonly quality: FftQuality, state: SeaState) {
    this.layouts = cascadeLayouts(quality);
    this.n = this.layouts[0]!.n;
    const n = this.n;
    const mrt = () =>
      new WebGLRenderTarget(n, n, {
        count: 2, type: FloatType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false, generateMipmaps: false,
      });
    this.fftA = mrt();
    this.fftB = mrt();
    for (let c = 0; c < this.layouts.length; c++) {
      const l = this.layouts[c]!;
      const mk = () => {
        const rt = new WebGLRenderTarget(l.n, l.n, {
          type: HalfFloatType, format: RGBAFormat, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, depthBuffer: false, generateMipmaps: true,
        });
        rt.texture.wrapS = RepeatWrapping;
        rt.texture.wrapT = RepeatWrapping;
        return rt;
      };
      this.out.push([mk(), mk()]);
      this.cur.push(0);
      this.lastDraw.push(-1e9);
    }
    const material = (fragmentShader: string, uniforms: Record<string, { value: unknown }>) =>
      new ShaderMaterial({ glslVersion: GLSL3, vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    this.spectrumMat = material(SPECTRUM_FRAGMENT, { uH0: { value: null }, uN: { value: n }, uTile: { value: 1 }, uTime: { value: 0 }, uW0: { value: LOOP_W0 } });
    this.stageMat = material(STAGE_FRAGMENT, { uIn0: { value: null }, uIn1: { value: null }, uN: { value: n }, uNs: { value: 1 }, uHoriz: { value: 1 } });
    this.assembleMat = material(ASSEMBLE_FRAGMENT, {
      uF0: { value: null }, uF1: { value: null }, uPrev: { value: null }, uChop: { value: 1 }, uThr: { value: 0 }, uDecay: { value: 0 },
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.spectrumMat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.setSeaState(state);
  }

  get cascadeCount(): number {
    return this.layouts.length;
  }

  /** How many of the (longest-first) cascades make foam. */
  get foamCascadeCount(): number {
    return this.layouts.filter((l) => l.foam).length;
  }

  /** The newest picture of each cascade: (height, slope x, slope z, foam). */
  textures(): Texture[] {
    return this.out.map((pair, c) => pair[this.cur[c]!]!.texture);
  }

  /** For tests: the newest picture of cascade c as plain numbers, n*n texels of (height, slope x, slope z, foam). */
  readCascade(c: number): Float32Array {
    const n = this.n;
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.out[c]![this.cur[c]!]!);
    const gl = r.getContext() as WebGL2RenderingContext;
    const out = new Float32Array(n * n * 4);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, out); // float reads are always allowed from a float-renderable target
    r.setRenderTarget(prev);
    return out;
  }

  /** New wind or swell: draw new starting waves, retune the foam, and forget the old foam trail. */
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

  private draw(rt: WebGLRenderTarget, material: ShaderMaterial): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.scene, this.camera);
  }

  /** One cascade, whole way round: spectrum at time t, FFT, then heights/slopes/foam into the next output texture. */
  private drawCascade(c: number, timeS: number, foamKeep: number): void {
    const n = this.n;
    const layout = this.layouts[c]!;
    const sm = this.spectrumMat.uniforms;
    sm.uH0!.value = this.h0[c];
    sm.uTile!.value = layout.tileM;
    sm.uTime!.value = ((timeS % LOOP_S) + LOOP_S) % LOOP_S;
    this.draw(this.fftA, this.spectrumMat);
    let src = this.fftA;
    let dst = this.fftB;
    const su = this.stageMat.uniforms;
    for (const horizontal of [1, 0]) {
      for (let ns = 1; ns < n; ns *= 2) {
        su.uIn0!.value = src.textures[0];
        su.uIn1!.value = src.textures[1];
        su.uNs!.value = ns;
        su.uHoriz!.value = horizontal;
        this.draw(dst, this.stageMat);
        [src, dst] = [dst, src];
      }
    }
    const next = 1 - this.cur[c]!;
    const au = this.assembleMat.uniforms;
    au.uF0!.value = src.textures[0];
    au.uF1!.value = src.textures[1];
    au.uPrev!.value = this.out[c]![this.cur[c]!]!.texture;
    au.uThr!.value = this.layouts[c]!.foam ? this.foamThreshold : -100; // small tiles make no foam (see FOAM_MIN_TILE_M)
    au.uDecay!.value = foamKeep;
    this.draw(this.out[c]![next]!, this.assembleMat);
    this.cur[c] = next;
  }

  /** Call once a frame before the scene is drawn. `timeS` is the steady clock the waves move with. */
  update(timeS: number): void {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    r.autoClear = false;
    const decayPerS = Math.pow(1 / 3, 1 / FOAM_DECAY_S);
    try {
      if (!this.primed) {
        // Build up a foam trail first, as if the sea had been running for a few seconds already.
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
      if (timeS === this.lastTime) return; // frozen for a screenshot: the picture is already right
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
