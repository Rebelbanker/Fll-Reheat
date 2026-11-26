import { describe, expect, it } from 'vitest';
import { newCampaign, resolveCampaignTurn } from '../src/campaign/engine';
import {
  CAMPAIGN_SAVE_EXT, CAMPAIGN_SAVE_FORMAT, cloneCampaignState, createCampaignSave, defaultSaveName,
  isValidCampaignState, listDiskSaves, parseCampaignSave, saveFilename, serializeCampaignSave, summarizeSave,
  writeDiskSave, type FsDirectoryHandle, type FsFileHandle,
} from '../src/campaign/saves';

function makeMockDir(): { dir: FsDirectoryHandle; files: Map<string, string> } {
  const files = new Map<string, string>();
  const makeHandle = (name: string): FsFileHandle => ({
    kind: 'file',
    name,
    async getFile() {
      return { text: async () => files.get(name) ?? '' } as File;
    },
    async createWritable() {
      let buf = '';
      return {
        async write(data: string) { buf += data; },
        async close() { files.set(name, buf); },
      };
    },
  });
  const dir: FsDirectoryHandle = {
    kind: 'directory',
    name: 'savedmissions',
    async *values() {
      for (const name of files.keys()) yield makeHandle(name);
    },
    async getFileHandle(name: string) {
      return makeHandle(name);
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
  };
  return { dir, files };
}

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
    const parsed = parseCampaignSave(json);
    expect(parsed.id).toBe(snap.id);
    expect(parsed.name).toBe('Before BIEG Strike · Try F-4J');
    expect(parsed.aircraft).toBe('f-4j');
    expect(parsed.loadout).toBe('usmc-cas');
    expect(parsed.campaign.turn).toBe(2);
    expect(parsed.campaign.seed).toBe(4242);
    expect(summarizeSave(parsed)).toContain('Day 1 · Turn 2');
  });

  it('also accepts raw v3 CampaignState JSON and rejects invalid files with a clear error', () => {
    const rawState = newCampaign('veteran', 1986);
    expect(isValidCampaignState(rawState)).toBe(true);
    const imported = parseCampaignSave(JSON.stringify(rawState), 'Raw Export');
    expect(imported.campaign.difficulty).toBe('veteran');
    expect(imported.name).toBe('Raw Export');

    expect(() => parseCampaignSave('not json')).toThrow(/not valid JSON/i);
    expect(() => parseCampaignSave(JSON.stringify({ version: 1 }))).toThrow(/Unrecognized or outdated/i);
  });

  it('produces clean .sf2save.json filenames and readable default names', () => {
    const c = newCampaign('normal', 77);
    expect(defaultSaveName(c)).toContain('Day 1 Turn 1');
    const fn = saveFilename('Before Anti-Ship Strike (F-4J)!', c);
    expect(fn.endsWith(CAMPAIGN_SAVE_EXT)).toBe(true);
    expect(fn).toMatch(/^day1-t1-before-anti-ship-strike-f-4j\.sf2save\.json$/);
  });

  it('writes and reads multiple branched campaign versions from a savedmissions/ directory handle', async () => {
    const { dir, files } = makeMockDir();
    const t1 = newCampaign('normal', 1001);
    const t2 = resolveCampaignTurn(t1, {
      missionId: 't1-recon-shadow',
      kind: 'RECON',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const t3 = resolveCampaignTurn(cloneCampaignState(t2), {
      missionId: 't2-maritime',
      kind: 'ANTI-SHIP',
      destroyedUids: ['deso-tortsev', 'deso-ilyichev'],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 1,
    });

    const f2 = await writeDiskSave(createCampaignSave(t2, 'Branch A · Pre-Strike', { aircraft: 'tsr2' }, new Date('2026-05-15T12:00:00Z')), dir);
    const f3 = await writeDiskSave(createCampaignSave(t3, 'Branch B · 2 LSTs Sunk', { aircraft: 'tsr2-gr3a' }, new Date('2026-05-15T18:00:00Z')), dir);
    files.set('README.md', '# ignored');
    files.set('unrelated.json', '{"hello":true}');

    const listed = await listDiskSaves(dir);
    expect(listed.map((d) => d.filename)).toEqual([f3, f2]); // newest first
    expect(listed[0]!.save.campaign.score.shipsSunk).toBe(2);
    expect(listed[1]!.save.campaign.score.shipsSunk).toBe(0);
    expect(listed[1]!.save.campaign.turn).toBe(2);
  });
});
