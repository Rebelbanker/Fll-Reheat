import { DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, NormalBlending, PlaneGeometry } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cameraWorldMatrix, clamp, cos, Discard, dot, float, Fn, If, instancedBufferAttribute,
  int, length, max, exp, mix, normalize, positionGeometry, pow, sin, smoothstep, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { GEOTHERMAL_SITES, type GeothermalSite } from '../data/geothermal';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { gnoise2Node, type TslVal } from './tsl/noiseNodes';

// Build C4b: steam over Iceland's geothermal sites (the power stations' columns, the fumarole fields' low wisps).
//
// Each site in range of the camera sends up soft white puffs that rise, drift with the wind at the site and grow as they go; a puff's
// whole life is worked out in the vertex shader from its birth time, so the CPU only writes a puff when it is born. A site that comes into
// range is filled with puffs of every age at once, so its column is already standing when it comes into view. The sprites are lit like the
// smoke in volumetricPuffs.ts (sun, horizon and zenith colours, silver rim towards the sun, haze with distance) but cost one cheap noise
// each, because a column close to the camera covers a lot of the screen. Looks only: nothing in the simulation reads them.

/** Sites further than this from the camera send up no new steam. */
export const STEAM_RANGE_M = 70_000;

export interface SteamPuffSpec {
  /** Where the puff starts, metres east and north of the site's point. */
  dx: number;
  dy: number;
  /** Metres across when born, and how many times its size it grows over its life (size = size * (1 + grow)). */
  size: number;
  grow: number;
  lifeS: number;
  /** Metres per second upward at the start. */
  riseMs: number;
  /** 0..1 how solid white (the column of a power station is thicker than a vent's wisp). */
  alpha: number;
}

/** Puffs per second a site sends up at `scale` 1 (scale carries the season and the effects level). */
export function steamPuffRate(site: GeothermalSite, scale = 1): number {
  if (scale <= 0) return 0;
  return (site.kind === 'plant' ? 2.0 : 2.2) * site.strength * scale;
}

/** How far a puff strays from its vent when a site has several vents (metres). */
const VENT_JITTER_M = 60;

function hash01(text: string, salt: number): number {
  let h = 2166136261 ^ Math.imul(salt + 1, 2654435761);
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * Where the steam leaves the ground at a site, as offsets from its point. A small site is one spread-out source (`null`). A wide one
 * (a power station with several wells and separators) gets a vent for about every 120 m of spread (up to 4), fixed by its name, so its steam
 * rises as a few thick columns rather than a thin scatter of separate puffs.
 */
export function steamVents(site: GeothermalSite): { dx: number; dy: number }[] | null {
  const n = Math.min(4, Math.floor(site.spreadM / 120));
  if (n < 2) return null;
  const reach = Math.max(site.spreadM - VENT_JITTER_M, 0);
  const vents: { dx: number; dy: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = hash01(site.id, i * 2) * Math.PI * 2;
    const r = reach * (0.35 + 0.65 * hash01(site.id, i * 2 + 1));
    vents.push({ dx: Math.cos(a) * r, dy: Math.sin(a) * r });
  }
  return vents;
}

const VENT_CACHE = new Map<string, { dx: number; dy: number }[] | null>();
function ventsOf(site: GeothermalSite): { dx: number; dy: number }[] | null {
  let v = VENT_CACHE.get(site.id);
  if (v === undefined) { v = steamVents(site); VENT_CACHE.set(site.id, v); }
  return v;
}

/** The look of one new puff, from a random source `rnd()` in [0, 1). Pure, so the plan is testable. */
export function steamPuffSpec(site: GeothermalSite, rnd: () => number): SteamPuffSpec {
  const a = rnd() * Math.PI * 2;
  const vents = ventsOf(site);
  let dx: number;
  let dy: number;
  if (vents) {
    const v = vents[Math.min(Math.floor(rnd() * vents.length), vents.length - 1)]!;
    const r = Math.sqrt(rnd()) * VENT_JITTER_M;
    dx = v.dx + Math.cos(a) * r;
    dy = v.dy + Math.sin(a) * r;
  } else {
    const r = Math.sqrt(rnd()) * site.spreadM;
    dx = Math.cos(a) * r;
    dy = Math.sin(a) * r;
  }
  if (site.kind === 'plant') {
    return {
      dx, dy,
      size: (28 + 26 * site.strength) * (0.8 + 0.4 * rnd()),
      grow: 3.8 + 1.4 * rnd(),
      lifeS: 40 + 15 * rnd(),
      riseMs: 5 + 3 * rnd(),
      alpha: 0.62 + 0.2 * site.strength * rnd() + 0.05 * rnd(),
    };
  }
  return {
    dx, dy,
    size: 6 + 12 * site.strength * (0.4 + 0.6 * rnd()),
    grow: 2.4 + 0.8 * rnd(),
    lifeS: 10 + 8 * rnd(),
    riseMs: 1.4 + 1.2 * rnd(),
    alpha: 0.4 + 0.15 * rnd(),
  };
}

/** Which sites are within `rangeM` of a point (metres on the local plane). */
export function steamSitesInRange(sites: readonly GeothermalSite[], x: number, y: number, rangeM = STEAM_RANGE_M): GeothermalSite[] {
  const r2 = rangeM * rangeM;
  return sites.filter((s) => (s.x - x) ** 2 + (s.y - y) ** 2 <= r2);
}

export interface SteamUpdate {
  /** The camera on the local plane (metres). */
  x: number;
  y: number;
  nowS: number;
  /** Season steam factor times the effects level (0 turns the emitting off; puffs already up fade out). */
  scale: number;
  groundAt: (x: number, y: number) => number;
  /** Wind (metres per second east and north) at a point and height above sea level. */
  windAt: (x: number, y: number, z: number) => { x: number; y: number };
}

/** A small deterministic random source (the looks must not depend on Math.random's mood, and tests can replay them). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export class SteamPlumes {
  readonly group = new Group();
  private readonly mesh: InstancedMesh;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly timing: Float32Array;
  private readonly visual: Float32Array;
  private readonly attrs: InstancedBufferAttribute[];
  private readonly uNow = uniform(0);
  private readonly rnd = lcg(0x51ea3);
  private readonly state = new Map<string, { active: boolean; carry: number }>();
  private next = 0;
  private dirty = false;
  private lastNowS: number | null = null;
  /** Counters for tools: calls to update(), the scale last given, sites in range, puffs written. */
  readonly stats = { updates: 0, lastScale: 0, lastNowS: 0, sitesActive: 0, spawned: 0 };

  constructor(private readonly sites: readonly GeothermalSite[] = GEOTHERMAL_SITES, private readonly maxPuffs = 900) {
    this.pos = new Float32Array(maxPuffs * 3);
    this.vel = new Float32Array(maxPuffs * 3);
    this.timing = new Float32Array(maxPuffs * 4);
    this.visual = new Float32Array(maxPuffs * 4);
    for (let i = 0; i < maxPuffs; i++) {
      this.timing[i * 4] = -1e9;
      this.timing[i * 4 + 1] = 1;
    }
    const mk = (a: Float32Array, n: number) => new InstancedBufferAttribute(a, n).setUsage(DynamicDrawUsage);
    const posAttr = mk(this.pos, 3);
    const velAttr = mk(this.vel, 3);
    const timingAttr = mk(this.timing, 4);
    const visualAttr = mk(this.visual, 4);
    this.attrs = [posAttr, velAttr, timingAttr, visualAttr];
    const aPos = instancedBufferAttribute(posAttr);
    const aVel = instancedBufferAttribute(velAttr);
    const aTiming = instancedBufferAttribute(timingAttr);
    const aVisual = instancedBufferAttribute(visualAttr);

    const vAlpha = varying(float(0), 'vSteamAlpha');
    const vAge = varying(float(0), 'vSteamAge');
    const vSeed = varying(float(0), 'vSteamSeed');
    const vUv = varying(vec2(0, 0), 'vSteamUv');
    const vDist = varying(float(0), 'vSteamDist');
    const vCamRight = varying(vec3(1, 0, 0), 'vSteamCR');
    const vCamUp = varying(vec3(0, 1, 0), 'vSteamCU');
    const vViewDir = varying(vec3(0, 0, -1), 'vSteamVD');

    const vertNode = Fn(() => {
      const birth = aTiming.x;
      const life = aTiming.y;
      const size0 = aTiming.z;
      const age = this.uNow.sub(birth);
      const clipOut = vec4(2.0, 2.0, 2.0, 1.0).toVar();
      const alphaOut = float(0.0).toVar();
      const dead = age.lessThan(0.0).or(age.greaterThan(life)).or(size0.lessThanEqual(0.0));
      If(dead.not(), () => {
        const k = clamp(age.div(life), 0.0, 1.0);
        const fadeIn = smoothstep(0.0, 0.08, k);
        const fadeOut = pow(float(1.0).sub(k), 0.9);
        vAge.assign(k);
        vSeed.assign(aVisual.y.mul(53.7));
        vUv.assign(uv());
        // Rising slows as the puff cools; wind carries it the whole time.
        const driftT = age.mul(float(1.0).sub(k.mul(0.42)));
        const center = aPos.add(aVel.mul(driftT));
        const size = size0.mul(float(1.0).add(aTiming.w.mul(pow(k, 0.72))));
        const camRight = cameraWorldMatrix.element(int(0)).xyz;
        const camUp = cameraWorldMatrix.element(int(1)).xyz;
        const rot = aVisual.y.mul(6.2831853).add(k.mul(0.5));
        const cr = cos(rot);
        const sr = sin(rot);
        const corner = positionGeometry.xy;
        const rotCorner = vec2(corner.x.mul(cr).sub(corner.y.mul(sr)), corner.x.mul(sr).add(corner.y.mul(cr)));
        const worldPos = center.add(camRight.mul(rotCorner.x).add(camUp.mul(rotCorner.y)).mul(size));
        const mv = cameraViewMatrix.mul(vec4(worldPos, 1.0));
        const dist = max(mv.z.negate(), 0.1);
        // A sprite the camera is inside of (or nearly) would wash the screen white: it thins out as the camera gets within its own size.
        const nearFade = smoothstep(size.mul(0.35), size.mul(1.3), dist);
        alphaOut.assign(fadeIn.mul(fadeOut).mul(nearFade).mul(aVisual.x));
        vDist.assign(dist);
        vCamRight.assign(camRight);
        vCamUp.assign(camUp);
        vViewDir.assign(normalize(worldPos.sub(cameraPosition)));
        clipOut.assign(cameraProjectionMatrix.mul(mv));
      });
      vAlpha.assign(alphaOut);
      return clipOut;
    })();

    const fragNode = Fn(() => {
      Discard(vAlpha.lessThanEqual(0.002));
      const c = vUv.sub(0.5);
      const r = length(c).mul(2.0);
      Discard(r.greaterThan(1.0));
      // Two cheap noise taps shape a ragged soft-edged puff.
      const p = c.mul(3.2).add(vec2(vSeed, vSeed.mul(0.61).add(vAge.mul(0.9))));
      const n1 = gnoise2Node(p);
      const n2 = gnoise2Node(p.mul(2.3).add(vec2(7.1, 3.7)));
      const edge = r.add(float(0.5).sub(n1).mul(0.46)).add(float(0.5).sub(n2).mul(0.2));
      const dens = clamp(float(1.0).sub(smoothstep(0.08, 1.0, edge)), 0.0, 1.0).mul(smoothstep(1.0, 0.86, r));
      Discard(dens.lessThanEqual(0.004));

      const sunElev = clamp(atmoUniforms.sunDir.y.mul(2.2).add(0.28), 0.08, 1.0);
      const cosSunView = clamp(dot(vViewDir, atmoUniforms.sunDir), 0.0, 1.0);
      const silver = pow(cosSunView, 4.0).mul(float(1.0).sub(dens.mul(0.5))).mul(0.5).mul(sunElev);
      // The side of the puff that faces the sun (on screen) is lit, the far side is in its own shade.
      const sunScreen = vec2(dot(atmoUniforms.sunDir, vCamRight), dot(atmoUniforms.sunDir, vCamUp));
      const sunFacing = clamp(float(0.55).add(dot(c.mul(2.0), sunScreen).mul(0.6)), 0.0, 1.0);
      const shadowCol = mix(atmoUniforms.zenith.mul(0.42), atmoUniforms.horizon.mul(0.66), 0.55).mul(0.72);
      const litCol = mix(atmoUniforms.horizon.mul(0.96), atmoUniforms.sunTint.mul(1.12), 0.4).mul(1.9);
      const col = mix(shadowCol, litCol, sunFacing.mul(sunElev)).add(atmoUniforms.sunTint.mul(silver).mul(0.9)).toVar();
      const haze = float(1.0).sub(exp(vDist.mul(-0.000042)));
      // Steam is white, not the sun's colour: pull the warmth most of the way out before the haze goes in.
      const lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col.assign(mix(vec3(lum, lum, lum), col, 0.5));
      col.assign(mix(col, atmoUniforms.horizon, haze.mul(0.76)));
      return vec4(col, clamp(vAlpha.mul(dens), 0.0, 0.92));
    })();

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.blending = NormalBlending;
    mat.vertexNode = vertNode;
    mat.fragmentNode = fragNode as unknown as TslVal;
    this.mesh = new InstancedMesh(new PlaneGeometry(1, 1), mat, maxPuffs);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11; // after the cloud composite (10): a transparent draw that writes no depth would otherwise be covered by clouds wherever it sits against sky
    const identity = new Matrix4();
    for (let i = 0; i < maxPuffs; i++) this.mesh.setMatrixAt(i, identity);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.mesh);
  }

  /** Writes one puff born at `birthS` (the three.js axes: x east, y up, z minus north). */
  private spawn(site: GeothermalSite, spec: SteamPuffSpec, birthS: number, update: SteamUpdate): void {
    const sx = site.x + spec.dx;
    const sy = site.y + spec.dy;
    const g = update.groundAt(sx, sy);
    const wind = update.windAt(sx, sy, g + 150);
    const i = this.next;
    this.next = (this.next + 1) % this.maxPuffs;
    this.pos[i * 3] = sx;
    // Born clear of the ground by the half of its size it will have in a few seconds, or the terrain cuts a flat bottom into it.
    this.pos[i * 3 + 1] = Math.max(g, 0) + 2 + 0.45 * spec.size;
    this.pos[i * 3 + 2] = -sy;
    this.vel[i * 3] = wind.x * 0.85;
    this.vel[i * 3 + 1] = spec.riseMs;
    this.vel[i * 3 + 2] = -wind.y * 0.85;
    this.timing[i * 4] = birthS;
    this.timing[i * 4 + 1] = spec.lifeS;
    this.timing[i * 4 + 2] = spec.size;
    this.timing[i * 4 + 3] = spec.grow;
    this.visual[i * 4] = spec.alpha;
    this.visual[i * 4 + 1] = this.rnd();
    this.dirty = true;
    this.stats.spawned++;
  }

  /** Once a frame: sends up new puffs at the sites in range, and moves the clock the puffs are aged by. */
  update(u: SteamUpdate): void {
    this.uNow.value = u.nowS;
    this.stats.updates++;
    this.stats.lastScale = u.scale;
    this.stats.lastNowS = u.nowS;
    this.stats.sitesActive = 0;
    const elapsed = this.lastNowS === null ? 0 : Math.min(Math.max(u.nowS - this.lastNowS, 0), 3);
    this.lastNowS = u.nowS;
    const r2 = STEAM_RANGE_M * STEAM_RANGE_M;
    for (const site of this.sites) {
      let st = this.state.get(site.id);
      if (!st) { st = { active: false, carry: 0 }; this.state.set(site.id, st); }
      const inRange = (site.x - u.x) ** 2 + (site.y - u.y) ** 2 <= r2 && u.scale > 0;
      if (!inRange) { st.active = false; continue; }
      this.stats.sitesActive++;
      const rate = steamPuffRate(site, u.scale);
      if (!st.active) {
        // A site coming into range gets a standing column: puffs of every age at once.
        st.active = true;
        const n = Math.min(Math.round(rate * 46), 140);
        for (let k = 0; k < n; k++) {
          const spec = steamPuffSpec(site, this.rnd);
          this.spawn(site, spec, u.nowS - this.rnd() * spec.lifeS * 0.98, u);
        }
        st.carry = 0;
      } else {
        // Puffs are born through the time since the last frame (not just at its end), so a slow frame still gets its share.
        st.carry += rate * elapsed;
        while (st.carry >= 1) {
          st.carry -= 1;
          this.spawn(site, steamPuffSpec(site, this.rnd), u.nowS - this.rnd() * elapsed, u);
        }
      }
    }
    if (this.dirty) {
      for (const a of this.attrs) a.needsUpdate = true;
      this.dirty = false;
    }
  }

  /** The numbers of the newest puff written (for tools). */
  newest(): { pos: number[]; vel: number[]; timing: number[]; visual: number[] } {
    const i = (this.next + this.maxPuffs - 1) % this.maxPuffs;
    return { pos: [...this.pos.subarray(i * 3, i * 3 + 3)], vel: [...this.vel.subarray(i * 3, i * 3 + 3)], timing: [...this.timing.subarray(i * 4, i * 4 + 4)], visual: [...this.visual.subarray(i * 4, i * 4 + 4)] };
  }

  /** Puffs alive at `nowS` (for tests and the debug stats). */
  aliveCount(nowS: number): number {
    let n = 0;
    for (let i = 0; i < this.maxPuffs; i++) {
      const age = nowS - this.timing[i * 4]!;
      if (age >= 0 && age <= this.timing[i * 4 + 1]! && this.timing[i * 4 + 2]! > 0) n++;
    }
    return n;
  }
}
