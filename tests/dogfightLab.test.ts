// The dogfight lab (tools/lab) is the measuring stick for the AI overhaul, so it must run and give the same answer every time.
import { describe, expect, it } from 'vitest';
import { runFight } from '../tools/lab/fights';
import { SCENARIOS } from '../tools/lab/scenarios';

const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;

describe('the dogfight lab', () => {
  it('gives the same result for the same seed', () => {
    const sc = { ...scenario('ltg-mig29'), durationS: 100 };
    const a = runFight(sc, 3, true);
    const b = runFight(sc, 3, true);
    expect(a.shots.length).toBeGreaterThan(0);
    expect(b).toEqual(a);
  }, 60_000);

  it('keeps the parked player out of an AI-only fight', () => {
    const r = runFight({ ...scenario('ltg-mig29'), durationS: 100 }, 3);
    expect(r.shots.some((s) => s.target === 'tsr2')).toBe(false);
    expect(r.aircraft.map((a) => a.type).sort()).toEqual(['lightning-f6', 'lightning-f6', 'mig-29', 'mig-29']);
  }, 60_000);

  it('flies the scripted TSR-2 at its set height and speed', () => {
    const r = runFight({ ...scenario('chase-mig31'), durationS: 60 }, 1);
    const tsr2 = r.aircraft.find((a) => a.type === 'tsr2')!;
    expect(tsr2.minAltM).toBeGreaterThan(40);
    expect(tsr2.maxAltM).toBeLessThan(90);
    expect(tsr2.meanKt).toBeGreaterThan(570);
    expect(tsr2.meanKt).toBeLessThan(630);
  }, 60_000);
});
