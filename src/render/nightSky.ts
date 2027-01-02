import { AdditiveBlending, BackSide, HalfFloatType, Mesh, RenderTarget, SphereGeometry, Vector3 } from 'three';
import { MeshBasicNodeMaterial, NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu';
import {
  abs, cameraPosition, clamp, cross, dot, exp, float, floor, Fn, fract, If, length, Loop, max, mix, modelViewProjection, normalize, positionLocal, pow, sin,
  smoothstep, sqrt, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { NIGHT_LIGHT, SKY_LIGHT } from './sky';
import { PLANET_RADIUS_M } from './tsl/atmosphereNodes';
import type { TslVal } from './tsl/noiseNodes';
import { farClipZ } from './depthDir';

/**
 * The northern lights and the moon's disc, on a dome of their own that is only drawn at night, so the day pays nothing for them. The moon's LIGHT is
 * the scene's sun light turned round (`setMoon` in sky.ts): hills, houses and rocks then throw moon shadows with what is already there.
 *
 * The northern lights are three folded curtains that stand along the magnetic east-west line between 96 and 300 km up. A ray is followed through that
 * height in steps; where it crosses a curtain the crossing is worked out exactly from the two ends of the step, so the thin sheets stay sharp and free
 * of bands with only a few steps.
 */
const STEPS = 16;
/** The curtains are drawn into a round map of the sky (straight up in the middle, the horizon on the rim) and that is stretched over the dome. They
 * drift slowly and are 100 km away, so one drawing serves a few frames; doing the sums for every pixel of a 4K sky would cost many milliseconds. */
const MAP_PX = 1152;
const MAP_EVERY = 3;
const H0 = 94;
const H1 = 300;

const hash = (n: TslVal): TslVal => fract(sin(n.mul(127.1)).mul(43758.5453));
/** Smooth one-dimensional noise, 0 to 1. */
const noise1 = Fn(([x]: [TslVal]) => {
  const i = floor(x);
  const f = fract(x);
  return mix(hash(i), hash(i.add(1.0)), f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
});

/** Height of a ray in km after `s` km along the ground, with the ground curving away. */
const rayKm = (slope: TslVal, s: TslVal): TslVal => s.mul(slope).add(s.mul(s).div(2 * (PLANET_RADIUS_M / 1000)));
/** Distance along the ground, in km, at which the ray has reached `h` km. */
const groundKm = (slope: TslVal, h: TslVal): TslVal => {
  const R = PLANET_RADIUS_M / 1000;
  return sqrt(slope.mul(slope).add(h.mul(2 / R))).sub(slope).mul(R);
};

/** The running sum across a sheet whose brightness is 1 / (1 + x^2)^1.5. */
const across = (x: TslVal): TslVal => x.div(sqrt(x.mul(x).add(1.0)));

const uAurora = uniform(0);
const uTime = uniform(0);
const uMoonDir = uniform(new Vector3(0, 1, 0));
const uMoonLit = uniform(new Vector3(0, 0, 1));
const uMoon = uniform(0);

/** Light of the curtains towards `d` (x east, y up, z south). */
const auroraNode = Fn(([d]: [TslVal]) => {
  const horiz = max(length(d.xz), 1e-3);
  const slope = d.y.div(horiz);
  // Magnetic north lay about 20 degrees west of true north over Iceland, and the curtains stand along the lines of equal magnetic latitude.
  const c = Math.cos(0.35);
  const s0 = Math.sin(0.35);
  const e = d.x.div(horiz);
  const n = d.z.negate().div(horiz);
  const du = e.mul(c).add(n.mul(s0));
  const dv = n.mul(c).sub(e.mul(s0));
  const cu = cameraPosition.x.mul(0.001);
  const cv = cameraPosition.z.mul(-0.001);
  const u0 = cu.mul(c).add(cv.mul(s0));
  const v0 = cv.mul(c).sub(cu.mul(s0));
  const T = uTime;
  const warp = (u: TslVal, k: number): TslVal =>
    sin(u.div(95).add(T.mul(0.021)).add(k * 2.1)).mul(26)
      .add(sin(u.div(37).sub(T.mul(0.043)).add(k * 4.7)).mul(10))
      .add(sin(u.div(17.0).add(T.mul(0.11)).add(k * 1.3)).mul(1.3));
  const offs = [-10, 95, 210];
  const wide = [1.5, 2.2, 3.2];
  const power = [1.0, 0.85, 0.7];
  const prevS = groundKm(slope, float(H0)).toVar();
  const prevF = offs.map((o, k) => v0.add(prevS.mul(dv)).sub(warp(u0.add(prevS.mul(du)), k)).sub(o).toVar());
  const sum = vec3(0.0).toVar();
  // A real loop in the shader, not one written out: 48 copies of the curtain took the graphics driver two minutes to compile.
  Loop(STEPS, ({ i }) => {
    const h = pow(float(i).add(1.0).div(STEPS), 1.7).mul(H1 - H0).add(H0);
    const s = groundKm(slope, h).toVar();
    const ds = s.sub(prevS).toVar();
    const mid = prevS.add(s).mul(0.5).toVar();
    for (let k = 0; k < offs.length; k++) {
      const F = v0.add(s.mul(dv)).sub(warp(u0.add(s.mul(du)), k)).sub(offs[k]!).toVar();
      // Seen along its length a sheet is blurred by the step, or its folds would show as the teeth of a comb.
      const Fm = v0.add(mid.mul(dv)).sub(warp(u0.add(mid.mul(du)), k)).sub(offs[k]!).toVar();
      // Where the ray grazes a fold the sheet bends away inside one step; without the bend in the width each step would draw its own tooth.
      const bend = abs(Fm.sub(F.add(prevF[k]!).mul(0.5)));
      const w = ds.mul(abs(du)).mul(0.07).add(wide[k]!).add(bend.min(12.0).mul(0.6)).toVar();
      const dF = F.sub(prevF[k]!);
      const safe = dF.greaterThanEqual(0.0).select(max(dF, 1e-3), dF.min(-1e-3));
      // The curtain is brightest in its middle and `w` km thick; this is the exact sum over each half of the step.
      const half = (from: TslVal, to: TslVal): TslVal => {
        const d = to.sub(from);
        const sd = d.greaterThanEqual(0.0).select(max(d, 1e-3), d.min(-1e-3));
        return ds.mul(0.5).mul(w).mul(across(to.div(w)).sub(across(from.div(w)))).div(sd).toVar() as unknown as TslVal;
      };
      const near = half(prevF[k]!, Fm);
      const far = half(Fm, F);
      const through = near.add(far).toVar();
      If(through.greaterThan(0.002), () => {
        // Where the ray crosses the sheet: first by the straight line between the ends of the step, then once more from there, because the sheet is folded.
        const at = clamp(prevF[k]!.negate().div(safe), 0.0, 1.0);
        const sFirst = prevS.add(ds.mul(at)).toVar();
        const miss = v0.add(sFirst.mul(dv)).sub(warp(u0.add(sFirst.mul(du)), k)).sub(offs[k]!);
        const crossing = clamp(sFirst.sub(miss.mul(ds).div(safe)), prevS, s);
        // A ray that only grazes the sheet has no crossing: it takes the middle of what it passes through, which moves smoothly from step to step.
        const middle = prevS.add(ds.mul(near.mul(0.25).add(far.mul(0.75)).div(through)));
        const sc = mix(middle, crossing, smoothstep(0.6, 2.4, abs(dF).div(w))).toVar();
        const hc = rayKm(slope, sc).toVar();
        const u = u0.add(sc.mul(du)).toVar();
        // Rays: thin upright streaks that wander along the curtain, inside slower bright and dark stretches.
        // Looking along a curtain, many streaks lie behind one another and run together; one by one they would show as the teeth of a comb.
        const span = w.mul(abs(du)).mul(ds).div(max(abs(dF), 1e-3)).div(3.0);
        const single = float(1.0).div(span.mul(span).add(1.0));
        const streaks = noise1(u.div(1.9).add(T.mul(0.55)).add(k * 17)).mul(0.55).add(noise1(u.div(5.3).sub(T.mul(0.31)).add(k * 31)).mul(0.75));
        const rays = mix(0.65, streaks, single).toVar();
        const patch = smoothstep(0.18, 0.85, noise1(u.div(64).add(T.mul(0.035)).add(k * 7.7)));
        const foot = float(103.0).sub(rays.mul(5.0)).toVar();
        const up = max(hc.sub(foot), 0.0);
        const edge = smoothstep(-3.5, 2.5, hc.sub(foot));
        const green = edge.mul(exp(up.div(rays.mul(26.0).add(13.0)).negate()));
        const red = smoothstep(150.0, 215.0, hc).mul(exp(max(hc.sub(220.0), 0.0).div(60.0).negate()));
        const pink = smoothstep(-7.0, -1.0, hc.sub(foot)).mul(float(1.0).sub(smoothstep(-1.0, 6.0, hc.sub(foot)))).mul(rays);
        const col = vec3(0.10, 1.0, 0.36).mul(green).mul(rays.mul(0.85).add(0.25))
          .add(vec3(0.62, 0.09, 0.16).mul(red).mul(0.10))
          .add(vec3(0.70, 0.20, 0.55).mul(pink).mul(0.20));
        sum.addAssign(col.mul(through).mul(patch).mul(power[k]!));
      });
      prevF[k]!.assign(F);
    }
    prevS.assign(s);
  });
  // Thicker air low down dims it.
  const air = exp(float(-0.09).div(max(d.y, 0.02)));
  return sum.mul(air).mul(smoothstep(0.0, 0.05, d.y)).mul(0.024);
});

const moonNode = Fn(([d]: [TslVal]) => {
  const m = uMoonDir as unknown as TslVal;
  const right = normalize(cross(vec3(0.0, 1.0, 0.0), m));
  const upv = cross(m, right);
  // A little larger than life (0.33 instead of 0.26 degrees), as the eye remembers it.
  const p = vec2(dot(d, right), dot(d, upv)).div(0.0058);
  const r2 = dot(p, p);
  const front = smoothstep(0.0, 0.5, dot(d, m));
  const z = sqrt(max(float(1.0).sub(r2), 0.0));
  const nrm = right.mul(p.x).add(upv.mul(p.y)).sub(m.mul(z));
  const day = smoothstep(-0.03, 0.16, dot(nrm, uMoonLit as unknown as TslVal));
  const seas = noise1(p.x.mul(2.3).add(noise1(p.y.mul(2.9).add(3.0)).mul(2.0)).add(9.0)).mul(noise1(p.y.mul(2.1).add(p.x).add(21.0)));
  const face = mix(1.0, 0.55, smoothstep(0.18, 0.5, seas));
  const disc = float(1.0).sub(smoothstep(0.90, 1.0, r2));
  const redden = mix(vec3(1.0, 0.62, 0.34), vec3(1.0, 0.96, 0.88), smoothstep(0.02, 0.28, m.y));
  return redden.mul(disc).mul(day.mul(face).mul(2.4).add(0.012)).mul(front);
});

export class NightSky {
  readonly mesh: Mesh;
  private map = new RenderTarget(MAP_PX, MAP_PX, { type: HalfFloatType, depthBuffer: false, generateMipmaps: false });
  private quad: QuadMesh;
  private frame = 0;
  /** 0 quiet to 1 a great display. */
  activity: number;

  constructor(activity: number) {
    this.activity = activity;
    const draw = new NodeMaterial();
    draw.toneMapped = false;
    draw.fragmentNode = Fn(() => {
      const p = uv().mul(2.0).sub(1.0).toVar();
      const r2 = dot(p, p).toVar();
      const col = vec3(0.0).toVar();
      If(r2.lessThan(1.0), () => {
        const up = float(1.0).sub(r2).div(r2.add(1.0));
        col.assign(auroraNode(vec3(p.x.mul(up.add(1.0)), up, p.y.mul(up.add(1.0)))));
      });
      return vec4(col, 1.0);
    })();
    this.quad = new QuadMesh(draw);
    const material = new MeshBasicNodeMaterial({ side: BackSide, transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending, fog: false });
    material.vertexNode = Fn(() => {
      const clip = modelViewProjection;
      return vec4(clip.xy, farClipZ(clip.w, 3e-7), clip.w);
    })();
    material.colorNode = Fn(() => {
      const d = normalize(positionLocal).toVar();
      const col = vec3(0.0).toVar();
      // The map holds (east, south) / (1 + up).
      const at = d.xz.div(d.y.max(0.0).add(1.0)).mul(0.5).add(0.5);
      col.assign(texture(this.map.texture, at).rgb.mul(uAurora).mul(smoothstep(0.0, 0.02, d.y)));
      col.addAssign(moonNode(d).mul(uMoon));
      return vec4(col, 1.0);
    })();
    this.mesh = new Mesh(new SphereGeometry(100000, 32, 16), material);
    this.mesh.frustumCulled = false;
    // After the sky and the ground, before the clouds (10), which then cover it.
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  /** Draws the map of the curtains; call before the scene is drawn. */
  render(renderer: WebGPURenderer): void {
    if (uAurora.value <= 0.004 || this.frame++ % MAP_EVERY !== 0) return;
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(this.map);
    this.quad.render(renderer);
    renderer.setRenderTarget(before);
  }

  /** `timeS` runs on with the mission. Returns how much light the display throws on the ground, 0 to 1. */
  update(camera: Vector3, timeS: number): number {
    const dark = Math.min(1, Math.max(0, (SKY_LIGHT.night - 0.55) / 0.4));
    // It swells and fades over minutes.
    const swell = 0.62 + 0.38 * Math.sin(timeS / 71) * Math.sin(timeS / 173 + 1.1);
    uAurora.value = dark * this.activity * swell;
    uTime.value = timeS % 20000;
    uMoon.value = NIGHT_LIGHT.moonUp;
    (uMoonDir.value as Vector3).copy(NIGHT_LIGHT.moonDir);
    (uMoonLit.value as Vector3).copy(NIGHT_LIGHT.sunDir);
    this.mesh.visible = uAurora.value > 0.004 || uMoon.value > 0.01;
    this.mesh.position.copy(camera);
    return uAurora.value;
  }
}

/** How lively the northern lights are on a night (0.12 quiet to 1 a storm), the same every time that night is flown. Most nights are quiet. */
export function auroraActivity(dayOfYear: number): number {
  const s = Math.sin(dayOfYear * 12.9898 + 4.1) * 43758.5453;
  const r = s - Math.floor(s);
  return 0.25 + 0.75 * r * r;
}

