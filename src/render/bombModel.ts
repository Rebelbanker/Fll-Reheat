import { BoxGeometry, CylinderGeometry, Group, LatheGeometry, Mesh, MeshLambertMaterial, MeshPhongMaterial, Vector2 } from 'three';

// A 1000 lb bomb (the "MC 1000": a general-purpose bomb of about 2.2 m and 0.43 m across, build W1) as drawn on the aircraft and in flight.
// The model's axes: nose along -z, x right, y up, origin at the middle of its length. A retarded bomb has a folded tail brake; once it opens
// (a fraction of a second after release) the four vanes stand out.

const body = new MeshPhongMaterial({ color: '#59603f', shininess: 25 });
const band = new MeshLambertMaterial({ color: '#d4bf3a' });
const steel = new MeshPhongMaterial({ color: '#43464a', shininess: 40 });
const vane = new MeshPhongMaterial({ color: '#2f3237', shininess: 20, flatShading: true });

export interface BombMesh {
  group: Group;
  /** 0 folded .. 1 fully open (retarded bombs only; others ignore it). */
  setTail(open: number): void;
}

export function makeBomb(lengthM: number, diameterM: number, retarded: boolean): BombMesh {
  const L = lengthM;
  const R = diameterM / 2;
  // Radius against distance from the tail (m): a rounded nose, a long cylinder, a tapered tail.
  const prof: Array<[number, number]> = [
    [0, R * 0.34], [L * 0.1, R * 0.62], [L * 0.28, R * 0.96], [L * 0.38, R], [L * 0.7, R], [L * 0.82, R * 0.86], [L * 0.92, R * 0.55], [L * 0.97, R * 0.34], [L, R * 0.18], [L, 0],
  ];
  const pts = prof.map(([y, r]) => new Vector2(r, y - L / 2));
  const inner = new Group();
  inner.add(new Mesh(new LatheGeometry(pts, 16), body));
  const stripe = new Mesh(new CylinderGeometry(R * 1.005, R * 1.005, L * 0.06, 16, 1, true), band);
  stripe.position.y = L * 0.2;
  inner.add(stripe);
  // Fixed fins: four small rectangles at the tail (a plain bomb's are bigger).
  const finLen = retarded ? 0.34 : 0.5;
  const finSpan = retarded ? R * 0.9 : R * 1.5;
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    const f = new Mesh(new BoxGeometry(0.012, finLen, finSpan), steel);
    f.position.set(Math.sin(a) * (R * 0.3 + finSpan / 2), -L / 2 + finLen / 2 + 0.04, Math.cos(a) * (R * 0.3 + finSpan / 2));
    f.rotation.y = a;
    inner.add(f);
  }
  // Retarding tail: four vanes hinged at the tail ring. Folded they lie along the bomb; open they stand out like an umbrella.
  const hinges: Group[] = [];
  if (retarded) {
    for (let k = 0; k < 4; k++) {
      const pivot = new Group();
      pivot.rotation.y = (k * Math.PI) / 2;
      const hinge = new Group();
      hinge.position.set(R * 0.92, -L / 2 + 0.03, 0);
      const v = new Mesh(new BoxGeometry(0.012, 0.55, 0.3).translate(0, 0.275, 0), vane);
      hinge.add(v);
      pivot.add(hinge);
      inner.add(pivot);
      hinges.push(hinge);
    }
  }
  const group = new Group();
  inner.rotation.x = -Math.PI / 2; // lathe y -> model -z (the nose forward)
  group.add(inner);
  return {
    group,
    setTail(open: number) {
      const o = Math.min(Math.max(open, 0), 1);
      // Hinged at the tail: folded lies along the body, open swings out to about 65 degrees.
      for (const h of hinges) h.rotation.z = -o * 1.15;
    },
  };
}
