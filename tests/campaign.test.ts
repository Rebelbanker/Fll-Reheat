import { describe, expect, it } from 'vitest';
import {
  createCampaignAtStage,
  advanceWar, generateMissions, landSortie, newCampaign, spawnCampaignWorldTargets, NORTH_ROUTE, SOUTH_ROUTE,
  resolveCampaignTurn, CEASEFIRE_HOUR, type CampaignState,
} from '../src/campaign/engine';
import { collectScars } from '../src/app/battleScars';
import { createCampaignSave, parseCampaignSave, serializeCampaignSave } from '../src/campaign/saves';
import { LiveWar } from '../src/app/liveWar';
import { groundContent } from '../src/data/ground';
import { buildStrategicForecast } from '../src/campaign/forecast';

const LANDED = ['airhead-bieg-rwy', 'airhead-bihn-rwy'];

describe('Operation Northern Watch — 200 NM -> 12 NM & Egilsstaðir HOT -> Reykjavík Campaign', () => {
  it('always ends: Reykjavík falls when its defence is gone, and a ceasefire comes after six days', () => {
    const idle = (from: CampaignState) => resolveCampaignTurn(from, {
      missionId: 'none', kind: 'RECON', destroyedUids: [], reconConfirmed: false,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    let lost = newCampaign('normal', 42);
    for (let i = 0; i < 40 && lost.status === 'active'; i++) lost = idle(lost);
    expect(lost.status).toBe('defeat');

    const held = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    held.elapsedHours = CEASEFIRE_HOUR - 3;
    const drawn = idle(held);
    expect(drawn.status).toBe('stalemate');
    expect(drawn.statusReason).toContain('CEASEFIRE');
    expect(generateMissions(drawn)).toHaveLength(1);
    expect(buildStrategicForecast(drawn).theaterPosture).toBe('CEASEFIRE');
  });

  it('is won by sinking the landing ships, breaking the columns and shutting the airheads, and what is destroyed stays destroyed', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    c.turn = 6;
    const ships = c.taskForces.flatMap((t) => t.ships).filter((s) => !s.destroyed).map((s) => s.uid);
    const vehicles = c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column').flatMap((f) => f.units).filter((u) => !u.destroyed).map((u) => u.uid);
    expect(vehicles.length).toBeGreaterThan(0);
    const strike = (from: CampaignState, destroyedUids: string[]) => resolveCampaignTurn(from, {
      missionId: 'none', kind: 'ANTI-SHIP', destroyedUids, reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    // Shot-up vehicles are dead after the sortie, and are not counted again when they are reported twice.
    const once = strike(c, vehicles);
    const dead = (s: CampaignState) => s.formations.flatMap((f) => f.units).filter((u) => vehicles.includes(u.uid) && !u.destroyed).map((u) => u.uid);
    expect(dead(once)).toEqual([]);
    expect(once.status).toBe('active');
    const twice = strike(once, vehicles);
    expect(twice.score.vehiclesDestroyed).toBe(once.score.vehiclesDestroyed);
    const won = strike(c, [...ships, ...vehicles, ...LANDED]);
    expect(won.status).toBe('victory');
    expect(won.statusReason).toContain('NATO VICTORY');
  });

  it('goes the same way however the hours are cut up', () => {
    const start = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const once = structuredClone(start);
    advanceWar(once, start.elapsedHours + 9, { events: [], impacts: [] });
    const bits = structuredClone(start);
    for (let h = 0.25; h <= 9; h += 0.25) advanceWar(bits, start.elapsedHours + h, { events: [], impacts: [] });
    expect(bits.fronts.map((f) => f.progressPct)).toEqual(once.fronts.map((f) => f.progressPct));
    expect(bits.war?.news).toEqual(once.war?.news);
    expect(once.fronts.some((f, i) => f.progressPct > start.fronts[i]!.progressPct)).toBe(true);
  });

  it('goes on during a flight, and books what the flight destroyed once, at landing', () => {
    const takeoff = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const ground = spawnCampaignWorldTargets(takeoff, () => 0, groundContent().types);
    const war = new LiveWar(takeoff, groundContent().types, () => 0);
    const victim = ground.find((g) => g.mobile && g.type.faction === 'soviet' && !g.supplyShuttle)!;
    const scene = { ground, player: { x: -22_000, y: 0 }, routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE } };
    war.advance(600, scene);
    victim.destroyed = true;
    expect(war.due(3000)).toBe(true);
    war.advance(3000, scene);
    expect(war.due(3000)).toBe(false);
    const home = landSortie(takeoff, war.campaign, {
      missionId: 'none', kind: 'GROUND-ATTACK', destroyedUids: [victim.uid], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0, sortieDurationS: 3000,
    });
    expect(home.elapsedHours).toBeCloseTo(takeoff.elapsedHours + 50 / 60, 3);
    expect(home.score.vehiclesDestroyed).toBe(takeoff.score.vehiclesDestroyed + 1);
    expect(home.war!.readyHour).toBeGreaterThan(home.elapsedHours);
  });

  it('finds craters and wrecks again on the next flight, until a mended airfield has cleared them away', () => {
    const takeoff = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const dry = (): number => 10;
    const ground = spawnCampaignWorldTargets(takeoff, dry, groundContent().types);
    const victim = ground.find((g) => g.mobile && g.type.faction === 'soviet' && !g.supplyShuttle)!;
    victim.destroyed = true;
    const field = takeoff.airfields.find((a) => a.id === 'BIEG')!;
    const crater = (x: number, y: number) => ({ pos: { x, y, z: 10 }, r: 7, time: 1 });
    const scars = collectScars({
      ground, craters: [crater(field.x, field.y), crater(0, 90_000)], aircraft: [], playerCrash: null, groundAt: dry,
      fieldAt: (x, y) => (Math.hypot(x - field.x, y - field.y) < 50 ? 'BIEG' : null),
    });
    const home = landSortie(takeoff, takeoff, {
      missionId: 'none', kind: 'GROUND-ATTACK', destroyedUids: [victim.uid, LANDED[0]!], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0, scars,
    });
    const next = parseCampaignSave(serializeCampaignSave(createCampaignSave(home))).campaign;
    expect(next.scars).toHaveLength(3);
    expect(next.scars!.find((s) => s.u === victim.uid)).toMatchObject({ t: victim.type.id });
    const later = (hours: number): CampaignState => { const c = structuredClone(next); advanceWar(c, c.elapsedHours + hours, { events: [], impacts: [] }); return c; };
    const kept = (c: CampaignState) => c.scars!.filter((s) => s.t === 'crater').length;
    expect(kept(later(4))).toBe(2);
    expect(kept(later(24))).toBe(1);
  });
});
