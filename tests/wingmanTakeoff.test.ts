import { expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { Engagement, SIM_DT, WingmanDirector, flatWorld, loadoutEffect, startAirborne, trimThrottle } from '../src/sim';
import { wingmanKit } from './wingmanKit';

it('The wingman climbs away with any load, and Shift+N leaves him at home once he has been sent there', () => {
  const spec = aircraftById('tsr2');
  const world = flatWorld();
  const runway = { id: '10/28', widthM: 60, ends: [{ id: '10', xM: 0, yM: 0, elevationM: 0 }, { id: '28', xM: 3065, yM: 0, elevationM: 0 }] as [never, never] };
  for (const load of ['sead-alarm', 'mer-tankbuster']) {
    const { effect } = loadoutEffect(spec, load, weaponLibrary());
    const opts = { x: 0, y: 3000, altitudeMslM: 1500, headingRad: Math.PI / 2, speedMs: 220, fuelKg: 10_150, stores: effect };
    const { state } = startAirborne(spec, world, { ...opts, throttle: trimThrottle(spec, world, opts) });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: state, playerSignatures: null, playerStoresRcsM2: 0,
      stores: effect.stores, groundAt: () => 0, playerAircraftId: 'tsr2', hostileWeapons: weaponLibrary(),
    });
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(effect.stores);
    wm.setRunways([{ airfieldId: 'BIKF', name: 'Keflavik', faction: 'nato', operational: true, runway }]);
    wm.spawnOnRunway(state, runway, { groundAt: () => 0, immediateRelease: true });
    let top = 0;
    let lowest = Infinity;
    for (let t = 0; t < 90 && wm.state.onTakeoffRoll; t += SIM_DT) {
      wm.step(SIM_DT, state, eng, () => 0, false);
      top = Math.max(top, wm.state.aglM);
      if (top > 30) lowest = Math.min(lowest, wm.state.aglM);
    }
    expect(wm.state.onTakeoffRoll, load).toBe(false);
    expect(lowest).toBeGreaterThan(29);

    wm.issueOrder('rtb', eng, true);
    wm.skipAlong(state, eng, false);
    expect(wm.state.landedAt).toBe('BIKF');
    wm.skipAlong(state, eng, true);
    expect(wm.state.landed).toBe(true);
  }
});
