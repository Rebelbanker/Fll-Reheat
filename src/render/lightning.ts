import {
  AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, Vector3,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { float, uniform, vec3 } from 'three/tsl';
import { flashGapS, type StormCell, type StormField } from '../sim';
import { planetCurvatureDropM } from './tsl/atmosphereNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

// Thunderstorm cloud-to-ground & in-cloud lightning (Build C6):
//  - Strikes come out of the storm cells that stand there (sim/storms.ts): a thunderhead flashes every few seconds, mostly inside the cloud; a
//    winter storm now and then. With no storm near there is no lightning.
//  - Pure deterministic multi-stroke flicker envelope (initial bolt + restrike + fade)
//  - One preallocated quad-ribbon BufferGeometry (main jagged trunk + 2 fork branches) so strikes cause zero heap churn or shader recompiles
//  - Drives `wxTslUniforms.lightningPos` for internal cloud-sheet scatter (reflected cleanly in `seaReflection` & `wetReflection`).

const TRUNK_SEGS = 24;
const FORK1_SEGS = 10;
const FORK2_SEGS = 8;
const TOTAL_QUADS = TRUNK_SEGS + FORK1_SEGS + FORK2_SEGS;
const VERTS_PER_QUAD = 4;
const TRIS_PER_QUAD = 2;

export const LIGHTNING_DURATION_S = 0.48;

/** Multi-stroke brightness envelope (0..1) for a lightning strike at `ageS` seconds since onset. */
export function lightningEnvelope(ageS: number): number {
  if (ageS < 0 || ageS >= LIGHTNING_DURATION_S) return 0;
  if (ageS < 0.014) return ageS / 0.014;
  if (ageS < 0.070) {
    const t = (ageS - 0.014) / 0.056;
    return 1.0 - 0.78 * t;
  }
  if (ageS < 0.110) return 0.14;
  if (ageS < 0.132) {
    const t = (ageS - 0.110) / 0.022;
    return 0.14 + 0.74 * t;
  }
  if (ageS < 0.195) {
    const t = (ageS - 0.132) / 0.063;
    return 0.88 - 0.44 * t;
  }
  const tail = (ageS - 0.195) / (LIGHTNING_DURATION_S - 0.195);
  return 0.44 * (1 - tail) * (1 - tail);
}

/** Speed-of-sound delay (seconds) capped at 18 s for a lightning flash `distanceM` metres away. */
export function thunderDelayS(distanceM: number): number {
  return Math.max(0.05, Math.min(18, Math.max(0, distanceM) / 343));
}

/** How far off a storm's lightning is shown. */
const STORM_FLASH_REACH_M = 90_000;
/** Share of a thunderhead's flashes that stay inside the cloud. */
const INSIDE_SHARE = 0.65;

export class LightningSystem {
  readonly group = new Group();
  flashIntensity = 0;

  private readonly geo: BufferGeometry;
  private readonly posAttr: BufferAttribute;
  private readonly posArr: Float32Array;
  private readonly mat: MeshBasicNodeMaterial;
  private readonly uGain = uniform(0);
  private readonly boltMesh: Mesh;

  private active = false;
  private ageS = 0;
  private cooldownS = 1.6;
  private boltPeak = 1;
  private boltPos = new Vector3(); // relEast, relNorth, midAltM
  private seed = 1337;
  private worldShare = 1;

  constructor(private readonly forceMode = false) {
    if (forceMode) this.cooldownS = 0.05;
    this.geo = new BufferGeometry();
    this.posArr = new Float32Array(TOTAL_QUADS * VERTS_PER_QUAD * 3);
    this.posAttr = new BufferAttribute(this.posArr, 3);
    this.geo.setAttribute('position', this.posAttr);

    const indices = new Uint16Array(TOTAL_QUADS * TRIS_PER_QUAD * 3);
    for (let q = 0; q < TOTAL_QUADS; q++) {
      const v = q * 4;
      const o = q * 6;
      indices[o] = v;
      indices[o + 1] = v + 1;
      indices[o + 2] = v + 2;
      indices[o + 3] = v;
      indices[o + 4] = v + 2;
      indices[o + 5] = v + 3;
    }
    this.geo.setIndex(new BufferAttribute(indices, 1));

    this.mat = new MeshBasicNodeMaterial({
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      side: DoubleSide,
    });
    this.mat.colorNode = vec3(0.86, 0.94, 1.05).mul(float(6.5).mul(this.uGain));
    this.mat.opacityNode = this.uGain as never;

    this.boltMesh = new Mesh(this.geo, this.mat);
    this.boltMesh.frustumCulled = false;
    this.boltMesh.renderOrder = 14;
    this.boltMesh.visible = false;
    this.group.add(this.boltMesh);
  }

  private rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private writeSegment(
    quadIdx: number,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    halfW: number,
    rx: number,
    rz: number,
  ): void {
    const o = quadIdx * 12;
    const dx = rx * halfW;
    const dz = rz * halfW;
    this.posArr[o] = ax - dx;
    this.posArr[o + 1] = ay;
    this.posArr[o + 2] = az - dz;
    this.posArr[o + 3] = ax + dx;
    this.posArr[o + 4] = ay;
    this.posArr[o + 5] = az + dz;
    this.posArr[o + 6] = bx + dx;
    this.posArr[o + 7] = by;
    this.posArr[o + 8] = bz + dz;
    this.posArr[o + 9] = bx - dx;
    this.posArr[o + 10] = by;
    this.posArr[o + 11] = bz - dz;
  }

  private spawnStrike(
    camPos: Vector3,
    camForward: Vector3,
    cloudBaseM: number,
    stormIntensity: number,
    groundHeightAt?: (eastM: number, northM: number) => number,
    cell?: StormCell,
  ): number {
    // Under a storm cell if there is one; else (test mode) in the forward 110° arc, 2.2..13 km ahead of the camera.
    const baseYaw = Math.atan2(camForward.x, camForward.z);
    const yaw = baseYaw + (this.rand() - 0.5) * 1.45;
    let distM = this.forceMode ? 4800 + this.rand() * 3400 : 2400 + this.rand() * 10_500;
    let sx = camPos.x + Math.sin(yaw) * distM;
    let sz = camPos.z + Math.cos(yaw) * distM;
    let inside = false;
    if (cell) {
      const a = this.rand() * Math.PI * 2;
      const r = cell.radiusM * 0.75 * Math.sqrt(this.rand());
      sx = cell.eastM + Math.cos(a) * r;
      sz = -(cell.northM + Math.sin(a) * r);
      distM = Math.max(200, Math.hypot(sx - camPos.x, sz - camPos.z));
      inside = this.rand() < INSIDE_SHARE;
      cloudBaseM = cell.baseM;
    }
    const drop = planetCurvatureDropM(sx - camPos.x, sz - camPos.z, true);
    const groundY = (groundHeightAt ? Math.max(0, groundHeightAt(sx, -sz)) : 0) - drop;
    const topY = Math.max(groundY + 750, Math.min(4800, cloudBaseM + 260) - drop);

    // Camera-right horizontal basis for billboarded bolt ribbons
    const fLen = Math.hypot(camForward.x, camForward.z) || 1;
    const rx = camForward.z / fLen;
    const rz = -camForward.x / fLen;

    const ptsX = new Float32Array(TRUNK_SEGS + 1);
    const ptsY = new Float32Array(TRUNK_SEGS + 1);
    const ptsZ = new Float32Array(TRUNK_SEGS + 1);
    let q = 0;

    let offR = 0;
    let offF = 0;
    for (let i = 0; i <= TRUNK_SEGS; i++) {
      const f = i / TRUNK_SEGS;
      const taper = Math.sin(f * Math.PI);
      if (i > 0 && i < TRUNK_SEGS) {
        offR = offR * 0.72 + (this.rand() - 0.5) * 260;
        offF = offF * 0.72 + (this.rand() - 0.5) * 200;
      } else {
        offR = 0;
        offF = 0;
      }
      ptsX[i] = sx + rx * offR * taper + (camForward.x / fLen) * offF * taper;
      ptsY[i] = topY + (groundY - topY) * f;
      ptsZ[i] = sz + rz * offR * taper + (camForward.z / fLen) * offF * taper;
    }

    const trunkHalfW = 7.5 + Math.min(18, distM * 0.0018);
    for (let i = 0; i < TRUNK_SEGS; i++) {
      this.writeSegment(q++, ptsX[i]!, ptsY[i]!, ptsZ[i]!, ptsX[i + 1]!, ptsY[i + 1]!, ptsZ[i + 1]!, trunkHalfW, rx, rz);
    }

    // Two jagged downward fork branches
    const writeFork = (startIdx: number, segs: number, dirSign: number) => {
      let fx = ptsX[startIdx]!;
      let fy = ptsY[startIdx]!;
      let fz = ptsZ[startIdx]!;
      const dropPerSeg = ((ptsY[startIdx]! - groundY) * 0.65) / segs;
      for (let i = 0; i < segs; i++) {
        const nx = fx + rx * (dirSign * (55 + this.rand() * 90)) + (this.rand() - 0.5) * 70;
        const ny = fy - dropPerSeg * (0.75 + this.rand() * 0.5);
        const nz = fz + rz * (dirSign * (55 + this.rand() * 90)) + (this.rand() - 0.5) * 70;
        this.writeSegment(q++, fx, fy, fz, nx, ny, nz, trunkHalfW * 0.48 * (1 - i / (segs + 2)), rx, rz);
        fx = nx;
        fy = ny;
        fz = nz;
      }
    };
    writeFork(5, FORK1_SEGS, -1);
    writeFork(10, FORK2_SEGS, 1);

    this.posAttr.needsUpdate = true;
    this.boltPeak = this.forceMode ? 1.0 : 0.72 + Math.min(0.45, stormIntensity * 0.45);
    this.boltPos.set(sx - camPos.x, -(sz - camPos.z), topY + drop);
    if (cell && inside) {
      // A flash inside the tower: no channel to see, the cloud lights up from within, somewhere in its middle third.
      const up = 0.3 + this.rand() * 0.4;
      const h = (cell.topM - cell.baseM) * up;
      this.boltPos.x += cell.leanE * h;
      this.boltPos.y += cell.leanN * h;
      this.boltPos.z = cell.baseM + h;
    }
    this.active = true;
    this.ageS = 0;
    this.boltMesh.visible = !inside;
    // The flash lights the world less the further off it is (the cloud itself is lit in full by the shader).
    this.worldShare = cell ? Math.min(1, (9000 / Math.max(distM, 9000)) ** 1.5) : 1;
    return distM;
  }

  /** Step active lightning bolt & cooldown timer; fires `onThunder(distanceM, peak)` at strike ignition. */
  update(
    dt: number,
    camPos: Vector3,
    camForward: Vector3,
    stormIntensity: number,
    cloudBaseM: number,
    groundHeightAt?: (eastM: number, northM: number) => number,
    onThunder?: (distanceM: number, peak: number, relEastNorth?: { east: number; north: number }) => void,
    storms?: StormField,
  ): void {
    if (!this.active && storms && !this.forceMode) {
      this.flashIntensity = 0;
      this.uGain.value = 0;
      this.boltMesh.visible = false;
      wxTslUniforms.lightningPos.value.w = 0;
      if (dt <= 0) return;
      let perS = 0;
      const cells = storms.near(camPos.x, -camPos.z, STORM_FLASH_REACH_M);
      for (const c of cells) perS += 1 / flashGapS(c);
      if (this.rand() >= perS * dt) return;
      let pick = this.rand() * perS;
      const cell = cells.find((c) => (pick -= 1 / flashGapS(c)) <= 0) ?? cells[0]!;
      const distM = this.spawnStrike(camPos, camForward, cloudBaseM, cell.strength, groundHeightAt, cell);
      // Thunder is not heard much beyond 20 km.
      if (distM < 22_000) onThunder?.(distM, this.boltPeak, { east: this.boltPos.x, north: this.boltPos.y });
      return;
    }
    const activeStorm = this.forceMode ? Math.max(0.85, stormIntensity) : stormIntensity;
    if (!this.active && activeStorm <= 0.32) {
      this.flashIntensity = 0;
      this.boltMesh.visible = false;
      this.uGain.value = 0;
      wxTslUniforms.lightningPos.value.w = 0;
      return;
    }

    if (this.active) {
      this.ageS += dt;
      const env = lightningEnvelope(this.ageS);
      if (env <= 0) {
        this.active = false;
        this.flashIntensity = 0;
        this.boltMesh.visible = false;
        this.uGain.value = 0;
        wxTslUniforms.lightningPos.value.w = 0;
        this.cooldownS = this.forceMode ? 1.8 + this.rand() * 1.4 : 4.5 + (1 - Math.min(1, activeStorm)) * 9.0 + this.rand() * 8.0;
        return;
      }
      const level = env * this.boltPeak;
      this.flashIntensity = Math.min(1, level) * this.worldShare;
      this.uGain.value = level;
      wxTslUniforms.lightningPos.value.set(this.boltPos.x, this.boltPos.y, this.boltPos.z, level * 1.15);
      return;
    }

    this.flashIntensity = 0;
    wxTslUniforms.lightningPos.value.w = 0;
    this.cooldownS -= dt;
    if (this.cooldownS <= 0) {
      const distM = this.spawnStrike(camPos, camForward, cloudBaseM, activeStorm, groundHeightAt);
      const env = lightningEnvelope(0);
      this.flashIntensity = Math.min(1, Math.max(0.25, env) * this.boltPeak);
      this.uGain.value = this.flashIntensity;
      wxTslUniforms.lightningPos.value.set(this.boltPos.x, this.boltPos.y, this.boltPos.z, this.flashIntensity * 1.15);
      onThunder?.(distM, this.boltPeak, { east: this.boltPos.x, north: this.boltPos.y });
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
