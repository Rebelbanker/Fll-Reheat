import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, WingmanDirector, addCrater, flatWorld, isCut, loadoutEffect, repairHours, runwayFrame, runwayState, startAirborne,
  type GroundTarget,
} from '../src/sim';
import { flyWith, wingmanKit } from './wingmanKit';

describe('Runway strikes (ADR-080)', () => {
  const field = airfieldById('BIEG')!;
  const spec = field.runways[0]!;
  const f = runwayFrame(spec);
  const at = (along: number, across = 0) => ({ x: f.x0 + f.ux * along + f.uy * across, y: f.y0 + f.uy * along - f.ux * across });

  it('is shut only while no strip long enough is clear, and engineers mend only the quickest one', () => {
    const hole = (along: number, across = 0) => { const p = at(along, across); return [p.x, p.y] as const; };
    const r = runwayState(spec);
    addCrater(r, ...hole(200), 'bomb');
    expect(isCut(r)).toBe(false); // near one end: plenty left
    addCrater(r, ...hole(f.length / 2), 'bomb');
    expect(isCut(r)).toBe(true);
    const one = repairHours(r);
    for (const c of [-14, 14]) addCrater(r, ...hole(f.length / 2, c), 'bomb');
    expect(repairHours(r)).toBeGreaterThanOrEqual(one);
    expect(repairHours(r)).toBeLessThan(12);
  });

  it('a wingman with JP233 lines up low along the runway and shuts it for longer than one bomb hole', () => {
    const tsr2 = aircraftById('tsr2');
    const weapons = weaponLibrary();
    const { effect } = loadoutEffect(tsr2, 'runway-jp233', weapons);
    const from = at(-22_000, 6_000);
    const sim = startAirborne(tsr2, flatWorld(), { ...from, altitudeMslM: 400, headingRad: f.heading, speedMs: 250, fuelKg: 7000, stores: effect, throttle: 0.7 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: sim.state, playerSignatures: null, playerStoresRcsM2: 1, stores: [],
      groundAt: () => 0, playerAircraftId: 'tsr2', hostileWeapons: weapons,
    });
    eng.strike.runways = [spec];
    const mid = at(f.length / 2);
    const target: GroundTarget = { uid: 'rwy', type: groundContent().types.find((t) => t.id === 'runway')!, pos: { ...mid, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([target]);
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(effect.stores);
    wm.setRoute([
      { code: 'IP', label: 'IP', kind: 'ip', ...at(-9_000), altitudeFt: 300 },
      { code: 'TGT', label: 'Runway', kind: 'target', ...mid, altitudeFt: 300 },
      { code: 'RTB', label: 'Home', kind: 'rtb', ...at(60_000), altitudeFt: 3000 },
    ]);
    wm.spawnInFormation(sim.state);
    flyWith(wm, eng, sim.state, 160, () => 0, true, (c) => { if (process.env.TRACE) for (const x of c) console.log(x.text, wm.state.pos, (wm as any).attackPhase); });
    const r = eng.strike.ground.find((g) => g.uid === 'rwy')!;
    if (process.env.TRACE) console.log(r.runway!.craters.map((c) => `${c.along.toFixed(0)},${c.across.toFixed(0)}`).join(' '), wm.state.pos, repairHours(r.runway!));
    expect(r.destroyed).toBe(true);
    expect(repairHours(r.runway!)).toBeGreaterThan(6);
    expect(wm.state.alive).toBe(true);
  });
});
