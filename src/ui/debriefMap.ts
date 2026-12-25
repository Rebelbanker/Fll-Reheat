import { natoPosition, REPORTED_WITHIN_M, theaterPackById, type CampaignState } from '../campaign/engine';
import type { TheaterPackId } from '../campaign/types';
import type { TacviewTape } from '../mission/tacviewTape';
import type { WorldMapVectors } from '../world/loadWorld';
import { airfields } from '../data/airfields';
import { DEFAULT_MAP_LAYERS, drawBaseTheater, theaterBoundsForPack } from './theaterMap';

// The still map on the debrief's result page: where the flight went, what it hit, and what NATO now has on the chart around there.

export interface DebriefMapData {
  tape: TacviewTape | null;
  /** Where the flight's own kills were. */
  hits: ReadonlyArray<{ x: number; y: number }>;
  target: { x: number; y: number; name: string } | null;
  packId: TheaterPackId;
  homeId: string;
  groundAt?: (x: number, y: number) => number;
  mapVectors?: WorldMapVectors | null;
}

const BLUE = '#7cc4ff';
const RED = '#ff6b5e';
const AMBER = '#ffb45c';
const YELLOW = '#ffd24a';

export function drawDebriefMap(canvas: HTMLCanvasElement, d: DebriefMapData, c: CampaignState | null, newlyFound: ReadonlySet<string>): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const u = W / 640; // the page draws it 640 wide; lines and letters grow with the pixels
  const home = airfields().find((a) => a.id === d.homeId);
  const path = d.tape?.frames.map((f) => f.player) ?? [];
  const pts = [...path, ...d.hits, ...(d.target ? [d.target] : []), ...(home ? [home] : [])];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const halfW = Math.max(26_000, (Math.max(...xs) - Math.min(...xs)) * 0.58, (Math.max(...ys) - Math.min(...ys)) * 0.62 * (W / H));
  const halfH = (halfW * H) / W;
  const vp = { xMin: cx - halfW, xMax: cx + halfW, yMin: cy - halfH, yMax: cy + halfH };
  const px = (x: number): number => ((x - vp.xMin) / (halfW * 2)) * W;
  const py = (y: number): number => (1 - (y - vp.yMin) / (halfH * 2)) * H;
  // The chart's own lettering is made for a map of ordinary size, so it is drawn at that size and scaled up.
  ctx.save();
  ctx.scale(u, u);
  drawBaseTheater(ctx, W / u, H / u, vp, { ...DEFAULT_MAP_LAYERS, grid: false }, d.groundAt, theaterBoundsForPack(d.packId), d.packId, d.mapVectors);
  ctx.restore();

  const taken: Array<[number, number, number, number]> = [];
  /** Write beside a point, on the first side that is free and on the map; leave it out if none is. */
  const label = (text: string, x: number, y: number, color: string, must = false): void => {
    ctx.font = `${must ? 700 : 600} ${13 * u}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const w = ctx.measureText(text).width;
    const h = 15 * u;
    const g = 11 * u;
    const spots: Array<[number, number]> = [[x + g, y - h / 2], [x - g - w, y - h / 2], [x - w / 2, y - g - h], [x - w / 2, y + g], [x + g, y + g], [x + g, y - g - h]];
    const free = spots.find(([a, b]) => a > 4 && b > 4 && a + w < W - 4 && b + h < H - 4 && !taken.some(([p, q, r, s]) => a < p + r && a + w > p && b < q + s && b + h > q));
    const at = free ?? (must ? [Math.max(4, Math.min(W - w - 4, x + g)), Math.max(4, Math.min(H - h - 4, y + g))] as [number, number] : null);
    if (!at) return;
    taken.push([at[0], at[1], w, h]);
    ctx.lineWidth = 3.5 * u;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(6, 14, 22, 0.88)';
    ctx.strokeText(text, at[0], at[1] + 12 * u);
    ctx.fillStyle = color;
    ctx.fillText(text, at[0], at[1] + 12 * u);
  };
  const dot = (x: number, y: number, r: number, color: string): void => {
    ctx.beginPath();
    ctx.arc(x, y, r * u, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5 * u;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  };
  const onMap = (x: number, y: number): boolean => x > 0 && y > 0 && x < W && y < H;
  const line = (ps: ReadonlyArray<{ x: number; y: number }>, color: string, width: number, dash: number[] = []): void => {
    ctx.beginPath();
    ps.forEach((p, i) => (i === 0 ? ctx.moveTo(px(p.x), py(p.y)) : ctx.lineTo(px(p.x), py(p.y))));
    ctx.setLineDash(dash.map((n) => n * u));
    ctx.lineWidth = width * u;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
  };

  const later: Array<() => void> = [];
  if (c) {
    const pack = theaterPackById(c.packId);
    for (const f of c.fronts) {
      const col = c.formations.find((x) => x.faction === 'soviet' && x.kind === 'armour-column' && x.frontId === f.id && x.units.some((n) => !n.destroyed));
      if (!f.active || f.route.length < 2 || !col) continue;
      line(f.route, 'rgba(160, 176, 188, 0.55)', 1.6, [5, 5]);
      dot(px(col.x), py(col.y), 6, RED);
      if (onMap(px(col.x), py(col.y))) later.push(() => label(f.id === 'north' ? 'North column' : 'South column', px(col.x), py(col.y), '#ffc9c2'));
    }
    const fleets: Array<[number, number]> = [];
    for (const tf of c.taskForces) {
      if (!tf.ships.some((s) => !s.destroyed)) continue;
      const x = px(tf.x);
      const y = py(tf.y);
      ctx.fillStyle = RED;
      ctx.beginPath();
      ctx.moveTo(x, y - 7 * u); ctx.lineTo(x + 6 * u, y); ctx.lineTo(x, y + 7 * u); ctx.lineTo(x - 6 * u, y);
      ctx.fill();
      if (onMap(x, y) && !fleets.some(([a, b]) => Math.hypot(a - x, b - y) < 90 * u)) {
        fleets.push([x, y]);
        later.push(() => label('Soviet ships', x, y, '#ffc9c2'));
      }
    }
    for (const fm of c.formations) {
      if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || !fm.units.some((n) => !n.destroyed)) continue;
      const at = natoPosition(c, fm);
      const x = px(at.x);
      const y = py(at.y);
      const fresh = newlyFound.has(fm.id);
      ctx.beginPath();
      ctx.arc(x, y, at.located ? 9 * u : Math.max(9 * u, (REPORTED_WITHIN_M / (halfW * 2)) * W), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 180, 92, 0.2)';
      ctx.fill();
      if (!at.located) ctx.setLineDash([3 * u, 4 * u]);
      ctx.lineWidth = (fresh ? 3 : 1.6) * u;
      ctx.strokeStyle = AMBER;
      ctx.stroke();
      ctx.setLineDash([]);
      if (at.located) { ctx.fillStyle = AMBER; ctx.fillRect(x - 3 * u, y - 3 * u, 6 * u, 6 * u); }
      if (onMap(x, y)) later.push(() => label(fresh ? 'Missile site found' : at.located ? 'Missile site' : 'Missile site reported', x, y, '#ffd3a1', fresh));
    }
    const capital = c.airfields.find((a) => a.id === (pack.isIceland ? 'BIRK' : 'ENFB'));
    if (capital) {
      dot(px(capital.x), py(capital.y), 4.5, BLUE);
      if (onMap(px(capital.x), py(capital.y))) later.push(() => label(pack.capitalName, px(capital.x), py(capital.y), '#cfe9ff'));
    }
  }
  if (path.length > 1) line(path, BLUE, 2.4);
  if (home) {
    dot(px(home.x), py(home.y), 4.5, BLUE);
    later.unshift(() => label(home.name, px(home.x), py(home.y), '#cfe9ff'));
  }
  // The target keeps its place while nothing was hit there.
  if (d.target && d.hits.length === 0) {
    const { x, y, name } = d.target;
    ctx.lineWidth = 2 * u;
    ctx.strokeStyle = YELLOW;
    ctx.beginPath(); ctx.arc(px(x), py(y), 11 * u, 0, Math.PI * 2); ctx.stroke();
    label(`Target: ${name.length > 26 ? `${name.slice(0, 25)}…` : name}`, px(x), py(y), YELLOW, true);
  }
  ctx.lineWidth = 3 * u;
  ctx.strokeStyle = YELLOW;
  for (const h of d.hits) {
    const [x, y, r] = [px(h.x), py(h.y), 6 * u];
    ctx.beginPath();
    ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r);
    ctx.stroke();
  }
  if (d.hits.length > 0) {
    const mx = d.hits.reduce((s, h) => s + h.x, 0) / d.hits.length;
    const my = d.hits.reduce((s, h) => s + h.y, 0) / d.hits.length;
    label('Your hits', px(mx), py(my), YELLOW, true);
  }
  for (const f of later) f();
}
