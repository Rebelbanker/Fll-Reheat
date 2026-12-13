import {
  CustomBlending, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, Vector2, Vector3,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, clamp, cos, Discard, dot, exp, float, Fn, fract, frontFacing, If, length, Loop, max, min, mix,
  positionLocal, pow, select, sin, smoothstep, sqrt, uniform, vec2, vec3, vec4, viewportCoordinate,
} from 'three/tsl';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { fbm3Node, ignNode, srgbToLinearNode, type TslVal } from './tsl/noiseNodes';

export const DEFAULT_EXHAUST_RADIUS_M = 0.68;
export const PLUME_LENGTH_FULL_M = 8.8;
export const SHOCK_CELL_DIAMETERS = 1.0;
const PIPE_DEPTH_M = 0.3;
const MAX_EXPAND = 1.5;

export function plumeExpansion(delta: number): number {
  const d = Math.min(Math.max(delta, 0.02), 1);
  return Math.min(Math.max(Math.pow(1 / d, 0.22), 1), MAX_EXPAND);
}

export function plumeLengthM(reheat: number, expand: number): number {
  const r = Math.min(Math.max(reheat, 0), 1);
  return PLUME_LENGTH_FULL_M * (0.28 + 0.72 * Math.pow(r, 0.85)) * Math.pow(expand, 1.8);
}

const flameColourNode = Fn(([t]: [TslVal]) => {
  const c0 = vec3(0.50, 0.035, 0.0);
  const c1 = vec3(1.00, 0.24, 0.03);
  const c2 = vec3(1.00, 0.56, 0.13);
  const c3 = vec3(1.00, 0.84, 0.48);
  const c4 = vec3(1.00, 0.96, 0.88);
  const c = mix(c0, c1, smoothstep(0.0, 0.2, t)).toVar();
  c.assign(mix(c, c2, smoothstep(0.2, 0.45, t)));
  c.assign(mix(c, c3, smoothstep(0.45, 0.75, t)));
  return mix(c, c4, smoothstep(0.75, 1.05, t));
});

export class ReheatPlume {
  readonly group = new Group();
  private readonly mesh: Mesh;
  private readonly material: NodeMaterial;
  private readonly radiusM: number;
  private readonly inverse = new Matrix4();
  private readonly camLocal = new Vector3();
  private expand = 1;
  private length = 0;
  private readonly cylinderZEnd: number;
  private readonly cylinderRadius: number;

  private readonly uTime = uniform(0);
  private readonly uLen = uniform(1);
  private readonly uCell = uniform(1);
  private readonly uR0 = uniform(1);
  private readonly uExpand = uniform(1);
  private readonly uHeat = uniform(1);
  private readonly uDiamond = uniform(1);
  private readonly uBright = uniform(1);
  private readonly uKappa = uniform(0.85);
  private readonly uHalo = uniform(0.12);
  private readonly uSeed = uniform(new Vector2(0, 0));
  private readonly uCam = uniform(this.camLocal);
  private readonly uInside = uniform(0);
  private readonly uZStart = uniform(-PIPE_DEPTH_M);

  constructor(exitM: Vector3, radiusM: number, seed: number) {
    this.radiusM = radiusM;
    this.uCell.value = radiusM * 2 * SHOCK_CELL_DIAMETERS;
    this.uR0.value = radiusM;
    this.uSeed.value.set(seed * 7.31, seed * 3.17);

    const zEnd = PLUME_LENGTH_FULL_M * Math.pow(MAX_EXPAND, 1.8) * 1.05;
    const rb = radiusM * MAX_EXPAND * 2.7;
    this.cylinderZEnd = zEnd;
    this.cylinderRadius = rb;
    const geometry = new CylinderGeometry(rb, rb, zEnd + PIPE_DEPTH_M, 24, 1, false).rotateX(Math.PI / 2).translate(0, 0, (zEnd - PIPE_DEPTH_M) / 2);

    const vPos = positionLocal.toVarying('vPlumePos');
    const STEPS = 32;

    const envelopeNode = Fn(([s]: [TslVal]) => {
      const sn = clamp(s.div(this.uLen), 0.0, 1.0);
      const shape = float(0.97).add(smoothstep(0.0, 0.38, sn).mul(0.42))
        .mul(pow(max(float(1.0).sub(smoothstep(0.32, 1.0, sn)), 0.0), 0.6));
      const necking = float(1.0).add(exp(sn.mul(-2.5)).mul(0.05).mul(sin(s.div(this.uCell).mul(6.2831853).add(1.2))));
      return this.uR0.mul(this.uExpand).mul(shape).mul(necking);
    });

    const fragNode = Fn(() => {
      const isInside = this.uInside.greaterThan(0.5);
      Discard(frontFacing.equal(isInside));

      const ro = this.uCam;
      const rd = vPos.sub(ro).normalize();
      const z0 = this.uZStart;
      const z1 = this.uLen.mul(1.04);
      const rbVal = this.uR0.mul(this.uExpand).mul(2.7);
      const a = dot(rd.xy, rd.xy);
      const b = dot(ro.xy, rd.xy);
      const c = dot(ro.xy, ro.xy).sub(rbVal.mul(rbVal));
      const tA = float(0.0).toVar();
      const tB = float(1.0e9).toVar();

      If(a.greaterThan(1e-8), () => {
        const disc = b.mul(b).sub(a.mul(c));
        Discard(disc.lessThan(0.0));
        const sq = sqrt(disc);
        tA.assign(b.negate().sub(sq).div(a));
        tB.assign(b.negate().add(sq).div(a));
      }).Else(() => {
        Discard(c.greaterThan(0.0));
      });

      If(abs(rd.z).greaterThan(1e-6), () => {
        const t0 = z0.sub(ro.z).div(rd.z);
        const t1 = z1.sub(ro.z).div(rd.z);
        tA.assign(max(tA, min(t0, t1)));
        tB.assign(min(tB, max(t0, t1)));
      }).Else(() => {
        Discard(ro.z.lessThan(z0).or(ro.z.greaterThan(z1)));
      });

      tA.assign(max(tA, 0.0));
      Discard(tB.lessThanEqual(tA));

      const dt = tB.sub(tA).div(STEPS);
      const jitter = ignNode(viewportCoordinate.xy);
      const t = tA.add(dt.mul(jitter)).toVar();
      const col = vec3(0.0).toVar();
      const trans = float(1.0).toVar();

      Loop(STEPS, () => {
        const p = ro.add(rd.mul(t));
        t.addAssign(dt);
        const s = p.z;
        const sPos = max(s, 0.0);
        const rho = length(p.xy);
        const rEnv = envelopeNode(sPos);

        const skip = s.greaterThanEqual(this.uLen).or(rho.greaterThan(rEnv.mul(2.4)));
        If(skip.not(), () => {
          const sn = clamp(s.div(this.uLen), 0.0, 1.0);
          const q = vec3(p.xy.mul(float(1.7).div(this.uR0)), s.mul(float(0.62).div(this.uR0)).sub(this.uTime.mul(3.4)))
            .add(vec3(this.uSeed, 0.0));
          const n = fbm3Node(q);
          const turb = n.sub(0.44);
          const grow = smoothstep(0.02, 0.65, sn);

          const haloAmt = exp(pow(rho.div(rEnv.mul(1.55)), 2.0).negate())
            .mul(smoothstep(-0.30, 0.10, s))
            .mul(float(1.0).sub(smoothstep(0.40, 1.0, sn)));
          col.addAssign(trans.mul(vec3(1.0, 0.30, 0.05)).mul(haloAmt.mul(this.uHalo).mul(dt)));

          const x = rho.div(rEnv.mul(float(1.0).add(turb.mul(1.6).mul(float(0.20).add(grow)))));
          const radial = pow(clamp(float(1.0).sub(smoothstep(0.08, 1.0, x)), 0.0, 1.0), 1.5);
          const inPipe = smoothstep(-0.30, 0.10, s);
          const tail = float(1.0).sub(smoothstep(0.55, 1.0, sn));
          const dens = radial.mul(inPipe).mul(tail).mul(float(0.80).add(turb.mul(0.8).mul(float(0.5).add(grow)))).toVar();

          const core = pow(clamp(float(1.0).sub(x), 0.0, 1.0), 1.25);
          const temp = core.mul(0.88).mul(float(1.0).sub(sn.mul(0.78))).toVar();

          const sc = s.div(this.uCell)
            .add(sin(this.uTime.mul(9.0).add(this.uSeed.x.mul(5.0))).mul(0.05))
            .add(sin(this.uTime.mul(23.0).add(this.uSeed.y.mul(3.0))).mul(0.03));
          const ph = fract(sc);
          const rh = float(1.0).sub(abs(ph.mul(2.0).sub(1.0)));
          const coreR = rEnv.mul(0.46);
          const dia = float(1.0).sub(smoothstep(0.78, 1.0, rho.div(max(coreR.mul(rh), 1e-3))));
          const lead = mix(1.5, 0.45, ph);
          const amp = exp(s.div(this.uLen.mul(0.40)).negate()).mul(smoothstep(0.05, 0.35, s)).mul(this.uDiamond);
          const D = dia.mul(lead).mul(amp).mul(float(0.85).add(n.mul(0.3)));
          temp.addAssign(D.mul(0.60));
          dens.mulAssign(float(1.0).add(D.mul(0.6)));

          If(dens.greaterThan(0.001), () => {
            const em = flameColourNode(clamp(temp.mul(this.uHeat), 0.0, 1.2)).add(vec3(0.22, 0.38, 0.70).mul(D));
            const sigma = this.uKappa.mul(dens);
            const absorb = float(1.0).sub(exp(sigma.mul(dt).negate()));
            col.addAssign(trans.mul(absorb).mul(em).mul(this.uBright));
            trans.mulAssign(float(1.0).sub(absorb));
          });
        });
      });

      const alpha = float(1.0).sub(trans);
      Discard(alpha.lessThan(0.003));
      const linCol = srgbToLinearNode(col);
      const peak = max(col.r, max(col.g, col.b)).div(max(alpha, 0.05));
      const hdrBoost = mix(1.0, float(1.0).add(atmoUniforms.hdrGain.sub(1.0).mul(0.28)), smoothstep(0.6, 1.0, peak));
      return select(alpha.lessThan(0.003), vec4(0.0), vec4(linCol.mul(hdrBoost), alpha));
    })();

    this.material = new NodeMaterial();
    this.material.transparent = true;
    this.material.depthWrite = false;
    this.material.depthTest = true;
    this.material.side = DoubleSide;
    this.material.fog = false;
    this.material.blending = CustomBlending;
    this.material.blendSrc = OneFactor;
    this.material.blendDst = OneMinusSrcAlphaFactor;
    this.material.blendSrcAlpha = OneFactor;
    this.material.blendDstAlpha = OneMinusSrcAlphaFactor;
    this.material.fragmentNode = fragNode;

    this.mesh = new Mesh(geometry, this.material);
    this.mesh.renderOrder = 12;
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => {
      this.inverse.copy(this.group.matrixWorld).invert();
      this.camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.inverse);
      const inside = this.camLocal.z > -PIPE_DEPTH_M && this.camLocal.z < this.cylinderZEnd && Math.hypot(this.camLocal.x, this.camLocal.y) < this.cylinderRadius;
      this.uInside.value = inside ? 1 : 0;
    };
    this.group.add(this.mesh);
    this.group.position.copy(exitM);
    this.group.visible = false;
  }

  get glow(): number {
    return this.group.visible ? Math.min(this.length / PLUME_LENGTH_FULL_M, 1.6) : 0;
  }

  update(reheat: number, delta: number, timeS: number): void {
    const lit = reheat > 0.02;
    this.group.visible = lit;
    if (!lit) {
      this.length = 0;
      return;
    }
    this.expand = plumeExpansion(delta);
    const seedPhase = this.uSeed.value.x;
    const flicker = 1 + 0.035 * Math.sin(timeS * 31 + seedPhase) + 0.025 * Math.sin(timeS * 53 + seedPhase * 2.3) + 0.02 * Math.sin(timeS * 11.3 + seedPhase * 0.7);
    this.length = plumeLengthM(reheat, this.expand) * flicker;
    this.uTime.value = timeS;
    this.uLen.value = this.length;
    this.uCell.value = this.radiusM * 2 * SHOCK_CELL_DIAMETERS * Math.pow(this.expand, 1.5) * (0.85 + 0.15 * reheat);
    this.uExpand.value = this.expand;
    this.uHeat.value = 0.62 + 0.38 * reheat;
    this.uDiamond.value = Math.min(Math.max((reheat - 0.12) / 0.6, 0), 1);
    this.uBright.value = 0.90 + 0.30 * reheat;
    this.uHalo.value = 0.012 + 0.03 * reheat;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
