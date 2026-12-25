import { describe, expect, it } from 'vitest';
import { computeFrontAdvanceRate, computeSovietCapZones, newCampaign, resolveCampaignTurn } from '../src/campaign/engine';
import { isDarkAt, sovietPace } from '../src/campaign/daylight';
import { sovietFightersUp } from '../src/campaign/sovietReaction';
import type { CampaignState, SortieReport } from '../src/campaign/types';

const flight = (destroyedUids: string[] = []): SortieReport => ({
  missionId: 'test', kind: 'RECON', destroyedUids, reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
});
const force = (c: CampaignState, id: string) => c.taskForces.find((t) => t.id === id)!;
const afterRecon = (): CampaignState => resolveCampaignTurn(newCampaign('normal', 1986), flight());
const uids = (c: CampaignState, id: string, pick: (typeId: string) => boolean): string[] =>
  force(c, id).ships.filter((s) => !s.destroyed && pick(s.typeId)).map((s) => s.uid);
const isKiev = (typeId: string): boolean => typeId === 'ship-kiev';

describe('what the Soviets know about the TSR-2s (ADR-063)', () => {
  it('lose the air cover over the shore with Kiev, but land on the same timetable', () => {
    const start = afterRecon();
    expect(sovietFightersUp(start)).toBe(true);
    const run = (sunk: string[]): { uncovered: boolean; schedule: string[] } => {
      let c = resolveCampaignTurn(start, flight(sunk));
      const uncovered = !sovietFightersUp(c) && computeSovietCapZones(c).length === 0;
      const schedule: string[] = [];
      for (let t = 0; t < 8; t++) {
        const tf = force(c, 'tf-deso');
        schedule.push(`${c.elapsedHours} h: ${tf.offloadWaves} waves, next ${tf.nextOffloadHour}, at ${tf.x} ${tf.y}`);
        c = resolveCampaignTurn(c, flight());
      }
      return { uncovered, schedule };
    };
    const withKiev = run([]);
    const without = run(uids(start, 'tf-kpug', isKiev));
    expect(withKiev.uncovered).toBe(false);
    expect(without.uncovered).toBe(true);
    expect(without.schedule).toEqual(withKiev.schedule);
  });
});

describe('Soviets move by day (ADR-063)', () => {
  it('crawl in the dark, land by daylight, and fetch less from the beach', () => {
    const c = afterRecon();
    expect(sovietPace(c, 6)).toBe(1); // 12:00Z to 15:00Z
    expect(sovietPace(c, 18)).toBeCloseTo(0.3); // midnight to 03:00Z
    expect(isDarkAt(c, force(c, 'tf-deso').nextOffloadHour!)).toBe(false);

    const front = { ...c.fronts.find((f) => f.id === 'north')!, active: true };
    const day = computeFrontAdvanceRate(c, front, 0, 1).marchKmPerTurn;
    const night = computeFrontAdvanceRate(c, front, 0, 0.3).marchKmPerTurn;
    expect(day).toBeGreaterThan(0);
    expect(night / day).toBeCloseTo(0.3, 1);
  });
});
