// Turns lab results into tables (Markdown), a page with track plots (HTML) and track files (CSV).
import { ft, mean, median } from './common';
import type { FightResult } from './fights';
import type { PerfResult, SightResult } from './probes';
import { SIGHT_GEOMETRIES } from './probes';
import type { LabScenario } from './scenarios';

const f0 = (v: number) => (Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '-');
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '-');
const secs = (v: number | null) => (v === null ? 'never' : `${Math.round(v)} s`);
const table = (head: string[], rows: string[][]) =>
  [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export function spottingTable(rows: SightResult[], types: string[]): string {
  return table(['Type', ...SIGHT_GEOMETRIES.map((g) => g.id)], types.map((type) => [
    type,
    ...SIGHT_GEOMETRIES.map((g) => {
      const r = rows.find((x) => x.type === type && x.geometry === g.id)!;
      return r.rangeKm === 0 ? '-' : `${f1(r.rangeKm)} ${r.by}`;
    }),
  ]));
}

export function perfTable(rows: PerfResult[]): string {
  return table(
    ['Type', 'Chase speed 500 ft (kt)', 'Chase speed 30,000 ft (kt / Mach)', 'Height kept off the target, low / high (m)', 'Chase burn 500 ft (kg/min)', 'Patrol speed (kt)', 'Patrol burn (kg/min)', 'Fuel at spawn (kg)', 'Patrol endurance (min)', 'Break turn (deg/s)', 'Speed lost in 6 s break (kt)', 'Best climb (m/s)'],
    rows.map((r) => [r.type, f0(r.lowKt), `${f0(r.highKt)} / ${r.highMach.toFixed(2)}`, `${f0(r.lowStrayM)} / ${f0(r.highStrayM)}`, f0(r.chaseBurnKgMin), f0(r.cruiseKt), f0(r.cruiseBurnKgMin), f0(r.startFuelKg), f0(r.enduranceMin), f1(r.breakTurnDegS), f0(r.breakSpeedLostKt), f0(r.climbMs)]),
  );
}

export interface FightSummary {
  scenario: string;
  title: string;
  runs: number;
  /** Blue is the scripted TSR-2: it has no AI, so it has no contacts or shots to report. */
  blueScripted: boolean;
  firstContactS: { blue: number | null; red: number | null };
  firstShotS: { blue: number | null; red: number | null };
  shotsPerRun: { blue: number; red: number };
  hitPct: { blue: number | null; red: number | null };
  decoyedPct: { blue: number | null; red: number | null };
  frontShotPct: { blue: number | null; red: number | null };
  gunBurstsPerRun: { blue: number; red: number };
  lossesPerRun: { blue: number; red: number };
  groundCrashes: number;
  closestKm: number | null;
  types: Array<{ type: string; side: string; topKt: number; meanKt: number; minAltFt: number; fuelUsedKg: number }>;
  weapons: Record<string, number>;
}

export function summarise(sc: LabScenario, runs: FightResult[]): FightSummary {
  const both = <T,>(f: (side: 'blue' | 'red') => T) => ({ blue: f('blue'), red: f('red') });
  const shotsOf = (side: 'blue' | 'red') => runs.flatMap((r) => r.shots.filter((s) => s.side === side));
  const pct = (side: 'blue' | 'red', test: (s: FightResult['shots'][number]) => boolean) => {
    const all = shotsOf(side);
    return all.length ? (100 * all.filter(test).length) / all.length : null;
  };
  const keys = [...new Set(runs.flatMap((r) => r.aircraft.map((a) => `${a.side}:${a.type}`)))];
  const weapons: Record<string, number> = {};
  for (const r of runs) for (const s of r.shots) weapons[`${s.side} ${s.weapon}`] = (weapons[`${s.side} ${s.weapon}`] ?? 0) + 1 / runs.length;
  const closest = runs.map((r) => r.closestKm).filter(Number.isFinite);
  return {
    scenario: sc.id, title: sc.title, runs: runs.length, blueScripted: Boolean(sc.tsr2),
    firstContactS: both((s) => median(runs.map((r) => r.firstContactS[s]).filter((v): v is number => v !== null))),
    firstShotS: both((s) => median(runs.map((r) => r.shots.find((x) => x.side === s)?.t).filter((v): v is number => v !== undefined))),
    shotsPerRun: both((s) => shotsOf(s).length / runs.length),
    hitPct: both((s) => pct(s, (x) => x.outcome === 'hit' || x.outcome === 'kill')),
    decoyedPct: both((s) => pct(s, (x) => x.fooledBy !== null)),
    frontShotPct: both((s) => pct(s, (x) => x.aspectDeg < 60)),
    gunBurstsPerRun: both((s) => mean(runs.map((r) => r.gunBursts[s]))),
    lossesPerRun: both((s) => mean(runs.map((r) => r.losses.filter((l) => l.side === s).length))),
    groundCrashes: runs.reduce((n, r) => n + r.losses.filter((l) => l.how.endsWith('flew into the ground') || l.how.endsWith('flew into the ground or the sea')).length, 0),
    closestKm: closest.length ? median(closest) : null,
    types: keys.map((k) => {
      const [side, type] = k.split(':') as [string, string];
      const a = runs.flatMap((r) => r.aircraft.filter((x) => x.side === side && x.type === type));
      return {
        type, side, topKt: Math.max(...a.map((x) => x.topKt)), meanKt: mean(a.map((x) => x.meanKt)),
        minAltFt: ft(Math.min(...a.map((x) => x.minAltM))), fuelUsedKg: mean(a.map((x) => x.fuelUsedKg)),
      };
    }),
    weapons,
  };
}

type Pair = { blue: number | null; red: number | null };
const pctText = (v: number | null) => (v === null ? '-' : `${Math.round(v)} %`);

export function fightTable(s: FightSummary[]): string {
  return table(
    ['Scenario', 'First contact (blue / red)', 'First shot', 'Missiles per run', 'Hit', 'Decoyed', 'Fired from front', 'Gun bursts per run', 'Losses per run', 'Ground crashes', 'Closest (km)'],
    s.map((x) => {
      const pair = (v: Pair, f: (n: number | null) => string, blueMeansNothing = true) =>
        `${x.blueScripted && blueMeansNothing ? '-' : f(v.blue)} / ${f(v.red)}`;
      return [
        x.scenario, pair(x.firstContactS, secs), pair(x.firstShotS, secs), pair(x.shotsPerRun, (v) => f1(v ?? 0)), pair(x.hitPct, pctText),
        pair(x.decoyedPct, pctText), pair(x.frontShotPct, pctText), pair(x.gunBurstsPerRun, (v) => f1(v ?? 0)),
        pair(x.lossesPerRun, (v) => f1(v ?? 0), false), String(x.groundCrashes), x.closestKm === null ? '-' : f1(x.closestKm),
      ];
    }),
  );
}

export function typeTable(s: FightSummary[]): string {
  return table(
    ['Scenario', 'Side', 'Type', 'Top speed (kt)', 'Mean speed (kt)', 'Lowest (ft)', 'Fuel used (kg)'],
    s.flatMap((x) => x.types.map((t) => [x.scenario, t.side, t.type, f0(t.topKt), f0(t.meanKt), f0(t.minAltFt), f0(t.fuelUsedKg)])),
  );
}

export function tracksCsv(r: FightResult): string {
  return ['time_s,aircraft,east_m,north_m,height_m,speed_kt,mode',
    ...r.tracks.map((p) => `${p.t},${p.id},${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.altM)},${Math.round(p.kt)},${p.mode}`)].join('\n') + '\n';
}

const BLUES = ['#1f5fbf', '#3aa0e8', '#0b3a75'];
const REDS = ['#c0392b', '#e67e22', '#7b241c'];

/** Plan view (north up) and height against time for one run. Dots mark missile launches, crosses mark losses. */
export function tracksSvg(r: FightResult, title: string): string {
  const ids = [...new Set(r.tracks.map((p) => p.id))];
  const side = (id: string) => r.aircraft.find((a) => a.id === id)?.side ?? 'red';
  const colour = new Map<string, string>();
  let b = 0;
  let rd = 0;
  for (const id of ids) colour.set(id, side(id) === 'blue' ? BLUES[b++ % 3]! : REDS[rd++ % 3]!);
  const xs = r.tracks.map((p) => p.x);
  const ys = r.tracks.map((p) => p.y);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 10_000) * 1.1;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const P = 520;
  const px = (x: number) => 20 + ((x - cx) / span + 0.5) * P;
  const py = (y: number) => 40 + (0.5 - (y - cy) / span) * P;
  const tMax = Math.max(...r.tracks.map((p) => p.t), 1);
  const zMax = Math.max(...r.tracks.map((p) => p.altM), 1000);
  const tx = (t: number) => 600 + (t / tMax) * 380;
  const ty = (z: number) => 40 + P - (z / zMax) * P;
  const line = (pts: string[], c: string) => `<polyline fill="none" stroke="${c}" stroke-width="1.5" points="${pts.join(' ')}"/>`;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600" width="1000" height="600" font-family="sans-serif" font-size="12">`,
    `<rect width="1000" height="600" fill="#fff"/><text x="20" y="20" font-size="14">${title} (run ${r.seed})</text>`,
    `<rect x="20" y="40" width="${P}" height="${P}" fill="none" stroke="#ccc"/><rect x="600" y="40" width="380" height="${P}" fill="none" stroke="#ccc"/>`,
    `<text x="26" y="${P + 34}">Plan view, north up, ${Math.round(span / 1000)} km square</text>`,
    `<text x="606" y="${P + 34}">Height 0 to ${f0(ft(zMax))} ft over ${Math.round(tMax)} s</text>`,
  ];
  ids.forEach((id, i) => {
    const pts = r.tracks.filter((p) => p.id === id);
    const c = colour.get(id)!;
    out.push(line(pts.map((p) => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`), c), line(pts.map((p) => `${tx(p.t).toFixed(1)},${ty(p.altM).toFixed(1)}`), c));
    out.push(`<circle cx="${px(pts[0]!.x)}" cy="${py(pts[0]!.y)}" r="4" fill="none" stroke="${c}"/>`);
    out.push(`<text x="${28}" y="${56 + i * 15}" fill="${c}">${id}</text>`);
  });
  const at = (id: string, t: number) => {
    const pts = r.tracks.filter((p) => p.id === id && p.t <= t);
    return pts[pts.length - 1];
  };
  for (const s of r.shots) {
    const id = r.aircraft.find((a) => a.id === s.shooter)?.id;
    const p = id ? at(id, s.t) : undefined;
    if (p) out.push(`<circle cx="${px(p.x)}" cy="${py(p.y)}" r="3" fill="${colour.get(p.id)}"/><circle cx="${tx(p.t)}" cy="${ty(p.altM)}" r="3" fill="${colour.get(p.id)}"/>`);
  }
  for (const l of r.losses) {
    const p = at(l.id, l.t);
    if (p) out.push(`<text x="${px(p.x) - 5}" y="${py(p.y) + 5}" font-size="18" fill="${colour.get(p.id)}">✕</text>`);
  }
  out.push('</svg>');
  return out.join('\n');
}
