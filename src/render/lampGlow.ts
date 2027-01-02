// What the street lamps do after dark: a pool of sodium light on the ground under each one, and the lamp itself as a small bright point.
//
// A pool MULTIPLIES what is already in the picture (result = picture x (1 + light)), so snow under a lamp lights up and black asphalt hardly does, without
// asking the ground what colour it is. Two instanced draws, only made at night.
import { AddEquation, AdditiveBlending, CustomBlending, DataTexture, DoubleSide, DstColorFactor, FloatType, Group, OneFactor, PlaneGeometry, RedFormat, Vector3, ZeroFactor } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { Fn, attribute, cameraPosition, cameraProjectionMatrix, cameraWorldMatrix, dot, exp, float, instanceIndex, int, ivec2, length, max, min, positionGeometry, screenSize, smoothstep, step, texture, uniform, vec3, vec4, vertexIndex } from 'three/tsl';
import { InstancedPool } from './instancedPool';
import { SKY_LIGHT } from './sky';
import { atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import type { TslVal } from './tsl/noiseNodes';

/** x, y (up), z of the lit spot; height of the lamp over it. */
export const GLOW_FLOATS = 4;
const POOL_M = 21;
/** Corners of a pool's grid along one side, and in all. */
const POOL_GRID = 7;
const CORNERS = POOL_GRID * POOL_GRID;
/** Lamps in one row of the height picture. */
const PER_ROW = 16;
/** Room for the heights of 8,192 lamps; all of Reykjavik within reach of the eye has about 3,000. */
const ROWS = 512;

/** Where the corner at (e, n) of a square grid (-1 to 1) goes when the square is drawn as a disc: the light ends in a circle, so a square's corners would be drawn for nothing. */
export const onDisc = (e: number, n: number): [number, number] => [e * Math.sqrt(1 - (n * n) / 2), n * Math.sqrt(1 - (e * e) / 2)];

/** The disc a pool is drawn as, half a metre in radius like a PlaneGeometry(1, 1) is wide, with its corners in the same order: from the north-west, row by row. */
function discGeometry(): PlaneGeometry {
  const g = new PlaneGeometry(1, 1, POOL_GRID - 1, POOL_GRID - 1);
  const at = g.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const [e, n] = onDisc(at.getX(i) * 2, at.getY(i) * 2);
    at.setXY(i, e / 2, n / 2);
  }
  return g;
}

/** How far the ground at each corner of a pool lies above its middle (m), in the order of discGeometry's corners. */
export function poolRise(heightAt: (x: number, north: number) => number, x: number, north: number, h: number): number[] {
  return Array.from({ length: CORNERS }, (_, i) => {
    const [e, n] = onDisc(((i % POOL_GRID) / (POOL_GRID - 1)) * 2 - 1, 1 - (Math.floor(i / POOL_GRID) / (POOL_GRID - 1)) * 2);
    return heightAt(x + e * POOL_M, north + n * POOL_M) - h;
  });
}

const heightTexture = (): DataTexture => {
  const t = new DataTexture(new Float32Array(ROWS * PER_ROW * CORNERS), PER_ROW * CORNERS, ROWS, RedFormat, FloatType);
  t.needsUpdate = true;
  return t;
};
/** How many times brighter than the night the middle of a pool is. */
const POOL_GAIN = 8;

export class LampGlow {
  readonly group = new Group();
  private pools: InstancedPool;
  private heads: InstancedPool;
  private heights = texture(heightTexture());
  private uOrigin = uniform(new Vector3());
  private uOn = uniform(0);

  constructor(rangeM: number) {
    const at = attribute('a0', 'vec4') as unknown as TslVal;
    const world = at.xyz.add(vec3(this.uOrigin));
    const dist = length(world.sub(cameraPosition));
    const seen = float(1).sub(smoothstep(rangeM * 0.6, rangeM, dist)).mul(this.uOn);
    const drop = planetCurvatureDropNode(world.xz);
    const sodium = vec3(1.0, 0.55, 0.17);

    const pool = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide, fog: false });
    pool.blending = CustomBlending;
    pool.blendEquation = AddEquation;
    pool.blendSrc = DstColorFactor;
    pool.blendDst = OneFactor;
    pool.blendSrcAlpha = ZeroFactor;
    pool.blendDstAlpha = OneFactor;
    const p = positionGeometry.xy.mul(2);
    // Pools that can't be seen shrink to nothing instead of being drawn black.
    const e = p.x.mul(POOL_M).mul(step(0.004, seen));
    const n = p.y.mul(POOL_M).mul(step(0.004, seen));
    // Every corner lies at the height of the ground as it is drawn: the ground is made of flat triangles, and a patch laid over it by slope alone
    // dips under the next triangle and stops there along a straight line. It is also drawn a little nearer to the eye than it lies.
    const item = int(instanceIndex);
    const column = item.mod(int(PER_ROW)).mul(int(CORNERS)).add(int(vertexIndex));
    const rise = (this.heights as unknown as { load(p: unknown): TslVal }).load(ivec2(column, item.div(int(PER_ROW)))).r;
    const spot = at.xyz.add(vec3(e, rise.add(0.12).add(dist.mul(0.0025)).sub(drop), n.negate()));
    const toEye = cameraPosition.sub(spot.add(vec3(this.uOrigin)));
    pool.positionNode = spot.add(toEye.mul(min(float(0.7), length(toEye).mul(0.2)).div(max(length(toEye), 1.0)))) as never;
    const vP = p.toVarying('vPool');
    const vSeen = seen.toVarying('vPoolSeen');
    pool.colorNode = Fn(() => {
      const r2 = dot(vP, vP);
      // Light of a lamp `h` metres up on flat ground: 1 / (1 + (r / h)^2)^2, cut off softly at the edge of the quad.
      const fall = float(1).div(float(1).add(r2.mul((POOL_M / 7.3) ** 2)));
      const l = fall.mul(fall).add(fall.mul(0.10)).mul(float(1).sub(smoothstep(0.45, 1.0, r2)));
      return vec4(sodium.mul(l).mul(POOL_GAIN).mul(vSeen), 1.0);
    })() as never;
    this.pools = new InstancedPool(discGeometry(), pool, GLOW_FLOATS, 1024);
    this.pools.mesh.renderOrder = 1;

    const head = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false });
    const lamp = at.xyz.add(vec3(0, at.w.sub(0.15).sub(drop), 0));
    const perPixel = dist.div(cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y));
    const size = max(float(1.5), perPixel.mul(3.0)).mul(step(0.004, seen)).max(0.001);
    head.positionNode = lamp
      .add(cameraWorldMatrix.element(int(0)).xyz.mul(positionGeometry.x.mul(size)))
      .add(cameraWorldMatrix.element(int(1)).xyz.mul(positionGeometry.y.mul(size)))
      // Drawn a little nearer than it is, so its own lamp housing does not cover it.
      .add(cameraPosition.sub(lamp.add(vec3(this.uOrigin))).normalize().mul(0.5)) as never;
    const vH = p.toVarying('vHead');
    const energy = float(1.5).div(size).mul(seen).mul(exp(dist.mul(atmoUniforms.hazeDensity).negate())).toVarying('vHeadSeen');
    head.colorNode = Fn(() => {
      const r2 = dot(vH, vH);
      const l = exp(r2.mul(-26)).mul(5).add(exp(r2.mul(-4.5)).mul(0.22)).mul(float(1).sub(smoothstep(0.6, 1.0, r2)));
      return vec4(sodium.add(vec3(0, 0.12, 0.10)).mul(l).mul(energy), 1.0);
    })() as never;
    this.heads = new InstancedPool(new PlaneGeometry(1, 1), head, GLOW_FLOATS, 1024);
    this.heads.mesh.renderOrder = 7;
    this.group.add(this.pools.mesh, this.heads.mesh);
    this.group.visible = false;
  }

  /** Lamps come on in the dusk. */
  update(): void {
    const k = Math.min(1, Math.max(0, (SKY_LIGHT.night + SKY_LIGHT.twilight * 0.42 - 0.18) / 0.52));
    this.uOn.value = k;
    this.group.visible = k > 0.01;
  }

  /** `rises` holds poolRise() of every lamp, in the order of `parts`. */
  set(parts: readonly Float32Array[], rises: readonly Float32Array[], ox: number, oz: number): void {
    this.uOrigin.value.set(ox, 0, oz);
    // The table keeps its size: a new one in its place would not reach the shader, and every lamp past the old end would lie flat.
    const tex = this.heights.value as DataTexture;
    const into = tex.image.data as Float32Array;
    let off = 0;
    for (const r of rises) {
      if (off + r.length > into.length) break;
      into.set(r, off);
      off += r.length;
    }
    tex.needsUpdate = true;
    this.pools.set(parts, ox, oz, [[0, 2]]);
    this.heads.set(parts, ox, oz, [[0, 2]]);
  }

  get count(): number {
    return this.group.visible ? this.pools.count : 0;
  }
}
