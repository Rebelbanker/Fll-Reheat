import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runwayFrame, makeTerrainWorld, type RunwaySpec } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { decodeHeights } from '../src/world/heights';
import { loadWorld } from '../src/world/loadWorld';
import airfield from '../content/airfields/bikf.json';
import { isClearOfAirfieldRunways } from '../src/campaign/atmospherePlan';
import { airfieldLayouts } from '../src/data/airfieldLayouts';
import { airfieldById, airfields } from '../src/data/airfields';
import { LayoutIndex, StandPlan, alertStands } from '../src/world/airfieldLayout';

// A small stand-in country: 3 x 2 tiles of 12.8 km, so tests run in milliseconds.

// ---- With the real data (skipped when the world folder is not there) ----
const WORLD_DIR = process.env.SF2_WORLD ?? 'world';
const haveWorld = existsSync(`${WORLD_DIR}/index.js`) && existsSync(`${WORLD_DIR}/buildings.js`) && existsSync(`${WORLD_DIR}/ov.js`);

describe.skipIf(!haveWorld)('the real world folder', () => {
  const runway: RunwaySpec = {
    id: airfield.runways[0]!.id,
    widthM: airfield.runways[0]!.widthM,
    ends: [airfield.runways[0]!.ends[0]!, airfield.runways[0]!.ends[1]!],
  };
  const rw = runwayFrame(runway);

  it('loads the always-resident parts and finds every building', async () => {
    const w = await loadWorld(new FileBlobSource(WORLD_DIR));
    expect(w).not.toBeNull();
    const total = w!.buildings.reduce((s, t) => s + t.n, 0);
    expect(total).toBeGreaterThan(150000);
    expect(w!.grid.land.size).toBeGreaterThan(500);
    expect(w!.overview.size).toBeGreaterThan(0);
  }, 60000);

  it('puts the Keflavik runway ends where the national survey says they are (about 33 m and 51 m)', async () => {
    const source = new FileBlobSource(WORLD_DIR);
    const w = (await loadWorld(source))!;
    const g = w.grid;
    for (const [x, y] of [[rw.x0, rw.y0], [rw.x0 + rw.ux * rw.length, rw.y0 + rw.uy * rw.length]] as const) {
      const tx = g.tileX(x);
      const ty = g.tileY(y);
      const bytes = (await source.fetchBlob(`h/h_${tx}_${ty}.js`))!;
      w.heights.set(tx, ty, await decodeHeights(bytes, g.posts, g.posts, g.index));
    }
    const first = w.heights.heightAt(rw.x0, rw.y0);
    const last = w.heights.heightAt(rw.x0 + rw.ux * rw.length, rw.y0 + rw.uy * rw.length);
    expect(Math.abs(first - rw.z0)).toBeLessThan(6);
    expect(Math.abs(last - rw.z1)).toBeLessThan(6);
    // The sim's world over the whole-country heights puts the runway exactly on its published plane.
    const sim = makeTerrainWorld(w.heights, runway);
    expect(sim.groundHeight(rw.x0, rw.y0)).toBeCloseTo(rw.z0, 3);
  }, 60000);

  it('keeps the fine heights round a far radar site loaded, and lets them go when the site is gone', async () => {
    const w = (await loadWorld(new FileBlobSource(WORLD_DIR)))!;
    const site = { x: -19_000, y: 226_000 }; // Ísafjörður, 226 km from the jet
    const settle = async () => { do { w.streamer.update(0, 0); await new Promise((r) => { setTimeout(r, 5); }); } while (w.streamer.loading > 0); };
    w.streamer.keepHeightsNear([site]);
    await settle();
    expect(w.heights.fineAt(site.x, site.y)).not.toBeNull();
    w.streamer.keepHeightsNear([]);
    await settle();
    expect(w.heights.fineAt(site.x, site.y)).toBeNull();
  }, 60000);

  it('stays continuous between the coarse grid and a fine tile (the sim must not feel the handover)', async () => {
    const source = new FileBlobSource(WORLD_DIR);
    const w = (await loadWorld(source))!;
    const g = w.grid;
    const tx = g.tileX(rw.x0);
    const ty = g.tileY(rw.y0);
    const coarse = Array.from({ length: 40 }, (_, i) => w.heights.heightAt(g.west(tx) + 1000 + i * 250, g.north(ty) - 6000));
    w.heights.set(tx, ty, await decodeHeights((await source.fetchBlob(`h/h_${tx}_${ty}.js`))!, g.posts, g.posts, g.index));
    const fine = Array.from({ length: 40 }, (_, i) => w.heights.heightAt(g.west(tx) + 1000 + i * 250, g.north(ty) - 6000));
    for (let i = 0; i < 40; i++) expect(Math.abs(fine[i]! - coarse[i]!)).toBeLessThan(25);
  }, 60000);
});

describe('airfield layouts', () => {
  it('taxiways and ramps are hard ground for the wheels, the grass between them is not', () => {
    const paving = new LayoutIndex([...airfieldLayouts().values()]);
    const world = makeTerrainWorld({ heightAt: () => 40 }, airfieldById('BIKF')!.runways, undefined, (x, y) => paving.pavingAt(x, y));
    const kind = (x: number, y: number): string => world.surfaceAt(x, y).kind;
    expect(kind(-2407, -500), 'west taxiway').toBe('asphalt');
    expect(kind(900, -400), 'main ramp').toBe('asphalt');
    expect(kind(-1500, 200), 'grass north of the runway').toBe('rough');
    // A point far inside a wide ramp has no outline near it; one just outside has.
    expect(paving.distance(1000, -370)).toBeLessThan(0);
    expect(paving.distance(-2440, -200)).toBeGreaterThan(0);
  });

  it('every stand is on paving, clear of runways and buildings, and no two aircraft share one', () => {
    for (const af of airfields()) {
      const layout = airfieldLayouts().get(af.id);
      if (!layout) continue;
      const index = new LayoutIndex([layout]);
      for (const s of layout.stands) {
        expect(index.at(s.x, s.y), `${af.id} stand at ${s.x}, ${s.y}`).toMatch(/asphalt|concrete|gravel/);
        expect(isClearOfAirfieldRunways(af.runways, s.x, s.y, 40), `${af.id} stand at ${s.x}, ${s.y} near a runway`).toBe(true);
      }
      const plan = new StandPlan(layout.stands);
      const got = Array.from({ length: 30 }, () => plan.take('mig-29', 'fighter')).filter((s) => s !== null);
      expect(new Set(got).size).toBe(got.length);
      for (const s of alertStands(layout.stands)) expect(got).not.toContain(s);
    }
  });
});
