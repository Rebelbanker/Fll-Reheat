import { generateMissions } from './missions';
import { ensureCampaignAccounting } from './state';
import { QUICK_TURN_FATIGUE_PCT, QUICK_TURN_H } from './turnResolver';
import { STEP_MIN, advanceWar, warOf } from './warClock';
import type { WarNotes } from './warMarch';
import type { CampaignState, GeneratedMission, WarNews } from './types';

// The ops room between flights (ADR-066): the war clock runs, stops for big news, and says when the jet is ready.

const STEP_H = STEP_MIN / 60;
/** Skipping stops here at the latest, so that nobody loses half a war by one click. */
const SKIP_LIMIT_H = 12;

/** The earliest the next flight can leave. */
export const takeoffHour = (c: CampaignState): number => Math.max(c.elapsedHours, c.war?.readyHour ?? 0, c.war?.homeShutUntil ?? 0);

export const minutesToReady = (c: CampaignState): number => Math.round((takeoffHour(c) - c.elapsedHours) * 60);

/** Another ready jet could leave sooner than the one that has just come home. */
export const canQuickTurn = (c: CampaignState): boolean =>
  c.status === 'active' && c.war?.landedHour !== undefined && c.squadron.airframesAvailable >= 2 && takeoffHour(c) > quickHour(c) + 1e-6;

const quickHour = (c: CampaignState): number => Math.max(c.elapsedHours, (c.war?.landedHour ?? 0) + QUICK_TURN_H, c.war?.homeShutUntil ?? 0);

/** Take that jet. The crew gets less rest for it. */
export function quickTurn(prev: CampaignState): CampaignState {
  const c = structuredClone(prev);
  if (!canQuickTurn(c)) return c;
  warOf(c).readyHour = quickHour(c);
  c.squadron.fatiguePct = Math.min(100, (c.squadron.fatiguePct ?? 0) + QUICK_TURN_FATIGUE_PCT);
  return c;
}

/** A mission is the same one as long as it has the same job at the same place. Its id changes with the hours. */
export const missionKey = (m: Pick<GeneratedMission, 'kind' | 'focusId'>): string => `${m.kind}:${m.focusId}`;

export interface ClockRun {
  state: CampaignState;
  /** Why the clock stopped before `toHour`. */
  stop: WarNews | null;
}

/** Let the clock run to `toHour`, or to the first big news. */
export function runClock(prev: CampaignState, toHour: number, opts: { asleep?: boolean; until?: (c: CampaignState) => boolean } = {}): ClockRun {
  const c = ensureCampaignAccounting(structuredClone(prev));
  const out: WarNotes = { events: [], impacts: [] };
  while (c.status === 'active' && c.elapsedHours < toHour - 1e-6) {
    const from = c.elapsedHours;
    advanceWar(c, Math.min(toHour, from + STEP_H), out, { resting: opts.asleep ?? false });
    const big = warOf(c).news.find((n) => n.big && n.hour > from + 1e-6);
    if (big) return { state: c, stop: big };
    if (opts.until?.(c)) break;
  }
  return { state: c, stop: null };
}

/** One click to the next flight: until the jet is ready and, if it was ready already, until there is a job that was not there before. */
export function skipToNextMission(prev: CampaignState): ClockRun {
  const ready = takeoffHour(prev);
  if (ready > prev.elapsedHours + 1e-6) return runClock(prev, ready);
  const known = new Set(generateMissions(prev).map(missionKey));
  return runClock(prev, prev.elapsedHours + SKIP_LIMIT_H, { until: (c) => generateMissions(c).some((m) => !known.has(missionKey(m))) });
}
