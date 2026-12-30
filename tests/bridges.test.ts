import { describe, expect, it } from 'vitest';
import { ICELAND_BRIDGES } from '../src/campaign/bridgeSites';
import {
  bridgeRepairHours, campaignBridges, frontCrossings, isBridgeDown, natoStopPct, NORTH_ROUTE, resolveCampaignTurn, SOUTH_ROUTE,
  spawnCampaignWorldTargets, createCampaignAtStage, type CampaignState, type SortieReport,
} from '../src/campaign/engine';
import { createCampaignSave, parseCampaignSave, serializeCampaignSave } from '../src/campaign/saves';
import { groundContent } from '../src/data/ground';
import {
  bridgeLengthM, bridgeUid, canSwim, compileRoute, findCrossings, GroundWarSystem, makeBridgeTargets, sampleRouteAtDist,
  type GroundTarget,
} from '../src/sim';

const land = (): number => 15;
const types = new Map(groundContent().types.map((t) => [t.id, t]));
const report = (over: Partial<SortieReport> = {}): SortieReport => ({
  missionId: 'bridge-test', kind: 'GROUND-ATTACK', destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0, ...over,
});

const south = compileRoute(SOUTH_ROUTE);
const crossing = findCrossings(south, ICELAND_BRIDGES).find((c) => c.site.id === 'markarfljot')!;

/** A Soviet column vehicle on the southern road, `beforeM` metres short of the Markarfljot bridge. */
function marcher(uid: string, typeId: string, beforeM: number): GroundTarget {
  const type = types.get(typeId)!;
  const distM = crossing.startM - beforeM;
  const p = sampleRouteAtDist(south, distM);
  return {
    uid, type, pos: { x: p.x, y: p.y, z: 15 }, headingRad: Math.atan2(p.ux, p.uy), damage: 0, destroyed: false, mobile: true, moving: true,
    roadTrack: { routeId: 'south', direction: 1, distM, laneOffsetM: 2.2, mode: 'road-march' },
  };
}

describe('road bridges', () => {
  it('puts every bridge on a march route, each only once, and none in the Oslo theatre', () => {
    const north = findCrossings(compileRoute(NORTH_ROUTE), ICELAND_BRIDGES);
    const southern = findCrossings(south, ICELAND_BRIDGES);
    const met = new Set([...north, ...southern].map((c) => c.site.id));
    expect(ICELAND_BRIDGES.filter((s) => !met.has(s.id)).map((s) => s.id)).toEqual([]);
    for (const list of [north, southern]) {
      expect(new Set(list.map((c) => c.site.id)).size).toBe(list.length);
      for (let i = 1; i < list.length; i++) expect(list[i]!.startM, list[i]!.site.id).toBeGreaterThan(list[i - 1]!.endM);
    }
    expect(campaignBridges({ packId: 'oslo-1986' })).toEqual([]);
  });

  it('stops a T-80 at the bank of a dropped bridge while a PT-76 swims past it and drives on, and lets both over a standing one', () => {
    for (const down of [true, false]) {
      const bridge = makeBridgeTargets([crossing.site], land, down ? new Map([[crossing.site.id, { gapAtM: 100 }]]) : undefined)[0]!;
      const t80 = marcher('t80', 't-80bv', 120);
      const pt76 = marcher('pt76', 'pt-76', 170);
      expect([canSwim('t-80bv'), canSwim('pt-76')]).toEqual([false, true]);
      const war = new GroundWarSystem({ zones: [], routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE }, hostilitiesOpen: true, seed: 3, bridges: ICELAND_BRIDGES });
      const all = [bridge, t80, pt76];
      let swam = false;
      let onDeck = 0;
      for (let i = 0; i < 2400 && !(pt76.roadTrack!.distM > crossing.endM + 60 && (down || t80.roadTrack!.distM > crossing.endM + 60)); i++) {
        war.step(0.1, all, t80.pos, land);
        swam ||= Boolean(pt76.swimming);
        onDeck = Math.max(onDeck, t80.pos.z - 15);
      }
      expect(swam, `down ${down}`).toBe(down);
      expect(pt76.roadTrack!.distM, `down ${down}`).toBeGreaterThan(crossing.endM + 60);
      if (down) {
        expect(t80.roadTrack!.distM).toBeLessThan(crossing.startM);
        expect(t80.heldAtBridge).toBeTruthy();
        expect(pt76.swimming).toBeFalsy();
      } else {
        expect(t80.roadTrack!.distM).toBeGreaterThan(crossing.endM + 60);
        expect(onDeck).toBeGreaterThan(1.4);
      }
    }
  });

  it('holds the campaign column at the river until engineers open the crossing, and remembers it in a save', () => {
    const start = (): { c: CampaignState; x: ReturnType<typeof frontCrossings>[number] } => {
      const c = createCampaignAtStage('stage-5-last-stand', 'normal', 11);
      const front = c.fronts.find((f) => f.id === 'south')!;
      const x = frontCrossings(c, 'south').find((y) => y.site.id === 'nupsvotn')!;
      front.active = true;
      front.progressPct = x.startPct - 0.3;
      return { c, x };
    };
    const { c, x } = start();
    const drop = report({ bridgesDropped: [{ id: x.site.id, gapAtM: 200 }], sortieDurationS: 600 });
    let hit = resolveCampaignTurn(c, drop);
    const open = resolveCampaignTurn(start().c, report({ sortieDurationS: 600 }));
    const tanks = (s: CampaignState) => s.formations.filter((f) => f.faction === 'soviet' && f.frontId === 'south' && f.kind === 'armour-column').flatMap((f) => f.units).filter((u) => !u.destroyed);
    expect(isBridgeDown(hit, x.site.id)).toBe(true);
    expect(isBridgeDown(open, x.site.id)).toBe(false);
    const heavy = tanks(hit).filter((u) => !canSwim(u.typeId));
    expect(heavy.length).toBeGreaterThan(0);
    expect(heavy.every((u) => u.heldAtBridge === x.site.id)).toBe(true);
    expect(tanks(hit).some((u) => canSwim(u.typeId) && u.heldAtBridge)).toBe(false);

    hit = parseCampaignSave(serializeCampaignSave(createCampaignSave(hit))).campaign;
    expect(hit.bridges![x.site.id]!.workLeftH).toBeGreaterThan(0);
    const spawned = spawnCampaignWorldTargets(hit, land, [...types.values()]);
    expect(spawned.find((g) => g.uid === bridgeUid(x.site.id))!.destroyed).toBe(true);
    const route = south.totalM;
    for (const u of heavy) {
      const g = spawned.find((t) => t.uid === u.uid);
      if (g?.roadTrack) expect(g.roadTrack.distM / route * 100, u.uid).toBeLessThan(x.startPct);
    }

    let turns = 0;
    while (isBridgeDown(hit, x.site.id) && turns < 12) {
      hit = resolveCampaignTurn(hit, report({ sortieDurationS: 600 }));
      turns++;
    }
    expect(turns).toBeGreaterThan(0);
    expect(turns).toBeLessThan(12);
    expect(bridgeRepairHours(bridgeLengthM(x.site))).toBeGreaterThan(bridgeRepairHours(30));
    expect(tanks(hit).some((u) => u.heldAtBridge === x.site.id)).toBe(false);
    // A NATO column going the other way stops on its own side.
    const c2 = start().c;
    c2.bridges = { [x.site.id]: { damage: 1, workLeftH: 5, gapAtM: 100 } };
    expect(natoStopPct(c2, 'south', x.endPct + 2, x.startPct - 2)).toBeGreaterThan(x.endPct);
  });
});
