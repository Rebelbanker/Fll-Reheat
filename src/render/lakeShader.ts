import { clamp, dot, float, floor, Fn, If, max, mix, mod, normalize, pow, reflect, smoothstep, step, texture, vec2, vec3 } from 'three/tsl';
import { LC_CELLS } from '../world/landcover';
import { climateTslUniforms } from './tsl/climateNodes';
import type { Ocean } from './ocean';
import { groundReflectionNode } from './seaReflection';
import { wetReflUniforms } from './wetReflection';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { texSampleGrad, type TslVal } from './tsl/noiseNodes';

// Inland lakes: water you can tell is water.
//
// The satellite photo of a lake is a dark, flat, matte patch (it shows what a camera saw from space, not what a pilot sees: no sky in it, no sun on
// it). The terrain shader (worldTerrain.ts) now draws every pixel the ground-cover map calls inland water (class 10, one 20 m cell each) as a lake:
// the photo's own colour seen through the water as the body, then the sky and the sun mirrored in a surface that the wind ruffles. Gentle air gives a
// calm mirror with a clean sun glint; a stiff breeze breaks the reflection into ripples and glitter. The sea keeps its own, much bigger, wave model.
//
// The shore: the map is 20 m cells, so its edge is blocky. The share of water among the four nearest cells is blended smoothly (and wobbled by the
// ground noise) to give a soft, ragged edge, and the reflection fades towards it, so the transition into the photo's shallows does not show a seam.

/** Ripple slope (rise over run) the wind raises on a lake: nothing at a dead calm, a lot in a gale. */
export function lakeRippleSlope(windMs: number): number {
  return Math.min(0.3, Math.max(0.012, 0.018 * windMs));
}

/** Share of light a smooth water surface reflects at this angle (Schlick: 2 % looking straight down, all of it at a grazing angle). */
export function lakeFresnel(cosView: number): number {
  const c = Math.min(1, Math.max(0, cosView));
  return 0.02 + 0.98 * Math.pow(1 - c, 5);
}

export type TslTexNode = ReturnType<typeof texture>;

export interface LakeNodes {
  lakeCoverNode: (tile: TslVal) => TslVal;
  lakeColourNode: (
    photo: TslVal,
    wp: TslVal,
    dWx: TslVal,
    dWy: TslVal,
    toCam: TslVal,
    sunVis: TslVal,
    cover: TslVal,
    /** Build G3: the water point relative to the camera, world axes (metres), for the reflection lookup. */
    rel: TslVal,
  ) => TslVal;
}

/** Build TSL inland-lake coverage & optical water shader nodes for a tile of width `tileM` metres. */
export function createLakeNodes(
  tileM: number,
  uLandTex: TslTexNode,
  uNoiseTex: TslTexNode,
  oceanTsl: Ocean['tsl'],
): LakeNodes {
  const cellM = tileM / LC_CELLS;

  // 1 if the ground-cover cell (column, row) is inland water (class 10), else 0.
  const lakeCellNode = Fn(([cell]: [TslVal]) => {
    const st = clamp(cell, 0.0, LC_CELLS - 1).add(0.5).div(LC_CELLS);
    const cls = mod(floor(uLandTex.sample(st).r.mul(255.0).add(0.5)), 16.0);
    return step(9.5, cls).mul(step(cls, 10.5));
  });

  // Smooth water coverage 0..1 at a point given in metres from the tile centre (east, south).
  const lakeCoverNode = Fn(([tile]: [TslVal]) => {
    const q = tile.add(tileM / 2).div(cellM).sub(0.5);
    const i = floor(q);
    const fr = q.sub(i);
    const a = mix(lakeCellNode(i), lakeCellNode(i.add(vec2(1.0, 0.0))), fr.x);
    const b = mix(lakeCellNode(i.add(vec2(0.0, 1.0))), lakeCellNode(i.add(vec2(1.0, 1.0))), fr.x);
    return mix(a, b, fr.y);
  });

  // The lake's own colour. photo: satellite photo albedo; wp: ground position (east, north) in metres + screen-space derivatives;
  // toCam: unit vector from water to camera; sunVis: cloud sun visibility; cover: 0..1 water coverage.
  const lakeColourNode = Fn(
    ([photo, wp, dWx, dWy, toCam, sunVis, cover, rel]: [TslVal, TslVal, TslVal, TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const wd = vec2(oceanTsl.uWind.x, oceanTsl.uWind.y.negate());
      const wn = vec2(wd.y.negate(), wd.x);
      const t = oceanTsl.uParam2.x;
      const p1 = vec2(dot(wp, wd).sub(t.mul(0.35)), dot(wp, wn).mul(0.45)).div(4.7);
      const g1x = vec2(dot(dWx, wd), dot(dWx, wn).mul(0.45)).div(4.7);
      const g1y = vec2(dot(dWy, wd), dot(dWy, wn).mul(0.45)).div(4.7);
      const p2 = vec2(dot(wp, wd).sub(t.mul(0.6)), dot(wp, wn).mul(0.5)).div(1.9).add(vec2(0.37, 0.61));
      const g2x = vec2(dot(dWx, wd), dot(dWx, wn).mul(0.5)).div(1.9);
      const g2y = vec2(dot(dWy, wd), dot(dWy, wn).mul(0.5)).div(1.9);
      const s1 = texSampleGrad(uNoiseTex, p1, g1x, g1y).rg.sub(0.5);
      const s2 = texSampleGrad(uNoiseTex, p2, g2x, g2y).gb.sub(0.5);
      // Slow noise sheet & wind-frosted margin pattern so winter lakes freeze from shorelines inward (0 extra samplers)
      // Three looks at the noise at sizes and angles that never line up: one alone repeated every 260 m and drew a grid over a frozen lake.
      const sheet = (m: number, turn: number, ch: 'r' | 'g' | 'b'): TslVal => {
        const c = Math.cos(turn) / m;
        const s = Math.sin(turn) / m;
        const spin = (v: TslVal): TslVal => vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
        return texSampleGrad(uNoiseTex, spin(wp), spin(dWx), spin(dWy))[ch];
      };
      const iceSheetN = clamp(sheet(1730.0, 0.5, 'r').mul(0.5).add(sheet(610.0, 1.9, 'g').mul(0.3)).add(sheet(233.0, 2.8, 'r').mul(0.2)).sub(0.5).mul(1.5).add(0.5), 0.0, 1.0).toVar();
      const shoreFreeze = float(1.0).sub(smoothstep(0.45, 0.96, cover)).mul(0.45);
      const freezeFrac = clamp(climateTslUniforms.lakeFreeze, 0.0, 1.0);
      const iceCover = smoothstep(0.08, 0.72, freezeFrac.mul(1.05).add(iceSheetN.mul(0.52)).add(shoreFreeze).sub(0.48))
        .mul(step(0.01, freezeFrac));
      const amp = clamp(oceanTsl.uLake.x.mul(0.018), 0.012, 0.3).mul(mix(1.0, 0.14, iceCover));
      const sl = s1.add(s2.mul(0.7)).mul(amp.mul(2.2));
      const slEN = wd.mul(sl.x).add(wn.mul(sl.y));
      const N = normalize(vec3(slEN.x.negate(), 1.0, slEN.y));
      const V = normalize(toCam);
      const nv = clamp(dot(N, V), 0.03, 1.0);
      const Fwater = float(0.02).add(float(0.98).mul(pow(float(1.0).sub(nv), 5.0)));
      // Lake ice carries frost and blown snow: a pale sheen at a low angle, not a mirror.
      const Fice = float(0.03).add(float(0.16).mul(pow(float(1.0).sub(nv), 4.0)));
      const F = mix(Fwater, Fice, iceCover).mul(smoothstep(0.35, 1.0, cover));
      const R = reflect(V.negate(), N).toVar();
      R.y.assign(max(R.y, 0.02));
      const L = normalize(atmoUniforms.sunDir);
      const paintedSky = oceanTsl.oceanSky(R);
      // Build G3: the real sky, hills, aircraft and shore, looked up in last frame's picture (see seaReflection.ts), over the painted sky.
      const sky = paintedSky.toVar();
      If(F.greaterThan(0.035).and(wetReflUniforms.on.greaterThan(0.5)), () => {
        const rf = groundReflectionNode(rel, R);
        sky.assign(mix(paintedSky, rf.rgb, rf.a.mul(float(1.0).sub(iceCover.mul(0.8)))));
      });
      const day = mix(0.16, 1.0, smoothstep(-0.05, 0.3, L.y));
      const lightScale = float(0.5).add(sunVis.mul(0.5));
      const glacialDeep = vec3(0.022, 0.075, 0.095);
      const iceGlaze = mix(vec3(0.52, 0.68, 0.80), vec3(0.84, 0.90, 0.96), smoothstep(0.42, 0.86, iceSheetN));
      const body = mix(mix(photo, glacialDeep, 0.56), iceGlaze, iceCover.mul(0.88)).mul(lightScale).mul(day);
      const s = max(dot(R, L), 0.0);
      const glint = atmoUniforms.sunTint
        .mul(pow(s, 700.0).mul(14.0).add(pow(s, 70.0).mul(0.38)))
        .mul(sunVis)
        .mul(smoothstep(0.0, 0.08, L.y));
      const edgeFoam = smoothstep(0.36, 0.46, cover)
        .mul(float(1.0).sub(smoothstep(0.48, 0.64, cover)))
        .mul(clamp(oceanTsl.uLake.x.div(10.0), 0.2, 0.9))
        .mul(float(1.0).sub(iceCover));
      const waterCol = body.mul(float(1.0).sub(F)).add(sky.mul(F)).add(glint.mul(F).mul(mix(1.4, 0.9, iceCover)));
      return mix(waterCol, vec3(0.76, 0.84, 0.88).mul(day).mul(float(0.55).add(sunVis.mul(0.45))), edgeFoam.mul(0.26));
    },
  );

  return {
    lakeCoverNode: (tile) => lakeCoverNode(tile),
    lakeColourNode: (photo, wp, dWx, dWy, toCam, sunVis, cover, rel) => lakeColourNode(photo, wp, dWx, dWy, toCam, sunVis, cover, rel),
  };
}
