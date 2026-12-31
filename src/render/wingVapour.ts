import {
  Color, CustomBlending, HalfFloatType, LinearFilter, OneFactor, OneMinusSrcAlphaFactor, RGBAFormat, Scene, Vector2, ZeroFactor, type DepthTexture, type Object3D,
  type PerspectiveCamera,
} from 'three';
import { NodeMaterial, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { Fn, dot, min, select, texture, uniform, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import type { AircraftSpec } from '../sim';
import type { GraphicsTier } from '../mission/graphics';
import { Flight } from '../vendor/aeronautic/core/index';
import { WingVapor, captureAirframeAsync, type VaporQualityName } from '../vendor/aeronautic/wing-vapor/index';
import { follow } from '../vendor/aeronautic/wing-vapor/follow';
import { angleOfAttackForLoad } from '../vendor/aeronautic/wing-vapor/physics';
import { retireTarget } from './retireTargets';
import { texSampleLod } from './tsl/noiseNodes';

// Vapour round the player's aircraft, worked out from the pressure of the air round the wing (the aeronautic library, src/vendor/aeronautic):
// trails from the wingtips, cloud over the wing in a hard pull and the cone near Mach 1. It is walked through in a picture of its own, after the
// world is drawn, because it has to know how far away everything behind it is; PostFx.endWorld lays that picture over the world.
// Nothing is drawn, and no picture is touched, while the air round the aircraft stays clear.

/** Steps through the vapour, and the picture's size as a share of the world picture's, per graphics tier. */
export const WING_VAPOUR_TIERS: Record<GraphicsTier, { quality: VaporQualityName; scale: number }> = {
  low: { quality: 'low', scale: 0.4 },
  medium: { quality: 'medium', scale: 0.5 },
  high: { quality: 'high', scale: 0.6 },
  ultra: { quality: 'ultra', scale: 1 },
};

/** Not part of the shape the air flows round. */
const NOT_AIRFRAME = /gear|wheel|strut|door|pylon|store|missile|bomb|tank|plume|flame|chute|light|glow|decal/i;

export interface WingVapourFrame {
  paused: boolean;
  warp: number;
  tasMs: number;
  /** Angle of attack from the angle of no lift, radians. */
  alphaRad: number;
  /** Sideslip, positive when the air comes from the right, radians. */
  betaRad: number;
  altitudeM: number;
  /** Relative humidity over water, 0..1. */
  humidity: number;
  sunDir: { x: number; y: number; z: number };
  sun: Color;
  sky: Color;
}

/**
 * Where a wing meets a body with intakes or a tailplane close behind, seen from above they can pass for the wing: its front edge then seems to
 * start further back the nearer the body it is, which would stand vapour along the body's side. There the wing further out is carried on inwards.
 */
export function straightenRoot(shape: { semispanMeters: number; rootSpanMeters: number; leadingMeters: Float32Array; chordMeters: Float32Array; midMeters: Float32Array; thickness: Float32Array }): void {
  const { leadingMeters: lead, chordMeters: chord } = shape;
  const n = lead.length;
  const root = Math.floor((shape.rootSpanMeters / shape.semispanMeters) * (n - 1));
  let front = root;
  for (let i = root; i < n; i++) if (lead[i]! < lead[front]!) front = i;
  const from = front + 4;
  const to = from + 12;
  if (front <= root + 1 || to >= n) return;
  const slope = (a: Float32Array): number => (a[to]! - a[from]!) / (to - from);
  const back = lead.map((x, i) => x + chord[i]!);
  const lean = slope(lead);
  const trail = slope(back);
  for (let i = 0; i < from; i++) {
    lead[i] = lead[from]! - lean * (from - i);
    chord[i] = back[from]! - trail * (from - i) - lead[i]!;
    shape.midMeters[i] = shape.midMeters[from]!;
    shape.thickness[i] = shape.thickness[from]!;
  }
}

const blankTarget = (): RenderTarget => new RenderTarget(2, 2, {
  type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false,
});

export class WingVapour {
  /** For the check tools. */
  readonly shown = { drawn: false, visible: false, liftCoefficient: 0, loadFactor: 0, humidity: 0 };
  private readonly scene = new Scene();
  private readonly flight = new Flight();
  private readonly vapor: WingVapor;
  private readonly overlay = new NodeMaterial();
  private target = blankTarget();
  private readonly tVapour = texture(this.target.texture);
  private readonly depth: ReturnType<typeof texture>;
  private readonly uTexel = uniform(new Vector2(1, 1));
  private scale = 1;
  private frame = 0;
  private readonly prevClear = new Color();

  constructor(spec: AircraftSpec, readonly root: Object3D, depth: DepthTexture, tier: GraphicsTier) {
    const g = spec.geometry;
    // Until the model is measured (and for good, without one): a plain swept wing of the right span and area.
    const tip = Math.max((2 * g.wingAreaM2) / g.spanM * 0.17, 0.4);
    const rootChord = (2 * g.wingAreaM2) / g.spanM - tip;
    this.depth = texture(depth);
    this.vapor = new WingVapor({
      object: root,
      flight: this.flight,
      spanMeters: g.spanM,
      rootChordMeters: rootChord,
      tipChordMeters: tip,
      apexMeters: -0.55 * rootChord,
      noseMeters: spec.visual?.noseToCgM ?? g.lengthM * 0.5,
      fuselageLengthMeters: g.lengthM,
      massKilograms: spec.mass.referenceMassKg,
      // The coiled air along a swept leading edge: seen from behind it is a white ball on each wing.
      leadingEdgeVortices: false,
      // Larger droplets than the library's own (1e-6) make a thinner cloud: at that size a hard pull hid the wing and its roundels.
      dropletRadiusMeters: 4e-6,
      backdrop: { color: this.depth, depth: this.depth } as never,
    });
    // The library moves it from the draw call; here it is moved first, so that a frame with nothing to show draws nothing.
    this.vapor.mesh.onBeforeRender = () => {};
    this.scene.add(this.vapor.mesh);
    this.setTier(tier);

    const o = this.overlay;
    o.transparent = true;
    o.depthTest = false;
    o.depthWrite = false;
    o.fog = false;
    o.toneMapped = false;
    o.blending = CustomBlending;
    o.blendSrc = OneFactor;
    o.blendDst = OneMinusSrcAlphaFactor;
    // The picture's alpha is left as it was: the cockpit's cover is kept there.
    o.blendSrcAlpha = ZeroFactor;
    o.blendDstAlpha = OneFactor;
    // Each pixel starts its walk at another depth, in a pattern that repeats every four pixels. The average over a square four pixels wide takes
    // it out wherever the square lies, so it can slide smoothly: along each axis five pixels, the outer two in part, read in three goes.
    o.fragmentNode = Fn(() => {
      const from = viewportUV.div(this.uTexel).sub(2.0).toVar();
      const f = from.fract().toVar();
      const base = from.floor().toVar();
      const spots = [base.add(0.5).add(vec2(1.0).div(f.oneMinus().add(1.0))).toVar(), base.add(2.5).toVar(), base.add(3.5).add(f.div(f.add(1.0))).toVar()];
      const shares = [f.oneMinus().add(1.0).toVar(), vec2(1.0), f.add(1.0).toVar()];
      const c = vec4(0.0).toVar();
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
        c.addAssign(texSampleLod(this.tVapour, vec2(spots[x]!.x, spots[y]!.y).mul(this.uTexel), 0.0).mul(shares[x]!.x.mul(shares[y]!.y).div(16.0)));
      }
      // One bad pixel here would spread through the glow and the next frames.
      const good = c.a.greaterThanEqual(0.0).and(dot(c.rgb, vec3(1.0)).greaterThanEqual(0.0)).and(dot(c.rgb, vec3(1.0)).lessThan(1000.0));
      return select(good, vec4(c.rgb, min(c.a, 1.0)), vec4(0.0));
    })();
  }

  /** Measure the real wing, body and tail from the 3D model, a few milliseconds at a time. */
  async measure(hull: Object3D): Promise<void> {
    try {
      const measured = await captureAirframeAsync(hull, { budgetMilliseconds: 4, filter: (m: Object3D) => !NOT_AIRFRAME.test(m.name) });
      straightenRoot(measured.shape);
      this.vapor.setCapture(measured);
    } catch (err) {
      console.warn('Could not measure the aircraft for its vapour; using a plain wing.', err);
    }
  }

  setTier(tier: GraphicsTier): void {
    const t = WING_VAPOUR_TIERS[tier];
    this.scale = t.scale;
    this.vapor.setQuality(t.quality);
  }

  /** For the check tools: the angle of attack that gives a load. */
  alphaForLoad(nz: number, tasMs: number): number {
    return angleOfAttackForLoad(this.vapor.airframe, nz, tasMs, this.flight.air);
  }

  /** What the library worked out, for the check tools. */
  get state(): unknown {
    return { airframe: this.vapor.airframe, bounds: this.vapor.state.bounds, flight: this.vapor.state.flight, visible: this.vapor.state.visible };
  }

  update(f: WingVapourFrame): void {
    const v = this.vapor;
    this.flight.set({
      airspeedMetersPerSecond: f.tasMs, angleOfAttackRadians: f.alphaRad, sideslipRadians: f.betaRad,
      altitudeMeters: Math.max(f.altitudeM, 0), relativeHumidity: Math.min(Math.max(f.humidity, 0), 1),
    });
    v.timeScale = f.paused ? 0 : f.warp;
    v._look.sunDirection = [f.sunDir.x, f.sunDir.y, f.sunDir.z];
    v.uniforms.sun.value.set(f.sun.r, f.sun.g, f.sun.b);
    v.uniforms.sky.value.set(f.sky.r, f.sky.g, f.sky.b);
  }

  /** Draw the vapour and lay it over `picture`. `depth` is the finished world's, `w` and `h` its size. */
  render(renderer: WebGPURenderer, camera: PerspectiveCamera, depth: DepthTexture, w: number, h: number, draw: (m: NodeMaterial) => void): void {
    this.frame++;
    this.root.updateWorldMatrix(true, false);
    follow(this.vapor, { info: { frame: this.frame } }, this.scene, camera);
    const s = this.vapor.state;
    this.shown.visible = s.visible;
    this.shown.liftCoefficient = s.flight.liftCoefficient;
    this.shown.loadFactor = s.flight.loadFactor;
    this.shown.humidity = this.flight.values.relativeHumidity;
    // The first frame is always drawn, while the game still loads: making the shader takes a moment.
    this.shown.drawn = s.visible || this.frame === 1;
    if (!this.shown.drawn) return;
    const tw = Math.max(Math.round(w * this.scale), 2);
    const th = Math.max(Math.round(h * this.scale), 2);
    if (this.target.width !== tw || this.target.height !== th) {
      retireTarget(this.target);
      this.target = blankTarget();
      this.target.setSize(tw, th);
      this.tVapour.value = this.target.texture;
      this.uTexel.value.set(1 / tw, 1 / th);
    }
    this.depth.value = depth;
    const auto = renderer.autoClear;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.prevClear as never);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = true;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, camera);
    renderer.setClearColor(this.prevClear, alpha);
    renderer.autoClear = auto;
    draw(this.overlay);
  }

  dispose(): void {
    this.vapor.dispose();
    this.overlay.dispose();
    this.target.dispose();
  }
}
