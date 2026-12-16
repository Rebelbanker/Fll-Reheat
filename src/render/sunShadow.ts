import {
  DirectionalLight, PCFSoftShadowMap, type DirectionalLightShadow, type Material, type Mesh, type Object3D, type Vector3,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';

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
    sh.shadowNode = undefined;

    if (quality === 'off') {
      this.sun.castShadow = false;
      return;
    }

    const cfg = CSM_CONFIG[quality];
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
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

    const csm = new CSMShadowNode(this.sun, {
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
