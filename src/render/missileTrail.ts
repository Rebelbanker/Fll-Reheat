import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Group, Mesh, NormalBlending, ShaderMaterial, Vector3,
} from 'three';
import { HDR_GAIN } from './postfx';
import { HORIZON, SUN_DIRECTION, SUN_TINT, ZENITH } from './sky';

// Continuous camera-aligned volumetric missile smoke ribbons (zero "string of beads" artifacts).
// Each missile emits a tapered triangle-strip ribbon with turbulent fBM edge breakup, 3D sun lighting,
// backlit silver lining, and warm rocket-throat scatter right behind active solid-rocket motors.

const MAX_NODES = 240;

const TRAIL_VERT = /* glsl */ `
attribute vec3 aDir;
attribute float aSide;
attribute vec4 aParams; // x: birthS, y: lifeS, z: width0M, w: motorOn (0..1)
attribute vec2 aArc;    // x: arcLenM, y: seed

uniform float uNow;
uniform float uHeadArc;
uniform float uGrow;

varying float vAlpha;
varying float vCross;
varying float vArc;
varying float vAge;
varying float vMotor;
varying float vNozzleDist;
varying float vDist;
varying float vSeed;
varying vec3 vSideVec;
varying vec3 vCamFwd;
varying vec3 vViewDir;

void main() {
  float birth = aParams.x;
  float life = max(aParams.y, 0.05);
  float age = max(0.0, uNow - birth);
  float k = clamp(age / life, 0.0, 1.0);

  vAge = k;
  vCross = aSide;
  vArc = aArc.x;
  vSeed = aArc.y;
  vMotor = aParams.w;
  vNozzleDist = max(0.0, uHeadArc - aArc.x);

  // Subtle thermal rise + aerodynamic vortex curl that grows as the plume ages
  float curl = sin(aArc.x * 0.11 + aArc.y * 6.28) * k * 1.45;
  float rise = age * (0.65 + 0.55 * aParams.w) * (1.0 - 0.35 * k);
  vec3 center = position + vec3(curl * 0.55, rise, curl * 0.45);

  vec3 toCam = cameraPosition - center;
  float camDist = max(length(toCam), 1.0);
  vec3 viewDir = toCam / camDist;
  vec3 tangent = normalize(aDir);
  vec3 sideVec = cross(tangent, viewDir);
  float sideLen = length(sideVec);
  sideVec = sideLen > 0.001 ? sideVec / sideLen : vec3(1.0, 0.0, 0.0);

  float halfW = aParams.z * 0.5 * (1.0 + uGrow * pow(k, 0.72));
  vec3 worldPos = center + sideVec * (aSide * halfW);

  vec4 mv = viewMatrix * vec4(worldPos, 1.0);
  vDist = max(-mv.z, 1.0);
  float nearFade = smoothstep(2.0, 10.0, vDist);
  float fadeOut = (age >= life) ? 0.0 : pow(1.0 - k, 1.55);
  float headRamp = smoothstep(0.0, 1.4, vNozzleDist + 0.35);
  vAlpha = fadeOut * nearFade * headRamp;

  vSideVec = sideVec;
  vCamFwd = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
  vViewDir = normalize(worldPos - cameraPosition);

  gl_Position = projectionMatrix * mv;
}`;

const TRAIL_FRAG = /* glsl */ `
uniform float uHdrGain;
uniform vec3 uSunDir;
uniform vec3 uSunTint;
uniform vec3 uHorizon;
uniform vec3 uZenith;

varying float vAlpha;
varying float vCross;
varying float vArc;
varying float vAge;
varying float vMotor;
varying float vNozzleDist;
varying float vDist;
varying float vSeed;
varying vec3 vSideVec;
varying vec3 vCamFwd;
varying vec3 vViewDir;

float h21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 41.23);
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
    p = p * 2.07 + vec2(3.1, 5.7);
    a *= 0.48;
  }
  return v;
}

void main() {
  if (vAlpha <= 0.002) discard;

  float turb = fbm(vec2(vArc * 0.14 + vSeed * 19.0, vCross * 1.45 + vAge * 1.2));
  float fine = fbm(vec2(vArc * 0.38 - vAge * 0.8, vCross * 2.8 + vSeed * 7.0));
  float across = abs(vCross);

  // Soft cylindrical ribbon profile broken up by curling turbulent wisps along edges
  float edge = 1.0 - smoothstep(0.18, 0.98, across + (0.50 - turb) * 0.52);
  float density = edge * (0.65 + 0.55 * fine) * mix(0.28, 1.0, vMotor);
  if (density <= 0.004) discard;

  // Cylindrical 3D surface normal perturbed by turbulence for genuine sunlit/shaded ribbon volume
  vec3 N = normalize(vSideVec * (vCross * 0.82 + (turb - 0.5) * 0.45) + vCamFwd * 0.65);
  float sunFacing = clamp(dot(N, uSunDir) * 0.52 + 0.48, 0.0, 1.0);
  float sunElev = clamp(uSunDir.y * 2.2 + 0.28, 0.08, 1.0);
  float cosSunView = clamp(dot(vViewDir, uSunDir), 0.0, 1.0);
  float silverLining = pow(cosSunView, 4.0) * (1.0 - across * 0.5) * 0.48 * sunElev;

  // Solid-rocket exhaust is bright sunlit pale-grey/white; coasting trail is thinner silver-grey vapor
  float shade = mix(0.74, 0.93, vMotor);
  vec3 shadowCol = mix(uZenith * 0.50, uHorizon * 0.72, 0.55) * shade;
  vec3 litCol = mix(uHorizon * 0.98, uSunTint * 1.12, 0.60) * shade;
  vec3 col = mix(shadowCol, litCol, sunFacing * sunElev) + uSunTint * silverLining;

  // Subtle warm orange rocket-throat scatter illuminating the first ~14 m of smoke behind an active motor
  if (vMotor > 0.4 && vNozzleDist < 15.0) {
    float throatGlow = (1.0 - smoothstep(0.0, 15.0, vNozzleDist)) * (1.0 - smoothstep(0.0, 0.65, across));
    vec3 fireBounce = sRGBTransferEOTF(vec4(1.0, 0.46, 0.12, 1.0)).rgb * uHdrGain * 0.55;
    col += fireBounce * throatGlow;
  }

  float haze = 1.0 - exp(-vDist * 0.000044);
  col = mix(col, uHorizon, haze * 0.74);

  float a = vAlpha * density * mix(0.32, 0.62, vMotor);
  gl_FragColor = vec4(col, clamp(a, 0.0, 0.78));
  gl_FragColor = linearToOutputTexel(gl_FragColor);
}`;

export interface MissileTrailStyle {
  lifeS: number;
  width0M: number;
  growRate: number;
  sampleStepM: number;
  coastCutoffS: number;
}

interface TrailNode {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  birthS: number;
  lifeS: number;
  width0M: number;
  motor: number;
  arcM: number;
}

interface ActiveTrail {
  mesh: Mesh;
  mat: ShaderMaterial;
  nodes: TrailNode[];
  posAttr: BufferAttribute;
  dirAttr: BufferAttribute;
  sideAttr: BufferAttribute;
  paramsAttr: BufferAttribute;
  arcAttr: BufferAttribute;
  headArcM: number;
  seed: number;
  orphanedAtS: number | null;
  maxLifeS: number;
  dirty: boolean;
}

function buildStripIndices(): Uint16Array {
  const idx = new Uint16Array((MAX_NODES - 1) * 6);
  for (let i = 0; i < MAX_NODES - 1; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = (i + 1) * 2;
    const d = (i + 1) * 2 + 1;
    idx[i * 6] = a;
    idx[i * 6 + 1] = c;
    idx[i * 6 + 2] = b;
    idx[i * 6 + 3] = b;
    idx[i * 6 + 4] = c;
    idx[i * 6 + 5] = d;
  }
  return idx;
}

const SHARED_INDICES = buildStripIndices();

export class MissileTrailSystem {
  readonly group = new Group();
  private readonly trails = new Map<string, ActiveTrail>();
  private readonly tmpDir = new Vector3();

  private createTrail(style: MissileTrailStyle): ActiveTrail {
    const vCount = MAX_NODES * 2;
    const geo = new BufferGeometry();
    const posArr = new Float32Array(vCount * 3);
    const dirArr = new Float32Array(vCount * 3);
    const sideArr = new Float32Array(vCount);
    const paramsArr = new Float32Array(vCount * 4);
    const arcArr = new Float32Array(vCount * 2);
    for (let i = 0; i < MAX_NODES; i++) {
      sideArr[i * 2] = -1;
      sideArr[i * 2 + 1] = 1;
    }
    const posAttr = new BufferAttribute(posArr, 3);
    const dirAttr = new BufferAttribute(dirArr, 3);
    const sideAttr = new BufferAttribute(sideArr, 1);
    const paramsAttr = new BufferAttribute(paramsArr, 4);
    const arcAttr = new BufferAttribute(arcArr, 2);
    posAttr.setUsage(DynamicDrawUsage);
    dirAttr.setUsage(DynamicDrawUsage);
    paramsAttr.setUsage(DynamicDrawUsage);
    arcAttr.setUsage(DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aDir', dirAttr);
    geo.setAttribute('aSide', sideAttr);
    geo.setAttribute('aParams', paramsAttr);
    geo.setAttribute('aArc', arcAttr);
    geo.setIndex(new BufferAttribute(SHARED_INDICES, 1));
    geo.setDrawRange(0, 0);

    const mat = new ShaderMaterial({
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: NormalBlending,
      uniforms: {
        uNow: { value: 0 },
        uHeadArc: { value: 0 },
        uGrow: { value: style.growRate },
        uHdrGain: HDR_GAIN,
        uSunDir: { value: SUN_DIRECTION },
        uSunTint: { value: SUN_TINT },
        uHorizon: { value: HORIZON },
        uZenith: { value: ZENITH },
      },
    });
    const mesh = new Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    this.group.add(mesh);

    return {
      mesh,
      mat,
      nodes: [],
      posAttr,
      dirAttr,
      sideAttr,
      paramsAttr,
      arcAttr,
      headArcM: 0,
      seed: Math.random(),
      orphanedAtS: null,
      maxLifeS: style.lifeS,
      dirty: false,
    };
  }

  /** Push or update the head node of a live missile's volumetric ribbon trail. */
  updateMissile(
    id: string,
    nozzlePos: Vector3,
    velThree: Vector3,
    motorOn: boolean,
    flightTimeS: number,
    style: MissileTrailStyle,
    nowS: number,
  ): void {
    if (!motorOn && flightTimeS > style.coastCutoffS && !this.trails.has(id)) return;

    let tr = this.trails.get(id);
    if (!tr) {
      tr = this.createTrail(style);
      this.trails.set(id, tr);
    }
    tr.orphanedAtS = null;
    tr.maxLifeS = Math.max(tr.maxLifeS, style.lifeS);

    if (!motorOn && flightTimeS > style.coastCutoffS) return;

    const lenV = velThree.length();
    if (lenV > 0.1) this.tmpDir.copy(velThree).multiplyScalar(1 / lenV);
    else this.tmpDir.set(0, 0, -1);

    const nodes = tr.nodes;
    const prev = nodes.length > 0 ? nodes[nodes.length - 1]! : null;
    const dist = prev ? Math.hypot(nozzlePos.x - prev.x, nozzlePos.y - prev.y, nozzlePos.z - prev.z) : 999;

    const life = motorOn ? style.lifeS : Math.min(style.lifeS * 0.45, 5.5);
    const width0 = motorOn ? style.width0M : style.width0M * 0.48;
    const motorVal = motorOn ? 1.0 : 0.0;

    if (!prev || dist >= style.sampleStepM) {
      if (prev) tr.headArcM += dist;
      if (nodes.length >= MAX_NODES) nodes.shift();
      nodes.push({
        x: nozzlePos.x,
        y: nozzlePos.y,
        z: nozzlePos.z,
        dx: this.tmpDir.x,
        dy: this.tmpDir.y,
        dz: this.tmpDir.z,
        birthS: nowS,
        lifeS: life,
        width0M: width0,
        motor: motorVal,
        arcM: tr.headArcM,
      });
      tr.dirty = true;
    } else if (nodes.length >= 2) {
      // Continuously slide the head vertex to the exact missile nozzle so there is zero gap behind the rocket plume!
      const head = nodes[nodes.length - 1]!;
      const stepD = Math.hypot(nozzlePos.x - head.x, nozzlePos.y - head.y, nozzlePos.z - head.z);
      tr.headArcM += stepD;
      head.x = nozzlePos.x;
      head.y = nozzlePos.y;
      head.z = nozzlePos.z;
      head.dx = this.tmpDir.x;
      head.dy = this.tmpDir.y;
      head.dz = this.tmpDir.z;
      head.birthS = nowS;
      head.lifeS = life;
      head.width0M = width0;
      head.motor = motorVal;
      head.arcM = tr.headArcM;
      tr.dirty = true;
    }
  }

  /** Mark ended missiles as orphaned so their trails linger and fade naturally before disposal. */
  prune(liveIds: ReadonlySet<string>, nowS: number): void {
    for (const [id, tr] of this.trails) {
      if (!liveIds.has(id) && tr.orphanedAtS === null) {
        tr.orphanedAtS = nowS;
      }
      if (tr.orphanedAtS !== null && nowS - tr.orphanedAtS > tr.maxLifeS + 0.5) {
        this.group.remove(tr.mesh);
        tr.mesh.geometry.dispose();
        tr.mat.dispose();
        this.trails.delete(id);
      }
    }
  }

  /** Upload dirty ribbon vertex buffers and advance shader time. */
  update(nowS: number): void {
    for (const tr of this.trails.values()) {
      tr.mat.uniforms.uNow!.value = nowS;
      tr.mat.uniforms.uHeadArc!.value = tr.headArcM;
      if (!tr.dirty) continue;

      const nodes = tr.nodes;
      const pos = tr.posAttr.array as Float32Array;
      const dir = tr.dirAttr.array as Float32Array;
      const params = tr.paramsAttr.array as Float32Array;
      const arc = tr.arcAttr.array as Float32Array;
      for (let i = 0; i < nodes.length; i++) {
        const nd = nodes[i]!;
        const v0 = i * 2;
        const v1 = v0 + 1;
        pos[v0 * 3] = nd.x; pos[v0 * 3 + 1] = nd.y; pos[v0 * 3 + 2] = nd.z;
        pos[v1 * 3] = nd.x; pos[v1 * 3 + 1] = nd.y; pos[v1 * 3 + 2] = nd.z;

        dir[v0 * 3] = nd.dx; dir[v0 * 3 + 1] = nd.dy; dir[v0 * 3 + 2] = nd.dz;
        dir[v1 * 3] = nd.dx; dir[v1 * 3 + 1] = nd.dy; dir[v1 * 3 + 2] = nd.dz;

        params[v0 * 4] = nd.birthS; params[v0 * 4 + 1] = nd.lifeS; params[v0 * 4 + 2] = nd.width0M; params[v0 * 4 + 3] = nd.motor;
        params[v1 * 4] = nd.birthS; params[v1 * 4 + 1] = nd.lifeS; params[v1 * 4 + 2] = nd.width0M; params[v1 * 4 + 3] = nd.motor;

        arc[v0 * 2] = nd.arcM; arc[v0 * 2 + 1] = tr.seed;
        arc[v1 * 2] = nd.arcM; arc[v1 * 2 + 1] = tr.seed;
      }
      tr.posAttr.needsUpdate = true;
      tr.dirAttr.needsUpdate = true;
      tr.paramsAttr.needsUpdate = true;
      tr.arcAttr.needsUpdate = true;
      tr.mesh.geometry.setDrawRange(0, Math.max(0, nodes.length - 1) * 6);
      tr.dirty = false;
    }
  }

  get shaderSource(): string {
    return TRAIL_FRAG;
  }
}
