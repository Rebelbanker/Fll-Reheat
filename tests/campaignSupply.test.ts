import { describe, expect, it } from 'vitest';
import {
  buildStrategicForecast, computeFrontAdvanceRate, createCampaignAtStage,
  newCampaign, resolveCampaignTurn,
  type CampaignState, type SortieReport,
} from '../src/campaign/engine';

const report = (over: Partial<SortieReport> = {}): SortieReport => ({
  missionId: 'x', kind: 'GROUND-ATTACK', destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0, ...over,
});
const turns = (c: CampaignState, n: number, over: (c: CampaignState) => Partial<SortieReport> = () => ({})): CampaignState => {
  for (let i = 0; i < n && c.status === 'active'; i++) c = resolveCampaignTurn(c, report(over(c)));
  return c;
};
const hot = (seed = 1986): CampaignState => turns(newCampaign('normal', seed), 1, () => ({ kind: 'RECON', reconConfirmed: true }));

describe('Supply by ship and truck', () => {
  it('sinks the cargo with the ship: a landing force shot up at sea puts fewer stores and trucks ashore', () => {
    const cargo = hot().taskForces.find((t) => t.id === 'tf-deso')!.ships.filter((s) => (s.supplyLoads ?? 0) > 0);
    expect(cargo.length).toBeGreaterThan(3);
    // The most stores and trucks ever seen on the beach over the landing.
    const most = (sink: string[]): { loads: number; trucks: number } => {
      let c = hot();
      const out = { loads: 0, trucks: 0 };
      for (let i = 0; i < 9 && c.status === 'active'; i++) {
        c = resolveCampaignTurn(c, report({ destroyedUids: i === 0 ? sink : [] }));
        for (const s of c.taskForces.flatMap((t) => t.ships)) if (sink.includes(s.uid)) expect([s.destroyed, s.supplyLoads, s.supplyTrucks], s.uid).toEqual([true, 0, 0]);
        if (i === 0 && sink.length > 0) expect([...(c.lastDebrief!.strategicImpacts ?? []), ...c.lastDebrief!.theaterEvents].join(' ')).toContain('went down with');
        out.loads = Math.max(out.loads, c.supply!.ashoreLoads);
        out.trucks = Math.max(out.trucks, c.supply!.truckPool);
      }
      return out;
    };
    const intact = most([]);
    const sunk = most(cargo.map((s) => s.uid));
    expect(sunk.loads).toBeLessThan(intact.loads);
    expect(sunk.trucks).toBeLessThan(intact.trucks);
  });

  it('stops a column that has run dry, and starts it again when trucks reach it', () => {
    const c = createCampaignAtStage('stage-4-akureyri', 'normal', 1986);
    const north = c.fronts.find((f) => f.id === 'north')!;
    c.supply!.atFront.north = 0;
    c.supply!.ashoreLoads = 0;
    const dry = computeFrontAdvanceRate(c, north);
    expect(dry.factors).toContain('out-of-fuel');
    expect(dry.marchKmPerTurn).toBe(0);
    // Nothing more comes ashore.
    c.taskForces = c.taskForces.filter((t) => t.id !== 'tf-deso');
    c.supply!.inPort = [];
    const before = north.progressPct;
    const after = resolveCampaignTurn(c, report());
    expect(after.fronts.find((f) => f.id === 'north')!.progressPct).toBeLessThanOrEqual(before);
    expect(after.lastDebrief!.theaterEvents.some((e) => e.includes('STOPPED, out of fuel'))).toBe(true);
    expect(buildStrategicForecast(after).supplies.some((s) => s.text.includes('out of fuel'))).toBe(true);

    // A column that has stores uses them up.
    const stocked = structuredClone(c);
    stocked.supply!.atFront.north = 2;
    expect(resolveCampaignTurn(stocked, report()).supply!.atFront.north).toBeLessThan(2);

    c.supply!.ashoreLoads = 12;
    c.supply!.truckPool = 8;
    const fed = turns(c, 2);
    expect(fed.supply!.atFront.north).toBeGreaterThan(0);
    expect(computeFrontAdvanceRate(fed, fed.fronts.find((f) => f.id === 'north')!).factors).not.toContain('out-of-fuel');
  });
});
