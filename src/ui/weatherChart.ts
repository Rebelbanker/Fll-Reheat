import { NORTH_ATLANTIC_COAST, REPORTING_STATIONS } from '../data/northAtlanticCoast';
import { forecastScene, weatherAtPlace, type PlaceWeather } from '../mission/weatherBrief';
import {
  DEG, airTemperatureC, clamp, latLonToXY, sampleSynoptic, smoothstep, xyToLatLon, type SynopticSample, type WeatherMap, type WeatherState,
} from '../sim';

// The briefing's two drawings, in ink on paper the way a 1986 station weather office had them: a surface analysis (polar stereographic chart,
// isobars every 4 mb, hand-coloured fronts, station plots) and a cross-section along the planned route.

const PAPER = '#f1ead8';
const INK = '#23262b';
const COAST = '#7d6a4c';
const GRID = 'rgba(70,90,120,0.35)';
const BLUE = '#1c46a8';
const RED = '#c0281f';
const PURPLE = '#7a2a96';
const GREEN = '#1c7a3c';
const FONT = "'Courier New', Courier, monospace";
const CELL = 10;

export const CHART_W = 1200;
export const CHART_H = 800;

type Pt = readonly [number, number];

/** Polar stereographic: pixels from latitude and longitude, true angles everywhere. */
export function chartProjection(lon0: number, lat0 = 62.5, scale = 3300) {
  const r0 = Math.tan((90 - lat0) * 0.5 * DEG);
  return {
    toPx(lat: number, lon: number): [number, number] {
      const r = Math.tan((90 - lat) * 0.5 * DEG);
      const a = (lon - lon0) * DEG;
      return [CHART_W / 2 + scale * r * Math.sin(a), CHART_H / 2 + scale * (r * Math.cos(a) - r0)];
    },
    toLatLon(px: number, py: number): { lat: number; lon: number } {
      const e = (px - CHART_W / 2) / scale;
      const s = (py - CHART_H / 2) / scale + r0;
      return { lat: 90 - (2 * Math.atan(Math.hypot(e, s))) / DEG, lon: lon0 + Math.atan2(e, s) / DEG };
    },
  };
}

/** Lines of equal value through a grid, joined into runs of points (grid units). */
export function contourLines(v: Float32Array, w: number, h: number, level: number): Pt[][] {
  // Each crossing sits on one grid edge, so an edge number names it and the pieces join by number.
  const ends = new Map<number, number[]>();
  const at = new Map<number, Pt>();
  const cross = (i: number, j: number, down: boolean): number => {
    const a = v[j * w + i]!;
    const b = down ? v[(j + 1) * w + i]! : v[j * w + i + 1]!;
    const id = (j * w + i) * 2 + (down ? 1 : 0);
    const t = (level - a) / (b - a);
    at.set(id, down ? [i, j + t] : [i + t, j]);
    return id;
  };
  const join = (a: number, b: number) => {
    (ends.get(a) ?? ends.set(a, []).get(a)!).push(b);
    (ends.get(b) ?? ends.set(b, []).get(b)!).push(a);
  };
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = v[j * w + i]! >= level;
      const b = v[j * w + i + 1]! >= level;
      const c = v[(j + 1) * w + i + 1]! >= level;
      const d = v[(j + 1) * w + i]! >= level;
      const hit: number[] = [];
      if (a !== b) hit.push(cross(i, j, false));
      if (b !== c) hit.push(cross(i + 1, j, true));
      if (d !== c) hit.push(cross(i, j + 1, false));
      if (a !== d) hit.push(cross(i, j, true));
      if (hit.length >= 2) join(hit[0]!, hit[1]!);
      if (hit.length === 4) join(hit[2]!, hit[3]!);
    }
  }
  const lines: Pt[][] = [];
  const walk = (start: number) => {
    const line: Pt[] = [at.get(start)!];
    let here = start;
    for (;;) {
      const next = ends.get(here)?.pop();
      if (next === undefined) break;
      const back = ends.get(next)!;
      back.splice(back.indexOf(here), 1);
      line.push(at.get(next)!);
      here = next;
    }
    if (line.length > 1) lines.push(line);
  };
  for (const [id, to] of ends) if (to.length === 1) walk(id);
  for (const [id, to] of ends) if (to.length > 0) walk(id);
  return lines;
}

function stroke(ctx: CanvasRenderingContext2D, pts: readonly Pt[], colour: string, width: number, dash: number[] = []): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.stroke();
  ctx.setLineDash([]);
}

function words(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, colour = INK, align: CanvasTextAlign = 'left', bold = false): void {
  ctx.font = `${bold ? 'bold ' : ''}${size}px ${FONT}`;
  ctx.fillStyle = colour;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

/** Takes the corners off a line, as a pen does. */
function rounded(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [pts[0]!];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    out.push([ax + (bx - ax) * 0.2, ay + (by - ay) * 0.2], [ax + (bx - ax) * 0.8, ay + (by - ay) * 0.8]);
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/** Points at even steps along a line, with the way it runs there. */
function stepsAlong(pts: readonly Pt[], step: number, first = step / 2): Array<{ x: number; y: number; dx: number; dy: number; at: number }> {
  const out: Array<{ x: number; y: number; dx: number; dy: number; at: number }> = [];
  let run = 0;
  let next = first;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    while (len > 0 && next <= run + len) {
      const t = (next - run) / len;
      out.push({ x: ax + t * (bx - ax), y: ay + t * (by - ay), dx: (bx - ax) / len, dy: (by - ay) / len, at: next });
      next += step;
    }
    run += len;
  }
  return out;
}

const lineLength = (pts: readonly Pt[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1]) : 0), 0);

function drawFront(ctx: CanvasRenderingContext2D, kind: 'warm' | 'cold' | 'occluded', pts: readonly Pt[]): void {
  const colour = kind === 'warm' ? RED : kind === 'cold' ? BLUE : PURPLE;
  stroke(ctx, pts, colour, 3);
  ctx.fillStyle = colour;
  stepsAlong(pts, 30, 18).forEach((p, i) => {
    // The side the front moves towards is on the left of its points.
    const lx = p.dy;
    const ly = -p.dx;
    const round = kind === 'warm' || (kind === 'occluded' && i % 2 === 1);
    ctx.beginPath();
    if (round) {
      ctx.arc(p.x, p.y, 7.5, Math.atan2(-p.dy, -p.dx), Math.atan2(p.dy, p.dx));
    } else {
      ctx.moveTo(p.x - p.dx * 8, p.y - p.dy * 8);
      ctx.lineTo(p.x + lx * 13, p.y + ly * 13);
      ctx.lineTo(p.x + p.dx * 8, p.y + p.dy * 8);
    }
    ctx.closePath();
    ctx.fill();
  });
}

/** Rain dot, snow star, or the triangle of a shower with either on top. */
function weatherGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, s: Pick<PlaceWeather, 'precip' | 'puff'> & { snow: boolean }, colour: string): void {
  const dot = (cx: number, cy: number) => {
    if (s.snow) {
      for (let k = 0; k < 3; k++) {
        const a = (k * Math.PI) / 3 + Math.PI / 2;
        stroke(ctx, [[cx - 4 * Math.cos(a), cy - 4 * Math.sin(a)], [cx + 4 * Math.cos(a), cy + 4 * Math.sin(a)]], colour, 1.3);
      }
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, 2.4, 0, 7);
      ctx.fillStyle = colour;
      ctx.fill();
    }
  };
  if (s.puff >= 0.45) {
    stroke(ctx, [[x - 5, y - 1], [x + 5, y - 1], [x, y + 7], [x - 5, y - 1]], colour, 1.4);
    dot(x, y - 6);
  } else {
    dot(x - 5, y);
    dot(x + 5, y);
    if (s.precip > 0.5) dot(x, y - 8);
  }
}

/** A wind arrow: the shaft points to where the wind comes from, a full barb is 10 knots, a half 5, a flag 50. `northX/Y` is the way north on the paper. */
function windBarb(ctx: CanvasRenderingContext2D, x: number, y: number, fromDeg: number, kt: number, colour: string, northRad = 0): void {
  let left = Math.round(kt / 5) * 5;
  if (left < 5) return;
  const a = fromDeg * DEG + northRad;
  const ux = Math.sin(a);
  const uy = -Math.cos(a);
  // Barbs sit on the clockwise side of the shaft (northern hemisphere).
  const bx = -uy;
  const by = ux;
  const len = 34;
  stroke(ctx, [[x + ux * 6, y + uy * 6], [x + ux * len, y + uy * len]], colour, 1.4);
  let d = len;
  while (left >= 50) {
    ctx.beginPath();
    ctx.moveTo(x + ux * d, y + uy * d);
    ctx.lineTo(x + ux * (d - 3) + bx * 12, y + uy * (d - 3) + by * 12);
    ctx.lineTo(x + ux * (d - 7), y + uy * (d - 7));
    ctx.closePath();
    ctx.fillStyle = colour;
    ctx.fill();
    d -= 9;
    left -= 50;
  }
  if (left === 5 && kt < 10) d -= 5;
  while (left >= 5) {
    const l = left >= 10 ? 12 : 6;
    stroke(ctx, [[x + ux * d, y + uy * d], [x + ux * (d + l * 0.3) + bx * l, y + uy * (d + l * 0.3) + by * l]], colour, 1.4);
    d -= 5;
    left -= 10;
  }
}

export interface SurfaceChartOptions {
  map: WeatherMap;
  hoursAhead: number;
  /** "0600Z 14 MAR 1986" */
  validLabel: string;
  office: string;
  exactForecast?: boolean;
  route: ReadonlyArray<{ x: number; y: number }>;
}

/** Draws the surface chart for the briefing's weather, `hoursAhead` of take-off. */
export function drawSurfaceChart(canvas: HTMLCanvasElement, o: SurfaceChartOptions): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.width = CHART_W;
  canvas.height = CHART_H;
  ctx.lineJoin = ctx.lineCap = 'round';
  const { origin } = o.map.model;
  const pr = chartProjection(clamp(origin.lon + 5, -20, 2));
  const scene = forecastScene(o.map, o.hoursAhead, o.exactForecast);
  const px = (x: number, y: number): Pt => { const g = xyToLatLon(origin, x, y); return pr.toPx(g.lat, g.lon); };

  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, CHART_W, CHART_H);

  // The weather on a grid of 10 pixels (about 40 km).
  const gw = CHART_W / CELL + 1;
  const gh = CHART_H / CELL + 1;
  const press = new Float32Array(gw * gh);
  const field: SynopticSample[] = [];
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const g = pr.toLatLon(i * CELL, j * CELL);
      const p = latLonToXY(origin, g.lat, g.lon);
      const s = sampleSynoptic(scene, p.x, p.y);
      field.push(s);
      press[j * gw + i] = s.pressureHpa;
    }
  }

  // Green shading where rain or snow falls.
  const wash = document.createElement('canvas');
  wash.width = gw;
  wash.height = gh;
  const wctx = wash.getContext('2d')!;
  const img = wctx.createImageData(gw, gh);
  field.forEach((s, k) => {
    img.data.set([60, 160, 90, 125 * smoothstep(0.12, 0.42, s.precip) * (s.puff >= 0.45 ? 0.55 : 1)], k * 4);
  });
  wctx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(wash, -CELL / 2, -CELL / 2, gw * CELL, gh * CELL);

  // Meridians and parallels every ten degrees, with their numbers.
  for (let lon = -90; lon <= 60; lon += 10) stroke(ctx, Array.from({ length: 25 }, (_, k) => pr.toPx(40 + k * 2, lon)), GRID, 1);
  for (let lat = 40; lat <= 80; lat += 10) {
    stroke(ctx, Array.from({ length: 76 }, (_, k) => pr.toPx(lat, -90 + k * 2)), GRID, 1);
    const [lx, ly] = pr.toPx(lat, -35);
    words(ctx, `${lat}N`, lx + 3, ly - 4, 12, '#5a6b86');
  }
  for (let lon = -40; lon <= 20; lon += 10) {
    const [lx, ly] = pr.toPx(55, lon);
    words(ctx, lon === 0 ? '0' : `${Math.abs(lon)}${lon < 0 ? 'W' : 'E'}`, lx + 3, ly - 4, 12, '#5a6b86');
  }

  for (const line of NORTH_ATLANTIC_COAST) stroke(ctx, rounded(line.map(([lon, lat]) => pr.toPx(lat, lon))), COAST, 1.7);

  // Centres of high and low pressure: grid points that beat everything within about 350 km, by enough to matter.
  const taken: Array<[number, number]> = REPORTING_STATIONS.map((st) => pr.toPx(st.lat, st.lon));
  const centres: Array<{ x: number; y: number; i: number; j: number; p: number; low: boolean }> = [];
  const R = 9;
  for (let j = 3; j < gh - 3; j++) {
    for (let i = 3; i < gw - 3; i++) {
      const p = press[j * gw + i]!;
      let min = Infinity;
      let max = -Infinity;
      for (let b = Math.max(0, j - R); b <= Math.min(gh - 1, j + R) && !(min < p && max > p); b++) {
        for (let a = Math.max(0, i - R); a <= Math.min(gw - 1, i + R); a++) {
          const q = press[b * gw + a]!;
          min = Math.min(min, q);
          max = Math.max(max, q);
        }
      }
      if ((min < p && max > p) || max - min < 1.5) continue;
      const x = clamp(i * CELL, 45, CHART_W - 45);
      const y = clamp(j * CELL, 45, CHART_H - 50);
      centres.push({ x, y, i, j, p, low: min === p });
      taken.push([x, y]);
    }
  }

  // Isobars every 4 mb.
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of press) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
  const free = (x: number, y: number, gap: number) => x > 40 && x < CHART_W - 40 && y > 30 && y < CHART_H - 30 && taken.every(([a, b]) => Math.hypot(a - x, b - y) > gap);
  for (let level = Math.ceil(lo / 4) * 4; level <= hi; level += 4) {
    for (const grid of contourLines(press, gw, gh, level)) {
      const line = grid.map(([x, y]): Pt => [x * CELL, y * CELL]);
      stroke(ctx, line, INK, level % 20 === 0 ? 2.1 : 1.2);
      const len = lineLength(line);
      if (len < 130) continue;
      for (const p of stepsAlong(line, 420, Math.min(len / 2, 180))) {
        if (!free(p.x, p.y, 62)) continue;
        taken.push([p.x, p.y]);
        let a = Math.atan2(p.dy, p.dx);
        if (Math.abs(a) > Math.PI / 2) a += Math.PI;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(a);
        ctx.fillStyle = PAPER;
        ctx.fillRect(-18, -7, 36, 14);
        words(ctx, String(level), 0, 4.5, 13, INK, 'center');
        ctx.restore();
      }
    }
  }

  // Showers and patches of rain or snow, by symbol.
  for (let j = 5; j < gh - 4; j += 6) {
    for (let i = 4 + ((j - 5) % 12 ? 3 : 0); i < gw - 3; i += 6) {
      const s = field[j * gw + i]!;
      if (s.precip > 0.22) weatherGlyph(ctx, i * CELL, j * CELL, { precip: s.precip, puff: s.puff, snow: s.tempC < 1.2 }, GREEN);
    }
  }

  for (const l of scene.lows) {
    if (l.strength < 0.2) continue;
    for (const f of l.fronts) if (f.points.length > 1) drawFront(ctx, f.kind, f.points.map(([x, y]) => px(x, y)));
  }

  for (const { x, y, i, j, p, low } of centres) {
    words(ctx, low ? 'L' : 'H', x, y + 13, 42, low ? RED : BLUE, 'center', true);
    words(ctx, String(Math.round(p)), x, y + 31, 17, INK, 'center', true);
    const mover = low ? scene.lows.find((l) => { const q = px(l.x, l.y); return Math.hypot(q[0] - i * CELL, q[1] - j * CELL) < 70 && l.depthHpa > 6; }) : undefined;
    if (!mover) continue;
    // Where it is going: an arrow as long as six hours of its movement.
    const [ax, ay] = px(mover.x, mover.y);
    const [bx, by] = px(mover.x + mover.ve * 21_600, mover.y + mover.vn * 21_600);
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 8) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const sx = x + ux * 40;
    const sy = y + uy * 40;
    const ex = sx + ux * len;
    const ey = sy + uy * len;
    stroke(ctx, [[sx, sy], [ex, ey]], INK, 2);
    stroke(ctx, [[ex - ux * 10 - uy * 6, ey - uy * 10 + ux * 6], [ex, ey], [ex - ux * 10 + uy * 6, ey - uy * 10 - ux * 6]], INK, 2);
    const kt = `${Math.round(Math.hypot(mover.ve, mover.vn) * 1.944)} KT`;
    ctx.fillStyle = PAPER;
    ctx.fillRect(ex + 6, ey - 8, 44, 15);
    words(ctx, kt, ex + 8, ey + 4, 13);
  }

  // Station plots: sky cover in the ring, wind arrow, temperature upper left, last three figures of the pressure upper right.
  for (const st of REPORTING_STATIONS) {
    const [x, y] = pr.toPx(st.lat, st.lon);
    if (x < 30 || x > CHART_W - 30 || y < 30 || y > CHART_H - 30) continue;
    const p = latLonToXY(origin, st.lat, st.lon);
    const s = sampleSynoptic(scene, p.x, p.y);
    const north = pr.toPx(st.lat + 0.5, st.lon);
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, 7);
    ctx.fillStyle = PAPER;
    ctx.fill();
    const okta = clamp(Math.round(Math.max(s.cover, s.highCover * 0.8) * 8), 0, 8);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, 5.5, -Math.PI / 2, -Math.PI / 2 + (okta / 8) * Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 5.5, 0, 7);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = INK;
    ctx.stroke();
    windBarb(ctx, x, y, Math.atan2(-s.windE, -s.windN) / DEG, Math.hypot(s.windE, s.windN) * 1.944, INK, Math.atan2(north[0] - x, y - north[1]));
    words(ctx, String(Math.round(s.tempC)), x - 9, y - 6, 12, RED, 'right', true);
    words(ctx, String(Math.round(s.pressureHpa * 10) % 1000).padStart(3, '0'), x + 9, y - 6, 12, INK, 'left', true);
    if (s.precip > 0.22) weatherGlyph(ctx, x - 17, y + 6, { precip: s.precip, puff: s.puff, snow: s.tempC < 1.2 }, GREEN);
  }

  if (o.route.length > 1) stroke(ctx, o.route.map((p) => px(p.x, p.y)), '#d3156b', 2.6, [7, 5]);

  // Title block, stamped in the corner, and the key.
  const box = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = PAPER;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(x, y, w, h);
  };
  box(14, CHART_H - 98, 318, 84);
  words(ctx, o.hoursAhead ? `SURFACE FORECAST +${o.hoursAhead} HR` : 'SURFACE ANALYSIS', 26, CHART_H - 72, 19, INK, 'left', true);
  words(ctx, `VALID ${o.validLabel}`, 26, CHART_H - 50, 15);
  words(ctx, o.office, 26, CHART_H - 29, 13);
  box(CHART_W - 292, CHART_H - 98, 278, 84);
  const kx = CHART_W - 280;
  drawFront(ctx, 'warm', [[kx, CHART_H - 70], [kx + 50, CHART_H - 70]]);
  words(ctx, 'WARM', kx + 58, CHART_H - 66, 12);
  drawFront(ctx, 'cold', [[kx, CHART_H - 46], [kx + 50, CHART_H - 46]]);
  words(ctx, 'COLD', kx + 58, CHART_H - 42, 12);
  drawFront(ctx, 'occluded', [[kx, CHART_H - 23], [kx + 50, CHART_H - 23]]);
  words(ctx, 'OCCLUDED', kx + 58, CHART_H - 19, 12);
  weatherGlyph(ctx, kx + 150, CHART_H - 76, { precip: 0.3, puff: 0, snow: false }, GREEN);
  words(ctx, 'RAIN', kx + 168, CHART_H - 72, 12);
  weatherGlyph(ctx, kx + 150, CHART_H - 52, { precip: 0.3, puff: 0, snow: true }, GREEN);
  words(ctx, 'SNOW', kx + 168, CHART_H - 48, 12);
  weatherGlyph(ctx, kx + 150, CHART_H - 26, { precip: 0.3, puff: 1, snow: false }, GREEN);
  words(ctx, 'SHOWERS', kx + 168, CHART_H - 22, 12);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.strokeRect(5, 5, CHART_W - 10, CHART_H - 10);
}

export interface RouteSectionOptions {
  state: WeatherState;
  map: WeatherMap;
  route: ReadonlyArray<{ x: number; y: number; code: string; altitudeFt: number }>;
  speedMs?: number;
  groundAt?: (x: number, y: number) => number;
}

/** Draws cloud, rain, snow, the freezing level and the planned height along the route, side on. */
export function drawRouteSection(canvas: HTMLCanvasElement, o: RouteSectionOptions): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = (canvas.width = CHART_W);
  const H = (canvas.height = 330);
  const L = 62;
  const R = W - 24;
  const T = 60;
  const B = H - 34;
  const TOP = 35_000;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);
  const legs: number[] = [0];
  for (let i = 1; i < o.route.length; i++) legs.push(legs[i - 1]! + Math.hypot(o.route[i]!.x - o.route[i - 1]!.x, o.route[i]!.y - o.route[i - 1]!.y));
  const total = legs[legs.length - 1] ?? 0;
  if (total < 1000) return;
  const xOf = (m: number) => L + ((R - L) * m) / total;
  // Low levels get more of the paper than high ones, where most of the weather is.
  const yOf = (ft: number) => B - (B - T) * Math.sqrt(clamp(ft, 0, TOP) / TOP);
  const place = (m: number) => {
    let i = 1;
    while (i < legs.length - 1 && legs[i]! < m) i++;
    const t = clamp((m - legs[i - 1]!) / Math.max(1, legs[i]! - legs[i - 1]!), 0, 1);
    const a = o.route[i - 1]!;
    const b = o.route[i]!;
    return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
  };

  const N = 150;
  const step = total / N;
  const freeze: Pt[] = [];
  const ground: Pt[] = [];
  for (let k = 0; k <= N; k++) {
    const m = k * step;
    const p = place(m);
    const w = weatherAtPlace(o.state, o.map, p.x, p.y, m / (o.speedMs ?? 235));
    const x = xOf(m);
    const x0 = Math.round(x);
    const x1 = Math.round(xOf(Math.min(total, m + step)));
    w.clouds.forEach((c, layer) => {
      // As many slices filled as eighths of sky, two slices to a cloud, so 'few' is a scatter of heaps and 'overcast' a lid.
      const r = Math.sin(((k >> 1) + 1) * 12.9898 + layer * 78.233) * 43758.5453;
      if (r - Math.floor(r) > (c.oktas + 0.5) / 8) return;
      const lump = layer === 0 ? 0.8 + 0.2 * Math.abs(Math.sin(k * 2.4)) : 1;
      const top = yOf(c.baseFt + (c.topFt - c.baseFt) * (c.oktas >= 7 ? 1 : lump));
      ctx.fillStyle = `rgba(84,98,122,${c.oktas >= 7 ? 0.62 : 0.45})`;
      ctx.fillRect(x0, top, x1 - x0, yOf(c.baseFt) - top);
    });
    if (w.precip > 0.15 && k % 2 === 0) {
      const y0 = yOf(w.clouds[0]?.baseFt ?? 2000);
      stroke(ctx, [[x, y0], [x - 5, B]], GREEN, 0.8 + 1.6 * w.precip, w.snow ? [2, 6] : [9, 4]);
    }
    let f = 0;
    while (f < 15_000 && airTemperatureC(f / 3.28084, w.tempC) > 0) f += 100;
    freeze.push([x, yOf(f)]);
    if (o.groundAt) ground.push([x, yOf(Math.max(0, o.groundAt(p.x, p.y)) * 3.28084)]);
    if (k % 15 === 7) windBarb(ctx, x, 40, w.windFromDeg, w.windKt, INK);
  }
  for (const ft of [0, 1000, 5000, 10_000, 20_000, 30_000]) {
    stroke(ctx, [[L, yOf(ft)], [R, yOf(ft)]], ft ? GRID : INK, ft ? 1 : 1.8);
    words(ctx, ft ? ft.toLocaleString('en-US') : 'SEA', L - 6, yOf(ft) + 4, 12, INK, 'right');
  }
  if (ground.length) {
    ctx.beginPath();
    ctx.moveTo(L, B);
    for (const [x, y] of ground) ctx.lineTo(x, y);
    ctx.lineTo(R, B);
    ctx.closePath();
    ctx.fillStyle = '#a8926a';
    ctx.fill();
  }
  stroke(ctx, freeze, RED, 2, [8, 5]);
  stroke(ctx, o.route.map((p, i): Pt => [xOf(legs[i]!), yOf(p.altitudeFt)]), '#d3156b', 2.4);
  let lastLabel = -100;
  o.route.forEach((p, i) => {
    const x = xOf(legs[i]!);
    stroke(ctx, [[x, T], [x, B]], 'rgba(35,38,43,0.35)', 1, [3, 4]);
    if (x - lastLabel < 46) return;
    lastLabel = x;
    words(ctx, p.code, clamp(x, L + 12, R - 14), B + 15, 12, INK, 'center', true);
    words(ctx, `${Math.round(legs[i]! / 1852)} NM`, clamp(x, L + 14, R - 20), B + 28, 11, INK, 'center');
  });
  words(ctx, 'WIND', L - 6, 44, 12, INK, 'right');
}
