import {
  BoxGeometry, BufferAttribute, BufferGeometry, ConeGeometry, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  MeshStandardMaterial, SphereGeometry, Vector2, Vector3, type Material,
} from 'three';
import type { ProceduralAirframe } from './aircraftMeshes';
import { aircraftSkinMaps } from '../pbrTextures';

// 100% original procedural PBR 3D exterior model of the McDonnell Douglas F-4J Phantom II
// (USMC VMFA-232 "Red Devils" Light Gull Grey over Insignia White scheme).
//
// Model axes match aircraftModel.ts & f-4j/aircraft.json:
//   x = right (starboard), y = up, -z = forward (nose), origin at CG (noseToCgM = 8.88 m).
// Key landmarks aligned directly to content/aircraft/f-4j/aircraft.json:
//   - Total length: 17.76 m (z = -8.88 nose tip .. +8.88 tailcone tip)
//   - Wingspan:     11.71 m (wingtips at x = ±5.85, y ≈ -0.36, z ≈ +3.4 with iconic +12° outer dihedral!)
//   - J79 exhausts: (±0.85, -0.71, +4.27) recessed under the bare-titanium aft tailcone heat shield
//   - Cockpit eye:  (0, +0.70, -5.05) inside tandem stepped pilot/RIO canopy with twin ejection seats
//   - Single large swept vertical fin + pivoting rudder (NOT twin fins!)
//   - Iconic -23° anhedral (drooped) all-moving horizontal stabilators that animate with pitch/roll

const SKIN = aircraftSkinMaps();
const pbr = (color: string, roughness: number, metalness: number, skin = true) =>
  new MeshStandardMaterial({
    color, roughness, metalness, envMapIntensity: metalness > 0.5 ? 1.35 : 1.0,
    ...(skin ? { bumpMap: SKIN.bumpMap, bumpScale: 0.012, roughnessMap: SKIN.roughnessMap } : {}),
  });

const M = {
  gullGrey: pbr('#aeb5bb', 0.46, 0.18),
  white: pbr('#e2e6e9', 0.42, 0.14),
  radomeBlack: pbr('#1c1f23', 0.52, 0.12, false),
  antiGlare: pbr('#23272b', 0.88, 0.04, false),
  titanium: pbr('#84817c', 0.28, 0.84),
  heatMetal: pbr('#544f4b', 0.26, 0.88),
  darkThroat: pbr('#121417', 0.90, 0.10, false),
  canopyGlass: new MeshStandardMaterial({ color: '#182b3b', roughness: 0.05, metalness: 0.28, envMapIntensity: 1.65 }),
  canopyFrame: pbr('#495057', 0.48, 0.34, false),
  redFlash: pbr('#c52b28', 0.44, 0.14, false),
  navyBlue: pbr('#1f3864', 0.48, 0.14, false),
  yellowTip: pbr('#d8b22e', 0.46, 0.16, false),
  gunMetal: pbr('#34393f', 0.36, 0.72, false),
};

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

const box = (w: number, h: number, l: number, mat: Material, x = 0, y = 0, z = 0): Mesh => {
  const m = new Mesh(new BoxGeometry(w, h, l), mat);
  m.position.set(x, y, z);
  return m;
};

/** Build a detailed, original procedural PBR 3D McDonnell Douglas F-4J Phantom II airframe. */
export function buildF4jPhantom(): ProceduralAirframe {
  const g = new Group();
  const tails: Group[] = [];
  const CG = 8.88; // noseToCgM from content/aircraft/f-4j/aircraft.json
  const Z = (fx: number) => fx - CG; // fx = metres aft of nose tip -> model z

  // 1. Pointed AN/AWG-10 radar radome nose + stainless pitot probe
  const radomePts: Array<[number, number]> = [
    [0.0, 0.01], [0.45, 0.14], [1.15, 0.30], [1.95, 0.46], [2.65, 0.58],
  ];
  const radGeo = new LatheGeometry(radomePts.map(([fx, r]) => new Vector2(r, fx)), 20);
  radGeo.rotateX(Math.PI / 2);
  radGeo.translate(0, -0.08, -CG);
  radGeo.scale(0.95, 0.88, 1);
  g.add(new Mesh(radGeo, M.radomeBlack));

  const pitot = new Mesh(new CylinderGeometry(0.012, 0.024, 0.85, 8).rotateX(Math.PI / 2), M.titanium);
  pitot.position.set(0, -0.08, -CG - 0.40);
  g.add(pitot);

  // 2. Main fuselage (drooped nose section -> deep center fuselage -> tapered titanium aft tailcone!)
  const fusePts: Array<[number, number]> = [
    [2.60, 0.58], [3.80, 0.72], [5.40, 0.84], [7.80, 0.94],
    [11.20, 0.96], [13.20, 0.84], [14.20, 0.66],
  ];
  const fuseGeo = new LatheGeometry(fusePts.map(([fx, r]) => new Vector2(r, fx)), 24);
  fuseGeo.rotateX(Math.PI / 2);
  fuseGeo.translate(0, 0.0, -CG);
  fuseGeo.scale(1.06, 0.96, 1);
  g.add(new Mesh(fuseGeo, M.gullGrey));

  // Insignia White lower fuselage belly fairing (classic high-vis USN/USMC two-tone demarcation)
  g.add(box(1.58, 0.44, 9.6, M.white, 0, -0.68, Z(8.6)));
  // Dorsal spine fairing behind rear canopy tapering smoothly into the tail fin root
  g.add(box(0.76, 0.48, 7.4, M.gullGrey, 0, 0.84, Z(10.6)));
  // Anti-glare panel in front of windscreen
  g.add(box(0.68, 0.08, 1.35, M.antiGlare, 0, 0.54, Z(3.15)));

  // 3. Bare-titanium heat-shielded aft fuselage & extended tailcone overhanging the twin J79 nozzles
  const tailConePts: Array<[number, number]> = [
    [13.0, 0.62], [14.5, 0.54], [16.2, 0.38], [17.35, 0.22], [17.76, 0.08],
  ];
  const tcGeo = new LatheGeometry(tailConePts.map(([fx, r]) => new Vector2(r, fx)), 18);
  tcGeo.rotateX(Math.PI / 2);
  tcGeo.translate(0, 0.16, -CG);
  tcGeo.scale(1.22, 0.74, 1);
  g.add(new Mesh(tcGeo, M.titanium));

  // Under-tail arresting hook
  const hook = new Mesh(new CylinderGeometry(0.035, 0.045, 2.3, 8).rotateX(Math.PI / 2 + 0.08), M.heatMetal);
  hook.position.set(0, -0.34, Z(15.6));
  g.add(hook);

  // 4. Twin rectangular splitter-plate side air intakes + J79 engine ducts & turkey-feather nozzles
  //    Exhaust nozzles sit right at (±0.85, -0.71, +4.27) matching aircraft.json exhaustM!
  for (const s of [-1, 1]) {
    // Upper intake fairing (Gull Grey) & lower cheek (Insignia White)
    g.add(box(0.74, 0.68, 7.6, M.gullGrey, s * 0.96, -0.10, Z(9.1)));
    g.add(box(0.72, 0.40, 7.2, M.white, s * 0.95, -0.58, Z(9.2)));
    // Signature F-4 angled boundary-layer splitter plate standing proud ahead of the intake lip
    const splitter = box(0.07, 1.06, 0.95, M.white, s * 0.66, -0.22, Z(5.15));
    splitter.rotation.y = s * 0.08;
    g.add(splitter);
    // Dark intake mouth throat
    g.add(box(0.58, 0.88, 0.24, M.darkThroat, s * 0.99, -0.22, Z(5.32)));
    // Bare titanium aft engine nacelle bay
    g.add(box(0.68, 0.64, 2.1, M.titanium, s * 0.86, -0.62, Z(12.2)));
    // J79-GE-10B recessed burner can nozzle aligned to (±0.85, -0.71, +4.27)
    const can = new Mesh(new CylinderGeometry(0.42, 0.46, 0.95, 16).rotateX(Math.PI / 2), M.heatMetal);
    can.position.set(s * 0.85, -0.71, 4.10);
    g.add(can);
    const core = new Mesh(new CylinderGeometry(0.35, 0.35, 0.18, 14).rotateX(Math.PI / 2), M.darkThroat);
    core.position.set(s * 0.85, -0.71, 4.54);
    g.add(core);
  }

  // 5. Tandem stepped 2-seat cockpit canopy (pilot front, RIO aft) + dark ejection seat headrests
  const canopyFront = new Mesh(new SphereGeometry(1, 18, 12), M.canopyGlass);
  canopyFront.scale.set(0.50, 0.46, 1.55);
  canopyFront.position.set(0, 0.72, Z(4.75));
  g.add(canopyFront);

  const canopyAft = new Mesh(new SphereGeometry(1, 18, 12), M.canopyGlass);
  canopyAft.scale.set(0.49, 0.44, 1.45);
  canopyAft.position.set(0, 0.76, Z(6.45));
  g.add(canopyAft);

  // Canopy divider arch & longitudinal canopy sills
  g.add(box(0.96, 0.42, 0.20, M.canopyFrame, 0, 0.78, Z(5.60)));
  g.add(box(0.18, 0.28, 0.16, M.antiGlare, 0, 0.78, Z(4.85))); // Front Martin-Baker seat headrest
  g.add(box(0.18, 0.28, 0.16, M.antiGlare, 0, 0.80, Z(6.30))); // Rear RIO seat headrest

  // 6. Iconic Cranked F-4 Wing: flat broad inner wing + upturned +12° dihedral outer folding panels + dogtooth!
  const P = (fx: number, ry: number, up: number) => new Vector3(ry, up, Z(fx));
  for (const s of [1, -1]) {
    // Inner broad swept wing (root x = 1.15 -> fold hinge x = 3.85, nearly level low-mounted)
    const i0 = P(6.35, s * 1.10, -0.58);
    const i1 = P(9.45, s * 3.85, -0.62);
    const i2 = P(12.25, s * 3.85, -0.62);
    const i3 = P(12.35, s * 1.10, -0.58);
    g.add(new Mesh(quadPanel(s > 0 ? i0 : i3, s > 0 ? i1 : i2, s > 0 ? i2 : i1, s > 0 ? i3 : i0, 0.24), M.gullGrey));

    // Outer upturned wing panel (+12° dihedral from x = 3.85 -> tip x = 5.85, y = -0.62 -> -0.22; leading-edge dogtooth!)
    const o0 = P(9.10, s * 3.85, -0.62); // signature leading-edge dogtooth notch forward of hinge
    const o1 = P(11.35, s * 5.85, -0.20);
    const o2 = P(12.55, s * 5.85, -0.20);
    const o3 = P(12.25, s * 3.85, -0.62);
    g.add(new Mesh(quadPanel(s > 0 ? o0 : o3, s > 0 ? o1 : o2, s > 0 ? o2 : o1, s > 0 ? o3 : o0, 0.18), M.gullGrey));

    // White wing underside accent & flap strips
    const u0 = P(11.6, s * 1.35, -0.71);
    const u1 = P(11.6, s * 3.75, -0.73);
    const u2 = P(12.3, s * 3.75, -0.73);
    const u3 = P(12.3, s * 1.35, -0.71);
    g.add(new Mesh(quadPanel(s > 0 ? u0 : u3, s > 0 ? u1 : u2, s > 0 ? u2 : u1, s > 0 ? u3 : u0, 0.05), M.white));

    // Upper-wing national insignia bar (low-profile navy blue + white)
    g.add(box(0.85, 0.04, 0.42, M.navyBlue, s * 2.55, -0.47, Z(10.15)));
    g.add(box(0.80, 0.045, 0.14, M.white, s * 2.55, -0.465, Z(10.15)));

    // Small boundary-layer wing fence at fold joint
    g.add(box(0.05, 0.22, 1.35, M.white, s * 3.85, -0.45, Z(10.6)));
  }

  // 7. Signature SINGLE Large Swept Vertical Tail Fin + Pivoting Rudder + VMFA-232 Red Devils Tail Flash!
  const finRootY = 0.60;
  const finTopY = 3.12;
  const f0 = P(12.85, 0, finRootY);
  const f1 = P(15.65, 0, finTopY);
  const f2 = P(17.10, 0, finTopY);
  const f3 = P(16.65, 0, finRootY);
  g.add(new Mesh(quadPanel(f0, f1, f2, f3, 0.20), M.gullGrey));

  // Dorsal RWR / ECM fairing pod on top leading edge of fin (iconic F-4J detail!)
  const finCap = new Mesh(new CylinderGeometry(0.11, 0.13, 1.55, 10).rotateX(Math.PI / 2), M.redFlash);
  finCap.position.set(0, finTopY + 0.02, Z(16.30));
  g.add(finCap);

  // Red Devils VMFA-232 diagonal tail band
  const band0 = P(14.55, 0, finRootY + 1.15);
  const band1 = P(15.10, 0, finRootY + 1.62);
  const band2 = P(16.95, 0, finRootY + 1.62);
  const band3 = P(16.82, 0, finRootY + 1.15);
  g.add(new Mesh(quadPanel(band0, band1, band2, band3, 0.22), M.redFlash));

  // Pivoting rudder group at trailing edge of fin (animated by aircraftModel.ts!)
  const rudder = new Group();
  rudder.position.set(0, finRootY, Z(16.55));
  const r0 = new Vector3(0, 0, 0);
  const r1 = new Vector3(0, finTopY - finRootY - 0.15, 0.35);
  const r2 = new Vector3(0, finTopY - finRootY - 0.15, 0.92);
  const r3 = new Vector3(0, 0, 0.78);
  rudder.add(new Mesh(quadPanel(r0, r1, r2, r3, 0.14), M.white));
  g.add(rudder);

  // 8. Signature Strongly Anhedral (-23° DROOPED!) All-Moving Horizontal Stabilators (animated by aircraftModel.ts!)
  const ANHEDRAL_RAD = (23 * Math.PI) / 180;
  for (const s of [1, -1]) {
    const stab = new Group();
    stab.position.set(s * 0.56, 0.12, Z(15.95));
    const span = 2.25;
    const drop = -Math.sin(ANHEDRAL_RAD) * span;
    const outX = s * Math.cos(ANHEDRAL_RAD) * span;
    const q0 = new Vector3(0, 0, -0.88);
    const q1 = new Vector3(outX, drop, 0.42);
    const q2 = new Vector3(outX, drop, 1.38);
    const q3 = new Vector3(0, 0, 1.05);
    stab.add(new Mesh(quadPanel(s > 0 ? q0 : q3, s > 0 ? q1 : q2, s > 0 ? q2 : q1, s > 0 ? q3 : q0, 0.13), M.titanium));
    // Metallic leading edge strip
    const le0 = new Vector3(0, 0.02, -0.92);
    const le1 = new Vector3(outX, drop + 0.02, 0.38);
    const le2 = new Vector3(outX, drop + 0.02, 0.55);
    const le3 = new Vector3(0, 0.02, -0.68);
    stab.add(new Mesh(quadPanel(s > 0 ? le0 : le3, s > 0 ? le1 : le2, s > 0 ? le2 : le1, s > 0 ? le3 : le0, 0.14), M.white));
    g.add(stab);
    tails.push(stab);
  }

  // 9. Centerline SUU-23/A 20mm Vulcan gunpod fairing under fuselage belly (matches F-4J's 1200-rd gunpod!)
  const gunpod = new Mesh(new CylinderGeometry(0.19, 0.22, 3.6, 12).rotateX(Math.PI / 2), M.gullGrey);
  gunpod.position.set(0, -1.04, Z(8.4));
  g.add(gunpod);
  const gunNose = new Mesh(new ConeGeometry(0.19, 0.72, 12).rotateX(-Math.PI / 2), M.gunMetal);
  gunNose.position.set(0, -1.04, Z(6.24));
  g.add(gunNose);
  const muzzle = new Mesh(new CylinderGeometry(0.06, 0.06, 0.25, 8).rotateX(Math.PI / 2), M.darkThroat);
  muzzle.position.set(0, -1.04, Z(5.82));
  g.add(muzzle);

  // Subtle side-fuselage cockpit rescue arrow & VMFA-232 nose stripe
  for (const s of [-1, 1]) {
    g.add(box(0.04, 0.14, 0.70, M.yellowTip, s * 0.74, 0.12, Z(4.75)));
  }

  return { group: g, tails, rudder };
}
