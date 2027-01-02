// Whole campaigns played by script, for balance: `npm run campaign-lab`.
// Each pilot policy picks missions off the real tasking board and brings home a set number of kills.
import '../../src/data/aircraft'; // the weapons, guns and missiles too
import { advanceCampaignRest, generateMissions, liveCount, newCampaign, resolveCampaignTurn, bridgeAhead, type CampaignState, type GeneratedMission, type SortieReport } from '../../src/campaign/engine';
import type { CampaignTempoId } from '../../src/campaign/theater';
import { Rng } from '../../src/sim';

interface Pilot { name: string; kills: [number, number]; loseP: number; pick: (ms: GeneratedMission[], c: CampaignState, r: Rng) => GeneratedMission; }
const first = (ms: GeneratedMission[]) => ms[0]!;
const rnd = (ms: GeneratedMission[], _c: CampaignState, r: Rng) => ms[Math.min(ms.length - 1, Math.floor(r.next() * ms.length))]!;
const smart = (ms: GeneratedMission[], c: CampaignState) => {
  const t = ms.find((m) => m.focusId === 'tf-deso');
  const col = ms.filter((m) => m.id.includes('-cas-')).sort((a, b) => a.targetX - b.targetX)[0];
  return (t && c.turn < 7 ? t : col) ?? t ?? ms[0]!;
};
// Goes for what feeds the war: supply ships and trucks.
const supply = (ms: GeneratedMission[], c: CampaignState) =>
  ms.find((m) => m.focusId === 'tf-supply') ?? (c.turn < 6 ? ms.find((m) => m.focusId === 'tf-deso') : undefined)
  ?? ms.find((m) => m.id.includes('-log-')) ?? smart(ms, c);
const PILOTS: Pilot[] = [
  { name: 'none (crashes 0)', kills: [0, 0], loseP: 0, pick: rnd },
  { name: 'novice, random', kills: [0, 2], loseP: 0.35, pick: rnd },
  { name: 'average, first', kills: [1, 4], loseP: 0.15, pick: first },
  { name: 'average, random', kills: [1, 4], loseP: 0.15, pick: rnd },
  { name: 'average, smart', kills: [1, 4], loseP: 0.15, pick: smart },
  { name: 'average, supply', kills: [1, 4], loseP: 0.15, pick: supply },
  { name: 'good, random', kills: [3, 7], loseP: 0.05, pick: rnd },
  { name: 'good, smart', kills: [3, 7], loseP: 0.05, pick: smart },
];
function fly(c: CampaignState, m: GeneratedMission, p: Pilot, r: Rng): SortieReport {
  const n = p.kills[0] + Math.floor(r.next() * (p.kills[1] - p.kills[0] + 1));
  const pool = [...c.taskForces.filter((t) => t.id === m.focusId).flatMap((t) => t.ships), ...c.formations.filter((f) => f.id === m.focusId).flatMap((f) => f.units)].filter((u) => !u.destroyed);
  const lost = r.next() < p.loseP;
  const bridge = m.id.includes('bridge') && n > 0 ? c.fronts.map((f) => bridgeAhead(c, f)).find((b) => b && m.id.endsWith(b.site.id)) : null;
  // Runway first on an airfield strike.
  if (m.kind === 'AIRFIELD-STRIKE') pool.sort((a, b) => Number(b.typeId === 'runway') - Number(a.typeId === 'runway'));
  return {
    missionId: m.id, kind: m.kind, focusId: m.focusId, destroyedUids: c.hostilitiesOpen ? pool.slice(0, n).map((u) => u.uid) : [], reconConfirmed: m.kind === 'RECON' && n > 0,
    destroyedAirIds: [],
    playerCrashed: lost, landedAtAirfield: lost ? null : 'BIKF', airKills: 0, wingmanFlew: true, wingmanKills: 0, wingmanLost: r.next() < p.loseP / 2, sortieDurationS: 2400,
    bridgesDropped: bridge ? [{ id: bridge.site.id, gapAtM: 20 }] : [], bridgeDamage: {},
  } as SortieReport;
}
const verbose = process.argv.includes('--log');
const N = Number(process.argv.find((a) => a.startsWith('--n='))?.slice(4) ?? 40);
const MAX = 60;
const only = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
for (const tempo of ['easy', 'standard', 'hard', 'onslaught'] as CampaignTempoId[]) {
  if (only('tempo') && only('tempo') !== tempo) continue;
  for (const p of PILOTS) {
    if (only('pilot') && !p.name.includes(only('pilot')!)) continue;
    const ends: Record<string, number> = {}; const turns: number[] = []; const hours: number[] = []; const board: number[] = []; const af: number[] = []; const dry: number[] = []; const relief: number[] = [];
    for (let s = 0; s < (verbose ? 1 : N); s++) {
      const r = new Rng(9000 + s);
      let c = newCampaign('normal', 100 + s * 37, tempo);
      let i = 0; let dryTurns = 0;
      while (c.status === 'active' && i++ < MAX) {
        if ((c.squadron.fatiguePct ?? 0) >= 75 && c.hostilitiesOpen) { c = advanceCampaignRest(c, 6); continue; }
        const ms = generateMissions(c); board.push(ms.length);
        c = resolveCampaignTurn(c, fly(c, p.pick(ms, c, r), p, r));
        if (c.fronts.some((f) => f.active && (c.supply?.atFront[f.id] ?? 1) <= 0)) dryTurns++;
        if (verbose) console.log(tempo, p.name, `t${c.turn} ${c.elapsedHours}h N${c.fronts[0]!.progressPct}% S${c.fronts[1]!.progressPct}% nato ${c.fronts.map((f) => f.natoStrength)} ships ${c.taskForces.map((t) => liveCount(t.ships))} ground ${c.formations.filter((f) => f.faction === 'soviet').map((f) => `${f.id}:${liveCount(f.units)}`)} air ${c.natoAirSuperiorityPct} jets ${c.squadron.airframesAvailable} stores ${c.supply!.ashoreLoads}/${c.supply!.atFront.north}/${c.supply!.atFront.south} trucks ${c.supply!.truckPool} convoys ${c.natoConvoys!.map((v) => liveCount(v.ships))} NATO@ ${c.formations.filter((f) => f.faction === 'nato' && f.kind === 'armour-column').map((f) => `${f.id}:${liveCount(f.units)}@${f.routeProgressPct}`)} fields ${c.airfields.filter((a) => a.owner !== 'nato').map((a) => `${a.id}:${a.owner}:${a.airheadStage}`)}`);
      }
      ends[c.status] = (ends[c.status] ?? 0) + 1; turns.push(c.turn); hours.push(c.elapsedHours); af.push(c.squadron.airframesAvailable); dry.push(dryTurns); relief.push(c.natoConvoys!.reduce((k, v) => k + v.ships.filter((x) => !x.destroyed && x.typeId === 'ship-nato-transport').length, 0));
    }
    const q = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return `${b[0]}/${b[b.length >> 1]}/${b[b.length - 1]}`; };
    console.log(`${tempo.padEnd(10)} ${p.name.padEnd(18)} ${JSON.stringify(ends).padEnd(44)} turns ${q(turns).padEnd(10)} hours ${q(hours).padEnd(12)} board ${q(board)} jets left ${q(af)} dry turns ${q(dry)} transports ${q(relief)}`);
  }
}
