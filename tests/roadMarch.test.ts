import { describe, expect, it } from 'vitest';
import { newCampaign, resolveCampaignTurn } from '../src/campaign/engine';
import { frontPosition } from '../src/campaign/state';
import type { CampaignState, PersistentUnit, SortieReport } from '../src/campaign/types';
import { groundContent } from '../src/data/ground';
import { GroundWarSystem, type GroundTarget } from '../src/sim';
import { AirWatch } from '../src/sim/combat/takeCover';
import { Rng } from '../src/sim/battle/rng';

const idle: SortieReport = { missionId: 'test', kind: 'RECON', destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0 };
const southUnits = (c: CampaignState): PersistentUnit[] =>
  c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === 'south').flatMap((f) => f.units).filter((u) => !u.destroyed);

describe('Soviet columns on the 1986 ring road (ADR-064)', () => {
  it('leave broken-down vehicles where they stopped while the column goes on, never more than a third', () => {
    let c = newCampaign('normal', 1986);
    let seen = 0;
    for (let t = 0; t < 14; t++) {
      const before = new Map(southUnits(c).filter((u) => u.brokenDown).map((u) => [u.uid, u.brokenDown!.atPct]));
      c = resolveCampaignTurn(c, idle);
      const units = southUnits(c);
      const front = c.fronts.find((f) => f.id === 'south')!;
      const out = units.filter((u) => u.brokenDown);
      expect(out.length).toBeLessThanOrEqual(Math.floor(units.length / 3));
      for (const u of out) {
        seen++;
        const was = before.get(u.uid);
        if (was !== undefined) expect(u.brokenDown!.atPct).toBe(was);
        // Where it stands on the map, not only in the books.
        const at = frontPosition({ ...front, progressPct: u.brokenDown!.atPct });
        const fm = c.formations.find((f) => f.units.includes(u))!;
        expect(Math.hypot(fm.x + u.dx - at.x, fm.y + u.dy - at.y)).toBeLessThan(50);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('jam behind a wreck until it has been pushed off the road', () => {
    const type = groundContent().types.find((t) => t.id === 'kamaz-fuel')!;
    const column = [2_000, 1_900, 1_800].map((distM, i): GroundTarget => ({
      uid: `v${i}`, type, pos: { x: 100_000 - distM, y: 0, z: 10 }, headingRad: -Math.PI / 2, damage: 0, destroyed: false, mobile: true, frontId: 'south',
      roadTrack: { routeId: 'south', distM, laneOffsetM: 2.2, mode: 'road-march', direction: 1 },
    }) as GroundTarget);
    const war = new GroundWarSystem({ zones: [], routes: { north: [], south: [{ name: 'A', x: 100_000, y: 0 }, { name: 'B', x: 60_000, y: 0 }] }, hostilitiesOpen: false, seed: 5 });
    const run = (s: number): void => { for (let i = 0; i < s * 5; i++) war.step(0.2, column, column[0]!.pos, () => 10); };
    run(5);
    column[0]!.destroyed = true;
    const wreckM = column[0]!.roadTrack!.distM;
    run(60);
    expect(column[1]!.roadTrack!.distM).toBeLessThan(wreckM);
    expect(wreckM - column[2]!.roadTrack!.distM).toBeLessThan(60);
    run(180);
    expect(column[2]!.roadTrack!.distM).toBeGreaterThan(wreckM + 200);
  });

  it('leave the road for a jet they can see coming, but not for one behind a mountain, nor without fuel (ADR-103)', () => {
    const type = groundContent().types.find((t) => t.id === 'kamaz-fuel')!;
    const scattered = (heightAt: () => number, haltedRemainingS = 0): number => {
      const column = Array.from({ length: 10 }, (_, i): GroundTarget => ({
        uid: `v${i}`, type, pos: { x: i * 50, y: 0, z: 10 }, headingRad: 0, damage: 0, destroyed: false, mobile: true, frontId: 'south', haltedRemainingS,
        roadTrack: { routeId: 'south', distM: i * 50, laneOffsetM: 2.2, mode: 'road-march', direction: 1 },
      }) as GroundTarget);
      const watch = new AirWatch({ heightAt }, new Rng(7));
      const jet = { pos: { x: 200, y: -6_000, z: 160 }, vel: { x: 0, y: 250, z: 0 }, team: 'blue' as const };
      for (let t = 0; t < 22; t += 0.1) { jet.pos.y += 25; watch.step(0.1, column, () => [jet], false, null); }
      return column.filter((g) => g.roadTrack!.mode === 'evade-air').length;
    };
    expect(scattered(() => 10)).toBeGreaterThanOrEqual(6);
    expect(scattered(() => 900)).toBe(0);
    expect(scattered(() => 10, 1e6)).toBe(0);
  });
});
