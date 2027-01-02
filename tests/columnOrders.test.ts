import { describe, expect, it } from 'vitest';
import { campaignBridges, frontCrossings, isBridgeDown, newCampaign, settle, supplyOrder, type CampaignState } from '../src/campaign/engine';
import { advanceWar } from '../src/campaign/warClock';

const until = (c: CampaignState, done: () => boolean): void => {
  while (c.status === 'active' && !done()) advanceWar(c, c.elapsedHours + 0.25, { events: [], impacts: [] });
};

describe('What the commander of a column decides (ADR-136)', () => {
  it('NATO falls back to the next river, blows the bridge and is not wiped out, but alone it does not save the capital', () => {
    const c = newCampaign('normal', 100);
    const nato = (): CampaignState['formations'][number] | undefined => c.formations.find((f) => f.id === 'nato-relief-south');
    until(c, () => nato()?.riverLine?.reached === true);
    const line = nato()!.riverLine!;
    expect(campaignBridges(c).some((b) => b.id === line.bridgeId)).toBe(true);
    expect(isBridgeDown(c, line.bridgeId)).toBe(true);
    expect(nato()!.units.every((u) => !u.destroyed)).toBe(true);
    expect(c.fronts[1]!.progressPct).toBeLessThan(line.pct);
    until(c, () => false);
    expect(c.status).toBe('defeat');
  });

  it('Soviet fuel goes first to who is about to stop, then to who is nearest the capital; a bombed column that stands leaves the road', () => {
    const c = newCampaign('normal', 100);
    until(c, () => c.elapsedHours >= 36);
    const [north, south] = [c.fronts[0]!, c.fronts[1]!];
    const first = (): string => supplyOrder(c)[0]!.id;
    c.supply!.atFront = { north: 2, south: 2 };
    expect(first()).toBe('south');
    c.supply!.atFront.north = 0.5;
    expect(first()).toBe('north');
    const column = c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === 'north').flatMap((f) => f.units).filter((u) => !u.destroyed);
    const bridge = frontCrossings(c, 'north').find((x) => x.startPct > north.progressPct)!.site.id;
    (c.bridges ??= {})[bridge] = { damage: 1, workLeftH: 6, gapAtM: 10 };
    for (const u of column) { u.brokenDown = undefined; u.heldAtBridge = bridge; }
    expect(first()).toBe('south');
    settle(c);
    expect(column.some((u) => u.offRoadM)).toBe(false);
    c.war!.shock = { north: { kills: 2, untilHour: c.elapsedHours + 3 } };
    settle(c);
    expect(column.every((u) => Math.abs(u.offRoadM!) >= 25)).toBe(true);
    expect(south.active).toBe(true);
  });
});
