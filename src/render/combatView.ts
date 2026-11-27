import {
  AdditiveBlending, BufferAttribute, BufferGeometry, ConeGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, NormalBlending, type Object3D,
  Points, ShaderMaterial, type PerspectiveCamera, type Texture, Vector3,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';
import { PLAYER, flareHeat, qRotate, type CombatEvent, type CombatTarget, type EjectionState, type Engagement, type FlakBurstEvent, type NavalProjectile, type Strike, type Vec3, type WingmanState } from '../sim';
import { EjectionView } from './ejectionView';
import { velocityAttitude } from '../sim/combat/engagement';
import { modelOrientation, toThree } from './frames';
import { makeAim9L } from './sidewinder';
import { cloneWeaponModel } from './weaponModels';
import { HDR_GAIN } from './postfx';
import { StrikeView } from './strikeView';
import { DamageView } from './damageView';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';

// What the engagement looks like (build W3): the targets' 3D models, missiles in flight with their smoke trails, explosions, and smoke and
// fire from damaged engines and tanks, and a wreck falling to the ground. Build CM1 adds flares (a white-hot point with a trail of white
// smoke) and chaff (a faint silvery puff that spreads). Everything here only draws what src/sim/combat decides.

const SMOKE_MAX = 10000;
const GLOW_MAX = 1500;
const FLARE_MAX = 64;

const FLARE_VERT = /* glsl */ `
attribute float size0;
uniform float pxScale;
varying float vSize;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  // A flare is a few metres of flame, but it is far too bright to look small: never less than a few pixels.
  gl_PointSize = clamp(max(size0 * pxScale / max(-mv.z, 1.0), size0 > 0.0 ? 5.0 : 0.0), 0.0, 128.0);
  vSize = size0;
}`;
const FLARE_FRAG = /* glsl */ `
uniform float uHdrGain;
varying float vSize;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = dot(c, c) * 4.0;
  if (d > 1.0 || vSize <= 0.0) discard;
  float core = exp(-d * 6.0);
  float halo = (1.0 - d) * 0.45;
  vec3 col = mix(vec3(1.0, 0.75, 0.45), vec3(1.0, 1.0, 0.95), core);
  gl_FragColor = vec4(col, core + halo);
  // These colours are written as display values. Drawn into the linear high-range image they are converted first, so the final encode gives the same colour back.
  gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
  gl_FragColor.rgb *= mix(1.0, uHdrGain, core);
  gl_FragColor = linearToOutputTexel(gl_FragColor);
}`;

/** Burning flares: one bright point each, moved every frame. */
class FlareCores {
  readonly points: Points;
  private readonly pos = new Float32Array(FLARE_MAX * 3);
  private readonly size = new Float32Array(FLARE_MAX);
  private readonly mat: ShaderMaterial;
  constructor() {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('size0', new BufferAttribute(this.size, 1));
    this.mat = new ShaderMaterial({
      vertexShader: FLARE_VERT, fragmentShader: FLARE_FRAG, transparent: true, depthWrite: false, blending: AdditiveBlending, uniforms: { pxScale: { value: 600 }, uHdrGain: HDR_GAIN },
    });
    this.points = new Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 13;
  }
  set(items: Array<{ p: Vector3; size: number }>, pxScale: number): void {
    this.size.fill(0);
    items.slice(0, FLARE_MAX).forEach((it, i) => {
      this.pos[i * 3] = it.p.x;
      this.pos[i * 3 + 1] = it.p.y;
      this.pos[i * 3 + 2] = it.p.z;
      this.size[i] = it.size;
    });
    this.mat.uniforms.pxScale!.value = pxScale;
    const g = this.points.geometry;
    g.getAttribute('position').needsUpdate = true;
    g.getAttribute('size0').needsUpdate = true;
  }
}

const SMOKE_VERT = /* glsl */ `
attribute float birth;
attribute float life;
attribute float size0;
attribute float shade;
uniform float now;
uniform float pxScale;
varying float vAlpha;
varying float vShade;
void main() {
  float age = now - birth;
  float k = clamp(age / life, 0.0, 1.0);
  vAlpha = (age < 0.0 || age > life) ? 0.0 : (1.0 - k) * (1.0 - k) * min(1.0, age * 10.0 + 0.2);
  vShade = shade;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = size0 * (1.0 + 2.5 * k);
  gl_PointSize = clamp(size * pxScale / max(-mv.z, 1.0), 0.0, 256.0);
}`;
const SMOKE_FRAG = /* glsl */ `
varying float vAlpha;
varying float vShade;
uniform float glow;
uniform float uHdrGain;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = dot(c, c) * 4.0;
  if (d > 1.0 || vAlpha <= 0.0) discard;
  float a = vAlpha * (1.0 - d);
  vec3 col = glow > 0.5 ? mix(vec3(1.0, 0.45, 0.1), vec3(1.0, 0.92, 0.6), vShade) : vec3(vShade);
  gl_FragColor = vec4(col, glow > 0.5 ? a : a * 0.6);
  // These colours are written as display values. Drawn into the linear high-range image they are converted first, so the final encode gives the same colour back.
  gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
  if (glow > 0.5) gl_FragColor.rgb *= mix(1.0, uHdrGain, vShade);
  gl_FragColor = linearToOutputTexel(gl_FragColor);
}`;

/** A pool of soft round puffs (smoke) or glowing ones (fire, flashes), drawn as one set of points. */
class Puffs {
  readonly points: Points;
  private readonly pos: Float32Array;
  private readonly birth: Float32Array;
  private readonly life: Float32Array;
  private readonly size: Float32Array;
  private readonly shade: Float32Array;
  private next = 0;
  private readonly mat: ShaderMaterial;
  constructor(private readonly max: number, glow: boolean) {
    const g = new BufferGeometry();
    this.pos = new Float32Array(max * 3);
    this.birth = new Float32Array(max).fill(-1e9);
    this.life = new Float32Array(max).fill(1);
    this.size = new Float32Array(max);
    this.shade = new Float32Array(max);
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('birth', new BufferAttribute(this.birth, 1));
    g.setAttribute('life', new BufferAttribute(this.life, 1));
    g.setAttribute('size0', new BufferAttribute(this.size, 1));
    g.setAttribute('shade', new BufferAttribute(this.shade, 1));
    this.mat = new ShaderMaterial({
      vertexShader: SMOKE_VERT, fragmentShader: SMOKE_FRAG, transparent: true, depthWrite: false,
      blending: glow ? AdditiveBlending : NormalBlending, uniforms: { now: { value: 0 }, pxScale: { value: 600 }, glow: { value: glow ? 1 : 0 }, uHdrGain: HDR_GAIN },
    });
    this.points = new Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = glow ? 12 : 11;
  }
  add(p: Vector3, now: number, life: number, size: number, shade: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.birth[i] = now;
    this.life[i] = life;
    this.size[i] = size;
    this.shade[i] = shade;
    this.dirty = true;
  }
  private dirty = false;
  update(now: number, pxScale: number): void {
    this.mat.uniforms.now!.value = now;
    this.mat.uniforms.pxScale!.value = pxScale;
    if (!this.dirty) return;
    const g = this.points.geometry;
    for (const n of ['position', 'birth', 'life', 'size0', 'shade']) g.getAttribute(n).needsUpdate = true;
    this.dirty = false;
  }
}

interface TargetDraw {
  root: Group;
  crashedAt: number | null;
  /** Additive glowing afterburner cones at each exhaust nozzle (visible whenever AI lights reheat!). */
  reheatCones: Mesh[];
  /** Exhaust nozzle positions in body axes [forward, right, down] for glow & smoky kerosene trails. */
  exhaustBody: Array<readonly [number, number, number]>;
}

export class CombatView {
  readonly group = new Group();
  private readonly templates = new Map<string, Object3D>();
  private readonly drawn = new Map<string, TargetDraw>();
  private wingmanMesh: Group | null = null;
  private wingmanAcId = '';
  private readonly missiles = new Map<string, { root: Group; flame: Mesh; last: Vector3 | null }>();
  private readonly smoke = new Puffs(SMOKE_MAX, false);
  private readonly glow = new Puffs(GLOW_MAX, true);
  /** Pale puffs (fuel vapour, thin grey smoke), drawn under the dark smoke so that black smoke from a fire is not washed out by them (build D1). */
  private readonly vapour = new Puffs(8000, false);
  private readonly flares = new FlareCores();
  /** Cannon tracers in flight (build D1). */
  private readonly tracers = new FlareCores();
  private readonly damageView = new DamageView({
    smoke: (p, nowS, life, size, shade) => (shade > 0.3 ? this.vapour : this.smoke).add(p, nowS, life, size, shade),
    vapour: (p, nowS, life, size, shade) => this.vapour.add(p, nowS, life, size, shade),
    glow: (p, nowS, life, size, k) => this.glow.add(p, nowS, life, size, k),
  });
  /** The player's jet, as last drawn (an explosion needs to know where). */
  private playerAt = new Vector3();
  private lastWreck = -1e9;
  /** Chaff clouds already drawn (each gets its puffs once, as it blooms). */
  private readonly chaffSeen = new Map<string, number>();
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();
  private lastEmit = 0;
  /** The weapons range, bombs in flight and craters (build W1). */
  private readonly strikeView: StrikeView;
  private readonly ejectionView: EjectionView;
  /** Shared HDR smoke & glow particle sink for theater/battlefield atmosphere effects. */
  readonly effects: {
    glow: (p: Vector3, nowS: number, life: number, size: number, k: number) => void;
    smoke: (p: Vector3, nowS: number, life: number, size: number, shade: number) => void;
  };

  constructor(private readonly envMap: Texture | null, private readonly maxAnisotropy: number) {
    const fxSink = {
      glow: (p: Vector3, nowS: number, life: number, size: number, k: number) => this.glow.add(p, nowS, life, size, k),
      smoke: (p: Vector3, nowS: number, life: number, size: number, shade: number) => this.smoke.add(p, nowS, life, size, shade),
    };
    this.effects = fxSink;
    this.strikeView = new StrikeView(fxSink);
    this.ejectionView = new EjectionView(fxSink);
    this.vapour.points.renderOrder = 10;
    this.group.add(this.vapour.points, this.smoke.points, this.glow.points, this.flares.points, this.tracers.points, this.strikeView.group, this.ejectionView.group);
  }

  /** Draw this strike system's range (called again whenever the flight restarts). */
  setStrike(strike: Strike): void {
    this.strikeView.setStrike(strike);
  }

  /** Update Soviet warship AAA/CIWS tracers and proximity-fuzed flak bursts. */
  updateNavalFire(projectiles: ReadonlyArray<NavalProjectile>, bursts: ReadonlyArray<FlakBurstEvent>, nowS: number): void {
    this.strikeView.updateNavalFire(projectiles, bursts, nowS);
  }

  /** Update the 3D Martin-Baker ejection seat & parachute canopy. */
  updateEjection(state: EjectionState, nowS: number): void {
    this.ejectionView.update(state, nowS);
  }

  /** Position or hide the friendly AI wingman (VULCAN 2 / DEVIL 2) in formation or combat. */
  updateWingman(w: WingmanState | null, ahead: number): void {
    if (!w || !w.active || !w.alive) {
      if (this.wingmanMesh) this.wingmanMesh.visible = false;
      return;
    }
    if (!this.wingmanMesh || this.wingmanAcId !== w.aircraftId) {
      if (this.wingmanMesh) this.group.remove(this.wingmanMesh);
      const isF4 = w.aircraftId === 'f-4j';
      const built = buildSimpleAircraftMesh(isF4 ? 'f-15c' : 'tornado-gr1');
      if (!built) return;
      this.wingmanMesh = built.group;
      this.wingmanAcId = w.aircraftId;
      this.group.add(built.group);
    }
    const mesh = this.wingmanMesh;
    mesh.visible = true;
    toThree({ x: w.pos.x + w.vel.x * ahead, y: w.pos.y + w.vel.y * ahead, z: w.pos.z + w.vel.z * ahead }, mesh.position);
    modelOrientation(w.q, mesh.quaternion);
  }

  /** Load a target's 3D model (already at real size and in model axes) once; every target of that kind uses a copy. */
  async loadModel(targetId: string, url: string): Promise<void> {
    const buffer = await loadBinary(url, '3D target model');
    const gltf = await new GLTFLoader().parseAsync(buffer, '');
    gltf.scene.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as MeshStandardMaterial;
      if (this.envMap) mat.envMap = this.envMap;
      if (mat.map) mat.map.anisotropy = this.maxAnisotropy;
      mat.needsUpdate = true;
    });
    this.templates.set(targetId, gltf.scene);
  }

  private targetRoot(t: CombatTarget): TargetDraw {
    let d = this.drawn.get(t.id);
    if (d) return d;
    const root = new Group();
    const tpl = this.templates.get(t.data.id);
    if (tpl) {
      root.add(tpl.clone());
    } else {
      const simple = buildSimpleAircraftMesh(t.data.id);
      if (simple) {
        root.add(simple.group);
      } else {
        // No model of its own (the drone): an orange dart the size of the target.
        const dart = new Mesh(new ConeGeometry(0.8, 7, 8), new MeshStandardMaterial({ color: '#ff8a1f', roughness: 0.6 }));
        dart.rotation.x = -Math.PI / 2;
        root.add(dart);
      }
    }
    this.group.add(root);
    // Attach additive supersonic afterburner reheat cones at each engine exhaust nozzle (body [fwd, right, down] -> model [right, -down, -fwd])
    const exhaustBody: Array<readonly [number, number, number]> =
      t.data.enginesM && t.data.enginesM.length > 0
        ? t.data.enginesM
        : t.data.id === 'mig-23mld' || t.data.id === 'yak-38'
          ? [[-7.2, 0, 0.1]]
          : [[-8.2, -0.75, 0.1], [-8.2, 0.75, 0.1]];
    const reheatCones: Mesh[] = [];
    const coneGeo = new ConeGeometry(0.46, 4.8, 8);
    const isBlue = t.team === 'blue';
    const coneMat = new MeshBasicMaterial({
      color: isBlue ? '#ffbe66' : '#ff9442',
      transparent: true,
      opacity: 0.88,
      blending: AdditiveBlending,
      depthWrite: false,
    });
    for (const noz of exhaustBody) {
      const cone = new Mesh(coneGeo, coneMat);
      cone.rotation.x = Math.PI / 2; // cone apex points aft along +z (model forward is -z)
      // Model axes: +x = right, +y = up (-down), -z = forward -> aft of nozzle by half cone length (2.4 m)
      cone.position.set(noz[1], -noz[2], -noz[0] + 2.4);
      cone.visible = false;
      root.add(cone);
      reheatCones.push(cone);
    }
    d = { root, crashedAt: null, reheatCones, exhaustBody };
    this.drawn.set(t.id, d);
    return d;
  }

  /** The smoke and flames a falling wreck leaves (drawn at `p`, three.js axes); called every frame, it lays a puff about every 0.05 s. */
  wreckTrail(p: Vector3, nowS: number): void {
    if (nowS - this.lastWreck < 0.05) return;
    this.lastWreck = nowS;
    this.glow.add(p, nowS, 0.5, 11, Math.random());
    this.smoke.add(p, nowS, 14, 13, 0.07);
    this.smoke.add(p, nowS, 9, 7, 0.12);
  }

  /** Where a damage part gives off its smoke, in the target's body axes: an engine at its exhaust, anything else at the middle of its box. */
  private anchorOf(parts: ReadonlyArray<{ id: string; box: [readonly [number, number, number], readonly [number, number, number]]; engine?: number }>, part: { id: string; box: [readonly [number, number, number], readonly [number, number, number]]; engine?: number }, enginesM?: Array<[number, number, number]>): readonly [number, number, number] {
    void parts;
    if (part.engine !== undefined && enginesM?.[part.engine]) return enginesM[part.engine]!;
    return [(part.box[0][0] + part.box[1][0]) / 2, (part.box[0][1] + part.box[1][1]) / 2, (part.box[0][2] + part.box[1][2]) / 2];
  }

  /** Where a point given in a target's body axes (forward, right, down) is, in three.js world axes. */
  private bodyPoint(t: CombatTarget, p: readonly [number, number, number], ahead: number, out: Vector3): Vector3 {
    const e = t.entity;
    const w = qRotate(e.q, { x: p[0], y: p[1], z: p[2] });
    return toThree({ x: e.pos.x + w.x + e.vel.x * ahead, y: e.pos.y + w.y + e.vel.y * ahead, z: e.pos.z + w.z + e.vel.z * ahead }, out);
  }

  /**
   * Draw the engagement as it stands. `ahead` (seconds, usually a little negative) moves things along their velocity to the moment being
   * drawn, the same way the player's jet is drawn between two simulation steps.
   */
  update(eng: Engagement, camera: PerspectiveCamera, viewportPx: number, ahead: number, nowS: number): void {
    const pxScale = viewportPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const emit = nowS - this.lastEmit > 0.05;
    if (emit) this.lastEmit = nowS;
    // Targets.
    for (const t of eng.targets) {
      const d = this.targetRoot(t);
      if (t.down) {
        if (d.crashedAt === null) d.crashedAt = nowS;
        d.root.visible = false;
        continue;
      }
      const e = t.entity;
      toThree({ x: e.pos.x + e.vel.x * ahead, y: e.pos.y + e.vel.y * ahead, z: e.pos.z + e.vel.z * ahead }, d.root.position);
      modelOrientation(e.q, d.root.quaternion);

      // Supersonic afterburner reheat plumes & smoky 1980s Soviet turbofan exhaust!
      const reheat = !t.fall ? Math.max(0, Math.min(1, e.engine?.reheat ?? 0)) : 0;
      const reheatOn = reheat > 0.15;
      for (const cone of d.reheatCones) {
        cone.visible = reheatOn;
        if (reheatOn) {
          const flk = 0.85 + 0.35 * Math.random();
          cone.scale.set(0.85 + 0.2 * reheat, (0.75 + 0.75 * reheat) * flk, 0.85 + 0.2 * reheat);
        }
      }
      if (emit && !t.fall) {
        if (reheatOn) {
          for (const noz of d.exhaustBody) {
            this.bodyPoint(t, [noz[0] - 1.4, noz[1], noz[2]], ahead, this.tmp);
            this.glow.add(this.tmp, nowS, 0.14, 4.4 + 2.6 * reheat, 0.75 + 0.25 * Math.random());
          }
        }
        // Signature smoky RD-33 / R-35 / R-28 exhaust trail on 1980s Soviet jets at high military/combat power!
        const smokySoviet = t.team === 'red' && (e.engine?.power ?? 0) > 0.72
          && (t.data.id === 'mig-29' || t.data.id === 'mig-23mld' || t.data.id === 'yak-38' || t.data.id === 'mig-31');
        if (smokySoviet && d.exhaustBody.length > 0) {
          const noz = d.exhaustBody[Math.floor(Math.random() * d.exhaustBody.length)]!;
          this.bodyPoint(t, [noz[0] - 2.2, noz[1], noz[2]], ahead, this.tmp);
          this.vapour.add(this.tmp, nowS, reheatOn ? 4.5 : 3.2, reheatOn ? 3.2 : 2.4, 0.28);
        }
      }

      if (!emit || !t.damage || !t.data.damage) continue;
      // What its damage looks like (build D1): smoke by how hurt each part is, fire, fuel vapour; a falling wreck trails both.
      this.damageView.emitParts(t.id, t.data.damage, t.damage, (part, out) => this.bodyPoint(t, this.anchorOf(t.data.damage!.parts, part, t.data.enginesM), ahead, out), nowS);
      if (t.data.gun && t.gun?.firing) this.glow.add(this.bodyPoint(t, t.data.gun.muzzleM, ahead, this.tmp), nowS, 0.08, 3.5, 0.9);
      if (t.fall) {
        this.bodyPoint(t, [0, 0, 0], ahead, this.tmp);
        this.smoke.add(this.tmp, nowS, 12, 14, 0.1);
        this.glow.add(this.tmp, nowS, 0.4, 9, Math.random());
      }
    }
    // The player's jet: the same smoke and fire from its own hurt parts, and cannon tracers in the air.
    const pose = eng.playerPose;
    this.playerAt.copy(toThree(pose.pos, this.tmp2));
    if (emit && eng.playerSpec && eng.playerDamage && eng.playerWasHit && !eng.playerDamage.destroyed) {
      const spec = eng.playerSpec;
      const mine = (part: { box: [readonly [number, number, number], readonly [number, number, number]] }, out: Vector3): Vector3 => {
        const c = [(part.box[0][0] + part.box[1][0]) / 2, (part.box[0][1] + part.box[1][1]) / 2, (part.box[0][2] + part.box[1][2]) / 2] as const;
        const w = qRotate(pose.q, { x: c[0], y: c[1], z: c[2] });
        return toThree({ x: pose.pos.x + w.x + pose.vel.x * ahead, y: pose.pos.y + w.y + pose.vel.y * ahead, z: pose.pos.z + w.z + pose.vel.z * ahead }, out);
      };
      this.damageView.emitParts(PLAYER, spec, eng.playerDamage, (part, out) => mine(part, out), nowS);
    }
    const tr: Array<{ p: Vector3; size: number }> = [];
    for (const sh of eng.shells) {
      if (!sh.tracer || tr.length >= 60) continue;
      tr.push({ p: toThree({ x: sh.pos.x + sh.vel.x * ahead, y: sh.pos.y + sh.vel.y * ahead, z: sh.pos.z + sh.vel.z * ahead }, new Vector3()), size: 0.5 });
    }
    this.tracers.set(tr, pxScale);
    // Missiles (player, RAF escort & Soviet A/A + A/G missiles + SAMs): body along velocity, bright motor flame, heavy 1980s booster smoke!
    const live = new Set<string>();
    const drawMissileList: Array<{ id: string; weaponId?: string; lengthM?: number; st: { pos: Vec3; vel: Vec3; motorOn: boolean; t: number; speedMs: number }; hostile: boolean }> = [
      ...eng.missiles.map((m) => ({ id: m.id, weaponId: m.weapon.id, lengthM: m.weapon.physical.lengthM, st: m.st, hostile: m.team === 'red' })),
      ...eng.samDefense.missiles.map((m) => ({ id: m.id, st: m.st, hostile: true })),
    ];
    for (const m of drawMissileList) {
      live.add(m.id);
      const wid = m.weaponId ?? '';
      const isHeavyBooster = (m.hostile && (!wid || wid === 'r-33' || wid === 'r-27r' || wid === 'r-24r'));
      const isMedBooster = wid === 'red-top' || wid === 'skyflash' || wid === 'sea-eagle' || wid === 'alarm' || wid === 'agm-65d';
      const isSovietIr = wid === 'r-73' || wid === 'r-60m';
      let d = this.missiles.get(m.id);
      if (!d) {
        const root = new Group();
        const custom = m.weaponId ? cloneWeaponModel(m.weaponId, m.lengthM) : null;
        if (custom) {
          root.add(custom);
        } else {
          const body = makeAim9L();
          body.rotation.y = Math.PI / 2; // its nose along local +x -> model -z (forward)
          if (m.hostile) body.scale.setScalar(1.8);
          root.add(body);
        }
        const fRad = isHeavyBooster ? 0.28 : isMedBooster ? 0.17 : 0.11;
        const fLen = isHeavyBooster ? 4.6 : isMedBooster ? 2.9 : 2.0;
        const flame = new Mesh(
          new ConeGeometry(fRad, fLen, 8),
          new MeshBasicMaterial({ color: m.hostile ? '#ff9944' : '#ffd28a', transparent: true, opacity: 0.92, blending: AdditiveBlending, depthWrite: false }),
        );
        flame.rotation.x = Math.PI / 2; // the cone's tip points back along +z (model axes: forward is -z)
        flame.position.z = isHeavyBooster ? 4.2 : (m.lengthM ? m.lengthM * 0.5 + fLen * 0.45 : 2.3);
        root.add(flame);
        this.group.add(root);
        d = { root, flame, last: null };
        this.missiles.set(m.id, d);
      }
      const p = m.st.pos;
      const v = m.st.vel;
      toThree({ x: p.x + v.x * ahead, y: p.y + v.y * ahead, z: p.z + v.z * ahead }, d.root.position);
      modelOrientation(velocityAttitude(v), d.root.quaternion);
      d.flame.visible = m.st.motorOn;
      d.flame.scale.setScalar(0.8 + 0.45 * Math.random());
      // Heavy 1980s solid-rocket booster smoke trail: thick, bright-white lingering column visible from miles away!
      const here = this.tmp.copy(d.root.position);
      if (m.st.motorOn && emit) {
        this.glow.add(here, nowS, 0.12, isHeavyBooster ? 6.5 : isMedBooster ? 4.2 : 2.8, 0.85);
      }
      if (d.last) {
        const gap = here.distanceTo(d.last);
        const stepM = m.st.motorOn ? (isHeavyBooster ? 3.5 : 4.5) : 10;
        const n = Math.min(48, Math.ceil(gap / stepM));
        const burnLife = isHeavyBooster ? 18 : isMedBooster ? 13 : isSovietIr ? 11 : 8.5;
        const burnSize = isHeavyBooster ? 5.4 : isMedBooster ? 3.6 : isSovietIr ? 2.9 : 2.2;
        const coastLife = isHeavyBooster ? 8.5 : 4.5;
        const coastSize = isHeavyBooster ? 2.6 : 1.4;
        const coastCutoffS = isHeavyBooster ? 15 : 10;
        for (let i = 0; i < n; i++) {
          this.tmp2.lerpVectors(d.last, here, (i + 1) / n);
          if (m.st.motorOn || m.st.t < coastCutoffS) {
            this.smoke.add(
              this.tmp2,
              nowS - (gap * (1 - (i + 1) / n)) / Math.max(m.st.speedMs, 1),
              m.st.motorOn ? burnLife : coastLife,
              m.st.motorOn ? burnSize : coastSize,
              isHeavyBooster ? 0.90 : 0.93,
            );
          }
        }
      }
      d.last = (d.last ?? new Vector3()).copy(here);
    }
    for (const [id, d] of this.missiles) {
      if (live.has(id)) continue;
      this.group.remove(d.root);
      this.missiles.delete(id);
    }
    // Flares: a white-hot point that flickers, sized by how hard it is burning, and a trail of white smoke. Chaff: a few faint silvery puffs
    // while it blooms, spreading as they fade (real chaff is hard to see at all).
    const cores: Array<{ p: Vector3; size: number }> = [];
    const liveChaff = new Set<string>();
    for (const d of eng.b.decoys) {
      const p = toThree({ x: d.pos.x + d.vel.x * ahead, y: d.pos.y + d.vel.y * ahead, z: d.pos.z + d.vel.z * ahead }, new Vector3());
      if (d.kind === 'flare') {
        const peak = d.spec.flare?.peakHeat ?? 1;
        const k = flareHeat(d.spec, d.ageS, d.pos.z) / peak;
        if (k <= 0.01) continue;
        // A fireball a metre or two across, with its glare (the shader never lets it shrink below a few pixels).
        cores.push({ p, size: (0.9 + 1.3 * k) * (0.85 + 0.3 * Math.random()) });
        if (emit) this.smoke.add(p, nowS, 4, 2.6, 0.88);
      } else {
        liveChaff.add(d.id);
        const puffs = this.chaffSeen.get(d.id) ?? 0;
        if (puffs < 6 && emit) {
          this.smoke.add(p, nowS, 6, 8 + puffs * 3, 0.82);
          this.chaffSeen.set(d.id, puffs + 1);
        }
      }
    }
    for (const id of this.chaffSeen.keys()) if (!liveChaff.has(id)) this.chaffSeen.delete(id);
    this.flares.set(cores, pxScale);
    this.strikeView.update(nowS, ahead);
    this.smoke.update(nowS, pxScale);
    this.vapour.update(nowS, pxScale);
    this.glow.update(nowS, pxScale);
  }

  /** Bursts, misses and crashes: a flash and a cloud of smoke where they happened. */
  onEvent(e: CombatEvent, nowS: number): void {
    this.strikeView.onEvent(e, nowS);
    const at = (p: Vec3) => toThree(p, new Vector3());
    if (e.kind === 'miss' && e.reason === 'lost its target') return; // it flies on out of sight; nothing to draw
    if (e.kind === 'burst' || (e.kind === 'miss' && e.reason !== 'hit the ground')) {
      const p = at(e.pos);
      for (let i = 0; i < 6; i++) this.glow.add(p, nowS + i * 0.02, 0.5, 18 - i * 2, 0.6 + 0.4 * Math.random());
      for (let i = 0; i < 14; i++) {
        this.tmp.set(p.x + (Math.random() - 0.5) * 8, p.y + (Math.random() - 0.5) * 8, p.z + (Math.random() - 0.5) * 8);
        this.smoke.add(this.tmp, nowS, 6 + Math.random() * 3, 7, 0.25 + Math.random() * 0.2);
      }
    } else if (e.kind === 'miss') {
      const p = at(e.pos);
      for (let i = 0; i < 10; i++) this.smoke.add(this.tmp.set(p.x, p.y + i * 2, p.z), nowS, 6, 8, 0.45);
    } else if (e.kind === 'hit') {
      // A round hits an aircraft: a flash and sparks (the harder the hit the bigger).
      this.damageView.hit(at(e.pos), nowS, e.points / 40, e.destroyedNow, e.fireNow);
    } else if (e.kind === 'kill') {
      // An aircraft blows up where it is. (One that is out of control and reaches the ground gets its crash instead.)
      if (e.cause.includes('hit the ground')) return;
      const where = e.targetId === PLAYER ? this.playerAt : this.drawn.get(e.targetId)?.root.position;
      if (where) {
        const scale = e.targetId === PLAYER ? 18 : 30;
        this.damageView.explosion(where.clone(), nowS, scale);
      }
    } else if (e.kind === 'crash') {
      const p = at(e.pos);
      for (let i = 0; i < 12; i++) this.glow.add(this.tmp.set(p.x + (Math.random() - 0.5) * 40, p.y + Math.random() * 30, p.z + (Math.random() - 0.5) * 40), nowS + i * 0.05, 1.5, 60, Math.random());
      for (let i = 0; i < 60; i++) {
        this.smoke.add(this.tmp.set(p.x + (Math.random() - 0.5) * 60, p.y + i * 6, p.z + (Math.random() - 0.5) * 60), nowS + i * 0.08, 25, 40, 0.08 + Math.random() * 0.1);
      }
    }
  }
}
