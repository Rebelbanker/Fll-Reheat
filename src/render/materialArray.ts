// Build C3 (cinematic plan): the ground material layers as one texture array.
//
// world/mat/ holds the material layers (12 since Build C4c: wetland, farmland and pahoehoe were added after ice) made by tools/assets/pack.ts, each as two images (`_a`: sRGB albedo + height, `_b`: normal X/Y,
// roughness, ambient occlusion), raw RGBA bytes, zlib, wrapped as __sf2w(...) .js files so they load from disk like the rest of world/.
// They go into ONE texture array of 2 x MATERIAL_LAYER_COUNT layers (layer i = albedo of material i, layer MATERIAL_LAYER_COUNT + i = its packed normal/roughness/AO), because
// WebGPU allows only 16 samplers per shader and the ground shader is close to that limit; one array costs one sampler.
// The array is plain linear RGBA8: the shader turns the albedo layers from sRGB to linear itself.
import { DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import { inflate, type BlobSource } from '../world/blobs';

/** The 12 base layer names the shader expects (index = layer number). Names match `layer` in tools/assets/register.json. */
export const MATERIAL_LAYERS = ['basalt', 'black-sand', 'cliff', 'grass', 'gravel', 'heath', 'moss-lava', 'snow', 'ice', 'wetland', 'farmland', 'pahoehoe'] as const;
export type MaterialLayerName = (typeof MATERIAL_LAYERS)[number];
export const MATERIAL_LAYER_COUNT = MATERIAL_LAYERS.length;

/** Optional secondary variant layers packed into the same DataArrayTexture (0 extra WebGPU samplers). */
export const MATERIAL_VARIANT_LAYERS = ['basalt-v2', 'moss-lava-v2', 'pahoehoe-v2', 'heath-v2', 'grass-v2', 'snow-v2'] as const;
export type MaterialVariantName = (typeof MATERIAL_VARIANT_LAYERS)[number];
export const ALL_MATERIAL_SLOTS = [...MATERIAL_LAYERS, ...MATERIAL_VARIANT_LAYERS] as const;
export const MATERIAL_SLOT_COUNT = ALL_MATERIAL_SLOTS.length;

/** Base layer index -> `-v2` variant slot index for expansive Icelandic biomes. */
export const VARIANT_SLOT_BY_BASE: Readonly<Record<number, number>> = {
  [MATERIAL_LAYERS.indexOf('basalt')]: ALL_MATERIAL_SLOTS.indexOf('basalt-v2'),
  [MATERIAL_LAYERS.indexOf('moss-lava')]: ALL_MATERIAL_SLOTS.indexOf('moss-lava-v2'),
  [MATERIAL_LAYERS.indexOf('pahoehoe')]: ALL_MATERIAL_SLOTS.indexOf('pahoehoe-v2'),
  [MATERIAL_LAYERS.indexOf('heath')]: ALL_MATERIAL_SLOTS.indexOf('heath-v2'),
  [MATERIAL_LAYERS.indexOf('grass')]: ALL_MATERIAL_SLOTS.indexOf('grass-v2'),
  [MATERIAL_LAYERS.indexOf('snow')]: ALL_MATERIAL_SLOTS.indexOf('snow-v2'),
};

interface Manifest {
  version: number;
  size: number;
  layers: Array<{ layer: string; aJs: string; bJs: string }>;
}

export interface MaterialArray {
  texture: DataArrayTexture;
  size: number;
  /** Which of MATERIAL_LAYERS were found (the rest are flat grey). */
  present: string[];
}

/**
 * A 1x1 stand-in with the same shape as the real array (2D array, linear filtering). The terrain shader is compiled once, with whichever
 * texture is bound at that moment, so it must already look like the real thing: an array texture that gets a sampler.
 */
export function placeholderMaterialArray(): DataArrayTexture {
  const data = new Uint8Array(MATERIAL_SLOT_COUNT * 2 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128; data[i + 1] = 128; data[i + 2] = 128; data[i + 3] = 255;
  }
  const t = new DataArrayTexture(data, 1, 1, MATERIAL_SLOT_COUNT * 2);
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  t.colorSpace = NoColorSpace;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

async function inflated(source: BlobSource, file: string, bytes: number): Promise<Uint8Array | null> {
  const packed = await source.fetchBlob(`mat/${file}`);
  if (!packed) return null;
  const raw = await inflate(packed);
  return raw.byteLength === bytes ? raw : null;
}

/** Loads world/mat/. Null when the folder has no materials (older world folder): the terrain then keeps its photo-and-noise look. */
export async function loadMaterialArray(source: BlobSource, anisotropy = 8): Promise<MaterialArray | null> {
  const manifestBytes = await source.fetchBlob('mat/materials.js');
  if (!manifestBytes) return null;
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Manifest;
  const size = manifest.size;
  const layerBytes = size * size * 4;
  const data = new Uint8Array(layerBytes * MATERIAL_SLOT_COUNT * 2);
  // Missing layers: mid-grey albedo, flat normal, fairly rough, no occlusion.
  for (let i = 0; i < MATERIAL_SLOT_COUNT; i++) {
    const a = data.subarray(i * layerBytes, (i + 1) * layerBytes);
    const b = data.subarray((MATERIAL_SLOT_COUNT + i) * layerBytes, (MATERIAL_SLOT_COUNT + i + 1) * layerBytes);
    for (let p = 0; p < layerBytes; p += 4) {
      a[p] = 128; a[p + 1] = 128; a[p + 2] = 128; a[p + 3] = 128;
      b[p] = 128; b[p + 1] = 128; b[p + 2] = 204; b[p + 3] = 255;
    }
  }
  const present: string[] = [];
  const loadedSlots = new Set<number>();
  for (const entry of manifest.layers) {
    const i = (ALL_MATERIAL_SLOTS as readonly string[]).indexOf(entry.layer);
    if (i < 0) continue;
    const [a, b] = await Promise.all([inflated(source, entry.aJs, layerBytes), inflated(source, entry.bJs, layerBytes)]);
    if (!a || !b) continue;
    data.set(a, i * layerBytes);
    data.set(b, (MATERIAL_SLOT_COUNT + i) * layerBytes);
    loadedSlots.add(i);
    present.push(entry.layer);
  }
  if (present.length === 0) return null;

  // Populate any unloaded `-v2` variant slot with a tangent-accurate 180-degree rotated copy of its base layer
  // so macro anti-repetition works immediately on Phase 1 packs and older world folders.
  const pxCount = size * size;
  for (const [baseStr, varIdx] of Object.entries(VARIANT_SLOT_BY_BASE)) {
    const baseIdx = Number(baseStr);
    if (loadedSlots.has(varIdx) || !loadedSlots.has(baseIdx)) continue;
    const srcA = data.subarray(baseIdx * layerBytes, (baseIdx + 1) * layerBytes);
    const dstA = data.subarray(varIdx * layerBytes, (varIdx + 1) * layerBytes);
    const srcB = data.subarray((MATERIAL_SLOT_COUNT + baseIdx) * layerBytes, (MATERIAL_SLOT_COUNT + baseIdx + 1) * layerBytes);
    const dstB = data.subarray((MATERIAL_SLOT_COUNT + varIdx) * layerBytes, (MATERIAL_SLOT_COUNT + varIdx + 1) * layerBytes);
    for (let p = 0; p < pxCount; p++) {
      const s = p * 4;
      const d = (pxCount - 1 - p) * 4;
      dstA[d] = srcA[s]!;
      dstA[d + 1] = srcA[s + 1]!;
      dstA[d + 2] = srcA[s + 2]!;
      dstA[d + 3] = srcA[s + 3]!;
      dstB[d] = 255 - srcB[s]!;
      dstB[d + 1] = 255 - srcB[s + 1]!;
      dstB[d + 2] = srcB[s + 2]!;
      dstB[d + 3] = srcB[s + 3]!;
    }
  }

  const texture = new DataArrayTexture(data, size, size, MATERIAL_SLOT_COUNT * 2);
  texture.format = RGBAFormat;
  texture.type = UnsignedByteType;
  texture.colorSpace = NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return { texture, size, present };
}
