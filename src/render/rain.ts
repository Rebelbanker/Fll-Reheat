import { BufferAttribute, Color, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, Vector3, Vector4 } from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, clamp, cross, float, Fn, fract, If, length, mix, mod, modelViewMatrix, normalize, positionGeometry, smoothstep, uniform,
  varying, vec2, vec3, vec4, cameraProjectionMatrix,
} from 'three/tsl';

// Rain: thousands of streaks in a box round the camera. Each streak is a drop seen for a moment while the camera sweeps past it, so its
// length and direction come from how fast the drop moves relative to the camera: nearly straight down when parked, almost level lines
// streaming back past the canopy at jet speed.

export const RAIN_COUNT = 9000;
export const RAIN_BOX = new Vector3(80, 60, 80);
export const RAIN_FALL_MS = 7;
const EXPOSURE_S = 0.03;
const MAX_STREAK_M = 14;

export class Rain {
  readonly mesh: Mesh;
  private material: MeshBasicNodeMaterial;
  private frac = new Vector3();
  private uBox = uniform(RAIN_BOX);
  private uFrac = uniform(this.frac);
  private uShift = uniform(new Vector3());
  private uVel = uniform(new Vector3());
  private uParam = uniform(new Vector4(0, 0.001, 0, 0));
  private uWisp = uniform(0);
  private uSnow = uniform(0);
  private uColour = uniform(new Color(0.78, 0.82, 0.9));

  constructor() {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0]), 3));
    geometry.setAttribute('corner', new BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);

    const seed = new Float32Array(RAIN_COUNT * 4);
    for (let i = 0; i < RAIN_COUNT; i++) {
      seed[i * 4] = (i * 0.7548776662466927) % 1;
      seed[i * 4 + 1] = (i * 0.5698402909980532) % 1;
      seed[i * 4 + 2] = (i * 0.6180339887498949 + 0.31) % 1;
      seed[i * 4 + 3] = (i + 0.5) / RAIN_COUNT;
    }
    for (let i = RAIN_COUNT - 1; i > 0; i--) {
      const j = Math.floor(((i * 0.38196601125) % 1) * (i + 1));
      const t = seed[i * 4 + 3]!;
      seed[i * 4 + 3] = seed[j * 4 + 3]!;
      seed[j * 4 + 3] = t;
    }
    geometry.setAttribute('seed', new InstancedBufferAttribute(seed, 4));
    geometry.instanceCount = RAIN_COUNT;

    const corner = attribute('corner', 'vec2');
    const seedAttr = attribute('seed', 'vec4');
    const vAlpha = varying(float(0.0), 'vRainAlpha');

    const vCorner = varying(corner, 'vRainCorner');
    // A snowflake is a soft feather-edged flake, a raindrop a crisp thin streak.
    const spot = float(1.0).sub(smoothstep(0.08, 1.0, length(vec2(vCorner.x.mul(2.0).sub(1.0), vCorner.y))));

    const vertNode = Fn(() => {
      const clipOut = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      const alphaOut = float(0.0).toVar();
      If(seedAttr.w.lessThanEqual(this.uParam.x), () => {
        const rel = mod(seedAttr.xyz.mul(this.uBox).sub(this.uFrac).sub(this.uShift).add(this.uBox.mul(0.5)), this.uBox)
          .sub(this.uBox.mul(0.5))
          .add(this.uShift);
        const speed = length(this.uVel);
        const dir = this.uVel.div(speed.max(0.001));
        const rawLen = speed.mul(this.uParam.z).min(this.uParam.w);
        const flakeVar = mix(float(0.48), float(1.15), fract(seedAttr.w.mul(23.7)));
        // Parked snow forms delicate drifting flakes rather than large bright disks; at jet speed flakes stream cleanly
        const snowSlow = float(1.0).sub(smoothstep(12.0, 55.0, speed));
        const len = mix(rawLen, rawLen.mul(0.18).max(0.024).mul(flakeVar), this.uSnow.mul(snowSlow));
        const dist = length(rel);
        const head = rel;
        const tail = rel.sub(dir.mul(len));
        const side = normalize(cross(dir, rel).add(vec3(0.0001)));
        const width = dist
          .mul(this.uParam.y)
          .mul(float(1.1).add(this.uWisp.mul(0.85)).add(this.uSnow.mul(0.85)))
          .mul(mix(float(1.0), flakeVar, this.uSnow))
          .max(mix(float(0.018), float(0.022), this.uSnow))
          .toVar();
        const p = mix(head, tail, corner.x).add(side.mul(corner.y).mul(width).mul(0.5));
        const mv = modelViewMatrix.mul(vec4(cameraPosition.add(p), 1.0));
        clipOut.assign(cameraProjectionMatrix.mul(mv));
        const thin = clamp(float(0.018).div(width.max(0.018)), 0.35, 1.0);
        const nearFade = smoothstep(2.2, 8.5, dist);
        const snowAlphaFade = mix(float(1.0), mix(float(0.55), float(1.0), flakeVar).mul(nearFade), this.uSnow);
        alphaOut.assign(
          float(1.0).sub(corner.x.mul(mix(float(0.8), float(0.45), this.uSnow)))
            .mul(mix(mix(thin, float(0.65), this.uWisp), float(0.56), this.uSnow))
            .mul(snowAlphaFade)
            .mul(float(1.0).sub(smoothstep(25.0, 48.0, dist)))
            .mul(float(0.35).add(this.uParam.x.mul(0.65))),
        );
      });
      vAlpha.assign(alphaOut);
      return clipOut;
    })();

    this.material = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      vertexNode: vertNode,
      colorNode: this.uColour as never,
      opacityNode: vAlpha.mul(mix(float(1.0), spot, this.uSnow)).mul(mix(mix(float(0.55), float(0.72), this.uSnow), float(0.20), this.uWisp)),
      alphaTest: 0.005,
    });
    // Keep corner/positionGeometry referenced cleanly
    void positionGeometry;

    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  update(
    camera: Vector3,
    wind: Vector3,
    camVel: Vector3,
    time: number,
    intensity: number,
    forward: Vector3,
    pixelRad: number,
    light: number,
    wisp = 0,
    snowFrac = 0,
  ): void {
    const sf = Math.max(0, Math.min(1, snowFrac)) * (1 - Math.min(1, wisp) * 0.75);
    // Snow falls slowly, so the same fall of water fills the air with far more flakes than drops.
    const active = Math.min(1, Math.max(intensity * (1 + 1.2 * sf), wisp * 0.68));
    this.mesh.visible = active > 0.01;
    if (!this.mesh.visible) return;
    const fallBase = RAIN_FALL_MS * (0.7 + 0.3 * Math.min(intensity * 1.5, 1));
    const fall = fallBase * (1 - 0.74 * sf);
    const rv = new Vector3(wind.x, wind.y - fall * (1 - Math.min(1, wisp) * 0.75), wind.z);
    const wrap = (v: number, b: number) => ((v % b) + b) % b;
    this.frac.set(wrap(camera.x - rv.x * time, RAIN_BOX.x), wrap(camera.y - rv.y * time, RAIN_BOX.y), wrap(camera.z - rv.z * time, RAIN_BOX.z));
    this.uShift.value.copy(forward).multiplyScalar(RAIN_BOX.x * 0.3);
    this.uVel.value.set(rv.x - camVel.x, rv.y - camVel.y, rv.z - camVel.z);
    this.uParam.value.set(active, pixelRad, EXPOSURE_S, MAX_STREAK_M);
    this.uWisp.value = Math.max(0, Math.min(1, wisp));
    this.uSnow.value = sf;
    const bright = Math.min(1.05, Math.max(0.20, light * (0.85 + wisp * 0.20)));
    const rTint = 0.78 + sf * 0.17;
    const gTint = 0.82 + sf * 0.15;
    const bTint = 0.90 + sf * 0.10;
    this.uColour.value.setRGB(rTint * bright, gTint * bright, bTint * bright);
  }
}
