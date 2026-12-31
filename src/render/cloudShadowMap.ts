import { LinearFilter, RGBAFormat, UnsignedByteType, type Vector4 } from 'three';
import { NodeMaterial, QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { float, Fn, uv, vec2, vec4 } from 'three/tsl';
import { CLOUD_LAYERS, shadowLooks, shadowReachM } from '../sim/clouds';
import { cloudShadowUniforms, FAR_SHADOW, NEAR_SHADOW, SHADOW_ATLAS_H, SHADOW_ATLAS_W, SHADOW_LEVEL_M, wxLArray, wxLayerSunNode, wxTslUniforms } from './tsl/weatherNodes';

// Cloud shadows drawn once and read by everything.
//
// Sunlight through the cloud layers used to be worked out again for every pixel of ground, sea, trees and roads, and 14 times a pixel in the
// air light, each time with up to three texture reads a layer. But a ray of sunlight meets a layer in the same place whatever height it is
// followed down to, so the light depends only on where that ray would reach sea level: a flat picture holds it all.
//
// The picture has two parts side by side: a NEAR one and a coarser FAR one, both around the aircraft. Red, green and blue are the share of
// the sun that gets through cloud layers 0, 1 and 2, kept apart because a point above a layer is not shaded by it. wxSunVisNode reads it.
// With a low sun each layer is looked at in several places along the sunray, so that shadows are long at dawn and dusk (shadowReachM).
// Clouds drift by less than a pixel between two drawings, and the read is corrected for the aircraft's own movement every frame.
// u grows to the east, v to the south, as in horizonShadow.ts.

/** Frames between two drawings of each part. */
const NEAR_EVERY = 10;
const FAR_EVERY = 45;
/** Below this sine of the sun's height the near part is drawn at half size. */
const LOW_SUN_UP = 0.3;

export class CloudShadowMap {
  private target: RenderTarget;
  private near: QuadMesh;
  private far: QuadMesh;
  private frame = 0;
  private stamp = '';

  constructor() {
    this.target = new RenderTarget(SHADOW_ATLAS_W, SHADOW_ATLAS_H, {
      type: UnsignedByteType, format: RGBAFormat, depthBuffer: false, generateMipmaps: false, minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.near = new QuadMesh(material(NEAR_SHADOW));
    this.far = new QuadMesh(material(FAR_SHADOW));
  }

  /** Once a frame, before the world is drawn. `on` false: no clouds, so no shadows. */
  update(r: WebGPURenderer, on: boolean): void {
    cloudShadowUniforms.ready.value = on ? 1 : 0;
    if (!on) {
      this.stamp = '';
      return;
    }
    const sun = wxTslUniforms.sun.value;
    // Another kind of weather, or a jump in time: draw both parts at once.
    const nearScale = sun.z < LOW_SUN_UP ? 0.5 : 1;
    cloudShadowUniforms.nearScale.value = nearScale;
    for (let i = 0; i < CLOUD_LAYERS; i++) {
      const reach = shadowReachM(wxLArray[i]!.y, sun.z);
      (cloudShadowUniforms.reach.array[i] as Vector4).set(reach, shadowLooks(reach), 0, 0);
    }
    const stamp = [nearScale, wxTslUniforms.mapOn.value, wxTslUniforms.mapTex.value.uuid, Math.round(sun.x * 200), Math.round(sun.y * 200)].join();
    const fresh = stamp !== this.stamp;
    this.stamp = stamp;
    const doNear = fresh || this.frame % NEAR_EVERY === 0 || this.strayed(cloudShadowUniforms.nearAt.value, NEAR_SHADOW.texelM * NEAR_SHADOW.size);
    const doFar = fresh || this.frame % FAR_EVERY === 5 || this.strayed(cloudShadowUniforms.farAt.value, FAR_SHADOW.texelM * FAR_SHADOW.size);
    this.frame = (this.frame + 1) % (NEAR_EVERY * FAR_EVERY);
    if (!doNear && !doFar) return;

    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(this.target);
    if (doNear) this.draw(r, this.near, cloudShadowUniforms.nearAt.value, NEAR_SHADOW.x, NEAR_SHADOW.size * nearScale);
    if (doFar) this.draw(r, this.far, cloudShadowUniforms.farAt.value, FAR_SHADOW.x, FAR_SHADOW.size);
    this.target.viewport.set(0, 0, SHADOW_ATLAS_W, SHADOW_ATLAS_H);
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;
    cloudShadowUniforms.tex.value = this.target.texture;
  }

  dispose(): void {
    this.target.dispose();
    (this.near.material as NodeMaterial).dispose();
    (this.far.material as NodeMaterial).dispose();
  }

  private strayed(at: { x: number; y: number }, widthM: number): boolean {
    const cam = wxTslUniforms.cam.value;
    return Math.hypot(cam.x - at.x, cam.y - at.y) > widthM * 0.05;
  }

  private draw(r: WebGPURenderer, quad: QuadMesh, at: { set(x: number, y: number, z: number, w: number): unknown }, x: number, size: number): void {
    const cam = wxTslUniforms.cam.value;
    const sun = wxTslUniforms.sun.value;
    const up = Math.max(sun.z, 0.05);
    at.set(cam.x, cam.y, sun.x / up, sun.y / up);
    this.target.viewport.set(x, 0, size, size);
    quad.render(r);
  }
}

function material(level: typeof NEAR_SHADOW): NodeMaterial {
  const mat = new NodeMaterial();
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.fog = false;
  mat.toneMapped = false;
  mat.fragmentNode = Fn(() => {
    const p = uv().toVar();
    const relEn = vec2(p.x.sub(0.5), float(0.5).sub(p.y)).mul(level.size * level.texelM).toVar();
    // Coarser pixels read a coarser copy of the cloud noise, or far shadows would sparkle.
    const lod = Math.max(1.5, Math.log2(level.texelM / SHADOW_LEVEL_M));
    return vec4(wxLayerSunNode(0, relEn, lod), wxLayerSunNode(1, relEn, lod), wxLayerSunNode(2, relEn, lod), 1.0);
  })();
  return mat;
}
