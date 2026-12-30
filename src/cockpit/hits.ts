import type { RunwaySpec, Vec3 } from '../sim';

// Highway in the sky (HITS): the approach drawn as a tunnel of boxes on the head-up display, so an approach can be flown in cloud, at night or in rain
// with the runway out of sight. Each box is a rectangle standing across the planned path; fly the flight path marker through the next box, then
// the next, and the path carries you down a 3 degree glide slope on to the runway's centre line to the touchdown zone.
//
// Everything here is plain geometry in the simulation's axes (x east, y north, z up, metres; headings in radians clockwise from north), so it can be
// tested without a display. The head-up display (render/cockpit/headUp.ts) only projects and draws what this returns.
//
// The path is fixed to the runway (build A3). It starts at the threshold, on the runway, and climbs the glide slope straight out along the extended
// centre line, and it stays exactly there whatever the aircraft does: the boxes stand at the same places in the world every frame, so the pilot flies
// to them and through them. Distances along the approach are `along`, in metres before the threshold (positive on the approach side, negative over
// the runway). The boxes are close together near the runway and further apart far out, and the tunnel narrows to the runway's width at the threshold.
// It is drawn only within range of the runway end (20 km at most, less for a short strip).

export const HITS_GLIDE_DEG = 3;
/** The glide slope's aim point on the runway, metres beyond the threshold (so it crosses the threshold about 16 m up). */
export const HITS_AIM_BEYOND_M = 300;
/** Box size (metres) far out: wide enough to be flown through by hand, high enough for the glide slope's tolerance. Near the runway the box narrows to the runway's width and never goes below the ground. */
export const HITS_BOX_W_M = 70;
export const HITS_BOX_H_M = 40;
/** The narrowest a box gets at the threshold (a gravel strip is narrower than that), and how fast it widens going out: metres of width per metre along. */
export const HITS_BOX_W_MIN_M = 30;
export const HITS_BOX_W_FLARE = 0.04;
/** The boxes stand this far apart (metres) near the runway, and the gap grows with distance (6 % of it) once that is more than this, so far boxes are not packed into a blur. */
export const HITS_STEP_MIN_M = 200;
export const HITS_STEP_GROWTH = 0.06;
/** A box closer than this ahead of the aircraft (metres along) is no longer drawn: it is round the pilot's ears. */
export const HITS_PASSED_M = 60;
/** To find which box to point the way-in arrow at: the path is met by closing on the centre line at this angle to it, and by descending no steeper than this from above. */
export const HITS_CAPTURE_DEG = 28;
export const HITS_STEEP_DEG = 6;
/** Where HITS is offered: within this distance of the threshold (at most, see `hitsReachM`), within this angle of the extended centre line, and for an aircraft heading within this angle of the course. */
export const HITS_RANGE_M = 20000;
/** With a whole country of runways, a short strip is only worth offering when you are close to it: the range grows with the runway's length (15 times it), between these limits. */
export const HITS_REACH_PER_M = 15;
export const HITS_REACH_MIN_M = 6000;
export const HITS_CONE_DEG = 65;
export const HITS_HEADING_DEG = 85;
/** Closer to the threshold than this (metres along) the display is off: the pilot is flaring over the runway. */
export const HITS_OFF_ALONG_M = 200;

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
  /** The runway's width in metres, when known: the tunnel narrows to it at the threshold, and the display outlines the runway with it. */
  widthM?: number;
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
  const mk = (e: typeof a, course: number): HitsRunway => ({ id: e.id, x: e.xM, y: e.yM, z: e.elevationM, course, lengthM, widthM: spec.widthM, ...(airfield ? { airfield } : {}) });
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

/** How far out HITS is offered for a runway of this length: every runway over 1.3 km from 20 km away, a 1 km strip from 15 km, a gravel strip of 500 m only from 7.5 km. */
export function hitsReachM(lengthM: number): number {
  return Math.min(HITS_RANGE_M, Math.max(HITS_REACH_MIN_M, lengthM * HITS_REACH_PER_M));
}

/** The angle between two headings, radians, 0..PI. */
function angleBetween(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

/**
 * Which approach, if any, to draw for an aircraft at `pos` heading `heading`: the runway end it is lined up on the approach side of, flying generally
 * towards it, within range of its threshold. If both ends qualify, the nearer.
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
    const range = Math.hypot(along, lateral);
    if (along < HITS_OFF_ALONG_M || range > reach) continue;
    if (Math.abs(Math.atan2(lateral, along)) > HITS_CONE_DEG * DEG) continue;
    if (angleBetween(heading, rw.course) > HITS_HEADING_DEG * DEG) continue;
    // Rank by how far along its own reach you are, so a big airport's approach is not taken over by a small strip that happens to be a little nearer.
    const key = range / reach;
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

export interface HitsBox {
  /** Centre of the box on the path, map axes. */
  x: number;
  y: number;
  z: number;
  /** The way the path runs here, radians clockwise from north. */
  heading: number;
  /** Metres before the threshold. */
  along: number;
  /** Size in metres. Without them the full-size box. */
  widthM?: number;
  heightM?: number;
}

/**
 * Where the boxes stand: metres before the threshold, from 0 (the threshold itself) outwards. Close together near the runway and spreading out far
 * away. They depend on nothing but the distance, so they are the same for every runway and every aircraft, and a box never moves.
 */
export function hitsStations(reachM: number = HITS_RANGE_M): number[] {
  const out = [0];
  let a = 0;
  for (;;) {
    a += Math.max(HITS_STEP_MIN_M, a * HITS_STEP_GROWTH);
    if (a > reachM) break;
    out.push(a);
  }
  return out;
}
const STATIONS = hitsStations(HITS_RANGE_M);

/** The box standing `along` metres before the threshold: on the centre line at the glide slope's height, narrowing to the runway's width and never reaching below the ground. */
export function hitsBoxAt(rw: HitsRunway, along: number): HitsBox {
  const [fx, fy] = fwd(rw.course);
  const z = glideHeight(rw, along);
  const base = Math.max(HITS_BOX_W_MIN_M, rw.widthM ?? 0);
  return {
    x: rw.x - fx * along,
    y: rw.y - fy * along,
    z,
    heading: rw.course,
    along,
    widthM: Math.min(HITS_BOX_W_M, base + Math.max(along, 0) * HITS_BOX_W_FLARE),
    heightM: Math.min(HITS_BOX_H_M, 2 * (z - rw.z)),
  };
}

/** The boxes still ahead of an aircraft (further along its approach than it is, nearer the runway), nearest the aircraft first; the last is at the threshold. */
export function hitsBoxes(rw: HitsRunway, pos: Vec3): HitsBox[] {
  const here = approachPosition(rw, pos).along;
  const out: HitsBox[] = [];
  for (let i = STATIONS.length - 1; i >= 0; i--) {
    const along = STATIONS[i]!;
    if (along > here - HITS_PASSED_M || along > hitsReachM(rw.lengthM)) continue;
    out.push(hitsBoxAt(rw, along));
  }
  return out;
}

/**
 * Which of `boxes` (from `hitsBoxes`) to point the way-in arrow at when the picture does not hold them: the first one the aircraft could meet by closing
 * on the centre line at the capture angle, and by descending to the slope from above (no steeper than the limit) or levelling off below it. On the path
 * that is the nearest; far off it, one further along. Returns an index into `boxes`.
 */
export function hitsLeadIndex(rw: HitsRunway, pos: Vec3, boxes: readonly HitsBox[]): number {
  if (boxes.length === 0) return 0;
  const here = approachPosition(rw, pos);
  const sideReach = Math.abs(here.lateral) / Math.tan(HITS_CAPTURE_DEG * DEG);
  const above = pos.z - glideHeight(rw, here.along);
  const upDownReach = above > 0 ? above / (Math.tan(HITS_STEEP_DEG * DEG) - Math.tan(HITS_GLIDE_DEG * DEG)) : -above / Math.tan(HITS_GLIDE_DEG * DEG);
  const want = here.along - Math.max(sideReach, upDownReach, 2 * HITS_PASSED_M);
  const i = boxes.findIndex((b) => b.along <= want);
  return i < 0 ? boxes.length - 1 : i;
}

/** The four corners of a box in map axes, in order: top left, top right, bottom right, bottom left, seen from behind it (looking along the path). */
export function hitsCorners(b: HitsBox, widthM = b.widthM ?? HITS_BOX_W_M, heightM = b.heightM ?? HITS_BOX_H_M): [Vec3, Vec3, Vec3, Vec3] {
  const [rx, ry] = rgt(b.heading);
  const hw = widthM / 2;
  const hh = heightM / 2;
  const c = (sx: number, sz: number): Vec3 => ({ x: b.x + rx * hw * sx, y: b.y + ry * hw * sx, z: b.z + hh * sz });
  return [c(-1, 1), c(1, 1), c(1, -1), c(-1, -1)];
}

/** The runway itself as a rectangle on the ground, in map axes: near left, near right, far right, far left (seen from the approach). The display outlines it so the tunnel is seen to end on it. */
export function hitsRunwayOutline(rw: HitsRunway): [Vec3, Vec3, Vec3, Vec3] {
  const [fx, fy] = fwd(rw.course);
  const [rx, ry] = rgt(rw.course);
  const hw = (rw.widthM ?? HITS_BOX_W_MIN_M) / 2;
  const c = (len: number, side: number): Vec3 => ({ x: rw.x + fx * len + rx * hw * side, y: rw.y + fy * len + ry * hw * side, z: rw.z });
  return [c(0, -1), c(0, 1), c(rw.lengthM, 1), c(rw.lengthM, -1)];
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

/** The words that name the approach on the display: "BIKF 28". An airstrip that has no code of its own (the game names it from the nearest place, a long slug) shows as "STRIP 09". */
export function hitsLabel(rw: HitsRunway): string {
  const code = rw.airfield && /^[A-Z0-9-]{3,7}$/.test(rw.airfield) ? rw.airfield : rw.airfield ? 'STRIP' : '';
  return `${code ? code + ' ' : ''}${rw.id}`;
}

/** How far off the centre line and the slope an aircraft is, for the words on the display. */
export function hitsReadout(rw: HitsRunway, pos: Vec3): HitsReadout {
  const p = approachPosition(rw, pos);
  return { id: rw.id, ...(rw.airfield ? { airfield: rw.airfield } : {}), rangeM: p.along, lateralM: p.lateral, verticalM: pos.z - glideHeight(rw, p.along) };
}
