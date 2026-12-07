import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { fighterAiSpecFor, missileLoadEffect } from '../src/sim';
import { summarise, type PerfSummary } from '../tools/lab/perf';

// Guard rails for the aircraft the AI flies, now that they use the full flight model: their data must stay near the published figures.
// Sources are in each aircraft.json (provenance, "Tuned for AI flight"). Load: half internal fuel and a full set of missiles, except
// where a published figure belongs to a different weight or to a clean aircraft.

const weapons = weaponLibrary();

/** The AI's own missile load, unless a published figure belongs to a different one: `load` gives the counts to use instead. */
function perf(id: string, fuelFraction = 0.5, load?: { ir: number; bvr: number }): PerfSummary {
  const spec = aircraftById(id);
  const ai = fighterAiSpecFor(id)!;
  const st = missileLoadEffect([
    { weapon: weapons.get(ai.missileWeaponId), count: load?.ir ?? ai.missiles },
    { weapon: ai.bvrWeaponId ? weapons.get(ai.bvrWeaponId) : undefined, count: load?.bvr ?? ai.bvrMissiles ?? 0 },
  ]);
  return summarise(spec, { fuelKg: spec.mass.fuelCapacityKg * fuelFraction, storesKg: st.massKg, dragAreaM2: st.dragAreaM2 },
    { altM: ai.patrolAltM ?? 5000, mach: ai.patrolMach ?? 0.72 }, ai.interceptMach?.[0] ?? 0.9);
}

/** Within this fraction of the published figure. */
function near(value: number, published: number, tolerance = 0.1): void {
  expect(value).toBeGreaterThan(published * (1 - tolerance));
  expect(value).toBeLessThan(published * (1 + tolerance));
}

describe('AI aircraft performance against published figures', () => {
  it('MiG-23MLD: 1,350 km/h low, Mach 2.35 high, climb 240 m/s, sustained turn 14 deg/s, 1,800 km range', () => {
    const p = perf('mig-23mld');
    near(p.lowMaxKt, 729, 0.05);
    near(p.highMaxMach, 2.35, 0.05);
    near(p.climbMs, 240);
    near(p.sustainedDegS, 14.1);
    near(p.rangeHighKm, 1800);
  });

  it('MiG-29: 1,500 km/h low, Mach 2.25 high, climb 330 m/s, 1,500 km range', () => {
    const p = perf('mig-29');
    near(p.lowMaxKt, 810, 0.05);
    near(p.highMaxMach, 2.25, 0.05);
    near(perf('mig-29', 1, { ir: 0, bvr: 0 }).climbMs, 330); // clean, full internal fuel
    near(p.rangeHighKm, 1500);
  });

  it('Su-27S: 1,400 km/h low, Mach 2.35 high, climb 300 m/s, 3,530 km range', () => {
    const p = perf('su-27s');
    near(p.lowMaxKt, 756, 0.05);
    near(p.highMaxMach, 2.35, 0.05);
    // Climb and range are published for normal take-off weight: 5,270 kg of fuel and two missiles of each kind.
    const normal = perf('su-27s', 5270 / 9400, { ir: 2, bvr: 2 });
    near(normal.climbMs, 300);
    near(normal.rangeHighKm, 3530);
  });

  it('MiG-31: 1,500 km/h low, Mach 2.83 high, climb 208 m/s, 2,150 to 3,300 km range', () => {
    const p = perf('mig-31');
    near(p.lowMaxKt, 810, 0.05);
    near(p.highMaxMach, 2.83, 0.05);
    near(p.climbMs, 208);
    expect(p.rangeHighKm).toBeGreaterThan(2150);
    expect(p.rangeHighKm).toBeLessThan(3300);
  });

  it('Lightning F.6: Mach 2 high, climb 254 m/s, 1,370 km range and about an hour and a half of fuel on patrol', () => {
    const p = perf('lightning-f6');
    near(p.highMaxMach, 2.05, 0.05);
    near(p.climbMs, 254);
    near(p.rangeHighKm, 1370);
    near(p.enduranceMin, 89, 0.15);
  });

  it('Yak-38M: subsonic at 1,050 km/h, climb 75 m/s at take-off weight, range 500 to 680 km down low', () => {
    near(perf('yak-38').lowMaxKt, 567);
    expect(perf('yak-38').highMaxMach).toBeLessThan(1);
    near(perf('yak-38', 1).climbMs, 75);
    expect(perf('yak-38').rangeLowKm).toBeGreaterThan(500);
    expect(perf('yak-38').rangeLowKm).toBeLessThan(700);
  });

  it('none of the swept-wing Soviet fighters goes much past Mach 1 at sea level without reheat', () => {
    for (const id of ['mig-23mld', 'mig-29', 'su-27s']) expect(perf(id).lowDryKt).toBeLessThan(650);
  });
});
