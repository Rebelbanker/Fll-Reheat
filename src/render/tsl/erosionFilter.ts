// Advanced Terrain Erosion Filter and Phacelle Noise, copyright (c) 2025 Rune Skovbo Johansen.
// https://www.shadertoy.com/view/wXcfWn , https://blog.runevision.com/2026/03/fast-and-gorgeous-erosion-filter.html
// Rewritten for three.js TSL and cut down to slopes only (no height output) for Full Reheat, 2026, following Luke Mitchell's C# version
// (https://github.com/lpmitchell/AdvancedTerrainErosion).
//
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// Adds branching gullies to the LIGHTING of a slope: stripes that run downhill, each octave half the size of the one before and turned along the
// slopes the one before left. It moves no vertex, so the ground the aircraft hits and the ground radar looks over stay as they are.
import { Fn, If, Loop, abs, clamp, cos, dot, float, floor, int, length, max, normalize, pow, sin, smoothstep, vec2, vec3 } from 'three/tsl';
import { hash22Node, type TslVal } from './noiseNodes';

const TAU = Math.PI * 2;

export interface ErosionSettings {
  /** Number of octaves. The fifth (gullies of 6 m) is worked out only where a pixel is small enough to show it. */
  octaves: number;
  /** Width of the largest gullies, metres. */
  scale: number;
  /** Height of the largest gullies as a share of their width. */
  strength: number;
  gullyWeight: number;
  /** Higher = small gullies also on gentle parts of the large ones. */
  detail: number;
  cellScale: number;
  normalization: number;
}

export const EROSION: ErosionSettings = { octaves: 5, scale: 90, strength: 0.15, gullyWeight: 0.5, detail: 1.0, cellScale: 1.5, normalization: 0.5 };

/** The gullies are for High and Ultra; `?erosion=0` or `=1` in the address decides instead. */
export function erosionWanted(tier: string, asked: string | null = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('erosion')): boolean {
  return asked === null || asked === '' ? tier === 'high' || tier === 'ultra' : asked !== '0';
}

const easeOut = (t: TslVal): TslVal => { const v = float(1.0).sub(clamp(t, 0.0, 1.0)); return float(1.0).sub(v.mul(v)); };

/** Stripes along `dir` (unit vector): the cosine and sine of their phase, blended from the 3 x 3 nearest cells. */
const phacelle = Fn(([p, dir, cellScale, normalization]: [TslVal, TslVal, TslVal, TslVal]): TslVal => {
  const side = vec2(dir.y.negate(), dir.x).mul(cellScale).mul(TAU).toVar();
  // Each stripe reaches exactly one cell, so nine points are enough (the original blends 16 over a wider bell curve on smaller cells).
  const cell = floor(p.add(0.5)).toVar();
  const fr = p.sub(cell).toVar();
  const sum = vec3(0.0).toVar();
  // One flat loop: nested loops went wrong on Apple's chips before (the square clouds).
  Loop({ start: int(0), end: int(9), type: 'int', condition: '<' }, ({ i }) => {
    const n = float(i as unknown as TslVal);
    const row = floor(n.div(3.0));
    const off = vec2(row.sub(1.0), n.sub(row.mul(3.0)).sub(1.0)).toVar();
    // The hash loses its randomness on large numbers, so the cell number wraps.
    const id = cell.add(off).toVar();
    const rnd = hash22Node(id.sub(floor(id.div(4096.0)).mul(4096.0))).sub(0.5);
    const v = fr.sub(off).sub(rnd).toVar();
    const near = max(float(1.0).sub(dot(v, v)), 0.0).toVar();
    const w = near.mul(near).toVar();
    const ph = dot(v, side).add(TAU * 0.25).toVar();
    sum.addAssign(vec3(cos(ph), sin(ph), 1.0).mul(w));
  });
  const wave = sum.xy.div(max(sum.z, 1e-5)).toVar();
  return wave.div(max(length(wave), float(1.0).sub(normalization)));
}) as unknown as (p: TslVal, dir: TslVal, cellScale: TslVal, normalization: TslVal) => TslVal;

/**
 * `eastSouth` is the position in metres, `grad` the slope there (metres up per metre east, south), `px` the size of a pixel on the ground in metres.
 * Returns vec3(added slope east, added slope south, ridge +1 .. crease -1).
 */
export function erosionNode(s: ErosionSettings, eastSouth: TslVal, grad: TslVal, px: TslVal): TslVal {
  return Fn(() => {
    const out = vec3(0.0).toVar();
    const steep = max(length(grad), 1e-4).toVar();
    const gully = grad.div(steep).mul(0.7).toVar();
    const mask = easeOut(steep.mul(1.25)).toVar();
    for (let k = 0; k < s.octaves; k++) {
      const width = s.scale / 2 ** k;
      const amp = s.strength * width;
      const freq = 1 / (width * s.cellScale);
      // An octave goes once its stripes get close to the size of a pixel, or it would sparkle.
      const seen = float(1.0).sub(smoothstep(width * 0.1, width * 0.28, px)).toVar();
      If(seen.greaterThan(0.01), () => {
        const dir = normalize(gully.add(vec2(1e-5, 0.0))).toVar();
        const side = vec2(dir.y.negate(), dir.x).mul(s.cellScale * TAU);
        const wave = phacelle(eastSouth.mul(freq), dir, float(s.cellScale), float(s.normalization)).toVar();
        const down = side.mul(-freq * amp).toVar();
        gully.addAssign(down.mul(wave.y.sign()).mul(s.gullyWeight));
        const w = mask.mul(seen).toVar();
        out.addAssign(vec3(down.mul(wave.y).mul(s.gullyWeight).mul(w), wave.x.mul(w).mul(0.6 ** k * 0.6)));
        mask.assign(float(1.0).sub(pow(float(1.0).sub(clamp(mask, 0.0, 1.0)), float(s.detail))).mul(easeOut(abs(wave.y).mul(1.25))));
      });
    }
    return out;
  })();
}

/** The ground normal (x east, y up, z south) with the gullies in it, and the crease value: vec4(normal, ridge +1 .. crease -1). */
export function erodedNormal(s: ErosionSettings, eastSouth: TslVal, n: TslVal, px: TslVal, weight: TslVal): { normal: TslVal; ridge: TslVal; on: TslVal } {
  const up = max(n.y, 0.2);
  const grad = vec2(n.x, n.z).negate().div(up).toVar();
  // Only real mountainsides: from about 23 degrees, in full from 38.
  const on = smoothstep(0.42, 0.78, length(grad)).mul(weight).toVar();
  const normal = n.toVar();
  const ridge = float(0.0).toVar();
  If(on.greaterThan(0.01), () => {
    const e = erosionNode(s, eastSouth, grad, px).mul(on).toVar();
    const g = grad.add(e.xy);
    normal.assign(normalize(vec3(g.x.negate(), 1.0, g.y.negate())));
    ridge.assign(e.z);
  });
  return { normal, ridge, on };
}

