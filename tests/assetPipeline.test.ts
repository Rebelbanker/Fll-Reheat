import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_BEGIN, ATTRIBUTION_END, attributionSection, findMaps, licenceText, manifestFor, mapPatterns, packMaterial, replaceBetweenMarkers, resample,
  validateRegister, type Register, type RegisterEntry, type RgbaImage,
} from '../tools/assets/lib';

const entry = (over: Partial<RegisterEntry> = {}): RegisterEntry => ({
  id: 'acg-test001', name: 'Test 001', kind: 'material', source: 'ambientCG', page: 'https://ambientcg.com/view?id=Test001', assetId: 'Test001',
  licence: 'CC0-1.0', author: 'Someone', download: { url: 'https://ambientcg.com/get?file=Test001_2K-PNG.zip', file: 'Test001_2K-PNG.zip', unzip: true },
  layer: 'moss-lava', usedBy: 'C3', status: 'candidate', ...over,
});
const solid = (w: number, h: number, rgba: [number, number, number, number]): RgbaImage => {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set(rgba, i * 4);
  return { width: w, height: h, data: d };
};

describe('Build C1 asset pipeline', () => {
  it('accepts the project register and keeps ATTRIBUTION.md in step with it', () => {
    const reg = JSON.parse(readFileSync('tools/assets/register.json', 'utf8')) as Register;
    expect(validateRegister(reg)).toEqual([]);
    const attribution = readFileSync('ATTRIBUTION.md', 'utf8');
    expect(replaceBetweenMarkers(attribution, attributionSection(reg))).toBe(attribution);
  });

  it('refuses licences outside the rules and incomplete entries', () => {
    const bad = validateRegister({ version: 1, assets: [entry({ licence: 'CC-BY-NC-4.0' as never }), entry({ id: 'acg-test001', page: 'http://x' })] });
    expect(bad.some((e) => e.includes('not allowed'))).toBe(true);
    expect(bad.some((e) => e.includes('id used twice'))).toBe(true);
    expect(bad.some((e) => e.includes('page must be'))).toBe(true);
    expect(validateRegister({ version: 1, assets: [entry({ status: 'downloaded' })] }).some((e) => e.includes('sha256'))).toBe(true);
    expect(validateRegister({ version: 1, assets: [entry(), entry({ id: 'other' })] }).some((e) => e.includes('already taken'))).toBe(true);
    expect(validateRegister({ version: 1, assets: [entry()] })).toEqual([]);
  });

  it('finds ambientCG maps by name and writes a licence note', () => {
    const files = ['x/Test001_2K-PNG_Color.png', 'x/Test001_2K-PNG_NormalGL.png', 'x/Test001_2K-PNG_NormalDX.png', 'x/Test001_2K-PNG_Roughness.png'];
    const m = findMaps(files, mapPatterns(entry()));
    expect(m.color).toBe(files[0]);
    expect(m.normal).toBe(files[1]);
    expect(m.ao).toBeUndefined();
    expect(licenceText(entry())).toContain('publicdomain/zero/1.0');
    expect(licenceText(entry({ licence: 'CC-BY-4.0' }))).toContain('Credit required');
  });

  it('packs albedo+height and normal+roughness+AO, with defaults for missing maps and DirectX normals flipped', () => {
    const p = packMaterial({ color: solid(4, 4, [10, 20, 30, 255]), normal: solid(4, 4, [100, 60, 255, 255]), height: solid(4, 4, [77, 77, 77, 255]) }, 2, 'dx');
    expect(Array.from(p.a.data.slice(0, 4))).toEqual([10, 20, 30, 77]);
    expect(Array.from(p.b.data.slice(0, 4))).toEqual([100, 255 - 60, 204, 255]);
    expect(() => packMaterial({}, 2)).toThrow();
  });

  it('resamples by averaging when shrinking and keeps flat colour when growing', () => {
    const img: RgbaImage = { width: 2, height: 1, data: new Uint8Array([0, 0, 0, 255, 200, 100, 50, 255]) };
    expect(Array.from(resample(img, 1).data)).toEqual([100, 50, 25, 255]);
    expect(Array.from(resample(solid(2, 2, [9, 9, 9, 9]), 4).data.slice(0, 4))).toEqual([9, 9, 9, 9]);
  });

  it('lists only downloaded materials in the game manifest, sorted by layer', () => {
    const sha = { 'f.zip': 'a'.repeat(64) };
    const reg: Register = { version: 1, assets: [
      entry({ id: 'b', layer: 'snow', status: 'in repo', sha256: sha }),
      entry({ id: 'a', layer: 'black-sand', status: 'downloaded', sha256: sha }),
      entry({ id: 'c', layer: 'gravel', status: 'candidate' }),
    ] };
    expect(manifestFor(reg, 2048).layers.map((l) => l.layer)).toEqual(['black-sand', 'snow']);
    const md = attributionSection(reg);
    expect(md.startsWith(ATTRIBUTION_BEGIN)).toBe(true);
    expect(md.endsWith(ATTRIBUTION_END)).toBe(true);
    expect(md).toContain('black-sand');
    expect(md).not.toContain('gravel');
  });
});
