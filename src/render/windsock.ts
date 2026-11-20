import { CylinderGeometry, DoubleSide, Group, Mesh, MeshLambertMaterial, type Object3D } from 'three';

// A windsock beside the runway: a pole and a striped sleeve that swings round to point downwind and lifts out straight as the wind strengthens
// (it hangs limp in a light wind, and stands out flat from about 15 knots, as a real one does).

const BANDS = 5;
const SLEEVE_M = 3.6;
const LIMP_MS = 1.0;
const FLAT_MS = 7.7;

export class Windsock {
  readonly group = new Group();
  private pivot = new Group();
  private sleeve = new Group();
  private yaw = 0;
  private droop = 1.3;
  private started = false;

  /** `x`, `z`, `ground`: the pole's foot in three.js axes (metres). */
  constructor(x: number, ground: number, z: number) {
    this.group.position.set(x, ground, z);
    const pole = new Mesh(new CylinderGeometry(0.07, 0.1, 7, 8), new MeshLambertMaterial({ color: '#d9d9d6' }));
    pole.position.y = 3.5;
    this.group.add(pole);
    const ring = new Mesh(new CylinderGeometry(0.46, 0.46, 0.12, 12, 1, true), new MeshLambertMaterial({ color: '#6b6f73', side: DoubleSide }));
    ring.rotation.z = Math.PI / 2;
    this.pivot.position.y = 6.8;
    this.pivot.add(ring);
    // The sleeve lies along local +x (the downwind direction), made of alternating red and white bands that narrow towards the tail.
    for (let i = 0; i < BANDS; i++) {
      const len = SLEEVE_M / BANDS;
      const r0 = 0.46 - (0.2 * i) / BANDS;
      const r1 = 0.46 - (0.2 * (i + 1)) / BANDS;
      const band = new Mesh(new CylinderGeometry(r1, r0, len, 10, 1, true), new MeshLambertMaterial({ color: i % 2 === 0 ? '#e4572e' : '#f3f0e8', side: DoubleSide }));
      band.rotation.z = Math.PI / 2;
      band.position.x = len * (i + 0.5);
      this.sleeve.add(band);
    }
    this.pivot.add(this.sleeve);
    this.group.add(this.pivot);
  }

  get object(): Object3D {
    return this.group;
  }

  /** `east`, `north`: the wind's motion (m/s, the way the air is going). `dt`: seconds since the last call. `t`: a clock, for the flutter. */
  update(east: number, north: number, dt: number, t: number): void {
    const speed = Math.hypot(east, north);
    // Point downwind: in three.js axes the air moves (east, 0, -north), and local +x must lie along it.
    const target = speed > 0.05 ? Math.atan2(north, east) : this.yaw;
    let d = target - this.yaw;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    this.yaw = this.started ? this.yaw + d * (1 - Math.exp(-dt / 0.7)) : target;
    // How far it hangs: straight down (1.45 rad) when limp, straight out (0) when the wind is up, a little bounce in gusts.
    const lift = Math.min(1, Math.max(0, (speed - LIMP_MS) / (FLAT_MS - LIMP_MS)));
    const droopTarget = (1 - lift) * 1.45;
    this.droop = this.started ? this.droop + (droopTarget - this.droop) * (1 - Math.exp(-dt / 0.5)) : droopTarget;
    this.started = true;
    const flutter = Math.min(speed / 12, 1);
    this.pivot.rotation.y = this.yaw + 0.07 * flutter * Math.sin(t * 2.3) * Math.sin(t * 0.7 + 1);
    this.sleeve.rotation.z = -(this.droop + 0.05 * flutter * Math.sin(t * 3.1));
  }
}
