import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Engagement, Rng, applyDirectHit, attitudeFromEuler, type CombatEvent, type Racetrack, type SimState } from '../src/sim';
import { parseTarget } from '../src/data/targetLoader';

// Build D1: a Bear that is hurt but not destroyed leaves its racetrack and flies damaged; destroyed, it falls.

const bear = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const data = { id: bear.id, name: bear.name, signatures: bear.signatures, power: bear.power, speedKias: bear.speedKias, cruiseMs: bear.cruiseMs, damage: bear.damage, enginesM: bear.enginesM };
const track: Racetrack = { px: 0, py: 0, headingRad: 0, legM: 200000, turnRadiusM: 8000, z: 3000, right: true };

function setup(seed = 3) {
  const player = {
    pos: { x: 0, y: -50000, z: 3000 }, vel: { x: 0, y: 0, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 },
    data: { mach: 0.5, heading: 0, weightOnWheels: false }, engines: [{ n: 0.9, reheat: 0 }, { n: 0.9, reheat: 0 }], gearPos: 0,
  } as unknown as SimState;
  const eng = new Engagement({ env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player, playerSignatures: null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0, seed });
  const t = eng.addTarget(data, track, 5000);
  return { eng, t };
}
const run = (eng: Engagement, seconds: number): void => { for (let i = 0; i < seconds / 0.01; i++) eng.step(0.01); };
const hurt = (t: ReturnType<typeof setup>['t'], id: string, left: number): void => {
  const p = t.damage!.parts[id]!;
  p.hp = p.maxHp * left;
  if (left <= 0) p.destroyed = true;
};
const kinds = (eng: Engagement): string[] => eng.events.map((e: CombatEvent) => e.kind);

describe('a damaged Bear', () => {
  it('undamaged, it stays on its racetrack', () => {
    const { eng, t } = setup();
    run(eng, 20);
    expect(t.limp).toBeNull();
    expect(t.fx).toBeNull();
    expect(Math.abs(t.entity.pos.z - 3000)).toBeLessThan(1e-6);
  });

  it('with an engine out it slows but stays on its racetrack', () => {
    const { eng, t } = setup();
    hurt(t, 'engine-lo', 0);
    t.damage!.enginesOut.push(0);
    run(eng, 5);
    expect(t.limp).toBeNull();
    expect(t.fx!.thrust[0]).toBe(0);
    expect(t.damage!.destroyed).toBe(false);
  });

  it('a badly hurt left wing takes it off the track: it banks left, sinks and goes faster', () => {
    const { eng, t } = setup();
    const v0 = Math.hypot(t.entity.vel.x, t.entity.vel.y);
    hurt(t, 'wing-l-inner', 0.15);
    hurt(t, 'wing-l-mid', 0.15);
    run(eng, 30);
    expect(t.limp).not.toBeNull();
    expect(t.limp!.bank).toBeLessThan(-0.4);
    expect(t.entity.pos.z).toBeLessThan(3000 - 300);
    expect(Math.hypot(t.entity.vel.x, t.entity.vel.y, t.entity.vel.z)).toBeGreaterThan(v0 * 0.95);
    expect(t.damage!.destroyed).toBe(false);
  });

  it('losing only its left outer wing panel does not kill it: it banks, sinks slowly in a spiral and is still up two minutes later', () => {
    const { eng, t } = setup();
    hurt(t, 'wing-l-outer', 0);
    expect(t.damage!.destroyed).toBe(false);
    run(eng, 120);
    expect(t.limp).not.toBeNull();
    expect(t.limp!.bank).toBeLessThan(-0.3);
    expect(t.entity.pos.z).toBeLessThan(3000 - 100);
    expect(t.entity.pos.z).toBeGreaterThan(0);
    expect(t.down).toBe(false);
  });

  it('a wing nearly gone cannot stay up: it spirals into the ground, a kill and a crash', () => {
    const { eng, t } = setup();
    hurt(t, 'wing-l-inner', 0.1);
    hurt(t, 'wing-l-mid', 0.1);
    hurt(t, 'wing-l-outer', 0);
    run(eng, 300);
    expect(t.down).toBe(true);
    const ks = kinds(eng);
    expect(ks).toContain('crash');
    expect(ks).toContain('kill');
  });

  it('a destroyed inner wing kills it at once and it falls as a wreck, not in limp flight', () => {
    const { eng, t } = setup();
    applyDirectHit(bear.damage!, t.damage!, 'wing-r-inner', 1e6, new Rng(1));
    expect(t.damage!.destroyed).toBe(true);
    eng.step(0.01);
    expect(t.fall).not.toBeNull();
    expect(t.limp).toBeNull();
    expect(kinds(eng)).toContain('kill');
  });

  it('is repeatable: the same damage gives the same path', () => {
    const a = setup(9);
    const b = setup(9);
    for (const x of [a, b]) { hurt(x.t, 'wing-r-outer', 0.1); run(x.eng, 20); }
    expect(a.t.entity.pos).toEqual(b.t.entity.pos);
  });
});
