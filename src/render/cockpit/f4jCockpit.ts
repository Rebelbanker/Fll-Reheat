import {
  BoxGeometry, CanvasTexture, CircleGeometry, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, RingGeometry, SRGBColorSpace, TorusGeometry, Vector3,
  type Object3D, type Texture,
} from 'three';
import { Collector, P, beam, cylinderAlong, quad } from './geom';
import { HeadUpDisplay } from './headUp';
import { InstrumentAtlas, type AtlasName } from './instruments';
import { LiveText, clickPad, liveToggle, type LiveToggle } from './liveControls';
import { Mfd, MovingMap, type CockpitContext } from './mfd';
import { Panel, type PanelMaterials } from './panel';
import { cockpitCrinkleMaps, cockpitPanelMaps } from '../pbrTextures';
import type { CockpitBuild, CockpitEye } from './tsr2Cockpit';

// Dedicated McDonnell Douglas F-4J Phantom II front cockpit (1969 USMC VMFA-232 Red Devils layout).
// Designed around F-4J_COCKPIT.INI's real Phantom II ergonomics:
//  - Heavy 3-piece flat armored windscreen with thick bow frames & 3 rear-view mirrors.
//  - Classic optical Lead-Computing Gunsight pedestal on the matte-black glareshield + pillar AoA indexer.
//  - Hooded circular green-phosphor AN/AWG-10 radar scope in the upper center pedestal.
//  - Full 1969 analog steam-gauge main instrument panel (ADI, HSI, IAS/Mach, Altimeter, VVI, AoA, G-Meter,
//    twin J79 Engine Monitor, Internal Fuel Counter, Clock, AN/ALR-45 RWR scope, Caution Matrix).
//  - Martin-Baker Mk H7 ejection seat with twin yellow-and-black face-curtain handles, center combat stick,
//    twin J79 throttle levers, clickable Landing Gear & Armament switches, and rain-streaked Fresnel glass.

const SILL_Y = -0.28;
const CONSOLE_Y = -0.58;
const FLOOR_Y = -1.12;
const CONSOLE_IN = 0.25;
const CONSOLE_OUT = 0.50;
const CONSOLE_D0 = -0.48;
const CONSOLE_D1 = 0.62;
const REAR_D = -0.54;
const ARCH_D = 0.76;
const FWD_D = 1.18;

export function buildF4jCockpit(_eye: CockpitEye, opts: { envMap?: Texture; maxAnisotropy?: number } = {}): CockpitBuild {
  const aniso = opts.maxAnisotropy ?? 4;

  // ---------------- materials ----------------
  const stripeTex = stripeTexture();
  const CRINKLE = cockpitCrinkleMaps();
  const PANEL_TEX = cockpitPanelMaps();
  const M = {
    tub: new MeshStandardMaterial({ color: '#5b6268', roughness: 0.78, metalness: 0.08, bumpMap: PANEL_TEX.bumpMap, bumpScale: 0.004, roughnessMap: PANEL_TEX.roughnessMap, side: DoubleSide }),
    tubDark: new MeshStandardMaterial({ color: '#383d42', roughness: 0.84, metalness: 0.08, bumpMap: PANEL_TEX.bumpMap, bumpScale: 0.004, roughnessMap: PANEL_TEX.roughnessMap, side: DoubleSide }),
    antiGlare: new MeshStandardMaterial({ color: '#151719', roughness: 0.95, bumpMap: CRINKLE.bumpMap, bumpScale: 0.005, roughnessMap: CRINKLE.roughnessMap, side: DoubleSide }),
    frame: new MeshStandardMaterial({ color: '#2b2f34', roughness: 0.54, metalness: 0.30, bumpMap: PANEL_TEX.bumpMap, bumpScale: 0.003, roughnessMap: PANEL_TEX.roughnessMap }),
    frameDark: new MeshStandardMaterial({ color: '#1d2024', roughness: 0.62, metalness: 0.20, bumpMap: PANEL_TEX.bumpMap, bumpScale: 0.003 }),
    bezel: new MeshStandardMaterial({ color: '#17191c', roughness: 0.52, metalness: 0.16, bumpMap: CRINKLE.bumpMap, bumpScale: 0.003 }),
    knob: new MeshStandardMaterial({ color: '#111315', roughness: 0.42 }),
    grip: new MeshStandardMaterial({ color: '#26292d', roughness: 0.54 }),
    metal: new MeshStandardMaterial({ color: '#aeb4ba', roughness: 0.28, metalness: 0.86 }),
    mirror: new MeshStandardMaterial({ color: '#dce6ef', roughness: 0.04, metalness: 0.96, envMapIntensity: 1.25 }),
    white: new MeshStandardMaterial({ color: '#e5e5df', roughness: 0.6 }),
    red: new MeshStandardMaterial({ color: '#ba241e', roughness: 0.5 }),
    stripe: new MeshStandardMaterial({ map: stripeTex, roughness: 0.58 }),
    cushion: new MeshStandardMaterial({ map: cushionTexture(), roughness: 1 }),
    seatFrame: new MeshStandardMaterial({ color: '#25282b', roughness: 0.72, metalness: 0.2 }),
    rubber: new MeshStandardMaterial({ color: '#141517', roughness: 0.95 }),
    glass: new MeshStandardMaterial({
      color: '#c9e0e8', transparent: true, opacity: 0.08, roughness: 0.04, metalness: 0.06, depthWrite: false, side: DoubleSide,
      envMapIntensity: 0.9,
    }),
    combiner: new MeshStandardMaterial({
      color: '#9affc2', transparent: true, opacity: 0.12, roughness: 0.05, depthWrite: false, side: DoubleSide, envMapIntensity: 0.45,
    }),
    screen: new MeshStandardMaterial({ color: '#040806', roughness: 0.14, metalness: 0.18 }),
  };

  // Canopy grazing Fresnel tint & airspeed-swept rain droplets/streaks
  const glassUniforms = { uRain: { value: 0 }, uTime: { value: 0 }, uFlow: { value: 1 } };
  M.glass.onBeforeCompile = (shader) => {
    shader.uniforms.uRain = glassUniforms.uRain;
    shader.uniforms.uTime = glassUniforms.uTime;
    shader.uniforms.uFlow = glassUniforms.uFlow;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCanopyPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCanopyPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uRain;
        uniform float uTime;
        uniform float uFlow;
        varying vec3 vCanopyPos;
        float rHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        float canFresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 3.2);
        vec3 arTint = mix(vec3(0.42, 0.64, 0.78), vec3(0.76, 0.68, 0.52), smoothstep(0.35, 0.9, canFresnel));
        gl_FragColor.rgb += arTint * canFresnel * 0.15;
        gl_FragColor.a = clamp(gl_FragColor.a + canFresnel * 0.11, 0.0, 0.42);
        if (uRain > 0.01) {
          float speed = mix(0.55, 4.4, clamp(uFlow, 0.0, 1.0));
          vec2 gUv = vec2(atan(vCanopyPos.x, max(vCanopyPos.y + 0.45, 0.05)) * 22.0, -vCanopyPos.z * 16.0);
          vec2 pA = vec2(gUv.x, gUv.y + uTime * speed);
          vec2 cellA = floor(pA);
          vec2 fA = fract(pA);
          float hA = rHash(cellA);
          vec2 jA = vec2(0.25 + 0.5 * rHash(cellA + 3.1), 0.25 + 0.5 * rHash(cellA + 7.9));
          float stretch = mix(1.0, 0.18, clamp(uFlow, 0.0, 1.0));
          float dropA = smoothstep(0.18, 0.02, length((fA - jA) * vec2(1.8, stretch))) * step(0.76, hA);
          vec2 pB = vec2(gUv.x * 1.65 + 7.3, gUv.y * 1.35 + uTime * speed * 1.32);
          vec2 cellB = floor(pB);
          vec2 fB = fract(pB);
          vec2 jB = vec2(0.25 + 0.5 * rHash(cellB + 5.4), 0.25 + 0.5 * rHash(cellB + 11.2));
          float dropB = smoothstep(0.15, 0.02, length((fB - jB) * vec2(2.0, stretch * 0.9))) * step(0.80, rHash(cellB));
          float rainMask = clamp((dropA + dropB * 0.75) * uRain, 0.0, 1.0);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.84, 0.90, 0.96), rainMask * 0.58);
          gl_FragColor.a = clamp(gl_FragColor.a + rainMask * 0.20, 0.0, 0.44);
        }`,
      );
  };
  M.glass.customProgramCacheKey = () => 'sf2-f4j-canopy-rain';

  const PM: PanelMaterials = { knob: M.knob, metal: M.metal, white: M.white, red: M.red, stripe: M.stripe };

  const root = new Group();
  root.name = 'f4j-cockpit';
  const art = new Group();
  root.add(art);
  const C = new Collector();
  const glassC = new Collector();
  const pickables: Object3D[] = [];

  // ---------------- Heavy 3-Piece Armored Phantom Windscreen & Canopy ----------------
  const sillHalfW = (d: number) => {
    const t = Math.max(0, Math.min(1, (d - REAR_D) / (FWD_D - REAR_D)));
    return 0.45 - 0.11 * t * t;
  };

  // Armored flat center windshield corners
  const WS_TOP_L = P(-0.165, 0.34, ARCH_D);
  const WS_TOP_R = P(0.165, 0.34, ARCH_D);
  const WS_BOT_L = P(-0.20, -0.115, FWD_D);
  const WS_BOT_R = P(0.20, -0.115, FWD_D);

  // Side quarter-window corners at the canopy bow arch and sill base
  const ARCH_MID_L = P(-0.37, 0.16, ARCH_D - 0.05);
  const ARCH_MID_R = P(0.37, 0.16, ARCH_D - 0.05);
  const ARCH_SILL_L = P(-sillHalfW(ARCH_D - 0.14), SILL_Y, ARCH_D - 0.14);
  const ARCH_SILL_R = P(sillHalfW(ARCH_D - 0.14), SILL_Y, ARCH_D - 0.14);
  const FWD_SILL_L = P(-sillHalfW(FWD_D - 0.06), -0.165, FWD_D - 0.06);
  const FWD_SILL_R = P(sillHalfW(FWD_D - 0.06), -0.165, FWD_D - 0.06);

  // Flat 3-piece windscreen glass panes
  glassC.add(quad(WS_BOT_L, WS_BOT_R, WS_TOP_R, WS_TOP_L), M.glass);
  glassC.add(quad(FWD_SILL_L, WS_BOT_L, WS_TOP_L, ARCH_MID_L), M.glass);
  glassC.add(quad(ARCH_SILL_L, FWD_SILL_L, ARCH_MID_L, P(-sillHalfW(ARCH_D - 0.14), -0.02, ARCH_D - 0.12)), M.glass);
  glassC.add(quad(WS_BOT_R, FWD_SILL_R, ARCH_MID_R, WS_TOP_R), M.glass);
  glassC.add(quad(FWD_SILL_R, ARCH_SILL_R, P(sillHalfW(ARCH_D - 0.14), -0.02, ARCH_D - 0.12), ARCH_MID_R), M.glass);

  // Curved upper/aft pilot canopy bubble from ARCH_D back to REAR_D
  const canopyRing = (d: number, topY: number): Vector3[] => {
    const sw = sillHalfW(d);
    const pts: Vector3[] = [];
    const N = 12;
    for (let i = 0; i <= N; i++) {
      const ang = Math.PI - (i / N) * Math.PI; // left sill (PI) -> top (PI/2) -> right sill (0)
      const x = Math.cos(ang) * sw;
      const y = SILL_Y + Math.sin(ang) * (topY - SILL_Y);
      pts.push(P(x, y, d));
    }
    return pts;
  };
  const canopyStations: Array<[number, number]> = [
    [ARCH_D - 0.08, 0.365],
    [0.45, 0.425],
    [0.10, 0.455],
    [-0.22, 0.455],
    [REAR_D, 0.435],
  ];
  const rings = canopyStations.map(([d, topY]) => canopyRing(d, topY));
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i]!;
    const b = rings[i + 1]!;
    for (let j = 0; j < a.length - 1; j++) {
      glassC.add(quad(a[j]!, a[j + 1]!, b[j + 1]!, b[j]!), M.glass);
    }
  }

  // Thick structural Phantom windscreen bow frame & corner pillars
  const addBar = (a: Vector3, b: Vector3, w: number, h: number, mat = M.frame) => {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const nrm = new Vector3(mid.x, Math.max(mid.y + 0.25, 0.1), mid.z * 0.2).normalize();
    const { geo, matrix } = beam(a, b, w, h, nrm);
    C.add(geo, mat, matrix);
  };
  const cylBetween = (a: Vector3, b: Vector3, r: number) => {
    const dir = b.clone().sub(a);
    return cylinderAlong(a, dir, dir.length(), r);
  };
  addBar(WS_TOP_L, WS_TOP_R, 0.036, 0.034);
  addBar(WS_TOP_L, WS_BOT_L, 0.034, 0.036);
  addBar(WS_TOP_R, WS_BOT_R, 0.034, 0.036);
  addBar(WS_BOT_L, WS_BOT_R, 0.028, 0.026);
  addBar(WS_TOP_L, ARCH_MID_L, 0.034, 0.032);
  addBar(WS_TOP_R, ARCH_MID_R, 0.034, 0.032);
  addBar(ARCH_MID_L, ARCH_SILL_L, 0.034, 0.032);
  addBar(ARCH_MID_R, ARCH_SILL_R, 0.034, 0.032);
  addBar(WS_BOT_L, FWD_SILL_L, 0.028, 0.026);
  addBar(WS_BOT_R, FWD_SILL_R, 0.028, 0.026);
  addBar(FWD_SILL_L, ARCH_SILL_L, 0.030, 0.026);
  addBar(FWD_SILL_R, ARCH_SILL_R, 0.030, 0.026);

  // Curved canopy bow hoop & rear pilot-RIO divider arch + side canopy sill rails
  for (const ring of [rings[0]!, rings[rings.length - 1]!]) {
    for (let j = 0; j < ring.length - 1; j++) addBar(ring[j]!, ring[j + 1]!, 0.032, 0.030);
  }
  for (const s of [-1, 1]) {
    addBar(P(s * sillHalfW(REAR_D), SILL_Y, REAR_D), P(s * sillHalfW(ARCH_D - 0.14), SILL_Y, ARCH_D - 0.14), 0.036, 0.034);
    // Grab handle along canopy rail
    addBar(P(s * (sillHalfW(0.35) - 0.035), SILL_Y + 0.03, 0.15), P(s * (sillHalfW(0.55) - 0.035), SILL_Y + 0.03, 0.52), 0.014, 0.014, M.frameDark);
  }

  // Three iconic F-4J Phantom II rear-view dogfight mirrors along the upper windscreen bow
  const addMirror = (pos: Vector3, yawRad: number, pitchRad: number) => {
    const m = new Matrix4().makeRotationY(yawRad).multiply(new Matrix4().makeRotationX(pitchRad)).setPosition(pos);
    C.add(new BoxGeometry(0.088, 0.044, 0.012), M.frameDark, m);
    C.add(new PlaneGeometry(0.078, 0.035), M.mirror, new Matrix4().makeTranslation(0, 0, 0.0068).premultiply(m));
  };
  addMirror(P(0.0, 0.305, ARCH_D - 0.02), 0, 0.18);
  addMirror(P(-0.21, 0.25, ARCH_D - 0.04), 0.42, 0.14);
  addMirror(P(0.21, 0.25, ARCH_D - 0.04), -0.42, 0.14);

  // ---------------- Matte-Black Glareshield Coaming & Optical Gunsight ----------------
  const COAM_BACK = 0.68;
  const coamPts: Array<[number, number, number]> = [
    [-0.41, -0.22, COAM_BACK], [-0.26, -0.145, COAM_BACK + 0.04], [0, -0.125, COAM_BACK + 0.05],
    [0.26, -0.145, COAM_BACK + 0.04], [0.41, -0.22, COAM_BACK],
  ];
  const coamFwd: Array<[number, number, number]> = [
    [-0.36, -0.165, FWD_D - 0.05], [-0.20, -0.115, FWD_D], [0, -0.105, FWD_D + 0.01],
    [0.20, -0.115, FWD_D], [0.36, -0.165, FWD_D - 0.05],
  ];
  for (let i = 0; i < coamPts.length - 1; i++) {
    const a0 = P(...coamPts[i]!), a1 = P(...coamPts[i + 1]!);
    const b0 = P(...coamFwd[i]!), b1 = P(...coamFwd[i + 1]!);
    C.add(quad(a0, a1, b1, b0), M.antiGlare);
    // Coaming underside lip
    C.add(quad(a1, a0, a0.clone().add(new Vector3(0, -0.025, 0.02)), a1.clone().add(new Vector3(0, -0.025, 0.02))), M.frameDark);
  }

  // Optical Lead-Computing Gunsight Pedestal (compact cast housing on center coaming)
  C.add(new BoxGeometry(0.135, 0.072, 0.15), M.bezel, new Matrix4().setPosition(P(0, -0.10, 0.90)));
  C.add(new CylinderGeometry(0.044, 0.048, 0.018, 24), M.screen, new Matrix4().setPosition(P(0, -0.062, 0.87)));
  C.add(new RingGeometry(0.042, 0.050, 24).rotateX(-Math.PI / 2), M.metal, new Matrix4().setPosition(P(0, -0.052, 0.87)));
  // Thin angled reflector combiner glass & side support struts
  const combM = new Matrix4().makeRotationX(-0.62).setPosition(P(0, 0.035, 0.84));
  glassC.add(new PlaneGeometry(0.15, 0.16), M.combiner, combM);
  for (const s of [-1, 1]) {
    addBar(P(s * 0.068, -0.065, 0.86), P(s * 0.078, 0.105, 0.79), 0.009, 0.009, M.frameDark);
  }
  // Gunsight brightness / depression knobs on pedestal base
  for (const s of [-1, 1]) {
    C.add(new CylinderGeometry(0.011, 0.012, 0.018, 14).rotateX(Math.PI / 2), M.knob, new Matrix4().setPosition(P(s * 0.048, -0.10, 0.82)));
  }

  // Live Head-Up / Optical Sight Display collimated cleanly through the combiner glass
  const hud = new HeadUpDisplay();
  root.add(hud.mesh);

  // ---------------- Cockpit Tub, Bulkhead, Floor & Side Consoles ----------------
  // Side walls between sill and floor + rear bulkhead behind pilot
  for (const s of [-1, 1]) {
    const swR = sillHalfW(REAR_D), swF = sillHalfW(CONSOLE_D1);
    C.add(quad(P(s * swR, SILL_Y, REAR_D), P(s * swF, SILL_Y, CONSOLE_D1), P(s * CONSOLE_OUT, CONSOLE_Y, CONSOLE_D1), P(s * CONSOLE_OUT, CONSOLE_Y, REAR_D)), M.tub);
    C.add(quad(P(s * CONSOLE_OUT, CONSOLE_Y, REAR_D), P(s * CONSOLE_OUT, CONSOLE_Y, CONSOLE_D1), P(s * CONSOLE_OUT, FLOOR_Y, CONSOLE_D1), P(s * CONSOLE_OUT, FLOOR_Y, REAR_D)), M.tubDark);
    // Console top deck & inner wall
    C.add(quad(P(s * CONSOLE_IN, CONSOLE_Y, CONSOLE_D0), P(s * CONSOLE_OUT, CONSOLE_Y, CONSOLE_D0), P(s * CONSOLE_OUT, CONSOLE_Y, CONSOLE_D1), P(s * CONSOLE_IN, CONSOLE_Y, CONSOLE_D1)), M.tubDark);
    C.add(quad(P(s * CONSOLE_IN, CONSOLE_Y, CONSOLE_D0), P(s * CONSOLE_IN, CONSOLE_Y, CONSOLE_D1), P(s * CONSOLE_IN, FLOOR_Y, CONSOLE_D1), P(s * CONSOLE_IN, FLOOR_Y, CONSOLE_D0)), M.tubDark);
  }
  // Floor & front footwell bulkhead
  C.add(quad(P(-CONSOLE_OUT, FLOOR_Y, REAR_D), P(CONSOLE_OUT, FLOOR_Y, REAR_D), P(CONSOLE_OUT, FLOOR_Y, FWD_D), P(-CONSOLE_OUT, FLOOR_Y, FWD_D)), M.tubDark);
  C.add(quad(P(-CONSOLE_OUT, FLOOR_Y, FWD_D), P(CONSOLE_OUT, FLOOR_Y, FWD_D), P(CONSOLE_OUT, -0.15, FWD_D), P(-CONSOLE_OUT, -0.15, FWD_D)), M.tubDark);
  // Aft pilot-RIO partition bulkhead
  C.add(quad(P(-0.46, FLOOR_Y, REAR_D), P(0.46, FLOOR_Y, REAR_D), P(0.45, SILL_Y + 0.08, REAR_D), P(-0.45, SILL_Y + 0.08, REAR_D)), M.tub);

  // ---------------- Martin-Baker Mk H7 Ejection Seat ----------------
  C.add(new BoxGeometry(0.42, 0.68, 0.09), M.seatFrame, new Matrix4().makeRotationX(-0.18).setPosition(P(0, -0.42, -0.40)));
  C.add(new BoxGeometry(0.36, 0.56, 0.05), M.cushion, new Matrix4().makeRotationX(-0.18).setPosition(P(0, -0.45, -0.35)));
  C.add(new BoxGeometry(0.40, 0.09, 0.42), M.cushion, new Matrix4().setPosition(P(0, -0.78, -0.18)));
  C.add(new BoxGeometry(0.28, 0.24, 0.14), M.seatFrame, new Matrix4().setPosition(P(0, 0.03, -0.45)));
  C.add(new BoxGeometry(0.22, 0.17, 0.05), M.cushion, new Matrix4().setPosition(P(0, 0.01, -0.37)));
  // Twin iconic yellow-and-black overhead Martin-Baker face-curtain handles
  for (const s of [-1, 1]) {
    C.add(new TorusGeometry(0.036, 0.0085, 8, 18), M.stripe, new Matrix4().makeRotationY(s * 0.2).setPosition(P(s * 0.048, 0.145, -0.41)));
  }
  // Lower ejection handle between legs
  C.add(new TorusGeometry(0.034, 0.008, 8, 16), M.stripe, new Matrix4().makeRotationX(0.4).setPosition(P(0, -0.73, 0.04)));

  // ---------------- Shared Instrument Atlas & AN/AWG-10 Circular Green Radar Scope ----------------
  const atlas = new InstrumentAtlas();
  // Warm subtle USMC red-amber instrument flood backlighting so steam gauges stay readable at dawn/dusk/night!
  const atlasMat = new MeshStandardMaterial({ map: atlas.texture, roughness: 0.38, metalness: 0.08, emissiveMap: atlas.texture, emissive: '#6e4e48' });
  const atlasGlow = new MeshBasicMaterial({ map: atlas.texture, toneMapped: false });

  const atlasQuad = (panel: Panel, name: AtlasName, u: number, v: number, w: number, h: number, lit = false) => {
    const [u0, v0, u1, v1] = atlas.uvRect(name);
    const g = new PlaneGeometry(w, h);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    C.add(g, lit ? atlasGlow : atlasMat, new Matrix4().makeBasis(panel.right, panel.up, panel.normal).setPosition(panel.at(u, v, 0.003)));
  };

  /** Circular steam gauge dial mapped from the shared atlas with a 3D machined bezel ring. */
  const steamDial = (panel: Panel, name: AtlasName, u: number, v: number, radius: number, lit = false) => {
    const [u0, v0, u1, v1] = atlas.uvRect(name);
    const g = new CircleGeometry(radius, 32);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
    const basis = new Matrix4().makeBasis(panel.right, panel.up, panel.normal);
    C.add(g, lit ? atlasGlow : atlasMat, basis.clone().setPosition(panel.at(u, v, 0.0035)));
    // Raised circular bezel ring
    C.add(new TorusGeometry(radius + 0.003, 0.0045, 8, 32), M.bezel, basis.clone().setPosition(panel.at(u, v, 0.0055)));
    // Four corner mounting screws
    const sc = radius * 0.88;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      C.add(new CylinderGeometry(0.0024, 0.0024, 0.004, 8).rotateX(Math.PI / 2), M.metal, basis.clone().setPosition(panel.at(u + sx * sc, v + sy * sc, 0.0025)));
    }
  };

  // Main Instrument Panel (tilted 10 deg back, classic dark Phantom grey face)
  const mainTilt = 0.18;
  const mainBasisUp = new Vector3(0, Math.cos(mainTilt), -Math.sin(mainTilt));
  const mainPanel = new Panel(0.76, 0.43, {
    center: P(0, -0.355, 0.745),
    right: new Vector3(1, 0, 0),
    up: mainBasisUp,
  }, 1500, '#2a2e33');
  mainPanel.cornerScrews(0.012);

  // Subtle engraved Phantom panel section lines & placards
  mainPanel.text('F-4J PHANTOM II  ·  VMFA-232', 0, 0.20, 0.0052, { color: '#b4bcc4' });
  mainPanel.text('AWG-10 RADAR', 0, 0.19, 0.0042, { color: '#8fa0aa' });
  mainPanel.text('MACH / IAS', -0.145, 0.132, 0.0042);
  mainPanel.text('ALTITUDE', -0.145, 0.020, 0.0042);
  mainPanel.text('VVI', -0.145, -0.092, 0.0042);
  mainPanel.text('AOA', -0.265, 0.138, 0.0042);
  mainPanel.text('ACCEL G', -0.265, 0.044, 0.0042);
  mainPanel.text('J79-GE-10B  L / R', 0.155, 0.136, 0.0042);
  mainPanel.text('FUEL QTY', 0.145, 0.018, 0.0042);
  mainPanel.text('CLOCK', 0.145, -0.092, 0.0042);
  mainPanel.text('AN/ALR-45 RWR', 0.285, 0.125, 0.0042);
  mainPanel.text('CAUTION / WARN', 0.285, -0.025, 0.0042);

  // 1. Upper-Center Hooded Circular AN/AWG-10 Green Radar Scope
  const movingMap = new MovingMap();
  const radarMfd = new Mfd('AWG-10', false, 'RDR', movingMap, 512);
  const mfds: Mfd[] = [radarMfd];
  {
    const ru = 0.0, rv = 0.105, rad = 0.064;
    const basis = new Matrix4().makeBasis(mainPanel.right, mainPanel.up, mainPanel.normal);
    // Circular CRT phosphor screen
    const screenGeo = new CircleGeometry(rad, 36);
    const screenMat = new MeshBasicMaterial({ map: radarMfd.texture });
    C.add(screenGeo, screenMat, basis.clone().setPosition(mainPanel.at(ru, rv, 0.004)));
    // Deep protruding cylindrical rubber viewing hood (classic Phantom radar glare boot!)
    const hoodGeo = new CylinderGeometry(rad + 0.006, rad + 0.010, 0.058, 32, 1, true).rotateX(Math.PI / 2);
    C.add(hoodGeo, M.rubber, basis.clone().setPosition(mainPanel.at(ru, rv, 0.030)));
    C.add(new TorusGeometry(rad + 0.006, 0.0055, 8, 32), M.rubber, basis.clone().setPosition(mainPanel.at(ru, rv, 0.059)));
    // Clickable radar scope cycles radar mode
    const rPick = new Mesh(new CircleGeometry(rad, 20), new MeshBasicMaterial({ visible: false }));
    rPick.applyMatrix4(basis.clone().setPosition(mainPanel.at(ru, rv, 0.015)));
    rPick.userData.click = () => 'do:radarModeNext';
    pickables.push(rPick);
    root.add(rPick);
    // Radar gain & range rotary knobs flanking the hood
    for (const sx of [-1, 1]) {
      mainPanel.addLocal(new CylinderGeometry(0.009, 0.010, 0.016, 14).rotateX(Math.PI / 2), 'knob', ru + sx * 0.080, rv - 0.048, 0.008);
    }
  }

  // 2. Center Classic Analog Flight Stack: Large ADI Attitude Ball + Lower HSI Compass
  steamDial(mainPanel, 'sadi', 0.0, -0.025, 0.052, false);
  steamDial(mainPanel, 'hdg', 0.0, -0.145, 0.048, false);

  // 3. Left Flight Instrument Cluster: IAS/Mach, Altimeter, VVI, AoA, G-Meter
  steamDial(mainPanel, 'asi', -0.145, 0.075, 0.046, false);
  steamDial(mainPanel, 'alt', -0.145, -0.036, 0.046, false);
  steamDial(mainPanel, 'vvi', -0.145, -0.146, 0.042, false);
  steamDial(mainPanel, 'aoa', -0.265, 0.092, 0.036, false);
  steamDial(mainPanel, 'gmeter', -0.265, 0.000, 0.036, false);
  // Click G-meter to reset tell-tale needles
  {
    const gPick = new Mesh(new CircleGeometry(0.038, 16), new MeshBasicMaterial({ visible: false }));
    gPick.applyMatrix4(new Matrix4().makeBasis(mainPanel.right, mainPanel.up, mainPanel.normal).setPosition(mainPanel.at(-0.265, 0.000, 0.01)));
    gPick.userData.click = () => { atlas.resetTellTales(); return 'G-meter tell-tales reset'; };
    pickables.push(gPick);
    root.add(gPick);
  }

  // 4. Right Engine & Tactical Cluster: Twin J79 Monitor, Fuel Counter, Clock, Circular RWR, Caution Matrix
  atlasQuad(mainPanel, 'emd', 0.155, 0.082, 0.132, 0.084, true);
  mainPanel.rect(0.155, 0.082, 0.138, 0.090, '#0d0f11', 'rgba(255,255,255,0.28)');
  steamDial(mainPanel, 'fuel', 0.145, -0.036, 0.044, false);
  steamDial(mainPanel, 'clock', 0.145, -0.144, 0.040, false);
  steamDial(mainPanel, 'rwr', 0.285, 0.068, 0.046, true);
  atlasQuad(mainPanel, 'caution', 0.285, -0.088, 0.128, 0.100, true);
  mainPanel.rect(0.285, -0.088, 0.134, 0.106, '#0d0f11', 'rgba(255,255,255,0.28)');

  // 5. Left Lower Sub-Panel: Gear / Flap Indicators + Arresting Hook Placard
  mainPanel.group(-0.268, -0.118, 0.132, 0.138, 'GEAR / FLAPS');
  atlasQuad(mainPanel, 'gear', -0.268, -0.096, 0.082, 0.056, true);
  atlasQuad(mainPanel, 'flap', -0.268, -0.152, 0.082, 0.032, true);

  mainPanel.finish(C, PM, aniso);

  // ---------------- Glareshield Brow Warning Lamps & Left-Pillar AoA Indexer ----------------
  const browPanel = new Panel(0.56, 0.044, {
    center: P(0, -0.142, 0.705),
    right: new Vector3(1, 0, 0),
    up: new Vector3(0, 0.94, -0.34).normalize(),
  }, 1500, '#181a1d');
  atlasQuad(browPanel, 'firel', -0.21, 0, 0.068, 0.028, true);
  atlasQuad(browPanel, 'mcaution', -0.125, 0, 0.064, 0.028, true);
  atlasQuad(browPanel, 'mwarn', 0.125, 0, 0.064, 0.028, true);
  atlasQuad(browPanel, 'firer', 0.21, 0, 0.068, 0.028, true);
  browPanel.finish(C, PM, aniso);
  // Click Master Caution lamp on brow to reset
  {
    const mcPick = new Mesh(new PlaneGeometry(0.070, 0.036), new MeshBasicMaterial({ visible: false }));
    mcPick.applyMatrix4(new Matrix4().makeBasis(browPanel.right, browPanel.up, browPanel.normal).setPosition(browPanel.at(-0.125, 0, 0.008)));
    mcPick.userData.click = () => { atlas.resetMasterCaution(); return 'Master caution reset'; };
    pickables.push(mcPick);
    root.add(mcPick);
  }

  // Iconic F-4J Left Windscreen Pillar AoA Indexer (visible right in the pilot's peripheral scan during carrier/runway approach!)
  {
    const m = new Matrix4().makeBasis(new Vector3(1, 0, 0), new Vector3(0, 1, 0.25).normalize(), new Vector3(0, -0.25, 1).normalize()).setPosition(P(-0.185, 0.015, 0.87));
    C.add(new BoxGeometry(0.032, 0.068, 0.028), M.bezel, m);
    const [u0, v0, u1, v1] = atlas.uvRect('aoaidx');
    const g = new PlaneGeometry(0.024, 0.052);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    C.add(g, atlasGlow, new Matrix4().makeTranslation(0, 0, 0.0145).premultiply(m));
  }

  // ---------------- Left & Right Side Consoles (Interactive Armament, Gear & Systems) ----------------
  const conW = CONSOLE_OUT - CONSOLE_IN - 0.01;
  const conL = CONSOLE_D1 - CONSOLE_D0;
  const conMidD = (CONSOLE_D0 + CONSOLE_D1) / 2;
  const conMidX = (CONSOLE_IN + CONSOLE_OUT) / 2;

  const leftCon = new Panel(conW, conL, { center: P(-conMidX, CONSOLE_Y + 0.004, conMidD), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }, 1100, '#2c3035');
  leftCon.cornerScrews(0.01);
  leftCon.group(0, 0.36, conW - 0.02, 0.22, 'THROTTLE QUADRANT · J79');
  leftCon.text('MIL', 0.06, 0.42, 0.0044);
  leftCon.text('AB', 0.06, 0.45, 0.0044, { color: '#ff8a3d' });
  leftCon.text('IDLE', 0.06, 0.29, 0.0044);
  leftCon.group(0, 0.08, conW - 0.02, 0.24, 'UHF / TACAN / IFF');
  for (let i = 0; i < 4; i++) leftCon.addLocal(new CylinderGeometry(0.011, 0.012, 0.016, 12).rotateX(Math.PI / 2), 'knob', -0.06 + (i % 2) * 0.10, 0.13 - Math.floor(i / 2) * 0.08, 0.008);
  leftCon.group(0, -0.22, conW - 0.02, 0.28, 'FLIGHT / EXT LIGHTS');
  leftCon.text('NAV LTS', -0.055, -0.125, 0.0042, { color: '#9ee8ff' });
  leftCon.toggle(-0.055, -0.16, null);
  leftCon.text('ARREST HOOK', -0.02, -0.225, 0.0040);
  leftCon.stripes(-0.02, -0.265, 0.08, 0.024);
  leftCon.text('DO NOT EXCEED 750 KIAS', 0, -0.32, 0.0040, { color: '#e2b425' });
  leftCon.finish(C, PM, aniso);

  const rightCon = new Panel(conW, conL, { center: P(conMidX, CONSOLE_Y + 0.004, conMidD), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }, 1100, '#2c3035');
  rightCon.cornerScrews(0.01);
  rightCon.group(0, 0.34, conW - 0.02, 0.30, 'ARMAMENT / WEAPONS');
  rightCon.text('MASTER ARM', -0.055, 0.44, 0.0042, { color: '#ff7060' });
  rightCon.toggle(-0.055, 0.405, null, 'red');
  rightCon.text('A/G MODE', 0.055, 0.44, 0.0042);
  rightCon.toggle(0.055, 0.405, null);
  rightCon.text('FUZE DLY', -0.055, 0.34, 0.0042);
  rightCon.toggle(-0.055, 0.305, null);
  rightCon.text('RIPPLE', 0.055, 0.34, 0.0042);
  rightCon.push(0.055, 0.305, 0.036, 0.024, 'RIP', { sizeM: 0.0040 });
  rightCon.group(0, 0.02, conW - 0.02, 0.26, 'AN/AWG-10 RADAR CTRL');
  for (let i = 0; i < 3; i++) rightCon.addLocal(new CylinderGeometry(0.011, 0.012, 0.016, 12).rotateX(Math.PI / 2), 'knob', -0.06 + i * 0.06, 0.03, 0.008);
  rightCon.group(0, -0.26, conW - 0.02, 0.24, 'VMFA-232 KNEEBOARD');
  rightCon.rect(0, -0.27, conW - 0.05, 0.16, '#23272b', 'rgba(255,255,255,0.22)');
  rightCon.text('RED DEVILS · F-4J', 0, -0.23, 0.0048, { color: '#e2b425' });
  rightCon.text('J79-GE-10B · M 2.23', 0, -0.27, 0.0042, { color: '#c4ccd2' });
  rightCon.finish(C, PM, aniso);

  // Live clickable armament & exterior lights switches on Consoles
  const live: { master: LiveToggle; trigger: LiveToggle; fuze: LiveToggle; armLamp: LiveText; navSwitch: LiveToggle; navLamp: LiveText } = {
    master: liveToggle(rightCon, -0.055, 0.405, M.red),
    trigger: liveToggle(rightCon, 0.055, 0.405, M.metal),
    fuze: liveToggle(rightCon, -0.055, 0.305, M.metal),
    armLamp: new LiveText(rightCon, 0, 0.235, 0.20, 0.044, 1500),
    navSwitch: liveToggle(leftCon, -0.055, -0.16, M.metal),
    navLamp: new LiveText(leftCon, 0.04, -0.16, 0.095, 0.028, 1400),
  };
  art.add(live.master.group, live.trigger.group, live.fuze.group, live.armLamp.mesh, live.navSwitch.group, live.navLamp.mesh);
  const addClick = (panel: Panel, u: number, v: number, w: number, h: number, action: string) => {
    const p = clickPad(panel, u, v, w, h, action);
    pickables.push(p);
    root.add(p);
  };
  addClick(rightCon, -0.055, 0.405, 0.06, 0.06, 'do:masterArm');
  addClick(rightCon, 0.055, 0.405, 0.06, 0.06, 'do:weaponAgNext');
  addClick(rightCon, -0.055, 0.305, 0.06, 0.06, 'do:fuzeToggle');
  addClick(rightCon, 0.055, 0.305, 0.06, 0.06, 'do:rippleNext');
  addClick(leftCon, 0, -0.16, 0.19, 0.065, 'do:navLights');

  // ---------------- Animated Controls: Gear Lever, Center Stick, Twin J79 Throttles & Rudder Pedals ----------------
  // Clickable Landing Gear Lever (wheel-shaped knob on left main sub-panel)
  const gearLever = new Group();
  gearLever.position.copy(mainPanel.at(-0.34, -0.105, 0.008));
  const gearInner = new Group();
  gearLever.add(gearInner);
  gearLever.userData.inner = gearInner;
  {
    const gc = new Collector();
    gc.add(new CylinderGeometry(0.006, 0.006, 0.065, 10).rotateX(Math.PI / 2), M.metal, new Matrix4().setPosition(0, 0, 0.032));
    gc.add(new CylinderGeometry(0.017, 0.017, 0.014, 18).rotateZ(Math.PI / 2), M.white, new Matrix4().setPosition(0, 0, 0.068));
    gearInner.add(gc.build());
    const gp = new Mesh(new BoxGeometry(0.06, 0.09, 0.09), new MeshBasicMaterial({ visible: false }));
    gp.position.copy(gearLever.position).add(new Vector3(0, 0, 0.04));
    gp.userData.click = () => 'gear';
    pickables.push(gp);
    root.add(gp);
  }
  art.add(gearLever);

  // Animated Center Control Stick (classic F-4 combat grip)
  const stick = new Group();
  stick.position.copy(P(0, FLOOR_Y + 0.06, 0.36));
  {
    const sc = new Collector();
    // Rubber dust boot + curved steel column
    sc.add(new CylinderGeometry(0.038, 0.062, 0.09, 14), M.rubber, new Matrix4().setPosition(0, 0.045, 0));
    const col = cylBetween(new Vector3(0, 0.08, 0), new Vector3(0, 0.42, -0.05), 0.015);
    sc.add(col.geo, M.frameDark, col.matrix);
    // Ergonomic black combat grip + head + red pickle & trim hat
    const grip = cylBetween(new Vector3(0, 0.41, -0.05), new Vector3(0, 0.54, -0.02), 0.019);
    sc.add(grip.geo, M.grip, grip.matrix);
    sc.add(new BoxGeometry(0.046, 0.048, 0.052), M.grip, new Matrix4().setPosition(0, 0.555, -0.018));
    sc.add(new CylinderGeometry(0.008, 0.008, 0.012, 12), M.red, new Matrix4().setPosition(0.014, 0.582, -0.012));
    sc.add(new CylinderGeometry(0.010, 0.008, 0.014, 8), M.knob, new Matrix4().setPosition(-0.012, 0.584, -0.015));
    stick.add(sc.build());
  }
  art.add(stick);

  // Animated Twin J79 Throttles on Left Console
  const throttle = new Group();
  throttle.position.copy(P(-conMidX + 0.01, CONSOLE_Y + 0.01, 0.34));
  {
    const tc = new Collector();
    for (const dx of [-0.024, 0.024]) {
      const arm = cylBetween(new Vector3(dx, 0, 0), new Vector3(dx, 0.125, -0.02), 0.008);
      tc.add(arm.geo, M.metal, arm.matrix);
      tc.add(new CylinderGeometry(0.017, 0.016, 0.044, 14).rotateZ(Math.PI / 2), M.grip, new Matrix4().setPosition(dx, 0.132, -0.022));
    }
    throttle.add(tc.build());
  }
  art.add(throttle);

  // Animated Rudder Pedals
  const pedals: Group[] = [];
  for (const s of [-1, 1]) {
    const p = new Group();
    p.position.copy(P(s * 0.17, -0.86, 1.02));
    const pc = new Collector();
    const arm = cylBetween(new Vector3(0, 0, 0), new Vector3(0, -0.20, 0.03), 0.011);
    pc.add(arm.geo, M.metal, arm.matrix);
    pc.add(new BoxGeometry(0.095, 0.15, 0.02), M.frameDark, new Matrix4().makeRotationX(-0.48).setPosition(0, -0.19, 0.038));
    p.add(pc.build());
    art.add(p);
    pedals.push(p);
  }

  art.add(C.build(true, true));
  const glassGroup = glassC.build(false, false);
  glassGroup.traverse((o) => { o.renderOrder = 10; });
  art.add(glassGroup);

  // ---------------- Live Per-Frame Animation & Instrument Redraw ----------------
  const GREEN_LAMP = '#6dff8a';
  const DIM_LAMP = '#8a6a3a';
  let lastDraw = -1e9;
  let lastRdr = -1e9;

  const update = (c: CockpitContext) => {
    const s = c.s;
    const inp = s.lastInput;
    glassUniforms.uRain.value = c.rain ?? 0;
    glassUniforms.uTime.value = c.now * 0.001;
    glassUniforms.uFlow.value = Math.min(1, s.data.cas / 180);

    stick.rotation.set(Math.max(-1, Math.min(1, inp.pitch / 0.72)) * 0.25, 0, -inp.roll * 0.22);
    throttle.rotation.x = -(-0.42 + inp.throttle * 0.84);
    pedals[0]!.position.z = -(1.02 - inp.yaw * 0.045);
    pedals[1]!.position.z = -(1.02 + inp.yaw * 0.045);
    (gearLever.userData.inner as Group).rotation.x = inp.gearDown ? -0.55 : 0.55;

    if (c.bomber) {
      const b = c.bomber;
      live.master.set(b.armed ? 1 : -1);
      live.trigger.set(b.trigger === 'ground' ? 1 : -1);
      live.fuze.set(b.fuze === 'delay' ? 1 : -1);
      const what = b.trigger === 'ground'
        ? (b.agMissile ? `${b.agMissile.name.toUpperCase()} x${b.agMissile.count}` : b.bomb ? `${b.bomb.name.toUpperCase()} x${b.bomb.count}` : 'NO A/G STORE')
        : 'A/A MISSILE';
      live.armLamp.set([
        { t: `${what}  RIP ${b.rippleWords}`, c: b.trigger === 'ground' ? GREEN_LAMP : undefined },
        { t: `${b.armed ? 'MASTER ARM' : 'SAFE'}  ${b.fuze === 'delay' ? 'DELAY' : 'INST'}`, c: b.armed ? GREEN_LAMP : DIM_LAMP },
      ]);
    }
    const nl = c.navLights ?? 'off';
    live.navSwitch.set(nl === 'steady' ? 1 : nl === 'flash' ? 0 : -1);
    live.navLamp.set([{ t: nl === 'off' ? 'EXT OFF' : nl === 'flash' ? 'FLASH' : 'STEADY', c: nl === 'off' ? DIM_LAMP : GREEN_LAMP }]);

    hud.draw(c);
    if (c.now - lastDraw > 66) {
      lastDraw = c.now;
      atlas.draw(c);
    }
    if (c.now - lastRdr > 33) {
      lastRdr = c.now;
      radarMfd.draw(c);
    }
  };

  return { root, art, hud, mfds, atlas, pickables, update };
}

function cushionTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#484a37';
  g.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 32) {
    g.fillStyle = 'rgba(0,0,0,0.42)'; g.fillRect(0, y, 128, 3);
    g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(0, y + 4, 128, 6);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function stripeTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e5b822';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#141414';
  for (let k = -64; k < 128; k += 32) {
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 16, 0); g.lineTo(k + 16 - 64, 64); g.lineTo(k - 64, 64); g.fill();
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.repeat.set(2, 1);
  return t;
}
