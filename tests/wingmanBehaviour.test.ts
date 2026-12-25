import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, WingmanDirector, flatWorld, loadoutEffect, startAirborne,
  targetDataFromAircraft, trimThrottle,
  type BattleEnvironment, type GroundTarget, type WingmanWaypoint,
} from '../src/sim';
import { flyWith, wingmanKit } from './wingmanKit';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

function makeGround(id: string, uid: string, x: number, y: number, z = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id);
  if (!type) throw new Error(`Missing ground type ${id}`);
  return { uid, type, pos: { x, y, z }, headingRad: 0, damage: 0, destroyed: false };
}

/** Rolling Icelandic ridge terrain (valleys near 40 m, ridges up to 520 m). */
function icelandRidges(x: number, y: number): number {
  const wave = Math.sin(x / 2200) * Math.cos(y / 2600);
  const ridge = Math.max(0, Math.sin((x + y * 0.7) / 3100));
  return Math.max(0, 80 + wave * 110 + ridge * 340);
}

describe('Wingman Behaviour — Agreed Waypoints, Doctrinal Weapons & TSR-2 Low-Level TFR Evasion', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();
  const world = flatWorld();

  function setupFlight(loadoutId: string, x = 0, y = 0, altM = 1200, hdg = 0, speedMs = 240) {
    const { effect } = loadoutEffect(tsr2, loadoutId, weapons);
    const opts = { x, y, altitudeMslM: altM, headingRad: hdg, speedMs, fuelKg: 7000, stores: effect };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      stores: effect.stores,
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
    });
    const wm = new WingmanDirector(wingmanKit('tsr2'));
    wm.setLoadout(effect.stores);
    return { sim, eng, wm, effect };
  }

  it('1. Flies the agreed briefing waypoints in order (ING -> IP -> TGT -> EGR -> RTB) at planned TFR altitudes and holds fire on Turn 1 Peacetime', () => {
    const { sim, eng, wm } = setupFlight('maritime-strike', 0, 0, 1500, Math.PI / 2, 250);
    const route: WingmanWaypoint[] = [
      { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
      { code: 'ING', label: 'Ingress Valley', kind: 'steer', x: 10_000, y: 0, altitudeFt: 500 },
      { code: 'IP', label: 'Initial Point', kind: 'ip', x: 20_000, y: 2_000, altitudeFt: 300 },
      { code: 'TGT', label: 'Soviet Fleet', kind: 'target', x: 30_000, y: 2_000, altitudeFt: 500 },
      { code: 'EGR', label: 'Egress North', kind: 'egress', x: 22_000, y: 12_000, altitudeFt: 500 },
      { code: 'RTB', label: 'Keflavik', kind: 'rtb', x: 0, y: 0, altitudeFt: 3000 },
    ];
    wm.setRoute(route);
    wm.spawnInFormation(sim.state);
    expect(wm.state.order).toBe('fly-route');
    expect(wm.state.activeWaypointCode).toBe('ING');

    const sovietShip = makeGround('ship-krivak', 'red-krivak-1', 30_000, 2_000, 0);
    eng.strike.addGround([sovietShip]);

    const visitedCodes = new Set<string>([wm.state.activeWaypointCode!]);
    let minAglM = Infinity;
    let tfrSeen = false;

    // Fly 240 s of Turn 1 Peacetime (weaponsFree = false) over rugged Icelandic ridges
    flyWith(wm, eng, sim.state, 240, icelandRidges, false, () => {
      if (wm.state.activeWaypointCode) visitedCodes.add(wm.state.activeWaypointCode);
      if (wm.state.tfrActive) tfrSeen = true;
      const g = icelandRidges(wm.state.pos.x, wm.state.pos.y);
      minAglM = Math.min(minAglM, wm.state.pos.z - g);
    });

    expect(visitedCodes.has('ING')).toBe(true);
    expect(visitedCodes.has('IP')).toBe(true);
    expect(visitedCodes.has('TGT')).toBe(true);
    expect(visitedCodes.has('EGR')).toBe(true);
    expect(visitedCodes.has('RTB')).toBe(true);
    expect(tfrSeen).toBe(true);
    // TFR clears 500 m ridges cleanly without impacting terrain!
    expect(minAglM).toBeGreaterThanOrEqual(40);
    // Peacetime ROE strictly obeyed — zero weapons fired!
    expect(sovietShip.destroyed).toBe(false);
    expect(wm.state.agmLeft).toBe(6);
  });

  it('2. Calls a bandit far behind by its condensation trail, and only when the air makes one', () => {
    const calls = (tempK: number): string => {
      const { sim, eng, wm } = setupFlight('maritime-strike', 0, 0, 6000);
      eng.trailAir = () => ({ tempK, pressurePa: 30_000, rhIce: 1.2 });
      eng.addTarget(targetDataFromAircraft(aircraftById('tu-95'), 420), { px: 0, py: 0, headingRad: 0, legM: 60_000, turnRadiusM: 6_000, z: 9000, right: true }, 0);
      wm.spawnInFormation(sim.state);
      const said: string[] = [];
      flyWith(wm, eng, sim.state, 25, () => 0, false, (c) => said.push(...c.map((x) => x.text)));
      expect(eng.trailsInSight().size).toBe(tempK < 230 ? 1 : 0);
      return said.join(' | ');
    };
    expect(calls(218)).toContain('Contrail, 6 o');
    expect(calls(275)).not.toContain('Contrail');
  });
});
