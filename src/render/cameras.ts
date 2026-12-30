import { MathUtils, PerspectiveCamera, Vector3, type Quaternion } from 'three';

// Strike Fighters 2 external camera rig:
//  - chase: follows behind the player's jet with level horizon (mouse drag + wheel zoom)
//  - rear: looks back at the player's jet from ahead of the nose
//  - orbit: world-anchored free orbit around the player's jet
//  - flyby: plants a telephoto camera ahead of the flight path, tracks the jet roaring past, and auto-repositions
//  - aircraft: orbits any other live aircraft (wingman or enemy bandit)
//  - ground: orbits any live Soviet warship, SAM site, or ground target at hull-appropriate distance
//  - action: frames player + designated target on a shared line of sight (Shift+F8) or enlarged target zoom (F8)
//  - tower: tracks the player from the nearest airfield control tower with dynamic telephoto zoom
// Cockpit view lives in src/render/cockpit/cockpitView.ts; in 'cockpit' mode this rig stands aside.

export type CameraMode = 'chase' | 'rear' | 'orbit' | 'flyby' | 'aircraft' | 'ground' | 'action' | 'tower' | 'cockpit';
export const CAMERA_MODES: CameraMode[] = ['chase', 'rear', 'orbit', 'flyby', 'tower'];

export interface CameraSubject {
  id: string;
  label: string;
  pos: Vector3;
  radiusM?: number;
}

export interface CameraFrameContext {
  /** Player aircraft velocity in Three.js world axes (m/s), used to plant fly-by cameras along the flight path. */
  vel?: Vector3;
  /** External aircraft or ground/naval target currently focused in 'aircraft' or 'ground' mode. */
  subject?: CameraSubject | null;
  /** Designated air or ground target for 'action' (LOS / enlarged target) camera. */
  actionTarget?: CameraSubject | null;
  /** True for F8 enlarged target inspection; false for Shift+F8 player-to-target LOS framing. */
  enlargedTarget?: boolean;
  /** Position of the nearest airfield tower (overrides default spawn tower when provided). */
  towerPos?: Vector3;
}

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
  private flybyAnchor = new Vector3();
  private flybyPlanted = false;
  private flybySide = 1;
  private tmp = new Vector3();
  private tmp2 = new Vector3();
  private tmp3 = new Vector3();
  private look = new Vector3();

  constructor(
    readonly camera: PerspectiveCamera,
    private groundHeight: (x: number, z: number) => number,
    private towerPosition: Vector3,
  ) {}

  nextMode(): CameraMode {
    const idx = CAMERA_MODES.indexOf(this.mode);
    this.mode = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length]!;
    this.ready = false;
    this.flybyPlanted = false;
    return this.mode;
  }

  setMode(mode: CameraMode): void {
    this.mode = mode;
    this.ready = false;
    if (mode === 'flyby') this.flybyPlanted = false;
  }

  replantFlyby(): void {
    this.flybyPlanted = false;
  }

  drag(dx: number, dy: number): void {
    if (this.mode === 'chase' || this.mode === 'rear') {
      this.yawOffset -= dx * 0.005;
      this.pitchOffset = MathUtils.clamp(this.pitchOffset + dy * 0.004, -0.15, 1.25);
    } else if (this.mode === 'orbit' || this.mode === 'aircraft' || this.mode === 'ground' || this.mode === 'action') {
      this.orbitYaw -= dx * 0.005;
      this.orbitPitch = MathUtils.clamp(this.orbitPitch + dy * 0.004, -0.18, 1.45);
    }
  }

  zoom(delta: number): void {
    const maxDist = this.mode === 'ground' ? 1200 : 500;
    this.distance = MathUtils.clamp(this.distance * Math.exp(delta * 0.0012), 14, maxDist);
  }

  resetOffsets(): void {
    this.yawOffset = 0;
    this.pitchOffset = 0.2;
    this.orbitYaw = 0;
    this.orbitPitch = 0.25;
    this.distance = 46;
  }

  /** Plant a fly-by camera station ahead and slightly off the flight path. */
  private plantFlyby(pos: Vector3, forward: Vector3, vel?: Vector3): void {
    const dir = this.tmp2;
    if (vel && vel.lengthSq() > 16) dir.copy(vel).normalize();
    else dir.copy(forward).normalize();
    const speed = vel ? vel.length() : 160;
    const lead = MathUtils.clamp(speed * 2.1, 160, 440);
    // Horizontal right vector perpendicular to velocity
    const right = this.tmp3.crossVectors(dir, UP);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    else right.normalize();
    this.flybySide = -this.flybySide;
    const sideOffset = this.flybySide * MathUtils.clamp(28 + speed * 0.12, 32, 68);
    const upOffset = MathUtils.clamp(8 + speed * 0.04, 10, 26);
    this.flybyAnchor
      .copy(pos)
      .addScaledVector(dir, lead)
      .addScaledVector(right, sideOffset);
    this.flybyAnchor.y += upOffset;
    const minFloor = this.groundHeight(this.flybyAnchor.x, -this.flybyAnchor.z) + 10;
    if (this.flybyAnchor.y < minFloor) this.flybyAnchor.y = minFloor;
    this.flybyPlanted = true;
  }

  /** Put the camera where it should be for this frame. `pos` and `quat` are the aircraft's, in Three.js axes. */
  update(dt: number, pos: Vector3, quat: Quaternion, ctx: CameraFrameContext = {}): void {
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
    } else if (this.mode === 'rear') {
      // Nose-on rear chase camera ahead of the jet looking back at the nose, intakes, and wingman.
      const f = this.smoothForward;
      const heading = Math.atan2(f.x, -f.z) + this.yawOffset;
      const elev = MathUtils.clamp(this.pitchOffset + f.y * 0.25, -0.2, 1.3);
      const d = MathUtils.clamp(this.distance, 18, 220);
      cam.position.set(
        pos.x + Math.sin(heading) * Math.cos(elev) * d,
        pos.y + Math.sin(elev) * d,
        pos.z - Math.cos(heading) * Math.cos(elev) * d,
      );
      this.look.copy(pos).addScaledVector(f, -4);
      cam.fov = 54;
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
    } else if (this.mode === 'flyby') {
      const vel = ctx.vel;
      if (!this.flybyPlanted) this.plantFlyby(pos, forward, vel);
      const dist = this.flybyAnchor.distanceTo(pos);
      // Re-plant ahead once the jet has roared well past the camera station
      const dir = this.tmp2;
      if (vel && vel.lengthSq() > 16) dir.copy(vel).normalize();
      else dir.copy(forward).normalize();
      const rel = this.tmp3.subVectors(pos, this.flybyAnchor);
      const passedDist = rel.dot(dir);
      if (passedDist > 340 || dist > 1100) {
        this.plantFlyby(pos, forward, vel);
      }
      cam.position.copy(this.flybyAnchor);
      this.look.copy(pos);
      const newDist = cam.position.distanceTo(pos);
      cam.fov = MathUtils.clamp(MathUtils.radToDeg(2 * Math.atan(32 / Math.max(newDist, 1))), 16, 56);
    } else if (this.mode === 'aircraft' || this.mode === 'ground') {
      const sub = ctx.subject;
      const focus = sub ? sub.pos : pos;
      const minScale = this.mode === 'ground' ? Math.max(36, (sub?.radiusM ?? 22) * 1.9) : Math.max(24, (sub?.radiusM ?? 14) * 2.2);
      const d = Math.max(minScale, this.distance * (this.mode === 'ground' ? 2.2 : 1));
      const pitch = MathUtils.clamp(this.orbitPitch, 0.06, 1.42);
      cam.position.set(
        focus.x + Math.sin(this.orbitYaw) * Math.cos(pitch) * d,
        focus.y + Math.sin(pitch) * d + (this.mode === 'ground' ? (sub?.radiusM ?? 20) * 0.25 : 0),
        focus.z + Math.cos(this.orbitYaw) * Math.cos(pitch) * d,
      );
      this.look.copy(focus);
      if (this.mode === 'ground') this.look.y += Math.min(18, (sub?.radiusM ?? 12) * 0.14);
      cam.fov = 52;
    } else if (this.mode === 'action') {
      const tgt = ctx.actionTarget;
      if (tgt && ctx.enlargedTarget) {
        // F8: Enlarged telephoto inspection of the designated target from player's line of sight
        const toPlayer = this.tmp2.subVectors(pos, tgt.pos);
        if (toPlayer.lengthSq() < 1) toPlayer.set(0, 0.3, 1);
        toPlayer.normalize();
        const r = Math.max(24, (tgt.radiusM ?? 20) * 2.4);
        cam.position.copy(tgt.pos).addScaledVector(toPlayer, r);
        cam.position.y += r * 0.22;
        this.look.copy(tgt.pos);
        cam.fov = 34;
      } else if (tgt) {
        // Shift+F8: Over-the-shoulder line-of-sight action shot framing BOTH own jet and target
        const toTgt = this.tmp2.subVectors(tgt.pos, pos);
        const dist = toTgt.length();
        if (dist > 1) toTgt.multiplyScalar(1 / dist);
        else toTgt.copy(forward);
        const right = this.tmp3.crossVectors(toTgt, UP);
        if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
        else right.normalize();
        const back = MathUtils.clamp(this.distance * 0.78, 22, 90);
        cam.position
          .copy(pos)
          .addScaledVector(toTgt, -back)
          .addScaledVector(right, back * 0.16);
        cam.position.y += back * 0.18;
        this.look.copy(pos).addScaledVector(toTgt, Math.min(dist * 0.45, 220));
        cam.fov = 44;
      } else {
        // No target designated: fall back cleanly to chase framing
        const f = this.smoothForward;
        const heading = Math.atan2(f.x, -f.z) + this.yawOffset;
        const d = this.distance;
        cam.position.set(pos.x - Math.sin(heading) * d, pos.y + d * 0.22, pos.z + Math.cos(heading) * d);
        this.look.copy(pos);
        cam.fov = 54;
      }
    } else {
      // Tower view: dynamically tracks from the nearest Icelandic airfield tower
      cam.position.copy(ctx.towerPos ?? this.towerPosition);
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
