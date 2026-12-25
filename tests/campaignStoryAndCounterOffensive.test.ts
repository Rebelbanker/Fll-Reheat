import { describe, expect, it } from 'vitest';
import {
  clearStoryEvents,
  liberateSovietAirfield,
  newCampaign,
  registerNorthernWatchStoryEvents,
  resolveCampaignTurn,
  type SortieReport,
} from '../src/campaign/engine';
import { createCampaignAtStage } from '../src/campaign/presets';
import { parseCampaignSave } from '../src/campaign/saves';
import { applyChoice, choiceFromParams, defaultChoice } from '../src/mission/mission';

function baseReport(overrides: Partial<SortieReport> = {}): SortieReport {
  return {
    missionId: 'test-sortie',
    kind: 'GROUND-ATTACK',
    destroyedUids: [],
    reconConfirmed: false,
    playerCrashed: false,
    landedAtAirfield: 'BIKF',
    airKills: 0,
    ...overrides,
  };
}

describe('ADR-038 · Campaign Tempo Presets & Persistence', () => {
  it('round-trips ?ctempo= URL choices and upgrades legacy saves lacking campaignTempo or siegeAttackerFaction', () => {
    const search = new URL('http://localhost/').searchParams;
    const nextChoice = { ...defaultChoice(), campaignTempo: 'onslaught' as const };
    const params = applyChoice(search, nextChoice);
    expect(params.get('ctempo')).toBe('onslaught');
    expect(choiceFromParams(params).campaignTempo).toBe('onslaught');

    const legacy = newCampaign('normal', 1986) as unknown as Record<string, unknown>;
    delete legacy.campaignTempo;
    const airfields = legacy.airfields as Array<Record<string, unknown>>;
    const biar = airfields.find((a) => a.id === 'BIAR')!;
    biar.owner = 'contested';
    delete biar.siegeAttackerFaction;

    const loaded = parseCampaignSave(legacy);
    expect(loaded.campaign.campaignTempo).toBe('standard');
    expect(loaded.campaign.airfields.find((a) => a.id === 'BIAR')?.siegeAttackerFaction).toBe('soviet');
  });
});

describe('ADR-038 · Eastbound NATO Counter-Offensive, 3h Liberation Sieges & Counter-Offensive Victory', () => {
  it('declares Counter-Offensive Victory once NATO has liberated BIEG and BIHN and sunk all landing craft', () => {
    clearStoryEvents();
    try {
      const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
      c.turn = 6;
      c.elapsedHours = 54;
      c.natoReliefArrived = true;
      for (const f of c.fronts) {
        f.natoStrength = 55;
        f.progressPct = 2;
      }
      // Sink all landing craft while leaving ships/stragglers <= 4
      const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
      for (const s of deso.ships) s.destroyed = true;
      for (const f of c.formations) {
        if (f.faction === 'soviet' && f.kind !== 'airfield') {
          for (const u of f.units) u.destroyed = true;
        }
      }
      const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
      const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
      liberateSovietAirfield(c, bieg, 'north');
      liberateSovietAirfield(c, bihn, 'south');

      const won = resolveCampaignTurn(c, baseReport());
      expect(won.status).toBe('victory');
      expect(won.statusReason).toContain('COUNTER-OFFENSIVE VICTORY');
    } finally {
      registerNorthernWatchStoryEvents();
    }
  });
});
