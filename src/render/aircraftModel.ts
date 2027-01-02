import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, ConeGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D, PointLight, Quaternion, SphereGeometry, Sprite, SpriteMaterial,
  Vector2, Vector3,
} from 'three';
import { MeshPhysicalNodeMaterial, NodeMaterial } from 'three/webgpu';
import { abs, clamp, Discard, dot, float, Fn, mix, normalView, positionLocal, positionView, pow, sin, smoothstep, uniform, uv, vec3, vec4 } from 'three/tsl';
import { aircraftWeatherUniforms } from './hull';
import { joinParts } from './joinParts';
import type { NavLightMode } from './cockpit/mfd';
import type { AircraftSpec, GearDrawing, GearSpec, SimState, StoreSpec, SurfaceDamageMark } from '../sim';
import { atmosphere } from '../sim';
import { makeStore } from './sidewinder';
import type { UnitMarker } from './unitModels';
import { DEFAULT_EXHAUST_RADIUS_M, ReheatPlume } from './reheatPlume';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';
import { aircraftSkinMaps } from './pbrTextures';
import { BrakeChute } from './brakeChute';
import { AircraftDamageDecals } from './damageDecals';


// The moving parts of the BAC TSR-2 (landing gear, afterburner flames) and, as a fallback, a stand-in airframe built from
// simple shapes with correct size and layout. The real-looking body is a 3D model loaded by hull.ts.
//
// Positions are written as "fx" metres aft of the nose tip, "ry" metres right of the centreline, "up" metres above the
// fuselage centreline, then moved so the centre of gravity (12.1 m behind the nose) is the model origin.

const CG_FROM_NOSE = 12.1;
/** Strength of the warm light the reheat flames throw on the airframe, per unit of flame (a full-reheat plume is 1). */
const PLUME_LIGHT_CD = 2;
const P = (fx: number, ry: number, up: number): Vector3 => new Vector3(ry, up, fx - CG_FROM_NOSE);

const SKIN = aircraftSkinMaps();
const wetHull = clamp(aircraftWeatherUniforms.rain, 0.0, 1.0);
const oilCan = sin(positionLocal.z.mul(6.8)).mul(sin(positionLocal.x.mul(8.2))).mul(0.045);
function makeExteriorMat(params: ConstructorParameters<typeof MeshPhysicalNodeMaterial>[0], coat = 0.24, coatRough = 0.30): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({ ...params, clearcoat: coat, clearcoatRoughness: coatRough });
  m.clearcoatNode = mix(float(coat), float(0.86), wetHull);
  m.clearcoatRoughnessNode = mix(clamp(float(coatRough).add(oilCan), 0.14, 0.55), float(0.08), wetHull);
  return m;
}
const paint = makeExteriorMat({ color: '#dce0e2', roughness: 0.42, metalness: 0.16, envMapIntensity: 1.05, bumpMap: SKIN.bumpMap, bumpScale: 0.012, roughnessMap: SKIN.roughnessMap }, 0.24, 0.30);
const paintUnder = makeExteriorMat({ color: '#b9c0c6', roughness: 0.46, metalness: 0.18, envMapIntensity: 1.0, bumpMap: SKIN.bumpMap, bumpScale: 0.012, roughnessMap: SKIN.roughnessMap }, 0.22, 0.32);
const dark = new MeshStandardMaterial({ color: '#2b2f33', roughness: 0.62, metalness: 0.25, envMapIntensity: 0.85 });
const metal = makeExteriorMat({ color: '#6b6761', roughness: 0.26, metalness: 0.86, envMapIntensity: 1.35 }, 0.14, 0.34);
const glass = new MeshStandardMaterial({ color: '#142330', roughness: 0.05, metalness: 0.28, envMapIntensity: 1.65 });
const rubber = new MeshStandardMaterial({ color: '#18191b', roughness: 0.90, metalness: 0.04, envMapIntensity: 0.55 });
const strutMat = new MeshStandardMaterial({ color: '#c4c9ce', roughness: 0.34, metalness: 0.68, envMapIntensity: 1.2 });
const red = makeExteriorMat({ color: '#b3262c', roughness: 0.46, metalness: 0.14, envMapIntensity: 0.95 }, 0.28, 0.26);

/** A thin flat panel through four coordinates (a convex quad), thickness t. */
function panel(p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, t: number): BufferGeometry {
  const n = new Vector3().crossVectors(new Vector3().subVectors(p1, p0), new Vector3().subVectors(p3, p0)).normalize().multiplyScalar(t / 2);
  const top = [p0, p1, p2, p3].map((p) => p.clone().add(n));
  const bot = [p0, p1, p2, p3].map((p) => p.clone().sub(n));
  const v: number[] = [];
  const tri = (a: Vector3, b: Vector3, c: Vector3) => v.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  tri(top[0]!, top[1]!, top[2]!); tri(top[0]!, top[2]!, top[3]!);
  tri(bot[0]!, bot[2]!, bot[1]!); tri(bot[0]!, bot[3]!, bot[2]!);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    tri(top[i]!, bot[i]!, bot[j]!); tri(top[i]!, bot[j]!, top[j]!);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(v), 3));
  g.computeVertexNormals();
  return g;
}

function fuselage(): Mesh {
  // Radius against distance from the nose (m).
  const prof: Array<[number, number]> = [
    [0, 0.0], [0.5, 0.16], [1.5, 0.34], [3.0, 0.52], [5.0, 0.70], [7.0, 0.90], [9.0, 1.08], [11.0, 1.18], [14.0, 1.26],
    [18.0, 1.28], [21.0, 1.24], [24.0, 1.12], [26.0, 1.0], [26.6, 0.96],
  ];
  const pts = prof.map(([fx, r]) => new Vector2(r, fx));
  const g = new LatheGeometry(pts, 28);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, -CG_FROM_NOSE);
  g.scale(1, 0.92, 1);
  return new Mesh(g, paint);
}

function wingSide(sign: number): Mesh {
  // Cranked delta, leading edge swept about 60 degrees, with strong anhedral (the tip hangs below the root).
  const dz = 1.4; // tip is 1.4 m below the root
  const root = 1.1;
  const tip = 5.65;
  const p0 = P(7.0, sign * root, 0.15);
  const p1 = P(15.5, sign * tip, 0.15 - dz);
  const p2 = P(18.1, sign * tip, 0.15 - dz);
  const p3 = P(19.0, sign * root, 0.15);
  const m = new Mesh(panel(sign > 0 ? p0 : p3, sign > 0 ? p1 : p2, sign > 0 ? p2 : p1, sign > 0 ? p3 : p0, 0.34), paint);
  return m;
}

function intake(sign: number): Group {
  const g = new Group();
  const box = new Mesh(new CylinderGeometry(0.62, 0.7, 3.4, 16).rotateX(Math.PI / 2), dark);
  box.position.copy(P(12.4, sign * 1.75, -0.35));
  g.add(box);
  const cone = new Mesh(new ConeGeometry(0.46, 1.7, 16).rotateX(-Math.PI / 2), metal);
  cone.position.copy(P(10.0, sign * 1.75, -0.35));
  g.add(cone);
  const trunk = new Mesh(new CylinderGeometry(0.55, 0.62, 5.2, 16).rotateX(Math.PI / 2), paintUnder);
  trunk.position.copy(P(17.0, sign * 1.5, -0.35));
  g.add(trunk);
  return g;
}

/** One landing-gear unit as drawn: it is updated every frame from the sim's strut compression, retraction and steering. */
interface GearRig {
  group: Group;
  /** Position the unit for this frame: strut compression (m), how far it has retracted (0 = down, 1 = up), nose-wheel angle (rad). */
  update: (compression: number, retract: number, steer: number) => void;
}

const hubMat = new MeshStandardMaterial({ color: '#c8cfd6', roughness: 0.16, metalness: 0.92, envMapIntensity: 1.45 });
const linkMat = new MeshStandardMaterial({ color: '#45494e', roughness: 0.42, metalness: 0.64, envMapIntensity: 1.0 });
const DOWN = new Vector3(0, -1, 0);
const smooth = (a: number, b: number, t: number): number => {
  const x = Math.min(Math.max((t - a) / (b - a), 0), 1);
  return x * x * (3 - 2 * x);
};

/** A unit-height cylinder (radius baked in) that update code can stretch between two points with placeRod. */
function rod(radius: number, material: MeshStandardMaterial, parent: Group): Mesh {
  const m = new Mesh(new CylinderGeometry(radius, radius, 1, 10), material);
  parent.add(m);
  return m;
}
const _axis = new Vector3();
function placeRod(m: Mesh, a: Vector3, b: Vector3): void {
  _axis.subVectors(b, a);
  const len = Math.max(_axis.length(), 1e-4);
  m.position.copy(a).addScaledVector(_axis, 0.5);
  m.scale.y = len;
  m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), _axis.multiplyScalar(1 / len));
}

/** Default drawing for a unit whose data has no "drawing" block: one pair of wheels straight below the attach point. */
function defaultDrawing(u: GearSpec): GearDrawing {
  return {
    rootM: [u.attachM[0], u.attachM[1], u.attachM[2]],
    wheelRadiusM: 0.4, wheelWidthM: 0.26, axles: 1, axleSpacingM: 1.0, wheelsPerAxle: 2, legRadiusM: 0.13, retract: 'aft',
  };
}

/** A unit's own parts out of the aircraft's Blender file (`gear_<unit>_leg`, `_piston`, `_bogie`, `_door`), drawn in place of the plain cylinders. */
export interface GearParts {
  leg?: Object3D;
  piston?: Object3D;
  bogie?: Object3D;
}

/**
 * Builds one gear unit from its data. The top of the leg is hinged at `rootM` inside the airframe and the wheel end is
 * wherever the sim puts it (attach point plus strut length), so a root set inboard of the attach point gives a leg that
 * splays outward, and the splay changes a little as the strut compresses. The leg is an oleo (thick tube) with a piston
 * and a two-bar torque link; a tandem bogie turns its beam flat before the whole leg swings up and back into the fuselage.
 */
export function makeGear(u: GearSpec, parts: GearParts = {}): GearRig {
  const d = u.drawing ?? defaultDrawing(u);
  const [rx, ry, rz] = d.rootM;
  const root = new Vector3(ry, -rz, -rx); // model axes: x right, y up, -z forward
  const group = new Group();
  group.position.copy(root);
  const side = Math.sign(root.x);
  const R = d.wheelRadiusM;
  const lr = d.legRadiusM;

  // The leg, drawn along -y in its own frame: oleo from the top to the collar, then the piston down to the bogie pivot.
  const leg = new Group();
  group.add(leg);
  const oleo = new Mesh(new CylinderGeometry(lr, lr * 1.1, 1, 14), strutMat);
  const piston = new Mesh(new CylinderGeometry(lr * 0.62, lr * 0.62, 1, 12), hubMat);
  const collar = new Mesh(new CylinderGeometry(lr * 1.3, lr * 1.3, 0.14, 14), linkMat);
  const modelled = parts.leg && parts.piston && parts.bogie ? { leg: parts.leg, piston: parts.piston, bogie: parts.bogie } : null;
  if (!modelled) leg.add(oleo, piston, collar);
  const linkUpper = rod(0.028, linkMat, leg);
  const linkLower = rod(0.028, linkMat, leg);
  if (modelled) linkUpper.visible = linkLower.visible = false; // the sizes of the plain leg: on a Blender leg they would hang beside it

  // The wheels, on a bogie beam (two axles) or a single axle, turning about the leg's own axis for steering.
  const bogie = new Group();
  group.add(bogie);
  const off = d.wheelsPerAxle === 2 ? d.wheelWidthM / 2 + 0.04 : 0;
  const axleLen = (d.wheelsPerAxle === 2 ? 2 * off + d.wheelWidthM : d.wheelWidthM) + 0.1;
  const zs = d.axles === 2 ? [-d.axleSpacingM / 2, d.axleSpacingM / 2] : [0];
  for (const z of modelled ? [] : zs) {
    const axle = new Mesh(new CylinderGeometry(0.06, 0.06, axleLen, 10).rotateZ(Math.PI / 2), linkMat);
    axle.position.set(0, 0, z);
    bogie.add(axle);
    for (const o of d.wheelsPerAxle === 2 ? [-off, off] : [0]) {
      const tyre = new Mesh(new CylinderGeometry(R, R, d.wheelWidthM, 22).rotateZ(Math.PI / 2), rubber);
      tyre.position.set(o, 0, z);
      const hub = new Mesh(new CylinderGeometry(R * 0.55, R * 0.55, d.wheelWidthM + 0.05, 16).rotateZ(Math.PI / 2), hubMat);
      hub.position.set(o, 0, z);
      bogie.add(tyre, hub);
    }
  }
  if (d.axles === 2 && !modelled) {
    const beam = new Mesh(new BoxGeometry(0.2, 0.18, d.axleSpacingM), strutMat);
    bogie.add(beam);
  }
  const boss = new Mesh(new CylinderGeometry(lr * 0.95, lr * 0.95, 0.3, 12), linkMat);
  if (!modelled) bogie.add(boss);

  joinParts(bogie);
  if (modelled) {
    // They are drawn as they stand at rest, so they only turn by how far the leg has moved from there.
    for (const p of [modelled.leg, modelled.piston, modelled.bogie]) p.position.set(0, 0, 0);
    group.add(modelled.leg, modelled.piston);
    bogie.add(modelled.bogie);
  }

  // Where the wheel end sits when the strut is a little compressed: used to set the direction the leg swings to fold up.
  const axleAt = (compression: number, out: Vector3): Vector3 => {
    const len = Math.max(u.freeLengthM - compression, 0.3);
    return out.set(u.attachM[1], -(u.attachM[2] + len) + R, -u.attachM[0]).sub(root);
  };
  const rest = axleAt(Math.min(0.2, u.strokeM / 2), new Vector3()).normalize();
  // The model is only about 0.7 m either side of the centreline ahead of the centre of gravity (1.4 m wide behind it), so a leg
  // that folds forward has to tuck in toward the middle and slide inboard early to stay inside the skin.
  const stowed = d.retract === 'forward-inboard' ? new Vector3(-side * 0.1, -0.25, -0.96).normalize()
    : d.retract === 'aft-inboard' ? new Vector3(-side * 0.3, -0.3, 0.9).normalize()
    : d.retract === 'forward' ? new Vector3(0, 0, -1)
    : new Vector3(0, 0, 1);
  const swingTarget = new Quaternion().setFromUnitVectors(rest, stowed);
  const identity = new Quaternion();
  // A tandem bogie folds in two moves before the leg swings: the beam turns 90 degrees about the leg ("sideways"), then
  // tips 90 degrees to lie along the leg ("up"), so the wheels stack in a narrow bay instead of spanning it.
  const beamTurn = new Quaternion();
  const beamTip = new Quaternion();
  const beamTipFull = new Quaternion();
  const beamAfterTurn = new Vector3(0, 0, 1).applyAxisAngle(rest, Math.PI / 2);
  const alongLeg = rest.clone().multiplyScalar(beamAfterTurn.dot(rest) >= 0 ? 1 : -1);
  beamTipFull.setFromUnitVectors(beamAfterTurn, alongLeg);
  // The oleo (the fixed outer tube) ends at the collar, a metre above the bogie at rest; the piston slides out of it.
  const restLength = axleAt(Math.min(0.2, u.strokeM / 2), new Vector3()).length();
  const collarAt = Math.max(restLength - 1.0, restLength * 0.4);
  const inboardShift = d.retract === 'forward-inboard' ? Math.min(Math.abs(root.x) * 0.65, 0.75)
    : d.retract === 'aft-inboard' ? Math.min(Math.abs(root.x) * 0.6, 0.7) : 0;
  const slideFrom = d.retract === 'forward-inboard' ? 0.15 : 0.5; // when the hinge starts to slide inboard

  const v = new Vector3();
  const a = new Vector3();
  const b = new Vector3();
  const k = new Vector3();
  const update = (compression: number, retract: number, steer: number): void => {
    axleAt(compression, v);
    const length = Math.max(v.length(), 0.4);
    const axis = v.clone().multiplyScalar(1 / length);
    leg.quaternion.setFromUnitVectors(DOWN, axis);
    if (modelled) {
      modelled.leg.quaternion.setFromUnitVectors(rest, axis);
      modelled.piston.quaternion.copy(modelled.leg.quaternion);
      modelled.piston.position.copy(v);
    }
    oleo.scale.y = collarAt;
    oleo.position.y = -collarAt / 2;
    collar.position.y = -collarAt;
    piston.scale.y = Math.max(length - collarAt, 0.05);
    piston.position.y = -(collarAt + piston.scale.y / 2);
    // Torque link: two bars meeting at a knee that sits forward of the leg.
    a.set(0, -collarAt - 0.03, -lr * 1.5);
    b.set(0, -length + 0.18, -lr * 1.2);
    k.set(0, (a.y + b.y) / 2, -(lr + 0.2));
    placeRod(linkUpper, a, k);
    placeRod(linkLower, k, b);

    bogie.position.copy(v);
    if (d.axles === 2) {
      beamTurn.setFromAxisAngle(axis, smooth(0, 0.3, retract) * (Math.PI / 2));
      beamTip.copy(identity).slerp(beamTipFull, smooth(0.25, 0.55, retract));
      bogie.quaternion.copy(beamTip).multiply(beamTurn);
    } else {
      bogie.quaternion.setFromAxisAngle(axis, -(u.steer ? steer : 0));
    }
    const swing = smooth(0.5, 1, retract);
    group.quaternion.copy(identity).slerp(swingTarget, swing);
    // As it folds, the whole hinge slides inboard so the top of the leg ends up well inside the skin.
    group.position.x = root.x - side * inboardShift * smooth(slideFrom, Math.min(slideFrom + 0.5, 1), retract);
    group.visible = retract < 0.97;
  };
  update(0.2, 0, 0);
  return { group, update };
}

/** The built-in stand-in airframe: fuselage, wings, intakes, fin, rudder and moving tailplanes. Returns the rudder. */
function addPlaceholderAirframe(body: Group, tails: Group[]): Group {
  body.add(fuselage());

  // Canopy and nose probe.
  const canopy = new Mesh(new SphereGeometry(1, 20, 12), glass);
  canopy.scale.set(0.62, 0.5, 2.1);
  canopy.position.copy(P(7.6, 0, 0.95));
  body.add(canopy);
  const probe = new Mesh(new CylinderGeometry(0.03, 0.05, 1.8, 8).rotateX(Math.PI / 2), strutMat);
  probe.position.copy(P(-0.7, 0, 0));
  body.add(probe);
  const radome = new Mesh(new SphereGeometry(0.2, 10, 8), dark);
  radome.position.copy(P(0.12, 0, 0));
  body.add(radome);

  body.add(wingSide(1), wingSide(-1));
  body.add(intake(1), intake(-1));

  // Fin and rudder.
  const fin = new Mesh(panel(P(15.5, 0, 1.0), P(21.8, 0, 3.6), P(23.4, 0, 3.6), P(23.4, 0, 1.0), 0.28), paint);
  body.add(fin);
  const rudder = new Group();
  rudder.position.copy(P(23.4, 0, 0));
  rudder.add(new Mesh(panel(new Vector3(0, 1.0, 0), new Vector3(0, 3.6, 0), new Vector3(0, 3.6, 1.9), new Vector3(0, 1.0, 2.9), 0.22), paint));
  body.add(rudder);
  const stripe = new Mesh(panel(P(21.2, 0, 2.6), P(22.3, 0, 3.6), P(23.4, 0, 3.6), P(23.4, 0, 2.6), 0.3), red);
  body.add(stripe);

  // All-moving tailplane halves, pivoting at the root.
  for (const s of [1, -1]) {
    const g = new Group();
    g.position.copy(P(24.1, s * 0.95, -0.35));
    const local = (fx: number, ry: number, dy: number) => new Vector3(s * ry, dy, fx - 24.1);
    const q = s > 0
      ? [local(22.6, 0, 0), local(25.0, 2.75, -0.45), local(26.4, 2.75, -0.45), local(26.2, 0, 0)]
      : [local(26.2, 0, 0), local(26.4, 2.75, -0.45), local(25.0, 2.75, -0.45), local(22.6, 0, 0)];
    g.add(new Mesh(panel(q[0]!, q[1]!, q[2]!, q[3]!, 0.18), paint));
    body.add(g);
    tails.push(g);
  }

  return rudder;
}

export interface AircraftModel {
  root: Group;
  /** Apply the aircraft's current state to the moving parts. */
  update(s: SimState, sunElev?: number): void;
  /** Show or hide each drawn store's missile (a fired missile leaves its rail behind). */
  showStores(present: (s: StoreSpec) => boolean): void;
  /** Open or close the bomb bay doors: 0 shut .. 1 fully open (build W1). */
  setBayDoor(open: number): void;
  /** While the pilot looks out of the 3D cockpit, the model's own glass and seats (node `inside`) would stand in the view. */
  setPilotInside(inside: boolean): void;
  /** Exterior navigation, anti-collision strobe, and nose-gear landing lights mode. */
  setNavLights(mode: NavLightMode): void;
  /** The nose landing lamp's switch: off, taxi (dimmer) or landing. It only shines with the wheels down. */
  setLandingLamp(lamp: 'off' | 'taxi' | 'landing'): void;
  /** The brake parachute behind the tail: 0 packed, 1 full. */
  setBrakeChute(open: number): void;
  /** Project/update exterior conformal battle-damage decals (bullet holes, shrapnel, scorches) on the airframe. */
  syncDamageMarks(marks: readonly SurfaceDamageMark[] | null | undefined): void;
  /** Remove all exterior damage decals (e.g., on sortie restart). */
  clearDamageMarks(): void;
  /** Leave the reheat flames to reheatFlames.ts; the light they throw on the airframe stays. */
  hideFlames(): void;
}

/** The bomb bay doors' footprint in the model (m): two flaps along the underside, hinged at the outer edges, swinging down to hang beside the bombs.
 * The hull is solid, so shut doors and the bombs inside them are not drawn; the keel of the hull is at about y = -2.4 (found by shooting rays through the model). */
const BAY_DOORS = { y: -2.25, hingeX: 0.56, z0: -1.7, z1: 4.7 };

/** A hinged control surface embedded in an imported GLB hull (`sf2_ctrl_<role>`). */
interface HingedSurface {
  obj: Object3D;
  axis: Vector3;
}

/** Collect any optional `sf2_ctrl_*` hinged control surfaces embedded in a GLB hull. */
function collectHingedSurfaces(hull: Object3D): Map<string, HingedSurface> {
  const map = new Map<string, HingedSurface>();
  hull.traverse((o) => {
    const role = typeof o.userData?.sf2Control === 'string'
      ? (o.userData.sf2Control as string)
      : o.name.startsWith('sf2_ctrl_')
        ? o.name.slice('sf2_ctrl_'.length)
        : null;
    if (!role) return;
    const rawAxis = o.userData?.axis as [number, number, number] | undefined;
    const axis = rawAxis
      ? new Vector3(rawAxis[0], rawAxis[1], rawAxis[2]).normalize()
      : role === 'rudder'
        ? new Vector3(0, 1, 0)
        : role.startsWith('bay_')
          ? new Vector3(0, 0, 1)
          : new Vector3(1, 0, 0);
    map.set(role, { obj: o, axis });
  });
  return map;
}

/**
 * Builds the moving aircraft. With a `hull` (the supplied 3D model, already sized and placed by hull.ts), any hinged
 * `sf2_ctrl_*` flight surfaces inside the GLB (tailplanes/stabilators, rudder, flaps, ailerons, spoilers, airbrakes,
 * and bomb bay doors) are bound and animated live with the flight state; without a hull, a procedural airframe is used.
 * Landing gear and afterburner flames are always built here, because they move with the flight state.
 */
/** Strength of the navigation lamps' glow at night (0 to 1). The night exposure multiplies it many times over; judge it on a real GPU. */
const NAV_NIGHT_GLOW = 0.03;

export function buildAircraftModel(spec: AircraftSpec, hull?: Object3D, stores: StoreSpec[] = []): AircraftModel {
  const root = new Group();
  const body = new Group();
  root.add(body);

  const tails: Group[] = [];
  let rudder: Group | undefined;
  let hinged = new Map<string, HingedSurface>();
  let hasAirframe = false;
  let hullRoot: Object3D;
  if (hull) {
    body.add(hull);
    hinged = collectHingedSurfaces(hull);
    hasAirframe = true;
    hullRoot = hull;
  } else {
    const simple = buildSimpleAircraftMesh(spec.id, spec);
    if (simple) {
      body.add(simple.group);
      tails.push(...simple.tails);
      rudder = simple.rudder;
      hasAirframe = true;
      hullRoot = simple.group;
    } else {
      const placeholderGroup = new Group();
      body.add(placeholderGroup);
      rudder = addPlaceholderAirframe(placeholderGroup, tails);
      hullRoot = placeholderGroup;
    }
  }
  const decals = new AircraftDamageDecals(root, hullRoot);

  // Engine nozzles and afterburner plumes.
  // exhaustM is [forward, right, down] from the centre of gravity (the middle of each nozzle exit); model axes are x right, y up, -z forward.
  const plumes: ReheatPlume[] = [];
  let flamesHidden = false;
  const exhausts = spec.visual?.exhaustM ?? [[-15.0, -0.85, 0.1], [-15.0, 0.85, 0.1]];
  const exitRadius = spec.visual?.exhaustRadiusM ?? DEFAULT_EXHAUST_RADIUS_M;
  exhausts.forEach(([fx, ry, down]: [number, number, number], i: number) => {
    if (!hasAirframe) {
      const nozzle = new Mesh(new CylinderGeometry(0.66, 0.52, 1.6, 20, 1, true).rotateX(Math.PI / 2), metal);
      (nozzle.material as MeshPhysicalNodeMaterial).side = DoubleSide;
      nozzle.position.set(ry, -down, -fx - 0.7);
      body.add(nozzle);
    }
    const plume = new ReheatPlume(new Vector3(ry, -down, -fx), exitRadius, i + 1);
    body.add(plume.group);
    plumes.push(plume);
  });
  // The flame lights the airframe round the nozzles (tailplanes, fin, rear fuselage): one warm light between the two plumes, a few
  // metres aft, brighter with the reheat. It stays in the scene at zero strength when the reheat is off, so no shader has to be rebuilt.
  const plumeLight = new PointLight('#ff8a3c', 0, 8, 2);
  if (exhausts.length > 0) {
    const mid = exhausts.reduce((acc, [fx, ry, down]) => acc.add(new Vector3(ry, -down, -fx)), new Vector3()).multiplyScalar(1 / exhausts.length);
    plumeLight.position.set(mid.x, mid.y, mid.z + 2.4);
    body.add(plumeLight);
  }

  // Stores the loadout puts on the airframe that have a 3D model (so far the wingtip Sidewinders): fixed to the airframe, so built once.
  // mountM is [forward, right, down] from the CG.
  const drawnStores: Array<{ spec: StoreSpec; group: Group }> = [];
  const stationMarks = (hull?.userData.markers ?? []) as readonly UnitMarker[];
  for (const st of stores) {
    const at = new Vector3(st.mountM[1], -st.mountM[2], -st.mountM[0]);
    const station = st.station?.split('#')[0];
    const end = stationMarks.find((m) => m.name === `at_station_${station}`)?.at;
    const store = makeStore(st, { end: end ? end.clone().sub(at) : null, ownPylon: Boolean(hull?.getObjectByName(`pylon_${station}`)) });
    store.position.copy(at);
    body.add(store);
    if (st.inBay) store.visible = false; // the doors start shut
    drawnStores.push({ spec: st, group: store });
  }

  // Bomb bay doors (W1): if the imported GLB already carries real hinged bay doors (`sf2_ctrl_bay_l`/`bay_r`), animate
  // those directly; otherwise build simple procedural underside flaps when the loadout has internal bay stores.
  const hasGlbBayDoors = hinged.has('bay_l') && hinged.has('bay_r');
  const bayDoors: Group[] = [];
  if (!hasGlbBayDoors && stores.some((st) => st.inBay)) {
    const len = BAY_DOORS.z1 - BAY_DOORS.z0;
    for (const side of [-1, 1] as const) {
      const hinge = new Group();
      hinge.position.set(side * BAY_DOORS.hingeX, BAY_DOORS.y, (BAY_DOORS.z0 + BAY_DOORS.z1) / 2);
      const flap = new Mesh(new BoxGeometry(BAY_DOORS.hingeX * 0.98, 0.03, len), paintUnder);
      flap.position.x = -side * BAY_DOORS.hingeX * 0.49;
      hinge.add(flap);
      body.add(hinge);
      hinge.visible = false; // shut, the belly of the hull is the door
      bayDoors.push(hinge);
    }
  }

  // Landing gear: one rig per wheeled unit in the aircraft data (nose, left main, right main, ...).
  const own = (name: string): Object3D | undefined => hull?.getObjectByName(name);
  const gears = spec.gear.units.filter((u) => u.kind === 'wheel').map((u) => ({
    unit: u.name, steer: u.steer, rig: makeGear(u, { leg: own(`gear_${u.name}_leg`), piston: own(`gear_${u.name}_piston`), bogie: own(`gear_${u.name}_bogie`) }),
  }));
  // Gear doors and the dark wells behind them: drawn open in the file, shut by `min` degrees, and gone once the skin of the hull is the door.
  const gearDoors: Array<{ obj: Object3D; axis: Vector3; shut: number }> = [];
  const gearWells: Object3D[] = [];
  hull?.traverse((o) => {
    if (/^gear_.*_door/.test(o.name)) {
      const u = o.userData as { axis?: [number, number, number]; min?: number };
      gearDoors.push({ obj: o, axis: new Vector3(...(u.axis ?? [0, 0, 1])).normalize(), shut: ((u.min ?? 0) * Math.PI) / 180 });
    } else if (/^gear_.*_well/.test(o.name)) gearWells.push(o);
  });
  const pitParts: Object3D[] = [];
  if (hull?.getObjectByName('inside')) hull.traverse((o) => {
    const m = (o as Mesh).isMesh ? ((o as Mesh).material as MeshStandardMaterial) : null;
    if (o.name === 'inside' || m?.name === 'canopy') pitParts.push(o);
  });
  // A pylon is drawn where something hangs from it: node `pylon_<station>`.
  const carrying = new Set(stores.map((st) => st.station?.split('#')[0]));
  hull?.traverse((o) => { if (o.name.startsWith('pylon_')) o.visible = carrying.has(o.name.slice('pylon_'.length)); });
  for (const g of gears) body.add(g.rig.group);
  const tailBumper = new Mesh(new SphereGeometry(0.13, 8, 6), rubber);
  const tb = spec.gear.units.find((u) => u.kind === 'skid');
  if (tb) {
    tailBumper.position.set(tb.attachM[1], -tb.attachM[2] - 0.2, -tb.attachM[0]);
    body.add(tailBumper);
  }

  // ---- Exterior Navigation, Anti-Collision Strobe, and Nose-Gear Landing Lights ----
  const makeGlowTex = (stops: Array<[number, number]>) => {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    if (!g) return null;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (const [at, a] of stops) grad.addColorStop(at, `rgba(255,255,255,${a})`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    const t = new CanvasTexture(c);
    t.needsUpdate = true;
    return t;
  };
  const lampGlow = makeGlowTex([[0, 1], [0.25, 0.75], [0.6, 0.18], [1, 0]]);
  /** The small lamps: a bright point with a thin halo, so that the night exposure does not turn the glow into a solid ball. */
  const navGlow = makeGlowTex([[0, 1], [0.12, 0.5], [0.35, 0.12], [0.7, 0.02], [1, 0]]);

  const halfSpan = Math.max(4.5, (spec.geometry.spanM || 11.3) * 0.5);
  // Anchor wingtip navigation lights directly to spec.visual.wingtipM ([fwd, right, down] -> model [right, -down, -fwd])!
  const wt = spec.visual?.wingtipM;
  const portPos = wt?.[0]
    ? new Vector3(wt[0][1], -wt[0][2], -wt[0][0])
    : new Vector3(-halfSpan, -0.4, 9.5);
  const stbdPos = wt?.[1]
    ? new Vector3(wt[1][1], -wt[1][2], -wt[1][0])
    : new Vector3(halfSpan, -0.4, 9.5);
  const finCrash = spec.gear.crashPoints.find((c) => c.name === 'fin');
  const finTopY = finCrash ? -finCrash.posM[2] : (spec.visual?.topAboveCgM ?? 3.6);
  const finTailZ = finCrash ? -finCrash.posM[0] : 14.3;
  const bellyFwd = spec.gear.crashPoints.find((c) => c.name === 'belly forward');
  const bellyY = bellyFwd ? -bellyFwd.posM[2] + 0.04 : -2.36;

  const dorsalY = spec.visual?.beaconDorsalM ?? 1.32;
  const ventralY = spec.visual?.beaconVentralM ?? bellyY;

  const makeLightBeacon = (hex: string, pos: Vector3, spriteScale: number, bulbR = 0.09, name?: string) => {
    const glowTex = name ? navGlow : lampGlow;
    const grp = new Group();
    if (name) grp.name = name;
    grp.position.copy(pos);
    const bulb = new Mesh(new SphereGeometry(bulbR, 8, 6), new MeshBasicMaterial({ color: hex, toneMapped: false }));
    const sprite = new Sprite(new SpriteMaterial({
      ...(glowTex ? { map: glowTex } : {}),
      color: hex,
      transparent: true,
      opacity: 0.92,
      blending: AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    }));
    sprite.scale.set(spriteScale, spriteScale, 1);
    grp.add(bulb, sprite);
    body.add(grp);
    return { grp, sprite };
  };

  const navGroup = new Group();
  body.add(navGroup);
  const portLight = makeLightBeacon('#ff2a24', portPos, 0.7, 0.05, 'nav-light-port');
  const stbdLight = makeLightBeacon('#28ff68', stbdPos, 0.7, 0.05, 'nav-light-stbd');
  const tailLight = makeLightBeacon('#f2f8ff', new Vector3(0, finTopY - 0.35, finTailZ + 0.35), 0.6, 0.045, 'nav-light-tail');
  const dorsalStrobe = makeLightBeacon('#ff3b28', new Vector3(0, dorsalY, 1.5), 0.9, 0.06, 'beacon-dorsal');
  const ventralStrobe = makeLightBeacon('#ff3b28', new Vector3(0, ventralY, -2.5), 0.9, 0.06, 'beacon-ventral');
  const finStrobe = makeLightBeacon('#ffffff', new Vector3(0, finTopY + 0.04, finTailZ - 0.15), 1.0, 0.05, 'strobe-fin');
  const strobePoint = new PointLight('#ff4030', 0, 18, 1.5);
  strobePoint.position.copy(dorsalStrobe.grp.position);
  body.add(strobePoint);

  // Nose-gear landing/taxi light: mounted on the extended nose-gear strut (below belly, above nosewheels) with beam apex at bulb!
  const noseUnit = spec.gear.units.find((u) => u.steer) ?? spec.gear.units[0];
  const noseDropM = noseUnit ? Math.max(0.75, noseUnit.freeLengthM * 0.58) : 1.5;
  const ldgPos = noseUnit
    ? new Vector3(noseUnit.attachM[1], -(noseUnit.attachM[2] + noseDropM), -noseUnit.attachM[0] - 0.18)
    : new Vector3(0, -2.6, -6.8);
  const landingLightGroup = new Group();
  landingLightGroup.name = 'landing-light';
  landingLightGroup.position.copy(ldgPos);
  const landingBulb = makeLightBeacon('#fff6dc', new Vector3(0, 0, 0), 2.4, 0.11);
  landingLightGroup.add(landingBulb.grp);
  const coneLen = 36;
  const coneGeo = new ConeGeometry(2.6, coneLen, 14, 1, true);
  coneGeo.rotateX(Math.PI / 2); // apex (+y) -> +z, wide base (-y) -> -z (forward)
  coneGeo.translate(0, 0, -coneLen / 2); // lock exact apex right onto the landing bulb at (0,0,0)!
  const uConeOpacity = uniform(0.04);
  const landingConeMat = new NodeMaterial();
  landingConeMat.transparent = true;
  landingConeMat.blending = AdditiveBlending;
  landingConeMat.depthWrite = false;
  landingConeMat.side = DoubleSide;
  landingConeMat.toneMapped = false;
  landingConeMat.fog = false;
  landingConeMat.fragmentNode = Fn(() => {
    const vUv = uv();
    const axial = pow(clamp(vUv.y, 0.0, 1.0), 1.85).mul(smoothstep(0.0, 0.14, vUv.y));
    const edge = pow(abs(dot(normalView.normalize(), positionView.negate().normalize())), 1.7);
    const alpha = axial.mul(edge).mul(uConeOpacity);
    Discard(alpha.lessThan(0.001));
    return vec4(vec3(1.0, 0.96, 0.84), alpha);
  })();
  const landingCone = new Mesh(coneGeo, landingConeMat);
  landingCone.rotation.x = -0.055; // gently angled ~3° downward onto the runway ahead
  landingLightGroup.add(landingCone);
  // Attach landingPoint directly to body (NOT landingLightGroup) so toggling nav lights/gear never changes active light count -> zero WebGPU shader recompile.
  const landingPoint = new PointLight('#fff1cf', 0, 55, 1.4);
  landingPoint.position.set(ldgPos.x, ldgPos.y - 0.4, ldgPos.z - 6);
  body.add(landingPoint);
  body.add(landingLightGroup);

  let navLightMode: NavLightMode = 'off';
  let landingLamp: 'off' | 'taxi' | 'landing' = 'landing';
  // The brake parachute streams from the foot of the fin.
  const chute = new BrakeChute();
  chute.group.position.set(0, 0.35, finTailZ + 0.2);
  body.add(chute.group);

  const maxFlapDetent = Math.max(1, spec.aero.flaps.length - 1);
  const hasSpoilers = hinged.has('spoiler_l') || hinged.has('spoiler_r');
  let airbrakeSmooth = 0;
  const setHinge = (role: string, rad: number): void => {
    const h = hinged.get(role);
    if (h) h.obj.quaternion.setFromAxisAngle(h.axis, rad);
  };

  return {
    root,
    setNavLights(mode: NavLightMode) {
      navLightMode = mode;
    },
    setLandingLamp(lamp: 'off' | 'taxi' | 'landing') {
      landingLamp = lamp;
    },
    setBrakeChute(open: number) {
      chute.set(open);
    },
    syncDamageMarks(marks: readonly SurfaceDamageMark[] | null | undefined) {
      decals.syncMarks(marks);
    },
    hideFlames() {
      flamesHidden = true;
    },
    clearDamageMarks() {
      decals.clear();
    },
    showStores(present: (s: StoreSpec) => boolean) {
      for (const d of drawnStores) {
        const m = d.group.getObjectByName('missile');
        if (m) m.visible = present(d.spec);
      }
    },
    setPilotInside(inside: boolean) {
      for (const o of pitParts) o.visible = !inside;
    },
    setBayDoor(open: number) {
      if (hasGlbBayDoors) {
        setHinge('bay_l', -open * (Math.PI / 2));
        setHinge('bay_r', open * (Math.PI / 2));
      } else {
        // Each flap lies flat when shut; opened it swings down about its outer hinge until it hangs straight down beside the bombs.
        bayDoors.forEach((h, i) => { h.rotation.z = (i === 0 ? -1 : 1) * open * (Math.PI / 2); h.visible = open > 0.02; });
      }
      // Shut, the bay hides its bombs; they show as soon as the doors have started to open.
      for (const d of drawnStores) if (d.spec.inBay) d.group.visible = open > 0.08;
    },
    update(s: SimState, sunElev = 0.3) {
      const e = s.elevator;
      const a = s.aileron;
      // Elevator positive = trailing edge down = positive rotation about the model's right-hand axis.
      if (tails.length === 2) {
        tails[0]!.rotation.x = e - a * 0.35;
        tails[1]!.rotation.x = e + a * 0.35;
      }
      if (rudder) rudder.rotation.y = -s.rudder;

      if (hinged.size > 0) {
        const flapFrac = Math.max(0, Math.min(1, s.flapPos / maxFlapDetent));
        // All-moving differential tailerons (TSR-2 GR.3A): pitch + roll differential
        setHinge('elev_l', e + a * 0.45);
        setHinge('elev_r', e - a * 0.45);
        // Symmetric all-moving stabilators (F-4J Phantom II)
        setHinge('stab_l', e);
        setHinge('stab_r', e);
        // Vertical fin / swept rudder (positive s.rudder = trailing edge left)
        setHinge('rudder', -s.rudder);
        // Trailing-edge blown flaps (down = positive around canonical +X hinge)
        setHinge('flap_l', flapFrac * 0.87);
        setHinge('flap_r', flapFrac * 0.87);
        // Leading-edge boundary-layer flaps (droop nose down = negative around canonical +X hinge)
        setHinge('le_flap_il', -flapFrac * 0.78);
        setHinge('le_flap_ir', -flapFrac * 0.78);
        setHinge('le_flap_ol', -flapFrac * 0.78);
        setHinge('le_flap_or', -flapFrac * 0.78);
        // Ailerons (+ flap droop & roll spoilers on F-4J)
        setHinge('aileron_droop_l', flapFrac * 0.29);
        setHinge('aileron_droop_r', flapFrac * 0.29);
        if (hasSpoilers) {
          // Phantom II: downward-only aileron on up-going wing, upward spoiler on down-going wing
          setHinge('aileron_l', Math.max(0, a * 1.35));
          setHinge('aileron_r', Math.max(0, -a * 1.35));
          setHinge('spoiler_l', -Math.max(0, -a * 2.0));
          setHinge('spoiler_r', -Math.max(0, a * 2.0));
        } else {
          setHinge('aileron_l', a);
          setHinge('aileron_r', -a);
        }
        // Speedbrakes: deploy smoothly during ground rollout braking
        const airbrakeTarget = Math.max(s.speedBrakePos, s.data.weightOnWheels && s.lastInput.brake > 0.2 ? s.lastInput.brake : 0);
        airbrakeSmooth += (airbrakeTarget - airbrakeSmooth) * 0.14;
        setHinge('airbrake_ul', -airbrakeSmooth * 0.78);
        setHinge('airbrake_ur', -airbrakeSmooth * 0.78);
        setHinge('airbrake_ll', airbrakeSmooth * 0.78);
        setHinge('airbrake_lr', airbrakeSmooth * 0.78);
      }

      for (const g of gears) {
        const state = s.gear.find((x) => x.name === g.unit);
        g.rig.update(state ? state.compression : 0, 1 - s.gearPos, g.steer ? s.steer : 0);
      }
      const shut = smooth(0.72, 0.97, 1 - s.gearPos);
      for (const d of gearDoors) {
        d.obj.visible = shut < 1;
        d.obj.quaternion.setFromAxisAngle(d.axis, d.shut * shut);
      }
      for (const w of gearWells) w.visible = shut < 1;
      // Reheat plumes: the shape follows each engine's reheat and how thin the air is; the clock is wall time, so they flicker even when paused.
      const delta = atmosphere(s.data.altitudeMsl).delta;
      const now = performance.now() / 1000;
      let glow = 0;
      for (let i = 0; i < plumes.length; i++) {
        const eng = s.engines[i];
        plumes[i]!.update(eng ? eng.reheat : 0, delta, now);
        glow += plumes[i]!.glow;
        if (flamesHidden) plumes[i]!.group.visible = false;
      }
      plumeLight.intensity = PLUME_LIGHT_CD * glow;

      // Exterior navigation, anti-collision strobe, and nose landing lights
      const navOn = navLightMode !== 'off';
      portLight.grp.visible = navOn;
      stbdLight.grp.visible = navOn;
      tailLight.grp.visible = navOn;
      // Double-flash anti-collision strobe pattern (~1.15 s cycle) when in 'flash' mode; steady when 'steady'
      const cycle = now % 1.15;
      const flashPulse = (cycle < 0.08) || (cycle > 0.16 && cycle < 0.24);
      const redBeaconOn = navLightMode === 'steady' || (navLightMode === 'flash' && (cycle < 0.18 || (cycle > 0.56 && cycle < 0.72)));
      const whiteStrobeOn = navLightMode === 'steady' || (navLightMode === 'flash' && flashPulse);
      dorsalStrobe.grp.visible = redBeaconOn;
      ventralStrobe.grp.visible = redBeaconOn;
      finStrobe.grp.visible = whiteStrobeOn;
      strobePoint.intensity = redBeaconOn ? (navLightMode === 'flash' ? 1.6 : 0.7) * NAV_NIGHT_GLOW : 0;

      const ldgOn = landingLamp !== 'off' && s.gearPos > 0.65;
      chute.sway(now);
      landingLightGroup.visible = ldgOn;
      landingPoint.intensity = ldgOn ? (landingLamp === 'taxi' ? 2.2 : 5.5) : 0;
      const dayDim = Math.max(0, Math.min(1, (sunElev - 0.02) / 0.28));
      uConeOpacity.value = 0.11 - 0.088 * dayDim;
      // Small lamps: a modest glow at night, hardly more than the lit bulb in daylight.
      for (const l of [portLight, stbdLight, tailLight, dorsalStrobe, ventralStrobe, finStrobe]) l.sprite.material.opacity = NAV_NIGHT_GLOW + (0.15 - NAV_NIGHT_GLOW) * dayDim;
    },
  };
}
