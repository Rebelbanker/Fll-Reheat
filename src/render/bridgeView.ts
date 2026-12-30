import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshLambertMaterial } from 'three';
import {
  BRIDGE_DECK_WIDTH_M, bridgeDeck, bridgeGap, bridgeLengthM, bridgeRoadHeight, bridgeUid, compileRoute, findCrossings, sampleRouteAtDist,
  type BridgeDeck, type BridgeSite, type GroundTarget, type RouteWaypoint,
} from '../sim';
import type { RoadLine } from '../world/roads';
import { planetCurvatureDropM } from './tsl/atmosphereNodes';

// The road bridges on the convoy routes (sim/combat/bridges.ts): deck on girders and piers with railings and earth ramps up to it, and the same
// bridge with two spans in the river once it has been dropped. Each is one mesh in vertex colours, built when the camera first comes near.

const VISIBLE_M = 26_000;
const FORGET_M = 40_000;
const HALF_W = BRIDGE_DECK_WIDTH_M / 2;
const SLAB_M = 0.4;
const SPAN_M = 36;

type Rgb = [number, number, number];
const CONCRETE: Rgb = [0.36, 0.355, 0.335];
const CONCRETE_DARK: Rgb = [0.22, 0.218, 0.205];
// Lighter than the ground shader's own asphalt (0.085): this material gets less light from the sky.
const ASPHALT: Rgb = [0.135, 0.134, 0.13];
const PAINT: Rgb = [0.5, 0.5, 0.47];
const STEEL: Rgb = [0.27, 0.285, 0.3];
const GRAVEL: Rgb = [0.13, 0.122, 0.108];
const SCORCH: Rgb = [0.035, 0.033, 0.03];

type P3 = [number, number, number];

/** Triangles in three.js axes about the middle of the bridge. */
class Shape {
  readonly pos: number[] = [];
  readonly col: number[] = [];

  /** `at` a and d in `colour`, at b and c in `far`. */
  quad(a: P3, b: P3, c: P3, d: P3, colour: Rgb, far: Rgb = colour): void {
    this.pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    this.col.push(...colour, ...far, ...far, ...colour, ...far, ...colour);
  }

  /** A beam between two cross-sections, each a list of corners going round it. */
  loft(from: P3[], to: P3[], colour: Rgb, far: Rgb = colour): void {
    for (let i = 0; i < from.length; i++) {
      const j = (i + 1) % from.length;
      this.quad(from[i]!, to[i]!, to[j]!, from[j]!, colour, far);
    }
    for (const [s, flip] of [[from, true], [to, false]] as const) {
      for (let i = 1; i + 1 < s.length; i++) {
        const [p, q] = flip ? [s[i + 1]!, s[i]!] : [s[i]!, s[i + 1]!];
        this.pos.push(...s[0]!, ...p, ...q);
        for (let k = 0; k < 3; k++) this.col.push(...(flip ? colour : far));
      }
    }
  }
}

/** The bridge's own frame: `s` metres from end 1 along it, `r` metres to the right, `z` above sea level. */
type At = (s: number, r: number, z: number) => P3;

function rect(at: At, s: number, r0: number, r1: number, z0: number, z1: number): P3[] {
  return [at(s, r0, z0), at(s, r1, z0), at(s, r1, z1), at(s, r0, z1)];
}

/** One stretch of superstructure from `s0` to `s1`, the road surface at `z0` and `z1`. `scorch0`, `scorch1`: torn ends. */
function addSpan(g: Shape, at: At, r: number, s0: number, s1: number, z0: number, z1: number, girderM: number, scorch0 = false, scorch1 = false): void {
  const n = Math.max(1, Math.ceil((s1 - s0) / (scorch0 || scorch1 ? 4 : 12)));
  const z = (s: number): number => z0 + ((z1 - z0) * (s - s0)) / Math.max(0.1, s1 - s0);
  for (let i = 0; i < n; i++) {
    const a = s0 + ((s1 - s0) * i) / n;
    const b = s0 + ((s1 - s0) * (i + 1)) / n;
    /** Black at the torn end, fading out over the next 14 m. */
    const burn = (c: Rgb, s: number): Rgb => {
      const k = Math.max(scorch0 ? 1 - (s - s0) / 14 : 0, scorch1 ? 1 - (s1 - s) / 14 : 0, 0) * 0.9;
      return [c[0] + (SCORCH[0] - c[0]) * k, c[1] + (SCORCH[1] - c[1]) * k, c[2] + (SCORCH[2] - c[2]) * k];
    };
    const beam = (r0: number, r1: number, lo: number, hi: number, c: Rgb): void =>
      g.loft(rect(at, a, r + r0, r + r1, z(a) + lo, z(a) + hi), rect(at, b, r + r0, r + r1, z(b) + lo, z(b) + hi), burn(c, a), burn(c, b));
    beam(-HALF_W, HALF_W, -SLAB_M, 0, CONCRETE);
    for (const c of [-2.6, 2.6]) beam(c - 0.45, c + 0.45, -SLAB_M - girderM, -SLAB_M, CONCRETE_DARK);
    for (const side of [-1, 1]) {
      const e = side * (HALF_W - 0.2);
      beam(e - 0.2, e + 0.2, 0, 0.28, CONCRETE);
      beam(e - 0.05, e + 0.05, 0.98, 1.1, STEEL);
      beam(e - 0.04, e + 0.04, 0.6, 0.68, STEEL);
    }
    const strip = (r0: number, r1: number, up: number, c: Rgb): void =>
      g.quad(at(a, r + r0, z(a) + up), at(b, r + r0, z(b) + up), at(b, r + r1, z(b) + up), at(a, r + r1, z(a) + up), burn(c, a), burn(c, b));
    strip(-HALF_W + 0.4, HALF_W - 0.4, 0.05, ASPHALT);
    strip(-0.07, 0.07, 0.09, PAINT);
    for (const side of [-1, 1]) strip(side * 3.55 - 0.07, side * 3.55 + 0.07, 0.09, PAINT);
  }
  for (let s = s0 + 1; s < s1 - 0.5; s += 3) {
    for (const side of [-1, 1]) {
      const e = r + side * (HALF_W - 0.2);
      g.loft(rect(at, s - 0.05, e - 0.05, e + 0.05, z(s) + 0.28, z(s) + 1.05), rect(at, s + 0.05, e - 0.05, e + 0.05, z(s) + 0.28, z(s) + 1.05), STEEL);
    }
  }
}

function addPier(g: Shape, at: At, r: number, s: number, topM: number, footM: number, broken: boolean): void {
  g.loft(rect(at, s - 0.6, r - 3.2, r + 3.2, footM, topM), rect(at, s + 0.6, r - 3.2, r + 3.2, footM, topM), broken ? CONCRETE_DARK : CONCRETE);
  if (!broken) g.loft(rect(at, s - 0.9, r - 3.9, r + 3.9, topM - 0.9, topM), rect(at, s + 0.9, r - 3.9, r + 3.9, topM - 0.9, topM), CONCRETE);
  g.loft(rect(at, s - 1.3, r - 4, r + 4, footM, footM + 1.6), rect(at, s + 1.3, r - 4, r + 4, footM, footM + 1.6), CONCRETE_DARK);
}

export interface BridgeShapeInput {
  site: BridgeSite;
  deck: BridgeDeck;
  /** Height of the ground as drawn (m) at sim metres east and north. */
  ground: (x: number, y: number) => number;
  /** The road beside the bridge: map position `alongM` from end 1 (below 0 or past the far end), and its direction there. */
  road: (alongM: number) => { x: number; y: number; ux: number; uy: number };
  /** Metres from end 1 at which it broke, or null while it stands. */
  gapAtM: number | null;
}

/** All triangles of one bridge: positions in three.js axes relative to the middle of the deck (height above sea level kept), and colours. */
export function buildBridgeShape(input: BridgeShapeInput): { positions: Float32Array; colours: Float32Array } {
  const { site, deck, ground, road, gapAtM } = input;
  const len = bridgeLengthM(site);
  const ux = (site.x2 - site.x1) / len;
  const uy = (site.y2 - site.y1) / len;
  const mx = (site.x1 + site.x2) / 2;
  const my = (site.y1 + site.y2) / 2;
  const at: At = (s, r, z) => [site.x1 + ux * s + uy * r - mx, z, -(site.y1 + uy * s - ux * r - my)];
  const under = (s: number, r: number): number => Math.max(-2, ground(site.x1 + ux * s + uy * r, site.y1 + uy * s - ux * r));
  const roadZ = (s: number): number => deck.z1 + (deck.z2 - deck.z1) * (s / len);
  const g = new Shape();
  const spans = Math.max(1, Math.round(len / SPAN_M));
  const girderM = Math.min(1.9, Math.max(0.8, len / spans / 22));
  const lanes = site.twinOffsetM ? [0, site.twinOffsetM] : [0];
  const hole = gapAtM === null ? null : bridgeGap(len, gapAtM);

  for (const r of lanes) {
    const piers: number[] = [];
    for (let i = 1; i < spans; i++) piers.push((len * i) / spans);
    if (!hole) {
      addSpan(g, at, r, 0, len, deck.z1, deck.z2, girderM);
    } else {
      const [a, b] = hole;
      if (a > 0.5) addSpan(g, at, r, 0, a, roadZ(0), roadZ(a), girderM, false, true);
      if (b < len - 0.5) addSpan(g, at, r, b, len, roadZ(b), roadZ(len), girderM, true, false);
      // Each half still leans on what holds its outer end; the inner ends lie in the river, a few metres apart.
      const mid = Math.min(b - 4, Math.max(a + 4, gapAtM!));
      const bed = under(mid, r) + girderM * 0.4;
      const pieces: Array<[number, number, number, number]> = [[a, mid - 2.5, roadZ(a), bed], [mid + 2.5, b, bed + 0.7, roadZ(b)]];
      for (const [s0, s1, z0, z1] of pieces) if (s1 - s0 > 2) addSpan(g, at, r, s0, s1, z0, z1, girderM, z0 < z1, z0 > z1);
      if (a > 0.5) piers.push(a);
      if (b < len - 0.5) piers.push(b);
      // Lumps of deck and pier around the break.
      for (let k = 0; k < 9; k++) {
        const s = mid + Math.sin(k * 2.4) * 7;
        const c = r + Math.cos(k * 1.7) * 6.5;
        const h = 0.5 + ((k * 37) % 10) / 9;
        const w = 0.6 + ((k * 53) % 10) / 8;
        const z = under(s, c);
        g.loft(rect(at, s - w, c - w * 0.8, c + w * 0.5, z - 0.5, z + h), rect(at, s + w * 0.8, c - w * 0.4, c + w * 0.9, z - 0.5, z + h * 0.6), k % 2 ? CONCRETE_DARK : CONCRETE);
      }
    }
    for (const s of piers) {
      const inHole = hole !== null && s > hole[0] + 0.5 && s < hole[1] - 0.5;
      const foot = under(s, r) - 2;
      const top = roadZ(s) - SLAB_M - girderM;
      addPier(g, at, r, s, inHole ? foot + 2.8 : top, foot, inHole);
    }
    for (const [s, dir] of [[0, -1], [len, 1]] as const) {
      const foot = Math.min(under(s, r - 4), under(s, r + 4)) - 1.5;
      g.loft(rect(at, s, r - HALF_W, r + HALF_W, foot, roadZ(s) - SLAB_M), rect(at, s + dir * 2, r - HALF_W, r + HALF_W, foot, roadZ(s) - 0.02), CONCRETE);
    }
    // Earth ramps, along the road as it bends.
    for (const [from, to] of [[0, -deck.ramp1M], [len, len + deck.ramp2M]] as const) {
      const n = Math.max(3, Math.ceil(Math.abs(to - from) / 9));
      const sections: Array<{ left: P3; right: P3; footL: P3; footR: P3; edgeL: P3; edgeR: P3 }> = [];
      for (let i = 0; i <= n; i++) {
        const s = from + ((to - from) * i) / n;
        const p = road(s);
        const h = bridgeRoadHeight(deck, len, s, Math.max(0, ground(p.x + p.uy * r, p.y - p.ux * r))) ?? 0;
        const put = (off: number, z: number): P3 => [p.x + p.uy * (r + off) - mx, z, -(p.y - p.ux * (r + off) - my)];
        const footAt = (side: number): P3 => {
          const x = p.x + p.uy * (r + side * (HALF_W + 5));
          const y = p.y - p.ux * (r + side * (HALF_W + 5));
          return put(side * (HALF_W + Math.max(1, (h - ground(x, y)) * 1.6)), Math.min(h, ground(x, y)) - 0.4);
        };
        sections.push({ left: put(-HALF_W + 0.8, h + 0.05), right: put(HALF_W - 0.8, h + 0.05), edgeL: put(-HALF_W - 0.4, h - 0.1), edgeR: put(HALF_W + 0.4, h - 0.1), footL: footAt(-1), footR: footAt(1) });
      }
      for (let i = 0; i < n; i++) {
        const a = sections[i]!;
        const b = sections[i + 1]!;
        g.quad(a.left, b.left, b.right, a.right, ASPHALT);
        g.quad(a.edgeL, b.edgeL, b.left, a.left, GRAVEL);
        g.quad(a.right, b.right, b.edgeR, a.edgeR, GRAVEL);
        g.quad(a.footL, b.footL, b.edgeL, a.edgeL, GRAVEL);
        g.quad(a.edgeR, b.edgeR, b.footR, a.footR, GRAVEL);
      }
    }
  }
  return { positions: new Float32Array(g.pos), colours: new Float32Array(g.col) };
}

/** The painted road ends this far out on the earth ramps, which are at least 22 m long. */
const CUT_ON_RAMP_M = 18;

/** A road line (metres from `west`, `south`) without the stretches that run along one of these bridges. Roads that pass underneath stay whole. */
export function cutRoadAtBridges(line: RoadLine, west: number, south: number, sites: ReadonlyArray<BridgeSite>): RoadLine[] {
  const xy = line.xy;
  let w = Infinity;
  let e = -Infinity;
  let s = Infinity;
  let n = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    w = Math.min(w, xy[i]! + west);
    e = Math.max(e, xy[i]! + west);
    s = Math.min(s, xy[i + 1]! + south);
    n = Math.max(n, xy[i + 1]! + south);
  }
  const near = sites.filter((b) => Math.max(b.x1, b.x2) > w - 30 && Math.min(b.x1, b.x2) < e + 30 && Math.max(b.y1, b.y2) > s - 30 && Math.min(b.y1, b.y2) < n + 30);
  if (near.length === 0) return [line];
  const out: number[][] = [];
  let run: number[] = [xy[0]!, xy[1]!];
  const close = (): void => {
    if (run.length >= 4) out.push(run);
    run = [];
  };
  for (let i = 0; i + 3 < xy.length; i += 2) {
    const ax = xy[i]!;
    const ay = xy[i + 1]!;
    const dx = xy[i + 2]! - ax;
    const dy = xy[i + 3]! - ay;
    const segM = Math.hypot(dx, dy);
    let from = 1;
    let to = 0;
    for (const b of near) {
      const len = bridgeLengthM(b);
      const ux = (b.x2 - b.x1) / len;
      const uy = (b.y2 - b.y1) / len;
      if (segM < 0.01 || Math.abs(dx * ux + dy * uy) < 0.8 * segM) continue;
      // Clip the segment to a box round the deck: distance along it, then to its right.
      const px = ax + west - b.x1;
      const py = ay + south - b.y1;
      let t0 = 0;
      let t1 = 1;
      const twin = b.twinOffsetM ?? 0;
      for (const [p, d, lo, hi] of [
        [px * ux + py * uy, dx * ux + dy * uy, -CUT_ON_RAMP_M, len + CUT_ON_RAMP_M],
        [px * uy - py * ux, dx * uy - dy * ux, Math.min(0, twin) - 14, Math.max(0, twin) + 14],
      ] as const) {
        if (Math.abs(d) < 1e-6) {
          if (p < lo || p > hi) t1 = -1;
          continue;
        }
        t0 = Math.max(t0, Math.min((lo - p) / d, (hi - p) / d));
        t1 = Math.min(t1, Math.max((lo - p) / d, (hi - p) / d));
      }
      if (t1 > t0) [from, to] = [Math.min(from, t0), Math.max(to, t1)];
    }
    if (to > from) {
      if (from > 0) run.push(ax + dx * from, ay + dy * from);
      close();
      if (to < 1) run = [ax + dx * to, ay + dy * to, ax + dx, ay + dy];
      else run = [];
    } else {
      if (run.length === 0) run.push(ax, ay);
      run.push(ax + dx, ay + dy);
    }
  }
  close();
  return out.map((p) => ({ ...line, xy: new Float32Array(p) }));
}

interface Drawn {
  mesh: Mesh | null;
  down: boolean;
  z1: number;
  z2: number;
  lookAgainS: number;
}

export class BridgeView {
  readonly group = new Group();
  // Both sides: the thin parts are seen from either, and the ramps' triangles do not all wind the same way.
  private readonly material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  private readonly drawn = new Map<string, Drawn>();
  /** The ground as it is drawn: up close it has finer heights than the simulation's. */
  private readonly ground: (x: number, y: number) => number;
  private readonly roads = new Map<string, BridgeShapeInput['road']>();

  constructor(
    private readonly sites: ReadonlyArray<BridgeSite>,
    routes: ReadonlyArray<ReadonlyArray<RouteWaypoint>>,
    private readonly simGround: (x: number, y: number) => number,
    private readonly drawnGround: (x: number, y: number) => number | null = () => null,
  ) {
    this.ground = (x, y) => this.drawnGround(x, y) ?? this.simGround(x, y);
    this.group.name = 'road-bridges';
    for (const pts of routes) {
      const cr = compileRoute(pts);
      for (const c of findCrossings(cr, sites)) {
        if (this.roads.has(c.site.id)) continue;
        this.roads.set(c.site.id, (alongM) => {
          const p = sampleRouteAtDist(cr, c.forward ? c.startM + alongM : c.endM - alongM);
          return c.forward ? p : { ...p, ux: -p.ux, uy: -p.uy };
        });
      }
    }
  }

  /** Is this spot (m east, north) on one of these bridges? The flat decks that WorldRoads lays over water leave them out. */
  covers(x: number, y: number): boolean {
    return this.sites.some((s) => {
      if (Math.abs(x - s.x1) > 700 || Math.abs(y - s.y1) > 700) return false;
      const len = bridgeLengthM(s);
      const along = ((x - s.x1) * (s.x2 - s.x1) + (y - s.y1) * (s.y2 - s.y1)) / len;
      const right = ((x - s.x1) * (s.y2 - s.y1) - (y - s.y1) * (s.x2 - s.x1)) / len;
      return along > -40 && along < len + 40 && right > Math.min(0, s.twinOffsetM ?? 0) - 15 && right < Math.max(0, s.twinOffsetM ?? 0) + 15;
    });
  }

  /** How much higher the drawn road or ground is here than the simulation's (m), so that vehicles are drawn on it. */
  lift(x: number, y: number): number {
    const sim = this.simGround(x, y);
    const drawn = this.ground(x, y);
    for (const s of this.sites) {
      if (Math.abs(x - s.x1) > 700 || Math.abs(y - s.y1) > 700) continue;
      const d = this.drawn.get(s.id);
      if (!d?.mesh || d.down) continue;
      const len = bridgeLengthM(s);
      const along = ((x - s.x1) * (s.x2 - s.x1) + (y - s.y1) * (s.y2 - s.y1)) / len;
      const right = ((x - s.x1) * (s.y2 - s.y1) - (y - s.y1) * (s.x2 - s.x1)) / len;
      if (right < Math.min(0, s.twinOffsetM ?? 0) - 9 || right > Math.max(0, s.twinOffsetM ?? 0) + 9) continue;
      const a = bridgeRoadHeight(bridgeDeck(s, this.ground), len, along, drawn);
      const b = bridgeRoadHeight(bridgeDeck(s, this.simGround), len, along, sim);
      if (a !== null || b !== null) return (a ?? drawn) - (b ?? sim);
    }
    return drawn - sim;
  }

  private build(site: BridgeSite, d: Drawn, deck: BridgeDeck, target: GroundTarget | undefined): void {
    d.mesh?.geometry.dispose();
    if (d.mesh) this.group.remove(d.mesh);
    const len = bridgeLengthM(site);
    const ux = (site.x2 - site.x1) / len;
    const uy = (site.y2 - site.y1) / len;
    const straight = (s: number): { x: number; y: number; ux: number; uy: number } => ({ x: site.x1 + ux * s, y: site.y1 + uy * s, ux, uy });
    const { positions, colours } = buildBridgeShape({
      site, deck,
      ground: this.ground,
      road: this.roads.get(site.id) ?? straight,
      gapAtM: d.down ? (target?.bridge?.gapAtM ?? len / 2) : null,
    });
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setAttribute('color', new BufferAttribute(colours, 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    d.mesh = new Mesh(geo, this.material);
    d.mesh.name = bridgeUid(site.id);
    d.mesh.castShadow = true;
    d.mesh.receiveShadow = true;
    this.group.add(d.mesh);
  }

  /** Call every frame with the camera in three.js axes. Builds at most one bridge per call, except when one falls. */
  update(camX: number, camZ: number, nowS: number, targets: ReadonlyArray<GroundTarget>): void {
    let built = false;
    const byUid = new Map<string, GroundTarget>();
    for (const t of targets) if (t.bridge) byUid.set(t.uid, t);
    for (const site of this.sites) {
      const x = (site.x1 + site.x2) / 2;
      const z = -(site.y1 + site.y2) / 2;
      const distM = Math.hypot(x - camX, z - camZ);
      let d = this.drawn.get(site.id);
      if (distM > VISIBLE_M) {
        if (d?.mesh) d.mesh.visible = false;
        if (d && distM > FORGET_M) {
          d.mesh?.geometry.dispose();
          if (d.mesh) this.group.remove(d.mesh);
          this.drawn.delete(site.id);
        }
        continue;
      }
      if (!d) this.drawn.set(site.id, (d = { mesh: null, down: false, z1: 0, z2: 0, lookAgainS: 0 }));
      const target = byUid.get(bridgeUid(site.id));
      const down = Boolean(target?.destroyed);
      if (down !== d.down || !d.mesh || nowS >= d.lookAgainS) {
        // The ground under it gets finer as map tiles load: look again now and then.
        if (!built || down !== d.down) {
          const deck = bridgeDeck(site, this.ground);
          if (down !== d.down || !d.mesh || Math.abs(deck.z1 - d.z1) + Math.abs(deck.z2 - d.z2) > 0.05) {
            d.down = down;
            d.z1 = deck.z1;
            d.z2 = deck.z2;
            this.build(site, d, deck, target);
            built = true;
          }
          d.lookAgainS = nowS + 4;
        }
      }
      if (d.mesh) {
        d.mesh.visible = true;
        d.mesh.position.set(x, -planetCurvatureDropM(x - camX, z - camZ, true), z);
      }
    }
  }
}
