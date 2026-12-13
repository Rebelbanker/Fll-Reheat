import {
  abs, clamp, dot, float, floor, Fn, fract, fwidth, max, mix, mul, smoothstep, texture, texture3D, vec2, vec3,
} from 'three/tsl';

/** Scalar/vec node alias derived from TSL constructors so strict TS stays clean without loosening tsconfig. */
export type TslVal = ReturnType<typeof float>;

/**
 * Anti-aliased alpha test: how much of this pixel the leaf covers (0..1), for a material with `alphaToCoverage` on. A hard `alpha < cut`
 * discard flickers on thin leaf edges and cards; this turns the edge into a one-pixel ramp that the 4x MSAA samples smoothly.
 * Call it before any Discard, in uniform control flow (it takes screen derivatives).
 */
export function coverageAlpha(alpha: TslVal, cut: number): TslVal {
  return clamp(alpha.sub(cut).div(max(fwidth(alpha), 0.0001)).add(0.5), 0.0, 1.0);
}

/** Typed wrapper for `TextureNode.sample(uv).level(lod)` (d.ts types `.sample()` as `Node` instead of `TextureNode`). */
export function texSampleLod(texNode: ReturnType<typeof texture>, uvNode: TslVal, lodNode: TslVal | number): TslVal {
  return (texNode.sample(uvNode) as unknown as ReturnType<typeof texture>).level(lodNode as TslVal) as unknown as TslVal;
}

/** Typed wrapper for `TextureNode.sample(uv).grad(dx, dy)`. */
export function texSampleGrad(texNode: ReturnType<typeof texture>, uvNode: TslVal, dxNode: TslVal, dyNode: TslVal): TslVal {
  return (texNode.sample(uvNode) as unknown as ReturnType<typeof texture>).grad(dxNode, dyNode) as unknown as TslVal;
}

/** Typed wrapper for `Texture3DNode.sample(uvw).level(lod)`. */
export function tex3DSampleLod(texNode: ReturnType<typeof texture3D>, uvwNode: TslVal, lodNode: TslVal | number): TslVal {
  return (texNode.sample(uvwNode) as unknown as ReturnType<typeof texture3D>).level(lodNode as TslVal) as unknown as TslVal;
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
