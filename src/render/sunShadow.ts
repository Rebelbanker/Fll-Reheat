import { DirectionalLight, PCFSoftShadowMap, type Material, type Mesh, type Object3D, type Vector3, type WebGLRenderer } from 'three';

/**
 * Real shadows from the sun, in a small box that follows the aircraft: the aircraft shades itself (the fin across the fuselage, the wing over the
 * intake) and throws its shape onto the runway and buildings near it. The ground photo is an unlit picture and cannot take a shadow, so away from the
 * airfield the soft dark patch under the aircraft (`BlobShadow`) stays as the ground shadow.
 */
export type ShadowQuality = 'off' | 'normal' | 'high';

export const SHADOW_MAP_SIZE: Record<Exclude<ShadowQuality, 'off'>, number> = { normal: 2048, high: 4096 };

/** Half the width of the box that follows the aircraft, metres (the TSR-2 is 27 m long, so a corner is about 15 m out). */
export const SHADOW_HALF_M = 21;
/** How far from the aircraft towards the sun the shadow camera stands. */
export const SHADOW_STANDOFF_M = 150;
/** Below this sun height (sine of the elevation) the sun gives no useful shadow: it is on the horizon or gone. */
export const SHADOW_MIN_SUN = 0.03;

/**
 * The depth range of the shadow camera for an aircraft `agl` metres above the ground with the sun at height `sunY` (sine of elevation): from just in
 * front of the aircraft's box to a little past the ground point the aircraft's shadow lands on, if that is near enough to be worth covering.
 */
export function shadowDepthRange(agl: number, sunY: number): { near: number; far: number } {
  const toGround = Math.min(Math.max(agl, 0) / Math.max(sunY, SHADOW_MIN_SUN), 300);
  return { near: SHADOW_STANDOFF_M - 40, far: SHADOW_STANDOFF_M + toGround + 40 };
}

/** Whether the sun is high enough to cast a shadow at all. */
export const sunCastsShadow = (sunY: number): boolean => sunY > SHADOW_MIN_SUN;

const lit = (m: Material | Material[]): boolean => {
  const one = Array.isArray(m) ? m[0] : m;
  return !!one && ((one as { isMeshLambertMaterial?: boolean }).isMeshLambertMaterial === true || (one as { isMeshPhongMaterial?: boolean }).isMeshPhongMaterial === true || (one as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial === true);
};

export class SunShadow {
  readonly quality: ShadowQuality;
  private lastFar = 0;

  constructor(renderer: WebGLRenderer, private readonly sun: DirectionalLight, quality: ShadowQuality) {
    this.quality = quality;
    if (quality === 'off') {
      sun.castShadow = false;
      return;
    }
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;
    const maxTex = renderer.capabilities?.maxTextureSize ?? 2048;
    const size = Math.min(SHADOW_MAP_SIZE[quality], maxTex);
    sun.shadow.mapSize.set(size, size);
    const c = sun.shadow.camera;
    c.left = -SHADOW_HALF_M; c.right = SHADOW_HALF_M; c.top = SHADOW_HALF_M; c.bottom = -SHADOW_HALF_M;
    c.near = SHADOW_STANDOFF_M - 40; c.far = SHADOW_STANDOFF_M + 80;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    sun.shadow.radius = quality === 'high' ? 2.5 : 2;
    sun.castShadow = true;
  }

  get on(): boolean {
    return this.quality !== 'off';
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

  /** Move the shadow box to the aircraft. `sunDir` is the unit vector towards the sun (three.js axes). Call after the weather has placed the sun, before drawing. */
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
    const c = this.sun.shadow.camera;
    if (Math.abs(far - this.lastFar) > 4) {
      c.near = near;
      c.far = far;
      c.updateProjectionMatrix();
      this.lastFar = far;
    }
  }
}
