import {
  AdditiveBlending, BufferAttribute, BufferGeometry, ConeGeometry, Group, Mesh, MeshStandardMaterial, type Object3D,
  Points, ShaderMaterial, type PerspectiveCamera, type Texture, Vector3,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';
import { PLAYER, flareHeat, qRotate, type CombatEvent, type CombatTarget, type CrashDebrisPiece, type EjectionState, type Engagement, type FlakBurstEvent, type NavalProjectile, type Strike, type Vec3, type WingmanState } from '../sim';
import { EjectionView } from './ejectionView';
import { ExplosionManager, createRocketMotorPlume, type RocketMotorMesh } from './explosionFx';
import { velocityAttitude } from '../sim/combat/engagement';
import { modelOrientation, toThree } from './frames';
import { makeAim9L, makeHeavyMissileMesh } from './sidewinder';
import { cloneWeaponModel } from './weaponModels';
import { HDR_GAIN } from './postfx';
import { StrikeView } from './strikeView';
import { DamageView } from './damageView';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';
import { MissileTrailSystem } from './missileTrail';
import { SparkStreakPool, VolumetricPuffPool } from './volumetricPuffs';

// What the engagement looks like (build W3 + documentary DCS VFX upgrade):
//  - Instanced 3D-sunlit volumetric pyroclastic billows & soot clouds (VolumetricPuffPool)
//  - Continuous camera-aligned triangle-strip missile smoke ribbons (MissileTrailSystem)
//  - Velocity-stretched ballistic shrapnel & spark streaks (SparkStreakPool)
//  - Volumetric Mach-diamond rocket motor & AI afterburner plumes (createRocketMotorPlume)

const FLARE_MAX = 96;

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
  float core = exp(-d * 10.0);
  float halo = exp(-d * 2.4) * 0.55;
  // Crisp optical diffraction 4-point star-glint + subtle horizontal anamorphic streak
  float hStreak = exp(-abs(c.y) * 28.0) * exp(-abs(c.x) * 4.5) * 0.72;
  float vStreak = exp(-abs(c.x) * 32.0) * exp(-abs(c.y) * 9.0) * 0.34;
  float glint = (hStreak + vStreak) * (1.0 - smoothstep(0.65, 1.0, d));
  vec3 col = mix(vec3(1.0, 0.70, 0.34), vec3(1.0, 0.99, 0.94), clamp(core + glint * 0.45, 0.0, 1.0));
  gl_FragColor = vec4(col, clamp(core + halo + glint, 0.0, 1.0));
  // These colours are written as display values. Drawn into the linear high-range image they are converted first, so the final encode gives the same colour back.
  gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
  gl_FragColor.rgb *= mix(1.0, uHdrGain * 1.35, clamp(core + glint * 0.6, 0.0, 1.0));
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

interface TargetDraw {
  root: Group;
  crashedAt: number | null;
  /** Volumetric Mach-diamond afterburner plumes at each exhaust nozzle. */
  reheatPlumes: RocketMotorMesh[];
  /** Exhaust nozzle positions in body axes [forward, right, down] for glow & smoky kerosene trails. */
  exhaustBody: Array<readonly [number, number, number]>;
}

export class CombatView {
  readonly group = new Group();
  private readonly templates = new Map<string, Object3D>();
  private readonly drawn = new Map<string, TargetDraw>();
  private wingmanMesh: Group | null = null;
  private wingmanAcId = '';
  private wingmanReheatPlumes: RocketMotorMesh[] = [];
  private wingmanExhaustBody: Array<readonly [number, number, number]> = [];
  private lastWingmanEmit = -1e9;
  private readonly missiles = new Map<string, { root: Group; motor: RocketMotorMesh; nozzleZ: number }>();
  private readonly explosions = new ExplosionManager();
  private readonly smoke = new VolumetricPuffPool(6500, false, 11);
  private readonly glow = new VolumetricPuffPool(1400, true, 12);
  /** Pale puffs (fuel vapour, thin grey smoke, sea spray), drawn under the dark soot layer. */
  private readonly vapour = new VolumetricPuffPool(4500, false, 10);
  private readonly sparks = new SparkStreakPool(720, 13);
  private readonly missileTrails = new MissileTrailSystem();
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
  private readonly tmpVel = new Vector3();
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
      detonate: (p: Vector3, nowS: number, radiusM: number, water: boolean, onGround: boolean, preset: import('./explosionFx').ExplosionPreset) => {
        this.explosions.detonate({
          pos: p, nowS, radiusM, water, onGround, preset,
          smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
        });
      },
    };
    this.effects = fxSink;
    this.strikeView = new StrikeView(fxSink);
    this.ejectionView = new EjectionView(fxSink);
    this.group.add(
      this.vapour.mesh,
      this.smoke.mesh,
      this.missileTrails.group,
      this.glow.mesh,
      this.sparks.mesh,
      this.flares.points,
      this.tracers.points,
      this.explosions.group,
      this.strikeView.group,
      this.ejectionView.group,
    );
  }

  /** Trigger a shared multi-stage explosion (used by missile impacts, aircraft kills & player ground crashes). */
  triggerCrashBlast(pos: Vec3, nowS: number, radiusM: number, water: boolean, onGround: boolean): void {
    const p = toThree(pos, new Vector3());
    this.explosions.detonate({
      pos: p,
      nowS,
      radiusM,
      water,
      onGround,
      preset: water ? 'waterSplash' : onGround ? 'groundBlast' : 'aircraftKill',
      smoke: this.smoke,
      vapour: this.vapour,
      glow: this.glow,
      pyro: this.smoke,
      sparks: this.sparks,
    });
  }

  /** Synchronize physical 3D tumbling airframe crash debris pieces and emit smoke/fire trails. */
  syncCrashDebris(pieces: ReadonlyArray<CrashDebrisPiece>, nowS: number): void {
    this.explosions.syncCrashDebris(pieces, nowS, this.smoke, this.glow);
  }

  /** Clear all rendered 3D crash debris (called on sortie restart). */
  clearCrashDebris(): void {
    this.explosions.clearCrashDebris();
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

  /** Position or hide the friendly AI wingman (VULCAN 2 / DEVIL 2 / LIGHTNING 2) with authentic airframe & reheat plumes. */
  updateWingman(w: WingmanState | null, ahead: number, nowS = 0): void {
    if (!w || !w.active || !w.alive) {
      if (this.wingmanMesh) this.wingmanMesh.visible = false;
      return;
    }
    if (!this.wingmanMesh || this.wingmanAcId !== w.aircraftId) {
      if (this.wingmanMesh) this.group.remove(this.wingmanMesh);
      const root = new Group();
      const tpl = this.templates.get(w.aircraftId);
      if (tpl) {
        root.add(tpl.clone());
      } else {
        const built = buildSimpleAircraftMesh(w.aircraftId) ?? buildSimpleAircraftMesh('tornado-gr1');
        if (!built) return;
        root.add(built.group);
      }
      const exhaustBody: Array<readonly [number, number, number]> =
        w.aircraftId === 'tsr2'
          ? [[-12.4, -0.78, 0.08], [-12.4, 0.78, 0.08]]
          : w.aircraftId === 'lightning-f6'
            ? [[-8.2, 0, -0.36], [-8.2, 0, 0.42]]
            : [[-8.6, -0.68, 0.14], [-8.6, 0.68, 0.14]];
      const plumes: RocketMotorMesh[] = [];
      for (const noz of exhaustBody) {
        const plume = createRocketMotorPlume(0.46, 5.2, -noz[0], false);
        plume.group.position.set(noz[1], -noz[2], -noz[0]);
        plume.group.visible = false;
        root.add(plume.group);
        plumes.push(plume);
      }
      this.wingmanMesh = root;
      this.wingmanAcId = w.aircraftId;
      this.wingmanReheatPlumes = plumes;
      this.wingmanExhaustBody = exhaustBody;
      this.group.add(root);
    }
    const mesh = this.wingmanMesh;
    mesh.visible = true;
    toThree({ x: w.pos.x + w.vel.x * ahead, y: w.pos.y + w.vel.y * ahead, z: w.pos.z + w.vel.z * ahead }, mesh.position);
    modelOrientation(w.q, mesh.quaternion);

    const reheat = Math.max(0, Math.min(1, w.reheat ?? 0));
    const reheatOn = reheat > 0.15;
    for (const plume of this.wingmanReheatPlumes) {
      plume.update(nowS, reheatOn);
      if (reheatOn) {
        plume.group.scale.z *= 0.65 + 0.55 * reheat;
      }
    }
    if (reheatOn && nowS > 0 && nowS - this.lastWingmanEmit > 0.05) {
      this.lastWingmanEmit = nowS;
      for (const noz of this.wingmanExhaustBody) {
        const off = qRotate(w.q, { x: noz[0] - 1.5, y: noz[1], z: noz[2] });
        toThree({ x: w.pos.x + off.x + w.vel.x * ahead, y: w.pos.y + off.y + w.vel.y * ahead, z: w.pos.z + off.z + w.vel.z * ahead }, this.tmp);
        this.glow.add(this.tmp, nowS, 0.22, 6.2 * reheat, 0.75);
      }
    }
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
    const reheatPlumes: RocketMotorMesh[] = [];
    const isHostile = t.team === 'red';
    for (const noz of exhaustBody) {
      const plume = createRocketMotorPlume(0.44, 4.8, -noz[0], isHostile);
      plume.group.position.set(noz[1], -noz[2], -noz[0]);
      plume.group.visible = false;
      root.add(plume.group);
      reheatPlumes.push(plume);
    }
    d = { root, crashedAt: null, reheatPlumes, exhaustBody };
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

      // Supersonic volumetric Mach-diamond afterburner reheat plumes & smoky 1980s Soviet turbofan exhaust!
      const reheat = !t.fall ? Math.max(0, Math.min(1, e.engine?.reheat ?? 0)) : 0;
      const reheatOn = reheat > 0.15;
      for (const plume of d.reheatPlumes) {
        plume.update(nowS, reheatOn);
        if (reheatOn) {
          plume.group.scale.z *= 0.65 + 0.52 * reheat;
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
    // Missiles (player, RAF escort & Soviet A/A + A/G missiles + SAMs): PBR airframe, volumetric Mach-diamond rocket motor plume,
    // blazing HDR nozzle star core, and continuous turbulent curling 1980s solid-propellant smoke ribbons!
    const live = new Set<string>();
    const cores: Array<{ p: Vector3; size: number }> = [];
    const drawMissileList: Array<{
      id: string;
      weaponId?: string;
      lengthM?: number;
      diameterM?: number;
      coldPopUp?: boolean;
      st: { pos: Vec3; vel: Vec3; motorOn: boolean; t: number; speedMs: number };
      hostile: boolean;
    }> = [
      ...eng.missiles.map((m) => ({ id: m.id, weaponId: m.weapon.id, lengthM: m.weapon.physical.lengthM, st: m.st, hostile: m.team === 'red' })),
      ...eng.samDefense.missiles.map((m) => ({
        id: m.id,
        lengthM: m.spec.lengthM,
        diameterM: m.spec.diameterM,
        coldPopUp: Boolean(m.coldLaunchS && m.coldLaunchS > 0),
        st: m.st,
        hostile: true,
      })),
      ...eng.samDefense.friendlyMissiles.map((m) => ({
        id: m.id,
        lengthM: m.spec.lengthM,
        diameterM: m.spec.diameterM,
        coldPopUp: Boolean(m.coldLaunchS && m.coldLaunchS > 0),
        st: m.st,
        hostile: false,
      })),
    ];
    for (const m of drawMissileList) {
      live.add(m.id);
      const wid = m.weaponId ?? '';
      const isSam = !wid;
      const isHeavyBooster = isSam || wid === 'r-33' || wid === 'r-27r' || wid === 'r-24r';
      const isMedBooster = wid === 'red-top' || wid === 'skyflash' || wid === 'sea-eagle' || wid === 'alarm' || wid === 'agm-65d';
      const isSovietIr = wid === 'r-73' || wid === 'r-60m';
      let d = this.missiles.get(m.id);
      if (!d) {
        const root = new Group();
        const custom = m.weaponId ? cloneWeaponModel(m.weaponId, m.lengthM) : null;
        let lenM = m.lengthM ?? (isSam ? 5.2 : isHeavyBooster ? 4.4 : isMedBooster ? 3.8 : 2.87);
        if (custom) {
          root.add(custom);
        } else if (isHeavyBooster || isMedBooster) {
          const diam = m.diameterM ?? (isSam ? 0.38 : isHeavyBooster ? 0.32 : 0.24);
          root.add(makeHeavyMissileMesh(lenM, diam, m.hostile));
        } else {
          const body = makeAim9L();
          body.rotation.y = Math.PI / 2; // its nose along local +x -> model -z (forward)
          root.add(body);
          lenM = 2.87;
        }
        const fRad = isHeavyBooster ? 0.34 : isMedBooster ? 0.22 : 0.14;
        const fLen = isHeavyBooster ? 5.8 : isMedBooster ? 3.8 : 2.5;
        const nozzleZ = lenM * 0.5;
        const motor = createRocketMotorPlume(fRad, fLen, nozzleZ, m.hostile);
        root.add(motor.group);
        this.group.add(root);
        d = { root, motor, nozzleZ };
        this.missiles.set(m.id, d);
      }
      const p = m.st.pos;
      const v = m.st.vel;
      toThree({ x: p.x + v.x * ahead, y: p.y + v.y * ahead, z: p.z + v.z * ahead }, d.root.position);
      modelOrientation(velocityAttitude(v), d.root.quaternion);
      d.motor.update(nowS, m.st.motorOn);

      // Compute exact world-space aft nozzle exit point so rocket glare & ribbon smoke originate cleanly behind the tail!
      const sp = Math.max(Math.hypot(v.x, v.y, v.z), 1);
      const aftX = -v.x / sp;
      const aftY = -v.z / sp; // Three.js Y is sim Z (up)
      const aftZ = v.y / sp;  // Three.js Z is -sim Y (south)
      const nozzlePos = this.tmp.set(
        d.root.position.x + aftX * d.nozzleZ,
        d.root.position.y + aftY * d.nozzleZ,
        d.root.position.z + aftZ * d.nozzleZ,
      );

      if (m.st.motorOn) {
        // Blinding HDR rocket-motor optical star glare right at the nozzle exit
        cores.push({ p: nozzlePos.clone(), size: (isHeavyBooster ? 2.4 : isMedBooster ? 1.7 : 1.25) * (0.9 + 0.2 * Math.random()) });
        if (emit) {
          this.glow.add(
            this.tmp2.set(nozzlePos.x + aftX * 1.3, nozzlePos.y + aftY * 1.3, nozzlePos.z + aftZ * 1.3),
            nowS,
            isHeavyBooster ? 0.14 : 0.09,
            isHeavyBooster ? 4.8 : isMedBooster ? 3.2 : 2.1,
            0.85,
            aftX * 10,
            aftY * 10,
            aftZ * 10,
          );
        }
      } else if (m.coldPopUp && emit) {
        // Vertical cold-launch VLS pneumatic gas ejection puff before main booster ignition
        this.vapour.add(nozzlePos, nowS, 1.3, 2.4, 0.72, aftX * 8, -2.5, aftZ * 8);
      }

      // Feed continuous volumetric camera-aligned triangle-strip missile smoke ribbon
      this.tmpVel.set(v.x, v.z, -v.y);
      this.missileTrails.updateMissile(
        m.id,
        nozzlePos,
        this.tmpVel,
        m.st.motorOn,
        m.st.t,
        {
          lifeS: isHeavyBooster ? 20 : isMedBooster ? 14 : isSovietIr ? 11.5 : 9.0,
          width0M: isHeavyBooster ? 3.2 : isMedBooster ? 2.2 : isSovietIr ? 1.75 : 1.4,
          growRate: isHeavyBooster ? 3.4 : 2.8,
          sampleStepM: m.st.motorOn ? (isHeavyBooster ? 5.5 : 4.5) : 9.0,
          coastCutoffS: isHeavyBooster ? 16 : 11,
        },
        nowS,
      );
    }
    this.missileTrails.prune(live, nowS);
    for (const [id, d] of this.missiles) {
      if (live.has(id)) continue;
      this.group.remove(d.root);
      d.motor.material.dispose();
      d.motor.coreMaterial.dispose();
      this.missiles.delete(id);
    }
    // Flares: a white-hot point that flickers, sized by how hard it is burning, and a trail of white smoke. Chaff: a few faint silvery puffs
    // while it blooms, spreading as they fade (real chaff is hard to see at all).
    const liveChaff = new Set<string>();
    for (const d of eng.b.decoys) {
      const p = toThree({ x: d.pos.x + d.vel.x * ahead, y: d.pos.y + d.vel.y * ahead, z: d.pos.z + d.vel.z * ahead }, new Vector3());
      if (d.kind === 'flare') {
        const peak = d.spec.flare?.peakHeat ?? 1;
        const k = flareHeat(d.spec, d.ageS, d.pos.z) / peak;
        if (k <= 0.01) continue;
        // A fireball a metre or two across, with its glare (the shader never lets it shrink below a few pixels).
        cores.push({ p, size: (0.9 + 1.3 * k) * (0.85 + 0.3 * Math.random()) });
        if (emit) this.vapour.add(p, nowS, 4.2, 2.4, 0.88);
      } else {
        liveChaff.add(d.id);
        const puffs = this.chaffSeen.get(d.id) ?? 0;
        if (puffs < 6 && emit) {
          this.vapour.add(p, nowS, 5.5, 7 + puffs * 2.5, 0.82);
          this.chaffSeen.set(d.id, puffs + 1);
        }
      }
    }
    for (const id of this.chaffSeen.keys()) if (!liveChaff.has(id)) this.chaffSeen.delete(id);
    this.flares.set(cores, pxScale);
    this.explosions.update(nowS);
    this.strikeView.update(nowS, ahead);
    this.missileTrails.update(nowS);
    this.smoke.update(nowS);
    this.vapour.update(nowS);
    this.glow.update(nowS);
    this.sparks.update(nowS);
  }

  /** Bursts, misses and crashes: documentary DCS shock-rings, dynamic blast flashes, black-body pyroclastic clouds & spark streaks. */
  onEvent(e: CombatEvent, nowS: number): void {
    this.strikeView.onEvent(e, nowS);
    const at = (p: Vec3) => toThree(p, new Vector3());
    if (e.kind === 'miss' && e.reason === 'lost its target') return; // it flies on out of sight; nothing to draw
    if (e.kind === 'burst') {
      const p = at(e.pos);
      const isWater = p.y <= 1.2;
      const isGround = p.y <= 3.5;
      const radiusM = e.killed ? 24 : e.direct ? 18 : 13;
      this.explosions.detonate({
        pos: p, nowS, radiusM, water: isWater, onGround: isGround && !isWater,
        preset: isWater ? 'waterSplash' : isGround ? 'groundBlast' : e.killed ? 'aircraftKill' : 'airburst',
        smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
      });
    } else if (e.kind === 'miss' && e.reason !== 'hit the ground') {
      // Mid-air self-destruct detonation
      const p = at(e.pos);
      this.explosions.detonate({
        pos: p, nowS, radiusM: 11, water: false, onGround: false, preset: 'airburst',
        smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
      });
    } else if (e.kind === 'miss') {
      // Missile slammed into terrain or sea
      const p = at(e.pos);
      const isWater = p.y <= 1.2;
      this.explosions.detonate({
        pos: p, nowS, radiusM: 15, water: isWater, onGround: !isWater, preset: isWater ? 'waterSplash' : 'groundBlast',
        smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
      });
    } else if (e.kind === 'hit') {
      // A round hits an aircraft: a flash and sparks (the harder the hit the bigger).
      this.damageView.hit(at(e.pos), nowS, e.points / 40, e.destroyedNow, e.fireNow);
    } else if (e.kind === 'kill') {
      // An aircraft blows up where it is. (One that is out of control and reaches the ground gets its crash instead.)
      if (e.cause.includes('hit the ground')) return;
      const where = e.targetId === PLAYER ? this.playerAt : this.drawn.get(e.targetId)?.root.position;
      if (where) {
        const scale = e.targetId === PLAYER ? 20 : 26;
        this.explosions.detonate({
          pos: where.clone(), nowS, radiusM: scale, water: false, onGround: false, preset: 'aircraftKill',
          smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
        });
      }
    } else if (e.kind === 'crash') {
      const p = at(e.pos);
      const isWater = p.y <= 1.2;
      this.explosions.detonate({
        pos: p, nowS, radiusM: 32, water: isWater, onGround: !isWater, preset: isWater ? 'waterSplash' : 'groundBlast',
        smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
      });
    } else if (e.kind === 'samLaunch' || e.kind === 'natoSamLaunch') {
      // Documentary Cold War SAM booster blast & dust/propellant ignition column at the launcher tube
      const p = at(e.pos);
      this.glow.add(p, nowS, 0.35, 9, 0.9, 0, 5, 0);
      this.smoke.add(p, nowS, 6.5, 11, 0.85, 0, 8, 0);
      this.vapour.add(p, nowS, 4.5, 8, 0.78, 0, 12, 0);
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        this.sparks.add(p, nowS, 0.45, 0.7, 0.9, Math.cos(ang) * 18, 6 + (i % 3) * 4, Math.sin(ang) * 18);
      }
    } else if (e.kind === 'samHit' || e.kind === 'natoSamHit') {
      const p = at(e.pos);
      this.explosions.detonate({
        pos: p, nowS, radiusM: 22, water: false, onGround: false, preset: 'airburst',
        smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
      });
    } else if (e.kind === 'samMiss') {
      if (e.reason === 'target destroyed') return;
      const p = at(e.pos);
      if (e.defect === 'ignition') {
        this.vapour.add(p, nowS, 3.0, 4.5, 0.7, 0, -4, 0);
        return;
      }
      const isWater = p.y <= 1.2;
      const isGround = e.reason.includes('impacted terrain') || p.y <= 3.5;
      this.explosions.detonate({
        pos: p,
        nowS,
        radiusM: isWater || isGround ? 15 : 12,
        water: isWater,
        onGround: isGround && !isWater,
        preset: isWater ? 'waterSplash' : isGround ? 'groundBlast' : 'airburst',
        smoke: this.smoke,
        vapour: this.vapour,
        glow: this.glow,
        pyro: this.smoke,
        sparks: this.sparks,
      });
    }
  }
}
