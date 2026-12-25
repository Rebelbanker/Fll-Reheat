import { afterEach, describe, expect, it } from 'vitest';
import {
  NORTHERN_WATCH_STORY_EVENTS,
  OSLO_STORY_EVENTS,
  buildStrategicForecast,
  buildTheaterAto,
  computeAwacsOrbits,
  computeSovietCapZones,
  evaluateStoryEvents,
  generateMissions,
  newCampaign,
  newCampaignForPack,
  resolveCampaignTurn,
  type SortieReport,
} from '../src/campaign/engine';
import { buildOrderOfBattle } from '../src/campaign/oob';
import { setActiveAirfields } from '../src/data/airfields';
import { Rng } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';

function osloReport(overrides: Partial<SortieReport> = {}): SortieReport {
  return {
    missionId: 'oslo-test-sortie',
    kind: 'GROUND-ATTACK',
    destroyedUids: [],
    reconConfirmed: false,
    playerCrashed: false,
    landedAtAirfield: 'ENGM',
    airKills: 0,
    ...overrides,
  };
}

describe('Battle of Oslo (Operation Skagerrak Shield, 1986) Expansion Pack', () => {
  afterEach(() => {
    setActiveAirfields(null);
  });

  it('executes Turns, OOB, Forecast, ATO, Orbits, CAP Zones, and strict Story Event pack isolation', () => {
    let oslo = newCampaignForPack('oslo-1986', { difficulty: 'normal', seed: 42 });
    const t1Missions = generateMissions(oslo);
    expect(t1Missions.some((m) => m.kind === 'RECON')).toBe(true);

    oslo = resolveCampaignTurn(
      oslo,
      osloReport({ missionId: t1Missions[0]!.id, kind: 'RECON', reconConfirmed: true }),
    );
    expect(oslo.hostilitiesOpen).toBe(true);
    expect(oslo.turn).toBe(2);

    const t2Missions = generateMissions(oslo);
    expect(t2Missions.length).toBeGreaterThanOrEqual(3);
    oslo = resolveCampaignTurn(
      oslo,
      osloReport({ missionId: t2Missions[0]!.id, kind: t2Missions[0]!.kind, destroyedUids: ['kpug-isakov'] }),
    );
    expect(oslo.turn).toBe(3);

    const oob = buildOrderOfBattle(oslo);
    expect(oob.naval.length).toBeGreaterThanOrEqual(2);
    expect(oob.air.length).toBeGreaterThanOrEqual(3);

    const forecast = buildStrategicForecast(oslo);
    expect(forecast.fronts.length).toBe(2);

    const ato = buildTheaterAto(oslo, t2Missions[0]!);
    expect(ato.sovietFlights.length + ato.sovietRampAircraft.length).toBeGreaterThan(0);

    const orbits = computeAwacsOrbits(oslo);
    expect(orbits.nato).not.toBeNull();
    expect(orbits.soviet).not.toBeNull();

    const caps = computeSovietCapZones(oslo);
    expect(caps.length).toBeGreaterThan(0);

    const allEvents = [...NORTHERN_WATCH_STORY_EVENTS, ...OSLO_STORY_EVENTS];
    const alwaysHit = { next: () => 0.01, chance: () => true } as unknown as Rng;
    const osloEvalState = { ...oslo, turn: 3, triggeredEventIds: [], storyFlags: {} };
    const osloTriggered = evaluateStoryEvents(osloEvalState, osloReport(), 'SUCCESS', alwaysHit, allEvents);
    expect(osloTriggered.triggered.length).toBeGreaterThan(0);
    expect(osloTriggered.triggered.every((e) => e.id.startsWith('oslo-'))).toBe(true);

    const icelandHot = resolveCampaignTurn(newCampaign('normal', 1986), {
      missionId: 'ic-t1',
      kind: 'RECON',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    icelandHot.turn = 3;
    const icelandTriggered = evaluateStoryEvents(icelandHot, osloReport({ landedAtAirfield: 'BIKF' }), 'SUCCESS', alwaysHit, allEvents);
    expect(icelandTriggered.triggered.length).toBeGreaterThan(0);
    expect(icelandTriggered.triggered.every((e) => !e.id.startsWith('oslo-'))).toBe(true);
  });

  it('loads the baked Oslo 1986 world pack (packs/oslo-1986/world) cleanly via FileBlobSource', async () => {
    const world = await loadWorld(new FileBlobSource('packs/oslo-1986/world'));
    expect(world).not.toBeNull();
    expect(world!.grid.nx).toBe(20);
    expect(world!.grid.ny).toBe(20);
    expect(world!.grid.index.originLat).toBeCloseTo(59.8958, 3);
    expect(world!.grid.index.originLon).toBeCloseTo(10.6172, 3);
    expect(world!.airfields?.some((a) => a.id === 'ENGM')).toBe(true);
    expect(world!.mapVectors?.coastlines.length ?? 0).toBeGreaterThan(0);
    expect(Number.isFinite(world!.heights.heightAt(0, 0))).toBe(true);
  });
});
