import { loadFullCockpitPictures } from '../render/cockpit/tsr2Gr4Cockpit';
import { loadFullTextures } from '../render/textureLoader';
import type { PerspectiveCamera, Scene } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { needsFullGround, resolveGraphicsProfile, type FoliageTier, type GraphicsOverrides, type GraphicsTier } from '../mission/graphics';
import { AIR_LIGHT_DIVISOR } from '../render/airLight';
import { groundReliefReach } from '../render/groundRelief';
import { erosionWanted } from '../render/tsl/erosionFilter';
import { getCachedBenchmark, runHardwareBenchmark } from '../render/hardwareBenchmark';
import type { HorizonShadow } from '../render/horizonShadow';
import type { PostFx } from '../render/postfx';
import { setPhysicalSky, updateSkyViewLut } from '../render/sky';
import type { SunShadow } from '../render/sunShadow';
import type { WeatherRig } from '../render/weatherRig';
import { wetReflUniforms } from '../render/wetReflection';
import type { WorldBuildings } from '../render/worldBuildings';
import type { WorldTerrain } from '../render/worldTerrain';
import { GrassCarpet } from '../render/grassCarpet';
import { createGraphicsPanel, type GraphicsPanelController } from '../ui/graphicsPanel';
import { loadSavedChoice, saveChoice } from '../ui/missionScreen';

// Extracted from src/main.ts: live H-menu Graphics Settings panel & runtime quality switching.

export interface LiveGraphicsContext {
  initialTier: GraphicsTier;
  initialOverrides?: GraphicsOverrides;
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  post: PostFx | null;
  weather: WeatherRig;
  sunShadow: SunShadow;
  worldBuildings: WorldBuildings | null;
  worldTerrain: WorldTerrain | null;
  horizonShadow: HorizonShadow | null;
  getGrassCarpet: () => GrassCarpet | null;
  createGrassCarpet: (tier: FoliageTier) => GrassCarpet | null;
  airOff: boolean;
  canUpscale: (taa: boolean) => boolean;
  motionBlurForTier: (tier: GraphicsTier) => number;
  setVapourTier: (tier: GraphicsTier) => void;
  setFlamesTier: (tier: GraphicsTier) => void;
  setAirOn: (on: boolean) => void;
  setActiveMotionBlur: (blur: number) => void;
  getPerfOverlay: () => boolean;
  setPerfOverlay: (on: boolean) => void;
  hasGpuTimer: boolean;
  getPlayerPos: () => { x: number; y: number };
}

export interface LiveGraphicsController {
  panel: GraphicsPanelController;
  applyLiveGraphics: (tier: GraphicsTier, overrides?: GraphicsOverrides) => void;
}

/** Create the live graphics panel and runtime quality switcher for the H menu Settings tab. */
export function createLiveGraphicsController(ctx: LiveGraphicsContext): LiveGraphicsController {
  const { renderer, post, weather, sunShadow, worldBuildings, worldTerrain, horizonShadow } = ctx;
  let liveGfxTier: GraphicsTier = ctx.initialTier;
  let liveGfxOverrides: GraphicsOverrides | undefined = ctx.initialOverrides;
  let liveBench = getCachedBenchmark();
  let liveBenchRunning = false;
  const liveBackend: 'WebGPU' | 'WebGL2' =
    (renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true ? 'WebGPU' : 'WebGL2';

  let panel!: GraphicsPanelController;

  const applyLiveGraphics = (tier: GraphicsTier, overrides?: GraphicsOverrides): void => {
    liveGfxTier = tier;
    liveGfxOverrides = overrides;
    const prof = resolveGraphicsProfile(tier, overrides);
    weather.setQuality(prof.clouds);
    sunShadow.setQuality(prof.shadows);
    worldBuildings?.setShadowRange(sunShadow.maxFarM);
    // The drawing size is changed only when the choice really changes it: a resize destroys and rebuilds every full-size picture, and doing
    // that for every switch (Glow, Ground Materials ...) froze the game in flight.
    const upscale = post !== null && ctx.canUpscale(prof.taa);
    const wantRatio = Math.min(window.devicePixelRatio, prof.maxDpr) * (upscale ? 1 : prof.resolutionScale);
    post?.setRenderScale(upscale ? prof.resolutionScale : 1);
    if (Math.abs(wantRatio - renderer.getPixelRatio()) > 1e-6) {
      renderer.setPixelRatio(wantRatio);
      renderer.setSize(window.innerWidth, window.innerHeight);
    }
    // A choice made here wins over the address it started with (the address only mirrors the last saved choice).
    post?.setBloom(prof.bloom);
    post?.setTaa(prof.taa);
    post?.setAutoExposure(prof.autoExposure);
    post?.setSeaReflections(prof.seaReflections);
    wetReflUniforms.on.value = prof.wetReflections ? 1 : 0;
    post?.setAirLight(ctx.airOff ? 0 : AIR_LIGHT_DIVISOR[prof.tier]);
    ctx.setAirOn(!ctx.airOff && AIR_LIGHT_DIVISOR[prof.tier] > 0);
    post?.setAoQuality(prof.ao);
    ctx.setVapourTier(prof.tier);
    ctx.setFlamesTier(prof.tier);
    if (prof.tier !== 'low') {
      // Low started with half-size pictures (no-ops when it did not).
      void loadFullTextures();
      void loadFullCockpitPictures();
    }
    const mb = ctx.motionBlurForTier(prof.tier);
    ctx.setActiveMotionBlur(mb);
    post?.setMotionBlur(mb);
    post?.resize();
    worldTerrain?.setGround({
      detail: prof.detail,
      fineRelief: prof.fineTerrain ? 1 : 0,
      materials: prof.groundMaterials ? 1 : 0,
      reliefReachM: groundReliefReach(prof.tier),
      lean: !needsFullGround(prof),
      erosion: erosionWanted(prof.tier),
    });
    setPhysicalSky(prof.physicalSky);
    updateSkyViewLut(ctx.camera.position.y, 1, true);
    if (horizonShadow) horizonShadow.enabled = prof.mountainShadows;
    panel.setState({ tier: liveGfxTier, overrides: liveGfxOverrides, benchmark: liveBench, benchmarkRunning: liveBenchRunning, liveBackend });
    const existingGrass = ctx.getGrassCarpet();
    if (existingGrass) {
      existingGrass.setTier(prof.foliage);
    } else if (prof.foliage !== 'off') {
      const grass = ctx.createGrassCarpet(prof.foliage);
      if (grass) {
        const p = ctx.getPlayerPos();
        grass.prime(p.x, p.y);
      }
    }
    const saved = loadSavedChoice();
    saved.graphics = tier;
    if (overrides && Object.keys(overrides).length > 0) saved.graphicsOverrides = overrides;
    else delete saved.graphicsOverrides;
    saveChoice(saved);
  };

  panel = createGraphicsPanel({
    compact: true,
    live: true,
    describeResolution: () => {
      const w = renderer.domElement.width;
      const h = renderer.domElement.height;
      const world = post?.worldSize;
      const inner = world && world.w < w ? `, world at ${world.w} × ${world.h}` : '';
      return `Drawing ${w} × ${h} pixels${inner} (window ${window.innerWidth} × ${window.innerHeight} at ${renderer.getPixelRatio().toFixed(2)}×) · ${liveBackend}`;
    },
    perfOverlay: {
      get: ctx.getPerfOverlay,
      set: ctx.setPerfOverlay,
      note: ctx.hasGpuTimer ? 'GPU time per pass is on' : 'GPU time per pass starts from the next flight (WebGPU only)',
    },
    initial: {
      tier: liveGfxTier,
      overrides: liveGfxOverrides,
      benchmark: liveBench,
      benchmarkRunning: liveBenchRunning,
      liveBackend,
    },
    onChange: (tier, overrides) => applyLiveGraphics(tier, overrides),
    onRerunBenchmark: () => {
      if (liveBenchRunning) return;
      liveBenchRunning = true;
      panel.setState({
        tier: liveGfxTier,
        overrides: liveGfxOverrides,
        benchmark: liveBench,
        benchmarkRunning: true,
        liveBackend,
      });
      void runHardwareBenchmark(renderer).then((res) => {
        liveBenchRunning = false;
        liveBench = res;
        applyLiveGraphics(res.recommended, undefined);
        panel.setState({
          tier: liveGfxTier,
          overrides: liveGfxOverrides,
          benchmark: liveBench,
          benchmarkRunning: false,
          liveBackend,
        });
      });
    },
  });

  return { panel, applyLiveGraphics };
}
