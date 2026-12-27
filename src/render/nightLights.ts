import {
  AdditiveBlending, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Vector3,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraWorldMatrix, clamp, dot, exp, float, Fn, int, length, max, min, mix, pow, screenSize,
  sin, smoothstep, uniform, uv, vec3,
} from 'three/tsl';
import type { World } from '../sim';
import type { BuildingTile } from '../world/buildingData';
import type { LoadedWorld } from '../world/loadWorld';
import { SKY_LIGHT } from './sky';
import { atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

// Night ground illumination (Build C6): pooled GPU-instanced HDR sodium streetlights, town windows, harbor lamps, and red aviation beacons
// driven by streamed building tiles + key 1986 Southwest Iceland municipal/harbor anchors, plus soft low-cloud urban skyglow uniforms.

export const MAX_NIGHT_LIGHTS = 5000;
const LIGHT_RANGE_M = 36_000;
const REBUILD_MOVE_M = 900;

interface LightSample {
  x: number;
  y: number;
  z: number;
  size: number;
  intensity: number;
  kind: number; // 0 = sodium amber streetlamp, 1 = cool mercury harbor/apron, 2 = warm tungsten town, 3 = pulsing red beacon
  phase: number;
  distSq: number;
}

interface TownAnchor {
  id: string;
  east: number;
  north: number;
  radiusM: number;
  count: number;
  seed: number;
}

const TOWN_ANCHORS: readonly TownAnchor[] = [
  { id: 'reykjavik', east: 32_500, north: 17_800, radiusM: 5_200, count: 320, seed: 101 },
  { id: 'kopavogur', east: 34_600, north: 12_800, radiusM: 3_200, count: 140, seed: 203 },
  { id: 'hafnarfjordur', east: 31_400, north: 8_200, radiusM: 2_800, count: 120, seed: 307 },
  { id: 'keflavik', east: -500, north: 3_100, radiusM: 2_600, count: 160, seed: 409 },
  { id: 'grindavik', east: 6_800, north: -15_400, radiusM: 1_800, count: 70, seed: 521 },
  { id: 'akranes', east: 29_200, north: 38_400, radiusM: 2_200, count: 90, seed: 613 },
];

const REYKJAVIK_GLOW = { east: 32_800, north: 16_200, radiusM: 4_600 };
const KEFLAVIK_GLOW = { east: -700, north: 1_600, radiusM: 2_400 };

function hash01(n: number): number {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453123;
  return s - Math.floor(s);
}

/** Deterministic CPU+GPU night light point cloud covering Icelandic towns, harbors, roads, and tall obstruction beacons. */
export class NightLights {
  readonly group = new Group();
  private readonly geometry: InstancedBufferGeometry;
  private readonly material: MeshBasicNodeMaterial;
  private readonly mesh: Mesh;
  private readonly posAttr: InstancedBufferAttribute;
  private readonly specAttr: InstancedBufferAttribute;
  private readonly posData = new Float32Array(MAX_NIGHT_LIGHTS * 3);
  private readonly specData = new Float32Array(MAX_NIGHT_LIGHTS * 4);
  private readonly uNightVis = uniform(0);
  private readonly uTime = uniform(0);
  /** Nearer than this (m) the real street lamps and lit windows are drawn, and the scattered lights of the towns give way to them; 0 = never. */
  readonly uNear = uniform(0);
  private readonly tilesByKey = new Map<number, BuildingTile>();
  private lastBuildX = Number.NaN;
  private lastBuildZ = Number.NaN;
  private anchorCache: Array<{ x: number; y: number; z: number; size: number; intensity: number; kind: number; phase: number }> = [];

  constructor(private readonly data: LoadedWorld | null, private readonly sim: World) {
    const plane = new PlaneGeometry(1, 1);
    this.geometry = new InstancedBufferGeometry();
    this.geometry.index = plane.index;
    this.geometry.setAttribute('position', plane.getAttribute('position'));
    this.geometry.setAttribute('uv', plane.getAttribute('uv'));

    this.posAttr = new InstancedBufferAttribute(this.posData, 3);
    this.specAttr = new InstancedBufferAttribute(this.specData, 4);
    this.geometry.setAttribute('aLightPos', this.posAttr);
    this.geometry.setAttribute('aLightSpec', this.specAttr);
    this.geometry.instanceCount = 0;

    const aPos = attribute('aLightPos', 'vec3');
    const aSpec = attribute('aLightSpec', 'vec4'); // sizeM, intensity, colorKind, blinkPhase

    const rawDist = max(length(aPos.sub(cameraPosition)), 1.0);
    const lodLift = smoothstep(4000.0, 22000.0, rawDist).mul(14.0);
    const worldCenter = vec3(aPos.x, aPos.y.add(lodLift).sub(planetCurvatureDropNode(aPos.xz)), aPos.z);
    const viewRight = cameraWorldMatrix.element(int(0)).xyz;
    const viewUp = cameraWorldMatrix.element(int(1)).xyz;
    const dist = max(length(worldCenter.sub(cameraPosition)), 1.0);
    const vDist = dist.toVarying('vLightDist');
    const vSpec = aSpec.toVarying('vLightSpec');
    const baseScale = aSpec.x.mul(clamp(dist.div(340.0), 0.75, 11.5));
    const pxScale = cameraProjectionMatrix.element(int(1)).y.mul(0.5).mul(screenSize.y);
    const minWorldScale = float(3.4).mul(dist).div(max(pxScale, float(1.0)));
    const scaleM = max(baseScale, minWorldScale);
    const vEnergy = pow(clamp(baseScale.div(max(scaleM, float(0.001))), 0.0, 1.0), float(1.5)).toVarying('vLightEnergy');
    const q = plane.getAttribute('position');
    void q;
    const corner = attribute('position', 'vec3');

    this.material = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
      toneMapped: false,
    });
    this.material.positionNode = worldCenter
      .add(viewRight.mul(corner.x.mul(scaleM)))
      .add(viewUp.mul(corner.y.mul(scaleM)));

    this.material.colorNode = Fn(() => {
      const k = vSpec.z;
      const sodium = vec3(1.0, 0.56, 0.16);
      const mercury = vec3(0.72, 0.88, 1.0);
      const tungsten = vec3(1.0, 0.78, 0.44);
      const beacon = vec3(1.0, 0.14, 0.10);
      const c01 = mix(sodium, mercury, smoothstep(0.5, 1.5, k));
      const c2 = mix(c01, tungsten, smoothstep(1.5, 2.5, k));
      const baseCol = mix(c2, beacon, smoothstep(2.5, 3.5, k));
      const isBeacon = smoothstep(2.5, 3.5, k);
      const pulse = mix(float(1.0), smoothstep(-0.1, 0.45, sin(this.uTime.mul(3.2).add(vSpec.w))).mul(0.88).add(0.12), isBeacon);
      const radial = uv().sub(0.5).mul(2.0);
      const r2 = dot(radial, radial);
      const coreK = mix(float(4.8), float(2.2), smoothstep(1500.0, 14000.0, vDist));
      const core = exp(r2.negate().mul(coreK)).mul(0.88);
      const halo = exp(r2.negate().mul(2.4)).mul(0.28);
      const horizonFade = float(1.0).sub(smoothstep(14000.0, 31000.0, vDist));
      const hazeFade = exp(vDist.mul(atmoUniforms.hazeDensity).mul(1.35).negate());
      const outCol = baseCol.mul(core.add(halo)).mul(vSpec.y).mul(pulse).mul(hazeFade).mul(vEnergy).mul(horizonFade).mul(this.uNightVis)
        .mul(max(isBeacon, smoothstep(this.uNear.mul(0.6), this.uNear.add(0.01), vDist)));
      return min(outCol, vec3(3.5));
    })();
    this.material.opacityNode = Fn(() => {
      const radial = uv().sub(0.5).mul(2.0);
      const r2 = dot(radial, radial);
      return clamp(exp(r2.negate().mul(3.0)).mul(smoothstep(1.0, 0.15, length(radial))), 0.0, 1.0);
    })();

    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.mesh.visible = false;
    this.group.add(this.mesh);

    if (data) {
      for (const t of data.buildings) this.tilesByKey.set(data.grid.key(t.tx, t.ty), t);
    }
    this.buildAnchorLights();
  }

  private buildAnchorLights(): void {
    for (const a of TOWN_ANCHORS) {
      for (let i = 0; i < a.count; i++) {
        const u1 = hash01(a.seed + i * 3.17);
        const u2 = hash01(a.seed + i * 7.41 + 11.3);
        const u3 = hash01(a.seed + i * 13.7 + 29.1);
        const ang = u1 * Math.PI * 2;
        const rad = Math.pow(u2, 0.72) * a.radiusM;
        const east = a.east + Math.cos(ang) * rad;
        const north = a.north + Math.sin(ang) * rad;
        const gh = this.sim.groundHeight(east, north);
        if (gh < 2.0) continue; // skip open sea & rocky intertidal flats
        const kind = u3 < 0.62 ? 0 : u3 < 0.86 ? 2 : u3 < 0.96 ? 1 : 3;
        this.anchorCache.push({
          x: east,
          y: gh + (kind === 3 ? 28 : 4.5),
          z: -north,
          size: kind === 3 ? 3.2 : 2.1 + u1 * 1.4,
          intensity: kind === 3 ? 1.55 : 0.75 + u3 * 0.65,
          kind,
          phase: u2 * Math.PI * 2,
        });
      }
    }
  }

  private rebuild(camX: number, camZ: number): void {
    this.lastBuildX = camX;
    this.lastBuildZ = camZ;
    const camNorth = -camZ;
    const samples: LightSample[] = [];
    const maxSq = LIGHT_RANGE_M * LIGHT_RANGE_M;

    // 1. Anchor town/harbor lights (visible across Reykjavík/Keflavík basin up to LIGHT_RANGE_M)
    for (const p of this.anchorCache) {
      const dx = p.x - camX;
      const dz = p.z - camZ;
      const dSq = dx * dx + dz * dz;
      if (dSq > maxSq) continue;
      samples.push({ ...p, distSq: dSq });
    }

    // 2. Deterministic sample of streamed real building/street lights from LoadedWorld
    if (this.data) {
      const g = this.data.grid;
      const cTx = Math.floor((camX - g.x0) / g.tileM);
      const cTy = Math.floor((g.y1 - camNorth) / g.tileM);
      const span = Math.ceil(LIGHT_RANGE_M / g.tileM) + 1;
      for (let ty = cTy - span; ty <= cTy + span; ty++) {
        for (let tx = cTx - span; tx <= cTx + span; tx++) {
          if (tx < 0 || ty < 0 || tx >= g.nx || ty >= g.ny) continue;
          const tile = this.tilesByKey.get(g.key(tx, ty));
          if (!tile || tile.n === 0) continue;
          const dTile = g.distanceToTile(tx, ty, camX, camNorth);
          if (dTile > LIGHT_RANGE_M) continue;
          const west = g.west(tx);
          const north = g.north(ty);
          const stride = Math.max(2, Math.floor(tile.n / 180));
          for (let i = 0; i < tile.n; i += stride) {
            const east = west + tile.x[i]! * 0.2;
            const yN = north - tile.y[i]! * 0.2;
            const dx = east - camX;
            const dz = -yN - camZ;
            const dSq = dx * dx + dz * dz;
            if (dSq > maxSq) continue;
            const gh = tile.z[i]! * g.index.hStep - g.index.hOffset;
            const hM = tile.h[i]! * 0.5;
            const s = hash01(tx * 911 + ty * 353 + i * 1.37);
            const tall = hM > 14 && s > 0.86;
            const kind = tall ? 3 : s < 0.56 ? 0 : s < 0.88 ? 2 : 1;
            samples.push({
              x: east,
              y: gh + (tall ? hM + 1.5 : Math.min(hM * 0.55 + 2.5, 7.5)),
              z: -yN,
              size: tall ? 3.0 : 1.7 + s * 1.4,
              intensity: tall ? 1.5 : 0.72 + s * 0.7,
              kind,
              phase: s * Math.PI * 2,
              distSq: dSq,
            });
          }
        }
      }
    }

    if (samples.length > MAX_NIGHT_LIGHTS) {
      samples.sort((a, b) => a.distSq - b.distSq);
      samples.length = MAX_NIGHT_LIGHTS;
    }

    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const s = samples[i]!;
      this.posData[i * 3] = s.x;
      this.posData[i * 3 + 1] = s.y;
      this.posData[i * 3 + 2] = s.z;
      this.specData[i * 4] = s.size;
      this.specData[i * 4 + 1] = s.intensity;
      this.specData[i * 4 + 2] = s.kind;
      this.specData[i * 4 + 3] = s.phase;
    }
    this.geometry.instanceCount = n;
    this.posAttr.needsUpdate = true;
    this.specAttr.needsUpdate = true;
  }

  /** Build lights immediately around `(eastM, northM)` before the first frame. */
  prime(eastM: number, northM: number): void {
    this.rebuild(eastM, -northM);
  }

  /** Update night visibility, cloud-base urban skyglow uniforms, and spatial window around camera. */
  update(camera: Vector3, nowS: number): void {
    const rawNight = SKY_LIGHT.night + SKY_LIGHT.twilight * 0.42;
    const dayFade = Math.max(0, 1 - SKY_LIGHT.day * 2.2);
    const vis = Math.max(0, Math.min(1, ((rawNight - 0.30) / 0.45) * dayFade));
    this.uNightVis.value = vis;
    this.uTime.value = nowS;
    this.mesh.visible = vis > 0.01 && this.geometry.instanceCount > 0;

    // Update camera-relative Reykjavik & Keflavik urban skyglow anchors for cloud underside bounce
    const camNorth = -camera.z;
    wxTslUniforms.townGlow0.value.set(
      REYKJAVIK_GLOW.east - camera.x,
      REYKJAVIK_GLOW.north - camNorth,
      REYKJAVIK_GLOW.radiusM,
      vis * 0.95,
    );
    wxTslUniforms.townGlow1.value.set(
      KEFLAVIK_GLOW.east - camera.x,
      KEFLAVIK_GLOW.north - camNorth,
      KEFLAVIK_GLOW.radiusM,
      vis * 0.72,
    );

    if (vis <= 0.01) return;
    if (!Number.isFinite(this.lastBuildX) || Math.hypot(camera.x - this.lastBuildX, camera.z - this.lastBuildZ) > REBUILD_MOVE_M) {
      this.rebuild(camera.x, camera.z);
    }
  }

  get activeCount(): number {
    return this.geometry.instanceCount;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
