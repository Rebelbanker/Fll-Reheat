import type { AircraftSpec } from '../../sim/aircraft';
import { prepareShaders } from '../prepareShaders';
import {
  Color, DirectionalLight, DoubleSide, Euler, HemisphereLight, MathUtils, Mesh, Object3D, PerspectiveCamera, PointLight, Quaternion, Raycaster, Scene, Vector2, Vector3,
  type Texture,
} from 'three';
import { NodeMaterial, type WebGPURenderer } from 'three/webgpu';
import { Fn, modelViewProjection, uniform, vec4 } from 'three/tsl';
import { bodyToModel } from '../frames';
import type { CockpitBuild, CockpitEye } from './cockpitBuild';
import { buildTsr2Gr4Cockpit } from './tsr2Gr4Cockpit';
import { ControlMarker } from './controlMarker';
import { SUN_DIRECTION } from '../sky';
import type { CockpitContext } from './mfd';
import { depthDir, useDepthDir } from '../depthDir';

// The cockpit view (SF2's F1, F2, F3 and Shift+F1). The cockpit lives in its own small scene in the aircraft's frame,
// drawn after the world on top of it with a fresh depth buffer and its own camera. That gives three things:
//  - the cockpit can sit a few centimetres from the eye without the world's depth buffer losing precision far away
//    (the world camera keeps its 0.8 m near plane);
//  - numbers stay small (the cockpit never moves in its own frame), so nothing shakes even 400 km from Keflavik;
//  - the cockpit can have proper sun shadows (canopy frames across the panel) from a small shadow map.
// The world is drawn from the same eye point and direction, so the two pictures line up exactly.

export type CockpitPreset = 'front' | 'wide' | 'narrow' | 'tilted';

const PRESETS: Record<CockpitPreset, { pitch: number; fov: number }> = {
  front: { pitch: -13, fov: 56 },
  wide: { pitch: -19, fov: 76 },
  narrow: { pitch: -1.5, fov: 34 },
  tilted: { pitch: 45, fov: 56 },
};
const F4J_PRESETS: typeof PRESETS = { ...PRESETS, front: { pitch: -11, fov: 68 }, wide: { pitch: -19, fov: 90 }, tilted: { pitch: 45, fov: 68 } };

/** How far the TSR-2's seat goes up with the gear down (m), to see over the nose on the approach as in the real aircraft, and how fast (m/s). */
const SEAT_UP_M = 0.035;
const SEAT_RATE = 0.012;

/** Where the Numpad look keys turn the head while held (degrees: yaw right, pitch up). */
export const LOOK_DIRECTIONS: Record<string, { yaw: number; pitch: number }> = {
  lookForward: { yaw: 0, pitch: 0 },
  lookFrontLeft: { yaw: -45, pitch: 2 },
  lookLeft: { yaw: -90, pitch: 0 },
  lookRearLeft: { yaw: -145, pitch: 8 },
  lookFrontRight: { yaw: 45, pitch: 2 },
  lookRight: { yaw: 90, pitch: 0 },
  lookRearRight: { yaw: 145, pitch: 8 },
  lookDown: { yaw: 0, pitch: -38 },
};

export interface HeadInputs {
  /** True while a hold key's action is held. */
  held: (action: string) => boolean;
}

/** Which of the cockpits an aircraft has. Mods temporarily use the TSR-2 cockpit until a dedicated generic cockpit is built. */
export type CockpitLayout = 'gr4' | 'standard';

export const cockpitLayoutFor = (spec: AircraftSpec): CockpitLayout =>
  spec.cockpit?.layoutId ?? (spec.avionics?.cockpitId === 'standard' ? 'standard' : 'gr4');

export class CockpitView {
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly build: CockpitBuild;
  private readonly occlusionScene = new Scene();
  private readonly occlusionMat: NodeMaterial;
  private readonly uMaskClipZ = uniform(0.0001);
  private readonly hasMask: boolean;
  private sun: DirectionalLight;
  private hemi: HemisphereLight;
  private floodLight: PointLight;
  private rearWsoLight: PointLight;
  private lightningLight: PointLight;
  private lightningFlash = 0;
  private combatFlash = 0;
  private combatFlashColor = new Color('#ffaa55');
  private worldBounceColor = new Color('#5d594b');
  private hasWorldBounce = false;
  /** Eye point in the aircraft model's axes (x right, y up, -z forward, metres from the centre of gravity). */
  readonly eyeModel: Vector3;
  private readonly presets: typeof PRESETS;
  private readonly seatRises: boolean;
  private seat: number | null = null;
  private readonly hudHome: Vector3;
  preset: CockpitPreset = 'front';
  /** Where the head rests (degrees), changed by the mouse and the pan keys; `yaw`, `pitch` are where it actually points. */
  baseYaw = 0;
  basePitch: number;
  fov: number;
  yaw = 0;
  pitch: number;
  private sag = 0;
  private surge = 0;
  private steadyNz = 1;
  private bump = 0;
  private lagRoll = 0;
  private lagSide = 0;
  private lastRounds: number | null = null;
  private shakeClock = 0;
  private impulse = 0;
  private padlockWorldDir: Vector3 | null = null;
  private headOffset = new Vector3();
  private headQ = new Quaternion();
  private softSky = new Color();
  /** The ring round the control the flying lesson talks about. */
  readonly marker: ControlMarker;
  private raycaster = new Raycaster();
  private tmp = new Vector3();
  private tmpPad = new Vector3();
  private tmpQ = new Quaternion();

  constructor(eye: CockpitEye, opts: { envMap?: Texture; maxAnisotropy?: number; layout?: CockpitLayout; spec?: AircraftSpec }) {
    const customPresets = opts.spec?.cockpit?.presets;
    this.presets = customPresets ? { ...PRESETS, ...customPresets } : PRESETS;
    this.seatRises = (opts.spec?.cockpit?.seatRisesWithGearM ?? (opts.layout === 'standard' ? 0 : SEAT_UP_M)) > 0;
    this.basePitch = this.pitch = this.presets.front.pitch;
    this.fov = this.presets.front.fov;
    this.build = buildTsr2Gr4Cockpit(eye, opts);
    this.scene.environment = opts.envMap ?? null;
    // The picture of the sky lights every side alike, also what faces the floor: with baked shade it only gives the sheen.
    if (this.build.bakedLight) this.scene.environmentIntensity = 0.4;
    this.eyeModel = bodyToModel(eye.fwd, eye.right, eye.down);
    this.scene.add(this.build.root);
    this.hudHome = this.build.hud.mesh.position.clone();
    this.marker = new ControlMarker(this.build);
    this.camera = new PerspectiveCamera(this.fov, 16 / 9, 0.02, 30);
    useDepthDir(this.camera);
    this.hemi = new HemisphereLight('#c3d6ee', '#5d594b', 1);
    this.scene.add(this.hemi);
    this.sun = new DirectionalLight('#fff0d8', 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -1.4; sc.right = 1.4; sc.top = 1.4; sc.bottom = -1.4; sc.near = 0.05; sc.far = 8;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.004;      // more, and switches lose the shadow at their foot
    this.sun.shadow.radius = 3;
    this.sun.target = new Object3D();
    this.sun.target.position.set(0, -0.45, -0.35);
    // Soft warm-amber night / NVG-green instrument floodlight (strictly 0 in daylight when NVIS is off)
    this.floodLight = new PointLight('#ffaa55', 0, 2.4, 1.4);
    this.floodLight.position.set(0, -0.14, -0.38);
    // Subtle green CRT bounce light from the automated AI Navigator/WSO station behind the rear bulkhead
    this.rearWsoLight = new PointLight('#3cff92', 0.28, 1.2, 1.8);
    this.rearWsoLight.position.set(0, -0.12, 0.50);
    // Permanently mounted storm-lightning canopy/tub bounce light (intensity 0 outside lightning flashes)
    this.lightningLight = new PointLight('#cfe4ff', 0, 5, 1.2);
    this.lightningLight.position.set(0, 0.35, -0.45);
    this.scene.add(this.sun, this.sun.target, this.floodLight, this.rearWsoLight, this.lightningLight);

    this.occlusionMat = new NodeMaterial();
    this.occlusionMat.colorWrite = false;
    this.occlusionMat.depthWrite = true;
    this.occlusionMat.depthTest = true;
    this.occlusionMat.side = DoubleSide;
    this.occlusionMat.fog = false;
    this.occlusionMat.toneMapped = false;
    this.occlusionMat.vertexNode = Fn(() => {
      const clip = modelViewProjection;
      return vec4(clip.xy, clip.w.mul(this.uMaskClipZ), clip.w);
    })();
    this.occlusionMat.fragmentNode = vec4(0.0, 0.0, 0.0, 0.0);

    if (this.build.occlusionHull) {
      let meshCount = 0;
      this.build.occlusionHull.traverse((o) => {
        if ((o as Mesh).isMesh) {
          (o as Mesh).material = this.occlusionMat;
          meshCount++;
        }
      });
      if (meshCount > 0) this.occlusionScene.add(this.build.occlusionHull);
      this.hasMask = meshCount > 0;
    } else {
      this.hasMask = false;
    }
  }

  /** Set transient lightning canopy/panel illumination (0..1) from LightningSystem. */
  setLightningFlash(strength: number): void {
    this.lightningFlash = Math.max(0, Math.min(1, strength));
  }

  /** Set dynamic world-under-jet ground bounce albedo (snow vs dark North Atlantic water). */
  setWorldBounce(color: Color): void {
    this.worldBounceColor.copy(color);
    this.hasWorldBounce = true;
  }

  /** Trigger a brief warm cockpit bounce flash from nearby explosions, missile launches, or gunfire. */
  triggerCombatFlash(strength: number, r = 1.0, g = 0.62, b = 0.25): void {
    const s = Math.max(0, Math.min(1, strength));
    if (s > this.combatFlash) {
      this.combatFlash = s;
      this.combatFlashColor.setRGB(r, g, b);
    }
  }

  /** Trigger a brief cockpit shockwave jolt (flak burst, weapon release, gunfire impact, or touchdown). */
  addImpulse(strength: number): void {
    this.impulse = Math.min(1.0, Math.max(this.impulse, strength));
  }

  setEnvironment(env: Texture | null): void {
    this.scene.environment = env;
  }

  setPreset(p: CockpitPreset): void {
    this.preset = p;
    this.baseYaw = 0;
    this.basePitch = this.presets[p].pitch;
    this.fov = this.presets[p].fov;
  }

  reset(): void {
    this.setPreset(this.preset === 'tilted' ? 'front' : this.preset);
  }

  drag(dx: number, dy: number): void {
    this.baseYaw = MathUtils.clamp(this.baseYaw + dx * 0.16 * (this.fov / 68), -160, 160);
    this.basePitch = MathUtils.clamp(this.basePitch - dy * 0.16 * (this.fov / 68), -70, 85);
  }

  zoom(delta: number): void {
    this.fov = MathUtils.clamp(this.fov * Math.exp(delta * 0.0009), 20, 100);
  }

  /** Pass a world-space unit vector toward a padlocked target (in Three.js axes), or null to return to normal look. */
  setPadlockDirection(worldDir: Vector3 | null): void {
    if (!worldDir) { this.padlockWorldDir = null; return; }
    if (!this.padlockWorldDir) this.padlockWorldDir = new Vector3();
    this.padlockWorldDir.copy(worldDir).normalize();
  }

  /** Show or hide the cockpit itself (the HUD stays), SF2's Numpad "." key. */
  get artVisible(): boolean { return this.build.art.visible; }
  set artVisible(v: boolean) { this.build.art.visible = v; }

  get hasOcclusionMask(): boolean {
    return this.hasMask && this.artVisible;
  }

  /**
   * Depth-only pre-pass of the inset opaque cockpit tub into the active world depth buffer
   * so world terrain, grass, trees, and ocean hidden behind solid panels fail Early-Z cleanly.
   */
  renderOcclusionMask(renderer: WebGPURenderer): void {
    if (!this.hasOcclusionMask) return;
    const isWebGPU = (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true;
    this.uMaskClipZ.value = depthDir.reversed ? 0.9999 : isWebGPU ? 0.0001 : -0.9998;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.occlusionScene, this.camera);
    renderer.autoClear = auto;
  }

  /**
   * Turn the head, light the cockpit like the world, move the controls and redraw the instruments.
   * `aircraftQ` is the aircraft model's orientation in three.js world axes; the lights come from the world's.
   */
  update(dt: number, input: HeadInputs, aircraftQ: Quaternion, worldSun: DirectionalLight, worldHemi: HemisphereLight, ctx: CockpitContext): void {
    // Head: hold keys snap to a direction, pan keys and the mouse move the resting point, zoom keys change the field.
    const k = input.held;
    if (k('panLeft')) this.baseYaw -= 90 * dt;
    if (k('panRight')) this.baseYaw += 90 * dt;
    if (k('panUp')) this.basePitch += 70 * dt;
    if (k('panDown')) this.basePitch -= 70 * dt;
    this.baseYaw = MathUtils.clamp(this.baseYaw, -160, 160);
    this.basePitch = MathUtils.clamp(this.basePitch, -70, 85);
    if (k('zoomIn')) this.fov = Math.max(20, this.fov - 40 * dt);
    if (k('zoomOut')) this.fov = Math.min(100, this.fov + 40 * dt);
    let target = { yaw: this.baseYaw, pitch: this.basePitch };
    const inv = this.tmpQ.copy(aircraftQ).invert();
    if (this.padlockWorldDir) {
      const ld = this.tmpPad.copy(this.padlockWorldDir).applyQuaternion(inv).normalize();
      target = {
        yaw: MathUtils.clamp(MathUtils.radToDeg(Math.atan2(ld.x, -ld.z)), -140, 140),
        pitch: MathUtils.clamp(MathUtils.radToDeg(Math.asin(MathUtils.clamp(ld.y, -1, 1))), -35, 78),
      };
    }
    for (const [action, dir] of Object.entries(LOOK_DIRECTIONS)) {
      if (k(action)) { target = { ...dir }; break; }
    }
    if (k('lookTiltUp')) target.pitch = Math.min(85, target.pitch + 45);
    const a = 1 - Math.exp(-dt * 14);
    this.yaw += (target.yaw - this.yaw) * a;
    this.pitch += (target.pitch - this.pitch) * a;
    // Head physics: smooth G-sag, gentle reheat/airbrake surge, and very subtle micro-vibration (never jitters HUD/horizon!).
    this.shakeClock += dt;
    this.impulse = Math.max(0, this.impulse - dt * 4.5);
    const nz = ctx.s.data.nz;
    this.sag += (MathUtils.clamp((nz - 1) * 0.011, -0.03, 0.06) - this.sag) * (1 - Math.exp(-dt * 6));
    // Rough air: quick changes of the load factor throw the head about, a steady pull does not.
    this.steadyNz += (nz - this.steadyNz) * (1 - Math.exp(-dt * 2.5));
    const bump = MathUtils.clamp((nz - this.steadyNz) * 0.012, -0.012, 0.012);
    this.bump += (bump - this.bump) * (1 - Math.exp(-dt * 16));
    // The neck gives a little: the head stays behind when the aircraft rolls or yaws, and leans into the seat or the straps as the speed changes.
    const w = ctx.s.omega;
    this.lagRoll += (MathUtils.clamp(w.x * 0.010, -0.026, 0.026) - this.lagRoll) * (1 - Math.exp(-dt * 7));
    this.lagSide += (MathUtils.clamp(-w.x * 0.004 - w.z * 0.03, -0.014, 0.014) - this.lagSide) * (1 - Math.exp(-dt * 5));
    // Each burst from the gun is felt through the seat.
    const rounds = ctx.gunSight?.rounds ?? null;
    if (rounds !== null && this.lastRounds !== null && rounds < this.lastRounds) this.impulse = Math.max(this.impulse, 0.35);
    this.lastRounds = rounds;
    const reheatAvg = ctx.s.engines.length > 0
      ? ctx.s.engines.reduce((a, e) => a + e.reheat, 0) / ctx.s.engines.length
      : 0;
    const targetSurge = MathUtils.clamp(reheatAvg * 0.014 - ctx.s.speedBrakePos * 0.012, -0.016, 0.018);
    this.surge += (targetSurge - this.surge) * (1 - Math.exp(-dt * 5));

    // The seat motor: up with the gear down, back down after the gear is up. At once when the view is first shown.
    const seatTo = this.seatRises && ctx.s.lastInput.gearDown ? SEAT_UP_M : 0;
    this.seat = this.seat === null ? seatTo : this.seat + MathUtils.clamp(seatTo - this.seat, -SEAT_RATE * dt, SEAT_RATE * dt);

    const kias = ctx.s.data.cas / 0.514444;
    const aoaDeg = Math.abs(ctx.s.data.alpha * 180 / Math.PI);
    const lowAltTurbulence = !ctx.s.data.weightOnWheels && ctx.s.data.altitudeAgl < 200 && kias > 550
      ? MathUtils.clamp((1 - ctx.s.data.altitudeAgl / 200) * ((kias - 550) / 350), 0, 1) * 0.00055
      : 0;
    // The TSR-2 shakes by the buffet of its own flight model: a tremble first, then hard enough to feel like a limit.
    const aoaBuffet = ctx.spec.aero.highAlpha
      ? ctx.s.data.buffet * (0.35 + 0.65 * ctx.s.data.buffet) * 0.0042
      : !ctx.s.data.weightOnWheels && aoaDeg > 15
      ? MathUtils.clamp((aoaDeg - 15) / 10, 0, 1) * 0.0014
      : 0;
    const rwyRumble = ctx.s.data.weightOnWheels && ctx.s.data.groundSpeed > 18
      ? MathUtils.clamp((ctx.s.data.groundSpeed - 18) / 80, 0, 1) * 0.0008
      : 0;
    const impAmp = this.impulse * 0.0032;
    const joltAmp = lowAltTurbulence + aoaBuffet + rwyRumble + impAmp;
    const sx = joltAmp > 0 ? Math.sin(this.shakeClock * 31.4) * joltAmp * 0.6 : 0;
    const sy = joltAmp > 0 ? Math.cos(this.shakeClock * 38.7) * joltAmp : 0;
    // Keep angular pitch/roll rock-steady in cruise; only a faint damped angular kick on combat impacts/flak or deep stall!
    const angAmp = (impAmp + aoaBuffet * 0.5) * 0.22;
    const shakePitchRad = angAmp > 0 ? Math.cos(this.shakeClock * 34.2) * angAmp : 0;
    const shakeRollRad = angAmp > 0 ? Math.sin(this.shakeClock * 27.9) * angAmp : 0;

    const yr = MathUtils.degToRad(this.yaw);
    this.headOffset.set(
      Math.sin(yr) * 0.07 * Math.min(1, Math.abs(Math.sin(yr)) * 1.4) + sx + this.lagSide,
      this.seat - this.sag - this.bump + sy,
      (1 - Math.cos(yr)) * 0.035 + this.surge,
    );
    this.headQ.setFromEuler(new Euler(MathUtils.degToRad(this.pitch) + shakePitchRad, -yr, shakeRollRad + this.lagRoll * Math.cos(yr), 'YXZ'));

    this.camera.position.copy(this.headOffset);
    this.camera.quaternion.copy(this.headQ);
    // The symbols are focused at infinity: wherever the head is, they stay over the same points of the world.
    this.build.hud.mesh.position.copy(this.hudHome).add(this.headOffset);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    // Lights: the world's sun and sky turned into the aircraft's frame, plus automatic dusk/night instrument floodlighting!
    // (The direction itself, not the light's position: that one also carries where its shadow map stands in the world.)
    const sunDir = this.tmp.copy(SUN_DIRECTION).applyQuaternion(inv);
    const lit = MathUtils.smoothstep(sunDir.y, -0.32, -0.12);
    this.sun.position.copy(sunDir).multiplyScalar(4).add(this.sun.target.position);
    this.sun.color.copy(worldSun.color);
    this.sun.intensity = worldSun.intensity * 0.82 * lit;
    this.build.setSun?.(sunDir, this.sun.color, Math.min(1.2, worldSun.intensity * 0.35) * lit, this.headOffset);
    this.hemi.color.copy(worldHemi.color);
    this.hemi.groundColor.copy(worldHemi.groundColor);
    if (this.hasWorldBounce) {
      this.hemi.groundColor.lerp(this.worldBounceColor, 0.58);
    }
    this.hemi.intensity = Math.max(0.16, worldHemi.intensity * 0.8);
    if (this.build.bakedLight) {
      // The eye takes most of the sky's blue out of grey paint. Sunlight that falls into the cockpit comes back from its walls and floor, a little warm.
      const c = this.hemi.color;
      const grey = c.r * 0.21 + c.g * 0.72 + c.b * 0.07;
      c.lerp(this.softSky.setRGB(grey * 1.02, grey, grey * 0.95), 0.85);
      this.hemi.groundColor.lerp(this.softSky.setRGB(grey * 0.62, grey * 0.58, grey * 0.52), 0.85);
      if (this.hasWorldBounce) this.hemi.groundColor.lerp(this.worldBounceColor, 0.25);
      this.hemi.intensity *= 4.6;
    }
    this.hemi.position.set(0, 1, 0).applyQuaternion(inv);
    // Fade warm aviation amber (or NVIS green) cockpit panel floodlight ON smoothly at dusk/night
    const darkness = 1 - MathUtils.smoothstep(worldSun.intensity, 0.25, 1.35);
    this.floodLight.color.set(ctx.cockpitNvis ? '#3dff88' : this.build.bakedLight ? '#ffc796' : '#ffaa55');
    this.floodLight.intensity = ctx.cockpitNvis ? Math.max(0.95, darkness * 1.05) : darkness * 0.72;
    this.floodLight.intensity *= (this.build.floodScale ?? 1) * (this.build.floodKnob?.() ?? 1);
    // The navigator's screens show on the walls only when it is dark.
    this.rearWsoLight.intensity = (ctx.cockpitNvis ? 0.55 : darkness * 0.52) * (0.92 + 0.08 * Math.sin(this.shakeClock * 3.2)) * (this.build.floodScale ?? 1);
    this.combatFlash = Math.max(0, this.combatFlash - dt * 5.5);
    if (this.lightningFlash >= this.combatFlash) {
      this.lightningLight.color.set('#cfe4ff');
      this.lightningLight.intensity = this.lightningFlash * 3.2;
    } else {
      this.lightningLight.color.copy(this.combatFlashColor);
      this.lightningLight.intensity = this.combatFlash * 2.2;
    }

    this.build.update(ctx);
    this.marker.update(ctx.now);
  }

  /** Put the world camera at the same eye point and direction. */
  applyToWorldCamera(cam: PerspectiveCamera, aircraftPos: Vector3, aircraftQ: Quaternion): void {
    cam.position.copy(this.eyeModel).add(this.headOffset).applyQuaternion(aircraftQ).add(aircraftPos);
    cam.quaternion.copy(aircraftQ).multiply(this.headQ);
    cam.fov = this.fov;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
  }

  /** Draw the cockpit over whatever the renderer has just drawn. */
  /** Build the cockpit's drawing programs ahead of time (prepareShaders.ts). */
  prepare(renderer: WebGPURenderer): Promise<void> {
    return prepareShaders(renderer, this.scene, this.camera);
  }

  render(renderer: WebGPURenderer): void {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }

  /** A click at normalised screen coordinates (-1..1). Returns what the clicked control asks for, or null. */
  click(ndcX: number, ndcY: number): string | null {
    this.raycaster.setFromCamera(new Vector2(ndcX, ndcY), this.camera);
    const hits = this.raycaster.intersectObjects(this.build.pickables, false);
    const hit = hits[0];
    if (!hit) return null;
    this.build.pointAt?.(this.camera.position, hit.point);
    const local = hit.object.worldToLocal(hit.point.clone());
    const fn = hit.object.userData.click as ((p: Vector3) => string | null) | undefined;
    return fn ? fn(local) : null;
  }

  /** Tooltip label for a hovered cockpit control at normalised screen coordinates (-1..1), or null. */
  hoverLabel(ndcX: number, ndcY: number): string | null {
    return this.hoverDetail(ndcX, ndcY)?.label ?? null;
  }

  /** Structured metadata for a hovered cockpit control (label, control id, bound action). */
  hoverDetail(ndcX: number, ndcY: number): { label: string; controlId?: string; action?: string | null; isOsb?: boolean } | null {
    this.raycaster.setFromCamera(new Vector2(ndcX, ndcY), this.camera);
    const hits = this.raycaster.intersectObjects(this.build.pickables, false);
    const hit = hits[0];
    if (!hit) return null;
    const hoverFn = hit.object.userData.hover as ((p: Vector3) => string | null) | undefined;
    this.build.pointAt?.(this.camera.position, hit.point);
    let label: string | null = null;
    if (hoverFn) {
      const local = hit.object.worldToLocal(hit.point.clone());
      label = hoverFn(local);
    } else {
      label = (hit.object.userData.label as string | undefined) ?? null;
    }
    if (!label) return null;
    return {
      label,
      controlId: hit.object.userData.control as string | undefined,
      action: hit.object.userData.action as string | null | undefined,
      isOsb: Boolean(hit.object.userData.isOsb),
    };
  }
}
