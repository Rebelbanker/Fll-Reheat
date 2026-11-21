// Highway in the sky (src/cockpit/hits.ts): where the approach tunnel's boxes stand for an aircraft lined up, off to one side, low or high, and whether
// they land where the head-up display's flight path marker says the aircraft is going.
import { describe, expect, it } from 'vitest';
import { DEG, Simulation, attitudeFromEuler, flatRunwayWorld, type SimState } from '../src/sim';
import { flightPathMarker, pointOnHud } from '../src/cockpit/avionics';
import {
  HITS_AIM_BEYOND_M, HITS_BOX_H_M, HITS_BOX_W_M, HITS_CAPTURE_DEG, HITS_GLIDE_DEG, HITS_MAX_BOXES, HITS_RANGE_M, HITS_SPACING_MAX_M, HITS_SPACING_MIN_M, HITS_STEEP_DEG,
  approachEnds, approachPosition, chooseApproach, glideHeight, hitsBoxes, hitsCorners, hitsReadout, hitsSpacingM, pathAt, runwayNumber,
} from '../src/cockpit/hits';
import { loadSpec, runway } from './helpers';

const spec = loadSpec();
const GROUND = 50;
/** A runway 3 km long pointing east, ground at 50 m. */
const ends = approachEnds({ x0: -1500, y0: 0, x1: 1500, y1: 0 }, () => GROUND);
const east = ends[0]!;
const west = ends[1]!;
const tan = (d: number) => Math.tan(d * DEG);

describe('runways and their approaches', () => {
  it('numbers a runway by its course in tens of degrees', () => {
    expect(runwayNumber(90 * DEG)).toBe('09');
    expect(runwayNumber(270 * DEG)).toBe('27');
    expect(runwayNumber(0)).toBe('36');
    expect(runwayNumber(355 * DEG)).toBe('36');
    expect(runwayNumber(100 * DEG)).toBe('10');
    expect(runwayNumber(-80 * DEG)).toBe('28');
  });

  it('makes an approach to each end, landing in opposite directions, with the ground height at the threshold', () => {
    expect(ends).toHaveLength(2);
    expect(east.id).toBe('09');
    expect(west.id).toBe('27');
    expect(east.x).toBe(-1500);
    expect(west.x).toBe(1500);
    expect(east.z).toBe(GROUND);
    expect(east.lengthM).toBeCloseTo(3000, 6);
    expect(Math.abs(Math.sin(east.course - west.course))).toBeLessThan(1e-9);
    expect(Math.cos(east.course - west.course)).toBeCloseTo(-1, 9);
  });

  it('can name the two ends as the game does instead of from the course', () => {
    const named = approachEnds({ x0: -1500, y0: 0, x1: 1500, y1: 0 }, () => GROUND, ['10', '28']);
    expect(named.map((e) => e.id)).toEqual(['10', '28']);
  });

  it('measures along (before the threshold) and across (right of the course) the approach', () => {
    const lined = approachPosition(east, { x: -6500, y: 0 });
    expect(lined.along).toBeCloseTo(5000, 6);
    expect(lined.lateral).toBeCloseTo(0, 6);
    const south = approachPosition(east, { x: -6500, y: -100 });
    expect(south.along).toBeCloseTo(5000, 6);
    expect(south.lateral).toBeCloseTo(100, 6); // heading east, south is to the right
    expect(approachPosition(east, { x: 0, y: 0 }).along).toBeCloseTo(-1500, 6); // over the runway: past the threshold
    expect(approachPosition(west, { x: 6500, y: 0 }).along).toBeCloseTo(5000, 6);
  });

  it('puts the glide slope 3 degrees up, crossing the threshold about 16 m high', () => {
    expect(glideHeight(east, -HITS_AIM_BEYOND_M)).toBeCloseTo(GROUND, 9);
    expect(glideHeight(east, 0)).toBeCloseTo(GROUND + HITS_AIM_BEYOND_M * tan(HITS_GLIDE_DEG), 9);
    expect((glideHeight(east, 6000) - glideHeight(east, 1000)) / 5000).toBeCloseTo(tan(HITS_GLIDE_DEG), 9);
    expect(glideHeight(east, -2000)).toBe(GROUND); // never below the runway
  });
});

describe('which approach to draw', () => {
  it('picks the end the aircraft is lined up on the approach side of and flying towards', () => {
    expect(chooseApproach(ends, { x: -6500, y: 0 }, 90 * DEG)?.id).toBe('09');
    expect(chooseApproach(ends, { x: 6500, y: 0 }, 270 * DEG)?.id).toBe('27');
    expect(chooseApproach(ends, { x: -6500, y: 600 }, 80 * DEG)?.id).toBe('09'); // a little off, turning in
  });

  it('draws nothing when flying away, over the runway, far off, or far out to the side', () => {
    expect(chooseApproach(ends, { x: -6500, y: 0 }, 270 * DEG)).toBeNull(); // heading away from it (and the other end is behind)
    expect(chooseApproach(ends, { x: 0, y: 0 }, 90 * DEG)).toBeNull();
    expect(chooseApproach(ends, { x: -1500 - HITS_RANGE_M - 1000, y: 0 }, 90 * DEG)).toBeNull();
    expect(chooseApproach(ends, { x: -3500, y: 8000 }, 90 * DEG)).toBeNull(); // 76 degrees off the extended centre line
  });

  it('takes the nearer end when two qualify', () => {
    const near = chooseApproach(ends, { x: -3000, y: 0 }, 90 * DEG);
    expect(near?.id).toBe('09');
  });
});

describe('the path', () => {
  it('is the centre line at glide-slope height for an aircraft that is lined up and on the slope', () => {
    const ac = { along: 6000, lateral: 0, z: glideHeight(east, 6000) };
    for (const a of [5000, 3000, 1000, 0]) {
      const p = pathAt(east, ac, a);
      expect(p.lateral).toBeCloseTo(0, 9);
      expect(p.z).toBeCloseTo(glideHeight(east, a), 6);
    }
  });

  it('closes on the centre line at the capture angle and is straight for the last 1.5 km', () => {
    const ac = { along: 8000, lateral: 1000, z: glideHeight(east, 8000) };
    const reach = 1000 / tan(HITS_CAPTURE_DEG);
    expect(pathAt(east, ac, 8000).lateral).toBeCloseTo(1000, 6);
    expect(pathAt(east, ac, 8000 - reach / 2).lateral).toBeCloseTo(500, 6);
    expect(pathAt(east, ac, 8000 - reach).lateral).toBeCloseTo(0, 6);
    expect(pathAt(east, ac, 1500).lateral).toBeCloseTo(0, 9);
    // So close in that there is no room to capture: the path is straight at once.
    const close = { along: 1200, lateral: 500, z: glideHeight(east, 1200) };
    expect(pathAt(east, close, 800).lateral).toBeCloseTo(0, 9);
  });

  it('holds height from below until the slope comes up to it, then follows the slope', () => {
    const z = glideHeight(east, 9000) - 400;
    const ac = { along: 9000, lateral: 0, z };
    expect(pathAt(east, ac, 7000).z).toBeCloseTo(z, 9);
    // The slope reaches this height where (a + aim) * tan(3 deg) = z - ground.
    const capture = (z - GROUND) / tan(HITS_GLIDE_DEG) - HITS_AIM_BEYOND_M;
    expect(pathAt(east, ac, capture + 200).z).toBeCloseTo(z, 9);
    expect(pathAt(east, ac, capture - 500).z).toBeCloseTo(glideHeight(east, capture - 500), 6);
  });

  it('descends from above no steeper than the steep limit, then follows the slope', () => {
    const ac = { along: 9000, lateral: 0, z: glideHeight(east, 9000) + 300 };
    let last = pathAt(east, ac, 9000).z;
    for (let a = 8800; a >= 0; a -= 200) {
      const p = pathAt(east, ac, a);
      expect(p.z).toBeLessThanOrEqual(last + 1e-9);
      expect((last - p.z) / 200).toBeLessThanOrEqual(tan(HITS_STEEP_DEG) + 1e-9);
      expect(p.z).toBeGreaterThanOrEqual(glideHeight(east, a) - 1e-9);
      last = p.z;
    }
    expect(pathAt(east, ac, 0).z).toBeCloseTo(glideHeight(east, 0), 6);
  });
});

describe('the boxes', () => {
  const onSlope = { x: -1500 - 6000, y: 0, z: glideHeight(east, 6000) };

  it('stands at whole multiples of the spacing along the course, ahead of the aircraft, nearest first, stopping at the threshold', () => {
    const speed = 100;
    const step = hitsSpacingM(speed);
    const boxes = hitsBoxes(east, onSlope, speed);
    expect(boxes.length).toBeGreaterThan(3);
    expect(boxes.length).toBeLessThanOrEqual(HITS_MAX_BOXES);
    expect(boxes[0]!.along).toBeLessThanOrEqual(6000 - 0.5 * step + 1e-6);
    for (let i = 0; i < boxes.length; i++) {
      expect(boxes[i]!.along % step).toBeCloseTo(0, 6);
      expect(boxes[i]!.along).toBeGreaterThanOrEqual(0);
      if (i > 0) expect(boxes[i - 1]!.along - boxes[i]!.along).toBeCloseTo(step, 6);
    }
  });

  it('keeps the same boxes in the same places as the aircraft moves along the slope (they do not slide with it)', () => {
    const a = hitsBoxes(east, onSlope, 100);
    const moved = { x: onSlope.x + 30, y: 0, z: glideHeight(east, 5970) };
    const b = hitsBoxes(east, moved, 100);
    const pos = new Map(a.map((q) => [q.along, q]));
    let shared = 0;
    for (const q of b) {
      const p = pos.get(q.along);
      if (!p) continue;
      shared++;
      expect(q.x).toBeCloseTo(p.x, 6);
      expect(q.z).toBeCloseTo(p.z, 6);
    }
    expect(shared).toBeGreaterThan(2);
  });

  it('lies on the centre line and the slope, pointing down the course, for an aircraft on the path', () => {
    for (const q of hitsBoxes(east, onSlope, 130)) {
      expect(q.y).toBeCloseTo(0, 6);
      expect(q.z).toBeCloseTo(glideHeight(east, q.along), 6);
      expect(q.heading).toBeCloseTo(east.course, 6);
    }
  });

  it('turns the boxes towards the centre line for an aircraft off to one side', () => {
    const right = { x: -1500 - 8000, y: -1000, z: glideHeight(east, 8000) }; // south of an eastbound course: to its right
    const boxes = hitsBoxes(east, right, 130);
    expect(boxes[0]!.y).toBeLessThan(0);
    expect(boxes[0]!.y).toBeGreaterThan(-1000);
    // On the capture leg the path runs about the capture angle off the course, towards the line (north of east).
    expect(boxes[0]!.heading).toBeCloseTo(east.course - HITS_CAPTURE_DEG * DEG, 1);
    const last = boxes[boxes.length - 1]!;
    expect(Math.abs(last.y)).toBeLessThan(Math.abs(boxes[0]!.y));
  });

  it('has a box width and height that make it flyable but not enormous', () => {
    const [tl, tr, br, bl] = hitsCorners({ x: 0, y: 0, z: 100, heading: 90 * DEG, along: 0 });
    expect(tr.y).toBeCloseTo(-HITS_BOX_W_M / 2, 9); // heading east: right is south
    expect(tl.y).toBeCloseTo(HITS_BOX_W_M / 2, 9);
    expect(tl.z).toBeCloseTo(100 + HITS_BOX_H_M / 2, 9);
    expect(br.z).toBeCloseTo(100 - HITS_BOX_H_M / 2, 9);
    expect(bl.x).toBeCloseTo(0, 9);
    expect(HITS_BOX_W_M).toBeGreaterThan(40);
    expect(HITS_BOX_H_M).toBeLessThan(HITS_BOX_W_M);
  });

  it('spaces boxes by time, within limits', () => {
    expect(hitsSpacingM(0)).toBe(HITS_SPACING_MIN_M);
    expect(hitsSpacingM(5000)).toBe(HITS_SPACING_MAX_M);
    expect(hitsSpacingM(120)).toBeGreaterThan(hitsSpacingM(80));
  });

  it('reports how far off the aircraft is', () => {
    const r = hitsReadout(east, { x: -1500 - 4000, y: -50, z: glideHeight(east, 4000) + 80 });
    expect(r.id).toBe('09');
    expect(r.rangeM).toBeCloseTo(4000, 6);
    expect(r.lateralM).toBeCloseTo(50, 6);
    expect(r.verticalM).toBeCloseTo(80, 6);
    const past = hitsReadout(east, { x: 0, y: 0, z: 60 });
    expect(past.rangeM).toBeLessThan(0);
  });
});

describe('on the display', () => {
  function flying(p: { x: number; y: number; z: number }, heading: number, pitch: number, climbDeg: number, speed = 110): SimState {
    const world = flatRunwayWorld(runway, 0);
    const sim = new Simulation(spec, world, { pos: { x: 0, y: -40000, z: 3000 }, heading, speed, throttle: 0.5, gearDown: true, flapSetting: 1 });
    const s = sim.state;
    s.pos = { ...p };
    s.q = attitudeFromEuler(heading, pitch, 0);
    const g = climbDeg * DEG;
    s.vel = { x: Math.sin(heading) * Math.cos(g) * speed, y: Math.cos(heading) * Math.cos(g) * speed, z: Math.sin(g) * speed };
    return s;
  }

  it('shows the next box over the flight path marker when the aircraft is flying down the path', () => {
    const p = { x: -1500 - 6000, y: 0, z: glideHeight(east, 6000) };
    const s = flying(p, east.course, 3 * DEG, -HITS_GLIDE_DEG);
    const fpm = flightPathMarker(s);
    expect(fpm.valid).toBe(true);
    const box = hitsBoxes(east, s.pos, 110)[0]!;
    const t = pointOnHud(s, { x: box.x, y: box.y, z: box.z })!;
    expect(t).not.toBeNull();
    expect(Math.abs(t.x - fpm.x)).toBeLessThan(0.01);
    expect(Math.abs(t.y - fpm.y)).toBeLessThan(0.02);
  });

  it('shows the box low and left of the marker when the aircraft is above and to the right of the path', () => {
    // Above the slope and south of an eastbound course (to the right of it), flying the same heading and slope.
    const p = { x: -1500 - 6000, y: -300, z: glideHeight(east, 6000) + 120 };
    const s = flying(p, east.course, 3 * DEG, -HITS_GLIDE_DEG);
    const fpm = flightPathMarker(s);
    const box = hitsBoxes(east, s.pos, 110)[0]!;
    const t = pointOnHud(s, { x: box.x, y: box.y, z: box.z })!;
    expect(t.x).toBeLessThan(fpm.x); // fly left to meet it
    expect(t.y).toBeLessThan(fpm.y); // and down
  });

  it('puts the four corners of a box in order around its middle', () => {
    const p = { x: -1500 - 3000, y: 0, z: glideHeight(east, 3000) };
    const s = flying(p, east.course, 3 * DEG, -HITS_GLIDE_DEG);
    const box = hitsBoxes(east, s.pos, 110)[0]!;
    const [tl, tr, br, bl] = hitsCorners(box).map((c) => pointOnHud(s, c)!);
    expect(tl!.x).toBeLessThan(tr!.x);
    expect(bl!.x).toBeLessThan(br!.x);
    expect(tl!.y).toBeGreaterThan(bl!.y);
    expect(tr!.y).toBeGreaterThan(br!.y);
  });
});
