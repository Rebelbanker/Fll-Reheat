import { BufferAttribute, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial } from 'three';

// The brake parachute: a ringslot canopy of cloth gores with open gaps between its rings, on lines to the tail. Drawn behind the aircraft (+z).

const GORES = 20;
const RADIUS_M = 2.9;
const LINES_M = 13;
/** The rings of cloth, as angles from the crown (degrees); the gaps between them let air through. */
const RINGS: ReadonlyArray<readonly [number, number]> = [[8, 24], [27, 42], [45, 59], [62, 74], [77, 90]];

function canopyGeometry(): BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const cloth = new Color('#d9d4c4');
  const stripe = new Color('#c4602c');
  const at = (theta: number, k: number): [number, number, number] => {
    // Between two lines the cloth bulges out a little.
    const phi = (k / (GORES * 2)) * Math.PI * 2;
    const r = RADIUS_M * Math.sin(theta) * (k % 2 === 0 ? 0.965 : 1.02);
    return [Math.cos(phi) * r, Math.sin(phi) * r, LINES_M + RADIUS_M * 0.72 * Math.cos(theta)];
  };
  for (const [t0, t1] of RINGS) {
    const a = (t0 * Math.PI) / 180;
    const b = (t1 * Math.PI) / 180;
    for (let k = 0; k < GORES * 2; k++) {
      pos.push(...at(a, k), ...at(b, k), ...at(b, k + 1), ...at(a, k), ...at(b, k + 1), ...at(a, k + 1));
      const c = Math.floor(k / 2) % 5 === 0 ? stripe : cloth;
      for (let i = 0; i < 6; i++) col.push(c.r, c.g, c.b);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

export class BrakeChute {
  readonly group = new Group();
  private readonly cloth: Mesh;
  private readonly lines: LineSegments;
  private open = 0;

  constructor() {
    this.group.name = 'brake-chute';
    this.cloth = new Mesh(canopyGeometry(), new MeshStandardMaterial({ vertexColors: true, side: DoubleSide, roughness: 0.95, metalness: 0 }));
    this.cloth.castShadow = true;
    const pts: number[] = [];
    for (let k = 0; k < GORES; k++) {
      const phi = (k / GORES) * Math.PI * 2;
      pts.push(0, 0, 3, Math.cos(phi) * RADIUS_M * 0.965, Math.sin(phi) * RADIUS_M * 0.965, LINES_M);
    }
    pts.push(0, 0, 0, 0, 0, 3);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
    this.lines = new LineSegments(g, new LineBasicMaterial({ color: '#8d897c' }));
    this.group.add(this.cloth, this.lines);
    this.set(0);
  }

  /** 0 packed, 1 full: it streams out thin first and then fills. */
  set(open: number): void {
    this.open = open;
    this.group.visible = open > 0.01;
    const width = 0.08 + 0.92 * open * open;
    this.group.scale.set(width, width, Math.min(1, 0.25 + open * 1.5));
  }

  /** It never hangs quite still. `t` in seconds. */
  sway(t: number): void {
    if (this.open <= 0) return;
    this.group.rotation.set(0.03 * Math.sin(t * 2.3) + 0.02 * Math.sin(t * 5.1), 0.035 * Math.sin(t * 1.9 + 1), t * 0.12);
  }
}
