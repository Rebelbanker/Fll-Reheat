import {
  BoxGeometry, type BufferGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, LatheGeometry, Mesh, MeshStandardMaterial,
  type Object3D, Shape, Vector2, Vector3,
} from 'three';
import type { StoreSpec } from '../sim';
import { joinParts } from './joinParts';
import { makeBomb } from './bombModel';
import { aircraftSkinMaps } from './pbrTextures';
import { cloneWeaponModel, weaponFileModel, weaponMarkers } from './weaponModels';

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

const SKIN = aircraftSkinMaps();
const body = new MeshStandardMaterial({ color: '#d4d8db', roughness: 0.34, metalness: 0.22, envMapIntensity: 1.1, bumpMap: SKIN.bumpMap, bumpScale: 0.004 });
const sovietBody = new MeshStandardMaterial({ color: '#dde1e3', roughness: 0.36, metalness: 0.18, envMapIntensity: 1.05, bumpMap: SKIN.bumpMap, bumpScale: 0.005 });
const finMat = new MeshStandardMaterial({ color: '#aeb5ba', roughness: 0.32, metalness: 0.58, envMapIntensity: 1.2, side: DoubleSide });
const dome = new MeshStandardMaterial({ color: '#14222e', roughness: 0.06, metalness: 0.35, envMapIntensity: 1.75 });
const band = new MeshStandardMaterial({ color: '#dfb118', roughness: 0.42, metalness: 0.12 });
const brownBand = new MeshStandardMaterial({ color: '#7a4420', roughness: 0.48, metalness: 0.10 });
const dark = new MeshStandardMaterial({ color: '#222529', roughness: 0.48, metalness: 0.55 });
const wheel = new MeshStandardMaterial({ color: '#6b7177', roughness: 0.26, metalness: 0.82, side: DoubleSide });
const railMat = new MeshStandardMaterial({ color: '#7b8186', roughness: 0.44, metalness: 0.48 });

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
function ring(d0: number, d1: number, material: MeshStandardMaterial, grow = 0.0008): Mesh {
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
  g.add(ring(1.36, 1.46, band));      // yellow high-explosive warhead band
  g.add(ring(1.92, 2.00, brownBand)); // brown low-explosive rocket motor band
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

/**
 * Realistic procedural PBR medium/heavy SARH or SAM missile (nose along -z, origin at mid-length),
 * used for SAMs (SA-6, SA-10, SA-11, I-HAWK, Sea Dart) and Soviet/NATO BVR missiles lacking a custom GLB.
 */
export function makeHeavyMissileMesh(lengthM = 4.6, diameterM = 0.34, hostile = true): Group {
  const g = new Group();
  const r = diameterM * 0.5;
  const half = lengthM * 0.5;
  const noseL = Math.min(lengthM * 0.24, diameterM * 3.1);

  // Tapered ogive radar nosecone
  const nosePts: Vector2[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const rad = r * Math.pow(t, 0.68);
    nosePts.push(new Vector2(Math.max(0.004, rad), -half + t * noseL));
  }
  const noseGeo = new LatheGeometry(nosePts, 20);
  noseGeo.rotateX(Math.PI / 2); // Lathe Y -> Z (nose at -half)
  g.add(new Mesh(noseGeo, hostile ? sovietBody : body));

  // Main cylindrical booster body + tapered boat-tail nozzle
  const tubePts: Vector2[] = [
    new Vector2(r, -half + noseL),
    new Vector2(r, half - diameterM * 0.55),
    new Vector2(r * 0.72, half),
  ];
  const tubeGeo = new LatheGeometry(tubePts, 22);
  tubeGeo.rotateX(Math.PI / 2);
  g.add(new Mesh(tubeGeo, hostile ? sovietBody : body));

  // Dark exhaust throat + ordnance identification bands
  const nozzle = new Mesh(new CylinderGeometry(r * 0.62, r * 0.68, diameterM * 0.28, 14).rotateX(Math.PI / 2), dark);
  nozzle.position.z = half - diameterM * 0.1;
  g.add(nozzle);

  const warheadBand = new Mesh(new CylinderGeometry(r * 1.015, r * 1.015, diameterM * 0.35, 20, 1, true).rotateX(Math.PI / 2), band);
  warheadBand.position.z = -half + noseL + lengthM * 0.16;
  g.add(warheadBand);

  const motorBand = new Mesh(new CylinderGeometry(r * 1.015, r * 1.015, diameterM * 0.26, 20, 1, true).rotateX(Math.PI / 2), brownBand);
  motorBand.position.z = half - lengthM * 0.30;
  g.add(motorBand);

  // Cruciform swept mid-body wings & aft steering fins
  const addCruciformFins = (zStart: number, zEnd: number, span: number, sweepFrac: number, thick: number) => {
    const shape = new Shape();
    const len = zEnd - zStart;
    shape.moveTo(zStart, r * 0.85);
    shape.lineTo(zStart + len * sweepFrac, span);
    shape.lineTo(zEnd, span);
    shape.lineTo(zEnd, r * 0.85);
    shape.closePath();
    const geo = new ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
    geo.translate(0, 0, -thick * 0.5);
    // Shape X is along Z, Shape Y is radial up -> rotateY(-PI/2) maps +X to +Z, +Y stays +Y
    geo.rotateY(-Math.PI / 2);
    for (let k = 0; k < 4; k++) {
      const finMesh = new Mesh(geo, finMat);
      finMesh.rotation.z = (k * Math.PI) / 2 + Math.PI / 4;
      g.add(finMesh);
    }
  };
  addCruciformFins(-lengthM * 0.12, lengthM * 0.16, r + diameterM * 1.55, 0.65, Math.max(0.014, diameterM * 0.05));
  addCruciformFins(half - lengthM * 0.17, half - lengthM * 0.02, r + diameterM * 1.15, 0.45, Math.max(0.012, diameterM * 0.045));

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

/** What the aircraft's own model says about a station: where its pylon ends, from the store's own place (model axes), and that it draws the pylon. */
export interface StationMount {
  end: Vector3 | null;
  ownPylon: boolean;
}

/**
 * One store as drawn on the airframe, in the aircraft model's axes (x right, y up, nose along -z) with its origin at the middle
 * of the missile's length. `inboard` is which way the wing is: +1 if the wing is to the right of the missile.
 */
export function makeStore(spec: StoreSpec, mount: StationMount = { end: null, ownPylon: false }): Group {
  if (spec.type === 'bomb') return makeBombStore(spec, mount);
  const outer = new Group();
  // The wing is inboard: for a missile on the right wing that is towards the centreline, which is -x in model axes (-z local).
  const side = spec.mountM[1] > 0 ? 1 : -1;
  const modelled = spec.weaponId ? cloneWeaponModel(spec.weaponId, spec.shape, spec.lengthM) : null;
  const hang = spec.weaponId ? weaponMarkers('weapons', spec.weaponId, 'at_hang')[0]?.at : undefined;
  const rail = hang && spec.rail ? weaponFileModel('launchers', spec.rail) : null;
  const inner = new Group();
  if (!modelled) {
    const missile = makeAim9L();
    missile.name = 'missile'; // hidden when it is fired; the rail stays
    inner.add(missile);
  }
  if (!rail) inner.add(makeWingtipRail(side > 0 ? -1 : 1));
  joinParts(inner);
  inner.rotation.y = Math.PI / 2; // local +x (nose) -> model -z (forward), local +z -> model +x (right)
  outer.add(inner);
  if (modelled) {
    modelled.name = 'missile';
    outer.add(modelled);
  }
  if (rail) {
    // The missile's hanging point, turned towards the wing, sits on the rail's slot; the left rail is the right one upside down.
    const slot = weaponMarkers('launchers', spec.rail!, 'at_slot')[0]?.at;
    rail.position.set(-side * ((slot?.x ?? 0) + hang!.y), 0, hang!.z - (slot?.z ?? 0));
    if (side < 0) rail.rotation.z = Math.PI;
    outer.add(rail);
  }
  outer.name = spec.name;
  return outer;
}

/** The rack's own model with this store at its slot; null if the rack has none. Places are from the store's own place, in model axes. */
function rackPlaces(spec: StoreSpec, end: Vector3 | null, hangM: number): { at: Vector3; store: Vector3 } | null {
  const slot = spec.slot;
  if (!slot) return null;
  const marks = weaponMarkers('launchers', slot.rackId, 'at_slot');
  if (marks.length === 0) return null;
  const [fwd, right, down] = slot.atM;
  const at = end ? end.clone() : new Vector3(-right, down + 0.2, fwd);
  at.z -= slot.midM;
  // The slot of the model nearest to where the rack's file puts the store.
  const want = { x: right, z: slot.midM - fwd };
  const near = marks.reduce((a, b) => (Math.hypot(b.at.x - want.x, b.at.z - want.z) < Math.hypot(a.at.x - want.x, a.at.z - want.z) ? b : a)).at;
  const out = Math.abs(near.x) < 0.05 ? new Vector3(0, -1, 0) : new Vector3(Math.sign(near.x), -1, 0).normalize(); // shoulder stores hang outward
  return { at, store: at.clone().add(near).addScaledVector(out, hangM) };
}

/** A bomb, missile or pod on the airframe: its own model if it has one, else a drawing. */
function makeBombStore(spec: StoreSpec, mount: StationMount): Group {
  const outer = new Group();
  const L = spec.lengthM ?? 2.2;
  const D = spec.diameterM ?? 0.43;
  const model = spec.weaponId ? cloneWeaponModel(spec.weaponId, spec.shape, L) : null;
  const storeObj = model ?? makeBomb(L, D, !!spec.retarded).group;
  storeObj.name = 'missile'; // hidden when it is dropped, like a missile (the pylon stays)
  outer.add(storeObj);
  if (!spec.inBay) {
    const hangM = (spec.weaponId ? weaponMarkers('weapons', spec.weaponId, 'at_hang')[0]?.at.y : undefined) ?? D / 2;
    const onRack = rackPlaces(spec, mount.end, hangM);
    const box = (w: number, h: number, l: number, x: number, y: number, z: number): void => {
      const m = new Mesh(new BoxGeometry(w, h, l), dark);
      m.position.set(x, y, z);
      outer.add(m);
    };
    if (onRack) {
      storeObj.position.copy(onRack.store);
      if (spec.rack) {
        const rack = weaponFileModel('launchers', spec.slot!.rackId)!;
        rack.position.copy(onRack.at);
        outer.add(rack);
        if (!mount.ownPylon) box(0.11, 0.4, L * 0.72, onRack.at.x, onRack.at.y + 0.18, onRack.at.z + spec.slot!.midM);
      }
    } else if (spec.rack) {
      // The pylon is over the middle of the station and the beam runs along the rows, both measured from the first store.
      const { sideM: cx, forwardM: czPylon, rowGapM, beamLengthM: beamLen } = spec.rack;
      if (!mount.ownPylon) box(0.11, D * 1.15, L * 0.72, cx, D * 1.05, czPylon);
      box(0.24, 0.22, beamLen, cx, 0.16, rowGapM / 2);
      for (const z of rowGapM > 0 ? [0, rowGapM] : [0]) box(0.78, 0.08, 0.24, cx, 0.08, z);
    } else if (!spec.suppressPylon) {
      if (mount.end) storeObj.position.y = mount.end.y - hangM;
      if (!mount.ownPylon) box(0.1, D * 0.9, L * 0.55, 0, D * 0.95, 0);
    }
  }
  joinParts(outer);
  outer.name = spec.name;
  return outer;
}
