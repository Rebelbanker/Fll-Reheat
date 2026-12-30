import { describe, expect, it } from 'vitest';
import targets from '../content/ground/targets.json';
import { newCampaign, generateMissions, resolveCampaignTurn, type SortieReport } from '../src/campaign/engine';
import { AirborneRadar, attitudeFromEuler, parseGroundTypes, type GroundTarget } from '../src/sim';
import { debriefHeadline } from '../src/ui/debriefModal';
import { SortieLog } from '../src/mission/debrief';

const types = parseGroundTypes(targets, 'targets.json');
const ship = (typeId: string, uid: string, x: number, y: number): GroundTarget => ({ uid, type: types.find((t) => t.id === typeId)!, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false });

describe('Civilian ships', () => {
  it('show on the sea radar, but the radar never selects or locks one unless the pilot steps to it', () => {
    const radar = new AirborneRadar();
    radar.setMode('SEA');
    const host = { pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 240, z: 0 }, q: attitudeFromEuler(0, 0, 0) };
    const boat = ship('civ-coaster', 'boat', 0, 25_000);
    const step = (ground: GroundTarget[]): void => { for (let i = 0; i < 40; i++) radar.step(0.1, host as never, [], ground, { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } } as never); };
    step([boat]);
    expect(radar.contacts.map((c) => c.id)).toEqual(['boat']);
    expect([radar.selectedId, radar.lockSelected()]).toEqual([null, null]);
    step([boat, ship('ship-slava', 'slava', 2_000, 40_000)]);
    expect(radar.selectedId).toBe('slava');
    while (radar.selectedId !== 'boat') radar.selectNext();
    step([boat]);
    expect(radar.selectedId).toBe('boat');
  });

  it('spoil a mission when one is sunk', () => {
    const c = newCampaign();
    const m = generateMissions(c).find((x) => x.kind === 'RECON')!;
    const report = { missionId: m.id, kind: m.kind, focusId: m.focusId, destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0 } as SortieReport;
    expect(resolveCampaignTurn(c, report).lastDebrief!.outcome).toBe('SUCCESS');
    const bad = resolveCampaignTurn(c, { ...report, civilShipsSunk: ['Trawler Hafdís'] }).lastDebrief!;
    expect([bad.outcome, bad.result!.civilians]).toEqual(['PARTIAL', ['Trawler Hafdís']]);
    const log = new SortieLog('TSR-2', 'x', 'y', 1000);
    expect(debriefHeadline(log.finalize(10, 1000, 'landed', true), bad.outcome, bad.result)).toEqual({ text: 'Civilian ship sunk', tone: 'bad' });
  });
});
