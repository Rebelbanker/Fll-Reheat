import { BufferAttribute, Color, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3, Vector4 } from 'three';

// Rain: thousands of streaks in a box round the camera. Each streak is a drop seen for a moment while the camera sweeps past it, so its
// length and direction come from how fast the drop moves relative to the camera: nearly straight down when parked, almost level lines
// streaming back past the canopy at jet speed. The drops live in the rain's own frame (carried along by the wind and falling), so the
// pattern never repeats in a way the eye can follow and costs no per-frame work except the camera's position.
//
// Far rain is not drawn as streaks (they would be sub-pixel); it shows up as the haze getting thicker and the sky and ground greyer,
// which the weather rig takes care of.

export const RAIN_COUNT = 9000;
/** Size of the box (m): wide, deep and tall enough that you do not see its edges, small enough that every drop is more than a pixel apart. */
export const RAIN_BOX = new Vector3(80, 60, 80);
/** Fall speed of rain drops, m/s (light rain is slower, downpours up to 9). */
export const RAIN_FALL_MS = 7;
/** How long a drop leaves its mark on the eye, seconds. */
const EXPOSURE_S = 0.03;
const MAX_STREAK_M = 14;

export class Rain {
  readonly mesh: Mesh;
  private material: ShaderMaterial;
  private frac = new Vector3();
  /** Where the rain's lattice sits: the camera's position in the rain's own (moving) frame, wrapped to the box. */
  constructor() {
    const geometry = new InstancedBufferGeometry();
    // Four corners of a streak quad: x 0 = head (leading end), 1 = tail; y -1 / +1 = the two sides.
    geometry.setAttribute('corner', new BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    const seed = new Float32Array(RAIN_COUNT * 4);
    // A fixed scatter (low-discrepancy, so no clumps): three numbers for where, one for whether this drop is used at low intensity.
    for (let i = 0; i < RAIN_COUNT; i++) {
      seed[i * 4] = (i * 0.7548776662466927) % 1;
      seed[i * 4 + 1] = (i * 0.5698402909980532) % 1;
      seed[i * 4 + 2] = (i * 0.6180339887498949 + 0.31) % 1;
      seed[i * 4 + 3] = ((i + 0.5) / RAIN_COUNT);
    }
    // Spread the "used at low intensity" number so the drops that stay are spread over the box, not the first ones.
    for (let i = RAIN_COUNT - 1; i > 0; i--) {
      const j = Math.floor(((i * 0.38196601125) % 1) * (i + 1));
      const t = seed[i * 4 + 3]!;
      seed[i * 4 + 3] = seed[j * 4 + 3]!;
      seed[j * 4 + 3] = t;
    }
    geometry.setAttribute('seed', new InstancedBufferAttribute(seed, 4));
    geometry.instanceCount = RAIN_COUNT;
    this.material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      uniforms: {
        uBox: { value: RAIN_BOX },
        uFrac: { value: this.frac },
        uShift: { value: new Vector3() },
        uVel: { value: new Vector3() },
        uParam: { value: new Vector4(0, 0.001, 0, 0) },
        uColour: { value: new Color(0.78, 0.82, 0.9) },
      },
      vertexShader: /* glsl */ `
        attribute vec2 corner;
        attribute vec4 seed;
        uniform vec3 uBox;
        uniform vec3 uFrac;      // camera position in the rain's frame, wrapped to the box
        uniform vec3 uShift;     // the box is centred this far ahead of the camera
        uniform vec3 uVel;       // velocity of a drop relative to the camera
        uniform vec4 uParam;     // x intensity 0..1, y radians per pixel, z streak exposure (s), w max length (m)
        varying float vAlpha;
        void main() {
          if (seed.w > uParam.x) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; return; }
          vec3 rel = mod(seed.xyz * uBox - uFrac - uShift + 0.5 * uBox, uBox) - 0.5 * uBox + uShift;
          float speed = length(uVel);
          vec3 dir = uVel / max(speed, 0.001);
          float len = min(speed * uParam.z, uParam.w);
          float dist = length(rel);
          vec3 head = rel;
          vec3 tail = rel - dir * len;       // the drop was further back along its path a moment ago
          vec3 side = normalize(cross(dir, rel) + vec3(0.0001));
          float width = max(0.018, dist * uParam.y * 1.1);
          vec3 p = mix(head, tail, corner.x) + side * corner.y * width * 0.5;
          vec4 mv = viewMatrix * vec4(cameraPosition + p, 1.0);
          gl_Position = projectionMatrix * mv;
          // Brighter at the head, fading along the streak; fainter far away and when the drop is thinner than a pixel.
          float thin = clamp(0.018 / max(width, 0.018), 0.35, 1.0);
          vAlpha = (1.0 - 0.8 * corner.x) * thin * (1.0 - smoothstep(25.0, 48.0, dist)) * (0.35 + 0.65 * uParam.x);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColour;
        varying float vAlpha;
        void main() {
          if (vAlpha < 0.01) discard;
          gl_FragColor = vec4(uColour, vAlpha * 0.55);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  /**
   * `camera`: world position (three axes). `wind`: the air's velocity (three axes, m/s). `camVel`: how the camera moves through the world (m/s).
   * `time`: weather clock (s). `intensity` 0..1. `forward`: unit vector the camera looks along (the box is centred a little ahead).
   * `pixelRad`: angle of one screen pixel in radians. `light` 0..1 scales the brightness for a dark sky.
   */
  update(camera: Vector3, wind: Vector3, camVel: Vector3, time: number, intensity: number, forward: Vector3, pixelRad: number, light: number): void {
    this.mesh.visible = intensity > 0.01;
    if (!this.mesh.visible) return;
    // Rain's velocity: carried by the wind, falling. Slower drizzle falls slower.
    const fall = RAIN_FALL_MS * (0.7 + 0.3 * Math.min(intensity * 1.5, 1));
    const rv = new Vector3(wind.x, wind.y - fall, wind.z);
    // Camera in the rain's frame, in double precision, wrapped to the box (so the shader only handles small numbers).
    const wrap = (v: number, b: number) => ((v % b) + b) % b;
    this.frac.set(wrap(camera.x - rv.x * time, RAIN_BOX.x), wrap(camera.y - rv.y * time, RAIN_BOX.y), wrap(camera.z - rv.z * time, RAIN_BOX.z));
    (this.material.uniforms.uShift!.value as Vector3).copy(forward).multiplyScalar(RAIN_BOX.x * 0.3);
    (this.material.uniforms.uVel!.value as Vector3).set(rv.x - camVel.x, rv.y - camVel.y, rv.z - camVel.z);
    (this.material.uniforms.uParam!.value as Vector4).set(Math.min(intensity, 1), pixelRad, EXPOSURE_S, MAX_STREAK_M);
    (this.material.uniforms.uColour!.value as Color).setRGB(0.78 * light, 0.82 * light, 0.9 * light);
  }
}
