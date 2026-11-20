import { MathUtils, PerspectiveCamera, Vector3, type Quaternion } from 'three';

// Camera modes: chase (follows behind and keeps the horizon level), orbit (you steer the camera around the aircraft with
// the mouse), and tower (a fixed spot beside the runway that tracks the aircraft and zooms to keep it in frame).
// The cockpit view (Build 10) is its own thing (src/render/cockpit/cockpitView.ts); in that mode this rig stands aside.

export type CameraMode = 'chase' | 'orbit' | 'tower' | 'cockpit';
export const CAMERA_MODES: CameraMode[] = ['chase', 'orbit', 'tower'];

const UP = new Vector3(0, 1, 0);

export class CameraRig {
  mode: CameraMode = 'chase';
  /** Mouse-driven angle offsets (radians) and distance (m). */
  yawOffset = 0;
  pitchOffset = 0.2;
  distance = 46;
  private orbitYaw = 0;
  private orbitPitch = 0.25;
  /** Camera angle from the URL (degrees), for screenshots: sets the angle used by whichever mode is active. */
  set orbitYawDeg(deg: number) {
    this.orbitYaw = (deg * Math.PI) / 180;
  }
  setPitchDeg(deg: number): void {
    this.pitchOffset = (deg * Math.PI) / 180;
    this.orbitPitch = (deg * Math.PI) / 180;
  }
  private smoothForward = new Vector3(0, 0, -1);
  private ready = false;
  private tmp = new Vector3();
  private look = new Vector3();

  constructor(
    readonly camera: PerspectiveCamera,
    private groundHeight: (x: number, z: number) => number,
    private towerPosition: Vector3,
  ) {}

  nextMode(): CameraMode {
    this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]!;
    this.ready = false;
    return this.mode;
  }

  setMode(mode: CameraMode): void {
    this.mode = mode;
    this.ready = false;
  }

  drag(dx: number, dy: number): void {
    if (this.mode === 'chase') {
      this.yawOffset -= dx * 0.005;
      this.pitchOffset = MathUtils.clamp(this.pitchOffset + dy * 0.004, -0.15, 1.25);
    } else if (this.mode === 'orbit') {
      this.orbitYaw -= dx * 0.005;
      this.orbitPitch = MathUtils.clamp(this.orbitPitch + dy * 0.004, -0.2, 1.45);
    }
  }

  zoom(delta: number): void {
    this.distance = MathUtils.clamp(this.distance * Math.exp(delta * 0.0012), 14, 400);
  }

  resetOffsets(): void {
    this.yawOffset = 0;
    this.pitchOffset = 0.2;
    this.orbitYaw = 0;
    this.orbitPitch = 0.25;
    this.distance = 46;
  }

  /** Put the camera where it should be for this frame. `pos` and `quat` are the aircraft's, in three.js axes. */
  update(dt: number, pos: Vector3, quat: Quaternion): void {
    const cam = this.camera;
    const forward = this.tmp.set(0, 0, -1).applyQuaternion(quat);
    if (!this.ready) {
      this.smoothForward.copy(forward);
      this.ready = true;
    }
    this.smoothForward.lerp(forward, 1 - Math.exp(-dt * 2.6)).normalize();

    if (this.mode === 'chase') {
      const f = this.smoothForward;
      const heading = Math.atan2(f.x, -f.z) + this.yawOffset;
      const elev = MathUtils.clamp(this.pitchOffset - f.y * 0.35, -0.2, 1.4);
      const d = this.distance;
      cam.position.set(
        pos.x - Math.sin(heading) * Math.cos(elev) * d,
        pos.y + Math.sin(elev) * d,
        pos.z + Math.cos(heading) * Math.cos(elev) * d,
      );
      this.look.copy(pos).addScaledVector(f, 9);
      cam.fov = 58;
    } else if (this.mode === 'orbit') {
      const d = this.distance;
      // Orbit is anchored to the world, not the aircraft, so you can watch it fly past.
      cam.position.set(
        pos.x + Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * d,
        pos.y + Math.sin(this.orbitPitch) * d,
        pos.z + Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * d,
      );
      this.look.copy(pos);
      cam.fov = 58;
    } else {
      cam.position.copy(this.towerPosition);
      this.look.copy(pos);
      const dist = cam.position.distanceTo(pos);
      cam.fov = MathUtils.clamp(MathUtils.radToDeg(2 * Math.atan(26 / Math.max(dist, 1))), 3, 55);
    }

    const floor = this.groundHeight(cam.position.x, -cam.position.z) + 3;
    if (cam.position.y < floor) cam.position.y = floor;
    cam.up.copy(UP);
    cam.lookAt(this.look);
    cam.updateProjectionMatrix();
  }
}
