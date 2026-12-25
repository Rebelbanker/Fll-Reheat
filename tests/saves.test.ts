import { describe, expect, it } from 'vitest';
import { newCampaign, resolveCampaignTurn } from '../src/campaign/engine';
import {
  CAMPAIGN_SAVE_FORMAT, createCampaignSave,
  isValidCampaignState, parseCampaignSave, serializeCampaignSave, summarizeSave,
} from '../src/campaign/saves';

describe('campaign save/load & savedmissions/ snapshots', () => {
  it('round-trips a campaign snapshot through JSON serialization without mutating the source state', () => {
    const c1 = newCampaign('normal', 4242);
    const c2 = resolveCampaignTurn(c1, {
      missionId: 't1-recon-shadow',
      kind: 'RECON',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });

    const snap = createCampaignSave(c2, 'Before BIEG Strike · Try F-4J', {
      aircraft: 'f-4j',
      loadout: 'usmc-cas',
      missionId: 't2-airfield-bieg',
    }, new Date('2026-05-15T12:30:00Z'));

    expect(snap.format).toBe(CAMPAIGN_SAVE_FORMAT);
    expect(snap.aircraft).toBe('f-4j');
    expect(snap.campaign.turn).toBe(2);
    expect(snap.campaign.hostilitiesOpen).toBe(true);

    // Mutating the live campaign after saving must not corrupt the snapshot
    c2.score.shipsSunk = 99;
    expect(snap.campaign.score.shipsSunk).toBe(0);

    const json = serializeCampaignSave(snap);
    // Route points are map data: left out of the file (browser storage is about 5 MB) and put back on load
    expect(json.length).toBeLessThan(100_000);
    expect(JSON.parse(json).campaign.fronts[0].route).toEqual([]);
    const parsed = parseCampaignSave(json);
    expect(parsed.id).toBe(snap.id);
    expect(parsed.campaign.fronts.map((f) => f.route)).toEqual(c2.fronts.map((f) => f.route));
    expect(parsed.name).toBe('Before BIEG Strike · Try F-4J');
    expect(parsed.aircraft).toBe('f-4j');
    expect(parsed.loadout).toBe('usmc-cas');
    expect(parsed.campaign.turn).toBe(2);
    expect(parsed.campaign.seed).toBe(4242);
    expect(summarizeSave(parsed)).toContain('Day 1, ');
  });

  it('also accepts raw v3 CampaignState JSON and rejects invalid files with a clear error', () => {
    const rawState = newCampaign('veteran', 1986);
    expect(isValidCampaignState(rawState)).toBe(true);
    const imported = parseCampaignSave(JSON.stringify(rawState), 'Raw Export');
    expect(imported.campaign.difficulty).toBe('veteran');
    expect(imported.name).toBe('Raw Export');

    // A save from before version 4 lacks the clock and the squadron; it loads and the war goes on.
    const old = structuredClone(rawState) as unknown as Record<string, unknown>;
    old.version = 3;
    delete old.elapsedHours;
    delete old.squadron;
    const c = parseCampaignSave(JSON.stringify(old)).campaign;
    expect([c.version, c.elapsedHours, c.squadron.homeBase]).toEqual([4, 0, 'BIKF']);
    expect(resolveCampaignTurn(c, { missionId: 'x', kind: 'RECON', destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0 }).elapsedHours).toBeGreaterThan(0);

    expect(() => parseCampaignSave('not json')).toThrow(/not valid JSON/i);
    expect(() => parseCampaignSave(JSON.stringify({ version: 1 }))).toThrow(/Unrecognized or outdated/i);
  });
});
