import { DataTexture, FloatType, HalfFloatType, LinearFilter, Matrix4, NearestFilter, NoBlending, RGBAFormat, Vector2, Vector3, Vector4, type PerspectiveCamera, type Texture } from 'three';
import { NodeMaterial, RenderTarget } from 'three/webgpu';
import {
  Fn, If, Loop, abs, clamp, cos, dot, exp, float, floor, fract, getViewPosition, int, length, max, min, mix, normalize, pow, sin, smoothstep, step, texture, uniformTexture, uniform, uv, vec2, vec3, vec4,
  viewportUV,
} from 'three/tsl';
import { NEAR_MAP, horizonVisNode } from './horizonShadow';
import { retireTarget } from './retireTargets';
import { ignNode, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { wxSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { isFarDepth } from './depthDir';

// Light in the air: sun shafts, sea mist along the cliffs and snow blowing off the ridges (`?air=0` turns it off).
//
// The fog and the sky already colour the air as if the sun reached all of it. Here the line of sight is walked in a small picture (a third of the
// size of the world picture on High) and at each step the cloud and mountain shadows say how much sun there really is. Air that gets more sun than
// the average around the aircraft is brightened and air that gets less is darkened, so shafts and the shadow behind a mountain show, and an even sky
// (clear or overcast) is left exactly as it was.
//
// The same walk picks up two kinds of thicker air from a map of the land around the aircraft (AIR_MAP pixels over the near mountain-shadow map):
//   spray: along steep coast, up to about the height of the cliff, thickest where the wind blows in from the sea;
//   snow plumes: behind sharp snowy ridges, streaming downwind at the height of the crest.
//
// The walk takes few steps, each pixel starting at another point; the frame blending (taa.ts), which lays the result over the picture, smooths them.

/** How the world picture's size is divided for this pass, per graphics tier (0 = off). */
export const AIR_LIGHT_DIVISOR = { low: 0, medium: 4, high: 3, ultra: 2 } as const;
const STEPS = 14;
const REACH_M = 14000;
const MAX_STORED_DIST = REACH_M * 1.5;
const AIR_MAP = 768;
const AVERAGE_SPOTS = 24;
const NEAR_EXTENT_M = NEAR_MAP.size * NEAR_MAP.texelM;

const finiteRange = (x: TslVal, lo: number, hi: number, fallback: number): TslVal =>
  x.greaterThanEqual(lo).and(x.lessThanEqual(hi)).select(x, float(fallback));

/** How much sea spray and mist hangs along the cliffs for a surface wind (m/s): a trace from the swell alone, full from a gale. */
export function cliffMistAmount(windMs: number): number {
  const t = Math.min(Math.max((windMs - 5) / 15, 0), 1);
  return 0.08 + 0.92 * t * t * (3 - 2 * t);
}

/** How much snow the wind lifts off the ridges: none below about 8 m/s, full from 20 m/s. Wet snow (above freezing) stays down. */
export function snowPlumeAmount(windMs: number, tempC: number): number {
  const t = Math.min(Math.max((windMs - 8) / 12, 0), 1);
  const dry = Math.min(Math.max((1.5 - tempC) / 2.5, 0), 1);
  return t * t * (3 - 2 * t) * dry;
}

/** The height map the air map is made from (horizonShadow.ts). `draws` changes whenever it was drawn again. */
export interface HeightSource {
  heightMap(): { texture: Texture; e: number; n: number; draws: number } | null;
}

export interface AirLightFrame {
  camera: PerspectiveCamera;
  heights: HeightSource | null;
  /** Wind near the ground on the ridges, blowing towards (east, north), m/s. */
  windE: number;
  windN: number;
  tempC: number;
  snowlineM: number;
  visibilityM: number;
  /** Seconds of weather time. */
  clock: number;
}

const blank = new DataTexture(new Float32Array([0, 0, 1, MAX_STORED_DIST]), 1, 1, RGBAFormat, FloatType);
blank.needsUpdate = true;

/** What the frame blending needs to lay the result over the world picture. */
export const airLightUniforms = {
  /** R sunlight scattered to the eye, G skylight scattered to the eye, B what is left of the light from behind, A distance of the pixel (m). */
  tex: uniformTexture(blank),
  size: uniform(new Vector2(1, 1)),
  on: uniform(0),
};

/** Lay the air over `col` (scene light) at `at` (0..1 on the screen, y down) for a surface `dist` metres away. */
export function airOverNode(at: TslVal, dist: TslVal): { apply(col: TslVal): TslVal } {
  const u = airLightUniforms;
  const air = vec3(0.0, 0.0, 1.0).toVar();
  const dClamped = min(finiteRange(dist, 0.0, 1.0e6, REACH_M), float(REACH_M)).toVar();
  If(u.on.greaterThan(0.5), () => {
    const p = at.mul(u.size).sub(0.5).toVar();
    const base = floor(p).toVar();
    const f = p.sub(base).toVar();
    const sum = vec3(0.0).toVar();
    const wSum = float(0.0).toVar();
    // The four small pixels around, those at another distance counting for next to nothing: no halo along a ridge.
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const s = texSampleLod(u.tex, clamp(base.add(vec2(ox + 0.5, oy + 0.5)).div(u.size), 0.0, 1.0), 0).toVar();
      const sx = finiteRange(s.x, -4.0, 8.0, 0.0);
      const sy = finiteRange(s.y, 0.0, 4.0, 0.0);
      const sz = finiteRange(s.z, 0.0, 1.0, 1.0);
      const sw = finiteRange(s.w, 0.0, MAX_STORED_DIST, MAX_STORED_DIST);
      const wx = ox ? f.x : float(1.0).sub(f.x);
      const wy = oy ? f.y : float(1.0).sub(f.y);
      const off = abs(min(sw, REACH_M).sub(dClamped)).div(dClamped.mul(0.06).add(4.0));
      const w = wx.mul(wy).add(0.02).div(off.mul(off).add(0.02));
      sum.addAssign(vec3(sx, sy, sz).mul(w));
      wSum.addAssign(w);
    }
    // None at this distance (an aerial, a rail or an edge against the sky): clear air. Dividing the almost nothing found by 0.0001 made it black.
    air.assign(sum.add(vec3(0.0, 0.0, 1e-4)).div(wSum.add(1e-4)));
  });
  const sunCol = vec3(wxTslUniforms.tint).mul(wxTslUniforms.light.y).mul(1.35);
  const skyCol = vec3(wxTslUniforms.amb).mul(wxTslUniforms.light.y).mul(0.62);
  // Air in more sun than the average adds sunlight. Air in less sun takes some of the light away in every colour alike: taking the sun's own colour
  // off a dark sea would turn it blue.
  const airX = clamp(finiteRange(air.x, -4.0, 8.0, 0.0), -4.0, 8.0).toVar();
  const airY = clamp(finiteRange(air.y, 0.0, 4.0, 0.0), 0.0, 4.0).toVar();
  const airZ = clamp(finiteRange(air.z, 0.0, 1.0, 1.0), 0.0, 1.0).toVar();
  const add = sunCol.mul(max(airX, 0.0)).add(skyCol.mul(airY)).toVar();
  const keep = airZ.mul(max(exp(min(airX, 0.0).mul(2.5)), 0.55)).toVar();
  return { apply: (col) => col.mul(keep).add(add) };
}

export class AirLight {
  private target: RenderTarget | null = null;
  private readonly mapTarget: RenderTarget;
  private divisor = 0;
  private w = 2;
  private h = 2;
  private readonly tHeights: ReturnType<typeof texture>;
  private readonly tMap: ReturnType<typeof texture>;
  private readonly bakeWind = uniform(new Vector2(1, 0));
  private readonly bakeSnow = uniform(400);
  private readonly uProjInv = uniform(new Matrix4());
  private readonly uRot = uniform(new Matrix4());
  private readonly uCam = uniform(new Vector3());
  private readonly uMapOff = uniform(new Vector2());
  /** x haze per metre, y spray per metre, z snow plume per metre. */
  private readonly uAir = uniform(new Vector4(0, 0, 0, 1));
  private readonly uDrift = uniform(new Vector2());
  private readonly uWindDir = uniform(new Vector2(1, 0));
  private readonly uMapOn = uniform(0);
  private readonly uFrame = uniform(0);
  private bakeMat: NodeMaterial | null = null;
  private readonly marchMat: NodeMaterial;
  private readonly blurMat: NodeMaterial;
  private raw: RenderTarget | null = null;
  private readonly tRaw = uniformTexture(blank);
  private bakedDraws = -1;
  private bakedDir = new Vector2(9, 9);
  private mapE = 0;
  private mapN = 0;
  private frame = 0;
  private lastClock = 0;

  constructor(private readonly tDepth: ReturnType<typeof texture>, private readonly draw: (m: NodeMaterial, t: RenderTarget | null) => void) {
    this.mapTarget = new RenderTarget(AIR_MAP, AIR_MAP, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false });
    this.mapTarget.texture.minFilter = LinearFilter;
    this.mapTarget.texture.magFilter = LinearFilter;
    this.tHeights = uniformTexture(blank);
    this.tMap = texture(this.mapTarget.texture);
    this.marchMat = this.makeMarch();
    this.blurMat = this.makeBlur();
  }

  setDivisor(d: number): void {
    if (d === this.divisor) return;
    this.divisor = d;
    this.resize(this.w, this.h);
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    retireTarget(this.target);
    retireTarget(this.raw);
    this.target = null;
    this.raw = null;
    airLightUniforms.tex.value = blank;
    airLightUniforms.on.value = 0;
    if (this.divisor <= 0) return;
    const tw = Math.max(2, Math.round(w / this.divisor));
    const th = Math.max(2, Math.round(h / this.divisor));
    const make = (): RenderTarget => {
      const rt = new RenderTarget(tw, th, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false });
      rt.texture.minFilter = NearestFilter;
      rt.texture.magFilter = NearestFilter;
      return rt;
    };
    this.raw = make();
    this.target = make();
    airLightUniforms.tex.value = this.target.texture;
    airLightUniforms.size.value.set(tw, th);
  }

  /** Call after the world is drawn, before the frames are blended. */
  render(f: AirLightFrame): void {
    if (!this.target || !this.raw) return;
    this.updateMap(f);
    const cam = f.camera;
    this.uProjInv.value.copy(cam.projectionMatrixInverse);
    this.uRot.value.extractRotation(cam.matrixWorld);
    this.uCam.value.set(cam.position.x, cam.position.y, -cam.position.z);
    this.uMapOff.value.set(cam.position.x - this.mapE, -cam.position.z - this.mapN);
    const wind = Math.hypot(f.windE, f.windN);
    this.uAir.value.set(
      Math.min(2.6 / Math.max(f.visibilityM, 4000), 1.5e-4),
      cliffMistAmount(wind) / 260,
      snowPlumeAmount(wind, f.tempC) / 55,
      0,
    );
    if (wind > 0.5) this.uWindDir.value.set(f.windE / wind, f.windN / wind);
    const dt = Math.min(Math.max(f.clock - this.lastClock, 0), 1);
    this.lastClock = f.clock;
    this.uDrift.value.x = (this.uDrift.value.x + f.windE * dt) % 1.9e6;
    this.uDrift.value.y = (this.uDrift.value.y + f.windN * dt) % 1.9e6;
    this.uFrame.value = this.frame++ % 64;
    this.draw(this.marchMat, this.raw);
    this.tRaw.value = this.raw.texture;
    this.draw(this.blurMat, this.target);
    airLightUniforms.on.value = 1;
  }

  private updateMap(f: AirLightFrame): void {
    const src = f.heights?.heightMap() ?? null;
    this.uMapOn.value = src ? 1 : 0;
    if (!src) return;
    const speed = Math.max(Math.hypot(f.windE, f.windN), 1e-3);
    const dx = f.windE / speed;
    const dy = f.windN / speed;
    const turned = this.bakedDir.x * dx + this.bakedDir.y * dy < 0.985 || this.bakedDir.x > 1;
    if (src.draws === this.bakedDraws && !turned) return;
    if (!this.bakeMat) {
      this.tHeights.value = src.texture;
      this.bakeMat = this.makeBake();
    }
    this.tHeights.value = src.texture;
    this.bakeWind.value.set(dx, dy);
    this.bakeSnow.value = f.snowlineM;
    this.draw(this.bakeMat, this.mapTarget);
    this.bakedDraws = src.draws;
    this.bakedDir.set(dx, dy);
    this.mapE = src.e;
    this.mapN = src.n;
  }

  /** R cliff height (m), G spray 0..1, B crest height (m), A plume 0..1. East is right and south is down, like the height map. */
  private makeBake(): NodeMaterial {
    const mat = plain();
    mat.fragmentNode = Fn(() => {
      const here = uv().toVar();
      const at = (eastM: TslVal, northM: TslVal): TslVal => texSampleLod(this.tHeights, here.add(vec2(eastM, northM.negate()).div(NEAR_EXTENT_M)), 0).x;
      const wind = this.bakeWind;
      const h0 = at(float(0.0), float(0.0)).toVar();
      const top = h0.toVar();
      const sea = float(1.0).sub(step(0.8, h0)).toVar();
      const seaUp = float(0.0).toVar();
      for (const r of [70, 170, 300]) {
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4 + r;
          const e = Math.cos(a);
          const n = Math.sin(a);
          const h = at(float(e * r), float(n * r)).toVar();
          top.assign(max(top, h.mul(r > 200 ? 0.8 : 1)));
          const wet = float(1.0).sub(step(0.8, h)).mul(1 - r / 420);
          sea.assign(max(sea, wet));
          seaUp.addAssign(float(1.0).sub(step(0.8, h)).mul(max(dot(wind, vec2(e, n)).negate(), 0.0)));
        }
      }
      const onshore = smoothstep(0.4, 3.0, seaUp);
      const spray = smoothstep(14.0, 70.0, top.sub(min(h0, 5.0))).mul(sea).mul(mix(float(0.3), float(1.0), onshore));

      const crest = float(0.0).toVar();
      const plume = float(0.0).toVar();
      Loop({ start: int(0), end: int(20), type: 'int', condition: '<' }, ({ i }) => {
        const d = float(i as unknown as TslVal).mul(30.0);
        const q = wind.mul(d.negate()).toVar();
        const h = at(q.x, q.y).toVar();
        const up = q.sub(wind.mul(72.0));
        const down = q.add(wind.mul(72.0));
        const sharp = h.sub(at(up.x, up.y).add(at(down.x, down.y)).mul(0.5));
        const s = smoothstep(7.0, 26.0, sharp).mul(smoothstep(0.0, 260.0, h.sub(this.bakeSnow))).mul(exp(d.div(-230.0)));
        If(s.greaterThan(plume), () => {
          plume.assign(s);
          crest.assign(h);
        });
      });
      return vec4(
        finiteRange(top, -500.0, 5000.0, 0.0),
        finiteRange(spray, 0.0, 1.0, 0.0),
        finiteRange(crest, -500.0, 5000.0, 0.0),
        finiteRange(plume, 0.0, 1.0, 0.0),
      );
    })();
    return mat;
  }

  /** Averages each pixel with its neighbours at about the same distance: they started their walks at other points, so together they saw many more. */
  private makeBlur(): NodeMaterial {
    const mat = plain();
    mat.fragmentNode = Fn(() => {
      const size = airLightUniforms.size;
      const p = floor(viewportUV.mul(size)).add(0.5).toVar();
      const at = (ox: number, oy: number): TslVal => texSampleLod(this.tRaw, clamp(p.add(vec2(ox, oy)), vec2(0.5), size.sub(0.5)).div(size), 0);
      const mid = at(0, 0).toVar();
      const midW = finiteRange(mid.w, 0.0, MAX_STORED_DIST, MAX_STORED_DIST).toVar();
      const midRgb = vec3(finiteRange(mid.x, -4.0, 8.0, 0.0), finiteRange(mid.y, 0.0, 4.0, 0.0), finiteRange(mid.z, 0.0, 1.0, 1.0));
      const here = min(midW, REACH_M).toVar();
      const sum = midRgb.toVar();
      const wSum = float(1.0).toVar();
      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          if (ox === 0 && oy === 0) continue;
          const s = at(ox, oy).toVar();
          const sW = finiteRange(s.w, 0.0, MAX_STORED_DIST, MAX_STORED_DIST);
          const sRgb = vec3(finiteRange(s.x, -4.0, 8.0, 0.0), finiteRange(s.y, 0.0, 4.0, 0.0), finiteRange(s.z, 0.0, 1.0, 1.0));
          const off = min(sW, REACH_M).sub(here).div(here.mul(0.10).add(6.0));
          const w = exp(off.mul(off).negate()).mul(Math.exp(-(ox * ox + oy * oy) / 6)).toVar();
          sum.addAssign(sRgb.mul(w));
          wSum.addAssign(w);
        }
      }
      return vec4(sum.div(max(wSum, 1e-4)), midW);
    })();
    return mat;
  }

  private makeMarch(): NodeMaterial {
    const mat = plain();
    mat.fragmentNode = Fn(() => {
      const at = viewportUV.toVar();
      const depth = this.tDepth.sample(at).r.toVar();
      const posV = getViewPosition(at, depth, this.uProjInv).toVar();
      const isSky = isFarDepth(depth);
      const posLen = length(posV).toVar();
      const dist = isSky.select(float(MAX_STORED_DIST), min(finiteRange(posLen, 0.0, MAX_STORED_DIST, MAX_STORED_DIST), float(MAX_STORED_DIST))).toVar();
      const dir = this.uRot.mul(vec4(posV.div(max(posLen, 1e-4)), 0.0)).xyz.toVar();
      const en = vec2(dir.x, dir.z.negate()).toVar();
      // The sea leaves no depth behind, so the walk stops at sea level by itself.
      const toSea = max(this.uCam.y, 0.0).div(max(dir.y.negate(), 1e-5));
      const reach = min(min(dist, toSea), float(REACH_M)).toVar();
      const average = finiteRange(averageSun().toVarying('vAverageSun') as TslVal, 0.0, 1.0, 0.5).toVar();
      const jit = fract(ignNode(at.mul(airLightUniforms.size)).add(this.uFrame.mul(0.61803))).toVar();
      const sunCos = dot(vec3(en, dir.y), wxTslUniforms.sun).toVar();
      const fwd = max(sunCos, 0.0).toVar();
      const f2 = fwd.mul(fwd).toVar();
      const f4 = f2.mul(f2).toVar();
      const f5 = f4.mul(fwd);
      const f6 = f4.mul(f2);
      const f8 = f4.mul(f4);
      const f16 = f8.mul(f8);
      const f40 = f16.mul(f16).mul(f8);
      const phHaze = float(0.35).add(f5.mul(1.4)).add(f40.mul(2.2)).toVar();
      const phDrop = float(0.55).add(f6.mul(1.3)).toVar();
      const sun = float(0.0).toVar();
      const sky = float(0.0).toVar();
      const left = float(1.0).toVar();
      Loop({ start: int(0), end: int(STEPS), type: 'int', condition: '<' }, ({ i }) => {
        const k = float(i as unknown as TslVal).toVar();
        const s = k.add(jit).div(STEPS);
        const t = reach.mul(s).mul(s).toVar();
        const dt = reach.mul(k.mul(2.0).add(1.0)).div(STEPS * STEPS).toVar();
        const rel = en.mul(t).toVar();
        const z = this.uCam.y.add(dir.y.mul(t)).add(t.mul(t).div(2 * 6371000)).toVar();
        const thick = float(0.0).toVar();
        const mapUv = vec2(rel.x.add(this.uMapOff.x), rel.y.add(this.uMapOff.y).negate()).div(NEAR_EXTENT_M).add(0.5).toVar();
        const edge = max(abs(mapUv.x.sub(0.5)), abs(mapUv.y.sub(0.5)));
        If(this.uMapOn.greaterThan(0.5).and(edge.lessThan(0.495)).and(z.lessThan(2600.0)), () => {
          const m = texSampleLod(this.tMap, mapUv, 0).toVar();
          const mx = finiteRange(m.x, -500.0, 5000.0, 0.0);
          const my = finiteRange(m.y, 0.0, 1.0, 0.0);
          const mz = finiteRange(m.z, -500.0, 5000.0, 0.0);
          const mw = finiteRange(m.w, 0.0, 1.0, 0.0);
          If(my.add(mw).greaterThan(0.01), () => {
            const world = vec2(this.uCam.x, this.uCam.z).add(rel).sub(this.uDrift);
            const puff = texSampleLod(wxTslUniforms.noiseTex, world.div(1900.0).add(vec2(z.div(2600.0), 0.0)), 1.0).r.toVar();
            // Snow streams off a crest in threads along the wind: the same noise, drawn out 5 times that way.
            const wd = this.uWindDir;
            const thread = texSampleLod(wxTslUniforms.noiseTex, vec2(dot(world, wd).div(3100.0), world.y.mul(wd.x).sub(world.x.mul(wd.y)).div(620.0)), 0.5).r.toVar();
            const tall = max(mx, 25.0).mul(0.45);
            const spray = my.mul(this.uAir.y).mul(exp(max(z, 0.0).div(tall).negate())).mul(smoothstep(0.25, 0.75, puff).mul(1.5).add(0.15));
            const off = z.sub(mz).sub(5.0).div(13.0);
            const plume = mw.mul(this.uAir.z).mul(exp(off.mul(off).negate())).mul(smoothstep(0.42, 0.68, thread).mul(smoothstep(0.2, 0.6, puff)).mul(2.2));
            thick.assign(finiteRange(spray.add(plume).mul(smoothstep(0.495, 0.44, edge)), 0.0, 0.5, 0.0));
          });
        });
        const lit = finiteRange(wxSunVisNode(rel, z).mul(horizonVisNode(rel, z)), 0.0, 1.0, 1.0).toVar();
        const haze = this.uAir.x.mul(exp(max(z, 0.0).div(-1100.0))).mul(dt);
        const stop = float(1.0).sub(exp(thick.mul(dt).negate())).toVar();
        sun.addAssign(left.mul(haze.mul(lit.sub(average)).mul(phHaze).add(stop.mul(lit).mul(phDrop))));
        sky.addAssign(left.mul(stop));
        left.mulAssign(float(1.0).sub(stop));
      });
      return vec4(
        finiteRange(sun, -4.0, 8.0, 0.0),
        finiteRange(sky, 0.0, 4.0, 0.0),
        finiteRange(left, 0.0, 1.0, 1.0),
        dist,
      );
    })();
    return mat;
  }

  dispose(): void {
    this.target?.dispose();
    this.mapTarget.dispose();
    this.raw?.dispose();
    this.blurMat.dispose();
    this.marchMat.dispose();
    this.bakeMat?.dispose();
  }
}

/**
 * Share of the sun that gets through the clouds on average around the aircraft. It is worked out where the picture's corners are set up, so once a
 * corner and not once a pixel, and with the very shadows the walk uses: an average from the simulation's own clouds was a little off, and then the
 * whole sky turned pale.
 */
const averageSun = Fn((): TslVal => {
  const sum = float(0.0).toVar();
  Loop({ start: int(0), end: int(AVERAGE_SPOTS), type: 'int', condition: '<' }, ({ i }) => {
    const k = float(i as unknown as TslVal).toVar();
    const r = pow(k.add(0.5).div(AVERAGE_SPOTS), 0.8).mul(REACH_M);
    const a = k.mul(2.39996);
    sum.addAssign(wxSunVisNode(vec2(cos(a), sin(a)).mul(r), float(200.0)));
  });
  return sum.div(AVERAGE_SPOTS);
}) as unknown as () => TslVal;

function plain(): NodeMaterial {
  const m = new NodeMaterial();
  m.depthTest = false;
  m.depthWrite = false;
  m.fog = false;
  m.toneMapped = false;
  m.blending = NoBlending;
  return m;
}
