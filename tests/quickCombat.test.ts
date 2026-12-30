// "Quick Start · Combat": one fixed, never-saved wartime picture of Iceland.
import { describe, expect, it } from 'vitest';
import {
  computeSovietCapZones, createQuickCombatTheatre, generateMissions,
  generateQuickCombatMissions, isQuickCombatFlight, isQuickCombatMissionId, sovietAirLiveCounts, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { sanitizeChoice } from '../src/mission/mission';
import { resolveAirStartPlace } from '../src/app/worldSetup';
import { LOW_RUN_MIN_M, SKIP_MARGIN_M, chooseSkipArrival } from '../src/mission/skipArrival';
import { resolveNextWaypoint, type WaypointQuery } from '../src/mission/waypoints';
import {
  Engagement, PLAYER, SIM_DT, WeatherSystem, buildCampaignAirTraffic, loadoutEffect, startAirborne, weatherField, weatherPreset,
  type World,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';

const theatre = () => createQuickCombatTheatre();
const sweepOf = (c = theatre()) => generateQuickCombatMissions(c).find((m) => m.kind === 'FIGHTER-SWEEP')!;

describe('combat quick start missions', () => {
  it('offers strikes on ships, airfields, SAMs and ground troops, plus a fighter sweep, under their own ids', () => {
    const c = theatre();
    const missions = generateQuickCombatMissions(c);
    expect(new Set(missions.map((m) => m.kind))).toEqual(new Set(['ANTI-SHIP', 'AIRFIELD-STRIKE', 'SEAD', 'GROUND-ATTACK', 'FIGHTER-SWEEP']));
    expect(new Set(missions.map((m) => m.id)).size).toBe(missions.length);
    const campaignIds = new Set(generateMissions(c).map((m) => m.id));
    for (const m of missions) {
      expect(isQuickCombatMissionId(m.id)).toBe(true);
      expect(campaignIds.has(m.id)).toBe(false);
      expect(sanitizeChoice({ campaign: m.id }).campaign).toBe(m.id);
    }
    for (const m of generateMissions(c)) expect(isQuickCombatMissionId(m.id)).toBe(false);
  });
});

describe('a headless combat quick start sweep', () => {
  it('meets MiG-29s and Su-27s that fly and fight over East Iceland', () => {
    const c = theatre();
    const m = sweepOf(c);
    const tsr2 = aircraftById('tsr2');
    const lib = aircraftLibrary();
    const { effect } = loadoutEffect(tsr2, 'bvr-skyflash', weaponLibrary());
    const flat = { groundHeight: () => 0, groundNormal: () => ({ x: 0, y: 0, z: 1 }), wind: { x: 0, y: 0, z: 0 }, runways: [], isPaved: () => false, elevationM: 0 } as unknown as World;
    const sim = startAirborne(tsr2, flat, { x: m.ipX, y: m.ipY, altitudeMslM: 7600, headingRad: Math.PI / 2, speedMs: 250, fuelKg: 8000, stores: effect });
    const eng = new Engagement({
      env: { los: null, air: weatherField(new WeatherSystem(weatherPreset('fair')!)), sunDir: { x: 0.4, y: -0.4, z: 0.7 } },
      player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores,
      groundAt: () => 0, playerCountermeasures: fitFor(tsr2.countermeasures, 'tsr2'), playerDamage: tsr2.damage,
      playerAircraftId: tsr2.id, playerFuelCapacityKg: tsr2.mass.fuelCapacityKg, hostileWeapons: weaponLibrary(), hostilitiesOpen: true, seed: 7,
    });
    eng.samDefense.enabled = true;
    eng.strike.addGround(spawnCampaignWorldTargets(c, () => 0, groundContent().types));
    for (const f of buildCampaignAirTraffic({
      phase: c.phase, turn: c.turn, hostilitiesOpen: true, objectivePos: { x: m.targetX, y: m.targetY }, eastContested: true, kievAlive: true,
      fleetPos: { x: c.taskForces[0]!.x, y: c.taskForces[0]!.y }, sovietAirheadPos: { x: 381_899, y: 169_465 }, sovietAirheadStage: 'fighter-ops',
      sovietAir: sovietAirLiveCounts(c), sovietCapZones: computeSovietCapZones(c), aircraftLookup: (id) => lib.get(id),
      countermeasureLookup: (ac) => fitFor(ac.countermeasures, ac.id),
    }).filter(isQuickCombatFlight)) eng.addTarget(f.data, f.track, f.s0, f.team);

    const q: WaypointQuery = {
      playerPos: sim.state.pos, homeAirfield: { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 }, groundAt: () => 0, mission: m,
      hostilitiesOpen: true, reconConfirmed: false, groundTargets: eng.strike.ground, airTargets: eng.targets,
      designatedAirId: null, hasAgOrdnance: false, rangeEnabled: false,
    };
    expect(resolveNextWaypoint(q).label).toMatch(/SWEEP · (FULCRUM|FLANKER)/);
    const fighters = eng.targets.filter((t) => t.team === 'red' && (t.data.id === 'mig-29' || t.data.id === 'su-27s'));
    expect(fighters.every((t) => t.fighterAi)).toBe(true);
    const start = fighters.map((t) => ({ ...t.entity.pos }));
    for (let i = 0; i < Math.round(20 / SIM_DT); i++) eng.step(SIM_DT);
    fighters.forEach((t, i) => expect(Math.hypot(t.entity.pos.x - start[i]!.x, t.entity.pos.y - start[i]!.y)).toBeGreaterThan(1000));
    expect(fighters.some((t) => t.fighterAi!.mode === 'intercept' && t.fighterAi!.targetId === PLAYER)).toBe(true);
  }, 60_000);

  it('Shift+N brings the jet back short of the target, outside every missile circle, and not at all when that saves nothing', () => {
    const target = { x: 0, y: 0 };
    const ip = { x: -32_000, y: 0 };
    const missiles = [{ x: 0, y: 0, radiusM: 68_000 }, { x: -90_000, y: 0, radiusM: 24_000 }];
    const q = { target, ip, minM: LOW_RUN_MIN_M, missiles, fighters: [], groundAt: () => 0 };
    const at = chooseSkipArrival({ ...q, from: { x: -350_000, y: 0 } })!;
    for (const m of missiles) expect(Math.hypot(at.x - m.x, at.y - m.y)).toBeGreaterThanOrEqual(m.radiusM + SKIP_MARGIN_M);
    expect(at.targetM).toBeLessThan(130_000);
    expect(chooseSkipArrival({ ...q, from: { x: -80_000, y: 0 } })).toBeNull();
    // The in-flight start near the objective keeps the same distance.
    const start = resolveAirStartPlace(
      { start: 'ip', place: 'keflavik' }, { title: 'x', targetX: 0, targetY: 0, ipX: ip.x, ipY: ip.y }, { x: -40_000, y: 0 }, true, { low: true, missiles, groundAt: () => 0 },
    )!;
    for (const m of missiles) expect(Math.hypot(start.x - m.x, start.y - m.y)).toBeGreaterThanOrEqual(m.radiusM + SKIP_MARGIN_M);
  });
});
