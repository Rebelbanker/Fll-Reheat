import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { Engagement, SIM_DT, flatWorld, startAirborne, targetDataFromAircraft, trimThrottle, type BattleEnvironment } from '../src/sim';

// The Kiev's Yak-38M Forgers fire the R-60M (AA-8 Aphid).

const ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };

describe('Yak-38M armament', () => {
  it('carries two R-60Ms', () => {
    const cap = aircraftById('yak-38').loadouts!.find((l) => l.id === 'cap')!;
    expect(cap.stores.map((s) => s.weapon)).toEqual(['r-60m', 'r-60m']);
  });

  it.each([
    ['from astern', -2_500, 0, Math.PI / 2],
    ['head on', 15_000, 0, -Math.PI / 2],
    ['from the beam', 2_000, 4_000, Math.PI],
  ])('fires one at the player %s', (_name, dx, dy, heading) => {
    const tsr2 = aircraftById('tsr2');
    const world = flatWorld();
    const opts = { x: 0, y: 0, altitudeMslM: 3_000, headingRad: Math.PI / 2, speedMs: 220, fuelKg: 7_000 };
    const sim = startAirborne(tsr2, world, { ...opts, throttle: trimThrottle(tsr2, world, opts) });
    const eng = new Engagement({
      env: ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, stores: [],
      groundAt: () => 0, playerAircraftId: 'tsr2', playerDamage: tsr2.damage, playerEngineCount: 2,
      hostileWeapons: weaponLibrary(), hostilitiesOpen: true, seed: 3,
    });
    eng.addTarget(
      targetDataFromAircraft(aircraftById('yak-38'), 360, 'FORGER 1'),
      { px: dx, py: dy, headingRad: heading, legM: 40_000, turnRadiusM: 4_000, z: 3_000, right: true }, 20_000, 'red',
    );
    let fired = '';
    for (let i = 0; i < Math.round(60 / SIM_DT) && !fired; i++) {
      sim.state.pos.x += 220 * SIM_DT;
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
      fired = eng.missiles.find((m) => m.team === 'red')?.weapon.id ?? '';
      eng.events.length = 0;
    }
    expect(fired).toBe('r-60m');
  });
});
