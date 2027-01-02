import '../../src/data/aircraft'; // the weapons, guns and missiles too
import * as E from '../../src/campaign/engine';
import type { CampaignState, GeneratedMission, SortieReport } from '../../src/campaign/engine';
import type { Rng } from '../../src/sim';

/** One mission of a war without flying it: how much an ordinary pilot, or a very good one, would destroy. For the campaign labs. */
export function flyByScript(c: CampaignState, m: GeneratedMission, r: Rng, ace: boolean): SortieReport {
  const pool = [...c.taskForces.filter((t) => t.id === m.focusId).flatMap((t) => t.ships), ...c.formations.filter((f) => f.id === m.focusId).flatMap((f) => f.units)].filter((u) => !u.destroyed);
  const k = ace ? 6 + Math.floor(r.next() * 8) : Math.floor(r.next() * 5), lost = !ace && r.next() < 0.12;
  const b = m.id.includes('bridge') && k > 0 ? c.fronts.map((f) => E.bridgeAhead(c, f)).find((x) => x && m.id.endsWith(x.site.id)) : null;
  return { missionId: m.id, kind: m.kind, focusId: m.focusId, destroyedUids: c.hostilitiesOpen ? pool.slice(0, k).map((u) => u.uid) : [], reconConfirmed: m.kind === 'RECON' && k > 0, destroyedAirIds: [], playerCrashed: lost, landedAtAirfield: lost ? null : E.theaterPackById(c.packId).homeBase, airKills: 0, wingmanFlew: true, wingmanKills: 0, wingmanLost: r.next() < 0.06, sortieDurationS: 2400, bridgesDropped: b ? [{ id: b.site.id, gapAtM: 20 }] : [], bridgeDamage: {} } as unknown as SortieReport;
}
