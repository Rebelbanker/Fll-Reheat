import { BackSide, Color, DirectionalLight, FogExp2, HemisphereLight, Mesh, ShaderMaterial, SphereGeometry, Vector3, type PerspectiveCamera, type Scene } from 'three';
import { BASE_HAZE_FOG, DEFAULT_WEATHER_ID, WeatherSystem, nextWeatherId, weatherPreset, type WeatherState } from '../sim';
import { CLOUD_VERTEX, cloudSkyFragment } from './cloudShader';
import type { Ocean } from './ocean';
import type { SeaState } from './oceanSpectrum';
import { Rain } from './rain';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, SUN_TINT, ZENITH, applySkyWeather } from './sky';
import { makeWeatherUniforms, setCloudLayers, type WeatherUniforms } from './weatherUniforms';

const SUN_LIGHT_DAY = new Color('#fff0d8');
const SUN_LIGHT_LOW = new Color('#ff9a55');
const HEMI_SKY_DAY = new Color('#c3d6ee');
const HEMI_SKY_NIGHT = new Color('#27385a');
const HEMI_SKY_DUSK = new Color('#e8b48e');
const HEMI_GROUND_DAY = new Color('#5d594b');
const HEMI_GROUND_NIGHT = new Color('#14161c');
const GRADE_LOW_SUN = new Color(1.0, 0.7, 0.48);
const GRADE_NIGHT = new Color(0.55, 0.7, 1.0);

// The weather as the player sees it. The simulation owns the weather itself (src/sim/weather.ts: wind, cloud layers, rain); this module is the
// bridge to the picture. Every frame it hands the cloud layers to the shaders, tints the sky, haze and sea for the weather, dims the sun when
// cloud is in front of it, thickens the fog in rain and inside cloud, and draws the rain.
//
// One weather, one set of numbers: the clouds you see are the clouds that shade the ground and the sea, that you fly through, that rain on you and
// that carry the wind's direction.

export type CloudQuality = 'off' | 'low' | 'medium' | 'high';
/** Steps along each line of sight through a cloud layer (the most the shader is built for is MAX_STEPS). */
const STEPS: Record<Exclude<CloudQuality, 'off'>, number> = { low: 9, medium: 14, high: 22 };
const MAX_STEPS = 22;

/** Normal clear-day haze (the fog density the game has always had); weather scales it. */
// The same haze the sensors see (src/sim/sensors/transmission.ts), so what you can see and what a TV seeker can see agree.
const BASE_FOG = BASE_HAZE_FOG;
/** How much more the fog thickens inside cloud. */
const CLOUD_FOG = 0.0055;
const CLOUD_FOG_COLOUR = new Color('#b3bbc5');
const CLOUD_RADIUS_M = 90000;

export interface WeatherOptions {
  /** Which weather to start in (`showers` unless asked otherwise). */
  preset: string;
  /** Overrides from the older sea options (`sea=`, `wind=`, `swell=`): the sea and the wind stay one thing, so these change both. */
  windMs?: number;
  windFromDeg?: number;
  swellHsM?: number;
  swellPeriodS?: number;
  swellFromDeg?: number;
  clouds: CloudQuality;
  rain: boolean;
  /** Freeze the weather clock at this many seconds (so screenshots are repeatable); null lets it run. */
  frozenS: number | null;
}

/** The sea that goes with a weather: the same wind, and the swell the weather brings. */
export function seaStateFromWeather(w: WeatherState): SeaState {
  return { windMs: w.windMs, windFromDeg: w.windFromDeg, swellHsM: w.swellHsM, swellPeriodS: w.swellPeriodS, swellFromDeg: w.swellFromDeg };
}

/** A weather ready to use: the chosen preset (or the default), with the old sea options laid over it and the cloud switched off if asked. */
export function resolveWeather(opts: Pick<WeatherOptions, 'preset' | 'windMs' | 'windFromDeg' | 'swellHsM' | 'swellPeriodS' | 'swellFromDeg' | 'clouds'>): WeatherState {
  const w = weatherPreset(opts.preset) ?? weatherPreset(DEFAULT_WEATHER_ID)!;
  if (opts.windMs !== undefined && Number.isFinite(opts.windMs)) w.windMs = Math.max(0, opts.windMs);
  if (opts.windFromDeg !== undefined && Number.isFinite(opts.windFromDeg)) w.windFromDeg = opts.windFromDeg;
  if (opts.swellHsM !== undefined && Number.isFinite(opts.swellHsM)) w.swellHsM = Math.max(0, opts.swellHsM);
  if (opts.swellPeriodS !== undefined && Number.isFinite(opts.swellPeriodS)) w.swellPeriodS = Math.max(4, opts.swellPeriodS);
  if (opts.swellFromDeg !== undefined && Number.isFinite(opts.swellFromDeg)) w.swellFromDeg = opts.swellFromDeg;
  if (opts.clouds === 'off') for (const l of w.layers) l.cover = 0;
  return w;
}

/** What the rig needs to know about this frame. Positions are three.js axes (x east, y up, z south). */
export interface WeatherFrame {
  /** Seconds since the last frame (wall clock). */
  dt: number;
  /** Time compression. */
  warp: number;
  paused: boolean;
  camera: PerspectiveCamera;
  /** Height of the drawing area in device pixels (for the size of one pixel in the cloud's detail). */
  viewportPx: number;
  /** The aircraft (or the vista camera): what the sun's light is worked out for. */
  focus: Vector3;
}

export interface WeatherInfo {
  id: string;
  label: string;
  windMs: number;
  windFromDeg: number;
  overcast: number;
  rain: number;
  inCloud: number;
  sunVisible: number;
  changing: boolean;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (v: number, target: number, dt: number, tau: number) => v + (target - v) * (1 - Math.exp(-dt / tau));

export class WeatherRig {
  readonly system: WeatherSystem;
  readonly uniforms: WeatherUniforms;
  readonly clouds: Mesh;
  readonly rain: Rain;
  /** Seconds of weather time that have passed (the rain's drops and the gusts' pattern move with it). */
  clock = 0;
  readonly opts: WeatherOptions;

  private ocean: Ocean | null = null;
  private sunLight: DirectionalLight | null = null;
  private hemi: HemisphereLight | null = null;
  private fog: FogExp2 | null = null;
  private skyMaterial: ShaderMaterial | null = null;
  private sunEnu = new Vector3(SUN_DIRECTION.x, -SUN_DIRECTION.z, SUN_DIRECTION.y);
  private camVel = new Vector3();
  private prevCam = new Vector3();
  private havePrev = false;
  private forward = new Vector3();
  private windVec = new Vector3();
  private sunVis = 1;
  private sunVisCam = 1;
  private overcast = 0;
  private wet = 0;
  private rainNow = 0;
  private inCloud = 0;
  private seaSwapInS: number | null = null;
  private seaSwapState: SeaState | null = null;
  private steps: number;

  constructor(opts: WeatherOptions) {
    this.opts = opts;
    this.system = new WeatherSystem(resolveWeather(opts));
    this.uniforms = makeWeatherUniforms(this.system.noise);
    this.steps = STEPS[opts.clouds === 'off' ? 'low' : opts.clouds];
    if (opts.frozenS !== null) this.system.advance(Math.max(0, opts.frozenS));
    const material = new ShaderMaterial({
      side: BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
      uniforms: this.uniforms,
      vertexShader: CLOUD_VERTEX,
      fragmentShader: cloudSkyFragment(MAX_STEPS),
    });
    this.clouds = new Mesh(new SphereGeometry(CLOUD_RADIUS_M, 48, 24), material);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 10;
    this.clouds.visible = opts.clouds !== 'off';
    this.rain = new Rain();
    if (!opts.rain) this.rain.mesh.visible = false;
    // Colours and light settle at once on the first frame instead of fading in.
    this.overcast = this.system.overcast();
  }

  /** Hands the rig the parts of the scene it tunes. Call once after they exist. */
  attach(parts: { scene: Scene; sun: DirectionalLight; hemi: HemisphereLight; fog: FogExp2; sky: Mesh; ocean: Ocean }): void {
    this.ocean = parts.ocean;
    this.sunLight = parts.sun;
    this.hemi = parts.hemi;
    this.fog = parts.fog;
    this.skyMaterial = parts.sky.material as ShaderMaterial;
    parts.scene.add(this.clouds);
    parts.scene.add(this.rain.mesh);
  }

  /** Let time pass before the first frame (the `skip=` option runs the flight ahead; the clouds should have moved too). */
  skip(seconds: number): void {
    if (this.opts.frozenS !== null || seconds <= 0) return;
    this.system.advance(seconds);
    this.clock += seconds;
  }

  /** The weather you are in (or heading for). */
  get id(): string {
    return this.system.target.id;
  }

  get changing(): boolean {
    return this.system.changing;
  }

  /** Move to another weather: the sky, wind and rain blend over about eight seconds; the sea changes in the middle of that. */
  setPreset(id: string): void {
    const next = resolveWeather({ clouds: this.opts.clouds, preset: id });
    if (this.opts.frozenS !== null) {
      this.system.set(next);
      this.system.advance(Math.max(0, this.opts.frozenS));
      this.ocean?.setSeaState(seaStateFromWeather(this.system.state));
      return;
    }
    const secs = 8;
    this.system.setTarget(next, secs);
    this.seaSwapState = seaStateFromWeather(next);
    this.seaSwapInS = secs * 0.5;
  }

  /** Step to the next weather in the list (Alt+W). Returns its name for the message on screen. */
  next(): WeatherState {
    const id = nextWeatherId(this.id);
    this.setPreset(id);
    return this.system.target;
  }

  info(): WeatherInfo {
    const s = this.system.state;
    return {
      id: this.system.target.id,
      label: this.system.target.label,
      windMs: s.windMs,
      windFromDeg: s.windFromDeg,
      overcast: this.overcast,
      rain: this.rainNow,
      inCloud: this.inCloud,
      sunVisible: this.sunVisCam,
      changing: this.system.changing,
    };
  }

  update(f: WeatherFrame): void {
    const dt = Math.min(Math.max(f.dt, 0), 0.1);
    const frozen = this.opts.frozenS !== null;
    const step = frozen || f.paused ? 0 : dt * f.warp;
    // Weather time passes only while the flight does (and not at all when it is frozen for a screenshot); a change in progress still finishes.
    if (!frozen) {
      this.system.advance(f.paused ? (this.system.changing ? dt : 0) : step);
      this.clock += step;
    }
    if (this.seaSwapInS !== null) {
      this.seaSwapInS -= dt;
      if (this.seaSwapInS <= 0 && this.seaSwapState) {
        this.ocean?.setSeaState(this.seaSwapState);
        this.seaSwapInS = null;
        this.seaSwapState = null;
      }
    }

    // Where the sun is (the time of day moves it; see sky.ts `setSun`), and the colours of the light it makes.
    this.sunEnu.set(SUN_DIRECTION.x, -SUN_DIRECTION.z, SUN_DIRECTION.y);
    this.sunLight?.position.copy(SUN_DIRECTION).multiplyScalar(1000);

    const cam = f.camera.position;
    const camE = cam.x;
    const camN = -cam.z;
    const camUp = cam.y;
    const sys = this.system;
    const s = sys.state;

    // How the camera is moving (for the rain's streaks): from where it was last frame, smoothed, and zero after a cut.
    if (this.havePrev && dt > 1e-4 && !f.paused) {
      const jump = cam.distanceTo(this.prevCam);
      if (jump > 3000) this.camVel.set(0, 0, 0);
      else this.camVel.lerp(new Vector3().subVectors(cam, this.prevCam).divideScalar(dt), 1 - Math.exp(-dt / 0.15));
      if (this.camVel.length() > 450) this.camVel.setLength(450);
    } else if (f.paused) {
      this.camVel.multiplyScalar(0.9);
    }
    this.prevCam.copy(cam);
    this.havePrev = true;

    // What the air is like here.
    this.rainNow = smooth(this.rainNow, this.opts.rain ? sys.rainAt(camE, camN, camUp) : 0, dt, 1.2);
    this.inCloud = smooth(this.inCloud, sys.cloudDensityAt(camE, camN, camUp), dt, 0.35);
    const sunAtCam = sys.sunTransmission(camE, camN, camUp, this.sunEnu);
    this.sunVisCam = smooth(this.sunVisCam, sunAtCam, dt, 0.5);
    const fe = f.focus.x;
    const fn = -f.focus.z;
    const sunAtFocus = sys.sunTransmission(fe, fn, f.focus.y, this.sunEnu);
    this.sunVis = smooth(this.sunVis, sunAtFocus, dt, 0.5);
    this.overcast = smooth(this.overcast, sys.overcast(), dt, 0.5);
    // Wet air: rain here, plus a share of the dull light of a rainy sky that is closed overall.
    const wetSky = Math.min(1, Math.max(this.rainNow, s.rain * Math.pow(this.overcast, 3) * 0.6));
    this.wet = smooth(this.wet, wetSky, dt, 1.5);

    // Colours of the sky, the haze, the sea's reflection and the sun's light (these shared colours drive the sky, the sea and the fog together).
    // Broken cloud leaves blue between the clouds, so the sky only greys as the whole sky closes (hence the power).
    applySkyWeather(Math.pow(this.overcast, 2.2), this.wet, this.sunVisCam);

    // Fog: thicker with the weather's haze, much thicker in rain, thickest inside cloud, and the colour of cloud inside it.
    if (this.fog) {
      const base = BASE_FOG * s.haze * (1 + 4.5 * this.rainNow);
      this.fog.density = base + CLOUD_FOG * this.inCloud * this.inCloud;
      this.fog.color.copy(HORIZON);
      const inside = Math.min(1, this.inCloud * 1.6);
      if (inside > 0.001) {
        const lit = 0.55 + 0.45 * this.sunVisCam;
        this.fog.color.lerp(new Color().copy(CLOUD_FOG_COLOUR).multiplyScalar(lit), inside);
      }
    }

    // Light on the aircraft and the things around it: the sun is dimmed by cloud in front of it, the sky lights what the sun does not.
    const light = SKY_LIGHT;
    if (this.sunLight) {
      this.sunLight.intensity = 3.1 * this.sunVis * (1 - 0.15 * this.wet) * light.beam;
      this.sunLight.color.copy(SUN_LIGHT_DAY).lerp(SUN_LIGHT_LOW, light.warmth * 0.9);
    }
    if (this.hemi) {
      // The sky keeps lighting things for a while after sunset, then only a little moon- and starlight is left.
      this.hemi.intensity = 1.5 * lerp(0.82, 1, this.sunVis) * (1 - 0.18 * this.wet) * (0.11 + 0.89 * light.day);
      this.hemi.color.copy(HEMI_SKY_DAY).lerp(HEMI_SKY_NIGHT, 1 - light.day).lerp(HEMI_SKY_DUSK, light.twilight * 0.35);
      this.hemi.groundColor.copy(HEMI_GROUND_DAY).lerp(HEMI_GROUND_NIGHT, 1 - light.day);
    }
    if (this.skyMaterial) (this.skyMaterial.uniforms.sunStrength as { value: number }).value = 1 - 0.5 * this.wet;

    // The cloud shader.
    f.camera.getWorldDirection(this.forward);
    const u = this.uniforms;
    setCloudLayers(u, sys, this.sunEnu, camE, camN);
    u.uWxLight.value.set(0.52, (1 - 0.14 * this.overcast - 0.1 * this.wet) * lerp(0.13, 1, light.day), 0.4, 0);
    // The ground and sea go orange as the sun gets low, and blue-grey at night (the photo of the ground is a sunlit picture, so it is only tinted).
    u.uWxGrade.value.setRGB(1, 1, 1).lerp(GRADE_LOW_SUN, light.warmth * 0.75).lerp(GRADE_NIGHT, light.night * 0.9);
    u.uWxTint.value.copy(SUN_TINT);
    u.uWxAmb.value.copy(HORIZON).lerp(ZENITH, 0.45).multiplyScalar(0.85 * lerp(0.82, 1, 1 - 0.3 * this.wet));
    u.uWxHaze.value.copy(HORIZON);
    const fov = (f.camera.fov * Math.PI) / 180;
    const hazeDensity = BASE_FOG * s.haze * (1 + 3 * this.wet) * 0.5;
    u.uWxView.value.set(hazeDensity, (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1), this.steps, 1 - 0.35 * this.wet);
    this.clouds.position.copy(cam);

    // Rain.
    if (this.opts.rain) {
      const w = sys.meanWind(Math.max(camUp, 10));
      this.windVec.set(w.east, 0, -w.north);
      this.rain.update(cam, this.windVec, this.camVel, this.clock, this.rainNow, this.forward, (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1), 0.45 + 0.55 * this.sunVisCam);
    }
  }
}
