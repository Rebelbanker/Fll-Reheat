import { cameraPosition, clamp, float, Fn, If, max, min, normalize, pow, reflect, abs, dot, uniform, vec3, vec4 } from 'three/tsl';
import { groundReflectionNode, seaReflUniforms } from './seaReflection';
import type { TslVal } from './tsl/noiseNodes';

// Wet-ground reflections (Build G3).
//
// Wet runways, puddles on the terrain and wet roads mirror what is above them: the sky and cloud, the lights, aircraft, buildings and hills.
// It is the sea's trick (seaReflection.ts): each wet pixel sends its mirror ray through LAST frame's picture and takes the colour it finds.
// The strength is a Fresnel term, so a wet surface is nearly a mirror at a low angle (an approach to a wet runway, a low pass over puddles)
// and only a faint sheen from straight above, as in life. Rain has to have wetted the surface first (the weather's wetness, which is how
// the existing puddles and darkening are driven), and the amount of mirror comes from each surface's own puddle or wetness mask.

/** `on` 1 for wet-ground reflections, 0 for off (`?wetrefl=0`); `gain` scales their strength. */
export const wetReflUniforms = {
  on: uniform(1),
  gain: uniform(1),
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
    const nn = normalize(n);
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
