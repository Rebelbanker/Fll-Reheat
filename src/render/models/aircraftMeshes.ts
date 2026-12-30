import {
  BoxGeometry, BufferAttribute, BufferGeometry, ConeGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, Vector2, Vector3, type Material,
} from 'three';
import type { AircraftSpec } from '../../sim';
import { aircraftSkinMaps } from '../pbrTextures';
import { buildF4jPhantom } from './f4jMesh';

// Procedural PBR 3D aircraft meshes for every NATO and Soviet aircraft in the campaign.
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
  rafSilver: pbrSkin('#cfd6dc', 0.22, 0.88, 1.45),        // gleaming bare-metal BAC Lightning F.6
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
  metal: pbrSkin('#6a6660', 0.26, 0.84, 1.35),           // heat-blued titanium exhausts & bare metal
  glass: new MeshStandardMaterial({ color: '#142330', roughness: 0.05, metalness: 0.28, envMapIntensity: 1.65 }),
  red: pbrSolid('#b8282d', 0.46, 0.12, 0.95),
  blue: pbrSolid('#234078', 0.48, 0.12, 0.95),
  yellow: pbrSolid('#d6b235', 0.48, 0.14, 0.95),
  propDisc: new MeshBasicMaterial({ color: '#1f2326', transparent: true, opacity: 0.22, side: DoubleSide, depthWrite: false }),
  rotorDisc: new MeshBasicMaterial({ color: '#22262a', transparent: true, opacity: 0.26, side: DoubleSide, depthWrite: false }),
};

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

// ---------------- Specific Aircraft Builders ----------------

function buildLightning(L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  // Iconic deep slab-sided circular-intake fuselage with huge ventral F.6 belly tank
  g.add(latheFuselage([[0, 0.65], [1.2, 0.78], [4.0, 0.92], [8.5, 0.98], [13.5, 0.95], [L, 0.85]], cg, MAT.rafSilver, 1.15, 0.88));
  // Nose shock cone inside open circular intake
  const cone = new Mesh(new ConeGeometry(0.42, 1.4, 16).rotateX(-Math.PI / 2), MAT.radome);
  cone.position.set(0, 0, -cg - 0.15);
  g.add(cone);
  // F.6 enlarged ventral belly fuel tank
  addBox(g, 0.95, 0.62, L * 0.52, MAT.rafGrey, 0, -1.02, L * 0.44 - cg);
  addCanopy(g, cg, L * 0.27, 0.88, 0.48, 0.44, 1.55);
  // 60-degree strongly swept notched wing
  addWingPair(g, cg, L * 0.28, L * 0.64, L * 0.68, L * 0.83, 0.75, S / 2, 0.05, -0.15, 0.24, MAT.rafSilver);
  // Tall swept fin with RAF flash
  addFin(g, cg, L * 0.64, L * 0.97, L * 0.82, L * 0.98, 0.85, H * 0.68, 0.22, MAT.rafGrey, 0, 0, MAT.red);
  // Low-set all-moving tailplanes
  addTailplanes(g, tails, cg, L * 0.89, 0.72, S * 0.28, -0.35, 2.3, 0.95, 1.35, 0.16, MAT.rafSilver);
  // Over-and-under stacked twin Avon nozzles
  addNozzle(g, 0.42, 0.8, 0, 0.35, L - cg + 0.15);
  addNozzle(g, 0.42, 0.8, 0, -0.55, L - cg + 0.15);
  return { group: g, tails };
}

function buildTwinFinFighter(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const isF15 = id === 'f-15c';
  const isF14 = id === 'f-14a';
  const isMig31 = id === 'mig-31';
  const isFox = isMig31 || id === 'mig-25pd';
  const bodyMat = isF15 ? MAT.usafGrey : isF14 ? MAT.navyGrey : isFox ? MAT.sovietLightGrey : MAT.sovietBlueGrey;
  const badgeMat = isF15 || isF14 ? MAT.blue : MAT.red;

  g.add(latheFuselage([[0, 0.0], [1.4, 0.45], [3.5, 0.72], [7.0, 0.92], [L * 0.72, 0.96], [L * 0.95, 0.75]], cg, bodyMat, 0.75, isF15 || isF14 || isFox ? 1.15 : 1.0));
  const nose = new Mesh(new ConeGeometry(0.46, 2.1, 14).rotateX(-Math.PI / 2), isF15 || isF14 ? MAT.usafDark : MAT.radome);
  nose.position.set(0, 0, -cg + 0.95);
  g.add(nose);
  addCanopy(g, cg, L * 0.25, 0.72, 0.50, 0.46, isMig31 || isF14 ? 2.2 : 1.75);

  // Twin side intakes / engine nacelles
  const nacX = isF15 ? 1.05 : isFox ? 1.12 : isF14 ? 1.25 : id === 'su-27s' ? 1.15 : 0.85;
  for (const s of [-1, 1]) {
    addBox(g, 0.85, 0.88, L * 0.56, bodyMat, s * nacX, -0.08, L * 0.63 - cg);
    addBox(g, 0.76, 0.74, 0.25, MAT.dark, s * nacX, -0.08, L * 0.35 - cg);
    addNozzle(g, isFox ? 0.54 : 0.44, 0.9, s * nacX * 0.88, -0.1, L * 0.94 - cg);
  }
  // Blended LERX + wings (swept shoulder wings on F-14A, cropped delta on others)
  if (isF14) {
    addWingPair(g, cg, L * 0.42, L * 0.65, L * 0.58, L * 0.76, nacX + 0.3, S / 2, 0.14, 0.08, 0.22, bodyMat);
  } else {
    addWingPair(g, cg, L * 0.34, L * 0.74, L * 0.64, L * 0.78, nacX + 0.25, S / 2, 0.08, -0.05, 0.22, bodyMat);
  }
  // Twin vertical fins (canted outward on MiG-29/MiG-25PD/MiG-31/F-14A)
  const cant = isF15 || id === 'su-27s' ? 0 : 0.14;
  for (const s of [-1, 1]) {
    addFin(g, cg, L * 0.70, L * 0.94, L * 0.82, L * 0.95, 0.35, H * 0.66, 0.18, bodyMat, s * (nacX + 0.1), -s * cant, badgeMat);
  }
  addTailplanes(g, tails, cg, L * 0.88, nacX + 0.2, S * 0.34, -0.08, 2.4, 1.0, 1.3, 0.15, bodyMat);
  return { group: g, tails };
}

function buildSingleFinSupersonic(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const isMig21 = id === 'mig-21bis';
  const isF16 = id === 'f-16a';
  const bodyMat = isMig21 ? MAT.sovietLightGrey : isF16 ? MAT.usafGrey : MAT.rafDarkGrey;
  const badgeMat = isMig21 ? MAT.red : isF16 ? MAT.blue : MAT.yellow;

  g.add(latheFuselage([[0, 0.0], [1.2, 0.42], [3.4, 0.66], [L * 0.68, 0.72], [L * 0.95, 0.56]], cg, bodyMat, 0.92, 0.92));
  if (isMig21) {
    addBox(g, 0.88, 0.88, 0.3, MAT.dark, 0, 0, -cg + 0.2);
    const cone = new Mesh(new ConeGeometry(0.28, 0.85, 12).rotateX(-Math.PI / 2), MAT.radome);
    cone.position.set(0, 0, -cg + 0.3);
    g.add(cone);
  } else {
    const nose = new Mesh(new ConeGeometry(0.42, 1.9, 14).rotateX(-Math.PI / 2), isF16 ? MAT.usafDark : MAT.radome);
    nose.position.set(0, -0.04, -cg + 0.9);
    g.add(nose);
    if (isF16) addBox(g, 0.96, 0.52, L * 0.24, bodyMat, 0, -0.56, L * 0.34 - cg);
    else {
      for (const s of [-1, 1]) addBox(g, 0.52, 0.68, L * 0.36, bodyMat, s * 0.72, 0, L * 0.46 - cg);
    }
  }
  addCanopy(g, cg, L * 0.25, 0.64, 0.40, 0.40, isF16 ? 1.85 : 1.55);
  addNozzle(g, 0.48, 0.95, 0, 0, L * 0.96 - cg);

  if (id === 'ja-37') {
    addWingPair(g, cg, L * 0.26, L * 0.38, L * 0.34, L * 0.42, 0.66, S * 0.26, 0.32, 0.08, 0.14, bodyMat);
    addWingPair(g, cg, L * 0.42, L * 0.86, L * 0.68, L * 0.88, 0.66, S / 2, -0.08, -0.04, 0.18, bodyMat);
  } else if (isF16) {
    addWingPair(g, cg, L * 0.38, L * 0.72, L * 0.56, L * 0.72, 0.60, S / 2, 0.04, 0, 0.18, bodyMat);
    addTailplanes(g, tails, cg, L * 0.86, 0.62, S * 0.30, -0.06, 1.9, 0.8, 1.0, 0.14, bodyMat);
  } else {
    addWingPair(g, cg, L * 0.36, L * 0.76, L * 0.62, L * 0.76, 0.56, S / 2, 0, -0.04, 0.18, bodyMat);
    addTailplanes(g, tails, cg, L * 0.87, 0.58, S * 0.28, -0.08, 1.7, 0.7, 0.9, 0.14, bodyMat);
  }
  addFin(g, cg, L * 0.70, L * 0.95, L * 0.82, L * 0.95, 0.42, H * 0.66, 0.18, bodyMat, 0, 0, badgeMat);
  return { group: g, tails };
}

function buildSwingWing(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const isBackfire = id === 'tu-22m3';
  const isFlogger = id === 'mig-23mld';
  const bodyMat = isBackfire ? MAT.sovietWhite : MAT.sovietLightGrey;

  const rMax = isBackfire ? 1.55 : id === 'su-24m' ? 1.12 : 0.88;
  g.add(latheFuselage([[0, 0], [L * 0.12, rMax * 0.55], [L * 0.32, rMax * 0.92], [L * 0.72, rMax], [L * 0.96, rMax * 0.72]], cg, bodyMat, 0.86, id === 'su-24m' ? 1.25 : 1.0));
  addCanopy(g, cg, L * (isBackfire ? 0.20 : 0.24), rMax * 0.75, rMax * 0.55, rMax * 0.45, L * 0.11);

  // Box side intakes
  for (const s of [-1, 1]) {
    addBox(g, rMax * 0.72, rMax * 0.85, L * 0.46, bodyMat, s * rMax * 1.05, 0, L * 0.56 - cg);
    addBox(g, rMax * 0.64, rMax * 0.76, 0.25, MAT.dark, s * rMax * 1.05, 0, L * 0.33 - cg);
  }
  // Swept variable-geometry wings (mid-sweep combat silhouette)
  addWingPair(g, cg, L * 0.36, L * 0.64, L * 0.62, L * 0.73, rMax * 0.95, S / 2, rMax * 0.35, rMax * 0.22, isBackfire ? 0.38 : 0.22, bodyMat);
  // Tall single swept vertical fin
  addFin(g, cg, L * 0.66, L * 0.96, L * 0.84, L * 0.98, rMax * 0.65, H * 0.68, isBackfire ? 0.32 : 0.20, bodyMat, 0, 0, MAT.red);
  if (isFlogger) {
    // Ventral folding strake on MiG-23
    addFin(g, cg, L * 0.72, L * 0.93, L * 0.78, L * 0.92, -rMax * 0.7, -rMax * 1.45, 0.12, bodyMat);
  }
  addTailplanes(g, tails, cg, L * 0.88, rMax * 0.85, S * 0.27, 0, L * 0.14, L * 0.06, L * 0.08, 0.16, bodyMat);
  if (isFlogger) {
    addNozzle(g, 0.48, 0.85, 0, 0, L * 0.97 - cg);
  } else {
    const nx = isBackfire ? 1.05 : 0.68;
    for (const s of [-1, 1]) addNozzle(g, isBackfire ? 0.68 : 0.40, 0.9, s * nx, -0.08, L * 0.97 - cg);
  }
  return { group: g, tails };
}

function buildSubsonicJet(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.48;
  const isHarrier = id === 'sea-harrier';
  const isYak = id === 'yak-38';
  const isSu25 = id === 'su-25';
  const bodyMat = isHarrier ? MAT.navyGrey : isYak ? MAT.sovietNavyBlue : isSu25 ? MAT.sovietCamo : MAT.sovietLightGrey;
  const badgeMat = isHarrier ? MAT.blue : MAT.red;

  const rMax = id === 'tu-16k' ? 1.55 : 0.78;
  g.add(latheFuselage([[0, 0], [L * 0.10, rMax * 0.58], [L * 0.30, rMax * 0.95], [L * 0.72, rMax], [L * 0.98, rMax * 0.42]], cg, bodyMat, 0.95, 0.95));
  addCanopy(g, cg, L * 0.22, rMax * 0.78, rMax * 0.48, rMax * 0.42, L * 0.10);

  if (isSu25) {
    // Straight tapered shoulder wings + twin fuselage-side engine pods
    addWingPair(g, cg, L * 0.36, L * 0.58, L * 0.44, L * 0.56, rMax * 0.9, S / 2, 0.35, 0.15, 0.22, bodyMat);
    for (const s of [-1, 1]) addJetPod(g, s * 1.05, -0.1, L * 0.55 - cg, 4.4, 0.42, MAT.sovietLightGrey);
  } else if (id === 'tu-16k') {
    // Twin wing-root turbojets + long swept wings
    addWingPair(g, cg, L * 0.32, L * 0.56, L * 0.58, L * 0.68, rMax * 0.95, S / 2, 0.2, -0.2, 0.35, bodyMat);
    for (const s of [-1, 1]) addJetPod(g, s * 2.2, 0.0, L * 0.46 - cg, 9.5, 0.85, MAT.sovietWhite);
  } else {
    // Sea Harrier / Yak-38: bulged side intakes + high anhedral swept wing
    for (const s of [-1, 1]) addBox(g, 0.58, 0.82, L * 0.28, bodyMat, s * (rMax + 0.18), 0, L * 0.40 - cg);
    addWingPair(g, cg, L * 0.34, L * 0.58, L * 0.54, L * 0.66, rMax * 0.9, S / 2, 0.42, isHarrier ? -0.35 : 0.1, 0.20, bodyMat);
  }

  addFin(g, cg, L * 0.72, L * 0.96, L * 0.84, L * 0.98, rMax * 0.5, H * 0.66, 0.18, bodyMat, 0, 0, badgeMat);
  addTailplanes(g, tails, cg, L * 0.88, rMax * 0.5, S * 0.28, 0.1, L * 0.12, L * 0.06, L * 0.06, 0.14, bodyMat);
  return { group: g, tails };
}

function buildHeavyTransportOrAwacs(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.46;
  const isNato = id === 'c-130h' || id === 'c-141b' || id === 'vc10-c1' || id === 'e-3a' || id === 'p-3c';
  const isTurboprop = id === 'c-130h' || id === 'p-3c' || id === 'tu-95' || id === 'an-12' || id === 'an-22';
  const isTTail = id === 'c-141b' || id === 'il-76md' || id === 'a-50' || id === 'vc10-c1';
  const isAwacs = id === 'e-3a' || id === 'a-50';
  const isHighWing = id === 'c-130h' || id === 'c-141b' || id === 'il-76md' || id === 'a-50' || id === 'an-12' || id === 'an-22';

  const bodyMat = isNato ? (id === 'c-130h' ? MAT.rafCamoGreen : id === 'e-3a' || id === 'vc10-c1' ? MAT.usafWhite : MAT.usafGrey) : MAT.sovietLightGrey;
  const badgeMat = isNato ? MAT.blue : MAT.red;
  const rFus = id === 'an-22' ? 2.9 : id === 'il-76md' || id === 'a-50' || id === 'c-141b' ? 2.4 : id === 'tu-95' ? 1.55 : 2.05;

  g.add(latheFuselage([
    [0, 0], [L * 0.04, rFus * 0.55], [L * 0.11, rFus * 0.92], [L * 0.22, rFus],
    [L * 0.72, rFus], [L * 0.88, rFus * 0.65], [L, rFus * 0.18],
  ], cg, bodyMat, 1.02, 0.98));

  // Flight deck windscreen band
  addBox(g, rFus * 1.25, rFus * 0.36, 1.2, MAT.glass, 0, rFus * 0.42, L * 0.08 - cg);

  const wingUp = isHighWing ? rFus * 0.82 : -rFus * 0.35;
  const swept = !isTurboprop || id === 'tu-95';
  addWingPair(
    g, cg,
    L * 0.34, L * 0.54,
    L * (swept ? 0.58 : 0.39), L * (swept ? 0.67 : 0.49),
    rFus * 0.75, S / 2,
    wingUp, wingUp + (isHighWing ? -0.45 : 0.75),
    0.45, bodyMat,
  );

  // Engines (4x turboprop, 4x underwing pods, or VC10 4x rear-mounted pods)
  if (isTurboprop) {
    const contra = id === 'tu-95' || id === 'an-22';
    const propR = contra ? 2.85 : 2.05;
    const ys = [S * 0.16, S * 0.31];
    for (const s of [-1, 1]) {
      ys.forEach((y, idx) => {
        const zOff = (swept ? idx * 2.8 : 0) + L * 0.38 - cg;
        addPropNacelle(g, s * y, wingUp - 0.15, zOff, contra ? 6.5 : 4.2, contra ? 0.62 : 0.48, propR, bodyMat, contra);
      });
    }
  } else if (id === 'vc10-c1') {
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

  // Tail geometry (T-tail, An-22 twin endplates, or standard fin)
  const finTop = H * 0.72;
  if (id === 'an-22') {
    // An-22 iconic twin oval vertical fins on horizontal stabilizer tips
    addTailplanes(g, tails, cg, L * 0.90, rFus * 0.4, S * 0.20, rFus * 0.45, 5.2, 4.2, 1.2, 0.32, bodyMat);
    for (const s of [-1, 1]) {
      addFin(g, cg, L * 0.85, L * 0.98, L * 0.89, L * 0.99, rFus * 0.1, finTop * 0.82, 0.30, bodyMat, s * S * 0.20, 0, badgeMat);
    }
  } else {
    addFin(g, cg, L * 0.76, L * 0.97, L * 0.86, L * 0.99, rFus * 0.65, finTop, 0.36, bodyMat, 0, 0, badgeMat);
    const tailUp = isTTail ? finTop - 0.3 : rFus * 0.25;
    addTailplanes(g, tails, cg, L * (isTTail ? 0.93 : 0.90), isTTail ? 0.2 : rFus * 0.45, S * 0.20, tailUp, 4.4, 2.0, 2.2, 0.24, bodyMat);
  }

  // P-3C magnetic anomaly detector (MAD) tail stinger boom
  if (id === 'p-3c') {
    const mad = new Mesh(new CylinderGeometry(0.12, 0.28, 4.2, 10).rotateX(Math.PI / 2), MAT.usafDark);
    mad.position.set(0, 0.1, L - cg + 1.8);
    g.add(mad);
  }

  if (isAwacs) addAwacsDome(g, cg, L * 0.62, rFus, 4.55);
  return { group: g, tails };
}

function buildHelicopter(id: string, L: number, S: number, H: number): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const cg = L * 0.44;
  const isHind = id === 'mi-24v';
  const isKa27 = id === 'ka-27';
  const isNato = id === 'hh-3e';
  const bodyMat = isNato ? MAT.rafCamoGreen : isKa27 ? MAT.sovietNavyBlue : MAT.sovietCamo;

  // Cabin fuselage pod
  const cabLen = isKa27 ? L * 0.68 : L * 0.50;
  g.add(latheFuselage([
    [0, 0], [cabLen * 0.14, 0.85], [cabLen * 0.35, 1.35], [cabLen * 0.78, 1.35], [cabLen, 0.75],
  ], cg, bodyMat, isHind ? 0.95 : 1.15, isHind ? 0.78 : 1.05));
  addCanopy(g, cg, cabLen * 0.22, 0.75, 0.75, 0.65, 1.45);
  if (isHind) {
    // Hind tandem stepped canopy + stub weapon wings
    addCanopy(g, cg, cabLen * 0.42, 1.08, 0.65, 0.55, 1.1);
    addWingPair(g, cg, cabLen * 0.48, cabLen * 0.74, cabLen * 0.55, cabLen * 0.72, 0.9, 3.25, 0.35, -0.25, 0.18, bodyMat);
  }

  // Tail boom
  const boomLen = L - cabLen * 0.85;
  const boom = new Mesh(new CylinderGeometry(0.28, 0.62, boomLen, 10).rotateX(Math.PI / 2), bodyMat);
  boom.position.set(0, 0.55, cabLen * 0.85 + boomLen * 0.5 - cg);
  g.add(boom);

  // Tail fins / tail rotor
  if (isKa27) {
    addTailplanes(g, tails, cg, L * 0.90, 0.3, 1.8, 0.65, 1.2, 1.0, 0.1, 0.12, bodyMat);
    for (const s of [-1, 1]) addFin(g, cg, L * 0.84, L * 0.96, L * 0.87, L * 0.97, 0.15, 1.85, 0.12, bodyMat, s * 1.75, 0, MAT.red);
  } else {
    addFin(g, cg, L * 0.88, L * 0.98, L * 0.93, L * 1.0, 0.55, H * 0.55, 0.15, bodyMat, 0, 0, isNato ? MAT.blue : MAT.red);
    const tailRotor = new Mesh(new CylinderGeometry(1.5, 1.5, 0.04, 16).rotateZ(Math.PI / 2), MAT.rotorDisc);
    tailRotor.position.set(0.35, H * 0.48, L * 0.95 - cg);
    g.add(tailRotor);
  }

  // Main rotor mast & disc(s)
  const rotorY = H * 0.42;
  const mast = new Mesh(new CylinderGeometry(0.18, 0.24, 1.4, 10), MAT.dark);
  mast.position.set(0, rotorY - 0.5, cabLen * 0.52 - cg);
  g.add(mast);
  const rotor = new Mesh(new CylinderGeometry(S / 2, S / 2, 0.05, 28), MAT.rotorDisc);
  rotor.position.set(0, rotorY, cabLen * 0.52 - cg);
  g.add(rotor);
  // Visible crossed rotor blades
  addBox(g, S, 0.06, 0.42, MAT.dark, 0, rotorY + 0.04, cabLen * 0.52 - cg);
  addBox(g, 0.42, 0.06, S, MAT.dark, 0, rotorY + 0.04, cabLen * 0.52 - cg);
  if (isKa27) {
    // Coaxial upper counter-rotating rotor
    const rotor2 = new Mesh(new CylinderGeometry(S / 2, S / 2, 0.05, 28), MAT.rotorDisc);
    rotor2.position.set(0, rotorY + 0.85, cabLen * 0.52 - cg);
    g.add(rotor2);
    addBox(g, S, 0.06, 0.42, MAT.dark, 0, rotorY + 0.89, cabLen * 0.52 - cg);
  }

  return { group: g, tails };
}

/**
 * Build a recognizable procedural 3D airframe for any aircraft id in content/aircraft/.
 * Uses `spec.geometry` dimensions when supplied (or published fallback dimensions for target-only lookup).
 */
export function buildSimpleAircraftMesh(aircraftId: string, spec?: Pick<AircraftSpec, 'geometry'> & Partial<Pick<AircraftSpec, 'visual'>>): ProceduralAirframe | null {
  // "mig-29.procedural" in the aircraft file names the shape to use, so a mod can borrow one of ours at its own size.
  const id = /^(.+)\.procedural$/.exec(spec?.visual?.model ?? '')?.[1] ?? aircraftId;
  const L = spec?.geometry.lengthM ?? FALLBACK_DIMS[id]?.[0];
  const S = spec?.geometry.spanM ?? FALLBACK_DIMS[id]?.[1];
  const H = spec?.geometry.heightM ?? FALLBACK_DIMS[id]?.[2];
  if (!L || !S || !H) return null;

  if (id === 'f-4j') return buildF4jPhantom();
  if (id === 'lightning-f6' || id === 'tsr2') return buildLightning(L, S, H);
  if (id === 'f-15c' || id === 'f-14a' || id === 'su-27s' || id === 'mig-29' || id === 'mig-25pd' || id === 'mig-31') return buildTwinFinFighter(id, L, S, H);
  if (id === 'mig-21bis' || id === 'f-16a' || id === 'ja-37') return buildSingleFinSupersonic(id, L, S, H);
  if (id === 'tu-22m3' || id === 'su-24m' || id === 'mig-23mld') return buildSwingWing(id, L, S, H);
  if (id === 'sea-harrier' || id === 'yak-38' || id === 'su-25' || id === 'tu-16k') return buildSubsonicJet(id, L, S, H);
  if (id === 'c-130h' || id === 'c-141b' || id === 'vc10-c1' || id === 'e-3a' || id === 'p-3c' || id === 'tu-95' || id === 'il-76md' || id === 'an-12' || id === 'an-22' || id === 'a-50') {
    return buildHeavyTransportOrAwacs(id, L, S, H);
  }
  if (id === 'hh-3e' || id === 'mi-24v' || id === 'mi-8' || id === 'ka-27') return buildHelicopter(id, L, S, H);
  return null;
}

/** Published [lengthM, spanM, heightM] for target-only callers that do not pass an AircraftSpec. */
const FALLBACK_DIMS: Record<string, [number, number, number]> = {
  'lightning-f6': [16.84, 10.62, 5.97],
  'tsr2': [27.13, 11.27, 6.31],
  'f-4j': [17.76, 11.71, 5.02],
  'f-15c': [19.43, 13.05, 5.63],
  'sea-harrier': [14.50, 7.70, 3.71],
  'c-130h': [29.79, 40.41, 11.66],
  'c-141b': [51.29, 48.74, 11.96],
  'vc10-c1': [48.36, 44.55, 12.04],
  'e-3a': [46.61, 44.42, 12.60],
  'p-3c': [35.61, 30.37, 10.27],
  'hh-3e': [22.25, 18.90, 5.51],
  'tu-95': [46.20, 50.10, 12.12],
  'tu-22m3': [42.46, 34.28, 11.05],
  'tu-16k': [34.80, 32.99, 10.36],
  'su-27s': [21.94, 14.70, 5.92],
  'mig-29': [17.32, 11.36, 4.73],
  'mig-25pd': [23.82, 14.01, 6.10],
  'mig-31': [22.69, 13.46, 6.15],
  'mig-23mld': [16.71, 13.97, 4.82],
  'mig-21bis': [14.70, 7.15, 4.12],
  'f-16a': [15.06, 9.96, 4.88],
  'ja-37': [16.40, 10.60, 5.90],
  'f-14a': [19.10, 19.55, 4.88],
  'yak-38': [16.37, 7.32, 4.25],
  'su-24m': [22.53, 17.64, 6.19],
  'su-25': [15.53, 14.36, 4.80],
  'il-76md': [46.59, 50.50, 14.76],
  'an-12': [33.10, 38.00, 10.53],
  'an-22': [57.92, 64.40, 12.53],
  'a-50': [46.59, 50.50, 14.76],
  'mi-24v': [17.50, 17.30, 6.50],
  'mi-8': [18.17, 21.29, 5.65],
  'ka-27': [11.30, 15.90, 5.40],
};
