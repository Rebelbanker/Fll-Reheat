import {
  BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, SphereGeometry, Vector3,
} from 'three';
import { runwayFrame, type RunwaySpec, type World } from '../sim';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';

// Living 1986 NAS Keflavik Cold War NATO Air Base Scenery & Ambient Pattern Traffic.
// Populates Keflavik (BIKF) with:
//   - 6 Cold War NATO Hardened Aircraft Shelters (HAS) with open steel blast doors & dispersal aprons
//   - Authentic 1986 parked QRA & ramp aircraft (57th FIS F-15C, RAF F-4J(UK), RAF Lightning F.6, USN P-3C Orion, E-3A Sentry, HH-3E)
//   - Animated ATC Surveillance Radar Tower (rotating ASR-8 dish + IFF bar + blinking red aviation obstruction beacons)
//   - High-visibility NATO Oshkosh P-19 Fire Crash Tenders with flashing red/amber lightbars + JP-4 fuel bowsers
//   - 2 ambient NATO pattern traffic aircraft (F-15C QRA & P-3C Orion) flying wide visual racetrack circuits clear of active runways.

export interface KeflavikBaseRig {
  group: Group;
  update: (nowS: number) => void;
}

interface TrafficActor {
  root: Group;
  centerX: number;
  centerY: number;
  groundY: number;
  ux: number;
  uy: number;
  lx: number;
  ly: number;
  legLenM: number;
  turnRadiusM: number;
  altAglM: number;
  speedMs: number;
  phaseOffset: number;
  strobeMat: MeshBasicMaterial;
}

function makeConcreteMat(color: string, roughness = 0.88): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness, metalness: 0.05 });
}

/** Build a single 3rd-generation NATO arched Hardened Aircraft Shelter (HAS) with open steel blast doors. */
function buildHasShelter(concrete: MeshStandardMaterial, darkSteel: MeshStandardMaterial, interior: MeshStandardMaterial, berm: MeshStandardMaterial): Group {
  const g = new Group();
  const W = 24;
  const L = 36;
  const H = 10.5;

  // Concrete dispersal apron pad in front of the shelter
  const pad = new Mesh(new BoxGeometry(W + 10, 0.35, L + 24), concrete);
  pad.position.set(0, 0.16, -6);
  g.add(pad);

  // Curved steel-reinforced concrete arch shell
  const archGeo = new CylinderGeometry(W / 2, W / 2, L, 18, 1, false, -Math.PI / 2, Math.PI);
  archGeo.rotateX(Math.PI / 2);
  const arch = new Mesh(archGeo, concrete);
  arch.scale.set(1, H / (W / 2), 1);
  arch.position.set(0, 0.2, 0);
  g.add(arch);

  // Earth/basalt turf blast berms hugging the shelter flanks
  for (const side of [-1, 1]) {
    const flank = new Mesh(new BoxGeometry(4.2, 4.6, L * 0.96), berm);
    flank.position.set(side * (W * 0.5 + 1.5), 2.1, 0);
    flank.rotation.z = side * 0.32;
    g.add(flank);
  }

  // Recessed shadow interior face + heavy sliding steel blast doors pulled open
  const cavity = new Mesh(new BoxGeometry(W * 0.78, H * 0.72, 0.8), interior);
  cavity.position.set(0, H * 0.36, -L * 0.5 + 0.5);
  g.add(cavity);

  for (const side of [-1, 1]) {
    const door = new Mesh(new BoxGeometry(W * 0.34, H * 0.76, 1.1), darkSteel);
    door.position.set(side * (W * 0.44), H * 0.38, -L * 0.5 - 0.55);
    g.add(door);
  }

  // Rear exhaust blast deflector wall
  const rear = new Mesh(new BoxGeometry(W * 0.85, H * 0.72, 1.4), concrete);
  rear.position.set(0, H * 0.36, L * 0.5 - 0.5);
  g.add(rear);

  return g;
}

/** Build a high-visibility lime-yellow NATO Oshkosh P-19 Fire Crash Tender with flashing lightbars. */
function buildCrashTender(
  yellowMat: MeshStandardMaterial,
  darkMat: MeshStandardMaterial,
  glassMat: MeshStandardMaterial,
  beaconRed: MeshBasicMaterial,
  beaconAmber: MeshBasicMaterial,
): Group {
  const g = new Group();
  const body = new Mesh(new BoxGeometry(3.1, 2.4, 9.2), yellowMat);
  body.position.set(0, 1.75, 0);
  g.add(body);

  const cab = new Mesh(new BoxGeometry(3.0, 1.25, 2.6), glassMat);
  cab.position.set(0, 2.85, -2.9);
  g.add(cab);

  // Water/foam roof turret monitor
  const turret = new Mesh(new CylinderGeometry(0.18, 0.24, 1.6, 8), darkMat);
  turret.rotation.x = Math.PI / 2 - 0.35;
  turret.position.set(0, 3.25, -3.9);
  g.add(turret);

  // 4 heavy off-road wheels
  const wheelGeo = new CylinderGeometry(0.68, 0.68, 0.55, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const x of [-1.55, 1.55]) {
    for (const z of [-2.8, 2.6]) {
      const w = new Mesh(wheelGeo, darkMat);
      w.position.set(x, 0.68, z);
      g.add(w);
    }
  }

  // Twin roof emergency lightbars
  const rLight = new Mesh(new BoxGeometry(0.75, 0.32, 0.45), beaconRed);
  rLight.position.set(-0.7, 3.65, -2.5);
  g.add(rLight);
  const aLight = new Mesh(new BoxGeometry(0.75, 0.32, 0.45), beaconAmber);
  aLight.position.set(0.7, 3.65, -2.5);
  g.add(aLight);

  return g;
}

/** Build an olive/yellow NATO JP-4 aviation fuel bowser truck. */
function buildFuelBowser(oliveMat: MeshStandardMaterial, tankMat: MeshStandardMaterial, darkMat: MeshStandardMaterial): Group {
  const g = new Group();
  const cab = new Mesh(new BoxGeometry(2.6, 2.3, 3.0), oliveMat);
  cab.position.set(0, 1.65, -4.4);
  g.add(cab);

  const tank = new Mesh(new CylinderGeometry(1.35, 1.35, 8.2, 14), tankMat);
  tank.rotation.x = Math.PI / 2;
  tank.position.set(0, 2.0, 1.2);
  g.add(tank);

  const chassis = new Mesh(new BoxGeometry(2.5, 0.65, 11.4), darkMat);
  chassis.position.set(0, 0.95, 0);
  g.add(chassis);
  return g;
}

/** Build a parked PBR static NATO aircraft standing cleanly on its undercarriage height. */
function buildStaticAircraft(id: string, wheelLiftM: number): Group | null {
  const built = buildSimpleAircraftMesh(id);
  if (!built) return null;
  const g = new Group();
  built.group.position.y = wheelLiftM;
  g.add(built.group);
  return g;
}

/** Build a lightweight ambient NATO traffic aircraft with live nav lights, anti-collision strobe, and headlights. */
function buildTrafficAircraft(id: string): { root: Group; strobeMat: MeshBasicMaterial } | null {
  const built = buildSimpleAircraftMesh(id);
  if (!built) return null;
  const root = new Group();
  root.add(built.group);

  const span = id === 'p-3c' ? 15.0 : 6.4;
  const nose = id === 'p-3c' ? -15.5 : -9.0;

  const portNav = new Mesh(new SphereGeometry(0.55, 8, 6), new MeshBasicMaterial({ color: '#ff362b', toneMapped: false }));
  portNav.position.set(-span, 0.2, 1.5);
  root.add(portNav);

  const stbdNav = new Mesh(new SphereGeometry(0.55, 8, 6), new MeshBasicMaterial({ color: '#2dff6a', toneMapped: false }));
  stbdNav.position.set(span, 0.2, 1.5);
  root.add(stbdNav);

  const landing = new Mesh(new SphereGeometry(0.75, 8, 6), new MeshBasicMaterial({ color: '#fff4d4', toneMapped: false }));
  landing.position.set(0, -0.8, nose);
  root.add(landing);

  const strobeMat = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
  const strobe = new Mesh(new SphereGeometry(0.65, 8, 6), strobeMat);
  strobe.position.set(0, 2.8, 3.2);
  root.add(strobe);

  return { root, strobeMat };
}

/**
 * Construct the 1986 NAS Keflavik Cold War base scenery & animated ATC/traffic rig anchored to the primary runway.
 * Placed cleanly offset from the active runways (across = -240..-440 m and +260..+380 m) to stay 100% clear of flight ops.
 */
export function buildKeflavikBase(primaryRunway: RunwaySpec, world: World): KeflavikBaseRig {
  const group = new Group();
  const rw = runwayFrame(primaryRunway);
  const lx = -rw.uy;
  const ly = rw.ux;
  const rwYaw = Math.atan2(rw.uy, rw.ux);

  const concrete = makeConcreteMat('#7f8387', 0.90);
  const darkSteel = new MeshStandardMaterial({ color: '#414a52', roughness: 0.48, metalness: 0.58 });
  const interior = new MeshStandardMaterial({ color: '#14181d', roughness: 0.96, metalness: 0.02 });
  const berm = makeConcreteMat('#4c5443', 0.95);
  const towerConcrete = makeConcreteMat('#969a9d', 0.84);
  const towerGlass = new MeshStandardMaterial({ color: '#233b4d', roughness: 0.08, metalness: 0.82, emissive: '#2e2212', emissiveIntensity: 0.35 });
  const radarWhite = new MeshStandardMaterial({ color: '#dde3e8', roughness: 0.36, metalness: 0.22 });
  const crashYellow = new MeshStandardMaterial({ color: '#d9d326', roughness: 0.38, metalness: 0.16 });
  const darkRubber = new MeshStandardMaterial({ color: '#23272c', roughness: 0.85, metalness: 0.18 });
  const olive = new MeshStandardMaterial({ color: '#4c563a', roughness: 0.72, metalness: 0.14 });
  const tankYellow = new MeshStandardMaterial({ color: '#c4a644', roughness: 0.44, metalness: 0.28 });

  const beaconRedMat = new MeshBasicMaterial({ color: '#ff2b22', toneMapped: false });
  const crashRedMat = new MeshBasicMaterial({ color: '#ff3428', toneMapped: false });
  const crashAmberMat = new MeshBasicMaterial({ color: '#ffb82e', toneMapped: false });

  const placeAt = (obj: Group | Mesh, along: number, across: number, yawRel = 0, yOffset = 0): void => {
    const x = rw.x0 + rw.ux * along + lx * across;
    const y = rw.y0 + rw.uy * along + ly * across;
    const z = world.groundHeight(x, y);
    if (z < 1) return;
    obj.position.set(x, z + yOffset, -y);
    obj.rotation.y = rwYaw + yawRel;
    group.add(obj);
  };

  // 1. QRA Hardened Aircraft Shelter (HAS) dispersal complex along the south-west alert apron
  const qraJetIds = ['f-15c', 'f-15c', 'f-4j', 'f-4j', 'lightning-f6', 'f-15c'];
  for (let i = 0; i < 6; i++) {
    const along = 360 + i * 74;
    const across = 275;
    const has = buildHasShelter(concrete, darkSteel, interior, berm);
    // Face shelter doors toward the runway (-across side)
    placeAt(has, along, across, Math.PI, -0.15);

    // Park 4 alert QRA jets ready on the dispersal aprons right outside open HAS doors!
    if (i < 5) {
      const jet = buildStaticAircraft(qraJetIds[i]!, 2.1);
      if (jet) {
        placeAt(jet, along + (i % 2 === 0 ? 2 : -2), across - 29, -Math.PI * 0.5 + (i % 2 === 0 ? 0.12 : -0.12), 0.1);
      }
    }
  }

  // 2. Main NATO Patrol & AWACS Ramp (north-east side, clear of taxiways)
  const rampSpecs: Array<{ id: string; along: number; across: number; yaw: number; lift: number }> = [
    { id: 'p-3c', along: 1320, across: -240, yaw: Math.PI * 0.42, lift: 2.8 },
    { id: 'p-3c', along: 1385, across: -248, yaw: Math.PI * 0.45, lift: 2.8 },
    { id: 'e-3a', along: 1520, across: -270, yaw: Math.PI * 0.52, lift: 3.4 },
    { id: 'hh-3e', along: 1180, across: -215, yaw: Math.PI * 0.25, lift: 2.0 },
  ];
  for (const r of rampSpecs) {
    const ac = buildStaticAircraft(r.id, r.lift);
    if (ac) placeAt(ac, r.along, r.across, r.yaw, 0.05);
  }

  // 3. Dedicated Cold War ATC Radar Tower + Spinning ASR-8 Surveillance Dish + Obstruction Beacons
  const radarTower = new Group();
  const baseShaft = new Mesh(new CylinderGeometry(3.8, 5.2, 24, 8), towerConcrete);
  baseShaft.position.y = 12;
  radarTower.add(baseShaft);

  const cab = new Mesh(new CylinderGeometry(6.4, 5.1, 4.6, 8), towerGlass);
  cab.position.y = 26.2;
  radarTower.add(cab);

  const roofCap = new Mesh(new CylinderGeometry(6.8, 6.6, 0.9, 8), darkSteel);
  roofCap.position.y = 28.9;
  radarTower.add(roofCap);

  const radomeMast = new Mesh(new CylinderGeometry(0.9, 1.2, 4.2, 8), darkSteel);
  radomeMast.position.y = 31.3;
  radarTower.add(radomeMast);

  const radarSpin = new Group();
  radarSpin.position.y = 33.8;
  const mainDish = new Mesh(new BoxGeometry(7.8, 2.3, 0.65), radarWhite);
  radarSpin.add(mainDish);
  const iffBar = new Mesh(new BoxGeometry(5.6, 0.45, 0.35), darkSteel);
  iffBar.position.y = 1.65;
  radarSpin.add(iffBar);
  radarTower.add(radarSpin);

  const obBeacon = new Mesh(new SphereGeometry(0.55, 8, 6), beaconRedMat);
  obBeacon.position.set(0, 36.2, 0);
  radarTower.add(obBeacon);

  placeAt(radarTower, 1020, -210, 0, -0.3);

  // Secondary freestanding TACAN/ASR lattice radar dome on the QRA side
  const qraRadar = new Group();
  const qraMast = new Mesh(new CylinderGeometry(1.1, 1.8, 16, 6), darkSteel);
  qraMast.position.y = 8;
  qraRadar.add(qraMast);
  const qraSpin = new Group();
  qraSpin.position.y = 16.8;
  qraSpin.add(new Mesh(new BoxGeometry(6.2, 1.8, 0.55), radarWhite));
  qraRadar.add(qraSpin);
  const qraBeacon = new Mesh(new SphereGeometry(0.45, 8, 6), beaconRedMat);
  qraBeacon.position.set(0, 18.4, 0);
  qraRadar.add(qraBeacon);
  placeAt(qraRadar, 860, 235, 0, -0.2);

  // 4. Oshkosh P-19 Fire Crash Tenders & JP-4 Aviation Fuel Bowsers
  const tender1 = buildCrashTender(crashYellow, darkRubber, towerGlass, crashRedMat, crashAmberMat);
  placeAt(tender1, 930, -145, Math.PI * 0.48, 0);
  const tender2 = buildCrashTender(crashYellow, darkRubber, towerGlass, crashRedMat, crashAmberMat);
  placeAt(tender2, 420, 175, -Math.PI * 0.46, 0);

  const bowser1 = buildFuelBowser(olive, tankYellow, darkRubber);
  placeAt(bowser1, 560, 225, 0.2, 0);
  const bowser2 = buildFuelBowser(olive, tankYellow, darkRubber);
  placeAt(bowser2, 1350, -205, -0.4, 0);

  // 5. Ambient NATO Pattern Traffic (wide visual racetrack circuits around NAS Keflavik)
  const traffic: TrafficActor[] = [];
  const midX = rw.x0 + rw.ux * (rw.length * 0.5);
  const midY = rw.y0 + rw.uy * (rw.length * 0.5);
  const baseGroundY = world.groundHeight(midX, midY);

  const f15Traffic = buildTrafficAircraft('f-15c');
  if (f15Traffic) {
    group.add(f15Traffic.root);
    traffic.push({
      root: f15Traffic.root,
      centerX: midX + lx * 1450,
      centerY: midY + ly * 1450,
      groundY: baseGroundY,
      ux: rw.ux,
      uy: rw.uy,
      lx,
      ly,
      legLenM: 3400,
      turnRadiusM: 1200,
      altAglM: 460,
      speedMs: 148,
      phaseOffset: 0.15,
      strobeMat: f15Traffic.strobeMat,
    });
  }

  const p3Traffic = buildTrafficAircraft('p-3c');
  if (p3Traffic) {
    group.add(p3Traffic.root);
    traffic.push({
      root: p3Traffic.root,
      centerX: midX - lx * 2100,
      centerY: midY - ly * 2100,
      groundY: baseGroundY,
      ux: rw.ux,
      uy: rw.uy,
      lx: -lx,
      ly: -ly,
      legLenM: 4600,
      turnRadiusM: 1700,
      altAglM: 720,
      speedMs: 112,
      phaseOffset: 0.62,
      strobeMat: p3Traffic.strobeMat,
    });
  }

  const tmpPos = new Vector3();

  const update = (nowS: number): void => {
    // Rotate ATC surveillance radar dishes
    radarSpin.rotation.y = nowS * 0.92;
    qraSpin.rotation.y = -nowS * 1.28;

    // Blink red aviation obstruction beacons (0.8 Hz)
    const obsPulse = Math.sin(nowS * 5.0) > 0.15 ? 1 : 0.12;
    beaconRedMat.color.setRGB(1.0 * obsPulse, 0.16 * obsPulse, 0.12 * obsPulse);

    // Alternate red / amber emergency lightbars on crash tenders (3.5 Hz)
    const alt = Math.sin(nowS * 22.0) >= 0;
    crashRedMat.color.setRGB(alt ? 1.4 : 0.18, alt ? 0.18 : 0.04, alt ? 0.14 : 0.03);
    crashAmberMat.color.setRGB(!alt ? 1.4 : 0.22, !alt ? 0.85 : 0.14, !alt ? 0.18 : 0.03);

    // Advance ambient NATO pattern traffic along smooth stadium racetracks
    for (const a of traffic) {
      const L = a.legLenM;
      const R = a.turnRadiusM;
      const perim = 2 * L + 2 * Math.PI * R;
      const s = ((nowS * a.speedMs + a.phaseOffset * perim) % perim + perim) % perim;

      let along = 0;
      let across = 0;
      let tx = 0;
      let ty = 0;
      let bankRad = 0;

      const s1 = L;
      const s2 = s1 + Math.PI * R;
      const s3 = s2 + L;

      if (s < s1) {
        along = -L * 0.5 + s;
        across = -R;
        tx = a.ux;
        ty = a.uy;
        bankRad = 0;
      } else if (s < s2) {
        const theta = (s - s1) / R; // 0 -> PI
        along = L * 0.5 + Math.sin(theta) * R;
        across = -Math.cos(theta) * R;
        tx = Math.cos(theta) * a.ux + Math.sin(theta) * a.lx;
        ty = Math.cos(theta) * a.uy + Math.sin(theta) * a.ly;
        bankRad = 0.42;
      } else if (s < s3) {
        along = L * 0.5 - (s - s2);
        across = R;
        tx = -a.ux;
        ty = -a.uy;
        bankRad = 0;
      } else {
        const theta = (s - s3) / R; // 0 -> PI
        along = -L * 0.5 - Math.sin(theta) * R;
        across = Math.cos(theta) * R;
        tx = -Math.cos(theta) * a.ux - Math.sin(theta) * a.lx;
        ty = -Math.cos(theta) * a.uy - Math.sin(theta) * a.ly;
        bankRad = 0.42;
      }

      const wx = a.centerX + a.ux * along + a.lx * across;
      const wy = a.centerY + a.uy * along + a.ly * across;
      const altWave = Math.sin(nowS * 0.25 + a.phaseOffset * 6.28) * 18;
      tmpPos.set(wx, a.groundY + a.altAglM + altWave, -wy);
      a.root.position.copy(tmpPos);

      // Procedural aircraft nose points along -Z in Three.js; map (tx east, ty north) -> Three (tx, 0, -ty)
      const yaw = Math.atan2(-tx, ty);
      a.root.rotation.order = 'YXZ';
      a.root.rotation.set(0.02, yaw, -bankRad);

      // Crisp double-flash anti-collision strobe
      const f = (nowS * 0.9 + a.phaseOffset * 3.1) % 1;
      const lit = (f < 0.06 || (f > 0.14 && f < 0.20)) ? 1.8 : 0.08;
      a.strobeMat.color.setRGB(lit, lit, lit);
    }
  };

  return { group, update };
}
