import { Mesh, MeshBasicMaterial, RingGeometry, Vector3, type Camera, type PlaneGeometry } from 'three';
import type { CockpitBuild } from './cockpitBuild';

// A breathing yellow ring round one cockpit control, for the flying lesson (mission/flightTutorial.ts). It finds the control by its click target, so
// it is always on the thing to click. It is drawn over everything in the cockpit: a lever must not hide the ring that points at it.

export class ControlMarker {
  private readonly ring: Mesh<RingGeometry, MeshBasicMaterial>;
  private id: string | null = null;
  private size = 1;
  private readonly v = new Vector3();

  constructor(private readonly build: CockpitBuild) {
    this.ring = new Mesh(
      new RingGeometry(0.86, 1, 48),
      new MeshBasicMaterial({ color: '#ffd24a', transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    this.ring.name = 'control-marker';
    this.ring.renderOrder = 50;
    this.ring.visible = false;
    build.art.add(this.ring);
  }

  /** Ring this control (null: none). Returns whether this cockpit has it. */
  point(id: string | null): boolean {
    if (id === this.id) return this.ring.visible;
    this.id = id;
    const pad = id === null ? undefined : this.build.pickables.find((p) => p.userData.control === id) as Mesh<PlaneGeometry> | undefined;
    this.ring.visible = pad !== undefined;
    if (!pad) return false;
    this.ring.position.copy(pad.position);
    this.ring.quaternion.copy(pad.quaternion);
    const { width, height } = pad.geometry.parameters;
    this.size = Math.max(0.018, Math.hypot(width, height) * 0.5 + 0.004);
    return true;
  }

  update(nowMs: number): void {
    if (!this.ring.visible) return;
    const beat = 0.5 + 0.5 * Math.sin(nowMs * 0.006);
    this.ring.scale.setScalar(this.size * (1 + 0.16 * beat));
    this.ring.material.opacity = 0.95 - 0.4 * beat;
  }

  /** Which way to turn the head to see it, or null when it is in view (or there is nothing to see). */
  lookTowards(camera: Camera): 'left' | 'right' | 'up' | 'down' | null {
    if (!this.ring.visible) return null;
    const p = this.ring.getWorldPosition(this.v).applyMatrix4(camera.matrixWorldInverse);
    if (p.z > -0.02) return p.x < 0 ? 'left' : 'right';
    p.applyMatrix4(camera.projectionMatrix);
    if (Math.abs(p.x) < 0.95 && Math.abs(p.y) < 0.95) return null;
    if (Math.abs(p.x) > Math.abs(p.y)) return p.x < 0 ? 'left' : 'right';
    return p.y < 0 ? 'down' : 'up';
  }
}
