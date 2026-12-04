import { HDR_GAIN } from './postfx';
import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, Vector3, Vector4 } from 'three';
import { skyLight, type SkyLight } from '../sim/timeOfDay';

/** Haze colour at the horizon; the scene fog uses the same colour so land fades into the sky. */
export const HORIZON = new Color('#b8c6d6');
export const ZENITH = new Color('#4d7cb8');
const SEA_HAZE = new Color('#8f9eae');

// The clear-day colours, and the dull colours the sky tends to under thick cloud and in rain. `applySkyWeather` blends the shared colours
// above (the sky, the sea's reflection and the fog all point at the same objects) between the two every frame.
const CLEAR_HORIZON = new Color('#b8c6d6');
const CLEAR_ZENITH = new Color('#4d7cb8');
const CLEAR_BELOW = new Color('#8f9eae');
const GREY_HORIZON = new Color('#98a2ae');
const GREY_ZENITH = new Color('#6d7a89');
const GREY_BELOW = new Color('#707c88');
const DARK = new Color('#4b535c');

/** Colour of direct sunlight (also used for the glow round the sun and for the sun's glitter on the sea). */
export const SUN_TINT = new Color(1.0, 0.86, 0.62);

/**
 * Direction towards the sun (three axes). One shared object that everything holds on to, so it is changed in place by `setSun` (never replaced).
 * It starts as the low afternoon sun in the south-west the game always had.
 */
export const SUN_DIRECTION = new Vector3(-0.55, 0.42, 0.72).normalize();

/** What the sun's height means for the light (see sim/timeOfDay.ts); kept up to date by `setSun`. */
export const SKY_LIGHT: SkyLight = { beam: 1, day: 1, twilight: 0, night: 0, warmth: 0.2 };
/** The same values for the sky shader: x day, y twilight, z night, w beam. */
const skyLightUniform = new Vector4(1, 0, 0, 1);

/** Put the sun where the time of day says. `east`, `north`, `up` are the unit direction to it; `elevationDeg` its height. */
export function setSun(east: number, north: number, up: number, elevationDeg: number): void {
  // Three's axes: x east, y up, z south.
  SUN_DIRECTION.set(east, up, -north).normalize();
  Object.assign(SKY_LIGHT, skyLight(elevationDeg));
  skyLightUniform.set(SKY_LIGHT.day, SKY_LIGHT.twilight, SKY_LIGHT.night, SKY_LIGHT.beam);
}

// What the sky, the haze and the sea's reflection become after dark, and the red of a low sun.
const NIGHT_HORIZON = new Color('#0f192b');
const NIGHT_ZENITH = new Color('#02050b');
const NIGHT_BELOW = new Color('#070b14');
const TWILIGHT_HORIZON = new Color('#d9906a');
const LOW_SUN = new Color(1.0, 0.5, 0.22);

/**
 * Set the sky, haze and sea-reflection colours for the weather. `overcast` 0 (clear) to 1 (solid cloud), `wet` 0 to 1 (rain nearby),
 * `shade` 0 (this spot is shaded) to 1 (sunlit): shade darkens the haze a little, since the air itself is lit less.
 */
export function applySkyWeather(overcast: number, wet: number, shade = 1): void {
  const ov = Math.min(Math.max(overcast, 0), 1) * 0.85;
  HORIZON.lerpColors(CLEAR_HORIZON, GREY_HORIZON, ov);
  ZENITH.lerpColors(CLEAR_ZENITH, GREY_ZENITH, ov);
  SEA_HAZE.lerpColors(CLEAR_BELOW, GREY_BELOW, ov);
  const dark = Math.min(wet * 0.55 + (1 - shade) * 0.12, 0.6);
  HORIZON.lerp(DARK, dark * 0.7);
  ZENITH.lerp(DARK, dark);
  SEA_HAZE.lerp(DARK, dark * 0.7);
  // Under thick cloud the sun is a pale disc, and the light on the sea is white rather than warm.
  SUN_TINT.setRGB(1.0 - 0.1 * ov, 0.86 + 0.08 * ov, 0.62 + 0.28 * ov);

  // Time of day on top of the weather: dark after sunset, a red horizon at sunrise and sunset, and sunlight that reddens as the sun lowers
  // and goes out when it is below the horizon. Cloud hides the red glow.
  const d = SKY_LIGHT.day;
  HORIZON.lerp(NIGHT_HORIZON, 1 - d);
  ZENITH.lerp(NIGHT_ZENITH, 1 - d);
  SEA_HAZE.lerp(NIGHT_BELOW, 1 - d);
  const glow = SKY_LIGHT.twilight * 0.38 * (1 - 0.7 * Math.min(Math.max(overcast, 0), 1));
  HORIZON.lerp(TWILIGHT_HORIZON, glow);
  SEA_HAZE.lerp(TWILIGHT_HORIZON, glow * 0.4);
  SUN_TINT.lerp(LOW_SUN, SKY_LIGHT.warmth * 0.85);
  SUN_TINT.multiplyScalar(SKY_LIGHT.beam);
}

export function makeSky(): Mesh {
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      horizon: { value: HORIZON },
      zenith: { value: ZENITH },
      below: { value: SEA_HAZE },
      sunDir: { value: SUN_DIRECTION },
      sunStrength: { value: 1 },
      hdrGain: HDR_GAIN,
      sunTint: { value: SUN_TINT },
      skyLight: { value: skyLightUniform },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 horizon; uniform vec3 zenith; uniform vec3 below; uniform vec3 sunDir; uniform float sunStrength; uniform float hdrGain;
      uniform vec3 sunTint; uniform vec4 skyLight; // skyLight: x day, y twilight, z night, w sun beam
      varying vec3 vDir;
      float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
      float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vnoise2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      // Wispy high-altitude Arctic cirrus ice streaks (~10 km ceiling, gently domain-warped)
      float cirrus(vec3 d) {
        if (d.y < 0.03) return 0.0;
        vec2 uv = d.xz / (d.y + 0.18) * 1.45;
        vec2 warp = vec2(vnoise2(uv * 1.4 + 3.1), vnoise2(uv * 1.4 + vec2(9.2, 5.7))) - 0.5;
        vec2 p = uv * vec2(1.8, 0.55) + warp * 0.85;
        float f = 0.55 * vnoise2(p * 2.2) + 0.30 * vnoise2(p * 4.9 + 4.3) + 0.15 * vnoise2(p * 10.4 + 1.7);
        float wisp = smoothstep(0.56, 0.86, f) * smoothstep(0.03, 0.20, d.y) * (1.0 - smoothstep(0.68, 0.96, d.y));
        return wisp;
      }
      // Stars: a point in a few of the cells of a fine 3D grid laid over the sky, each with its own brightness.
      float stars(vec3 d) {
        vec3 p = d * 220.0;
        vec3 id = floor(p);
        float on = step(0.985, hash13(id));
        float mag = 0.3 + 0.7 * hash13(id + 11.7);
        return on * mag * smoothstep(0.32, 0.0, length(fract(p) - 0.5));
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        // Richer physical Rayleigh gradient: deeper Arctic cobalt zenith, luminous airglow band right at the horizon.
        vec3 col = mix(horizon, zenith, pow(clamp(h * 1.18, 0.0, 1.0), 0.50));
        float horizonGlow = exp(-abs(h) * 13.0) * 0.16 * skyLight.x;
        col += horizon * horizonGlow;
        col = mix(col, below, smoothstep(0.0, -0.12, h));
        // Sunrise/sunset Rayleigh-Mie horizon band strongest toward the sun + subtle anti-solar Belt of Venus twilight arch.
        vec2 hv = d.xz / max(length(d.xz), 1e-4);
        vec2 sv = sunDir.xz / max(length(sunDir.xz), 1e-4);
        float sunAz = dot(hv, sv);
        float toSun = pow(max(sunAz, 0.0), 2.1);
        float antiSun = pow(max(-sunAz, 0.0), 1.6);
        col += vec3(1.0, 0.44, 0.17) * skyLight.y * toSun * exp(-max(h, 0.0) * 5.4) * 0.68 * smoothstep(-0.1, 0.0, h);
        // Belt of Venus: warm dusty-rose band hovering above Earth's blue shadow opposite a low sun
        float venusBand = exp(-pow((h - 0.085) * 14.0, 2.0)) * antiSun * skyLight.y * 0.24;
        col += vec3(0.86, 0.48, 0.56) * venusBand;
        // High-altitude Arctic cirrus filaments catching golden sunlight or pale polar light
        float cir = cirrus(d) * (0.35 + 0.65 * sunStrength) * (0.25 + 0.75 * skyLight.x);
        if (cir > 0.002) {
          float sFwd = max(dot(d, normalize(sunDir)), 0.0);
          vec3 cirCol = mix(horizon * 1.12, vec3(1.0, 0.95, 0.88) * (0.72 + 0.45 * sunTint), 0.55 + 0.35 * pow(sFwd, 3.0));
          cirCol = mix(cirCol, vec3(1.0, 0.56, 0.32), skyLight.y * 0.65);
          col = mix(col, cirCol, clamp(cir * 0.42, 0.0, 0.42));
        }
        // Dual-lobe Mie forward-scattering solar aureole + crisp solar disc.
        float s = max(dot(d, normalize(sunDir)), 0.0);
        float mieBroad = pow(s, 5.0) * 0.14 * exp(-max(h, 0.0) * 2.4);
        float mieTight = pow(s, 28.0) * 0.28;
        float sunDisc = pow(s, 780.0) * 2.05 * hdrGain;
        col += sunTint * (mieBroad + mieTight + sunDisc) * sunStrength;
        col += vec3(0.85, 0.9, 1.0) * stars(d) * skyLight.z * smoothstep(0.0, 0.12, h) * 2.0;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new Mesh(new SphereGeometry(100000, 32, 16), material);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}
