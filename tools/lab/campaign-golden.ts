// Proof that a change to how campaigns are stored changes nothing in the war: plays whole campaigns by script and writes everything the
// campaign code produces (state, tasking, forecast, order of battle, world targets). Run before and after, then compare the two folders.
//   npx vite-node tools/lab/campaign-golden.ts <out-folder> [seeds] [pack:difficulty]
// Give the last one to run the four parts side by side. Seeds 3 and up are flown by a pilot good enough to win.
import '../../src/data/aircraft'; // the weapons, guns and missiles too
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as E from '../../src/campaign/engine';
import { buildOrderOfBattle } from '../../src/campaign/oob';
import type { CampaignState } from '../../src/campaign/engine';
import { buildBriefingDossier } from '../../src/campaign/narrative';
import { Rng } from '../../src/sim';
import { groundContent } from '../../src/data/ground';
import { flyByScript as fly } from './war-script';

const [out = '/tmp/golden', n = '6', only = ''] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const flat = () => 0;
const look = (c: CampaignState): unknown => ({
  state: E.withoutRoutePoints(c), route: c.fronts.map((f) => [f.id, f.route.length, f.route[0], f.route.at(-1)]),
  missions: E.generateMissions(c), frag: E.listFraggableTargets(c), forecast: E.buildStrategicForecast(c), oob: buildOrderOfBattle(c), ato: E.buildTheaterAto(c, [] as never),
  caps: E.computeSovietCapZones(c), awacs: E.computeAwacsOrbits(c), milestones: E.upcomingMilestones(c), supply: E.supplyReport(c), clock: E.formatCampaignClockForState(c),
  world: E.spawnCampaignWorldTargets(c, flat, groundContent().types).map((g) => [g.uid, (g as { typeId?: string }).typeId ?? g.type?.id, Math.round(g.pos.x), Math.round(g.pos.y)]),
});
// The briefing room: what it says and who flies along. Names of the doctrine are left out, they were Iceland's for every campaign once.
const brief = (c: CampaignState): unknown => E.generateMissions(c).map((m) => [buildBriefingDossier(c, m), (({ packId: _a, packName: _b, factionName: _c, ...p }) => p)(E.buildStrikePackage(c, m, {} as never))]);
const sum: string[] = [];
writeFileSync(`${out}/packs.json`, JSON.stringify(E.theaterPacks(), null, 1));
if (!only || only === 'iceland-1986:normal') {
  const extra = [...E.DEV_CAMPAIGN_STAGES.map((s) => { const c = E.createCampaignAtStage(s.id, 'normal', 77); return [s, look(c), brief(c)]; }),
    (() => { const c = E.createQuickCombatTheatre({ difficulty: 'normal', weather: 'fair', timeOfDay: 'midday' } as never); return [E.withoutRoutePoints(c), E.generateQuickCombatMissions(c)]; })()];
  writeFileSync(`${out}/extra.json`, JSON.stringify(extra, null, 1));
}
for (const pack of ['iceland-1986', 'oslo-1986'] as const) for (const diff of ['normal', 'hard'] as const) for (let s = 0; s < +n; s++) {
  if (only && only !== `${pack}:${diff}`) continue;
  const r = new Rng(500 + s);
  let c = E.newCampaignForPack(pack, { difficulty: diff, seed: 100 + s * 37, tempo: s % 2 ? 'onslaught' : 'standard' } as never);
  const log: unknown[] = [look(c)];
  for (let i = 0; i < 70 && c.status === 'active'; i++) {
    if (i % 5 === 4 && c.hostilitiesOpen) c = E.advanceCampaignRest(c, 6);
    else { const ms = E.generateMissions(c); c = E.resolveCampaignTurn(c, fly(c, ms[Math.min(ms.length - 1, Math.floor(r.next() * ms.length))]!, r, s >= 3)); }
    // A save and a load, the way the game does it.
    if (i % 7 === 3) c = E.ensureCampaignAccounting(JSON.parse(JSON.stringify(E.withoutRoutePoints(c))));
    log.push(look(c));
    if (i % 4 === 1) log.push(brief(c));
  }
  log.push(E.generateMissions(c));
  const text = JSON.stringify(log, null, s === 0 ? 1 : 0);
  if (s === 0) writeFileSync(`${out}/${pack}-${diff}.json`, text);
  sum.push(`${pack} ${diff} ${s} ${c.status} turns ${log.length - 2} ${createHash('sha1').update(JSON.stringify(log)).digest('hex')}`);
}
writeFileSync(`${out}/sums-${only.replace(':', '-') || 'all'}.txt`, sum.join('\n') + '\n'); console.log(sum.join('\n'));
