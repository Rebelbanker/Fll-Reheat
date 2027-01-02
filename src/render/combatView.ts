import {
  AdditiveBlending, ConeGeometry, type DirectionalLight, Group, InstancedBufferAttribute, Mesh, MeshStandardMaterial, type Object3D,
  type PerspectiveCamera, Quaternion, Sprite, type Texture, Vector3,
} from 'three';
import { PointsNodeMaterial } from 'three/webgpu';
import {
  abs, cameraViewMatrix, clamp, Discard, dot, exp, float, Fn, instancedBufferAttribute, length, max, mix,
  select, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { joinParts } from './joinParts';
import { atmoUniforms, planetCurvatureDropM } from './tsl/atmosphereNodes';
import { srgbToLinearNode } from './tsl/noiseNodes';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { loadBinary } from '../data/binary';
import { PLAYER, SIM_DT, partLevel, type DamagePart, type DamageSpec, type DamageState, flareHeat, qRotate, registeredAircraftSpec, type CombatEvent, type CombatTarget, type CrashDebrisPiece, type Engagement, type FlakBurstEvent, type Jumper, type NavalProjectile, type Quat, type Strike, type Vec3, type WeaponSpec } from '../sim';
import { CrewEscapeView } from './crewEscapeView';
import { ExplosionManager, createRocketMotorPlume, type RocketMotorMesh } from './explosionFx';
import { velocityAttitude } from '../sim/combat/engagement';
import { modelOrientation, toThree, toThreeAt } from './frames';
import { makeAim9L, makeHeavyMissileMesh } from './sidewinder';
import { cloneWeaponModel, weaponFileModel } from './weaponModels';
import { SAM_BODY, motorLook } from './missileMotors';
import { StrikeView } from './strikeView';
import { DamageView } from './damageView';
import { buildSimpleAircraftMesh } from './models/aircraftMeshes';
import { MissileTrailSystem } from './missileTrail';
import { loadUnitModel, makeUnitModel, type UnitModel, unitModelIds, unitModelSizeM } from './unitModels';
import { AIRCRAFT_LOD, chooseUnitTier, dotRangeM, makeLowMesh, objectSizeM, pixelsAcross, type UnitLodTier } from './unitLod';
import { AirFires, type AirFireKind } from './airFires';
import type { SmokeWind } from './smokeWind';
import type { WreckFire, WreckFires } from './wreckFires';
import { BlastPictures } from './blastPictures';
import { SparkStreakPool, VolumetricPuffPool } from './volumetricPuffs';

// What the engagement looks like (build W3 + documentary DCS VFX upgrade):
//  - Instanced 3D-sunlit volumetric pyroclastic billows & soot clouds (VolumetricPuffPool)
//  - Continuous camera-aligned triangle-strip missile smoke ribbons (MissileTrailSystem)
//  - Velocity-stretched ballistic shrapnel & spark streaks (SparkStreakPool)
//  - Volumetric Mach-diamond rocket motor & AI afterburner plumes (createRocketMotorPlume)

const FLARE_MAX = 96;

/** About how long an aircraft is, from the boxes of its parts. */
const lengths = new WeakMap<DamageSpec, number>();
function lengthOf(spec: DamageSpec): number {
  let l = lengths.get(spec);
  if (l === undefined) {
    const x = spec.parts.flatMap((p) => [p.box[0][0], p.box[1][0]]);
    lengths.set(spec, (l = Math.min(60, Math.max(8, Math.max(...x) - Math.min(...x)))));
  }
  return l;
}

/** Burning flares and tracers: instanced Sprites with PointsNodeMaterial (WebGPU & WebGL2). */
class FlareCores {
  readonly points: Sprite;
  private readonly pos = new Float32Array(FLARE_MAX * 3);
  private readonly size = new Float32Array(FLARE_MAX);
  private readonly posAttr: InstancedBufferAttribute;
  private readonly sizeAttr: InstancedBufferAttribute;
  private readonly uPxScale = uniform(600);
  private readonly mat: PointsNodeMaterial;

  constructor() {
    this.posAttr = new InstancedBufferAttribute(this.pos, 3);
    this.sizeAttr = new InstancedBufferAttribute(this.size, 1);
    const aPos = vec3(instancedBufferAttribute(this.posAttr));
    const aSize0 = float(instancedBufferAttribute(this.sizeAttr));

    this.mat = new PointsNodeMaterial({
      sizeAttenuation: false,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: AdditiveBlending,
    });
    this.mat.positionNode = aPos;
    this.mat.sizeNode = Fn(() => {
      const mv = cameraViewMatrix.mul(vec4(aPos, 1.0));
      const rawPx = aSize0.mul(this.uPxScale).div(max(mv.z.negate(), 1.0));
      const px = select(aSize0.greaterThan(0.0), clamp(max(rawPx, 5.0), 0.0, 128.0), float(0.0));
      return vec2(px);
    })();
    this.mat.fragmentNode = Fn(() => {
      const c = uv().sub(0.5);
      const d = dot(c, c).mul(4.0);
      Discard(d.greaterThan(1.0).or(aSize0.lessThanEqual(0.0)));
      const core = exp(d.mul(-10.0));
      const halo = exp(d.mul(-2.4)).mul(0.55);
      const hStreak = exp(abs(c.y).mul(-28.0)).mul(exp(abs(c.x).mul(-4.5))).mul(0.72);
      const vStreak = exp(abs(c.x).mul(-32.0)).mul(exp(abs(c.y).mul(-9.0))).mul(0.34);
      const glint = hStreak.add(vStreak).mul(float(1.0).sub(smoothstep(0.65, 1.0, d)));
      const col = mix(vec3(1.0, 0.70, 0.34), vec3(1.0, 0.99, 0.94), clamp(core.add(glint.mul(0.45)), 0.0, 1.0));
      const lin = srgbToLinearNode(col).mul(mix(1.0, atmoUniforms.hdrGain.mul(1.35), clamp(core.add(glint.mul(0.6)), 0.0, 1.0)));
      return vec4(lin, clamp(core.add(halo).add(glint), 0.0, 1.0));
    })();

    this.points = new Sprite(this.mat);
    this.points.count = FLARE_MAX;
    this.points.frustumCulled = false;
    this.points.renderOrder = 13;
    // Preserve length import usage
    void length;
  }

  set(items: Array<{ p: Vector3; size: number }>, pxScale: number): void {
    this.size.fill(0);
    items.slice(0, FLARE_MAX).forEach((it, i) => {
      this.pos[i * 3] = it.p.x;
      this.pos[i * 3 + 1] = it.p.y;
      this.pos[i * 3 + 2] = it.p.z;
      this.size[i] = it.size;
    });
    this.uPxScale.value = pxScale;
    this.posAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
  }
}

const DOT_MAX = 128;

/**
 * Far aircraft drawn as dark specks (build U1): what a jet looks like a few km out, fading into the haze with distance.
 * One instanced sprite for all of them, so far aircraft cost one draw call in total.
 */
class AircraftDots {
  readonly points: Sprite;
  private readonly pos = new Float32Array(DOT_MAX * 3);
  private readonly alpha = new Float32Array(DOT_MAX);
  private readonly posAttr: InstancedBufferAttribute;
  private readonly alphaAttr: InstancedBufferAttribute;
  private readonly mat: PointsNodeMaterial;

  constructor() {
    this.posAttr = new InstancedBufferAttribute(this.pos, 3);
    this.alphaAttr = new InstancedBufferAttribute(this.alpha, 1);
    const aPos = vec3(instancedBufferAttribute(this.posAttr));
    const aAlpha = float(instancedBufferAttribute(this.alphaAttr));
    this.mat = new PointsNodeMaterial({ sizeAttenuation: false, transparent: true, depthWrite: false, fog: false });
    this.mat.positionNode = aPos;
    this.mat.sizeNode = vec2(select(aAlpha.greaterThan(0.0), float(2.6), float(0.0)));
    this.mat.fragmentNode = Fn(() => {
      const c = uv().sub(0.5);
      const d = dot(c, c).mul(4.0);
      Discard(d.greaterThan(1.0).or(aAlpha.lessThanEqual(0.0)));
      const edge = float(1.0).sub(smoothstep(0.35, 1.0, d));
      return vec4(srgbToLinearNode(vec3(0.16, 0.17, 0.19)), aAlpha.mul(edge));
    })();
    this.points = new Sprite(this.mat);
    this.points.count = DOT_MAX;
    this.points.frustumCulled = false;
    this.points.renderOrder = 13;
  }

  set(items: ReadonlyArray<{ p: Vector3; alpha: number }>): void {
    this.alpha.fill(0);
    const n = Math.min(items.length, DOT_MAX);
    for (let i = 0; i < n; i++) {
      const it = items[i]!;
      this.pos[i * 3] = it.p.x;
      this.pos[i * 3 + 1] = it.p.y;
      this.pos[i * 3 + 2] = it.p.z;
      this.alpha[i] = it.alpha;
    }
    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }
}

interface TargetDraw {
  root: Group;
  /** The aircraft's own model (drawn up close). */
  full: Object3D | null;
  /** All its parts merged into one mesh (drawn at middle distance); null if it has none. */
  low: Object3D | null;
  /** The Blender model behind `full`, which picks its own version by size. */
  model: UnitModel | null;
  /** Which aircraft it is. */
  kind: string;
  /** Largest dimension (m), for the level choice. */
  sizeM: number;
  tier: UnitLodTier;
  crashedAt: number | null;
  /** Its attitude one simulation step ago (body to world), and whether there is one yet. */
  lastQ: Quat;
  hasLastQ: boolean;
  /** Volumetric Mach-diamond afterburner plumes at each exhaust nozzle. */
  reheatPlumes: RocketMotorMesh[];
  /** Exhaust nozzle positions in body axes [forward, right, down] for the glow. */
  exhaustBody: Array<readonly [number, number, number]>;
}

export class CombatView {
  readonly group = new Group();
  private readonly templates = new Map<string, Object3D>();
  private readonly drawn = new Map<string, TargetDraw>();
  private readonly modelled = new Set(unitModelIds('aircraft'));
  private readonly asked = new Set<string>();
  private readonly missiles = new Map<string, { root: Group; motor: RocketMotorMesh; nozzleZ: number }>();
  private readonly explosions = new ExplosionManager();
  private airFires: AirFires | null = null;
  private readonly smoke = new VolumetricPuffPool(6500, false, 11);
  private readonly glow = new VolumetricPuffPool(1400, true, 12);
  /** Pale puffs (fuel vapour, thin grey smoke, sea spray), drawn under the dark soot layer. */
  private readonly vapour = new VolumetricPuffPool(4500, false, 10);
  private readonly sparks = new SparkStreakPool(720, 13);
  private readonly missileTrails = new MissileTrailSystem();
  private readonly flares = new FlareCores();
  /** Cannon tracers in flight (build D1). */
  private readonly tracers = new FlareCores();
  private readonly dots = new AircraftDots();
  private readonly dotItems: Array<{ p: Vector3; alpha: number }> = [];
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
  private readonly tmpQ = new Quaternion();
  private lastEmit = 0;
  private lastTurn = 0;
  private lastCamX = 0;
  private lastCamZ = 0;

  private curvePos(p: Vector3): Vector3 {
    if (atmoUniforms.curvature.value > 0.5) {
      p.y -= planetCurvatureDropM(p.x - this.lastCamX, p.z - this.lastCamZ, true);
    }
    return p;
  }
  /** The weapons range, bombs in flight and craters (build W1). */
  private readonly strikeView: StrikeView;
  private readonly crewView: CrewEscapeView;
  /** Shared HDR smoke & glow particle sink for theater/battlefield atmosphere effects. */
  readonly effects: {
    glow: (p: Vector3, nowS: number, life: number, size: number, k: number) => void;
    smoke: (p: Vector3, nowS: number, life: number, size: number, shade: number, riseMs?: number) => void;
  };

  constructor(private readonly envMap: Texture | null, private readonly maxAnisotropy: number) {
    const fxSink = {
      glow: (p: Vector3, nowS: number, life: number, size: number, k: number) => this.glow.add(p, nowS, life, size, k),
      smoke: (p: Vector3, nowS: number, life: number, size: number, shade: number, riseMs = 0) => this.smoke.add(p, nowS, life, size, shade, 0, riseMs, 0),
      detonate: (p: Vector3, nowS: number, radiusM: number, water: boolean, onGround: boolean, preset: import('./explosionFx').ExplosionPreset) => {
        this.explosions.detonate({
          pos: p, nowS, radiusM, water, onGround, preset,
          smoke: this.smoke, vapour: this.vapour, glow: this.glow, pyro: this.smoke, sparks: this.sparks,
        });
      },
    };
    this.effects = fxSink;
    this.strikeView = new StrikeView(fxSink);
    this.crewView = new CrewEscapeView(fxSink);
    this.group.add(
      this.vapour.mesh,
      this.smoke.mesh,
      this.missileTrails.group,
      this.glow.mesh,
      this.sparks.mesh,
      this.flares.points,
      this.tracers.points,
      this.dots.points,
      this.explosions.group,
      this.strikeView.group,
      this.crewView.group,
    );
  }

  /** Loads the baked explosions (ADR-100). Until they are there, or if they cannot be read, explosions are drawn with puffs. */
  async loadBlastPictures(half: boolean): Promise<void> {
    const pictures = await BlastPictures.load(half);
    if (!pictures) return;
    pictures.wind = this.smoke.wind;
    this.group.add(pictures.mesh);
    this.explosions.pictures = pictures;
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
    const fires = this.airFires;
    this.explosions.syncCrashDebris(pieces, nowS, this.smoke, this.glow, fires && ((id, p, at) => fires.burn(`debris${id}`, 'part', 4 + 2 * p.scale[0], at, Math.hypot(p.vel.x, p.vel.y, p.vel.z))));
  }

  /** Clear all rendered 3D crash debris (called on sortie restart). */
  clearCrashDebris(): void {
    this.explosions.clearCrashDebris();
  }

  /** Remove a cached target mesh tree and dispose its per-instance plume shader materials. */
  private disposeTargetDraw(d: TargetDraw): void {
    for (const plume of d.reheatPlumes) {
      plume.material.dispose();
      plume.coreMaterial.dispose();
    }
    this.group.remove(d.root);
  }

  /** Remove all cached 3D aircraft meshes so a restarted sortie rebuilds fresh target nodes cleanly. */
  resetTargets(): void {
    for (const d of this.drawn.values()) {
      this.disposeTargetDraw(d);
    }
    this.drawn.clear();
    this.airFires?.clear();
  }

  /** Draw this strike system's range (called again whenever the flight restarts). */
  setStrike(strike: Strike): void {
    this.strikeView.setStrike(strike);
    this.resetTargets();
  }

  /** Loads the flames of burning aircraft (airFires.ts). Until they are there, or if they cannot be read, glowing puffs are drawn. */
  async loadAirFires(wind: SmokeWind): Promise<void> {
    const fires = await AirFires.load(wind);
    if (!fires) return;
    this.group.add(fires.group);
    this.airFires = fires;
    this.damageView.strips = true;
  }

  /** Every burning part of one aircraft: an engine fire is small, a fuel fire larger, and both grow with the aircraft. */
  private burnParts(owner: string, spec: DamageSpec, st: DamageState, anchor: (p: DamagePart, out: Vector3) => Vector3, speed: number): void {
    for (const part of spec.parts) {
      if (partLevel(st, part.id) !== 'burning') continue;
      const kind: AirFireKind = part.kind === 'engine' ? 'engine' : part.kind === 'fuel' ? 'fuel' : 'part';
      this.airFires!.burn(`${owner}:${part.id}`, kind, lengthOf(spec), anchor(part, this.tmp), speed);
    }
  }

  /** Draws the burning aircraft, after everything that burns has said so. */
  updateAirFires(dt: number, camera: PerspectiveCamera, viewportPx: number): AirFires | null {
    this.airFires?.update(dt, camera, viewportPx / (2 * Math.tan((camera.fov * Math.PI) / 360)));
    return this.airFires;
  }

  /** Flames as pictures on what this flight sets alight (wreckFires.ts); null: glowing puffs. */
  setFlames(flames: WreckFires | null): void {
    this.strikeView.flames = flames;
  }

  lightFires(fires: readonly WreckFire[], nowS: number): void {
    this.explosions.lightFires(fires, nowS);
  }

  private groundAt: ((x: number, y: number) => number) | null = null;

  /** The wind that carries all smoke and missile trails. */
  setSmokeWind(wind: SmokeWind, groundAt: (x: number, y: number) => number): void {
    this.smoke.wind = this.vapour.wind = this.missileTrails.wind = wind;
    if (this.explosions.pictures) this.explosions.pictures.wind = wind;
    this.groundAt = groundAt;
    this.strikeView.setSmokeWind(wind, groundAt);
  }

  setDrawnLift(fn: (x: number, y: number) => number): void {
    this.strikeView.setDrawnLift(fn);
  }

  setRunwayTop(fn: (x: number, y: number) => number | null): void {
    this.strikeView.setRunwayTop(fn);
  }

  /** Provide the terrain elevation sampler for ground vehicle pitch/roll slope conformation. */
  setGroundAt(fn: ((x: number, y: number) => number) | null): void {
    this.strikeView.setGroundAt(fn);
  }

  /** The ground as it is drawn, for the craters that lie on it. */
  setDrawnGround(fn: (x: number, y: number) => number): void {
    this.strikeView.setDrawnGround(fn);
  }

  /** Update Soviet warship AAA/CIWS tracers and proximity-fuzed flak bursts. */
  updateNavalFire(projectiles: ReadonlyArray<NavalProjectile>, bursts: ReadonlyArray<FlakBurstEvent>, nowS: number): void {
    this.strikeView.updateNavalFire(projectiles, bursts, nowS);
  }

  /** Draw everybody who has left an aircraft: the player's crew and the others. Call it after `update`. */
  updateCrews(jumpers: ReadonlyArray<Jumper>, camera: PerspectiveCamera, sun: DirectionalLight | null, groundAt: (x: number, y: number) => number, nowS: number): void {
    this.crewView.update(jumpers, camera, nowS, sun, groundAt, (p) => this.curvePos(p));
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
    let full: Object3D | null = null;
    const model = tpl ? null : makeUnitModel('aircraft', t.data.id);
    if (!tpl && !model && !this.asked.has(t.data.id) && this.modelled.has(t.data.id)) {
      // Its model has not been read yet: the plain shape is drawn until then.
      this.asked.add(t.data.id);
      void loadUnitModel('aircraft', t.data.id).then((f) => {
        if (!f) return;
        for (const [id, d0] of this.drawn) if (d0.kind === t.data.id) { this.disposeTargetDraw(d0); this.drawn.delete(id); }
      });
    }
    if (model) {
      full = model.group;
      root.add(full);
    } else if (tpl) {
      full = tpl.clone();
      root.add(full);
    } else {
      const simple = buildSimpleAircraftMesh(t.data.id);
      if (simple) {
        full = simple.group;
        joinParts(full);
        root.add(full);
      } else {
        // No model of its own (the drone): an orange dart the size of the target.
        const dart = new Mesh(new ConeGeometry(0.8, 7, 8), new MeshStandardMaterial({ color: '#ff8a1f', roughness: 0.6 }));
        dart.rotation.x = -Math.PI / 2;
        root.add(dart);
      }
    }
    this.group.add(root);
    // Distance levels (build U1): one merged mesh of the same model for middle distance, made once per aircraft kind.
    const low = full && !model ? makeLowMesh(`aircraft:${t.data.id}:${tpl ? 'model' : 'simple'}`, full) : null;
    if (low) root.add(low);
    const sizeM = model ? unitModelSizeM(model) : full ? objectSizeM(full) : 8;
    // Attach additive supersonic afterburner reheat cones at each engine exhaust nozzle (body [fwd, right, down] -> model [right, -down, -fwd])
    const tSpec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    const nozzles = model?.at('at_nozzle') ?? [];
    const exhaustBody: Array<readonly [number, number, number]> = nozzles.length > 0
      ? nozzles.map((n) => [-n.at.z, n.at.x, -n.at.y] as const)
      : t.data.enginesM && t.data.enginesM.length > 0
        ? t.data.enginesM
        : tSpec?.visual?.exhaustM && tSpec.visual.exhaustM.length > 0
          ? tSpec.visual.exhaustM
          : (tSpec?.propulsion.engineCount ?? 2) === 1
            ? [[-7.2, 0, 0.1]]
            : [[-8.2, -0.75, 0.1], [-8.2, 0.75, 0.1]];
    const reheatPlumes: RocketMotorMesh[] = [];
    const isHostile = t.team === 'red';
    for (const [i, noz] of exhaustBody.entries()) {
      // The flame fills the nozzle it comes from, and a wider one is longer.
      const r = (nozzles[i]?.radius ?? 0.49) * 0.9;
      const plume = createRocketMotorPlume(r, 4.8 * (r / 0.44), -noz[0], isHostile);
      plume.group.position.set(noz[1], -noz[2], -noz[0]);
      plume.group.visible = false;
      root.add(plume.group);
      reheatPlumes.push(plume);
    }
    d = { root, full, low, model, kind: t.data.id, sizeM, tier: 'full', crashedAt: null, lastQ: { ...t.entity.q }, hasLastQ: false, reheatPlumes, exhaustBody };
    this.drawn.set(t.id, d);
    return d;
  }

  /** The smoke and flames a falling wreck leaves (drawn at `p`, three.js axes); called every frame, it lays a puff about every 0.05 s. */
  wreckTrail(p: Vector3, nowS: number, speed: number, sizeM: number): void {
    if (this.airFires) {
      this.airFires.burn('crash', 'wreck', sizeM, p, speed);
      return;
    }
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
    toThree({ x: e.pos.x + w.x + e.vel.x * ahead, y: e.pos.y + w.y + e.vel.y * ahead, z: e.pos.z + w.z + e.vel.z * ahead }, out);
    return this.curvePos(out);
  }

  /** Call before every simulation step: keeps each aircraft's attitude, so that it can be drawn turning smoothly to the next one. */
  rememberAttitudes(eng: Engagement): void {
    for (const t of eng.targets) {
      const d = this.drawn.get(t.id);
      if (!d) continue;
      Object.assign(d.lastQ, t.entity.q);
      d.hasLastQ = true;
    }
  }

  /**
   * Draw the engagement as it stands. `ahead` (seconds, usually a little negative) moves things along their velocity to the moment being
   * drawn, the same way the player's jet is drawn between two simulation steps.
   */
  update(eng: Engagement, camera: PerspectiveCamera, viewportPx: number, ahead: number, nowS: number): void {
    this.lastCamX = camera.position.x;
    this.lastCamZ = camera.position.z;
    const pxScale = viewportPx / (2 * Math.tan((camera.fov * Math.PI) / 360));
    const emit = nowS - this.lastEmit > 0.05;
    if (emit) this.lastEmit = nowS;
    const turnS = Math.min(0.1, Math.max(0, nowS - this.lastTurn));
    this.lastTurn = nowS;
    // Targets.
    const liveTargets = new Set<string>();
    this.dotItems.length = 0;
    for (const t of eng.targets) {
      liveTargets.add(t.id);
      const d = this.targetRoot(t);
      if (t.down || t.landed) {
        if (d.crashedAt === null) d.crashedAt = nowS;
        d.root.visible = false;
        continue;
      }
      d.crashedAt = null;
      d.root.visible = true;
      const e = t.entity;
      toThreeAt(e.pos, e.vel, ahead, d.root.position);
      this.curvePos(d.root.position);
      // Distance level: full model, merged low mesh, a dot, or nothing (it is still simulated and sensed either way).
      const distM = d.root.position.distanceTo(camera.position);
      d.tier = chooseUnitTier(d.tier, pixelsAcross(d.sizeM, distM, pxScale), distM, d.sizeM, AIRCRAFT_LOD);
      if (d.tier === 'low' && !d.low && !d.model) d.tier = 'full';
      if (d.model) {
        d.model.showAt(pixelsAcross(d.sizeM, distM, pxScale));
        d.model.turn(turnS);
        // Wheels away in flight; down when slow and near the ground (on approach or just off the runway) and always on it. Helicopters cruise low and slow.
        const agl = this.groundAt ? e.pos.z - Math.max(0, this.groundAt(e.pos.x, e.pos.y)) : 1e4, v = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
        d.model.setGear((agl < 8 && v < 130) || (d.model.rotary ? agl < 60 && v < 25 : agl < 300 && v < 95));
        d.model.setSweep(Math.min(1, Math.max(0, (Math.hypot(e.vel.x, e.vel.y, e.vel.z) - 210) / 130)));
      }
      if (d.full) d.full.visible = d.tier === 'full' || (d.model !== null && d.tier === 'low');
      if (d.low) d.low.visible = d.tier === 'low';
      if (d.tier === 'dot' || d.tier === 'hidden') {
        d.root.visible = false;
        if (d.tier === 'dot') {
          const reach = dotRangeM(d.sizeM, AIRCRAFT_LOD);
          const fade = Math.min(1, Math.max(0, (reach - distM) / (reach * 0.35)));
          this.dotItems.push({ p: d.root.position.clone(), alpha: 0.85 * fade });
        }
      }
      modelOrientation(e.q, d.root.quaternion);
      // It turns between the steps too: a fast roll is 2 degrees or more a step.
      if (d.hasLastQ && ahead < 0) d.root.quaternion.slerp(modelOrientation(d.lastQ, this.tmpQ), Math.min(1, -ahead / SIM_DT));

      // Supersonic volumetric Mach-diamond afterburner reheat plumes (engine smoke: app/trailMakers.ts).
      const reheat = !t.fall ? Math.max(0, Math.min(1, e.engine?.reheat ?? 0)) : 0;
      const reheatOn = reheat > 0.15;
      for (const plume of d.reheatPlumes) {
        plume.update(nowS, reheatOn);
        if (reheatOn) {
          plume.group.scale.z *= 0.65 + 0.52 * reheat;
        }
      }
      if (emit && !t.fall) {
        if (reheatOn && distM > 800) { // near by the flames themselves are seen; a puff would hang in the air behind the aircraft
          for (const noz of d.exhaustBody) {
            this.bodyPoint(t, [noz[0] - 1.4, noz[1], noz[2]], ahead, this.tmp);
            this.glow.add(this.tmp, nowS, 0.14, 4.4 + 2.6 * reheat, 0.75 + 0.25 * Math.random());
          }
        }
      }

      if (this.airFires && t.data.damage) {
        const v = Math.hypot(e.vel.x, e.vel.y, e.vel.z);
        if (t.fall) this.airFires.burn(t.id, 'wreck', lengthOf(t.data.damage), this.bodyPoint(t, [0, 0, 0], ahead, this.tmp), v);
        else if (t.damage) this.burnParts(t.id, t.data.damage, t.damage, (part, out) => this.bodyPoint(t, this.anchorOf(t.data.damage!.parts, part, t.data.enginesM), ahead, out), v);
      }
      if (!emit || !t.damage || !t.data.damage) continue;
      // What its damage looks like (build D1): smoke by how hurt each part is, fire, fuel vapour; a falling wreck trails both.
      this.damageView.emitParts(t.id, t.data.damage, t.damage, (part, out) => this.bodyPoint(t, this.anchorOf(t.data.damage!.parts, part, t.data.enginesM), ahead, out), nowS);
      if (t.data.gun && t.gun?.firing) this.glow.add(this.bodyPoint(t, t.data.gun.muzzleM, ahead, this.tmp), nowS, 0.08, 3.5, 0.9);
      if (t.fall && !this.airFires) {
        this.bodyPoint(t, [0, 0, 0], ahead, this.tmp);
        this.smoke.add(this.tmp, nowS, 12, 14, 0.1);
        this.glow.add(this.tmp, nowS, 0.4, 9, Math.random());
      }
    }
    // The player's jet: the same smoke and fire from its own hurt parts, and cannon tracers in the air.
    const pose = eng.playerPose;
    this.playerAt.copy(toThree(pose.pos, this.tmp2));
    if ((emit || this.airFires) && eng.playerSpec && eng.playerDamage && eng.playerWasHit && !eng.playerDamage.destroyed) {
      const spec = eng.playerSpec;
      const mine = (part: { box: [readonly [number, number, number], readonly [number, number, number]] }, out: Vector3): Vector3 => {
        const c = [(part.box[0][0] + part.box[1][0]) / 2, (part.box[0][1] + part.box[1][1]) / 2, (part.box[0][2] + part.box[1][2]) / 2] as const;
        const w = qRotate(pose.q, { x: c[0], y: c[1], z: c[2] });
        return toThree({ x: pose.pos.x + w.x + pose.vel.x * ahead, y: pose.pos.y + w.y + pose.vel.y * ahead, z: pose.pos.z + w.z + pose.vel.z * ahead }, out);
      };
      if (this.airFires) this.burnParts(PLAYER, spec, eng.playerDamage, mine, Math.hypot(pose.vel.x, pose.vel.y, pose.vel.z));
      if (emit) this.damageView.emitParts(PLAYER, spec, eng.playerDamage, mine, nowS);
    }
    const tr: Array<{ p: Vector3; size: number }> = [];
    for (const sh of eng.shells) {
      if (!sh.tracer || tr.length >= 120) continue;
      tr.push({ p: toThree({ x: sh.pos.x + sh.vel.x * ahead, y: sh.pos.y + sh.vel.y * ahead, z: sh.pos.z + sh.vel.z * ahead }, new Vector3()), size: sh.rocketWarhead ? 1.15 : 0.5 });
    }
    this.tracers.set(tr, pxScale);
    this.dots.set(this.dotItems);
    // Missiles (player, RAF escort & Soviet A/A + A/G missiles + SAMs): PBR airframe, volumetric Mach-diamond rocket motor plume,
    // blazing HDR nozzle star core, and continuous turbulent curling 1980s solid-propellant smoke ribbons!
    for (const [id, d] of this.drawn) {
      if (liveTargets.has(id)) continue;
      this.disposeTargetDraw(d);
      this.drawn.delete(id);
    }
    // Missiles in flight: rocket plume plus a trail behind it (tacked onto the smoke for a few seconds).
    const live = new Set<string>();
    const cores: Array<{ p: Vector3; size: number }> = [];
    const drawMissileList: Array<{
      id: string;
      weapon?: WeaponSpec;
      model?: string;
      lengthM?: number;
      diameterM?: number;
      coldPopUp?: boolean;
      st: { pos: Vec3; vel: Vec3; motorOn: boolean; t: number; speedMs: number };
      hostile: boolean;
    }> = [
      ...eng.missiles.map((m) => ({ id: m.id, weapon: m.weapon, lengthM: m.weapon.physical.lengthM, st: m.st, hostile: m.team === 'red' })),
      ...[...eng.samDefense.missiles, ...eng.samDefense.friendlyMissiles].map((m, i) => ({
        id: m.id,
        lengthM: m.spec.lengthM,
        model: m.spec.looks?.model,
        diameterM: m.spec.diameterM,
        coldPopUp: Boolean(m.coldLaunchS && m.coldLaunchS > 0),
        st: m.st,
        hostile: i < eng.samDefense.missiles.length,
      })),
    ];
    for (const m of drawMissileList) {
      live.add(m.id);
      const look = motorLook(m.weapon);
      let d = this.missiles.get(m.id);
      if (!d) {
        const root = new Group();
        const custom = m.weapon ? cloneWeaponModel(m.weapon.id, m.weapon.looks?.shape, m.lengthM, true) : m.model ? weaponFileModel('sams', m.model, true) : null;
        const plain = m.weapon ? look.body : SAM_BODY;
        let lenM = m.lengthM ?? plain?.lengthM ?? 2.87;
        if (custom) {
          root.add(custom);
        } else if (plain) {
          root.add(makeHeavyMissileMesh(lenM, m.diameterM ?? plain.diameterM, m.hostile));
        } else {
          const body = makeAim9L();
          body.rotation.y = Math.PI / 2; // its nose along local +x -> model -z (forward)
          root.add(body);
          lenM = 2.87;
        }
        joinParts(root);
        const nozzleZ = lenM * 0.5;
        const motor = createRocketMotorPlume(look.flame.radiusM, look.flame.lengthM, nozzleZ, m.hostile);
        root.add(motor.group);
        this.group.add(root);
        d = { root, motor, nozzleZ };
        this.missiles.set(m.id, d);
      }
      const p = m.st.pos;
      const v = m.st.vel;
      toThreeAt(p, v, ahead, d.root.position);
      this.curvePos(d.root.position);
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
        cores.push({ p: nozzlePos.clone(), size: look.coreM * (0.9 + 0.2 * Math.random()) });
        if (emit) {
          this.glow.add(
            this.tmp2.set(nozzlePos.x + aftX * 1.3, nozzlePos.y + aftY * 1.3, nozzlePos.z + aftZ * 1.3),
            nowS,
            look.glow.lifeS,
            look.glow.sizeM,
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
          lifeS: look.trail.lifeS,
          width0M: look.trail.widthM,
          growRate: look.trail.growRate,
          sampleStepM: m.st.motorOn ? look.trail.sampleStepM : 9.0,
          coastCutoffS: look.trail.coastS,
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
    this.explosions.pictures?.update(nowS, camera);
    this.strikeView.update(nowS, ahead, this.lastCamX, this.lastCamZ, { pos: camera.position, pxScale });
    this.missileTrails.update(nowS);
    this.smoke.update(nowS);
    this.vapour.update(nowS);
    this.glow.update(nowS);
    this.sparks.update(nowS);
  }

  /** Bursts, misses and crashes: documentary DCS shock-rings, dynamic blast flashes, black-body pyroclastic clouds & spark streaks. */
  onEvent(e: CombatEvent, nowS: number): void {
    this.strikeView.onEvent(e, nowS);
    const at = (p: Vec3) => this.curvePos(toThree(p, new Vector3()));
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
    } else if (e.kind === 'aiCasAttack' && !e.physicalOrdnance) {
      const p = at(e.impactPos);
      this.explosions.detonate({
        pos: p,
        nowS,
        radiusM: e.destroyedNow ? 24 : 15,
        water: false,
        onGround: true,
        preset: 'groundBlast',
        smoke: this.smoke,
        vapour: this.vapour,
        glow: this.glow,
        pyro: this.smoke,
        sparks: this.sparks,
      });
    }
  }
}
