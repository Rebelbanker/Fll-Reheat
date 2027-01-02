import { CustomBlending, DataTexture, HalfFloatType, NearestFilter, OneMinusSrcAlphaFactor, RGBAFormat, SrcAlphaFactor, UnsignedByteType, type PerspectiveCamera } from 'three';
import { NodeMaterial, QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import {
  abs, atan, clamp, cos, floor, float, Fn, fract, max, min, mix, normalize, sin, smoothstep, sqrt, texture, uniformTexture, uniform, vec2, vec3, vec4, viewportCoordinate,
} from 'three/tsl';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';

// The sky and the clouds as the water mirrors them.
//
// Water used to take its clouds from last frame's picture. That picture turns with the camera, so a cloud mirrored in the sea came and went as the
// aircraft rolled. This is a picture of the whole sky, laid out by compass direction and height above the horizon, so it does not know which way the
// camera looks. It is what a camera as far BELOW the sea as the real one is above it would see looking up through the water: for flat water that is
// exactly the mirror image, whatever the height. Things that stand on the ground are still looked up in last frame's picture (seaReflection.ts).
//
// It is small, because waves blur it anyway, and an eighth of it (and of its smeared copy) is drawn each frame and blended into what is there, which takes out the grain.
// A second, smaller picture is the same sky as a sea with waves too small or too far to be drawn one by one mirrors it: smeared, mostly up and down, and
// the more so the harder it blows. The sea reads that one, lakes and wet ground the sharp one.

export const SKY_MIRROR_W = 512;
export const SKY_MIRROR_H = 96;
const ROUGH_W = 256;
const ROUGH_H = 48;
export const SKY_MIRROR_PARTS = 8;
const PARTS = SKY_MIRROR_PARTS;
/** How much of each new drawing goes into the picture once it has settled. */
const BLEND = 0.35;
/** A camera that jumps further than this (metres) starts the picture again. */
const CUT_M = 600;

// Render targets are upside down in the WebGL fallback, and three.js looks at the texture in the slot when it builds the shader.
const DUMMY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
(DUMMY as { isRenderTargetTexture: boolean }).isRenderTargetTexture = true;
DUMMY.needsUpdate = true;

export const skyMirrorUniforms = {
  /** Nearest filtering, blended by hand: the ground and sea shaders have no sampler to spare. */
  tex: uniformTexture(DUMMY),
  roughTex: uniformTexture(DUMMY),
  /** 1 when the picture is good to use. */
  on: uniform(0),
  /** The camera's height when it was drawn, and the height of the cloud base above sea level (metres). */
  camAltM: uniform(100),
  baseM: uniform(1000),
};

/** The direction (three.js axes) of the picture's pixel at `px` (in pixels, from the top left). More rows near the horizon, where water is seen at a low angle. */
export const skyMirrorDir = (px: TslVal, w = SKY_MIRROR_W, h = SKY_MIRROR_H): TslVal => {
  const az = px.x.div(w).mul(Math.PI * 2);
  const v = px.y.div(h);
  const up = clamp(v.mul(v), 0.0, 1.0);
  const flat = sqrt(max(float(1.0).sub(up.mul(up)), 0.0));
  return vec3(sin(az).mul(flat), up, cos(az).mul(flat).negate());
};

/** A smooth read of one of the pictures at azimuth `turn` (0 to 1 is once round) and sine of elevation `up`. Four texel reads. */
const read = (tex: ReturnType<typeof texture>, w: number, h: number, turn: TslVal, up: TslVal): TslVal => {
  const x = fract(turn).mul(w).sub(0.5);
  const y = clamp(sqrt(clamp(up, 0.0, 1.0)).mul(h).sub(0.5), 0.0, h - 1);
  const pos = vec2(x, y).toVar();
  const base = floor(pos).toVar();
  const f = pos.sub(base).toVar();
  const at = (dx: number, dy: number): TslVal => {
    const q = base.add(vec2(dx, dy));
    return texSampleLod(tex, vec2(fract(q.x.add(0.5).div(w)), min(q.y, h - 1).add(0.5).div(h)), 0.0).rgb;
  };
  return mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y);
};

/**
 * What the ray from point `p` (metres, relative to the camera) in the upward direction `r` sees of the sky and the clouds. The clouds are met at the height
 * of their base, and that place is then looked up from the mirrored camera; a wave that tilts the ray so moves the cloud by the right amount at any height.
 * `rough`: as open water shows it.
 */
export const skyMirrorNode = (p: TslVal, r: TslVal, rough: boolean): TslVal => {
  const u = skyMirrorUniforms;
  const rise = max(u.baseM.sub(u.camAltM).sub(p.y), 100.0);
  const run = rise.div(max(r.y, 0.01));
  const to = normalize(vec3(p.x.add(r.x.mul(run)), max(u.baseM.add(u.camAltM), 100.0), p.z.add(r.z.mul(run)))).toVar();
  // Far water: the haze and the colour of the sky go by how steeply the ray itself goes up.
  const up = max(to.y, r.y.mul(0.7));
  const turn = atan(to.x, to.z.negate()).div(Math.PI * 2);
  return rough ? read(u.roughTex, ROUGH_W, ROUGH_H, turn, up) : read(u.tex, SKY_MIRROR_W, SKY_MIRROR_H, turn, up);
};

/** How far the smear looks up and down (9 places) and sideways (5), in units of its width, and the weight of each. */
const LIFTS = [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2];
const SIDES = [-1.6, -0.8, 0, 0.8, 1.6];

/** The sharp picture smeared by waves whose slopes spread by `uSlope`. */
function roughMaterial(uSlope: TslVal): NodeMaterial {
  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.fragmentNode = Fn(() => {
    const px = viewportCoordinate.xy;
    const turn = floor(px.x).add(0.5).div(ROUGH_W).toVar();
    const v = floor(px.y).add(0.5).div(ROUGH_H);
    const up = v.mul(v).toVar();
    // A wave that tilts by a slope turns the mirrored ray by twice that, but smeared that far the sea goes flat and grey: a third of it keeps clouds
    // and blue gaps apart. Seen at a low angle it hardly moves it sideways.
    const tall = uSlope.mul(0.5).toVar();
    const wide = mix(min(float(0.05), tall), tall, smoothstep(0.1, 0.6, up)).div(Math.PI * 2).toVar();
    const sum = vec3(0.0).toVar();
    let total = 0;
    for (const a of LIFTS) for (const b of SIDES) {
      const weight = Math.exp(-0.5 * (a * a + b * b));
      total += weight;
      // Below the horizon there is no sky: the waves that would show it are hidden behind others that show the sky above it.
      const at = abs(up.add(tall.mul(a)));
      sum.addAssign(read(skyMirrorUniforms.tex, SKY_MIRROR_W, SKY_MIRROR_H, turn.add(wide.mul(b)), at.greaterThan(1.0).select(float(2.0).sub(at), at)).mul(weight));
    }
    return vec4(sum.div(total), 1.0);
  })();
  return mat;
}

/** The numbers that the drawing material needs (cloudShader.ts makes it: it is the cloud march with another camera). */
export interface SkyMirrorMaterial {
  material: ConstructorParameters<typeof QuadMesh>[0];
  /** The real camera's height, and the share of the new drawing. */
  uCamAlt: { value: number };
  uBlend: { value: number };
}

export class SkyMirror {
  private readonly target: RenderTarget;
  private readonly quad: QuadMesh;
  private readonly rough: RenderTarget;
  private readonly uSlope = uniform(0.1);
  private readonly roughQuad: QuadMesh;
  private drawn = 0;
  private x = 0;
  private y = 0;
  private z = 0;

  constructor(private readonly mat: SkyMirrorMaterial) {
    const make = (w: number, h: number): RenderTarget => new RenderTarget(w, h, {
      type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: NearestFilter, magFilter: NearestFilter,
    });
    this.target = make(SKY_MIRROR_W, SKY_MIRROR_H);
    this.rough = make(ROUGH_W, ROUGH_H);
    this.roughQuad = new QuadMesh(roughMaterial(this.uSlope as unknown as TslVal));
    const m = mat.material!;
    m.transparent = true;
    m.blending = CustomBlending;
    m.blendSrc = SrcAlphaFactor;
    m.blendDst = OneMinusSrcAlphaFactor;
    this.quad = new QuadMesh(m);
  }

  /** Forget the picture (other weather, other quality): the next one is drawn whole. */
  reset(): void {
    this.drawn = 0;
    skyMirrorUniforms.on.value = 0;
  }

  /** Once a frame, before the world is drawn. */
  update(r: WebGPURenderer, camera: PerspectiveCamera, cloudBaseM: number, windMs: number): void {
    const c = camera.position;
    if (Math.hypot(c.x - this.x, c.y - this.y, c.z - this.z) > CUT_M) this.drawn = 0;
    this.x = c.x;
    this.y = c.y;
    this.z = c.z;
    this.mat.uCamAlt.value = Math.max(c.y, 0);
    // The first drawing covers everything; the next ones count as much as those before them, until the average has settled.
    const whole = this.drawn === 0;
    this.mat.uBlend.value = whole ? 1 : Math.max(BLEND, 1 / (2 + Math.floor((this.drawn - 1) / PARTS)));

    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    const w = SKY_MIRROR_W / PARTS;
    const part = this.drawn % PARTS;
    // Since three.js r188 whether to keep to the rectangle is the target's own switch; the renderer's only counts for the screen.
    this.target.scissorTest = this.rough.scissorTest = !whole;
    if (!whole) {
      this.target.scissor.set(part * w, 0, w, SKY_MIRROR_H);
      this.rough.scissor.set((part * ROUGH_W) / PARTS, 0, ROUGH_W / PARTS, ROUGH_H);
    }
    r.setRenderTarget(this.target);
    this.quad.render(r);
    skyMirrorUniforms.tex.value = this.target.texture;
    // The slope of the waves in one direction, after Cox and Munk's photographs of sun glitter (1954).
    this.uSlope.value = Math.sqrt((0.003 + 0.00512 * Math.min(windMs, 25)) / 2);
    r.setRenderTarget(this.rough);
    this.roughQuad.render(r);
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;

    this.drawn++;
    skyMirrorUniforms.roughTex.value = this.rough.texture;
    skyMirrorUniforms.camAltM.value = this.mat.uCamAlt.value;
    skyMirrorUniforms.baseM.value = cloudBaseM;
    skyMirrorUniforms.on.value = 1;
  }

  dispose(): void {
    this.reset();
    this.target.dispose();
    this.rough.dispose();
    (this.roughQuad.material as NodeMaterial).dispose();
    this.mat.material?.dispose();
  }
}
