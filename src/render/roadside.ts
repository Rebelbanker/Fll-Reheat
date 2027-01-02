// Fences, power lines, road marker posts, street lamps and parked cars near the aircraft (world/roadside.ts says where they stand). `?roadside=0` turns them off.
//
// One instanced draw for each kind. Posts and wires are thinner than a pixel from a few hundred metres on. So that they neither
// flicker nor vanish, the vertex shader never makes one thinner than about a pixel, and drops part of its pixels (or lowers the wire's opacity) by the
// same factor: it looks as faint as it should, and steady.
import { BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, Group, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { Discard, Fn, attribute, cameraPosition, cameraViewMatrix, clamp, cross, float, fract, length, max, mix, normalGeometry, normalize, positionGeometry, positionWorld, smoothstep, step, uniform, vec2, vec3, vec4, vertexColor, viewportCoordinate } from 'three/tsl';
import type { World } from '../sim';
import type { AirfieldSurfaceMask } from '../world/airfieldMask';
import { inferProceduralGroundClass, sampleLandByte } from '../world/groundCover';
import { lcClass, type LandCoverField } from '../world/landcover';
import type { LoadedWorld } from '../world/loadWorld';
import type { RoadLine } from '../world/roads';
import { POST, POST_HEIGHT_M, ROADSIDE_CELL_M, postAllowed, rowsAlongRoad, rowsInFields, type PostRow } from '../world/roadside';
import { meshHeightAt } from '../world/tileMesh';
import { LampGlow, poolRise } from './lampGlow';
import type { DrawnGround } from './worldBuildings';
import { GroundShade } from './groundShade';
import { InstancedPool } from './instancedPool';
import { planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { ignNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';

/** Metres out to which each kind is drawn. */
/** How far off a cell still moves to the ground as drawn when that changes (m). */
const REFIT_M = 1500;
const RANGE_M = { post: 900, pole: 3600, car: 1100 } as const;
/** While cells come in at the edge of the range, the draws are filled again after this many frames, not in every one: each time copies everything that stands near. */
const REFILL_FRAMES = 15;
/** How far away a street lamp shines (m). */
export const LAMP_GLOW_M = RANGE_M.pole * 0.75;
/** Weathered wood, marker yellow, tarred pole, galvanised lamp post. */
const TINT = [new Color('#6d655a'), new Color('#c79a1c'), new Color('#54483c'), new Color('#7d8286')] as const;
const POST_WIDTH_M = [0.11, 0.1, 0.3, 0.15, 1.6] as const;
/** Fence wires (metres above the ground) and power wires (metres out from the pole, metres up). */
const FENCE_WIRES = [0.35, 0.68, 1.02] as const;
const POWER_WIRES = [[-0.95, 8.75], [0, 9.25], [0.95, 8.75]] as const;
const POST_FLOATS = 8; // x, y (up), z, yaw, width, height, kind, lean
const WIRE_FLOATS = 8; // from x, y, z, sag; to x, y, z, thickness

export interface RoadSource {
  /** Road lines around a point as they come in, with the west and south edge of their map tile. */
  roadTiles(): Iterable<{ key: number; west: number; south: number; lines: readonly RoadLine[] | null }>;
  onRoad(x: number, y: number): boolean;
}

interface Cell {
  /** Height spacing of the ground it stands on (DrawnGround.drawnSpacing). */
  spacing: number;
  posts: Float32Array;
  poles: Float32Array;
  lamps: Float32Array;
  cars: Float32Array;
  fenceWires: Float32Array;
  powerWires: Float32Array;
  shade: Float32Array;
  glow: Float32Array;
  /** poolRise() of each of them. */
  rises: Float32Array;
}

/** A pole 1 m wide at the foot and 1 m tall in the shader's units, with a cross-arm and three insulators in metres. */
function poleGeometry(): BufferGeometry {
  const h = POST_HEIGHT_M[POST.pole];
  const w = POST_WIDTH_M[POST.pole];
  const part = (g: BufferGeometry, x: number, y: number): BufferGeometry => g.translate(x / w, y / h, 0);
  const box = (sx: number, sy: number, sz: number): BufferGeometry => new BoxGeometry(sx / w, sy / h, sz / w);
  const parts = [
    new CylinderGeometry(0.33, 0.5, 1.04, 7, 1, true).translate(0, 0.48, 0),
    part(box(2.2, 0.13, 0.11), 0, 8.45),
    ...POWER_WIRES.map(([x, y]) => part(box(0.09, 0.24, 0.09), x, y - 0.12)),
  ];
  return mergeGeometries(parts.map((g) => {
    const f = g.index ? g.toNonIndexed() : g;
    f.deleteAttribute('uv');
    return f;
  }));
}

/** A street lamp in the same units: a thin mast, an arm over the road and the lamp head. */
function lampGeometry(): BufferGeometry {
  const h = POST_HEIGHT_M[POST.lamp];
  const w = POST_WIDTH_M[POST.lamp];
  const box = (sx: number, sy: number, sz: number, x: number, y: number): BufferGeometry => new BoxGeometry(sx / w, sy / h, sz / w).translate(x / w, y / h, 0);
  const parts = [new CylinderGeometry(0.32, 0.5, 1.02, 6, 1, true).translate(0, 0.49, 0), box(1.7, 0.07, 0.07, 0.85, 7.35), box(0.62, 0.13, 0.26, 1.75, 7.3)];
  return mergeGeometries(parts.map((g) => {
    const f = g.index ? g.toNonIndexed() : g;
    f.deleteAttribute('uv');
    return f;
  }));
}

/** Paint of the parked cars, linear. */
const CAR_PAINT = [[0.42, 0.42, 0.40], [0.26, 0.03, 0.025], [0.04, 0.09, 0.19], [0.33, 0.28, 0.18], [0.10, 0.11, 0.12], [0.20, 0.21, 0.22], [0.05, 0.12, 0.07], [0.34, 0.20, 0.03]] as const;

/** A boxy 1980s car, 4.2 m long along z. Colour: r = painted, g = glass, b = how much snow lies there. */
function carGeometry(): BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  // Rings of four corners from the ground up: half width, height, front and back.
  const rings: Array<[number, number, number, number]> = [[0.72, 0.2, -1.95, 1.95], [0.8, 0.45, -2.1, 2.1], [0.78, 0.86, -2.05, 2.08], [0.7, 0.9, -0.85, 1.55], [0.58, 1.38, -0.3, 1.2]];
  const look: Array<[number, number, number]> = [[0, 0, 0], [1, 0, 0], [1, 0, 0.9], [0.12, 1, 0]];
  const corner = ([w, y, a, b]: [number, number, number, number], k: number): Vector3 => new Vector3(k === 0 || k === 3 ? -w : w, y, k < 2 ? b : a);
  const quad = (q: Vector3[], l: [number, number, number]): void => {
    const n = q[1]!.clone().sub(q[0]!).cross(q[3]!.clone().sub(q[0]!)).normalize();
    for (const i of [0, 1, 2, 0, 2, 3]) {
      pos.push(...q[i]!.toArray());
      nrm.push(...n.toArray());
      col.push(...l);
    }
  };
  for (let r = 0; r + 1 < rings.length; r++) for (let k = 0; k < 4; k++) quad([corner(rings[r]!, k), corner(rings[r]!, (k + 1) % 4), corner(rings[r + 1]!, (k + 1) % 4), corner(rings[r + 1]!, k)], look[r]!);
  const roof = rings[rings.length - 1]!;
  quad([0, 1, 2, 3].map((k) => corner(roof, k)), [1, 0, 1]);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  return g;
}

export class Roadside {
  readonly group = new Group();
  private uCam = uniform(new Vector3());
  private uPixel = uniform(0.001); // metres one pixel covers at 1 m
  private cells = new Map<string, Cell>();
  private roadRows = new Map<number, Map<string, PostRow[]>>();
  private posts: InstancedPool;
  private poles: InstancedPool;
  private lamps: InstancedPool;
  private cars: InstancedPool;
  private wires: InstancedPool;
  private shade: GroundShade;
  private glow = new LampGlow(LAMP_GLOW_M);
  private key = '';
  /** Frames since the first cell that is built but not in the draws yet; 0 = none waits. */
  private waiting = 0;

  constructor(private data: LoadedWorld, private sim: World, private fields: Map<number, LandCoverField> | null, private roads: RoadSource, private airfield?: AirfieldSurfaceMask) {
    this.posts = new InstancedPool(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), this.postMaterial(RANGE_M.post), POST_FLOATS, 4096);
    this.poles = new InstancedPool(poleGeometry(), this.postMaterial(RANGE_M.pole), POST_FLOATS, 512);
    this.lamps = new InstancedPool(lampGeometry(), this.postMaterial(RANGE_M.pole * 0.6), POST_FLOATS, 1024);
    this.cars = new InstancedPool(carGeometry(), this.carMaterial(), POST_FLOATS, 1024);
    this.wires = new InstancedPool(this.wireShape(), this.wireMaterial(), WIRE_FLOATS, 12288);
    this.shade = new GroundShade(RANGE_M.post * 0.8, 8192);
    for (const p of [this.posts, this.poles, this.lamps, this.cars]) p.mesh.receiveShadow = true;
    this.wires.mesh.renderOrder = 2;
    this.group.add(this.posts.mesh, this.poles.mesh, this.lamps.mesh, this.cars.mesh, this.wires.mesh, this.shade.mesh, this.glow.group);
  }

  private postMaterial(range: number): MeshStandardNodeMaterial {
    const at = attribute('a0', 'vec4') as unknown as TslVal;
    const look = attribute('a1', 'vec4') as unknown as TslVal;
    const mat = new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
    const world = at.xyz.add(vec3(this.poolOffset));
    const dist = length(world.sub(this.uCam));
    // How many times thinner than 1.1 pixels the post is.
    const widen = max(float(1), dist.mul(this.uPixel).mul(1.1).div(look.x)) as unknown as TslVal;
    const share = float(1).div(widen).mul(float(1).sub(smoothstep(range * 0.7, range, dist))).toVarying('vPostShare');
    const c = at.w.cos();
    const s = at.w.sin();
    const turn = (v: TslVal): TslVal => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s))) as unknown as TslVal;
    mat.positionNode = Fn(() => {
      const g = positionGeometry;
      const out = normalGeometry.xz.mul(widen.sub(1).mul(0.5)); // every side moves out, so a cross-arm gets thicker but not longer
      const p = turn(vec3(g.x.add(out.x).mul(look.x), g.y.mul(look.y), g.z.add(out.y).mul(look.x)) as unknown as TslVal).toVar();
      p.x.addAssign(p.y.mul(look.w));
      return p.add(at.xyz).sub(vec3(0, planetCurvatureDropNode(vec2(world.x, world.z)), 0));
    })() as never;
    const nrm = turn(normalGeometry as unknown as TslVal).toVarying('vPostNrm');
    mat.normalNode = normalize(cameraViewMatrix.mul(vec4(nrm, 0)).xyz) as never;
    const kind = look.z.toVarying('vPostKind');
    const up = positionGeometry.y.toVarying('vPostUp');
    const cam = positionWorld.sub(cameraPosition);
    const sun = wxGroundSunVisNode(vec2(cam.x, cam.z.negate()), positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz))).toVar();
    mat.receivedShadowNode = Fn(([v]: [TslVal]) => v.mul(mix(0.18, 1.0, sun))) as never;
    mat.colorNode = Fn(() => {
      const tint = [0, 1, 2, 3].map((k) => vec3(TINT[k]!.r, TINT[k]!.g, TINT[k]!.b));
      const base = mix(mix(tint[0]!, tint[1]!, clamp(kind, 0, 1)), tint[2]!, clamp(kind.sub(1), 0, 1)).toVar();
      base.assign(mix(base, tint[3]!, clamp(kind.sub(2), 0, 1)));
      // Marker posts end in a white reflector; snow sits on the tops.
      base.assign(mix(base, vec3(0.75), clamp(kind, 0, 1).mul(float(1).sub(clamp(kind.sub(1), 0, 1))).mul(smoothstep(0.76, 0.78, up)).mul(float(1).sub(smoothstep(0.9, 0.92, up)))));
      base.assign(mix(base, vec3(0.84, 0.88, 0.93), smoothstep(0.6, 0.9, nrm.y).mul(clamp(climateTslUniforms.roofSnow, 0, 1))));
      return base.mul(wxCloudShadowTintNode(sun)).mul(mix(0.74, 1.0, clamp(wxTslUniforms.light.y, 0.0, 1.0)));
    })() as never;
    mat.opacityNode = Fn(() => {
      Discard(share.lessThanEqual(ignNode(viewportCoordinate.xy)));
      return float(1);
    })() as never;
    return mat;
  }

  private carMaterial(): MeshStandardNodeMaterial {
    const at = attribute('a0', 'vec4') as unknown as TslVal;
    const look = attribute('a1', 'vec4') as unknown as TslVal;
    const mat = new MeshStandardNodeMaterial({ metalness: 0.1 });
    const [c, s] = [at.w.cos(), at.w.sin()];
    const turn = (v: TslVal): TslVal => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s))) as unknown as TslVal;
    const world = at.xyz.add(vec3(this.poolOffset));
    const here = float(1).sub(smoothstep(RANGE_M.car * 0.75, RANGE_M.car, length(world.sub(this.uCam)))).toVarying('vCarHere');
    mat.positionNode = turn(positionGeometry as unknown as TslVal).add(at.xyz).sub(vec3(0, planetCurvatureDropNode(vec2(world.x, world.z)), 0)) as never;
    const nrm = turn(normalGeometry as unknown as TslVal).toVarying('vCarNrm');
    mat.normalNode = normalize(cameraViewMatrix.mul(vec4(nrm, 0)).xyz) as never;
    const what = vertexColor().toVarying('vCarWhat') as unknown as TslVal;
    const paint = fract(look.w.mul(913.7)).toVarying('vCarPaint');
    const rel = positionWorld.sub(cameraPosition);
    const sun = wxGroundSunVisNode(vec2(rel.x, rel.z.negate()), positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz))).toVar();
    mat.receivedShadowNode = Fn(([v]: [TslVal]) => v.mul(mix(0.18, 1.0, sun))) as never;
    // About half the cars have been driven since the last snow.
    const snow = what.z.mul(step(0.45, fract(paint.mul(7.3)))).mul(clamp(climateTslUniforms.roofSnow.mul(1.2), 0, 1));
    mat.colorNode = Fn(() => {
      let body: TslVal = vec3(...CAR_PAINT[0]) as unknown as TslVal;
      CAR_PAINT.forEach((p, i) => { if (i) body = mix(body, vec3(...p), step(i / CAR_PAINT.length, paint)) as unknown as TslVal; });
      const base = mix(vec3(0.02), body, what.x).toVar();
      base.assign(mix(base, vec3(0.03, 0.037, 0.045), what.y));
      return mix(base, vec3(0.84, 0.88, 0.93), snow).mul(wxCloudShadowTintNode(sun)).mul(mix(0.74, 1.0, clamp(wxTslUniforms.light.y, 0.0, 1.0)));
    })() as never;
    mat.roughnessNode = mix(mix(0.46, 0.3, what.y), 0.8, snow) as never;
    mat.opacityNode = Fn(() => {
      Discard(here.lessThanEqual(ignNode(viewportCoordinate.xy)));
      return float(1);
    })() as never;
    return mat;
  }

  private uOrigin = uniform(new Vector3());
  private get poolOffset(): TslVal {
    return this.uOrigin as unknown as TslVal;
  }

  /** A flat strip of 6 pieces: x = along (0 to 1), y = side (-1 or 1). */
  private wireShape(): BufferGeometry {
    const pos: number[] = [];
    for (let i = 0; i <= 6; i++) pos.push(i / 6, -1, 0, i / 6, 1, 0);
    const index: number[] = [];
    for (let i = 0; i < 6; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setIndex(index);
    return g;
  }

  private wireMaterial(): MeshBasicNodeMaterial {
    const a = attribute('a0', 'vec4') as unknown as TslVal;
    const b = attribute('a1', 'vec4') as unknown as TslVal;
    const mat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
    const t = positionGeometry.x;
    const mid = mix(a.xyz, b.xyz, t).sub(vec3(0, a.w.mul(4).mul(t).mul(float(1).sub(t)), 0));
    const world = mid.add(vec3(this.poolOffset));
    const toCam = this.uCam.sub(world);
    const dist = length(toCam);
    const pixel = dist.mul(this.uPixel);
    const half = max(b.w.mul(0.5), pixel.mul(0.6));
    const power = b.w.greaterThan(0.012).select(float(1), float(0));
    const range = mix(float(RANGE_M.post * 0.55), float(1500), power);
    const seen = b.w.mul(0.5).div(half).mul(float(1).sub(smoothstep(range.mul(0.5), range, dist)));
    mat.positionNode = Fn(() => {
      const side = normalize(cross(b.xyz.sub(a.xyz), toCam));
      return mid.add(side.mul(half).mul(positionGeometry.y)).sub(vec3(0, planetCurvatureDropNode(vec2(world.x, world.z)), 0));
    })() as never;
    mat.colorNode = vec3(0.05, 0.05, 0.052).mul(mix(0.05, 1.0, clamp(wxTslUniforms.light.y, 0.0, 1.0))) as never;
    mat.opacityNode = clamp(seen.mul(1.6), 0, 1).toVarying('vWireSeen') as never;
    return mat;
  }

  private cellOf(x: number, y: number): string {
    return `${Math.floor(x / ROADSIDE_CELL_M)}:${Math.floor(y / ROADSIDE_CELL_M)}`;
  }

  /** Cuts a road tile's rows into cells. A row that crosses into the next cell takes that cell's first post along, so its wire has no gap. */
  private sortRoads(west: number, south: number, lines: readonly RoadLine[]): Map<string, PostRow[]> {
    const out = new Map<string, PostRow[]>();
    for (const line of lines) {
      for (const row of rowsAlongRoad(line, west, south)) {
        let cell = '';
        let open: PostRow | null = null;
        for (let i = 0; i < row.xy.length; i += 2) {
          const x = west + row.xy[i]!;
          const y = south + row.xy[i + 1]!;
          const at = this.cellOf(x, y);
          if (at !== cell) {
            if (open && (row.kind === POST.fence || row.kind === POST.pole)) open.xy.push(x, y);
            open = { kind: row.kind, xy: [] };
            cell = at;
            const list = out.get(at);
            if (list) list.push(open);
            else out.set(at, [open]);
          }
          open!.xy.push(x, y);
        }
      }
    }
    return out;
  }

  private drawn: DrawnGround | null = null;

  /** The ground as it is drawn close up (WorldTerrain). */
  setDrawnGround(source: DrawnGround): void {
    this.drawn = source;
  }

  /** Height spacing of the ground drawn under a cell now (DrawnGround.drawnSpacing). */
  private spacingAt(cx: number, cy: number): number {
    const g = this.data.grid;
    return this.drawn?.drawnSpacing(g.key(g.tileX((cx + 0.5) * ROADSIDE_CELL_M), g.tileY((cy + 0.5) * ROADSIDE_CELL_M))) ?? 0;
  }

  private build(id: string): Cell {
    const [cx, cy] = id.split(':').map(Number) as [number, number];
    const g = this.data.grid;
    const smooth = (x: number, y: number): number => this.sim.groundHeight(x, y);
    // Hillsides near the aircraft are drawn finer than the simulation's ground: things must stand on what is drawn.
    const heightAt = (x: number, y: number): number => this.drawn?.drawnHeight(x, y) ?? meshHeightAt(g, smooth, x, y);
    const groundAt = (x: number, y: number): number => {
      const cls = this.fields ? lcClass(sampleLandByte(x, y, g, this.fields)) : 0;
      return cls || inferProceduralGroundClass(x, y, heightAt(x, y), 0);
    };
    const out = { posts: [] as number[], poles: [] as number[], lamps: [] as number[], cars: [] as number[], fenceWires: [] as number[], powerWires: [] as number[], shade: [] as number[], glow: [] as number[], rises: [] as number[] };
    const put = (row: PostRow, inField: boolean): void => {
      const { kind, xy } = row;
      const width = POST_WIDTH_M[kind];
      const tall = POST_HEIGHT_M[kind];
      let last: [number, number, number] | null = null;
      for (let i = 0; i < xy.length; i += 2) {
        const [x, y] = [xy[i]!, xy[i + 1]!];
        const h = heightAt(x, y);
        const [ge, gn] = [(heightAt(x + 4, y) - heightAt(x - 4, y)) / 8, (heightAt(x, y + 4) - heightAt(x, y - 4)) / 8];
        const slope = Math.hypot(ge, gn);
        if (!postAllowed(kind, groundAt(x, y), h, slope, inField) || ((kind === POST.fence || kind === POST.pole) && this.roads.onRoad(x, y)) || this.airfield?.isClearedForObstacles(x, y)) {
          last = null;
          continue;
        }
        const j = Math.min(i + 2, xy.length - 2);
        const yaw = Math.atan2(xy[j + 1]! - xy[Math.max(j - 1, 1)]!, xy[j]! - xy[Math.max(j - 2, 0)]!) + Math.PI / 2;
        const lean = Math.sin(x * 12.9 + y * 78.2) * (kind === POST.pole || kind === POST.lamp ? 0.012 : 0.07);
        // The next cell draws the post that a wire was carried over to.
        if (this.cellOf(x, y) === id) {
          if (kind !== POST.car) out.shade.push(x, h, -y, width * 0.6, tall, ge, gn, 1);
          else out.shade.push(x, h, -y, 1.5, 1.1, ge, gn, 1);
          if (kind === POST.lamp) {
            // The lamp hangs 1.75 m out over the road, and the light falls under it.
            const [ax, az] = [Math.cos(yaw) * 1.75, -Math.sin(yaw) * 1.75];
            out.glow.push(x + ax, h + ge * ax - gn * az, -y + az, 7.3);
            out.rises.push(...poolRise(heightAt, x + ax, y - az, h + ge * ax - gn * az));
          }
          [out.posts, out.posts, out.poles, out.lamps, out.cars][kind]!.push(x, h, -y, yaw, width, tall * (kind === POST.fence ? 0.94 + 0.1 * Math.sin(x * 37.7) : 1), kind, lean);
        }
        if (last && kind === POST.fence) {
          for (const up of FENCE_WIRES) out.fenceWires.push(last[0], last[1] + up, -last[2], 0.02, x, h + up, -y, 0.006);
        } else if (last && kind === POST.pole) {
          const [dx, dy] = [x - last[0], y - last[2]];
          const len = Math.hypot(dx, dy);
          for (const [u, up] of POWER_WIRES) {
            const [ox, oy] = [(-dy / len) * u, (dx / len) * u];
            out.powerWires.push(last[0] + ox, last[1] + up, -(last[2] + oy), 0.7, x + ox, h + up, -(y + oy), 0.02);
          }
        }
        last = [x, h, y];
      }
    };
    for (const tile of this.roadRows.values()) for (const row of tile.get(id) ?? []) put(row, false);
    for (const row of rowsInFields(cx * ROADSIDE_CELL_M, cy * ROADSIDE_CELL_M, groundAt)) put(row, true);
    return { spacing: this.spacingAt(cx, cy), posts: new Float32Array(out.posts), poles: new Float32Array(out.poles), lamps: new Float32Array(out.lamps), cars: new Float32Array(out.cars), fenceWires: new Float32Array(out.fenceWires), powerWires: new Float32Array(out.powerWires), shade: new Float32Array(out.shade), glow: new Float32Array(out.glow), rises: new Float32Array(out.rises) };
  }

  /** Call every frame with the camera and the height of the picture in pixels. Builds at most `maxNew` cells. */
  update(camera: { position: Vector3; fov: number }, pixels: number, maxNew = 3): void {
    this.uCam.value.copy(camera.position);
    this.uPixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(pixels, 1);
    const e = camera.position.x;
    const n = -camera.position.z;
    const above = camera.position.y - this.sim.groundHeight(e, n);
    this.group.visible = above < RANGE_M.pole;
    this.glow.update();
    if (!this.group.visible) return;

    let changed = false;
    const seen = new Set<number>();
    for (const t of this.roads.roadTiles()) {
      seen.add(t.key);
      if (!t.lines || this.roadRows.has(t.key)) continue;
      const rows = this.sortRoads(t.west, t.south, t.lines);
      this.roadRows.set(t.key, rows);
      for (const id of rows.keys()) this.cells.delete(id);
      break; // one a frame
    }
    for (const key of this.roadRows.keys()) if (!seen.has(key)) this.roadRows.delete(key);

    const reach = Math.ceil(RANGE_M.pole / ROADSIDE_CELL_M);
    const [ce, cn] = [Math.floor(e / ROADSIDE_CELL_M), Math.floor(n / ROADSIDE_CELL_M)];
    const near = (cx: number, cy: number): number => Math.hypot(Math.max(Math.abs((cx + 0.5) * ROADSIDE_CELL_M - e) - ROADSIDE_CELL_M / 2, 0), Math.max(Math.abs((cy + 0.5) * ROADSIDE_CELL_M - n) - ROADSIDE_CELL_M / 2, 0));
    const wanted: Array<{ id: string; d: number }> = [];
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const d = near(ce + i, cn + j);
        const id = `${ce + i}:${cn + j}`;
        if (d >= RANGE_M.pole) continue;
        const cell = this.cells.get(id);
        // Built again when the hill under it changes to finer or coarser steps, as far as that shows.
        if (!cell || (d < REFIT_M && cell.spacing !== this.spacingAt(ce + i, cn + j))) wanted.push({ id, d });
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (const w of wanted.slice(0, maxNew)) {
      this.cells.set(w.id, this.build(w.id));
      changed = true;
    }

    const key = `${ce}:${cn}`;
    if (changed || this.waiting > 0) this.waiting++;
    // Refilled at once when the aircraft enters another cell or nothing more is to be built.
    if (key === this.key && (this.waiting === 0 || (wanted.length > maxNew && this.waiting < REFILL_FRAMES))) return;
    this.key = key;
    this.waiting = 0;
    const lists: { posts: Float32Array[]; poles: Float32Array[]; lamps: Float32Array[]; cars: Float32Array[]; wires: Float32Array[]; shade: Float32Array[]; glow: Float32Array[]; rises: Float32Array[] } = { posts: [], poles: [], lamps: [], cars: [], wires: [], shade: [], glow: [], rises: [] };
    for (const [id, cell] of this.cells) {
      const [cx, cy] = id.split(':').map(Number) as [number, number];
      const d = near(cx, cy);
      if (d > RANGE_M.pole + 2 * ROADSIDE_CELL_M) this.cells.delete(id);
      // One cell more than the range, because this list is only made again when the aircraft enters another cell.
      if (d < RANGE_M.post + ROADSIDE_CELL_M) {
        if (cell.posts.length) lists.posts.push(cell.posts);
        if (cell.shade.length) lists.shade.push(cell.shade);
        if (cell.fenceWires.length) lists.wires.push(cell.fenceWires);
      }
      if (cell.cars.length && d < RANGE_M.car + ROADSIDE_CELL_M) lists.cars.push(cell.cars);
      if (cell.lamps.length && d < RANGE_M.pole * 0.6 + ROADSIDE_CELL_M) lists.lamps.push(cell.lamps);
      if (cell.glow.length && d < LAMP_GLOW_M + ROADSIDE_CELL_M) {
        lists.glow.push(cell.glow);
        lists.rises.push(cell.rises);
      }
      if (cell.poles.length) lists.poles.push(cell.poles);
      if (cell.powerWires.length && d < 1500 + ROADSIDE_CELL_M) lists.wires.push(cell.powerWires);
    }
    const ox = ce * ROADSIDE_CELL_M;
    const oz = -cn * ROADSIDE_CELL_M;
    this.uOrigin.value.set(ox, 0, oz);
    this.posts.set(lists.posts, ox, oz, [[0, 2]]);
    this.lamps.set(lists.lamps, ox, oz, [[0, 2]]);
    this.cars.set(lists.cars, ox, oz, [[0, 2]]);
    this.poles.set(lists.poles, ox, oz, [[0, 2]]);
    this.shade.set(lists.shade, ox, oz);
    this.glow.set(lists.glow, lists.rises, ox, oz);
    this.wires.set(lists.wires, ox, oz, [[0, 2], [4, 6]]);
  }

  /** Builds everything around a point before the first frame. */
  prime(camera: { position: Vector3; fov: number }, pixels: number): void {
    for (let i = 0; i < 12; i++) this.update(camera, pixels, 400);
  }

  stats(): { posts: number; poles: number; wires: number; lamps: number; cars: number; cells: number } {
    return { posts: this.posts.count, poles: this.poles.count, wires: this.wires.count, lamps: this.lamps.count, cars: this.cars.count, cells: this.cells.size };
  }
}
