import { DataTexture, HalfFloatType, LinearFilter, Matrix4, NoBlending, RGBAFormat, UnsignedByteType, Vector2, Vector3, type PerspectiveCamera, type Texture } from 'three';
import { PLANET_RADIUS_M } from './tsl/atmosphereNodes';
import { retireTarget } from './retireTargets';
import { NodeMaterial, RenderTarget } from 'three/webgpu';
import { clamp, dot, exp, float, floor, Fn, getScreenPosition, getViewPosition, length, max, min, mix, sqrt, texture, uniformTexture, uniform, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import { airOverNode } from './airLight';
import { CLOUD_DEPTH_SCALE } from './cloudShader';
import { renderScaleUniforms } from './tsl/renderScale';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';
import { farthestDepth, isFarDepth, nearerDepth } from './depthDir';

// Temporal anti-aliasing for the main picture (Build G1, "image stability").
//
// The 4x MSAA that the main picture is drawn with only smooths the edges of triangles. It does nothing for things that flicker INSIDE a
// surface: the sun glinting off wet rock, the fine grass and moss detail on the ground, the sea's small waves, power lines and radio masts a
// pixel wide. Those crawl and sparkle as the aircraft moves.
//
// Temporal AA fixes that the way every modern game does: each frame the picture is drawn with the camera nudged by a fraction of a pixel
// (a different nudge every frame, in a repeating pattern of 8), and the result is blended with the previous frames' picture, moved to where
// the same bit of ground has gone since. Where the old picture and the new one disagree too much (something moved, or came into view),
// the old picture is pulled back into the range of colours seen around that pixel in the new one, which stops ghost trails.
//
// The motion comes from the camera only (the depth of each pixel says where it is in the world, the last frame's camera says where it was
// on the screen). The aircraft and the weapons are not tracked separately; the pull-back keeps their trails short.

//
// UPSCALING. The world may be drawn smaller than the screen (`resize` with an output size larger than the drawing size). The history is then
// kept at the full size: every frame's nudged small picture lands on slightly different points, and over a dozen or two frames they fill in
// the full-size picture. Each output pixel takes the new picture's nearby points weighted by how close they really are to it, and trusts the
// new frame less when none is close. This is the same idea as DLSS and FSR 2, without a neural network.

/** Term `i` (from 1) of the Halton sequence in base `b`, in 0..1. */
export function halton(i: number, b: number): number {
  let f = 1;
  let r = 0;
  for (let n = i; n > 0; n = Math.floor(n / b)) {
    f /= b;
    r += f * (n % b);
  }
  return r;
}

/** How many different nudges to go through: 8 at full size, more when each output pixel is hit less often. */
export function jitterCount(scale: number): number {
  return Math.min(32, Math.max(8, Math.ceil(8 / (scale * scale))));
}

/** How much of the old picture is kept when nothing is moving. */
const FEEDBACK_STILL = 0.9;
/** ... and when the picture is sliding quickly across the screen. */
const FEEDBACK_MOVING = 0.72;
/** A camera that has jumped further than this (metres in one frame) is a cut: start the picture afresh. */
const CUT_M = 600;

const DUMMY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
// Render targets are upside down in the WebGL fallback, and three.js looks at the texture in the slot when it builds the shader.
(DUMMY as { isRenderTargetTexture: boolean }).isRenderTargetTexture = true;
DUMMY.needsUpdate = true;

const safeRgb = (c: TslVal): TslVal =>
  vec3(
    c.x.greaterThanEqual(0.0).and(c.x.lessThanEqual(65000.0)).select(c.x, float(0.0)),
    c.y.greaterThanEqual(0.0).and(c.y.lessThanEqual(65000.0)).select(c.y, float(0.0)),
    c.z.greaterThanEqual(0.0).and(c.z.lessThanEqual(65000.0)).select(c.z, float(0.0)),
  );

export class TemporalAA {
  private histories: RenderTarget[] = [];
  private readCount = 0;
  private frame = 0;
  private havePrev = false;
  private readonly cleanProj = new Matrix4();
  private readonly cleanProjInv = new Matrix4();
  private readonly prevProj = new Matrix4();
  private readonly prevRotT = new Matrix4();
  private readonly rotCur = new Matrix4();
  private readonly prevPos = new Vector3();
  private readonly pos = new Vector3();
  /** Size the world is drawn at, and the size of the finished picture. */
  private readonly size = new Vector2(2, 2);
  private readonly outSize = new Vector2(2, 2);
  private readonly nudge = new Vector2();
  private jittered = false;

  private readonly tCur = uniformTexture(DUMMY);
  private readonly tHist = uniformTexture(DUMMY);
  private readonly tDepth: ReturnType<typeof texture>;
  private readonly tOut = uniformTexture(DUMMY);
  /** This frame's cloud distances (red, in CLOUD_DEPTH_SCALE) and cover (green); `uCloudOn` 0 when no cloud is drawn. */
  private readonly tCloud = uniformTexture(DUMMY);
  private readonly uCloudOn = uniform(0);
  private readonly uProjInv = uniform(new Matrix4());
  private readonly uProjPrev = uniform(new Matrix4());
  private readonly uRotCur = uniform(new Matrix4());
  private readonly uRotPrevT = uniform(new Matrix4());
  private readonly uDelta = uniform(new Vector3());
  /** Height of the camera above the sea, metres. */
  private readonly uEyeH = uniform(0);
  private readonly uRes = uniform(new Vector2(2, 2));
  private readonly uOutRes = uniform(new Vector2(2, 2));
  /** This frame's nudge in pixels of the small picture, x right and y down. */
  private readonly uNudge = uniform(new Vector2());
  private readonly uFeedback = uniform(FEEDBACK_STILL);
  private readonly uFeedbackMoving = uniform(FEEDBACK_MOVING);
  private readonly resolveMat: NodeMaterial;
  private readonly upscaleMat: NodeMaterial;
  private readonly copyMat: NodeMaterial;

  /** Draws a full-screen pass with `material` into `target` (null = the screen). */
  constructor(depth: ReturnType<typeof texture>, private readonly draw: (material: NodeMaterial, target: RenderTarget | null) => void) {
    this.tDepth = depth;
    this.resolveMat = this.makeResolve();
    this.upscaleMat = this.makeUpscale();
    this.copyMat = this.makeCopy();
  }

  /** Frames resolved so far (for the check tools). */
  get frames(): number {
    return this.frame;
  }

  /** The distances of the clouds in the world picture, or null without clouds. Clouds leave no depth, and taken for sky they would not move as the aircraft flies past. */
  setClouds(distances: Texture | null): void {
    this.uCloudOn.value = distances ? 1 : 0;
    if (distances) this.tCloud.value = distances;
  }

  /** Forget the history (after a camera cut or a resize). */
  reset(): void {
    this.havePrev = false;
  }

  /** True when the finished picture is larger than the drawn one. */
  get upscaling(): boolean {
    return this.outSize.x > this.size.x || this.outSize.y > this.size.y;
  }

  /** Match the size the world is drawn at, and the size of the finished picture (the same unless upscaling). */
  resize(w: number, h: number, outW = w, outH = h): void {
    this.size.set(w, h);
    this.outSize.set(outW, outH);
    this.uRes.value.set(w, h);
    this.uOutRes.value.set(outW, outH);
    for (const t of this.histories) retireTarget(t);
    this.histories = [0, 1].map(() => {
      const rt = new RenderTarget(outW, outH, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false });
      rt.texture.minFilter = LinearFilter;
      rt.texture.magFilter = LinearFilter;
      return rt;
    });
    this.reset();
  }

  /** Nudge the camera by this frame's fraction of a pixel. Call just before drawing the world; `restore` puts it back. */
  jitter(camera: PerspectiveCamera): void {
    if (this.jittered || this.histories.length === 0) return;
    this.cleanProj.copy(camera.projectionMatrix);
    this.cleanProjInv.copy(camera.projectionMatrixInverse);
    const i = (this.frame % jitterCount(this.size.x / this.outSize.x)) + 1;
    const hx = halton(i, 2);
    const hy = halton(i, 3);
    this.nudge.set(hx - 0.5, 0.5 - hy); // y down, as pixels are counted
    const e = camera.projectionMatrix.elements;
    // A shift of the picture by (dx, dy) in the screen's -1..1 units is a change of the matrix's third column by minus that.
    e[8] = e[8]! - (2 * (hx - 0.5)) / this.size.x;
    e[9] = e[9]! - (2 * (hy - 0.5)) / this.size.y;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    renderScaleUniforms.nudge.value.set(this.nudge.x / this.size.x, this.nudge.y / this.size.y);
    this.jittered = true;
  }

  restore(camera: PerspectiveCamera): void {
    if (!this.jittered) return;
    camera.projectionMatrix.copy(this.cleanProj);
    camera.projectionMatrixInverse.copy(this.cleanProjInv);
    renderScaleUniforms.nudge.value.set(0, 0);
    this.jittered = false;
  }

  /** Blend this frame's picture in `source` (with its depth) with the history, and write the result into `target` (which may be `source` itself). */
  resolve(camera: PerspectiveCamera, source: RenderTarget, target: RenderTarget = source): void {
    this.restore(camera);
    const scene = source.texture;
    const depth = source.depthTexture;
    if (this.histories.length === 0 || !depth) return;
    camera.getWorldPosition(this.pos);
    const cut = this.havePrev && this.pos.distanceToSquared(this.prevPos) > CUT_M * CUT_M;
    if (cut) this.havePrev = false;

    this.rotCur.extractRotation(camera.matrixWorld);
    this.tCur.value = scene;
    this.tDepth.value = depth;
    this.uProjInv.value.copy(this.cleanProjInv);
    this.uProjPrev.value.copy(this.havePrev ? this.prevProj : this.cleanProj);
    this.uNudge.value.copy(this.nudge);
    this.uRotCur.value.copy(this.rotCur);
    this.uRotPrevT.value.copy(this.havePrev ? this.prevRotT : this.rotCur.clone().transpose());
    this.uDelta.value.copy(this.havePrev ? this.pos.clone().sub(this.prevPos) : this.pos.clone().multiplyScalar(0));
    this.uEyeH.value = this.pos.y;
    this.uFeedback.value = this.havePrev ? FEEDBACK_STILL : 0;
    this.uFeedbackMoving.value = this.havePrev ? FEEDBACK_MOVING : 0;

    const read = this.histories[this.readCount % 2]!;
    const write = this.histories[(this.readCount + 1) % 2]!;
    this.tHist.value = read.texture;
    this.draw(this.upscaling ? this.upscaleMat : this.resolveMat, write);
    this.copyInto(write.texture, target);

    this.readCount++;
    this.frame++;
    this.prevPos.copy(this.pos);
    this.prevProj.copy(this.cleanProj);
    this.prevRotT.copy(this.rotCur).transpose();
    this.havePrev = true;
  }

  /** Puts a picture into the scene target (a plain copy). */
  copyInto(picture: Texture, target: RenderTarget): void {
    this.tOut.value = picture;
    this.draw(this.copyMat, target);
  }

  /**
   * Where a pixel was in the last frame, seen from the camera (world axes). The sea writes no depth, so it comes in as sky; taken for something
   * infinitely far away it would smear in fast flight. A line of sight that points down at the sea is therefore cut off at the water.
   * Where cloud is what shows, its own distance counts: over the sky a wisp is enough (the sky has nothing to smear), over land and sea it must hide them.
   */
  private lastPlace(posV: TslVal, depth: TslVal, uv: TslVal): TslVal {
    const world = this.uRotCur.mul(vec4(posV, 0.0)).xyz.toVar();
    const bend = dot(world.xz, world.xz).div(2 * PLANET_RADIUS_M);
    const disc = world.y.mul(world.y).sub(bend.mul(this.uEyeH).mul(4.0)).toVar();
    const reach = this.uEyeH.mul(2.0).div(max(world.y.negate().add(sqrt(max(disc, 0.0))), 1.0e-6));
    const sky = isFarDepth(depth);
    const sea = sky.and(world.y.lessThan(0.0)).and(disc.greaterThan(0.0)).and(this.uEyeH.greaterThan(0.0));
    const cloud = texSampleLod(this.tCloud, uv, 0.0).toVar();
    const cloudM = cloud.r.mul(CLOUD_DEPTH_SCALE);
    const far = length(world).toVar();
    const behindM = sea.select(far.mul(reach), sky.select(float(1.0e9), far));
    const isCloud = this.uCloudOn.greaterThan(0.5).and(cloudM.lessThan(behindM)).and(cloud.g.greaterThan(sky.and(sea.not()).select(float(0.03), float(0.5))));
    return isCloud.select(
      world.mul(cloudM.div(max(far, 1.0e-3))).add(this.uDelta),
      sea.select(world.mul(reach).add(this.uDelta), world.add(this.uDelta.mul(sky.select(float(0.0), float(1.0))))),
    );
  }

  private makeResolve(): NodeMaterial {
    const lum = (c: TslVal): TslVal => dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Colours are blended squashed into 0..1 (so one very bright pixel, such as the sun, cannot swamp its neighbours), then expanded again.
    const squash = (c: TslVal): TslVal => {
      const s = safeRgb(c);
      return s.div(float(1.0).add(lum(s)));
    };
    const expand = (c: TslVal): TslVal => {
      const s = clamp(safeRgb(c), vec3(0.0), vec3(0.985));
      return s.div(max(float(1.0).sub(lum(s)), 0.02));
    };

    const frag = Fn(() => {
      const uv = viewportUV.toVar();
      const px = vec2(1.0).div(this.uRes);
      const cur = texSampleLod(this.tCur, uv, 0.0).toVar();
      const depth = this.tDepth.sample(uv).r.toVar();

      // Where this pixel's bit of the world was on the screen in the last frame.
      const posV = getViewPosition(uv, depth, this.uProjInv).toVar();
      const worldPrev = this.lastPlace(posV, depth, uv).toVar();
      const viewPrev = this.uRotPrevT.mul(vec4(worldPrev, 0.0)).xyz.toVar();
      const prevUv = getScreenPosition(viewPrev, this.uProjPrev).toVar();
      const inside = prevUv.x.greaterThan(0.0).and(prevUv.x.lessThan(1.0)).and(prevUv.y.greaterThan(0.0)).and(prevUv.y.lessThan(1.0));
      // Sun shafts, mist and blowing snow go over the new picture here, so the blending smooths them too (airLight.ts).
      const sky = isFarDepth(depth);
      const air = airOverNode(uv, sky.select(float(1.0e5), length(posV)));

      // The colours around this pixel in the new picture: their average and spread give the range the old picture may have.
      const m1 = vec3(0.0).toVar();
      const m2 = vec3(0.0).toVar();
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const s = squash(air.apply(texSampleLod(this.tCur, clamp(uv.add(vec2(ox, oy).mul(px)), 0.0005, 0.9995), 0.0).rgb));
          m1.addAssign(s);
          m2.addAssign(s.mul(s));
        }
      }
      const mean = m1.div(9.0);
      const sigma = sqrt(max(m2.div(9.0).sub(mean.mul(mean)), vec3(0.0)));
      const lo = mean.sub(sigma.mul(1.4));
      const hi = mean.add(sigma.mul(1.4));

      const histRaw = squash(texSampleLod(this.tHist, clamp(prevUv, 0.0005, 0.9995), 0.0).rgb);
      const hist = clamp(histRaw, lo, hi);
      const curS = squash(air.apply(cur.rgb));

      // Keep less of the old picture where the ground is sliding quickly across the screen: the reprojection is less exact there.
      const slide = clamp(prevUv.sub(uv).mul(this.uRes).length().div(10.0), 0.0, 1.0);
      const keep = mix(this.uFeedback, this.uFeedbackMoving.min(this.uFeedback), slide).mul(inside.select(float(1.0), float(0.0)));
      const blended = mix(curS, hist, keep);
      return vec4(min(expand(blended), vec3(65000.0)), cur.a);
    });

    const mat = new NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.fog = false;
    mat.toneMapped = false;
    mat.blending = NoBlending;
    mat.fragmentNode = frag();
    return mat;
  }

  /** The blend when the finished picture is larger than the drawn one (see UPSCALING at the top). */
  private makeUpscale(): NodeMaterial {
    const lum = (c: TslVal): TslVal => dot(c, vec3(0.2126, 0.7152, 0.0722));
    const squash = (c: TslVal): TslVal => {
      const s = safeRgb(c);
      return s.div(float(1.0).add(lum(s)));
    };
    const expand = (c: TslVal): TslVal => {
      const s = clamp(safeRgb(c), vec3(0.0), vec3(0.985));
      return s.div(max(float(1.0).sub(lum(s)), 0.02));
    };

    const frag = Fn(() => {
      const uv = viewportUV.toVar();
      const scale = this.uRes.x.div(this.uOutRes.x).toVar();
      // This output pixel's place in the small, nudged picture (in its pixels), and the small pixel it falls in.
      const at = uv.mul(this.uRes).add(this.uNudge).toVar();
      const centre = floor(at).add(0.5).toVar();
      const texUv = (p: TslVal): TslVal => clamp(p, vec2(0.5), this.uRes.sub(0.5)).div(this.uRes);

      const depthHere = this.tDepth.sample(texUv(centre)).r.toVar();
      const distHere = isFarDepth(depthHere).select(float(1.0e5), length(getViewPosition(uv, depthHere, this.uProjInv)));
      // Sun shafts, mist and blowing snow go over the new picture here, so the blending smooths them too (airLight.ts).
      const air = airOverNode(uv, distHere);

      // The new picture around the pixel: a weighted blend by real distance, the spread of colours, and the nearest surface (so an edge in
      // front carries its own motion, not that of the ground behind it).
      const m1 = vec3(0.0).toVar();
      const m2 = vec3(0.0).toVar();
      const soft = vec4(0.0).toVar();
      const crisp = vec4(0.0).toVar();
      const softW = float(0.0).toVar();
      const crispW = float(0.0).toVar();
      const depth = farthestDepth().toVar();
      const alpha = float(0.0).toVar();
      const perOut = float(2.29).div(scale.mul(scale)).toVar();
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const p = centre.add(vec2(ox, oy)).toVar();
          const tUv = texUv(p).toVar();
          const raw = texSampleLod(this.tCur, tUv, 0.0).toVar();
          const s = squash(air.apply(raw.rgb)).toVar();
          m1.addAssign(s);
          m2.addAssign(s.mul(s));
          const d = p.sub(at).toVar();
          const d2 = dot(d, d).toVar();
          const w = exp(d2.mul(-2.29)).toVar();
          const wc = exp(d2.mul(perOut).negate()).toVar();
          soft.addAssign(vec4(s, raw.a).mul(w));
          softW.addAssign(w);
          crisp.addAssign(vec4(s, raw.a).mul(wc));
          crispW.addAssign(wc);
          depth.assign(nearerDepth(depth, this.tDepth.sample(tUv).r));
        }
      }
      // How well this frame's points cover the output pixel: 1 when one lies right on it.
      const cover = clamp(crispW, 0.0, 1.0).toVar();
      const curA = soft.div(softW).toVar();
      const cur = mix(curA, crisp.div(max(crispW, 1.0e-4)), cover).toVar();
      alpha.assign(curA.a);

      const posV = getViewPosition(uv, depth, this.uProjInv).toVar();
      const worldPrev = this.lastPlace(posV, depth, uv).toVar();
      const viewPrev = this.uRotPrevT.mul(vec4(worldPrev, 0.0)).xyz.toVar();
      const prevUv = getScreenPosition(viewPrev, this.uProjPrev).toVar();
      const inside = prevUv.x.greaterThan(0.0).and(prevUv.x.lessThan(1.0)).and(prevUv.y.greaterThan(0.0)).and(prevUv.y.lessThan(1.0));

      const mean = m1.div(9.0);
      const sigma = sqrt(max(m2.div(9.0).sub(mean.mul(mean)), vec3(0.0)));
      const slide = clamp(prevUv.sub(uv).mul(this.uOutRes).length().div(14.0), 0.0, 1.0).toVar();
      // A line thinner than one small pixel is missing from some frames, so a tight limit would wash it out of the history: allow more where the
      // picture hardly slides (there is little to go wrong), and keep it tight where it moves fast.
      const reach = sigma.mul(mix(float(3.0), float(1.25), sqrt(slide))).toVar();
      const lo = mean.sub(reach);
      const hi = mean.add(reach);

      // The history, read with a sharp (Catmull-Rom) filter in five smooth reads: a plain smooth read would blur it a little more every frame.
      const hp = prevUv.mul(this.uOutRes).toVar();
      const hc = floor(hp.sub(0.5)).add(0.5).toVar();
      const f = hp.sub(hc).toVar();
      const w0 = f.mul(f.mul(float(1.0).sub(f.mul(0.5))).sub(0.5)).toVar();
      const w1 = float(1.0).add(f.mul(f).mul(f.mul(1.5).sub(2.5))).toVar();
      const w2 = f.mul(float(0.5).add(f.mul(float(2.0).sub(f.mul(1.5))))).toVar();
      const w3 = f.mul(f).mul(f.mul(0.5).sub(0.5)).toVar();
      const w12 = w1.add(w2).toVar();
      const inv = vec2(1.0).div(this.uOutRes).toVar();
      const t0 = hc.sub(1.0).mul(inv).toVar();
      const t3 = hc.add(2.0).mul(inv).toVar();
      const t12 = hc.add(w2.div(w12)).mul(inv).toVar();
      const tap = (x: TslVal, y: TslVal): TslVal => squash(texSampleLod(this.tHist, clamp(vec2(x, y), 0.0005, 0.9995), 0.0).rgb);
      const kc = w12.x.mul(w12.y).toVar();
      const kl = w0.x.mul(w12.y).toVar();
      const kr = w3.x.mul(w12.y).toVar();
      const ku = w12.x.mul(w0.y).toVar();
      const kd = w12.x.mul(w3.y).toVar();
      const histRaw = tap(t12.x, t12.y).mul(kc).add(tap(t0.x, t12.y).mul(kl)).add(tap(t3.x, t12.y).mul(kr)).add(tap(t12.x, t0.y).mul(ku)).add(tap(t12.x, t3.y).mul(kd))
        .div(kc.add(kl).add(kr).add(ku).add(kd));
      const hist = clamp(histRaw, lo, hi);

      const keep = mix(this.uFeedback, this.uFeedbackMoving.min(this.uFeedback), slide).toVar();
      // Trust the new frame by how well it covers this pixel; without usable history take all of it.
      const take = inside.and(this.uFeedback.greaterThan(0.0)).select(float(1.0).sub(keep).mul(mix(float(0.06), float(1.5), cover)), float(1.0)).toVar();
      const blended = mix(hist, take.greaterThan(0.999).select(curA.rgb, cur.rgb), take);
      return vec4(min(expand(blended), vec3(65000.0)), alpha);
    });

    const mat = new NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.fog = false;
    mat.toneMapped = false;
    mat.blending = NoBlending;
    mat.fragmentNode = frag();
    return mat;
  }

  private makeCopy(): NodeMaterial {
    const mat = new NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.fog = false;
    mat.toneMapped = false;
    mat.blending = NoBlending;
    mat.fragmentNode = texSampleLod(this.tOut, viewportUV, 0.0);
    return mat;
  }

  dispose(): void {
    for (const t of this.histories) t.dispose();
    this.histories = [];
    this.resolveMat.dispose();
    this.upscaleMat.dispose();
    this.copyMat.dispose();
  }
}

