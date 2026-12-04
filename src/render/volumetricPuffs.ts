import {
  AdditiveBlending, BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, NormalBlending, PlaneGeometry, ShaderMaterial,
  Vector3,
} from 'three';
import type { VelocityPuffEmitter } from './explosionFx';
import { HDR_GAIN } from './postfx';
import { HORIZON, SUN_DIRECTION, SUN_TINT, ZENITH } from './sky';

// Documentary / DCS-style instanced volumetric pyroclastic billows, 3D-sunlit smoke clouds, and ballistic spark streaks.
// Zero external textures: procedural multi-octave cauliflower fBM + finite-difference 3D normals + black-body cooling.

const PUFF_VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec3 aVel;
attribute vec4 aTiming; // x: birthS, y: lifeS, z: size0M, w: growRate
attribute vec4 aVisual; // x: shade (0=soot..1=white), y: temp0, z: coolRate, w: seed

uniform float uNow;

varying float vAlpha;
varying float vShade;
varying float vTemp;
varying float vAge;
varying float vRot;
varying float vSeed;
varying float vDist;
varying float vWaterFade;
varying vec2 vUv;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying vec3 vCamFwd;
varying vec3 vViewDir;

void main() {
  float birth = aTiming.x;
  float life = aTiming.y;
  float size0 = aTiming.z;
  float age = uNow - birth;
  if (age < 0.0 || age > life || size0 <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }

  float k = clamp(age / life, 0.0, 1.0);
  float fadeIn = smoothstep(0.0, 0.06, k + 0.015);
  float fadeOut = pow(1.0 - k, 1.65);
  vAlpha = fadeIn * fadeOut;
  vShade = aVisual.x;
  vTemp = aVisual.y * exp(-k * aVisual.z);
  vAge = k;
  vRot = aVisual.w * 6.2831853 + k * 0.95;
  vSeed = aVisual.w * 53.7;
  vUv = uv;

  // Buoyancy & drag deceleration
  float driftT = age * (1.0 - 0.42 * k);
  vec3 center = aPos + aVel * driftT;
  float size = size0 * (1.0 + aTiming.w * pow(k, 0.72));

  // Extract world-space camera basis from viewMatrix (columns are world basis of camera)
  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 camFwd = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);

  float cr = cos(vRot);
  float sr = sin(vRot);
  vec2 corner = position.xy; // [-0.5 .. 0.5]
  vec2 rotCorner = vec2(corner.x * cr - corner.y * sr, corner.x * sr + corner.y * cr);
  vec3 worldPos = center + (camRight * rotCorner.x + camUp * rotCorner.y) * size;

  vec4 mv = viewMatrix * vec4(worldPos, 1.0);
  float dist = max(-mv.z, 0.1);
  // Soft fade near camera & soft ocean contact above sea level (no hard flat plane cut!)
  float nearFade = smoothstep(2.5, 13.0, dist);
  vWaterFade = smoothstep(-1.8, 1.4, worldPos.y);
  vAlpha *= nearFade;
  vDist = dist;

  vCamRight = camRight;
  vCamUp = camUp;
  vCamFwd = camFwd;
  vViewDir = normalize(worldPos - cameraPosition);

  gl_Position = projectionMatrix * mv;
}`;

const PUFF_FRAG = /* glsl */ `
uniform float uFlashOnly;
uniform float uHdrGain;
uniform vec3 uSunDir;
uniform vec3 uSunTint;
uniform vec3 uHorizon;
uniform vec3 uZenith;

varying float vAlpha;
varying float vShade;
varying float vTemp;
varying float vAge;
varying float vRot;
varying float vSeed;
varying float vDist;
varying float vWaterFade;
varying vec2 vUv;
varying vec3 vCamRight;
varying vec3 vCamUp;
varying vec3 vCamFwd;
varying vec3 vViewDir;

float h21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x),
    mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.54;
  for (int i = 0; i < 3; i++) {
    v += a * n2(p);
    p = p * 2.06 + vec2(4.1, 2.3);
    a *= 0.48;
  }
  return v;
}

float billowDensity(vec2 c, out float ridgeOut) {
  float r = length(c) * 2.0;
  if (r >= 1.0) { ridgeOut = 0.0; return 0.0; }
  vec2 p = c * 3.8 + vec2(vSeed, vSeed * 0.61 + vAge * 1.15);
  float n = fbm(p);
  float ridge = 1.0 - abs(2.0 * n - 1.0);
  ridgeOut = ridge;
  float mask = 1.0 - smoothstep(0.14, 0.98, r + (0.50 - n) * 0.44);
  return clamp(mask * (0.68 + 0.48 * ridge), 0.0, 1.0);
}

void main() {
  if (vAlpha <= 0.002) discard;
  vec2 c = vUv - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;

  if (uFlashOnly > 0.5) {
    // Crisp brief optical detonation flash / ember glow
    float r = sqrt(r2);
    float core = exp(-r2 * 5.2);
    float halo = exp(-r2 * 1.8) * 0.42;
    float a = vAlpha * (core + halo) * vWaterFade;
    if (a < 0.003) discard;
    vec3 col = mix(vec3(1.0, 0.42, 0.06), vec3(1.0, 0.97, 0.86), clamp(core * 1.25 + vShade * 0.25, 0.0, 1.0));
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
    gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
    gl_FragColor.rgb *= mix(1.0, uHdrGain * 1.45, clamp(core, 0.0, 1.0));
    gl_FragColor = linearToOutputTexel(gl_FragColor);
    return;
  }

  float ridge = 0.0;
  float dens = billowDensity(c, ridge);
  if (dens <= 0.004) discard;

  // Finite-difference billow gradient -> genuine 3D world-space normal aligned with uSunDir
  float eps = 0.045;
  float rTmp = 0.0;
  float dx = billowDensity(c + vec2(eps, 0.0), rTmp) - dens;
  float dy = billowDensity(c + vec2(0.0, eps), rTmp) - dens;
  float cr = cos(vRot), sr = sin(vRot);
  vec2 gradLocal = vec2(-dx, -dy) * 7.5;
  vec2 gradWorld2 = vec2(gradLocal.x * cr - gradLocal.y * sr, gradLocal.x * sr + gradLocal.y * cr);
  vec3 N = normalize(vCamRight * gradWorld2.x + vCamUp * gradWorld2.y + vCamFwd * 0.72);

  float sunFacing = clamp(dot(N, uSunDir) * 0.55 + 0.45, 0.0, 1.0);
  float sunElev = clamp(uSunDir.y * 2.2 + 0.28, 0.08, 1.0);
  // Forward-scattered backlit silver lining when sun is behind the smoke
  float cosSunView = clamp(dot(vViewDir, uSunDir), 0.0, 1.0);
  float silverLining = pow(cosSunView, 4.0) * (1.0 - dens * 0.55) * 0.52 * sunElev;

  // Darken outer smoke shell into hydrocarbon soot when hot fireball is burning inside
  float sootMix = clamp(vTemp * 1.65, 0.0, 1.0);
  float effShade = mix(vShade, vShade * 0.16, sootMix);

  vec3 shadowCol = mix(uZenith * 0.42, uHorizon * 0.66, 0.55) * (0.10 + 0.58 * effShade);
  vec3 litCol = mix(uHorizon * 0.96, uSunTint * 1.12, 0.62) * (0.18 + 0.80 * effShade);
  vec3 smokeCol = mix(shadowCol, litCol, sunFacing * sunElev) + uSunTint * silverLining * (0.25 + 0.75 * effShade);

  // Documentary black-body pyroclastic core fissures burning inside dark soot shell
  vec3 fireEmit = vec3(0.0);
  if (vTemp > 0.015) {
    float r = sqrt(r2);
    float fissure = smoothstep(0.18, 0.82, (1.0 - r * 0.75) * 0.58 + ridge * 0.62 - (1.0 - clamp(vTemp, 0.0, 1.0)) * 0.48);
    float heat = clamp(vTemp * (0.62 + 0.58 * fissure), 0.0, 1.25);
    vec3 ember = vec3(0.55, 0.04, 0.005);
    vec3 orange = vec3(1.0, 0.24, 0.02);
    vec3 whiteHot = vec3(1.0, 0.90, 0.58);
    vec3 bb = mix(ember, orange, smoothstep(0.08, 0.52, heat));
    bb = mix(bb, whiteHot, smoothstep(0.58, 1.05, heat));
    bb = sRGBTransferEOTF(vec4(bb, 1.0)).rgb;
    float hdr = mix(1.0, uHdrGain * 1.25, smoothstep(0.50, 1.02, heat));
    fireEmit = bb * fissure * hdr * smoothstep(0.02, 0.25, vTemp);
  }

  vec3 col = mix(smokeCol, smokeCol * 0.45 + fireEmit, clamp(vTemp * 1.25, 0.0, 1.0));

  // Soft North Atlantic aerial perspective haze
  float haze = 1.0 - exp(-vDist * 0.000042);
  col = mix(col, uHorizon, haze * 0.76 * (1.0 - clamp(vTemp * 0.9, 0.0, 0.85)));

  float alpha = vAlpha * vWaterFade * dens * mix(0.68, 0.92, sootMix);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
  gl_FragColor = linearToOutputTexel(gl_FragColor);
}`;

export class VolumetricPuffPool implements VelocityPuffEmitter {
  readonly mesh: InstancedMesh;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly timing: Float32Array;
  private readonly visual: Float32Array;
  private readonly posAttr: InstancedBufferAttribute;
  private readonly velAttr: InstancedBufferAttribute;
  private readonly timingAttr: InstancedBufferAttribute;
  private readonly visualAttr: InstancedBufferAttribute;
  private readonly mat: ShaderMaterial;
  private next = 0;
  private dirty = false;

  constructor(private readonly max: number, flashOnly = false, renderOrder = 11) {
    const geo: BufferGeometry = new PlaneGeometry(1, 1);
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.timing = new Float32Array(max * 4);
    this.visual = new Float32Array(max * 4);
    for (let i = 0; i < max; i++) {
      this.timing[i * 4] = -1e9;
      this.timing[i * 4 + 1] = 1;
    }
    this.posAttr = new InstancedBufferAttribute(this.pos, 3);
    this.velAttr = new InstancedBufferAttribute(this.vel, 3);
    this.timingAttr = new InstancedBufferAttribute(this.timing, 4);
    this.visualAttr = new InstancedBufferAttribute(this.visual, 4);
    this.posAttr.setUsage(DynamicDrawUsage);
    this.velAttr.setUsage(DynamicDrawUsage);
    this.timingAttr.setUsage(DynamicDrawUsage);
    this.visualAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('aPos', this.posAttr);
    geo.setAttribute('aVel', this.velAttr);
    geo.setAttribute('aTiming', this.timingAttr);
    geo.setAttribute('aVisual', this.visualAttr);

    this.mat = new ShaderMaterial({
      vertexShader: PUFF_VERT,
      fragmentShader: PUFF_FRAG,
      transparent: true,
      depthWrite: false,
      blending: flashOnly ? AdditiveBlending : NormalBlending,
      uniforms: {
        uNow: { value: 0 },
        uFlashOnly: { value: flashOnly ? 1 : 0 },
        uHdrGain: HDR_GAIN,
        uSunDir: { value: SUN_DIRECTION },
        uSunTint: { value: SUN_TINT },
        uHorizon: { value: HORIZON },
        uZenith: { value: ZENITH },
      },
    });
    this.mesh = new InstancedMesh(geo, this.mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    const identity = new Matrix4();
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Add a standard 3D-sunlit smoke or vapour billow (compatible with VelocityPuffEmitter). */
  add(p: Vector3, now: number, life: number, size: number, shade: number, vx = 0, vy = 0, vz = 0): void {
    this.addPyro(p, now, life, size, shade, 0, 1, 2.5, vx, vy, vz);
  }

  /** Add a cooling pyroclastic soot-and-fire billow with physical black-body temperature decay. */
  addPyro(
    p: Vector3,
    now: number,
    life: number,
    size: number,
    shade: number,
    temp0: number,
    coolRate: number,
    growRate: number,
    vx = 0,
    vy = 0,
    vz = 0,
  ): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.timing[i * 4] = now;
    this.timing[i * 4 + 1] = Math.max(0.05, life);
    this.timing[i * 4 + 2] = size;
    this.timing[i * 4 + 3] = growRate;
    this.visual[i * 4] = shade;
    this.visual[i * 4 + 1] = temp0;
    this.visual[i * 4 + 2] = coolRate;
    this.visual[i * 4 + 3] = (i * 0.61803398875 + Math.abs(now * 0.173)) % 1;
    this.dirty = true;
  }

  update(now: number): void {
    this.mat.uniforms.uNow!.value = now;
    if (!this.dirty) return;
    this.posAttr.needsUpdate = true;
    this.velAttr.needsUpdate = true;
    this.timingAttr.needsUpdate = true;
    this.visualAttr.needsUpdate = true;
    this.dirty = false;
  }

  get shaderSource(): string {
    return PUFF_FRAG;
  }
}

// ---- Velocity-Stretched Ballistic Shrapnel / Incandescent Spark Streaks ----

const SPARK_VERT = /* glsl */ `
attribute vec3 aPos;
attribute vec3 aVel;
attribute vec4 aTiming; // x: birthS, y: lifeS, z: widthM, w: lengthScale

uniform float uNow;

varying float vAlpha;
varying float vAge;
varying vec2 vUv;

void main() {
  float age = uNow - aTiming.x;
  float life = aTiming.y;
  if (age < 0.0 || age > life || aTiming.z <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }
  float k = clamp(age / life, 0.0, 1.0);
  vAge = k;
  vAlpha = (1.0 - k) * (1.0 - k);
  vUv = uv;

  // Ballistic arc with air drag + gravity
  float dragT = age * (1.0 - 0.35 * k);
  vec3 pos = aPos + aVel * dragT + vec3(0.0, -4.9 * age * age, 0.0);
  vec3 curVel = aVel * (1.0 - 0.7 * k) + vec3(0.0, -9.81 * age, 0.0);
  float spd = max(length(curVel), 1.0);
  vec3 dir = curVel / spd;

  vec3 toCam = normalize(cameraPosition - pos);
  vec3 side = normalize(cross(dir, toCam));
  if (length(side) < 0.001) side = vec3(1.0, 0.0, 0.0);

  float streakLen = max(aTiming.z * 2.5, spd * 0.032 * aTiming.w * (1.0 - 0.45 * k));
  vec3 worldPos = pos + side * (position.x * aTiming.z) + dir * (position.y * streakLen);
  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
}`;

const SPARK_FRAG = /* glsl */ `
uniform float uHdrGain;
varying float vAlpha;
varying float vAge;
varying vec2 vUv;

void main() {
  if (vAlpha <= 0.003) discard;
  float across = abs(vUv.x - 0.5) * 2.0;
  float along = vUv.y; // 0 tail -> 1 hot head
  float mask = exp(-across * across * 6.0) * smoothstep(0.0, 0.85, along) * (1.0 - smoothstep(0.88, 1.0, along));
  if (mask <= 0.004) discard;
  vec3 col = mix(vec3(1.0, 0.25, 0.03), vec3(1.0, 0.94, 0.72), clamp((1.0 - vAge) * 0.8 + along * 0.35, 0.0, 1.0));
  gl_FragColor = vec4(col, clamp(vAlpha * mask, 0.0, 1.0));
  gl_FragColor.rgb = sRGBTransferEOTF(vec4(gl_FragColor.rgb, 1.0)).rgb;
  gl_FragColor.rgb *= mix(1.0, uHdrGain * 1.4, (1.0 - vAge) * along);
  gl_FragColor = linearToOutputTexel(gl_FragColor);
}`;

export class SparkStreakPool {
  readonly mesh: InstancedMesh;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly timing: Float32Array;
  private readonly posAttr: InstancedBufferAttribute;
  private readonly velAttr: InstancedBufferAttribute;
  private readonly timingAttr: InstancedBufferAttribute;
  private readonly mat: ShaderMaterial;
  private next = 0;
  private dirty = false;

  constructor(private readonly max = 720, renderOrder = 13) {
    const geo = new PlaneGeometry(1, 1);
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.timing = new Float32Array(max * 4);
    for (let i = 0; i < max; i++) this.timing[i * 4] = -1e9;
    this.posAttr = new InstancedBufferAttribute(this.pos, 3);
    this.velAttr = new InstancedBufferAttribute(this.vel, 3);
    this.timingAttr = new InstancedBufferAttribute(this.timing, 4);
    this.posAttr.setUsage(DynamicDrawUsage);
    this.velAttr.setUsage(DynamicDrawUsage);
    this.timingAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('aPos', this.posAttr);
    geo.setAttribute('aVel', this.velAttr);
    geo.setAttribute('aTiming', this.timingAttr);

    this.mat = new ShaderMaterial({
      vertexShader: SPARK_VERT,
      fragmentShader: SPARK_FRAG,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: {
        uNow: { value: 0 },
        uHdrGain: HDR_GAIN,
      },
    });
    this.mesh = new InstancedMesh(geo, this.mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    const identity = new Matrix4();
    for (let i = 0; i < max; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  add(p: Vector3, now: number, life: number, widthM: number, lenScale: number, vx: number, vy: number, vz: number): void {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.pos[i * 3] = p.x;
    this.pos[i * 3 + 1] = p.y;
    this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.timing[i * 4] = now;
    this.timing[i * 4 + 1] = Math.max(0.05, life);
    this.timing[i * 4 + 2] = widthM;
    this.timing[i * 4 + 3] = lenScale;
    this.dirty = true;
  }

  update(now: number): void {
    this.mat.uniforms.uNow!.value = now;
    if (!this.dirty) return;
    this.posAttr.needsUpdate = true;
    this.velAttr.needsUpdate = true;
    this.timingAttr.needsUpdate = true;
    this.dirty = false;
  }
}
