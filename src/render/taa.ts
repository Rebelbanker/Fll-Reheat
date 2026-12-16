import { DataTexture, HalfFloatType, LinearFilter, Matrix4, NoBlending, RGBAFormat, UnsignedByteType, Vector2, Vector3, type PerspectiveCamera, type Texture } from 'three';
import { retireTarget } from './retireTargets';
import { NodeMaterial, RenderTarget } from 'three/webgpu';
import { clamp, dot, float, Fn, getScreenPosition, getViewPosition, max, min, mix, sqrt, texture, uniform, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import { texSampleLod, type TslVal } from './tsl/noiseNodes';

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

/** Halton(2,3) sequence, 8 points: the sub-pixel offsets, each in 0..1. */
const HALTON: ReadonlyArray<readonly [number, number]> = [
  [0.5, 1 / 3], [0.25, 2 / 3], [0.75, 1 / 9], [0.125, 4 / 9], [0.625, 7 / 9], [0.375, 2 / 9], [0.875, 5 / 9], [0.0625, 8 / 9],
];

/** How much of the old picture is kept when nothing is moving. */
const FEEDBACK_STILL = 0.9;
/** ... and when the picture is sliding quickly across the screen. */
const FEEDBACK_MOVING = 0.72;
/** A camera that has jumped further than this (metres in one frame) is a cut: start the picture afresh. */
const CUT_M = 600;

const DUMMY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY.needsUpdate = true;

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
  private readonly size = new Vector2(2, 2);
  private jittered = false;

  private readonly tCur = texture(DUMMY);
  private readonly tHist = texture(DUMMY);
  private readonly tDepth: ReturnType<typeof texture>;
  private readonly tOut = texture(DUMMY);
  private readonly uProjInv = uniform(new Matrix4());
  private readonly uProjPrev = uniform(new Matrix4());
  private readonly uRotCur = uniform(new Matrix4());
  private readonly uRotPrevT = uniform(new Matrix4());
  private readonly uDelta = uniform(new Vector3());
  private readonly uRes = uniform(new Vector2(2, 2));
  private readonly uFeedback = uniform(FEEDBACK_STILL);
  private readonly uFeedbackMoving = uniform(FEEDBACK_MOVING);
  private readonly resolveMat: NodeMaterial;
  private readonly copyMat: NodeMaterial;

  /** Draws a full-screen pass with `material` into `target` (null = the screen). */
  constructor(depth: ReturnType<typeof texture>, private readonly draw: (material: NodeMaterial, target: RenderTarget | null) => void) {
    this.tDepth = depth;
    this.resolveMat = this.makeResolve();
    this.copyMat = this.makeCopy();
  }

  /** Frames resolved so far (for the check tools). */
  get frames(): number {
    return this.frame;
  }

  /** Forget the history (after a camera cut or a resize). */
  reset(): void {
    this.havePrev = false;
  }

  /** Match the size of the picture. */
  resize(w: number, h: number): void {
    this.size.set(w, h);
    this.uRes.value.set(w, h);
    for (const t of this.histories) retireTarget(t);
    this.histories = [0, 1].map(() => {
      const rt = new RenderTarget(w, h, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false });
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
    const [hx, hy] = HALTON[this.frame % HALTON.length]!;
    const e = camera.projectionMatrix.elements;
    // A shift of the picture by (dx, dy) in the screen's -1..1 units is a change of the matrix's third column by minus that.
    e[8] = e[8]! - (2 * (hx - 0.5)) / this.size.x;
    e[9] = e[9]! - (2 * (hy - 0.5)) / this.size.y;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    this.jittered = true;
  }

  restore(camera: PerspectiveCamera): void {
    if (!this.jittered) return;
    camera.projectionMatrix.copy(this.cleanProj);
    camera.projectionMatrixInverse.copy(this.cleanProjInv);
    this.jittered = false;
  }

  /** Blend this frame's picture in `target` (with its depth) with the history, and write the result back over the target's own image. */
  resolve(camera: PerspectiveCamera, target: RenderTarget): void {
    this.restore(camera);
    const scene = target.texture;
    const depth = target.depthTexture;
    if (this.histories.length === 0 || !depth) return;
    camera.getWorldPosition(this.pos);
    const cut = this.havePrev && this.pos.distanceToSquared(this.prevPos) > CUT_M * CUT_M;
    if (cut) this.havePrev = false;

    this.rotCur.extractRotation(camera.matrixWorld);
    this.tCur.value = scene;
    this.tDepth.value = depth;
    this.uProjInv.value.copy(this.cleanProjInv);
    this.uProjPrev.value.copy(this.havePrev ? this.prevProj : this.cleanProj);
    this.uRotCur.value.copy(this.rotCur);
    this.uRotPrevT.value.copy(this.havePrev ? this.prevRotT : this.rotCur.clone().transpose());
    this.uDelta.value.copy(this.havePrev ? this.pos.clone().sub(this.prevPos) : this.pos.clone().multiplyScalar(0));
    this.uFeedback.value = this.havePrev ? FEEDBACK_STILL : 0;
    this.uFeedbackMoving.value = this.havePrev ? FEEDBACK_MOVING : 0;

    const read = this.histories[this.readCount % 2]!;
    const write = this.histories[(this.readCount + 1) % 2]!;
    this.tHist.value = read.texture;
    this.draw(this.resolveMat, write);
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

  private makeResolve(): NodeMaterial {
    const lum = (c: TslVal): TslVal => dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Colours are blended squashed into 0..1 (so one very bright pixel, such as the sun, cannot swamp its neighbours), then expanded again.
    const squash = (c: TslVal): TslVal => c.div(float(1.0).add(lum(c)));
    const expand = (c: TslVal): TslVal => c.div(max(float(1.0).sub(lum(c)), 0.02));

    const frag = Fn(() => {
      const uv = viewportUV.toVar();
      const px = vec2(1.0).div(this.uRes);
      const cur = texSampleLod(this.tCur, uv, 0.0).toVar();
      const depth = this.tDepth.sample(uv).r.toVar();

      // Where this pixel's bit of the world was on the screen in the last frame.
      const posV = getViewPosition(uv, depth, this.uProjInv).toVar();
      const sky = depth.greaterThan(0.99999);
      const world = this.uRotCur.mul(vec4(posV, 0.0)).xyz.toVar();
      const worldPrev = world.add(this.uDelta.mul(sky.select(float(0.0), float(1.0)))).toVar();
      const viewPrev = this.uRotPrevT.mul(vec4(worldPrev, 0.0)).xyz.toVar();
      const prevUv = getScreenPosition(viewPrev, this.uProjPrev).toVar();
      const inside = prevUv.x.greaterThan(0.0).and(prevUv.x.lessThan(1.0)).and(prevUv.y.greaterThan(0.0)).and(prevUv.y.lessThan(1.0));

      // The colours around this pixel in the new picture: their average and spread give the range the old picture may have.
      const m1 = vec3(0.0).toVar();
      const m2 = vec3(0.0).toVar();
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const s = squash(texSampleLod(this.tCur, clamp(uv.add(vec2(ox, oy).mul(px)), 0.0005, 0.9995), 0.0).rgb);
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
      const curS = squash(cur.rgb);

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
    this.copyMat.dispose();
  }
}

