import '../../src/data/aircraft'; // the weapons, guns and missiles too
import { advanceCampaignRest, generateMissions, liveCount, newCampaign, resolveCampaignTurn, bridgeAhead, type CampaignState, type GeneratedMission, type SortieReport } from '../../src/campaign/engine';
import { GroundWarSystem, Rng, type GroundTarget } from '../../src/sim';
import { LiveWar } from '../../src/app/liveWar';
import { liveRoadProgress } from '../../src/app/debriefCollector';
import { groundContent } from '../../src/data/ground';
import { isDarkAt } from '../../src/campaign/daylight';
import { roadPace } from '../../src/campaign/roadMarch';
import { NORTH_ROUTE, SOUTH_ROUTE, HOT_HOUR, buildSortieDisembarkQueues, campaignBridges, landSortie, runClock, spawnCampaignWorldTargets, takeoffHour } from '../../src/campaign/engine';
// --live flies every sortie the way the game does: 50 minutes with the war clock running and the vehicles driven one by one, then the turnaround.
const LIVE = process.argv.includes('--live');
const SORTIE_S = 3000;
function flyLive(c: CampaignState, rep: SortieReport): CampaignState {
  const flat = () => 0, player = { x: -22_000, y: 0, z: 3000 }, routes = { north: NORTH_ROUTE, south: SOUTH_ROUTE };
  const ground: GroundTarget[] = spawnCampaignWorldTargets(c, flat, groundContent().types);
  const gw = new GroundWarSystem({ zones: [], routes, hostilitiesOpen: c.hostilitiesOpen, seed: c.seed + c.turn * 313, dark: isDarkAt(c, c.elapsedHours), roadPace: (id, f) => roadPace(c, id, f * 100), bridges: campaignBridges(c), disembarkQueue: buildSortieDisembarkQueues(c, groundContent().types) });
  const live = new LiveWar(c, groundContent().types, flat);
  const kills = new Set(rep.destroyedUids);
  for (let t = 1; t <= SORTIE_S; t++) {
    gw.step(1, ground, player, flat);
    if (t === 1500) for (const g of ground) if (kills.has(g.uid)) { g.destroyed = true; g.killedBy = 'player' as never; }
    if (live.due(t)) {
      const { add } = live.advance(t, { ground, player, routes });
      ground.push(...add); gw.alreadyAshore(new Set(add.map((g) => g.uid))); gw.setConditions(isDarkAt(live.campaign, live.campaign.elapsedHours), live.campaign.hostilitiesOpen);
    }
  }
  live.advance(SORTIE_S, { ground, player, routes });
  const home = landSortie(c, live.campaign, { ...rep, ...liveRoadProgress(ground, routes), sortieDurationS: SORTIE_S, disembarkedCargoUids: [...gw.disembarkedUids] });
  let next = home; const to = home.hostilitiesOpen ? takeoffHour(home) : HOT_HOUR;
  while (next.status === 'active' && next.elapsedHours < to - 1e-6) next = runClock(next, to).state;
  return next;
}
type P = { name: string; repairH?: number; kills: [number, number]; loseP: number; pick: (ms: GeneratedMission[], c: CampaignState, r: Rng) => GeneratedMission };
const cat = (m: GeneratedMission) => m.id.includes('-cas-') ? 'column' : m.id.includes('-log-') ? 'trucks' : m.id.includes('bridge') ? 'bridge' : m.id.includes('-oca-') ? 'airfield' : m.id.includes('-sead-') ? 'sead' : m.id.includes('-lib-') ? 'liberation' : m.focusId === 'tf-deso' ? (m.title.includes('Gunfire') ? 'gunfire' : 'landing-ships') : m.focusId === 'tf-kug' ? 'missile-ships' : m.focusId === 'tf-kpug' ? 'carrier-group' : m.focusId === 'tf-supply' ? 'supply-ships' : m.kind;
const rnd = (ms: GeneratedMission[], _c: CampaignState, r: Rng) => ms[Math.min(ms.length - 1, Math.floor(r.next() * ms.length))]!;
const pref = (...ks: string[]) => (ms: GeneratedMission[], c: CampaignState, r: Rng) => { for (const k of ks) { const a = ms.filter((m) => cat(m) === k); if (a.length) return k === 'column' ? a.sort((x, y) => x.targetX - y.targetX)[0]! : a[0]!; } return rnd(ms, c, r); };
const avg = { kills: [1, 4] as [number, number], loseP: 0.15 };
const smart = (ms: GeneratedMission[], c: CampaignState, r: Rng) => pref(...(c.turn < 7 ? ['landing-ships', 'column'] : ['column', 'landing-ships']))(ms, c, r);
const PS: P[] = [
  { name: 'nothing', kills: [0, 0], loseP: 0, pick: rnd },
  { name: 'novice random', kills: [0, 2], loseP: 0.35, pick: rnd },
  { name: 'avg random', ...avg, pick: rnd }, { name: 'avg smart', ...avg, pick: smart },
  { name: 'only columns', ...avg, pick: pref('column') }, { name: 'only landing', ...avg, pick: pref('landing-ships') },
  { name: 'only airfields', ...avg, pick: pref('airfield') }, { name: 'only sead', ...avg, pick: pref('sead') },
  { name: 'only bridges', ...avg, pick: pref('bridge') }, { name: 'only trucks', ...avg, pick: pref('trucks', 'supply-ships') },
  { name: 'kiev then smart', ...avg, pick: (ms, c, r) => (c.taskForces.some((t) => t.ships.some((u) => u.typeId === 'ship-kiev' && !u.destroyed)) ? pref('carrier-group', 'landing-ships', 'column') : smart)(ms, c, r) },
  // Runway strikes (ADR-080): 'jp' is the low JP233 run (longer closure, more jets lost), 'lgb' four Paveways from height.
  { name: 'runway jp then smart', ...avg, loseP: 0.3, repairH: 9.5, pick: (ms, c, r) => (c.squadron.roster && c.turn % 3 === 0 ? pref('airfield', 'landing-ships', 'column') : smart)(ms, c, r) },
  { name: 'runway lgb then smart', ...avg, repairH: 4.5, pick: (ms, c, r) => (c.turn % 3 === 0 ? pref('airfield', 'landing-ships', 'column') : smart)(ms, c, r) },
  { name: 'one runway strike', ...avg, loseP: 0, repairH: 12, kills: [0, 0], pick: (ms, c, r) => pref('airfield')(ms, c, r) },
  { name: 'only runway jp', ...avg, loseP: 0.3, repairH: 9.5, pick: pref('airfield') }, { name: 'only runway lgb', ...avg, repairH: 4.5, pick: pref('airfield') },
  { name: 'only carrier', ...avg, pick: pref('carrier-group') }, { name: 'good smart', kills: [3, 7], loseP: 0.05, pick: smart },
];
function fly(c: CampaignState, m: GeneratedMission, p: P, r: Rng): SortieReport {
  const n = p.name === 'one runway strike' && m.kind === 'AIRFIELD-STRIKE' && c.score.airfieldsDisabled === 0 ? 1 : p.kills[0] + Math.floor(r.next() * (p.kills[1] - p.kills[0] + 1));
  const pool = [...c.taskForces.filter((t) => t.id === m.focusId).flatMap((t) => t.ships), ...c.formations.filter((f) => f.id === m.focusId).flatMap((f) => f.units)].filter((u) => !u.destroyed);
  const lost = r.next() < p.loseP;
  const b = m.id.includes('bridge') && n > 0 ? c.fronts.map((f) => bridgeAhead(c, f)).find((x) => x && m.id.endsWith(x.site.id)) : null;
  if (m.kind === 'AIRFIELD-STRIKE') pool.sort((a, x) => Number(x.typeId === 'runway') - Number(a.typeId === 'runway'));
  const cut = m.kind === 'AIRFIELD-STRIKE' && p.repairH ? pool[0] : undefined; // a runway run hits the runway and at most one thing more
  return { missionId: m.id, kind: m.kind, focusId: m.focusId, ...(cut ? { runwayRepairH: { [cut.uid]: p.repairH! } } : {}), destroyedUids: c.hostilitiesOpen ? pool.slice(0, cut ? Math.min(2, n) : n).map((u) => u.uid) : [], reconConfirmed: m.kind === 'RECON' && n > 0, destroyedAirIds: [], playerCrashed: lost, landedAtAirfield: lost ? null : 'BIKF', airKills: 0, wingmanFlew: true, wingmanKills: 0, wingmanLost: r.next() < p.loseP / 2, sortieDurationS: 2400, bridgesDropped: b ? [{ id: b.site.id, gapAtM: 20 }] : [], bridgeDamage: {} } as unknown as SortieReport;
}
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const tempo = (arg('tempo') ?? 'standard') as never; const diff = (arg('diff') ?? 'normal') as never; const N = Number(arg('n') ?? 20);
const med = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? `${b[0]}/${b[b.length >> 1]}/${b[b.length - 1]}` : '-'; };
for (const p of PS) {
  if (arg('pilot') && !p.name.includes(arg('pilot')!)) continue;
  const ends: Record<string, number> = {}, offered: Record<string, number> = {}, picked: Record<string, number> = {}, story: Record<string, number> = {};
  const hours: number[] = [], sorties: number[] = [], maxF: number[] = [], peakH: number[] = [], tail: number[] = [], air: number[] = [], jets: number[] = [], relT: number[] = [], north: number[] = [], south: number[] = [], noCol: number[] = [], fo: number[] = [], reasons: Record<string, number> = {};
  let boards = 0, dry = 0, crat = 0, steps = 0;
  for (let s = 0; s < N; s++) {
    const r = new Rng(9000 + s); let c = newCampaign(diff, 100 + s * 37, tempo); let i = 0, mx = 0, ph = 0, fl = 0, mn = 0, ms2 = 0, nc = 0, tailS = 0, foT: number | null = null, rel: number | null = null;
    while (c.status === 'active' && i++ < 80) {
      if ((c.squadron.fatiguePct ?? 0) >= 75 && c.hostilitiesOpen) c = advanceCampaignRest(c, 6);
      else {
        const ms = generateMissions(c); boards++; for (const k of new Set(ms.map(cat))) offered[k] = (offered[k] ?? 0) + 1;
        const m = p.pick(ms, c, r); picked[cat(m)] = (picked[cat(m)] ?? 0) + 1; fl++; tailS++;
        c = LIVE ? flyLive(c, fly(c, m, p, r)) : resolveCampaignTurn(c, fly(c, m, p, r));
      }
      if (process.argv.includes('--trace')) console.log(c.elapsedHours.toFixed(1), c.fronts.map((f)=>`${f.id[0]}${f.progressPct.toFixed(1)}/${f.natoStrength}`).join(' '), 'sov', ['north','south'].map((k)=>c.formations.filter((x)=>x.faction==='soviet'&&x.kind==='armour-column'&&x.frontId===k).reduce((n,x)=>n+liveCount(x.units),0)).join('/'), 'nato', c.formations.filter((x)=>x.faction==='nato'&&x.kind==='armour-column').map((x)=>`${x.id.slice(12)}:${liveCount(x.units)}@${x.routeProgressPct?.toFixed(1)}`).join(' '), 'sup', c.natoAirSuperiorityPct, 'stores', JSON.stringify(c.supply!.atFront), c.supply!.ashoreLoads, 'fat', Math.round(c.squadron.fatiguePct!), c.airfields.filter((a)=>a.owner!=='nato').map((a)=>a.id+':'+a.airheadStage).join(' '));
      if (c.fronts.some((f) => f.active && (c.supply?.atFront[f.id] ?? 1) <= 0)) dry++; if (c.airfields.filter((a) => a.owner === 'soviet' && a.airheadStage === 'cratered').length) crat++; steps++;
      for (const e of c.lastDebrief?.storyEventsTriggered ?? []) story[(e as { id: string }).id] = (story[(e as { id: string }).id] ?? 0) + 1;
      const f = Math.max(...c.fronts.map((x) => x.progressPct)); if (f > mx) { mx = f; ph = c.elapsedHours; tailS = 0; }
      mn = Math.max(mn, c.fronts[0]!.progressPct); ms2 = Math.max(ms2, c.fronts[1]!.progressPct);
      if (c.turn > 5 && !c.formations.some((x) => x.faction === 'soviet' && x.kind === 'armour-column' && liveCount(x.units) > 0)) nc++;
      if (foT === null && c.airfields.some((a) => a.airheadStage === 'fighter-ops')) foT = c.elapsedHours;
      if (rel === null && c.natoReliefArrived) rel = c.elapsedHours;
    }
    ends[c.status] = (ends[c.status] ?? 0) + 1; const rs = (c.statusReason ?? '').slice(0, 28); reasons[rs] = (reasons[rs] ?? 0) + 1;
    hours.push(c.elapsedHours); sorties.push(fl); maxF.push(Math.round(mx)); peakH.push(ph); tail.push(tailS); air.push(c.natoAirSuperiorityPct); jets.push(c.squadron.airframesAvailable); north.push(Math.round(mn)); south.push(Math.round(ms2)); noCol.push(nc); if (foT !== null) fo.push(foT); if (rel !== null) relT.push(rel);
  }
  const nd = north.filter((v) => v >= 100).length; const pc = (o: Record<string, number>, d: number) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${Math.round(100 * v / d)}%`).join(', ');
  console.log(`== ${tempo} ${diff} ${p.name}: ${JSON.stringify(ends)} hours ${med(hours)} sorties ${med(sorties)} | furthest ${med(maxF)}% at h ${med(peakH)} (lost by north ${nd}; N ${med(north)} S ${med(south)}) | sorties after peak ${med(tail)} | turns with no column ${med(noCol)} | relief h ${med(relT)} | fighter base h ${med(fo)} in ${fo.length} | air ${med(air)} jets ${med(jets)} | dry ${Math.round(100*dry/steps)}% cratered ${Math.round(100*crat/steps)}%`);
  if (process.argv.includes('--more')) console.log(`   offered: ${pc(offered, boards)}\n   picked: ${pc(picked, boards)}\n   story per war: ${pc(story, N)}\n   ${JSON.stringify(reasons)}`);
}
