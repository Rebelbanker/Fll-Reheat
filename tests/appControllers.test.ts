import { describe, expect, it, vi } from 'vitest';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { targetLibrary } from '../src/data/targets';
import { weaponLibrary } from '../src/data/weapons';
import { SortieLog } from '../src/mission/debrief';
import { buildLoadoutCards, buildTargetCards, resolveAirStartPlace, worldInfoFor } from '../src/app/worldSetup';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { formatBurstWords, routeCombatEvent } from '../src/app/combatEventRouter';
import { Engagement, PLAYER, flatWorld, resolveLoadout, startAirborne, trimThrottle } from '../src/sim';

describe('src/app/ controllers — unit-testable orchestration layer', () => {
  it('worldSetup builds practice target cards, loadout cards & resolves 15 NM IP ingress spawns', () => {
    const tCards = buildTargetCards(targetLibrary());
    expect(tCards[0]!.value).toBe('none');
    expect(tCards.some((c) => c.value.startsWith('tu-95@'))).toBe(true);
    expect(tCards.some((c) => c.value.startsWith('yak-38@'))).toBe(true);

    const lCards = buildLoadoutCards(aircraftLibrary(), weaponLibrary(), 'tsr2');
    expect(lCards.length).toBeGreaterThan(2);

    const ipSpawn = resolveAirStartPlace(
      { start: 'ip', place: 'keflavik' },
      { title: 'Strike Kiev', targetX: 460_000, targetY: 120_000, ipX: 410_000, ipY: 120_000 },
      { x: 0, y: 0 },
      true,
    );
    expect(ipSpawn).not.toBeNull();
    expect(Math.hypot(ipSpawn!.x - 460_000, ipSpawn!.y - 120_000)).toBeCloseTo(15 * 1852, 0);
    expect(ipSpawn!.headingDeg).toBeCloseTo(90, 1);

    const info = worldInfoFor(null);
    expect(info.placeAvailable('keflavik')).toBe(true);
    expect(info.airfieldAvailable?.('BIKF')).toBe(true);
  });

  it('debriefCollector accurately counts persistent air/ground kills & Keflavik depot ordnance expenditure', () => {
    const tsr2 = aircraftById('tsr2');
    const weapons = weaponLibrary();
    const initial = resolveLoadout(tsr2.loadouts![0]!, tsr2.stations!, weapons);
    const remaining = initial.slice(2); // 2 weapons fired

    const report = collectCampaignSortieReport({
      mission: { id: 'm-test', kind: 'ANTI-SHIP' },
      simState: { crashed: null, pos: { x: 0, y: 0, z: 52 }, data: { weightOnWheels: true } as never },
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: true,
      airKillsCount: 1,
      groundTargets: [
        { uid: 'ship-1', type: { id: 'ship-kiev', kind: 'ship', name: 'Kiev', sizeM: [273, 50, 40], burns: true } as never, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 1, destroyed: true },
        { uid: 'ship-2', type: { id: 'ship-kirov', kind: 'ship', name: 'Kirov', sizeM: [252, 28, 35], burns: true } as never, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0.4, destroyed: false, burning: true },
      ],
      airTargets: [
        { id: 'yak-1', team: 'red', data: { id: 'yak-38', name: 'FORGER 1' }, down: true } as never,
      ],
      initialStores: initial,
      remainingStores: remaining,
      friendlyLandingFields: [],
    });

    expect(report.destroyedUids).toEqual(['ship-1']);
    expect(report.damagedUnits).toEqual([{ uid: 'ship-2', damage: 0.4, burning: true }]);
    expect(report.destroyedAirIds).toEqual(['yak-38']);
    expect(report.playerCrashed).toBe(false);
    expect(report.landedAtAirfield).toBe('BIKF');
    const totalExpended = Object.values(report.expendedWeapons ?? {}).reduce((a, b) => a + b, 0);
    expect(totalExpended).toBe(2);
  });

  it('combatEventRouter routes launches, enemy Fox One/Two warnings, kills, and SAM hits cleanly', () => {
    const tsr2 = aircraftById('tsr2');
    const world = flatWorld();
    const opts = { x: 0, y: 0, altitudeMslM: 2000, headingRad: 0, speedMs: 240, fuelKg: 5000 };
    const sim = startAirborne(tsr2, world, { ...opts, throttle: trimThrottle(tsr2, world, opts) });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
    });
    const sound = { clunk: vi.fn(), boom: vi.fn(), launch: vi.fn(), pop: vi.fn(), cannon: vi.fn(), thump: vi.fn() };
    const hud = { flash: vi.fn() };
    const crewComms = { emit: vi.fn() };
    const radioChatter = { notifyNatoSamLaunch: vi.fn(), notifyNatoSamHit: vi.fn() };
    const sortieLog = new SortieLog('tsr2', 'TSR-2', 'anti-ship', 5000);
    let airKills = 0;
    let breakupReason = '';
    let gunWarned = false;
    const impulse = vi.fn();

    const ctx = {
      nowMs: 1000, simState: sim.state, eng, wsoCallsign: 'WSO', groundOrSea: () => 10,
      sound, hud, crewComms, radioChatter, sortieLog,
      addCockpitImpulse: impulse,
      onPlayerAirKill: () => { airKills++; },
      onPlayerMidAirBreakup: (r: string) => { breakupReason = r; },
      getGunWarned: () => gunWarned,
      setGunWarned: () => { gunWarned = true; },
    };

    routeCombatEvent({ kind: 'enemyMissileLaunch', time: 10, missileId: 'm1', shooterId: 's1', shooterName: 'FULCRUM 1', weapon: 'R-27R', pos: { x: 5000, y: 0, z: 2000 } }, ctx);
    // The launch itself is silent: the warning comes when the crew would know of it.
    expect(sound.launch).not.toHaveBeenCalled();
    expect(hud.flash).not.toHaveBeenCalled();
    routeCombatEvent({ kind: 'crewWarned', time: 11, missileId: 'm1', source: 'aam', guidance: 'radar', shooterName: 'FULCRUM 1', weapon: 'R-27R', pos: { x: 5000, y: 0, z: 2000 } }, ctx);
    expect(sound.launch).toHaveBeenCalledTimes(1);
    expect(hud.flash.mock.calls[0]![0]).toContain('FOX ONE');
    expect(hud.flash.mock.calls[0]![0]).toContain('NOTCH, CHAFF');

    routeCombatEvent({ kind: 'kill', time: 20, targetId: 'yak-1', targetName: 'FORGER 1', cause: 'AIM-9L' }, ctx);
    expect(airKills).toBe(1);

    routeCombatEvent({ kind: 'kill', time: 30, targetId: PLAYER, targetName: 'TSR-2', cause: 'SA-11' }, ctx);
    expect(breakupReason).toBe('Shot down: SA-11');
    expect(sound.boom).toHaveBeenCalledWith(0);

    const words = formatBurstWords({
      kind: 'burst', time: 12, missileId: 'm2', pos: { x: 0, y: 0, z: 0 }, targetId: 't1', targetName: 'Bear',
      missM: 3.2, direct: false, hits: [{ partId: 'e1', name: 'engine 1', points: 90, fragments: 4, destroyedNow: true, fireNow: true }], killed: true, cause: 'fire',
    });
    expect(words).toContain('burst 3 m from the Bear');
    expect(words).toContain('engine 1 destroyed (fire)');
  });

  it('routeCombatEvent never warns player for 100 km AI-vs-AI missile launches or Su-27 "tail gunner" bursts', () => {
    const tsr2 = aircraftById('tsr2');
    const world = flatWorld();
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 240, throttle: 0.7 });
    const eng = new Engagement({
      env: { air: null, sunDir: { x: 0.2, y: 0.5, z: 0.8 }, los: null },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
    });
    const sound = { clunk: vi.fn(), boom: vi.fn(), launch: vi.fn(), pop: vi.fn(), cannon: vi.fn(), thump: vi.fn() };
    const hud = { flash: vi.fn() };
    const crewComms = { emit: vi.fn() };
    const radioChatter = { notifyNatoSamLaunch: vi.fn(), notifyNatoSamHit: vi.fn() };
    const sortieLog = new SortieLog('tsr2', 'TSR-2', 'anti-ship', 5000);
    let airKills = 0;
    let gunWarned = false;

    const ctx = {
      nowMs: 2000, simState: sim.state, eng, wsoCallsign: 'WSO', groundOrSea: () => 10,
      sound, hud, crewComms, radioChatter, sortieLog,
      addCockpitImpulse: vi.fn(),
      onPlayerAirKill: () => { airKills++; },
      onPlayerMidAirBreakup: vi.fn(),
      getGunWarned: () => gunWarned,
      setGunWarned: () => { gunWarned = true; },
    };

    // 1. MiG-29 100 km away fires R-27R at a friendly AI Lightning (NOT player) -> zero player alerts!
    routeCombatEvent({
      kind: 'enemyMissileLaunch', time: 10, missileId: 'm-far', shooterId: 'mig-1', shooterName: 'MiG-29 Fulcrum',
      targetId: 'lightning-1', weapon: 'R-27R Alamo', pos: { x: 100_000, y: 0, z: 4000 },
    }, ctx);
    expect(sound.launch).not.toHaveBeenCalled();
    expect(crewComms.emit).not.toHaveBeenCalled();
    expect(hud.flash).not.toHaveBeenCalled();

    // 2. Su-27 fires nose cannon at an AI target -> zero gun warning or "tail gunner" message!
    routeCombatEvent({
      kind: 'gunBurst', time: 11, shooterId: 'su27-1', shooterName: 'Su-27S Flanker',
      targetId: 'lightning-1', isTailGun: false, durS: 0.55, pos: { x: 80_000, y: 0, z: 4000 },
    }, ctx);
    expect(sound.cannon).not.toHaveBeenCalled();
    expect(hud.flash).not.toHaveBeenCalled();
    expect(gunWarned).toBe(false);

    // 3. Su-27 fires nose cannon at PLAYER at close range -> warns "nose cannon", NEVER "tail gunner"!
    routeCombatEvent({
      kind: 'gunBurst', time: 12, shooterId: 'su27-1', shooterName: 'Su-27S Flanker',
      targetId: PLAYER, isTailGun: false, durS: 0.55, pos: { x: 800, y: 0, z: 3000 },
    }, ctx);
    expect(hud.flash).toHaveBeenCalledTimes(1);
    expect(hud.flash.mock.calls[0]![0]).toContain('nose cannon');
    expect(hud.flash.mock.calls[0]![0]).not.toContain('tail gunner');

    // 4. Distant AI escort missile miss & AI escort kill (byPlayer: false) -> neither flashes miss nor credits player kill!
    routeCombatEvent({ kind: 'miss', time: 15, missileId: 'ai-m', pos: { x: 90_000, y: 0, z: 4000 }, reason: 'ran out of time', closestM: 500, fooledBy: null, byPlayer: false }, ctx);
    routeCombatEvent({ kind: 'kill', time: 16, targetId: 'mig-2', targetName: 'MiG-29', cause: 'AIM-9L', byPlayer: false }, ctx);
    expect(hud.flash).toHaveBeenCalledTimes(1);
    expect(airKills).toBe(0);
  });
});
