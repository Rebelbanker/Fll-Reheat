// Pure 4-tier graphics fidelity ladder, override resolution, and GPU benchmark tier selector.
// Must remain free of Three.js, DOM/browser globals, `src/render/`, and `src/ui/`.

export type GraphicsTier = 'low' | 'medium' | 'high' | 'ultra';
export type CloudTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';
export type ShadowTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';
export type OceanTier = 'low' | 'medium' | 'high';
export type SceneryTier = 'low' | 'medium' | 'high';
export type FoliageTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';
/** Ambient occlusion and contact shadows (GTAO). */
export type AoTier = 'off' | 'medium' | 'high' | 'ultra';
/** Contrails, wingtip vapour, vapour cones, heat haze. */
export type AirFxTier = 'off' | 'low' | 'high';

export const GRAPHICS_TIERS: readonly GraphicsTier[] = ['low', 'medium', 'high', 'ultra'] as const;

export const GRAPHICS_TIER_LABELS: Record<GraphicsTier, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
};

export const GRAPHICS_TIER_HINTS: Record<GraphicsTier, string> = {
  low: 'For Apple M1 laptops (MacBook Air): 24-step clouds, 1-layer sun shadows, no mountain shadows or ground materials, low ocean and scenery, world drawn at 60% and sharpened.',
  medium: 'In between: 44-step clouds, 2-layer sun shadows, mountain shadows, ground materials, FFT ocean, swaying grass, world drawn at 65% and sharpened.',
  high: 'Made for the M2 Max MacBook Pro (30 fps or better), world drawn at 80% and sharpened: 68-step clouds with light shafts, 3-layer 2048 px sun shadows, high ocean, dense flora.',
  ultra: 'For desktop gaming PCs with a high-end graphics card: 92-step clouds, 4 km sun shadows, full light shafts, maximum flora.',
};

export interface GraphicsOverrides {
  clouds?: CloudTier;
  shadows?: ShadowTier;
  ocean?: OceanTier;
  scenery?: SceneryTier;
  foliage?: FoliageTier;
  resolutionScale?: number;
  /** Highest screen pixel ratio used (Retina screens are 2): 1, 1.5 or 2. The main 4K/Retina speed lever with resolutionScale. */
  maxDpr?: number;
  taa?: boolean;
  autoExposure?: boolean;
  bloom?: boolean;
  ao?: AoTier;
  mountainShadows?: boolean;
  fineTerrain?: boolean;
  groundMaterials?: boolean;
  physicalSky?: boolean;
  seaReflections?: boolean;
  wetReflections?: boolean;
  airfx?: AirFxTier;
}

export interface GraphicsProfile {
  tier: GraphicsTier;
  clouds: CloudTier;
  shadows: ShadowTier;
  ocean: OceanTier;
  scenery: SceneryTier;
  foliage: FoliageTier;
  resolutionScale: number;
  post: boolean;
  bloom: boolean;
  detail: number;
  airfx: AirFxTier;
  maxDpr: number;
  /** Temporal anti-aliasing (Build G1). */
  taa: boolean;
  /** Eye adaptation (Build G1). */
  autoExposure: boolean;
  ao: AoTier;
  /** Shadows of mountains from the low sun (Build G1). */
  mountainShadows: boolean;
  /** Ground lit and shaped from the 20 m height data near the aircraft (Build C2). */
  fineTerrain: boolean;
  /** Real ground material layers (rock, moss, sand, grass...) under the photo near the aircraft (Build C3). */
  groundMaterials: boolean;
  /** Clear-sky and sun colours that follow the sun's height by a physical atmosphere, not a table of colours (Build C5a). */
  physicalSky: boolean;
  /** The sea reflecting the real sky, coast and aircraft (Build G2). */
  seaReflections: boolean;
  /** Wet runways, roads and puddles reflecting (Build G3; needs sea reflections' picture copy). */
  wetReflections: boolean;
}

/** Pixel-ratio caps offered in the settings. */
export const MAX_DPR_CHOICES = [1, 1.5, 2] as const;

/** The ambient occlusion each shadow level brings with it, unless chosen separately. */
export function aoForShadows(sh: ShadowTier): AoTier {
  if (sh === 'off' || sh === 'low') return 'off';
  if (sh === 'medium') return 'medium';
  if (sh === 'ultra') return 'ultra';
  return 'high';
}

const TIER_BASE: Record<GraphicsTier, Omit<GraphicsProfile, 'tier' | 'ao'>> = {
  low: {
    clouds: 'low',
    shadows: 'low',
    ocean: 'low',
    scenery: 'low',
    foliage: 'low',
    resolutionScale: 0.6, // rebuilt by the upscaler (needs taa): R3 view 8.9 to 5.7 ms GPU on the M2 Max, target 6.5 or less (2026-12-22)
    post: true,
    bloom: false,
    detail: 1,
    airfx: 'low',
    maxDpr: 1.5,
    taa: true,
    autoExposure: true,
    mountainShadows: false,
    fineTerrain: false,
    groundMaterials: false,
    physicalSky: true,
    seaReflections: false,
    wetReflections: false,
  },
  medium: {
    clouds: 'medium',
    shadows: 'medium',
    ocean: 'medium',
    scenery: 'medium',
    foliage: 'medium',
    resolutionScale: 0.65, // rebuilt by the upscaler; at 0.67 only hair-thin far roads get fainter (M2 Max, 2026-12-22)
    post: true,
    bloom: true,
    detail: 1,
    airfx: 'high',
    maxDpr: 2.0,
    taa: true,
    autoExposure: true,
    mountainShadows: true,
    fineTerrain: true,
    groundMaterials: true,
    physicalSky: true,
    seaReflections: true,
    wetReflections: true,
  },
  high: {
    clouds: 'high',
    shadows: 'high',
    ocean: 'high',
    scenery: 'high',
    foliage: 'high',
    resolutionScale: 0.8, // rebuilt by the upscaler with no visible loss; R3 view 41 to 50 fps (M2 Max, 2026-12-22)
    post: true,
    bloom: true,
    detail: 1,
    airfx: 'high',
    maxDpr: 2.0,
    taa: true,
    autoExposure: true,
    mountainShadows: true,
    fineTerrain: true,
    groundMaterials: true,
    physicalSky: true,
    seaReflections: true,
    wetReflections: true,
  },
  ultra: {
    clouds: 'ultra',
    shadows: 'ultra',
    ocean: 'high',
    scenery: 'high',
    foliage: 'ultra',
    resolutionScale: 1.0,
    post: true,
    bloom: true,
    detail: 1,
    airfx: 'high',
    maxDpr: 2.0,
    taa: true,
    autoExposure: true,
    mountainShadows: true,
    fineTerrain: true,
    groundMaterials: true,
    physicalSky: true,
    seaReflections: true,
    wetReflections: true,
  },
};

export const RESOLUTION_SCALES = [0.6, 0.65, 0.75, 0.8, 0.85, 1.0] as const;

export function normalizeGraphicsTier(raw: unknown): GraphicsTier | null {
  if (typeof raw !== 'string') return null;
  switch (raw) {
    case 'low':
    case 'medium':
    case 'high':
    case 'ultra':
      return raw;
    case 'fast':
      return 'low';
    case 'balanced':
      return 'medium';
    case 'best':
      return 'high';
    default:
      return null;
  }
}

const isCloudTier = (v: unknown): v is CloudTier => v === 'off' || v === 'low' || v === 'medium' || v === 'high' || v === 'ultra';
const isShadowTier = (v: unknown): v is ShadowTier => v === 'off' || v === 'low' || v === 'medium' || v === 'high' || v === 'ultra';
const isOceanTier = (v: unknown): v is OceanTier => v === 'low' || v === 'medium' || v === 'high';
const isSceneryTier = (v: unknown): v is SceneryTier => v === 'low' || v === 'medium' || v === 'high';
export const isFoliageTier = (v: unknown): v is FoliageTier => v === 'off' || v === 'low' || v === 'medium' || v === 'high' || v === 'ultra';
const isAoTier = (v: unknown): v is AoTier => v === 'off' || v === 'medium' || v === 'high' || v === 'ultra';
const isAirFxTier = (v: unknown): v is AirFxTier => v === 'off' || v === 'low' || v === 'high';
const BOOL_KEYS = ['taa', 'autoExposure', 'bloom', 'mountainShadows', 'fineTerrain', 'groundMaterials', 'physicalSky', 'seaReflections', 'wetReflections'] as const;

export function sanitizeGraphicsOverrides(raw: unknown): GraphicsOverrides | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: GraphicsOverrides = {};
  if (isCloudTier(r.clouds)) out.clouds = r.clouds;
  if (isShadowTier(r.shadows)) out.shadows = r.shadows;
  if (isOceanTier(r.ocean)) out.ocean = r.ocean;
  if (isSceneryTier(r.scenery)) out.scenery = r.scenery;
  if (isFoliageTier(r.foliage)) out.foliage = r.foliage;
  if (typeof r.resolutionScale === 'number' && Number.isFinite(r.resolutionScale)) {
    out.resolutionScale = Math.min(1.0, Math.max(0.5, Math.round(r.resolutionScale * 100) / 100));
  }
  if (typeof r.maxDpr === 'number' && (MAX_DPR_CHOICES as readonly number[]).includes(r.maxDpr)) out.maxDpr = r.maxDpr;
  for (const k of BOOL_KEYS) if (typeof r[k] === 'boolean') out[k] = r[k];
  if (isAoTier(r.ao)) out.ao = r.ao;
  if (isAirFxTier(r.airfx)) out.airfx = r.airfx;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function resolveGraphicsProfile(tier: GraphicsTier, overrides?: GraphicsOverrides): GraphicsProfile {
  const base = TIER_BASE[tier];
  const ov = sanitizeGraphicsOverrides(overrides);
  const shadows = ov?.shadows ?? base.shadows;
  const seaReflections = ov?.seaReflections ?? base.seaReflections;
  return {
    tier,
    clouds: ov?.clouds ?? base.clouds,
    shadows,
    ocean: ov?.ocean ?? base.ocean,
    scenery: ov?.scenery ?? base.scenery,
    foliage: ov?.foliage ?? base.foliage,
    resolutionScale: ov?.resolutionScale ?? base.resolutionScale,
    post: base.post,
    bloom: ov?.bloom ?? base.bloom,
    detail: base.detail,
    airfx: ov?.airfx ?? base.airfx,
    maxDpr: ov?.maxDpr ?? base.maxDpr,
    taa: ov?.taa ?? base.taa,
    autoExposure: ov?.autoExposure ?? base.autoExposure,
    ao: ov?.ao ?? aoForShadows(shadows),
    mountainShadows: ov?.mountainShadows ?? base.mountainShadows,
    fineTerrain: ov?.fineTerrain ?? base.fineTerrain,
    groundMaterials: ov?.groundMaterials ?? base.groundMaterials,
    physicalSky: ov?.physicalSky ?? base.physicalSky,
    seaReflections,
    // Wet ground reads the sea reflections' copy of the last frame, so it cannot be on without it.
    wetReflections: seaReflections && (ov?.wetReflections ?? base.wetReflections),
  };
}

export function graphicsProfileToParams(tier: GraphicsTier, overrides?: GraphicsOverrides): Record<string, string> {
  const p = resolveGraphicsProfile(tier, overrides);
  return {
    clouds: p.clouds,
    shadows: p.shadows,
    oceanq: p.ocean,
    scenery: p.scenery,
    foliage: p.foliage,
    resscale: String(p.resolutionScale),
    bloom: p.bloom ? '1' : '0',
    pr: String(p.maxDpr),
    airfx: p.airfx === 'off' ? '0' : p.airfx,
    taa: p.taa ? '1' : '0',
    autoexp: p.autoExposure ? '1' : '0',
    ao: p.ao === 'off' ? '0' : p.ao,
    mtnshadow: p.mountainShadows ? '1' : '0',
    fineterrain: p.fineTerrain ? '1' : '0',
    gmat: p.groundMaterials ? '1' : '0',
    atmo: p.physicalSky ? 'physical' : 'painted',
    searefl: p.seaReflections ? '1' : '0',
    wetrefl: p.wetReflections ? '1' : '0',
  };
}

export interface BenchmarkRecommendation {
  recommended: 'low' | 'medium' | 'high';
  ultraViable: boolean;
  summary: string;
}

/**
 * Selects the highest 60 FPS target tier from the measured GPU benchmark frame time (ms).
 * Never auto-picks `'ultra'` (manual showcase only), and notes when Ultra is viable.
 */
export function selectTierFromBenchmark(avgFrameMs: number, isWebGPU: boolean): BenchmarkRecommendation {
  const ms = Number.isFinite(avgFrameMs) && avgFrameMs > 0 ? avgFrameMs : 20;
  if (!isWebGPU) {
    if (ms <= 5.5) {
      return {
        recommended: 'high',
        ultraViable: false,
        summary: `${ms.toFixed(1)} ms WebGL2 score · High recommended (WebGPU off)`,
      };
    }
    if (ms <= 12.0) {
      return {
        recommended: 'medium',
        ultraViable: false,
        summary: `${ms.toFixed(1)} ms WebGL2 score · Medium recommended`,
      };
    }
    return {
      recommended: 'low',
      ultraViable: false,
      summary: `${ms.toFixed(1)} ms WebGL2 score · Low recommended`,
    };
  }

  if (ms <= 4.5) {
    return {
      recommended: 'high',
      ultraViable: true,
      summary: `${ms.toFixed(1)} ms WebGPU score · High recommended (Ultra 30–45 FPS showcase viable)`,
    };
  }
  if (ms <= 7.8) {
    return {
      recommended: 'high',
      ultraViable: false,
      summary: `${ms.toFixed(1)} ms WebGPU score · High recommended (~60 FPS)`,
    };
  }
  if (ms <= 14.5) {
    return {
      recommended: 'medium',
      ultraViable: false,
      summary: `${ms.toFixed(1)} ms WebGPU score · Medium recommended (~60 FPS)`,
    };
  }
  return {
    recommended: 'low',
    ultraViable: false,
    summary: `${ms.toFixed(1)} ms WebGPU score · Low recommended`,
  };
}

/** True when a setting draws something the ground shader leaves out for speed on Low (GroundSettings.lean in render/worldTerrain.ts). */
export function needsFullGround(p: Pick<GraphicsProfile, 'groundMaterials' | 'fineTerrain' | 'wetReflections'>): boolean {
  return p.groundMaterials || p.fineTerrain || p.wetReflections;
}
