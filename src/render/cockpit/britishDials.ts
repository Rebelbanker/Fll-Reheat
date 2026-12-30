import { CanvasTexture, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { DEG, clamp } from '../../sim';
import { FT, KT, NM, bearingTo, compass3, engineReadout, groundTrack } from '../../cockpit/avionics';
import letters from './engravedLetters.json';
import { line } from './draw';
import { InstrumentAtlas } from './instruments';
import type { LiveLine, PanelFace } from './liveControls';
import type { CockpitContext } from './mfd';

// The TSR-2's dials and warning captions as British ones of the time look: matt black faces with cream markings in single-stroke lettering
// (the same letters that are engraved on the panels, tools/cockpit/engrave.py), white pointers that throw a small shadow, and captions lit
// from behind by a filament bulb instead of glowing evenly.

const GLYPHS = letters as unknown as Record<string, [number, number[][]]>;
const GAP = 0.26;
const SPACE = 0.42;
const CREAM = '#e6e1cf';
const FACE = '#121211';
const ORANGE = '#e8762a';

const advance = (t: string, i: number): number => {
  const c = t[i]!;
  const next = t[i + 1];
  const w = c === ' ' ? SPACE : (GLYPHS[c] ?? GLYPHS['-']!)[0];
  return w + (next === undefined ? 0 : c !== ' ' && next !== ' ' ? GAP : 0.06);
};

/** How wide `t` is with capitals 1 high. */
export function strokeWidth(t: string): number {
  let w = 0;
  for (let i = 0; i < t.length; i++) w += advance(t, i);
  return w;
}

/** Write `t` round (x, y), capitals `h` high, in the ink of `ctx.strokeStyle`. */
export function strokeText(ctx: CanvasRenderingContext2D, t: string, x: number, y: number, h: number, align: 'left' | 'center' | 'right' = 'center', weight = 0.15): void {
  let px = x - (align === 'center' ? strokeWidth(t) / 2 : align === 'right' ? strokeWidth(t) : 0) * h;
  const base = y + h / 2;
  ctx.lineWidth = h * weight;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < t.length; i++) {
    for (const s of GLYPHS[t[i]!]?.[1] ?? (t[i] === ' ' ? [] : GLYPHS['-']![1])) {
      ctx.moveTo(px + s[0]! * h, base - s[1]! * h);
      for (let k = 2; k < s.length; k += 2) ctx.lineTo(px + s[k]! * h, base - s[k + 1]! * h);
    }
    px += advance(t, i) * h;
  }
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

/** Figures of even spacing, for counters whose digits must not dance. */
function counter(ctx: CanvasRenderingContext2D, t: string, x: number, y: number, h: number, pitch: number): void {
  for (let i = 0; i < t.length; i++) strokeText(ctx, t[i]!, x + (i - (t.length - 1) / 2) * pitch, y, h);
}

type Tone = 'red' | 'amber' | 'green' | 'white';
/** Caption filters: the glass in front of the bulb, bright in the middle and dull at the ends. */
const FILTER: Record<Tone, [hot: string, edge: string]> = {
  red: ['#ff6a48', '#b81f14'],
  amber: ['#ffd27a', '#c97a16'],
  green: ['#c4edb4', '#4f9a5c'],
  white: ['#fff2d2', '#c0a878'],
};

/** A legend window: lit from behind, or a dark glass on which the words can just be read. */
function caption(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], tone: Tone, lit: boolean, cap: number): void {
  ctx.fillStyle = '#050505';
  ctx.fillRect(x, y, w, h);
  const m = Math.min(w, h) * 0.06;
  if (lit) {
    const g = ctx.createRadialGradient(x + w / 2, y + h / 2, h * 0.1, x + w / 2, y + h / 2, w * 0.62);
    g.addColorStop(0, FILTER[tone][0]);
    g.addColorStop(1, FILTER[tone][1]);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = '#070707';
  }
  ctx.fillRect(x + m, y + m, w - 2 * m, h - 2 * m);
  ctx.strokeStyle = lit ? '#160a04' : '#5d5a52';
  const room = w - 4 * m;
  for (const [i, t] of lines.entries()) {
    const size = Math.min(cap, room / Math.max(0.1, strokeWidth(t)));
    strokeText(ctx, t, x + w / 2, y + h / 2 + (i - (lines.length - 1) / 2) * cap * 1.65, size, 'center', lit ? 0.19 : 0.15);
  }
}

const TAU = Math.PI * 2;

export class BritishInstruments extends InstrumentAtlas {
  /** Faces drawn once: only pointers, cards and counters are drawn again each time. */
  private readonly faces = new Map<string, HTMLCanvasElement>();

  constructor() {
    super(2);
  }

  private face(name: string, S: number, paint: (ctx: CanvasRenderingContext2D) => void): void {
    let art = this.faces.get(name);
    if (!art) {
      art = document.createElement('canvas');
      art.width = art.height = S * 2;
      const c = art.getContext('2d')!;
      c.scale(2, 2);
      paint(c);
      this.faces.set(name, art);
    }
    this.ctx.drawImage(art, 0, 0, S, S);
  }

  private blank(ctx: CanvasRenderingContext2D, S: number): void {
    ctx.fillStyle = FACE;
    ctx.fillRect(0, 0, S, S);
  }

  /** Black face, cream marks and figures. `figures` sit inside the marks; `name` under the hub. */
  private dial(ctx: CanvasRenderingContext2D, S: number, ticks: number[], long: (v: number) => boolean, figures: Array<[number, string]>, angleOf: (v: number) => number, name: string[], size = 0.088): void {
    this.blank(ctx, S);
    this.marks(ctx, S, ticks, long, figures, angleOf, size);
    ctx.strokeStyle = '#bdb8a8';
    name.forEach((t, i) => strokeText(ctx, t, S / 2, S * 0.665 + i * S * 0.062, S * 0.038, 'center', 0.14));
  }

  private marks(ctx: CanvasRenderingContext2D, S: number, ticks: number[], long: (v: number) => boolean, figures: Array<[number, string]>, angleOf: (v: number) => number, size: number): void {
    const c = S / 2;
    ctx.strokeStyle = CREAM;
    for (const v of ticks) {
      const a = angleOf(v);
      const r0 = S * (long(v) ? 0.395 : 0.425);
      ctx.lineWidth = S * (long(v) ? 0.013 : 0.007);
      line(ctx, c + Math.sin(a) * r0, c - Math.cos(a) * r0, c + Math.sin(a) * S * 0.462, c - Math.cos(a) * S * 0.462);
    }
    for (const [v, t] of figures) {
      const a = angleOf(v);
      strokeText(ctx, t, c + Math.sin(a) * S * 0.318, c - Math.cos(a) * S * 0.318, S * size);
    }
  }

  /** A lance pointer with its black tail and hub, and its shadow on the face. */
  private pointer(S: number, a: number, len: number, w: number, color = '#f1efe6', tail = 0.13): void {
    const ctx = this.ctx;
    for (const shadow of [true, false]) {
      ctx.save();
      ctx.translate(S / 2 + (shadow ? S * 0.008 : 0), S / 2 + (shadow ? S * 0.016 : 0));
      ctx.rotate(a);
      ctx.fillStyle = shadow ? 'rgba(0,0,0,0.5)' : color;
      ctx.beginPath();
      ctx.moveTo(-w * S * 0.5, 0);
      ctx.lineTo(-w * S * 0.36, -len * S * 0.8);
      ctx.lineTo(0, -len * S);
      ctx.lineTo(w * S * 0.36, -len * S * 0.8);
      ctx.lineTo(w * S * 0.5, 0);
      ctx.closePath();
      ctx.fill();
      if (!shadow) ctx.fillStyle = '#1d1d1c';
      ctx.fillRect(-w * S * 0.5, -S * 0.03, w * S, S * (0.03 + tail));
      ctx.restore();
    }
  }

  private hub(S: number, r = 0.045): void {
    const ctx = this.ctx;
    const g = ctx.createRadialGradient(S * 0.49, S * 0.485, 0, S / 2, S / 2, S * r);
    g.addColorStop(0, '#4a4a48');
    g.addColorStop(1, '#161615');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S * r, 0, TAU);
    ctx.fill();
  }

  /** The shade the case throws on the face behind the glass. */
  private shade(S: number): void {
    const ctx = this.ctx;
    const g = ctx.createRadialGradient(S / 2, S * 0.535, S * 0.36, S / 2, S * 0.52, S * 0.52);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.75)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  }

  /** A counter window with drums behind it. */
  private drums(t: string, x: number, y: number, w: number, h: number): void {
    const ctx = this.ctx;
    const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
    g.addColorStop(0, '#000000');
    g.addColorStop(0.5, '#2a2a28');
    g.addColorStop(1, '#000000');
    ctx.fillStyle = g;
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = '#4a4945';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - w / 2, y - h / 2, w, h);
    ctx.strokeStyle = '#f1efe6';
    counter(ctx, t, x, y, h * 0.62, w / t.length);
  }

  protected override sadi(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const d = c.s.data;
    const m = S / 2;
    this.blank(ctx, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(m, m, S * 0.39, 0, TAU);
    ctx.clip();
    ctx.translate(m, m);
    ctx.rotate(-d.roll);
    const ppd = (S * 0.39) / 40;
    ctx.translate(0, (d.pitch / DEG) * ppd);
    ctx.fillStyle = '#8d9796';
    ctx.fillRect(-S, -S * 2, S * 2, S * 2);
    ctx.fillStyle = '#1a1917';
    ctx.fillRect(-S, 0, S * 2, S * 2);
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = S * 0.01;
    line(ctx, -S, 0, S, 0);
    for (let p = -80; p <= 80; p += 10) {
      if (p === 0) continue;
      const y = -p * ppd;
      const w = p % 30 === 0 ? 0.13 : 0.075;
      ctx.strokeStyle = p > 0 ? '#191918' : CREAM;
      ctx.lineWidth = S * 0.007;
      line(ctx, -w * S, y, w * S, y);
      if (p % 30 === 0) for (const side of [-1, 1]) strokeText(ctx, String(Math.abs(p)), side * S * 0.195, y, S * 0.045);
    }
    ctx.restore();
    // The ball is round: it darkens towards its edge.
    const g = ctx.createRadialGradient(m, m * 0.86, S * 0.1, m, m, S * 0.4);
    g.addColorStop(0, 'rgba(255,255,255,0.07)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.05)');
    g.addColorStop(1, 'rgba(0,0,0,0.72)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(m, m, S * 0.392, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = CREAM;
    for (const a of [-60, -30, -20, -10, 0, 10, 20, 30, 60]) {
      ctx.lineWidth = S * (a % 30 === 0 ? 0.014 : 0.008);
      line(ctx, m + Math.sin(a * DEG) * S * 0.405, m - Math.cos(a * DEG) * S * 0.405, m + Math.sin(a * DEG) * S * 0.455, m - Math.cos(a * DEG) * S * 0.455);
    }
    ctx.save();
    ctx.translate(m, m);
    ctx.rotate(-d.roll);
    ctx.fillStyle = CREAM;
    ctx.beginPath();
    ctx.moveTo(0, -S * 0.395);
    ctx.lineTo(-S * 0.026, -S * 0.345);
    ctx.lineTo(S * 0.026, -S * 0.345);
    ctx.fill();
    ctx.restore();
    const wings = (dx: number, dy: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = S * 0.02;
      ctx.beginPath();
      ctx.moveTo(m - S * 0.25 + dx, m + dy); ctx.lineTo(m - S * 0.09 + dx, m + dy); ctx.lineTo(m - S * 0.09 + dx, m + S * 0.04 + dy);
      ctx.moveTo(m + S * 0.25 + dx, m + dy); ctx.lineTo(m + S * 0.09 + dx, m + dy); ctx.lineTo(m + S * 0.09 + dx, m + S * 0.04 + dy);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(m + dx, m + dy, S * 0.014, 0, TAU);
      ctx.fill();
    };
    wings(S * 0.006, S * 0.014, 'rgba(0,0,0,0.5)');
    wings(0, 0, ORANGE);
    this.shade(S);
  }

  protected override asi(c: CockpitContext, S: number): void {
    const ang = (v: number) => (v <= 200 ? (v / 200) * 120 : 120 + ((v - 200) / 800) * 215) * DEG;
    this.face('asi', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = 0; v <= 1000; v += v < 200 ? 10 : 50) ticks.push(v);
      this.dial(ctx, S, ticks, (v) => v % 100 === 0, [1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => [v * 100, String(v)]), ang, ['KNOTS', 'X 100']);
      ctx.strokeStyle = '#bdb8a8';
      strokeText(ctx, 'MACH', S / 2, S * 0.295, S * 0.034);
    });
    this.drums(c.s.data.mach.toFixed(2), S / 2, S * 0.37, S * 0.23, S * 0.09);
    this.pointer(S, ang(clamp(c.s.data.cas / KT, 0, 1000)), 0.43, 0.036);
    this.hub(S);
    this.shade(S);
  }

  protected override alt(c: CockpitContext, S: number): void {
    const ft = Math.max(-999, c.s.data.altitudeMsl / FT);
    const ang = (v: number) => (v / 1000) * TAU;
    this.face('alt', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = 0; v < 1000; v += 20) ticks.push(v);
      this.dial(ctx, S, ticks, (v) => v % 100 === 0, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => [v * 100, String(v)]), ang, ['FEET']);
    });
    const up = Math.max(0, ft);
    this.drums(`${String(Math.floor(up / 1000)).padStart(2, '0')}${Math.floor((up % 1000) / 100)}00`, S / 2, S * 0.375, S * 0.32, S * 0.095);
    this.pointer(S, ang(((ft % 1000) + 1000) % 1000), 0.43, 0.034);
    this.hub(S);
    this.shade(S);
  }

  protected override vvi(c: CockpitContext, S: number): void {
    // 0 at nine o'clock, climb above, descent below, close together at the ends.
    const ang = (v: number) => -Math.PI / 2 + Math.sign(v) * Math.sqrt(Math.min(Math.abs(v), 6000) / 6000) * 170 * DEG;
    this.face('vvi', S, (ctx) => {
      this.dial(ctx, S, [-6000, -5000, -4000, -3000, -2000, -1500, -1000, -500, 0, 500, 1000, 1500, 2000, 3000, 4000, 5000, 6000], (v) => v % 1000 === 0 && v !== 3000 && v !== -3000 && Math.abs(v) !== 5000,
        [[0, '0'], [1000, '1'], [2000, '2'], [4000, '4'], [-1000, '1'], [-2000, '2'], [-4000, '4']], ang, []);
      ctx.strokeStyle = '#bdb8a8';
      strokeText(ctx, 'UP', S * 0.36, S * 0.41, S * 0.036);
      strokeText(ctx, 'DOWN', S * 0.38, S * 0.59, S * 0.036);
      strokeText(ctx, 'FT/MIN', S * 0.66, S * 0.42, S * 0.036);
      strokeText(ctx, 'X 1000', S * 0.66, S * 0.58, S * 0.036);
    });
    this.pointer(S, ang((c.s.data.verticalSpeed / FT) * 60), 0.43, 0.034);
    this.hub(S);
    this.shade(S);
  }

  /** Compass: a card that turns under a fixed mark. */
  protected override hdg(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const m = S / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, S, S);
    ctx.clip();
    this.blank(ctx, S);
    ctx.translate(m, m);
    ctx.rotate(-c.s.data.heading);
    ctx.translate(-m, -m);
    this.face('hdg', S, (f) => {
      for (let v = 0; v < 360; v += 5) {
        f.save();
        f.translate(m, m);
        f.rotate(v * DEG);
        f.strokeStyle = CREAM;
        f.lineWidth = S * (v % 10 === 0 ? 0.011 : 0.007);
        line(f, 0, -S * 0.45, 0, -S * (v % 10 === 0 ? 0.405 : 0.425));
        if (v % 30 === 0) strokeText(f, v % 90 === 0 ? 'NESW'[v / 90]! : String(v / 10), 0, -S * 0.345, S * (v % 90 === 0 ? 0.085 : 0.068));
        f.restore();
      }
    });
    ctx.restore();
    ctx.strokeStyle = CREAM;
    ctx.lineWidth = S * 0.014;
    ctx.beginPath();
    ctx.moveTo(m, S * 0.37); ctx.lineTo(m, S * 0.63);
    ctx.moveTo(S * 0.37, S * 0.5); ctx.lineTo(m, S * 0.46); ctx.lineTo(S * 0.63, S * 0.5);
    ctx.moveTo(S * 0.44, S * 0.62); ctx.lineTo(m, S * 0.6); ctx.lineTo(S * 0.56, S * 0.62);
    ctx.stroke();
    ctx.fillStyle = ORANGE;
    ctx.beginPath();
    ctx.moveTo(m, S * 0.1);
    ctx.lineTo(S * 0.47, S * 0.028);
    ctx.lineTo(S * 0.53, S * 0.028);
    ctx.fill();
    this.drums(compass3(c.s.data.heading), m, S * 0.735, S * 0.2, S * 0.085);
    this.shade(S);
  }

  protected override aoa(c: CockpitContext, S: number): void {
    const a = c.s.data.cas < 20 * KT ? 0 : c.s.data.alpha / DEG;
    const ang = (v: number) => (-135 + ((clamp(v, -5, 30) + 5) / 35) * 270) * DEG;
    this.face('aoa', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = -5; v <= 30; v += 2.5) ticks.push(v);
      this.dial(ctx, S, ticks, (v) => v % 10 === 0, [[0, '0'], [10, '10'], [20, '20'], [30, '30']], ang, ['ADD', 'UNITS'], 0.095);
      for (const [from, to, col] of [[8, 12, '#4f9a5c'], [12, 20, '#d9a02c'], [20, 30, '#c0392b']] as const) {
        ctx.strokeStyle = col;
        ctx.lineWidth = S * 0.026;
        ctx.beginPath();
        ctx.arc(S / 2, S / 2, S * 0.474, ang(from) - Math.PI / 2, ang(to) - Math.PI / 2);
        ctx.stroke();
      }
    });
    this.pointer(S, ang(a), 0.41, 0.044);
    this.hub(S, 0.055);
    this.shade(S);
  }

  protected override gmeter(c: CockpitContext, S: number): void {
    const ang = (v: number) => (-150 + ((clamp(v, -4, 10) + 4) / 14) * 300) * DEG;
    this.face('g', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = -4; v <= 10; v += 0.5) ticks.push(v);
      this.dial(ctx, S, ticks, (v) => v % 1 === 0, [-4, -2, 0, 2, 4, 6, 8, 10].map((v) => [v, String(Math.abs(v))]), ang, ['G'], 0.09);
    });
    this.pointer(S, ang(this.gMax), 0.4, 0.022, ORANGE, 0);
    this.pointer(S, ang(this.gMin), 0.4, 0.022, ORANGE, 0);
    this.pointer(S, ang(c.s.data.nz), 0.42, 0.042);
    this.hub(S, 0.055);
    this.shade(S);
  }

  protected override clock(c: CockpitContext, S: number): void {
    const t = 10.5 * 3600 + c.s.time; // the flight starts at 10:30
    this.face('clock', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = 0; v < 60; v++) ticks.push(v);
      const figures: Array<[number, string]> = [];
      for (let h = 1; h <= 12; h++) figures.push([(h % 12) * 5, String(h)]);
      this.dial(ctx, S, ticks, (v) => v % 5 === 0, figures, (v) => (v / 60) * TAU, ['8 DAY'], 0.074);
    });
    this.pointer(S, (((t / 3600) % 12) / 12) * TAU, 0.25, 0.042);
    this.pointer(S, (((t / 60) % 60) / 60) * TAU, 0.39, 0.032);
    this.pointer(S, ((Math.floor(t) % 60) / 60) * TAU, 0.43, 0.012, ORANGE);
    this.hub(S, 0.032);
    this.shade(S);
  }

  protected override fuel(c: CockpitContext, S: number): void {
    const kg = c.s.fuelKg;
    const ang = (v: number) => (-135 + (clamp(v, 0, 12) / 12) * 270) * DEG;
    this.face('fuel', S, (ctx) => {
      const ticks: number[] = [];
      for (let v = 0; v <= 12; v += 0.5) ticks.push(v);
      this.dial(ctx, S, ticks, (v) => v % 1 === 0, [0, 2, 4, 6, 8, 10, 12].map((v) => [v, String(v)]), ang, []);
      ctx.strokeStyle = '#bdb8a8';
      strokeText(ctx, 'FUEL', S / 2, S * 0.36, S * 0.045);
      strokeText(ctx, 'KG X 1000', S / 2, S * 0.8, S * 0.036);
    });
    this.drums(String(Math.round(kg / 10) * 10).padStart(5, '0'), S / 2, S * 0.69, S * 0.33, S * 0.095);
    this.pointer(S, ang(kg / 1000), 0.42, 0.036);
    this.hub(S);
    this.shade(S);
  }

  /** Engines and fuel: strips that rise beside a printed scale. */
  protected override emd(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0d0d0c';
    ctx.fillRect(0, 0, W, H);
    const e = c.s.engines;
    const r = e.map(engineReadout);
    const cap = Math.max(1000, c.fuelCapacityKg ?? c.spec.mass.fuelCapacityKg);
    const fuelKg = Math.max(0, c.s.fuelKg);
    const top = 26;
    const bot = H - 34;
    const strip = (x: number, frac: number, name: string, value: string, marks: string[], tone: string, reheatFrom = 2): void => {
      ctx.strokeStyle = CREAM;
      strokeText(ctx, name, x, 12, 8.5);
      ctx.fillStyle = '#000000';
      ctx.fillRect(x - 6, top, 12, bot - top);
      const h = clamp(frac, 0, 1) * (bot - top);
      ctx.fillStyle = tone;
      ctx.fillRect(x - 5, bot - h, 10, h);
      if (frac > reheatFrom) {
        ctx.fillStyle = '#f0a040';
        ctx.fillRect(x - 5, bot - h, 10, h - reheatFrom * (bot - top));
      }
      for (let i = 0; i <= 10; i++) {
        const y = bot - (i / 10) * (bot - top);
        ctx.strokeStyle = CREAM;
        ctx.lineWidth = i % 5 === 0 ? 1.5 : 0.8;
        line(ctx, x + 8, y, x + (i % 5 === 0 ? 15 : 12), y);
        const t = i % 5 === 0 ? marks[i / 5] : undefined;
        if (t) strokeText(ctx, t, x + 18, y, 6.5, 'left');
      }
      ctx.fillStyle = '#000000';
      ctx.fillRect(x - 22, H - 25, 44, 18);
      ctx.strokeStyle = '#f0b060';
      strokeText(ctx, value, x, H - 16, 10.5);
    };
    const engine = (i: number, x: number, name: string): void => {
      const reheat = e[i]?.reheat ?? 0;
      strip(x, ((r[i]?.rpmPct ?? 0) / 100) * 0.78 + reheat * 0.22, name, reheat > 0.05 ? `R${Math.round(100 + reheat * 20)}` : `${Math.round(r[i]?.rpmPct ?? 0)}%`, ['0', '', ''], '#e9e5d4', 0.785);
    };
    engine(0, 28, 'L ENG');
    engine(1, 82, 'R ENG');
    const low = fuelKg < 900 ? '#e0402c' : fuelKg < 2200 ? '#f0a040' : '#e9e5d4';
    strip(136, fuelKg / cap, cap > c.spec.mass.fuelCapacityKg + 500 ? 'FUEL+AUX' : 'FUEL', `${(fuelKg / 1000).toFixed(1)}T`, ['0', '1/2', '1'], low);
    ctx.strokeStyle = CREAM;
    strokeText(ctx, 'FLOW', 212, 12, 8.5);
    this.drums(String(Math.round((r[0]?.ffKgMin ?? 0) + (r[1]?.ffKgMin ?? 0))).padStart(4, '0'), 212, 38, 58, 22);
    ctx.strokeStyle = '#bdb8a8';
    strokeText(ctx, 'KG/MIN', 212, 59, 6.5);
    const bingo = fuelKg < 2200;
    caption(ctx, 176, 82, 72, 44, ['BINGO', 'FUEL'], fuelKg < 900 ? 'red' : 'amber', bingo && (fuelKg >= 900 || Math.floor(c.now / 320) % 2 === 0), 10);
  }

  protected override tile(x: number, y: number, cw: number, ch: number, label: string, tone: 'red' | 'amber' | 'green', lit: boolean): void {
    caption(this.ctx, x + 3, y + 3, cw - 6, ch - 6, [label], tone, lit, 15);
  }

  protected override lamp(W: number, H: number, lines: string[], col: string, on: boolean): void {
    caption(this.ctx, 0, 0, W, H, lines, col === '#ff3a2a' ? 'red' : 'amber', on, lines.length > 1 ? 14 : 17);
  }

  /** The radio and beacon readout: orange gas-discharge figures. */
  protected override ufc(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0c0503';
    ctx.fillRect(0, 0, W, H);
    const brg = bearingTo(c.s.pos, c.tacan);
    ctx.strokeStyle = '#ff9446';
    strokeText(ctx, `TCN ${c.tacan.channel} ${c.tacan.ident}`, 16, 32, 22, 'left', 0.13);
    strokeText(ctx, (brg.rangeM / NM).toFixed(1), W - 16, 32, 22, 'right', 0.13);
    strokeText(ctx, 'UHF 243.00', 16, 80, 22, 'left', 0.13);
    strokeText(ctx, `BRG ${compass3(brg.bearing)}`, W - 16, 80, 22, 'right', 0.13);
  }

  protected override ins(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0c0503';
    ctx.fillRect(0, 0, W, H);
    const s = c.s;
    // Rough latitude and longitude from the map frame (a flat plane round Keflavik): good to a few hundred metres near the base.
    const lat = 63.985 + s.pos.y / 111320;
    const lon = -22.6056 + s.pos.x / (111320 * Math.cos(lat * DEG));
    const dm = (v: number, name: string, w: number) => `${name}${String(Math.floor(Math.abs(v))).padStart(w, '0')}°${((Math.abs(v) % 1) * 60).toFixed(1).padStart(4, '0')}`;
    const wind = s.data.wind;
    const kt = Math.round(Math.hypot(wind.x, wind.y) / KT);
    const rows: Array<[string, string]> = [
      ['INS NAV', 'ALN OK'],
      [dm(lat, lat >= 0 ? 'N' : 'S', 2), dm(lon, lon >= 0 ? 'E' : 'W', 3)],
      [`TK ${compass3(groundTrack(s))}`, `GS ${Math.round(s.data.groundSpeed / KT)}`],
      ['WIND', kt < 1 ? 'CALM' : `${compass3(Math.atan2(-wind.x, -wind.y))}/${kt}`],
      [`ALT ${Math.round(s.data.altitudeMsl / FT)}`, `T ${Math.floor(s.time / 60)}:${String(Math.floor(s.time % 60)).padStart(2, '0')}`],
    ];
    ctx.strokeStyle = '#ff9446';
    rows.forEach(([a, b], i) => {
      strokeText(ctx, a, 16, 28 + i * 42, 17, 'left', 0.13);
      strokeText(ctx, b, W - 16, 28 + i * 42, 17, 'right', 0.13);
    });
  }

  /** Three greens: red while a leg is travelling, dark when it is up. */
  protected override gear(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, W, H);
    const g = c.s.gearPos;
    const down = g >= 0.99;
    const moving = g > 0.01 && g < 0.99;
    for (const [x, y, t] of [[W / 2, H * 0.3, 'NOSE'], [W * 0.2, H * 0.72, 'PORT'], [W * 0.8, H * 0.72, 'STBD']] as const) {
      caption(ctx, x - 27, y - 18, 54, 36, [t], down ? 'green' : 'red', down || moving, 10.5);
    }
  }

  protected override flap(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, W, H);
    const pos = c.s.flapPos;
    const blown = pos >= 0.4 && c.s.engines.some((e) => e.thrustN > 2000);
    const items: Array<[string, boolean, Tone]> = [
      ['UP', pos < 0.25, 'white'],
      ['T/O', pos >= 0.25 && pos < 1.35, pos >= 0.75 ? 'green' : 'amber'],
      ['LDG', pos >= 1.35, pos >= 1.75 ? 'green' : 'amber'],
      ['BLC', blown, 'green'],
    ];
    const w = W / items.length;
    items.forEach(([t, on, tone], i) => caption(ctx, w * i + 2, 8, w - 4, H - 16, [t], tone, on, 12));
  }
}

const TONE: Record<string, Tone> = { '#42ff82': 'green', '#ffb627': 'amber', '#ff3a2a': 'red' };
/** The bright screen colours that the shared code asks for, as filament and gas-discharge ones. */
const INK: Record<string, string> = { '#6dff8a': '#b9e2ab', '#7ae89a': '#7d8f78', '#6c8c75': '#7a786c', '#8a6a3a': '#8a6a3a', '#ff5a4a': '#ff6a48', '#ffb347': '#ffb45c' };

/** A small lit window with a few words, drawn again only when they change: LiveText in the British style. */
export class BritishCaption {
  readonly mesh: Mesh;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: CanvasTexture;
  private key = '';

  constructor(panel: PanelFace, u: number, v: number, w: number, h: number, ppm = 1400) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * ppm * 1.4);
    canvas.height = Math.round(h * ppm * 1.4);
    this.ctx = canvas.getContext('2d')!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    this.mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    this.mesh.position.copy(panel.at(u, v, 0.0007));
    this.mesh.quaternion.setFromRotationMatrix(this.mesh.matrix.makeBasis(panel.right, panel.up, panel.normal));
    this.set([{ t: '' }]);
  }

  set(lines: LiveLine[], _align: CanvasTextAlign = 'center', bg = ''): void {
    const key = `${bg}|${lines.map((l) => `${l.c ?? ''}${l.t}`).join('|')}`;
    if (key === this.key) return;
    this.key = key;
    const ctx = this.ctx;
    const { width: W, height: H } = ctx.canvas;
    const tone = TONE[bg];
    if (tone) {
      caption(ctx, 0, 0, W, H, lines.map((l) => l.t.trim()), tone, true, (H / lines.length) * 0.46);
    } else {
      ctx.fillStyle = '#040404';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = bg === '#58120e' ? bg : '#060606';
      ctx.fillRect(2, 2, W - 4, H - 4);
      for (const [i, l] of lines.entries()) {
        const t = l.t.replace(/ {2,}/g, '   ').replace('@', '/ ').trim();
        ctx.strokeStyle = INK[l.c ?? '#ffb347'] ?? l.c!;
        strokeText(ctx, t, W / 2, (H / lines.length) * (i + 0.5), Math.min((H / lines.length) * 0.46, (W * 0.9) / Math.max(0.1, strokeWidth(t))), 'center', 0.15);
      }
    }
    this.texture.needsUpdate = true;
  }
}
