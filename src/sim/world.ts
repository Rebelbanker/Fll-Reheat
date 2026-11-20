import { Vec3, clamp, lerp, normalize, smoothstep } from './vec';

// The ground the aircraft moves over: a height query, a surface normal, and a surface type.
// The sim only talks to the `World` interface, so tests can use a flat plane and the game can use
// real Iceland terrain without either one knowing about the other.

export type SurfaceKind = 'asphalt' | 'rough' | 'water';

export interface SurfaceProps {
  kind: SurfaceKind;
  /** Extra rolling resistance coefficient added to whatever the tyre has. */
  rollingExtra: number;
  /** Multiplier on the tyre's friction limit (wet or loose ground grips less). */
  frictionScale: number;
}

export interface World {
  groundHeight(x: number, y: number): number;
  groundNormal(x: number, y: number): Vec3;
  surfaceAt(x: number, y: number): SurfaceProps;
  /** Steady wind, world axes (m/s). Used when `windAt` is absent (tests use this; the game uses `windAt`). */
  wind: Vec3;
  /** Wind at a place and time (x, y east and north, z up in metres; t is the simulation clock in seconds), with gusts. Optional. */
  windAt?(x: number, y: number, z: number, t: number): Vec3;
}

/** A wind source that also wants to know about the ground under it (friction slows and roughens the wind over land). */
export type WindFunction = (x: number, y: number, z: number, t: number, ground: { aglM: number; land: boolean }) => Vec3;

const ASPHALT: SurfaceProps = { kind: 'asphalt', rollingExtra: 0, frictionScale: 1 };
const ROUGH: SurfaceProps = { kind: 'rough', rollingExtra: 0.07, frictionScale: 0.65 };
const WATER: SurfaceProps = { kind: 'water', rollingExtra: 0.3, frictionScale: 0.3 };

/** Numerical surface normal from a height function (central differences). */
export function normalFromHeight(height: (x: number, y: number) => number, x: number, y: number, h = 4): Vec3 {
  const dzdx = (height(x + h, y) - height(x - h, y)) / (2 * h);
  const dzdy = (height(x, y + h) - height(x, y - h)) / (2 * h);
  return normalize({ x: -dzdx, y: -dzdy, z: 1 });
}

/** A perfectly flat, asphalt-covered world. Used by tests. */
export function flatWorld(height = 0, wind: Vec3 = { x: 0, y: 0, z: 0 }): World {
  return {
    groundHeight: () => height,
    groundNormal: () => ({ x: 0, y: 0, z: 1 }),
    surfaceAt: () => ASPHALT,
    wind,
  };
}

// ----- Terrain tile -----

export interface Dem {
  /** Number of posts along each side. */
  size: number;
  /** Metres between posts. */
  step: number;
  /** Distance from the origin to each edge, metres. */
  half: number;
  /** Row 0 is the north edge, column 0 is the west edge. Metres above sea level. */
  data: Float32Array;
}

export interface DemMeta {
  size: number;
  post_spacing_m: number;
  half_size_m: number;
}

export function parseDem(meta: DemMeta, buffer: ArrayBuffer): Dem {
  const data = new Float32Array(buffer);
  if (data.length !== meta.size * meta.size) {
    throw new Error(`Terrain tile is the wrong size: expected ${meta.size * meta.size} values, got ${data.length}.`);
  }
  return { size: meta.size, step: meta.post_spacing_m, half: meta.half_size_m, data };
}

/** Bilinear height from the tile. Outside the tile it holds the edge value. */
export function demHeight(dem: Dem, x: number, y: number): number {
  const c = clamp((x + dem.half) / dem.step, 0, dem.size - 1.0001);
  const r = clamp((dem.half - y) / dem.step, 0, dem.size - 1.0001);
  const c0 = Math.floor(c);
  const r0 = Math.floor(r);
  const fc = c - c0;
  const fr = r - r0;
  const n = dem.size;
  const d = dem.data;
  const h00 = d[r0 * n + c0]!;
  const h01 = d[r0 * n + c0 + 1]!;
  const h10 = d[(r0 + 1) * n + c0]!;
  const h11 = d[(r0 + 1) * n + c0 + 1]!;
  return lerp(lerp(h00, h01, fc), lerp(h10, h11, fc), fr);
}

export interface RunwayEnd {
  id: string;
  xM: number;
  yM: number;
  elevationM: number;
}

export interface RunwaySpec {
  id: string;
  widthM: number;
  ends: [RunwayEnd, RunwayEnd];
}

/** Geometry derived from a runway's two ends, shared by the sim and the renderer. */
export interface RunwayFrame {
  spec: RunwaySpec;
  /** Position of the first end (the one the unit vector points away from). */
  x0: number;
  y0: number;
  z0: number;
  z1: number;
  /** Unit vector from end 0 to end 1. */
  ux: number;
  uy: number;
  length: number;
  /** Heading of the end-0-to-end-1 direction, radians clockwise from true north. */
  heading: number;
}

export function runwayFrame(spec: RunwaySpec): RunwayFrame {
  const [a, b] = spec.ends;
  const dx = b.xM - a.xM;
  const dy = b.yM - a.yM;
  const length = Math.hypot(dx, dy);
  return {
    spec,
    x0: a.xM,
    y0: a.yM,
    z0: a.elevationM,
    z1: b.elevationM,
    ux: dx / length,
    uy: dy / length,
    length,
    heading: Math.atan2(dx, dy),
  };
}

/** Position along the runway (from end 0) and across it (positive to the left of the end-0 to end-1 direction). */
export function runwayCoords(rw: RunwayFrame, x: number, y: number): { along: number; across: number } {
  const dx = x - rw.x0;
  const dy = y - rw.y0;
  return { along: dx * rw.ux + dy * rw.uy, across: -dx * rw.uy + dy * rw.ux };
}

/** Flat, true-to-published runway plane height at a distance along the runway. */
export function runwayPlaneHeight(rw: RunwayFrame, along: number): number {
  return lerp(rw.z0, rw.z1, clamp(along / rw.length, 0, 1));
}

/**
 * The places along the runway where the flat plane changes slope, with its height at each: level at the end-0 elevation from
 * `overrun` metres before end 0 to end 0, a straight ramp up to the end-1 elevation, then level again to `overrun` past end 1.
 * Joining these points with straight lines gives exactly `runwayPlaneHeight` everywhere, which a single four-corner quad does not
 * (its ends are clamped but its slope is not, so it sat up to a third of a metre under the terrain and the runway vanished).
 */
export function runwayPlaneStations(rw: RunwayFrame, overrun: number): Array<{ along: number; z: number }> {
  return [-overrun, 0, rw.length, rw.length + overrun].map((along) => ({ along, z: runwayPlaneHeight(rw, along) }));
}

/** How much of the airfield flattening applies at a point: 1 on the runway strip, fading to 0 away from it. */
export function flattenWeight(rw: RunwayFrame, along: number, across: number): number {
  const overrun = 300;
  const halfFlat = rw.spec.widthM / 2 + 30;
  const blend = 150;
  const ex = Math.max(-overrun - along, 0, along - (rw.length + overrun));
  const ey = Math.max(Math.abs(across) - halfFlat, 0);
  return 1 - smoothstep(0, blend, Math.hypot(ex, ey));
}

/**
 * Anything that can say how high the bare ground is at a point. The sim does not care whether that is one small tile or a
 * whole country streamed in as the aircraft moves.
 */
export interface HeightField {
  heightAt(x: number, y: number): number;
}

export function demField(dem: Dem): HeightField {
  return { heightAt: (x, y) => demHeight(dem, x, y) };
}

/** Real terrain from a height tile (or any height field), with the runway strip flattened to its published elevations. */
export function makeTerrainWorld(source: Dem | HeightField, runway: RunwaySpec, wind: Vec3 | WindFunction = { x: 0, y: 0, z: 0 }): World {
  const rw = runwayFrame(runway);
  const field: HeightField = 'heightAt' in source ? source : demField(source);
  const height = (x: number, y: number): number => {
    const dz = field.heightAt(x, y);
    const { along, across } = runwayCoords(rw, x, y);
    const w = flattenWeight(rw, along, across);
    if (w <= 0) return dz;
    return lerp(dz, runwayPlaneHeight(rw, along), w);
  };
  const surfaceAt = (x: number, y: number): SurfaceProps => {
    if (height(x, y) <= 0.3 && field.heightAt(x, y) <= 0.3) return WATER;
    const { along, across } = runwayCoords(rw, x, y);
    const onPavement = Math.abs(across) <= rw.spec.widthM / 2 && along >= -60 && along <= rw.length + 60;
    return onPavement ? ASPHALT : ROUGH;
  };
  const world: World = {
    groundHeight: height,
    groundNormal: (x, y) => normalFromHeight(height, x, y),
    surfaceAt,
    wind: typeof wind === 'function' ? { x: 0, y: 0, z: 0 } : wind,
  };
  if (typeof wind === 'function') {
    world.windAt = (x, y, z, t) => {
      const h = height(x, y);
      return wind(x, y, z, t, { aglM: z - h, land: h > 0.5 });
    };
  }
  return world;
}

/** A flat world with a runway painted on it, for fast tests and for the startup self-check. */
export function flatRunwayWorld(runway: RunwaySpec, groundHeight = 0): World {
  const rw = runwayFrame(runway);
  return {
    groundHeight: (x, y) => {
      const { along, across } = runwayCoords(rw, x, y);
      const w = flattenWeight(rw, along, across);
      return lerp(groundHeight, runwayPlaneHeight(rw, along), w);
    },
    groundNormal: (x, y) =>
      normalFromHeight((px, py) => {
        const { along, across } = runwayCoords(rw, px, py);
        return lerp(groundHeight, runwayPlaneHeight(rw, along), flattenWeight(rw, along, across));
      }, x, y),
    surfaceAt: (x, y) => {
      const { along, across } = runwayCoords(rw, x, y);
      return Math.abs(across) <= rw.spec.widthM / 2 && along >= -60 && along <= rw.length + 60 ? ASPHALT : ROUGH;
    },
    wind: { x: 0, y: 0, z: 0 },
  };
}
