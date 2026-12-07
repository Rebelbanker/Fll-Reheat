import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, SIM_DT, WingmanDirector, flatWorld, loadoutEffect, neutralInput, startAirborne, trimThrottle,
  type BattleEnvironment,
} from '../src/sim';
import { wingmanKit } from './wingmanKit';

const FLAT_ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const weapons = weaponLibrary();
/** His place is about 135 m off the leader; this is how far from the leader he may ever be once settled. */
const WORST_M = 300;

/**
 * Fly a leader (the player's flight model, stick free) with a wingman told to cover him and nobody shooting, and return the
 * furthest the wingman got from him between 40 s and 100 s.
 */
function worstSeparation(aircraftId: string, altM: number, speedMs: number, opts: { extraThrottle?: number; turn?: boolean } = {}): number {
  const spec = aircraftById(aircraftId);
  const world = flatWorld();
  const { effect } = loadoutEffect(spec, 'sidewinders', weapons);
  const start = { x: 0, y: 0, altitudeMslM: altM, headingRad: 0, speedMs, fuelKg: spec.mass.fuelCapacityKg * 0.7, stores: effect };
  const throttle = Math.min(1, trimThrottle(spec, world, start) + (opts.extraThrottle ?? 0));
  const sim = startAirborne(spec, world, { ...start, throttle });
  const eng = new Engagement({
    env: FLAT_ENV,
    player: sim.state,
    playerSignatures: spec.signatures ?? null,
    playerStoresRcsM2: effect.rcsM2,
    stores: effect.stores,
    groundAt: () => 0,
    playerAircraftId: aircraftId,
    hostileWeapons: weapons,
  });
  const wm = new WingmanDirector(wingmanKit(aircraftId));
  wm.setLoadout(effect.stores);
  wm.spawnInFormation(sim.state);
  wm.issueOrder('cover-me', eng, false);

  const input = { ...neutralInput(), gearDown: false, throttle };
  let worst = 0;
  for (let i = 0; i < Math.round(100 / SIM_DT); i++) {
    const t = i * SIM_DT;
    if (opts.turn) {
      // A 40 degree bank turn from 20 s to 45 s, then wings level again.
      const want = t > 20 && t < 45 ? 0.7 : 0;
      input.roll = Math.max(-0.5, Math.min(0.5, (want - sim.state.data.roll) * 1.5));
    }
    sim.step(input);
    wm.step(SIM_DT, sim.state, eng, () => 0, false);
    eng.step(SIM_DT);
    eng.events.length = 0;
    wm.drainCallouts();
    const p = sim.state.pos;
    const w = wm.state.pos;
    if (t > 40) worst = Math.max(worst, Math.hypot(w.x - p.x, w.y - p.y, w.z - p.z));
  }
  expect(wm.state.alive).toBe(true);
  expect(wm.state.evading).toBe(false);
  return worst;
}

describe('Wingman formation keeping (he flies the real flight model)', () => {
  it.each([
    ['high', 7600, 245, {}],
    ['high, leader accelerating', 7600, 245, { extraThrottle: 0.15 }],
    ['500 ft and below', 60, 280, {}],
    ['through a turn', 3000, 240, { turn: true }],
  ] as const)('TSR-2 holds station: %s', (_name, altM, speedMs, opts) => {
    expect(worstSeparation('tsr2', altM, speedMs, opts)).toBeLessThan(WORST_M);
  });

  it.each(['f-4j', 'lightning-f6'])('%s holds station through a turn', (id) => {
    expect(worstSeparation(id, 3000, 245, { turn: true })).toBeLessThan(WORST_M);
  });
});
