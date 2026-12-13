// Pure 4-tier graphics fidelity ladder, override resolution, and GPU benchmark tier selector.
// Must remain free of Three.js, DOM/browser globals, `src/render/`, and `src/ui/`.

export type GraphicsTier = 'low' | 'medium' | 'high' | 'ultra';
export type CloudTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';
export type ShadowTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';
export type OceanTier = 'low' | 'medium' | 'high';
export type SceneryTier = 'low' | 'medium' | 'high';
export type FoliageTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';

export const GRAPHICS_TIERS: readonly GraphicsTier[] = ['low', 'medium', 'high', 'ultra'] as const;

export const GRAPHICS_TIER_LABELS: Record<GraphicsTier, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  ultra: 'Ultra',
};

export const GRAPHICS_TIER_HINTS: Record<GraphicsTier, string> = {
  low: 'Apple M1 playable floor: 24-step clouds at 35% scale, 1-cascade shadows, low ocean/scenery & ground flora, 0.75x resolution scale with AgX HDR tone mapping.',
  medium: 'Balanced 60 FPS on Apple M1: 44-step multi-scattered clouds, 2-cascade shadows, FFT ocean, textured trees & swaying meadow grass at native resolution.',
  high: 'Apple M2 Max target (locked 60 FPS): 68-step 128³ volumetric clouds with crepuscular rays, 3-cascade 2048 px CSM shadows, high FFT ocean & lush sub-arctic flora.',
  ultra: 'M2 Max showcase (30–45 FPS): 92-step 128³ volumetric clouds at 75% scale, 6-tap sun shadows, full crepuscular shafts, 4 km CSM & maximum-density Icelandic flora.',
};

export interface GraphicsOverrides {
  clouds?: CloudTier;
  shadows?: ShadowTier;
  ocean?: OceanTier;
  scenery?: SceneryTier;
  foliage?: FoliageTier;
  resolutionScale?: number;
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
  airfx: 'low' | 'high';
  maxDpr: number;
}

const TIER_BASE: Record<GraphicsTier, Omit<GraphicsProfile, 'tier'>> = {
  low: {
    clouds: 'low',
    shadows: 'low',
    ocean: 'low',
    scenery: 'low',
    foliage: 'low',
    resolutionScale: 0.75,
    post: true,
    bloom: false,
    detail: 1,
    airfx: 'low',
    maxDpr: 1.5,
  },
  medium: {
    clouds: 'medium',
    shadows: 'medium',
    ocean: 'medium',
    scenery: 'medium',
    foliage: 'medium',
    resolutionScale: 1.0,
    post: true,
    bloom: true,
    detail: 1,
    airfx: 'high',
    maxDpr: 2.0,
  },
  high: {
    clouds: 'high',
    shadows: 'high',
    ocean: 'high',
    scenery: 'high',
    foliage: 'high',
    resolutionScale: 1.0,
    post: true,
    bloom: true,
    detail: 1,
    airfx: 'high',
    maxDpr: 2.0,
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
  },
};

export const RESOLUTION_SCALES = [0.65, 0.75, 0.85, 1.0] as const;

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
  return Object.keys(out).length > 0 ? out : undefined;
}

export function resolveGraphicsProfile(tier: GraphicsTier, overrides?: GraphicsOverrides): GraphicsProfile {
  const base = TIER_BASE[tier];
  const ov = sanitizeGraphicsOverrides(overrides);
  return {
    tier,
    clouds: ov?.clouds ?? base.clouds,
    shadows: ov?.shadows ?? base.shadows,
    ocean: ov?.ocean ?? base.ocean,
    scenery: ov?.scenery ?? base.scenery,
    foliage: ov?.foliage ?? base.foliage,
    resolutionScale: ov?.resolutionScale ?? base.resolutionScale,
    post: base.post,
    bloom: base.bloom,
    detail: base.detail,
    airfx: base.airfx,
    maxDpr: base.maxDpr,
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
    airfx: p.airfx,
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
