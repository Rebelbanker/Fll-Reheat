import { describe, expect, it } from 'vitest';
import { placeholderMaterialArray } from '../src/render/materialArray';
import { int, texture, vec2 } from 'three/tsl';
import { arrayLayerSnippet, texArrayGrad, texArrayLevel } from '../src/render/tsl/noiseNodes';

// Build C3: the ground material array (src/render/materialArray.ts), made by tools/assets/pack.ts.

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
