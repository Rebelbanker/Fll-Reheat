// Win and loss counts per fight. npx vite-node tools/lab/tally.ts [seeds] [id-prefix]
import { SCENARIOS } from './scenarios';
import { runFight } from './fights';
const n = Number(process.argv[2] ?? 20); const pre = process.argv[3] ?? "ltg"; const from = Number(process.argv[4] ?? 1);
for (const sc of SCENARIOS.filter((s) => s.id.startsWith(pre))) {
  let busy = 0, on = 0, b = 0, r = 0, bs = 0, rs = 0; const how: Record<string, number> = {}; const mine: Record<string, number> = {};
  for (let s = from; s < from + n; s++) {
    const f = runFight(sc, s); busy += f.busyS / n; on += f.onStrikeS / n;
    for (const l of f.losses) { if (l.side === 'blue') { b++; const w = l.id === 'tsr2' ? 'TSR2' : l.how; how[w] = (how[w] ?? 0) + 1; } else r++; }
    for (const x of f.shots) if (x.side === 'blue') { const w = `${x.outcome}${x.fooledBy ? '/' + x.fooledBy : ''}`; mine[w] = (mine[w] ?? 0) + 1; }
    for (const x of f.shots) x.side === 'blue' ? bs++ : rs++;
  }
  console.log(sc.id.padEnd(12), `blue lost ${b}/${2 * n}  red lost ${r}/${2 * n}  shots blue ${bs} red ${rs}  busy ${busy.toFixed(0)}s on-tsr2 ${on.toFixed(0)}s`, JSON.stringify(how), JSON.stringify(mine));
}
