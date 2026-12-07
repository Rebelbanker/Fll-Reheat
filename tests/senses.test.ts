import { describe, expect, it } from 'vitest';
import {
  CREW_ALERTNESS, CONTACT_MEMORY_S, missileInSight, missileSpotTimeS, newContact, newNotice, rememberedPosition,
  spotTimeS, stepContact, stepNotice,
} from '../src/sim/ai/senses';
import { evaluateFighterVisual, fighterAiSpecFor, lowFlyingFloorM } from '../src/sim/combat/fighterAi';
import { attitudeFromEuler } from '../src/sim/attitude';

const viewer = { pos: { x: 0, y: 0, z: 3000 }, q: attitudeFromEuler(0, 0, 0) }; // heading north, level
const day = { los: null, air: null, sunDir: { x: 0.3, y: 0.3, z: 0.8 } };
const rules = { rearBlindDeg: 45, bellyBlindDeg: -25, coastingSeeM: 1_500 };
const at = (x: number, y: number, z = 3000) => ({ x, y, z });

describe('spotting takes time', () => {
  it('is quick close in, slow near the limit of sight, and quicker when told where to look', () => {
    expect(spotTimeS(1_000, 12_000)).toBeLessThan(0.5);
    expect(spotTimeS(11_800, 12_000)).toBeGreaterThan(3);
    expect(spotTimeS(11_800, 12_000, { cued: true })).toBeLessThan(spotTimeS(11_800, 12_000) / 2);
    expect(spotTimeS(8_000, 12_000, { skill: 1.4 })).toBeLessThan(spotTimeS(8_000, 12_000, { skill: 0.7 }));
  });

  it('needs the contact held before it is known, then remembers it and carries it on', () => {
    const c = newContact(at(0, 8_000), { x: 200, y: 0, z: 0 });
    const look = { pos: at(0, 8_000), vel: { x: 200, y: 0, z: 0 }, visual: true, visualNeedS: 2, radar: false, irst: false, cued: false, skill: 1 };
    expect(stepContact(c, look, 0.5).visual).toBe(false);
    for (let i = 0; i < 3; i++) stepContact(c, look, 0.5);
    expect(stepContact(c, look, 0.5).visual).toBe(true);
    const gone = stepContact(c, { ...look, visual: false }, 3);
    expect(gone).toMatchObject({ visual: false, memory: true });
    expect(rememberedPosition(c).x).toBeCloseTo(600, 0);
    expect(stepContact(c, { ...look, visual: false }, CONTACT_MEMORY_S).memory).toBe(false);
  });
});

describe('seeing a missile', () => {
  it('sees a burning motor ahead, not one dead astern, under the belly, or coasting far off', () => {
    expect(missileInSight(viewer, { pos: at(0, 4_000), motorOn: true }, day, rules)).toBe(true);
    expect(missileInSight(viewer, { pos: at(0, -4_000), motorOn: true }, day, rules)).toBe(false);
    expect(missileInSight(viewer, { pos: at(0, 2_000, 1_000), motorOn: true }, day, rules)).toBe(false);
    expect(missileInSight(viewer, { pos: at(0, 4_000), motorOn: false }, day, rules)).toBe(false);
    expect(missileInSight(viewer, { pos: at(0, 1_200), motorOn: false }, day, rules)).toBe(true);
    expect(missileInSight(viewer, { pos: at(0, 8_000), motorOn: true }, day, rules)).toBe(false);
  });

  it('takes longer to pick up over the shoulder than ahead', () => {
    expect(missileSpotTimeS(viewer, at(0, 3_000))).toBeLessThan(missileSpotTimeS(viewer, at(3_000, 0)));
    expect(missileSpotTimeS(viewer, at(3_000, 0))).toBeLessThan(missileSpotTimeS(viewer, at(500, -3_000)));
  });

  it('is only acted on after the look and the reaction', () => {
    const n = newNotice();
    const seen = { electronic: false, inView: true, lookNeedS: 0.5, reactionS: 1 };
    let t = 0;
    while (!stepNotice(n, 0.1, seen)) t += 0.1;
    expect(t).toBeGreaterThan(1.3);
    expect(t).toBeLessThan(1.8);
    const blind = newNotice();
    for (let i = 0; i < 100; i++) expect(stepNotice(blind, 0.1, { ...seen, inView: false })).toBe(false);
    expect(stepNotice(newNotice(), 0.1, { electronic: true, inView: false, lookNeedS: 0, reactionS: 0 })).toBe(true);
  });
});

describe('difficulty', () => {
  it('gives the most help on the easiest setting and the least on the hardest', () => {
    const order = [CREW_ALERTNESS.generous, CREW_ALERTNESS.good, CREW_ALERTNESS.fair, CREW_ALERTNESS.strict];
    for (let i = 1; i < order.length; i++) {
      expect(order[i]!.reactionS).toBeGreaterThan(order[i - 1]!.reactionS);
      expect(order[i]!.spotFactor).toBeGreaterThan(order[i - 1]!.spotFactor);
      expect(order[i]!.coastingSeeM).toBeLessThan(order[i - 1]!.coastingSeeM);
    }
    expect(CREW_ALERTNESS.generous).toMatchObject({ allSeeing: true, reactionS: 0, spotFactor: 0 });
  });

  it('lets only the better enemy pilots follow right down', () => {
    expect(lowFlyingFloorM(1.45)).toBeLessThan(70);
    expect(lowFlyingFloorM(1.0)).toBeCloseTo(152, 0);
    expect(lowFlyingFloorM(0.65)).toBeGreaterThan(290);
  });
});

describe('cloud blocks eyes', () => {
  it('stops a fighter seeing an aircraft through it', () => {
    const spec = fighterAiSpecFor('mig-23mld')!;
    const eye = { x: 0, y: 0, z: 3000 };
    const target = { x: 0, y: 3000, z: 3000 };
    const fwd = { x: 0, y: 1, z: 0 };
    const clear = evaluateFighterVisual(spec, eye, fwd, target, { visibilityFrac: 1, los: null });
    const cloud = evaluateFighterVisual(spec, eye, fwd, target, { visibilityFrac: 0.02, los: null });
    expect(clear.detected).toBe(true);
    expect(cloud.detected).toBe(false);
  });
});
