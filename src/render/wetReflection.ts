import { Vector2 } from 'three';
import {
  If, abs, cameraPosition, clamp, dot, float, floor, Fn, fract, length, max, min, mix, normalize, pow, reflect, sin, smoothstep, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { groundReflectionNode, seaReflUniforms } from './seaReflection';
import { gnoise2Node, type TslVal } from './tsl/noiseNodes';

// Wet-ground reflections (Build G3).
//
// Wet runways, puddles on the terrain and wet roads mirror what is above them: the sky and cloud, the lights, aircraft, buildings and hills.
// It is the sea's trick (seaReflection.ts): each wet pixel sends its mirror ray through LAST frame's picture and takes the colour it finds.
// The strength is a Fresnel term, so a wet surface is nearly a mirror at a low angle (an approach to a wet runway, a low pass over puddles)
// and only a faint sheen from straight above, as in life. Rain has to have wetted the surface first (the weather's wetness, which is how
// the existing puddles and darkening are driven), and the amount of mirror comes from each surface's own puddle or wetness mask.

/** `on` 1 for wet-ground reflections, 0 for off (`?wetrefl=0`); `gain` scales their strength; `time`/`wind`/`rain` drive dynamic puddles. */
export const wetReflUniforms = {
  on: uniform(1),
  gain: uniform(1),
  time: uniform(0),
  wind: uniform(new Vector2(6, 2)),
  rain: uniform(0),
};

/** Reflectance of a thin water film over asphalt, soil or rock at straight-on view. */
const F0_WET = 0.05;

/**
 * What a wet surface adds from last frame's picture, and how much of its ordinary (painted-sky) specular that replaces.
 *  `rel`: the surface point relative to the camera, world axes (metres). `n`: the surface normal for the mirror (world axes).
 *  `mirror`: 0 to 1, how much of this pixel is standing water or a wet film.
 * Returns vec4(colour to add, replace weight 0 to 1). The colour is already scaled by the Fresnel term and `mirror`.
 */
export const wetGroundReflection = Fn(([relIn, nIn, mirrorIn]: [TslVal, TslVal, TslVal]) => {
  // Work the inputs out here, before the `If`. three.js writes a shared value where it is first needed: left to the block below, the surface
  // normal was only ever set on wet ground, and the rest of the material's lighting read an unset one on dry ground (blotchy runways).
  const rel = relIn.toVar();
  const n = nIn.toVar();
  const mirror = mirrorIn.toVar();
  const out = vec4(0.0).toVar();
  If(wetReflUniforms.on.greaterThan(0.5).and(seaReflUniforms.on.greaterThan(0.5)).and(mirror.greaterThan(0.02)), () => {
    const v = normalize(rel);
    const baseN = normalize(n);
    const distM = length(rel.xz).toVar();
    const nn = baseN.toVar();

    // Near-field dynamic capillary wind ripples and expanding concentric raindrop impact rings (< 140 m, puddles & wet tarmac)
    If(mirror.greaterThan(0.12).and(distM.lessThan(140.0)), () => {
      const worldXZ = rel.xz.add(cameraPosition.xz).toVar();
      const nearFade = float(1.0).sub(smoothstep(55.0, 140.0, distM)).mul(smoothstep(0.12, 0.40, mirror));
      const windSpeed = clamp(length(wetReflUniforms.wind).div(18.0), 0.0, 1.0);
      const wPos = worldXZ.sub(wetReflUniforms.wind.mul(wetReflUniforms.time.mul(0.85)));
      const w1 = gnoise2Node(wPos.mul(1.85).add(vec2(3.1, 7.4))).sub(0.5);
      const w2 = gnoise2Node(wPos.mul(3.40).sub(vec2(11.2, 2.7))).sub(0.5);
      const capSlope = vec2(w1, w2).mul(mix(0.014, 0.048, windSpeed)).toVar();

      const rainAmt = clamp(wetReflUniforms.rain, 0.0, 1.0).toVar();
      const rainSlope = vec2(0.0).toVar();
      If(rainAmt.greaterThan(0.04), () => {
        const dropRing = (uvScale: number, seedOff: number): TslVal => {
          const p = worldXZ.mul(uvScale);
          const cell = floor(p);
          const f = fract(p).sub(0.5);
          const seedA = gnoise2Node(cell.mul(1.73).add(vec2(seedOff * 5.3, seedOff * 2.9)));
          const seedB = fract(seedA.mul(13.7));
          const age = fract(wetReflUniforms.time.mul(2.3).add(seedA.mul(6.28)));
          const center = vec2(seedA.sub(0.5), seedB.sub(0.5)).mul(0.32);
          const delta = f.sub(center);
          const d = length(delta);
          const rad = age.mul(0.46);
          const band = d.sub(rad);
          const env = float(1.0).sub(smoothstep(0.0, 0.085, abs(band))).mul(float(1.0).sub(age));
          const dir = delta.div(max(d, float(0.025)));
          return dir.mul(sin(band.mul(62.0)).mul(env).mul(0.065));
        };
        rainSlope.assign(dropRing(1.55, 0.0).add(dropRing(2.65, 1.7).mul(0.75)).mul(rainAmt));
      });

      const totSlope = capSlope.add(rainSlope).mul(nearFade);
      nn.assign(normalize(baseN.add(vec3(totSlope.x, 0.0, totSlope.y))));
    });

    const nv = max(dot(nn, v.negate()), 0.0);
    const f = float(F0_WET).add(float(1.0 - F0_WET).mul(pow(float(1.0).sub(nv), 5.0)));
    const k = f.mul(mirror).mul(wetReflUniforms.gain);
    // Skip the march where the mirror would be too faint to see (looking down at a damp film).
    If(k.greaterThan(0.012), () => {
      const r = reflect(v, nn).toVar();
      r.y.assign(max(abs(r.y), 0.02));
      const rf = groundReflectionNode(rel, r);
      const col = min(rf.rgb, vec3(3.0));
      out.assign(vec4(col.mul(k).mul(rf.a), clamp(mirror.mul(rf.a), 0.0, 1.0)));
    });
  });
  return out;
});

/** Camera-relative position helper for materials that have a world position node. */
export const relToCamera = (worldPos: TslVal): TslVal => worldPos.sub(cameraPosition);
