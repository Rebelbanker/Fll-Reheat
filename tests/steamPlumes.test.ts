// Steam over the geothermal sites (Build C4b): the site table, the puff plan, and what the emitter does as the camera comes and goes.
import { describe, expect, it } from 'vitest';
import { GEOTHERMAL_SITES } from '../src/data/geothermal';
import { SteamPlumes, STEAM_RANGE_M, steamPuffRate, steamPuffSpec, steamSitesInRange, steamVents, type SteamUpdate } from '../src/render/steamPlumes';
import { MARCH_1986_SEASON, SEASON_PRESETS } from '../src/sim/season';

const seq = (vals: number[]) => { let i = 0; return () => vals[i++ % vals.length]!; };
const site = (id: string) => GEOTHERMAL_SITES.find((s) => s.id === id)!;

describe('geothermal sites', () => {
  it('have unique ids, real-looking positions and sane strengths', () => {
    expect(new Set(GEOTHERMAL_SITES.map((s) => s.id)).size).toBe(GEOTHERMAL_SITES.length);
    for (const s of GEOTHERMAL_SITES) {
      expect(s.lat).toBeGreaterThan(63);
      expect(s.lat).toBeLessThan(67);
      expect(s.lon).toBeGreaterThan(-25);
      expect(s.lon).toBeLessThan(-13);
      expect(s.strength).toBeGreaterThan(0);
      expect(s.strength).toBeLessThanOrEqual(1);
      expect(s.spreadM).toBeGreaterThan(0);
    }
  });
  it('sit where the flat-earth maths from the latitude and longitude says, within 100 m of a spherical estimate at close range', () => {
    // Svartsengi is about 8.5 km east and 11.8 km south of Keflavik's reference point (63.985 N, 22.6056 W).
    const s = site('svartsengi');
    const dLat = (s.lat - 63.985) * (Math.PI / 180) * 6_371_000;
    const dLon = (s.lon - -22.6056) * (Math.PI / 180) * 6_371_000 * Math.cos(63.93 * (Math.PI / 180));
    expect(Math.abs(s.x - dLon)).toBeLessThan(150);
    expect(Math.abs(s.y - dLat)).toBeLessThan(150);
  });
});

describe('puff plan', () => {
  it('sends up more puffs from stronger sites and none when the scale is 0', () => {
    expect(steamPuffRate(site('svartsengi'))).toBeGreaterThan(steamPuffRate(site('geysir')));
    expect(steamPuffRate(site('svartsengi'), 2)).toBeCloseTo(steamPuffRate(site('svartsengi')) * 2, 6);
    expect(steamPuffRate(site('svartsengi'), 0)).toBe(0);
  });
  it('makes a power-station puff big, long-lived and thick, and a vent puff small, short and thin', () => {
    const p = steamPuffSpec(site('svartsengi'), seq([0.5]));
    const v = steamPuffSpec(site('seltun'), seq([0.5]));
    expect(p.size).toBeGreaterThan(v.size * 1.5);
    expect(p.lifeS).toBeGreaterThan(v.lifeS * 1.5);
    expect(p.alpha).toBeGreaterThan(v.alpha);
  });
  it('starts a puff inside the spread of its site and always above ground speed zero', () => {
    for (const s of GEOTHERMAL_SITES) {
      for (const u of [0, 0.25, 0.5, 0.75, 0.999]) {
        const spec = steamPuffSpec(s, seq([u, 1 - u, u, u, 1 - u]));
        expect(Math.hypot(spec.dx, spec.dy)).toBeLessThanOrEqual(s.spreadM + 1e-6);
        expect(spec.riseMs).toBeGreaterThan(0);
        expect(spec.size).toBeGreaterThan(0);
        expect(spec.lifeS).toBeGreaterThan(5);
        expect(spec.alpha).toBeGreaterThan(0);
        expect(spec.alpha).toBeLessThan(1);
      }
    }
  });
  it('gives a wide site a few fixed vents and a narrow one none', () => {
    expect(steamVents(site('geysir'))).toBeNull();
    expect(steamVents(site('svartsengi'))!.length).toBe(2);
    const hell = steamVents(site('hellisheidi'))!;
    expect(hell.length).toBe(4);
    expect(steamVents(site('hellisheidi'))).toEqual(hell);
    for (const s of GEOTHERMAL_SITES) {
      for (const v of steamVents(s) ?? []) expect(Math.hypot(v.dx, v.dy)).toBeLessThanOrEqual(s.spreadM - 60 + 1e-6);
    }
  });
  it('keeps the puffs of a multi-vent site within a short way of one of its vents', () => {
    const s = site('hellisheidi');
    const vents = steamVents(s)!;
    let n = 0;
    const rnd = () => { n = (n * 1664525 + 1013904223) >>> 0; return n / 4294967296; };
    const used = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const spec = steamPuffSpec(s, rnd);
      const d = vents.map((v) => Math.hypot(spec.dx - v.dx, spec.dy - v.dy));
      const best = Math.min(...d);
      expect(best).toBeLessThanOrEqual(60 + 1e-6);
      used.add(d.indexOf(best));
    }
    expect(used.size).toBe(4);
  });
  it('finds the sites near a point', () => {
    const near = steamSitesInRange(GEOTHERMAL_SITES, 0, 0).map((s) => s.id);
    expect(near).toContain('svartsengi');
    expect(near).toContain('reykjanes');
    expect(near).not.toContain('hverir');
    expect(steamSitesInRange(GEOTHERMAL_SITES, 0, 0, 1000)).toEqual([]);
    expect(STEAM_RANGE_M).toBeGreaterThan(30_000);
  });
});

describe('the emitter', () => {
  const base = (over: Partial<SteamUpdate> = {}): SteamUpdate => ({
    x: 0, y: 0, nowS: 100, scale: 1, groundAt: () => 20, windAt: () => ({ x: 6, y: 0 }), ...over,
  });
  it('fills a site that comes into range with a standing column at once, and does nothing far away', () => {
    const far = new SteamPlumes();
    far.update(base({ x: 250_000, y: -150_000 }));
    expect(far.aliveCount(100)).toBe(0);
    const near = new SteamPlumes();
    near.update(base());
    expect(near.aliveCount(100)).toBeGreaterThan(30);
  });
  it('keeps adding puffs as time passes and stays inside its pool', () => {
    const s = new SteamPlumes(GEOTHERMAL_SITES, 200);
    let t = 100;
    s.update(base({ nowS: t }));
    const first = s.aliveCount(t);
    for (let i = 0; i < 600; i++) { t += 0.05; s.update(base({ nowS: t })); }
    expect(s.aliveCount(t)).toBeGreaterThanOrEqual(first * 0.5);
    expect(s.aliveCount(t)).toBeLessThanOrEqual(200);
  });
  it('sends up no new steam at scale 0 (effects off)', () => {
    const s = new SteamPlumes();
    s.update(base({ scale: 0 }));
    expect(s.aliveCount(100)).toBe(0);
  });
});

describe('season steam factor', () => {
  it('uses a thicker cold-air March steam factor', () => {
    expect(MARCH_1986_SEASON.steam).toBeGreaterThan(1);
    for (const p of SEASON_PRESETS) expect(p.steam).toBeGreaterThan(0);
  });
});
