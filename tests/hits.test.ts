// Highway in the sky (src/cockpit/hits.ts): the approach tunnel is fixed to the runway (it starts at the threshold and climbs the 3 degree slope out
// along the centre line, whatever the aircraft does), is offered only within range, and lands where the head-up display's flight path marker says the
// aircraft is going when it is flying down it.
import { describe, expect, it } from 'vitest';
import { DEG, Simulation, attitudeFromEuler, flatRunwayWorld, type SimState } from '../src/sim';
import { flightPathMarker, pointOnHud } from '../src/cockpit/avionics';
import {
  HITS_AIM_BEYOND_M, HITS_BOX_H_M, HITS_BOX_W_M, HITS_BOX_W_MIN_M, HITS_GLIDE_DEG, HITS_OFF_ALONG_M, HITS_PASSED_M, HITS_RANGE_M, HITS_STEP_GROWTH, HITS_STEP_MIN_M,
  approachEnds, approachPosition, chooseApproach, glideHeight, hitsBoxAt, hitsBoxes, hitsCorners, hitsLabel, hitsLeadIndex, hitsReachM, hitsReadout, hitsRunwayOutline, hitsStations,
  runwayApproaches, runwayNumber,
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
    expect(chooseApproach(ends, { x: -1500 - HITS_RANGE_M - 1000, y: 0 }, 90 * DEG)).toBeNull(); // beyond 20 km
    expect(chooseApproach(ends, { x: -3500, y: 8000 }, 90 * DEG)).toBeNull(); // 76 degrees off the extended centre line
  });

  it('takes the nearer end when two qualify', () => {
    const near = chooseApproach(ends, { x: -3000, y: 0 }, 90 * DEG);
    expect(near?.id).toBe('09');
  });
});

describe('range', () => {
  it('is 20 km at most, for a runway over 1.3 km, and shorter for a short strip', () => {
    expect(HITS_RANGE_M).toBe(20000);
    expect(hitsReachM(3000)).toBe(20000);
    expect(hitsReachM(2000)).toBe(20000);
    expect(hitsReachM(1000)).toBe(15000);
    expect(hitsReachM(500)).toBe(7500);
    expect(hitsReachM(200)).toBeGreaterThanOrEqual(6000);
  });

  it('offers the approach inside 20 km of the threshold and not outside it', () => {
    expect(chooseApproach(ends, { x: -1500 - 19000, y: 0 }, 90 * DEG)?.id).toBe('09');
    expect(chooseApproach(ends, { x: -1500 - 21000, y: 0 }, 90 * DEG)).toBeNull();
    // The range is the distance to the threshold, not just the distance along the course.
    expect(chooseApproach(ends, { x: -1500 - 12000, y: 17000 }, 90 * DEG)).toBeNull(); // 20.8 km away though only 12 km out, and 55 degrees off the line
    expect(chooseApproach(ends, { x: -1500 - 12000, y: 12000 }, 90 * DEG)?.id).toBe('09'); // 17 km away, 45 degrees off
  });

  it('goes off over the last 200 m to the threshold (the flare)', () => {
    expect(chooseApproach(ends, { x: -1500 - (HITS_OFF_ALONG_M + 50), y: 0 }, 90 * DEG)?.id).toBe('09');
    expect(chooseApproach(ends, { x: -1500 - (HITS_OFF_ALONG_M - 50), y: 0 }, 90 * DEG)).toBeNull();
  });

  it('takes the runway width from the game data', () => {
    const rws = runwayApproaches({ id: '10/28', widthM: 45, ends: [{ id: '10', xM: -1500, yM: 0, elevationM: 50 }, { id: '28', xM: 1500, yM: 0, elevationM: 50 }] }, 'BIKF');
    expect(rws.map((r) => r.widthM)).toEqual([45, 45]);
    expect(rws[0]!.airfield).toBe('BIKF');
  });
});

describe('where the boxes stand', () => {
  it('starts at the threshold, close together near the runway, and spreads out with distance, up to the 20 km range', () => {
    const st = hitsStations();
    expect(st[0]).toBe(0);
    expect(st[1]).toBe(HITS_STEP_MIN_M);
    for (let i = 1; i < st.length; i++) {
      const gap = st[i]! - st[i - 1]!;
      expect(gap).toBeGreaterThanOrEqual(HITS_STEP_MIN_M - 1e-9);
      expect(gap).toBeCloseTo(Math.max(HITS_STEP_MIN_M, st[i - 1]! * HITS_STEP_GROWTH), 9);
    }
    expect(st[st.length - 1]!).toBeLessThanOrEqual(HITS_RANGE_M);
    expect(st[st.length - 1]!).toBeGreaterThan(HITS_RANGE_M * 0.9);
    expect(st.length).toBeGreaterThan(30);
    expect(st.length).toBeLessThan(80);
    expect(hitsStations(6000)[hitsStations(6000).length - 1]!).toBeLessThanOrEqual(6000);
  });

  it('puts the first box on the runway at the threshold, on the centre line, 16 m up, with its foot on the ground and its width that of the runway', () => {
    const rw = { ...east, widthM: 45 };
    const b = hitsBoxAt(rw, 0);
    expect(b.x).toBeCloseTo(-1500, 9);
    expect(b.y).toBeCloseTo(0, 9);
    expect(b.z).toBeCloseTo(GROUND + HITS_AIM_BEYOND_M * tan(HITS_GLIDE_DEG), 9);
    expect(b.heading).toBeCloseTo(east.course, 9);
    const [tl, tr, br, bl] = hitsCorners(b);
    expect(br.z).toBeGreaterThanOrEqual(GROUND - 1e-9); // never below the runway
    expect(bl.z).toBeCloseTo(GROUND, 6); // standing on it
    expect(tl.z).toBeGreaterThan(b.z);
    expect(Math.hypot(tr.x - tl.x, tr.y - tl.y)).toBeCloseTo(45, 6);
  });

  it('climbs the 3 degree slope along the extended centre line, straight out from the runway', () => {
    for (const along of [0, 400, 1000, 5000, 12000, 19000]) {
      const b = hitsBoxAt(east, along);
      expect(b.x).toBeCloseTo(-1500 - along, 6);
      expect(b.y).toBeCloseTo(0, 9);
      expect(b.z).toBeCloseTo(glideHeight(east, along), 9);
    }
    // And for a runway pointing another way.
    const b = hitsBoxAt(west, 7000);
    expect(b.x).toBeCloseTo(1500 + 7000, 6);
    expect(b.y).toBeCloseTo(0, 6);
    const rise = hitsBoxAt(east, 7000).z - hitsBoxAt(east, 2000).z;
    expect(rise / 5000).toBeCloseTo(tan(HITS_GLIDE_DEG), 9);
  });

  it('narrows from the full box to the runway width at the threshold, and never goes below the ground', () => {
    const rw = { ...east, widthM: 45 };
    let last = 0;
    for (const along of hitsStations()) {
      const b = hitsBoxAt(rw, along);
      expect(b.widthM!).toBeGreaterThanOrEqual(last - 1e-9); // only widens going out
      expect(b.widthM!).toBeLessThanOrEqual(HITS_BOX_W_M);
      expect(b.heightM!).toBeLessThanOrEqual(HITS_BOX_H_M);
      expect(b.z - b.heightM! / 2).toBeGreaterThanOrEqual(GROUND - 1e-9);
      last = b.widthM!;
    }
    expect(hitsBoxAt(rw, 0).widthM).toBe(45);
    expect(hitsBoxAt(rw, 15000).widthM).toBe(HITS_BOX_W_M);
    // A narrow gravel strip: the tunnel is no narrower than the minimum.
    expect(hitsBoxAt({ ...east, widthM: 12 }, 0).widthM).toBe(HITS_BOX_W_MIN_M);
    expect(hitsBoxAt(east, 0).widthM).toBe(HITS_BOX_W_MIN_M); // unknown width
  });

  it('outlines the runway on the ground from its threshold to its far end', () => {
    const [nl, nr, fr, fl] = hitsRunwayOutline({ ...east, widthM: 45 });
    expect(nl.x).toBeCloseTo(-1500, 6);
    expect(fr.x).toBeCloseTo(1500, 6);
    expect(Math.hypot(nr.x - nl.x, nr.y - nl.y)).toBeCloseTo(45, 6);
    expect(nr.y).toBeLessThan(nl.y); // heading east: right is south
    for (const c of [nl, nr, fr, fl]) expect(c.z).toBe(GROUND);
  });
});

describe('the boxes ahead of an aircraft', () => {
  const onSlope = { x: -1500 - 6000, y: 0, z: glideHeight(east, 6000) };

  it('are every box between the aircraft and the runway, nearest the aircraft first, down to the one at the threshold', () => {
    const boxes = hitsBoxes(east, onSlope);
    expect(boxes.length).toBeGreaterThan(15);
    expect(boxes[0]!.along).toBeLessThanOrEqual(6000 - HITS_PASSED_M);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.along).toBeLessThan(boxes[i - 1]!.along);
    expect(boxes[boxes.length - 1]!.along).toBe(0);
  });

  it('are the same boxes in the same places wherever the aircraft is: the path belongs to the runway, not to the aircraft', () => {
    const a = hitsBoxes(east, onSlope);
    const high = hitsBoxes(east, { x: onSlope.x - 40, y: 800, z: glideHeight(east, 6040) + 900 }); // off to one side and high
    const low = hitsBoxes(east, { x: onSlope.x - 40, y: -1200, z: GROUND + 150 });
    const byAlong = new Map(a.map((q) => [q.along, q]));
    for (const other of [high, low]) {
      let shared = 0;
      for (const q of other) {
        const p = byAlong.get(q.along);
        if (!p) continue;
        shared++;
        expect(q.x).toBeCloseTo(p.x, 9);
        expect(q.y).toBeCloseTo(p.y, 9);
        expect(q.z).toBeCloseTo(p.z, 9);
        expect(q.heading).toBeCloseTo(p.heading, 9);
      }
      expect(shared).toBeGreaterThan(10);
    }
  });

  it('every one lies on the centre line, at the glide slope height, pointing down the course', () => {
    for (const pos of [onSlope, { x: -9000, y: 1500, z: 900 }]) {
      for (const q of hitsBoxes(east, pos)) {
        expect(q.y).toBeCloseTo(0, 6);
        expect(q.z).toBeCloseTo(glideHeight(east, q.along), 6);
        expect(q.heading).toBeCloseTo(east.course, 6);
      }
    }
  });

  it('drops the boxes the aircraft has passed, and none are left at the threshold', () => {
    const near = hitsBoxes(east, { x: -1500 - 700, y: 0, z: glideHeight(east, 700) });
    expect(near.map((b) => b.along)).toEqual([600, 400, 200, 0].filter((a) => a <= 700 - HITS_PASSED_M));
    expect(hitsBoxes(east, { x: -1500 + 100, y: 0, z: 60 })).toHaveLength(0); // past the threshold
  });

  it('never goes beyond the runway\'s own range, so a short strip has a short tunnel', () => {
    const strip = { ...east, lengthM: 500 };
    const boxes = hitsBoxes(strip, { x: -1500 - 7000, y: 0, z: glideHeight(strip, 7000) });
    expect(boxes[0]!.along).toBeLessThanOrEqual(hitsReachM(500));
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

describe('the label', () => {
  it('names the airfield and runway, and calls an airstrip with no code of its own a strip', () => {
    expect(hitsLabel({ ...east, airfield: 'BIKF', id: '28' })).toBe('BIKF 28');
    expect(hitsLabel({ ...east, airfield: 'IS-0005', id: '08R' })).toBe('IS-0005 08R');
    expect(hitsLabel({ ...east, airfield: 'is-airstrip-near-baeir-6645', id: '09' })).toBe('STRIP 09');
    expect(hitsLabel({ ...east, id: '09' })).toBe('09');
  });
});

describe('which box the way-in arrow points at', () => {
  const at = (along: number, lateral: number, dz: number) => ({ x: -1500 - along, y: -lateral, z: glideHeight(east, along) + dz });

  it('is the nearest box for an aircraft on the path', () => {
    const pos = at(6000, 0, 0);
    expect(hitsLeadIndex(east, pos, hitsBoxes(east, pos))).toBe(0);
  });

  it('is further along the path the further the aircraft is off it, to the side or above', () => {
    const lined = at(9000, 0, 0);
    const side = at(9000, 1500, 0);
    const high = at(9000, 0, 400);
    const lead = (p: typeof lined) => hitsBoxes(east, p)[hitsLeadIndex(east, p, hitsBoxes(east, p))]!.along;
    expect(lead(side)).toBeLessThan(lead(lined));
    expect(lead(high)).toBeLessThan(lead(lined));
    // Closing 1500 m at 28 degrees takes about 2.8 km.
    expect(lead(side)).toBeLessThanOrEqual(9000 - 1500 / tan(28));
    expect(lead(side)).toBeGreaterThan(9000 - 1500 / tan(28) - 600);
  });

  it('is the last box (the threshold) when there is no room left to close on it', () => {
    const pos = at(1500, 3000, 0);
    const boxes = hitsBoxes(east, pos);
    expect(boxes[hitsLeadIndex(east, pos, boxes)]!.along).toBe(0);
    expect(hitsLeadIndex(east, pos, [])).toBe(0);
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
    const box = hitsBoxes(east, s.pos)[0]!;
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
    const box = hitsBoxes(east, s.pos)[0]!;
    const t = pointOnHud(s, { x: box.x, y: box.y, z: box.z })!;
    expect(t.x).toBeLessThan(fpm.x); // fly left to meet it
    expect(t.y).toBeLessThan(fpm.y); // and down
  });

  it('puts the four corners of a box in order around its middle', () => {
    const p = { x: -1500 - 3000, y: 0, z: glideHeight(east, 3000) };
    const s = flying(p, east.course, 3 * DEG, -HITS_GLIDE_DEG);
    const box = hitsBoxes(east, s.pos)[0]!;
    const [tl, tr, br, bl] = hitsCorners(box).map((c) => pointOnHud(s, c)!);
    expect(tl!.x).toBeLessThan(tr!.x);
    expect(bl!.x).toBeLessThan(br!.x);
    expect(tl!.y).toBeGreaterThan(bl!.y);
    expect(tr!.y).toBeGreaterThan(br!.y);
  });
});
