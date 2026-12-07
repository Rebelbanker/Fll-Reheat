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

  it('2. Uses Sea Eagle anti-ship standoff strictly on Soviet warships (ignores land vehicles & NATO friendlies)', () => {
    const { sim, eng, wm } = setupFlight('maritime-strike', 0, 0, 600, Math.PI / 2, 260);
    const route: WingmanWaypoint[] = [
      { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
      { code: 'IP', label: 'Sea IP', kind: 'ip', x: 15_000, y: 0, altitudeFt: 300 },
      { code: 'TGT', label: 'Soviet SAG', kind: 'target', x: 60_000, y: 0, altitudeFt: 200 },
      { code: 'EGR', label: 'Egress', kind: 'egress', x: 20_000, y: 20_000, altitudeFt: 500 },
      { code: 'RTB', label: 'BIKF', kind: 'rtb', x: 0, y: 0, altitudeFt: 3000 },
    ];
    wm.setRoute(route);
    wm.spawnInFormation(sim.state);

    const natoHawk = makeGround('ihawk-launcher', 'nato-hawk-1', 25_000, 0, 0);
    const redTruck = makeGround('ural-4320', 'red-truck-1', 35_000, 0, 0);
    const sovietDestroyer = makeGround('ship-sovremenny', 'red-ddg-1', 55_000, 0, 0);
    eng.strike.addGround([natoHawk, redTruck, sovietDestroyer]);

    const initialAgm = wm.state.agmLeft;
    expect(initialAgm).toBe(6);
    expect(wm.state.weapons.some((w) => w.weaponClass === 'ashm')).toBe(true);

    const callouts: string[] = [];
    let launchRangeM: number | null = null;
    // A Sea Eagle cruises just under Mach 1: more than 50 km takes it about three minutes.
    flyWith(wm, eng, sim.state, 200, () => 0, true, (cs) => {
      for (const c of cs) {
        callouts.push(c.text);
        if (c.text.includes('Bruiser') && launchRangeM === null) {
          launchRangeM = Math.hypot(sovietDestroyer.pos.x - wm.state.pos.x, sovietDestroyer.pos.y - wm.state.pos.y);
        }
      }
    });

    // Fired standoff Sea Eagle (Bruiser) from > 20 km at the Soviet destroyer!
    expect(launchRangeM).not.toBeNull();
    expect(launchRangeM!).toBeGreaterThan(20_000);
    expect(launchRangeM!).toBeLessThanOrEqual(55_000);
    expect(wm.state.agmLeft).toBeLessThan(initialAgm);
    expect(callouts.some((t) => t.includes('Bruiser'))).toBe(true);
    // NATO unit & land truck untouched — Sea Eagle never wasted on land trucks or friendlies!
    expect(natoHawk.destroyed).toBe(false);
    expect(redTruck.destroyed).toBe(false);
    // Soviet destroyer hit (burning/withdrawing or sunk, or intercepted by CIWS)
    expect(sovietDestroyer.damage > 0 || sovietDestroyer.destroyed || callouts.some((t) => t.includes('CIWS'))).toBe(true);
  });

  it('3. Uses ALARM SEAD missiles on Soviet SAM/radar emitters and flies close low-level laydown for retarded bombs', () => {
    // 3a: SEAD ALARM targets SAM radar over closer non-emitting armour
    const sead = setupFlight('sead-alarm', 0, 0, 900, Math.PI / 2, 260);
    sead.wm.spawnInFormation(sead.sim.state);
    const tank = makeGround('t-80bv', 'red-t80-1', 12_000, 0, 0);
    const sam = makeGround('sa-11-telar', 'red-sa11-1', 28_000, 0, 0);
    sead.eng.strike.addGround([tank, sam]);
    sead.wm.issueOrder('attack-target', sead.eng, true);
    expect(sead.wm.state.targetId).toBe(sam.uid);

    const seadCalls: string[] = [];
    // 28 km from low level is a long ALARM shot, over a minute in the air.
    flyWith(sead.wm, sead.eng, sead.sim.state, 80, () => 0, true, (cs) => { for (const c of cs) seadCalls.push(c.text); });
    expect(seadCalls.some((t) => t.includes('Magnum'))).toBe(true);
    expect(sam.destroyed).toBe(true);
    expect(tank.destroyed).toBe(false);

    // 3b: Retarded MC-1000 bombs fly all the way in to low-level laydown (< 2.2 km at ~125 m AGL), NOT 15 km magic standoff!
    const lowBomb = setupFlight('low-level', 0, 0, 900, Math.PI / 2, 260);
    lowBomb.wm.spawnInFormation(lowBomb.sim.state);
    const leadTank = makeGround('t-80bv', 'red-t80-lead', 10_000, 0, 0);
    lowBomb.eng.strike.addGround([leadTank]);
    lowBomb.wm.issueOrder('attack-target', lowBomb.eng, true);

    let bombReleaseDistM: number | null = null;
    let bombReleaseAglM: number | null = null;
    flyWith(lowBomb.wm, lowBomb.eng, lowBomb.sim.state, 75, () => 0, true, (cs) => {
      for (const c of cs) {
        if (c.text.includes('Bombs away') && bombReleaseDistM === null) {
          bombReleaseDistM = Math.hypot(leadTank.pos.x - lowBomb.wm.state.pos.x, leadTank.pos.y - lowBomb.wm.state.pos.y);
          bombReleaseAglM = lowBomb.wm.state.aglM;
        }
      }
    });
    expect(bombReleaseDistM).not.toBeNull();
    expect(bombReleaseDistM!).toBeLessThanOrEqual(2_200);
    expect(bombReleaseAglM!).toBeLessThan(240);
    expect(leadTank.destroyed).toBe(true);
  });

  it('4. Under threat from a Soviet MiG-29, TSR-2 wingman refuses to dogfight, drops to ~200 ft TFR, lights full reheat > Mach 1.1, drops chaff/flares, and escapes to resume route', () => {
    // Weapons in the bay: with six Sea Eagles on the pylons the real aeroplane tops out near Mach 1.0 down low.
    const { sim, eng, wm } = setupFlight('low-level', 10_000, 0, 2_200, Math.PI / 2, 240);
    const route: WingmanWaypoint[] = [
      { code: 'DEP', label: 'BIKF', kind: 'home', x: 0, y: 0, altitudeFt: 0 },
      { code: 'IP', label: 'IP', kind: 'ip', x: 35_000, y: 0, altitudeFt: 1500 },
      { code: 'TGT', label: 'TGT', kind: 'target', x: 65_000, y: 0, altitudeFt: 500 },
      { code: 'RTB', label: 'BIKF', kind: 'rtb', x: 0, y: 0, altitudeFt: 3000 },
    ];
    wm.setRoute(route);
    wm.spawnInFormation(sim.state);

    // TSR-2 wingman refuses dogfight orders!
    const refuseReply = wm.issueOrder('engage-air', eng, true);
    expect(refuseReply.toLowerCase()).toContain('cannot turn');
    expect(wm.state.order).toBe('fly-route');

    // Spawn a hostile MiG-29 closing rapidly from ahead at 13 km!
    const migData = targetDataFromAircraft(aircraftById('mig-29'), 420);
    const mig = eng.addTarget(
      migData,
      {
        px: 23_000,
        py: 0,
        headingRad: -Math.PI / 2,
        legM: 25_000,
        turnRadiusM: 4_000,
        z: 3_500,
        right: true,
      },
      0,
      'red',
    );
    mig.entity.pos = { x: 23_000, y: 500, z: 3_500 };
    mig.entity.vel = { x: -240, y: 0, z: 0 };
    mig.fighterAi!.pos = { ...mig.entity.pos };

    const callouts: string[] = [];
    let maxSpeedMs = 0;
    let maxReheat = 0;
    let minAglDuringEscape = Infinity;
    let settledLowAgl = Infinity;
    let evaded = false;
    const dropped = new Set<string>();

    // Phase A: 70 seconds of active threat evasion over rugged Icelandic ridges (turning round, then getting down among them)
    let t = 0;
    flyWith(wm, eng, sim.state, 70, icelandRidges, true, (cs) => {
      t += 0.01;
      for (const c of cs) callouts.push(c.text);
      if (wm.state.evading) evaded = true;
      maxSpeedMs = Math.max(maxSpeedMs, wm.state.speedMs);
      maxReheat = Math.max(maxReheat, wm.state.reheat);
      const g = icelandRidges(wm.state.pos.x, wm.state.pos.y);
      const agl = wm.state.pos.z - g;
      minAglDuringEscape = Math.min(minAglDuringEscape, agl);
      if (t > 30) settledLowAgl = Math.min(settledLowAgl, agl);
      // Decoys burn out, so note them while they are in the air.
      for (const d of eng.b.decoys) if (d.ownerId === 'wingman') dropped.add(d.kind);
    });

    expect(evaded).toBe(true);
    expect(wm.state.tfrActive).toBe(true);
    // Lit full Olympus 320 reheat and blasted past Mach 1.1+ (> 380 m/s) on the deck!
    expect(maxReheat).toBeGreaterThan(0.85);
    expect(maxSpeedMs).toBeGreaterThan(380);
    // Dived down from 2,200 m to TFR low-level deck (~65-160 m AGL) without ever hitting a 500 m ridge!
    expect(settledLowAgl).toBeLessThan(180);
    expect(minAglDuringEscape).toBeGreaterThanOrEqual(40);
    // Dispensed real physical chaff & flare decoys into the battlespace!
    expect(dropped.has('chaff')).toBe(true);
    expect(dropped.has('flare')).toBe(true);
    expect(callouts.some((t) => t.includes('200 ft TFR'))).toBe(true);

    // Phase B: Once the MiG-29 falls > 35 km behind, TSR-2 exits evasion, pulls out of reheat, and resumes its route!
    mig.entity.pos = { x: 95_000, y: 40_000, z: 5_000 };
    mig.fighterAi!.pos = { ...mig.entity.pos };
    flyWith(wm, eng, sim.state, 15, icelandRidges, true, (cs) => { for (const c of cs) callouts.push(c.text); });
    expect(wm.state.evading).toBe(false);
    expect(wm.state.reheat).toBeLessThan(0.25);
    expect(wm.state.order).toBe('fly-route');
    expect(callouts.some((t) => t.includes('Clear of bandit'))).toBe(true);
  });

  it('5. Snaps an opportunistic defensive AIM-9L on the way through if a Soviet fighter crosses inside forward cone during escape', () => {
    const { sim, eng, wm } = setupFlight('maritime-strike', 0, 0, 500, 0, 320);
    wm.spawnInFormation(sim.state);
    const migData = targetDataFromAircraft(aircraftById('mig-23mld'), 400);
    const mig = eng.addTarget(
      migData,
      { px: 0, py: 3_000, headingRad: Math.PI, legM: 15_000, turnRadiusM: 3_000, z: 600, right: true },
      0,
      'red',
    );
    // Place fighter 3.2 km directly ahead of wingman's nose (heading 0 = +Y)
    mig.entity.pos = { x: wm.state.pos.x + 200, y: wm.state.pos.y + 3_200, z: wm.state.pos.z + 80 };
    mig.entity.vel = { x: 0, y: -220, z: 0 };
    mig.fighterAi!.pos = { ...mig.entity.pos };

    const aamBefore = wm.state.aamLeft;
    expect(aamBefore).toBe(2);

    const callouts: string[] = [];
    flyWith(wm, eng, sim.state, 2, () => 0, true, (cs) => { for (const c of cs) callouts.push(c.text); });

    expect(wm.state.aamLeft).toBe(aamBefore - 1);
    expect(callouts.some((t) => t.includes('Fox Two'))).toBe(true);
    // Continues escaping at high speed — does NOT lock into an air-to-air dogfight!
    expect(wm.state.evading).toBe(true);
    expect(wm.state.targetKind).not.toBe('air');
  });
});
