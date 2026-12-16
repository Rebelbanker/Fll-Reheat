import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MATERIAL_LAYERS, MATERIAL_LAYER_COUNT, loadMaterialArray, placeholderMaterialArray } from '../src/render/materialArray';
import type { BlobSource } from '../src/world/blobs';
import { graphicsProfileToParams, resolveGraphicsProfile } from '../src/mission/graphics';
import { int, texture, vec2 } from 'three/tsl';
import { arrayLayerSnippet, texArrayGrad, texArrayLevel } from '../src/render/tsl/noiseNodes';

// Build C3: the ground material array (src/render/materialArray.ts), made by tools/assets/pack.ts.

const SIZE = 4;
const layerBytes = SIZE * SIZE * 4;
const fill = (v: number[]) => {
  const out = new Uint8Array(layerBytes);
  for (let i = 0; i < layerBytes; i += 4) out.set(v, i);
  return out;
};
const zlib = (b: Uint8Array) => new Uint8Array(deflateSync(Buffer.from(b)));

function source(files: Record<string, Uint8Array>): BlobSource {
  return { async fetchBlob(path) { return files[path] ?? null; } };
}
const manifest = (layers: string[]) => new TextEncoder().encode(JSON.stringify({
  version: 1, size: SIZE, layers: layers.map((l) => ({ layer: l, id: l, a: `${l}_a.ktx2`, b: `${l}_b.ktx2`, aJs: `${l}_a.js`, bJs: `${l}_b.js`, licence: 'CC0-1.0' })),
}));

describe('ground material array', () => {
  it('puts albedo in the first MATERIAL_LAYER_COUNT layers and normal/roughness/AO in the next, in the shader order, and greys out missing layers', async () => {
    const grass = MATERIAL_LAYERS.indexOf('grass');
    const files = {
      'mat/materials.js': manifest(['grass', 'cliff']),
      'mat/grass_a.js': zlib(fill([10, 20, 30, 40])), 'mat/grass_b.js': zlib(fill([50, 60, 70, 80])),
      'mat/cliff_a.js': zlib(fill([1, 2, 3, 4])), 'mat/cliff_b.js': zlib(fill([5, 6, 7, 8])),
    };
    const m = await loadMaterialArray(source(files));
    expect(m).not.toBeNull();
    expect(m!.present.sort()).toEqual(['cliff', 'grass']);
    expect(m!.texture.image.depth).toBe(MATERIAL_LAYER_COUNT * 2);
    const d = m!.texture.image.data as Uint8Array;
    const at = (layer: number) => Array.from(d.subarray(layer * layerBytes, layer * layerBytes + 4));
    expect(at(grass)).toEqual([10, 20, 30, 40]);
    expect(at(MATERIAL_LAYER_COUNT + grass)).toEqual([50, 60, 70, 80]);
    expect(at(MATERIAL_LAYERS.indexOf('cliff'))).toEqual([1, 2, 3, 4]);
    expect(at(MATERIAL_LAYERS.indexOf('snow'))).toEqual([128, 128, 128, 128]); // missing: grey
    expect(at(MATERIAL_LAYER_COUNT + MATERIAL_LAYERS.indexOf('snow'))).toEqual([128, 128, 204, 255]); // missing: flat, rough, no occlusion
  });

  it('is null for an older world folder without materials, or with damaged files', async () => {
    expect(await loadMaterialArray(source({}))).toBeNull();
    const bad = { 'mat/materials.js': manifest(['grass']), 'mat/grass_a.js': zlib(new Uint8Array(7)), 'mat/grass_b.js': zlib(fill([0, 0, 0, 0])) };
    expect(await loadMaterialArray(source(bad))).toBeNull();
  });

  it('has a stand-in with the same shape (array, linear, one sampler) so the shader compiles once', () => {
    const p = placeholderMaterialArray();
    expect(p.isDataArrayTexture).toBe(true);
    expect(p.image.depth).toBe(MATERIAL_LAYER_COUNT * 2);
    expect(p.generateMipmaps).toBe(false);
  });

  it('layer names match the asset register order the packer writes', async () => {
    const reg = JSON.parse(await (await import('node:fs/promises')).readFile('tools/assets/register.json', 'utf8')) as { assets: Array<{ layer?: string }> };
    const names = reg.assets.map((a) => a.layer).filter(Boolean).sort();
    if (names.length) expect(names).toEqual([...MATERIAL_LAYERS].sort());
  });
});

describe('texture array reads', () => {
  it('keep the layer number in WGSL (three.js 0.180 drops it for .grad() and .level(), which turns the whole frame black)', () => {
    expect(arrayLayerSnippet('t', 'uv', 'i', null, ['dx', 'dy'])).toBe('textureSampleGrad( t, t_sampler, uv, i, dx, dy )');
    expect(arrayLayerSnippet('t', 'uv', 'i', '9.0', null)).toBe('textureSampleLevel( t, t_sampler, uv, i, 9.0 )');
    const build = (n: unknown) => (n as { generateSnippet(...a: unknown[]): string }).generateSnippet;
    const webgpu = { renderer: { backend: { isWebGPUBackend: true } } };
    const tex = texture(placeholderMaterialArray());
    const grad = texArrayGrad(tex, vec2(0), int(3), vec2(0), vec2(0));
    expect(build(grad)(webgpu, 't', 'uv', null, null, '3i', null, ['dx', 'dy'], null)).toContain('uv, 3i, dx, dy');
    const level = texArrayLevel(tex, vec2(0), int(3), 9);
    expect(build(level)(webgpu, 't', 'uv', '9.0', null, '3i', null, null, null)).toContain('uv, 3i, 9.0');
  });
});

describe('Ground Materials switch', () => {
  it('is off on Low, on from Medium up, and survives the address round trip', () => {
    expect(resolveGraphicsProfile('low').groundMaterials).toBe(false);
    expect(resolveGraphicsProfile('medium').groundMaterials).toBe(true);
    expect(resolveGraphicsProfile('high', { groundMaterials: false }).groundMaterials).toBe(false);
    expect(graphicsProfileToParams('high', { groundMaterials: false }).gmat).toBe('0');
    expect(graphicsProfileToParams('ultra').gmat).toBe('1');
  });
});

describe('layer order the shader relies on', () => {
  it('has snow and ice as layers the shader reads by number, after the seven first biome layers, and the C4c layers after them', () => {
    expect(MATERIAL_LAYERS.slice(0, 7)).toEqual(['basalt', 'black-sand', 'cliff', 'grass', 'gravel', 'heath', 'moss-lava']);
    expect(MATERIAL_LAYERS.indexOf('snow')).toBe(7);
    expect(MATERIAL_LAYERS.indexOf('ice')).toBe(8);
    expect(MATERIAL_LAYERS.slice(9)).toEqual(['wetland', 'farmland', 'pahoehoe']);
    expect(MATERIAL_LAYER_COUNT).toBe(12);
  });
});
