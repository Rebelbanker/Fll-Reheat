import { describe, expect, it } from 'vitest';
import { FrameTimes, PERF_BUDGET_MS, PERF_FRAME_TARGET_MS, PERF_SECTIONS, SectionTimes, budgetState, sumSections, type PerfSection } from '../src/render/perfBudget';

describe('Build C0 frame-time accounting', () => {
  it('keeps the last N frame times with mean, percentile and worst', () => {
    const f = new FrameTimes(4);
    for (const ms of [10, 20, 30, 40, 50]) f.push(ms);
    expect(f.count).toBe(4);
    expect(f.values()).toEqual([20, 30, 40, 50]);
    expect(f.mean()).toBe(35);
    expect(f.percentile(50)).toBe(30);
    expect(f.percentile(95)).toBe(50);
    expect(f.worst()).toBe(50);
    f.push(Number.NaN);
    f.push(-1);
    expect(f.count).toBe(4);
    f.clear();
    expect(f.mean()).toBe(0);
    expect(f.percentile(95)).toBe(0);
  });

  it('counts each pass only from where the previous one ended (early Apple start stamps)', () => {
    // Pass B's start stamp is taken before pass A ends; B only owns 4..6 ms.
    const times = new BigUint64Array([1_000_000n, 4_000_000n, 0n, 6_000_000n]);
    const sums = sumSections([[0, 'world'], [2, 'bloom']], times);
    expect(sums.get('world')).toBeCloseTo(3, 6);
    expect(sums.get('bloom')).toBeCloseTo(2, 6);
  });

  it('adds timestamp pairs by section and skips broken pairs', () => {
    const times = new BigUint64Array([1_000_000n, 3_000_000n, 3_000_000n, 3_500_000n, 5_000_000n, 4_000_000n, 6_000_000n, 7_000_000n]);
    const recs: [number, PerfSection][] = [[0, 'world'], [2, 'bloom'], [4, 'clouds'], [6, 'world']];
    const sums = sumSections(recs, times);
    expect(sums.get('world')).toBeCloseTo(3, 6);
    expect(sums.get('bloom')).toBeCloseTo(0.5, 6);
    expect(sums.has('clouds')).toBe(false);
  });

  it('smooths per-section GPU time and lets a pass that stops fade out', () => {
    const s = new SectionTimes(0.5);
    s.addFrame(new Map<PerfSection, number>([['world', 8], ['clouds', 2]]));
    expect(s.snapshot().map((r) => r.section)).toEqual(['clouds', 'world']);
    expect(s.totalMs()).toBe(10);
    s.addFrame(new Map<PerfSection, number>([['world', 4]]));
    const snap = Object.fromEntries(s.snapshot().map((r) => [r.section, r.ms]));
    expect(snap.world).toBe(6);
    expect(snap.clouds).toBe(1);
  });

  it('says ok, near or over against a budget', () => {
    expect(budgetState(0.5, 1)).toBe('ok');
    expect(budgetState(0.9, 1)).toBe('near');
    expect(budgetState(1.1, 1)).toBe('over');
    expect(budgetState(5, 0)).toBe('ok');
  });

  it('has a budget for every section, adding up to no more than one 60 fps frame', () => {
    for (const s of PERF_SECTIONS) expect(PERF_BUDGET_MS[s]).toBeGreaterThan(0);
    const total = PERF_SECTIONS.reduce((a, s) => a + PERF_BUDGET_MS[s], 0);
    expect(total).toBeLessThanOrEqual(PERF_FRAME_TARGET_MS);
  });
});
