import { describe, expect, it } from 'vitest';
import { Engagement, PLAYER, attitudeFromEuler, type CombatEvent, type SimState } from '../src/sim';
import { loadSpec } from './helpers';

// Build D1: the player's jet takes hits through the engagement; the flight effects follow, fires burn on and can end the flight.

const spec = loadSpec();

function jet(): SimState {
  return {
    pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 250, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 },
    data: { mach: 0.8, heading: 0, weightOnWheels: false }, engines: [{ n: 0.95, reheat: 0 }, { n: 0.95, reheat: 0 }], gearPos: 0,
  } as unknown as SimState;
}
function engagement(seed = 5): Engagement {
  return new Engagement({
    env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: jet(), playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0,
    stores: [], groundAt: () => 0, seed, playerDamage: spec.damage, playerEngineCount: 2,
  });
}

describe('hits on the player\'s jet', () => {
  it('a hit takes points off a part, makes a hit event with where it was, and shows in the flight effects', () => {
    const e = engagement();
    const h = e.hitPlayer('wing-l-inner', 300, 'gun', { localPos: { x: -5, y: -2, z: 0 } });
    expect(h).not.toBeNull();
    expect(e.events.some((x) => x.kind === 'hit' && x.partId === 'wing-l-inner' && x.byId === 'gun')).toBe(true);
    const ev = e.events.find((x) => x.kind === 'hit');
    if (ev?.kind === 'hit') {
      // Heading north: 5 m behind the centre of gravity is 5 m south, 2 m to the left is 2 m west.
      expect(ev.pos.y).toBeCloseTo(-5, 5);
      expect(ev.pos.x).toBeCloseTo(-2, 5);
      expect(ev.targetId).toBe(PLAYER);
    }
    expect(e.playerFx.liftLeft).toBeLessThan(1);
    expect(e.playerFx.liftRight).toBe(1);
  });
});

// ---- The Bear's tail gunner shoots back, through the whole engagement ----
import { readFileSync } from 'node:fs';
import { parseTarget } from '../src/data/targetLoader';
import type { Racetrack } from '../src/sim';

const bearSpec = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const bearData = { id: bearSpec.id, name: bearSpec.name, signatures: bearSpec.signatures, power: bearSpec.power, speedKias: bearSpec.speedKias, cruiseMs: bearSpec.cruiseMs, damage: bearSpec.damage, gun: bearSpec.gun, enginesM: bearSpec.enginesM };

/** The jet flies in line behind the Bear (same speed, `behindM` metres back, `offsetM` to the right) for `seconds`. */
function chase(behindM: number, seconds: number, seed = 5, offsetM = 0) {
  const track: Racetrack = { px: 0, py: 0, headingRad: 0, legM: 200000, turnRadiusM: 8000, z: 3000, right: true };
  const state = jet();
  const eng = new Engagement({
    env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0,
    stores: [], groundAt: () => 0, seed, playerDamage: spec.damage, playerEngineCount: 2,
  });
  const t = eng.addTarget(bearData, track, 5000);
  const v = t.entity.vel;
  state.pos = { x: t.entity.pos.x + offsetM, y: t.entity.pos.y - behindM, z: t.entity.pos.z };
  state.vel = { ...v };
  const events: CombatEvent[] = [];
  for (let i = 0; i < seconds / 0.01; i++) {
    state.pos = { x: state.pos.x + state.vel.x * 0.01, y: state.pos.y + state.vel.y * 0.01, z: state.pos.z };
    eng.syncPlayer(state, 0);
    eng.step(0.01);
    events.push(...eng.events.splice(0));
  }
  return { eng, t, events };
}

describe('the Bear\'s tail gunner', () => {
  it('fires on a jet 500 m behind, hits it, and the damage and flight effects show', () => {
    const { eng, t, events } = chase(500, 30);
    expect(events.some((e) => e.kind === 'gunBurst')).toBe(true);
    // Build D2: he needs a few seconds to lock a jet he has only just picked up, so the first burst comes late and a steady jet at 500 m takes some hits over half a minute.
    const first = events.find((e) => e.kind === 'gunBurst')!;
    expect(first.time).toBeGreaterThan(2.5);
    expect(t.gun!.shot).toBeGreaterThan(300);
    const hits = events.filter((e) => e.kind === 'hit');
    expect(hits.length).toBeGreaterThan(8);
    expect(hits.every((h) => h.kind === 'hit' && h.byId === t.id && h.targetId === PLAYER)).toBe(true);
    const lost = eng.playerSpec!.parts.reduce((a, p) => a + (eng.playerDamage!.parts[p.id]!.maxHp - eng.playerDamage!.parts[p.id]!.hp), 0);
    expect(lost).toBeGreaterThan(150);
  });
});
