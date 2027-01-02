import { expect, it } from 'vitest';
import { evaluateStoryEvents, newCampaign } from '../src/campaign/engine';
import { Rng } from '../src/sim';
import { advanceWar } from '../src/campaign/warClock';

it('blown roads hold a column up and do not put it back', () => {
  const march = (blown: boolean): number[] => {
    const c = newCampaign('normal', 100);
    const notes = { events: [], impacts: [] };
    advanceWar(c, 36, notes);
    const at = [c.fronts[1]!.progressPct];
    if (blown) {
      evaluateStoryEvents(c, {} as never, 'FAILED', new Rng(1), [{ id: 'x', title: 'x', condition: {}, effect: { frontPushDeltaPct: -4 } }]);
      expect(c.fronts[1]!.progressPct).toBe(at[0]);
    }
    advanceWar(c, 44, notes);
    return [...at, c.fronts[1]!.progressPct];
  };
  const [from, late] = march(true);
  const [, free] = march(false);
  expect(late).toBeGreaterThanOrEqual(from!);
  expect(free! - late!).toBeGreaterThan(2);
});
