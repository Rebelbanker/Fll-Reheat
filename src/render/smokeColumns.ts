import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh } from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cross, Discard, dot, exp, float, Fn, length,
  max, mix, normalize, positionGeometry, pow, smoothstep, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { plumePath, type PlumePoint, type SmokeWind } from './smokeWind';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { gnoise2Node, type TslVal } from './tsl/noiseNodes';

// Columns of smoke over things that burn where they stand (ADR-078, ADR-082). Each is one strip of cloth turned to the camera, laid along the
// line the wind carries the smoke, with the smoke moving along it in the shader: it is there from the first frame, can be seen from far away
// and costs one draw call for all.

const STEPS = 24;
const VERTS = (STEPS + 1) * 2;
/** How long smoke stays thick enough to see (s). */
const LASTS_S = 75;
/** A line is worked out again this often, as the wind changes (s). */
const AGAIN_S = 20;

export interface Fire {
  /** Something that stays the same for this fire. */
  key: string | number;
  /** On the map, metres east and north. */
  x: number;
  y: number;
  /** Height of its foot above the sea, and as it is drawn (lowered with the curve of the Earth). */
  z: number;
  drawnY: number;
  /** Heat, megawatts. */
  mw: number;
  /** Half the width of the smoke where it starts. */
  footM: number;
  /** 1 burning black, 0 only smouldering. */
  heat: number;
  /** How long it has burned, if not for long (s): the smoke has only got so far. */
  ageS?: number;
}

const TOP_M = 900;

export class SmokeColumns {
  readonly mesh: Mesh;
  private readonly mid: BufferAttribute;
  private readonly along: BufferAttribute;
  private readonly form: BufferAttribute;
  private readonly look: BufferAttribute;
  private readonly uNow = uniform(0);
  private readonly lines = new Map<string | number, { line: PlumePoint[]; at: number }>();

  /** `most` fires at once. `groundAt` lifts smoke over a hillside it blows against. */
  constructor(private readonly most: number, private readonly wind: SmokeWind, private readonly groundAt: (x: number, y: number) => number) {
    const n = most * VERTS;
    const mk = (size: number): BufferAttribute => new BufferAttribute(new Float32Array(n * size), size).setUsage(DynamicDrawUsage);
    this.mid = mk(3);
    this.along = mk(3);
    this.form = mk(4);
    this.look = mk(3);
    const idx: number[] = [];
    for (let c = 0; c < most; c++) {
      for (let i = 0; i < STEPS; i++) {
        const k = c * VERTS + i * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', this.mid);
    geo.setAttribute('aAlong', this.along);
    geo.setAttribute('aForm', this.form);
    geo.setAttribute('aLook', this.look);
    geo.setIndex(idx);
    geo.setDrawRange(0, 0);
    const aAlong = attribute('aAlong', 'vec3') as unknown as TslVal;
    const aForm = attribute('aForm', 'vec4') as unknown as TslVal; // side, share of the way, turns so far, half width
    const aLook = attribute('aLook', 'vec3') as unknown as TslVal; // seed, heat, turns a second
    const vUv = varying(vec2(0, 0), 'vColUv');
    const vSeed = varying(float(0), 'vColSeed');
    const vHeat = varying(float(0), 'vColHeat');
    const vDist = varying(float(0), 'vColDist');
    const vNear = varying(float(1), 'vColNear');
    const vSun = varying(float(0), 'vColSun');
    const vRoll = varying(float(0), 'vColRoll');
    const vRate = varying(float(0), 'vColRate');

    const vertNode = Fn(() => {
      const toCam = cameraPosition.sub(positionGeometry);
      const dist = length(toCam);
      const side = normalize(cross(aAlong, toCam));
      // Never thinner than a pixel or two, or far columns would drop out between the pixels.
      const wide = max(aForm.w, dist.mul(0.0011));
      const world = positionGeometry.add(side.mul(aForm.x).mul(wide));
      vUv.assign(aForm.xy);
      vRoll.assign(aForm.z);
      vSeed.assign(aLook.x);
      vHeat.assign(aLook.y);
      vRate.assign(aLook.z);
      vDist.assign(dist);
      vNear.assign(smoothstep(wide.mul(0.4), wide.mul(2.0), dist));
      vSun.assign(dot(side, atmoUniforms.sunDir));
      return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(world, 1.0)));
    })();

    const fragNode = Fn(() => {
      const t = vUv.y;
      const s = vUv.x;
      const p = vec2(s.mul(1.35).add(vSeed), vRoll.sub(this.uNow.mul(vRate)).mul(1.1));
      const n1 = gnoise2Node(p);
      const n2 = gnoise2Node(p.mul(2.1).add(vec2(3.7, this.uNow.mul(-0.25))));
      const n3 = gnoise2Node(p.mul(4.7).add(vec2(9.1, this.uNow.mul(-0.6))));
      const billow = n1.mul(0.55).add(n2.mul(0.3)).add(n3.mul(0.15));
      // The noise eats into the edge, more so higher up where the smoke is torn.
      const edge = abs(s.add(n1.sub(0.5).mul(0.75))).add(float(0.5).sub(billow).mul(mix(1.1, 1.9, t)));
      const body = float(1.0).sub(smoothstep(0.32, 0.92, edge)).mul(smoothstep(1.0, 0.86, abs(s)));
      const thin = mix(0.5, 1.45, vHeat).mul(pow(float(1.0).sub(t), 0.8)).mul(smoothstep(0.0, 0.012, t));
      const alpha = clamp(body.mul(thin).mul(vNear), 0.0, 0.95);
      Discard(alpha.lessThanEqual(0.004));

      const sunUp = clamp(atmoUniforms.sunDir.y.mul(2.2).add(0.28), 0.05, 1.0);
      const lit = clamp(float(0.5).add(s.mul(vSun).mul(0.55)).add(billow.sub(0.5).mul(1.9)), 0.0, 1.0);
      const light = mix(mix(atmoUniforms.zenith, atmoUniforms.horizon, 0.6).mul(0.5), mix(atmoUniforms.horizon, atmoUniforms.sunTint, 0.4).mul(1.5), lit.mul(sunUp));
      const grey = dot(light, vec3(0.2126, 0.7152, 0.0722));
      // Oily black over a fire, thinning to brown grey; pale grey once it only smoulders.
      const soot = mix(float(0.34), mix(0.055, 0.17, t), smoothstep(0.1, 0.6, vHeat));
      const col = mix(light, vec3(grey, grey, grey), 0.5).mul(vec3(1.0, 0.96, 0.92)).mul(soot);
      const haze = float(1.0).sub(exp(vDist.mul(-0.000032))).mul(0.8);
      return vec4(mix(col, atmoUniforms.horizon, haze), alpha);
    })();

    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.side = 2;
    mat.vertexNode = vertNode;
    mat.fragmentNode = fragNode as unknown as TslVal;
    this.mesh = new Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11; // after the clouds, like all smoke
    this.mesh.visible = false;
  }

  /** Draw these fires, given farthest first, so that near smoke covers far smoke. */
  set(fires: ReadonlyArray<Fire>, nowS: number): void {
    const n = Math.min(fires.length, this.most);
    for (let c = 0; c < n; c++) this.lay(c, fires[c]!, nowS);
    if (this.lines.size > n) {
      const kept = new Set(fires.map((f) => f.key));
      for (const k of this.lines.keys()) if (!kept.has(k)) this.lines.delete(k);
    }
    this.mesh.visible = n > 0;
    this.mesh.geometry.setDrawRange(0, n * STEPS * 6);
    if (n > 0) this.mid.needsUpdate = this.along.needsUpdate = this.form.needsUpdate = this.look.needsUpdate = true;
  }

  private lineOf(f: Fire, nowS: number): PlumePoint[] {
    const old = this.lines.get(f.key);
    const growing = f.ageS !== undefined && f.ageS < LASTS_S + 2;
    if (old && !growing && nowS >= old.at && nowS - old.at < AGAIN_S) return old.line;
    const line = plumePath(f.mw, TOP_M, growing ? Math.max(2, Math.min(LASTS_S, f.ageS!)) : LASTS_S, STEPS, (up) => this.wind.at(f.x, f.y, f.z + up));
    this.lines.set(f.key, { line, at: nowS });
    return line;
  }

  private lay(c: number, f: Fire, nowS: number): void {
    const line = this.lineOf(f, nowS);
    const seed = typeof f.key === 'number' ? f.key : [...f.key].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 9973, 7);
    let path = 0;
    let turns = 0;
    let wide = f.footM;
    const at = c * VERTS;
    let ox = 0, oy = 0, oz = 0;
    for (let i = 0; i <= STEPS; i++) {
      const p = line[i]!;
      const q = line[Math.min(STEPS, i + 1)]!;
      const b = line[Math.max(0, i - 1)]!;
      const step = i === 0 ? 0 : Math.hypot(p.e - b.e, p.n - b.n, p.up - b.up);
      path += step;
      const was = wide;
      wide = f.footM + Math.min(0.4 * p.up, 0.1 * path);
      turns += (2 * step) / (was + wide);
      // Over rising ground the smoke is pushed up the slope.
      const lift = Math.max(0, Math.max(0, this.groundAt(f.x + p.e, f.y + p.n)) + (i === 0 ? 0 : 0.5 * wide) - (f.z + p.up));
      const x = f.x + p.e, y = f.drawnY + p.up + lift, z = -(f.y + p.n);
      ox = q.e - b.e;
      oy = q.up - b.up;
      oz = -(q.n - b.n);
      const l = Math.hypot(ox, oy, oz) || 1;
      for (let s = 0; s < 2; s++) {
        const v = at + i * 2 + s;
        this.mid.setXYZ(v, x, y, z);
        this.along.setXYZ(v, ox / l, l > 1e-3 ? oy / l : 1, oz / l);
        this.form.setXYZW(v, s === 0 ? -1 : 1, p.t / line[STEPS]!.t, turns, wide);
      }
    }
    const rate = turns / Math.max(1, line[STEPS]!.t);
    for (let v = at; v < at + VERTS; v++) this.look.setXYZ(v, (seed % 97) * 7.31, Math.min(1, Math.max(0, f.heat)), rate);
  }

  update(nowS: number): void {
    this.uNow.value = nowS % 100_000;
  }
}
