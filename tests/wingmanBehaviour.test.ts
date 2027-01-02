import { describe, expect, it } from 'vitest';
import { routeCombatEvent, type CombatEventRouterContext } from '../src/app/combatEventRouter';
import { ICELAND_BRIDGES } from '../src/campaign/bridgeSites';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { SortieLog } from '../src/mission/debrief';
import {
  Engagement, RadioNet, SIM_DT, WingmanDirector, createFighterAi, evaluateMissileWez, fighterAiSpecFor, flatWorld, heardInSilence, loadoutEffect, makeBridgeTargets, startAirborne,
  stepFighterAi, targetDataFromAircraft, trimThrottle,
  type BattleEnvironment, type GroundTarget, type WingmanWaypoint, type WsoCallout,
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

  it('3. Runs in low at the bridge he was sent to drop, although a bridge belongs to nobody', () => {
    const { sim, eng, wm } = setupFlight('strike-lgb', 0, 0, 100, 0, 250);
    const bridge = makeBridgeTargets([ICELAND_BRIDGES[0]!], () => 0)[0]!;
    eng.strike.addGround([{ ...bridge, uid: 'briefed', pos: { x: 0, y: 32_000, z: 0 } }]);
    wm.setRoute([
      { code: 'IP', label: 'Initial Point', kind: 'ip', x: 0, y: 8_000, altitudeFt: 500 },
      { code: 'TGT', label: 'Bridge', kind: 'target', x: 0, y: 32_000, altitudeFt: 500 },
      { code: 'EGR', label: 'Out', kind: 'egress', x: 15_000, y: 20_000, altitudeFt: 500 },
    ]);
    wm.spawnInFormation(sim.state);
    flyWith(wm, eng, sim.state, 45, () => 0, true);
    expect(wm.state.targetId).toBe('briefed');
    expect(32_000 - wm.state.pos.y).toBeGreaterThan(14_000);
    expect(wm.state.aglM).toBeLessThan(110);
  });

  it('4. Lightnings covering the TSR-2 draw Su-27s after them and come through it', { timeout: 30_000 }, () => {
    const { sim, eng } = setupFlight('strike-lgb', 0, 0, 100, 0, 250);
    const add = (id: string, side: 'blue' | 'red', x: number, y: number, z: number, headingRad: number) => eng.addTarget(
      targetDataFromAircraft(aircraftById(id), 450, id), { px: x, py: y, headingRad, legM: 200_000, turnRadiusM: 6_000, z, right: true },
      100_000, side, side === 'blue' ? { weaponIdOverride: 'aim-9l', escortPlayer: true } : undefined,
    );
    const cover = [0, 900].map((x) => add('lightning-f6', 'blue', x, -1_500, 3_000, 0));
    const flankers = [0, 900].map((x) => add('su-27s', 'red', x, 48_000, 5_000, Math.PI));
    const chased = new Set<string>();
    for (let i = 0; i < 120 / SIM_DT; i++) {
      eng.step(SIM_DT);
      for (const f of flankers) if (cover.some((c) => c.id === f.fighterAi!.targetId)) chased.add(f.id);
    }
    expect(chased.size).toBeGreaterThan(0);
    expect(cover.filter((c) => c.down || c.fall)).toHaveLength(0);
  });

  it('4b. A Lightning says it is hit, the other reports it lost, and both calls are heard under radio silence', () => {
    const { sim, eng } = setupFlight('strike-lgb', 0, 0, 100, 0, 250);
    const [hit, mate] = [3, 4].map((n) => eng.addTarget(
      targetDataFromAircraft(aircraftById('lightning-f6'), 450, `LIGHTNING ${n} (Lightning F.6)`),
      { px: n * 900, py: -1_500, headingRad: 0, legM: 200_000, turnRadiusM: 6_000, z: 3_000, right: true }, 100_000, 'blue', { escortPlayer: true },
    ));
    const net = new RadioNet();
    const heard: string[] = [];
    for (let i = 0; i < 24 / SIM_DT; i++) {
      const t = i * SIM_DT;
      if (i === Math.round(3 / SIM_DT)) hit!.damage!.crippled = { leftS: 600, cause: 'test' };
      if (i === Math.round(8 / SIM_DT)) hit!.damage!.destroyed = true;
      if (i === Math.round(10 / SIM_DT)) mate!.damage!.destroyed = true;
      eng.step(SIM_DT);
      for (const e of eng.events.splice(0)) {
        routeCombatEvent(e, {
          nowMs: t * 1000, simState: sim.state, eng, sound: { clunk() {}, boom() {}, launch() {}, pop() {}, cannon() {}, thump() {} }, hud: { flash() {} },
          crewComms: { emit: (c: WsoCallout) => { if (heardInSilence(c)) net.call(c, t); } }, sortieLog: new SortieLog('Test', '', '', 0),
        } as unknown as CombatEventRouterContext);
      }
      const c = net.next(t, false, () => 3);
      if (c) heard.push(`${c.callsign}: ${c.text}`);
    }
    expect(heard).toEqual(["LIGHTNING 3: I'm badly hit, she won't last.", 'LIGHTNING 4: LIGHTNING 3 is down.', 'LOKI: LIGHTNING 4 is down.']);
  });

  it('5. Phases fighter defensive evasion and IR throttle chops by missile time-to-go (ttgS)', () => {
    const mig29 = aircraftById('mig-29');
    const spec = fighterAiSpecFor('mig-29')!;
    const runPhase = (mslStartY: number) => {
      const ai = createFighterAi({ x: 0, y: 0, z: 4000 }, 0, 280, { x: 0, y: -50_000, z: 0 }, false, spec, mig29);
      let mslY = mslStartY;
      let peakG = 0;
      const dt = 0.05;
      for (let i = 0; i < 30; i++) {
        mslY += 800 * dt;
        stepFighterAi(ai, {
          dt,
          hostilitiesOpen: true,
          playerPos: { x: 0, y: -30_000, z: 4000 },
          playerVel: { x: 0, y: 260, z: 0 },
          playerInReheat: false,
          playerAlive: true,
          hasHostileTarget: true,
          playerRcsM2: 4,
          playerEcmDb: 0,
          carrierPos: null,
          missileThreatClosing: true,
          missileThreatPos: { x: 0, y: mslY, z: 4000 },
          missileThreatVel: { x: 0, y: 800, z: 0 },
          missileThreatIsIr: true,
          missileAlreadyReacted: true,
          hasFlares: true,
          los: null,
          groundAt: () => 0,
          skill: 1.0,
        });
        peakG = Math.max(peakG, ai.lastG);
      }
      return { peakG, power: ai.airframe.power };
    };
    const early = runPhase(-12_000); // > 9 s ttgS -> Phase 1 long-range drag, conserve energy
    const terminal = runPhase(-2_000); // <= 4 s ttgS -> Phase 3 terminal max-G slice + dry throttle chop
    expect(early.power).toBeGreaterThan(0.75);
    expect(terminal.power).toBeLessThan(early.power - 0.15);
    expect(terminal.peakG).toBeGreaterThan(early.peakG + 0.8);
  });

  it('6. Coordinates 2-ship Lightning distraction (lead drags away from TSR-2 while wing flanks silently) and uses DLZ WEZ', () => {
    const lightning = aircraftById('lightning-f6');
    const lSpec = fighterAiSpecFor('lightning-f6')!;
    const lead = createFighterAi({ x: 0, y: 20_000, z: 4500 }, 0, 310, { x: 0, y: 0, z: 4500 }, false, lSpec, lightning);
    const wing = createFighterAi({ x: 1500, y: 19_000, z: 4500 }, 0, 310, { x: 0, y: 0, z: 4500 }, false, lSpec, lightning);
    const baseInp = {
      dt: 0.05,
      hostilitiesOpen: true,
      playerPos: { x: 0, y: 62_000, z: 5000 },
      playerVel: { x: 0, y: -320, z: 0 },
      playerInReheat: false,
      playerAlive: true,
      hasHostileTarget: true,
      playerRcsM2: 6,
      playerEcmDb: 0,
      playerBvrArmed: true,
      playerDogfighter: true,
      carrierPos: null,
      escortAnchorPos: { x: -4_000, y: 10_000, z: 120 },
      escortAnchorVel: { x: 0, y: 260, z: 0 },
      missileThreatClosing: false,
      los: null,
      groundAt: () => 0,
      skill: 1.0,
    };
    for (let i = 0; i < 40; i++) {
      stepFighterAi(lead, { ...baseInp, pairRole: 'lead', spikeFrom: { x: 0, y: 62_000, z: 5000 }, acquired: { visual: false, radar: false, irst: false, memory: true } });
    }
    stepFighterAi(wing, { ...baseInp, pairRole: 'wing', mateDragging: true, mateSpiked: true, acquired: { visual: false, radar: false, irst: false, memory: true } });
    expect(lead.dragS ?? 0).toBeGreaterThan(0);
    // Lead's drag heading steers easterly (+x), away from TSR-2 anchor at x = -4000
    expect(lead.vel.x).toBeGreaterThan(0);
    // Grinder wing holds radar EMCON outside 14 km while lead baits/drags
    expect(wing.radarEmitting).toBe(false);

    const skyflash = weapons.get('skyflash')!;
    const highWez = evaluateMissileWez({
      weaponId: 'skyflash', weaponSpec: skyflash, isSarh: true,
      shooterPos: { x: 0, y: 0, z: 9000 }, shooterVel: { x: 0, y: 310, z: 0 }, shooterFwd: { x: 0, y: 1, z: 0 }, shooterG: 1,
      targetPos: { x: 0, y: 26_000, z: 9000 }, targetVel: { x: 0, y: -290, z: 0 }, targetInReheat: false,
    });
    const chaseWez = evaluateMissileWez({
      weaponId: 'skyflash', weaponSpec: skyflash, isSarh: true,
      shooterPos: { x: 0, y: 0, z: 1000 }, shooterVel: { x: 0, y: 290, z: 0 }, shooterFwd: { x: 0, y: 1, z: 0 }, shooterG: 1,
      targetPos: { x: 0, y: 26_000, z: 1000 }, targetVel: { x: 0, y: 290, z: 0 }, targetInReheat: false,
    });
    expect(highWez.rMaxM).toBeGreaterThan(chaseWez.rMaxM);
  });
});
