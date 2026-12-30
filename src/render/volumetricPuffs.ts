import {
  AdditiveBlending, BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, NormalBlending, PlaneGeometry,
  Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cameraWorldMatrix, clamp, cos, Discard, dot, exp, float, Fn, If,
  instancedBufferAttribute, int, length, max, mix, normalize, positionGeometry, pow, sin, smoothstep, sqrt, uniform, uv, varying, vec2,
  vec3, vec4,
} from 'three/tsl';
import type { VelocityPuffEmitter } from './explosionFx';
import type { SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { fbm2Node, srgbToLinearNode, type TslVal } from './tsl/noiseNodes';

// Documentary / DCS-style instanced volumetric pyroclastic billows, 3D-sunlit smoke clouds, and ballistic spark streaks (TSL).

/** Puffs slow down as they age (see driftT below); this makes up for it, so that over its life a puff goes as far as the wind does. */
const WIND_SHARE = 1.25;

export class VolumetricPuffPool implements VelocityPuffEmitter {
  readonly mesh: InstancedMesh;
  /** The wind that carries the puffs along. Without it they hang where they were made. */
  wind: SmokeWind | null = null;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly timing: Float32Array;
  private readonly visual: Float32Array;
  private readonly posAttr: InstancedBufferAttribute;
  private readonly velAttr: InstancedBufferAttribute;
  private readonly timingAttr: InstancedBufferAttribute;
  private readonly visualAttr: InstancedBufferAttribute;
  private readonly mat: NodeMaterial;
  private readonly uNow = uniform(0);
  private next = 0;
  private dirty = false;

  constructor(private readonly maxCount: number, flashOnly = false, renderOrder = 11) {
    const geo: BufferGeometry = new PlaneGeometry(1, 1);
    this.pos = new Float32Array(maxCount * 3);
    this.vel = new Float32Array(maxCount * 3);
    this.timing = new Float32Array(maxCount * 4);
    this.visual = new Float32Array(maxCount * 4);
    for (let i = 0; i < maxCount; i++) {
      this.timing[i * 4] = -1e9;
      this.timing[i * 4 + 1] = 1;
    }
    this.posAttr = new InstancedBufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage);
    this.velAttr = new InstancedBufferAttribute(this.vel, 3).setUsage(DynamicDrawUsage);
    this.timingAttr = new InstancedBufferAttribute(this.timing, 4).setUsage(DynamicDrawUsage);
    this.visualAttr = new InstancedBufferAttribute(this.visual, 4).setUsage(DynamicDrawUsage);

    const aPos = instancedBufferAttribute(this.posAttr);
    const aVel = instancedBufferAttribute(this.velAttr);
    const aTiming = instancedBufferAttribute(this.timingAttr);
    const aVisual = instancedBufferAttribute(this.visualAttr);

    const vAlpha = varying(float(0), 'vPuffAlpha');
    const vShade = varying(float(0), 'vPuffShade');
    const vTemp = varying(float(0), 'vPuffTemp');
    const vAge = varying(float(0), 'vPuffAge');
    const vRot = varying(float(0), 'vPuffRot');
    const vSeed = varying(float(0), 'vPuffSeed');
    const vDist = varying(float(0), 'vPuffDist');
    const vWaterFade = varying(float(1), 'vPuffWater');
    const vUv = varying(vec2(0, 0), 'vPuffUv');
    const vCamRight = varying(vec3(1, 0, 0), 'vPuffCR');
    const vCamUp = varying(vec3(0, 1, 0), 'vPuffCU');
    const vCamFwd = varying(vec3(0, 0, -1), 'vPuffCF');
    const vViewDir = varying(vec3(0, 0, -1), 'vPuffVD');

    const vertNode = Fn(() => {
      const birth = aTiming.x;
      const life = aTiming.y;
      const size0 = aTiming.z;
      const age = this.uNow.sub(birth);
      const clipOut = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      const alphaOut = float(0.0).toVar();

      const dead = age.lessThan(0.0).or(age.greaterThan(life)).or(size0.lessThanEqual(0.0));
      If(dead.not(), () => {
        const k = clamp(age.div(life), 0.0, 1.0);
        const fadeIn = smoothstep(0.0, 0.06, k.add(0.015));
        const fadeOut = pow(float(1.0).sub(k), 1.65);
        vShade.assign(aVisual.x);
        vTemp.assign(aVisual.y.mul(exp(k.mul(aVisual.z).negate())));
        vAge.assign(k);
        const rot = aVisual.w.mul(6.2831853).add(k.mul(0.95));
        vRot.assign(rot);
        vSeed.assign(aVisual.w.mul(53.7));
        vUv.assign(uv());

        const driftT = age.mul(float(1.0).sub(k.mul(0.42)));
        const center = aPos.add(aVel.mul(driftT));
        const size = size0.mul(float(1.0).add(aTiming.w.mul(pow(k, 0.72))));

        const camRight = cameraWorldMatrix.element(int(0)).xyz;
        const camUp = cameraWorldMatrix.element(int(1)).xyz;
        const camFwd = cameraWorldMatrix.element(int(2)).xyz.negate();

        const cr = cos(rot);
        const sr = sin(rot);
        const corner = positionGeometry.xy;
        const rotCorner = vec2(corner.x.mul(cr).sub(corner.y.mul(sr)), corner.x.mul(sr).add(corner.y.mul(cr)));
        const worldPos = center.add(camRight.mul(rotCorner.x).add(camUp.mul(rotCorner.y)).mul(size));

        const mv = cameraViewMatrix.mul(vec4(worldPos, 1.0));
        const dist = max(mv.z.negate(), 0.1);
        const nearFade = smoothstep(2.5, 13.0, dist);
        vWaterFade.assign(smoothstep(-1.8, 1.4, worldPos.y));
        alphaOut.assign(fadeIn.mul(fadeOut).mul(nearFade));
        vDist.assign(dist);
        vCamRight.assign(camRight);
        vCamUp.assign(camUp);
        vCamFwd.assign(camFwd);
        vViewDir.assign(normalize(worldPos.sub(cameraPosition)));
        clipOut.assign(cameraProjectionMatrix.mul(mv));
      });
      vAlpha.assign(alphaOut);
      return clipOut;
    })();

    const billowEval = Fn(([c]: [TslVal]) => {
      const r = length(c).mul(2.0);
      const p = c.mul(3.8).add(vec2(vSeed, vSeed.mul(0.61).add(vAge.mul(1.15))));
      const n = fbm2Node(p);
      const ridge = float(1.0).sub(abs(n.mul(2.0).sub(1.0)));
      const mask = float(1.0).sub(smoothstep(0.14, 0.98, r.add(float(0.50).sub(n).mul(0.44))));
      const dens = clamp(mask.mul(float(0.68).add(ridge.mul(0.48))), 0.0, 1.0).mul(smoothstep(1.02, 0.92, r));
      return vec2(dens, ridge);
    });

    const fragNode = Fn(() => {
      Discard(vAlpha.lessThanEqual(0.002));
      const c = vUv.sub(0.5);
      const r2 = dot(c, c).mul(4.0);
      Discard(r2.greaterThan(1.0));

      const outCol = vec4(0.0).toVar();
      if (flashOnly) {
        const core = exp(r2.mul(-5.2));
        const halo = exp(r2.mul(-1.8)).mul(0.42);
        const a = vAlpha.mul(core.add(halo)).mul(vWaterFade);
        Discard(a.lessThan(0.003));
        const col = mix(vec3(1.0, 0.42, 0.06), vec3(1.0, 0.97, 0.86), clamp(core.mul(1.25).add(vShade.mul(0.25)), 0.0, 1.0));
        const lin = srgbToLinearNode(col).mul(mix(1.0, atmoUniforms.hdrGain.mul(1.45), clamp(core, 0.0, 1.0)));
        outCol.assign(vec4(lin, clamp(a, 0.0, 1.0)));
      } else {
        const bd = billowEval(c);
        const dens = bd.x;
        const ridge = bd.y;
        Discard(dens.lessThanEqual(0.004));

        const eps = float(0.045);
        const dx = billowEval(c.add(vec2(eps, 0.0))).x.sub(dens);
        const dy = billowEval(c.add(vec2(0.0, eps))).x.sub(dens);
        const cr = cos(vRot);
        const sr = sin(vRot);
        const gLocal = vec2(dx.negate(), dy.negate()).mul(7.5);
        const gW = vec2(gLocal.x.mul(cr).sub(gLocal.y.mul(sr)), gLocal.x.mul(sr).add(gLocal.y.mul(cr)));
        const N = normalize(vCamRight.mul(gW.x).add(vCamUp.mul(gW.y)).add(vCamFwd.mul(0.72)));

        const sunFacing = clamp(dot(N, atmoUniforms.sunDir).mul(0.55).add(0.45), 0.0, 1.0);
        const sunElev = clamp(atmoUniforms.sunDir.y.mul(2.2).add(0.28), 0.08, 1.0);
        const cosSunView = clamp(dot(vViewDir, atmoUniforms.sunDir), 0.0, 1.0);
        const silverLining = pow(cosSunView, 4.0).mul(float(1.0).sub(dens.mul(0.55))).mul(0.52).mul(sunElev);

        const sootMix = clamp(vTemp.mul(1.65), 0.0, 1.0);
        const effShade = mix(vShade, vShade.mul(0.16), sootMix);

        const shadowCol = mix(atmoUniforms.zenith.mul(0.42), atmoUniforms.horizon.mul(0.66), 0.55).mul(float(0.10).add(effShade.mul(0.58)));
        const litCol = mix(atmoUniforms.horizon.mul(0.96), atmoUniforms.sunTint.mul(1.12), 0.62).mul(float(0.18).add(effShade.mul(0.80)));
        const smokeCol = mix(shadowCol, litCol, sunFacing.mul(sunElev))
          .add(atmoUniforms.sunTint.mul(silverLining).mul(float(0.25).add(effShade.mul(0.75))));

        const fireEmit = vec3(0.0).toVar();
        If(vTemp.greaterThan(0.015), () => {
          const r = sqrt(r2);
          const fissure = smoothstep(
            0.18,
            0.82,
            float(1.0).sub(r.mul(0.75)).mul(0.58).add(ridge.mul(0.62)).sub(float(1.0).sub(clamp(vTemp, 0.0, 1.0)).mul(0.48)),
          );
          const heat = clamp(vTemp.mul(float(0.62).add(fissure.mul(0.58))), 0.0, 1.25);
          const ember = vec3(0.55, 0.04, 0.005);
          const orange = vec3(1.0, 0.24, 0.02);
          const whiteHot = vec3(1.0, 0.90, 0.58);
          const bb = mix(mix(ember, orange, smoothstep(0.08, 0.52, heat)), whiteHot, smoothstep(0.58, 1.05, heat));
          const bbLin = srgbToLinearNode(bb);
          const hdr = mix(1.0, atmoUniforms.hdrGain.mul(1.25), smoothstep(0.50, 1.02, heat));
          fireEmit.assign(bbLin.mul(fissure).mul(hdr).mul(smoothstep(0.02, 0.25, vTemp)));
        });

        const col = mix(smokeCol, smokeCol.mul(0.45).add(fireEmit), clamp(vTemp.mul(1.25), 0.0, 1.0)).toVar();
        const haze = float(1.0).sub(exp(vDist.mul(-0.000042)));
        col.assign(mix(col, atmoUniforms.horizon, haze.mul(0.76).mul(float(1.0).sub(clamp(vTemp.mul(0.9), 0.0, 0.85)))));

        const alpha = vAlpha.mul(vWaterFade).mul(dens).mul(mix(0.68, 0.92, sootMix));
        outCol.assign(vec4(col, clamp(alpha, 0.0, 0.94)));
      }
      return outCol;
    })();

    this.mat = new NodeMaterial();
    this.mat.transparent = true;
    this.mat.depthWrite = false;
    this.mat.fog = false;
    this.mat.blending = flashOnly ? AdditiveBlending : NormalBlending;
    this.mat.vertexNode = vertNode;
    this.mat.fragmentNode = fragNode;

    this.mesh = new InstancedMesh(geo, this.mat, maxCount);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    const identity = new Matrix4();
    for (let i = 0; i < maxCount; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  add(p: Vector3, now: number, life: number, size: number, shade: number, vx = 0, vy = 0, vz = 0): void {
    this.addPyro(p, now, life, size, shade, 0, 1, 2.5, vx, vy, vz);
  }

  addPyro(
    p: Vector3,
    now: number,
    life: number,
    size: number,
    shade: number,
    temp0: number,
    coolRate: number,
    growRate: number,
    vx = 0,
    vy = 0,
    vz = 0,
  ): void {
    if (this.wind) {
      const w = this.wind.at(p.x, -p.z, p.y);
      vx += w.x * WIND_SHARE;
      vz -= w.y * WIND_SHARE;
    }
    const i = this.next;
    this.next = (this.next + 1) % this.maxCount;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.timing[i * 4] = now;
    this.timing[i * 4 + 1] = Math.max(0.05, life);
    this.timing[i * 4 + 2] = size;
    this.timing[i * 4 + 3] = growRate;
    this.visual[i * 4] = shade;
    this.visual[i * 4 + 1] = temp0;
    this.visual[i * 4 + 2] = coolRate;
    this.visual[i * 4 + 3] = ((i * 0.61803398875 + now * 0.13) % 1 + 1) % 1;
    this.dirty = true;
  }

  update(now: number): void {
    this.uNow.value = now;
    if (!this.dirty) return;
    this.posAttr.needsUpdate = true;
    this.velAttr.needsUpdate = true;
    this.timingAttr.needsUpdate = true;
    this.visualAttr.needsUpdate = true;
    this.dirty = false;
  }
}

export class SparkStreakPool {
  readonly mesh: InstancedMesh;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly timing: Float32Array;
  private readonly posAttr: InstancedBufferAttribute;
  private readonly velAttr: InstancedBufferAttribute;
  private readonly timingAttr: InstancedBufferAttribute;
  private readonly mat: NodeMaterial;
  private readonly uNow = uniform(0);
  private next = 0;
  private dirty = false;

  constructor(private readonly maxCount = 720, renderOrder = 13) {
    const geo = new PlaneGeometry(1, 1);
    this.pos = new Float32Array(maxCount * 3);
    this.vel = new Float32Array(maxCount * 3);
    this.timing = new Float32Array(maxCount * 4);
    for (let i = 0; i < maxCount; i++) this.timing[i * 4] = -1e9;
    this.posAttr = new InstancedBufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage);
    this.velAttr = new InstancedBufferAttribute(this.vel, 3).setUsage(DynamicDrawUsage);
    this.timingAttr = new InstancedBufferAttribute(this.timing, 4).setUsage(DynamicDrawUsage);

    const aPos = instancedBufferAttribute(this.posAttr);
    const aVel = instancedBufferAttribute(this.velAttr);
    const aTiming = instancedBufferAttribute(this.timingAttr);

    const vAlpha = varying(float(0), 'vSparkAlpha');
    const vAge = varying(float(0), 'vSparkAge');
    const vUv = varying(vec2(0, 0), 'vSparkUv');

    const vertNode = Fn(() => {
      const age = this.uNow.sub(aTiming.x);
      const life = aTiming.y;
      const clipOut = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      const alphaOut = float(0.0).toVar();
      const dead = age.lessThan(0.0).or(age.greaterThan(life)).or(aTiming.z.lessThanEqual(0.0));
      If(dead.not(), () => {
        const k = clamp(age.div(life), 0.0, 1.0);
        vAge.assign(k);
        alphaOut.assign(float(1.0).sub(k).mul(float(1.0).sub(k)));
        vUv.assign(uv());

        const dragT = age.mul(float(1.0).sub(k.mul(0.35)));
        const pos = aPos.add(aVel.mul(dragT)).add(vec3(0.0, age.mul(age).mul(-4.9), 0.0));
        const curVel = aVel.mul(float(1.0).sub(k.mul(0.7))).add(vec3(0.0, age.mul(-9.81), 0.0));
        const spd = max(length(curVel), 1.0);
        const dir = curVel.div(spd);
        const toCam = normalize(cameraPosition.sub(pos));
        const rawSide = vec3(dir.y.mul(toCam.z).sub(dir.z.mul(toCam.y)), dir.z.mul(toCam.x).sub(dir.x.mul(toCam.z)), dir.x.mul(toCam.y).sub(dir.y.mul(toCam.x)));
        const sideLen = length(rawSide);
        const side = mix(vec3(1.0, 0.0, 0.0), rawSide.div(max(sideLen, 1e-4)), smoothstep(0.0, 0.002, sideLen));
        const streakLen = max(aTiming.z.mul(2.5), spd.mul(0.032).mul(aTiming.w).mul(float(1.0).sub(k.mul(0.45))));
        const worldPos = pos.add(side.mul(positionGeometry.x.mul(aTiming.z))).add(dir.mul(positionGeometry.y.mul(streakLen)));
        clipOut.assign(cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(worldPos, 1.0)));
      });
      vAlpha.assign(alphaOut);
      return clipOut;
    })();

    const fragNode = Fn(() => {
      Discard(vAlpha.lessThanEqual(0.003));
      const across = abs(vUv.x.sub(0.5)).mul(2.0);
      const along = vUv.y;
      const mask = exp(across.mul(across).mul(-6.0))
        .mul(smoothstep(0.0, 0.85, along))
        .mul(float(1.0).sub(smoothstep(0.88, 1.0, along)));
      Discard(mask.lessThanEqual(0.004));
      const col = mix(vec3(1.0, 0.25, 0.03), vec3(1.0, 0.94, 0.72), clamp(float(1.0).sub(vAge).mul(0.8).add(along.mul(0.35)), 0.0, 1.0));
      const lin = srgbToLinearNode(col).mul(mix(1.0, atmoUniforms.hdrGain.mul(1.4), float(1.0).sub(vAge).mul(along)));
      return vec4(lin, clamp(vAlpha.mul(mask), 0.0, 1.0));
    })();

    this.mat = new NodeMaterial();
    this.mat.transparent = true;
    this.mat.depthWrite = false;
    this.mat.fog = false;
    this.mat.blending = AdditiveBlending;
    this.mat.vertexNode = vertNode;
    this.mat.fragmentNode = fragNode;

    this.mesh = new InstancedMesh(geo, this.mat, maxCount);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    const identity = new Matrix4();
    for (let i = 0; i < maxCount; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  add(p: Vector3, now: number, life: number, widthM: number, lenScale: number, vx: number, vy: number, vz: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.maxCount;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.timing[i * 4] = now;
    this.timing[i * 4 + 1] = Math.max(0.05, life);
    this.timing[i * 4 + 2] = widthM;
    this.timing[i * 4 + 3] = lenScale;
    this.dirty = true;
  }

  update(now: number): void {
    this.uNow.value = now;
    if (!this.dirty) return;
    this.posAttr.needsUpdate = true;
    this.velAttr.needsUpdate = true;
    this.timingAttr.needsUpdate = true;
    this.dirty = false;
  }
}
