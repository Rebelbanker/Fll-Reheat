import {
  abs, clamp, dFdx, dFdy, dot, exp2, float, floor, Fn, fract, fwidth, If, int, length, log2, max, min, mix, mul, smoothstep, sqrt, texture, texture3D,
  uniform, vec2, vec3, vec4,
} from 'three/tsl';

/** Scalar/vec node alias derived from TSL constructors so strict TS stays clean without loosening tsconfig. */
/**
 * A value in a shader: number, vector, colour or texture read. Deliberately unchecked: three.js types each exact kind separately since r188, and our
 * helpers take whichever they are given. `tools/wgsl-check` compiles every shader, which catches what this can't.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TslVal = any;

/** Current main render-target MSAA sample count (`4` on 1080p / no-TAA, `1` on HiDPI 4K + TAA). */
export const msaaUniforms = {
  samples: uniform(4),
};

/**
 * Anti-aliased alpha test: how much of this pixel the leaf covers (0..1), for a material with `alphaToCoverage` on. A hard `alpha < cut`
 * discard flickers on thin leaf edges and cards; this turns the edge into a one-pixel ramp that the 4x MSAA samples smoothly.
 * Call it before any Discard, in uniform control flow (it takes screen derivatives).
 */
export function coverageAlpha(alpha: TslVal, cut: number): TslVal {
  return clamp(alpha.sub(cut).div(max(fwidth(alpha), 0.0001)).add(0.5), 0.0, 1.0);
}

/**
 * Threshold for `alphaToCoverage` cutouts: keeps `0.004` when MSAA (`>= 2x`) resolves sub-pixel coverage,
 * or switches to stochastic IGN dithering at `1x` so HiDPI + Halton TAA produces soft foliage edges cleanly.
 */
export function coverageCutoffThreshold(fragCoord: TslVal): TslVal {
  return msaaUniforms.samples.lessThan(1.5).select(ignNode(fragCoord).mul(0.85).add(0.08), float(0.004));
}

/** Typed wrapper for `TextureNode.sample(uv).level(lod)` (d.ts types `.sample()` as `Node` instead of `TextureNode`). */
export function texSampleLod(texNode: ReturnType<typeof texture>, uvNode: TslVal, lodNode: TslVal | number): TslVal {
  return (texNode.sample(uvNode) as unknown as ReturnType<typeof texture>).level(lodNode as TslVal) as unknown as TslVal;
}

export function texBilinearLod0Rect(texNode: ReturnType<typeof texture>, uvNode: TslVal, width: number, height: number): TslVal {
  const dims = vec2(width, height);
  const pos = clamp(uvNode.mul(dims).sub(0.5), vec2(0.0), dims.sub(1.0)).toVar();
  const base = floor(pos).toVar();
  const fr = pos.sub(base).toVar();
  const at = (dx: number, dy: number): TslVal =>
    texSampleLod(texNode, min(base.add(vec2(dx, dy)), dims.sub(1.0)).add(0.5).div(dims), 0);
  return mix(mix(at(0, 0), at(1, 0), fr.x), mix(at(0, 1), at(1, 1), fr.x), fr.y);
}

/**
 * Smooth (bilinear) read of a square texture at level 0 that needs NO sampler. WebGPU allows 16 samplers per shader and the ground shader
 * is at that limit on High and Ultra, so a texture that is only ever read at level 0 is given nearest filtering (three.js then compiles
 * it as plain texel reads) and blended by hand here: four reads instead of one. `size` is the texture's width and height in texels.
 * Texel centres sit at (i + 0.5) / size, as for a normal linear read; the edge is clamped.
 */
export function texBilinearLod0(texNode: ReturnType<typeof texture>, uvNode: TslVal, size: number): TslVal {
  return texBilinearLod0Rect(texNode, uvNode, size, size);
}

/**
 * Smooth read of a mipmapped texture that is bound with nearest filtering, so that it needs NO sampler (see texBilinearLod0): trilinear by
 * hand, two mip levels of four texel reads each. WebGPU allows 16 samplers per shader and the ground shader is at that limit on High and
 * Ultra. The level comes from the screen size of a texel, as the real thing does, but from the geometric mean of the two screen directions
 * (a hardware sampler with anisotropy would look along the longer one); in between plain trilinear (too blurry at a grazing angle) and
 * nothing at all (what level-0 texel reads gave: blocks up close and sparkle far off). Call it in uniform control flow (it takes derivatives).
 * A 1x1 stand-in texture gives level 0 and its one texel, so a tile still waiting for its photo stays white, not black.
 */
export function texTrilinearNoSampler(
  texNode: ReturnType<typeof texture>,
  uvNode: TslVal,
  uvDx?: TslVal,
  uvDy?: TslVal,
): TslVal {
  const size0 = vec2((texNode as unknown as { size(level: TslVal): TslVal }).size(int(0))).toVar();
  const pxDx = uvDx ? uvDx.mul(size0) : dFdx(uvNode.mul(size0));
  const pxDy = uvDy ? uvDy.mul(size0) : dFdy(uvNode.mul(size0));
  const texelsPerPixel = sqrt(max(length(pxDx), 1.0e-4).mul(max(length(pxDy), 1.0e-4))).toVar();
  const maxLevel = floor(log2(min(size0.x, size0.y))).toVar();
  const lod = clamp(log2(max(texelsPerPixel, 1.0)), 0.0, maxLevel).toVar();
  const l0 = floor(lod).toVar();
  const frac = lod.sub(l0).toVar();
  const l1 = min(l0.add(1.0), maxLevel).toVar();
  const at = (level: TslVal): TslVal => {
    const dims = max(floor(size0.div(exp2(level))), vec2(1.0)).toVar();
    const pos = clamp(uvNode.mul(dims).sub(0.5), vec2(0.0), dims.sub(1.0)).toVar();
    const base = floor(pos).toVar();
    const fr = pos.sub(base).toVar();
    const tap = (dx: number, dy: number): TslVal =>
      texSampleLod(texNode, min(base.add(vec2(dx, dy)), dims.sub(1.0)).add(0.5).div(dims), level);
    return mix(mix(tap(0, 0), tap(1, 0), fr.x), mix(tap(0, 1), tap(1, 1), fr.x), fr.y);
  };
  const snapHi = frac.greaterThan(0.98);
  const baseLvl = snapHi.select(l1, l0).toVar();
  const blendFrac = snapHi.select(float(0.0), frac).toVar();
  const out = vec4(at(baseLvl)).toVar();
  If(blendFrac.greaterThan(0.02).and(l1.greaterThan(baseLvl)), () => {
    out.assign(mix(out, at(l1), blendFrac));
  });
  return out;
}

/** Typed wrapper for `TextureNode.sample(uv).grad(dx, dy)`. */
export function texSampleGrad(texNode: ReturnType<typeof texture>, uvNode: TslVal, dxNode: TslVal, dyNode: TslVal): TslVal {
  return (texNode.sample(uvNode) as unknown as ReturnType<typeof texture>).grad(dxNode, dyNode) as unknown as TslVal;
}

/**
 * The same picture as texTrilinearNoSampler (same mip level, no anisotropy) in one read, for shaders with a sampler to spare. The texture in the slot
 * when the shader is built must have linear filtering.
 */
export function texTrilinear(texNode: ReturnType<typeof texture>, uvNode: TslVal, uvDx: TslVal, uvDy: TslVal): TslVal {
  const size0 = vec2((texNode as unknown as { size(level: TslVal): TslVal }).size(int(0))).toVar();
  const texelsPerPixel = sqrt(max(length(uvDx.mul(size0)), 1.0e-4).mul(max(length(uvDy.mul(size0)), 1.0e-4)));
  return texSampleLod(texNode, uvNode, log2(max(texelsPerPixel, 1.0)));
}

/** The parts of a three.js TextureNode and NodeBuilder that withArrayLayer() needs. */
type SnippetBuilder = { renderer?: { backend?: { isWebGPUBackend?: boolean } } };
type SnippetFn = (
  builder: SnippetBuilder, textureProperty: string, uv: string, level: string | null, bias: string | null, layer: string | null,
  compare: string | null, grad: [string, string] | null, offset: string | null,
) => string;

/**
 * three.js 0.180 drops the layer number when a texture array is read with `.grad()` or `.level()` (WGSLNodeBuilder.generateTextureGrad and
 * generateTextureLevel ignore it), which does not compile in WebGPU: the whole frame then goes black. This writes those two reads itself.
 * It must be applied to the finished node, because every `.depth()` / `.grad()` / `.level()` call makes a fresh copy.
 */
export function arrayLayerSnippet(tex: string, uv: string, layer: string, level: string | null, grad: [string, string] | null): string | null {
  if (grad) return `textureSampleGrad( ${tex}, ${tex}_sampler, ${uv}, ${layer}, ${grad[0]}, ${grad[1]} )`;
  if (level) return `textureSampleLevel( ${tex}, ${tex}_sampler, ${uv}, ${layer}, ${level} )`;
  return null;
}

function withArrayLayer(node: TslVal): TslVal {
  const n = node as unknown as { generateSnippet: SnippetFn };
  const original = n.generateSnippet;
  n.generateSnippet = function (this: unknown, builder, tex, uv, level, bias, layer, compare, grad, offset) {
    const wgsl = builder.renderer?.backend?.isWebGPUBackend === true; // the WebGL2 fallback leaves the material layers out (worldTerrain.ts)
    // three.js writes invalid GLSL for these reads (textureGradOffset, textureLodOffset on an array), so the WebGL2 text is written here too.
    const glsl = layer ? (grad ? `textureGrad( ${tex}, vec3( ${uv}, float( ${layer} ) ), ${grad[0]}, ${grad[1]} )` : `textureLod( ${tex}, vec3( ${uv}, float( ${layer} ) ), ${level ?? '0.0'} )`) : null;
    const own = layer ? (wgsl ? arrayLayerSnippet(tex, uv, layer, level, grad) : glsl) : null;
    return own ?? original.call(this, builder, tex, uv, level, bias, layer, compare, grad, offset);
  };
  return node;
}

/** One layer of a 2D texture array, read with explicit screen derivatives (keeps mipmaps and anisotropy inside branches). */
export function texArrayGrad(texNode: ReturnType<typeof texture>, uvNode: TslVal, layerNode: TslVal, dxNode: TslVal, dyNode: TslVal): TslVal {
  const n = texNode.sample(uvNode) as unknown as { depth(l: TslVal): { grad(a: TslVal, b: TslVal): TslVal } };
  return withArrayLayer(n.depth(layerNode).grad(dxNode, dyNode));
}

/** One layer of a 2D texture array at an explicit mip level (a high level is the layer's average). */
export function texArrayLevel(texNode: ReturnType<typeof texture>, uvNode: TslVal, layerNode: TslVal, lodNode: TslVal | number): TslVal {
  const n = texNode.sample(uvNode) as unknown as { depth(l: TslVal): { level(a: TslVal | number): TslVal } };
  return withArrayLayer(n.depth(layerNode).level(lodNode));
}

/** Typed wrapper for `Texture3DNode.sample(uvw).level(lod)`. */
export function tex3DSampleLod(texNode: ReturnType<typeof texture3D>, uvwNode: TslVal, lodNode: TslVal | number): TslVal {
  return (texNode.sample(uvwNode) as unknown as ReturnType<typeof texture3D>).level(lodNode as TslVal) as unknown as TslVal;
}

/**
 * Variance-preserving dual-scale stochastic tiling (Heitz-style contrast preservation):
 * samples `texNode` at `tileM` (unrotated) and `macroTileM` (rotated 37° with organic phase shift),
 * blending high-frequency deviation around `meanVal` by `1 / sqrt(w1^2 + w2^2)` so contrast never washes out.
 */
export function stochasticTileNode(
  texNode: ReturnType<typeof texture>,
  worldXZ: TslVal,
  tileM: number,
  macroTileM: number,
  meanVal: TslVal,
): TslVal {
  const c = Math.cos(0.6457718);
  const s = Math.sin(0.6457718);
  const uvA = worldXZ.div(tileM);
  const uvB = vec2(
    worldXZ.x.mul(c).sub(worldXZ.y.mul(s)),
    worldXZ.x.mul(s).add(worldXZ.y.mul(c)),
  ).div(macroTileM).add(vec2(0.37, 0.61));
  const sA = texNode.sample(uvA);
  const sB = texNode.sample(uvB);
  const wA = float(0.64);
  const wB = float(0.36);
  const invNorm = float(1.0 / Math.hypot(0.64, 0.36));
  const dA = sA.sub(meanVal);
  const dB = sB.sub(meanVal);
  return clamp(meanVal.add(dA.mul(wA).add(dB.mul(wB)).mul(invNorm)), 0.0, 1.0);
}

/** Dave Hoskins 3->1 hash (precision-safe across large world coordinates). */
export const hash13Node = Fn(([pIn]: [TslVal]) => {
  const p = fract(pIn.mul(0.1031)).toVar();
  p.addAssign(dot(p, p.zyx.add(31.32)));
  return fract(p.x.add(p.y).mul(p.z));
});

/** 2->1 hash (precision-safe, no sin() decay). */
export const hash21Node = Fn(([pIn]: [TslVal]) => {
  const p3 = fract(vec3(pIn.xyx).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

/** 2->2 hash (precision-safe, no sin() decay). */
export const hash22Node = Fn(([pIn]: [TslVal]) => {
  const p3 = fract(vec3(pIn.xyx).mul(vec3(0.1031, 0.1030, 0.0973))).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.xx.add(p3.yz).mul(p3.zy));
});

/** Smooth 2D value noise in [0, 1]. */
export const vnoise2Node = Fn(([p]: [TslVal]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  const a = hash21Node(i);
  const b = hash21Node(i.add(vec2(1.0, 0.0)));
  const c = hash21Node(i.add(vec2(0.0, 1.0)));
  const d = hash21Node(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/** Smooth 3D value noise in [0, 1]. */
export const vnoise3Node = Fn(([p]: [TslVal]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0))).toVar();
  const n000 = hash13Node(i);
  const n100 = hash13Node(i.add(vec3(1.0, 0.0, 0.0)));
  const n010 = hash13Node(i.add(vec3(0.0, 1.0, 0.0)));
  const n110 = hash13Node(i.add(vec3(1.0, 1.0, 0.0)));
  const n001 = hash13Node(i.add(vec3(0.0, 0.0, 1.0)));
  const n101 = hash13Node(i.add(vec3(1.0, 0.0, 1.0)));
  const n011 = hash13Node(i.add(vec3(0.0, 1.0, 1.0)));
  const n111 = hash13Node(i.add(vec3(1.0, 1.0, 1.0)));
  const nx00 = mix(n000, n100, u.x);
  const nx10 = mix(n010, n110, u.x);
  const nx01 = mix(n001, n101, u.x);
  const nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
});

/** 3-octave 2D value fBM in ~[0, 0.875]. */
export const fbm2Node = Fn(([pIn]: [TslVal]) => {
  const p = pIn.toVar();
  const s = float(0.0).toVar();
  s.addAssign(vnoise2Node(p).mul(0.5));
  p.assign(p.mul(2.03).add(vec2(1.7, 9.2)));
  s.addAssign(vnoise2Node(p).mul(0.25));
  p.assign(p.mul(2.03).add(vec2(1.7, 9.2)));
  s.addAssign(vnoise2Node(p).mul(0.125));
  return s;
});

/** 3-octave 3D value fBM in ~[0, 0.875]. */
export const fbm3Node = Fn(([pIn]: [TslVal]) => {
  const p = pIn.toVar();
  const s = float(0.0).toVar();
  s.addAssign(vnoise3Node(p).mul(0.5));
  p.assign(p.mul(2.03).add(vec3(1.7, 9.2, 3.1)));
  s.addAssign(vnoise3Node(p).mul(0.25));
  p.assign(p.mul(2.03).add(vec3(1.7, 9.2, 3.1)));
  s.addAssign(vnoise3Node(p).mul(0.125));
  return s;
});

/** C2 quintic gradient noise in continuous world space [0, 1]. */
export const gnoise2Node = Fn(([p]: [TslVal]) => {
  const i = floor(p).toVar();
  const fr = p.sub(i).toVar();
  const u = fr.mul(fr).mul(fr).mul(fr.mul(fr.mul(6.0).sub(15.0)).add(10.0)).toVar();
  const g00 = hash22Node(i).mul(2.0).sub(1.0);
  const g10 = hash22Node(i.add(vec2(1.0, 0.0))).mul(2.0).sub(1.0);
  const g01 = hash22Node(i.add(vec2(0.0, 1.0))).mul(2.0).sub(1.0);
  const g11 = hash22Node(i.add(vec2(1.0, 1.0))).mul(2.0).sub(1.0);
  const n00 = dot(g00, fr);
  const n10 = dot(g10, fr.sub(vec2(1.0, 0.0)));
  const n01 = dot(g01, fr.sub(vec2(0.0, 1.0)));
  const n11 = dot(g11, fr.sub(vec2(1.0, 1.0)));
  const nx0 = mix(n00, n10, u.x);
  const nx1 = mix(n01, n11, u.x);
  return mix(nx0, nx1, u.y).mul(0.62).add(0.5).clamp(0.0, 1.0);
});

/** 3-octave aperiodic gradient fBM in [0, 1]. */
export const gfbm3Node = Fn(([pIn]: [TslVal]) => {
  const p = pIn.toVar();
  const rot = (v: TslVal) => vec2(v.x.mul(0.8).add(v.y.mul(0.6)), v.x.mul(-0.6).add(v.y.mul(0.8)));
  const v = gnoise2Node(p).mul(0.52).toVar();
  p.assign(rot(p).mul(2.04).add(vec2(13.7, 7.3)));
  v.addAssign(gnoise2Node(p).mul(0.26));
  p.assign(rot(p).mul(2.03).add(vec2(5.1, 19.4)));
  v.addAssign(gnoise2Node(p).mul(0.13));
  return v.div(0.91);
});

/** 2-octave ridged multifractal noise in [0, 1]. */
export const ridged2Node = Fn(([p]: [TslVal]) => {
  const rotP = vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.x.mul(-0.6).add(p.y.mul(0.8))).mul(2.13).add(vec2(9.2, 4.7));
  const r1 = float(1.0).sub(abs(gnoise2Node(p).mul(2.0).sub(1.0))).toVar();
  const r2 = float(1.0).sub(abs(gnoise2Node(rotP).mul(2.0).sub(1.0))).toVar();
  return r1.mul(r1).mul(0.65).add(r2.mul(r2).mul(0.35));
});

/** Interleaved gradient noise [0, 1] from pixel coordinates. */
export const ignNode = Fn(([fragCoord]: [TslVal]) =>
  fract(mul(52.9829189, fract(dot(fragCoord, vec2(0.06711056, 0.00583715))))),
);

/** Fast sRGB -> linear curve matching GLSL sRGBTransferEOTF. */
export const srgbToLinearNode = Fn(([c]: [TslVal]) => c.max(0.0).pow(2.2));

/** Smoothstep shorthand when threshold window is known. */
export const rampNode = Fn(([a, b, x]: [TslVal, TslVal, TslVal]) => smoothstep(a, b, x));
