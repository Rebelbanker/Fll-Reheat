// Build C3 (cinematic plan): the ground material layers as one texture array.
//
// world/mat/ holds the material layers (12 since Build C4c: wetland, farmland and pahoehoe were added after ice) made by tools/assets/pack.ts, each as two images (`_a`: sRGB albedo + height, `_b`: normal X/Y,
// roughness, ambient occlusion), raw RGBA bytes, zlib, wrapped as __sf2w(...) .js files so they load from disk like the rest of world/.
// They go into ONE texture array of 2 x MATERIAL_LAYER_COUNT layers (layer i = albedo of material i, layer MATERIAL_LAYER_COUNT + i = its packed normal/roughness/AO), because
// WebGPU allows only 16 samplers per shader and the ground shader is close to that limit; one array costs one sampler.
// `<layer>_a7.js` and `_b7.js` are the same pictures packed for the graphics chip (BC7, tools/assets/pack_bc7.py): a quarter of the memory.
// The array is plain linear RGBA8 (or BC7 of the same bytes): the shader turns the albedo layers from sRGB to linear itself.
import {
  CompressedArrayTexture, DataArrayTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RGBA_BPTC_Format, RGBAFormat, RepeatWrapping, UnsignedByteType,
} from 'three';
import { freeBytes, inflateInto, type BlobSource } from '../world/blobs';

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
  texture: DataArrayTexture | CompressedArrayTexture;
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

/** Unpacks one layer image into its place in the array. False when the file is missing or has the wrong size. */
async function loadLayer(source: BlobSource, file: string, into: Uint8Array): Promise<boolean> {
  const packed = await source.fetchBlob(`mat/${file}`);
  if (!packed) return false;
  const ok = await inflateInto(packed, into);
  freeBytes(packed);
  return ok;
}

/** What both kinds of array have in common. */
function dress(t: DataArrayTexture | CompressedArrayTexture, anisotropy: number): void {
  t.colorSpace = NoColorSpace;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
}

/** Loads the BC7 pictures with their mip levels. Null when any of them is missing (an older world folder): the plain ones are used then. */
async function loadCompressedArray(source: BlobSource, size: number, anisotropy: number): Promise<CompressedArrayTexture | null> {
  const layers = MATERIAL_SLOT_COUNT * 2;
  const mipmaps: Array<{ data: Uint8Array; width: number; height: number }> = [];
  for (let s = size; s >= 1; s >>= 1) mipmaps.push({ data: new Uint8Array(Math.ceil(s / 4) ** 2 * 16 * layers), width: s, height: s });
  const oneLayer = mipmaps.reduce((sum, m) => sum + m.data.length / layers, 0);
  const load = async (file: string, layer: number, scratch: Uint8Array): Promise<boolean> => {
    if (!await loadLayer(source, file, scratch)) return false;
    let at = 0;
    for (const m of mipmaps) {
      const n = m.data.length / layers;
      m.data.set(scratch.subarray(at, at + n), layer * n);
      at += n;
    }
    return true;
  };
  const scratchA = new Uint8Array(oneLayer);
  const scratchB = new Uint8Array(oneLayer);
  for (const [i, name] of ALL_MATERIAL_SLOTS.entries()) {
    const [a, b] = await Promise.all([load(`${name}_a7.js`, i, scratchA), load(`${name}_b7.js`, MATERIAL_SLOT_COUNT + i, scratchB)]);
    if (!a || !b) return null;
  }
  const texture = new CompressedArrayTexture(mipmaps, size, size, layers, RGBA_BPTC_Format, UnsignedByteType);
  dress(texture, anisotropy);
  texture.onUpdate = () => {
    for (const m of mipmaps) freeBytes(m.data);
    texture.onUpdate = null;
  };
  return texture;
}

/** Loads world/mat/. Null when the folder has no materials (older world folder): the terrain then keeps its photo-and-noise look. `compressed`: the chip reads BC7. */
export async function loadMaterialArray(source: BlobSource, anisotropy = 8, compressed = false): Promise<MaterialArray | null> {
  const manifestBytes = await source.fetchBlob('mat/materials.js');
  if (!manifestBytes) return null;
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as Manifest;
  const size = manifest.size;
  const packed = compressed ? await loadCompressedArray(source, size, anisotropy) : null;
  if (packed) return { texture: packed, size, present: manifest.layers.map((l) => l.layer) };
  const layerBytes = size * size * 4;
  const data = new Uint8Array(layerBytes * MATERIAL_SLOT_COUNT * 2);
  const layer = (i: number): Uint8Array => data.subarray(i * layerBytes, (i + 1) * layerBytes);
  // Missing layers: mid-grey albedo, flat normal, fairly rough, no occlusion.
  const blankLayer = (i: number): void => {
    new Uint32Array(data.buffer, i * layerBytes, size * size).fill(0x80808080);
    new Uint32Array(data.buffer, (MATERIAL_SLOT_COUNT + i) * layerBytes, size * size).fill(0xffcc8080);
  };
  const present: string[] = [];
  const loadedSlots = new Set<number>();
  for (const entry of manifest.layers) {
    const i = (ALL_MATERIAL_SLOTS as readonly string[]).indexOf(entry.layer);
    if (i < 0) continue;
    const [a, b] = await Promise.all([loadLayer(source, entry.aJs, layer(i)), loadLayer(source, entry.bJs, layer(MATERIAL_SLOT_COUNT + i))]);
    if (!a || !b) continue;
    loadedSlots.add(i);
    present.push(entry.layer);
  }
  if (present.length === 0) return null;
  for (let i = 0; i < MATERIAL_SLOT_COUNT; i++) if (!loadedSlots.has(i)) blankLayer(i);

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
  texture.generateMipmaps = true;
  dress(texture, anisotropy);
  // Once the graphics card has the pictures, this copy (576 MB at 2048 px) is only dead weight.
  texture.onUpdate = () => {
    (texture.image as { data: Uint8Array | null }).data = null;
    texture.onUpdate = null;
  };
  return { texture, size, present };
}
