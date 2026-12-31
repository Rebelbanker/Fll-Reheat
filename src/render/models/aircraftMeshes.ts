import {
  BoxGeometry, BufferAttribute, BufferGeometry, ConeGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, Vector2, Vector3, type Material,
} from 'three';
import { registeredAircraftSpec, type AircraftSpec, type ProceduralMeshConfig } from '../../sim';
import { aircraftSkinMaps } from '../pbrTextures';

// Data-driven procedural PBR 3D aircraft meshes for every NATO and Soviet aircraft in the campaign and mods.
// Model axes match hull.ts and aircraftModel.ts: x right, y up, -z forward, metres, origin at CG (about mid-length).
// Built from crisp faceted panels, lathed fuselages, intakes, pods, rotodomes and prop/rotor discs with riveted
// aluminum PBR micro-detail maps so every airframe reflects live North Atlantic sky, sun & twilight lighting.

export interface ProceduralAirframe {
  group: Group;
  /** All-moving tailplane halves (if present), animated by aircraftModel.ts. */
  tails: Group[];
  /** Pivoting rudder group (if present), animated by aircraftModel.ts. */
  rudder?: Group;
}

const SKIN = aircraftSkinMaps();
const pbrSkin = (color: string, roughness = 0.52, metalness = 0.20, envMapIntensity = 1.0) =>
  new MeshStandardMaterial({
    color, roughness, metalness, envMapIntensity,
    bumpMap: SKIN.bumpMap, bumpScale: 0.014, roughnessMap: SKIN.roughnessMap,
  });
const pbrSolid = (color: string, roughness = 0.58, metalness = 0.14, envMapIntensity = 0.9) =>
  new MeshStandardMaterial({ color, roughness, metalness, envMapIntensity });

const MAT = {
  rafGrey: pbrSkin('#8f979f', 0.48, 0.22, 1.05),
  rafCamoGreen: pbrSkin('#4a573f', 0.64, 0.12, 0.85),
  rafDarkGrey: pbrSkin('#505860', 0.58, 0.16, 0.9),
  rafSilver: pbrSkin('#cfd6dc', 0.22, 0.88, 1.45),
  usafGrey: pbrSkin('#9ba5b0', 0.46, 0.22, 1.05),
  usafDark: pbrSkin('#67717b', 0.54, 0.20, 0.95),
  usafWhite: pbrSkin('#dce1e6', 0.42, 0.14, 1.05),
  navyGrey: pbrSkin('#57626c', 0.54, 0.20, 0.95),
  sovietBlueGrey: pbrSkin('#8597a7', 0.50, 0.20, 1.0),
  sovietLightGrey: pbrSkin('#b6bfc6', 0.46, 0.22, 1.05),
  sovietWhite: pbrSkin('#d2d8de', 0.42, 0.16, 1.05),
  sovietCamo: pbrSkin('#525e44', 0.64, 0.12, 0.85),
  sovietNavyBlue: pbrSkin('#3e4d5c', 0.48, 0.22, 1.05),
  sovietBellyGreen: pbrSkin('#3c594c', 0.58, 0.14, 0.9),
  dark: pbrSolid('#23272b', 0.68, 0.28, 0.8),
  radome: pbrSolid('#212428', 0.52, 0.10, 0.85),
  metal: pbrSkin('#6a6660', 0.26, 0.84, 1.35),
  glass: new MeshStandardMaterial({ color: '#142330', roughness: 0.05, metalness: 0.28, envMapIntensity: 1.65 }),
  red: pbrSolid('#b8282d', 0.46, 0.12, 0.95),
  blue: pbrSolid('#234078', 0.48, 0.12, 0.95),
  yellow: pbrSolid('#d6b235', 0.48, 0.14, 0.95),
  propDisc: new MeshBasicMaterial({ color: '#1f2326', transparent: true, opacity: 0.22, side: DoubleSide, depthWrite: false }),
  rotorDisc: new MeshBasicMaterial({ color: '#22262a', transparent: true, opacity: 0.26, side: DoubleSide, depthWrite: false }),
};

function skinForScheme(scheme: ProceduralMeshConfig['scheme'], fallback: Material): Material {
  switch (scheme) {
    case 'raf-grey': return MAT.rafDarkGrey;
    case 'raf-camo': return MAT.rafCamoGreen;
    case 'raf-silver': return MAT.rafSilver;
    case 'usaf-grey': return MAT.usafGrey;
    case 'usaf-white': return MAT.usafWhite;
    case 'navy-grey': return MAT.navyGrey;
    case 'soviet-blue-grey': return MAT.sovietBlueGrey;
    case 'soviet-light-grey': return MAT.sovietLightGrey;
    case 'soviet-white': return MAT.sovietWhite;
    case 'soviet-camo': return MAT.sovietCamo;
    case 'soviet-navy-blue': return MAT.sovietNavyBlue;
    default: return fallback;
  }
}

function badgeFor(badge: ProceduralMeshConfig['badge'], fallback: Material): Material {
  switch (badge) {
    case 'red': return MAT.red;
    case 'blue': return MAT.blue;
    case 'yellow': return MAT.yellow;
    default: return fallback;
  }
}

/** Convex quad panel through four 3D points, thickness t. */
function quadPanel(p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, t: number): BufferGeometry {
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

/** Lathed fuselage from nose (fx = 0) to tail (fx = L), centred on cgFromNose. */
function latheFuselage(profile: Array<[number, number]>, cgFromNose: number, material: Material, scaleY = 1, scaleX = 1): Mesh {
  const pts = profile.map(([fx, r]) => new Vector2(r, fx));
  const g = new LatheGeometry(pts, 20);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, -cgFromNose);
  g.scale(scaleX, scaleY, 1);
  return new Mesh(g, material);
}

/** Symmetrical pair of swept wings (left and right). */
function addWingPair(
  parent: Group, cg: number,
  rootFx0: number, rootFx1: number, tipFx0: number, tipFx1: number,
  rootY: number, tipY: number, rootUp: number, tipUp: number,
  thickness: number, material: Material,
): void {
  const P = (fx: number, ry: number, up: number) => new Vector3(ry, up, fx - cg);
  for (const s of [1, -1]) {
    const p0 = P(rootFx0, s * rootY, rootUp);
    const p1 = P(tipFx0, s * tipY, tipUp);
    const p2 = P(tipFx1, s * tipY, tipUp);
    const p3 = P(rootFx1, s * rootY, rootUp);
    parent.add(new Mesh(quadPanel(s > 0 ? p0 : p3, s > 0 ? p1 : p2, s > 0 ? p2 : p1, s > 0 ? p3 : p0, thickness), material));
  }
}

/** Vertical fin (at lateral offset xOff, canted outward by cantRad). */
function addFin(
  parent: Group, cg: number,
  rootFx0: number, rootFx1: number, tipFx0: number, tipFx1: number,
  baseUp: number, topUp: number, thickness: number, material: Material,
  xOff = 0, cantRad = 0, badgeMat?: Material,
): Group {
  const g = new Group();
  g.position.set(xOff, baseUp, rootFx0 - cg);
  g.rotation.z = cantRad;
  const h = topUp - baseUp;
  const p0 = new Vector3(0, 0, 0);
  const p1 = new Vector3(0, h, tipFx0 - rootFx0);
  const p2 = new Vector3(0, h, tipFx1 - rootFx0);
  const p3 = new Vector3(0, 0, rootFx1 - rootFx0);
  g.add(new Mesh(quadPanel(p0, p1, p2, p3, thickness), material));
  if (badgeMat) {
    const b0 = new Vector3(0, h * 0.45, (tipFx0 - rootFx0) * 0.45 + 0.15);
    const b1 = new Vector3(0, h * 0.72, (tipFx0 - rootFx0) * 0.72 + 0.15);
    const b2 = new Vector3(0, h * 0.72, (tipFx1 - rootFx0) * 0.85);
    const b3 = new Vector3(0, h * 0.45, (rootFx1 - rootFx0) * 0.85);
    g.add(new Mesh(quadPanel(b0, b1, b2, b3, thickness + 0.03), badgeMat));
  }
  parent.add(g);
  return g;
}

/** Pivoting pair of horizontal tailplanes. */
function addTailplanes(
  parent: Group, tails: Group[], cg: number,
  hingeFx: number, rootY: number, tipY: number, up: number,
  rootChord: number, tipChord: number, sweepFx: number, thickness: number, material: Material,
): void {
  for (const s of [1, -1]) {
    const g = new Group();
    g.position.set(s * rootY, up, hingeFx - cg);
    const q = [
      new Vector3(0, 0, -rootChord * 0.45),
      new Vector3(s * (tipY - rootY), 0, sweepFx - tipChord * 0.4),
      new Vector3(s * (tipY - rootY), 0, sweepFx + tipChord * 0.6),
      new Vector3(0, 0, rootChord * 0.55),
    ];
    g.add(new Mesh(quadPanel(s > 0 ? q[0]! : q[3]!, s > 0 ? q[1]! : q[2]!, s > 0 ? q[2]! : q[1]!, s > 0 ? q[3]! : q[0]!, thickness), material));
    parent.add(g);
    tails.push(g);
  }
}

function addCanopy(parent: Group, cg: number, fx: number, up: number, sx: number, sy: number, sz: number): void {
  const c = new Mesh(new SphereGeometry(1, 16, 10), MAT.glass);
  c.scale.set(sx, sy, sz);
  c.position.set(0, up, fx - cg);
  parent.add(c);
}

function addBox(parent: Group, w: number, h: number, l: number, material: Material, x: number, y: number, z: number): Mesh {
  const m = new Mesh(new BoxGeometry(w, h, l), material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

function addNozzle(parent: Group, radius: number, len: number, x: number, y: number, z: number): void {
  const m = new Mesh(new CylinderGeometry(radius * 0.9, radius, len, 14).rotateX(Math.PI / 2), MAT.metal);
  m.position.set(x, y, z);
  parent.add(m);
}

function addPropNacelle(parent: Group, x: number, y: number, z: number, len: number, r: number, propR: number, material: Material, contra = false): void {
  const nac = new Mesh(new CylinderGeometry(r * 0.85, r, len, 12).rotateX(Math.PI / 2), material);
  nac.position.set(x, y, z);
  parent.add(nac);
  const spin = new Mesh(new ConeGeometry(r * 0.65, len * 0.25, 12).rotateX(-Math.PI / 2), MAT.dark);
  spin.position.set(x, y, z - len * 0.6);
  parent.add(spin);
  const disc = new Mesh(new CylinderGeometry(propR, propR, 0.04, 20).rotateX(Math.PI / 2), MAT.propDisc);
  disc.position.set(x, y, z - len * 0.56);
  parent.add(disc);
  if (contra) {
    const disc2 = new Mesh(new CylinderGeometry(propR * 0.96, propR * 0.96, 0.04, 20).rotateX(Math.PI / 2), MAT.propDisc);
    disc2.position.set(x, y, z - len * 0.48);
    parent.add(disc2);
  }
}

function addJetPod(parent: Group, x: number, y: number, z: number, len: number, r: number, material: Material, pylonUp = 0): void {
  const pod = new Mesh(new CylinderGeometry(r * 0.9, r * 0.85, len, 14).rotateX(Math.PI / 2), material);
  pod.position.set(x, y, z);
  parent.add(pod);
  const lip = new Mesh(new CylinderGeometry(r * 0.88, r * 0.88, 0.25, 14).rotateX(Math.PI / 2), MAT.dark);
  lip.position.set(x, y, z - len * 0.48);
  parent.add(lip);
  if (pylonUp !== 0) addBox(parent, 0.22, Math.abs(pylonUp), len * 0.55, material, x, y + pylonUp * 0.5, z + len * 0.05);
}

function addAwacsDome(parent: Group, cg: number, fx: number, topY: number, domeR: number): void {
  for (const s of [-1, 1]) {
    const strut = new Mesh(new BoxGeometry(0.28, 2.9, 2.2), MAT.usafDark);
    strut.position.set(s * 1.15, topY + 1.2, fx - cg);
    strut.rotation.z = s * 0.14;
    parent.add(strut);
  }
  const dome = new Mesh(new CylinderGeometry(domeR, domeR, 1.35, 28), MAT.usafWhite);
  dome.position.set(0, topY + 2.8, fx - cg);
  parent.add(dome);
  const stripe = new Mesh(new BoxGeometry(domeR * 1.98, 1.4, 1.3), MAT.dark);
  stripe.position.set(0, topY + 2.8, fx - cg);
  parent.add(stripe);
}

// ---------------- Data-Driven Archetype Builders ----------------

function buildStackedDelta(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const bodyMat = skinForScheme(proc.scheme, MAT.rafSilver);
  const badgeMat = badgeFor(proc.badge, MAT.red);
  g.add(latheFuselage([[0, 0.65], [1.2, 0.78], [4.0, 0.92], [8.5, 0.98], [13.5, 0.95], [L, 0.85]], cg, bodyMat, 1.15, 0.88));
  const cone = new Mesh(new ConeGeometry(0.42, 1.4, 16).rotateX(-Math.PI / 2), MAT.radome);
  cone.position.set(0, 0, -cg - 0.15);
  g.add(cone);
  addBox(g, 0.95, 0.62, L * 0.52, MAT.rafGrey, 0, -1.02, L * 0.44 - cg);
  addCanopy(g, cg, L * 0.27, 0.88, 0.48, 0.44, 1.55);
  addWingPair(g, cg, L * 0.28, L * 0.64, L * 0.68, L * 0.83, 0.75, S / 2, 0.05, -0.15, 0.24, bodyMat);
  addFin(g, cg, L * 0.64, L * 0.97, L * 0.82, L * 0.98, 0.85, H * 0.68, 0.22, MAT.rafGrey, 0, 0, badgeMat);
  addTailplanes(g, tails, cg, L * 0.89, 0.72, S * 0.28, -0.35, 2.3, 0.95, 1.35, 0.16, bodyMat);
  addNozzle(g, 0.42, 0.8, 0, 0.35, L - cg + 0.15);
  addNozzle(g, 0.42, 0.8, 0, -0.55, L - cg + 0.15);
  return { group: g, tails };
}

function buildTwinFinFighter(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const bodyMat = skinForScheme(proc.scheme, MAT.sovietBlueGrey);
  const badgeMat = badgeFor(proc.badge, MAT.red);
  const westernRadome = proc.scheme === 'usaf-grey' || proc.scheme === 'navy-grey';

  g.add(latheFuselage(
    [[0, 0.0], [1.4, 0.45], [3.5, 0.72], [7.0, 0.92], [L * 0.72, 0.96], [L * 0.95, 0.75]],
    cg, bodyMat, 0.75, proc.wideFuselage ? 1.15 : 1.0,
  ));
  const nose = new Mesh(new ConeGeometry(0.46, 2.1, 14).rotateX(-Math.PI / 2), westernRadome ? MAT.usafDark : MAT.radome);
  nose.position.set(0, 0, -cg + 0.95);
  g.add(nose);
  addCanopy(g, cg, L * 0.25, 0.72, 0.50, 0.46, proc.longCanopy ? 2.2 : 1.75);

  const nacX = proc.nacelleOffsetM ?? 0.95;
  for (const s of [-1, 1]) {
    addBox(g, 0.85, 0.88, L * 0.56, bodyMat, s * nacX, -0.08, L * 0.63 - cg);
    addBox(g, 0.76, 0.74, 0.25, MAT.dark, s * nacX, -0.08, L * 0.35 - cg);
    addNozzle(g, proc.largeNozzle ? 0.54 : 0.44, 0.9, s * nacX * 0.88, -0.1, L * 0.94 - cg);
  }
  if (proc.sweptWing) {
    addWingPair(g, cg, L * 0.42, L * 0.65, L * 0.58, L * 0.76, nacX + 0.3, S / 2, 0.14, 0.08, 0.22, bodyMat);
  } else {
    addWingPair(g, cg, L * 0.34, L * 0.74, L * 0.64, L * 0.78, nacX + 0.25, S / 2, 0.08, -0.05, 0.22, bodyMat);
  }
  const cant = proc.cantedFins ? 0.14 : 0;
  for (const s of [-1, 1]) {
    addFin(g, cg, L * 0.70, L * 0.94, L * 0.82, L * 0.95, 0.35, H * 0.66, 0.18, bodyMat, s * (nacX + 0.1), -s * cant, badgeMat);
  }
  addTailplanes(g, tails, cg, L * 0.88, nacX + 0.2, S * 0.34, -0.08, 2.4, 1.0, 1.3, 0.15, bodyMat);
  return { group: g, tails };
}

function buildSingleFinSupersonic(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const bodyMat = skinForScheme(proc.scheme, MAT.rafDarkGrey);
  const badgeMat = badgeFor(proc.badge, MAT.yellow);
  const westernRadome = proc.scheme === 'usaf-grey' || proc.scheme === 'navy-grey';

  g.add(latheFuselage([[0, 0.0], [1.2, 0.42], [3.4, 0.66], [L * 0.68, 0.72], [L * 0.95, 0.56]], cg, bodyMat, 0.92, 0.92));
  if (proc.noseShockCone) {
    addBox(g, 0.88, 0.88, 0.3, MAT.dark, 0, 0, -cg + 0.2);
    const cone = new Mesh(new ConeGeometry(0.28, 0.85, 12).rotateX(-Math.PI / 2), MAT.radome);
    cone.position.set(0, 0, -cg + 0.3);
    g.add(cone);
  } else {
    const nose = new Mesh(new ConeGeometry(0.42, 1.9, 14).rotateX(-Math.PI / 2), westernRadome ? MAT.usafDark : MAT.radome);
    nose.position.set(0, -0.04, -cg + 0.9);
    g.add(nose);
    if (proc.chinIntake) addBox(g, 0.96, 0.52, L * 0.24, bodyMat, 0, -0.56, L * 0.34 - cg);
    else {
      for (const s of [-1, 1]) addBox(g, 0.52, 0.68, L * 0.36, bodyMat, s * 0.72, 0, L * 0.46 - cg);
    }
  }
  addCanopy(g, cg, L * 0.25, 0.64, 0.40, 0.40, proc.chinIntake || proc.longCanopy ? 1.85 : 1.55);
  addNozzle(g, 0.48, 0.95, 0, 0, L * 0.96 - cg);

  if (proc.canards) {
    addWingPair(g, cg, L * 0.26, L * 0.38, L * 0.34, L * 0.42, 0.66, S * 0.26, 0.32, 0.08, 0.14, bodyMat);
    addWingPair(g, cg, L * 0.42, L * 0.86, L * 0.68, L * 0.88, 0.66, S / 2, -0.08, -0.04, 0.18, bodyMat);
  } else if (proc.chinIntake) {
    addWingPair(g, cg, L * 0.38, L * 0.72, L * 0.56, L * 0.72, 0.60, S / 2, 0.04, 0, 0.18, bodyMat);
    addTailplanes(g, tails, cg, L * 0.86, 0.62, S * 0.30, -0.06, 1.9, 0.8, 1.0, 0.14, bodyMat);
  } else {
    addWingPair(g, cg, L * 0.36, L * 0.76, L * 0.62, L * 0.76, 0.56, S / 2, 0, -0.04, 0.18, bodyMat);
    addTailplanes(g, tails, cg, L * 0.87, 0.58, S * 0.28, -0.08, 1.7, 0.7, 0.9, 0.14, bodyMat);
  }
  addFin(g, cg, L * 0.70, L * 0.95, L * 0.82, L * 0.95, 0.42, H * 0.66, 0.18, bodyMat, 0, 0, badgeMat);
  return { group: g, tails };
}

function buildSwingWing(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const isBackfire = Boolean(proc.heavyBomber);
  const isSingleNozzle = Boolean(proc.ventralFin);
  const bodyMat = skinForScheme(proc.scheme, isBackfire ? MAT.sovietWhite : MAT.sovietLightGrey);
  const badgeMat = badgeFor(proc.badge, MAT.red);

  const rMax = proc.fuselageRadiusM ?? (isBackfire ? 1.55 : 0.88);
  g.add(latheFuselage(
    [[0, 0], [L * 0.12, rMax * 0.55], [L * 0.32, rMax * 0.92], [L * 0.72, rMax], [L * 0.96, rMax * 0.72]],
    cg, bodyMat, 0.86, proc.wideFuselage ? 1.25 : 1.0,
  ));
  addCanopy(g, cg, L * (isBackfire ? 0.20 : 0.24), rMax * 0.75, rMax * 0.55, rMax * 0.45, L * 0.11);

  for (const s of [-1, 1]) {
    addBox(g, rMax * 0.72, rMax * 0.85, L * 0.46, bodyMat, s * rMax * 1.05, 0, L * 0.56 - cg);
    addBox(g, rMax * 0.64, rMax * 0.76, 0.25, MAT.dark, s * rMax * 1.05, 0, L * 0.33 - cg);
  }
  addWingPair(g, cg, L * 0.36, L * 0.64, L * 0.62, L * 0.73, rMax * 0.95, S / 2, rMax * 0.35, rMax * 0.22, isBackfire ? 0.38 : 0.22, bodyMat);
  addFin(g, cg, L * 0.66, L * 0.96, L * 0.84, L * 0.98, rMax * 0.65, H * 0.68, isBackfire ? 0.32 : 0.20, bodyMat, 0, 0, badgeMat);
  if (proc.ventralFin) {
    addFin(g, cg, L * 0.72, L * 0.93, L * 0.78, L * 0.92, -rMax * 0.7, -rMax * 1.45, 0.12, bodyMat);
  }
  addTailplanes(g, tails, cg, L * 0.88, rMax * 0.85, S * 0.27, 0, L * 0.14, L * 0.06, L * 0.08, 0.16, bodyMat);
  if (isSingleNozzle) {
    addNozzle(g, 0.48, 0.85, 0, 0, L * 0.97 - cg);
  } else {
    const nx = isBackfire ? 1.05 : 0.68;
    for (const s of [-1, 1]) addNozzle(g, isBackfire ? 0.68 : 0.40, 0.9, s * nx, -0.08, L * 0.97 - cg);
  }
  return { group: g, tails };
}

function buildSubsonicJet(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const bodyMat = skinForScheme(proc.scheme, MAT.sovietLightGrey);
  const badgeMat = badgeFor(proc.badge, MAT.red);

  const rMax = proc.fuselageRadiusM ?? (proc.wingRootPods ? 1.55 : 0.78);
  g.add(latheFuselage([[0, 0], [L * 0.10, rMax * 0.58], [L * 0.30, rMax * 0.95], [L * 0.72, rMax], [L * 0.98, rMax * 0.42]], cg, bodyMat, 0.95, 0.95));
  addCanopy(g, cg, L * 0.22, rMax * 0.78, rMax * 0.48, rMax * 0.42, L * 0.10);

  if (proc.sideEnginePods) {
    addWingPair(g, cg, L * 0.36, L * 0.58, L * 0.44, L * 0.56, rMax * 0.9, S / 2, 0.35, 0.15, 0.22, bodyMat);
    for (const s of [-1, 1]) addJetPod(g, s * 1.05, -0.1, L * 0.55 - cg, 4.4, 0.42, MAT.sovietLightGrey);
  } else if (proc.wingRootPods) {
    addWingPair(g, cg, L * 0.32, L * 0.56, L * 0.58, L * 0.68, rMax * 0.95, S / 2, 0.2, -0.2, 0.35, bodyMat);
    for (const s of [-1, 1]) addJetPod(g, s * 2.2, 0.0, L * 0.46 - cg, 9.5, 0.85, MAT.sovietWhite);
  } else {
    for (const s of [-1, 1]) addBox(g, 0.58, 0.82, L * 0.28, bodyMat, s * (rMax + 0.18), 0, L * 0.40 - cg);
    addWingPair(g, cg, L * 0.34, L * 0.58, L * 0.54, L * 0.66, rMax * 0.9, S / 2, 0.42, proc.vtolHarrier ? -0.35 : 0.1, 0.20, bodyMat);
  }

  addFin(g, cg, L * 0.72, L * 0.96, L * 0.84, L * 0.98, rMax * 0.5, H * 0.66, 0.18, bodyMat, 0, 0, badgeMat);
  addTailplanes(g, tails, cg, L * 0.88, rMax * 0.5, S * 0.28, 0.1, L * 0.12, L * 0.06, L * 0.06, 0.14, bodyMat);
  return { group: g, tails };
}

function buildHeavyTransportOrAwacs(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.46;
  const isTurboprop = Boolean(proc.turboprop);
  const isTTail = Boolean(proc.tTail);
  const isHighWing = Boolean(proc.highWing);
  const bodyMat = skinForScheme(proc.scheme, MAT.sovietLightGrey);
  const badgeMat = badgeFor(proc.badge, MAT.red);
  const rFus = proc.fuselageRadiusM ?? 2.05;

  g.add(latheFuselage([
    [0, 0], [L * 0.04, rFus * 0.55], [L * 0.11, rFus * 0.92], [L * 0.22, rFus],
    [L * 0.72, rFus], [L * 0.88, rFus * 0.65], [L, rFus * 0.18],
  ], cg, bodyMat, 1.02, 0.98));

  addBox(g, rFus * 1.25, rFus * 0.36, 1.2, MAT.glass, 0, rFus * 0.42, L * 0.08 - cg);

  const wingUp = isHighWing ? rFus * 0.82 : -rFus * 0.35;
  const swept = proc.sweptWing ?? !isTurboprop;
  addWingPair(
    g, cg,
    L * 0.34, L * 0.54,
    L * (swept ? 0.58 : 0.39), L * (swept ? 0.67 : 0.49),
    rFus * 0.75, S / 2,
    wingUp, wingUp + (isHighWing ? -0.45 : 0.75),
    0.45, bodyMat,
  );

  if (isTurboprop) {
    const contra = Boolean(proc.contraProp);
    const propR = contra ? 2.85 : 2.05;
    const ys = [S * 0.16, S * 0.31];
    for (const s of [-1, 1]) {
      ys.forEach((y, idx) => {
        const zOff = (swept ? idx * 2.8 : 0) + L * 0.38 - cg;
        addPropNacelle(g, s * y, wingUp - 0.15, zOff, contra ? 6.5 : 4.2, contra ? 0.62 : 0.48, propR, bodyMat, contra);
      });
    }
  } else if (proc.rearEngines) {
    for (const s of [-1, 1]) {
      addJetPod(g, s * (rFus + 0.65), 0.3, L * 0.75 - cg, 5.2, 0.56, MAT.usafDark);
      addJetPod(g, s * (rFus + 1.85), 0.3, L * 0.75 - cg, 5.2, 0.56, MAT.usafDark);
    }
  } else {
    const ys = [S * 0.18, S * 0.33];
    for (const s of [-1, 1]) {
      ys.forEach((y, idx) => {
        const zOff = L * (0.37 + idx * 0.08) - cg;
        addJetPod(g, s * y, wingUp - 1.35, zOff, 5.2, 0.72, MAT.usafDark, 1.2);
      });
    }
  }

  const finTop = H * 0.72;
  if (proc.twinTailFins) {
    addTailplanes(g, tails, cg, L * 0.90, rFus * 0.4, S * 0.20, rFus * 0.45, 5.2, 4.2, 1.2, 0.32, bodyMat);
    for (const s of [-1, 1]) {
      addFin(g, cg, L * 0.85, L * 0.98, L * 0.89, L * 0.99, rFus * 0.1, finTop * 0.82, 0.30, bodyMat, s * S * 0.20, 0, badgeMat);
    }
  } else {
    addFin(g, cg, L * 0.76, L * 0.97, L * 0.86, L * 0.99, rFus * 0.65, finTop, 0.36, bodyMat, 0, 0, badgeMat);
    const tailUp = isTTail ? finTop - 0.3 : rFus * 0.25;
    addTailplanes(g, tails, cg, L * (isTTail ? 0.93 : 0.90), isTTail ? 0.2 : rFus * 0.45, S * 0.20, tailUp, 4.4, 2.0, 2.2, 0.24, bodyMat);
  }

  if (proc.madBoom) {
    const mad = new Mesh(new CylinderGeometry(0.12, 0.28, 4.2, 10).rotateX(Math.PI / 2), MAT.usafDark);
    mad.position.set(0, 0.1, L - cg + 1.8);
    g.add(mad);
  }

  if (proc.awacsDome) addAwacsDome(g, cg, L * 0.62, rFus, 4.55);
  return { group: g, tails };
}

function buildHelicopter(proc: ProceduralMeshConfig, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.44;
  const isHind = Boolean(proc.gunship);
  const isCoax = Boolean(proc.coaxialRotor);
  const bodyMat = skinForScheme(proc.scheme, MAT.sovietCamo);
  const badgeMat = badgeFor(proc.badge, MAT.red);

  const cabLen = isCoax ? L * 0.68 : L * 0.50;
  g.add(latheFuselage([
    [0, 0], [cabLen * 0.14, 0.85], [cabLen * 0.35, 1.35], [cabLen * 0.78, 1.35], [cabLen, 0.75],
  ], cg, bodyMat, isHind ? 0.95 : 1.15, isHind ? 0.78 : 1.05));
  addCanopy(g, cg, cabLen * 0.22, 0.75, 0.75, 0.65, 1.45);
  if (isHind) {
    addCanopy(g, cg, cabLen * 0.42, 1.08, 0.65, 0.55, 1.1);
    addWingPair(g, cg, cabLen * 0.48, cabLen * 0.74, cabLen * 0.55, cabLen * 0.72, 0.9, 3.25, 0.35, -0.25, 0.18, bodyMat);
  }

  const boomLen = L - cabLen * 0.85;
  const boom = new Mesh(new CylinderGeometry(0.28, 0.62, boomLen, 10).rotateX(Math.PI / 2), bodyMat);
  boom.position.set(0, 0.55, cabLen * 0.85 + boomLen * 0.5 - cg);
  g.add(boom);

  if (isCoax) {
    addTailplanes(g, tails, cg, L * 0.90, 0.3, 1.8, 0.65, 1.2, 1.0, 0.1, 0.12, bodyMat);
    for (const s of [-1, 1]) addFin(g, cg, L * 0.84, L * 0.96, L * 0.87, L * 0.97, 0.15, 1.85, 0.12, bodyMat, s * 1.75, 0, badgeMat);
  } else {
    addFin(g, cg, L * 0.88, L * 0.98, L * 0.93, L * 1.0, 0.55, H * 0.55, 0.15, bodyMat, 0, 0, badgeMat);
    const tailRotor = new Mesh(new CylinderGeometry(1.5, 1.5, 0.04, 16).rotateZ(Math.PI / 2), MAT.rotorDisc);
    tailRotor.position.set(0.35, H * 0.48, L * 0.95 - cg);
    g.add(tailRotor);
  }

  const rotorY = H * 0.42;
  const mast = new Mesh(new CylinderGeometry(0.18, 0.24, 1.4, 10), MAT.dark);
  mast.position.set(0, rotorY - 0.5, cabLen * 0.52 - cg);
  g.add(mast);
  const rotor = new Mesh(new CylinderGeometry(S / 2, S / 2, 0.05, 28), MAT.rotorDisc);
  rotor.position.set(0, rotorY, cabLen * 0.52 - cg);
  g.add(rotor);
  addBox(g, S, 0.06, 0.42, MAT.dark, 0, rotorY + 0.04, cabLen * 0.52 - cg);
  addBox(g, 0.42, 0.06, S, MAT.dark, 0, rotorY + 0.04, cabLen * 0.52 - cg);
  if (isCoax) {
    const rotor2 = new Mesh(new CylinderGeometry(S / 2, S / 2, 0.05, 28), MAT.rotorDisc);
    rotor2.position.set(0, rotorY + 0.85, cabLen * 0.52 - cg);
    g.add(rotor2);
    addBox(g, S, 0.06, 0.42, MAT.dark, 0, rotorY + 0.89, cabLen * 0.52 - cg);
  }

  return { group: g, tails };
}

/** Fallback silhouette heuristic for drop-in mods or SF2 imports that omit `visual.procedural`. */
function inferProceduralConfig(geom: AircraftSpec['geometry'], full?: AircraftSpec): ProceduralMeshConfig {
  const cat = full?.role?.category;
  const branch = full?.role?.commandBranch;
  const isNato = branch === 'raf' || branch === 'usaf' || branch === 'usn' || branch === 'usmc' || branch === 'nato';
  const badge: ProceduralMeshConfig['badge'] = isNato ? 'blue' : 'red';

  if (cat === 'attack-helo' || cat === 'utility-helo') {
    return { archetype: 'helicopter', scheme: isNato ? 'raf-camo' : 'soviet-camo', badge, gunship: cat === 'attack-helo' };
  }
  if (cat === 'awacs' || cat === 'transport' || cat === 'turboprop-transport' || cat === 'patrol' || geom.spanM >= 28) {
    return {
      archetype: 'transport-awacs',
      scheme: isNato ? 'usaf-grey' : 'soviet-light-grey',
      badge,
      turboprop: cat === 'turboprop-transport' || cat === 'patrol',
      awacsDome: cat === 'awacs',
      highWing: cat === 'transport' || cat === 'turboprop-transport' || cat === 'awacs',
    };
  }
  if (cat === 'supersonic-bomber') {
    return { archetype: 'swing-wing', scheme: 'soviet-white', badge, heavyBomber: true };
  }
  if (cat === 'bomber' || cat === 'ew') {
    return { archetype: 'subsonic-jet', scheme: isNato ? 'usaf-grey' : 'soviet-light-grey', badge, wingRootPods: geom.lengthM > 28 };
  }
  const engines = full?.propulsion?.engineCount ?? 1;
  if (engines >= 2) {
    return { archetype: 'twin-fin-fighter', scheme: isNato ? 'usaf-grey' : 'soviet-blue-grey', badge, wideFuselage: true };
  }
  return { archetype: 'single-fin-fighter', scheme: isNato ? 'usaf-grey' : 'soviet-light-grey', badge };
}

/**
 * Build a recognizable procedural 3D airframe for any registered or modded aircraft.
 * Uses `spec.visual.procedural` & `spec.geometry` (or looks up the registered AircraftSpec for target-only callers).
 */
export function buildSimpleAircraftMesh(
  aircraftId: string,
  spec?: Partial<Pick<AircraftSpec, 'geometry' | 'visual'>>,
): ProceduralAirframe | null {
  const borrowedId = /^(.+)\.procedural$/.exec(spec?.visual?.model ?? '')?.[1] ?? aircraftId;
  const full = registeredAircraftSpec(borrowedId) ?? registeredAircraftSpec(aircraftId);
  const geom = spec?.geometry ?? full?.geometry;
  if (!geom) return null;

  const { lengthM: L, spanM: S, heightM: H } = geom;
  if (!L || !S || !H) return null;

  const proc = spec?.visual?.procedural ?? full?.visual?.procedural ?? inferProceduralConfig(geom, full);
  switch (proc.archetype) {
    case 'stacked-delta': return buildStackedDelta(proc, L, S, H);
    case 'twin-fin-fighter': return buildTwinFinFighter(proc, L, S, H);
    case 'single-fin-fighter': return buildSingleFinSupersonic(proc, L, S, H);
    case 'swing-wing': return buildSwingWing(proc, L, S, H);
    case 'subsonic-jet': return buildSubsonicJet(proc, L, S, H);
    case 'transport-awacs': return buildHeavyTransportOrAwacs(proc, L, S, H);
    case 'helicopter': return buildHelicopter(proc, L, S, H);
  }
}
