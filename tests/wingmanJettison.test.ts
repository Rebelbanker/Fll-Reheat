import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, WingmanDirector, flatWorld, loadoutEffect, startAirborne, targetDataFromAircraft, trimThrottle,
  type BattleEnvironment, type WingmanWaypoint,
} from '../src/sim';
import { flyWith, wingmanKit } from './wingmanKit';

// A wingman jumped by fighters dumps his external stores and runs (Alex, 2026-12-05).

const ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const weapons = weaponLibrary();
const flat = () => 0;

const ROUTE: WingmanWaypoint[] = [
  { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
  { code: 'IP', label: 'IP', kind: 'ip', x: 60_000, y: 0, altitudeFt: 1500 },
  { code: 'TGT', label: 'TGT', kind: 'target', x: 90_000, y: 0, altitudeFt: 500 },
  { code: 'RTB', label: 'BIKF', kind: 'rtb', x: 0, y: 0, altitudeFt: 3000 },
];

/** A wingman heading east at 1,500 m with the given load, the leader beside him, nothing else in the sky. */
function setup(loadoutId: string, aircraftId = 'tsr2') {
  const spec = aircraftById(aircraftId);
  const world = flatWorld();
  const { effect } = loadoutEffect(spec, loadoutId, weapons);
  const start = { x: 0, y: 0, altitudeMslM: 1_500, headingRad: Math.PI / 2, speedMs: 250, fuelKg: spec.mass.fuelCapacityKg * 0.7, stores: effect };
  const sim = startAirborne(spec, world, { ...start, throttle: trimThrottle(spec, world, start) });
  const eng = new Engagement({
    env: ENV, player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: effect.rcsM2,
    stores: effect.stores, groundAt: flat, playerAircraftId: aircraftId,
  });
  const wm = new WingmanDirector(wingmanKit(aircraftId));
  wm.setLoadout(effect.stores);
  wm.setRoute(ROUTE);
  wm.spawnInFormation(sim.state);
  const calls: string[] = [];
  const fly = (seconds: number) => flyWith(wm, eng, sim.state, seconds, flat, false, (cs) => { for (const c of cs) calls.push(c.text); });
  const count = (weaponId: string) => wm.state.weapons.find((w) => w.weaponId === weaponId)?.count ?? 0;
  return { sim, eng, wm, calls, fly, count };
}

/** A MiG-29 `rangeM` ahead of the wingman, flying toward him or away. */
function addFighter(s: ReturnType<typeof setup>, rangeM: number, toward: boolean) {
  const w = s.wm.state.pos;
  const heading = toward ? -Math.PI / 2 : Math.PI / 2;
  const mig = s.eng.addTarget(
    targetDataFromAircraft(aircraftById('mig-29'), 480),
    { px: w.x + rangeM, py: w.y, headingRad: heading, legM: 60_000, turnRadiusM: 6_000, z: 2_500, right: true }, 0, 'red',
  );
  mig.entity.pos = { x: w.x + rangeM, y: w.y, z: 2_500 };
  mig.entity.vel = { x: toward ? -250 : 250, y: 0, z: 0 };
  mig.fighterAi!.pos = { ...mig.entity.pos };
  mig.fighterAi!.vel = { ...mig.entity.vel };
  return mig;
}

describe('Wingman jettison when jumped', () => {
  it('drops the ALARMs off the pylons, keeps Sidewinders, says so once, and rejoins the leader once clear', () => {
    const s = setup('sead-alarm');
    expect(s.wm.state.agmLeft).toBe(4);
    expect(s.wm.state.order).toBe('fly-route');
    const mig = addFighter(s, 12_000, true);
    s.fly(5);
    expect(s.wm.state.evading).toBe(true);
    expect(s.wm.state.agmLeft).toBe(0);
    expect(s.count('aim-9l')).toBe(2);
    expect(s.calls.filter((c) => c.includes('jettisoning'))).toEqual(['Fighters on me — jettisoning 4 × BAe ALARM Anti-Radiation Missile!']);
    mig.down = true;
    s.fly(25);
    expect(s.wm.state.evading).toBe(false);
    expect(s.wm.state.order).toBe('rejoin');
    expect(s.calls.some((c) => c.includes('rejoining you'))).toBe(true);
  });
});
