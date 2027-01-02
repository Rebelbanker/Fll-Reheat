import { BackSide, BoxGeometry, DataTexture, DynamicDrawUsage, InstancedBufferGeometry, InstancedInterleavedBuffer, InterleavedBufferAttribute, Group, Mesh, RGBAFormat, UnsignedByteType, type Texture } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraFar, cameraNear, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cross, Discard, dot, exp, float, floor, Fn, fract,
  If, length, log2, Loop, max, min, mix, normalize, positionGeometry, pow, select, sign, smoothstep, sqrt, texture, uniformTexture, uniform, varying, vec2, vec3, vec4,
  viewportUV,
} from 'three/tsl';
import { TRAIL_STRIDE, type ContrailField } from '../sim';
import { CLOUD_DEPTH_SCALE } from './cloudShader';
import { atmoUniforms, evalAerialPerspectiveNode, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { tex3DSampleLod, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';
import { depthOfViewZ, keepInsideFar } from './depthDir';

// Draws the trails of sim/contrails.ts: all of them in two draw calls (near and far), one box of 12 triangles for each straight piece of up to 2 km.
//
// The box is only the place to draw in. What is seen is a round (later flat) tube of mist, and how much of it lies along a line of sight has an exact
// answer (a Gaussian across, cut off by the two end planes), so a pixel costs a few sums however long or old the trail is, neighbouring pieces join
// without a seam, and it is right from the side, from below, end on and from inside. Far away the tube is never drawn thinner than a pixel but
// paler instead, so it stays a steady line and does not sparkle. Only where a trail is close enough to show its shape does the pixel walk through
// the tube and carve billows out of it, and the two wakes of the wings.

/** Closer than this many times its own thickness (and this many metres) a trail gets its billows. */
const BILLOWS_M = 9000;
/** Pieces that come nearer than this are drawn apart from the others: sorted, the farthest first, and with the billows. */
const NEAR_M = 12_000;
const SINK_M = 95;
const SINK_S = 70;
const SIGMA_BOX = 2.7;
/** Stands in for the cloud picture until there is one. Same filtering, so that the graphics card's layout fits both. */
const NO_CLOUD = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
NO_CLOUD.needsUpdate = true;
const STEPS = { low: 0, full: 12 } as const;

/** The wakes of the two wings: apart until they break up into one after a minute or two, 1 to 0. */
const twoWakes = (age: TslVal): TslVal => smoothstep(0.4, 3.0, age).mul(float(1.0).sub(smoothstep(35.0, 120.0, age))) as unknown as TslVal;

/** Half-width across the wind and half-height (standard deviations, m) of a trail of this age. */
const sigmaNode = (age: TslVal, spread: TslVal, size: TslVal): TslVal => {
  // The wake: about 5 m across at first, 30 m after twenty seconds, 90 m after a minute. Then the wind's shear pulls it out sideways.
  const wake = min(float(0.9).add(pow(max(age, 0.0), 0.62).mul(1.55)).mul(sqrt(size)), float(38.0).mul(sqrt(size))) as TslVal;
  return vec2(wake.add(max(age.sub(60.0), 0.0).mul(spread.mul(0.17))), wake.mul(float(1.0).sub(twoWakes(age).mul(0.3))).add(max(age.sub(180.0), 0.0).mul(0.013))) as unknown as TslVal;
};

/** How far a trail that is running out has shrunk, 1 to about a third. A short trail draws in to a thread; an old wide one mostly tears instead. `k01`: its age as a share of its life. */
const shrinkNode = (k01: TslVal, life: TslVal): TslVal =>
  float(1.0).sub(smoothstep(0.3, 1.0, k01).mul(mix(0.66, 0.2, smoothstep(120.0, 900.0, life)))) as unknown as TslVal;

/** Error function, good to 0.0005. */
const erfNode = Fn(([x]: [TslVal]) => {
  const a = abs(x);
  const p = float(1.0).add(a.mul(a.mul(a.mul(a.mul(0.078108).add(0.000972)).add(0.230389)).add(0.278393)));
  const q = p.mul(p);
  return sign(x).mul(float(1.0).sub(float(1.0).div(q.mul(q))));
});

interface Batch { mesh: Mesh; geometry: InstancedBufferGeometry; buffer: InstancedInterleavedBuffer }

function makeBatch(data: Float32Array, material: NodeMaterial): Batch {
  const box = new BoxGeometry(2, 2, 2);
  const geometry = new InstancedBufferGeometry();
  geometry.index = box.index;
  geometry.setAttribute('position', box.getAttribute('position'));
  geometry.setAttribute('normal', box.getAttribute('normal')); // not used, but three.js asks for one
  const buffer = new InstancedInterleavedBuffer(data, TRAIL_STRIDE, 1);
  buffer.setUsage(DynamicDrawUsage);
  for (let i = 0; i < 7; i++) geometry.setAttribute(`trail${i}`, new InterleavedBufferAttribute(buffer, 4, i * 4));
  geometry.instanceCount = 0;
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  // After the clouds (10), which would paint over it; it looks up for itself what cloud is in front.
  mesh.renderOrder = 11;
  return { mesh, geometry, buffer };
}

export class ContrailView {
  readonly mesh = new Group();
  private readonly far: Batch;
  private readonly near: Batch;
  private readonly picked: Array<{ slot: number; key: number }> = [];
  private readonly uNow = uniform(0);
  private readonly uPxScale = uniform(900);
  private readonly uCloud: ReturnType<typeof texture>;
  private readonly uCloudDepth: ReturnType<typeof texture>;
  private readonly uCloudOn = uniform(0);

  constructor(private readonly field: ContrailField, level: keyof typeof STEPS) {
    this.uCloud = uniformTexture(NO_CLOUD);
    this.uCloudDepth = uniformTexture(NO_CLOUD);
    this.far = makeBatch(field.data, this.material(0, false));
    this.near = makeBatch(new Float32Array(field.data.length), this.material(STEPS[level], true));
    this.near.mesh.renderOrder += 0.1;
    this.mesh.add(this.far.mesh, this.near.mesh);
  }

  private material(steps: number, nearOnes: boolean): NodeMaterial {
    const t0 = attribute('trail0', 'vec4');
    const t1 = attribute('trail1', 'vec4');
    const t2 = attribute('trail2', 'vec4');
    const t3 = attribute('trail3', 'vec4');
    const t4 = attribute('trail4', 'vec4');
    const t5 = attribute('trail5', 'vec4');
    const t6 = attribute('trail6', 'vec4');
    const flat = (n: TslVal, name: string): TslVal => (varying(n, name) as unknown as { setInterpolation(t: string): TslVal }).setInterpolation('flat');

    /** Where an end is now, seen from the camera: carried by the wind, sunk with the wake, lowered by the earth's curve. */
    const placed = (p: TslVal, wind: TslVal): TslVal => {
      const age = max(this.uNow.sub(p.w), 0.0);
      const e = p.x.sub(cameraPosition.x).add(wind.x.mul(age));
      const s = p.y.negate().sub(cameraPosition.z).sub(wind.y.mul(age));
      const drop = planetCurvatureDropNode(vec2(e.add(cameraPosition.x), s.add(cameraPosition.z)));
      const sink = float(1.0).sub(exp(age.div(-SINK_S))).mul(SINK_M);
      return vec3(e, p.z.sub(cameraPosition.y).sub(sink).sub(drop), s) as unknown as TslVal;
    };
    const toThree = (v: TslVal): TslVal => vec3(v.x, v.z, v.y.negate()) as unknown as TslVal;

    const vPos = varying(vec3(0), 'vTrPos');
    const vA = flat(vec4(0) as unknown as TslVal, 'vTrA');
    const vB = flat(vec4(0) as unknown as TslVal, 'vTrB');
    const vLife = flat(vec4(0) as unknown as TslVal, 'vTrLife');
    const vTa = flat(vec4(0) as unknown as TslVal, 'vTrTa');
    const vTb = flat(vec4(0) as unknown as TslVal, 'vTrTb');
    const vMisc = flat(vec4(0) as unknown as TslVal, 'vTrMisc');

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = BackSide;
    mat.fog = false;

    mat.vertexNode = Fn(() => {
      const clip = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      const ageA = this.uNow.sub(t0.w);
      const ageB = this.uNow.sub(t1.w);
      // Gone when both ends are; the thrown-away box lands outside the picture.
      If(ageA.lessThan(t3.x).or(ageB.lessThan(t3.y)).and(max(t3.z, t3.w).greaterThan(0.0)), () => {
        const a = placed(t0 as unknown as TslVal, t2.xy as unknown as TslVal).toVar();
        const b = placed(t1 as unknown as TslVal, t2.zw as unknown as TslVal).toVar();
        const ab = b.sub(a);
        const closest = length(a.add(ab.mul(clamp(dot(a, ab).negate().div(max(dot(ab, ab), 1.0)), 0.0, 1.0))));
        const mine = nearOnes ? closest.lessThan(NEAR_M) : closest.greaterThanEqual(NEAR_M);
        const axis = normalize(ab).toVar();
        const level = cross(axis, vec3(0, 1, 0));
        const side = normalize(select(length(level).greaterThan(0.02), level, vec3(1, 0, 0))).toVar();
        const up = cross(side, axis);
        const atB = positionGeometry.y.greaterThan(0.0);
        const end = select(atB, b, a).toVar();
        const px = max(length(a), length(b)).div(this.uPxScale);
        const sg = max(sigmaNode(select(atB, ageB, ageA) as unknown as TslVal, select(atB, t6.w, t4.w) as unknown as TslVal, abs(t6.y) as unknown as TslVal), vec2(px.mul(0.55))).mul(SIGMA_BOX).toVar();
        // A little longer than the piece: the end planes of a bend cut at a slant, and a pixel only half covered by the box leaves a dark line at the joint.
        const over = max(sg.x, sg.y).mul(0.15).add(1.0).add(px.mul(4.0));
        const p = end.add(side.mul(positionGeometry.x.mul(sg.x))).add(up.mul(positionGeometry.z.mul(sg.y))).add(axis.mul(positionGeometry.y.mul(over))).toVar();
        vPos.assign(p);
        vA.assign(vec4(a, ageA));
        vB.assign(vec4(b, ageB));
        vLife.assign(t3);
        vTa.assign(vec4(toThree(t4.xyz as unknown as TslVal), t4.w));
        vTb.assign(vec4(toThree(t5.xyz as unknown as TslVal), t5.w));
        vMisc.assign(t6);
        // Turned only, not moved: the camera is the origin here, which keeps the numbers small.
        const view = cameraViewMatrix.mul(vec4(p, 0.0)).xyz;
        const c = cameraProjectionMatrix.mul(vec4(view, 1.0)).toVar();
        // Nothing is cut off by the far end of the picture's depth.
        clip.assign(select(mine, vec4(c.xy, keepInsideFar(c.z, c.w, 1e-5), c.w), vec4(2.0, 2.0, 2.0, 1.0)));
      });
      return clip;
    })();

    // Everything about a pixel's line of sight through the tube, shared by the colour and the depth.
    const ray = () => {
      const d = normalize(vPos).toVar();
      const a = vA.xyz;
      const ab = vB.xyz.sub(a).toVar();
      const len2 = max(dot(ab, ab), 1.0);
      const axis = ab.div(sqrt(len2)).toVar();
      const level = cross(axis, vec3(0, 1, 0));
      const side = normalize(select(length(level).greaterThan(0.02), level, vec3(1, 0, 0))).toVar();
      const up = cross(side, axis).toVar();
      // The part of the line between the two end planes, in front of the eye.
      const near = float(0.0).toVar();
      const far = float(1.0e6).toVar();
      const cut = (n: TslVal, at: TslVal): void => {
        const run = dot(d, n);
        const hit = dot(at, n).div(select(abs(run).lessThan(1e-5), float(1e-5), run));
        If(run.greaterThan(0.0), () => { near.assign(max(near, hit)); }).Else(() => { far.assign(min(far, hit)); });
      };
      cut(vTa.xyz as unknown as TslVal, a as unknown as TslVal);
      cut(vTb.xyz.negate() as unknown as TslVal, vB.xyz as unknown as TslVal);
      Discard(far.lessThanEqual(near));

      // Nearest approach to the middle line, twice: the first with a round tube, to know the age there, the second with its real shape.
      const s = vec2(dot(d, side), dot(d, up)).toVar();
      const o = vec2(dot(a, side), dot(a, up)).negate().toVar();
      const best = clamp(dot(s, o).negate().div(max(dot(s, s), 1e-7)), near, far).toVar();
      const t = clamp(dot(d.mul(best).sub(a), ab).div(len2), 0.0, 1.0).toVar();
      const age = max(mix(vA.w, vB.w, t), 0.0).toVar();
      const life = max(mix(vLife.x, vLife.y, t), 1.0).toVar();
      const k01 = clamp(age.div(life), 0.0, 1.0).toVar();
      // Below zero: engine smoke (sim/engineSmoke.ts). It only thins out; it does not dry up as ice does.
      const soot = vMisc.y.lessThan(0.0).toVar();
      const real = sigmaNode(age as unknown as TslVal, mix(vTa.w, vMisc.w, t) as unknown as TslVal, abs(vMisc.y) as unknown as TslVal)
        .mul(select(soot, float(1.0), shrinkNode(k01 as unknown as TslVal, life as unknown as TslVal))).toVar();
      const drawn = max(real, vec2(best.div(this.uPxScale).mul(0.55))).toVar();
      const ks = s.div(drawn);
      const ko = o.div(drawn);
      best.assign(clamp(dot(ks, ko).negate().div(max(dot(ks, ks), 1e-9)), near, far));
      return { d, axis, side, up, near, far, best, t, age, life, k01, soot, real, drawn, ks, ko };
    };

    const colour = Fn(() => {
      const { d, axis, side, up, near, far, best, t, age, life, k01, soot, real, drawn, ks, ko } = ray();
      // Where along the trail this is, in metres that never change for a given bit of mist.
      const along = vTb.w.add(vMisc.x.mul(t)).toVar();
      const seed = vMisc.z;
      // The ice does not run out everywhere at once: some stretches go early and leave gaps, others hang on as shreds. Short trails tear
      // every hundred metres or so, lasting ones over kilometres. Coarser noise where a pixel covers more of the trail, so that nothing sparkles.
      const perPixel = best.div(this.uPxScale).div(max(sqrt(max(float(1.0).sub(pow(dot(d, axis), 2.0)), 0.0)), 0.03)).toVar();
      // The noise repeats: moving sideways through it as well keeps the gaps from coming at even distances.
      const tear = (period: number, row: number): TslVal => tex3DSampleLod(wxTslUniforms.shape3D, vec3(along.div(period), seed.mul(0.173).add(row).add(along.div(period * 6.7)), along.div(period * 11.3)) as unknown as TslVal,
        clamp(log2(max(perPixel.mul(128.0 / period), 1.0)), 0.0, 6.0) as unknown as TslVal).y as unknown as TslVal;
      const patch = smoothstep(0.15, 0.85, mix(mix(tear(1500.0, 0.1), tear(370.0, 0.4), 0.4), mix(tear(17000.0, 0.6), tear(4300.0, 0.8), 0.4), smoothstep(150.0, 900.0, life)));
      const dying = clamp(k01.add(float(0.5).sub(patch).mul(0.6).mul(smoothstep(0.2, 0.65, k01))), 0.0, 1.0).toVar();
      const fray = smoothstep(0.3, 1.0, dying).toVar();
      // How thick it is through the middle: solid white behind the aircraft, a half-clear band after some minutes. The ice needs a third of a second to form.
      // Smoke is there from the nozzle on, and the same soot is spread over an ever wider trail.
      const thick = select(soot, float(0.3989).div(real.x).mul(smoothstep(0.0, 0.03, age)), float(4.2).mul(pow(max(age, 8.0).div(8.0), -0.4)).mul(smoothstep(0.12, 0.7, age)))
        .mul(mix(vLife.z, vLife.w, t)).mul(float(1.0).sub(smoothstep(0.58, 1.0, dying))).mul(float(1.0).sub(smoothstep(0.88, 1.0, k01)));
      const kk = max(dot(ks, ks), 1e-12);
      const k = sqrt(kk);
      const mid = clamp(dot(ks, ko).negate().div(kk), -1.0e6, 1.0e6);
      const missV = ko.add(ks.mul(mid));
      const miss2 = dot(missV, missV);
      Discard(miss2.greaterThan(8.5));
      // Mist along the line of sight: Gaussian across, cut by the end planes.
      const through = erfNode(far.sub(mid).mul(k).mul(0.70711) as unknown as TslVal).sub(erfNode(near.sub(mid).mul(k).mul(0.70711) as unknown as TslVal)).mul(1.2533).div(k);
      const tau = thick.div(real.y.mul(2.5066)).mul(exp(miss2.mul(-0.5))).mul(smoothstep(0.02, 0.5, exp(miss2.mul(-0.5)))).mul(through).toVar();
      const thin = real.div(drawn);
      const paler = min(thin.x, thin.y);
      tau.mulAssign(max(thin.x, thin.y));

      // What the fraying below takes away, where the trail is too far off to show it.
      tau.mulAssign(float(1.0).sub(fray.mul(0.75)));
      // Old trails are uneven: thicker and thinner stretches, and streaks of falling ice.
      const uneven = tex3DSampleLod(wxTslUniforms.shape3D, vec3(along.div(5200.0), seed.mul(0.137), ko.add(ks.mul(best)).x.mul(0.06)) as unknown as TslVal, 0.0).y;
      tau.mulAssign(mix(1.0, uneven.mul(1.7).add(0.25), smoothstep(20.0, 400.0, age)));
      const shade = float(0.0).toVar();

      if (steps > 0) {
        const pixels = real.y.mul(this.uPxScale).div(max(best, 1.0));
        // Thin smoke has no puffs to show: it keeps to the smooth law, which costs a fraction.
        const near01 = select(soot, float(0.0), smoothstep(1.5, 3.5, pixels).mul(float(1.0).sub(smoothstep(BILLOWS_M * 0.6, BILLOWS_M, best)))).toVar();
        If(near01.greaterThan(0.01), () => {
          const along01 = abs(dot(d, axis)).toVar();
          // The puffs grow out of the smooth trail as it comes nearer and gets older, and show less when it is seen along its length.
          const bite = smoothstep(2.0, 14.0, pixels).mul(smoothstep(0.5, 9.0, age).mul(0.75).add(0.25)).mul(float(1.0).sub(smoothstep(0.8, 0.99, along01).mul(0.5))).toVar();
          const reach = sqrt(max(float(4.8).sub(miss2), 0.05)).div(k).toVar();
          const from = max(near, mid.sub(reach)).toVar();
          const to = min(far, mid.add(reach)).toVar();
          const span = max(to.sub(from), 0.0).toVar();
          const perM = thick.div(real.y.mul(2.5066)).mul(1.15).toVar();
          // Billows about as big as the trail is thick; their size goes up in steps, one fading into the next, so that they never slide along it.
          const lv = log2(max(real.y, 1.0)).toVar();
          const l0 = floor(lv).toVar();
          const lf = smoothstep(0.2, 0.8, fract(lv)).toVar();
          const m0 = pow(2.0, l0).mul(11.0).toVar();
          const two = twoWakes(age as unknown as TslVal).toVar();
          // The wake breaks up in lumps some hundreds of metres apart while it does.
          const lump = smoothstep(18.0, 60.0, age).mul(float(1.0).sub(smoothstep(200.0, 700.0, age)));
          const wave = tex3DSampleLod(wxTslUniforms.shape3D, vec3(along.div(abs(vMisc.y).mul(620.0)), seed.mul(0.31), 0.4) as unknown as TslVal, 0.0).y.sub(0.45).mul(lump).toVar();
          const sum = float(0.0).toVar();
          const sunSum = float(0.0).toVar();
          const seen = float(0.0).toVar();
          const sun2 = vec2(dot(atmoUniforms.sunDir, side), dot(atmoUniforms.sunDir, up)).toVar();
          Loop(steps, ({ i }) => {
            // Short steps at the front, which is what is seen of a thick trail, and long ones behind.
            const u = float(i).add(0.5).div(steps).toVar();
            const at = from.add(u.mul(u).mul(span)).toVar();
            const step = u.mul(span).mul(2.0 / steps).toVar();
            // Softer noise where the steps are longer than the puffs, or the puffs turn into hairs.
            const lod = clamp(log2(max(step.mul(along01), at.div(this.uPxScale)).mul(128.0).div(m0).max(1.0)).sub(1.2), 0.0, 4.5).toVar();
            const q = ko.add(ks.mul(at)).add(vec2(0.0, wave.mul(1.1))).toVar();
            const here = along.add(at.sub(best).mul(dot(d, axis)));
            const m = q.mul(real.y);
            // The noise repeats every m0 metres: moving slowly sideways through it as well keeps the trail from repeating.
            // Each size has its own, or one size does not go over into the next and the trail shows a cut there.
            const slow = vec2(seed.mul(0.37), age.mul(0.0006));
            const roll = slow.add(vec2(here.div(m0.mul(5.3)), here.div(m0.mul(8.7)))).toVar();
            const roll2 = slow.add(vec2(here.div(m0.mul(10.6)), here.div(m0.mul(17.4)))).toVar();
            const n0 = tex3DSampleLod(wxTslUniforms.shape3D, vec3(here.div(m0), m.x.div(m0).add(roll.x), m.y.div(m0).add(roll.y)) as unknown as TslVal, lod as unknown as TslVal);
            const n1 = tex3DSampleLod(wxTslUniforms.shape3D, vec3(here.div(m0.mul(2.0)), m.x.div(m0.mul(2.0)).add(roll2.x), m.y.div(m0.mul(2.0)).add(roll2.y)) as unknown as TslVal, max(lod.sub(1.0), 0.0) as unknown as TslVal);
            const n = smoothstep(0.12, 0.88, mix(n0.y.mul(0.65).add(n0.z.mul(0.35)), n1.y.mul(0.65).add(n1.z.mul(0.35)), lf)).toVar();
            const qa = q.sub(vec2(0.9, 0.0));
            const qb = q.add(vec2(0.9, 0.0));
            const twin = exp(dot(qa, qa).mul(-0.85)).add(exp(dot(qb, qb).mul(-0.85))).mul(0.9);
            const body = mix(exp(dot(q, q).mul(-0.5)), twin, two.mul(0.85));
            const dens = clamp(body.mul(mix(1.0, 1.45, bite)).sub(mix(0.06, float(1.0).sub(n).mul(0.72).add(0.1).add(fray.mul(float(1.0).sub(n.mul(0.55)).mul(0.62))), bite)), 0.0, 1.0).mul(mix(1.0, 1.9, bite));
            const part = dens.mul(step).mul(perM).toVar();
            const share = exp(sum.negate()).mul(float(1.0).sub(exp(part.negate()))).toVar();
            sum.addAssign(part);
            seen.addAssign(share);
            sunSum.addAssign(share.mul(dot(q, sun2).mul(0.45).add(n.sub(0.5).mul(2.2))));
          });
          const carved = sum.mul(float(1.0).add(wave.mul(1.2)));
          tau.assign(mix(tau, carved, near01));
          shade.assign(clamp(sunSum.div(max(seen, 0.02)), -1.2, 1.2).mul(near01));
        });
      }
      // Exactly this law and nothing added: only then do two pieces that share a line of sight hide as much as one, and no joint shows.
      const alpha = float(1.0).sub(exp(tau.mul(-1.2))).mul(paler).toVar();

      // Cloud between here and the eye hides it.
      const uvS = viewportUV;
      If(this.uCloudOn.greaterThan(0.5), () => {
        const cover = texSampleLod(this.uCloud, uvS as unknown as TslVal, 0.0).a;
        const cloudM = texSampleLod(this.uCloudDepth, uvS as unknown as TslVal, 0.0).x.mul(CLOUD_DEPTH_SCALE);
        alpha.mulAssign(float(1.0).sub(clamp(cover, 0.0, 1.0).mul(smoothstep(0.75, 1.15, best.div(max(cloudM, 10.0))))));
      });
      Discard(alpha.lessThan(0.003));

      // Ice in sunlight, lit as the clouds are: brightest towards the sun, a grey side away from it where it is thick.
      const toSun = clamp(dot(d, atmoUniforms.sunDir), 0.0, 1.0);
      const silver = pow(toSun, 6.0).mul(0.55).mul(float(1.0).sub(alpha.mul(0.5))).add(pow(toSun, 60.0).mul(0.5));
      const lit = clamp(float(0.8).add(shade.mul(0.42)), 0.38, 1.25);
      const col = wxTslUniforms.tint.mul(wxTslUniforms.view.w).mul(lit.mul(0.88).add(silver)).add(mix(wxTslUniforms.amb.mul(0.84), mix(wxTslUniforms.haze, wxTslUniforms.zenith, 0.25).mul(0.85), 0.5)).mul(wxTslUniforms.grade).toVar();
      // Soot swallows most of the light.
      col.assign(select(soot, wxTslUniforms.amb.mul(wxTslUniforms.grade).mul(vec3(0.085, 0.08, 0.075)), col));
      const air = evalAerialPerspectiveNode(d, best, cameraPosition.y as unknown as TslVal, cameraPosition.y.add(d.y.mul(best)) as unknown as TslVal);
      col.assign(mix(col, air.xyz, air.w));
      return vec4(col, alpha);
    });
    mat.fragmentNode = colour() as unknown as TslVal;

    mat.depthNode = Fn(() => {
      const { d, best } = ray();
      const z = cameraViewMatrix.mul(vec4(d.mul(best), 0.0)).z;
      return depthOfViewZ(min(z, float(-1.0)), cameraNear, cameraFar);
    })() as unknown as TslVal;
    return mat;
  }

  /** Before each picture. `clouds` is null when no cloud is drawn. */
  update(timeS: number, pxScale: number, camera: { x: number; y: number; z: number }, clouds: { colour: Texture; depth: Texture } | null): void {
    this.uNow.value = timeS;
    this.uPxScale.value = pxScale;
    this.uCloudOn.value = clouds ? 1 : 0;
    if (clouds) {
      this.uCloud.value = clouds.colour;
      this.uCloudDepth.value = clouds.depth;
    }
    const f = this.field;
    this.far.geometry.instanceCount = f.count;
    if (f.dirty.size > 0) {
      if (f.dirty.size < 200) for (const i of f.dirty) this.far.buffer.addUpdateRange(i * TRAIL_STRIDE, TRAIL_STRIDE);
      this.far.buffer.needsUpdate = true;
      f.dirty.clear();
    }
    this.sortNear(timeS, camera);
  }

  /** Where one piece lies behind another, the farther one must be painted first: close to, a trail hides what is behind it. */
  private sortNear(timeS: number, camera: { x: number; y: number; z: number }): void {
    const d = this.field.data;
    const list = this.picked;
    list.length = 0;
    for (let slot = 0; slot < this.field.count; slot++) {
      const o = slot * TRAIL_STRIDE;
      const ageA = timeS - d[o + 3]!;
      const ageB = timeS - d[o + 7]!;
      if (ageA >= d[o + 12]! && ageB >= d[o + 13]!) continue;
      const ax = d[o]! + d[o + 8]! * ageA - camera.x;
      const ay = d[o + 1]! + d[o + 9]! * ageA + camera.z;
      const bx = d[o + 4]! + d[o + 10]! * ageB - camera.x;
      const by = d[o + 5]! + d[o + 11]! * ageB + camera.z;
      if (Math.min(Math.abs(ax), Math.abs(bx)) > NEAR_M * 1.5 || Math.min(Math.abs(ay), Math.abs(by)) > NEAR_M * 1.5) continue;
      const az = d[o + 2]! - SINK_M * (1 - Math.exp(-ageA / SINK_S)) - camera.y;
      const bz = d[o + 6]! - SINK_M * (1 - Math.exp(-ageB / SINK_S)) - camera.y;
      const lx = bx - ax, ly = by - ay, lz = bz - az;
      const t = Math.min(Math.max(-(ax * lx + ay * ly + az * lz) / Math.max(lx * lx + ly * ly + lz * lz, 1), 0), 1);
      const near = Math.hypot(ax + lx * t, ay + ly * t, az + lz * t);
      // The shader has the last word on which are near; this only has to miss none.
      if (near > NEAR_M + 500) continue;
      // Neighbours can share their nearest point: then the middles decide.
      list.push({ slot, key: near + 0.001 * Math.hypot(ax + bx, ay + by, az + bz) });
    }
    list.sort((a, b) => b.key - a.key);
    const { buffer, geometry } = this.near;
    const to = buffer.array as Float32Array;
    list.forEach(({ slot }, i) => to.set(d.subarray(slot * TRAIL_STRIDE, (slot + 1) * TRAIL_STRIDE), i * TRAIL_STRIDE));
    geometry.instanceCount = list.length;
    if (list.length > 0) {
      buffer.addUpdateRange(0, list.length * TRAIL_STRIDE);
      buffer.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const b of [this.far, this.near]) {
      b.geometry.dispose();
      (b.mesh.material as NodeMaterial).dispose();
    }
  }
}
