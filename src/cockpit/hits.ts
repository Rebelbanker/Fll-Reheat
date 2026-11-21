import type { RunwaySpec, Vec3 } from '../sim';

// Highway in the sky (HITS): the approach drawn as a tunnel of boxes on the head-up display, so an approach can be flown in cloud, at night or in rain
// with the runway out of sight. Each box is a rectangle standing across the planned path; fly the flight path marker through the next box, then
// the next, and the path carries you down a 3 degree glide slope on to the runway's centre line to the touchdown zone.
//
// Everything here is plain geometry in the simulation's axes (x east, y north, z up, metres; headings in radians clockwise from north), so it can be
// tested without a display. The head-up display (render/cockpit/headUp.ts) only projects and draws what this returns.
//
// The path. Distances along the approach are `along`, in metres before the threshold (positive on the approach side, negative over the runway).
// On the final approach the path is the runway centre line at the glide slope's height. From off to one side it first closes on the centre line at a
// capture angle; from below the glide slope it holds its height until the slope comes up to it; from above, it descends steeply (no steeper than
// 6 degrees) until it meets the slope. The boxes are fixed along the course (at whole multiples of their spacing), so the pilot sweeps through them.

export const HITS_GLIDE_DEG = 3;
/** The glide slope's aim point on the runway, metres beyond the threshold (so it crosses the threshold about 16 m up). */
export const HITS_AIM_BEYOND_M = 300;
/** Box size (metres): wide enough to be flown through by hand, high enough for the glide slope's tolerance. */
export const HITS_BOX_W_M = 70;
export const HITS_BOX_H_M = 40;
export const HITS_MAX_BOXES = 9;
/** Seconds between boxes at the aircraft's ground speed, limited to a distance range in metres. */
export const HITS_SPACING_S = 1.6;
export const HITS_SPACING_MIN_M = 120;
export const HITS_SPACING_MAX_M = 650;
/** The path closes on the centre line at this angle to it, and descends no steeper than this to capture the slope from above. */
export const HITS_CAPTURE_DEG = 28;
export const HITS_STEEP_DEG = 6;
/** Where HITS is offered: within this distance of the threshold, within this angle of the extended centre line, and for an aircraft heading within this angle of the course. */
export const HITS_RANGE_M = 45000;
/** With a whole country of runways, a short strip is only worth offering when you are close to it: the range grows with the runway's length (15 times it), between these limits. */
export const HITS_REACH_PER_M = 15;
export const HITS_REACH_MIN_M = 6000;
export const HITS_CONE_DEG = 65;
export const HITS_HEADING_DEG = 85;

const DEG = Math.PI / 180;

export interface HitsRunway {
  /** Runway number as painted: the course in tens of degrees ("10", "28"). */
  id: string;
  /** The threshold: map metres east and north, and the ground's height there (metres above sea level). */
  x: number;
  y: number;
  z: number;
  /** The landing direction, radians clockwise from north. */
  course: number;
  lengthM: number;
  /** The airfield this end belongs to (its code, "BIKF"), shown on the display. */
  airfield?: string;
}

const fwd = (course: number): [number, number] => [Math.sin(course), Math.cos(course)];
const rgt = (course: number): [number, number] => [Math.cos(course), -Math.sin(course)];

/** The runway number for a course: tens of degrees, 01 to 36. */
export function runwayNumber(course: number): string {
  const deg = ((course / DEG) % 360 + 360) % 360;
  const n = Math.round(deg / 10) % 36;
  return String(n === 0 ? 36 : n).padStart(2, '0');
}

/**
 * The two approaches of a runway given its ends (the same ends the map and the HSI use): landing from end 0 towards end 1, and the other way.
 * `names` are the numbers the game calls the two ends (Keflavik is "10" and "28" in the menu); without them they come from the course.
 */
export function approachEnds(r: { x0: number; y0: number; x1: number; y1: number }, groundAt: (x: number, y: number) => number, names?: [string, string]): HitsRunway[] {
  const length = Math.hypot(r.x1 - r.x0, r.y1 - r.y0);
  const course01 = Math.atan2(r.x1 - r.x0, r.y1 - r.y0);
  const course10 = course01 + Math.PI;
  return [
    { id: names?.[0] ?? runwayNumber(course01), x: r.x0, y: r.y0, z: groundAt(r.x0, r.y0), course: course01, lengthM: length },
    { id: names?.[1] ?? runwayNumber(course10), x: r.x1, y: r.y1, z: groundAt(r.x1, r.y1), course: course10, lengthM: length },
  ];
}

/**
 * The two approaches of a runway as the game stores it: landing towards end 1 from end 0, and the other way. The threshold is the runway end and its
 * height is the published elevation (the sim levels the ground to exactly that), so this needs no look at the terrain.
 * HITS is plain geometry on these; it is not tied to any radio aid, and every runway end in the game has one.
 */
export function runwayApproaches(spec: RunwaySpec, airfield?: string): HitsRunway[] {
  const [a, b] = spec.ends;
  const lengthM = Math.hypot(b.xM - a.xM, b.yM - a.yM);
  const course01 = Math.atan2(b.xM - a.xM, b.yM - a.yM);
  const mk = (e: typeof a, course: number): HitsRunway => ({ id: e.id, x: e.xM, y: e.yM, z: e.elevationM, course, lengthM, ...(airfield ? { airfield } : {}) });
  return [mk(a, course01), mk(b, course01 + Math.PI)];
}

/** Where a point is, measured from a runway's threshold along and across its approach course. `along` positive before the threshold, `lateral` positive to the right of the course. */
export function approachPosition(rw: HitsRunway, p: { x: number; y: number }): { along: number; lateral: number } {
  const dx = p.x - rw.x;
  const dy = p.y - rw.y;
  const [fx, fy] = fwd(rw.course);
  const [rx, ry] = rgt(rw.course);
  return { along: -(dx * fx + dy * fy), lateral: dx * rx + dy * ry };
}

/** Height of the glide slope above sea level at `along` metres before the threshold. */
export function glideHeight(rw: HitsRunway, along: number): number {
  return rw.z + Math.max(along + HITS_AIM_BEYOND_M, 0) * Math.tan(HITS_GLIDE_DEG * DEG);
}

/** How far out HITS is offered for a runway of this length: 3 km runways from 45 km away, a 1 km strip from 15 km, a gravel strip of 500 m only from 7.5 km. */
export function hitsReachM(lengthM: number): number {
  return Math.min(HITS_RANGE_M, Math.max(HITS_REACH_MIN_M, lengthM * HITS_REACH_PER_M));
}

/** The angle between two headings, radians, 0..PI. */
function angleBetween(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

/**
 * Which approach, if any, to draw for an aircraft at `pos` heading `heading`: the runway end it is lined up on the approach side of, flying generally
 * towards it, close enough to matter. If both ends qualify, the nearer.
 */
export function chooseApproach(ends: readonly HitsRunway[], pos: { x: number; y: number }, heading: number, current?: HitsRunway | null): HitsRunway | null {
  let best: HitsRunway | null = null;
  let bestKey = Infinity;
  let keep: HitsRunway | null = null;
  let keepKey = Infinity;
  for (const rw of ends) {
    const reach = hitsReachM(rw.lengthM);
    // A cheap test first: the whole country's runway ends are in the list, and nearly all are out of range.
    if (Math.abs(rw.x - pos.x) > reach || Math.abs(rw.y - pos.y) > reach) continue;
    const { along, lateral } = approachPosition(rw, pos);
    if (along < 200 || along > reach) continue;
    if (Math.abs(Math.atan2(lateral, along)) > HITS_CONE_DEG * DEG) continue;
    if (angleBetween(heading, rw.course) > HITS_HEADING_DEG * DEG) continue;
    // Rank by how far along its own reach you are, so a big airport's approach is not taken over by a small strip that happens to be a little nearer.
    const key = along / reach;
    if (rw === current) {
      keep = rw;
      keepKey = key;
    }
    if (key < bestKey) {
      best = rw;
      bestKey = key;
    }
  }
  // With two runways about as near (a crossing, a parallel pair), stay on the one already shown unless the other is clearly nearer.
  if (keep && best && keep !== best && keepKey < bestKey * 1.25 + 0.02) return keep;
  return best;
}

/** The planned path at `along` for an aircraft at `ac` (along, lateral, height above sea): returns the path's lateral offset and height there. */
export function pathAt(rw: HitsRunway, ac: { along: number; lateral: number; z: number }, along: number): { lateral: number; z: number } {
  // Sideways: close on the centre line at the capture angle, but never later than 1.5 km before the threshold (so the last stretch is always straight).
  const reach = Math.abs(ac.lateral) / Math.tan(HITS_CAPTURE_DEG * DEG);
  const endAlong = Math.max(ac.along - reach, Math.min(1500, ac.along));
  const span = Math.max(ac.along - endAlong, 1);
  const k = Math.min(Math.max((along - endAlong) / span, 0), 1);
  const lateral = ac.lateral * k;
  // Up and down: the glide slope, held at the aircraft's own height until the slope reaches it (from below), or reached by a steep descent (from above).
  const glide = glideHeight(rw, along);
  let z: number;
  if (glideHeight(rw, ac.along) > ac.z) z = Math.min(glide, ac.z);
  else z = Math.max(glide, ac.z - (ac.along - along) * Math.tan(HITS_STEEP_DEG * DEG));
  return { lateral, z };
}

/** A point of the path in map axes at `along`. */
function pathPoint(rw: HitsRunway, ac: { along: number; lateral: number; z: number }, along: number): Vec3 {
  const p = pathAt(rw, ac, along);
  const [fx, fy] = fwd(rw.course);
  const [rx, ry] = rgt(rw.course);
  return { x: rw.x - fx * along + rx * p.lateral, y: rw.y - fy * along + ry * p.lateral, z: p.z };
}

export interface HitsBox {
  /** Centre of the box, map axes. */
  x: number;
  y: number;
  z: number;
  /** The way the path runs here, radians clockwise from north. */
  heading: number;
  /** Metres before the threshold. */
  along: number;
}

/** Distance between boxes for a ground speed. */
export function hitsSpacingM(groundSpeedMs: number): number {
  return Math.min(HITS_SPACING_MAX_M, Math.max(HITS_SPACING_MIN_M, groundSpeedMs * HITS_SPACING_S));
}

/** The boxes ahead of an aircraft, nearest first. They stand at whole multiples of the spacing along the course and stop at the threshold. */
export function hitsBoxes(rw: HitsRunway, pos: Vec3, groundSpeedMs: number, count = HITS_MAX_BOXES): HitsBox[] {
  const here = approachPosition(rw, pos);
  const ac = { along: here.along, lateral: here.lateral, z: pos.z };
  const step = hitsSpacingM(groundSpeedMs);
  // The first box is at least half a step ahead, so one is never right on top of the pilot.
  const first = Math.floor((ac.along - 0.5 * step) / step) * step;
  const out: HitsBox[] = [];
  for (let k = 0; k < count; k++) {
    const along = first - k * step;
    if (along < 0) break;
    const c = pathPoint(rw, ac, along);
    const ahead = pathPoint(rw, ac, Math.max(along - 60, 0));
    const behind = pathPoint(rw, ac, along + 60);
    out.push({ x: c.x, y: c.y, z: c.z, heading: Math.atan2(ahead.x - behind.x, ahead.y - behind.y), along });
  }
  return out;
}

/** The four corners of a box in map axes, in order: top left, top right, bottom right, bottom left, seen from behind it (looking along the path). */
export function hitsCorners(b: HitsBox, widthM = HITS_BOX_W_M, heightM = HITS_BOX_H_M): [Vec3, Vec3, Vec3, Vec3] {
  const [rx, ry] = rgt(b.heading);
  const hw = widthM / 2;
  const hh = heightM / 2;
  const c = (sx: number, sz: number): Vec3 => ({ x: b.x + rx * hw * sx, y: b.y + ry * hw * sx, z: b.z + hh * sz });
  return [c(-1, 1), c(1, 1), c(1, -1), c(-1, -1)];
}

export interface HitsReadout {
  /** Runway number. */
  id: string;
  /** The airfield's code, when the runway knows it. */
  airfield?: string;
  /** Metres to the threshold along the course (negative once past it). */
  rangeM: number;
  /** Metres right (+) or left (-) of the centre line. */
  lateralM: number;
  /** Metres above (+) or below (-) the glide slope. */
  verticalM: number;
}

/** How far off the centre line and the slope an aircraft is, for the words on the display. */
export function hitsReadout(rw: HitsRunway, pos: Vec3): HitsReadout {
  const p = approachPosition(rw, pos);
  return { id: rw.id, ...(rw.airfield ? { airfield: rw.airfield } : {}), rangeM: p.along, lateralM: p.lateral, verticalM: pos.z - glideHeight(rw, p.along) };
}
