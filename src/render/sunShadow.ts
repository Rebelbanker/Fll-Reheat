import { depthDir } from './depthDir';
import {
  DirectionalLight, PCFShadowMap, type DirectionalLightShadow, type Material, type Mesh, type Object3D, type Vector3,
} from 'three';
import type { NodeBuilder, WebGPURenderer } from 'three/webgpu';
import { max, add, dot, float, Fn, fract, lightShadowMatrix, normalWorld, reference, renderGroup, shadowPositionWorld, texture, vec2, vec3, vec4 } from 'three/tsl';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';

/** The parts of three.js r180's ShadowNode and CSMShadowNode that its types leave out. */
interface CascadeNode {
  _node: unknown;
  light: DirectionalLight;
  shadow: DirectionalLightShadow;
  depthLayer: number;
  shadowMap: ShadowTarget;
  setupShadowPosition(builder: NodeBuilder): void;
  setupRenderTarget(shadow: DirectionalLightShadow, builder: NodeBuilder): { shadowMap: ShadowTarget; depthTexture: unknown };
  setupShadowCoord(builder: NodeBuilder, position: unknown): unknown;
  getShadowFilterFn(type: number): unknown;
  setupShadowFilter(builder: NodeBuilder, inputs: Record<string, unknown>): unknown;
  setupShadow(builder: NodeBuilder): unknown;
  setup(builder: NodeBuilder): unknown;
}
type CsmInternals = { camera: unknown; _shadowNodes: CascadeNode[]; _init(builder: NodeBuilder): void };
type ReceivedShadow = (shadow: unknown) => unknown;
type ShadowTarget = NonNullable<DirectionalLightShadow['map']>;

/**
 * How much sun reaches a spot past one shadow map, from the map's depths alone.
 *
 * ShadowNode.setupShadow of three.js r180 also samples the map's colour picture, which only matters behind tinted glass. That costs every ground shader a
 * second sampler per map. With three maps the ground at the Keflavik airfield needed 17, and a graphics chip allows 16: the whole world went black as soon
 * as the sun was high enough for shadows.
 */
function depthOnlyShadow(c: CascadeNode, builder: NodeBuilder): unknown {
  // r188: ShadowNode no longer samples the colour picture unless shadowMap.transmitted is on, and it sets the depth map's soft filter itself.
  return vec4(vec3(c.setupShadow(builder) as ReturnType<typeof float>), 1);
}

/**
 * Soft shadow edges as in three.js r180 (PCFSoftShadowFilter): a smooth blend of the 4 x 4 depths round the spot,
 * fetched in 4 reads instead of 16.
 *
 * r188 replaced it with five samples turned by a noise pattern on the screen, which shows as fine dots in soft shadow edges on snow.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const smoothShadowFilter = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }: any) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mapSize: any = reference('mapSize', 'vec2', shadow).setGroup(renderGroup);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const f: any = fract(shadowCoord.xy.mul(mapSize).add(0.5)).toVar();
  // Past the far end of the shadow camera there is nothing to throw a shadow. Counted backwards (depthDir.ts) such a depth is below 0, which three.js
  // r188 doesn't look for: without this all ground from about 1.4 km out stood in shade.
  const z = depthDir.reversed ? max(shadowCoord.z, 0) : shadowCoord.z;
  const uv = shadowCoord.xy.sub(f.mul(vec2(1).div(mapSize))).toVar(); // the middle of a depth point
  // One read fetches four neighbouring points, already compared, in the order (left, low), (right, low), (right, high), (left, high) of the picture.
  // The last four arguments are what each column and row of the four counts for.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const four = (dx: number, dy: number, left: any, right: any, high: any, low: any): any => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let read: any = texture(depthTexture, uv.add(vec2(dx, dy).div(mapSize)));
    if (depthTexture.isArrayTexture) read = read.depth(depthLayer);
    return dot(read.gather().compare(z), vec4(left.mul(low), right.mul(low), right.mul(high), left.mul(high)));
  };
  const one = float(1);
  const near = vec2(1).sub(f).toVar();
  return add(
    four(-0.5, -0.5, near.x, one, near.y, one), four(1.5, -0.5, one, f.x, near.y, one),
    four(-0.5, 1.5, near.x, one, one, f.y), four(1.5, 1.5, one, f.x, one, f.y),
  ).mul(1 / 9);
});

/**
 * Cascaded sun shadows that also let the ground's own shading of the sun (clouds and hills, `material.receivedShadowNode`) work at every distance.
 *
 * In three.js r180 each cascade applies `receivedShadowNode` for itself and the cascade set never does. Past the last cascade (0.9 to 4 km out) nothing
 * applied it, so all ground beyond stood in full sun: cloud and mountain shadows there showed only as a blue tint of the ground colour. Here the
 * cascades return the bare shadow map and the set applies the material's node once, to the whole result.
 */
export class GroundAwareCsmNode extends CSMShadowNode {
  override setup(builder: NodeBuilder): never {
    const self = this as unknown as CsmInternals;
    if (self.camera === null) self._init(builder);
    for (const c of self._shadowNodes) {
      (c.shadow as unknown as { filterNode: unknown }).filterNode = smoothShadowFilter;
      c.setup = (b: NodeBuilder) =>
        Fn(() => {
          c.setupShadowPosition(b);
          c._node ??= depthOnlyShadow(c, b);
          return c._node as never;
        })();
    }
    const mapped = (super.setup as unknown as (b: NodeBuilder) => unknown).call(this, builder);
    const received = (builder as unknown as { material: { receivedShadowNode?: ReceivedShadow | null } }).material.receivedShadowNode;
    return (received ? received(mapped) : mapped) as never;
  }
}

/**
 * Cascaded shadow maps (CSMShadowNode) driven from the scene sun:
 * cascade 0 gives razor-sharp self-shadowing on the aircraft and cockpit frame,
 * while cascades 1 & 2 project onto Keflavik HAS, tower, parked jets, buildings, and nearby mountains.
 */
export type ShadowQuality = 'off' | 'low' | 'medium' | 'normal' | 'high' | 'ultra';

export const SHADOW_MAP_SIZE: Record<Exclude<ShadowQuality, 'off'>, number> = {
  low: 1024,
  medium: 1024,
  normal: 2048,
  high: 2048,
  ultra: 2048,
};

interface CsmCfg {
  cascades: number;
  maxFar: number;
  mapSize: number;
  fade: boolean;
}

const CSM_CONFIG: Record<Exclude<ShadowQuality, 'off'>, CsmCfg> = {
  low: { cascades: 1, maxFar: 450, mapSize: 1024, fade: false },
  medium: { cascades: 2, maxFar: 900, mapSize: 1024, fade: false },
  normal: { cascades: 2, maxFar: 1200, mapSize: 2048, fade: true },
  high: { cascades: 3, maxFar: 2500, mapSize: 2048, fade: true },
  ultra: { cascades: 3, maxFar: 4000, mapSize: 2048, fade: true },
};

/** Half the width of the fallback inner shadow box, metres (retained for pure helpers/tests). */
export const SHADOW_HALF_M = 21;
/** How far from the aircraft towards the sun the shadow camera stands. */
export const SHADOW_STANDOFF_M = 150;
/** Below this sun height (sine of the elevation) the sun gives no useful shadow: it is on the horizon or gone. */
export const SHADOW_MIN_SUN = 0.03;

/**
 * The depth range of the shadow camera for an aircraft `agl` metres above the ground with the sun at height `sunY` (sine of elevation).
 */
export function shadowDepthRange(agl: number, sunY: number): { near: number; far: number } {
  const toGround = Math.min(Math.max(agl, 0) / Math.max(sunY, SHADOW_MIN_SUN), 300);
  return { near: SHADOW_STANDOFF_M - 40, far: SHADOW_STANDOFF_M + toGround + 40 };
}

/** Whether the sun is high enough to cast a shadow at all. */
export const sunCastsShadow = (sunY: number): boolean => sunY > SHADOW_MIN_SUN;

const lit = (m: Material | Material[]): boolean => {
  const one = Array.isArray(m) ? m[0] : m;
  if (!one) return false;
  const x = one as {
    isMeshLambertMaterial?: boolean;
    isMeshPhongMaterial?: boolean;
    isMeshStandardMaterial?: boolean;
    isMeshStandardNodeMaterial?: boolean;
    isMeshPhysicalNodeMaterial?: boolean;
    isMeshLambertNodeMaterial?: boolean;
  };
  return !!(
    x.isMeshLambertMaterial ||
    x.isMeshPhongMaterial ||
    x.isMeshStandardMaterial ||
    x.isMeshStandardNodeMaterial ||
    x.isMeshPhysicalNodeMaterial ||
    x.isMeshLambertNodeMaterial
  );
};

type ShadowWithNode = DirectionalLightShadow & { shadowNode?: CSMShadowNode | null };

export class SunShadow {
  quality: ShadowQuality;
  private csm: CSMShadowNode | null = null;
  private lastFar = 0;

  constructor(private readonly renderer: WebGPURenderer, private readonly sun: DirectionalLight, quality: ShadowQuality) {
    this.quality = quality;
    this.applyQuality(quality);
  }

  private applyQuality(quality: ShadowQuality): void {
    this.quality = quality;
    const sh = this.sun.shadow as ShadowWithNode;
    if (this.csm) {
      this.csm.dispose();
      this.csm = null;
    }
    sh.shadowNode = null;

    if (quality === 'off') {
      this.sun.castShadow = false;
      return;
    }

    const cfg = CSM_CONFIG[quality];
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.sun.shadow.mapSize.set(cfg.mapSize, cfg.mapSize);
    const c = this.sun.shadow.camera;
    c.left = -SHADOW_HALF_M;
    c.right = SHADOW_HALF_M;
    c.top = SHADOW_HALF_M;
    c.bottom = -SHADOW_HALF_M;
    c.near = SHADOW_STANDOFF_M - 40;
    c.far = cfg.maxFar + SHADOW_STANDOFF_M;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = quality === 'high' || quality === 'ultra' ? 2.2 : 1.5;

    const csm = new GroundAwareCsmNode(this.sun, {
      cascades: cfg.cascades,
      maxFar: cfg.maxFar,
      mode: 'practical',
      lightMargin: 120,
    });
    csm.fade = cfg.fade;
    sh.shadowNode = csm;
    this.csm = csm;
    this.sun.castShadow = true;
  }

  get on(): boolean {
    return this.quality !== 'off';
  }

  /** Maximum shadow cascade reach in metres (`0` when shadows are off). */
  get maxFarM(): number {
    return this.quality === 'off' ? 0 : CSM_CONFIG[this.quality].maxFar;
  }

  /** Switch cascade shadow quality live without disposing active WebGPU shadow textures. */
  setQuality(quality: ShadowQuality): void {
    if (this.quality === quality) return;
    this.quality = quality;
    if (quality === 'off') {
      this.sun.castShadow = false;
      return;
    }
    if (!this.csm) {
      this.applyQuality(quality);
      return;
    }
    const cfg = CSM_CONFIG[quality];
    this.sun.castShadow = true;
    this.sun.shadow.radius = quality === 'high' || quality === 'ultra' ? 2.2 : 1.5;
    this.sun.shadow.camera.far = cfg.maxFar + SHADOW_STANDOFF_M;
    this.csm.maxFar = cfg.maxFar;
    this.csm.fade = cfg.fade;
    this.csm.updateFrustums();
  }

  /** Notify CSM when camera projection/FOV changes so splits stay crisp. */
  updateFrustums(): void {
    this.csm?.updateFrustums();
  }

  /** The things that throw shadows and take them: every lit mesh of the aircraft (not the see-through vapour, flame and glow). */
  castAndReceive(root: Object3D): void {
    if (!this.on) return;
    root.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && lit(m.material)) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });
  }

  /** Things that only take shadows (the runway, the airfield's buildings). */
  receive(root: Object3D): void {
    if (!this.on) return;
    root.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && lit(m.material)) m.receiveShadow = true;
    });
  }

  /** Move the shadow focus to the aircraft / target. `sunDir` is unit vector toward the sun (three.js axes). */
  update(pos: Vector3, agl: number, sunDir: Vector3): void {
    if (!this.on) return;
    const on = sunCastsShadow(sunDir.y);
    this.sun.castShadow = on;
    if (!on) return;
    this.sun.target.position.copy(pos);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(pos).addScaledVector(sunDir, SHADOW_STANDOFF_M);
    this.sun.updateMatrixWorld();
    const { near, far } = shadowDepthRange(agl, sunDir.y);
    if (!this.csm && Math.abs(far - this.lastFar) > 4) {
      const c = this.sun.shadow.camera;
      c.near = near;
      c.far = far;
      c.updateProjectionMatrix();
      this.lastFar = far;
    }
  }
}
