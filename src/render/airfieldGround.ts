import { BufferAttribute, BufferGeometry, Color, DataTexture, Group, LinearFilter, Mesh, RepeatWrapping, RGBAFormat, ShapeUtils, UnsignedByteType, Vector2 } from 'three';
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, cameraPosition, clamp, dot, exp, float, floor, Fn, fract, fwidth, length, max, min, mix, normalWorldGeometry, normalize, positionLocal,
  positionWorld, pow, smoothstep, sqrt, step, texture, transformNormalToView, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { runwayCoords, runwayFrame, type RunwaySpec, type World } from '../sim';
import { LayoutIndex, bearingVector, segmentDistance, type AirfieldLayout, type PavementKind } from '../world/airfieldLayout';
import type { WorldGrid } from '../world/grid';
import { meshHeightAt } from '../world/tileMesh';
import { PAVING_FRINGE_M, pavingRim, pavingRimMaterial, runwayDetailTexture } from './airfield';
import { LIGHT_COLOURS, buildRunwayLightSprites } from './runwayLights';
import { getEnvTexture } from './textureLoader';
import { applyPlanetCurvatureLocalNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, hash21Node, stochasticTileNode, type TslVal } from './tsl/noiseNodes';
import { wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';
import { wetGroundReflection } from './wetReflection';
import { offsetUnits } from './depthDir';

// Taxiways, ramps, closed strips and the paint on them, from an airfield's layout. Everything is cut along the lines of the triangles the ground itself is
// drawn with, so that it lies on the ground to the millimetre however uneven that is, and can be laid close to it without the ground showing through.

// The offset in the materials is in pixels of slope: much more and the ground shows in front of the wheels, and the paint in front of the aircraft, from afar.
const LIFT_M = 0.2;
const PAINT_LIFT_M = 0.035;
/** The 64 m ground triangles cut in four each way: the levelled ground round a runway bends within one. */
const CUT_M = 16;
const EDGE_LINE_IN_M = 1.1;
const TAXI_LIGHT_M = 45;

/** x, y and whatever else is carried from corner to corner. */
type Vert = number[];

/** Cuts a flat polygon with the lines `value(v) = k * step` and hands on the pieces. */
function slice(poly: Vert[], value: (v: Vert) => number, stepM: number, out: (piece: Vert[]) => void): void {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of poly) {
    lo = Math.min(lo, value(v));
    hi = Math.max(hi, value(v));
  }
  let rest = poly;
  for (let k = Math.floor(lo / stepM + 1e-6) + 1; k * stepM < hi - 1e-4 && rest.length >= 3; k++) {
    const at = k * stepM;
    const below: Vert[] = [];
    const above: Vert[] = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      const b = rest[(i + 1) % rest.length]!;
      const da = value(a) - at;
      const db = value(b) - at;
      if (da <= 0) below.push(a);
      if (da >= 0) above.push(a);
      if (da * db < 0) {
        const t = da / (da - db);
        const m = a.map((v, j) => v + (b[j]! - v) * t);
        below.push(m);
        above.push(m);
      }
    }
    if (below.length >= 3) out(below);
    rest = above;
  }
  if (rest.length >= 3) out(rest);
}

/** Collects triangles that follow the drawn ground. */
class Draper {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly extra: number[][];
  readonly index: number[] = [];
  private seen = new Map<string, number>();

  constructor(private readonly height: (x: number, y: number) => number, private readonly grid: WorldGrid | null, private readonly sizes: readonly number[]) {
    this.extra = sizes.map(() => []);
  }

  vertex(v: Vert, dropM = 0, id = ''): number {
    const key = `${Math.round(v[0]! * 50)},${Math.round(v[1]! * 50)},${dropM},${id}`;
    const known = id ? this.seen.get(key) : undefined;
    if (known !== undefined) return known;
    const [x, y] = v as [number, number];
    const n = this.pos.length / 3;
    const h = this.height(x, y);
    this.pos.push(x, h - dropM, -y);
    const dx = this.height(x + 8, y) - this.height(x - 8, y);
    const dy = this.height(x, y + 8) - this.height(x, y - 8);
    const k = 1 / Math.hypot(dx, dy, 16);
    this.nor.push(-dx * k, 16 * k, dy * k);
    let at = 2;
    this.sizes.forEach((size, i) => {
      for (let j = 0; j < size; j++) this.extra[i]!.push(v[at++] ?? 0);
    });
    if (id) this.seen.set(key, n);
    return n;
  }

  /** `id`: corners with the same place and id are shared. */
  polygon(poly: Vert[], id = ''): void {
    const x0 = this.grid?.x0 ?? 0;
    const y1 = this.grid?.y1 ?? 0;
    slice(poly, (v) => v[0]! - x0, CUT_M, (a) =>
      slice(a, (v) => y1 - v[1]!, CUT_M, (b) =>
        slice(b, (v) => v[0]! - x0 + (y1 - v[1]!), CUT_M, (c) => {
          const first = this.vertex(c[0]!, 0, id);
          let prev = this.vertex(c[1]!, 0, id);
          for (let i = 2; i < c.length; i++) {
            const next = this.vertex(c[i]!, 0, id);
            const area = (c[i - 1]![0]! - c[0]![0]!) * (c[i]![1]! - c[0]![1]!) - (c[i - 1]![1]! - c[0]![1]!) * (c[i]![0]! - c[0]![0]!);
            if (Math.abs(area) > 1e-4) this.index.push(...(area > 0 ? [first, prev, next] : [first, next, prev]));
            prev = next;
          }
        })));
  }

  geometry(names: readonly string[]): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    names.forEach((name, i) => g.setAttribute(name, new BufferAttribute(new Float32Array(this.extra[i]!), this.sizes[i]!)));
    g.setIndex(this.index);
    g.computeBoundingSphere();
    return g;
  }
}

/** Weights the ground shader mixes by: concrete, closed strip, gravel. */
const KIND: Record<PavementKind, [number, number, number]> = { asphalt: [0, 0, 0], concrete: [1, 0, 0], old: [0, 1, 0], gravel: [0, 0, 1] };

interface EdgePiece {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Outward normal. */
  nx: number;
  ny: number;
  kind: PavementKind;
}

/** The outlines of the paving in pieces of 16 m or less, only where open ground lies beyond them. */
function openEdges(layout: AirfieldLayout, runways: readonly RunwaySpec[]): EdgePiece[] {
  const index = new LayoutIndex([{ ...layout, buildings: [] }]);
  const houses = new LayoutIndex([{ ...layout, pavements: [] }]);
  const frames = runways.map(runwayFrame);
  const onRunway = (x: number, y: number): boolean => frames.some((f) => {
    const c = runwayCoords(f, x, y);
    return Math.abs(c.across) < f.spec.widthM / 2 + 0.5 && c.along > -61 && c.along < f.length + 61;
  });
  const out: EdgePiece[] = [];
  for (const p of layout.pavements) {
    for (const r of [p.ring, ...(p.holes ?? [])]) {
      for (let k = 0, q = r.length - 2; k < r.length; q = k, k += 2) {
        const [x0, y0, x1, y1] = [r[q]!, r[q + 1]!, r[k]!, r[k + 1]!];
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (len < 0.05) continue;
        let nx = (y1 - y0) / len;
        let ny = -(x1 - x0) / len;
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        if (index.at(mx + nx * 0.3, my + ny * 0.3) !== null && index.at(mx - nx * 0.3, my - ny * 0.3) === null) {
          nx = -nx;
          ny = -ny;
        }
        const n = Math.ceil(len / CUT_M);
        for (let s = 0; s < n; s++) {
          const at = (t: number): [number, number] => [x0 + ((x1 - x0) * t) / n, y0 + ((y1 - y0) * t) / n];
          const [ax, ay] = at(s);
          const [bx, by] = at(s + 1);
          const ox = (ax + bx) / 2 + nx * 1.5;
          const oy = (ay + by) / 2 + ny * 1.5;
          if (index.at(ox, oy) === null && !onRunway(ox, oy) && houses.at((ax + bx) / 2, (ay + by) / 2) === null) out.push({ ax, ay, bx, by, nx, ny, kind: p.kind });
        }
      }
    }
  }
  return out;
}

/** Snow lying on paving: ploughed taxiways keep a few drifts, closed strips are left as they are. `w` = (concrete, closed, gravel). */
function snowOn(p: TslVal, w: TslVal): TslVal {
  const drift = gnoise2Node(p.div(vec2(47.0, 21.0) as unknown as TslVal)).mul(0.72).add(gnoise2Node(p.div(5.3)).mul(0.28));
  const roadSnow = clamp(climateTslUniforms.roadSnow, 0.0, 1.0);
  const amount = roadSnow.mul(max(float(0.20), max(w.y.mul(0.72), w.z.mul(0.55))));
  return smoothstep(float(1.0).sub(amount), float(1.12).sub(amount.mul(0.9)), drift);
}

let pavingMaterial: MeshPhysicalNodeMaterial | null = null;
let rimMaterial: MeshPhysicalNodeMaterial | null = null;

function makePavingMaterial(): MeshPhysicalNodeMaterial {
  const mat = new MeshPhysicalNodeMaterial({ roughness: 0.85, metalness: 0.03, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: offsetUnits(-7) });
  const detail = texture(runwayDetailTexture());
  const asphaltTex = getEnvTexture('runway-asphalt-color');
  const fallbackAsphalt = new DataTexture(new Uint8Array([140, 142, 146, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  fallbackAsphalt.wrapS = RepeatWrapping;
  fallbackAsphalt.wrapT = RepeatWrapping;
  fallbackAsphalt.minFilter = LinearFilter;
  fallbackAsphalt.magFilter = LinearFilter;
  fallbackAsphalt.needsUpdate = true;
  const asphaltNode = texture(asphaltTex ?? fallbackAsphalt);
  const concreteTex = getEnvTexture('apron-concrete-color');
  const fallbackConcrete = new DataTexture(new Uint8Array([194, 194, 194, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  fallbackConcrete.wrapS = RepeatWrapping;
  fallbackConcrete.wrapT = RepeatWrapping;
  fallbackConcrete.minFilter = LinearFilter;
  fallbackConcrete.magFilter = LinearFilter;
  fallbackConcrete.needsUpdate = true;
  const concreteNode = texture(concreteTex ?? fallbackConcrete);
  const hasAsphalt = asphaltTex ? 1.0 : 0.0;
  const hasConcrete = concreteTex ? 1.0 : 0.0;
  const kind = varying(attribute('aKind', 'vec3')) as unknown as TslVal;
  const axis = varying(attribute('aAxis', 'vec2')) as unknown as TslVal;
  const p = positionWorld.xz as unknown as TslVal;
  const distXZ = length(positionWorld.sub(cameraPosition).xz);
  const microFade = float(1.0).sub(smoothstep(18.0, 95.0, distXZ));
  const detMicro = stochasticTileNode(detail, p, 4.5, 16.0, vec4(0.5, 0.5, 0.80, 0.5));
  const detMeso = stochasticTileNode(detail, p, 24.0, 63.0, vec4(0.5, 0.5, 0.80, 0.5));
  const detA = mix(detMeso, detMicro, microFade);
  const detB = detail.sample(p.div(71.0).add(vec2(0.37, 0.61)));
  const asphMicro = stochasticTileNode(asphaltNode, p, 4.5, 16.0, vec4(0.102, 0.102, 0.102, 1.0)).rgb;
  const asphMeso = stochasticTileNode(asphaltNode, p, 19.0, 55.0, vec4(0.102, 0.102, 0.102, 1.0)).rgb;
  const asphTexCol = mix(asphMeso, asphMicro.mul(0.58).add(asphMeso.mul(0.42)), microFade);
  const concMicro = stochasticTileNode(concreteNode, p, 4.8, 17.0, vec4(0.526, 0.481, 0.405, 1.0)).rgb;
  const concMeso = stochasticTileNode(concreteNode, p, 18.0, 47.0, vec4(0.526, 0.481, 0.405, 1.0)).rgb;
  const concreteSample = mix(concMeso, concMicro.mul(0.55).add(concMeso.mul(0.45)), microFade);
  const concrete = kind.x;
  const closed = kind.y;
  const gravel = kind.z;
  const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
  const hard = float(1.0).sub(gravel);
  const puddle = smoothstep(0.50, 0.78, detB.a.mul(0.68).add(detA.a.mul(0.32))).mul(wet).mul(hard);

  // Slabs of 6 m, each poured a little lighter or darker, with a dark tar joint round them. Asphalt was laid in strips 7.5 m wide.
  const along = vec2(dot(p, axis), dot(p, vec2(axis.y.negate(), axis.x)));
  const slab = along.div(6.1);
  const tone = hash21Node(floor(slab) as unknown as TslVal);
  const inSlab = abs(fract(slab).sub(0.5));
  const px = max(fwidth(along.x), fwidth(along.y));
  const joint = float(1.0).sub(smoothstep(0.02, float(0.06).add(px), float(0.5).sub(max(inSlab.x, inSlab.y)).mul(6.1))).mul(float(0.10).div(max(px, 0.10)).clamp(0.12, 1.0));
  const blotch = gnoise2Node(p.div(37.0)).mul(0.6).add(gnoise2Node(p.div(9.0)).mul(0.4));
  const patchCell = floor(p.div(vec2(31.0, 19.0) as unknown as TslVal)) as unknown as TslVal;
  const mended = step(0.86, hash21Node(patchCell));

  const procAsphalt = mix(vec3(0.062, 0.064, 0.068), vec3(0.104, 0.105, 0.107), blotch).mul(mix(1.0, 0.88, mended));
  const texAsphalt = asphTexCol.mul(vec3(0.84, 0.86, 0.90)).mul(mix(0.88, 1.12, blotch)).mul(mix(1.0, 0.84, mended));
  const asphaltCol = mix(procAsphalt, texAsphalt, hasAsphalt);
  const concreteDetail = mix(vec3(1.0), clamp(concreteSample.div(vec3(0.526, 0.481, 0.405)), vec3(0.55), vec3(1.40)), hasConcrete);
  const concreteCol = vec3(0.115, 0.113, 0.108).mul(concreteDetail).mul(mix(0.92, 1.05, tone)).mul(mix(0.76, 1.08, blotch)).mul(float(1.0).sub(joint.mul(0.62)));
  const tuft = smoothstep(0.60, 0.72, gnoise2Node(p.div(4.3)).mul(0.6).add(detA.b.mul(0.45)));
  const oldCol = mix(vec3(0.125, 0.122, 0.116).mul(mix(0.78, 1.15, blotch)), vec3(0.095, 0.088, 0.062), tuft.mul(0.6));
  const gravelCol = mix(vec3(0.072, 0.066, 0.058), vec3(0.128, 0.118, 0.104), blotch.mul(0.6).add(detA.b.mul(0.4))).mul(climateTslUniforms.gravelTint);
  const dry = mix(mix(mix(asphaltCol, concreteCol, concrete), oldCol, closed), gravelCol, gravel);
  const dryDet = dry.mul(mix(0.90, 1.10, detA.b));
  const porousWet = pow(dryDet.max(vec3(0.002)), vec3(float(1.0).add(wet.mul(mix(0.44, 0.25, gravel)))));
  const base = mix(dryDet, porousWet, wet.mul(0.88)).mul(mix(1.0, 0.54, wet.mul(0.76).add(puddle.mul(0.24))));
  const snow = snowOn(p, kind).toVar();
  mat.colorNode = mix(base, mix(vec3(0.74, 0.81, 0.90), vec3(0.91, 0.94, 0.97), detA.b), snow.mul(0.9));
  const rough = mix(float(0.88).mul(mix(0.88, 1.06, detA.b)), mix(float(0.28), float(0.45), gravel), wet.mul(0.80));
  const slope = detA.rg.mul(2.0).sub(1.0).mul(mix(0.055, 0.12, max(gravel, closed))).mul(float(1.0).sub(puddle.mul(0.92)));
  const toksvig = clamp(dot(slope, slope).mul(0.85), 0.0, 0.12).mul(float(1.0).sub(puddle));
  const roughClean = clamp(sqrt(rough.mul(rough).add(toksvig)), 0.05, 0.96);
  mat.roughnessNode = mix(mix(roughClean, float(0.045), puddle), float(0.72), snow.mul(0.85));
  mat.clearcoatNode = clamp(puddle.mul(0.92).add(wet.mul(0.14).mul(hard)), 0.0, 1.0).mul(float(1.0).sub(snow));
  mat.clearcoatRoughnessNode = mix(float(0.40), float(0.03), puddle);
  mat.normalNode = transformNormalToView(normalize(normalWorldGeometry.add(vec3(slope.x, 0.0, slope.y))));
  shareGroundLight(mat);
  const mirror = clamp(puddle.mul(0.78).add(wet.mul(0.12).mul(hard)), 0.0, 1.0);
  const refl = wetGroundReflection(positionWorld.sub(cameraPosition), normalize(normalWorldGeometry.add(vec3(slope.x.mul(0.35), 0.0, slope.y.mul(0.35)))), mirror).toVar();
  mat.emissiveNode = refl.xyz.mul(mix(float(0.60), float(1.0), atmoUniforms.skyLight.x));
  mat.specularIntensityNode = float(1.0).sub(refl.w.mul(0.6));
  return mat;
}

/** Bends with the planet, and lies in the shade of clouds and hills like the ground around it. */
export function shareGroundLight(mat: MeshStandardNodeMaterial | MeshPhysicalNodeMaterial): void {
  const rel = positionWorld.sub(cameraPosition);
  const trueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const sun = wxGroundSunVisNode(vec2(rel.x, rel.z.negate()), trueY);
  mat.positionNode = applyPlanetCurvatureLocalNode(positionLocal);
  mat.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, sun))) as never;
}

/** What a piece of paint is: a line, a holding position, an oil stain, the dark lane the wheels and exhausts leave. */
const INK = { line: 0, hold: 1, stain: 2, lane: 3 } as const;
const YELLOW = new Color('#d9a520');
const WHITE = new Color('#d6d5cc');
const DARK = new Color('#0b0b0c');

let paintMaterial: MeshStandardNodeMaterial | null = null;

function makePaintMaterial(): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ roughness: 0.7, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3.5, polygonOffsetUnits: offsetUnits(-12) });
  const line = varying(attribute('aLine', 'vec4')) as unknown as TslVal; // across, along, half width (metres), what it is
  const ink = varying(attribute('aInk', 'vec3')) as unknown as TslVal;
  const p = positionWorld.xz as unknown as TslVal;
  const u = line.x;
  const v = line.y;
  const half = line.z;
  const pu = max(fwidth(u), 0.001);
  const pv = max(fwidth(v), 0.001);
  /** How much of the pixel a band of this half width covers: lines thinner than a pixel fade instead of breaking up. */
  const band = (d: TslVal, h: TslVal, pix: TslVal): TslVal => clamp(h.sub(abs(d)).div(pix).add(0.5), 0.0, 1.0).mul(min(float(1.0), h.mul(2.0).div(pix)));
  const is = (k: number): TslVal => float(1.0).sub(step(0.5, abs(line.w.sub(k))));
  const lineA = band(u, half, pu);
  const w = float(0.15) as unknown as TslVal;
  const dashes = smoothstep(-0.1, 0.1, abs(fract(u.div(1.8)).sub(0.5)).sub(0.25));
  const holdA = max(max(band(v.sub(0.6), w, pv), band(v.sub(1.2), w, pv)), max(band(v.sub(1.8), w, pv), band(v.sub(2.4), w, pv)).mul(mix(dashes, 0.5, smoothstep(0.4, 1.2, pu)))).mul(step(abs(u), half));
  const r2 = u.mul(u).add(v.mul(v)).div(half.mul(half));
  const stainA = exp(r2.mul(-3.2)).sub(0.04).max(0.0).mul(mix(0.25, 1.0, gnoise2Node(p.div(2.3)))).mul(0.55);
  const laneA = exp(u.mul(u).div(half.mul(half)).mul(-2.4)).sub(0.09).max(0.0).mul(mix(0.35, 1.0, gnoise2Node(p.div(vec2(17.0, 17.0) as unknown as TslVal)))).mul(0.42);
  const detail = texture(runwayDetailTexture());
  const detWear = detail.sample(p.div(24.0));
  const worn = mix(0.60, 0.96, smoothstep(0.25, 0.6, gnoise2Node(p.div(1.7)).mul(0.5).add(gnoise2Node(p.div(13.0)).mul(0.5))))
    .mul(mix(0.72, 1.04, detWear.b));
  const painted = lineA.mul(is(INK.line)).add(holdA.mul(is(INK.hold))).mul(worn);
  const wet = clamp(wxTslUniforms.light.w, 0.0, 1.0);
  mat.colorNode = ink.mul(mix(1.0, 0.75, wet));
  mat.opacityNode = clamp(painted.add(stainA.mul(is(INK.stain))).add(laneA.mul(is(INK.lane))), 0.0, 1.0).mul(float(1.0).sub(snowOn(p, vec3(0.0) as unknown as TslVal).mul(0.9)));
  mat.roughnessNode = mix(float(0.75), float(0.3), wet);
  shareGroundLight(mat);
  return mat;
}

/** A taxi line with its bends drawn as curves, the way an aircraft steers. Sharp corners (over 70 degrees) are junctions and stay. */
function rounded(xy: readonly number[]): number[] {
  const out = [xy[0]!, xy[1]!];
  for (let k = 2; k < xy.length - 2; k += 2) {
    const [x, y] = [xy[k]!, xy[k + 1]!];
    const [ax, ay, bx, by] = [xy[k - 2]! - x, xy[k - 1]! - y, xy[k + 2]! - x, xy[k + 3]! - y];
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    const bend = Math.acos(Math.min(1, Math.max(-1, -(ax * bx + ay * by) / (la * lb || 1))));
    if (bend < 0.03 || bend > 1.22) {
      out.push(x, y);
      continue;
    }
    const cut = Math.min(la / 2, lb / 2, 40);
    const n = Math.ceil(bend / 0.06);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const [p, q] = [((1 - t) * (1 - t) * cut) / la, (t * t * cut) / lb];
      out.push(x + ax * p + bx * q, y + ay * p + by * q);
    }
  }
  out.push(xy[xy.length - 2]!, xy[xy.length - 1]!);
  return out;
}

export interface AirfieldGroundOptions {
  runways: readonly RunwaySpec[];
  world: World;
  grid: WorldGrid | null;
  /** Taxiway edge lights: at airports whose runways are lit. */
  lit: boolean;
}

/** Everything flat of an airfield beside its runways. */
export function buildAirfieldGround(layout: AirfieldLayout, opts: AirfieldGroundOptions): Group {
  const { world, grid, runways } = opts;
  const heights = new Map<number, number>();
  const ground = (x: number, y: number): number => {
    const key = Math.round(x * 20) * 16777216 + Math.round(y * 20);
    let h = heights.get(key);
    if (h === undefined) {
      const g = world.groundHeight(x, y);
      heights.set(key, (h = Math.max(grid ? meshHeightAt(grid, (px, py) => world.groundHeight(px, py), x, y) : g, g)));
    }
    return h;
  };
  const group = new Group();

  const paving = new Draper((x, y) => ground(x, y) + LIFT_M, grid, [3, 2, 1]);
  layout.pavements.forEach((p, id) => {
    const [ax, ay] = p.axisDeg === undefined ? [1, 0] : bearingVector(p.axisDeg);
    const rest = [...KIND[p.kind], ax, -ay]; // the shader works in three's x and z, and z points south
    const points = (r: readonly number[]): Vector2[] => Array.from({ length: r.length / 2 }, (_, i) => new Vector2(r[i * 2]!, r[i * 2 + 1]!));
    const outer = points(p.ring);
    const holes = (p.holes ?? []).map(points);
    const all = [outer, ...holes].flat();
    for (const tri of ShapeUtils.triangulateShape(outer, holes)) paving.polygon(tri.map((i) => [all[i]!.x, all[i]!.y, ...rest]), String(id));
  });
  const edges = openEdges(layout, runways);
  const rimIndex: number[] = [];
  for (const e of edges) {
    const rest = [...KIND[e.kind], 1, 0];
    const a = paving.vertex([e.ax, e.ay, ...rest]);
    const b = paving.vertex([e.bx, e.by, ...rest]);
    const c = paving.vertex([e.bx + e.nx * PAVING_FRINGE_M, e.by + e.ny * PAVING_FRINGE_M, ...rest, PAVING_FRINGE_M]);
    const d = paving.vertex([e.ax + e.nx * PAVING_FRINGE_M, e.ay + e.ny * PAVING_FRINGE_M, ...rest, PAVING_FRINGE_M]);
    const left = (e.bx - e.ax) * e.ny - (e.by - e.ay) * e.nx > 0;
    rimIndex.push(...(left ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
  }
  // Between two pieces of edge that meet at a corner the fringes leave a wedge open.
  const ending = new Map<string, EdgePiece>();
  for (const e of edges) for (const [x, y] of [[e.ax, e.ay], [e.bx, e.by]] as const) {
    const key = `${x.toFixed(2)},${y.toFixed(2)}`;
    const o = ending.get(key);
    if (!o) {
      ending.set(key, e);
      continue;
    }
    const turn = o.nx * e.ny - o.ny * e.nx;
    if (Math.abs(turn) < 0.01) continue;
    const [p, q] = turn > 0 ? [o, e] : [e, o];
    const rest = [...KIND[e.kind], 1, 0];
    rimIndex.push(
      paving.vertex([x, y, ...rest]),
      paving.vertex([x + p.nx * PAVING_FRINGE_M, y + p.ny * PAVING_FRINGE_M, ...rest, PAVING_FRINGE_M]),
      paving.vertex([x + q.nx * PAVING_FRINGE_M, y + q.ny * PAVING_FRINGE_M, ...rest, PAVING_FRINGE_M]),
    );
  }
  if (paving.index.length > 0) {
    const mesh = new Mesh(paving.geometry(['aKind', 'aAxis', 'aOut']), (pavingMaterial ??= makePavingMaterial()));
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.name = 'airfield-paving';
    rimMaterial ??= pavingRimMaterial(pavingMaterial, varying(attribute('aOut', 'float')) as unknown as TslVal);
    group.add(mesh, pavingRim(mesh, rimIndex, rimMaterial));
  }

  const paint = new Draper((x, y) => ground(x, y) + LIFT_M + PAINT_LIFT_M, grid, [4, 3]);
  const quad = (at: (u: number, v: number) => [number, number], u0: number, u1: number, v0: number, v1: number, half: number, what: number, ink: Color): void =>
    paint.polygon(([[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as const).map(([u, v]) => [...at(u, v), u, v, half, what, ink.r, ink.g, ink.b]));
  /** A strip along a line of points, mitred at the bends. */
  const strip = (xy: readonly number[], half: number, what: number, ink: Color, margin = 0.35): void => {
    const n = xy.length / 2;
    const reach = half + margin;
    const side = (i: number): [number, number] => {
      const dir = (a: number, b: number): [number, number] => {
        const dx = xy[b * 2]! - xy[a * 2]!;
        const dy = xy[b * 2 + 1]! - xy[a * 2 + 1]!;
        const l = Math.hypot(dx, dy) || 1;
        return [dx / l, dy / l];
      };
      const p = dir(Math.max(i - 1, 0), Math.max(i, 1));
      const q = dir(Math.min(i, n - 2), Math.min(i + 1, n - 1));
      const mx = p[0] + q[0];
      const my = p[1] + q[1];
      const k = 2 / Math.max(mx * mx + my * my, 1.2);
      return [-my * k, mx * k];
    };
    let run = 0;
    for (let i = 0; i + 1 < n; i++) {
      const len = Math.hypot(xy[i * 2 + 2]! - xy[i * 2]!, xy[i * 2 + 3]! - xy[i * 2 + 1]!);
      if (len < 0.01) continue;
      const s0 = side(i);
      const s1 = side(i + 1);
      const v = (k: number, s: [number, number], u: number, along: number): Vert => [xy[k * 2]! + s[0] * u, xy[k * 2 + 1]! + s[1] * u, u, along, half, what, ink.r, ink.g, ink.b];
      paint.polygon([v(i, s0, -reach, run), v(i, s0, reach, run), v(i + 1, s1, reach, run + len), v(i + 1, s1, -reach, run + len)]);
      run += len;
    }
  };
  const from = (x: number, y: number, hdg: number) => {
    const [ux, uy] = bearingVector(hdg);
    return (u: number, v: number): [number, number] => [x + ux * v + uy * u, y + uy * v - ux * u];
  };
  // Dark things first: the paint is laid over them.
  for (const c of layout.centreLines) if (c.widthM >= 15) strip(rounded(c.xy), Math.min(c.widthM * 0.24, 8), INK.lane, DARK, 0);
  for (const s of layout.stands) quad(from(s.x, s.y, s.hdg), -7, 7, -9, 5, 7, INK.stain, DARK);
  for (const c of layout.centreLines) strip(rounded(c.xy), 0.15, INK.line, YELLOW);
  if (opts.lit) {
    for (const e of edges) {
      if (e.kind !== 'asphalt') continue;
      strip([e.ax - e.nx * EDGE_LINE_IN_M, e.ay - e.ny * EDGE_LINE_IN_M, e.bx - e.nx * EDGE_LINE_IN_M, e.by - e.ny * EDGE_LINE_IN_M], 0.1, INK.line, YELLOW);
    }
  }
  for (const h of layout.holds) {
    const half = h.widthM / 2 - 1.2;
    quad(from(h.x, h.y, h.hdg), -half, half, 0, 3, half, INK.hold, YELLOW);
  }
  const onPaving = new LayoutIndex([layout]);
  for (const s of layout.stands) {
    const at = from(s.x, s.y, s.hdg);
    // The line leads in from the edge of the paving, unless a taxi line already does.
    let back = 0;
    while (back > (s.size === 'heavy' ? -30 : -16) && onPaving.pavingAt(...at(0, back - 2)) !== null) back--;
    const led = layout.centreLines.some((c) => {
      for (let i = 2; i < c.xy.length; i += 2) if (segmentDistance(...at(0, -10), c.xy[i - 2]!, c.xy[i - 1]!, c.xy[i]!, c.xy[i + 1]!) < 4) return true;
      return false;
    });
    if (!led) strip([...at(0, back), ...at(0, 7)], 0.12, INK.line, YELLOW);
    strip([...at(-1.6, 7), ...at(1.6, 7)], 0.15, INK.line, YELLOW);
  }
  for (const c of layout.closedStrips ?? []) {
    const n = c.xy.length / 2;
    for (const [i, j] of [[0, 1], [n - 1, n - 2]] as const) {
      const hdg = (Math.atan2(c.xy[j * 2]! - c.xy[i * 2]!, c.xy[j * 2 + 1]! - c.xy[i * 2 + 1]!) * 180) / Math.PI;
      const at = from(c.xy[i * 2]!, c.xy[i * 2 + 1]!, hdg);
      strip([...at(-9, 42), ...at(9, 66)], 0.9, INK.line, WHITE);
      strip([...at(9, 42), ...at(-9, 66)], 0.9, INK.line, WHITE);
    }
  }
  if (paint.index.length > 0) {
    const mesh = new Mesh(paint.geometry(['aLine', 'aInk']), (paintMaterial ??= makePaintMaterial()));
    mesh.receiveShadow = true;
    mesh.renderOrder = 9;
    mesh.name = 'airfield-paint';
    group.add(mesh);
  }

  if (opts.lit) {
    const pts: number[] = [];
    const cols: number[] = [];
    let run = TAXI_LIGHT_M / 2;
    for (const e of edges) {
      if (e.kind !== 'asphalt' && e.kind !== 'concrete') continue;
      const len = Math.hypot(e.bx - e.ax, e.by - e.ay);
      run += len;
      if (run < TAXI_LIGHT_M) continue;
      run = 0;
      const x = e.bx + e.nx * 0.9;
      const y = e.by + e.ny * 0.9;
      pts.push(x, ground(x, y) + 0.5, -y);
      cols.push(LIGHT_COLOURS.taxi.r, LIGHT_COLOURS.taxi.g, LIGHT_COLOURS.taxi.b);
    }
    if (pts.length > 0) group.add(buildRunwayLightSprites(new Float32Array(pts), new Float32Array(cols)));
  }
  return group;
}
