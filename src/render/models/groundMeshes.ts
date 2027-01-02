import {
  BoxGeometry, CircleGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  SphereGeometry, type Material,
} from 'three';
import type { GroundTargetType } from '../../sim';
import { buildSimpleAircraftMesh } from './aircraftMeshes';
import { armorMaps } from '../pbrTextures';
import { makeUnitModel, standHeightM } from '../unitModels';
import { offsetUnits } from '../depthDir';

// PBR procedural Three.js models for NATO & Soviet Cold War ground vehicles, SAM systems, radars and structures,
// enhanced with rolled-steel / concrete micro-relief bump & roughness maps.
// Axes match strikeView.ts: length along -z (front is -z), width along x, standing on y = 0.

/** Parked aircraft that can be attacked: which aircraft each is, and how high its plain shape stands. */
export const PARKED_TARGETS: Readonly<Record<string, { id: string; lift: number }>> = {
  'qra-lightning': { id: 'lightning-f6', lift: 1.55 },
  'qra-f15c': { id: 'f-15c', lift: 1.7 },
  'qra-mig23': { id: 'mig-23mld', lift: 1.55 },
  'qra-mig29': { id: 'mig-29', lift: 1.55 },
  'qra-su27': { id: 'su-27s', lift: 1.75 },
  'qra-mig31': { id: 'mig-31', lift: 1.85 },
  'parked-su25': { id: 'su-25', lift: 1.55 },
  'parked-mi24v': { id: 'mi-24v', lift: 1.45 },
  'parked-il76md': { id: 'il-76md', lift: 3.2 },
  'parked-an22': { id: 'an-22', lift: 3.2 },
  'parked-an12': { id: 'an-12', lift: 2.5 },
  'parked-mi8': { id: 'mi-8', lift: 1.45 },
  'parked-f5e': { id: 'f-5e', lift: 1.7 },
};

const ARMOR = armorMaps();
const pbr = (color: string, roughness = 0.72, metalness = 0.18, textured = true) =>
  new MeshStandardMaterial({
    color, roughness, metalness, envMapIntensity: metalness > 0.5 ? 1.1 : 0.82,
    ...(textured ? { bumpMap: ARMOR.bumpMap, bumpScale: 0.04, roughnessMap: ARMOR.roughnessMap } : {}),
  });

const M = {
  sovietGreen: pbr('#4a5539', 0.68, 0.22),
  sovietDark: pbr('#343c28', 0.64, 0.26),
  natoOlive: pbr('#555d41', 0.70, 0.20),
  natoDark: pbr('#3c422f', 0.66, 0.24),
  grey: pbr('#72777d', 0.46, 0.52),
  lightGrey: pbr('#a4aaaf', 0.38, 0.62),
  white: pbr('#e6e8ea', 0.42, 0.12),
  missileWhite: pbr('#d7dcd8', 0.40, 0.18),
  concrete: pbr('#8c8e8a', 0.90, 0.02),
  sand: pbr('#9b8b63', 0.92, 0.02),
  dark: pbr('#1f2225', 0.36, 0.68),
  black: pbr('#111214', 0.88, 0.06),
  rust: pbr('#6c4936', 0.78, 0.22),
  padWhite: new MeshBasicMaterial({ color: '#ecece5', side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: offsetUnits(-2) }),
};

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

function addWheels(g: Group, W: number, L: number, axles: number, r = 0.52): void {
  for (let i = 0; i < axles; i++) {
    const z = axles === 1 ? 0 : -L * 0.36 + (i / (axles - 1)) * (L * 0.72);
    for (const s of [-1, 1]) {
      const w = new Mesh(new CylinderGeometry(r, r, 0.34, 10).rotateZ(Math.PI / 2), M.black);
      w.position.set(s * (W * 0.48), r, z);
      g.add(w);
    }
  }
}

function addTracks(g: Group, W: number, H: number, L: number): void {
  for (const s of [-1, 1]) g.add(box(0.62, H * 0.34, L * 0.96, M.dark, s * (W * 0.45), H * 0.17, 0));
}

/**
 * Build a specific procedural 3D model for a known campaign ground target id, or return null so strikeView.ts
 * falls back to its generic kind mesh (for the original Reykjanes weapons range targets).
 */
export function makeDetailedGroundMesh(t: GroundTargetType): Group | null {
  const [L, W, H] = t.sizeM;
  const g = new Group();
  const hullMat = t.faction === 'nato' ? M.natoOlive : M.sovietGreen;
  const trimMat = t.faction === 'nato' ? M.natoDark : M.sovietDark;

  switch (t.id) {
    // ---- Soviet SAMs & Air Defense ----
    case 'sa-10-tel': {
      // Heavy 8x8 MAZ-543 chassis + 4 erect S-300 launch canisters
      g.add(box(W * 0.92, 1.35, L * 0.94, hullMat, 0, 1.25, 0));
      g.add(box(W * 0.90, 1.25, L * 0.24, trimMat, 0, 2.35, -L * 0.34));
      addWheels(g, W, L, 4, 0.68);
      for (const sx of [-0.62, 0.62]) for (const sz of [0.22, 0.35]) {
        const tube = cyl(0.42, 0.42, H * 0.85, 10, M.sovietDark, sx, H * 0.48, L * sz);
        g.add(tube);
      }
      return g;
    }
    case 'sa-10-radar': {
      // Flap Lid / Big Bird tall phased-array radar truck
      g.add(box(W * 0.90, 1.4, L * 0.92, hullMat, 0, 1.25, 0));
      addWheels(g, W, L, 4, 0.62);
      g.add(cyl(0.28, 0.38, H * 0.52, 8, M.dark, 0, 1.9 + H * 0.26, L * 0.12));
      const array = box(3.6, 2.4, 0.55, M.grey, 0, H * 0.82, L * 0.12);
      array.rotation.x = -0.25;
      g.add(array);
      return g;
    }
    case 'sa-11-telar': {
      // 9K37 Buk tracked TELAR: 4 angled missiles + integral Fire Dome nose radar
      addTracks(g, W, H, L);
      g.add(box(W * 0.88, 1.25, L * 0.92, hullMat, 0, 1.0, 0));
      g.add(box(W * 0.55, 0.75, 2.4, trimMat, 0, 1.95, 0.2));
      const dome = new Mesh(new SphereGeometry(0.68, 12, 8), M.grey);
      dome.position.set(0, 2.35, -1.0);
      g.add(dome);
      for (const sx of [-0.95, -0.32, 0.32, 0.95]) {
        const m = cyl(0.18, 0.20, 5.2, 8, M.missileWhite, sx, 2.95, 0.5);
        m.rotation.x = -1.05;
        g.add(m);
      }
      return g;
    }
    case 'sa-11-radar':
    case 'sa-6-radar': {
      // Tracked Straight Flush (dual dish) or Snow Drift radar vehicle
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, 1.25, L * 0.90, hullMat, 0, 1.0, 0));
      g.add(cyl(0.22, 0.28, 1.2, 8, M.dark, 0, 2.1, 0.1));
      const dish1 = new Mesh(new CylinderGeometry(1.15, 0.3, 0.35, 14).rotateX(Math.PI / 2), M.grey);
      dish1.position.set(0, 2.8, -0.2);
      g.add(dish1);
      if (t.id === 'sa-6-radar') {
        const dish2 = new Mesh(new CylinderGeometry(0.75, 0.2, 0.28, 12).rotateX(Math.PI / 2), M.lightGrey);
        dish2.position.set(0, 3.8, -0.3);
        g.add(dish2);
      }
      return g;
    }
    case 'sa-6-tel': {
      // 2K12 Kub tracked 3-missile launcher
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, 1.15, L * 0.92, hullMat, 0, 0.95, 0));
      for (const sx of [-0.72, 0, 0.72]) {
        const m = cyl(0.16, 0.18, 5.6, 8, M.missileWhite, sx, 2.55, 0.2);
        m.rotation.x = -1.1;
        g.add(m);
      }
      return g;
    }
    case 'sa-8-telar': {
      // 9K33M3 Osa-AKM 6x6 amphibious TELAR with 6 missile boxes & roof dish
      g.add(box(W * 0.92, 1.35, L * 0.92, hullMat, 0, 1.15, 0));
      addWheels(g, W, L, 3, 0.56);
      for (const sx of [-0.95, 0.95]) g.add(box(0.75, 0.85, 2.9, trimMat, sx, 2.3, 0.2));
      const dish = box(2.1, 0.75, 0.24, M.grey, 0, 3.35, 0.4);
      dish.userData.spinRadS = 1.9;
      g.add(dish);
      return g;
    }
    case 'sa-13-telar': {
      // Strela-10 low tracked MT-LB + 4-box IR canister turret
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, 1.0, L * 0.90, hullMat, 0, 0.88, 0));
      for (const sx of [-0.62, 0.62]) g.add(box(0.45, 0.55, 2.1, trimMat, sx, 1.95, 0.2));
      return g;
    }
    case 'zsu-23-4': {
      // ZSU-23-4 Shilka: tracked quad-23mm SPAAG + Dish radar
      addTracks(g, W, H, L);
      g.add(box(W * 0.88, 0.95, L * 0.90, hullMat, 0, 0.88, 0));
      g.add(box(W * 0.68, 0.78, 2.6, trimMat, 0, 1.72, 0.1));
      for (const sx of [-0.36, -0.14, 0.14, 0.36]) {
        const b = new Mesh(new CylinderGeometry(0.04, 0.04, 2.4, 6).rotateX(Math.PI / 2), M.dark);
        b.position.set(sx, 1.95, -1.8);
        b.rotation.x = 0.28;
        g.add(b);
      }
      const dish = new Mesh(new CylinderGeometry(0.55, 0.18, 0.22, 12).rotateX(Math.PI / 2), M.grey);
      dish.position.set(0, 2.75, 1.1);
      g.add(dish);
      return g;
    }
    case 'btr-zd': {
      // Paratroop BTR-D carrier with a twin ZU-23 on its roof
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, H * 0.44, L * 0.90, hullMat, 0, H * 0.40, 0));
      g.add(box(0.9, 0.35, 1.1, trimMat, 0, H * 0.70, 0.3));
      for (const sx of [-0.22, 0.22]) {
        const b = new Mesh(new CylinderGeometry(0.04, 0.05, 2.2, 6).rotateX(Math.PI / 2), M.dark);
        b.position.set(sx, H * 0.88, -0.8);
        b.rotation.x = 0.35;
        g.add(b);
      }
      return g;
    }
    case 'ewr-bar-lock':
    case 'ewr-spoon-rest': {
      // Strategic EWR radar site
      g.add(box(W * 0.8, 1.8, L * 0.72, hullMat, 0, 1.2, 0));
      addWheels(g, W, L * 0.75, 3, 0.5);
      g.add(cyl(0.28, 0.35, H * 0.45, 8, M.dark, 0, 2.1 + H * 0.2, 0));
      const rotor = new Group();
      rotor.userData.spinRadS = 1.25;
      if (t.id === 'ewr-bar-lock') {
        rotor.add(box(6.4, 1.1, 0.35, M.grey, 0, H * 0.78, 0));
        rotor.add(box(5.6, 0.95, 0.35, M.lightGrey, 0, H * 0.94, 0));
      } else {
        // P-18 Spoon Rest VHF Yagi antenna lattice
        rotor.add(box(7.2, 0.25, 0.25, M.lightGrey, 0, H * 0.82, 0));
        for (const sx of [-3.0, -1.8, -0.6, 0.6, 1.8, 3.0]) rotor.add(box(0.14, 1.6, 1.8, M.grey, sx, H * 0.82, 0));
      }
      g.add(rotor);
      return g;
    }

    // ---- NATO Air Defense & Radars ----
    case 'ihawk-launcher': {
      g.add(box(W * 0.7, 0.55, L * 0.7, M.natoDark, 0, 0.35, 0));
      for (const sx of [-0.85, 0, 0.85]) {
        const m = cyl(0.18, 0.20, 4.8, 8, M.natoOlive, sx, 1.9, 0);
        m.rotation.x = -1.0;
        g.add(m);
      }
      return g;
    }
    case 'ihawk-radar': {
      g.add(box(W * 0.7, 0.85, L * 0.7, M.natoDark, 0, 0.55, 0));
      const hawkRotor = new Group();
      hawkRotor.userData.spinRadS = 1.6;
      for (const sx of [-0.85, 0.85]) {
        const d = new Mesh(new CylinderGeometry(0.95, 0.28, 0.35, 14).rotateX(Math.PI / 2), M.natoOlive);
        d.position.set(sx, 2.2, -0.2);
        hawkRotor.add(d);
      }
      g.add(hawkRotor);
      return g;
    }
    case 'rapier-launcher': {
      g.add(cyl(1.1, 1.25, 0.85, 10, M.natoOlive, 0, 0.6, 0));
      for (const sx of [-0.9, 0.9]) g.add(box(0.45, 0.55, 2.2, M.natoDark, sx, 1.45, 0));
      const dome = new Mesh(new SphereGeometry(0.52, 12, 8), M.grey);
      dome.position.set(0, 1.65, 0);
      g.add(dome);
      return g;
    }
    case 'm163-vads': {
      addTracks(g, W, H, L);
      g.add(box(W * 0.85, 1.25, L * 0.90, M.natoOlive, 0, 1.05, 0));
      g.add(cyl(0.62, 0.72, 0.65, 10, M.natoDark, 0, 1.95, 0));
      const gun = new Mesh(new CylinderGeometry(0.12, 0.14, 1.8, 8).rotateX(Math.PI / 2), M.dark);
      gun.position.set(0, 2.15, -1.2);
      gun.rotation.x = 0.32;
      g.add(gun);
      return g;
    }
    case 'nato-radome': {
      // Iconic white geodesic golf-ball radome atop concrete base (H-1..H-4 Iceland IADS sites!)
      g.add(box(W * 0.88, H * 0.44, L * 0.88, M.concrete, 0, H * 0.22, 0));
      const dome = new Mesh(new SphereGeometry(W * 0.46, 18, 12), M.white);
      dome.position.set(0, H * 0.44 + W * 0.38, 0);
      g.add(dome);
      return g;
    }

    // ---- Armor, IFVs, APCs, Artillery & Trucks ----
    case 't-80bv':
    case 't-72b':
    case 't-55a':
    case 'scorpion': {
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, H * 0.44, L * 0.88, hullMat, 0, H * 0.38, 0));
      const tur = cyl(W * 0.30, W * 0.36, H * 0.32, 12, trimMat, 0, H * 0.74, 0.1);
      g.add(tur);
      const barrel = new Mesh(new CylinderGeometry(0.08, 0.09, L * 0.66, 8).rotateX(Math.PI / 2), M.dark);
      barrel.position.set(0, H * 0.76, -L * 0.45);
      g.add(barrel);
      if (t.id === 't-80bv' || t.id === 't-72b') {
        // Kontakt-1 ERA brick rack on glacis & rear external drum tanks
        g.add(box(W * 0.78, 0.18, 0.9, M.sovietDark, 0, H * 0.58, -L * 0.30));
        for (const sx of [-0.75, 0.75]) {
          const drum = cyl(0.24, 0.24, 0.95, 8, M.rust, sx, H * 0.56, L * 0.44);
          drum.rotation.z = Math.PI / 2;
          g.add(drum);
        }
      }
      return g;
    }
    case 'pt-76': {
      // PT-76B Amphibious Light Tank: long low boat-shaped sloped hull, conical turret, 76mm gun
      addTracks(g, W, H, L);
      g.add(box(W * 0.88, H * 0.36, L * 0.94, hullMat, 0, H * 0.36, 0));
      const prow = box(W * 0.82, H * 0.24, L * 0.22, hullMat, 0, H * 0.40, -L * 0.44);
      prow.rotation.x = 0.24;
      g.add(prow);
      g.add(cyl(W * 0.24, W * 0.38, H * 0.30, 10, trimMat, 0, H * 0.68, -0.25));
      const barrel = new Mesh(new CylinderGeometry(0.06, 0.07, L * 0.58, 8).rotateX(Math.PI / 2), M.dark);
      barrel.position.set(0, H * 0.70, -L * 0.42);
      g.add(barrel);
      return g;
    }
    case 'bmd-1':
    case 'bmd-2':
    case 'bmp-2':
    case 'm113': {
      addTracks(g, W, H, L);
      g.add(box(W * 0.86, H * 0.56, L * 0.90, hullMat, 0, H * 0.46, 0));
      if (t.id !== 'm113') {
        g.add(box(W * 0.48, H * 0.28, L * 0.32, trimMat, 0, H * 0.84, 0.1));
        const cannon = new Mesh(new CylinderGeometry(0.05, 0.06, L * 0.42, 6).rotateX(Math.PI / 2), M.dark);
        cannon.position.set(0, H * 0.86, -L * 0.32);
        g.add(cannon);
        // Roof AT-5 Spandrel ATGM launcher tube
        const atgm = cyl(0.07, 0.07, 1.3, 6, M.missileWhite, 0.42, H * 1.02, 0.05);
        atgm.rotation.x = Math.PI / 2;
        g.add(atgm);
      }
      return g;
    }
    case 'mt-lb': {
      // MT-LB Arctic Amphibious Tracked APC: wide low flat hull, forward sloped cab, small front MG turret
      addTracks(g, W, H, L);
      g.add(box(W * 0.90, H * 0.56, L * 0.92, hullMat, 0, H * 0.46, 0));
      g.add(box(W * 0.84, H * 0.26, L * 0.30, trimMat, 0, H * 0.80, -L * 0.22));
      g.add(cyl(0.32, 0.38, 0.42, 8, trimMat, 0.55, H * 0.92, -L * 0.26));
      return g;
    }
    case 'btr-80':
    case 'btr-60pb':
    case 'lav-25': {
      // 8x8 wheeled APC / recon
      g.add(box(W * 0.86, H * 0.52, L * 0.92, hullMat, 0, H * 0.46, 0));
      addWheels(g, W, L, 4, 0.48);
      g.add(cyl(0.45, 0.62, 0.55, 8, trimMat, 0, H * 0.82, -0.35));
      const gun = new Mesh(new CylinderGeometry(0.05, 0.05, 2.0, 6).rotateX(Math.PI / 2), M.dark);
      gun.position.set(0, H * 0.84, -1.6);
      g.add(gun);
      return g;
    }
    case 'spg-2s1':
    case 'spg-2s3':
    case 'm109': {
      addTracks(g, W, H, L);
      g.add(box(W * 0.88, H * 0.42, L * 0.92, hullMat, 0, H * 0.36, 0));
      g.add(box(W * 0.78, H * 0.46, L * 0.48, trimMat, 0, H * 0.76, L * 0.16));
      const howitzer = new Mesh(new CylinderGeometry(0.10, 0.12, L * 0.72, 8).rotateX(Math.PI / 2), M.dark);
      howitzer.position.set(0, H * 0.82, -L * 0.36);
      howitzer.rotation.x = 0.22;
      g.add(howitzer);
      return g;
    }
    case 'bm-21': {
      // BM-21 Grad 122mm Multiple Rocket Launcher: 6x6 Ural truck + elevated 40-tube rocket pod
      g.add(box(W * 0.88, 1.35, L * 0.28, trimMat, 0, 1.35, -L * 0.30));
      g.add(box(W * 0.92, 0.55, L * 0.64, hullMat, 0, 0.95, L * 0.14));
      addWheels(g, W, L, 3, 0.52);
      const pod = box(1.95, 0.95, 3.1, M.sovietDark, 0, 2.25, L * 0.18);
      pod.rotation.x = 0.34; // elevated rocket tubes
      g.add(pod);
      return g;
    }
    case 'naval-infantry': {
      // 61st Naval Infantry Troop Platoon / Beachhead Emplacement: sandbagged pits, command tent, supply crates & dark-uniformed infantry squads
      g.add(box(W * 0.36, 2.1, L * 0.26, M.sovietDark, -W * 0.20, 1.05, L * 0.15)); // command tent
      g.add(box(2.4, 1.2, 2.0, M.rust, W * 0.22, 0.6, L * 0.22)); // ammo/ration crates
      // Sandbagged firing arcs facing forward (-z)
      for (const sx of [-W * 0.26, 0, W * 0.26]) {
        g.add(box(3.4, 0.85, 1.1, M.sand, sx, 0.42, -L * 0.28));
        // Naval Infantry troopers in iconic black naval-infantry jackets behind sandbags
        for (const ox of [-0.9, 0.1, 1.0]) {
          g.add(box(0.55, 1.45, 0.45, M.black, sx + ox, 0.72, -L * 0.22));
        }
      }
      // Mortar / ATGM tripod pit at center
      g.add(cyl(1.4, 1.5, 0.65, 10, M.sand, 0, 0.32, 0));
      const mortar = cyl(0.12, 0.14, 1.5, 6, M.dark, 0, 1.0, 0);
      mortar.rotation.x = -0.45;
      g.add(mortar);
      return g;
    }
    case 'ural-4320':
    case 'm35-truck': {
      g.add(box(W * 0.92, H * 0.54, L * 0.64, hullMat, 0, H * 0.52, L * 0.16));
      g.add(box(W * 0.86, H * 0.50, L * 0.28, trimMat, 0, H * 0.48, -L * 0.32));
      addWheels(g, W, L, 3, 0.52);
      return g;
    }
    case 'kamaz-fuel': {
      // Fuel tanker truck with cylindrical tank
      g.add(box(W * 0.88, H * 0.52, L * 0.24, hullMat, 0, H * 0.50, -L * 0.36));
      const tank = new Mesh(new CylinderGeometry(W * 0.42, W * 0.42, L * 0.68, 12).rotateX(Math.PI / 2), M.rust);
      tank.position.set(0, H * 0.58, L * 0.14);
      g.add(tank);
      addWheels(g, W, L, 3, 0.52);
      return g;
    }

    // ---- Tactical Infrastructure ----
    case 'fuel-tank': {
      g.add(cyl(W * 0.48, W * 0.48, H, 18, M.lightGrey, 0, H * 0.5, 0));
      return g;
    }
    case 'ammo-dump': {
      g.add(box(W, H * 0.4, L, M.sand, 0, H * 0.2, 0));
      for (const sx of [-W * 0.22, W * 0.22]) for (const sz of [-L * 0.22, L * 0.22]) {
        g.add(box(W * 0.32, H * 0.65, L * 0.32, M.sovietDark, sx, H * 0.52, sz));
      }
      return g;
    }
    case 'has-shelter': {
      // Thick concrete hardened aircraft shelter
      const arch = new CylinderGeometry(W * 0.5, W * 0.5, L, 18, 1, false, -Math.PI / 2, Math.PI);
      arch.rotateX(Math.PI / 2);
      const roof = new Mesh(arch, M.concrete);
      roof.scale.set(1, H / (W * 0.5), 1);
      g.add(roof);
      g.add(box(W * 0.85, H * 0.72, 0.6, M.dark, 0, H * 0.36, -L * 0.5));
      return g;
    }
    case 'farp-pad': {
      const pad = new Mesh(new CircleGeometry(W * 0.48, 24), M.concrete);
      pad.rotation.x = -Math.PI / 2;
      pad.position.y = 0.15;
      g.add(pad);
      g.add(box(W * 0.1, 0.05, W * 0.42, M.padWhite, -W * 0.14, 0.22, 0));
      g.add(box(W * 0.1, 0.05, W * 0.42, M.padWhite, W * 0.14, 0.22, 0));
      g.add(box(W * 0.28, 0.05, W * 0.08, M.padWhite, 0, 0.22, 0));
      return g;
    }
    case 'pontoon-bridge': {
      g.add(box(W, H * 0.7, L, M.grey, 0, H * 0.45, 0));
      for (let z = -L * 0.42; z <= L * 0.42 + 0.1; z += L * 0.14) {
        g.add(box(W * 1.12, H * 0.5, L * 0.08, M.sovietDark, 0, H * 0.25, z));
      }
      return g;
    }
    case 'qra-lightning':
    case 'qra-f15c':
    case 'parked-f5e':
    case 'qra-mig23':
    case 'qra-mig29':
    case 'qra-su27':
    case 'qra-mig31':
    case 'parked-su25':
    case 'parked-mi24v':
    case 'parked-il76md':
    case 'parked-an22':
    case 'parked-an12':
    case 'parked-mi8': {
      const entry = PARKED_TARGETS[t.id] ?? { id: 'mig-29', lift: 1.55 };
      const model = makeUnitModel('aircraft', entry.id);
      if (model) {
        model.setGear(true);
        model.show(1);
        model.group.position.y = standHeightM('aircraft', entry.id);
        g.add(model.group);
        return g;
      }
      const built = buildSimpleAircraftMesh(entry.id);
      if (built) {
        built.group.position.y = entry.lift;
        g.add(built.group);
      } else {
        g.add(box(W * 0.3, H * 0.5, L * 0.9, M.grey, 0, 1.4, 0));
      }
      return g;
    }
    default:
      return null;
  }
}
