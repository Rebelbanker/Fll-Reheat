import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, DynamicDrawUsage, Group, Mesh, Points, Quaternion, ShaderMaterial, Vector3, type Scene,
} from 'three';
import { atmosphere, type AircraftSpec, type GearSpec, type SimState } from '../sim';
import { N_IDLE } from '../sim/engine';
import { SEA_LEVEL_LIMIT_M, condensationCone, contrailLifetimeS, contrailStrength, heatShimmerStrength, seaSpray, tyreSmokeAmount, tyreSmokeSeconds, vortexStrength } from '../sim/airEffects';
import { SKY_LIGHT } from './sky';

// The air made visible: the white line behind a jet high up, the vapour from the wingtips in a hard turn, the cloud round the tail at the speed
// of sound, and the smoke of the tyres at touchdown. `sim/airEffects.ts` decides how much of each (0..1) from the flight conditions; this file
// draws it. The lines are one set of soft round puffs dropped along the path of a point on the aircraft (the nozzle, the wingtip, the tyre), each
// growing and fading as it ages; the cone is a thin see-through shell round the rear fuselage.

const POOL = 9000;

const TRAIL_VERT = /* glsl */ `
uniform float now;
uniform float pxScale;
attribute float birth;
attribute float life;
attribute float size0;
attribute float size1;
attribute float strength;
attribute float tone;
varying float vAlpha;
varying float vTone;
void main() {
  float age = now - birth;
  float k = clamp(age / life, 0.0, 1.0);
  float alive = (age < 0.0 || age > life) ? 0.0 : 1.0;
  // Quick to appear, a long slow fade; the puff spreads fast at first (the plume mixing with the air) and then slowly.
  vAlpha = alive * strength * smoothstep(0.0, 0.04, k) * pow(1.0 - k, 1.35);
  vTone = tone;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = mix(size0, size1, sqrt(k));
  float px = size * pxScale / max(-mv.z, 1.0);
  // A puff smaller than two pixels would flicker as it moves: draw it two pixels wide and dim it by the area it lost.
  vAlpha *= clamp(px * 0.5, 0.0, 1.0);
  gl_PointSize = clamp(px, 2.0, 420.0);
}`;

const TRAIL_FRAG = /* glsl */ `
uniform vec3 uLight;
varying float vAlpha;
varying float vTone;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = dot(c, c) * 4.0;
  if (d > 1.0 || vAlpha <= 0.002) discard;
  float a = vAlpha * exp(-d * 2.4) * (1.0 - d);
  vec3 col = mix(vec3(0.95, 0.97, 1.0), vec3(0.6, 0.59, 0.57), vTone) * uLight;
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}`;

// The wingtip vapour is one continuous ribbon along the wingtip's path (not separate puffs, which read as a string of beads): a thin bright core with a
// soft sheath round it that widens and fades as it ages. The strip is turned to face the camera in the shader.
const VORTEX_VERT = /* glsl */ `
uniform float now;
uniform float uLife;
uniform float uWidth0;
uniform float uWidth1;
uniform float pxScale;
attribute vec3 tangent;
attribute float aSide;
attribute float birth;
attribute float strength;
attribute float along;
varying float vAcross;
varying float vAlpha;
varying float vAlong;
varying float vAge;
void main() {
  float age = now - birth;
  float k = clamp(age / uLife, 0.0, 1.0);
  vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
  vec3 toCam = cameraPosition - wp;
  vec3 side = cross(tangent, toCam);
  float sl = length(side);
  side = sl > 1e-5 ? side / sl : vec3(0.0, 1.0, 0.0);
  float w = mix(uWidth0, uWidth1, sqrt(k));
  // Never narrower than about two pixels on the screen (it would shimmer); dim it by what it lost.
  float dist = max(length(toCam), 1.0);
  float minW = 1.0 * dist / pxScale;
  float thin = clamp(w / minW, 0.0, 1.0);
  w = max(w, minW);
  vAlpha = (age < 0.0 || age > uLife) ? 0.0 : strength * smoothstep(0.0, 0.05, k) * pow(1.0 - k, 1.2) * mix(0.35, 1.0, thin);
  vAcross = aSide;
  vAlong = along;
  vAge = k;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp + side * aSide * w, 1.0);
}`;

const VORTEX_FRAG = /* glsl */ `
uniform vec3 uLight;
varying float vAcross;
varying float vAlpha;
varying float vAlong;
varying float vAge;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  if (vAlpha <= 0.002) discard;
  float x = vAcross;
  float core = exp(-x * x * 10.0);
  float sheath = (1.0 - x * x);
  sheath *= sheath;
  // Ropy, uneven thickness along the vapour, fixed to the vapour itself (not the screen), stretched out along it.
  float n = vnoise(vec2(vAlong * 0.55, x * 1.6 + vAge * 3.0)) * 0.6 + vnoise(vec2(vAlong * 1.7 + 9.0, x * 3.0)) * 0.4;
  float a = vAlpha * (0.6 * core + 0.4 * sheath * smoothstep(0.0, 0.5, vAge + 0.1)) * (0.55 + 0.9 * n);
  gl_FragColor = vec4(vec3(0.96, 0.98, 1.0) * uLight, clamp(a, 0.0, 1.0));
  #include <colorspace_fragment>
}`;

const CONE_VERT = /* glsl */ `
varying vec3 vNormalView;
varying vec3 vViewDir;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const CONE_FRAG = /* glsl */ `
uniform float uAmount;
uniform float uTime;
uniform vec3 uLight;
varying vec3 vNormalView;
varying vec3 vViewDir;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  // vUv.y runs from the front of the cone (0) to its rear (1), vUv.x round it.
  float rim = pow(1.0 - abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.1);
  float flow = vUv.y * 5.0 - uTime * 2.2;
  float n = vnoise(vec2(vUv.x * 18.0, flow)) * 0.6 + vnoise(vec2(vUv.x * 40.0 + 7.0, flow * 2.1)) * 0.4;
  float ends = smoothstep(0.0, 0.18, vUv.y) * (1.0 - smoothstep(0.82, 1.0, vUv.y));
  float a = uAmount * (0.3 + 0.8 * rim) * (0.5 + 0.8 * n) * ends;
  gl_FragColor = vec4(vec3(0.96, 0.98, 1.0) * uLight, clamp(a, 0.0, 0.85));
  #include <colorspace_fragment>
}`;

const RIBBON_MAX = 800;
/** Seconds the wingtip vapour lasts, and its half-width (metres) when new and when old. */
const VORTEX_LIFE_S = 3;
const VORTEX_W0 = 0.1;
const VORTEX_W1 = 1.5;

interface RibbonSample {
  x: number;
  y: number;
  z: number;
  birth: number;
  strength: number;
  along: number;
  /** The path was broken before this point (vapour stopped and started, or the aircraft jumped): no strip joins it to the one before. */
  brk: boolean;
}

/** One continuous strip of vapour along a path, rebuilt each frame from the points laid down so far. */
class Ribbon {
  readonly mesh: Mesh;
  private readonly samples: RibbonSample[] = [];
  private gap = true;
  private along = 0;
  private readonly pos = new Float32Array(RIBBON_MAX * 2 * 3);
  private readonly tan = new Float32Array(RIBBON_MAX * 2 * 3);
  private readonly side = new Float32Array(RIBBON_MAX * 2);
  private readonly birth = new Float32Array(RIBBON_MAX * 2);
  private readonly strength = new Float32Array(RIBBON_MAX * 2);
  private readonly alongA = new Float32Array(RIBBON_MAX * 2);
  private readonly index = new Uint16Array((RIBBON_MAX - 1) * 6);

  constructor(material: ShaderMaterial) {
    const g = new BufferGeometry();
    const dyn = (a: Float32Array, n: number) => new BufferAttribute(a, n).setUsage(DynamicDrawUsage);
    g.setAttribute('position', dyn(this.pos, 3));
    g.setAttribute('tangent', dyn(this.tan, 3));
    g.setAttribute('aSide', dyn(this.side, 1));
    g.setAttribute('birth', dyn(this.birth, 1));
    g.setAttribute('strength', dyn(this.strength, 1));
    g.setAttribute('along', dyn(this.alongA, 1));
    g.setIndex(new BufferAttribute(this.index, 1).setUsage(DynamicDrawUsage));
    g.setDrawRange(0, 0);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
  }

  /** Lay down the next point of the path. */
  add(p: Vector3, atClock: number, strength: number): void {
    const last = this.samples[this.samples.length - 1];
    let brk = this.gap || !last;
    if (last && !brk) {
      const d = Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z);
      if (d > 40 || atClock - last.birth > 0.5) brk = true;
      else this.along += d;
    }
    if (brk) this.along = 0;
    this.gap = false;
    this.samples.push({ x: p.x, y: p.y, z: p.z, birth: atClock, strength, along: this.along, brk });
    if (this.samples.length > RIBBON_MAX) this.samples.shift();
  }

  /** The vapour has stopped: the next point starts a new strip. */
  stop(): void {
    this.gap = true;
  }

  /** Drop what has faded and write the strip for the points that are left. */
  build(clock: number): void {
    const sm = this.samples;
    let cut = 0;
    while (cut < sm.length && clock - sm[cut]!.birth > VORTEX_LIFE_S) cut++;
    if (cut) sm.splice(0, cut);
    const n = sm.length;
    let tris = 0;
    for (let i = 0; i < n; i++) {
      const c = sm[i]!;
      // The direction of travel here (towards the next point, or from the previous one at the end).
      const a = sm[Math.min(i + 1, n - 1)]!;
      const b = sm[Math.max(i - 1, 0)]!;
      let tx = a.x - b.x;
      let ty = a.y - b.y;
      let tz = a.z - b.z;
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      for (let k = 0; k < 2; k++) {
        const v = i * 2 + k;
        this.pos[v * 3] = c.x; this.pos[v * 3 + 1] = c.y; this.pos[v * 3 + 2] = c.z;
        this.tan[v * 3] = tx; this.tan[v * 3 + 1] = ty; this.tan[v * 3 + 2] = tz;
        this.side[v] = k === 0 ? -1 : 1;
        this.birth[v] = c.birth;
        this.strength[v] = c.strength;
        this.alongA[v] = c.along;
      }
      if (i > 0 && !c.brk) {
        const v0 = (i - 1) * 2;
        const v1 = i * 2;
        this.index.set([v0, v0 + 1, v1, v0 + 1, v1 + 1, v1], tris * 3);
        tris += 2;
      }
    }
    const g = this.mesh.geometry;
    for (const name of ['position', 'tangent', 'aSide', 'birth', 'strength', 'along']) g.getAttribute(name).needsUpdate = true;
    g.index!.needsUpdate = true;
    g.setDrawRange(0, tris * 3);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** What the effects need to know each frame. */
export interface AirFrame {
  /** Seconds since the last frame (real time) and the time warp. */
  dt: number;
  warp: number;
  paused: boolean;
  /** The aircraft's model, already placed (its position and orientation are this frame's). */
  root: Group;
  state: SimState;
  /** Dampness of the air, 0..1 (see `humidityFromWeather`). */
  humidity: number;
  /** Rain on the ground, 0..1: wet runways make less tyre smoke. */
  wet: number;
  /** Pixels per metre at one metre's distance (the same number the other point effects use). */
  pxScale: number;
  /** The ground's height at a point (metres east, metres north), so the effects can tell open water (sea level) from land. Without it there is no sea spray. */
  groundAt?: (x: number, north: number) => number;
}

interface Emitter {
  /** In model axes (x right, y up, -z forward), metres from the centre of gravity. */
  model: Vector3;
  last: Vector3;
  have: boolean;
  /** Distance travelled since the last puff, metres. */
  carry: number;
}

const newEmitter = (model: Vector3): Emitter => ({ model, last: new Vector3(), have: false, carry: 0 });
/** A point given in body axes (forward, right, down) as a point in model axes. */
const bodyToModelPoint = (p: readonly [number, number, number]): Vector3 => new Vector3(p[1], -p[2], -p[0]);

export type AirEffectsLevel = 'off' | 'low' | 'full';

export class AirEffects {
  readonly group = new Group();
  private readonly points: Points;
  private readonly material: ShaderMaterial;
  private readonly pos = new Float32Array(POOL * 3);
  private readonly birth = new Float32Array(POOL);
  private readonly life = new Float32Array(POOL);
  private readonly size0 = new Float32Array(POOL);
  private readonly size1 = new Float32Array(POOL);
  private readonly strength = new Float32Array(POOL);
  private readonly tone = new Float32Array(POOL);
  private next = 0;
  private dirty = false;
  private clock = 0;

  private readonly exhausts: Emitter[];
  private readonly tips: Emitter[];
  /** Where spray rises: under the middle of the aircraft and under each side (these are only positions; `update` puts them on the water). */
  private readonly wakes: Emitter[] = [newEmitter(new Vector3(0, 0, 0)), newEmitter(new Vector3(-2.4, 0, 0.5)), newEmitter(new Vector3(2.4, 0, 0.5))];
  /** Under each exhaust, where the engine blast hits the water. */
  private readonly blasts: Emitter[];
  private readonly ribbons: Ribbon[] = [];
  private readonly ribbonMaterial: ShaderMaterial;
  private readonly wheels: Array<{ unit: string; spec: GearSpec; emitter: Emitter; wasContact: boolean; until: number; amount: number; total: number }>;
  private readonly cone: Mesh | null;
  private readonly coneMaterial: ShaderMaterial | null;
  private coneAmount = 0;
  private readonly light = new Color(1, 1, 1);
  private readonly tmpA = new Vector3();
  private readonly tmpB = new Vector3();
  private readonly tmpC = new Vector3();
  private seed = 12345;
  /** A cheap repeatable random number 0..1 for the spray's scatter (the puffs need to look ragged, not like a rod). */
  private rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }
  /** How much of each effect is showing now (0..1), for tools and the tests. */
  readonly shown = { contrail: 0, vortex: 0, cone: 0, tyre: 0, spray: 0 };
  /** For the check tools only: conditions to use in place of the flight's own (a hard turn, Mach 1, a touchdown, a pass low over the sea) so each effect can be looked at on its own. */
  debug: Partial<{ nz: number; mach: number; humidity: number; tempK: number; contact: boolean; groundSpeed: number; seaHeightM: number }> | null = null;

  constructor(spec: AircraftSpec, readonly level: AirEffectsLevel) {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('birth', new BufferAttribute(this.birth, 1));
    g.setAttribute('life', new BufferAttribute(this.life, 1));
    g.setAttribute('size0', new BufferAttribute(this.size0, 1));
    g.setAttribute('size1', new BufferAttribute(this.size1, 1));
    g.setAttribute('strength', new BufferAttribute(this.strength, 1));
    g.setAttribute('tone', new BufferAttribute(this.tone, 1));
    this.birth.fill(-1e9);
    this.life.fill(1);
    this.material = new ShaderMaterial({
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      depthWrite: false,
      uniforms: { now: { value: 0 }, pxScale: { value: 600 }, uLight: { value: this.light } },
    });
    this.points = new Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 14;
    this.group.add(this.points);

    this.ribbonMaterial = new ShaderMaterial({
      vertexShader: VORTEX_VERT,
      fragmentShader: VORTEX_FRAG,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { now: { value: 0 }, pxScale: { value: 600 }, uLife: { value: VORTEX_LIFE_S }, uWidth0: { value: VORTEX_W0 }, uWidth1: { value: VORTEX_W1 }, uLight: { value: this.light } },
    });

    const v = spec.visual;
    this.exhausts = (v?.exhaustM ?? []).map((p) => newEmitter(bodyToModelPoint(p)));
    this.tips = (v?.wingtipM ?? []).map((p) => newEmitter(bodyToModelPoint(p)));
    this.blasts = (v?.exhaustM ?? []).map((p) => newEmitter(bodyToModelPoint(p)));
    for (let i = 0; i < this.tips.length; i++) {
      const r = new Ribbon(this.ribbonMaterial);
      this.ribbons.push(r);
      this.group.add(r.mesh);
    }
    this.wheels = spec.gear.units
      .filter((u) => u.kind === 'wheel')
      .map((u) => ({ unit: u.name, spec: u, emitter: newEmitter(new Vector3()), wasContact: false, until: -1, amount: 0, total: 1 }));

    this.cone = null;
    this.coneMaterial = null;
    if (level === 'full' && v?.vaporConeM) {
      const c = v.vaporConeM;
      const from = bodyToModelPoint(c.fromM);
      const to = bodyToModelPoint(c.toM);
      const axis = new Vector3().subVectors(to, from);
      const len = axis.length();
      const geo = new CylinderGeometry(c.radiusToM, c.radiusFromM, len, 32, 10, true);
      this.coneMaterial = new ShaderMaterial({
        vertexShader: CONE_VERT,
        fragmentShader: CONE_FRAG,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { uAmount: { value: 0 }, uTime: { value: 0 }, uLight: { value: this.light } },
      });
      // CylinderGeometry has its axis along +Y with the "top" (radiusTop) at +Y and uv.y = 1 at the top; turn +Y to point from the front end to the rear end.
      // (uv.y then runs the wrong way for the shader, from rear 0 to front 1, so the shader's front/rear fades are simply mirrored: both ends fade.)
      this.cone = new Mesh(geo, this.coneMaterial);
      this.cone.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()));
      this.cone.position.copy(from).add(to).multiplyScalar(0.5);
      this.cone.renderOrder = 15;
      this.cone.visible = false;
      this.cone.frustumCulled = false;
    }
  }

  /** Hang the cone on the aircraft model and the puffs in the scene. Call once. */
  attach(root: Group, scene: Scene): void {
    scene.add(this.group);
    if (this.cone) root.add(this.cone);
  }

  private spawn(p: Vector3, atClock: number, life: number, size0: number, size1: number, strength: number, tone: number): void {
    const i = this.next;
    this.next = (this.next + 1) % POOL;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.birth[i] = atClock;
    this.life[i] = life;
    this.size0[i] = size0;
    this.size1[i] = size1;
    this.strength[i] = strength;
    this.tone[i] = tone;
    this.dirty = true;
  }

  /** Drop puffs every `spacing` metres along the path of an emitter since last frame. `make` gives the puff for a fraction of the way along it. */
  private trail(e: Emitter, world: Vector3, spacing: number, dt: number, active: boolean, make: (p: Vector3, atClock: number) => void): void {
    if (!e.have || e.last.distanceToSquared(world) > 1500 * 1500) {
      e.last.copy(world);
      e.have = true;
      e.carry = 0;
      return;
    }
    const dist = e.last.distanceTo(world);
    if (active && dist > 1e-4) {
      e.carry += dist;
      let n = 0;
      while (e.carry >= spacing && n < 60) {
        e.carry -= spacing;
        n++;
        const t = 1 - e.carry / dist;
        this.tmpB.lerpVectors(e.last, world, Math.min(Math.max(t, 0), 1));
        make(this.tmpB, this.clock - (1 - t) * dt);
      }
      if (n >= 60) e.carry = 0;
    } else if (!active) {
      e.carry = 0;
    }
    e.last.copy(world);
  }

  update(f: AirFrame): void {
    const dt = Math.min(Math.max(f.dt, 0), 0.1) * f.warp;
    const step = f.paused ? 0 : dt;
    this.clock += step;
    const s = f.state;
    const alt = s.data.altitudeMsl;
    const dbg = this.debug ?? {};
    const tempK = dbg.tempK ?? atmosphere(alt).temperature;
    const nz = dbg.nz ?? s.data.nz;
    const mach = dbg.mach ?? s.data.mach;
    const groundSpeed = dbg.groundSpeed ?? s.data.groundSpeed;
    f.root.updateMatrixWorld(true);
    const day = SKY_LIGHT.day;
    this.light.setRGB(1, 1, 1).lerp(WARM_LIGHT, SKY_LIGHT.warmth * 0.8).multiplyScalar(0.06 + 0.94 * day);
    this.material.uniforms.now!.value = this.clock;
    this.material.uniforms.pxScale!.value = f.pxScale;
    this.ribbonMaterial.uniforms.now!.value = this.clock;
    this.ribbonMaterial.uniforms.pxScale!.value = f.pxScale;

    if (this.level !== 'off') {
      // The trail behind each engine.
      const humid = dbg.humidity ?? f.humidity;
      let contrailMax = 0;
      this.exhausts.forEach((em, i) => {
        const eng = s.engines[i];
        const thrust = eng ? Math.min(Math.max((eng.n - N_IDLE) / (1 - N_IDLE), 0), 1) : 0;
        const str = eng ? contrailStrength(tempK, thrust, humid, eng.reheat) : 0;
        contrailMax = Math.max(contrailMax, str);
        this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
        const life = contrailLifetimeS(humid);
        this.trail(em, this.tmpA, 7, step, step > 0 && str > 0.02, (p, at) => this.spawn(p, at, life, 2.0, 30 + 30 * humid, 0.55 * str, 0));
      });
      this.shown.contrail = contrailMax;

      // Vapour off the wingtips in a hard turn.
      const vs = vortexStrength(nz, alt, humid);
      this.shown.vortex = vs;
      this.tips.forEach((em, i) => {
        const rib = this.ribbons[i]!;
        this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
        if (vs <= 0.03) rib.stop();
        this.trail(em, this.tmpA, 1.2, step, step > 0 && vs > 0.03, (p, at) => rib.add(p, at, 0.6 * vs));
        rib.build(this.clock);
      });

      // Tyre smoke: a burst as each wheel first touches (more for a fast, hard touchdown), laid along the runway as the aircraft rolls on.
      let tyre = 0;
      for (const w of this.wheels) {
        const gu = s.gear.find((x) => x.name === w.unit);
        const contact = dbg.contact ?? !!gu?.contact;
        if (contact && !w.wasContact) {
          const amount = tyreSmokeAmount(groundSpeed, gu?.touchdownSink ?? 1, f.wet);
          if (amount > 0.05) {
            w.amount = amount;
            w.total = tyreSmokeSeconds(groundSpeed);
            w.until = this.clock + w.total;
          }
        }
        w.wasContact = contact;
        const active = contact && this.clock < w.until;
        const left = active ? (w.until - this.clock) / w.total : 0;
        tyre = Math.max(tyre, active ? w.amount * left : 0);
        const comp = gu?.compression ?? 0;
        const a = w.spec.attachM;
        w.emitter.model.set(a[1], -(a[2] + w.spec.freeLengthM - comp), -a[0]);
        this.tmpA.copy(w.emitter.model).applyMatrix4(f.root.matrixWorld);
        this.trail(w.emitter, this.tmpA, 1.3, step, step > 0 && active, (p, at) => this.spawn(p, at, 3.4, 0.6, 5.5, 0.85 * w.amount * Math.max(left, 0.25), 1));
      }
      this.shown.tyre = tyre;

      // Spray: low over the sea the engines blast the water and the wake throws up a line of mist behind. Puffs are dropped along the track of the
      // belly (and under each exhaust) on the water below, a low one and a higher one each time so the spray stands off the surface.
      let spray = 0;
      const over = dbg.seaHeightM;
      const rootPos = f.root.position;
      const seaOk = over !== undefined || (f.groundAt ? f.groundAt(rootPos.x, -rootPos.z) <= SEA_LEVEL_LIMIT_M : false);
      if (seaOk) {
        const h = over ?? alt;
        const surfaceY = rootPos.y - h; // the water's height in the scene (the sea is at 0; a debug height puts it under the aircraft)
        let thrust = 0;
        for (const e of s.engines) thrust = Math.max(thrust, Math.min(Math.max((e.n - N_IDLE) / (1 - N_IDLE), 0), 1));
        spray = seaSpray(h, groundSpeed, thrust);
        const make = (em: Emitter, spacing: number, k: number, size1: number, tone: number) => {
          this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
          this.tmpA.y = surfaceY + 0.4;
          this.trail(em, this.tmpA, spacing, step, step > 0 && spray > 0.03, (p, at) => {
            // Scattered sideways and in height, with sizes and lifetimes that differ, so the plume is ragged and fans out.
            const a = 0.6 + 0.8 * this.rand();
            this.tmpC.set(p.x + (this.rand() - 0.5) * 3.2 * k, p.y + 0.3 * this.rand(), p.z + (this.rand() - 0.5) * 3.2 * k);
            this.spawn(this.tmpC, at, 3.4 + 2.2 * this.rand(), 2.0 * k * a, size1 * k * a, 0.4 * spray, tone);
            this.tmpC.set(p.x + (this.rand() - 0.5) * 2.4 * k, p.y + (1.6 + 2.6 * this.rand()) * k, p.z + (this.rand() - 0.5) * 2.4 * k);
            this.spawn(this.tmpC, at, 2.4 + 1.8 * this.rand(), 2.2 * k * a, size1 * 0.75 * k * a, 0.3 * spray, tone);
          });
        };
        this.wakes.forEach((em, i) => make(em, 7, i === 0 ? 1 : 0.8, 16, 0));
        this.blasts.forEach((em) => {
          // The engine blast is the harder jet of spray: a narrower, denser line straight back from each exhaust.
          this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
          this.tmpA.y = surfaceY + 0.3;
          this.trail(em, this.tmpA, 5, step, step > 0 && spray > 0.05, (p, at) => {
            const a = 0.7 + 0.6 * this.rand();
            this.tmpC.set(p.x + (this.rand() - 0.5) * 1.6, p.y + this.rand() * 1.2, p.z + (this.rand() - 0.5) * 1.6);
            this.spawn(this.tmpC, at, 2.8 + 1.6 * this.rand(), 1.6 * a, 10 * a, 0.45 * spray * (0.4 + 0.6 * thrust), 0);
          });
        });
      } else {
        for (const em of [...this.wakes, ...this.blasts]) em.have = false;
      }
      this.shown.spray = spray;
    }

    // The cone at the speed of sound.
    if (this.cone && this.coneMaterial) {
      const target = condensationCone(mach, alt, dbg.humidity ?? f.humidity);
      this.coneAmount += (target - this.coneAmount) * Math.min(1, Math.max(f.dt, 0) * 4);
      this.shown.cone = this.coneAmount;
      this.cone.visible = this.coneAmount > 0.01;
      this.coneMaterial.uniforms.uAmount!.value = this.coneAmount;
      this.coneMaterial.uniforms.uTime!.value = this.clock;
    }

    if (this.dirty) {
      const g = this.points.geometry;
      for (const n of ['position', 'birth', 'life', 'size0', 'size1', 'strength', 'tone']) g.getAttribute(n).needsUpdate = true;
      this.dirty = false;
    }
  }

  /** Where the hot gas leaves each engine, world axes, with how much it shimmers (for the heat haze pass). Needs `update` to have run this frame. */
  shimmerSources(root: Group, s: SimState, out: Array<{ pos: Vector3; dir: Vector3; strength: number }>): number {
    let n = 0;
    root.updateMatrixWorld(true);
    this.exhausts.forEach((em, i) => {
      const eng = s.engines[i];
      if (!eng || n >= out.length) return;
      const thrust = Math.min(Math.max((eng.n - N_IDLE) / (1 - N_IDLE), 0), 1);
      const o = out[n]!;
      o.strength = heatShimmerStrength(thrust, eng.reheat, s.data.mach);
      o.pos.copy(em.model).applyMatrix4(root.matrixWorld);
      // The gas goes straight back: +Z in model axes (the model faces -Z).
      o.dir.set(0, 0, 1).transformDirection(root.matrixWorld);
      n++;
    });
    return n;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.material.dispose();
    for (const r of this.ribbons) r.dispose();
    this.ribbonMaterial.dispose();
    this.cone?.geometry.dispose();
    this.coneMaterial?.dispose();
  }
}

const WARM_LIGHT = new Color(1.0, 0.72, 0.5);
