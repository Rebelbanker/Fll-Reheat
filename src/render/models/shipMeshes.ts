import {
  BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, type Material,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, cameraPosition, cameraProjectionMatrix, float, length, modelWorldMatrix, normalLocal, positionLocal, positionWorld, screenSize, vec4 } from 'three/tsl';
import type { GroundTargetType } from '../../sim';
import { navalHullMaps } from '../pbrTextures';
import { buildShipWaterInteraction } from '../shipWake';
import { planetCurvatureDropNode } from '../tsl/atmosphereNodes';
import { msaaUniforms } from '../tsl/noiseNodes';
import { makeUnitModel, type UnitModel } from '../unitModels';

// Distinct PBR procedural 3D models for all 16 strictly authentic 1986 Soviet Northern Fleet ship classes,
// enhanced with welded steel hull-plate & salt-spray weathering micro-detail maps.
// Axes match strikeView.ts: bow along -z, beam along x, waterline at y = 0.

const NAVAL = navalHullMaps();
const pbr = (color: string, roughness: number, metalness: number, plated = true) =>
  new MeshStandardMaterial({
    color, roughness, metalness, envMapIntensity: metalness > 0.6 ? 1.35 : 1.05,
    ...(plated ? { bumpMap: NAVAL.bumpMap, bumpScale: 0.06, roughnessMap: NAVAL.roughnessMap } : {}),
  });

const S = {
  hullGrey: pbr('#5b6772', 0.48, 0.40),             // painted Soviet naval steel hull
  superGrey: pbr('#6e7b87', 0.52, 0.36),            // painted steel superstructure
  darkGrey: pbr('#363e45', 0.44, 0.52),             // gun turrets, funnels, masts
  bridgeGlass: pbr('#152430', 0.06, 0.85, false),   // mirror-glossy dark bridge windows
  redDeck: pbr('#7e3d35', 0.78, 0.08),              // iconic Soviet navy matte red-oxide weather deck
  flightDeck: pbr('#2a2f35', 0.84, 0.06),           // non-skid Kiev flight deck
  deckLine: pbr('#d9dfe4', 0.66, 0.04, false),
  missileWhite: pbr('#cfd6db', 0.36, 0.22, false),  // satin-white P-500 / SS-N-22 tubes
  radarGrey: pbr('#9aa4ad', 0.28, 0.76, false),     // metallic radar dishes & gantries
  radomeWhite: pbr('#e6ecf0', 0.32, 0.12, false),   // fiberglass Top Dome / Balzam golf-ball radomes
  merchantHull: pbr('#28323b', 0.54, 0.34),
  merchantBoot: pbr('#7a2e26', 0.64, 0.16),
  merchantWhite: pbr('#cfd7dc', 0.50, 0.14),
  mmpRed: pbr('#b43428', 0.46, 0.20),
  containerBlue: pbr('#365a74', 0.54, 0.28),
  containerRust: pbr('#8c4932', 0.60, 0.24),
  cargoOlive: pbr('#4a5539', 0.70, 0.18),
  skirtRubber: pbr('#1c2024', 0.88, 0.08, false),
};

const SN = {
  bridgeGlow: new MeshBasicMaterial({ color: '#ff5a2a', toneMapped: false }),
  portRed: new MeshBasicMaterial({ color: '#ff2420', toneMapped: false }),
  stbdGreen: new MeshBasicMaterial({ color: '#24ff66', toneMapped: false }),
  mastWhite: new MeshBasicMaterial({ color: '#fff2d6', toneMapped: false }),
  deckAmber: new MeshBasicMaterial({ color: '#ffaa38', toneMapped: false }),
};

function addShipNightLights(g: Group, L: number, W: number, H: number, fb: number, isCarrier: boolean, wheelhouse = -0.15): void {
  const nl = new Group();
  nl.name = 'ship-night-lights';
  nl.visible = false;
  const tag = (m: Mesh): Mesh => {
    m.userData.isNightLight = true;
    return m;
  };
  nl.add(tag(box(W * 0.36, 0.45, 0.25, SN.bridgeGlow, 0, fb + 4.4, L * wheelhouse - 0.18)));
  nl.add(tag(sphere(0.65, SN.portRed, -W * 0.46, fb + 3.2, L * (wheelhouse + 0.01))));
  nl.add(tag(sphere(0.65, SN.stbdGreen, W * 0.46, fb + 3.2, L * (wheelhouse + 0.01))));
  nl.add(tag(sphere(0.75, SN.mastWhite, 0, fb + H * 0.65, L * (wheelhouse + 0.07))));
  nl.add(tag(sphere(0.65, SN.mastWhite, 0, fb + 3.0, L * 0.48)));
  if (isCarrier) {
    for (const frac of [-0.14, 0.0, 0.14, 0.28, 0.40]) {
      nl.add(tag(sphere(0.55, SN.deckAmber, -W * 0.42, fb + 0.8, L * frac)));
      nl.add(tag(sphere(0.55, SN.deckAmber, W * 0.08, fb + 0.8, L * frac)));
    }
    nl.add(tag(sphere(0.70, SN.stbdGreen, -W * 0.17, fb + 0.85, L * 0.44)));
  }
  g.add(nl);
}

/** The night lights of a Blender model, at the places its file gives. */
function modelNightLights(m: UnitModel): Group {
  const nl = new Group();
  nl.name = 'ship-night-lights';
  nl.visible = false;
  const put = (kind: string, r: number, mat: Material): void => {
    for (const k of m.at(`at_${kind}_`)) {
      const lamp = sphere(r, mat, k.at.x, k.at.y, k.at.z);
      lamp.userData.isNightLight = true;
      nl.add(lamp);
    }
  };
  put('port', 0.5, SN.portRed);
  put('starboard', 0.5, SN.stbdGreen);
  put('mast', 0.6, SN.mastWhite);
  put('stern', 0.5, SN.mastWhite);
  put('deck', 0.4, SN.deckAmber);
  for (const k of m.at('at_bridge_')) {
    const glow = box(Math.abs((m.at('at_starboard_')[0]?.at.x ?? k.at.x + 4) - k.at.x) * 1.2, 0.35, 0.2, SN.bridgeGlow, k.at.x, k.at.y, k.at.z);
    glow.userData.isNightLight = true;
    nl.add(glow);
  }
  return nl;
}

const m0 = (m: UnitModel, marker: string, otherwise: number): number => m.at(marker)[0]?.at.z ?? otherwise;

/** True above the surface. The sea is drawn only where nothing else is, so it hides nothing: what is under water must leave itself out, afloat, listing or going down. */
export const aboveSea = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz)).greaterThan(0.02);

/**
 * Railings, aerials and mast rods are a few centimetres thick. Without 4x edge smoothing (High and up rely on the temporal kind) a rod thinner than
 * a pixel breaks up into dashes, so it is drawn just over a pixel wide, and left out once that is ten times its size. The file's fourth colour number
 * is a rod's radius times 4 (1 = not a rod), and its normals point straight out from the rod.
 */
const rodsKeptWhole = (() => {
  const code = attribute('color', 'vec4').a, r = code.mul(0.25);
  const pixelM = length(modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz.sub(cameraPosition)).mul(2).div(cameraProjectionMatrix.element(1).element(1).mul(screenSize.y)).abs();
  const wide = pixelM.greaterThan(r.mul(10)).select(float(0), pixelM.mul(0.65).max(r));
  return positionLocal.add(normalLocal.mul(code.lessThan(0.99).and(msaaUniforms.samples.lessThan(1.5)).select(wide.sub(r), float(0))));
})();

const atSea = new Map<Material, MeshStandardNodeMaterial>();
/** A ship's paint that stops at the water. */
function aboveWater(paint: Material): Material {
  let m = atSea.get(paint);
  if (!m) {
    m = new MeshStandardNodeMaterial();
    for (const k of ['name', 'map', 'normalMap', 'aoMap', 'roughnessMap', 'metalnessMap', 'roughness', 'metalness', 'vertexColors'] as const) (m as unknown as Record<string, unknown>)[k] = (paint as unknown as Record<string, unknown>)[k];
    m.maskNode = aboveSea;
    m.positionNode = rodsKeptWhole;
    (m as unknown as { castShadowPositionNode: unknown }).castShadowPositionNode = positionLocal;
    atSea.set(paint, m);
  }
  return m;
}

/** The ship's Blender model with its lights and wake, if its file has been read. `ship-hull` carries the model in `userData.unitModel`. */
function modelledShip(type: GroundTargetType): Group | null {
  const model = makeUnitModel('targets', type.id);
  if (!model) return null;
  const root = new Group();
  const hull = new Group();
  hull.name = 'ship-hull';
  hull.userData.unitModel = model;
  for (const v of model.versions) v.traverse((o) => { const mesh = o as Mesh; if (mesh.isMesh) mesh.material = aboveWater(mesh.material as Material); });
  model.show(2); // what a wreck is made from; in flight StrikeView picks by size
  hull.add(model.group, modelNightLights(model));
  // The water sees the hull at the waterline, not the Kiev's flight deck.
  const beam = type.id === 'ship-kiev' ? 34 : type.sizeM[1];
  // The bow wave starts where the stem meets the water, well behind the overhanging bow.
  const stem = m0(model, 'at_stem', -type.sizeM[0] / 2), heel = m0(model, 'at_heel', type.sizeM[0] / 2);
  const water = buildShipWaterInteraction(type.id, heel - stem, beam, 7);
  water.position.z = (stem + heel) / 2;
  root.add(hull, water);
  return root;
}

const box = (w: number, h: number, l: number, material: Material, x = 0, y = 0, z = 0): Mesh => {
  const m = new Mesh(new BoxGeometry(w, h, l), material);
  m.position.set(x, y, z);
  return m;
};

const cyl = (rt: number, rb: number, h: number, segs: number, material: Material, x = 0, y = 0, z = 0): Mesh => {
  const m = new Mesh(new CylinderGeometry(rt, rb, h, segs), material);
  m.position.set(x, y, z);
  return m;
};

const sphere = (r: number, material: Material, x = 0, y = 0, z = 0): Mesh => {
  const m = new Mesh(new SphereGeometry(r, 10, 8), material);
  m.position.set(x, y, z);
  return m;
};

function addHull(g: Group, L: number, W: number, freeboard: number, opts?: { isCarrier?: boolean; merchant?: boolean; smallCraft?: boolean }): void {
  const hullMat = opts?.merchant ? S.merchantHull : S.hullGrey;
  const deckMat = opts?.isCarrier ? S.flightDeck : opts?.merchant ? S.darkGrey : S.redDeck;
  g.add(box(W * (opts?.isCarrier ? 0.72 : 0.92), freeboard, L * 0.72, hullMat, 0, freeboard * 0.5, L * 0.08));
  g.add(box(W * (opts?.isCarrier ? 0.52 : 0.62), freeboard * 1.05, L * 0.22, hullMat, 0, freeboard * 0.52, -L * 0.34));
  g.add(box(W * 0.26, freeboard * 1.12, L * 0.12, hullMat, 0, freeboard * 0.56, -L * 0.46));
  if (opts?.merchant) {
    // Merchant boot-top waterline band
    g.add(box(W * 0.93, freeboard * 0.28, L * 0.72, S.merchantBoot, 0, freeboard * 0.14, L * 0.08));
  }
  g.add(box(W * (opts?.isCarrier ? 0.98 : 0.88), 0.35, L * 0.74, deckMat, 0, freeboard + 0.12, L * 0.06));
  if (opts?.smallCraft) return;
  // Glossy bridge window strip on forward face of main superstructure
  g.add(box(W * 0.42, 1.0, 0.35, S.bridgeGlass, 0, freeboard + 4.4, -L * 0.15));
}

function addMast(g: Group, x: number, yBase: number, z: number, h: number, radarWidth = 5.2): void {
  g.add(box(1.4, h, 1.4, S.darkGrey, x, yBase + h * 0.5, z));
  if (radarWidth > 0) {
    const dish = box(radarWidth, 2.0, 0.8, S.radarGrey, x, yBase + h + 0.9, z);
    dish.userData.spinRadS = radarWidth > 6 ? 0.95 : 1.35;
    g.add(dish);
  }
}

function addTurret(g: Group, x: number, yBase: number, z: number, barrels: number, barrelLen: number, aft = false, scale = 1): void {
  const dir = aft ? 1 : -1;
  g.add(box(3.4 * scale, 2.1 * scale, 4.2 * scale, S.darkGrey, x, yBase + 1.05 * scale, z));
  for (let i = 0; i < barrels; i++) {
    const off = barrels === 1 ? 0 : (i - (barrels - 1) / 2) * (0.9 * scale);
    const b = cyl(0.16 * scale, 0.20 * scale, barrelLen, 6, S.darkGrey, x + off, yBase + 1.4 * scale, z + dir * (2.0 * scale + barrelLen * 0.45));
    b.rotation.x = Math.PI / 2;
    g.add(b);
  }
}

/** Build a recognizable 1986 Soviet Northern Fleet procedural 3D ship mesh for any ship target id, or null for non-ships. */
export function makeDetailedShipMesh(type: GroundTargetType): Group | null {
  if (type.kind !== 'ship') return null;
  const modelled = modelledShip(type);
  if (modelled) return modelled;
  // The NATO convoy sails in borrowed hulls until it has models of its own.
  const hullId = type.id === 'ship-nato-transport' ? 'ship-roro' : type.id === 'ship-nato-frigate' ? 'ship-krivak' : type.id;
  const t = hullId === type.id ? type : { ...type, id: hullId };
  const [L, W, H] = t.sizeM;
  const fb = t.id === 'ship-kiev' ? 12.5
    : t.id === 'ship-kirov' ? 8.5
    : t.id === 'ship-roro' ? 8.2
    : t.id === 'ship-sverdlov' ? 7.8
    : t.id === 'ship-ropucha' || t.id === 'ship-alligator' ? 5.8
    : t.id === 'civ-trawler' ? 2.8
    : t.id === 'civ-coaster' ? 3.6
    : t.id === 'ship-aist' ? 3.2
    : t.id === 'ship-ondatra' ? 2.0
    : 7.0;

  const root = new Group();
  const hull = new Group();
  hull.name = 'ship-hull';
  populateShipHull(hull, t, L, W, H, fb);
  addShipNightLights(hull, L, W, H, fb, t.id === 'ship-kiev', t.id === 'civ-coaster' ? 0.26 : undefined);
  root.add(hull);
  root.add(buildShipWaterInteraction(t.id, L, W, fb));
  return root;
}

function populateShipHull(g: Group, t: GroundTargetType, L: number, W: number, H: number, fb: number): void {

  if (t.id === 'ship-kiev') {
    // Project 1143 Kiev: angled port flight deck, starboard island, P-500 foredeck missiles, parked Yak-38 silhouettes
    addHull(g, L, W, fb, { isCarrier: true });
    const angled = box(W * 0.56, 0.4, L * 0.64, S.flightDeck, -W * 0.16, fb + 0.35, L * 0.14);
    angled.rotation.y = 0.08;
    g.add(angled);
    // White flight-deck runway stripe & landing spots
    const stripe = box(0.9, 0.12, L * 0.56, S.deckLine, -W * 0.17, fb + 0.6, L * 0.14);
    stripe.rotation.y = 0.08;
    g.add(stripe);
    // Starboard island superstructure + big funnel + Top Sail radar
    g.add(box(W * 0.24, H * 0.45, L * 0.34, S.superGrey, W * 0.28, fb + H * 0.22, -L * 0.02));
    g.add(box(W * 0.16, H * 0.28, L * 0.12, S.darkGrey, W * 0.28, fb + H * 0.52, L * 0.05));
    addMast(g, W * 0.28, fb + H * 0.45, -L * 0.08, H * 0.38, 7.2);
    // Forward P-500 Bazalt missile tubes on foredeck
    for (const sx of [-6, 6]) {
      const m = box(2.6, 2.4, 11.8, S.missileWhite, sx, fb + 2.5, -L * 0.31);
      m.rotation.x = -0.35;
      g.add(m);
    }
    // Tiny Yak-38M Forgers parked along deck
    for (const zOff of [-0.04, 0.08, 0.20]) {
      g.add(box(1.4, 1.3, 9.5, S.darkGrey, -W * 0.26, fb + 1.2, L * zOff));
      g.add(box(6.0, 0.3, 2.4, S.darkGrey, -W * 0.26, fb + 1.1, L * zOff + 0.6));
    }
    return;
  }

  if (t.id === 'civ-trawler') {
    // Icelandic stern trawler: high bow, white wheelhouse forward, working deck and a gantry over the stern ramp
    addHull(g, L, W, fb, { merchant: true, smallCraft: true });
    g.add(box(W * 0.62, 2.0, L * 0.26, S.mmpRed, 0, fb + 1.0, -L * 0.33));
    g.add(box(W * 0.74, 4.6, L * 0.24, S.merchantWhite, 0, fb + 2.3, -L * 0.12));
    g.add(box(W * 0.66, 2.3, L * 0.13, S.merchantWhite, 0, fb + 5.7, -L * 0.13));
    g.add(box(W * 0.68, 0.9, L * 0.132, S.bridgeGlass, 0, fb + 5.9, -L * 0.132));
    g.add(box(1.6, 3.0, 2.2, S.mmpRed, W * 0.2, fb + 6.0, L * 0.02));
    addMast(g, 0, fb + 6.8, -L * 0.1, 5.2, 1.8);
    for (const sx of [-1, 1]) g.add(box(0.5, 6.4, 0.6, S.containerRust, sx * W * 0.34, fb + 3.2, L * 0.4));
    g.add(box(W * 0.72, 0.6, 0.7, S.containerRust, 0, fb + 6.3, L * 0.4));
    g.add(box(W * 0.4, 1.3, L * 0.07, S.cargoOlive, 0, fb + 0.7, L * 0.2)); // net drum
    return;
  }
  if (t.id === 'civ-coaster') {
    // Small general-cargo coaster: long hatches, white accommodation aft, two derrick posts
    addHull(g, L, W, fb, { merchant: true, smallCraft: true });
    g.add(box(W * 0.6, 1.8, L * 0.1, S.merchantHull, 0, fb + 0.9, -L * 0.43));
    for (const zOff of [-0.24, 0.02]) g.add(box(W * 0.66, 1.5, L * 0.21, S.containerBlue, 0, fb + 0.75, L * zOff));
    for (const zOff of [-0.37, -0.11]) g.add(box(0.7, 8.0, 0.7, S.merchantWhite, 0, fb + 4.0, L * zOff));
    g.add(box(W * 0.84, 5.4, L * 0.17, S.merchantWhite, 0, fb + 2.7, L * 0.33));
    g.add(box(W * 0.78, 2.4, L * 0.09, S.merchantWhite, 0, fb + 6.6, L * 0.3));
    g.add(box(W * 0.8, 0.9, L * 0.092, S.bridgeGlass, 0, fb + 6.8, L * 0.298));
    g.add(box(W * 0.24, 3.6, L * 0.05, S.mmpRed, 0, fb + 7.0, L * 0.4));
    addMast(g, 0, fb + 7.8, L * 0.3, 4.2, 2.2);
    return;
  }
  if (t.id === 'ship-roro') {
    // Mobilized Ministry of Merchant Fleet (MMP) Arctic Ro-Ro Transport (Inzhener Machulskiy / Kapitan Smirnov)
    addHull(g, L, W, 8.2, { merchant: true });
    g.add(box(W * 0.86, 9.2, L * 0.19, S.merchantWhite, 0, 8.2 + 4.6, L * 0.27));
    g.add(box(W * 0.42, 4.8, L * 0.08, S.darkGrey, 0, 8.2 + 11.4, L * 0.31));
    g.add(box(W * 0.44, 1.4, L * 0.085, S.mmpRed, 0, 8.2 + 11.6, L * 0.31)); // iconic red MMP funnel band
    addMast(g, 0, 8.2 + 13.5, L * 0.22, 5.5, 0);
    // Rows of containerized cargo & deck vehicles
    for (const zOff of [-0.26, -0.14, -0.02, 0.09]) {
      g.add(box(W * 0.34, 3.6, L * 0.09, S.containerBlue, -W * 0.21, 8.2 + 1.9, L * zOff));
      g.add(box(W * 0.34, 3.6, L * 0.09, S.containerRust, W * 0.21, 8.2 + 1.9, L * zOff));
    }
    // Stern Ro-Ro ramp
    const ramp = box(W * 0.48, 6.2, 1.0, S.darkGrey, W * 0.18, 8.2 + 2.8, L * 0.44);
    ramp.rotation.x = 0.28;
    g.add(ramp);
    return;
  }

  addHull(g, L, W, fb);

  if (t.id === 'ship-kirov') {
    // Project 1144 Kirov: flush forward P-700/S-300F VLS farm, stepped pyramid superstructure, twin radar towers, aft helipad
    g.add(box(W * 0.78, 6.8, L * 0.44, S.superGrey, 0, fb + 3.4, 0));
    g.add(box(W * 0.60, 6.2, L * 0.22, S.superGrey, 0, fb + 9.4, -L * 0.06));
    addMast(g, 0, fb + 15.2, -L * 0.08, 13.5, 7.0); // Top Pair
    addMast(g, 0, fb + 9.5, L * 0.12, 12.0, 5.5);   // Top Steer / Top Dome
    g.add(sphere(2.8, S.radomeWhite, 0, fb + 13.0, -L * 0.16)); // Forward Top Dome
    g.add(box(W * 0.68, 1.2, L * 0.20, S.darkGrey, 0, fb + 0.7, -L * 0.28)); // VLS farm
    addTurret(g, 0, fb + 0.3, L * 0.31, 2, 7.5, true, 1.0);
    g.add(box(W * 0.72, 0.3, L * 0.14, S.flightDeck, 0, fb + 0.35, L * 0.40));
    return;
  }

  if (t.id === 'ship-slava') {
    // Project 1164 Marshal Ustinov: 16 huge white inclined P-500 Sandbox canisters flanking bridge, Top Dome aft
    g.add(box(W * 0.72, 6.0, L * 0.46, S.superGrey, 0, fb + 3.0, 2));
    g.add(box(W * 0.54, 5.2, L * 0.18, S.superGrey, 0, fb + 8.5, -L * 0.08));
    addMast(g, 0, fb + 13.5, -L * 0.08, 10.5, 6.4);
    addMast(g, 0, fb + 9.0, L * 0.10, 9.5, 5.0);
    g.add(sphere(2.6, S.radomeWhite, 0, fb + 8.4, L * 0.22)); // Aft Top Dome S-300F radar
    for (const side of [-1, 1]) {
      for (const zOff of [-0.26, -0.17, -0.08, 0.01]) {
        const tube = cyl(0.78, 0.78, 10.8, 8, S.missileWhite, side * (W * 0.42), fb + 3.2, L * zOff);
        tube.rotation.x = Math.PI / 2 - 0.38;
        g.add(tube);
      }
    }
    addTurret(g, 0, fb + 0.3, -L * 0.35, 2, 7.0, false, 0.95);
    return;
  }

  if (t.id === 'ship-kresta2') {
    // Project 1134A Kresta II: iconic single combined mast-funnel ("mack"), quad SS-N-14 canisters, SA-N-3 fore & aft
    g.add(box(W * 0.72, 5.4, L * 0.46, S.superGrey, 0, fb + 2.7, 0));
    // Tall central mack tower
    g.add(box(W * 0.44, 11.5, L * 0.14, S.superGrey, 0, fb + 8.5, -L * 0.04));
    g.add(box(W * 0.36, 3.2, L * 0.10, S.darkGrey, 0, fb + 15.2, -L * 0.02));
    addMast(g, 0, fb + 14.5, -L * 0.06, 6.0, 5.8);
    for (const side of [-1, 1]) {
      const pod = box(2.4, 2.2, 8.5, S.missileWhite, side * (W * 0.38), fb + 3.4, -L * 0.16);
      pod.rotation.x = -0.22;
      g.add(pod);
    }
    // Head Lights SA-N-3 directors fore & aft
    g.add(sphere(1.9, S.radarGrey, 0, fb + 8.6, -L * 0.18));
    g.add(sphere(1.9, S.radarGrey, 0, fb + 7.2, L * 0.18));
    g.add(box(W * 0.74, 0.3, L * 0.16, S.flightDeck, 0, fb + 0.35, L * 0.36));
    return;
  }

  if (t.id === 'ship-sverdlov') {
    // Project 68bis Murmansk: classic gun cruiser with FOUR triple 152mm turrets + two tall raked funnels!
    g.add(box(W * 0.66, 5.2, L * 0.44, S.superGrey, 0, fb + 2.6, 0));
    g.add(box(W * 0.48, 5.8, L * 0.13, S.superGrey, 0, fb + 8.0, -L * 0.14)); // tall forward bridge tower
    addMast(g, 0, fb + 13.6, -L * 0.12, 9.0, 4.5);
    addMast(g, 0, fb + 8.0, L * 0.13, 8.5, 4.0);
    // Twin classic tall cruiser funnels
    for (const zOff of [-0.04, 0.08]) {
      const f = cyl(2.2, 2.6, 9.2, 10, S.darkGrey, 0, fb + 9.2, L * zOff);
      f.rotation.x = 0.08;
      g.add(f);
    }
    // 4 triple 152mm shore-bombardment turrets (A, B superfiring forward; X, Y aft)
    addTurret(g, 0, fb + 0.3, -L * 0.34, 3, 8.5, false, 1.15);
    addTurret(g, 0, fb + 3.0, -L * 0.25, 3, 8.5, false, 1.15);
    addTurret(g, 0, fb + 3.0, L * 0.24, 3, 8.5, true, 1.15);
    addTurret(g, 0, fb + 0.3, L * 0.34, 3, 8.5, true, 1.15);
    return;
  }

  if (t.id === 'ship-sovremenny') {
    // Project 956 Sovremenny: twin AK-130 turrets fore & aft, angled SS-N-22 Sunburn canisters, central funnel, Front Domes
    g.add(box(W * 0.74, 5.2, L * 0.46, S.superGrey, 0, fb + 2.6, 0));
    g.add(box(W * 0.54, 4.8, L * 0.18, S.superGrey, 0, fb + 7.4, -L * 0.08));
    addMast(g, 0, fb + 12.0, -L * 0.08, 9.0, 5.4);
    g.add(box(W * 0.44, 5.8, L * 0.11, S.darkGrey, 0, fb + 8.0, L * 0.08)); // large single funnel
    for (const side of [-1, 1]) {
      const m = box(2.2, 2.0, 9.5, S.missileWhite, side * (W * 0.40), fb + 3.6, -L * 0.14);
      m.rotation.x = -0.25;
      g.add(m);
    }
    addTurret(g, 0, fb + 0.3, -L * 0.33, 2, 7.2, false, 1.0);
    addTurret(g, 0, fb + 0.3, L * 0.33, 2, 7.2, true, 1.0);
    return;
  }

  if (t.id === 'ship-udaloy') {
    // Project 1155 Udaloy: twin forward 100mm turrets, twin pairs of gas-turbine funnels, twin aft Ka-27 hangars!
    g.add(box(W * 0.76, 5.2, L * 0.52, S.superGrey, 0, fb + 2.6, 0.03 * L));
    g.add(box(W * 0.56, 4.8, L * 0.16, S.superGrey, 0, fb + 7.4, -L * 0.10));
    addMast(g, 0, fb + 12.0, -L * 0.10, 8.5, 5.2);
    // Two pairs of twin side-by-side gas-turbine funnels
    for (const zOff of [-0.01, 0.11]) {
      for (const side of [-1, 1]) {
        g.add(box(2.2, 4.6, 3.8, S.darkGrey, side * (W * 0.22), fb + 7.2, L * zOff));
      }
    }
    // Twin forward 100mm turrets (superfiring)
    addTurret(g, 0, fb + 0.3, -L * 0.36, 1, 6.2, false, 0.85);
    addTurret(g, 0, fb + 2.6, -L * 0.26, 1, 6.2, false, 0.85);
    // Aft helipad
    g.add(box(W * 0.78, 0.3, L * 0.18, S.flightDeck, 0, fb + 0.35, L * 0.36));
    return;
  }

  if (t.id === 'ship-kashin') {
    // Project 61/61M Kashin: unmistakable two pairs of splayed twin gas-turbine funnels + fore/aft SA-N-1 launchers
    g.add(box(W * 0.68, 4.6, L * 0.44, S.superGrey, 0, fb + 2.3, 0));
    g.add(box(W * 0.48, 4.2, L * 0.15, S.superGrey, 0, fb + 6.6, -L * 0.10));
    addMast(g, 0, fb + 10.6, -L * 0.08, 8.2, 4.8);
    // Iconic twin splayed funnels (fore pair + aft pair)
    for (const zOff of [-0.02, 0.12]) {
      for (const side of [-1, 1]) {
        const f = box(2.0, 5.4, 3.2, S.darkGrey, side * (W * 0.24), fb + 7.0, L * zOff);
        f.rotation.z = -side * 0.22;
        g.add(f);
      }
    }
    addTurret(g, 0, fb + 0.3, -L * 0.34, 2, 5.2, false, 0.8);
    addTurret(g, 0, fb + 0.3, L * 0.34, 2, 5.2, true, 0.8);
    return;
  }

  if (t.id === 'ship-alligator') {
    // Project 1171 Alligator Heavy LST: long flat cargo deck + visible loaded Soviet vehicles + bow ramp + midships crane + aft bridge
    g.add(box(W * 0.86, 6.2, L * 0.26, S.superGrey, 0, fb + 3.1, L * 0.25));
    g.add(box(W * 0.42, 3.6, L * 0.08, S.darkGrey, 0, fb + 7.8, L * 0.30));
    addMast(g, 0, fb + 9.2, L * 0.20, 6.0, 0);
    // Midships heavy deck cargo crane
    g.add(box(2.0, 7.5, 2.0, S.radarGrey, 0, fb + 3.8, -L * 0.05));
    const boom = box(1.2, 1.2, 16.0, S.radarGrey, 0, fb + 8.5, -L * 0.14);
    boom.rotation.x = -0.35;
    g.add(boom);
    // Visible olive Soviet tanks/APCs & trucks lashed on the open foredeck (Turn 1 recon overflight giveaway!)
    for (const zOff of [-0.36, -0.26, -0.17, 0.04]) {
      for (const side of [-1, 1]) {
        g.add(box(3.1, 2.1, 6.6, S.cargoOlive, side * (W * 0.22), fb + 1.25, L * zOff));
        g.add(box(1.9, 0.8, 2.6, S.darkGrey, side * (W * 0.22), fb + 2.55, L * zOff));
      }
    }
    g.add(box(W * 0.56, 3.8, 1.4, S.darkGrey, 0, fb * 0.52, -L * 0.48)); // bow doors
    return;
  }

  if (t.id === 'ship-ropucha') {
    // Project 775 Ropucha LST: clean flush tank deck forward with bow doors, deck-parked amphibious armour + aft bridge superstructure
    g.add(box(W * 0.84, 5.8, L * 0.28, S.superGrey, 0, fb + 2.9, L * 0.22));
    addMast(g, 0, fb + 8.5, L * 0.18, 6.2, 0);
    for (const zOff of [-0.34, -0.23, -0.12, -0.02]) {
      for (const side of [-1, 1]) {
        g.add(box(2.9, 1.9, 6.2, S.cargoOlive, side * (W * 0.21), fb + 1.15, L * zOff));
      }
    }
    g.add(box(W * 0.5, 3.2, 1.2, S.darkGrey, 0, fb * 0.5, -L * 0.48)); // bow doors
    return;
  }

  if (t.id === 'ship-aist') {
    // Project 1232.1 Aist Air-Cushion Assault Hovercraft: wide rubber skirt, flat vehicle deck, twin rear ducted propulsion fans, twin AK-230s
    g.add(box(W * 0.98, 1.6, L * 0.96, S.skirtRubber, 0, 0.8, 0));
    g.add(box(W * 0.88, 2.0, L * 0.88, S.hullGrey, 0, 2.4, 0));
    g.add(box(W * 0.80, 0.3, L * 0.82, S.flightDeck, 0, 3.5, 0));
    // Port & starboard superstructure deckhouses flanking the central vehicle lane
    for (const side of [-1, 1]) {
      g.add(box(W * 0.22, 3.6, L * 0.56, S.superGrey, side * (W * 0.33), 5.2, L * 0.04));
      // Rear ducted lift/propulsion fan shrouds
      const shroud = cyl(2.6, 2.6, 2.2, 14, S.darkGrey, side * (W * 0.26), 6.2, L * 0.34);
      shroud.rotation.x = Math.PI / 2;
      g.add(shroud);
      // Forward twin AK-230 beach suppression turrets
      addTurret(g, side * (W * 0.26), 3.6, -L * 0.30, 2, 2.4, false, 0.45);
    }
    // Bridge spanning forward over vehicle bay
    g.add(box(W * 0.48, 2.4, L * 0.16, S.superGrey, 0, 6.2, -L * 0.18));
    g.add(box(W * 0.42, 0.8, 0.3, S.bridgeGlass, 0, 6.6, -L * 0.26));
    addMast(g, 0, 7.4, -L * 0.14, 3.8, 2.8);
    // Visible PT-76 / BTR-80 loaded in central bow ramp bay
    g.add(box(3.2, 2.0, 7.0, S.cargoOlive, 0, 4.5, -L * 0.05));
    g.add(box(W * 0.38, 2.8, 0.8, S.darkGrey, 0, 2.2, -L * 0.46)); // bow ramp
    return;
  }

  if (t.id === 'ship-ondatra') {
    // Project 1176 Ondatra Beach Landing Craft (LCM): open well deck, lowered bow ramp, aft wheelhouse, loaded amphibious tank
    g.add(box(W * 0.94, 1.5, L * 0.92, S.hullGrey, 0, 0.75, 0));
    // Side gunwales framing the open cargo well
    for (const side of [-1, 1]) {
      g.add(box(0.55, 1.4, L * 0.68, S.superGrey, side * (W * 0.44), 1.9, -L * 0.08));
    }
    // Aft wheelhouse & small mast
    g.add(box(W * 0.82, 2.4, L * 0.24, S.superGrey, 0, 2.6, L * 0.32));
    g.add(box(W * 0.64, 0.65, 0.25, S.bridgeGlass, 0, 3.1, L * 0.20));
    addMast(g, 0, 3.8, L * 0.32, 2.2, 1.2);
    // Bow landing ramp
    const ramp = box(W * 0.74, 2.2, 0.45, S.darkGrey, 0, 1.6, -L * 0.46);
    ramp.rotation.x = -0.22;
    g.add(ramp);
    // Tank/APC cargo carried inside the well deck
    g.add(box(3.0, 1.8, 6.6, S.cargoOlive, 0, 2.0, -L * 0.08));
    g.add(box(1.6, 0.7, 2.0, S.darkGrey, 0, 3.1, -L * 0.08));
    return;
  }

  if (t.id === 'ship-chilikin') {
    // Project 1559V Boris Chilikin Fleet Oiler: long flat tanker deck, twin UNREP replenishment gantries, aft bridge
    g.add(box(W * 0.84, 8.0, L * 0.22, S.superGrey, 0, fb + 4.0, L * 0.29));
    g.add(box(W * 0.40, 4.5, L * 0.08, S.darkGrey, 0, fb + 10.0, L * 0.34));
    addMast(g, 0, fb + 12.0, L * 0.24, 6.5, 0);
    // Two tall underway-replenishment (UNREP) kingpost gantries amidships
    for (const zOff of [-0.18, 0.04]) {
      g.add(box(1.4, 12.5, 1.4, S.radarGrey, -W * 0.34, fb + 6.2, L * zOff));
      g.add(box(1.4, 12.5, 1.4, S.radarGrey, W * 0.34, fb + 6.2, L * zOff));
      g.add(box(W * 0.74, 1.2, 1.4, S.radarGrey, 0, fb + 12.2, L * zOff));
    }
    return;
  }

  if (t.id === 'ship-balzam') {
    // Project 1826 Balzam AGI (Lira): compact hull crowned by TWO unmistakable huge white satellite golf-ball radomes!
    g.add(box(W * 0.78, 5.4, L * 0.48, S.superGrey, 0, fb + 2.7, 0));
    addMast(g, 0, fb + 8.0, -L * 0.16, 9.5, 4.0);
    addMast(g, 0, fb + 8.0, L * 0.20, 8.5, 3.2);
    // Twin huge white SIGINT/SATCOM golf-ball radomes
    g.add(sphere(4.1, S.radomeWhite, 0, fb + 9.6, -L * 0.03));
    g.add(sphere(3.8, S.radomeWhite, 0, fb + 9.2, L * 0.10));
    return;
  }

  // Project 1135 Krivak I/II Frigate: quad SS-N-14 box on bow, central bridge/funnel, aft guns!
  g.add(box(W * 0.72, 4.8, L * 0.42, S.superGrey, 0, fb + 2.4, 0));
  g.add(box(W * 0.50, 4.2, L * 0.16, S.superGrey, 0, fb + 6.8, -L * 0.08));
  addMast(g, 0, fb + 10.8, -L * 0.08, 7.8, 4.4);
  g.add(box(W * 0.40, 4.0, L * 0.10, S.darkGrey, 0, fb + 6.6, L * 0.08));
  g.add(box(4.6, 2.4, 8.2, S.missileWhite, 0, fb + 1.5, -L * 0.30)); // Forward quad SS-N-14 launcher
  addTurret(g, 0, fb + 0.3, L * 0.30, 1, 5.5, true, 0.85);
  addTurret(g, 0, fb + 0.3, L * 0.40, 1, 5.5, true, 0.85);
}
