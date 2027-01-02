import { weaponLibrary, weaponModelUrls } from '../data/weapons';
import {
  Box3, BoxGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, LatheGeometry, Mesh,
  MeshStandardMaterial, Shape, SphereGeometry, Vector2, Vector3, type Material, type Object3D,
} from 'three';
import { loadBinary } from '../data/binary';
import { NATO_SAM_CATALOG, SAM_CATALOG } from '../sim';
import { allRegisteredLaunchers } from '../sim/weaponRegistry';
import { loadUnitModel, loadUnitModels, makeStandingModel, makeUnitModel, parseModel, setUnitModelUrl, type UnitMarker } from './unitModels';

// 100% Original Procedural PBR 3D Weapon & Pod Models (plus optional .glb loader if any original .glb exists).
// Model axes: nose along -z, x right, y up, origin at the middle of the store's length (z ∈ [-L/2, +L/2]).
//
// Dedicated original procedural silhouettes for every primary Cold War UK/NATO store:
//   - sea-eagle:       BAe Sea Eagle anti-ship missile (ventral TRI-60 turbojet scoop, swept cruciform wings)
//   - agm-65d:         AGM-65D Maverick (IIR glass seeker dome, 4 long-chord delta wings)
//   - mc-1000:         UK 1000 lb MC Mk 10 iron bomb (RAF dark olive, yellow band, ballistic tail drum)
//   - paveway-ii-1000: UK/US 1000 lb Paveway II LGB (gimbaled laser seeker, 4 canards, folding tail wings)
//   - bl755:           Hunting BL755 cluster dispenser (blunt nose, double yellow/black bands, braced tail)
//   - tiald:           GEC-Marconi TIALD targeting pod (gimbaled spherical FLIR/laser turret nose + lenses)
//   - sky-shadow:      Marconi Sky Shadow ECM jammer pod (chamfered body, dark fore/aft radomes, ram-air scoop)
//   - pave-spike:      AN/ASQ-153 Pave Spike laser pod (slender body + glazed optical dome)
//   - skyflash:        BAe Sky Flash / AIM-7 BVR radar missile (white body, large mid-body cropped deltas)
//   - alarm:           BAe ALARM anti-radiation missile (slender white ARM, pointed dark RF radome)


const templates = new Map<string, Object3D>();

const pbr = (color: string, roughness: number, metalness: number) =>
  new MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.85 });

const WMAT = {
  white: pbr('#dde2e6', 0.38, 0.14),
  lightGrey: pbr('#aeb5bc', 0.44, 0.22),
  tacGrey: pbr('#646c73', 0.52, 0.26),
  darkGrey: pbr('#353a40', 0.50, 0.42),
  rafOlive: pbr('#4e583b', 0.62, 0.16),
  mavOlive: pbr('#3f4636', 0.58, 0.20),
  radome: pbr('#1c2024', 0.44, 0.18),
  yellow: pbr('#d9b72e', 0.46, 0.12),
  brown: pbr('#6d472c', 0.55, 0.12),
  metal: pbr('#5b5f63', 0.34, 0.72),
  glass: new MeshStandardMaterial({ color: '#13212c', roughness: 0.08, metalness: 0.35, envMapIntensity: 1.5 }),
  irLens: new MeshStandardMaterial({ color: '#6b3e18', roughness: 0.10, metalness: 0.45, envMapIntensity: 1.4 }),
  finWhite: new MeshStandardMaterial({ color: '#cfd5da', roughness: 0.42, metalness: 0.20, side: DoubleSide }),
  finDark: new MeshStandardMaterial({ color: '#2b2f34', roughness: 0.48, metalness: 0.38, side: DoubleSide }),
  finOlive: new MeshStandardMaterial({ color: '#454d36', roughness: 0.58, metalness: 0.20, side: DoubleSide }),
};

/** Build a lathed body along -z from `profile` = [distFromNoseM, radiusM][], centered at mid-length L/2. */
function latheBody(profile: Array<[number, number]>, L: number, mat: Material, segs = 20): Mesh {
  const pts = profile.map(([d, r]) => new Vector2(r, L / 2 - d));
  const geo = new LatheGeometry(pts, segs);
  geo.rotateX(-Math.PI / 2); // +y -> -z (nose forward)
  return new Mesh(geo, mat);
}

/** Paint band ring around a cylindrical body at distance `dFromNose` (m). */
function addBand(g: Group, L: number, R: number, dFromNose: number, width: number, mat: Material): void {
  const m = new Mesh(new CylinderGeometry(R * 1.015, R * 1.015, width, 20, 1, true).rotateX(Math.PI / 2), mat);
  m.position.z = dFromNose - L / 2;
  g.add(m);
}

/** Add 4 cruciform swept fins from 2D `(distFromNose, radiusFromAxis)` polygon points. */
function addCruciformFins(
  g: Group,
  L: number,
  pts: Array<[number, number]>,
  thickness: number,
  mat: Material,
  rollOffsetRad = Math.PI / 4,
): void {
  const shape = new Shape();
  pts.forEach(([d, r], i) => {
    const z = d - L / 2; // nose is -L/2, tail is +L/2
    if (i === 0) shape.moveTo(z, r);
    else shape.lineTo(z, r);
  });
  shape.closePath();
  const geo = new ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.translate(0, 0, -thickness / 2);
  // Shape x (z-along-body) -> model +z, shape y (radial out) -> model +y
  geo.rotateY(-Math.PI / 2);
  for (let k = 0; k < 4; k++) {
    const fin = new Mesh(geo, mat);
    fin.rotation.z = rollOffsetRad + (k * Math.PI) / 2;
    g.add(fin);
  }
}

/** BAe Sea Eagle (4.14 m) — UK sea-skimming anti-ship missile with ventral TRI-60 turbojet intake scoop. */
function makeSeaEagle(L = 4.14): Group {
  const g = new Group();
  const R = 0.20;
  // Pointed radar ogive nosecone + white cylindrical body + tapered tail exhaust
  g.add(latheBody([
    [0, 0.004], [0.16, 0.07], [0.42, 0.145], [0.76, R],
    [L - 0.35, R], [L - 0.10, R * 0.78], [L, R * 0.62],
  ], L, WMAT.white));
  // Dark radar nose tip & yellow HE warhead band
  g.add(latheBody([[0, 0.004], [0.14, 0.068], [0.30, 0.12]], L, WMAT.radome));
  addBand(g, L, R, 1.05, 0.14, WMAT.yellow);
  addBand(g, L, R, 2.35, 0.10, WMAT.darkGrey);
  // Iconic ventral TRI-60 turbojet chin intake scoop
  const scoop = new Mesh(new BoxGeometry(0.18, 0.15, 0.78), WMAT.lightGrey);
  scoop.position.set(0, -R - 0.04, 0.35);
  g.add(scoop);
  const inlet = new Mesh(new BoxGeometry(0.15, 0.11, 0.06), WMAT.radome);
  inlet.position.set(0, -R - 0.04, -0.05);
  g.add(inlet);
  // 4 large swept cruciform delta mid-body wings (span ~1.20 m)
  addCruciformFins(g, L, [
    [1.65, R * 0.85], [2.42, 0.60], [2.72, 0.60], [2.78, R * 0.85],
  ], 0.018, WMAT.finWhite, Math.PI / 4);
  // 4 rear cruciform control tail fins (span ~0.92 m)
  addCruciformFins(g, L, [
    [L - 0.56, R * 0.82], [L - 0.26, 0.46], [L - 0.05, 0.46], [L - 0.04, R * 0.72],
  ], 0.015, WMAT.finDark, Math.PI / 4);
  // Dark turbojet exhaust nozzle
  const noz = new Mesh(new CylinderGeometry(0.11, 0.12, 0.14, 14).rotateX(Math.PI / 2), WMAT.metal);
  noz.position.z = L / 2 + 0.04;
  g.add(noz);
  return g;
}

/** AGM-65D Maverick (2.49 m) — Imaging-IR tactical missile with glass seeker dome & long-chord delta wings. */
function makeAgm65Maverick(L = 2.49): Group {
  const g = new Group();
  const R = 0.152;
  // Rounded dark-amber IIR seeker dome
  const dome = new Mesh(new SphereGeometry(R * 0.96, 18, 12), WMAT.irLens);
  dome.scale.set(1, 1, 1.15);
  dome.position.z = -L / 2 + R * 1.15;
  g.add(dome);
  // Tactical olive-grey cylindrical fuselage
  g.add(latheBody([
    [R * 1.15, R * 0.97], [0.28, R], [L - 0.18, R], [L, R * 0.72],
  ], L, WMAT.mavOlive));
  addBand(g, L, R, 0.62, 0.09, WMAT.yellow);
  addBand(g, L, R, 1.50, 0.08, WMAT.brown);
  // Signature 4 long-chord low-aspect-ratio delta wings (running almost half the fuselage!)
  addCruciformFins(g, L, [
    [0.64, R * 0.88], [1.82, 0.36], [1.96, 0.36], [1.96, R * 0.88],
  ], 0.016, WMAT.finOlive, Math.PI / 4);
  // 4 small aft steering fins
  addCruciformFins(g, L, [
    [L - 0.36, R * 0.82], [L - 0.16, 0.34], [L - 0.04, 0.34], [L - 0.04, R * 0.72],
  ], 0.014, WMAT.finDark, Math.PI / 4);
  return g;
}

/** UK 1000 lb MC Mk 10 Bomb (2.74 m) — RAF dark-olive bomb with yellow HE band & ballistic tail drum. */
function makeUkMc1000(L = 2.74): Group {
  const g = new Group();
  const R = 0.21;
  g.add(latheBody([
    [0, 0.02], [0.12, 0.09], [0.35, 0.175], [0.65, R],
    [1.62, R], [2.05, R * 0.74], [2.35, R * 0.42], [L, R * 0.36],
  ], L, WMAT.rafOlive));
  // Nose fuze spinner
  const fuze = new Mesh(new CylinderGeometry(0.032, 0.04, 0.10, 10).rotateX(Math.PI / 2), WMAT.metal);
  fuze.position.z = -L / 2 - 0.03;
  g.add(fuze);
  addBand(g, L, R, 0.56, 0.11, WMAT.yellow);
  // RAF Mk 10 cylindrical tail stabilizer drum + 4 cruciform fins
  const drum = new Mesh(new CylinderGeometry(R * 1.18, R * 1.18, 0.42, 18, 1, true).rotateX(Math.PI / 2), WMAT.rafOlive);
  drum.position.z = L / 2 - 0.24;
  g.add(drum);
  addCruciformFins(g, L, [
    [L - 0.56, R * 0.36], [L - 0.44, R * 1.18], [L - 0.04, R * 1.18], [L - 0.04, R * 0.36],
  ], 0.014, WMAT.finOlive, Math.PI / 4);
  return g;
}

/** Paveway II 1000 lb Laser-Guided Bomb (3.30 m) — gimbaled nose seeker, 4 canards & folding rear wings. */
function makePavewayII(L = 3.30): Group {
  const g = new Group();
  const R = 0.21;
  // Gimbaled nose laser seeker birdie + glass eye
  const eye = new Mesh(new SphereGeometry(0.068, 14, 10), WMAT.glass);
  eye.position.z = -L / 2 + 0.06;
  g.add(eye);
  g.add(latheBody([
    [0.06, 0.068], [0.22, 0.085], [0.36, 0.11], [0.68, 0.115],
    [0.86, 0.17], [1.10, R], [2.10, R], [2.52, R * 0.68], [L, R * 0.42],
  ], L, WMAT.rafOlive));
  addBand(g, L, R, 1.18, 0.11, WMAT.yellow);
  // 4 forward cruciform Paveway II canards on CCG neck
  addCruciformFins(g, L, [
    [0.42, 0.10], [0.60, 0.36], [0.76, 0.36], [0.76, 0.10],
  ], 0.014, WMAT.finDark, 0);
  // 4 large swept rear folding airfoil fins
  addCruciformFins(g, L, [
    [L - 0.65, R * 0.44], [L - 0.24, 0.58], [L - 0.04, 0.58], [L - 0.04, R * 0.42],
  ], 0.016, WMAT.finOlive, Math.PI / 4);
  return g;
}

/** Hunting BL755 Cluster Bomb (2.45 m) — blunt canister with double yellow/black markings & braced tail. */
function makeBl755(L = 2.45): Group {
  const g = new Group();
  const R = 0.21;
  g.add(latheBody([
    [0, 0.07], [0.16, 0.155], [0.34, R], [L - 0.48, R], [L - 0.12, R * 0.55], [L, R * 0.45],
  ], L, WMAT.rafOlive));
  addBand(g, L, R, 0.46, 0.10, WMAT.yellow);
  addBand(g, L, R, 0.60, 0.07, WMAT.radome);
  addBand(g, L, R, 0.72, 0.10, WMAT.yellow);
  addCruciformFins(g, L, [
    [L - 0.52, R * 0.5], [L - 0.36, 0.42], [L - 0.04, 0.42], [L - 0.04, R * 0.44],
  ], 0.014, WMAT.finOlive, Math.PI / 4);
  return g;
}

/** GEC-Marconi TIALD Targeting Pod (2.90 m) — gimbaled spherical FLIR/laser turret nose with dual lenses. */
function makeTialdPod(L = 2.90): Group {
  const g = new Group();
  const R = 0.155;
  // Rotating spherical sensor ball turret at the nose
  const turret = new Mesh(new SphereGeometry(R * 0.96, 18, 14), WMAT.darkGrey);
  turret.position.z = -L / 2 + R;
  g.add(turret);
  // Dual forward optical laser & FLIR lens windows
  const lensA = new Mesh(new CylinderGeometry(0.055, 0.055, 0.04, 12).rotateX(Math.PI / 2), WMAT.glass);
  lensA.position.set(-0.045, -0.02, -L / 2 + 0.02);
  const lensB = new Mesh(new CylinderGeometry(0.045, 0.045, 0.04, 12).rotateX(Math.PI / 2), WMAT.irLens);
  lensB.position.set(0.055, 0.01, -L / 2 + 0.03);
  g.add(lensA, lensB);
  // Tactical grey cylindrical body + tapered tailcone
  g.add(latheBody([
    [R * 1.4, R], [L - 0.42, R], [L, R * 0.32],
  ], L, WMAT.tacGrey));
  // Dorsal strongback mounting spine & environmental cooling scoop
  const spine = new Mesh(new BoxGeometry(0.11, 0.09, L * 0.64), WMAT.darkGrey);
  spine.position.set(0, R + 0.03, 0.05);
  const scoop = new Mesh(new BoxGeometry(0.09, 0.08, 0.42), WMAT.lightGrey);
  scoop.position.set(R + 0.02, -0.02, -0.35);
  g.add(spine, scoop);
  return g;
}

/** Marconi Sky Shadow ECM Jammer Pod (3.35 m) — chamfered pod with dark fore/aft dielectric radomes & ram-air scoop. */
function makeSkyShadowPod(L = 3.35): Group {
  const g = new Group();
  const R = 0.19;
  // Main electronics fuselage + distinctive dark dielectric nose & tail radome fairings
  g.add(latheBody([
    [0, 0.015], [0.22, 0.12], [0.52, R],
  ], L, WMAT.radome));
  g.add(latheBody([
    [0.52, R], [L - 0.56, R],
  ], L, WMAT.tacGrey));
  g.add(latheBody([
    [L - 0.56, R], [L - 0.24, 0.125], [L, 0.02],
  ], L, WMAT.radome));
  // Side fairing rails giving Sky Shadow its unmistakable squared-off profile
  for (const s of [-1, 1]) {
    const rail = new Mesh(new BoxGeometry(0.06, 0.22, L * 0.62), WMAT.darkGrey);
    rail.position.set(s * (R - 0.01), 0, 0);
    g.add(rail);
  }
  // Dorsal ram-air cooling intake scoop + twin ventral jammer blade antennas
  const scoop = new Mesh(new BoxGeometry(0.14, 0.10, 0.62), WMAT.lightGrey);
  scoop.position.set(0, R + 0.03, -0.45);
  const blade1 = new Mesh(new BoxGeometry(0.02, 0.18, 0.24), WMAT.radome);
  blade1.position.set(0, -R - 0.07, -0.45);
  const blade2 = new Mesh(new BoxGeometry(0.02, 0.18, 0.24), WMAT.radome);
  blade2.position.set(0, -R - 0.07, 0.55);
  g.add(scoop, blade1, blade2);
  return g;
}

/** AN/ASQ-153 Pave Spike Pod (3.66 m) — slender USAF white/grey laser designator pod. */
function makePaveSpikePod(L = 3.66): Group {
  const g = new Group();
  const R = 0.13;
  const dome = new Mesh(new SphereGeometry(R * 0.96, 16, 12), WMAT.glass);
  dome.position.z = -L / 2 + R;
  g.add(dome);
  g.add(latheBody([[R, R], [L - 0.45, R], [L, R * 0.35]], L, WMAT.lightGrey));
  addBand(g, L, R, 0.42, 0.12, WMAT.darkGrey);
  return g;
}

/** BAe Sky Flash / AIM-7 Sparrow (3.66 m) — medium-range SARH BVR radar missile. */
function makeSkyflash(L = 3.66): Group {
  const g = new Group();
  const R = 0.102;
  g.add(latheBody([
    [0, 0.004], [0.22, 0.058], [0.54, R], [L - 0.14, R], [L, R * 0.78],
  ], L, WMAT.white));
  g.add(latheBody([[0, 0.004], [0.16, 0.046], [0.36, 0.082]], L, WMAT.radome));
  addBand(g, L, R, 1.15, 0.10, WMAT.yellow);
  addBand(g, L, R, 2.35, 0.10, WMAT.brown);
  // 4 large mid-body cropped delta wings (span ~1.02 m)
  addCruciformFins(g, L, [
    [1.38, R * 0.85], [1.96, 0.51], [2.16, 0.51], [2.22, R * 0.85],
  ], 0.012, WMAT.finWhite, Math.PI / 4);
  // 4 rear cruciform tail fins (span ~0.81 m)
  addCruciformFins(g, L, [
    [L - 0.52, R * 0.85], [L - 0.18, 0.40], [L - 0.03, 0.40], [L - 0.03, R * 0.78],
  ], 0.011, WMAT.finDark, Math.PI / 4);
  return g;
}

/** BAe ALARM (4.24 m) — UK Air-Launched Anti-Radiation Missile. */
function makeAlarmArm(L = 4.24): Group {
  const g = new Group();
  const R = 0.115;
  g.add(latheBody([
    [0, 0.004], [0.24, 0.064], [0.58, R], [L - 0.15, R], [L, R * 0.76],
  ], L, WMAT.white));
  g.add(latheBody([[0, 0.004], [0.20, 0.056], [0.42, 0.095]], L, WMAT.radome));
  addBand(g, L, R, 1.20, 0.12, WMAT.yellow);
  addCruciformFins(g, L, [
    [1.70, R * 0.85], [2.30, 0.365], [2.62, 0.365], [2.68, R * 0.85],
  ], 0.013, WMAT.finWhite, Math.PI / 4);
  addCruciformFins(g, L, [
    [L - 0.46, R * 0.82], [L - 0.18, 0.31], [L - 0.03, 0.31], [L - 0.03, R * 0.76],
  ], 0.012, WMAT.finDark, Math.PI / 4);
  return g;
}

/** The game's own weapon drawings. A weapon file names one under "looks.shape"; the length is the weapon's own. */
const SHAPES: Record<string, (lengthM?: number) => Group> = {
  'sea-eagle': makeSeaEagle,
  maverick: makeAgm65Maverick,
  'bomb-1000lb': makeUkMc1000,
  paveway: makePavewayII,
  bl755: makeBl755,
  'targeting-pod': makeTialdPod,
  'jammer-pod': makeSkyShadowPod,
  'pave-spike': makePaveSpikePod,
  sparrow: makeSkyflash,
  alarm: makeAlarmArm,
};

/** Reads the models that the weapon, rack and missile files name, once at the start. What has none keeps its drawing. */
export async function preloadWeaponModels(maxAnisotropy = 4): Promise<void> {
  await Promise.all([...weaponModelUrls()].map(async ([id, url]) => {
    setUnitModelUrl('weapons', id, url);
    if (await loadUnitModel('weapons', id)) return;
    // Not one of our own Blender files (a mod's): one plain model, drawn at the weapon's length.
    try {
      const gltf = await parseModel(await loadBinary(url, `weapon 3D model (${id})`));
      gltf.scene.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const mat = m.material as MeshStandardMaterial;
        if (mat.map) mat.map.anisotropy = maxAnisotropy;
        mat.roughness = Math.max(mat.roughness ?? 0.55, 0.45);
        mat.needsUpdate = true;
      });
      templates.set(id, gltf.scene);
    } catch (err) {
      console.warn(`Could not load 3D weapon model for "${id}":`, err);
    }
  }));
  const rails = new Set([...weaponLibrary().values()].flatMap((w) => w.looks?.rail ?? []));
  const sams = new Set([...Object.values(SAM_CATALOG), ...Object.values(NATO_SAM_CATALOG)].flatMap((s) => s.looks?.model ?? []));
  await loadUnitModels([
    ...[...allRegisteredLaunchers()].filter((r) => r.looks?.model).map((r) => ['launchers', r.id] as const),
    ...[...rails].map((id) => ['launchers', id] as const),
    ...[...sams].map((id) => ['sams', id] as const),
  ]);
}

/** One of our Blender models, choosing its version by distance; null if there is none. `flying`: fins and tail brakes open. */
export function weaponFileModel(kind: 'weapons' | 'launchers' | 'sams', id: string, flying = false): Object3D | null {
  const m = makeStandingModel(kind, id, false);
  if (!m) return null;
  m.name = 'model'; // one object of its own: joinParts leaves it whole
  openParts(m, flying);
  return m;
}

/** Shows the folded or the open fins of a model that has both. */
export function openParts(model: Object3D, open: boolean): void {
  model.traverse((o) => {
    if (o.name === 'deployed') o.visible = open;
    else if (o.name === 'stowed') o.visible = !open;
  });
}

/** The markers of a model whose name starts so (at_hang, at_slot). */
export const weaponMarkers = (kind: 'weapons' | 'launchers', id: string, prefix: string): UnitMarker[] => makeUnitModel(kind, id)?.at(prefix) ?? [];

/** A weapon or pod (nose along -z, x right, y up): its model, or else the drawing its file names, or null. */
export function cloneWeaponModel(weaponId: string, shape: string | undefined, lengthM?: number, flying = false): Object3D | null {
  const ours = weaponFileModel('weapons', weaponId, flying);
  if (ours) return ours;
  const tpl = templates.get(weaponId);
  if (tpl) {
    const g = new Group();
    const clone = tpl.clone(true);
    if (lengthM && lengthM > 0.2) {
      const box = new Box3().setFromObject(clone);
      const sz = box.getSize(new Vector3());
      if (sz.z > 0.1) clone.scale.setScalar(lengthM / sz.z);
    }
    g.add(clone);
    return g;
  }
  return (shape && SHAPES[shape]?.(lengthM)) || null;
}
