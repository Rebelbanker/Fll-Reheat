import {
  BoxGeometry, type BufferGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, LatheGeometry, Mesh, MeshPhongMaterial,
  type Object3D, Shape, Vector2,
} from 'three';
import type { StoreSpec } from '../sim';
import { makeBomb } from './bombModel';
import { cloneWeaponModel } from './weaponModels';

// An AIM-9L Sidewinder and the wingtip rail it hangs on, drawn from simple shapes. The model is original (nothing traced or
// copied); the dimensions are the published ones, and the paint and small details are artistic.
//
// Dimensions that are published (US Air Force AIM-9 fact sheet): length 2.87 m, body diameter 127 mm, fin span 0.63 m, launch
// weight about 85 kg. Where each part sits along the body, the canard and fin outlines, the rail size and the paint are my own
// estimates from general knowledge of the missile's layout (seeker, control section with double-delta canards, target
// detector, warhead, rocket motor, four fixed rear wings with a small spinning "rolleron" wheel on each).
//
// Local frame while building: x forward (nose at +x), y up, z right, origin at the middle of the missile's length. `d` below is
// the distance back from the nose tip, so a point at d sits at x = LENGTH / 2 - d.

export const AIM9L = {
  lengthM: 2.87,
  diameterM: 0.127,
  /** Tip-to-tip span of the four fixed rear wings. */
  finSpanM: 0.63,
  /** Tip-to-tip span of the four forward control canards. */
  canardSpanM: 0.28,
  massKg: 85,
} as const;

const L = AIM9L.lengthM;
const R = AIM9L.diameterM / 2;
const X = (d: number): number => L / 2 - d;

const body = new MeshPhongMaterial({ color: '#c9cdcf', shininess: 40 });
const finMat = new MeshPhongMaterial({ color: '#b8bdc0', shininess: 35, side: DoubleSide });
const dome = new MeshPhongMaterial({ color: '#1b2630', shininess: 130, specular: '#8fa6bb' });
const band = new MeshPhongMaterial({ color: '#d4aa10', shininess: 20 });
const dark = new MeshPhongMaterial({ color: '#25272a', shininess: 20 });
const wheel = new MeshPhongMaterial({ color: '#5f6468', shininess: 60, side: DoubleSide });
const railMat = new MeshPhongMaterial({ color: '#7d8286', shininess: 45 });

/** A flat fin from (d, radius) points; thickness t, pointing up (+y) from the axis. */
function fin(points: Array<[number, number]>, t: number): Mesh {
  const s = new Shape();
  points.forEach(([d, r], i) => (i === 0 ? s.moveTo(X(d), r) : s.lineTo(X(d), r)));
  s.closePath();
  const g = new ExtrudeGeometry(s, { depth: t, bevelEnabled: false });
  g.translate(0, 0, -t / 2);
  return new Mesh(g, finMat);
}

/** Four copies of a fin, at 12, 3, 6 and 9 o'clock. */
function cross(make: () => Object3D): Group {
  const g = new Group();
  for (let k = 0; k < 4; k++) {
    const m = make();
    m.rotation.x = (k * Math.PI) / 2;
    g.add(m);
  }
  return g;
}

/** A ring of paint or a joint line round the body between two distances from the nose. */
function ring(d0: number, d1: number, material: MeshPhongMaterial, grow = 0.0008): Mesh {
  const m = new Mesh(new CylinderGeometry(R + grow, R + grow, d1 - d0, 24, 1, true), material);
  m.rotation.z = Math.PI / 2; // cylinder axis y -> x
  m.position.x = X((d0 + d1) / 2);
  return m;
}

/** The missile on its own. */
export function makeAim9L(): Group {
  const g = new Group();

  // Skin: pointed glass seeker dome and nose, then the plain cylinder to a slightly narrower rocket nozzle at the tail.
  const domeLen = 0.3;
  const noseProfile: Vector2[] = [];
  for (let i = 0; i <= 12; i++) {
    // Tangent ogive, x measured back from the tip: the radius grows from a point to R at the base of the dome.
    const rho = (R * R + domeLen * domeLen) / (2 * R);
    const x = (i / 12) * domeLen;
    const r = Math.sqrt(Math.max(rho * rho - (domeLen - x) * (domeLen - x), 0)) - (rho - R);
    noseProfile.push(new Vector2(Math.max(r, 0), X(x)));
  }
  noseProfile.reverse(); // from the base of the dome (small x) to the tip (large x), as LatheGeometry wants
  const domeGeo = new LatheGeometry(noseProfile, 24);
  domeGeo.rotateZ(-Math.PI / 2); // lathe axis y -> x
  g.add(new Mesh(domeGeo, dome));

  const tube: Vector2[] = [new Vector2(0.05, X(L)), new Vector2(0.056, X(L - 0.04)), new Vector2(R, X(L - 0.1)), new Vector2(R, X(domeLen))];
  const tubeGeo: BufferGeometry = new LatheGeometry(tube, 28);
  tubeGeo.rotateZ(-Math.PI / 2);
  g.add(new Mesh(tubeGeo, body));

  // Dark nozzle inside the tail, joint lines, target-detector windows and the yellow warhead band.
  const nozzle = new Mesh(new CylinderGeometry(0.043, 0.043, 0.02, 16), dark);
  nozzle.rotation.z = Math.PI / 2;
  nozzle.position.x = X(L - 0.012);
  g.add(nozzle);
  for (const d of [0.62, 0.94, 1.1, 1.62, 2.1]) g.add(ring(d, d + 0.006, dark));
  g.add(ring(1.36, 1.46, band));
  for (let k = 0; k < 4; k++) {
    const w = new Mesh(new BoxGeometry(0.075, 0.004, 0.045), dark);
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    w.position.set(X(1.0), Math.cos(a) * (R + 0.0005), Math.sin(a) * (R + 0.0005));
    w.rotation.x = a;
    g.add(w);
  }

  // Four forward control canards: double-delta (a long swept strake, then a less swept outer panel). Total span 0.28 m.
  const half = AIM9L.canardSpanM / 2;
  g.add(cross(() => fin([[0.6, R - 0.004], [0.72, 0.09], [0.8, half], [0.88, half], [0.9, R - 0.004]], 0.006)));

  // Four fixed rear wings, total span 0.63 m, each with a small rolleron wheel on its trailing tip.
  const halfFin = AIM9L.finSpanM / 2;
  g.add(cross(() => {
    const f = new Group();
    f.add(fin([[2.14, R - 0.004], [2.56, halfFin], [2.72, halfFin], [2.8, R - 0.004]], 0.008));
    const w = new Mesh(new CylinderGeometry(0.035, 0.035, 0.012, 20), wheel);
    w.rotation.x = Math.PI / 2; // axle across the fin (along z); the wheel's outer edge is at the fin tip, so the span stays 0.63 m
    w.position.set(X(2.75), halfFin - 0.036, 0);
    f.add(w);
    const slot = new Mesh(new BoxGeometry(0.03, 0.05, 0.016), dark);
    slot.position.set(X(2.725), halfFin - 0.03, 0);
    f.add(slot);
    return f;
  }));

  return g;
}

/** The thin rail plate a wingtip Sidewinder hangs from, on the inboard side (towards -z for the right-hand missile). */
export function makeWingtipRail(inboard: 1 | -1): Group {
  const g = new Group();
  const t = 0.04;
  const s = new Shape();
  const pts: Array<[number, number]> = [[1.0, 0], [1.08, 0.085], [2.07, 0.085], [2.15, 0], [2.07, -0.085], [1.08, -0.085]];
  pts.forEach(([d, y], i) => (i === 0 ? s.moveTo(X(d), y) : s.lineTo(X(d), y)));
  s.closePath();
  const geo = new ExtrudeGeometry(s, { depth: t, bevelEnabled: false });
  geo.translate(0, 0, -t / 2);
  const plate = new Mesh(geo, railMat);
  plate.position.z = inboard * (R + t / 2);
  g.add(plate);
  // Two hanger shoes where the missile's lugs slide on.
  for (const d of [1.3, 1.95]) {
    const shoe = new Mesh(new BoxGeometry(0.12, 0.03, 0.02), dark);
    shoe.position.set(X(d), 0, inboard * (R + 0.003));
    g.add(shoe);
  }
  return g;
}

/**
 * One store as drawn on the airframe, in the aircraft model's axes (x right, y up, nose along -z) with its origin at the middle
 * of the missile's length. `inboard` is which way the wing is: +1 if the wing is to the right of the missile.
 */
export function makeStore(spec: StoreSpec): Group {
  if (spec.type === 'bomb') return makeBombStore(spec);
  const outer = new Group();
  const inner = new Group();
  const missile = makeAim9L();
  missile.name = 'missile'; // hidden when it is fired; the rail stays
  inner.add(missile);
  // The wing is inboard: for a missile on the right wing that is towards the centreline, which is -x in model axes (-z local).
  const onRight = spec.mountM[1] > 0;
  inner.add(makeWingtipRail(onRight ? -1 : 1));
  inner.rotation.y = Math.PI / 2; // local +x (nose) -> model -z (forward), local +z -> model +x (right)
  outer.add(inner);
  outer.name = spec.name;
  return outer;
}

/** A bomb, missile or pod on the airframe: prefers a real ported 3D .glb weapon model when available, falling back to procedural geometry. */
function makeBombStore(spec: StoreSpec): Group {
  const outer = new Group();
  const L = spec.lengthM ?? 2.2;
  const D = spec.diameterM ?? 0.43;
  const glb = spec.weaponId ? cloneWeaponModel(spec.weaponId, L) : null;
  const storeObj = glb ?? makeBomb(L, D, !!spec.retarded).group;
  storeObj.name = 'missile'; // hidden when it is dropped, like a missile (the pylon stays)
  outer.add(storeObj);
  if (!spec.inBay) {
    const pylon = new Mesh(new BoxGeometry(0.1, D * 0.9, L * 0.55), dark);
    pylon.position.set(0, D * 0.95, 0);
    outer.add(pylon);
  }
  outer.name = spec.name;
  return outer;
}
