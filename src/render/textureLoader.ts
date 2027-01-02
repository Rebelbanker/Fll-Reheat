import {
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from 'three';

export type EnvTextureId =
  | 'runway-asphalt-color'
  | 'runway-asphalt-detail'
  | 'apron-concrete-color'
  | 'strip-gravel-color'
  | 'road-asphalt-color'
  | 'road-asphalt-detail'
  | 'road-gravel-color'
  | 'road-gravel-detail'
  | 'standalone-terrain-detail'
  | 'flora-color'
  | 'flora-detail'
  | 'tree-atlas'
  | 'arch-atlas-color'
  | 'arch-atlas-detail'
  | 'naval-hull-bump'
  | 'naval-hull-rough'
  | 'armor-bump'
  | 'armor-rough';

interface TextureMeta {
  srgb: boolean;
  wrap: typeof RepeatWrapping | typeof ClampToEdgeWrapping;
  flipY: boolean;
  keepCanvasImage?: boolean;
  redBytes?: boolean;
}

const TEX_META: Record<EnvTextureId, TextureMeta> = {
  'runway-asphalt-color': { srgb: true, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'runway-asphalt-detail': { srgb: false, wrap: RepeatWrapping, flipY: true },
  'apron-concrete-color': { srgb: true, wrap: RepeatWrapping, flipY: true },
  'strip-gravel-color': { srgb: true, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'road-asphalt-color': { srgb: true, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'road-asphalt-detail': { srgb: false, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'road-gravel-color': { srgb: true, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'road-gravel-detail': { srgb: false, wrap: RepeatWrapping, flipY: true, keepCanvasImage: true },
  'standalone-terrain-detail': { srgb: true, wrap: RepeatWrapping, flipY: true },
  'flora-color': { srgb: true, wrap: ClampToEdgeWrapping, flipY: true },
  'flora-detail': { srgb: false, wrap: ClampToEdgeWrapping, flipY: true },
  'tree-atlas': { srgb: true, wrap: ClampToEdgeWrapping, flipY: true },
  'arch-atlas-color': { srgb: true, wrap: ClampToEdgeWrapping, flipY: false },
  'arch-atlas-detail': { srgb: false, wrap: ClampToEdgeWrapping, flipY: false },
  'naval-hull-bump': { srgb: false, wrap: RepeatWrapping, flipY: true, redBytes: true },
  'naval-hull-rough': { srgb: false, wrap: RepeatWrapping, flipY: true, redBytes: true },
  'armor-bump': { srgb: false, wrap: RepeatWrapping, flipY: true, redBytes: true },
  'armor-rough': { srgb: false, wrap: RepeatWrapping, flipY: true, redBytes: true },
};

// Discover every bundled WebP under content/textures/ automatically so Phase 2 textures activate without code edits.
const BUNDLED_WEBP_URLS: Record<string, string> = (() => {
  try {
    return import.meta.glob<string>('../../content/textures/*.webp', { query: '?url', import: 'default', eager: true });
  } catch {
    return {};
  }
})();

const urlById = new Map<EnvTextureId, string>();
/** Half-size copies of the four 4096 px atlases, for Low: 64 MB on the graphics chip instead of 256 (tools/assets/make_half_atlases.py). */
const halfUrlById = new Map<EnvTextureId, string>();
for (const [path, url] of Object.entries(BUNDLED_WEBP_URLS)) {
  const m = /([^/]+)\.webp$/i.exec(path);
  const half = m?.[1]!.endsWith('-half') ? m[1]!.slice(0, -5) : null;
  if (half && half in TEX_META) halfUrlById.set(half as EnvTextureId, url);
  else if (m && m[1]! in TEX_META) urlById.set(m[1] as EnvTextureId, url);
}

const loadedTextures = new Map<EnvTextureId, Texture>();
const loadedImages = new Map<EnvTextureId, HTMLImageElement>();
const loadedRedBytes = new Map<EnvTextureId, { data: Uint8Array; width: number; height: number }>();
let preloadPromise: Promise<void> | null = null;
let readyFlag = false;
/** The pictures loaded at half size, until `loadFullTextures` swaps them. */
const halved = new Set<EnvTextureId>();

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load texture ${url}`));
    img.src = url;
  });
}

function extractRedChannel(img: HTMLImageElement): { data: Uint8Array; width: number; height: number } {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const red = new Uint8Array(w * h);
  for (let i = 0; i < red.length; i++) red[i] = rgba[i * 4]!;
  return { data: red, width: w, height: h };
}

/**
 * Preload all bundled environment WebP textures once at startup (no-op in headless Node/Vitest).
 * Safe to call repeatedly; resolves immediately once complete. `small` (Low) takes the half-size copies where there are any.
 */
export function preloadEnvironmentTextures(maxAnisotropy = 8, small = false): Promise<void> {
  if (readyFlag) return Promise.resolve();
  if (preloadPromise) return preloadPromise;
  if (typeof document === 'undefined' || typeof Image === 'undefined' || urlById.size === 0) {
    readyFlag = true;
    return Promise.resolve();
  }

  preloadPromise = (async () => {
    const aniso = Math.max(1, Math.min(8, maxAnisotropy));
    await Promise.all(
      [...urlById.entries()].map(async ([id, url]) => {
        const meta = TEX_META[id];
        try {
          const half = small ? halfUrlById.get(id) : undefined;
          const img = await loadHtmlImage(half ?? url);
          if (half) halved.add(id);
          if (meta.keepCanvasImage) loadedImages.set(id, img);
          if (meta.redBytes) {
            loadedRedBytes.set(id, extractRedChannel(img));
            return;
          }
          const tex = new Texture(img);
          tex.colorSpace = meta.srgb ? SRGBColorSpace : NoColorSpace;
          tex.wrapS = meta.wrap;
          tex.wrapT = meta.wrap;
          tex.flipY = meta.flipY;
          tex.minFilter = LinearMipmapLinearFilter;
          tex.magFilter = LinearFilter;
          tex.generateMipmaps = true;
          tex.anisotropy = aniso;
          tex.needsUpdate = true;
          loadedTextures.set(id, tex);
        } catch (err) {
          console.warn(`Could not preload environment texture "${id}":`, err);
        }
      }),
    );
    readyFlag = true;
  })();

  return preloadPromise;
}

/** Put the full-size pictures in place of Low's half-size ones, when a higher graphics level is chosen in flight. */
export async function loadFullTextures(): Promise<void> {
  const ids = [...halved];
  halved.clear();
  await Promise.all(ids.map(async (id) => {
    const tex = loadedTextures.get(id);
    try {
      const img = await loadHtmlImage(urlById.get(id)!);
      if (!tex) return;
      tex.dispose(); // the chip's copy has the old size
      tex.image = img;
      tex.needsUpdate = true;
    } catch (err) {
      console.warn(`Could not load the full-size texture "${id}":`, err);
    }
  }));
}

export function getEnvTexture(id: EnvTextureId): Texture | null {
  return loadedTextures.get(id) ?? null;
}

export function getEnvImage(id: EnvTextureId): HTMLImageElement | null {
  return loadedImages.get(id) ?? null;
}

export function getEnvRedBytes(id: EnvTextureId): { data: Uint8Array; width: number; height: number } | null {
  return loadedRedBytes.get(id) ?? null;
}
