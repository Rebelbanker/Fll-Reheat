import { CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, type Vector3 } from 'three';
import { SUN_DIRECTION } from './sky';
import { offsetUnits } from './depthDir';

/** A soft dark patch on the ground under the aircraft, which is the best cue for height above the runway. */
export class BlobShadow {
  readonly mesh: Mesh;
  private material: MeshBasicMaterial;

  constructor(private groundHeight: (x: number, z: number) => number) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(64, 64, 6, 64, 64, 62);
    grad.addColorStop(0, 'rgba(0,0,0,0.75)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.4)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    this.material = new MeshBasicMaterial({ map: new CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -10, polygonOffsetUnits: offsetUnits(-10) });
    this.mesh = new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.material);
    this.mesh.renderOrder = 5;
  }

  /** `heading` in three.js axes (rotation about the up axis that points the long side along the aircraft). */
  update(pos: Vector3, yaw: number, strength = 1): void {
    const h0 = this.groundHeight(pos.x, -pos.z);
    const agl = Math.max(pos.y - h0, 0);
    // Shift the shadow away from the sun as the aircraft climbs.
    const k = agl / Math.max(SUN_DIRECTION.y, 0.2);
    const x = pos.x - SUN_DIRECTION.x * k;
    const z = pos.z - SUN_DIRECTION.z * k;
    this.mesh.position.set(x, this.groundHeight(x, -z) + 0.34, z);
    const grow = 1 + Math.min(agl / 500, 0.6);
    this.mesh.scale.set(11 * grow, 1, 24 * grow);
    this.mesh.rotation.y = yaw;
    this.material.opacity = Math.max(0, 0.62 * strength * (1 - agl / 900));
    this.mesh.visible = this.material.opacity > 0.02;
  }
}
