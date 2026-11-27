import {
  BoxGeometry, BufferGeometry, CanvasTexture, CircleGeometry, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, RingGeometry, SRGBColorSpace, SphereGeometry, TorusGeometry, Vector3,
  type Object3D, type Texture,
} from 'three';
import { hullHalfWidth, hullTop } from './canopy';
import { Collector, P, alongMatrix, beam, beamPath, cylinderAlong, fan, grid, quad } from './geom';
import { HeadUpDisplay, HUD_DISTANCE_M, HUD_FIELD } from './headUp';
import { InstrumentAtlas, type AtlasName } from './instruments';
import { LiveText, clickPad, liveKnob, liveToggle, type LiveKnob, type LiveToggle } from './liveControls';
import { Mfd, MovingMap, type CockpitContext } from './mfd';
import { Panel, type PanelMaterials } from './panel';

// The front cockpit of a "what if" TSR-2 GR.2: the aircraft as it might have looked after a mid-1980s update, had it
// gone into RAF service and the Cold War turned hot. Built in code from simple shapes and painted canvas panels.
//
// What is real and what is invented:
//  - The canopy and windscreen glazing follow the shape of the supplied 3D model (see canopy.ts). The deep coaming, the
//    windscreen posts, the high canopy sills, the light-grey tub and the yellow-and-black handles echo photographs of the
//    real XR220 / XR222 cockpits.
//  - The instruments are invented, in the style of the F-15E Strike Eagle and the Tornado GR1 of the same years: a
//    wide-angle HUD with an up-front controller under it, two green monochrome displays and a colour display, a few
//    standby dials, an engine monitor, a caution panel, HOTAS stick and throttles. The windscreen posts are moved out
//    so they clear the HUD's field of view (artistic licence: the real centre panel was narrower).
//
// Everything is placed in the eye frame (origin at the pilot's design eye point, x right, y up, -z forward; see geom.ts).

export interface CockpitEye {
  /** Metres forward of the centre of gravity. */
  fwd: number;
  right: number;
  /** Metres below the centre of gravity (positive down, like the aircraft file's body axes). */
  down: number;
}

export interface CockpitBuild {
  /** Everything, in the eye frame. */
  root: Group;
  /** All of the cockpit except the HUD symbols (hidden by the "HUD only" key). */
  art: Group;
  hud: HeadUpDisplay;
  mfds: Mfd[];
  atlas: InstrumentAtlas;
  /** Invisible click targets; `userData.click` is called with the hit point in the target's own frame. */
  pickables: Object3D[];
  /** Move the stick, throttles, pedals and levers, and redraw what is due. */
  update(c: CockpitContext): void;
}

/** Heights in the eye frame (m): canopy sill, console tops and floor. */
const SILL_Y = -0.30;
const CONSOLE_Y = -0.60;
const FLOOR_Y = -1.15;
const CONSOLE_IN = 0.27;
const CONSOLE_OUT = 0.565;
const CONSOLE_D0 = -0.5;
const CONSOLE_D1 = 0.62;
const REAR_D = -0.56;
const FWD_D = 1.2;
const ARCH_D = 0.82;
const HOOP_D = -0.22;

export function buildTsr2Cockpit(eye: CockpitEye, opts: { envMap?: Texture; maxAnisotropy?: number; aircraftId?: string } = {}): CockpitBuild {
  const aniso = opts.maxAnisotropy ?? 4;
  const isPhantom = opts.aircraftId === 'f-4j';
  // ---------------- materials ----------------
  const stripeTex = stripeTexture();
  const M = {
    tub: new MeshStandardMaterial({ color: isPhantom ? '#5a6066' : '#7d8389', roughness: 0.82, metalness: 0.05, side: DoubleSide }),
    tubDark: new MeshStandardMaterial({ color: isPhantom ? '#3b4045' : '#4e5357', roughness: 0.88, side: DoubleSide }),
    antiGlare: new MeshStandardMaterial({ color: '#17181a', roughness: 0.96, side: DoubleSide }),
    frame: new MeshStandardMaterial({ color: isPhantom ? '#363a3f' : '#6c7278', roughness: 0.62, metalness: 0.2 }),
    frameDark: new MeshStandardMaterial({ color: '#2f3236', roughness: 0.7, metalness: 0.1 }),
    bezel: new MeshStandardMaterial({ color: '#1d1f22', roughness: 0.55, metalness: 0.1 }),
    knob: new MeshStandardMaterial({ color: '#121314', roughness: 0.42 }),
    grip: new MeshStandardMaterial({ color: '#2c2e32', roughness: 0.55 }),
    metal: new MeshStandardMaterial({ color: '#b3b8bd', roughness: 0.3, metalness: 0.85 }),
    white: new MeshStandardMaterial({ color: '#e6e6e2', roughness: 0.6 }),
    red: new MeshStandardMaterial({ color: '#b52520', roughness: 0.55 }),
    stripe: new MeshStandardMaterial({ map: stripeTex, roughness: 0.6 }),
    cushion: new MeshStandardMaterial({ map: cushionTexture(), roughness: 1 }),
    seatFrame: new MeshStandardMaterial({ color: '#2a2d30', roughness: 0.7, metalness: 0.2 }),
    rubber: new MeshStandardMaterial({ color: '#161617', roughness: 0.95 }),
    glass: new MeshStandardMaterial({
      color: '#cfe3ea', transparent: true, opacity: 0.08, roughness: 0.04, metalness: 0.05, depthWrite: false, side: DoubleSide,
      envMapIntensity: 0.85,
    }),
    combiner: new MeshStandardMaterial({ color: '#9effc4', transparent: true, opacity: 0.1, roughness: 0.05, depthWrite: false, side: DoubleSide, envMapIntensity: 0.4 }),
    screen: new MeshStandardMaterial({ color: '#05080a', roughness: 0.15, metalness: 0.2 }),
  };
  // Procedural canopy Fresnel tint & animated airspeed-swept windshield rain streaks in wet weather!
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
        // Grazing Fresnel sky sheen along canopy curves (keeps forward HUD glass crystal-clear)
        float canFresnel = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 3.0);
        gl_FragColor.rgb += vec3(0.45, 0.62, 0.78) * canFresnel * 0.14;
        gl_FragColor.a = clamp(gl_FragColor.a + canFresnel * 0.12, 0.0, 0.45);
        // Animated rain droplets & airspeed-swept streaks rushing aft across the curved windscreen
        if (uRain > 0.01) {
          float speed = mix(0.6, 4.8, clamp(uFlow, 0.0, 1.0));
          vec2 gUv = vec2(atan(vCanopyPos.x, max(vCanopyPos.y + 0.45, 0.05)) * 18.0, -vCanopyPos.z * 14.0);
          vec2 cellA = floor(vec2(gUv.x, gUv.y - uTime * speed));
          vec2 fA = fract(vec2(gUv.x, gUv.y - uTime * speed));
          float hA = rHash(cellA);
          float dropA = smoothstep(0.28, 0.04, length((fA - vec2(0.5, 0.5)) * vec2(1.4, mix(0.9, 0.24, clamp(uFlow, 0.0, 1.0))))) * step(0.68, hA);
          vec2 cellB = floor(vec2(gUv.x * 1.7 + 7.3, gUv.y * 1.3 - uTime * speed * 1.35));
          vec2 fB = fract(vec2(gUv.x * 1.7 + 7.3, gUv.y * 1.3 - uTime * speed * 1.35));
          float dropB = smoothstep(0.24, 0.03, length((fB - vec2(0.5, 0.5)) * vec2(1.5, mix(1.0, 0.22, clamp(uFlow, 0.0, 1.0))))) * step(0.74, rHash(cellB));
          float rainMask = clamp((dropA + dropB * 0.8) * uRain, 0.0, 1.0);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.76, 0.84, 0.92), rainMask * 0.65);
          gl_FragColor.a = clamp(gl_FragColor.a + rainMask * 0.28, 0.0, 0.52);
        }`,
      );
  };
  M.glass.customProgramCacheKey = () => 'sf2-tsr2-canopy-rain';

  const PM: PanelMaterials = { knob: M.knob, metal: M.metal, white: M.white, red: M.red, stripe: M.stripe };

  const root = new Group();
  root.name = 'tsr2-cockpit';
  const art = new Group();
  root.add(art);
  const C = new Collector();
  const glassC = new Collector();
  const pickables: Object3D[] = [];

  // Hull sections in canopy.ts are measured in TSR-2's aircraft frame around its reference eye (fwd 6.15, down 0.55).
  // Non-TSR-2 aircraft (e.g. F-4J) keep their own world camera eyeModel in CockpitView while using the calibrated
  // cockpit canopy envelope here so the canopy frames and windscreen never collapse or invert.
  const refEye = isPhantom ? { fwd: 6.15, right: 0, down: 0.55 } : eye;
  const eyeUp = -refEye.down;
  const hw = (d: number, y: number): number => hullHalfWidth(refEye.fwd + d, y + eyeUp) * (isPhantom ? 0.92 : 1.0);
  const top = (d: number): number => hullTop(refEye.fwd + d) - eyeUp;
  const INSET = 0.014;

  // ---------------- canopy glass and frames ----------------
  /** The canopy outline at station d, from the left sill over the top to the right sill. */
  const outline = (d: number, inset = INSET): Vector3[] => {
    const t = top(d) - inset;
    const left: Vector3[] = [];
    const K = 9;
    for (let k = 0; k <= K; k++) {
      const y = SILL_Y + (t - SILL_Y) * Math.sin((k / K) * (Math.PI / 2));
      const x = k === K ? 0 : Math.max(0.02, hw(d, y) - inset);
      left.push(P(-x, y, d));
    }
    const right = left.slice(0, -1).reverse().map((p) => new Vector3(-p.x, p.y, p.z));
    return [...left, ...right];
  };
  const stations: number[] = [];
  for (let k = 0; k <= 10; k++) stations.push(HOOP_D + ((ARCH_D - HOOP_D) * k) / 10);
  glassC.add(grid(stations.map((d) => outline(d, INSET + 0.004))), M.glass);
  const arch = outline(ARCH_D);
  const hoop = outline(HOOP_D);
  const centroid = (pts: Vector3[]) => pts.reduce((a, p) => a.add(p), new Vector3()).multiplyScalar(1 / pts.length);
  const archC = centroid(arch).setY(SILL_Y);
  const hoopC = centroid(hoop).setY(SILL_Y);
  beamPath(C, arch, 0.05, 0.04, (i) => arch[i]!.clone().add(arch[i + 1]!).multiplyScalar(0.5).sub(archC).normalize(), M.frame);
  beamPath(C, hoop, 0.075, 0.05, (i) => hoop[i]!.clone().add(hoop[i + 1]!).multiplyScalar(0.5).sub(hoopC).normalize(), M.frame);
  // Canopy sills (the rails the canopy sits on), each with a yellow-and-black jettison handle.
  for (const s of [-1, 1]) {
    const pts: Vector3[] = [];
    for (let d = REAR_D; d <= ARCH_D + 0.001; d += 0.1) pts.push(P(s * (hw(d, SILL_Y) - INSET - 0.012), SILL_Y - 0.012, d));
    beamPath(C, pts, 0.075, 0.045, () => new Vector3(0, 1, 0), M.frameDark);
  }

  // Windscreen: a wide centre panel between two raked posts, and a narrow quarter-light each side. The posts stand about
  // 20 degrees either side of the nose so the HUD's field of view is clear.
  const postBase = (s: number) => P(s * 0.47, -0.33, 1.15);
  const archTopY = top(ARCH_D) - INSET;
  const postTopY = 0.12;
  const postTopX = Math.max(0.05, hw(ARCH_D, postTopY) - INSET);
  const postTop = (s: number) => P(s * postTopX, postTopY, ARCH_D);
  glassC.add(quad(postBase(-1), postBase(1), postTop(1), postTop(-1)), M.glass);
  const centreNormal = new Vector3().crossVectors(postBase(1).sub(postBase(-1)), postTop(-1).sub(postBase(-1))).normalize();
  for (const s of [-1, 1]) {
    // Quarter-light: fan from the post's foot to the arch between the post top and the sill.
    const archSide = arch.filter((p) => Math.sign(p.x) === s && Math.abs(p.x) >= postTopX - 0.01 && p.y <= postTopY + 0.01);
    archSide.sort((a, b) => b.y - a.y);
    glassC.add(fan([postBase(s), postTop(s), ...archSide]), M.glass);
    const { geo, matrix } = beam(postBase(s), postTop(s), 0.045, 0.04, centreNormal);
    C.add(geo, M.frame, matrix);
    // Bottom edge of the quarter-light, along the coaming.
    const corner = archSide[archSide.length - 1]!;
    const e = beam(postBase(s), corner, 0.035, 0.03, new Vector3(0, 1, 0));
    C.add(e.geo, M.frameDark, e.matrix);
  }
  {
    const e = beam(postBase(-1), postBase(1), 0.035, 0.03, centreNormal);
    C.add(e.geo, M.frameDark, e.matrix);
  }
  // The standby compass on the arch's crown (no rear-view mirrors: Alex asked for them to be removed).
  {
    const m = new Matrix4().makeTranslation(0.12, archTopY - 0.07, -(ARCH_D + 0.005));
    C.add(new BoxGeometry(0.036, 0.032, 0.036), M.bezel, m);
    C.add(new CircleGeometry(0.012, 20), M.white, new Matrix4().makeTranslation(0, 0, 0.0185).premultiply(m));
  }

  // ---------------- tub: floor, walls, bulkheads, roof ----------------
  const SILL_X = (d: number) => hw(Math.min(d, ARCH_D), SILL_Y) - INSET - 0.03;
  for (const s of [-1, 1]) {
    const rows: Vector3[][] = [];
    for (let d = REAR_D; d <= FWD_D + 0.001; d += 0.08) {
      const xs = d <= ARCH_D ? SILL_X(d) : SILL_X(ARCH_D) - (d - ARCH_D) * 0.12;
      rows.push([P(s * xs, SILL_Y - 0.02, d), P(s * CONSOLE_OUT, CONSOLE_Y, d), P(s * 0.58, FLOOR_Y, d)]);
    }
    C.add(grid(rows), M.tub);
  }
  C.add(quad(P(-0.6, FLOOR_Y, REAR_D), P(0.6, FLOOR_Y, REAR_D), P(0.6, FLOOR_Y, FWD_D), P(-0.6, FLOOR_Y, FWD_D)), M.tubDark);
  C.add(quad(P(-0.6, FLOOR_Y, FWD_D), P(0.6, FLOOR_Y, FWD_D), P(0.6, -0.35, FWD_D), P(-0.6, -0.35, FWD_D)), M.tubDark);
  // Behind the canopy's rear hoop the top is solid: a roof following the skin back to the rear bulkhead.
  {
    const rows: Vector3[][] = [];
    for (let d = HOOP_D; d >= REAR_D - 0.001; d -= 0.06) rows.push(outline(d, INSET + 0.01));
    C.add(grid(rows), M.tub);
    const back = outline(REAR_D, INSET + 0.01);
    C.add(fan([P(0, SILL_Y, REAR_D), ...back]), M.tubDark);
    C.add(quad(P(-0.62, FLOOR_Y, REAR_D), P(0.62, FLOOR_Y, REAR_D), P(0.62, SILL_Y, REAR_D), P(-0.62, SILL_Y, REAR_D)), M.tubDark);
  }
  // Consoles: a box each side of the seat.
  for (const s of [-1, 1]) {
    const xi = s * CONSOLE_IN;
    const xo = s * CONSOLE_OUT;
    C.add(quad(P(xi, FLOOR_Y, CONSOLE_D1), P(xo, FLOOR_Y, CONSOLE_D1), P(xo, CONSOLE_Y, CONSOLE_D1), P(xi, CONSOLE_Y, CONSOLE_D1)), M.tub);
    C.add(quad(P(xi, FLOOR_Y, CONSOLE_D0), P(xi, FLOOR_Y, CONSOLE_D1), P(xi, CONSOLE_Y, CONSOLE_D1), P(xi, CONSOLE_Y, CONSOLE_D0)), M.tub);
    // A lip round the console tops.
    const lip = beam(P(xi, CONSOLE_Y + 0.004, CONSOLE_D0), P(xi, CONSOLE_Y + 0.004, CONSOLE_D1), 0.016, 0.012, new Vector3(0, 1, 0));
    C.add(lip.geo, M.frameDark, lip.matrix);
  }

  // ---------------- coaming (glare shield) ----------------
  const LIP_D = 0.8;
  const LIP_Y = -0.255;
  {
    const N = 14;
    const back = (t: number) => P(-0.47 + 0.94 * t, LIP_Y, LIP_D);
    const leftCorner = arch.filter((p) => p.x < 0 && p.y <= SILL_Y + 0.02).sort((a, b) => a.y - b.y)[0] ?? P(-0.5, SILL_Y, ARCH_D);
    const front = [leftCorner, postBase(-1), postBase(1), new Vector3(-leftCorner.x, leftCorner.y, leftCorner.z)];
    const lens = [0];
    for (let i = 1; i < front.length; i++) lens.push(lens[i - 1]! + front[i]!.distanceTo(front[i - 1]!));
    const total = lens[lens.length - 1]!;
    const frontAt = (t: number) => {
      const L = t * total;
      for (let i = 1; i < front.length; i++) {
        if (L <= lens[i]! + 1e-9) {
          const f = (L - lens[i - 1]!) / (lens[i]! - lens[i - 1]!);
          return front[i - 1]!.clone().lerp(front[i]!, f);
        }
      }
      return front[front.length - 1]!.clone();
    };
    const rows: Vector3[][] = [];
    const R = 6;
    for (let r = 0; r <= R; r++) {
      const v = r / R;
      const row: Vector3[] = [];
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const p = back(t).lerp(frontAt(t), v);
        p.y += 0.035 * Math.sin(Math.PI * t) * Math.sin(Math.PI * v) - 0.004;
        row.push(p);
      }
      rows.push(row);
    }
    C.add(grid(rows), M.antiGlare);
    // The lip itself: a rolled edge overhanging the panel.
    const lip = beam(P(-0.47, LIP_Y - 0.012, LIP_D), P(0.47, LIP_Y - 0.012, LIP_D), 0.03, 0.03, new Vector3(0, 0, 1));
    C.add(lip.geo, M.antiGlare, lip.matrix);
  }

  // ---------------- HUD ----------------
  const hud = new HeadUpDisplay();
  root.add(hud.mesh);
  {
    // Projector body on the coaming, a small control panel on its face, and the combiner glass in a thin frame.
    C.add(new BoxGeometry(0.21, 0.085, 0.2), M.bezel, new Matrix4().makeTranslation(0, -0.212, -0.83));
    C.add(new BoxGeometry(0.17, 0.016, 0.14), M.bezel, new Matrix4().makeTranslation(0, -0.18, -0.81));
    const hp = new Panel(0.2, 0.07, { center: P(0, -0.212, 0.729), right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0.12) }, 1800, '#1f2124');
    hp.text('HUD', -0.075, 0.022, 0.006);
    hp.dial(-0.06, -0.008, 0.01, [[-120, 'OFF'], [0, ''], [120, 'BRT']], 0.0038);
    hp.knob(-0.06, -0.008, 0.007, 0.01, 60);
    hp.text('MODE', 0.0, 0.022, 0.0045);
    hp.push(0.0, -0.006, 0.026, 0.018, 'NAV', { sizeM: 0.0045 });
    hp.text('DCLT', 0.055, 0.022, 0.0045);
    hp.toggle(0.055, -0.006, 0);
    hp.finish(C, PM, aniso);
    const bottom = HUD_DISTANCE_M * Math.tan(HUD_FIELD.down * Math.PI / 180) - 0.012;
    const topY = HUD_DISTANCE_M * Math.tan(HUD_FIELD.up * Math.PI / 180) + 0.012;
    const half = HUD_DISTANCE_M * 1.12 * Math.tan(HUD_FIELD.right * Math.PI / 180) + 0.012;
    const dBottom = 0.74;
    const dTop = 0.80;
    const g = quad(P(-half, bottom, dBottom), P(half, bottom, dBottom), P(half, topY, dTop), P(-half, topY, dTop));
    glassC.add(g, M.combiner);
    for (const s of [-1, 1]) {
      const b = beam(P(s * (half + 0.004), bottom - 0.02, dBottom), P(s * (half + 0.004), topY, dTop), 0.007, 0.009, new Vector3(0, 0, 1));
      C.add(b.geo, M.frame, b.matrix);
    }
    const tb = beam(P(-half - 0.006, topY + 0.003, dTop), P(half + 0.006, topY + 0.003, dTop), 0.006, 0.009, new Vector3(0, 0, 1));
    C.add(tb.geo, M.frame, tb.matrix);
  }

  // ---------------- instrument panel ----------------
  const atlas = new InstrumentAtlas();
  const atlasLit = new MeshStandardMaterial({ map: atlas.texture, roughness: 0.4, emissiveMap: atlas.texture, emissive: '#5a5a5a' });
  const atlasGlow = new MeshBasicMaterial({ map: atlas.texture, toneMapped: false });
  const map = new MovingMap();
  const mfdL = new Mfd('Left display', false, 'ADI', map);
  const mfdC = new Mfd('Centre display', true, 'MAP', map);
  const mfdR = new Mfd('Right display', false, 'TFR', map);
  const mfdFuel = new Mfd('Fuel & Range MPD', true, 'FUEL', map);
  const mfds = [mfdL, mfdC, mfdR, mfdFuel];

  const tilt = (20 * Math.PI) / 180;
  const panelUp = new Vector3(0, Math.cos(tilt), -Math.sin(tilt));
  const centre = new Panel(0.6, 0.36, { center: P(0, -0.445, 0.78), right: new Vector3(1, 0, 0), up: panelUp }, 1500);
  const yaw = (24 * Math.PI) / 180;
  const wingL = new Panel(0.22, 0.36, { center: P(-0.3 - Math.cos(yaw) * 0.11, -0.445, 0.78 - Math.sin(yaw) * 0.11), right: new Vector3(Math.cos(yaw), 0, -Math.sin(yaw)), up: panelUp }, 1500);
  const wingR = new Panel(0.22, 0.36, { center: P(0.3 + Math.cos(yaw) * 0.11, -0.445, 0.78 - Math.sin(yaw) * 0.11), right: new Vector3(Math.cos(yaw), 0, Math.sin(yaw)), up: panelUp }, 1500);

  /** A quad on a panel, textured from part of the atlas. */
  const atlasQuad = (panel: Panel, name: AtlasName, u: number, v: number, w: number, h: number, glow: boolean, round = false) => {
    const [u0, v0, u1, v1] = atlas.uvRect(name);
    let g: BufferGeometry;
    if (round) {
      g = new CircleGeometry(w / 2, 36);
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    } else {
      g = new PlaneGeometry(w, h);
      const uv = g.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    }
    const m = new Matrix4().makeBasis(panel.right, panel.up, panel.normal).setPosition(panel.at(u, v, round ? 0.004 : 0.0018));
    C.add(g, glow ? atlasGlow : atlasLit, m);
  };
  /** A round dial: a black bezel ring standing proud, the face from the atlas set slightly back. */
  const dial = (panel: Panel, name: AtlasName, u: number, v: number, dia: number) => {
    const ring = new CylinderGeometry(dia / 2 + 0.006, dia / 2 + 0.007, 0.012, 32, 1, true);
    C.add(ring, M.bezel, alongMatrix(panel.at(u, v, 0.006), panel.normal));
    const lip = new RingGeometry(dia / 2 - 0.001, dia / 2 + 0.0065, 32);
    C.add(lip, M.bezel, new Matrix4().makeBasis(panel.right, panel.up, panel.normal).setPosition(panel.at(u, v, 0.012)));
    atlasQuad(panel, name, u, v, dia, dia, false, true);
  };
  /** A multi-function display: bezel with twenty buttons and the screen. */
  const mfdUnit = (panel: Panel, mfd: Mfd, u: number, v: number, size = 0.172, screen = 0.128) => {
    const m = new Matrix4().makeBasis(panel.right, panel.up, panel.normal);
    const place = (du: number, dv: number, w: number) => m.clone().setPosition(panel.at(u + du, v + dv, w));
    const t = 0.014;
    const bar = (cu: number, cv: number, bw: number, bh: number) => C.add(new BoxGeometry(bw, bh, t), M.bezel, place(cu, cv, t / 2));
    const side = (size - screen) / 2;
    bar(0, (screen + side) / 2, size, side);
    bar(0, -(screen + side) / 2, size, side);
    bar((screen + side) / 2, 0, side, screen);
    bar(-(screen + side) / 2, 0, side, screen);
    C.add(new PlaneGeometry(screen + 0.002, screen + 0.002), M.screen, place(0, 0, 0.003));
    const scr = new Mesh(new PlaneGeometry(screen, screen), new MeshBasicMaterial({ map: mfd.texture, toneMapped: false }));
    scr.applyMatrix4(place(0, 0, 0.0035));
    art.add(scr);
    // Buttons, matching osbScreenPos() in mfd.ts.
    const along = (k: number) => -screen / 2 + screen * (0.16 + 0.17 * k);
    const off = screen / 2 + side * 0.5;
    const btn = (cu: number, cv: number) => C.add(new BoxGeometry(0.014, 0.011, 0.006), M.knob, place(cu, cv, t + 0.003));
    for (let k = 0; k < 5; k++) {
      btn(along(k), off);
      btn(off, -along(k));
      btn(along(k), -off);
      btn(-off, -along(k));
    }
    // Rocker switches in the corners (brightness, contrast).
    for (const [cu, cv] of [[-1, 1], [1, 1], [-1, -1], [1, -1]] as const) C.add(new BoxGeometry(0.012, 0.012, 0.007), M.knob, place(cu * off, cv * off, t + 0.0035));
    // Invisible click target over the whole bezel.
    const pick = new Mesh(new PlaneGeometry(size, size), new MeshBasicMaterial({ visible: false }));
    pick.applyMatrix4(place(0, 0, t + 0.008));
    pick.userData.click = (local: Vector3) => {
      // local x, y are in metres on the bezel; find the nearest button.
      let best = -1;
      let bestD = 0.012;
      for (let i = 0; i < 20; i++) {
        const k = i % 5;
        const [bu, bv] = i < 5 ? [along(k), off] : i < 10 ? [off, -along(k)] : i < 15 ? [along(k), -off] : [-off, -along(k)];
        const dd = Math.hypot(local.x - bu, local.y - bv);
        if (dd < bestD) { bestD = dd; best = i; }
      }
      return best >= 0 ? mfd.press(best) : null;
    };
    pickables.push(pick);
    root.add(pick);
  };

  // Centre panel. Top row: left display, up-front controller, right display (the HUD's own readouts are above them).
  // Under the left display, the basic T of flight instruments: airspeed, attitude and altitude across the top with the
  // heading indicator under the attitude indicator, then angle of attack and climb rate. Under the right display: the
  // engine monitor, fuel, g and the clock. The colour display (the moving map) sits low in the middle, as in the Tornado.
  // There are no switches on this panel: those are on the side consoles.
  centre.cornerScrews();
  mfdUnit(centre, mfdL, -0.2, 0.07);
  mfdUnit(centre, mfdR, 0.2, 0.07);
  mfdUnit(centre, mfdC, 0, -0.08);
  {
    // Countermeasures (Chaff / Flare) live digital display immediately beneath the HUD glare shield.
    centre.rect(0, 0.149, 0.19, 0.044, '#141619', 'rgba(255,255,255,0.28)');
    centre.text('CHAFF   /   FLARE', 0, 0.167, 0.0036, { color: '#9aa4ac' });

    // Up-front controller (radio and navigation keypad) below the Chaff/Flare display.
    const u0 = 0;
    const v0 = 0.074;
    centre.rect(u0, v0, 0.19, 0.088, '#1a1c1f', 'rgba(255,255,255,0.25)');
    const keys = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['CLR', '0', 'ENT']];
    keys.forEach((row, r) => row.forEach((k, cIdx) => centre.push(u0 + 0.034 + cIdx * 0.019, v0 + 0.028 - r * 0.018, 0.016, 0.014, k, { sizeM: k.length > 1 ? 0.0034 : 0.0052 })));
    ['TCN', 'ILS', 'UHF', 'IFF'].forEach((k, i) => centre.push(u0 - 0.083, v0 + 0.028 - i * 0.018, 0.02, 0.014, k, { sizeM: 0.0036 }));
    centre.text('UP FRONT CONTROL', u0 - 0.03, v0 - 0.037, 0.0036);
    atlasQuad(centre, 'ufc', u0 - 0.03, v0 + 0.012, 0.085, 0.024, true);
    centre.rect(u0 - 0.03, v0 + 0.012, 0.089, 0.028, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.4)');
  }
  // The basic T (left of centre, under the left display).
  dial(centre, 'asi', -0.266, -0.058, 0.052);
  dial(centre, 'sadi', -0.196, -0.058, 0.058);
  dial(centre, 'alt', -0.126, -0.058, 0.052);
  dial(centre, 'aoa', -0.266, -0.142, 0.052);
  dial(centre, 'hdg', -0.196, -0.142, 0.056);
  dial(centre, 'vvi', -0.126, -0.142, 0.052);
  // Engine monitor, fuel, g and clock (under the right display).
  atlasQuad(centre, 'emd', 0.2, -0.062, 0.13, 0.081, true);
  centre.rect(0.2, -0.062, 0.138, 0.089, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.45)');
  dial(centre, 'fuel', 0.136, -0.142, 0.052);
  dial(centre, 'gmeter', 0.2, -0.142, 0.052);
  dial(centre, 'clock', 0.264, -0.142, 0.048);
  centre.text('TSR-2 GR.2  •  NAV / ATTACK', 0, 0.018, 0.0038, { color: '#9aa0a6' });

  // Left wing panel: master warning, fire lamp, the gear and flap lights (the levers are on the left console), and the
  // navigation computer's screen.
  wingL.cornerScrews();
  atlasQuad(wingL, 'mwarn', 0.03, 0.14, 0.05, 0.025, true);
  atlasQuad(wingL, 'firel', -0.045, 0.14, 0.05, 0.022, true);
  atlasQuad(wingL, 'gear', 0.0, 0.07, 0.062, 0.043, true);
  wingL.rect(0.0, 0.07, 0.066, 0.047, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.45)');
  wingL.text('GEAR', 0.0, 0.103, 0.0045);
  atlasQuad(wingL, 'flap', 0.0, 0.0, 0.062, 0.025, true);
  wingL.text('FLAPS', 0.0, 0.02, 0.0045);
  atlasQuad(wingL, 'ins', 0.0, -0.1, 0.15, 0.0875, true);
  wingL.rect(0.0, -0.1, 0.156, 0.094, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.35)');
  wingL.text('INS  NAVIGATION', 0.0, -0.157, 0.0038);

  // Right wing panel: master caution, fire lamp, radar warning scope and the dedicated Fuel & Range MPD (in the old chaff/flare slot).
  wingR.cornerScrews();
  atlasQuad(wingR, 'mcaution', -0.03, 0.14, 0.05, 0.025, true);
  atlasQuad(wingR, 'firer', 0.045, 0.14, 0.05, 0.022, true);
  dial(wingR, 'rwr', -0.01, 0.055, 0.09);
  wingR.text('THREAT WARNING', -0.01, -0.006, 0.0042);
  mfdUnit(wingR, mfdFuel, -0.005, -0.096, 0.152, 0.116);

  for (const p of [centre, wingL, wingR]) p.finish(C, PM, aniso);
  // Back faces and edges of the panel block (the panel is a slab, not a sheet), and the knee-well undersides.
  {
    const bl = centre.at(-0.3, -0.18);
    const br = centre.at(0.3, -0.18);
    const wl = wingL.at(-0.11, -0.18);
    const wr = wingR.at(0.11, -0.18);
    for (const [a, b] of [[wl, bl], [br, wr]] as const) {
      C.add(quad(a, b, b.clone().setZ(-FWD_D), a.clone().setZ(-FWD_D)), M.tubDark);
    }
    C.add(quad(bl, br, br.clone().setZ(-FWD_D), bl.clone().setZ(-FWD_D)), M.tubDark);
    // Side cheeks between the wing panels and the walls.
    for (const [w, s] of [[wingL, -1], [wingR, 1]] as const) {
      const t = w.at(s * 0.11, 0.18);
      const b = w.at(s * 0.11, -0.18);
      const wx = s * (CONSOLE_OUT + 0.01);
      C.add(quad(t, b, new Vector3(wx, b.y, b.z), new Vector3(wx, t.y, t.z)), M.tubDark);
    }
  }

  // ---------------- consoles ----------------
  const conL = new Panel(CONSOLE_OUT - CONSOLE_IN, CONSOLE_D1 - CONSOLE_D0, { center: P(-(CONSOLE_IN + CONSOLE_OUT) / 2, CONSOLE_Y, (CONSOLE_D0 + CONSOLE_D1) / 2), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }, 1300);
  const conR = new Panel(CONSOLE_OUT - CONSOLE_IN, CONSOLE_D1 - CONSOLE_D0, { center: P((CONSOLE_IN + CONSOLE_OUT) / 2, CONSOLE_Y, (CONSOLE_D0 + CONSOLE_D1) / 2), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }, 1300);
  const cw = conL.w;
  const cl = conL.h;
  // Left console. Outboard strip: the throttle quadrant. Inboard column from the front: the landing controls (gear lever,
  // flap lever, landing and taxi lights, anti-skid, nosewheel steering), terrain-following controls, fuel. Across the
  // whole width behind them: the radio and IFF. (The Tornado had its throttles and flap lever here too.)
  const throttleU = -cw / 2 + 0.062; // outboard strip
  conL.rect(throttleU, cl / 2 - 0.28, 0.12, 0.4, '#222427', 'rgba(255,255,255,0.2)');
  const innerU = throttleU + 0.06 + (cw / 2 - throttleU - 0.06) / 2;

  const gearU = innerU - 0.04;
  const flapU = innerU + 0.037;
  conL.group(innerU, 0.41, 0.15, 0.26, 'LANDING');
  conL.text('GEAR', gearU, 0.52, 0.0042);
  conL.text('FLAPS', flapU, 0.52, 0.0042);
  conL.rect(gearU, 0.455, 0.009, 0.1, '#0a0a0b');
  conL.rect(flapU, 0.455, 0.009, 0.1, '#0a0a0b');
  conL.text('DN', gearU + 0.022, 0.5, 0.0038);
  conL.text('UP', gearU + 0.022, 0.41, 0.0038);
  conL.text('LDG', flapU - 0.024, 0.5, 0.0038);
  conL.text('T.O.', flapU - 0.024, 0.455, 0.0038);
  conL.text('UP', flapU - 0.024, 0.41, 0.0038);
  atlasQuad(conL, 'gear', innerU, 0.372, 0.062, 0.043, true);
  conL.rect(innerU, 0.372, 0.066, 0.047, 'rgba(0,0,0,0)', 'rgba(255,255,255,0.45)');
  ([['LDG', -1], ['TAXI', -1], ['SKID', 1], ['NWS', 1]] as const).forEach(([k, pos], i) => {
    const u = innerU - 0.057 + i * 0.038;
    conL.text(k, u, 0.325, 0.0034);
    conL.toggle(u, 0.303, pos);
  });

  const tv = 0.2;
  conL.group(innerU, tv, 0.15, 0.14, 'TERRAIN FOLLOWING');
  conL.dial(innerU - 0.035, tv - 0.005, 0.012, [[-90, '200'], [0, '500'], [90, '1000']], 0.0042);
  conL.text('CLEARANCE FT', innerU - 0.035, tv - 0.045, 0.0038);
  conL.dial(innerU + 0.04, tv - 0.005, 0.012, [[-60, 'SOFT'], [0, 'MED'], [60, 'HARD']], 0.0038);
  conL.text('RIDE', innerU + 0.04, tv - 0.045, 0.0038);
  // The switch that engages terrain following, and a lamp that says what it is doing (W1). The two knobs and the switch are live (see below).
  conL.text('TFR', innerU - 0.058, tv + 0.046, 0.0044);
  conL.toggle(innerU - 0.036, tv + 0.046, null);

  const fv = 0.03;
  conL.group(innerU, fv, 0.15, 0.18, 'FUEL');
  ['FWD', 'AFT', 'WING'].forEach((k, i) => {
    conL.text(k, innerU - 0.045 + i * 0.045, fv + 0.065, 0.0038);
    conL.toggle(innerU - 0.045 + i * 0.045, fv + 0.045, 1);
  });
  conL.text('X-FEED', innerU - 0.025, fv - 0.01, 0.0038);
  conL.toggle(innerU - 0.025, fv - 0.03, -1);
  conL.text('DUMP', innerU + 0.035, fv - 0.01, 0.0038);
  conL.toggle(innerU + 0.035, fv - 0.03, -1, 'red');
  conL.push(innerU, fv - 0.07, 0.034, 0.014, 'BINGO SET', { sizeM: 0.003 });

  const uhv = -0.16;
  conL.group(0, uhv, cw - 0.03, 0.17, 'UHF RADIO');
  conL.rect(0.02, uhv + 0.02, 0.11, 0.028, '#0c0703', 'rgba(255,255,255,0.3)');
  conL.text('243.000', 0.02, uhv + 0.02, 0.012, { color: '#ffb347', weight: '700' });
  conL.dial(-0.085, uhv - 0.035, 0.012, [[-90, 'OFF'], [-30, 'T/R'], [30, 'ADF'], [90, 'GRD']], 0.0036);
  conL.knob(-0.085, uhv - 0.035, 0.009, 0.012, -30);
  conL.knob(0.0, uhv - 0.04, 0.011, 0.015, 30);
  conL.knob(0.06, uhv - 0.04, 0.011, 0.015, -50);
  conL.text('VOL', 0.1, uhv - 0.055, 0.0038);
  conL.knob(0.1, uhv - 0.03, 0.007, 0.01, 90);

  const iv = -0.36;
  conL.group(0, iv, cw - 0.03, 0.18, 'IFF');
  ['M1', 'M2', 'M3/A', 'M4'].forEach((k, i) => {
    conL.text(k, -0.09 + i * 0.06, iv + 0.045, 0.0038);
    conL.toggle(-0.09 + i * 0.06, iv + 0.025, 1);
  });
  conL.dial(-0.05, iv - 0.04, 0.012, [[-90, 'OFF'], [-30, 'STBY'], [30, 'NORM'], [90, 'EMER']], 0.0036);
  conL.knob(-0.05, iv - 0.04, 0.009, 0.012, 30);
  conL.rect(0.06, iv - 0.035, 0.08, 0.02, '#0c0703', 'rgba(255,255,255,0.3)');
  conL.text('3 4 1 2', 0.06, iv - 0.035, 0.009, { color: '#ffb347' });
  conL.stripes(0, -cl / 2 + 0.05, cw - 0.06, 0.03);
  conL.text('CANOPY', 0, -cl / 2 + 0.078, 0.0045);
  conL.cornerScrews(0.008);

  // Right console, from the front: navigation computer keypad, armament, electronic warfare, environment, lighting, oxygen.
  conR.group(0, 0.475, cw - 0.03, 0.12, 'INS  CONTROL');
  const insKeys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'ENT'];
  insKeys.forEach((k, i) => conR.push(-0.095 + (i % 6) * 0.024, 0.5 - Math.floor(i / 6) * 0.024, 0.02, 0.018, k, { sizeM: k.length > 1 ? 0.0034 : 0.0052 }));
  conR.dial(0.095, 0.49, 0.012, [[-90, 'OFF'], [-30, 'ALN'], [30, 'NAV'], [90, 'ATT']], 0.0034);
  conR.knob(0.095, 0.49, 0.008, 0.012, 30);

  conR.group(0, 0.325, cw - 0.03, 0.17, 'ARMAMENT');
  // Four switches (live, see below) and five buttons: master arm, A/G (Enter drops bombs) or A/A (Enter fires a missile), bay doors, fuze.
  const armU = [-0.1, -0.055, -0.01, 0.035] as const;
  ['MASTER ARM', 'A/G  A/A', 'BAY DOORS', 'FUZE DLY'].forEach((k, i) => conR.text(k, armU[i]!, 0.376, 0.0034));
  conR.toggle(armU[0], 0.35, null, 'red');
  conR.toggle(armU[1], 0.35, null);
  conR.toggle(armU[2], 0.35, null);
  conR.toggle(armU[3], 0.35, null);
  const armButtons: Array<[string, string]> = [['TYPE', 'do:weaponAgNext'], ['RIP', 'do:rippleNext'], ['INT', 'do:rippleIntervalNext'], ['TGT', 'do:targetGroundNext'], ['NEAR', 'do:targetGroundClosest']];
  armButtons.forEach(([k], i) => conR.push(-0.1 + i * 0.03, 0.292, 0.026, 0.016, k, { sizeM: 0.0033 }));
  conR.stripes(0.1, 0.335, 0.056, 0.04);
  conR.text('SEL JETT', 0.1, 0.376, 0.0036);
  conR.addLocal(new CylinderGeometry(0.012, 0.012, 0.012, 16).rotateX(Math.PI / 2), 'red', 0.1, 0.335, 0.007);

  conR.group(0, 0.16, cw - 0.03, 0.14, 'EW CONTROL');
  conR.text('RWR', -0.105, 0.195, 0.0042);
  ['PWR', 'TEST', 'MODE'].forEach((k, i) => conR.push(-0.07 + i * 0.036, 0.195, 0.03, 0.014, k, { sizeM: 0.0036 }));
  [['AUTO', 0], ['JETT', -1]].forEach(([k, pos], i) => {
    conR.text(String(k), -0.09 + i * 0.05, 0.15, 0.0038);
    conR.toggle(-0.09 + i * 0.05, 0.13, pos as 0 | -1, i === 1 ? 'red' : undefined);
  });
  ['CHF', 'FLR'].forEach((k, i) => {
    conR.text(k, 0.03 + i * 0.05, 0.15, 0.0038);
    conR.toggle(0.03 + i * 0.05, 0.13, 1);
  });

  conR.group(0, -0.04, cw - 0.03, 0.15, 'ENVIRONMENT');
  conR.dial(-0.06, -0.045, 0.013, [[-120, 'C'], [0, ''], [120, 'H']], 0.0042);
  conR.knob(-0.06, -0.045, 0.01, 0.013, -20);
  conR.text('TEMP', -0.06, -0.085, 0.0038);
  ['DEMIST', 'ANTI-ICE', 'RAM AIR'].forEach((k, i) => {
    conR.text(k, 0.0 + i * 0.045, -0.02, 0.0034);
    conR.toggle(0.0 + i * 0.045, -0.04, i === 0 ? 1 : -1);
  });

  conR.group(0, -0.235, cw - 0.03, 0.15, 'LIGHTING');
  ['CONSOLE', 'INSTR', 'FLOOD', 'WARN'].forEach((k, i) => {
    conR.text(k, -0.09 + i * 0.06, -0.2, 0.0034);
    conR.knob(-0.09 + i * 0.06, -0.235, 0.008, 0.012, -90 + i * 50);
  });
  conR.text('NAV LTS', -0.06, -0.275, 0.0038, { color: '#9ee8ff' });
  conR.toggle(-0.06, -0.292, null);
  conR.text('EXT MODE', 0.04, -0.275, 0.0034);

  conR.group(0, -0.42, cw - 0.03, 0.13, 'OXYGEN');
  conR.addLocal(new CylinderGeometry(0.03, 0.032, 0.02, 24).rotateX(Math.PI / 2), 'knob', -0.05, -0.42, 0.01);
  conR.text('100%', 0.04, -0.39, 0.0042);
  conR.toggle(0.04, -0.405, 1);
  conR.text('EMERG', 0.04, -0.44, 0.0042);
  conR.toggle(0.04, -0.46, -1, 'red');
  conR.cornerScrews(0.008);
  for (const p of [conL, conR]) p.finish(C, PM, aniso);

  // ---- Live controls (W1): the terrain-following and armament switches turn with the real state, and clicking them does what the keys do. ----
  const live = {
    tfrSwitch: liveToggle(conL, innerU - 0.036, tv + 0.046, M.metal),
    clearance: liveKnob(conL, innerU - 0.035, tv - 0.005, 0.009, 0.013, M.knob, M.white),
    ride: liveKnob(conL, innerU + 0.04, tv - 0.005, 0.009, 0.013, M.knob, M.white),
    tfrLamp: new LiveText(conL, innerU + 0.03, tv + 0.044, 0.078, 0.027),
    master: liveToggle(conR, armU[0], 0.35, M.metal),
    trigger: liveToggle(conR, armU[1], 0.35, M.metal),
    bay: liveToggle(conR, armU[2], 0.35, M.metal),
    fuze: liveToggle(conR, armU[3], 0.35, M.metal),
    armLamp: new LiveText(conR, 0, 0.259, 0.238, 0.036),
    navSwitch: liveToggle(conR, -0.06, -0.292, M.metal),
    navLamp: new LiveText(conR, 0.045, -0.293, 0.092, 0.022),
    cmdsLamp: new LiveText(centre, 0, 0.144, 0.178, 0.025),
  };
  for (const part of [live.tfrSwitch, live.clearance, live.ride, live.master, live.trigger, live.bay, live.fuze, live.navSwitch] as Array<LiveToggle | LiveKnob>) art.add(part.group);
  art.add(live.tfrLamp.mesh, live.armLamp.mesh, live.navLamp.mesh, live.cmdsLamp.mesh);
  const pad = (panel: typeof conL, u: number, v: number, w: number, h: number, token: string) => {
    const m = clickPad(panel, u, v, w, h, token);
    pickables.push(m);
    root.add(m);
  };
  pad(conL, innerU - 0.036, tv + 0.046, 0.026, 0.026, 'do:tfrToggle');
  pad(conL, innerU - 0.035, tv - 0.005, 0.04, 0.04, 'do:tfrClearance');
  pad(conL, innerU + 0.04, tv - 0.005, 0.04, 0.04, 'do:tfrRide');
  pad(conR, armU[0], 0.35, 0.03, 0.036, 'do:masterArm');
  pad(conR, armU[1], 0.35, 0.03, 0.036, 'do:triggerToggle');
  pad(conR, armU[2], 0.35, 0.03, 0.036, 'do:bayDoors');
  pad(conR, armU[3], 0.35, 0.03, 0.036, 'do:fuzeToggle');
  armButtons.forEach(([, token], i) => pad(conR, -0.1 + i * 0.03, 0.292, 0.027, 0.018, token));
  pad(conR, 0.1, 0.335, 0.056, 0.04, 'do:jettisonStores');
  pad(conR, -0.01, -0.29, 0.18, 0.048, 'do:navLights');
  pad(centre, -0.045, 0.146, 0.088, 0.036, 'do:dispenseChaff');
  pad(centre, 0.045, 0.146, 0.088, 0.036, 'do:dispenseFlare');

  // The two levers on the left console. Both swing fore and aft about a pivot on the console top: forward is down.
  const consoleLever = (u: number, v: number, kind: 'wheel' | 'grip'): Group => {
    const g = new Group();
    g.position.copy(conL.at(u, v, 0.004));
    g.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(conL.right, conL.up, conL.normal));
    const inner = new Group();
    const lc = new Collector();
    const arm = cylinderAlong(new Vector3(0, 0, 0), new Vector3(0, 0, 1), 0.055, 0.004);
    lc.add(arm.geo, M.metal, arm.matrix);
    if (kind === 'wheel') {
      lc.add(new CylinderGeometry(0.016, 0.016, 0.012, 20).rotateZ(Math.PI / 2), M.white, new Matrix4().makeTranslation(0, 0, 0.062));
      lc.add(new TorusGeometry(0.016, 0.003, 6, 20).rotateY(Math.PI / 2), M.knob, new Matrix4().makeTranslation(0, 0, 0.062));
    } else {
      lc.add(new BoxGeometry(0.034, 0.012, 0.024), M.grip, new Matrix4().makeTranslation(0, 0, 0.058));
      lc.add(new BoxGeometry(0.03, 0.004, 0.003), M.white, new Matrix4().makeTranslation(0, 0, 0.071));
    }
    inner.add(lc.build());
    g.add(inner);
    g.userData.inner = inner;
    art.add(g);
    return g;
  };
  const gearLever = consoleLever(gearU, 0.455, 'wheel');
  const flapLever = consoleLever(flapU, 0.455, 'grip');
  {
    // Clicking the gear lever raises or lowers the gear.
    const pick = new Mesh(new BoxGeometry(0.05, 0.1, 0.08), new MeshBasicMaterial({ visible: false }));
    pick.position.copy(conL.at(gearU, 0.455, 0.04));
    pick.quaternion.copy(gearLever.quaternion);
    pick.userData.click = () => 'gear';
    pickables.push(pick);
    root.add(pick);
  }

  // Throttle housing on the left console.
  const thrX = -CONSOLE_OUT + 0.062 + 0.0;
  const thrD0 = CONSOLE_D1 - 0.08 - 0.4;
  const thrD1 = CONSOLE_D1 - 0.08;
  {
    const h = 0.055;
    C.add(new BoxGeometry(0.12, h, thrD1 - thrD0), M.tubDark, new Matrix4().makeTranslation(thrX, CONSOLE_Y + h / 2, -(thrD0 + thrD1) / 2));
    const tp = new Panel(0.12, thrD1 - thrD0, { center: P(thrX, CONSOLE_Y + h + 0.0005, (thrD0 + thrD1) / 2), right: new Vector3(1, 0, 0), up: new Vector3(0, 0, -1) }, 1400, '#202225');
    tp.rect(0, -0.02, 0.05, 0.3, '#0a0a0b');
    tp.text('OFF', 0.04, -0.17, 0.0045);
    tp.text('IDLE', 0.04, -0.12, 0.0045);
    tp.text('MIL', 0.04, 0.06, 0.0045);
    tp.text('MAX', 0.04, 0.11, 0.0045);
    tp.rect(0, 0.075, 0.056, 0.004, '#ff8a2a');
    tp.text('REHEAT', -0.043, 0.09, 0.0036, { color: '#ff9a3c' });
    tp.text('FRICTION', -0.043, -0.16, 0.0036);
    tp.knob(-0.043, -0.14, 0.006, 0.01, 0);
    tp.cornerScrews(0.007);
    tp.finish(C, PM, aniso);
  }
  const throttle = new Group();
  {
    const pivot = P(thrX, CONSOLE_Y - 0.1, (thrD0 + thrD1) / 2 - 0.02);
    throttle.position.copy(pivot);
    const tc = new Collector();
    for (const dx of [-0.021, 0.021]) {
      const shaft = cylinderAlong(new Vector3(dx, 0.12, 0), new Vector3(0, 1, 0), 0.09, 0.009);
      tc.add(shaft.geo, M.metal, shaft.matrix);
      // HOTAS grip: a chunky block leaning back, a rounded cap, and switches on the inboard face.
      const g = new Matrix4().makeRotationX(0.22).setPosition(dx, 0.255, 0.006);
      tc.add(new BoxGeometry(0.04, 0.1, 0.07), M.grip, g);
      tc.add(new SphereGeometry(0.021, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), M.grip, new Matrix4().makeTranslation(0, 0.05, 0).premultiply(g));
      tc.add(new BoxGeometry(0.03, 0.01, 0.06), M.bezel, new Matrix4().makeTranslation(0, 0.052, 0).premultiply(g));
    }
    tc.add(new BoxGeometry(0.012, 0.014, 0.012), M.red, new Matrix4().makeTranslation(0.034, 0.27, -0.01));
    tc.add(new CylinderGeometry(0.006, 0.006, 0.01, 10), M.metal, new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0.045, 0.25, 0.01));
    tc.add(new BoxGeometry(0.008, 0.024, 0.03), M.metal, new Matrix4().makeTranslation(-0.044, 0.26, -0.005));
    throttle.add(tc.build());
    art.add(throttle);
  }

  // ---------------- seat ----------------
  {
    const sc = new Collector();
    // Seat pan and cushion.
    sc.add(new BoxGeometry(0.46, 0.06, 0.46), M.seatFrame, new Matrix4().makeTranslation(0, -0.84, -0.26));
    sc.add(new BoxGeometry(0.42, 0.07, 0.42), M.cushion, new Matrix4().makeTranslation(0, -0.78, -0.27));
    // Back and headbox, leaning back 18 degrees.
    const lean = new Matrix4().makeRotationX(0.31);
    const back = new Matrix4().makeTranslation(0, 0.38, 0).premultiply(lean).premultiply(new Matrix4().makeTranslation(0, -0.8, 0.03));
    sc.add(new BoxGeometry(0.4, 0.78, 0.07), M.cushion, back);
    sc.add(new BoxGeometry(0.46, 0.86, 0.06), M.seatFrame, new Matrix4().makeTranslation(0, 0.02, 0.06).premultiply(back));
    const head = new Matrix4().makeTranslation(0, 0.53, 0.07).premultiply(back);
    sc.add(new BoxGeometry(0.34, 0.3, 0.2), M.seatFrame, head);
    sc.add(new BoxGeometry(0.26, 0.2, 0.04), M.cushion, new Matrix4().makeTranslation(0, -0.03, -0.11).premultiply(head));
    // Red "ejection seat" warning triangles on the headbox sides.
    for (const sx of [-1, 1]) {
      const tri = new CircleGeometry(0.035, 3);
      sc.add(tri, M.red, new Matrix4().makeRotationY(sx * Math.PI / 2).premultiply(new Matrix4().makeRotationX(0)).setPosition(sx * 0.1705, 0.03, 0.0).premultiply(head));
    }
    // Side rails (the seat's guide rails) running up behind the headbox.
    for (const s of [-1, 1]) {
      sc.add(new BoxGeometry(0.04, 1.1, 0.05), M.seatFrame, new Matrix4().makeTranslation(s * 0.25, 0.15, 0.06).premultiply(back));
      sc.add(new BoxGeometry(0.03, 0.2, 0.42), M.seatFrame, new Matrix4().makeTranslation(s * 0.235, -0.76, -0.26));
    }
    // The seat-pan firing handle: a yellow-and-black loop between the knees.
    const loop = new TorusGeometry(0.035, 0.008, 8, 18, Math.PI);
    sc.add(loop, M.stripe, new Matrix4().makeRotationX(-Math.PI / 2 + 0.3).setPosition(0, -0.79, -0.5));
    art.add(sc.build());
  }

  // ---------------- stick ----------------
  const stick = new Group();
  {
    stick.position.copy(P(0, FLOOR_Y + 0.03, 0.56));
    const sc = new Collector();
    const boot = cylinderAlong(new Vector3(0, 0, 0), new Vector3(0, 1, 0), 0.12, 0.07, 0.025, 16);
    sc.add(boot.geo, M.rubber, boot.matrix);
    const shaft = cylinderAlong(new Vector3(0, 0.1, 0), new Vector3(0, 1, 0.08), 0.36, 0.013, 0.011, 12);
    sc.add(shaft.geo, M.metal, shaft.matrix);
    const g = new Matrix4().makeRotationX(0.15).setPosition(0, 0.52, 0.03);
    sc.add(new CylinderGeometry(0.02, 0.024, 0.12, 14), M.grip, g);
    sc.add(new BoxGeometry(0.052, 0.042, 0.06), M.grip, new Matrix4().makeTranslation(0, 0.075, -0.004).premultiply(g));
    sc.add(new BoxGeometry(0.012, 0.03, 0.012), M.metal, new Matrix4().makeRotationX(0.4).setPosition(0, 0.015, -0.03).premultiply(g));
    sc.add(new CylinderGeometry(0.007, 0.007, 0.008, 10), M.red, new Matrix4().makeTranslation(-0.014, 0.099, 0.0).premultiply(g));
    sc.add(new CylinderGeometry(0.008, 0.008, 0.009, 10), M.bezel, new Matrix4().makeTranslation(0.012, 0.099, 0.006).premultiply(g));
    sc.add(new BoxGeometry(0.012, 0.02, 0.008), M.metal, new Matrix4().makeTranslation(0.0, -0.035, 0.026).premultiply(g));
    stick.add(sc.build());
    art.add(stick);
  }

  // ---------------- rudder pedals ----------------
  const pedals: Group[] = [];
  for (const s of [-1, 1]) {
    const p = new Group();
    p.position.copy(P(s * 0.19, -0.86, 1.05));
    const pc = new Collector();
    const arm = cylinderAlong(new Vector3(0, 0, 0), new Vector3(0, -1, 0.1), 0.2, 0.012);
    pc.add(arm.geo, M.metal, arm.matrix);
    pc.add(new BoxGeometry(0.1, 0.16, 0.02), M.frameDark, new Matrix4().makeRotationX(-0.5).setPosition(0, -0.2, 0.04));
    for (let k = 0; k < 4; k++) pc.add(new BoxGeometry(0.09, 0.008, 0.008), M.metal, new Matrix4().makeRotationX(-0.5).setPosition(0, -0.25 + k * 0.035, 0.055 - k * 0.018));
    p.add(pc.build());
    art.add(p);
    pedals.push(p);
  }

  // Master caution: pressing the lamp resets it.
  {
    const pick = new Mesh(new PlaneGeometry(0.06, 0.035), new MeshBasicMaterial({ visible: false }));
    pick.applyMatrix4(new Matrix4().makeBasis(wingR.right, wingR.up, wingR.normal).setPosition(wingR.at(-0.03, 0.14, 0.006)));
    pick.userData.click = () => { atlas.resetMasterCaution(); return 'Master caution reset'; };
    pickables.push(pick);
    root.add(pick);
  }
  // Side walls under the canopy sills: a painted panel on each, with the emergency gear handle (left) and the caution panel (right).
  const wallX = (d: number, y: number) => {
    const xs = SILL_X(d);
    const t = (y - (SILL_Y - 0.02)) / (CONSOLE_Y - (SILL_Y - 0.02));
    return xs + (CONSOLE_OUT - xs) * t;
  };
  const wallPanel = (s: number, d0: number, d1: number, y0: number, y1: number) => {
    const dm = (d0 + d1) / 2;
    const ym = (y0 + y1) / 2;
    const xTop = wallX(dm, y1);
    const xBot = wallX(dm, y0);
    const up = new Vector3(s * (xTop - xBot), y1 - y0, 0).normalize();
    const n = new Vector3(-s, 0, 0);
    const right = new Vector3().crossVectors(up, n).normalize();
    return new Panel(d1 - d0, y1 - y0, { center: new Vector3(s * (wallX(dm, ym) - 0.004), ym, -dm), right, up }, 1100, '#3a3e43');
  };
  const wallL = wallPanel(-1, -0.3, 0.62, -0.575, -0.335);
  const wallR = wallPanel(1, -0.3, 0.62, -0.575, -0.335);
  // In the left wall panel's own coordinates u runs forward; in the right one u runs aft.
  wallL.cornerScrews(0.008);
  wallR.cornerScrews(0.008);
  wallL.stripes(0.37, -0.02, 0.08, 0.04);
  wallL.text('EMERG GEAR', 0.37, 0.03, 0.0045);
  wallL.text('PULL', 0.37, -0.065, 0.0038);
  wallL.addLocal(new BoxGeometry(0.05, 0.014, 0.014), 'stripe', 0.37, -0.02, 0.012);
  wallL.group(0.16, 0.03, 0.15, 0.13, 'ENGINE START');
  ['L', 'R'].forEach((k, i) => {
    wallL.text(k, 0.13 + i * 0.06, 0.06, 0.0048);
    wallL.push(0.13 + i * 0.06, 0.03, 0.03, 0.022, 'START', { sizeM: 0.0036 });
  });
  wallL.text('IGNITION', 0.16, -0.01, 0.0038);
  wallL.toggle(0.16, -0.025, 1);
  wallL.group(-0.12, 0.0, 0.2, 0.17, 'COMMS / OXY LEAD');
  wallL.addLocal(new CylinderGeometry(0.018, 0.02, 0.02, 16).rotateX(Math.PI / 2), 'knob', -0.15, 0.0, 0.01);
  wallL.addLocal(new CylinderGeometry(0.012, 0.012, 0.02, 12).rotateX(Math.PI / 2), 'knob', -0.08, 0.0, 0.01);
  wallL.text('DO NOT EXCEED 450 KT', -0.33, 0.05, 0.0042, { color: '#e2b425' });
  wallL.text('GEAR AND FLAPS', -0.33, 0.035, 0.0042, { color: '#e2b425' });
  wallL.stripes(-0.36, -0.05, 0.06, 0.03);
  wallL.text('CANOPY JETT', -0.36, -0.08, 0.0042);
  wallL.addLocal(new BoxGeometry(0.05, 0.014, 0.014), 'stripe', -0.36, -0.05, 0.012);
  wallR.group(-0.06, 0.0, 0.25, 0.21, 'CAUTION / WARNING');
  atlasQuad(wallR, 'caution', -0.06, -0.01, 0.2, 0.156, true);
  wallR.rect(-0.06, -0.01, 0.206, 0.162, '#0e0f10', 'rgba(255,255,255,0.35)');
  wallR.push(0.11, 0.05, 0.04, 0.022, 'TEST', { sizeM: 0.0042 });
  wallR.push(0.11, 0.02, 0.04, 0.022, 'DIM', { sizeM: 0.0042 });
  wallR.group(0.28, 0.0, 0.24, 0.18, 'MAP CASE');
  wallR.rect(0.28, -0.005, 0.2, 0.13, '#2a2d31', 'rgba(0,0,0,0.6)');
  wallR.text('CHECKLIST  •  GR.2', 0.28, 0.02, 0.0055, { color: '#c9ced2' });
  wallR.stripes(-0.39, -0.05, 0.06, 0.03);
  wallR.text('CANOPY JETT', -0.39, -0.08, 0.0042);
  wallR.addLocal(new BoxGeometry(0.05, 0.014, 0.014), 'stripe', -0.39, -0.05, 0.012);
  for (const w of [wallL, wallR]) w.finish(C, PM, aniso);

  // AOA indexer standing beside the HUD.
  {
    const m = new Matrix4().makeBasis(new Vector3(1, 0, 0), new Vector3(0, 1, 0.25).normalize(), new Vector3(0, -0.25, 1).normalize()).setPosition(P(-0.155, -0.2, 0.77));
    C.add(new BoxGeometry(0.03, 0.06, 0.03), M.bezel, m);
    const [u0, v0, u1, v1] = atlas.uvRect('aoaidx');
    const g = new PlaneGeometry(0.022, 0.044);
    const uv = g.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
    C.add(g, atlasGlow, new Matrix4().makeTranslation(0, 0, 0.0155).premultiply(m));
  }

  art.add(C.build(true, true));
  const glassGroup = glassC.build(false, false);
  glassGroup.traverse((o) => { o.renderOrder = 10; });
  art.add(glassGroup);

  // ---------------- animation ----------------
  const GREEN_LAMP = '#6dff8a';
  const RED_LAMP = '#ff5a4a';
  const DIM_LAMP = '#8a6a3a';
  const updateLive = (b: NonNullable<CockpitContext['bomber']>, now: number) => {
    const t = b.tfr;
    live.tfrSwitch.set(t.switchOn ? 1 : -1);
    live.clearance.set([-90, 0, 90][t.clearanceIdx] ?? 0);
    live.ride.set(t.ride === 'soft' ? -60 : t.ride === 'hard' ? 60 : 0);
    const flash = Math.floor(now / 300) % 2 === 0;
    if (t.mode === 'flyup') live.tfrLamp.set([{ t: flash ? 'FLY UP' : '', c: RED_LAMP }, { t: 'TFR', c: RED_LAMP }]);
    else if (t.mode === 'on') live.tfrLamp.set([{ t: 'TFR ON', c: GREEN_LAMP }, { t: `${t.clearanceFt} FT ${t.ride.toUpperCase()}`, c: GREEN_LAMP }]);
    else if (t.mode === 'standby') live.tfrLamp.set([{ t: 'TFR STBY' }, { t: t.reason }]);
    else live.tfrLamp.set([{ t: 'TFR OFF', c: DIM_LAMP }, { t: `${t.clearanceFt} FT ${t.ride.toUpperCase()}`, c: DIM_LAMP }]);
    live.master.set(b.armed ? 1 : -1);
    live.trigger.set(b.trigger === 'ground' ? 1 : -1);
    live.bay.set(b.bayCommand === 'open' || b.bayDoor > 0.5 ? 1 : -1);
    live.fuze.set(b.fuze === 'delay' ? 1 : -1);
    const bay = b.bayDoor >= 0.98 ? 'BAY OPEN' : b.bayDoor > 0.02 ? 'BAY MOVING' : 'BAY SHUT';
    // A short label for the window (the full name is on the HUD): "1000 LB MC x10" or "1000 LB RET x10".
    const shortBomb = (id: string, name: string) => (/ret/.test(id) ? '1000 LB RET' : /^mc-1000/.test(id) ? '1000 LB MC' : name.toUpperCase());
    const shortAgm = (id: string, name: string) => (id === 'sea-eagle' ? 'SEA EAGLE' : id === 'alarm' ? 'ALARM' : id === 'agm-65d' ? 'AGM-65D' : name.toUpperCase());
    const what = b.trigger === 'ground'
      ? (b.agMissile ? `${shortAgm(b.agMissile.id, b.agMissile.name)} x${b.agMissile.count}  ${b.agMissile.locked ? 'LOCK' : 'SRCH'}` : b.bomb ? `${shortBomb(b.bomb.id, b.bomb.name)} x${b.bomb.count}` : 'NO A/G STORE')
      : 'A/A MISSILE';
    live.armLamp.set([
      { t: b.agMissile && b.trigger === 'ground' ? what : `${what}   RIP ${b.rippleWords}${b.ripple > 1 ? ` @${b.rippleIntervalS}` : ''}`, c: b.trigger === 'ground' ? GREEN_LAMP : undefined },
      { t: `${b.armed ? 'ARMED' : 'SAFE'}   ${bay}   ${b.fuze === 'delay' ? 'DELAY' : 'INSTANT'}`, c: b.armed ? undefined : DIM_LAMP },
    ]);
  };
  let lastDraw = -1e9;
  let lastMfd = 0;
  let frame = 0;
  const update = (c: CockpitContext) => {
    const s = c.s;
    const inp = s.lastInput;
    glassUniforms.uRain.value = c.rain ?? 0;
    glassUniforms.uTime.value = c.now * 0.001;
    glassUniforms.uFlow.value = Math.min(1, s.data.cas / 180);
    stick.rotation.set(Math.max(-1, Math.min(1, inp.pitch / 0.72)) * 0.26, 0, -inp.roll * 0.22);
    // Throttle travel: idle at the back, the reheat gate at the front.
    throttle.rotation.x = -(-0.42 + inp.throttle * 0.84) * 1.0;
    pedals[0]!.position.z = -(1.05 - inp.yaw * 0.045);
    pedals[1]!.position.z = -(1.05 + inp.yaw * 0.045);
    const inner = gearLever.userData.inner as Group;
    inner.rotation.x = inp.gearDown ? -0.55 : 0.55;
    (flapLever.userData.inner as Group).rotation.x = 0.55 - Math.max(0, Math.min(1, s.flapPos)) * 1.1;
    if (c.bomber) updateLive(c.bomber, c.now);
    const nl = c.navLights ?? 'off';
    live.navSwitch.set(nl === 'steady' ? 1 : nl === 'flash' ? 0 : -1);
    live.navLamp.set([{ t: nl === 'off' ? 'NAV OFF' : nl === 'flash' ? 'NAV FLASH' : 'NAV STEADY', c: nl === 'off' ? DIM_LAMP : GREEN_LAMP }]);
    const cm = c.countermeasures;
    if (cm) {
      const lineCol = cm.chaff <= 0 || cm.flare <= 0 ? RED_LAMP : cm.chaff <= 10 || cm.flare <= 10 ? '#ffb347' : GREEN_LAMP;
      live.cmdsLamp.set([{ t: `CHF ${String(cm.chaff).padStart(2, '0')}      FLR ${String(cm.flare).padStart(2, '0')}`, c: lineCol }]);
    } else {
      live.cmdsLamp.set([{ t: 'CHF --      FLR --', c: DIM_LAMP }]);
    }
    hud.draw(c);
    frame++;
    if (c.now - lastDraw > 66) {
      lastDraw = c.now;
      atlas.draw(c);
    }
    // One display redrawn per frame in turn, so each runs at a quarter of the frame rate (15 to 30 times a second).
    if (c.now - lastMfd > 15) {
      lastMfd = c.now;
      mfds[frame % mfds.length]!.draw(c);
    }
  };

  return { root, art, hud, mfds, atlas, pickables, update };
}

/** Olive seat padding with stitched quilting. */
function cushionTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#4b4c38';
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 400; i++) {
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.05)';
    g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3);
  }
  // Quilted tubes: a dark seam with a light ridge either side, every 32 pixels.
  for (let y = 0; y < 128; y += 32) {
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.fillRect(0, y, 128, 3);
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, y + 4, 128, 6);
    g.fillStyle = 'rgba(0,0,0,0.12)';
    g.fillRect(0, y + 22, 128, 8);
  }
  g.strokeStyle = 'rgba(20,20,12,0.6)';
  g.setLineDash([3, 3]);
  g.lineWidth = 1;
  g.strokeRect(6, 6, 116, 116);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Yellow and black diagonal stripes for handles. */
function stripeTexture(): Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e2b425';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#141414';
  for (let k = -64; k < 128; k += 32) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k + 16, 0);
    g.lineTo(k + 16 - 64, 64);
    g.lineTo(k - 64, 64);
    g.fill();
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  return t;
}

