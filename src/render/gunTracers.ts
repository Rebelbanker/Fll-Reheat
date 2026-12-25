import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, NormalBlending, PlaneGeometry, type Vector3 } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, Discard, exp, float, Fn, If, instancedBufferAttribute, int, length,
  max, mix, positionGeometry, screenSize, smoothstep, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { srgbToLinearNode } from './tsl/noiseNodes';

// Gun tracers from ships and anti-aircraft vehicles. A real tracer is a small burning pellet in the base of the shell; the eye and
// the camera smear it into a short thin streak. So the streak is as wide as the shell and as long as the
// shell flies in about a hundredth of a second, never a beam. Far away it is held at about one pixel.

/** How long the eye or a camera frame smears the light (s): 8 to 10 m at 890 to 1,020 m/s. */
const SMEAR_S = 0.01;
/** Thinnest streak drawn, edge to edge (pixels): less would break up into dashes. */
const MIN_PX = 1.15;

/** Shells of 76 mm and up carry no tracer; the 57 mm UOP-281 and the smaller guns do. */
export const hasTracer = (caliberMm: number): boolean => caliberMm <= 57;
/** Width of the glow (m): the burning base of the shell, so its calibre. */
export const tracerWidthM = (caliberMm: number): number => caliberMm * 0.001;

export class GunTracers {
  readonly mesh: InstancedMesh;
  private readonly head: Float32Array;
  private readonly tail: Float32Array;
  private readonly headAttr: InstancedBufferAttribute;
  private readonly tailAttr: InstancedBufferAttribute;
  private n = 0;

  constructor(private readonly maxCount = 256) {
    this.head = new Float32Array(maxCount * 4);
    this.tail = new Float32Array(maxCount * 4);
    this.headAttr = new InstancedBufferAttribute(this.head, 4).setUsage(DynamicDrawUsage);
    this.tailAttr = new InstancedBufferAttribute(this.tail, 4).setUsage(DynamicDrawUsage);
    const aHead = instancedBufferAttribute(this.headAttr); // xyz, width
    const aTail = instancedBufferAttribute(this.tailAttr); // xyz, brightness
    const vUv = varying(vec2(0, 0), 'vTracerUv');
    const vGlow = varying(float(0), 'vTracerGlow');

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    // Not additive: light added to a bright daytime sea washes out to pale pink. The glow covers what is behind it instead.
    mat.blending = NormalBlending;
    mat.vertexNode = Fn(() => {
      const out = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      vUv.assign(uv());
      const glow = float(0.0).toVar();
      If(aHead.w.greaterThan(0.0), () => {
        const mid = aHead.xyz.add(aTail.xyz).mul(0.5);
        const span = aHead.xyz.sub(aTail.xyz);
        const spanLen = max(length(span), 1e-3);
        const dir = span.div(spanLen);
        const toCam = cameraPosition.sub(mid);
        const dist = max(length(toCam), 1.0);
        const rawSide = dir.cross(toCam.div(dist));
        const sideLen = length(rawSide);
        // Seen end on there is no sideways direction: any will do, the streak is a dot.
        const side = mix(vec3(1.0, 0.0, 0.0), rawSide.div(max(sideLen, 1e-4)), smoothstep(0.0, 0.002, sideLen));
        const pxM = dist.div(cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y));
        const width = max(aHead.w, pxM.mul(MIN_PX));
        // Not dimmed when thinner than a pixel: see-through streaks let the blue sea in and turn pink by day.
        glow.assign(aTail.w);
        const len = max(spanLen, width);
        const world = mid.add(side.mul(positionGeometry.x.mul(width))).add(dir.mul(positionGeometry.y.mul(len)));
        out.assign(cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1.0)));
      });
      vGlow.assign(glow);
      return out;
    })();
    mat.fragmentNode = Fn(() => {
      Discard(vGlow.lessThanEqual(0.003));
      const across = abs(vUv.x.sub(0.5)).mul(2.0);
      const ends = smoothstep(0.0, 0.35, vUv.y).mul(float(1.0).sub(smoothstep(0.9, 1.0, vUv.y)));
      const core = exp(across.mul(across).mul(-2.0));
      const col = mix(vec3(1.0, 0.26, 0.0), vec3(1.0, 0.46, 0.04), core.mul(vUv.y));
      const lin = srgbToLinearNode(col).mul(mix(1.0, atmoUniforms.hdrGain.mul(0.5), core));
      return vec4(lin, clamp(vGlow.mul(core).mul(ends), 0.0, 1.0));
    })();

    this.mesh = new InstancedMesh(new PlaneGeometry(1, 1), mat, maxCount);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 13;
    const identity = new Matrix4();
    for (let i = 0; i < maxCount; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  begin(): void {
    this.n = 0;
  }

  /** One tracer with its head at `p` (drawn position), flying along the unit direction (three.js axes). */
  add(p: Vector3, dx: number, dy: number, dz: number, speedMs: number, ageS: number, lifeS: number, caliberMm: number): void {
    if (this.n >= this.maxCount) return;
    const o = this.n++ * 4;
    const len = speedMs * Math.min(SMEAR_S, ageS); // never reaches back behind the muzzle
    this.head[o] = p.x;
    this.head[o + 1] = p.y;
    this.head[o + 2] = p.z;
    this.head[o + 3] = tracerWidthM(caliberMm);
    this.tail[o] = p.x - dx * len;
    this.tail[o + 1] = p.y - dy * len;
    this.tail[o + 2] = p.z - dz * len;
    this.tail[o + 3] = Math.min(1, Math.max(0, (lifeS - ageS) / 0.6)); // burns out at the end of its flight
  }

  end(): void {
    for (let i = this.n; i < this.maxCount && this.head[i * 4 + 3] !== 0; i++) this.head[i * 4 + 3] = 0;
    this.headAttr.needsUpdate = true;
    this.tailAttr.needsUpdate = true;
  }
}
