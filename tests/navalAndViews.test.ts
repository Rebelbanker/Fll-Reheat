import { describe, expect, it } from 'vitest';
import {
  EjectionSequence, NAVAL_GUN_PROFILES, NavalGunSystem, attitudeFromEuler,
  type GroundTarget,
} from '../src/sim';
import { groundContent } from '../src/data/ground';
import { buildWaypointRoute, resolveActiveWaypoint } from '../src/mission/waypoints';
import { SortieLog, formatMissionTime, gradeLanding } from '../src/mission/debrief';
import type { GeneratedMission } from '../src/campaign/engine';

describe('realistic 1986 Soviet naval gunfire, ejection, manual waypoints & sortie debrief', () => {
  it('defines historically researched 1986 gun/CIWS profiles for all 16 ship classes in content/ground/targets.json', () => {
    const shipTypes = groundContent().types.filter((t) => t.kind === 'ship');
    expect(shipTypes.length).toBe(16);
    for (const s of shipTypes) {
      expect(NAVAL_GUN_PROFILES[s.id], `Missing naval gun profile for ${s.id}`).toBeDefined();
    }
    // Historical spot checks (1986 Northern Fleet configurations)
    expect(NAVAL_GUN_PROFILES['ship-kirov']!.batteries.map((b) => `${b.mounts}x${b.weapon}`)).toEqual(['2xAK-100', '8xAK-630']);
    expect(NAVAL_GUN_PROFILES['ship-slava']!.batteries.map((b) => `${b.mounts}x${b.weapon}`)).toEqual(['1xAK-130', '6xAK-630']);
    expect(NAVAL_GUN_PROFILES['ship-sverdlov']!.batteries.map((b) => `${b.mounts}x${b.weapon}`)).toEqual(['6xSM-5-1', '16xV-11']);
    expect(NAVAL_GUN_PROFILES['ship-krivak']!.batteries.map((b) => `${b.mounts}x${b.weapon}`)).toEqual(['2xAK-726']);
    expect(NAVAL_GUN_PROFILES['ship-chilikin']!.batteries).toHaveLength(0);
    expect(NAVAL_GUN_PROFILES['ship-roro']!.batteries).toHaveLength(0);
  });

  it('holds naval gunfire during peacetime recon (hostilitiesOpen=false) and opens fire in combat', () => {
    const kirovType = groundContent().types.find((t) => t.id === 'ship-kirov')!;
    const ship: GroundTarget = {
      uid: 'kug-kirov',
      type: kirovType,
      pos: { x: 0, y: 0, z: 0 },
      headingRad: 0,
      damage: 0,
      destroyed: false,
    };
    const player = { pos: { x: 0, y: 2400, z: 450 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true };

    const peaceSys = new NavalGunSystem();
    let peaceShots = 0;
    for (let i = 0; i < 300; i++) {
      peaceShots += peaceSys.step(0.02, [ship], player, [], false).newShots;
    }
    expect(peaceShots).toBe(0);

    const warSys = new NavalGunSystem();
    let warShots = 0;
    let warBursts = 0;
    for (let i = 0; i < 1_100; i++) { // 22 s: past the guns' reaction times
      const out = warSys.step(0.02, [ship], player, [], true);
      warShots += out.newShots;
      warBursts += out.newBursts;
    }
    expect(warShots).toBeGreaterThan(15);
    expect(warBursts).toBeGreaterThan(0);
  });

  it('runs Martin-Baker ejection through rocket, parachute descent, touchdown, and clean missionEnd (no survival loop)', () => {
    const ej = new EjectionSequence();
    const flat = () => 0;
    expect(ej.active).toBe(false);
    const ok = ej.trigger({ x: 1000, y: 2000, z: 120 }, { x: 180, y: 0, z: 0 }, attitudeFromEuler(Math.PI / 2, 0, 0), flat);
    expect(ok).toBe(true);
    expect(ej.state.phase).toBe('rocket');

    let sawChute = false;
    let sawLanded = false;
    for (let i = 0; i < 6000 && !ej.state.missionEnd; i++) {
      ej.step(0.02, flat);
      if (ej.state.phase === 'chute') sawChute = true;
      if (ej.state.phase === 'landed') sawLanded = true;
    }
    expect(sawChute).toBe(true);
    expect(sawLanded).toBe(true);
    expect(ej.state.missionEnd).toBe(true);
    expect(ej.state.pos.z).toBeLessThanOrEqual(2);
  });

  it('builds a full ordered mission route and honors manual waypoint cycling while preserving auto-advance', () => {
    const kirovType = groundContent().types.find((t) => t.id === 'ship-kirov')!;
    const mission: GeneratedMission = {
      id: 'm1',
      turn: 2,
      kind: 'ANTI-SHIP',
      title: 'Strike Northern Fleet',
      summary: 'Anti-ship strike on KUG Kirov',
      briefing: 'Strike Kirov',
      aircraft: 'tsr2',
      recommendedLoadout: 'seaeagle',
      homeAirfield: 'BIKF',
      weather: 'overcast',
      timeOfDay: 'morning',
      targetName: 'KUG Kirov',
      targetX: 90_000,
      targetY: 0,
      ipX: 62_000,
      ipY: 0,
      transitAltFt: 9500,
      focusId: 'kug-kirov',
    };
    const q = {
      playerPos: { x: 0, y: 0, z: 1000 },
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0 },
      groundAt: () => 0,
      mission,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: [{
        uid: 'kug-kirov',
        type: kirovType,
        pos: { x: 90_000, y: 0, z: 0 },
        headingRad: 0,
        damage: 0,
        destroyed: false,
      }],
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: true,
      rangeEnabled: false,
    };
    const alts = [{ id: 'BIRK', name: 'Reykjavik', x: 35_000, y: 12_000 }];
    const route = buildWaypointRoute(q, alts);
    expect(route.map((w) => w.code)).toEqual(['IP', 'TGT', 'RTB', 'ALT']);
    // Auto mode picks TGT (Soviet Flagship)
    const autoWp = resolveActiveWaypoint(q, null, alts);
    expect(autoWp.code).toBe('TGT');
    expect(autoWp.index).toBe(2);
    // Manual cycling selects RTB (index 2 -> WP 3/4) or Diversion (index 3 -> WP 4/4)
    expect(resolveActiveWaypoint(q, 2, alts).code).toBe('RTB');
    expect(resolveActiveWaypoint(q, 3, alts).code).toBe('ALT');
  });

  it('records detailed sortie debrief stats, accuracy, landing grade, and chronological timeline', () => {
    expect(formatMissionTime(0)).toBe('T+00:00');
    expect(formatMissionTime(125)).toBe('T+02:05');
    expect(gradeLanding(120)).toBe('GREASER');
    expect(gradeLanding(280)).toBe('GOOD');
    expect(gradeLanding(480)).toBe('FIRM');
    expect(gradeLanding(720)).toBe('HARD');

    const log = new SortieLog('BAC TSR-2 GR.2', 'Anti-Ship Strike', 'ANTI-SHIP: Kirov', 10_000);
    log.sampleFlight(540);
    log.recordMissileFired(60, 'BAe Sea Eagle');
    log.recordMissileFired(64, 'BAe Sea Eagle');
    log.recordPlayerKill(112, 'naval', 'Kirov-class Battlecruiser', 'Sea Eagle');
    log.recordWingmanKill(130, 'VULCAN 2', 'Sovremenny Destroyer');
    log.recordTouchdown(420, 155, 142, 'Keflavik (BIKF)');

    const stats = log.finalize(440, 3500, 'landed', false);
    expect(stats.playerNavalKills).toBe(1);
    expect(stats.wingmanKills).toBe(1);
    expect(stats.missilesFired).toBe(2);
    expect(stats.accuracyPct).toBe(50);
    expect(stats.landingGrade).toBe('GREASER');
    expect(stats.fuelRemainingPct).toBe(35);
    expect(stats.timeline.length).toBeGreaterThanOrEqual(6);
    expect(stats.timeline[0]!.tag).toBe('LAUNCH');
    expect(stats.timeline[stats.timeline.length - 1]!.tag).toBe('LANDING');
  });

  it('uses swept-segment physical hitboxes for naval AAA/CIWS (no 13m/26m phantom hits and zero tunneling at 890 m/s)', () => {
    const guns = new NavalGunSystem();
    const player = { pos: { x: 0, y: 0, z: 500 }, vel: { x: 0, y: 0, z: 0 }, nz: 1, alive: true };

    // 1. 30mm AK-630 round passing 9 m lateral from player: MUST miss (physical radius is 5.5 m, not old 13 m!)
    guns.projectiles.push({
      id: 1, shipUid: 'ship-1', weapon: 'AK-630', kind: 'ciws', caliberMm: 30,
      pos: { x: 9, y: -10, z: 500 }, vel: { x: 0, y: 890, z: 0 },
      ageS: 0.5, maxLifeS: 3, flakRadiusM: 0, damagePoints: 8,
    });
    const missOut = guns.step(0.02, [], player, [], false);
    expect(missOut.playerHits).toHaveLength(0);

    // 2. 30mm AK-630 round flying straight through player at 890 m/s (moves 17.8 m in one 0.02 s step!):
    //    Starts at y = -9 m and ends at y = +8.8 m -> swept segment catches the 3.5 m lateral pass with zero tunneling!
    guns.projectiles.push({
      id: 2, shipUid: 'ship-1', weapon: 'AK-630', kind: 'ciws', caliberMm: 30,
      pos: { x: 3.5, y: -9, z: 500 }, vel: { x: 0, y: 890, z: 0 },
      ageS: 0.5, maxLifeS: 3, flakRadiusM: 0, damagePoints: 8,
    });
    const hitOut = guns.step(0.02, [], player, [], false);
    expect(hitOut.playerHits).toHaveLength(1);

    // 3. 30mm AK-630 round passing 4 m off a falling bomb: MUST miss (2.0 m physical contact radius, not old 26 m!)
    const bomb = { id: 'bomb:b1', pos: { x: 0, y: 0, z: 300 }, vel: { x: 0, y: 0, z: -80 } };
    guns.projectiles.push({
      id: 3, shipUid: 'ship-1', weapon: 'AK-630', kind: 'ciws', caliberMm: 30,
      pos: { x: 4, y: -9, z: 300 }, vel: { x: 0, y: 890, z: 0 },
      ageS: 0.5, maxLifeS: 3, flakRadiusM: 0, damagePoints: 8, targetOrdnanceId: 'bomb:b1',
    });
    const bombMiss = guns.step(0.02, [], { ...player, alive: false }, [bomb], false);
    expect(bombMiss.interceptedOrdnanceIds).toHaveLength(0);

    // 4. Direct pass (1.2 m lateral) hits the bomb via swept segment!
    guns.projectiles.push({
      id: 4, shipUid: 'ship-1', weapon: 'AK-630', kind: 'ciws', caliberMm: 30,
      pos: { x: 1.2, y: -9, z: 300 }, vel: { x: 0, y: 890, z: 0 },
      ageS: 0.5, maxLifeS: 3, flakRadiusM: 0, damagePoints: 8, targetOrdnanceId: 'bomb:b1',
    });
    const bombHit = guns.step(0.02, [], { ...player, alive: false }, [bomb], false);
    expect(bombHit.interceptedOrdnanceIds).toEqual(['bomb:b1']);
  });
});
