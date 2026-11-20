import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, type Camera, Vector3,
} from 'three';
import type { Battlespace, SeekerMode, SensorUnit, Vec3 } from '../sim';
import { toThree } from './frames';

// The sensor check's drawing (W0, Alt+S): a line from each sensor to what it watches, coloured by the seeker's state, drawn on top of the
// scenery so it shows through hills; where the ground blocks it, the line is bright up to the block and faint beyond. Plus a marker for the
// target drone (it has no 3D model yet) and a mast at the test radar.

export const MODE_COLOURS: Record<SeekerMode, string> = {
  search: '#d9e2ec',
  tracking: '#3cff6a',
  memory: '#ffb020',
  lost: '#ff4b4b',
  decoyed: '#c77dff',
};

class SensorLine {
  readonly near: Line;
  readonly far: Line;
  private nearPos = new Float32Array(6);
  private farPos = new Float32Array(6);

  constructor(group: Group) {
    const mk = (arr: Float32Array, opacity: number) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(arr, 3));
      const line = new Line(g, new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity, depthTest: false, depthWrite: false }));
      line.frustumCulled = false;
      line.renderOrder = 999;
      group.add(line);
      return line;
    };
    this.near = mk(this.nearPos, 0.95);
    this.far = mk(this.farPos, 0.28);
  }

  set(from: Vector3, to: Vector3, blockedFrac: number | null, colour: string): void {
    const cut = blockedFrac === null ? 1 : Math.max(0, Math.min(1, blockedFrac));
    const mid = new Vector3().lerpVectors(from, to, cut);
    this.nearPos.set([from.x, from.y, from.z, mid.x, mid.y, mid.z]);
    this.farPos.set([mid.x, mid.y, mid.z, to.x, to.y, to.z]);
    for (const l of [this.near, this.far]) {
      (l.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
      (l.material as LineBasicMaterial).color = new Color(colour);
    }
    this.far.visible = cut < 1;
  }
}

export class SensorOverlay {
  readonly group = new Group();
  private lines = new Map<string, SensorLine>();
  private drone: Group;
  private mast: Mesh;

  constructor() {
    this.group.name = 'sensor check';
    // The drone marker: an orange dart pointing along its path, 7 m long, scaled up with distance so it stays a visible size on screen.
    this.drone = new Group();
    // Drawn on top of everything, fog included, so it can be found even inside cloud (the seeker may not see it there; you can).
    const orange = new MeshBasicMaterial({ color: '#ff8a1f', fog: false, depthTest: false, depthWrite: false, transparent: true, opacity: 0.95 });
    const body = new Mesh(new CylinderGeometry(0.35, 0.35, 5, 8).rotateX(Math.PI / 2), orange);
    const nose = new Mesh(new ConeGeometry(0.35, 2, 8).rotateX(-Math.PI / 2).translate(0, 0, -3.5), orange);
    const wing = new Mesh(new CylinderGeometry(0.06, 0.06, 6.3, 4).rotateZ(Math.PI / 2).translate(0, 0, 0.5), orange);
    this.drone.add(body, nose, wing);
    this.drone.traverse((o) => { o.renderOrder = 1000; });
    this.group.add(this.drone);
    // The test radar's mast: 10 m, red and white.
    this.mast = new Mesh(new CylinderGeometry(0.6, 0.9, 10, 8).translate(0, 5, 0), new MeshBasicMaterial({ color: '#e8503a' }));
    this.group.add(this.mast);
  }

  private line(id: string): SensorLine {
    let l = this.lines.get(id);
    if (!l) {
      l = new SensorLine(this.group);
      this.lines.set(id, l);
    }
    return l;
  }

  /** Redraw from the battlespace (call once per frame). */
  update(b: Battlespace, camera: Camera): void {
    for (const u of b.sensors) this.drawSensor(b, u);
    const d = b.entity('drone');
    this.drone.visible = Boolean(d);
    if (d) {
      toThree(d.pos, this.drone.position);
      const v = toThree(d.vel, new Vector3());
      if (v.lengthSq() > 1) this.drone.lookAt(this.drone.position.clone().sub(v)); // the dart's nose is towards -z
      const dist = camera.position.distanceTo(this.drone.position);
      this.drone.scale.setScalar(Math.max(1, dist / 220));
    }
    const radar = b.sensors.find((s) => s.hostId === null && s.fixedPos);
    this.mast.visible = Boolean(radar);
    if (radar?.fixedPos) {
      toThree({ ...radar.fixedPos, z: radar.fixedPos.z - (radar.spec.radar?.heightM ?? 10) }, this.mast.position);
      const dist = camera.position.distanceTo(this.mast.position);
      this.mast.scale.setScalar(Math.max(1, dist / 900));
    }
  }

  private drawSensor(b: Battlespace, u: SensorUnit): void {
    const host = u.hostId ? b.entity(u.hostId) : null;
    const target = b.entity(u.targetId);
    if (!target || (u.hostId && !host)) return;
    const fromSim: Vec3 = host ? host.pos : u.fixedPos!;
    const from = toThree(fromSim);
    // Pulled onto a flare or chaff: the line goes to that instead (the sun is too far to draw a line to).
    const decoy = u.state.mode === 'decoyed' && u.state.trackedId ? b.decoy(u.state.trackedId) : undefined;
    const to = toThree(decoy ? decoy.pos : target.pos);
    const los = u.last?.los;
    let frac: number | null = null;
    if (los && !los.clear) {
      const d = Math.hypot(target.pos.x - fromSim.x, target.pos.y - fromSim.y);
      frac = d > 0 ? los.blockedAtM / d : 0;
    }
    // Searching while the ground, the horizon or cloud blocks the target is drawn red like a lost track: the sensor cannot see it.
    const mode = u.state.mode === 'search' && u.last?.obs.blocked ? 'lost' : u.state.mode;
    this.line(u.id).set(from, to, frac, MODE_COLOURS[mode]);
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      const mat = m.material as { dispose?: () => void } | undefined;
      mat?.dispose?.();
    });
    this.group.removeFromParent();
  }
}
