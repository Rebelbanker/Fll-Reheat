import { BackSide, Color, LessEqualDepth, Mesh, SphereGeometry, Vector3 } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  cameraPosition, clamp, dot, float, Fn, int, max, mix, modelViewProjection, normalize, positionLocal, pow, smoothstep, vec4,
} from 'three/tsl';
import { skyLight, type SkyLight } from '../sim/timeOfDay';
import { HDR_GAIN } from './postfx';
import {
  ATMO_BELOW, ATMO_HORIZON, ATMO_SKY_LIGHT, ATMO_SUN_DIR, ATMO_TWILIGHT_DIR, ATMO_SUN_TINT, ATMO_ZENITH, SKY_VIEW_LUT_DATA, SKY_VIEW_LUT_TEX,
  atmoUniforms, evalSkyRadianceNode, syncSkyViewLutHalf,
} from './tsl/atmosphereNodes';
import { texSampleLod } from './tsl/noiseNodes';
import { ANCHOR_SUN_ELEVATION_DEG, fillSkyViewLut, makeSkyPaletteCache, type SkyPaletteRatio } from './skyModel';
import { wxThresholdNode, wxTslUniforms } from './tsl/weatherNodes';
import { farClipZ } from './depthDir';

/** Shared mutable sky/atmosphere colour & sun objects referenced uniformly by sky, sea, fog, clouds, and airframes. */
export const HORIZON = ATMO_HORIZON;
export const ZENITH = ATMO_ZENITH;
export const BELOW = ATMO_BELOW;
export const SUN_TINT = ATMO_SUN_TINT;
export const SUN_DIRECTION = ATMO_SUN_DIR;

// The clear-day colours, and the dull colours the sky tends to under thick cloud and in rain.
const CLEAR_HORIZON = new Color('#b8c6d6');
const CLEAR_ZENITH = new Color('#4d7cb8');
const CLEAR_BELOW = new Color('#8f9eae');
const GREY_HORIZON = new Color('#98a2ae');
const GREY_ZENITH = new Color('#6d7a89');
const GREY_BELOW = new Color('#707c88');
const DARK = new Color('#4b535c');

/** What the sun's height means for the light (see sim/timeOfDay.ts); kept up to date by `setSun`. */
export const SKY_LIGHT: SkyLight = { beam: 1, day: 1, twilight: 0, night: 0, warmth: 0.2 };

// Build C5a: with the physical sky on, the clear-sky colours are the old hand-picked ones scaled by how a physical atmosphere changes them with
// the sun's height (`skyModel.ts`), and the sun's colour is the physical transmittance. Off (`?atmo=painted`): the old tables.
let physicalSky = true;
let sunElevationDeg = ANCHOR_SUN_ELEVATION_DEG;
const paletteFor = makeSkyPaletteCache();
const PHYS_NEUTRAL_SUN = new Color(0.9, 0.94, 0.9);
/** Share of the light the ground of the theatre throws back into the air (set by `SnowGlow`): it whitens the low sky over a snowy country. */
export const SKY_VIEW_ALBEDO = { value: 0.12 };
let lastLutSunDeg = ANCHOR_SUN_ELEVATION_DEG;
let lastLutAltM = 0;
let lastLutAerosol = 1;

/** Switch the physical sky on or off (`?atmo=painted|physical`, the H menu). */
export function setPhysicalSky(on: boolean): void {
  physicalSky = on;
  atmoUniforms.skyMatch.value = on ? 1 : 0;
}

/** Enable or disable visual Earth curvature drop (`?curve=0` disables for A/B debugging). */
export function setPlanetCurvature(on: boolean): void {
  atmoUniforms.curvature.value = on ? 1 : 0;
}

/** Refresh the 128x64 Sky-View LUT in place whenever sun elevation (`>= 0.35°`), altitude (`>= 300 m`), or aerosol changes materially. */
export function updateSkyViewLut(camAltM: number, aerosol = 1, force = false): boolean {
  if (!physicalSky) return false;
  const alt = Math.max(0, camAltM);
  if (
    !force
    && Math.abs(sunElevationDeg - lastLutSunDeg) < 0.35
    && Math.abs(alt - lastLutAltM) < 300
    && Math.abs(aerosol - lastLutAerosol) < 0.1
  ) {
    return false;
  }
  lastLutSunDeg = sunElevationDeg;
  lastLutAltM = alt;
  lastLutAerosol = aerosol;
  fillSkyViewLut(SKY_VIEW_LUT_DATA, sunElevationDeg, alt, aerosol, SKY_VIEW_ALBEDO.value);
  syncSkyViewLutHalf();
  SKY_VIEW_LUT_TEX.needsUpdate = true;
  return true;
}

/** The physical palette for the sun's present height, or null with the physical sky off. */
export function physicalSkyRatio(): SkyPaletteRatio | null {
  return physicalSky ? paletteFor(sunElevationDeg) : null;
}

const scaleBy = (c: Color, r: readonly [number, number, number], out: Color): Color => out.setRGB(c.r * r[0], c.g * r[1], c.b * r[2]);
const PHYS_CLEAR_H = new Color();
const PHYS_CLEAR_Z = new Color();
const PHYS_CLEAR_B = new Color();
const PHYS_GREY_H = new Color();
const PHYS_GREY_Z = new Color();
const PHYS_GREY_B = new Color();

/** The moon: its place, how visible its disc is (0..1), and its light as a share of the sun's (0 by day). */
export const NIGHT_LIGHT = { moonDir: new Vector3(0, -1, 0), sunDir: new Vector3(0, 1, 0), moonUp: 0, beam: 0 };
/**
 * A full moon's light as a share of the sun's. The real figure is 1 to 400,000; the picture's exposure and the night's own sky light are lifted as
 * the eye and a long exposure would, and this keeps moonlit snow about three times as bright as snow in the moon's shadow.
 */
export const MOON_BEAM = 0.05;
const MOON_COLOUR = new Color(0.80, 0.90, 1.0);

/**
 * After dark the moon takes over the scene's one shadow-casting light, so call this right after `setSun`. `strength` is `moonStrength` (0..1).
 * The change is made while the sun's light is long gone and the moon's has not begun, so nothing jumps.
 */
export function setMoon(east: number, north: number, up: number, strength: number): void {
  NIGHT_LIGHT.moonDir.set(east, up, -north).normalize();
  const dark = Math.min(1, Math.max(0, (-6 - sunElevationDeg) / 5));
  NIGHT_LIGHT.moonUp = up > -0.02 ? Math.min(1, Math.max(0, (1 - sunElevationDeg) / 7)) : 0;
  if (sunElevationDeg > -6 || strength <= 0) return;
  SUN_DIRECTION.copy(NIGHT_LIGHT.moonDir);
  NIGHT_LIGHT.beam = MOON_BEAM * strength * dark;
  SKY_LIGHT.beam = NIGHT_LIGHT.beam;
  ATMO_SKY_LIGHT.w = NIGHT_LIGHT.beam;
  atmoUniforms.sunDisc.value = 0;
}

/** Put the sun where the time of day says. `east`, `north`, `up` are the unit direction to it; `elevationDeg` its height. */
export function setSun(east: number, north: number, up: number, elevationDeg: number): void {
  sunElevationDeg = elevationDeg;
  // Three's axes: x east, y up, z south.
  SUN_DIRECTION.set(east, up, -north).normalize();
  NIGHT_LIGHT.sunDir.copy(SUN_DIRECTION);
  ATMO_TWILIGHT_DIR.copy(SUN_DIRECTION);
  NIGHT_LIGHT.beam = 0;
  atmoUniforms.sunDisc.value = 1;
  Object.assign(SKY_LIGHT, skyLight(elevationDeg));
  ATMO_SKY_LIGHT.set(SKY_LIGHT.day, SKY_LIGHT.twilight, SKY_LIGHT.night, SKY_LIGHT.beam);
  atmoUniforms.hdrGain.value = HDR_GAIN.value;
}

/** Update sky sun-aureole intensity when wet air / rain dims the direct sun disc. */
export function updateSkySunStrength(strength: number): void {
  atmoUniforms.sunStrength.value = strength;
}

// What the sky, the haze and the sea's reflection become after dark, and the red of a low sun.
// Two sets: navy while the sky still has some light of its own (it gives dusk and dawn their violet), and nearly grey once it is really night. The
// automatic exposure lifts the dark picture, and the navy set came out as plain bright blue haze and cloud at night. Both sets are equally bright.
const DUSK_HORIZON = new Color('#0f192b');
const DUSK_ZENITH = new Color('#02050b');
const DUSK_BELOW = new Color('#070b14');
const NIGHT_HORIZON = new Color('#151922');
const NIGHT_ZENITH = new Color('#030509');
const NIGHT_BELOW = new Color('#090b10');
const DARK_TMP = new Color();
const TWILIGHT_HORIZON = new Color('#d9906a');
const LOW_SUN = new Color(1.0, 0.5, 0.22);

/**
 * Set the sky, haze and sea-reflection colours for the weather. `overcast` 0 (clear) to 1 (solid cloud), `wet` 0 to 1 (rain nearby),
 * `shade` 0 (this spot is shaded) to 1 (sunlit): shade darkens the haze a little, since the air itself is lit less.
 */
export function applySkyWeather(overcast: number, wet: number, shade = 1): void {
  const ov = Math.min(Math.max(overcast, 0), 1) * 0.85;
  const phys = physicalSkyRatio();
  if (phys) {
    // The clear sky follows the sun's height; the dull grey of a closed sky follows the mean (ambient) light.
    HORIZON.lerpColors(scaleBy(CLEAR_HORIZON, phys.horizon, PHYS_CLEAR_H), scaleBy(GREY_HORIZON, phys.ambient, PHYS_GREY_H), ov);
    ZENITH.lerpColors(scaleBy(CLEAR_ZENITH, phys.zenith, PHYS_CLEAR_Z), scaleBy(GREY_ZENITH, phys.ambient, PHYS_GREY_Z), ov);
    BELOW.lerpColors(scaleBy(CLEAR_BELOW, phys.horizon, PHYS_CLEAR_B), scaleBy(GREY_BELOW, phys.ambient, PHYS_GREY_B), ov);
  } else {
    HORIZON.lerpColors(CLEAR_HORIZON, GREY_HORIZON, ov);
    ZENITH.lerpColors(CLEAR_ZENITH, GREY_ZENITH, ov);
    BELOW.lerpColors(CLEAR_BELOW, GREY_BELOW, ov);
  }
  const dark = Math.min(wet * 0.55 + (1 - shade) * 0.12, 0.6);
  HORIZON.lerp(DARK, dark * 0.7);
  ZENITH.lerp(DARK, dark);
  BELOW.lerp(DARK, dark * 0.7);
  // Under thick cloud the sun is a pale disc, and the light on the sea is white rather than warm.
  if (phys) {
    SUN_TINT.setRGB(phys.sunTint[0], phys.sunTint[1], phys.sunTint[2]).lerp(PHYS_NEUTRAL_SUN, ov);
  } else {
    SUN_TINT.setRGB(1.0 - 0.1 * ov, 0.86 + 0.08 * ov, 0.62 + 0.28 * ov);
  }

  // Time of day on top of the weather: dark after sunset, a red horizon at sunrise and sunset, and sunlight that reddens as the sun lowers.
  const d = SKY_LIGHT.day;
  HORIZON.lerp(DARK_TMP.lerpColors(DUSK_HORIZON, NIGHT_HORIZON, SKY_LIGHT.night), 1 - d);
  ZENITH.lerp(DARK_TMP.lerpColors(DUSK_ZENITH, NIGHT_ZENITH, SKY_LIGHT.night), 1 - d);
  BELOW.lerp(DARK_TMP.lerpColors(DUSK_BELOW, NIGHT_BELOW, SKY_LIGHT.night), 1 - d);
  // The physical horizon is already warm at a low sun, so the painted glow is halved.
  const glow = SKY_LIGHT.twilight * (phys ? 0.19 : 0.38) * (1 - 0.7 * Math.min(Math.max(overcast, 0), 1));
  HORIZON.lerp(TWILIGHT_HORIZON, glow);
  BELOW.lerp(TWILIGHT_HORIZON, glow * 0.4);
  if (!phys) SUN_TINT.lerp(LOW_SUN, SKY_LIGHT.warmth * 0.85);
  if (NIGHT_LIGHT.beam > 0) SUN_TINT.copy(MOON_COLOUR);
  SUN_TINT.multiplyScalar(SKY_LIGHT.beam);

  atmoUniforms.overcast.value = Math.min(Math.max(overcast, 0), 1);
  atmoUniforms.wet.value = Math.min(Math.max(wet, 0), 1);
  atmoUniforms.hdrGain.value = HDR_GAIN.value;
}

/** Physical Hillaire (2020) TSL sky dome mesh (Early-Z tested behind all opaque terrain/props). */
export function makeSky(): Mesh {
  const material = new MeshBasicNodeMaterial({
    side: BackSide,
    depthTest: true,
    depthWrite: false,
    depthFunc: LessEqualDepth,
    fog: false,
  });
  material.vertexNode = Fn(() => {
    const clip = modelViewProjection;
    return vec4(clip.xy, farClipZ(clip.w, 2.5e-7), clip.w);
  })();
  material.colorNode = evalSkyRadianceNode(normalize(positionLocal), cameraPosition.y, float(1.0));
  const sky = new Mesh(new SphereGeometry(100000, 32, 16), material);
  sky.frustumCulled = false;
  sky.renderOrder = 900;
  return sky;
}

/**
 * Lightweight procedural cloud-canopy dome synced to live weather uniforms for PMREM environment map baking,
 * so metallic airframes, canopies, and wet runways reflect both sky gradients and broken cloud decks.
 */
export function makeEnvironmentCloudDome(): Mesh {
  const mat = new MeshBasicNodeMaterial({
    side: BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  mat.fragmentNode = Fn(() => {
    const d = normalize(positionLocal);
    const cov0 = wxTslUniforms.L.element(int(0)).z;
    const cov1 = wxTslUniforms.L.element(int(1)).z;
    const cov = max(cov0, cov1);
    const projUv = d.xz.div(max(d.y, 0.04)).mul(0.28);
    const n = texSampleLod(wxTslUniforms.noiseTex, projUv.mul(0.65), 0.0)
      .r.mul(0.65)
      .add(texSampleLod(wxTslUniforms.noiseTex, projUv.mul(1.75).add(0.31), 0.0).g.mul(0.35));
    const thr = wxThresholdNode(clamp(cov, 0.0, 1.0));
    const dens = smoothstep(thr, thr.add(0.35), n).mul(smoothstep(0.02, 0.14, d.y)).mul(smoothstep(0.0, 0.06, cov));
    const sunLit = float(0.55).add(pow(max(dot(d, normalize(atmoUniforms.sunDir)), 0.0), 3.0).mul(0.65));
    const cloudCol = mix(wxTslUniforms.amb.mul(0.9), wxTslUniforms.tint.mul(1.15), clamp(sunLit.mul(0.6), 0.0, 1.0));
    return vec4(cloudCol, clamp(dens.mul(0.85), 0.0, 0.85));
  })();
  const dome = new Mesh(new SphereGeometry(85000, 24, 12), mat);
  dome.frustumCulled = false;
  return dome;
}
