import {
  BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Group, Mesh, NormalBlending, Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cameraWorldMatrix, clamp, cross, Discard, dot, exp,
  float, Fn, int, length, max, mix, normalize, positionLocal, pow, select, sin, smoothstep, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import type { SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { fbm2Node, srgbToLinearNode } from './tsl/noiseNodes';

// Continuous camera-aligned volumetric missile smoke ribbons (TSL).

const MAX_NODES = 240;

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
  /** The wind that carries this piece off (drawing axes). */
  wx: number;
  wz: number;
}

interface ActiveTrail {
  mesh: Mesh;
  mat: NodeMaterial;
  uNow: ReturnType<typeof uniform<number>>;
  uHeadArc: ReturnType<typeof uniform<number>>;
  nodes: TrailNode[];
  posAttr: BufferAttribute;
  dirAttr: BufferAttribute;
  sideAttr: BufferAttribute;
  paramsAttr: BufferAttribute;
  arcAttr: BufferAttribute;
  windAttr: BufferAttribute;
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
  wind: SmokeWind | null = null;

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
    const posAttr = new BufferAttribute(posArr, 3).setUsage(DynamicDrawUsage);
    const dirAttr = new BufferAttribute(dirArr, 3).setUsage(DynamicDrawUsage);
    const sideAttr = new BufferAttribute(sideArr, 1);
    const paramsAttr = new BufferAttribute(paramsArr, 4).setUsage(DynamicDrawUsage);
    const arcAttr = new BufferAttribute(arcArr, 2).setUsage(DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aDir', dirAttr);
    geo.setAttribute('aSide', sideAttr);
    geo.setAttribute('aParams', paramsAttr);
    geo.setAttribute('aArc', arcAttr);
    const windAttr = new BufferAttribute(new Float32Array(vCount * 2), 2).setUsage(DynamicDrawUsage);
    geo.setAttribute('aWind', windAttr);
    geo.setIndex(new BufferAttribute(SHARED_INDICES, 1));
    geo.setDrawRange(0, 0);

    const uNow = uniform(0);
    const uHeadArc = uniform(0);
    const uGrow = uniform(style.growRate);

    const aDir = attribute('aDir', 'vec3');
    const aSide = attribute('aSide', 'float');
    const aParams = attribute('aParams', 'vec4');
    const aArc = attribute('aArc', 'vec2');
    const aWind = attribute('aWind', 'vec2');

    const vAlpha = varying(float(0), 'vMslAlpha');
    const vCross = varying(float(0), 'vMslCross');
    const vArc = varying(float(0), 'vMslArc');
    const vAge = varying(float(0), 'vMslAge');
    const vMotor = varying(float(0), 'vMslMotor');
    const vNozzleDist = varying(float(0), 'vMslNoz');
    const vDist = varying(float(0), 'vMslDist');
    const vSeed = varying(float(0), 'vMslSeed');
    const vSideVec = varying(vec3(1, 0, 0), 'vMslSide');
    const vCamFwd = varying(vec3(0, 0, -1), 'vMslCF');
    const vViewDir = varying(vec3(0, 0, -1), 'vMslVD');

    const vertNode = Fn(() => {
      const birth = aParams.x;
      const life = max(aParams.y, 0.05);
      const age = max(0.0, uNow.sub(birth));
      const k = clamp(age.div(life), 0.0, 1.0);

      vAge.assign(k);
      vCross.assign(aSide);
      vArc.assign(aArc.x);
      vSeed.assign(aArc.y);
      vMotor.assign(aParams.w);
      const nozDist = max(0.0, uHeadArc.sub(aArc.x));
      vNozzleDist.assign(nozDist);

      const curl = sin(aArc.x.mul(0.11).add(aArc.y.mul(6.28))).mul(k).mul(1.45);
      const rise = age.mul(float(0.65).add(aParams.w.mul(0.55))).mul(float(1.0).sub(k.mul(0.35)));
      const center = positionLocal.add(vec3(curl.mul(0.55).add(aWind.x.mul(age)), rise, curl.mul(0.45).add(aWind.y.mul(age))));

      const toCam = cameraPosition.sub(center);
      const camDist = max(length(toCam), 1.0);
      const viewDir = toCam.div(camDist);
      const tangent = normalize(aDir);
      const rawSide = cross(tangent, viewDir);
      const sideLen = length(rawSide);
      const sideVec = select(sideLen.greaterThan(0.001), rawSide.div(max(sideLen, 1e-4)), vec3(1.0, 0.0, 0.0));

      const halfW = aParams.z.mul(0.5).mul(float(1.0).add(uGrow.mul(pow(k, 0.72))));
      const worldPos = center.add(sideVec.mul(aSide.mul(halfW)));
      const mv = cameraViewMatrix.mul(vec4(worldPos, 1.0));
      const dist = max(mv.z.negate(), 1.0);
      vDist.assign(dist);

      const nearFade = smoothstep(2.0, 10.0, dist);
      const fadeOut = select(age.greaterThanEqual(life), float(0.0), pow(float(1.0).sub(k), 1.55));
      const headRamp = smoothstep(0.0, 1.4, nozDist.add(0.35));
      vAlpha.assign(fadeOut.mul(nearFade).mul(headRamp));
      vSideVec.assign(sideVec);
      vCamFwd.assign(cameraWorldMatrix.element(int(2)).xyz.negate());
      vViewDir.assign(normalize(worldPos.sub(cameraPosition)));
      return cameraProjectionMatrix.mul(mv);
    })();

    const fragNode = Fn(() => {
      Discard(vAlpha.lessThanEqual(0.002));
      const turb = fbm2Node(vec2(vArc.mul(0.14).add(vSeed.mul(19.0)), vCross.mul(1.45).add(vAge.mul(1.2))));
      const fine = fbm2Node(vec2(vArc.mul(0.38).sub(vAge.mul(0.8)), vCross.mul(2.8).add(vSeed.mul(7.0))));
      const across = abs(vCross);
      const edge = float(1.0).sub(smoothstep(0.18, 0.98, across.add(float(0.50).sub(turb).mul(0.52))));
      const density = edge.mul(float(0.65).add(fine.mul(0.55))).mul(mix(0.28, 1.0, vMotor));
      Discard(density.lessThanEqual(0.004));

      const N = normalize(vSideVec.mul(vCross.mul(0.82).add(turb.sub(0.5).mul(0.45))).add(vCamFwd.mul(0.65)));
      const sunFacing = clamp(dot(N, atmoUniforms.sunDir).mul(0.52).add(0.48), 0.0, 1.0);
      const sunElev = clamp(atmoUniforms.sunDir.y.mul(2.2).add(0.28), 0.08, 1.0);
      const cosSunView = clamp(dot(vViewDir, atmoUniforms.sunDir), 0.0, 1.0);
      const silverLining = pow(cosSunView, 4.0).mul(float(1.0).sub(across.mul(0.5))).mul(0.48).mul(sunElev);

      const shade = mix(0.74, 0.93, vMotor);
      const shadowCol = mix(atmoUniforms.zenith.mul(0.50), atmoUniforms.horizon.mul(0.72), 0.55).mul(shade);
      const litCol = mix(atmoUniforms.horizon.mul(0.98), atmoUniforms.sunTint.mul(1.12), 0.60).mul(shade);
      const col = mix(shadowCol, litCol, sunFacing.mul(sunElev)).add(atmoUniforms.sunTint.mul(silverLining)).toVar();

      const throatActive = vMotor.greaterThan(0.4).and(vNozzleDist.lessThan(15.0));
      const throatGlow = float(1.0).sub(smoothstep(0.0, 15.0, vNozzleDist)).mul(float(1.0).sub(smoothstep(0.0, 0.65, across)));
      const fireBounce = srgbToLinearNode(vec3(1.0, 0.46, 0.12)).mul(atmoUniforms.hdrGain).mul(0.55);
      col.addAssign(select(throatActive, fireBounce.mul(throatGlow), vec3(0.0)));

      const haze = float(1.0).sub(exp(vDist.mul(-0.000044)));
      col.assign(mix(col, atmoUniforms.horizon, haze.mul(0.74)));

      const a = vAlpha.mul(density).mul(mix(0.32, 0.62, vMotor));
      return vec4(col, clamp(a, 0.0, 0.78));
    })();

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.fog = false;
    mat.blending = NormalBlending;
    mat.vertexNode = vertNode;
    mat.fragmentNode = fragNode;

    const mesh = new Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 10;
    this.group.add(mesh);

    return {
      mesh,
      mat,
      uNow,
      uHeadArc,
      nodes: [],
      posAttr,
      dirAttr,
      sideAttr,
      paramsAttr,
      arcAttr,
      windAttr,
      headArcM: 0,
      seed: Math.random(),
      orphanedAtS: null,
      maxLifeS: style.lifeS,
      dirty: false,
    };
  }

  updateMissile(
    id: string,
    pos: Vector3,
    vel: Vector3,
    motorOn: boolean,
    scale: number,
    style: MissileTrailStyle,
    nowS: number,
  ): void {
    let tr = this.trails.get(id);
    if (!tr) {
      tr = this.createTrail(style);
      this.trails.set(id, tr);
    }
    tr.orphanedAtS = null;
    const lifeS = motorOn ? style.lifeS : Math.min(style.lifeS * 0.52, style.coastCutoffS);
    if (lifeS > tr.maxLifeS) tr.maxLifeS = lifeS;
    const width0M = style.width0M * scale * (motorOn ? 1.0 : 0.48);

    const speed = vel.length();
    if (speed > 0.5) {
      this.tmpDir.copy(vel).divideScalar(speed);
    } else if (tr.nodes.length > 0) {
      const last = tr.nodes[tr.nodes.length - 1]!;
      this.tmpDir.set(last.dx, last.dy, last.dz);
    } else {
      this.tmpDir.set(0, 0, -1);
    }

    const w = this.wind?.at(pos.x, -pos.z, pos.y);
    const wx = w ? w.x : 0;
    const wz = w ? -w.y : 0;
    const last = tr.nodes[tr.nodes.length - 1];
    if (!last) {
      tr.nodes.push({
        x: pos.x, y: pos.y, z: pos.z,
        dx: this.tmpDir.x, dy: this.tmpDir.y, dz: this.tmpDir.z,
        birthS: nowS, lifeS, width0M, motor: motorOn ? 1 : 0, arcM: 0, wx, wz,
      });
      tr.dirty = true;
      return;
    }

    const stepDist = Math.hypot(pos.x - last.x, pos.y - last.y, pos.z - last.z);
    if (stepDist < style.sampleStepM && tr.nodes.length >= 2) {
      last.x = pos.x;
      last.y = pos.y;
      last.z = pos.z;
      last.dx = this.tmpDir.x;
      last.dy = this.tmpDir.y;
      last.dz = this.tmpDir.z;
      last.motor = motorOn ? 1 : 0;
      tr.dirty = true;
      return;
    }

    tr.headArcM += stepDist;
    tr.nodes.push({
      x: pos.x, y: pos.y, z: pos.z,
      dx: this.tmpDir.x, dy: this.tmpDir.y, dz: this.tmpDir.z,
      birthS: nowS, lifeS, width0M, motor: motorOn ? 1 : 0, arcM: tr.headArcM, wx, wz,
    });
    if (tr.nodes.length > MAX_NODES) tr.nodes.shift();
    tr.dirty = true;
  }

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

  markOrphaned(activeMissileIds: Set<string>, nowS: number): void {
    for (const [id, tr] of this.trails) {
      if (!activeMissileIds.has(id) && tr.orphanedAtS === null) {
        tr.orphanedAtS = nowS;
      }
    }
  }

  update(nowS: number): void {
    for (const [id, tr] of this.trails) {
      while (tr.nodes.length > 0 && nowS - tr.nodes[0]!.birthS > tr.nodes[0]!.lifeS + 0.2) {
        tr.nodes.shift();
        tr.dirty = true;
      }
      if (tr.orphanedAtS !== null && (tr.nodes.length === 0 || nowS - tr.orphanedAtS > tr.maxLifeS + 0.5)) {
        this.group.remove(tr.mesh);
        tr.mesh.geometry.dispose();
        tr.mat.dispose();
        this.trails.delete(id);
        continue;
      }

      tr.uNow.value = nowS;
      tr.uHeadArc.value = tr.headArcM;

      if (tr.dirty) {
        const count = tr.nodes.length;
        const pos = tr.posAttr.array as Float32Array;
        const dir = tr.dirAttr.array as Float32Array;
        const params = tr.paramsAttr.array as Float32Array;
        const arc = tr.arcAttr.array as Float32Array;
        const wind = tr.windAttr.array as Float32Array;
        for (let i = 0; i < count; i++) {
          const nd = tr.nodes[i]!;
          for (let s = 0; s < 2; s++) {
            const v = i * 2 + s;
            pos[v * 3] = nd.x;
            pos[v * 3 + 1] = nd.y;
            pos[v * 3 + 2] = nd.z;
            dir[v * 3] = nd.dx;
            dir[v * 3 + 1] = nd.dy;
            dir[v * 3 + 2] = nd.dz;
            params[v * 4] = nd.birthS;
            params[v * 4 + 1] = nd.lifeS;
            params[v * 4 + 2] = nd.width0M;
            params[v * 4 + 3] = nd.motor;
            arc[v * 2] = nd.arcM;
            arc[v * 2 + 1] = tr.seed;
            wind[v * 2] = nd.wx;
            wind[v * 2 + 1] = nd.wz;
          }
        }
        tr.posAttr.needsUpdate = true;
        tr.dirAttr.needsUpdate = true;
        tr.paramsAttr.needsUpdate = true;
        tr.arcAttr.needsUpdate = true;
        tr.windAttr.needsUpdate = true;
        tr.mesh.geometry.setDrawRange(0, count >= 2 ? (count - 1) * 6 : 0);
        tr.dirty = false;
      }
    }
  }

  clear(): void {
    for (const tr of this.trails.values()) {
      this.group.remove(tr.mesh);
      tr.mesh.geometry.dispose();
      tr.mat.dispose();
    }
    this.trails.clear();
  }
}
