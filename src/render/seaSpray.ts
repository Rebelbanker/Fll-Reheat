import { InstancedBufferAttribute, InstancedBufferGeometry, BufferAttribute, Mesh, Vector2, Vector4, type Scene, type Vector3 } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cross, dot, exp, float, Fn, fract, length, mix, normalize, positionLocal, smoothstep,
  uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { Ocean, OceanQuality } from './ocean';
import { vnoise2Node, type TslVal } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

// Spindrift over the open sea: from a gale upwards the wind tears spray off the crests and drives it downwind in low, ragged veils. The spray lying on the
// water is part of the ocean shader; this is the part that stands up out of it, seen from low down. (Spray along cliffs and behind a low aircraft is elsewhere.)
//
// A few hundred soft patches fill a square round the camera. Each one is placed from its own fixed random numbers and wraps round the square as the camera and
// the wind move, so the processor only sets a handful of numbers per frame.

const COUNT: Record<OceanQuality, number> = { low: 0, medium: 260, high: 520 };
/** Side of the square the patches fill, metres. */
const SPAN_M = 460;
/** Seen only from below this height, metres. */
const TOP_M = 240;
/** The wind at which the first veils lift (force 7 to 8), and at which the air is full of them (force 10), m/s. */
export const SPRAY_FROM_MS = 15.5;
export const SPRAY_FULL_MS = 27;

export class SeaSpray {
  private mesh: Mesh | null = null;
  private readonly uShift = uniform(new Vector2());
  /** xy: the way the wind blows (three.js x, z); z: strength 0..1; w: wave height, metres. */
  private readonly uSea = uniform(new Vector4(1, 0, 0, 1));
  private readonly blown = [0, 0];

  constructor(scene: Scene, private readonly ocean: Ocean, quality: OceanQuality) {
    const count = COUNT[quality];
    if (count === 0) return;
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.instanceCount = count;
    const seeds = new Float32Array(count * 4);
    // A low-discrepancy sequence fills the square evenly and is the same every run.
    for (let i = 0; i < count; i++) for (let a = 0; a < 4; a++) seeds[i * 4 + a] = ((i + 1) * [0.8566748838545029, 0.733891856627126, 0.6287067210378087, 0.5385972572236101][a]!) % 1;
    geo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));

    const seed = attribute('aSeed', 'vec4') as unknown as TslVal;
    const uSea = this.uSea;
    const corner = positionLocal.xy;
    const place = Fn(() => {
      const rel = fract(seed.xy.add(this.uShift)).sub(0.5).mul(SPAN_M).toVar();
      const ground = cameraPosition.xz.add(rel).toVar();
      const field = ocean.tsl.seaField(ground).toVar();
      const here = smoothstep(SPRAY_FROM_MS, SPRAY_FULL_MS, field.x).mul(smoothstep(0.25, 0.6, field.w));
      const size = mix(0.6, 1.5, seed.z).toVar();
      const high = mix(1.3, 4.2, seed.w).mul(mix(0.6, 1.4, uSea.z)).mul(size).toVar();
      const centre = vec3(ground.x, uSea.w.mul(0.1).add(high.mul(0.75)), ground.y).toVar();
      const toCam = cameraPosition.sub(centre).toVar();
      const dist = length(toCam).toVar();
      const right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam)).toVar();
      const wind = vec3(uSea.x, 0.0, uSea.y);
      const side = dot(right, wind).toVar();
      // Long down the wind, narrow across it; it leans up and forward.
      const wide = mix(high.mul(1.3), size.mul(17.0), abs(side)).toVar();
      const up = normalize(cross(toCam, right));
      const pos = centre.add(right.mul(corner.x.mul(wide))).add(up.mul(corner.y.mul(high))).add(right.mul(side.mul(corner.y).mul(high).mul(0.9)));
      const blink = fract(wxTslUniforms.time.mul(mix(0.12, 0.26, seed.z)).add(seed.w.mul(7.0)));
      const life = smoothstep(0.0, 0.25, blink).mul(float(1.0).sub(smoothstep(0.55, 1.0, blink)));
      const near = smoothstep(4.0, 26.0, dist);
      const far = float(1.0).sub(smoothstep(SPAN_M * 0.3, SPAN_M * 0.5, length(rel)));
      const strength = here.mul(life).mul(near).mul(far).mul(mix(0.35, 1.0, seed.z));
      return vec4(pos, strength);
    })().toVar();
    const vStrength = varying(place.w, 'vSpray');
    const vUv = varying(vec4(corner, seed.xy), 'vSprayUv');

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(place.xyz, 1.0));
    mat.fragmentNode = Fn(() => {
      const c = vUv.xy;
      const wisps = vnoise2Node(vec2(c.x.mul(2.2), c.y.mul(1.6)).add(vUv.zw.mul(61.0)).sub(vec2(wxTslUniforms.time.mul(0.7), 0.0)));
      const fine = vnoise2Node(vec2(c.x.mul(6.0), c.y.mul(4.5)).add(vUv.wz.mul(37.0)).sub(vec2(wxTslUniforms.time.mul(1.6), 0.0)));
      const round = exp(c.x.mul(c.x).mul(2.6).add(c.y.mul(c.y).mul(3.2)).negate()).sub(0.05).max(0.0);
      const a = clamp(round.mul(smoothstep(0.25, 0.85, wisps.mul(0.65).add(fine.mul(0.35)))).mul(vStrength).mul(0.55), 0.0, 0.5);
      const col = vec3(0.74, 0.79, 0.83).mul(wxTslUniforms.light.y).mul(wxTslUniforms.grade).mul(0.85);
      return vec4(col, a);
    })();
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 920; // after the sea sheet (910)
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Call after the ocean's own update. */
  update(camera: Vector3): void {
    if (!this.mesh) return;
    const s = this.ocean.surface;
    this.blown[0] = (this.blown[0]! + s.dirX * s.sprayRunM) % SPAN_M;
    this.blown[1] = (this.blown[1]! + s.dirZ * s.sprayRunM) % SPAN_M;
    const strength = Math.min(1, Math.max(0, (s.windMs - SPRAY_FROM_MS) / (SPRAY_FULL_MS - SPRAY_FROM_MS)));
    this.mesh.visible = strength > 0 && camera.y < TOP_M;
    if (!this.mesh.visible) return;
    const frac = (v: number) => v - Math.floor(v);
    this.uShift.value.set(frac((this.blown[0]! - camera.x) / SPAN_M), frac((this.blown[1]! - camera.z) / SPAN_M));
    this.uSea.value.set(s.dirX, s.dirZ, strength, s.hs);
  }
}
