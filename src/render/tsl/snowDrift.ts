import { Vector2 } from 'three';
import { clamp, dot, float, log2, max, min, mix, smoothstep, uniform, vec2 } from 'three/tsl';
import { texSampleLod, type TslVal } from './noiseNodes';
import { wxTslUniforms } from './weatherNodes';

// Drifting snow: in a strong dry wind loose snow runs over the ground in long, low streaks. Drawn as part of the ground's own colour, so it
// costs three small picture reads near the aircraft and nothing at all in calm or thawing weather, or on Low.

/** Length of the pattern along and across the wind, km. */
const ALONG_KM = 0.9;
const ACROSS_KM = 0.085;
/** After this many pattern lengths the travel starts again from 0 (the pattern repeats, so nothing is seen of it). */
const WRAP = 512;

export const snowDriftUniforms = {
  /** Unit direction the snow runs towards, x east, y south. */
  dir: uniform(new Vector2(1, 0)),
  /** How far the pattern has run, in pattern lengths. */
  travel: uniform(0),
  /** 0 = none .. 1 = a full snow storm along the ground. */
  amount: uniform(0),
};

/**
 * Call every frame: wind near the ground towards (east, north) in m/s, and the amount from snowPlumeAmount(). The direction follows the wind
 * only in steps of some 10 degrees: the pattern is laid out from the middle of the map, so turning it bit by bit would sweep it sideways.
 */
export function updateSnowDrift(windE: number, windN: number, amount: number, dt: number): void {
  const u = snowDriftUniforms;
  const speed = Math.hypot(windE, windN);
  u.amount.value = speed > 0.5 ? amount : 0;
  if (u.amount.value <= 0) return;
  const x = windE / speed;
  const y = -windN / speed;
  if (u.dir.value.x * x + u.dir.value.y * y < 0.985) u.dir.value.set(x, y);
  u.travel.value = (u.travel.value + (speed * 0.75 * Math.min(Math.max(dt, 0), 0.5)) / (ALONG_KM * 1000)) % WRAP;
}

/** Share of the ground hidden by running snow, 0..1, at `wKm` (km, x east, y south), `depth` metres from the camera. Call inside `If(amount > 0)`. */
export function snowDriftNode(wKm: TslVal, depth: TslVal, bend: TslVal): TslVal {
  const d = snowDriftUniforms.dir;
  const along = dot(wKm, d);
  // The streaks snake: the ground bends them (bend, 0..1, changes over some 100 m) and slow swirls in the wind push them to and fro.
  const swirl = texSampleLod(wxTslUniforms.noiseTex, wKm.div(1.3).sub(d.mul(snowDriftUniforms.travel)), 1.0).r;
  const across = wKm.y.mul(d.x).sub(wKm.x.mul(d.y)).add(bend.mul(0.03)).add(swirl.mul(0.075));
  // Far away the streaks run together: a blurrier picture, then an even veil.
  const lod = clamp(log2(max(depth.div(260.0), 1.0)), 0.0, 5.0).toVar();
  const at = (scale: number, speed: number, ox: number): TslVal =>
    texSampleLod(wxTslUniforms.noiseTex, vec2(along.div(ALONG_KM).mul(scale).sub(snowDriftUniforms.travel.mul(speed)).add(ox), across.div(ACROSS_KM).mul(scale).add(ox * 1.7)), lod).r;
  // Two sheets, the smaller one faster: they slide over each other, so the streaks form and dissolve as they run. (Whole numbers keep the wrap unseen.)
  const sheet = at(1, 1, 0.13).mul(0.6).add(at(3, 4, 0.57).mul(0.4)).toVar();
  const streak = smoothstep(0.46, 0.72, sheet);
  const amount = min(snowDriftUniforms.amount, 1.0);
  const near = float(1.0).sub(smoothstep(1300.0, 4500.0, depth));
  return mix(float(0.10), streak, near).mul(amount);
}
