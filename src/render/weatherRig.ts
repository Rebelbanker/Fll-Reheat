import {
  BackSide, BufferAttribute, BufferGeometry, Color, DirectionalLight, FogExp2, GLSL3, HalfFloatType, HemisphereLight,
  LinearFilter, Matrix4, Mesh, NearestFilter, NoBlending, OrthographicCamera, RGBAFormat, Scene, ShaderMaterial, SphereGeometry,
  UnsignedByteType, Vector2, Vector3, WebGLRenderTarget, type PerspectiveCamera, type WebGLRenderer,
} from 'three';
import { BASE_HAZE_FOG, DEFAULT_WEATHER_ID, WeatherSystem, cloudThickness, cloudTop, layerNoise, nextWeatherId, smoothstep, weatherPreset, type WeatherMap, type WeatherState } from '../sim';
import {
  CLOUD_COMPOSITE_FRAGMENT, CLOUD_DENOISE_FRAGMENT, CLOUD_DENOISE_VERTEX, CLOUD_MARCH_VERTEX, CLOUD_VERTEX, cloudSkyFragment,
} from './cloudShader';
import { getCloudVolumeTextures, sampleShapeVolume3D, type CloudVolumeTextures } from './cloudVolumes';
import type { Ocean } from './ocean';
import type { SeaState } from './oceanSpectrum';
import { Rain } from './rain';
import { HORIZON, SKY_LIGHT, SUN_DIRECTION, SUN_TINT, ZENITH, applySkyWeather } from './sky';
import { makeWeatherUniforms, setCloudLayers, weatherMapTexture, type WeatherUniforms } from './weatherUniforms';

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
/** Steps along each line of sight in the half-resolution volumetric cloud pass (smoothed by 3x3 depth-aware denoiser). */
const STEPS: Record<Exclude<CloudQuality, 'off'>, number> = { low: 18, medium: 26, high: 36 };
const MAX_STEPS = 36;
const MAX_CLOUD_W = 960;
const MAX_CLOUD_H = 540;

/** Normal clear-day haze (the fog density the game has always had); weather scales it. */
// The same haze the sensors see (src/sim/sensors/transmission.ts), so what you can see and what a TV seeker can see agree.
const BASE_FOG = BASE_HAZE_FOG;
/** How much more the fog thickens deep inside a solid cloud core (thin cloud wisps remain transparent). */
const CLOUD_FOG = 0.0038;
const CLOUD_FOG_COLOUR = new Color('#dce4ee');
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
  /** Optional 2D synoptic weather map across Iceland & the GIUK Gap (null/omitted = spatially uniform preset). */
  weatherMap?: WeatherMap | null;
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
  private localHaze = 1;
  private localLabel = '';
  private seaSwapInS: number | null = null;
  private seaSwapState: SeaState | null = null;
  private steps: number;

  // Half-resolution volumetric cloud render pipeline (Pass 1 MRT raymarch -> Pass 2 MRT denoise + TAA -> Pass 3 composite).
  private readonly cloudMarchScene = new Scene();
  private readonly cloudMarchMesh: Mesh;
  private readonly cloudDenoiseScene = new Scene();
  private readonly cloudDenoiseCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly cloudDenoiseMat: ShaderMaterial;
  private readonly cloudCompositeMat: ShaderMaterial;
  private cloudRawRT: WebGLRenderTarget | null = null;
  private cloudHistRT: [WebGLRenderTarget, WebGLRenderTarget] | null = null;
  private cloudHistIdx = 0;
  private cloudHasHistory = false;
  private cloudFrame = 0;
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
    this.opts = opts;
    const wxMap = opts.clouds === 'off' ? null : (opts.weatherMap ?? null);
    this.system = new WeatherSystem(resolveWeather(opts), undefined, wxMap);
    this.volumes = getCloudVolumeTextures();
    this.uniforms = makeWeatherUniforms(this.system.noise, wxMap);
    this.steps = STEPS[opts.clouds === 'off' ? 'low' : opts.clouds];
    if (opts.frozenS !== null) this.system.advance(Math.max(0, opts.frozenS));

    const sphereGeo = new SphereGeometry(CLOUD_RADIUS_M, 48, 24);

    // Pass 1: half-res MRT volumetric raymarch (GLSL3)
    const marchMat = new ShaderMaterial({
      glslVersion: GLSL3,
      side: BackSide,
      transparent: false,
      blending: NoBlending,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: this.uniforms,
      vertexShader: CLOUD_MARCH_VERTEX,
      fragmentShader: cloudSkyFragment(MAX_STEPS),
    });
    this.cloudMarchMesh = new Mesh(sphereGeo, marchMat);
    this.cloudMarchMesh.frustumCulled = false;
    this.cloudMarchScene.add(this.cloudMarchMesh);

    // Pass 2: half-res GLSL3 MRT spatial 3x3 denoise + alpha-weighted smooth depth + camera-reprojected TAA
    const tri = new BufferGeometry();
    tri.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.cloudDenoiseMat = new ShaderMaterial({
      glslVersion: GLSL3,
      depthTest: false,
      depthWrite: false,
      fog: false,
      blending: NoBlending,
      uniforms: {
        uCloudRaw: { value: null },
        uCloudDepth: { value: null },
        uCloudHist: { value: null },
        uCloudHistDepth: { value: null },
        uCloudTexel: { value: new Vector2(1 / 640, 1 / 360) },
        uInvCurrVP: { value: new Matrix4() },
        uPrevVP: { value: new Matrix4() },
        uHasHistory: { value: 0 },
      },
      vertexShader: CLOUD_DENOISE_VERTEX,
      fragmentShader: CLOUD_DENOISE_FRAGMENT,
    });
    const denoiseQuad = new Mesh(tri, this.cloudDenoiseMat);
    denoiseQuad.frustumCulled = false;
    this.cloudDenoiseScene.add(denoiseQuad);

    // Pass 3: full-res main-scene composite with hardware bilinear upsample + exact gl_FragDepth
    this.cloudCompositeMat = new ShaderMaterial({
      side: BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
      uniforms: {
        uCloudSmooth: { value: null },
        uCloudDepth: { value: null },
        uCloudViewport: { value: new Vector2(1280, 720) },
      },
      vertexShader: CLOUD_VERTEX,
      fragmentShader: CLOUD_COMPOSITE_FRAGMENT,
    });
    this.clouds = new Mesh(sphereGeo, this.cloudCompositeMat);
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

  /**
   * Renders the half-resolution volumetric cloud pass and 3x3 depth-aware denoiser into offscreen targets.
   * Call once per frame immediately before `renderer.render(scene, camera)`.
   */
  renderClouds(renderer: WebGLRenderer, camera: PerspectiveCamera): void {
    if (!this.clouds.visible) return;
    renderer.getDrawingBufferSize(this.vpSize);
    const fullW = Math.max(this.vpSize.x, 2);
    const fullH = Math.max(this.vpSize.y, 2);
    const scale = Math.min(0.5, MAX_CLOUD_W / fullW, MAX_CLOUD_H / fullH);
    const cw = Math.max(Math.round(fullW * scale), 120);
    const ch = Math.max(Math.round(fullH * scale), 68);

    if (!this.cloudRawRT || !this.cloudHistRT || this.cloudRawRT.width !== cw || this.cloudRawRT.height !== ch) {
      this.cloudRawRT?.dispose();
      this.cloudHistRT?.[0].dispose();
      this.cloudHistRT?.[1].dispose();
      const hasFloat = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
      const rtType = hasFloat ? HalfFloatType : UnsignedByteType;
      const makeMrt = (depthFilter: typeof NearestFilter | typeof LinearFilter) => {
        const rt = new WebGLRenderTarget(cw, ch, {
          count: 2,
          type: rtType,
          format: RGBAFormat,
          depthBuffer: false,
          stencilBuffer: false,
          minFilter: LinearFilter,
          magFilter: LinearFilter,
          generateMipmaps: false,
        });
        rt.textures[1]!.minFilter = depthFilter;
        rt.textures[1]!.magFilter = depthFilter;
        return rt;
      };
      // Pass 1 raw depth uses NearestFilter; Pass 2 outputs alpha-weighted smooth depth that interpolates cleanly!
      this.cloudRawRT = makeMrt(NearestFilter);
      this.cloudHistRT = [makeMrt(LinearFilter), makeMrt(LinearFilter)];
      this.cloudHistIdx = 0;
      this.cloudHasHistory = false;
      this.cloudDenoiseMat.uniforms.uCloudRaw!.value = this.cloudRawRT.textures[0];
      this.cloudDenoiseMat.uniforms.uCloudDepth!.value = this.cloudRawRT.textures[1];
    }

    camera.updateMatrixWorld();
    this.tmpCurrViewRot.copy(camera.matrixWorldInverse);
    this.tmpCurrViewRot.elements[12] = 0;
    this.tmpCurrViewRot.elements[13] = 0;
    this.tmpCurrViewRot.elements[14] = 0;
    this.tmpCurrVP.multiplyMatrices(camera.projectionMatrix, this.tmpCurrViewRot);
    (this.cloudDenoiseMat.uniforms.uInvCurrVP!.value as Matrix4).copy(this.tmpCurrVP).invert();

    this.tmpCamDelta.subVectors(camera.position, this.prevCamPos);
    const validHist = this.cloudHasHistory && this.tmpCamDelta.lengthSq() < 2500 * 2500;
    if (validHist) {
      // Camera-relative previous view matrix (zero float32 precision loss even 800+ km offshore).
      this.tmpCamDelta.applyMatrix4(this.prevViewRot);
      this.tmpPrevViewRel.copy(this.prevViewRot);
      this.tmpPrevViewRel.elements[12] = this.tmpCamDelta.x;
      this.tmpPrevViewRel.elements[13] = this.tmpCamDelta.y;
      this.tmpPrevViewRel.elements[14] = this.tmpCamDelta.z;
      (this.cloudDenoiseMat.uniforms.uPrevVP!.value as Matrix4).multiplyMatrices(this.prevProj, this.tmpPrevViewRel);
    }

    const readRT = this.cloudHistRT[this.cloudHistIdx]!;
    const writeIdx = this.cloudHistIdx ^ 1;
    const writeRT = this.cloudHistRT[writeIdx]!;

    this.uniforms.uWxFrame.value = this.cloudFrame;
    this.cloudDenoiseMat.uniforms.uCloudHist!.value = readRT.textures[0];
    this.cloudDenoiseMat.uniforms.uCloudHistDepth!.value = readRT.textures[1];
    this.cloudDenoiseMat.uniforms.uHasHistory!.value = validHist ? 1 : 0;
    (this.cloudDenoiseMat.uniforms.uCloudTexel!.value as Vector2).set(1 / cw, 1 / ch);
    (this.cloudCompositeMat.uniforms.uCloudViewport!.value as Vector2).set(fullW, fullH);
    this.cloudCompositeMat.uniforms.uCloudSmooth!.value = writeRT.textures[0];
    this.cloudCompositeMat.uniforms.uCloudDepth!.value = writeRT.textures[1];
    this.cloudMarchMesh.position.copy(camera.position);

    const prevRT = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(this.cloudRawRT);
    renderer.render(this.cloudMarchScene, camera);
    renderer.setRenderTarget(writeRT);
    renderer.render(this.cloudDenoiseScene, this.cloudDenoiseCam);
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
    this.uniforms.uWxMapOn.value = nextMap ? 1 : 0;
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

  /**
   * Evaluates the ACTUAL sculpted 3D volumetric cloud density at the camera position (matching wxSampleDensityFast
   * in cloudShader.ts). Prevents premature grey in-cloud fog when flying in clear carved pockets beside/under clouds!
   */
  private visualCloudDensityAt(camE: number, camN: number, camUp: number): number {
    if (!this.clouds.visible) return 0;
    const sys = this.system;
    let best = 0;
    for (let i = 0; i < sys.state.layers.length; i++) {
      const l = sys.effectiveLayerAt(i, camE, camN);
      if (l.cover <= 0.01 || l.streak > 0.3 || camUp <= l.baseM || camUp >= l.baseM + l.thicknessM) continue;
      const d = sys.drift[i]!;
      const qx = camE - d[0];
      const qy = camN - d[1];
      const th = cloudThickness(l, layerNoise(l, sys.noise, qx, qy));
      if (th < 0.005) continue;
      const h01 = (camUp - l.baseM) / l.thicknessM;
      const topPre = cloudTop(l, th);
      if (h01 > topPre + 0.14) continue;

      const shapeScale = Math.min(Math.max(l.cellM * 0.28, 2200), 5800);
      const shapeScaleZ = Math.min(Math.max(l.thicknessM * 1.15, 950), 2900);
      const cs = Math.cos(l.alignRad);
      const sn = Math.sin(l.alignRad);
      const sx = qx + cs * (h01 * l.thicknessM * 0.16);
      const sy = qy + sn * (h01 * l.thicknessM * 0.16);
      const [sr, sg, sb, sa] = sampleShapeVolume3D(this.volumes, sx / shapeScale, sy / shapeScale, (h01 * l.thicknessM) / shapeScaleZ + i * 0.37);

      const baseMod = (sg - 0.5) * 0.11 * (1 - smoothstep(0, 0.35, h01));
      const hEff = Math.max(0, Math.min(1, h01 + baseMod));
      const topMod = Math.max(0.06, Math.min(1, topPre * lerp(0.82, 1.1, sg * 0.6 + sb * 0.4)));
      const baseRound = smoothstep(0, lerp(0.24, 0.17, l.puff), hEff);
      const topRound = 1 - smoothstep(topMod * lerp(0.6, 0.3, l.puff), Math.max(topMod, 0.05), hEff);
      const hGrad = baseRound * topRound;
      if (hGrad < 0.01) continue;

      const lowFreqFbm = sg * 0.625 + sb * 0.25 + sa * 0.125;
      const baseShape = Math.max(0, Math.min(1, (sr + (1 - lowFreqFbm)) / Math.max(2 - lowFreqFbm, 1e-4)));
      const cov = smoothstep(0, lerp(0.45, 0.32, l.puff), th);
      const lo = 1 - cov * lerp(0.92, 0.85, l.puff);
      const sculpted = Math.max(0, Math.min(1, (baseShape * hGrad - lo) / Math.max(1 - lo, 1e-4)));
      const dens = sculpted * cov * Math.min(1, l.density * 1.25);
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
    const wetSky = Math.min(1, Math.max(this.rainNow, localRainFactor * Math.pow(this.overcast, 3) * 0.6));
    this.wet = smooth(this.wet, wetSky, dt, 1.5);

    // Colours of the sky, the haze, the sea's reflection and the sun's light (these shared colours drive the sky, the sea and the fog together).
    // Broken cloud leaves crisp blue between the clouds, so the sky only greys as the deck closes nearly solid.
    applySkyWeather(Math.pow(this.overcast, 2.7), this.wet, this.sunVisCam);

    // Fog: crisp outside clouds; thin wispy cloud edges stay transparent; only deep inside a dense cloud core does IMC mist build.
    if (this.fog) {
      const base = BASE_FOG * this.localHaze * (1 + 3.2 * this.rainNow);
      const core = smoothstep(0.24, 0.90, this.inCloud);
      this.fog.density = base + CLOUD_FOG * core * core * core;
      this.fog.color.copy(HORIZON);
      const inside = core * core * 0.85;
      if (inside > 0.001) {
        const lit = 0.72 + 0.28 * this.sunVisCam;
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
    u.uWxLight.value.set(0.52, (1 - 0.14 * this.overcast - 0.1 * this.wet) * lerp(0.13, 1, light.day), 0.4, this.wet);
    // The ground and sea go orange as the sun gets low, and blue-grey at night (the photo of the ground is a sunlit picture, so it is only tinted).
    u.uWxGrade.value.setRGB(1, 1, 1).lerp(GRADE_LOW_SUN, light.warmth * 0.75).lerp(GRADE_NIGHT, light.night * 0.9);
    u.uWxTint.value.copy(SUN_TINT);
    u.uWxAmb.value.copy(HORIZON).lerp(ZENITH, 0.42).multiplyScalar(0.95 * lerp(0.84, 1, 1 - 0.28 * this.wet));
    u.uWxHaze.value.copy(HORIZON);
    u.uWxZenith.value.copy(ZENITH);
    u.uWxTime.value = this.clock;
    const fov = (f.camera.fov * Math.PI) / 180;
    const hazeDensity = BASE_FOG * this.localHaze * (1 + 2.6 * this.wet) * 0.42;
    u.uWxView.value.set(hazeDensity, (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1), this.steps, 1 - 0.30 * this.wet);
    this.clouds.position.copy(cam);

    // Rain.
    if (this.opts.rain) {
      const w = sys.meanWind(Math.max(camUp, 10));
      this.windVec.set(w.east, 0, -w.north);
      this.rain.update(cam, this.windVec, this.camVel, this.clock, this.rainNow, this.forward, (2 * Math.tan(fov / 2)) / Math.max(f.viewportPx, 1), 0.45 + 0.55 * this.sunVisCam);
    }
  }
}
