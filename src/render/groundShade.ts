// The shadows that small things (rocks, bushes, fence posts, power poles) throw on the ground.
//
// The sun's shadow maps cover kilometres: a texel is about half a metre, so a boulder or a post leaves no mark in them. Here every such thing has a flat
// dark strip that lies on the slope of the ground, points away from the sun and is as long as the sun's height makes it. One instanced draw.
import { AddEquation, CustomBlending, DoubleSide, DstColorFactor, OneFactor, PlaneGeometry, Vector3, ZeroFactor } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { Fn, abs, attribute, cameraPosition, clamp, float, length, max, min, mix, positionGeometry, positionWorld, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { InstancedPool } from './instancedPool';
import { atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import type { TslVal } from './tsl/noiseNodes';
import { wxGroundSunVisNode } from './tsl/weatherNodes';

/** x, y (up), z of the foot; half width; height; slope of the ground to the east and to the north; strength. */
export const SHADE_FLOATS = 8;

export class GroundShade {
  private pool: InstancedPool;
  private uOrigin = uniform(new Vector3());

  constructor(rangeM: number, cap: number) {
    const foot = attribute('a0', 'vec4') as unknown as TslVal;
    const look = attribute('a1', 'vec4') as unknown as TslVal;
    const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide, fog: false });
    // A shadow takes light away: it multiplies the picture, so it can never be brighter than the ground it lies on, whatever the light or the haze.
    mat.blending = CustomBlending;
    mat.blendEquation = AddEquation;
    mat.blendSrc = DstColorFactor;
    mat.blendDst = ZeroFactor;
    mat.blendSrcAlpha = ZeroFactor;
    mat.blendDstAlpha = OneFactor;
    const sun = atmoUniforms.sunDir as unknown as TslVal;
    const flat = max(length(sun.xz), 0.001);
    const away = sun.xz.div(flat).negate(); // x east, z south
    const u = positionGeometry.x.add(0.5); // 0 at the foot, 1 at the tip
    const v = positionGeometry.y.mul(2.0); // -1 to 1 across
    // The slope along the shadow makes it longer uphill and shorter downhill.
    const rise = look.y.mul(away.x).sub(look.z.mul(away.y));
    const long = min(look.x.div(max(sun.y.div(flat).add(rise), 0.09)), look.x.mul(9.0));
    const world = foot.xyz.add(vec3(this.uOrigin));
    const dist = length(world.sub(cameraPosition));
    mat.positionNode = Fn(() => {
      const along = u.mul(long.add(foot.w)).sub(foot.w.mul(0.6)).toVar();
      const across = v.mul(foot.w).toVar();
      const e = away.x.mul(along).sub(away.y.mul(across)).toVar();
      const s = away.y.mul(along).add(away.x.mul(across)).toVar();
      const y = e.mul(look.y).sub(s.mul(look.z)).add(0.05).add(dist.mul(0.0012));
      return foot.xyz.add(vec3(e, y, s)).sub(vec3(0, planetCurvatureDropNode(world.xz), 0));
    })() as never;
    const vUv = vec2(u, v).toVarying('vShadeUv');
    const vSeen = look.w.mul(float(1).sub(smoothstep(rangeM * 0.55, rangeM, dist))).toVarying('vShadeSeen');
    mat.colorNode = Fn(() => {
      const rel = positionWorld.sub(cameraPosition);
      // Asked a few metres up: right at the ground the coarse map of hill shadows takes the ground itself for a hill.
      const lit = wxGroundSunVisNode(vec2(rel.x, rel.z.negate()), positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz)).add(8));
      // Sharp at the foot, soft and paler toward the tip, where the sun's disc is only partly covered.
      const soft = mix(0.25, 0.75, vUv.x);
      const side = float(1).sub(smoothstep(float(1).sub(soft), 1.0, abs(vUv.y)));
      const end = float(1).sub(smoothstep(0.7, 1.0, vUv.x));
      // Only as strong as the light that is missing: none once the sun is down and there is no moon.
      const beam = clamp(atmoUniforms.skyLight.w.mul(24.0), 0.0, 1.0);
      const a = clamp(side.mul(end).mul(vSeen).mul(0.86).mul(lit).mul(beam).mul(smoothstep(0.02, 0.09, sun.y)), 0.0, 1.0);
      return vec4(mix(vec3(1.0), vec3(0.22, 0.30, 0.46), a), 1.0);
    })() as never;
    const shape = new PlaneGeometry(1, 1);
    this.pool = new InstancedPool(shape, mat, SHADE_FLOATS, cap);
    this.pool.mesh.renderOrder = 1;
  }

  get mesh(): InstancedPool['mesh'] {
    return this.pool.mesh;
  }

  set(parts: readonly Float32Array[], ox: number, oz: number): void {
    this.uOrigin.value.set(ox, 0, oz);
    this.pool.set(parts, ox, oz, [[0, 2]]);
  }
}
