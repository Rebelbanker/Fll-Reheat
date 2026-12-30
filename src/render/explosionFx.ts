import {
  AdditiveBlending, BoxGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, PointLight,
  SphereGeometry, Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, clamp, Discard, dot, exp, float, Fn, max, mix, normalView, positionView, pow, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import type { CrashDebrisPiece } from '../sim';
import type { BlastPictures } from './blastPictures';
import { toThree } from './frames';
import { armorMaps } from './pbrTextures';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { vnoise2Node } from './tsl/noiseNodes';

// Reusable high-craft combat & crash VFX:
//  1. Procedural GLSL supersonic rocket-motor exhaust plume (Mach shock cells + turbulent outer envelope + HDR core)
//  2. Expanding Fresnel shockwave / condensation blast shells
//  3. Transient dynamic blast PointLight pool (illuminates aircraft, terrain & ships on detonation)
//  4. Physical 3D scorched tumbling aircraft crash debris meshes synchronized to CrashSequence

export interface VelocityPuffEmitter {
  add(p: Vector3, now: number, life: number, size: number, shade: number, vx?: number, vy?: number, vz?: number): void;
}

export interface PyroPuffEmitter {
  addPyro(
    p: Vector3,
    now: number,
    life: number,
    size: number,
    shade: number,
    temp0: number,
    coolRate: number,
    growRate: number,
    vx?: number,
    vy?: number,
    vz?: number,
  ): void;
}

export interface SparkEmitter {
  add(p: Vector3, now: number, life: number, widthM: number, lenScale: number, vx: number, vy: number, vz: number): void;
}

export type ExplosionPreset = 'airburst' | 'aircraftKill' | 'groundBlast' | 'waterSplash' | 'shipCookoff';

const ROCKET_PLUME_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}`;

// CylinderGeometry UV.y runs 0 (aft tip) to 1 (nozzle exit) after rotation; we map axial t = 0 at nozzle -> 1 at tail tip.
const ROCKET_PLUME_FRAG = /* glsl */ `
uniform float uTime;
uniform float uHdrGain;
uniform vec3 uCoreCol;
uniform vec3 uOuterCol;
uniform float uSeed;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewPos;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  float t = 1.0 - vUv.y; // 0 right at nozzle exit, 1 at aft plume tip
  vec3 N = normalize(vNormalV);
  vec3 V = normalize(vViewPos);
  // Soft cylindrical volume thickness: brightest along centerline, smooth feathered edge (never looks like a hard polygon cone!)
  float rim = pow(abs(dot(N, V)), 1.35);
  // High-frequency supersonic exhaust turbulence rushing aft
  float flow = n2(vec2(vUv.x * 6.0 + uSeed, t * 8.5 - uTime * 36.0)) * 0.65
             + n2(vec2(vUv.x * 14.0, t * 18.0 - uTime * 62.0)) * 0.35;
  // Supersonic Mach shock diamonds pulsing down the first 60% of the plume
  float diamondWave = pow(max(0.0, sin(t * 28.0 - uTime * 22.0 + uSeed)), 4.0);
  float diamonds = diamondWave * exp(-t * 3.4) * smoothstep(0.0, 0.06, t);
  // Axial decay: intense white-hot throat at nozzle, ragged flickering flame tail
  float axial = smoothstep(0.0, 0.05, t) * pow(max(1.0 - t, 0.0), 1.35);
  float edgeBreak = mix(1.0, 0.45 + 0.95 * flow, smoothstep(0.18, 0.9, t));
  float intensity = (axial * rim * edgeBreak + diamonds * rim * 0.95);
  if (intensity < 0.01) discard;
  float coreMask = clamp(exp(-t * 3.8) * rim * 1.45 + diamonds * 0.85, 0.0, 1.0);
  vec3 col = mix(uOuterCol, uCoreCol, coreMask);
  float hdr = mix(1.2, uHdrGain * 1.65, coreMask);
  gl_FragColor = vec4(col * hdr, clamp(intensity * 1.25, 0.0, 1.0));
}`;

export interface RocketMotorMesh {
  group: Group;
  material: NodeMaterial;
  coreMaterial: NodeMaterial;
  nozzleOffsetZ: number;
  update(nowS: number, motorOn: boolean): void;
}

/** Build a volumetric multi-shell supersonic solid-rocket motor plume (aft along +z in model space). */
export function createRocketMotorPlume(radiusM: number, lengthM: number, nozzleZ: number, hostile: boolean): RocketMotorMesh {
  const group = new Group();
  group.position.set(0, 0, nozzleZ);

  const seed = Math.random() * 17.3;
  const outerGeo = new CylinderGeometry(radiusM * 0.95, radiusM * 0.14, lengthM, 14, 6, true);
  outerGeo.translate(0, -lengthM * 0.5, 0);
  outerGeo.rotateX(-Math.PI / 2);

  const coreGeo = new CylinderGeometry(radiusM * 0.46, radiusM * 0.06, lengthM * 0.62, 12, 4, true);
  coreGeo.translate(0, -lengthM * 0.31, 0);
  coreGeo.rotateX(-Math.PI / 2);

  const mkMat = (coreCol: Vector3, outerCol: Vector3) => {
    const uTime = uniform(0);
    const uCoreCol = uniform(coreCol);
    const uOuterCol = uniform(outerCol);
    const uSeed = uniform(seed);

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.fog = false;
    mat.blending = AdditiveBlending;
    mat.userData.uTime = uTime;
    mat.fragmentNode = Fn(() => {
      const vUv = uv();
      const t = float(1.0).sub(vUv.y);
      const rim = pow(abs(dot(normalView.normalize(), positionView.negate().normalize())), 1.35);
      const flow = vnoise2Node(vec2(vUv.x.mul(6.0).add(uSeed), t.mul(8.5).sub(uTime.mul(36.0)))).mul(0.65)
        .add(vnoise2Node(vec2(vUv.x.mul(14.0), t.mul(18.0).sub(uTime.mul(62.0)))).mul(0.35));
      const diamondWave = pow(max(0.0, sin(t.mul(28.0).sub(uTime.mul(22.0)).add(uSeed))), 4.0);
      const diamonds = diamondWave.mul(exp(t.mul(-3.4))).mul(smoothstep(0.0, 0.06, t));
      const axial = smoothstep(0.0, 0.05, t).mul(pow(max(float(1.0).sub(t), 0.0), 1.35));
      const edgeBreak = mix(1.0, float(0.45).add(flow.mul(0.95)), smoothstep(0.18, 0.9, t));
      const intensity = axial.mul(rim).mul(edgeBreak).add(diamonds.mul(rim).mul(0.95));
      Discard(intensity.lessThan(0.01));
      const coreMask = clamp(exp(t.mul(-3.8)).mul(rim).mul(1.45).add(diamonds.mul(0.85)), 0.0, 1.0);
      const col = mix(uOuterCol, uCoreCol, coreMask);
      const hdr = mix(1.2, atmoUniforms.hdrGain.mul(1.65), coreMask);
      return vec4(col.mul(hdr), clamp(intensity.mul(1.25), 0.0, 1.0));
    })();
    return { mat, uTime };
  };

  const outer = mkMat(new Vector3(1.0, 0.96, 0.86), hostile ? new Vector3(1.0, 0.44, 0.10) : new Vector3(1.0, 0.58, 0.18));
  const core = mkMat(new Vector3(1.0, 0.99, 0.96), new Vector3(1.0, 0.86, 0.52));

  const outerMesh = new Mesh(outerGeo, outer.mat);
  const coreMesh = new Mesh(coreGeo, core.mat);
  outerMesh.renderOrder = 13;
  coreMesh.renderOrder = 14;
  group.add(outerMesh, coreMesh);

  return {
    group,
    material: outer.mat,
    coreMaterial: core.mat,
    nozzleOffsetZ: nozzleZ,
    update(nowS: number, motorOn: boolean): void {
      group.visible = motorOn;
      if (!motorOn) return;
      outer.uTime.value = nowS;
      core.uTime.value = nowS + 0.37;
      const pulse = 0.90 + 0.24 * Math.sin(nowS * 67 + seed) * Math.cos(nowS * 41);
      group.scale.set(0.92 + 0.14 * pulse, 0.92 + 0.14 * pulse, 0.86 + 0.28 * pulse);
    },
  };
}

interface ActiveShockwave {
  mesh: Mesh;
  mat: NodeMaterial;
  uAlpha: ReturnType<typeof uniform<number>>;
  bornS: number;
  lifeS: number;
  maxRadiusM: number;
}

interface ActiveBlastLight {
  light: PointLight;
  active: boolean;
  bornS: number;
  lifeS: number;
  peakIntensity: number;
}

interface DebrisDraw {
  mesh: Mesh;
  lastTrailS: number;
}

const CHAR_MAT = new MeshStandardMaterial({
  color: '#252628',
  roughness: 0.86,
  metalness: 0.32,
  bumpMap: armorMaps().bumpMap,
  bumpScale: 0.04,
});
const SCORCH_METAL_MAT = new MeshStandardMaterial({
  color: '#4f4a45',
  roughness: 0.52,
  metalness: 0.68,
  bumpMap: armorMaps().bumpMap,
  bumpScale: 0.03,
});
const SHOCK_GEO = new SphereGeometry(1, 24, 16);

export class ExplosionManager {
  readonly group = new Group();
  /** The baked explosions (blastPictures.ts); null while they load and where the graphics chip cannot read them: puffs do the work then. */
  pictures: BlastPictures | null = null;
  private readonly shocks: ActiveShockwave[] = [];
  private readonly lights: ActiveBlastLight[] = [];
  private readonly debrisMeshes = new Map<number, DebrisDraw>();
  private readonly tmp = new Vector3();

  constructor() {
    // Pool of 3 dynamic blast PointLights kept permanently visible=true (parked underground at intensity=0 when idle)
    // so explosions never change active light count -> zero WebGPU shader recompiles mid-flight.
    for (let i = 0; i < 3; i++) {
      const light = new PointLight('#ffaa4c', 0, 220, 1.6);
      light.position.set(0, -99999, 0);
      light.visible = true;
      this.group.add(light);
      this.lights.push({ light, active: false, bornS: -1e9, lifeS: 0.5, peakIntensity: 0 });
    }
  }

  /**
   * Spawn a documentary / DCS-style multi-stage explosive detonation:
   *  - Ultra-brief subtle Wilson condensation shock-shell (no lingering sci-fi sphere)
   *  - Transient high-intensity dynamic flash PointLight
   *  - Crisp initial white-hot optical flash spike
   *  - Boiling black-body cooling pyroclastic soot & fire billows (or legacy glow/smoke fallback)
   *  - Ground-hugging radial dust ring or towering sea-spray geyser
   *  - Velocity-stretched ballistic incandescent spark / shrapnel streaks
   */
  detonate(opts: {
    pos: Vector3;
    nowS: number;
    radiusM: number;
    water?: boolean;
    onGround?: boolean;
    preset?: ExplosionPreset;
    smoke: VelocityPuffEmitter;
    vapour: VelocityPuffEmitter;
    glow: VelocityPuffEmitter;
    pyro?: PyroPuffEmitter;
    sparks?: SparkEmitter;
    flashCores?: Array<{ p: Vector3; size: number }>;
  }): void {
    const { pos, nowS, radiusM: R, water = false, onGround = false, smoke, vapour, glow, pyro, sparks } = opts;
    const preset: ExplosionPreset = opts.preset ?? (water ? 'waterSplash' : onGround ? 'groundBlast' : R <= 18 ? 'airburst' : 'aircraftKill');
    const rnd = (a: number, b: number) => a + (b - a) * Math.random();

    // 1. Ultra-brief subtle Wilson condensation flash-ring (0.12 - 0.22 s)
    const shockAlpha = preset === 'airburst' ? 0.22 : 0.28;
    const uShockAlpha = uniform(shockAlpha);
    const uShockColor = uniform(water ? new Vector3(0.90, 0.96, 1.0) : new Vector3(0.98, 0.95, 0.90));
    const shockMat = new NodeMaterial();
    shockMat.transparent = true;
    shockMat.depthWrite = false;
    shockMat.side = DoubleSide;
    shockMat.fog = false;
    shockMat.blending = AdditiveBlending;
    shockMat.fragmentNode = Fn(() => {
      const fresnel = pow(float(1.0).sub(abs(dot(normalView.normalize(), positionView.negate().normalize()))), 2.6);
      const a = fresnel.mul(uShockAlpha);
      Discard(a.lessThan(0.004));
      return vec4(uShockColor, a);
    })();
    const shockMesh = new Mesh(SHOCK_GEO, shockMat);
    shockMesh.position.copy(pos);
    shockMesh.scale.setScalar(Math.max(1.5, R * 0.25));
    shockMesh.renderOrder = 15;
    this.group.add(shockMesh);
    this.shocks.push({
      mesh: shockMesh,
      mat: shockMat,
      uAlpha: uShockAlpha,
      bornS: nowS,
      lifeS: Math.min(0.22, 0.11 + R * 0.0032),
      maxRadiusM: Math.max(14, R * 2.25),
    });

    // 2. Dynamic flash PointLight illuminating surroundings (never toggle visible)
    let slot = this.lights[0]!;
    for (const l of this.lights) if (l.bornS < slot.bornS) slot = l;
    slot.light.position.set(pos.x, pos.y + Math.max(2, R * 0.25), pos.z);
    slot.light.distance = Math.max(120, R * 14);
    slot.active = true;
    slot.bornS = nowS;
    slot.lifeS = Math.min(0.55, 0.16 + R * 0.01);
    slot.peakIntensity = Math.min(9000, 1400 + R * 180);

    // 3. Crisp brief initial detonation optical flash spike (100 - 160 ms, DCS documentary style)
    const flashLife = preset === 'airburst' ? 0.10 : preset === 'waterSplash' ? 0.11 : 0.16;
    glow.add(pos, nowS, flashLife, R * (preset === 'waterSplash' ? 0.95 : 1.35), 1.0, 0, 2.0, 0);
    glow.add(pos, nowS + 0.02, flashLife * 1.25, R * 0.95, 0.85, 0, 3.0, 0);

    if (this.pictures) {
      const kind = preset === 'waterSplash' ? 'water' : preset === 'groundBlast' ? 'ground' : 'air';
      this.pictures.add(pos, nowS, {
        kind, radiusM: R,
        fire: preset === 'airburst' ? 0.72 : 1,
        shade: kind === 'water' ? 0.94 : kind === 'ground' ? 0.08 : preset === 'airburst' ? 0.26 : 0.035,
      });
    }
    const drawn = this.pictures !== null;

    // 4. Boiling pyroclastic black-body fireball + dense soot cloud
    if (drawn) {
      // The picture has the fire.
    } else if (pyro && preset !== 'waterSplash') {
      const pyroCount = preset === 'airburst'
        ? Math.min(18, Math.max(10, Math.round(R * 0.85)))
        : Math.min(34, Math.max(16, Math.round(R * 1.15)));
      for (let i = 0; i < pyroCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const el = (onGround || preset === 'groundBlast') ? rnd(0.05, 0.95) : rnd(-0.85, 0.95);
        const dist = R * rnd(0.06, 0.56);
        const radSpd = rnd(4, Math.min(22, 6 + R * 0.45));
        this.tmp.set(pos.x + Math.cos(a) * dist, pos.y + el * dist * 0.72 + (onGround ? 1.5 : 0), pos.z + Math.sin(a) * dist);
        const vx = Math.cos(a) * radSpd;
        const vy = (onGround ? Math.abs(el) * radSpd : el * radSpd) + rnd(3.5, 11.5);
        const vz = Math.sin(a) * radSpd;
        const isCore = i < pyroCount * 0.52;
        const temp0 = preset === 'airburst'
          ? (isCore ? rnd(0.65, 1.0) : rnd(0.18, 0.45))
          : preset === 'shipCookoff'
            ? (isCore ? rnd(0.55, 0.92) : rnd(0.08, 0.35))
            : (isCore ? rnd(0.75, 1.15) : rnd(0.15, 0.48));
        const coolRate = preset === 'airburst' ? rnd(5.5, 8.5) : rnd(2.8, 5.2);
        const lifeS = preset === 'airburst' ? rnd(4.5, 8.0) : rnd(9.0, 17.5);
        const size0 = R * (isCore ? rnd(0.36, 0.68) : rnd(0.42, 0.82));
        const shade = preset === 'airburst' ? rnd(0.16, 0.34) : rnd(0.04, 0.16);
        pyro.addPyro(this.tmp, nowS + rnd(0, 0.14), lifeS, size0, shade, temp0, coolRate, rnd(2.2, 3.6), vx, vy, vz);
      }
    } else if (preset !== 'waterSplash') {
      // Fallback path when called from standalone unit tests with mock emitters
      const fireCount = Math.min(28, Math.max(10, Math.round(R * 0.85)));
      for (let i = 0; i < fireCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const el = onGround ? rnd(0.05, 0.95) : rnd(-0.85, 0.95);
        const dist = R * rnd(0.05, 0.52);
        const speed = rnd(4, Math.min(26, 6 + R * 0.55));
        this.tmp.set(pos.x + Math.cos(a) * dist, pos.y + el * dist * 0.75 + (onGround ? 1.5 : 0), pos.z + Math.sin(a) * dist);
        glow.add(
          this.tmp,
          nowS + rnd(0, 0.22),
          rnd(0.45, 1.15),
          R * rnd(0.28, 0.68),
          rnd(0.50, 1.0),
          Math.cos(a) * speed * 0.75,
          (onGround ? Math.abs(el) : el) * speed + rnd(5, 14),
          Math.sin(a) * speed * 0.75,
        );
      }
    }

    // 5. Dense billowing smoke / soot / water mist
    const smokeCount = drawn ? 0 : preset === 'airburst'
      ? Math.min(18, Math.max(10, Math.round(R * 0.8)))
      : Math.min(34, Math.max(14, Math.round(R * 1.1)));
    for (let i = 0; i < smokeCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const el = onGround ? rnd(0.05, 1.0) : rnd(-0.8, 0.95);
      const dist = R * rnd(0.12, 0.78);
      const radSpd = rnd(3, Math.min(18, 4 + R * 0.36));
      this.tmp.set(pos.x + Math.cos(a) * dist, pos.y + el * dist * 0.7 + (onGround ? 1.0 : 0), pos.z + Math.sin(a) * dist);
      const shade = water ? rnd(0.80, 0.96) : preset === 'airburst' ? rnd(0.14, 0.28) : rnd(0.04, 0.18);
      const emitter = water ? vapour : smoke;
      emitter.add(
        this.tmp,
        nowS + rnd(0.03, 0.35),
        rnd(water ? 5.0 : preset === 'airburst' ? 4.5 : 9.0, water ? 9.0 : preset === 'airburst' ? 7.5 : 17.0),
        R * rnd(0.32, 0.76),
        shade,
        Math.cos(a) * radSpd,
        rnd(2.5, 9.5) + (onGround ? 3.5 : 0),
        Math.sin(a) * radSpd,
      );
    }

    // 6. Ground-hugging radial dust/shock ring OR towering sea-spray geyser
    if (drawn) {
      // The picture has the dust and the spray.
    } else if (water || preset === 'waterSplash') {
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2 + rnd(-0.1, 0.1);
        const r = R * rnd(0.1, 0.48);
        this.tmp.set(pos.x + Math.cos(a) * r, pos.y + rnd(0.5, 4.0), pos.z + Math.sin(a) * r);
        vapour.add(this.tmp, nowS + rnd(0, 0.16), rnd(4.5, 7.5), R * rnd(0.35, 0.72), 0.93, Math.cos(a) * rnd(3, 10), rnd(18, 38), Math.sin(a) * rnd(3, 10));
      }
    } else if (onGround || preset === 'groundBlast') {
      for (let i = 0; i < 20; i++) {
        const a = (i / 20) * Math.PI * 2 + rnd(-0.1, 0.1);
        const r = R * rnd(0.35, 0.75);
        this.tmp.set(pos.x + Math.cos(a) * r, pos.y + rnd(0.6, 2.2), pos.z + Math.sin(a) * r);
        const spd = rnd(14, Math.min(38, 16 + R * 0.7));
        smoke.add(this.tmp, nowS + rnd(0.02, 0.12), rnd(5.5, 9.5), R * rnd(0.28, 0.52), rnd(0.24, 0.42), Math.cos(a) * spd, rnd(1.0, 4.0), Math.sin(a) * spd);
      }
    }

    // 7. Outward-flung velocity-stretched incandescent shrapnel / burning fragment streaks
    const streaks = preset === 'waterSplash' ? 0 : Math.min(24, Math.max(10, Math.round(R * 0.75)));
    if (sparks) {
      for (let k = 0; k < streaks; k++) {
        const a = (k / streaks) * Math.PI * 2 + rnd(-0.25, 0.25);
        const elev = onGround ? rnd(0.22, 1.15) : rnd(-0.75, 0.85);
        const cEl = Math.cos(elev);
        const dx = Math.cos(a) * cEl;
        const dy = Math.sin(elev);
        const dz = Math.sin(a) * cEl;
        const speed = rnd(35, Math.min(115, 42 + R * 2.1));
        sparks.add(pos, nowS, rnd(0.45, 1.1), rnd(0.28, 0.55), rnd(0.9, 1.6), dx * speed, dy * speed, dz * speed);
        // Subtle dark cordite/debris smoke wisps trailing the largest chunks
        if (k % 2 === 0) {
          this.tmp.set(pos.x + dx * speed * 0.18, pos.y + dy * speed * 0.18, pos.z + dz * speed * 0.18);
          smoke.add(this.tmp, nowS + 0.12, rnd(2.8, 5.2), rnd(1.5, 2.8), rnd(0.08, 0.20), dx * speed * 0.25, dy * speed * 0.2 + 1.5, dz * speed * 0.25);
        }
      }
    } else {
      for (let k = 0; k < streaks; k++) {
        const a = (k / streaks) * Math.PI * 2 + rnd(-0.25, 0.25);
        const elev = onGround ? rnd(0.22, 1.1) : rnd(-0.75, 0.85);
        const cEl = Math.cos(elev);
        const dx = Math.cos(a) * cEl;
        const dy = Math.sin(elev);
        const dz = Math.sin(a) * cEl;
        const speed = rnd(28, Math.min(95, 36 + R * 1.8));
        const steps = 6;
        for (let j = 1; j <= steps; j++) {
          const t = j * 0.085 * rnd(0.9, 1.1);
          this.tmp.set(pos.x + dx * speed * t, pos.y + dy * speed * t - 4.9 * t * t, pos.z + dz * speed * t);
          smoke.add(this.tmp, nowS + t, rnd(3.2, 6.2), rnd(1.2, 2.6 + R * 0.05), rnd(0.06, 0.18), dx * 2, 1.5, dz * 2);
          if (j <= 4) {
            glow.add(this.tmp, nowS + t, 0.22, rnd(1.5, 3.4), rnd(0.55, 1.0), dx * 4, dy * 3, dz * 4);
          }
        }
      }
    }
  }

  /** Synchronize physical 3D tumbling airframe crash debris pieces and emit live smoke/fire trails. */
  syncCrashDebris(
    pieces: ReadonlyArray<CrashDebrisPiece>,
    nowS: number,
    smoke: VelocityPuffEmitter,
    glow: VelocityPuffEmitter,
  ): void {
    const alive = new Set<number>();
    for (const p of pieces) {
      alive.add(p.id);
      let draw = this.debrisMeshes.get(p.id);
      if (!draw) {
        const [L, W, T] = p.scale;
        const geo = p.kind === 'engine'
          ? new CylinderGeometry(W * 0.48, W * 0.52, L, 10).rotateX(Math.PI / 2)
          : new BoxGeometry(W, T, L);
        const mesh = new Mesh(geo, p.kind === 'engine' ? SCORCH_METAL_MAT : CHAR_MAT);
        this.group.add(mesh);
        draw = { mesh, lastTrailS: -1e9 };
        this.debrisMeshes.set(p.id, draw);
      }
      toThree(p.pos, draw.mesh.position);
      draw.mesh.rotation.set(p.rot.x, p.rot.y, p.rot.z);
      draw.mesh.visible = !p.inWater;

      const trailInterval = p.settled ? 0.28 : 0.055;
      if (!p.inWater && (p.onFire || !p.settled) && nowS - draw.lastTrailS >= trailInterval) {
        draw.lastTrailS = nowS;
        const sz = p.kind === 'panel' ? 2.4 : 4.2;
        smoke.add(draw.mesh.position, nowS, p.settled ? 8 : 5.5, sz, 0.08 + Math.random() * 0.08, (Math.random() - 0.5) * 2, 3.2, (Math.random() - 0.5) * 2);
        if (p.onFire) {
          glow.add(draw.mesh.position, nowS, 0.34, sz * 0.85, 0.65 + Math.random() * 0.35, (Math.random() - 0.5) * 1.5, 4.0, (Math.random() - 0.5) * 1.5);
        }
      }
    }
    for (const [id, draw] of this.debrisMeshes) {
      if (alive.has(id)) continue;
      this.group.remove(draw.mesh);
      draw.mesh.geometry.dispose();
      this.debrisMeshes.delete(id);
    }
  }

  clearCrashDebris(): void {
    for (const draw of this.debrisMeshes.values()) {
      this.group.remove(draw.mesh);
      draw.mesh.geometry.dispose();
    }
    this.debrisMeshes.clear();
  }

  /** Step active shockwave shells and dynamic blast flash lights every frame. */
  update(nowS: number): void {
    for (let i = this.shocks.length - 1; i >= 0; i--) {
      const s = this.shocks[i]!;
      const k = (nowS - s.bornS) / s.lifeS;
      if (k >= 1) {
        this.group.remove(s.mesh);
        s.mat.dispose();
        this.shocks.splice(i, 1);
        continue;
      }
      const ease = 1 - Math.pow(1 - Math.max(0, k), 2.8);
      s.mesh.scale.setScalar(Math.max(1.5, s.maxRadiusM * ease));
      s.uAlpha.value = Math.pow(1 - Math.max(0, k), 2.2) * 0.28;
    }

    for (const l of this.lights) {
      if (!l.active) continue;
      const k = (nowS - l.bornS) / l.lifeS;
      if (k >= 1) {
        l.active = false;
        l.light.intensity = 0;
        l.light.position.set(0, -99999, 0);
      } else {
        l.light.intensity = l.peakIntensity * Math.pow(1 - Math.max(0, k), 2.4);
      }
    }
  }
}
