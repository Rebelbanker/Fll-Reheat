import {
  Color, DataTexture, DirectionalLight, FogExp2, HalfFloatType, HemisphereLight, LinearFilter, Matrix4, Mesh, NearestFilter,
  RGBAFormat, SphereGeometry, UnsignedByteType, Vector2, Vector3, Vector4, type PerspectiveCamera, type Scene, type Texture,
} from 'three';
import { CloudShadowMap } from './cloudShadowMap';
import { QuadMesh, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import { uniform } from 'three/tsl';
import {
  BASE_HAZE_FOG, DEFAULT_WEATHER_ID, WeatherSystem, airTemperatureC, cloneWeather, cloudThickness, cloudTop, layerNoise, lumpSpacingM,
  nextWeatherId, precipSnowFraction, smoothstep, weatherPreset, type WeatherMap, type WeatherState,
} from '../sim';
import {
  createCloudCompositeMaterial, createCloudDenoiseMaterial, createCloudMarchMaterial, createSkyMirrorMaterial,
  type CloudCompositeNodes, type CloudDenoiseNodes, type CloudMarchNodes,
} from './cloudShader';
import { getCloudVolumeTextures, sampleShapeVolume3D, upgradeCloudVolumesWebGPU, type CloudVolumeTextures } from './cloudVolumes';
import type { Ocean } from './ocean';
import type { SeaState } from './oceanSpectrum';
import { Rain } from './rain';
import { HORIZON, MOON_BEAM, NIGHT_LIGHT, SKY_LIGHT, SUN_DIRECTION, SUN_TINT, ZENITH, applySkyWeather, physicalSkyRatio, updateSkySunStrength, updateSkyViewLut } from './sky';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { setStormCells } from './tsl/stormNodes';
import { SkyMirror } from './skyMirror';
import { cloudShadowUniforms, syncWeatherTslNodes, wxTslUniforms } from './tsl/weatherNodes';
import { makeWeatherUniforms, setCloudLayers, weatherMapTexture, type WeatherUniforms } from './weatherUniforms';

const SUN_LIGHT_DAY = new Color('#fff0d8');
const SUN_LIGHT_LOW = new Color('#ff9a55');
const HEMI_SKY_DAY = new Color('#c3d6ee');
/** Moonlight looks blue-white to an eye used to the dark. */
const MOON_LIGHT = new Color(0.72, 0.85, 1.0);
const AURORA_LIGHT = new Color(0.16, 0.95, 0.42);
const HEMI_SKY_NIGHT = new Color('#27385a');
const HEMI_SKY_DUSK = new Color('#e8b48e');
const HEMI_GROUND_DAY = new Color('#2a2e32');
const HEMI_GROUND_NIGHT = new Color('#14161c');
const GRADE_LOW_SUN = new Color(1.0, 0.7, 0.48);
const GRADE_NIGHT = new Color(0.63, 0.69, 0.83);
const FLASH_COLOR = new Color('#cfe4ff');

// The weather as the player sees it. The simulation owns the weather itself (src/sim/weather.ts: wind, cloud layers, rain); this module is the
// bridge to the picture. Every frame it hands the cloud layers to the TSL nodes, tints the sky, haze and sea for the weather, dims the sun when
// cloud is in front of it, thickens the fog in rain and inside cloud, and draws the rain.

export type CloudQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';

interface CloudTierCfg {
  scale: number;
  maxW: number;
  maxH: number;
  steps: number;
  sunTaps: number;
  crepuscular: number;
  detail: number;
}

const CLOUD_TIER_CFG: Record<Exclude<CloudQuality, 'off'>, CloudTierCfg> = {
  low: { scale: 0.35, maxW: 640, maxH: 360, steps: 22, sunTaps: 1, crepuscular: 0.0, detail: 0.65 },
  medium: { scale: 0.50, maxW: 960, maxH: 540, steps: 40, sunTaps: 2, crepuscular: 0.35, detail: 1.0 },
  high: { scale: 0.65, maxW: 1280, maxH: 720, steps: 50, sunTaps: 3, crepuscular: 0.70, detail: 1.0 },
  ultra: { scale: 0.75, maxW: 1600, maxH: 900, steps: 92, sunTaps: 5, crepuscular: 1.0, detail: 1.0 },
};

/** Normal clear-day haze (the fog density the game has always had); weather scales it. */
// The same haze the sensors see (src/sim/sensors/transmission.ts), so what you can see and what a TV seeker can see agree.
const BASE_FOG = BASE_HAZE_FOG;
/** How much more the fog thickens deep inside a solid cloud core (thin cloud wisps remain transparent). */
const CLOUD_FOG = 0.0038;
const CLOUD_FOG_COLOUR = new Color('#dce4ee');
const CLOUD_RADIUS_M = 90000;

const DUMMY_BLACK = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
DUMMY_BLACK.needsUpdate = true;

export interface WeatherOptions {
  /** Which weather to start in (`showers` unless asked otherwise). */
  preset: string;
  /** The weather itself, when it does not come from a preset (a campaign's moving weather). `preset` then names its nearest kind. */
  state?: WeatherState | null;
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
  /** Optional 2D synoptic weather map across Iceland & the GIUK Gap (null/omitted = spatially uniform preset). */
  weatherMap?: WeatherMap | null;
}

/** The sea that goes with a weather: the same wind, and the swell the weather brings. */
export function seaStateFromWeather(w: WeatherState): SeaState {
  return { windMs: w.windMs, windFromDeg: w.windFromDeg, swellHsM: w.swellHsM, swellPeriodS: w.swellPeriodS, swellFromDeg: w.swellFromDeg };
}

/** A weather ready to use: the chosen preset (or the default), with the old sea options laid over it and the cloud switched off if asked. */
export function resolveWeather(opts: Pick<WeatherOptions, 'preset' | 'state' | 'windMs' | 'windFromDeg' | 'swellHsM' | 'swellPeriodS' | 'swellFromDeg' | 'clouds'>): WeatherState {
  const w = opts.state ? cloneWeather(opts.state) : weatherPreset(opts.preset) ?? weatherPreset(DEFAULT_WEATHER_ID)!;
  if (opts.windMs !== undefined && Number.isFinite(opts.windMs)) w.windMs = Math.max(0, opts.windMs);
  if (opts.windFromDeg !== undefined && Number.isFinite(opts.windFromDeg)) w.windFromDeg = opts.windFromDeg;
  if (opts.swellHsM !== undefined && Number.isFinite(opts.swellHsM)) w.swellHsM = Math.max(0, opts.swellHsM);
  if (opts.swellPeriodS !== undefined && Number.isFinite(opts.swellPeriodS)) w.swellPeriodS = Math.max(4, opts.swellPeriodS);
  if (opts.swellFromDeg !== undefined && Number.isFinite(opts.swellFromDeg)) w.swellFromDeg = opts.swellFromDeg;
  if (opts.clouds === 'off') {
    for (const l of w.layers) l.cover = 0;
    w.storms = 0;
  }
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
  /** Thickness of the clear air of this country against sea air (TheaterMap.airHaze). */
  airClarity = 1;
  private groundGlow = 1;
  /** Light of the northern lights on the ground, 0 to 1 (nightSky.ts). */
  auroraLight = 0;
  private groundBounceDay = new Color(HEMI_GROUND_DAY);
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
  /** Distant rain curtains and rainbows on or off (for the check tools; the rain option switches them off as well). */
  curtains = true;
  /** For the check tools: multiplies the rain amount the curtains use (1 is the real amount). */
  curtainBoost = 1;
  /** For the check tools: 1 pretends the sun reaches the rain everywhere, so a rainbow shows. */
  bowForce = 0;
  /** Test switch (Build G3): 0 to 1, makes the ground and air wet whatever the weather (for looking at wet-ground reflections without waiting for a shower). */
  wetForce = 0;
  private inCloud = 0;
  private lightningFlash = 0;
  private cloudVeilCol = new Color('#dce4ee');
  private localHaze = 1;
  private localLabel = '';
  private seaSwapInS: number | null = null;
  private seaSwapState: SeaState | null = null;
  private quality: CloudQuality;
  private steps: number;
  private readonly uCloudCfg = uniform(new Vector4(44, 4, 0.35, 1.0));

  // Volumetric cloud pipeline (Pass 1 checkerboard MRT raymarch -> Pass 2 MRT temporal denoise + TAA -> Pass 3 composite).
  private readonly cloudMarch: CloudMarchNodes;
  private readonly cloudMarchQuad: QuadMesh;
  private readonly cloudDenoiseQuad: QuadMesh;
  private readonly cloudDenoise: CloudDenoiseNodes;
  private readonly cloudComposite: CloudCompositeNodes;
  private cloudRawRT: RenderTarget | null = null;
  private cloudHistRT: [RenderTarget, RenderTarget] | null = null;
  private cloudHistIdx = 0;
  private cloudHasHistory = false;
  private shadowMap: CloudShadowMap | null = null;
  private cloudFrame = 0;
  /** The sky and clouds that water mirrors (made when first wanted). */
  private skyMirror: SkyMirror | null = null;
  private readonly prevViewRot = new Matrix4();
  private readonly prevProj = new Matrix4();
  private readonly prevCamPos = new Vector3();
  private readonly tmpCurrViewRot = new Matrix4();
  private readonly tmpCurrVP = new Matrix4();
  private readonly tmpPrevViewRel = new Matrix4();
  private readonly tmpCamDelta = new Vector3();
  private readonly vpSize = new Vector2();
  private readonly volumes: CloudVolumeTextures;

  constructor(opts: WeatherOptions) {
    this.opts = { ...opts };
    this.quality = opts.clouds;
    const wxMap = opts.clouds === 'off' ? null : (opts.weatherMap ?? null);
    this.system = new WeatherSystem(resolveWeather(opts), undefined, wxMap);
    this.volumes = getCloudVolumeTextures();
    this.uniforms = makeWeatherUniforms(this.system.noise, wxMap);
    const tier = CLOUD_TIER_CFG[opts.clouds === 'off' ? 'low' : opts.clouds];
    this.steps = tier.steps;
    this.uCloudCfg.value.set(tier.steps, tier.sunTaps, tier.crepuscular, tier.detail);
    if (opts.frozenS !== null) this.system.advance(Math.max(0, opts.frozenS));
    syncWeatherTslNodes(this.uniforms);

    const sphereGeo = new SphereGeometry(CLOUD_RADIUS_M, 48, 24);

    // Pass 1: half-width checkerboard volumetric TSL MRT raymarch
    this.cloudMarch = createCloudMarchMaterial(this.uCloudCfg);
    this.cloudMarchQuad = new QuadMesh(this.cloudMarch.material);

    // Pass 2: MRT spatial 3x3 bilateral denoise + variance-bounded camera-reprojected TAA
    this.cloudDenoise = createCloudDenoiseMaterial(DUMMY_BLACK);
    this.cloudDenoiseQuad = new QuadMesh(this.cloudDenoise.material);

    // Pass 3: full-res main-scene premultiplied composite with hardware depth occlusion
    this.cloudComposite = createCloudCompositeMaterial(DUMMY_BLACK);
    this.clouds = new Mesh(sphereGeo, this.cloudComposite.material);
    this.clouds.frustumCulled = false;
    this.clouds.renderOrder = 10;
    this.clouds.visible = opts.clouds !== 'off';
    this.rain = new Rain();
    if (!opts.rain) this.rain.mesh.visible = false;
    // Colours and light settle at once on the first frame instead of fading in.
    this.overcast = this.system.localOvercastAt(0, 0);
    this.localHaze = this.system.localHazeAt(0, 0);
    this.localLabel = this.system.localLabelAt(0, 0);
  }

  /** This frame's cloud picture and its distances (for what is drawn after the clouds and may be behind them); null when no cloud is drawn. */
  get cloudPicture(): { colour: Texture; depth: Texture } | null {
    if (!this.clouds.visible || !this.cloudHistRT) return null;
    return { colour: this.cloudComposite.uCloudSmooth.value, depth: this.cloudComposite.uCloudDepth.value };
  }

  get cloudQuality(): CloudQuality {
    return this.quality;
  }

  /** Change volumetric cloud tier live (adjusts raymarch steps, sun taps, crepuscular rays, and render scale). */
  setQuality(q: CloudQuality): void {
    if (this.quality === q) return;
    const wasOff = this.quality === 'off';
    this.quality = q;
    this.opts.clouds = q;
    this.clouds.visible = q !== 'off';
    if (q === 'off') {
      for (const l of this.system.state.layers) l.cover = 0;
      this.cloudHasHistory = false;
      return;
    }
    if (wasOff) {
      this.system.set(resolveWeather({ ...this.opts, preset: this.id, state: this.opts.state?.id === this.id ? this.opts.state : null, clouds: q }));
    }
    const tier = CLOUD_TIER_CFG[q];
    this.steps = tier.steps;
    this.uCloudCfg.value.set(tier.steps, tier.sunTaps, tier.crepuscular, tier.detail);
    this.cloudHasHistory = false;
    this.skyMirror?.reset();
  }

  /**
   * Renders the scaled volumetric cloud pass and 3x3 depth-aware denoiser into offscreen targets.
   * Call once per frame immediately before `renderer.render(scene, camera)`.
   */
  renderClouds(renderer: WebGPURenderer, camera: PerspectiveCamera, mirrored = false): void {
    this.shadowMap ??= new CloudShadowMap();
    this.shadowMap.update(renderer, this.clouds.visible && this.quality !== 'off');
    if (!this.clouds.visible || this.quality === 'off') {
      this.skyMirror?.reset();
      return;
    }
    if (upgradeCloudVolumesWebGPU(renderer, this.volumes)) {
      this.uniforms.uWxShape3D.value = this.volumes.shape;
      this.uniforms.uWxDetail3D.value = this.volumes.detail;
      syncWeatherTslNodes(this.uniforms);
    }

    const tier = CLOUD_TIER_CFG[this.quality];
    renderer.getDrawingBufferSize(this.vpSize);
    const fullW = Math.max(this.vpSize.x, 2);
    const fullH = Math.max(this.vpSize.y, 2);
    const scale = Math.min(tier.scale, tier.maxW / fullW, tier.maxH / fullH);
    const cw = Math.max(Math.round(fullW * scale) & ~1, 120);
    const rawW = cw >> 1;
    const ch = Math.max(Math.round(fullH * scale), 68);

    if (!this.cloudRawRT || !this.cloudHistRT || this.cloudRawRT.width !== rawW || this.cloudRawRT.height !== ch) {
      this.cloudRawRT?.dispose();
      this.cloudHistRT?.[0].dispose();
      this.cloudHistRT?.[1].dispose();
      const makeMrt = (w: number, h: number, colFilter: typeof NearestFilter | typeof LinearFilter, depthFilter: typeof NearestFilter | typeof LinearFilter) => {
        const rt = new RenderTarget(w, h, {
          count: 2,
          type: HalfFloatType,
          format: RGBAFormat,
          depthBuffer: false,
          stencilBuffer: false,
          minFilter: colFilter,
          magFilter: colFilter,
          generateMipmaps: false,
        });
        rt.textures[0]!.name = 'output';
        rt.textures[1]!.name = 'dist';
        rt.textures[0]!.minFilter = colFilter;
        rt.textures[0]!.magFilter = colFilter;
        rt.textures[1]!.minFilter = depthFilter;
        rt.textures[1]!.magFilter = depthFilter;
        return rt;
      };
      this.cloudRawRT = makeMrt(rawW, ch, NearestFilter, NearestFilter);
      this.cloudHistRT = [makeMrt(cw, ch, LinearFilter, LinearFilter), makeMrt(cw, ch, LinearFilter, LinearFilter)];
      this.cloudHistIdx = 0;
      this.cloudHasHistory = false;
      this.cloudDenoise.uCloudRaw.value = this.cloudRawRT.textures[0]!;
      this.cloudDenoise.uCloudDepth.value = this.cloudRawRT.textures[1]!;
    }

    camera.updateMatrixWorld();
    this.tmpCurrViewRot.copy(camera.matrixWorldInverse);
    this.tmpCurrViewRot.elements[12] = 0;
    this.tmpCurrViewRot.elements[13] = 0;
    this.tmpCurrViewRot.elements[14] = 0;
    this.tmpCurrVP.multiplyMatrices(camera.projectionMatrix, this.tmpCurrViewRot);
    const invCurr = this.cloudDenoise.uInvCurrVP.value.copy(this.tmpCurrVP).invert();
    this.cloudMarch.uInvCurrVP.value.copy(invCurr);

    this.tmpCamDelta.subVectors(camera.position, this.prevCamPos);
    const validHist = this.cloudHasHistory && this.tmpCamDelta.lengthSq() < 2500 * 2500;
    if (validHist) {
      this.tmpCamDelta.applyMatrix4(this.prevViewRot);
      this.tmpPrevViewRel.copy(this.prevViewRot);
      this.tmpPrevViewRel.elements[12] = this.tmpCamDelta.x;
      this.tmpPrevViewRel.elements[13] = this.tmpCamDelta.y;
      this.tmpPrevViewRel.elements[14] = this.tmpCamDelta.z;
      this.cloudDenoise.uPrevVP.value.multiplyMatrices(this.prevProj, this.tmpPrevViewRel);
    }

    const readRT = this.cloudHistRT[this.cloudHistIdx]!;
    const writeIdx = this.cloudHistIdx ^ 1;
    const writeRT = this.cloudHistRT[writeIdx]!;
    const parity = this.cloudFrame & 1;

    this.uniforms.uWxFrame.value = this.cloudFrame;
    syncWeatherTslNodes(this.uniforms);
    this.cloudMarch.uFullSize.value.set(cw, ch);
    this.cloudMarch.uCloudParity.value = parity;
    this.cloudMarch.uCamAlt.value = camera.position.y;
    this.cloudDenoise.uCloudHist.value = readRT.textures[0]!;
    this.cloudDenoise.uCloudHistDepth.value = readRT.textures[1]!;
    this.cloudDenoise.uHasHistory.value = validHist ? 1 : 0;
    this.cloudDenoise.uCloudTexel.value.set(1 / cw, 1 / ch);
    this.cloudDenoise.uFullSize.value.set(cw, ch);
    this.cloudDenoise.uCloudParity.value = parity;
    this.cloudComposite.uCloudSize.value.set(cw, ch);
    this.cloudComposite.uFrame.value = this.cloudFrame & 63;
    this.cloudComposite.uCloudSmooth.value = writeRT.textures[0]!;
    this.cloudComposite.uCloudDepth.value = writeRT.textures[1]!;

    if (mirrored) {
      this.skyMirror ??= new SkyMirror(createSkyMirrorMaterial(this.uCloudCfg));
      let baseM = 5000;
      for (const l of this.system.state.layers) if (l.cover > 0.05) baseM = Math.min(baseM, l.baseM);
      this.skyMirror.update(renderer, camera, baseM, this.ocean?.surface.windMs ?? 7);
    } else this.skyMirror?.reset();

    const prevRT = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(this.cloudRawRT);
    this.cloudMarchQuad.render(renderer);
    renderer.setRenderTarget(writeRT);
    this.cloudDenoiseQuad.render(renderer);
    renderer.setRenderTarget(prevRT);
    renderer.autoClear = prevAutoClear;

    this.prevViewRot.copy(this.tmpCurrViewRot);
    this.prevProj.copy(camera.projectionMatrix);
    this.prevCamPos.copy(camera.position);
    this.cloudHasHistory = true;
    this.cloudHistIdx = writeIdx;
    this.cloudFrame = (this.cloudFrame + 1) & 1023;
  }

  /** Replace or clear the synoptic weather map at runtime (uploads new GPU texture). */
  setWeatherMap(map: WeatherMap | null): void {
    const nextMap = this.opts.clouds === 'off' ? null : map;
    this.system.weatherMap = nextMap;
    this.uniforms.uWxMap.value.dispose();
    this.uniforms.uWxMap.value = weatherMapTexture(nextMap);
    this.skyMirror?.reset();
    this.uniforms.uWxMapOn.value = nextMap ? 1 : 0;
    syncWeatherTslNodes(this.uniforms);
  }

  /** Hands the rig the parts of the scene it tunes. Call once after they exist. */
  attach(parts: { scene: Scene; sun: DirectionalLight; hemi: HemisphereLight; fog: FogExp2; sky: Mesh; ocean: Ocean }): void {
    this.ocean = parts.ocean;
    this.sunLight = parts.sun;
    this.hemi = parts.hemi;
    this.fog = parts.fog;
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

  /** Set theater daytime ground-bounce RGB (e.g. cool bright snow bounce for March Iceland vs dark earth). */
  setGroundBounceColor(rgb: readonly [number, number, number]): void {
    this.groundBounceDay.setRGB(rgb[0], rgb[1], rgb[2]);
  }

  /** How snowy the ground around the camera is, 0 to 1: over the sea and dark lava less light comes from below. */
  setGroundGlow(k: number, dt: number): void {
    // Never fully off: what is seen from over the sea may itself stand on snow.
    this.groundGlow = smooth(this.groundGlow, 0.35 + 0.65 * k, dt, 1.5);
  }

  /** Set transient lightning sky/sun ambient flash (0..1) from LightningSystem. */
  setLightningFlash(flash: number): void {
    this.lightningFlash = Math.max(0, Math.min(1, flash));
  }

  /** Normalized cloud-interior milk-out factor (0 in clear air .. 1 deep in dense cloud core). */
  get cloudInterior(): number {
    return smoothstep(0.38, 0.94, this.inCloud);
  }

  /** Sun/lightning-aware tint for the camera cloud-interior veil. */
  get cloudVeilColor(): Color {
    const dayScale = (0.14 + 0.86 * SKY_LIGHT.day) * (0.68 + 0.32 * this.sunVisCam);
    this.cloudVeilCol.copy(CLOUD_FOG_COLOUR).multiplyScalar(dayScale);
    if (this.lightningFlash > 0.01) this.cloudVeilCol.lerp(FLASH_COLOR, Math.min(0.75, this.lightningFlash * 0.75));
    return this.cloudVeilCol;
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
      label: this.localLabel || this.system.target.label,
      windMs: s.windMs,
      windFromDeg: s.windFromDeg,
      overcast: this.overcast,
      rain: this.rainNow,
      inCloud: this.inCloud,
      sunVisible: this.sunVisCam,
      changing: this.system.changing,
    };
  }

  /** How much of the falling rain or snow is drawn at a height: none beside or above the upper half of the cloud it falls from, unless the camera is inside it. */
  private fallsHere(camUp: number): number {
    let best = this.system.storms.airAt(this.prevCam.x, -this.prevCam.z, camUp).rain;
    for (const l of this.system.state.layers) {
      if (l.precip <= 0.01) continue;
      best = Math.max(best, 1 - smoothstep(0.3, 0.55, (camUp - l.baseM) / l.thicknessM));
    }
    return Math.max(best, Math.min(1, this.inCloud * 2));
  }

  /**
   * Evaluates the ACTUAL sculpted 3D volumetric cloud density at the camera position (matching wxSampleDensityFast
   * in cloudShader.ts). Prevents premature grey in-cloud fog when flying in clear carved pockets beside/under clouds!
   */
  private visualCloudDensityAt(camE: number, camN: number, camUp: number): number {
    if (!this.clouds.visible) return 0;
    const sys = this.system;
    let best = sys.storms.airAt(camE, camN, camUp).cloud;
    for (let i = 0; i < sys.state.layers.length; i++) {
      const l = sys.effectiveLayerAt(i, camE, camN);
      if (l.cover <= 0.01 || l.streak > 0.3 || camUp <= l.baseM || camUp >= l.baseM + l.thicknessM) continue;
      const d = sys.drift[i]!;
      const qx = camE - d[0];
      const qy = camN - d[1];
      const h01 = (camUp - l.baseM) / l.thicknessM;
      const shapeScale = lumpSpacingM(l.cellM, l.thicknessM);
      const swayM = Math.min(Math.max(l.thicknessM * 0.17, 100), 420) * smoothstep(0, 0.3, h01) * smoothstep(0.3, 0.65, l.puff);
      const px = qx + swayM * Math.sin((qy / shapeScale) * Math.PI * 2 + h01 * 4.4);
      const py = qy + swayM * Math.sin((qx / shapeScale) * Math.PI * 2 - h01 * 3.7);
      const shapeScaleZ = Math.min(Math.max(l.thicknessM * 1.15, 950), 2900);
      const cs = Math.cos(l.alignRad);
      const sn = Math.sin(l.alignRad);
      const sx = qx + cs * (h01 * l.thicknessM * 0.16);
      const sy = qy + sn * (h01 * l.thicknessM * 0.16);
      const [, sg, sb] = sampleShapeVolume3D(this.volumes, sx / shapeScale, sy / shapeScale, (h01 * l.thicknessM) / shapeScaleZ + i * 0.37);

      const lean = Math.min(Math.max(l.thicknessM * 1.9, 650), 2200) * lerp(0.55, 1, smoothstep(0.02, 0.35, h01)) * smoothstep(0.3, 0.65, l.puff);
      const th = cloudThickness(l, layerNoise(l, sys.noise, px + Math.max(-0.2, Math.min(0.2, sg - 0.42)) * lean, py + Math.max(-0.2, Math.min(0.2, sb - 0.42)) * lean));
      if (th < 0.005) continue;
      const thB = Math.max(0, Math.min(1, th + (sg - 0.38) * lerp(0.25, 0.75, l.puff) * smoothstep(0.02, 0.35, h01) * smoothstep(0, 0.22, th)));
      const baseMod = (sg - 0.5) * 0.11 * (1 - smoothstep(0, 0.35, h01));
      const hEff = Math.max(0, Math.min(1, h01 + baseMod));
      const topRaw = cloudTop(l, thB) * lerp(0.70, 1.12, sg * 0.6 + sb * 0.4);
      const topMod = Math.max(0.06, Math.min(0.98, Math.min(topRaw, 0.72) + 0.25 * (1 - Math.exp(-Math.max(topRaw - 0.72, 0) / 0.25))));
      const baseRound = smoothstep(0, lerp(0.24, 0.16, l.puff), hEff);
      const topRound = 1 - smoothstep(topMod * lerp(0.6, 0.32, l.puff), Math.max(topMod, 0.05), hEff);
      const hGrad = baseRound * topRound;
      if (hGrad < 0.01) continue;

      const billow = Math.max(0, Math.min(1, (sg * 0.7 + sb * 0.3 - 0.2) * 2.6));
      const inside = smoothstep(0, lerp(0.45, 0.3, l.puff), thB) * hGrad;
      const bite = lerp(0.34, 0.5, l.puff) - 0.08 * Math.min(1, l.precip);
      const dens = smoothstep(0, lerp(0.55, 0.24, l.puff), inside - (1 - billow) * bite) * Math.min(1, l.density * 1.25);
      if (dens > best) best = dens;
    }
    return best;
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
    // Use the exact sculpted 3D visual cloud density so clear carved air beside/below clouds never triggers grey fog!
    this.inCloud = smooth(this.inCloud, this.visualCloudDensityAt(camE, camN, camUp), dt, 0.25);
    const sunAtCam = sys.sunTransmission(camE, camN, camUp, this.sunEnu);
    this.sunVisCam = smooth(this.sunVisCam, sunAtCam, dt, 0.5);
    const fe = f.focus.x;
    const fn = -f.focus.z;
    const sunAtFocus = sys.sunTransmission(fe, fn, f.focus.y, this.sunEnu);
    this.sunVis = smooth(this.sunVis, sunAtFocus, dt, 0.5);
    this.overcast = smooth(this.overcast, sys.localOvercastAt(camE, camN), dt, 0.8);
    this.localHaze = smooth(this.localHaze, sys.localHazeAt(camE, camN), dt, 1.4);
    this.localLabel = sys.localLabelAt(camE, camN);
    // Wet air: rain here, plus a share of the dull light of a rainy sky that is closed overall.
    const localRainFactor = sys.localRainFactorAt(camE, camN);
    const wetSky = Math.min(1, Math.max(this.rainNow, localRainFactor * Math.pow(this.overcast, 3) * 0.6, this.wetForce));
    this.wet = smooth(this.wet, wetSky, dt, 1.5);

    // Colours of the sky, the haze, the sea's reflection and the sun's light (these shared colours drive the sky, the sea and the fog together).
    // Broken cloud leaves crisp blue between the clouds, so the sky only greys as the deck closes nearly solid.
    applySkyWeather(Math.pow(this.overcast, 2.7), this.wet, this.sunVisCam);
    updateSkyViewLut(camUp, Math.max(0.6, Math.min(2.2, this.localHaze)));

    // Fog: crisp outside clouds; thin wispy cloud edges stay transparent; only deep inside a dense cloud core does IMC mist build.
    const base = BASE_FOG * this.airClarity * this.localHaze * (1 + 3.2 * this.rainNow);
    atmoUniforms.hazeDensity.value = base;
    if (this.fog) {
      const core = smoothstep(0.24, 0.90, this.inCloud);
      this.fog.density = base + CLOUD_FOG * core * core * core;
      this.fog.color.copy(HORIZON);
      const inside = core * core * 0.85;
      if (inside > 0.001) {
        const lit = 0.72 + 0.28 * this.sunVisCam;
        this.fog.color.lerp(new Color().copy(CLOUD_FOG_COLOUR).multiplyScalar(lit), inside);
      }
    }

    // Light on the aircraft and the things around it: cinematic high-contrast sun-to-sky ratio so ridges and cloud-gap pools pop.
    const light = SKY_LIGHT;
    const flashBoost = this.lightningFlash;
    if (this.sunLight) {
      this.sunLight.intensity = 4.25 * this.sunVis * (1 - 0.16 * this.wet) * light.beam + flashBoost * 1.6;
      const phys = physicalSkyRatio();
      if (NIGHT_LIGHT.beam > 0) this.sunLight.color.copy(MOON_LIGHT);
      else if (phys) {
        // Build C5a: the daylight colour scaled by how the physical atmosphere reddens the sun (1 at the default afternoon).
        this.sunLight.color.setRGB(SUN_LIGHT_DAY.r * phys.sunTintRatio[0], SUN_LIGHT_DAY.g * phys.sunTintRatio[1], SUN_LIGHT_DAY.b * phys.sunTintRatio[2]);
      } else {
        this.sunLight.color.copy(SUN_LIGHT_DAY).lerp(SUN_LIGHT_LOW, light.warmth * 0.9);
      }
      if (flashBoost > 0.01) this.sunLight.color.lerp(FLASH_COLOR, Math.min(0.7, flashBoost));
    }
    if (this.hemi) {
      // The sky keeps lighting things for a while after sunset, then only a little moon- and starlight is left.
      this.hemi.intensity = 1.05 * lerp(0.76, 1, this.sunVis) * (1 - 0.16 * this.wet) * (0.11 + 0.89 * light.day) + flashBoost * 1.1;
      this.hemi.color.copy(HEMI_SKY_DAY);
      const physHemi = physicalSkyRatio();
      if (physHemi) {
        // The sky's mean colour follows the sun's height too (bluer at noon, warmer near the horizon).
        this.hemi.color.setRGB(HEMI_SKY_DAY.r * physHemi.ambient[0], HEMI_SKY_DAY.g * physHemi.ambient[1], HEMI_SKY_DAY.b * physHemi.ambient[2]);
      }
      this.hemi.color.lerp(HEMI_SKY_NIGHT, 1 - light.day).lerp(HEMI_SKY_DUSK, light.twilight * (physHemi ? 0.2 : 0.35));
      if (this.auroraLight > 0.01) {
        // A great display lights snow a faint green.
        this.hemi.color.lerp(AURORA_LIGHT, 0.018 * this.auroraLight);
        this.hemi.intensity *= 1 + 0.25 * this.auroraLight;
      }
      if (flashBoost > 0.01) this.hemi.color.lerp(FLASH_COLOR, Math.min(0.65, flashBoost * 0.65));
      this.hemi.groundColor.copy(HEMI_GROUND_DAY).lerp(this.groundBounceDay, this.groundGlow).lerp(HEMI_GROUND_NIGHT, 1 - light.day);
    }
    updateSkySunStrength(1 - 0.5 * this.wet);

    // The cloud shader.
    f.camera.getWorldDirection(this.forward);
    const u = this.uniforms;
    setCloudLayers(u, sys, this.sunEnu, camE, camN);
    setStormCells(this.clouds.visible ? sys : null, camE, camN, this.sunEnu);
    // How much of the light on the ground comes straight from the sun (or the moon) and can cast cloud shadows.
    const cast = NIGHT_LIGHT.beam > 0 ? NIGHT_LIGHT.beam / MOON_BEAM : Math.sqrt(light.beam);
    cloudShadowUniforms.cast.value.set(Math.min(1, cast), 1 - this.overcast);
    u.uWxLight.value.set(0.36, (1 - 0.14 * this.overcast - 0.1 * this.wet) * lerp(0.13, 1, light.day), 0.4, this.wet);
    // The ground and sea go orange as the sun gets low, and blue-grey at night (the photo of the ground is a sunlit picture, so it is only tinted).
    u.uWxGrade.value.setRGB(1, 1, 1).lerp(GRADE_LOW_SUN, light.warmth * 0.75).lerp(GRADE_NIGHT, light.night * 0.9);
    u.uWxTint.value.copy(SUN_TINT);
    u.uWxAmb.value.copy(HORIZON).lerp(ZENITH, 0.42).multiplyScalar(0.95 * lerp(0.84, 1, 1 - 0.28 * this.wet));
    u.uWxHaze.value.copy(HORIZON);
    u.uWxZenith.value.copy(ZENITH);
    u.uWxTime.value = this.clock;
    atmoUniforms.time.value = this.clock;
    const fov = (f.camera.fov * Math.PI) / 180;
    const hazeDensity = BASE_FOG * this.airClarity * this.localHaze * (1 + 2.6 * this.wet) * 0.42;
    u.uWxView.value.set(hazeDensity, (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1), this.steps, 1 - 0.30 * this.wet);
    syncWeatherTslNodes(u);
    // Rain curtains in the distance follow the same rain amount as the simulation (sim/weather.ts rainAt).
    wxTslUniforms.rainK.value = this.opts.rain && this.curtains ? (u.uWxMapOn.value >= 0.5 ? 1.15 : sys.state.rain) * this.curtainBoost : 0;
    wxTslUniforms.bowForce.value = this.bowForce;
    this.clouds.position.copy(cam);

    // Rain & cloud-interior condensation wisps.
    const wisp = this.cloudInterior * 0.78;
    if (this.opts.rain || wisp > 0.05) {
      const w = sys.meanWind(Math.max(camUp, 10));
      this.windVec.set(w.east, 0, -w.north);
      const rainAmt = this.opts.rain ? this.rainNow * this.fallsHere(camUp) : 0;
      const rainLight = Math.max(0.14, (0.45 + 0.55 * this.sunVisCam) * (0.16 + 0.84 * light.day) + flashBoost * 0.6);
      const camTempC = airTemperatureC(Math.max(0, camUp), sys.seaLevelTempAt(camE, camN));
      const snowFrac = precipSnowFraction(camTempC);
      this.rain.update(
        cam,
        this.windVec,
        this.camVel,
        this.clock,
        rainAmt,
        this.forward,
        (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1),
        rainLight,
        wisp,
        snowFrac,
      );
    } else {
      this.rain.mesh.visible = false;
    }
  }
}
