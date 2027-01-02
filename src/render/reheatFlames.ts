import type { TslVal } from './tsl/noiseNodes';
import {
  Color, CustomBlending, HalfFloatType, LinearFilter, OneFactor, OneMinusSrcAlphaFactor, RGBAFormat, Scene, Vector2, ZeroFactor, type DepthTexture, type Object3D,
  type PerspectiveCamera,
} from 'three';
import { NodeMaterial, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { Fn, dot, max, min, select, texture, uniform, vec2, vec3, vec4, viewportUV } from 'three/tsl';
import type { AircraftSpec } from '../sim';
import type { GraphicsTier } from '../mission/graphics';
import { Flight } from '../vendor/aeronautic/core/index';
import { AfterburnerBatch, type AfterburnerNozzle } from '../vendor/aeronautic/afterburner/index';
import { DEFAULT_EXHAUST_RADIUS_M } from './reheatPlume';
import { retireTarget } from './retireTargets';
import { texSampleLod } from './tsl/noiseNodes';

// The player's reheat flames, worked out from the gas leaving the nozzles (the aeronautic library, src/vendor/aeronautic): its heat and speed set the
// length, the colour and the shock diamonds, which change with height and airspeed. Like the wing vapour (wingVapour.ts) they are walked through
// in a picture of their own after the world is drawn, and PostFx.endWorld lays that over the world. Nothing is drawn without reheat.

/** Most steps through a flame, near and far, and the picture's size as a share of the world picture's, per graphics tier. */
export const REHEAT_FLAME_TIERS: Record<GraphicsTier, { nearSteps: number; midSteps: number; turbulenceOctaves: number; scale: number }> = {
  low: { nearSteps: 24, midSteps: 10, turbulenceOctaves: 1, scale: 0.5 },
  medium: { nearSteps: 40, midSteps: 14, turbulenceOctaves: 1, scale: 0.6 },
  high: { nearSteps: 56, midSteps: 20, turbulenceOctaves: 2, scale: 0.75 },
  ultra: { nearSteps: 96, midSteps: 32, turbulenceOctaves: 3, scale: 1 },
};

/** How bright the flames are drawn by day and by night (the night picture is itself brightened, see post.exposure in main.ts). */
export const FLAME_EXPOSURE = { day: 25, night: 9 };
/** The brightest a flame gets, by day and by night: up the pipe the gas is so bright that its glow would hide the whole aircraft. */
export const FLAME_PEAK = { day: 1.2, night: 0.9 };
/** How much a bright flame hides what is behind it. Light alone cannot show against snow or white cloud, so by day it needs some of this. */
export const FLAME_COVER = { day: 1.1, night: 0 };
/** Part reheat burns fainter; by day it is drawn up to this many times brighter, or it would not be seen. */
export const PART_REHEAT_LIFT = 3;
/** Part reheat burns clean and violet, which is lost against a bright sky: by day green and blue are held back to these shares, so it shows orange. */
export const PART_REHEAT_TINT = { green: 0.6, blue: 0.3 };

/**
 * An old afterburning turbojet like the Olympus: a hot flame that burns out in the pipe, so that what is seen behind it is the shock diamonds in a
 * short, clear, orange column (violet at part reheat), not a long solid one.
 */
const GAS = { exitTemperatureKelvin: 1950, sootPerMeter: 0.8, afterburningKelvin: 230, exitMach: 1.35, pressureRatio: 1.7, bandStrength: 0.12, turbulence: 0.4 };
// maxLengthD: how many nozzle widths behind the jet are walked through. Past this there is only a faint grey trail, which from behind fills the picture and cost three times the flame.
const SHAPE = { adaptation: 0.8, coreScale: 0.75, shockPersistence: 1.8, shockRelaxation: 3, maxLengthD: 12 };

/** The nozzle opens as the air thins and the jet speeds up, so the gas never leaves it much harder than it does here. Without this the diamonds drift far apart. */
const NOZZLE_KEEPS_UP = { altitudeM: 4000, tasMs: 250 };

/** exhaustRadiusM is the nozzle's rim. The burning gas leaves inside it, a little smaller, so that the rim stays in sight round the flame. */
const FLAME_FILL = 0.8;

export interface ReheatFlamesFrame {
  engines: ReadonlyArray<{ reheat: number }>;
  altitudeM: number;
  tasMs: number;
  /** 0 at night to 1 by day. */
  day: number;
  paused: boolean;
}

/** The library's throttle: dry thrust ends at 1, full reheat is 1.1. Its flame shows from a first zone at just over 1. */
export function flameThrottle(reheat: number): number {
  return reheat > 0.02 ? 1.012 + 0.088 * Math.min(reheat, 1) : 0;
}

const blankTarget = (): RenderTarget => new RenderTarget(2, 2, {
  type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false,
});

export class ReheatFlames {
  /** For the check tools. */
  readonly shown = { drawn: false, throttle: 0 };
  readonly batch: AfterburnerBatch;
  private readonly nozzles: AfterburnerNozzle[];
  private readonly scene = new Scene();
  private readonly flight = new Flight();
  private readonly overlay = new NodeMaterial();
  private target = blankTarget();
  private readonly tFlames = texture(this.target.texture);
  private readonly depth: ReturnType<typeof texture>;
  private readonly uTexel = uniform(new Vector2(1, 1));
  private readonly uPeak = uniform(1);
  private readonly uCover = uniform(0);
  private readonly uTint = uniform(new Color(1, 1, 1));
  private readonly prevClear = new Color();
  private scale = 1;
  private frames = 0;

  constructor(spec: AircraftSpec, readonly root: Object3D, depth: DepthTexture, tier: GraphicsTier) {
    this.depth = texture(depth);
    this.batch = new AfterburnerBatch({
      preset: 'afterburner-turbulent', flight: this.flight, capacity: 4, haze: false, responseSeconds: 0,
      backdrop: { color: this.depth, depth: this.depth } as never, ...SHAPE,
      // Each colour is held back by itself, so the hottest gas turns yellow-white as on film.
      hooks: { radiance: (rgb: TslVal) => rgb.div(rgb.div(this.uPeak).add(1.0)) as never },
    });
    const radius = (spec.visual?.exhaustRadiusM ?? DEFAULT_EXHAUST_RADIUS_M) * FLAME_FILL;
    const exits = spec.visual?.exhaustM ?? [[-15.0, -0.85, 0.1], [-15.0, 0.85, 0.1]];
    // [forward, right, down] from the centre of gravity; model axes are x right, y up, -z forward, and a flame streams along +z.
    this.nozzles = exits.map(([fx, ry, down]) => this.batch.add({ object: root, offset: { position: [ry!, -down!, -fx!] }, ...GAS, nozzleRadiusMeters: radius, throttle: 0 }));
    this.scene.add(this.batch.mesh);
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
    // Neighbouring pixels start their walk at different depths; the average over a small square takes the grain out.
    o.fragmentNode = Fn(() => {
      const c = vec4(0.0).toVar();
      for (const [x, y] of [[-0.75, -0.75], [0.75, -0.75], [-0.75, 0.75], [0.75, 0.75]]) c.addAssign(texSampleLod(this.tFlames, viewportUV.add(vec2(x!, y!).mul(this.uTexel)), 0.0).mul(0.25));
      // One bad pixel here would spread through the glow and the next frames.
      c.rgb.mulAssign(vec3(this.uTint as never));
      const sum = dot(c.rgb, vec3(1.0));
      return select(c.a.greaterThanEqual(0.0).and(sum.greaterThanEqual(0.0)).and(sum.lessThan(1000.0)), vec4(c.rgb, min(max(c.a, max(c.r, max(c.g, c.b)).div(this.uPeak).sub(0.04).mul(this.uCover)), 1.0)), vec4(0.0));
    })();
  }

  setTier(tier: GraphicsTier): void {
    const { scale, ...quality } = REHEAT_FLAME_TIERS[tier];
    this.scale = scale;
    this.batch.setQuality(quality);
  }

  update(f: ReheatFlamesFrame): void {
    this.flight.set({ altitudeMeters: Math.min(Math.max(f.altitudeM, 0), NOZZLE_KEEPS_UP.altitudeM), airspeedMetersPerSecond: Math.min(f.tasMs, NOZZLE_KEEPS_UP.tasMs) });
    this.batch.timeScale = f.paused ? 0 : 1;
    this.uPeak.value = FLAME_PEAK.night + (FLAME_PEAK.day - FLAME_PEAK.night) * f.day;
    const reheat = Math.min(Math.max(0, ...f.engines.map((e) => e.reheat)), 1);
    const part = (1 - reheat) * f.day;
    this.uCover.value = (FLAME_COVER.night + (FLAME_COVER.day - FLAME_COVER.night) * f.day) * (1 + part);
    const lift = 1 + (PART_REHEAT_LIFT - 1) * part;
    this.uTint.value.setRGB(1, 1 - (1 - PART_REHEAT_TINT.green) * part, 1 - (1 - PART_REHEAT_TINT.blue) * part);
    this.batch.uniforms.profile.exposure.value = (FLAME_EXPOSURE.night + (FLAME_EXPOSURE.day - FLAME_EXPOSURE.night) * f.day) * lift;
    this.shown.throttle = 0;
    this.nozzles.forEach((nozzle, i) => {
      const e = f.engines[i];
      nozzle.throttle = e ? flameThrottle(e.reheat) : 0;
      this.shown.throttle = Math.max(this.shown.throttle, nozzle.throttle);
    });
  }

  /** Draw the flames and lay them over `picture`. `depth` is the finished world's, `w` and `h` its size. */
  render(renderer: WebGPURenderer, camera: PerspectiveCamera, depth: DepthTexture, w: number, h: number, draw: (m: NodeMaterial) => void): void {
    // The first frame is always drawn, while the game still loads: making the shader takes a moment.
    this.shown.drawn = this.frames++ === 0 || (this.root.visible && this.shown.throttle > 0);
    if (!this.shown.drawn) return;
    const tw = Math.max(Math.round(w * this.scale), 2);
    const th = Math.max(Math.round(h * this.scale), 2);
    if (this.target.width !== tw || this.target.height !== th) {
      retireTarget(this.target);
      this.target = blankTarget();
      this.target.setSize(tw, th);
      this.tFlames.value = this.target.texture;
      this.uTexel.value.set(1 / tw, 1 / th);
    }
    this.root.updateWorldMatrix(true, false);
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
    this.batch.dispose();
    this.overlay.dispose();
    this.target.dispose();
  }
}
