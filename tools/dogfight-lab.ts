// The dogfight lab: `npm run lab`. Runs today's AI without graphics and writes numbers and tracks.
//   --seeds N     runs of each fight (default 20)
//   --only text   only the fights whose id contains the text
//   --out dir     where to write (default shots/lab, which git ignores)
//   --jobs N      fights run side by side (default: one per processor, at most 4)
//   --no-probes   skip the spotting and performance tables
//   --reuse       do not fly the fights again; rebuild the report from those already in the --out folder
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { runFight } from './lab/fights';
import { aircraftTable } from './lab/perf';
import { FIGHTER_TYPES, SIGHT_GEOMETRIES, performance, spotting } from './lab/probes';
import { fightTable, perfTable, spottingTable, summarise, tracksCsv, tracksSvg, typeTable, type FightSummary } from './lab/report';
import { SCENARIOS, type LabScenario } from './lab/scenarios';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const seeds = Math.max(1, Number(opt('--seeds') ?? 20));
const only = opt('--only');
const out = opt('--out') ?? 'shots/lab';
const jobs = Math.max(1, Number(opt('--jobs') ?? Math.min(4, cpus().length)));
const part = (id: string) => join(out, 'tracks', `${id}.json`);
mkdirSync(join(out, 'tracks'), { recursive: true });

/** One fight, all its runs: the summary, and the first run's tracks. */
function fight(sc: LabScenario): void {
  const runs = [];
  for (let seed = 1; seed <= seeds; seed++) runs.push(runFight(sc, seed, seed === 1));
  writeFileSync(part(sc.id), JSON.stringify(summarise(sc, runs), null, 1));
  writeFileSync(join(out, 'tracks', `${sc.id}.csv`), tracksCsv(runs[0]!));
  writeFileSync(join(out, 'tracks', `${sc.id}.svg`), tracksSvg(runs[0]!, sc.title));
  console.log(`done ${sc.id}`);
}

/** The same fight in its own process, so several run at once. Same seed, same answer, whichever way it is run. */
const inChild = (id: string) => new Promise<void>((resolve, reject) => {
  const p = spawn(process.execPath, ['node_modules/vite-node/vite-node.mjs', 'tools/dogfight-lab.ts', '--child', id, '--seeds', String(seeds), '--out', out], { stdio: 'inherit' });
  p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`the fight ${id} failed`))));
});

async function main(): Promise<void> {
  const md: string[] = ['# Dogfight lab report', '', `Runs per fight: ${seeds}.`, ''];
  const json: Record<string, unknown> = { seeds };

  if (!args.includes('--no-probes')) {
    const sight = FIGHTER_TYPES.flatMap((t) => SIGHT_GEOMETRIES.map((g) => spotting(t, g)));
    const perf = FIGHTER_TYPES.map(performance);
    json.spotting = sight;
    json.performance = perf;
    md.push('## Spotting with no controller', '', 'Farthest range (km) at which each type picks up a silent, non-reheating TSR-2, and by what.', '',
      ...SIGHT_GEOMETRIES.map((g) => `- **${g.id}:** ${g.label}`), '', spottingTable(sight, FIGHTER_TYPES), '',
      '## The aeroplanes', '', 'What each could do: half internal fuel and a full set of missiles, worked out from its data file.', '', aircraftTable(FIGHTER_TYPES), '',
      '## What the AI pilot makes of them', '', perfTable(perf), '');
  }

  const chosen = SCENARIOS.filter((sc) => !only || sc.id.includes(only));
  if (args.includes('--reuse')) console.log('using the fights already flown');
  else if (jobs === 1) chosen.forEach(fight);
  else {
    const queue = [...chosen];
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      for (let sc = queue.shift(); sc; sc = queue.shift()) await inChild(sc.id);
    }));
  }
  const summaries = chosen.map((sc) => JSON.parse(readFileSync(part(sc.id), 'utf8')) as FightSummary);
  json.fights = summaries;
  md.push('## Fights', '', 'Each side has a ground controller. Pairs of numbers are blue / red. Blue is the Lightning pair or the scripted TSR-2.',
    'The TSR-2 flies straight at a set height with no countermeasures, so it shows what today’s enemies can do to a passive target, not your odds.',
    '"Decoyed" counts missiles whose seeker was pulled off by a flare, chaff or the sun at some point. Times are medians.', '',
    ...summaries.map((s) => `- **${s.scenario}:** ${s.title}`), '', fightTable(summaries), '', '## Speed, height and fuel in the fights', '', typeTable(summaries), '');

  writeFileSync(join(out, 'report.md'), md.join('\n'));
  writeFileSync(join(out, 'report.json'), JSON.stringify(json, null, 1));
  const plots = chosen.map((sc) => readFileSync(join(out, 'tracks', `${sc.id}.svg`), 'utf8'));
  writeFileSync(join(out, 'tracks.html'), `<!doctype html><meta charset="utf-8"><title>Dogfight lab tracks</title><body>${plots.join('\n')}</body>`);
  console.log(`wrote ${join(out, 'report.md')}`);
}

const childId = opt('--child');
if (childId) fight(SCENARIOS.find((sc) => sc.id === childId)!);
else await main();
