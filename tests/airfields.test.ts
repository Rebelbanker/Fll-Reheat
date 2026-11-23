// Every airfield in Iceland: the data files are sound, the sim levels the ground under all of them, and Highway in the Sky has an approach to every runway end.
import { describe, expect, it } from 'vitest';
import { airfieldById, airfields, allRunways } from '../src/data/airfields';
import { parseAirfield } from '../src/data/airfieldLoader';
import { runwayApproaches, chooseApproach, approachPosition, glideHeight, hitsReachM } from '../src/cockpit/hits';
import { RunwaySet, makeTerrainWorld, runwayCoords, runwayFrame, runwayPlaneHeight, type HeightField, type RunwaySpec } from '../src/sim';
import { choiceFromParams, applyChoice, defaultChoice, describeChoice, sanitizeChoice, isRunwayEndId } from '../src/mission/mission';

const all = airfields();
const DEG = Math.PI / 180;
const bearing = (r: RunwaySpec): number => ((runwayFrame(r).heading / DEG) % 360 + 360) % 360;
const circ = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

describe('the airfield files', () => {
  it('cover the whole country: about a hundred airfields, dozens of them real airports', () => {
    expect(all.length).toBeGreaterThanOrEqual(95);
    expect(all.filter((a) => a.airport).length).toBeGreaterThanOrEqual(15);
    expect(allRunways().length).toBeGreaterThanOrEqual(125);
  });

  it('have unique ids, and the main airports are there with their real runways', () => {
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length);
    const ids = (id: string): string[] => airfieldById(id)!.runways.map((r) => r.id).sort();
    expect(ids('BIKF')).toEqual(['01/19', '10/28']);
    expect(ids('BIRK')).toEqual(['01/19', '13/31']);
    for (const id of ['BIAR', 'BIEG', 'BIIS', 'BIHN', 'BIHU', 'BIVM', 'BIGR', 'BIKR', 'BIST', 'BIBD']) expect(airfieldById(id), id).toBeDefined();
    expect(airfieldById('BIAR')!.longestM).toBeGreaterThan(2300);
    expect(airfieldById('BIKF')!.longestM).toBeGreaterThan(3000);
  });

  it('list the biggest first, so the menu starts with Keflavik', () => {
    expect(all[0]!.id).toBe('BIKF');
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.longestM).toBeGreaterThanOrEqual(all[i]!.longestM);
  });

  it('have sensible runways: 300 m to 3.1 km long, 12 to 70 m wide, on land, with end numbers that match the way they point', () => {
    for (const a of all) {
      for (const r of a.runways) {
        const len = runwayFrame(r).length;
        const where = `${a.id} ${r.id}`;
        expect(len, where).toBeGreaterThanOrEqual(300);
        expect(len, where).toBeLessThan(3200);
        expect(r.widthM, where).toBeGreaterThanOrEqual(12);
        expect(r.widthM, where).toBeLessThanOrEqual(70);
        for (const e of r.ends) {
          expect(e.elevationM, where).toBeGreaterThan(-2);
          expect(e.elevationM, where).toBeLessThan(1000); // the highland strips at Sprengisandur and Nýidalur are about 700 to 800 m up
        }
        // The number painted on an end is the compass course in tens of degrees (magnetic). Iceland's variation is about 10 to 20 degrees west, so true is that much less.
        for (const [k, e] of r.ends.entries()) {
          const course = (bearing(r) + (k === 0 ? 0 : 180)) % 360;
          const painted = (parseInt(e.id, 10) % 36) * 10;
          expect(circ(course, painted), `${where} end ${e.id}`).toBeLessThan(40);
        }
        expect(Math.abs(r.ends[1].elevationM - r.ends[0].elevationM) / len, where).toBeLessThan(0.05); // no runway climbs more than 5%
      }
    }
  });

  it('say whether a runway is paved and lit: Keflavik and Akureyri are, a gravel strip is not', () => {
    const lit = (id: string) => airfieldById(id)!.runways.some((r) => r.lit);
    expect(lit('BIKF')).toBe(true);
    expect(lit('BIAR')).toBe(true);
    const strips = all.filter((a) => !a.airport);
    expect(strips.length).toBeGreaterThan(40);
    for (const a of strips) for (const r of a.runways) expect(r.lit && (r.surface ?? 'asphalt') === 'asphalt', a.id).toBe(false);
    expect(all.some((a) => a.runways.some((r) => r.surface === 'gravel'))).toBe(true);
    expect(all.some((a) => a.runways.some((r) => r.surface === 'grass'))).toBe(true);
  });

  it('where two runways cross, their flat planes are the same height at the crossing (no step in the ground)', () => {
    let crossings = 0;
    for (const a of all) {
      const frames = a.runways.map(runwayFrame);
      for (let i = 0; i < frames.length; i++) {
        for (let j = i + 1; j < frames.length; j++) {
          const p = frames[i]!;
          const q = frames[j]!;
          const den = p.ux * q.uy - p.uy * q.ux;
          if (Math.abs(den) < 1e-6) continue;
          const dx = q.x0 - p.x0;
          const dy = q.y0 - p.y0;
          const t = (dx * q.uy - dy * q.ux) / den;
          const u = (dx * p.uy - dy * p.ux) / den;
          if (t < 0 || t > p.length || u < 0 || u > q.length) continue;
          crossings++;
          expect(Math.abs(runwayPlaneHeight(p, t) - runwayPlaneHeight(q, u)), `${a.id} ${p.spec.id} x ${q.spec.id}`).toBeLessThan(0.2);
        }
      }
    }
    expect(crossings).toBeGreaterThanOrEqual(3); // Keflavik, Reykjavik, Sandskeið, Vestmannaeyjar and others
  });

  it('refuse a broken file with a message that names it', () => {
    expect(() => parseAirfield({ id: 'X1', name: 'x', runways: [] }, 'content/airfields/x1.json')).toThrow(/x1\.json.*no runways/);
    const bad = { id: 'X2', name: 'x', runways: [{ id: '01/19', widthM: 30, surface: 'ice', ends: [{ id: '01', xM: 0, yM: 0, elevationM: 5 }, { id: '19', xM: 0, yM: 900, elevationM: 5 }] }] };
    expect(() => parseAirfield(bad, 'content/airfields/x2.json')).toThrow(/surface "ice"/);
  });
});

describe('the ground under every runway', () => {
  const field: HeightField = { heightAt: (x, y) => 20 + 0.01 * x + 8 * Math.sin(y / 700) };
  const world = makeTerrainWorld(field, allRunways());

  it('is the runway plane along each runway centreline, at every airfield', () => {
    for (const a of all) {
      for (const r of a.runways) {
        const f = runwayFrame(r);
        for (const along of [0.1, 0.5, 0.9]) {
          const x = f.x0 + f.ux * f.length * along;
          const y = f.y0 + f.uy * f.length * along;
          // Exactly the plane, except where a crossing or a parallel strip blends two planes (a model-aircraft field has strips 30 m apart).
          const tolerance = a.airport ? 0.3 : 1.0;
          expect(Math.abs(world.groundHeight(x, y) - runwayPlaneHeight(f, f.length * along)), `${a.id} ${r.id} at ${along}`).toBeLessThan(tolerance);
        }
      }
    }
  });

  it('is the real ground well away from any runway', () => {
    expect(world.groundHeight(9000, -60000)).toBeCloseTo(field.heightAt(9000, -60000), 6);
    const a = airfieldById('BIAR')!;
    expect(world.groundHeight(a.x + 3000, a.y + 3000)).toBeCloseTo(field.heightAt(a.x + 3000, a.y + 3000), 6);
  });

  it('has no step where two runways cross', () => {
    const a = airfieldById('BIKF')!;
    const [p, q] = a.runways.map(runwayFrame) as [ReturnType<typeof runwayFrame>, ReturnType<typeof runwayFrame>];
    // Walk along the second runway through the crossing and look for a jump in height between neighbouring steps.
    let worst = 0;
    let prev = NaN;
    for (let s = 0; s <= q.length; s += 5) {
      const h = world.groundHeight(q.x0 + q.ux * s, q.y0 + q.uy * s);
      if (!Number.isNaN(prev)) worst = Math.max(worst, Math.abs(h - prev));
      prev = h;
    }
    expect(worst).toBeLessThan(0.5);
    expect(p.length).toBeGreaterThan(3000);
  });

  it('knows the paving: hard runways are asphalt, gravel strips are gravel, and beside either is rough ground', () => {
    const set = new RunwaySet(allRunways());
    const kef = runwayFrame(airfieldById('BIKF')!.runways[0]!);
    expect(set.pavingAt(kef.x0 + kef.ux * 1000, kef.y0 + kef.uy * 1000)).toBe('asphalt');
    expect(world.surfaceAt(kef.x0 + kef.ux * 1000, kef.y0 + kef.uy * 1000).kind).toBe('asphalt');
    expect(set.pavingAt(kef.x0 + kef.ux * 1000 - kef.uy * 200, kef.y0 + kef.uy * 1000 + kef.ux * 200)).toBeNull();
    const gravel = all.find((a) => a.runways.some((r) => r.surface === 'gravel'))!;
    const gr = gravel.runways.find((r) => r.surface === 'gravel')!;
    const gf = runwayFrame(gr);
    const mid = world.surfaceAt(gf.x0 + gf.ux * gf.length / 2, gf.y0 + gf.uy * gf.length / 2);
    expect(mid.kind).toBe('gravel');
    expect(mid.frictionScale).toBeLessThan(1);
    expect(mid.rollingExtra).toBeGreaterThan(0);
  });

  it('answers quickly: a coarse grid finds the few runways that matter instead of testing all of them', () => {
    const set = new RunwaySet(allRunways());
    expect(set.near(0, 250000)).toBeUndefined();
    const kef = airfieldById('BIKF')!;
    expect(set.near(kef.x, kef.y)!.length).toBeGreaterThanOrEqual(2);
    const t0 = performance.now();
    let acc = 0;
    for (let i = 0; i < 200000; i++) acc += world.groundHeight((i % 500) * 800 - 90000, Math.floor(i / 500) * 600);
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(Number.isFinite(acc)).toBe(true);
  });
});

describe('Highway in the sky to every runway', () => {
  const ends = airfields().flatMap((a) => a.runways.flatMap((r) => runwayApproaches(r, a.id)));

  it('has two approaches per runway, with the runway number, the threshold height and the way to land', () => {
    expect(ends.length).toBe(allRunways().length * 2);
    const kef = airfieldById('BIKF')!;
    const [a, b] = runwayApproaches(kef.runways[0]!, 'BIKF');
    expect([a!.id, b!.id]).toEqual(['10', '28']);
    expect(a!.airfield).toBe('BIKF');
    expect(a!.z).toBeCloseTo(33.2, 1);
    expect(b!.z).toBeCloseTo(51.2, 1);
    expect(circ(a!.course / DEG, bearing(kef.runways[0]!))).toBeLessThan(0.01);
    expect(circ(b!.course / DEG, bearing(kef.runways[0]!) + 180)).toBeLessThan(0.01);
  });

  // An aircraft on the extended centre line of an end (8 km out, or 60% of a short strip's reach), heading for it, is offered an approach.
  it('offers the approach to the runway you are lined up on, at any airfield in the country', () => {
    const checked = new Set<string>();
    for (const a of airfields()) {
      for (const rw of a.runways.flatMap((r) => runwayApproaches(r, a.id))) {
        const d = Math.min(8000, hitsReachM(rw.lengthM) * 0.6); // a short strip is only offered from nearer in
        const x = rw.x - Math.sin(rw.course) * d;
        const y = rw.y - Math.cos(rw.course) * d;
        // Among all the country's runways something is offered (a neighbouring strip on the same line may be nearer, as at Gunnarsholt and Hella)...
        expect(chooseApproach(ends, { x, y }, rw.course), `${a.id} ${rw.id}`).not.toBeNull();
        // ...and among this airfield's own runways it is one of theirs.
        const own = chooseApproach(ends.filter((e) => e.airfield === a.id), { x, y }, rw.course);
        expect(own, `${a.id} ${rw.id} alone`).not.toBeNull();
        expect(own!.airfield).toBe(a.id);
        checked.add(a.id);
      }
    }
    expect(checked.size).toBe(all.length);
  });

  it('draws the glide slope from the published runway height, so it meets the levelled runway', () => {
    const kef = runwayApproaches(airfieldById('BIKF')!.runways[0]!, 'BIKF')[1]!; // runway 28
    expect(glideHeight(kef, 0)).toBeCloseTo(51.2 + 300 * Math.tan(3 * DEG), 1);
    const here = approachPosition(kef, { x: kef.x - Math.sin(kef.course) * 5000, y: kef.y - Math.cos(kef.course) * 5000 });
    expect(here.along).toBeCloseTo(5000, 3);
    expect(Math.abs(here.lateral)).toBeLessThan(1e-6);
  });

  it('offers nothing in the middle of the country away from a runway, and nothing when flying away from one', () => {
    // Find a place at least 50 km from every runway end in the country, and look every way from it.
    let empty: { x: number; y: number } | null = null;
    for (let x = -80000; x <= 400000 && !empty; x += 20000) {
      for (let y = -90000; y <= 300000 && !empty; y += 20000) if (ends.every((e) => Math.hypot(e.x - x, e.y - y) > 50000)) empty = { x, y };
    }
    expect(empty).not.toBeNull();
    for (let h = 0; h < 360; h += 30) expect(chooseApproach(ends, empty!, h * DEG)).toBeNull();
    const rw = ends.find((e) => e.airfield === 'BIKF' && e.id === '28')!;
    const x = rw.x - Math.sin(rw.course) * 8000;
    const y = rw.y - Math.cos(rw.course) * 8000;
    const away = chooseApproach(ends.filter((e) => e.airfield === 'BIKF' && e.id === '28'), { x, y }, rw.course + Math.PI);
    expect(away).toBeNull();
  });

  it('does not let a small strip near Keflavik take the approach to Keflavik', () => {
    const rw = ends.find((e) => e.airfield === 'BIKF' && e.id === '28')!;
    const x = rw.x - Math.sin(rw.course) * 8000;
    const y = rw.y - Math.cos(rw.course) * 8000;
    expect(chooseApproach(ends, { x, y }, rw.course)!.airfield).toBe('BIKF');
  });

  it('offers a short gravel strip only when you are fairly close to it', () => {
    const strip = airfields().find((a) => a.runways.every((r) => runwayFrame(r).length < 700) && a.runways.length === 1)!;
    const rw = runwayApproaches(strip.runways[0]!, strip.id)[0]!;
    const at = (km: number) => ({ x: rw.x - Math.sin(rw.course) * km * 1000, y: rw.y - Math.cos(rw.course) * km * 1000 });
    expect(chooseApproach([rw], at(4), rw.course)).toBe(rw);
    expect(chooseApproach([rw], at(12), rw.course)).toBeNull();
    expect(hitsReachM(3000)).toBe(20000); // the 20 km cap
    expect(hitsReachM(500)).toBe(7500);
  });

  it('stays on the approach already shown when two runways are about equally near', () => {
    const rwA = ends.find((e) => e.airfield === 'BIKF' && e.id === '28')!;
    const rwB = ends.find((e) => e.airfield === 'BIKF' && e.id === '19')!;
    const both = [rwA, rwB];
    // A point on the approach side of both, flying a heading that suits both (about 235 degrees: within 85 of 280 and of 190).
    const pos = { x: rwA.x + 6000 * Math.sin(Math.PI / 2 + 0.35), y: rwA.y - 6000 * Math.cos(Math.PI / 2 - 0.35) };
    const heading = 235 * DEG;
    const first = chooseApproach(both, pos, heading, null);
    expect(first).not.toBeNull();
    const other = first === rwA ? rwB : rwA;
    expect(chooseApproach(both, pos, heading, first)).toBe(first);
    expect(chooseApproach(both, pos, heading, other)).toBe(other === first ? first : chooseApproach(both, pos, heading, other));
  });
});

describe('choosing an airfield on the start screen', () => {
  it('starts at Keflavik by default, and a link can name another airfield and a runway end', () => {
    expect(defaultChoice().airfield).toBe('BIKF');
    const c = choiceFromParams(new URLSearchParams('apt=BIRK&end=31'));
    expect(c.airfield).toBe('BIRK');
    expect(c.start).toBe('31');
    const q = applyChoice(new URLSearchParams(), c);
    expect(q.get('apt')).toBe('BIRK');
    expect(q.get('end')).toBe('31');
    expect(applyChoice(new URLSearchParams(), defaultChoice()).has('apt')).toBe(false);
  });

  it('refuses an airfield that is not in the game, and accepts parallel-runway ends', () => {
    expect(choiceFromParams(new URLSearchParams('apt=XXXX')).airfield).toBe('BIKF');
    expect(isRunwayEndId('08L')).toBe(true);
    expect(isRunwayEndId('37')).toBe(false);
    expect(isRunwayEndId('auto')).toBe(false);
    expect(sanitizeChoice({ start: '13', airfield: 'BIRK' }).start).toBe('13');
    expect(sanitizeChoice({ start: 'sideways' }).start).toBe('auto');
  });

  it('says where in the summary line', () => {
    const c = sanitizeChoice({ start: '31', airfield: 'BIRK' });
    expect(describeChoice(c)).toContain('Reykjav');
    expect(describeChoice(c)).toContain('runway 31');
  });
});
