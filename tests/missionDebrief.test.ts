import { describe, expect, it } from 'vitest';
import {
  createCampaignAtStage, generateMissions, isLocated, listDmpiCandidatesAt, natoPosition, resolveCampaignTurn, REPORTED_WITHIN_M,
  type CampaignState, type GeneratedMission, type SortieReport,
} from '../src/campaign/engine';
import { extractCampaignThreatRings } from '../src/mission/routeThreat';

const war = (): CampaignState => createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
const battery = (c: CampaignState) => c.formations.find((f) => f.id === 'vdv-bieg-sam')!;
const mission = (c: CampaignState, part: string): GeneratedMission => generateMissions(c).find((m) => m.id.includes(part))!;
const fly = (c: CampaignState, m: GeneratedMission, more: Partial<SortieReport> = {}): CampaignState => resolveCampaignTurn(c, {
  missionId: m.id, kind: m.kind, focusId: m.focusId, destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0, wingmanFlew: true, ...more,
});

describe('What NATO knows', () => {
  it('has a missile battery only near its true place, on the map, the target list and the threat rings, until somebody finds it', () => {
    const c = war();
    const fm = battery(c);
    const at = natoPosition(c, fm);
    const off = Math.hypot(at.x - fm.x, at.y - fm.y);
    expect(at.located).toBe(false);
    expect(off).toBeGreaterThan(2_000);
    expect(off).toBeLessThanOrEqual(REPORTED_WITHIN_M);
    const m = mission(c, 'sead-vdv');
    expect([m.targetX, m.targetY, m.approximate]).toEqual([at.x, at.y, true]);
    expect(m.summary).toContain('Reported by locals');
    expect(listDmpiCandidatesAt(c, m).some((d) => d.uid.startsWith('vdv-sam'))).toBe(false);
    expect(extractCampaignThreatRings(c).find((r) => r.id === 'fm-vdv-bieg-sam')).toMatchObject({ x: at.x, y: at.y });

    const after = fly(c, m, { sightings: [{ uid: 'vdv-sam-2', source: 'fired', by: 'your wingman' }] });
    expect(isLocated(after, battery(after))).toBe(true);
    expect(after.lastDebrief!.located![0]!.text).toContain('It fired at your wingman.');
    const again = mission(after, 'sead-vdv');
    expect([again.targetX, again.targetY, again.approximate]).toEqual([fm.x, fm.y, undefined]);
    // It stays found.
    expect(isLocated(fly(after, again), battery(after))).toBe(true);
  });
});

describe('The mission is judged on its target', () => {
  const uids = (c: CampaignState, id: string): string[] => (c.formations.find((f) => f.id === id)?.units ?? c.taskForces.find((t) => t.id === id)!.ships).filter((u) => !u.destroyed).map((u) => u.uid);

  it('is done by hitting the target, partly done by hitting something else, and failed by hitting nothing', () => {
    const c = war();
    const m = mission(c, 'sead-vdv');
    const on = fly(c, m, { destroyedUids: ['vdv-sam-1', 'vdv-sam-2'] }).lastDebrief!;
    expect([on.outcome, on.result!.done, on.result!.bonus]).toEqual(['SUCCESS', '2 SA-8 launchers destroyed', []]);
    const off = fly(c, m, { destroyedUids: uids(c, 'amp-south-armour').slice(0, 5) }).lastDebrief!;
    expect([off.outcome, off.result!.done, off.result!.bonus.length]).toEqual(['PARTIAL', '', 1]);
    expect(fly(c, m).lastDebrief!.outcome).toBe('FAILED');
    // Kills by other NATO crews are not the flight's.
    expect(fly(c, m, { destroyedUids: ['vdv-sam-1', 'vdv-sam-2'], aiDestroyedUids: ['vdv-sam-1', 'vdv-sam-2'] }).lastDebrief!.outcome).toBe('FAILED');
  });
});
