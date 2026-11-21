import {
  CustomBlending, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector2, Vector3,
} from 'three';
import { HDR_GAIN } from './postfx';

// The reheat (afterburner) plume of one engine, drawn as a glowing gas you can see through, not as a solid cone.
//
// What you see in a real afterburning jet, and what this draws:
//  - a soft, translucent flame: orange and red at the edge, yellow and nearly white in the middle, thinner and cooler the further aft you look;
//  - SHOCK DIAMONDS (Mach diamonds): a chain of bright, pointed knots down the middle of the flame, where the supersonic gas inside it is
//    squeezed and relaxed again and again. Each is a rhombus with its points on the axis; they are bluer-white than the flame round them, get fainter
//    aft, and sit closer together at sea level than at height (where the plume swells and the cells stretch);
//  - churning, ragged edges: the flame mixes with the air round it, so the further aft, the more broken up and wispy it is;
//  - a flicker, because burning in a jet pipe is never steady.
//
// How: a volume. A plain cylinder round where the flame can be is drawn, and for each pixel of it the shader walks a ray through the
// flame, adding up the light it gives off and how much of the view behind it that blocks (emission and absorption, the way a flame
// really works). Because the "blocking" is small at the edges and larger in the middle, the sky, the runway and the tailplane show
// through the outer flame and the centre is nearly solid light. No pictures are used: the diamonds, the turbulence and the colours are
// all worked out per pixel. One cylinder per engine, about 36 steps per pixel, nothing else to load.
//
// Axes: the plume's own frame has its origin at the middle of the nozzle exit and +z pointing aft along the jet pipe (model axes are
// x right, y up, -z forward, so this is the same as the aircraft's +z).

/** Nozzle exit radius when aircraft.json does not give one, metres. */
export const DEFAULT_EXHAUST_RADIUS_M = 0.68;
/** Length of the visible flame in full reheat at sea level, metres (about seven exit diameters). */
export const PLUME_LENGTH_FULL_M = 8.8;
/** Shock-cell length (one diamond and its gap) in full reheat at sea level, as a multiple of the exit diameter. */
export const SHOCK_CELL_DIAMETERS = 1.0;
/** The flame starts this far inside the jet pipe, so from behind you see it lit down in the nozzle. */
const PIPE_DEPTH_M = 0.3;
/** At height the plume swells (the air is thinner, so the gas expands further). Largest widening and stretching used. */
const MAX_EXPAND = 1.5;

/** How far the plume has swelled for a static pressure ratio delta = p / p0 (1 at sea level). */
export function plumeExpansion(delta: number): number {
  const d = Math.min(Math.max(delta, 0.02), 1);
  return Math.min(Math.max(Math.pow(1 / d, 0.22), 1), MAX_EXPAND);
}

/** Visible flame length (m) for a reheat level 0..1 (0 = just lit, 1 = full) and the swelling from plumeExpansion. */
export function plumeLengthM(reheat: number, expand: number): number {
  const r = Math.min(Math.max(reheat, 0), 1);
  return PLUME_LENGTH_FULL_M * (0.28 + 0.72 * Math.pow(r, 0.85)) * Math.pow(expand, 1.8);
}

const VERTEX = /* glsl */ `
  varying vec3 vPos;
  void main() {
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uLen;       // visible flame length, m
  uniform float uCell;      // one shock cell, m
  uniform float uR0;        // nozzle exit radius, m
  uniform float uExpand;    // swelling at height, 1 at sea level
  uniform float uHeat;      // 0..1: how hot the flame looks (reheat level)
  uniform float uDiamond;   // 0..1: how strong the shock diamonds are
  uniform float uBright;    // overall brightness
  uniform float uHdrGain;   // how much brighter than screen white the hottest part is drawn (see postfx.ts)
  uniform float uHalo;      // strength of the glow round the flame
  uniform float uKappa;     // how much the flame blocks, per metre at full density
  uniform vec2  uSeed;
  uniform vec3  uCam;       // camera in the plume's own frame
  uniform float uInside;    // 1 when the camera is inside the drawn cylinder
  uniform float uZStart;
  varying vec3 vPos;

  #define STEPS 36

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
  float fbm(vec3 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
    return s;   // 0 .. 0.875, mean about 0.44
  }

  // Outer edge of the visible flame at a distance s aft of the nozzle exit: swells a little, then closes to a point.
  float envelope(float s) {
    float sn = clamp(s / uLen, 0.0, 1.0);
    float shape = (0.97 + 0.42 * smoothstep(0.0, 0.38, sn)) * pow(max(1.0 - smoothstep(0.32, 1.0, sn), 0.0), 0.6);
    float necking = 1.0 + 0.05 * exp(-2.5 * sn) * sin(6.2831853 * s / uCell + 1.2);
    return uR0 * uExpand * shape * necking;
  }

  // Flame colour from how hot it is: dark red, orange, yellow, nearly white.
  vec3 flameColour(float t) {
    vec3 c0 = vec3(0.50, 0.035, 0.0);
    vec3 c1 = vec3(1.00, 0.24, 0.03);
    vec3 c2 = vec3(1.00, 0.56, 0.13);
    vec3 c3 = vec3(1.00, 0.84, 0.48);
    vec3 c4 = vec3(1.00, 0.96, 0.88);
    vec3 c = mix(c0, c1, smoothstep(0.0, 0.2, t));
    c = mix(c, c2, smoothstep(0.2, 0.45, t));
    c = mix(c, c3, smoothstep(0.45, 0.75, t));
    return mix(c, c4, smoothstep(0.75, 1.05, t));
  }

  void main() {
    // Draw only the faces on the camera's side of the cylinder: the near ones from outside, the far ones from inside.
    if (gl_FrontFacing == (uInside > 0.5)) discard;

    vec3 ro = uCam;
    vec3 rd = normalize(vPos - ro);

    // Where the ray crosses the cylinder that holds the flame.
    float z0 = uZStart;
    float z1 = uLen * 1.04;
    float rb = uR0 * uExpand * 2.7;
    float a = dot(rd.xy, rd.xy);
    float b = dot(ro.xy, rd.xy);
    float c = dot(ro.xy, ro.xy) - rb * rb;
    float tA = 0.0;
    float tB = 1.0e9;
    if (a > 1.0e-8) {
      float disc = b * b - a * c;
      if (disc < 0.0) discard;
      float sq = sqrt(disc);
      tA = (-b - sq) / a;
      tB = (-b + sq) / a;
    } else if (c > 0.0) {
      discard;
    }
    if (abs(rd.z) > 1.0e-6) {
      float t0 = (z0 - ro.z) / rd.z;
      float t1 = (z1 - ro.z) / rd.z;
      tA = max(tA, min(t0, t1));
      tB = min(tB, max(t0, t1));
    } else if (ro.z < z0 || ro.z > z1) {
      discard;
    }
    tA = max(tA, 0.0);
    if (tB <= tA) discard;

    float dt = (tB - tA) / float(STEPS);
    // A different start offset for each pixel hides the steps as fine grain rather than bands.
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float t = tA + dt * jitter;

    vec3 col = vec3(0.0);
    float trans = 1.0;
    for (int i = 0; i < STEPS; i++) {
      vec3 p = ro + rd * t;
      t += dt;
      float s = p.z;
      float sPos = max(s, 0.0);
      float rho = length(p.xy);
      float rEnv = envelope(sPos);
      if (s >= uLen || rho > rEnv * 2.4) continue;

      float sn = clamp(s / uLen, 0.0, 1.0);
      // Churning: noise carried aft with the gas. The further aft, the stronger it gets (the flame mixes with the air).
      vec3 q = vec3(p.xy * (1.7 / uR0), s * (0.62 / uR0) - uTime * 3.4) + vec3(uSeed, 0.0);
      float n = fbm(q);
      float turb = n - 0.44;
      float grow = smoothstep(0.02, 0.65, sn);

      // A faint glow round the flame: it adds warm light to the air near it but does not block the view behind.
      float haloAmt = exp(-pow(rho / (rEnv * 1.55), 2.0)) * smoothstep(-0.30, 0.10, s) * (1.0 - smoothstep(0.40, 1.0, sn));
      col += trans * vec3(1.0, 0.30, 0.05) * (haloAmt * uHalo * dt);

      float x = rho / (rEnv * (1.0 + 1.6 * turb * (0.20 + grow)));
      float radial = pow(clamp(1.0 - smoothstep(0.08, 1.0, x), 0.0, 1.0), 1.5);
      float inPipe = smoothstep(-0.30, 0.10, s);
      float tail = 1.0 - smoothstep(0.55, 1.0, sn);
      float dens = radial * inPipe * tail * (0.80 + 0.8 * turb * (0.5 + grow));

      // How hot: hottest in the middle near the nozzle, cooler toward the edge and the tail.
      float core = pow(clamp(1.0 - x, 0.0, 1.0), 1.25);
      float temp = 0.88 * core * (1.0 - 0.78 * sn);

      // Shock diamonds: along the axis, cell after cell, a rhombus that is widest in the middle of the cell and pinched to a point
      // where one cell meets the next. Brighter on its front (upstream) side. Fainter and a little wobbly further aft.
      float sc = s / uCell + 0.05 * sin(uTime * 9.0 + uSeed.x * 5.0) + 0.03 * sin(uTime * 23.0 + uSeed.y * 3.0);
      float ph = fract(sc);
      float rh = 1.0 - abs(2.0 * ph - 1.0);
      float coreR = 0.46 * rEnv;
      float dia = 1.0 - smoothstep(0.78, 1.0, rho / max(coreR * rh, 1.0e-3));
      float lead = mix(1.5, 0.45, ph);
      float amp = exp(-s / (0.40 * uLen)) * smoothstep(0.05, 0.35, s) * uDiamond;
      float D = dia * lead * amp * (0.85 + 0.3 * n);
      temp += 0.60 * D;
      dens *= 1.0 + 0.6 * D;

      if (dens <= 0.001) continue;

      vec3 em = flameColour(clamp(temp * uHeat, 0.0, 1.2)) + D * vec3(0.22, 0.38, 0.70);
      float sigma = uKappa * dens;
      float absorb = 1.0 - exp(-sigma * dt);
      col += trans * absorb * em * uBright;
      trans *= 1.0 - absorb;
      if (trans < 0.02) break;
    }

    float alpha = 1.0 - trans;
    if (alpha < 0.003) discard;
    gl_FragColor = vec4(col, alpha);
    // These colours are written as display values. Drawn into the linear high-range image they are converted first, so the final encode gives the same colour back.
    gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
    // The hottest parts are brighter than the screen's white (when the high-range image is in use), which is what makes them glow.
    gl_FragColor.rgb *= mix(1.0, 1.0 + (uHdrGain - 1.0) * 0.28, smoothstep(0.6, 1.0, max(col.r, max(col.g, col.b)) / max(alpha, 0.05)));
    gl_FragColor = linearToOutputTexel(gl_FragColor);
  }`;

export class ReheatPlume {
  readonly group = new Group();
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  private readonly radiusM: number;
  private readonly inverse = new Matrix4();
  private readonly camLocal = new Vector3();
  private expand = 1;
  private length = 0;
  /** The drawn cylinder's own size (it is the largest the flame can be; the shader trims it to the flame of the moment). */
  private readonly cylinderZEnd: number;
  private readonly cylinderRadius: number;

  /**
   * `exitM`: the middle of the nozzle exit in model axes (x right, y up, -z forward). `radiusM`: the nozzle exit radius.
   * `seed`: any number that differs between engines, so the two flames do not flicker in step.
   */
  constructor(exitM: Vector3, radiusM: number, seed: number) {
    this.radiusM = radiusM;
    const zEnd = PLUME_LENGTH_FULL_M * Math.pow(MAX_EXPAND, 1.8) * 1.05;
    const rb = radiusM * MAX_EXPAND * 2.7;
    this.cylinderZEnd = zEnd;
    this.cylinderRadius = rb;
    const geometry = new CylinderGeometry(rb, rb, zEnd + PIPE_DEPTH_M, 24, 1, false).rotateX(Math.PI / 2).translate(0, 0, (zEnd - PIPE_DEPTH_M) / 2);
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: DoubleSide,
      fog: false,
      // The shader returns light already multiplied by how much it blocks, so the sum is: new light + what was behind, reduced by the blocking.
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: OneFactor,
      blendDstAlpha: OneMinusSrcAlphaFactor,
      uniforms: {
        uTime: { value: 0 },
        uLen: { value: 1 },
        uCell: { value: radiusM * 2 * SHOCK_CELL_DIAMETERS },
        uR0: { value: radiusM },
        uExpand: { value: 1 },
        uHeat: { value: 1 },
        uDiamond: { value: 1 },
        uBright: { value: 1.0 },
        uHdrGain: HDR_GAIN,
        uKappa: { value: 0.85 },
        uHalo: { value: 0.12 },
        uSeed: { value: new Vector2(seed * 7.31, seed * 3.17) },
        uCam: { value: this.camLocal },
        uInside: { value: 0 },
        uZStart: { value: -PIPE_DEPTH_M },
      },
    });
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.renderOrder = 12;
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      this.inverse.copy(this.group.matrixWorld).invert();
      this.camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.inverse);
      // Inside the drawn cylinder (not just the flame in it): its near faces are then behind the camera, so draw its far faces instead.
      const inside = this.camLocal.z > -PIPE_DEPTH_M && this.camLocal.z < this.cylinderZEnd && Math.hypot(this.camLocal.x, this.camLocal.y) < this.cylinderRadius;
      this.material.uniforms.uInside!.value = inside ? 1 : 0;
    };
    this.group.add(this.mesh);
    this.group.position.copy(exitM);
    this.group.visible = false;
  }

  /** The strongest light the flame gives off, in the plume's units; the airframe light follows it. */
  get glow(): number {
    return this.group.visible ? Math.min(this.length / PLUME_LENGTH_FULL_M, 1.6) : 0;
  }

  /**
   * `reheat`: the engine's reheat level 0..1. `delta`: static pressure ratio p/p0 at the aircraft (1 at sea level).
   * `timeS`: any steadily increasing clock in seconds (the flicker and the churning follow it).
   */
  update(reheat: number, delta: number, timeS: number): void {
    const lit = reheat > 0.02;
    this.group.visible = lit;
    if (!lit) {
      this.length = 0;
      return;
    }
    this.expand = plumeExpansion(delta);
    // Burning in a jet pipe is never steady: the length and brightness wander a little, quickest when the reheat is hardly lit.
    const seedPhase = this.material.uniforms.uSeed!.value.x;
    const flicker = 1 + 0.035 * Math.sin(timeS * 31 + seedPhase) + 0.025 * Math.sin(timeS * 53 + seedPhase * 2.3) + 0.02 * Math.sin(timeS * 11.3 + seedPhase * 0.7);
    this.length = plumeLengthM(reheat, this.expand) * flicker;
    const u = this.material.uniforms;
    u.uTime!.value = timeS;
    u.uLen!.value = this.length;
    u.uCell!.value = this.radiusM * 2 * SHOCK_CELL_DIAMETERS * Math.pow(this.expand, 1.5) * (0.85 + 0.15 * reheat);
    u.uExpand!.value = this.expand;
    u.uHeat!.value = 0.62 + 0.38 * reheat;
    // A flame that has only just lit shows few, weak diamonds; they sharpen as the reheat comes up.
    u.uDiamond!.value = Math.min(Math.max((reheat - 0.12) / 0.6, 0), 1);
    u.uBright!.value = 0.90 + 0.30 * reheat;
    u.uHalo!.value = 0.012 + 0.03 * reheat;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

