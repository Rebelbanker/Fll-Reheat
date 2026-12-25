import {
  AddEquation, BoxGeometry, CircleGeometry, CustomBlending, CylinderGeometry, DstColorFactor, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, OneFactor, SphereGeometry, Vector3, ZeroFactor,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { dot, float, positionGeometry, smoothstep, uniform, vec3, vec4 } from 'three/tsl';
import { runwayFrame, type RunwaySpec, type World } from '../sim';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';
import { addParkedGear } from './theaterAtmosphere';
import { bearingVector, type AirfieldLayout } from '../world/airfieldLayout';
import { SKY_LIGHT } from './sky';
import type { TslVal } from './tsl/noiseNodes';

// Living 1986 NAS Keflavik Cold War NATO Air Base Scenery & Ambient Pattern Traffic.
// Populates Keflavik (BIKF) with:
//   - Hardened Aircraft Shelters: with a layout the 13 of 1986 are drawn by airfieldBuildings.ts, without one 6 stand-ins are drawn here
//   - Parked QRA & ramp aircraft: RAF Lightning F.6 and HH-3E; 57th FIS F-15Cs once NATO relief has arrived
//   - Animated ATC Surveillance Radar Tower (rotating ASR-8 dish + IFF bar + blinking red aviation obstruction beacons)
//   - High-visibility NATO Oshkosh P-19 Fire Crash Tenders with flashing red/amber lightbars + JP-4 fuel bowsers
//   - After relief, an F-15C flying a wide visual circuit clear of the active runways.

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

const POOL_R_M = 26;

/** A pool of floodlight. It multiplies the picture (as in lampGlow.ts), so pale concrete lights up and black asphalt hardly does. */
function floodPoolMaterial(on: TslVal): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -16 });
  m.blending = CustomBlending;
  m.blendEquation = AddEquation;
  m.blendSrc = DstColorFactor;
  m.blendDst = OneFactor;
  m.blendSrcAlpha = ZeroFactor;
  m.blendDstAlpha = OneFactor;
  const p = positionGeometry.xz.div(POOL_R_M);
  const r2 = dot(p, p);
  const fall = float(1).div(float(1).add(r2.mul(4)));
  m.colorNode = vec4(vec3(1.0, 0.68, 0.34).mul(fall.mul(fall)).mul(float(1).sub(smoothstep(0.35, 1.0, r2))).mul(on).mul(6), 1);
  return m;
}

/** Build a parked PBR static NATO aircraft standing cleanly on its undercarriage height. */
function buildStaticAircraft(id: string, wheelLiftM: number): Group | null {
  const built = buildSimpleAircraftMesh(id);
  if (!built) return null;
  const g = new Group();
  built.group.position.y = wheelLiftM;
  addParkedGear(g, wheelLiftM);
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
/** What of NATO's air force is at Keflavík for this sortie. */
export interface KeflavikForce {
  /** The F-15Cs arrive with NATO relief. */
  reliefArrived: boolean;
  /** Lightnings still on strength. */
  lightnings: number;
}

export function buildKeflavikBase(primaryRunway: RunwaySpec, world: World, force: KeflavikForce = { reliefArrived: false, lightnings: 10 }, layout?: AirfieldLayout): KeflavikBaseRig {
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
  const floodBulbMat = new MeshBasicMaterial({ color: '#ffb85c', toneMapped: false });
  const floodLight = uniform(0);
  const floodPoolMat = floodPoolMaterial(floodLight as unknown as TslVal);
  const nightGroup = new Group();
  nightGroup.visible = false;
  group.add(nightGroup);
  const floodPoolGeo = new CircleGeometry(POOL_R_M, 24);
  floodPoolGeo.rotateX(-Math.PI / 2);

  const placeAt = (obj: Group | Mesh, along: number, across: number, yawRel = 0, yOffset = 0): void => {
    const x = rw.x0 + rw.ux * along + lx * across;
    const y = rw.y0 + rw.uy * along + ly * across;
    const z = world.groundHeight(x, y);
    if (z < 1) return;
    obj.position.set(x, z + yOffset, -y);
    obj.rotation.y = rwYaw + yawRel;
    group.add(obj);
  };

  /** At a place on the map, nose along a compass heading. */
  const placeOn = (obj: Group | Mesh, x: number, y: number, headingDeg: number, yOffset = 0): void => {
    obj.position.set(x, world.groundHeight(x, y) + yOffset, -y);
    obj.rotation.y = -(headingDeg * Math.PI) / 180;
    group.add(obj);
  };
  const lightPool = (x: number, y: number, size: number): void => {
    const pool = new Mesh(floodPoolGeo, floodPoolMat);
    pool.renderOrder = 11;
    pool.scale.set(size, 1, size);
    pool.position.set(x, world.groundHeight(x, y) + 0.34, -y);
    nightGroup.add(pool);
  };

  // 1. QRA Hardened Aircraft Shelter (HAS) dispersal complex along the south-west alert apron
  const lightningsParked = Math.min(3, force.lightnings);
  const qraJetIds: Array<string | null> = Array.from({ length: 5 }, (_, i) =>
    i < lightningsParked ? 'lightning-f6' : force.reliefArrived && i >= 3 ? 'f-15c' : null);
  const shelters = layout?.buildings.filter((b) => b.kind === 'shelter') ?? [];
  // The shelters themselves are buildings of the layout; here is what stands in front of them.
  shelters.forEach((s, i) => {
    const [dx, dy] = bearingVector(s.doors ?? 0);
    lightPool(s.x + dx * 32, s.y + dy * 32, 0.75);
    const bulb = new Mesh(new BoxGeometry(1.6, 0.35, 0.45), floodBulbMat);
    bulb.position.set(s.x + dx * 21.3, world.groundHeight(s.x, s.y) + 7.2, -(s.y + dy * 21.3));
    bulb.rotation.y = -((s.doors ?? 0) * Math.PI) / 180;
    nightGroup.add(bulb);
    const jetId = i % 2 === 0 ? qraJetIds[i / 2] : null;
    const jet = jetId ? buildStaticAircraft(jetId, 2.1) : null;
    if (jet) placeOn(jet, s.x + dx * 34, s.y + dy * 34, s.doors ?? 0, 0.2);
  });
  for (let i = 0; i < (layout ? 0 : 6); i++) {
    const along = 360 + i * 74;
    const across = 275;
    const has = buildHasShelter(concrete, darkSteel, interior, berm);
    // Face shelter doors toward the runway (-across side)
    placeAt(has, along, across, Math.PI, -0.15);

    // Night HAS overhead sodium flood fixture & soft apron light pool
    const bulb = new Mesh(new BoxGeometry(1.6, 0.35, 0.45), floodBulbMat);
    const pool = new Mesh(floodPoolGeo, floodPoolMat);
    const fx = rw.x0 + rw.ux * along + lx * (across - 20);
    const fy = rw.y0 + rw.uy * along + ly * (across - 20);
    const fz = world.groundHeight(fx, fy);
    if (fz >= 1) {
      bulb.position.set(fx, fz + 10.6, -fy);
      bulb.rotation.y = rwYaw + Math.PI;
      pool.position.set(fx - lx * 6, fz + 0.32, -(fy - ly * 6));
      nightGroup.add(bulb, pool);
    }

    // Park 4 alert QRA jets ready on the dispersal aprons right outside open HAS doors!
    const jetId = qraJetIds[i];
    if (jetId) {
      const jet = buildStaticAircraft(jetId, 2.1);
      if (jet) {
        placeAt(jet, along + (i % 2 === 0 ? 2 : -2), across - 29, -Math.PI * 0.5 + (i % 2 === 0 ? 0.12 : -0.12), 0.1);
      }
    }
  }

  // 2. Main NATO Patrol & AWACS Ramp (north-east side, clear of taxiways)
  const rampSpecs: Array<{ id: string; along: number; across: number; yaw: number; lift: number }> = [
    { id: 'hh-3e', along: 1180, across: -215, yaw: Math.PI * 0.25, lift: 2.0 },
  ];
  for (const r of layout ? [] : rampSpecs) {
    const ac = buildStaticAircraft(r.id, r.lift);
    if (ac) placeAt(ac, r.along, r.across, r.yaw, 0.05);
  }

  // 2b. Night apron floodlight pools around NATO ramp & ATC tower
  for (const s of layout?.stands ?? []) {
    const [ux, uy] = bearingVector(s.hdg);
    lightPool(s.x + ux * 6, s.y + uy * 6, s.size === 'heavy' ? 1.5 : 1);
  }
  for (const [along, across, sc] of layout ? [] : ([[1040, -195, 1.35], [1180, -215, 1.25]] as const)) {
    const px = rw.x0 + rw.ux * along + lx * across;
    const py = rw.y0 + rw.uy * along + ly * across;
    const pz = world.groundHeight(px, py);
    if (pz >= 1) {
      const pool = new Mesh(floodPoolGeo, floodPoolMat);
      pool.scale.set(sc, 1, sc);
      pool.position.set(px, pz + 0.32, -py);
      nightGroup.add(pool);
    }
  }

  // 3. Dedicated Cold War ATC Radar Tower + Spinning ASR-8 Surveillance Dish + Obstruction Beacons
  const radarTower = new Group();
  const baseShaft = new Mesh(new CylinderGeometry(3.8, 5.2, 24, 8), towerConcrete);
  baseShaft.position.y = 12;
  if (!layout) radarTower.add(baseShaft);

  const cab = new Mesh(new CylinderGeometry(6.4, 5.1, 4.6, 8), towerGlass);
  cab.position.y = 26.2;
  if (!layout) radarTower.add(cab);

  const roofCap = new Mesh(new CylinderGeometry(6.8, 6.6, 0.9, 8), darkSteel);
  roofCap.position.y = 28.9;
  if (!layout) radarTower.add(roofCap);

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

  // The layout's own tower takes the place of this one: only the mast and the turning dish go on its roof.
  const tower = layout?.buildings.find((b) => b.kind === 'tower');
  if (tower) placeOn(radarTower, tower.x, tower.y, 0, tower.h - 29.4);
  else placeAt(radarTower, 1020, -210, 0, -0.3);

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
  if (layout) placeOn(qraRadar, -1240, -545, 0, -0.2);
  else placeAt(qraRadar, 860, 235, 0, -0.2);

  // 4. Oshkosh P-19 Fire Crash Tenders & JP-4 Aviation Fuel Bowsers
  const tender1 = buildCrashTender(crashYellow, darkRubber, towerGlass, crashRedMat, crashAmberMat);
  if (layout) placeOn(tender1, 726, -345, 250, 0.2);
  else placeAt(tender1, 930, -145, Math.PI * 0.48, 0);
  const tender2 = buildCrashTender(crashYellow, darkRubber, towerGlass, crashRedMat, crashAmberMat);
  if (layout) placeOn(tender2, 738, -372, 250, 0.2);
  else placeAt(tender2, 420, 175, -Math.PI * 0.46, 0);

  const bowser1 = buildFuelBowser(olive, tankYellow, darkRubber);
  if (layout) placeOn(bowser1, 868, -455, 20, 0.2);
  else placeAt(bowser1, 560, 225, 0.2, 0);
  const bowser2 = buildFuelBowser(olive, tankYellow, darkRubber);
  if (layout) placeOn(bowser2, 440, -1290, 110, 0.2);
  else placeAt(bowser2, 1350, -205, -0.4, 0);

  // 5. Ambient NATO Pattern Traffic (wide visual racetrack circuits around NAS Keflavik)
  const traffic: TrafficActor[] = [];
  const midX = rw.x0 + rw.ux * (rw.length * 0.5);
  const midY = rw.y0 + rw.uy * (rw.length * 0.5);
  const baseGroundY = world.groundHeight(midX, midY);

  const f15Traffic = force.reliefArrived ? buildTrafficAircraft('f-15c') : null;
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

  const tmpPos = new Vector3();

  const update = (nowS: number): void => {
    const rawNight = SKY_LIGHT.night + SKY_LIGHT.twilight * 0.4;
    const nightK = Math.max(0, Math.min(1, (rawNight - 0.08) / 0.57));
    nightGroup.visible = nightK > 0.01;
    if (nightGroup.visible) {
      floodLight.value = nightK;
      floodBulbMat.color.setRGB(1.4 * nightK, 0.92 * nightK, 0.42 * nightK);
    }
    towerGlass.emissiveIntensity = 0.15 + nightK * 1.45;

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
