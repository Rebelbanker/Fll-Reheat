import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, DynamicDrawUsage, Group, InstancedBufferAttribute, Mesh,
  Quaternion, Sprite, Vector3, type Scene,
} from 'three';
import { NodeMaterial, PointsNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cross, Discard, dot, exp, float, Fn,
  instancedBufferAttribute, length, max, mix, modelWorldMatrix, normalView, normalize, positionLocal, positionView, pow, select, smoothstep,
  sqrt, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { type AircraftSpec, type GearSpec, type SimState } from '../sim';
import { N_IDLE } from '../sim/engine';
import { SEA_LEVEL_LIMIT_M, condensationCone, heatShimmerStrength, seaSpray, tyreSmokeAmount, tyreSmokeSeconds, vortexStrength } from '../sim/airEffects';
import { SKY_LIGHT } from './sky';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

const POOL = 9000;
const RIBBON_MAX = 800;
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
  brk: boolean;
}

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

  constructor(material: NodeMaterial) {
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

  stop(): void {
    this.gap = true;
  }

  build(clock: number): void {
    const sm = this.samples;
    let cut = 0;
    while (cut < sm.length && clock - sm[cut]!.birth > VORTEX_LIFE_S) cut++;
    if (cut) sm.splice(0, cut);
    const n = sm.length;
    let tris = 0;
    for (let i = 0; i < n; i++) {
      const c = sm[i]!;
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

export interface AirFrame {
  dt: number;
  warp: number;
  paused: boolean;
  root: Group;
  state: SimState;
  humidity: number;
  wet: number;
  pxScale: number;
  groundAt?: (x: number, north: number) => number;
}

interface Emitter {
  model: Vector3;
  last: Vector3;
  have: boolean;
  carry: number;
}

const newEmitter = (model: Vector3): Emitter => ({ model, last: new Vector3(), have: false, carry: 0 });
const bodyToModelPoint = (p: readonly [number, number, number]): Vector3 => new Vector3(p[1], -p[2], -p[0]);

export type AirEffectsLevel = 'off' | 'low' | 'full';

export class AirEffects {
  readonly group = new Group();
  private readonly points: Sprite;
  private readonly material: PointsNodeMaterial;
  private readonly pos = new Float32Array(POOL * 3);
  private readonly birth = new Float32Array(POOL);
  private readonly life = new Float32Array(POOL);
  private readonly size0 = new Float32Array(POOL);
  private readonly size1 = new Float32Array(POOL);
  private readonly strength = new Float32Array(POOL);
  private readonly tone = new Float32Array(POOL);
  private readonly posAttr: InstancedBufferAttribute;
  private readonly birthAttr: InstancedBufferAttribute;
  private readonly lifeAttr: InstancedBufferAttribute;
  private readonly size0Attr: InstancedBufferAttribute;
  private readonly size1Attr: InstancedBufferAttribute;
  private readonly strengthAttr: InstancedBufferAttribute;
  private readonly toneAttr: InstancedBufferAttribute;
  private next = 0;
  private dirty = false;
  private clock = 0;

  private readonly exhausts: Emitter[];
  private readonly tips: Emitter[];
  private readonly wakes: Emitter[] = [newEmitter(new Vector3(0, 0, 0)), newEmitter(new Vector3(-2.4, 0, 0.5)), newEmitter(new Vector3(2.4, 0, 0.5))];
  private readonly blasts: Emitter[];
  private readonly ribbons: Ribbon[] = [];
  private readonly ribbonMaterial: NodeMaterial;
  private readonly wheels: Array<{ unit: string; spec: GearSpec; emitter: Emitter; wasContact: boolean; until: number; amount: number; total: number }>;
  private readonly cone: Mesh | null;
  private readonly coneMaterial: NodeMaterial | null;
  private coneAmount = 0;
  private readonly light = new Color(1, 1, 1);
  private readonly uNow = uniform(0);
  private readonly uPxScale = uniform(600);
  private readonly uLight = uniform(this.light);
  private readonly uConeAmount = uniform(0);
  private readonly uConeTime = uniform(0);
  private readonly tmpA = new Vector3();
  private readonly tmpB = new Vector3();
  private readonly tmpC = new Vector3();
  private seed = 12345;
  private rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }
  readonly shown = { vortex: 0, cone: 0, tyre: 0, spray: 0 };
  debug: Partial<{ nz: number; mach: number; humidity: number; contact: boolean; groundSpeed: number; seaHeightM: number }> | null = null;

  constructor(spec: AircraftSpec, readonly level: AirEffectsLevel) {
    this.birth.fill(-1e9);
    this.life.fill(1);
    this.posAttr = new InstancedBufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage);
    this.birthAttr = new InstancedBufferAttribute(this.birth, 1).setUsage(DynamicDrawUsage);
    this.lifeAttr = new InstancedBufferAttribute(this.life, 1).setUsage(DynamicDrawUsage);
    this.size0Attr = new InstancedBufferAttribute(this.size0, 1).setUsage(DynamicDrawUsage);
    this.size1Attr = new InstancedBufferAttribute(this.size1, 1).setUsage(DynamicDrawUsage);
    this.strengthAttr = new InstancedBufferAttribute(this.strength, 1).setUsage(DynamicDrawUsage);
    this.toneAttr = new InstancedBufferAttribute(this.tone, 1).setUsage(DynamicDrawUsage);

    const aPos = vec3(instancedBufferAttribute(this.posAttr));
    const aBirth = float(instancedBufferAttribute(this.birthAttr));
    const aLife = float(instancedBufferAttribute(this.lifeAttr));
    const aSize0 = float(instancedBufferAttribute(this.size0Attr));
    const aSize1 = float(instancedBufferAttribute(this.size1Attr));
    const aStrength = float(instancedBufferAttribute(this.strengthAttr));
    const aTone = float(instancedBufferAttribute(this.toneAttr));

    this.material = new PointsNodeMaterial({
      sizeAttenuation: false,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.material.positionNode = aPos;
    this.material.sizeNode = Fn(() => {
      const age = this.uNow.sub(aBirth);
      const k = clamp(age.div(aLife), 0.0, 1.0);
      const alive = age.greaterThanEqual(0.0).and(age.lessThanEqual(aLife));
      const mv = cameraViewMatrix.mul(vec4(aPos, 1.0));
      const size = mix(aSize0, aSize1, sqrt(k));
      const px = clamp(size.mul(this.uPxScale).div(max(mv.z.negate(), 1.0)), 2.0, 420.0);
      return vec2(select(alive, px, float(0.0)));
    })();
    this.material.fragmentNode = Fn(() => {
      const age = this.uNow.sub(aBirth);
      const k = clamp(age.div(aLife), 0.0, 1.0);
      const alive = age.greaterThanEqual(0.0).and(age.lessThanEqual(aLife));
      const mv = cameraViewMatrix.mul(vec4(aPos, 1.0));
      const size = mix(aSize0, aSize1, sqrt(k));
      const px = size.mul(this.uPxScale).div(max(mv.z.negate(), 1.0));
      const baseAlpha = select(alive, aStrength.mul(smoothstep(0.0, 0.04, k)).mul(pow(float(1.0).sub(k), 1.35)).mul(clamp(px.mul(0.5), 0.0, 1.0)), float(0.0));
      const c = uv().sub(0.5);
      const d = dot(c, c).mul(4.0);
      Discard(d.greaterThan(1.0).or(baseAlpha.lessThanEqual(0.002)));
      const a = baseAlpha.mul(exp(d.mul(-2.4))).mul(float(1.0).sub(d));
      const sunScatter = mix(vec3(0.84, 0.91, 1.0), atmoUniforms.sunTint, smoothstep(-0.3, 0.85, atmoUniforms.sunDir.y));
      const col = mix(vec3(0.95, 0.97, 1.0), vec3(0.6, 0.59, 0.57), aTone).mul(this.uLight).mul(sunScatter).mul(wxTslUniforms.grade);
      return vec4(col, a);
    })();

    this.points = new Sprite(this.material);
    this.points.count = POOL;
    this.points.frustumCulled = false;
    this.points.renderOrder = 14;
    this.group.add(this.points);

    const aTangent = attribute('tangent', 'vec3');
    const aSide = attribute('aSide', 'float');
    const aRibBirth = attribute('birth', 'float');
    const aRibStr = attribute('strength', 'float');
    const aAlong = attribute('along', 'float');

    const vAcross = varying(float(0), 'vVorAcross');
    const vRibAlpha = varying(float(0), 'vVorAlpha');
    const vAlong = varying(float(0), 'vVorAlong');
    const vRibAge = varying(float(0), 'vVorAge');
    const vVorToCam = varying(vec3(0), 'vVorToCam');

    this.ribbonMaterial = new NodeMaterial();
    this.ribbonMaterial.transparent = true;
    this.ribbonMaterial.depthWrite = false;
    this.ribbonMaterial.fog = false;
    this.ribbonMaterial.side = DoubleSide;
    this.ribbonMaterial.vertexNode = Fn(() => {
      const age = this.uNow.sub(aRibBirth);
      const k = clamp(age.div(VORTEX_LIFE_S), 0.0, 1.0);
      const wp = modelWorldMatrix.mul(vec4(positionLocal, 1.0)).xyz;
      const toCam = cameraPosition.sub(wp);
      const rawSide = cross(aTangent, toCam);
      const sl = length(rawSide);
      const side = select(sl.greaterThan(1e-5), rawSide.div(max(sl, 1e-5)), vec3(0.0, 1.0, 0.0));
      const w0 = mix(VORTEX_W0, VORTEX_W1, sqrt(k));
      const dist = max(length(toCam), 1.0);
      const minW = dist.div(this.uPxScale);
      const thin = clamp(w0.div(minW), 0.0, 1.0);
      const w = max(w0, minW);
      const alive = age.greaterThanEqual(0.0).and(age.lessThanEqual(VORTEX_LIFE_S));
      const alpha = select(
        alive,
        aRibStr.mul(smoothstep(0.0, 0.05, k)).mul(pow(float(1.0).sub(k), 1.2)).mul(mix(0.35, 1.0, thin)),
        float(0.0),
      );
      vRibAlpha.assign(alpha);
      vAcross.assign(aSide);
      vAlong.assign(aAlong);
      vRibAge.assign(k);
      const outW = wp.add(side.mul(aSide.mul(w)));
      vVorToCam.assign(cameraPosition.sub(outW));
      return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(outW, 1.0));
    })();
    this.ribbonMaterial.fragmentNode = Fn(() => {
      Discard(vRibAlpha.lessThanEqual(0.002));
      const x = vAcross;
      const core = exp(x.mul(x).mul(-10.0));
      const sheathRaw = float(1.0).sub(x.mul(x));
      const sheath = sheathRaw.mul(sheathRaw);
      const n = vnoise2Node(vec2(vAlong.mul(0.55), x.mul(1.6).add(vRibAge.mul(3.0)))).mul(0.6)
        .add(vnoise2Node(vec2(vAlong.mul(1.7).add(9.0), x.mul(3.0))).mul(0.4));
      const a = vRibAlpha.mul(core.mul(0.6).add(sheath.mul(0.4).mul(smoothstep(0.0, 0.5, vRibAge.add(0.1))))).mul(float(0.55).add(n.mul(0.9)));
      // Forward-scattering condensation illumination: glows bright amber/white toward sun, cool sky-blue in shadow
      const fwdCos = dot(normalize(vVorToCam).negate(), normalize(atmoUniforms.sunDir));
      const fwdScatter = pow(clamp(fwdCos.mul(0.5).add(0.5), 0.0, 1.0), 2.5);
      const vorCol = mix(wxTslUniforms.amb.mul(vec3(0.86, 0.92, 1.02)), atmoUniforms.sunTint.mul(1.12), fwdScatter).mul(this.uLight).mul(wxTslUniforms.grade);
      return vec4(vorCol, clamp(a, 0.0, 1.0));
    })();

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
      this.coneMaterial = new NodeMaterial();
      this.coneMaterial.transparent = true;
      this.coneMaterial.depthWrite = false;
      this.coneMaterial.fog = false;
      this.coneMaterial.side = DoubleSide;
      const vConeToCam = varying(vec3(0), 'vConeToCam');
      this.coneMaterial.vertexNode = Fn(() => {
        const cw = modelWorldMatrix.mul(vec4(positionLocal, 1.0)).xyz;
        vConeToCam.assign(cameraPosition.sub(cw));
        return cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(cw, 1.0));
      })();
      this.coneMaterial.fragmentNode = Fn(() => {
        const vUv = uv();
        const rim = pow(float(1.0).sub(abs(dot(normalView.normalize(), positionView.negate().normalize()))), 1.1);
        const flow = vUv.y.mul(5.0).sub(this.uConeTime.mul(2.2));
        const n = vnoise2Node(vec2(vUv.x.mul(18.0), flow)).mul(0.6)
          .add(vnoise2Node(vec2(vUv.x.mul(40.0).add(7.0), flow.mul(2.1))).mul(0.4));
        const ends = smoothstep(0.0, 0.18, vUv.y).mul(float(1.0).sub(smoothstep(0.82, 1.0, vUv.y)));
        const a = this.uConeAmount.mul(float(0.3).add(rim.mul(0.8))).mul(float(0.5).add(n.mul(0.8))).mul(ends);
        const coneCos = dot(normalize(vConeToCam).negate(), normalize(atmoUniforms.sunDir));
        const coneFwd = pow(clamp(coneCos.mul(0.5).add(0.5), 0.0, 1.0), 3.0);
        const coneCol = mix(wxTslUniforms.amb.mul(vec3(0.88, 0.94, 1.04)), atmoUniforms.sunTint.mul(1.18), coneFwd).mul(this.uLight).mul(wxTslUniforms.grade);
        return vec4(coneCol, clamp(a, 0.0, 0.85));
      })();
      this.cone = new Mesh(geo, this.coneMaterial);
      this.cone.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize()));
      this.cone.position.copy(from).add(to).multiplyScalar(0.5);
      this.cone.renderOrder = 15;
      this.cone.visible = false;
      this.cone.frustumCulled = false;
    }
  }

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
    const nz = dbg.nz ?? s.data.nz;
    const mach = dbg.mach ?? s.data.mach;
    const groundSpeed = dbg.groundSpeed ?? s.data.groundSpeed;
    f.root.updateMatrixWorld(true);
    const day = SKY_LIGHT.day;
    this.light.setRGB(1, 1, 1).lerp(WARM_LIGHT, SKY_LIGHT.warmth * 0.8).multiplyScalar(0.06 + 0.94 * day);
    this.uNow.value = this.clock;
    this.uPxScale.value = f.pxScale;

    if (this.level !== 'off') {
      const humid = dbg.humidity ?? f.humidity;
      const vs = vortexStrength(nz, alt, humid);
      this.shown.vortex = vs;
      this.tips.forEach((em, i) => {
        const rib = this.ribbons[i]!;
        this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
        if (vs <= 0.03) rib.stop();
        this.trail(em, this.tmpA, 1.2, step, step > 0 && vs > 0.03, (p, at) => rib.add(p, at, 0.6 * vs));
        rib.build(this.clock);
      });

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

      let spray = 0;
      const over = dbg.seaHeightM;
      const rootPos = f.root.position;
      const seaOk = over !== undefined || (f.groundAt ? f.groundAt(rootPos.x, -rootPos.z) <= SEA_LEVEL_LIMIT_M : false);
      if (seaOk) {
        const h = over ?? alt;
        const surfaceY = rootPos.y - h;
        let thrust = 0;
        for (const e of s.engines) thrust = Math.max(thrust, Math.min(Math.max((e.n - N_IDLE) / (1 - N_IDLE), 0), 1));
        spray = seaSpray(h, groundSpeed, thrust);
        const make = (em: Emitter, spacing: number, k: number, size1: number, tone: number) => {
          this.tmpA.copy(em.model).applyMatrix4(f.root.matrixWorld);
          this.tmpA.y = surfaceY + 0.4;
          this.trail(em, this.tmpA, spacing, step, step > 0 && spray > 0.03, (p, at) => {
            const a = 0.6 + 0.8 * this.rand();
            this.tmpC.set(p.x + (this.rand() - 0.5) * 3.2 * k, p.y + 0.3 * this.rand(), p.z + (this.rand() - 0.5) * 3.2 * k);
            this.spawn(this.tmpC, at, 3.4 + 2.2 * this.rand(), 2.0 * k * a, size1 * k * a, 0.4 * spray, tone);
            this.tmpC.set(p.x + (this.rand() - 0.5) * 2.4 * k, p.y + (1.6 + 2.6 * this.rand()) * k, p.z + (this.rand() - 0.5) * 2.4 * k);
            this.spawn(this.tmpC, at, 2.4 + 1.8 * this.rand(), 2.2 * k * a, size1 * 0.75 * k * a, 0.3 * spray, tone);
          });
        };
        this.wakes.forEach((em, i) => make(em, 7, i === 0 ? 1 : 0.8, 16, 0));
        this.blasts.forEach((em) => {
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

    if (this.cone && this.coneMaterial) {
      const target = condensationCone(mach, alt, dbg.humidity ?? f.humidity);
      this.coneAmount += (target - this.coneAmount) * Math.min(1, Math.max(f.dt, 0) * 4);
      this.shown.cone = this.coneAmount;
      this.cone.visible = this.coneAmount > 0.01;
      this.uConeAmount.value = this.coneAmount;
      this.uConeTime.value = this.clock;
    }

    if (this.dirty) {
      this.posAttr.needsUpdate = true;
      this.birthAttr.needsUpdate = true;
      this.lifeAttr.needsUpdate = true;
      this.size0Attr.needsUpdate = true;
      this.size1Attr.needsUpdate = true;
      this.strengthAttr.needsUpdate = true;
      this.toneAttr.needsUpdate = true;
      this.dirty = false;
    }
  }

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
      o.dir.set(0, 0, 1).transformDirection(root.matrixWorld);
      n++;
    });
    return n;
  }

  dispose(): void {
    this.material.dispose();
    for (const r of this.ribbons) r.dispose();
    this.ribbonMaterial.dispose();
    this.cone?.geometry.dispose();
    this.coneMaterial?.dispose();
  }
}

const WARM_LIGHT = new Color(1.0, 0.72, 0.5);
