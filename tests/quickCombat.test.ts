// "Quick Start · Combat": one fixed, never-saved wartime picture of Iceland.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  QUICK_COMBAT_FRONT_X_M, buildStrikePackage, computeSovietCapZones, createQuickCombatTheatre, generateMissions,
  generateQuickCombatMissions, isQuickCombatFlight, isQuickCombatMissionId, sovietAirLiveCounts, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { buildBriefingDossier } from '../src/campaign/narrative';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { recommendedLoadoutForAircraft, sanitizeChoice, type LoadoutCard } from '../src/mission/mission';
import { buildDefaultMissionRoute } from '../src/mission/routePlan';
import { buildWaypointRoute, resolveNextWaypoint, type WaypointQuery } from '../src/mission/waypoints';
import {
  Engagement, PLAYER, SIM_DT, WeatherSystem, buildCampaignAirTraffic, loadoutEffect, startAirborne, weatherField, weatherPreset,
  type CombatTarget, type World,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';

const theatre = () => createQuickCombatTheatre();
const sweepOf = (c = theatre()) => generateQuickCombatMissions(c).find((m) => m.kind === 'FIGHTER-SWEEP')!;

describe('the combat quick start battlefield', () => {
  it('has the Soviet fleet at sea, with Kiev flying', () => {
    const c = theatre();
    expect(c.hostilitiesOpen).toBe(true);
    const ships = c.taskForces.flatMap((tf) => tf.ships).filter((s) => !s.destroyed);
    expect(ships.length).toBeGreaterThan(15);
    expect(ships.some((s) => s.typeId === 'ship-kiev')).toBe(true);
  });

  it('is Soviet in the east and NATO, with SAMs, in the west', () => {
    const c = theatre();
    const soviet = c.formations.filter((f) => f.faction === 'soviet');
    const nato = c.formations.filter((f) => f.faction === 'nato');
    expect(soviet.length).toBeGreaterThan(2);
    for (const f of soviet) expect(f.x, f.name).toBeGreaterThan(QUICK_COMBAT_FRONT_X_M);
    expect(nato.map((f) => f.id).sort()).toEqual(['nato-sam-biar', 'nato-sam-biis', 'nato-sam-bikf', 'nato-sam-birk']);
    for (const f of nato) expect(f.x, f.name).toBeLessThan(QUICK_COMBAT_FRONT_X_M);
    const owner = Object.fromEntries(c.airfields.map((a) => [a.id, a.owner]));
    expect(owner).toMatchObject({ BIKF: 'nato', BIRK: 'nato', BIIS: 'nato', BIAR: 'nato', BIEG: 'soviet', BIHN: 'soviet' });
    const spawned = spawnCampaignWorldTargets(c, () => 0, groundContent().types);
    expect(spawned.some((g) => g.type.id === 'ihawk-launcher')).toBe(true);
    expect(spawned.some((g) => g.type.id === 'ship-kiev')).toBe(true);
  });

  it('keeps Soviet patrols in the east, and no Soviet flight starts in the west', () => {
    const c = theatre();
    const zones = computeSovietCapZones(c);
    expect(zones.some((z) => z.tier === 'forward')).toBe(true);
    for (const z of zones) expect(z.x, z.tier).toBeGreaterThan(QUICK_COMBAT_FRONT_X_M);

    const lib = aircraftLibrary();
    const flights = buildCampaignAirTraffic({
      phase: c.phase, turn: c.turn, hostilitiesOpen: true, objectivePos: { x: 350_000, y: 150_000 }, eastContested: true, kievAlive: true,
      fleetPos: { x: c.taskForces[0]!.x, y: c.taskForces[0]!.y }, sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'fighter-ops', sovietAir: sovietAirLiveCounts(c), sovietCapZones: zones,
      aircraftLookup: (id) => lib.get(id),
    }).filter(isQuickCombatFlight);
    const red = flights.filter((f) => f.team === 'red');
    for (const f of red) expect(f.track.px, f.data.name).toBeGreaterThanOrEqual(QUICK_COMBAT_FRONT_X_M);
    for (const id of ['mig-29', 'su-27s', 'yak-38']) expect(red.some((f) => f.data.id === id), id).toBe(true);
    expect(red.some((f) => f.data.id === 'tu-95')).toBe(false);
    expect(flights.some((f) => f.team === 'blue')).toBe(true);
  });

  it('is the same every time and takes the weather and time of day picked', () => {
    expect(theatre()).toEqual(theatre());
    const c = createQuickCombatTheatre({ weather: 'storm', timeOfDay: 'midday', difficulty: 'ace' });
    expect([c.weather, c.timeOfDay, c.difficulty]).toEqual(['storm', 'midday', 'ace']);
    const m = sweepOf(c);
    expect([m.weather, m.timeOfDay]).toEqual(['storm', 'midday']);
    expect(buildBriefingDossier(c, m).zuluClock).toBe('12:30Z');
  });
});

describe('nothing is saved', () => {
  const writes: string[] = [];
  beforeEach(() => {
    writes.length = 0;
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: (k: string) => writes.push(k),
      removeItem: (k: string) => writes.push(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('builds the battlefield and its tasking without touching storage', () => {
    const c = theatre();
    for (const m of generateQuickCombatMissions(c)) buildBriefingDossier(c, m);
    expect(writes).toEqual([]);
  });
});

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

  it('loads missiles for the sweep on every aircraft that has them', () => {
    const cards = (id: string): LoadoutCard[] => (aircraftById(id).loadouts ?? []).map((l) => ({
      id: l.id, name: l.name, blurb: l.blurb, extraKg: 0, comingIn: l.comingIn,
    }));
    expect(recommendedLoadoutForAircraft('FIGHTER-SWEEP', 'bvr-skyflash', cards('tsr2'))).toBe('bvr-skyflash');
    expect(recommendedLoadoutForAircraft('FIGHTER-SWEEP', 'bvr-skyflash', cards('f-4j'))).toBe('fleet-cap');
    expect(recommendedLoadoutForAircraft('AIRFIELD-STRIKE', 'strike-lgb', cards('f-4j'))).toBe('usmc-cas');
    expect(recommendedLoadoutForAircraft('GROUND-ATTACK', 'cas-maverick', cards('f-4j'))).toBe('cluster-strike');
  });

  it('flies the sweep high, with Lightnings but no SAM-suppression pair', () => {
    const c = theatre();
    const m = sweepOf(c);
    const route = buildDefaultMissionRoute(m, { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 });
    for (const w of route.filter((x) => x.kind === 'ip' || x.kind === 'target')) expect(w.altitudeFt).toBe(25_000);
    const pkg = buildStrikePackage(c, m, {});
    expect(pkg.flights.find((f) => f.isPlayer)?.role).toBe('sweep');
    expect(pkg.flights.some((f) => f.role === 'sead')).toBe(false);
    expect(pkg.flights.some((f) => f.role === 'escort')).toBe(true);
  });

  it('steers the sweep at the live patrol fighters and sends you home once they are gone', () => {
    const m = sweepOf();
    const air = (id: string, dx: number, fighter: boolean): CombatTarget => ({
      id, team: 'red', down: false, fall: null, fighterAi: fighter ? {} : null, data: { name: id },
      entity: { pos: { x: m.targetX + dx, y: m.targetY, z: 6000 } },
    } as unknown as CombatTarget);
    const near = air('near', -20_000, true);
    const far = air('far', 15_000, true);
    const transport = air('transport', -30_000, false);
    const q: WaypointQuery = {
      playerPos: { x: 0, y: 0, z: 3000 }, homeAirfield: { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 }, groundAt: () => 0,
      mission: m, hostilitiesOpen: true, reconConfirmed: false, groundTargets: [], airTargets: [far, transport, near],
      designatedAirId: null, hasAgOrdnance: false, rangeEnabled: true,
    };
    expect(resolveNextWaypoint(q).label).toBe('SWEEP · near');
    expect(resolveNextWaypoint({ ...q, designatedAirId: 'far' }).label).toBe('SWEEP · far');
    expect(buildWaypointRoute(q).map((w) => w.code)).toEqual(['IP', 'TGT', 'RTB']);
    const ip = buildWaypointRoute(q)[0]!.pos;
    near.entity.pos.y += 30_000;
    expect(buildWaypointRoute(q)[0]!.pos).toEqual(ip);
    near.down = true;
    far.down = true;
    const done = resolveNextWaypoint(q);
    expect([done.kind, done.objectiveComplete]).toEqual(['home', true]);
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
});
