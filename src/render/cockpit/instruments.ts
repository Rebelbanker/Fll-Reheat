import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import { DEG, clamp } from '../../sim';
import { FT, KT, NM, bearingTo, cautionLights, compass3, engineReadout, groundTrack, type Light } from '../../cockpit/avionics';
import { CRT_GREEN, MONO, SANS, dialFace, font, glow, glowOff, line, needle, text } from './draw';
import type { CockpitContext } from './mfd';

// Every small instrument and lamp of the cockpit is drawn into one shared picture (an "atlas"), redrawn about 15 times
// a second and mapped onto little patches of the panel: the standby dials, the engine monitor, the caution panel, the
// up-front controller's readout, the gear and flap lights, the master caution and warning, the AOA indexer, the radar
// warning scope and the navigation computer's screen. One picture means one texture upload per redraw.

export type AtlasName =
  | 'sadi' | 'asi' | 'alt' | 'rwr' | 'aoa' | 'gmeter' | 'emd' | 'caution' | 'clock' | 'fuel' | 'ufc' | 'ins' | 'gear' | 'flap'
  | 'mcaution' | 'mwarn' | 'aoaidx' | 'firel' | 'firer' | 'vvi' | 'hdg';

const SIZE = 1024;
const RECTS: Record<AtlasName, [number, number, number, number]> = {
  sadi: [0, 0, 256, 256],
  asi: [256, 0, 192, 192],
  alt: [448, 0, 192, 192],
  rwr: [640, 0, 256, 256],
  aoa: [896, 0, 128, 128],
  gmeter: [896, 128, 128, 128],
  vvi: [256, 192, 192, 192],
  clock: [448, 192, 192, 192],
  emd: [0, 256, 256, 160],
  caution: [640, 256, 384, 300],
  fuel: [256, 384, 192, 192],
  ufc: [0, 576, 448, 112],
  ins: [0, 688, 384, 224],
  gear: [448, 576, 160, 112],
  flap: [608, 576, 160, 64],
  mcaution: [768, 576, 128, 64],
  mwarn: [896, 576, 128, 64],
  aoaidx: [960, 640, 64, 128],
  firel: [448, 704, 128, 56],
  firer: [576, 704, 128, 56],
  hdg: [448, 384, 192, 192],
};

export class InstrumentAtlas {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: CanvasTexture;
  /** Highest and lowest g since the start (the G meter's tell-tale needles). */
  gMax = 1;
  gMin = 1;
  /** The master caution lamp latches on when a new caution appears, until it is pressed. */
  masterCaution = false;
  private litBefore = new Set<string>();
  private primed = false;
  lights: Light[] = [];

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = SIZE;
    this.canvas.height = SIZE;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.anisotropy = 4;
  }

  /** Texture coordinates of a region: [u0, v0, u1, v1] with v up. */
  uvRect(name: AtlasName): [number, number, number, number] {
    const [x, y, w, h] = RECTS[name];
    return [x / SIZE, 1 - (y + h) / SIZE, (x + w) / SIZE, 1 - y / SIZE];
  }

  resetMasterCaution(): void {
    this.masterCaution = false;
  }

  resetTellTales(): void {
    this.gMax = 1;
    this.gMin = 1;
  }

  draw(c: CockpitContext): void {
    const s = c.s;
    if (!s.data.weightOnWheels) {
      this.gMax = Math.max(this.gMax, s.data.nz);
      this.gMin = Math.min(this.gMin, s.data.nz);
    }
    this.lights = cautionLights(s, c.spec);
    // A caution that comes on lights the master caution; the ones already on when the flight starts do not.
    if (this.primed) {
      for (const l of this.lights) {
        if (l.on && l.level === 'caution' && !this.litBefore.has(l.id)) this.masterCaution = true;
      }
    }
    this.primed = true;
    this.litBefore = new Set(this.lights.filter((l) => l.on).map((l) => l.id));
    const ctx = this.ctx;
    const region = (name: AtlasName, fn: (w: number, h: number) => void) => {
      const [x, y, w, h] = RECTS[name];
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.translate(x, y);
      fn(w, h);
      ctx.restore();
    };
    region('sadi', (w) => this.sadi(c, w));
    region('asi', (w) => this.asi(c, w));
    region('alt', (w) => this.alt(c, w));
    region('vvi', (w) => this.vvi(c, w));
    region('hdg', (w) => this.hdg(c, w));
    region('rwr', (w) => this.rwr(c, w));
    region('aoa', (w) => this.aoa(c, w));
    region('gmeter', (w) => this.gmeter(c, w));
    region('clock', (w) => this.clock(c, w));
    region('fuel', (w) => this.fuel(c, w));
    region('emd', (w, h) => this.emd(c, w, h));
    region('caution', (w, h) => this.caution(c, w, h));
    region('ufc', (w, h) => this.ufc(c, w, h));
    region('ins', (w, h) => this.ins(c, w, h));
    region('gear', (w, h) => this.gear(c, w, h));
    region('flap', (w, h) => this.flap(c, w, h));
    region('mcaution', (w, h) => this.lamp(w, h, ['MASTER', 'CAUTION'], '#ffb020', this.masterCaution && Math.floor(c.now / 400) % 2 === 0));
    const warn = this.lights.some((l) => l.on && l.level === 'warning');
    region('mwarn', (w, h) => this.lamp(w, h, ['MASTER', 'WARNING'], '#ff3a2a', warn && Math.floor(c.now / 300) % 2 === 0));
    region('aoaidx', (w, h) => this.aoaIndexer(c, w, h));
    region('firel', (w, h) => this.lamp(w, h, ['L FIRE'], '#ff3a2a', false));
    region('firer', (w, h) => this.lamp(w, h, ['R FIRE'], '#ff3a2a', false));
    this.texture.needsUpdate = true;
  }

  // ---------------- dials ----------------

  private sadi(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const d = c.s.data;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cx, r * 0.86, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cx);
    ctx.rotate(-d.roll);
    const ppd = (r * 0.86) / 40;
    ctx.translate(0, (d.pitch / DEG) * ppd);
    ctx.fillStyle = '#9fa6ac';
    ctx.fillRect(-S, -S * 2, S * 2, S * 2);
    ctx.fillStyle = '#16181a';
    ctx.fillRect(-S, 0, S * 2, S * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    line(ctx, -S, 0, S, 0);
    ctx.lineWidth = 2;
    font(ctx, 14);
    for (let p = -60; p <= 60; p += 10) {
      if (p === 0) continue;
      const y = -p * ppd;
      ctx.strokeStyle = p > 0 ? '#1a1a1a' : '#e8e8e8';
      ctx.fillStyle = ctx.strokeStyle;
      line(ctx, -24, y, 24, y);
      text(ctx, String(Math.abs(p)), 38, y);
    }
    ctx.restore();
    ctx.save();
    ctx.translate(cx, cx);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    for (const a of [-60, -30, -20, -10, 0, 10, 20, 30, 60]) {
      const ar = a * DEG;
      line(ctx, Math.sin(ar) * r * 0.88, -Math.cos(ar) * r * 0.88, Math.sin(ar) * r * 0.98, -Math.cos(ar) * r * 0.98);
    }
    ctx.rotate(-d.roll);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.86);
    ctx.lineTo(-8, -r * 0.72);
    ctx.lineTo(8, -r * 0.72);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = '#ff8a1e';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx - 62, cx); ctx.lineTo(cx - 20, cx); ctx.lineTo(cx - 12, cx + 10); ctx.lineTo(cx, cx); ctx.lineTo(cx + 12, cx + 10); ctx.lineTo(cx + 20, cx); ctx.lineTo(cx + 62, cx);
    ctx.stroke();
    this.bezelRing(cx, cx, r);
  }

  private asi(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const kt = c.s.data.cas / KT;
    const ang = (v: number) => (v <= 200 ? (v / 200) * 130 : 130 + ((v - 200) / 700) * 200) * DEG - 0 * DEG;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ticks: number[] = [];
    for (let v = 0; v <= 900; v += v < 200 ? 10 : 50) ticks.push(v);
    dialFace(ctx, cx, cx, r, ticks, new Set([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]), [[100, '1'], [200, '2'], [300, '3'], [400, '4'], [500, '5'], [600, '6'], [700, '7'], [800, '8']], ang, 'KNOTS');
    ctx.fillStyle = '#eef0f2';
    font(ctx, S * 0.075, '600');
    text(ctx, `M ${c.s.data.mach.toFixed(2)}`, cx, cx - r * 0.3);
    needle(ctx, cx, cx, ang(clamp(kt, 0, 900)), r * 0.86, S * 0.05);
    this.bezelRing(cx, cx, r);
  }

  private alt(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const ft = c.s.data.altitudeMsl / FT;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ticks: number[] = [];
    for (let v = 0; v < 1000; v += 20) ticks.push(v);
    const ang = (v: number) => (v / 1000) * Math.PI * 2;
    dialFace(ctx, cx, cx, r, ticks, new Set([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]), [[0, '0'], [100, '1'], [200, '2'], [300, '3'], [400, '4'], [500, '5'], [600, '6'], [700, '7'], [800, '8'], [900, '9']], ang, 'ALT');
    // Drum counter for thousands.
    ctx.fillStyle = '#000';
    ctx.fillRect(cx - S * 0.2, cx - S * 0.2, S * 0.4, S * 0.13);
    ctx.fillStyle = '#f0f0f0';
    font(ctx, S * 0.105, 'bold', MONO);
    text(ctx, String(Math.floor(Math.max(0, ft) / 1000)).padStart(2, '0') + ',' + String(Math.floor((Math.max(0, ft) % 1000) / 100)), cx, cx - S * 0.135);
    needle(ctx, cx, cx, ang(((ft % 1000) + 1000) % 1000), r * 0.86, S * 0.045);
    this.bezelRing(cx, cx, r);
  }

  private vvi(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const fpm = (c.s.data.verticalSpeed / FT) * 60;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    // Non-linear, 0 at 9 o'clock, climb above, descent below, +/- 6,000 ft/min at 170 degrees.
    const ang = (v: number) => -Math.PI / 2 + Math.sign(v) * Math.sqrt(Math.min(Math.abs(v), 6000) / 6000) * 170 * DEG;
    const ticks = [-6000, -4000, -3000, -2000, -1000, -500, 0, 500, 1000, 2000, 3000, 4000, 6000];
    dialFace(ctx, cx, cx, r, ticks, new Set([-6000, -4000, -2000, -1000, 0, 1000, 2000, 4000, 6000]), [[0, '0'], [1000, '1'], [2000, '2'], [4000, '4'], [6000, '6'], [-1000, '1'], [-2000, '2'], [-4000, '4']], ang, 'VS x1000');
    needle(ctx, cx, cx, ang(fpm), r * 0.86, S * 0.045);
    this.bezelRing(cx, cx, r);
  }

  /** Standby heading indicator: a compass card that turns under a fixed lubber mark, with the heading in a window. */
  private hdg(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const hdgDeg = ((c.s.data.heading / DEG) % 360 + 360) % 360;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ticks: number[] = [];
    for (let v = 0; v < 360; v += 5) ticks.push(v);
    const majors = new Set<number>();
    for (let v = 0; v < 360; v += 10) majors.add(v);
    const labels: Array<[number, string]> = [];
    for (let v = 0; v < 360; v += 30) labels.push([v, v === 0 ? 'N' : v === 90 ? 'E' : v === 180 ? 'S' : v === 270 ? 'W' : String(v / 10)]);
    dialFace(ctx, cx, cx, r, ticks, majors, labels, (v) => (v - hdgDeg) * DEG);
    // The aircraft in the middle, a lubber mark at the top and a heading window.
    ctx.fillStyle = '#ff8a1e';
    ctx.beginPath();
    ctx.moveTo(cx, cx - r * 0.3);
    ctx.lineTo(cx + r * 0.07, cx + r * 0.05);
    ctx.lineTo(cx + r * 0.3, cx + r * 0.13);
    ctx.lineTo(cx + r * 0.3, cx + r * 0.2);
    ctx.lineTo(cx + r * 0.05, cx + r * 0.15);
    ctx.lineTo(cx + r * 0.05, cx + r * 0.3);
    ctx.lineTo(cx + r * 0.12, cx + r * 0.36);
    ctx.lineTo(cx - r * 0.12, cx + r * 0.36);
    ctx.lineTo(cx - r * 0.05, cx + r * 0.3);
    ctx.lineTo(cx - r * 0.05, cx + r * 0.15);
    ctx.lineTo(cx - r * 0.3, cx + r * 0.2);
    ctx.lineTo(cx - r * 0.3, cx + r * 0.13);
    ctx.lineTo(cx - r * 0.07, cx + r * 0.05);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cx - r * 0.99);
    ctx.lineTo(cx - r * 0.07, cx - r * 0.82);
    ctx.lineTo(cx + r * 0.07, cx - r * 0.82);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#000';
    ctx.fillRect(cx - r * 0.2, cx - r * 0.62, r * 0.4, r * 0.17);
    ctx.fillStyle = '#f0f0f0';
    font(ctx, S * 0.1, 'bold', MONO);
    text(ctx, compass3(c.s.data.heading), cx, cx - r * 0.535);
    this.bezelRing(cx, cx, r);
  }

  private aoa(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const a = c.s.data.cas < 20 * KT ? 0 : c.s.data.alpha / DEG;
    const cx = S / 2;
    const r = S * 0.45;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ang = (v: number) => (-135 + (clamp(v, -5, 30) + 5) / 35 * 270) * DEG;
    const ticks: number[] = [];
    for (let v = -5; v <= 30; v += 5) ticks.push(v);
    dialFace(ctx, cx, cx, r, ticks, new Set([0, 10, 20, 30]), [[0, '0'], [10, '10'], [20, '20'], [30, '30']], ang, 'AOA');
    ctx.lineWidth = S * 0.04;
    for (const [from, to, col] of [[8, 12, '#3ee07a'], [12, 20, '#ffcc33'], [20, 30, '#ff4a3a']] as const) {
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(cx, cx, r * 0.92, ang(from) - Math.PI / 2, ang(to) - Math.PI / 2);
      ctx.stroke();
    }
    needle(ctx, cx, cx, ang(a), r * 0.85, S * 0.06);
    this.bezelRing(cx, cx, r);
  }

  private gmeter(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const cx = S / 2;
    const r = S * 0.45;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ang = (v: number) => (-150 + (clamp(v, -4, 10) + 4) / 14 * 300) * DEG;
    const ticks: number[] = [];
    for (let v = -4; v <= 10; v++) ticks.push(v);
    dialFace(ctx, cx, cx, r, ticks, new Set([-4, -2, 0, 2, 4, 6, 8, 10]), [[-2, '-2'], [0, '0'], [2, '2'], [4, '4'], [6, '6'], [8, '8'], [10, '10']], ang, 'G');
    needle(ctx, cx, cx, ang(this.gMax), r * 0.8, S * 0.035, '#ff9a3c', 0);
    needle(ctx, cx, cx, ang(this.gMin), r * 0.8, S * 0.035, '#ff9a3c', 0);
    needle(ctx, cx, cx, ang(c.s.data.nz), r * 0.86, S * 0.055);
    this.bezelRing(cx, cx, r);
  }

  private clock(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const cx = S / 2;
    const r = S * 0.45;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const t = 10.5 * 3600 + c.s.time; // the flight starts at 10:30
    const ticks: number[] = [];
    for (let v = 0; v < 60; v++) ticks.push(v);
    const majors = new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    dialFace(ctx, cx, cx, r, ticks, majors, [[0, '12'], [15, '3'], [30, '6'], [45, '9']], (v) => (v / 60) * Math.PI * 2);
    needle(ctx, cx, cx, ((t / 3600) % 12) / 12 * Math.PI * 2, r * 0.52, S * 0.06);
    needle(ctx, cx, cx, ((t / 60) % 60) / 60 * Math.PI * 2, r * 0.8, S * 0.045);
    needle(ctx, cx, cx, (Math.floor(t) % 60) / 60 * Math.PI * 2, r * 0.86, S * 0.018, '#ff9a3c');
    this.bezelRing(cx, cx, r);
  }

  private fuel(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const kg = c.s.fuelKg;
    const cx = S / 2;
    const r = S * 0.46;
    ctx.fillStyle = '#0b0c0e';
    ctx.fillRect(0, 0, S, S);
    const ang = (v: number) => (-135 + clamp(v, 0, 12) / 12 * 270) * DEG;
    const ticks: number[] = [];
    for (let v = 0; v <= 12; v += 1) ticks.push(v);
    dialFace(ctx, cx, cx, r, ticks, new Set([0, 2, 4, 6, 8, 10, 12]), [[0, '0'], [2, '2'], [4, '4'], [6, '6'], [8, '8'], [10, '10'], [12, '12']], ang, 'FUEL kg x1000');
    ctx.fillStyle = '#000';
    ctx.fillRect(cx - S * 0.2, cx + S * 0.13, S * 0.4, S * 0.12);
    ctx.fillStyle = '#f0f0f0';
    font(ctx, S * 0.09, 'bold', MONO);
    text(ctx, String(Math.round(kg / 10) * 10).padStart(5, '0'), cx, cx + S * 0.19);
    needle(ctx, cx, cx, ang(kg / 1000), r * 0.84, S * 0.05);
    this.bezelRing(cx, cx, r);
  }

  private bezelRing(cx: number, cy: number, r: number): void {
    const ctx = this.ctx;
    ctx.strokeStyle = '#2c2f33';
    ctx.lineWidth = r * 0.1;
    ctx.beginPath();
    ctx.arc(cx, cy, r + r * 0.03, 0, Math.PI * 2);
    ctx.stroke();
    // Glass glint.
    const g = ctx.createLinearGradient(cx - r, cy - r, cx + r * 0.2, cy + r * 0.2);
    g.addColorStop(0, 'rgba(255,255,255,0.10)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---------------- screens and lamps ----------------

  private rwr(c: CockpitContext, S: number): void {
    const ctx = this.ctx;
    const cx = S / 2;
    ctx.fillStyle = '#020a05';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(89,255,138,0.5)';
    ctx.lineWidth = 2;
    for (const k of [0.15, 0.3, 0.45]) {
      ctx.beginPath();
      ctx.arc(cx, cx, S * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let a = 0; a < 360; a += 30) {
      const ar = a * DEG;
      line(ctx, cx + Math.sin(ar) * S * 0.42, cx - Math.cos(ar) * S * 0.42, cx + Math.sin(ar) * S * 0.47, cx - Math.cos(ar) * S * 0.47);
    }
    glow(ctx, CRT_GREEN, 6);
    ctx.strokeStyle = CRT_GREEN;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cx - 12); ctx.lineTo(cx, cx + 12);
    ctx.moveTo(cx - 12, cx - 1); ctx.lineTo(cx + 12, cx - 1);
    ctx.stroke();
    ctx.fillStyle = CRT_GREEN;
    font(ctx, 18, 'bold');
    text(ctx, 'RWR', S * 0.16, S * 0.1);
    font(ctx, 15, 'bold');
    text(ctx, Math.floor(c.now / 2000) % 2 === 0 ? 'SRCH' : 'CLEAR', S * 0.82, S * 0.92);
    glowOff(ctx);
  }

  private emd(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0c0703';
    ctx.fillRect(0, 0, W, H);
    const e = c.s.engines.map(engineReadout);
    const amber = '#ffb347';
    ctx.fillStyle = amber;
    glow(ctx, 'rgba(255,170,60,0.8)', 5);
    font(ctx, 15, 'bold', SANS);
    text(ctx, 'L', W * 0.5, 14);
    text(ctx, 'R', W * 0.8, 14);
    const rows: Array<[string, (i: number) => string]> = [
      ['RPM %', (i) => (e[i]?.rpmPct ?? 0).toFixed(0)],
      ['JPT °C', (i) => (e[i]?.jptC ?? 0).toFixed(0)],
      ['FF kg/m', (i) => (e[i]?.ffKgMin ?? 0).toFixed(0)],
      ['NOZ %', (i) => (e[i]?.nozPct ?? 0).toFixed(0)],
      ['OIL', (i) => (e[i]?.oilPsi ?? 0).toFixed(0)],
    ];
    rows.forEach(([label, get], k) => {
      const y = 40 + k * 26;
      font(ctx, 14, 'bold', SANS);
      text(ctx, label, 8, y, 'left');
      font(ctx, 22, 'bold', MONO);
      text(ctx, get(0).padStart(3, ' '), W * 0.5, y);
      text(ctx, get(1).padStart(3, ' '), W * 0.8, y);
    });
    glowOff(ctx);
  }

  private caution(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#121315';
    ctx.fillRect(0, 0, W, H);
    const cols = 4;
    const rows = 6;
    const cw = W / cols;
    const ch = H / rows;
    this.lights.forEach((l, i) => {
      const x = (i % cols) * cw;
      const y = Math.floor(i / cols) * ch;
      const on = l.on && (l.level !== 'warning' || Math.floor(c.now / 300) % 2 === 0 || l.id === 'gear');
      const col = l.level === 'warning' ? '#ff3a2a' : l.level === 'advisory' ? '#4cff7a' : '#ffb020';
      ctx.fillStyle = on ? col : '#26282b';
      ctx.fillRect(x + 4, y + 4, cw - 8, ch - 8);
      if (on) {
        const g = ctx.createRadialGradient(x + cw / 2, y + ch / 2, 2, x + cw / 2, y + ch / 2, cw * 0.6);
        g.addColorStop(0, 'rgba(255,255,255,0.35)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x + 4, y + 4, cw - 8, ch - 8);
      }
      ctx.fillStyle = on ? '#1a0e00' : '#6d7277';
      font(ctx, 17, 'bold');
      text(ctx, l.label, x + cw / 2, y + ch / 2 + 1);
    });
  }

  private ufc(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#031006';
    ctx.fillRect(0, 0, W, H);
    const s = c.s;
    const brg = bearingTo(s.pos, c.tacan);
    glow(ctx, CRT_GREEN, 6);
    ctx.fillStyle = CRT_GREEN;
    font(ctx, 26, 'bold', MONO);
    text(ctx, `TCN ${c.tacan.channel} ${c.tacan.ident} ${(brg.rangeM / NM).toFixed(1).padStart(5, ' ')}`, 14, 30, 'left');
    text(ctx, `UHF 243.00  BRG ${compass3(brg.bearing)}`, 14, 76, 'left');
    glowOff(ctx);
  }

  private ins(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#031006';
    ctx.fillRect(0, 0, W, H);
    const s = c.s;
    // Rough latitude and longitude from the map frame (a flat plane round Keflavik): good to a few hundred metres near the base.
    const lat = 63.985 + s.pos.y / 111320;
    const lon = -22.6056 + s.pos.x / (111320 * Math.cos(lat * DEG));
    const dm = (v: number, pos: string, neg: string, w: number) => {
      const a = Math.abs(v);
      const deg = Math.floor(a);
      const min = (a - deg) * 60;
      return `${v >= 0 ? pos : neg}${String(deg).padStart(w, '0')}°${min.toFixed(1).padStart(4, '0')}`;
    };
    glow(ctx, CRT_GREEN, 5);
    ctx.fillStyle = CRT_GREEN;
    font(ctx, 22, 'bold', MONO);
    const wind = s.data.wind;
    const wspd = Math.hypot(wind.x, wind.y) / KT;
    const lines = [
      'INS  NAV     ALN OK',
      `${dm(lat, 'N', 'S', 2)}  ${dm(lon, 'E', 'W', 3)}`,
      `TK ${compass3(groundTrack(s))}  GS ${String(Math.round(s.data.groundSpeed / KT)).padStart(3, ' ')}`,
      `WIND ${wspd < 0.5 ? 'CALM' : `${compass3(Math.atan2(-wind.x, -wind.y))}/${Math.round(wspd)}`}`,
      `ALT ${Math.round(s.data.altitudeMsl / FT).toString().padStart(5, ' ')}  T ${Math.floor(s.time / 60)}:${String(Math.floor(s.time % 60)).padStart(2, '0')}`,
    ];
    lines.forEach((t, i) => text(ctx, t, 12, 26 + i * 40, 'left'));
    glowOff(ctx);
  }

  private gear(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#121315';
    ctx.fillRect(0, 0, W, H);
    const g = c.s.gearPos;
    const down = g >= 0.99;
    const moving = g > 0.01 && g < 0.99;
    const spots: Array<[number, number, string]> = [[W / 2, H * 0.3, 'NOSE'], [W * 0.2, H * 0.72, 'L'], [W * 0.8, H * 0.72, 'R']];
    for (const [x, y, label] of spots) {
      ctx.fillStyle = down ? '#3ee07a' : moving ? '#ff3a2a' : '#26282b';
      ctx.fillRect(x - 24, y - 16, 48, 32);
      ctx.fillStyle = down || moving ? '#05140a' : '#6d7277';
      font(ctx, 16, 'bold');
      text(ctx, label, x, y + 1);
    }
  }

  private flap(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#121315';
    ctx.fillRect(0, 0, W, H);
    const names = c.spec.aero.flaps.map((f) => (f.name === 'TAKEOFF' ? 'T/O' : f.name === 'LAND' ? 'LDG' : f.name));
    const pos = c.s.flapPos;
    names.forEach((n, i) => {
      const x = (W / names.length) * (i + 0.5);
      const on = Math.abs(pos - i) < 0.15;
      const moving = !on && Math.abs(pos - Math.round(pos)) > 0.05 && Math.abs(pos - i) < 1;
      ctx.fillStyle = on ? '#3ee07a' : moving ? '#ffb020' : '#26282b';
      ctx.fillRect(x - 22, 12, 44, 40);
      ctx.fillStyle = on || moving ? '#05140a' : '#6d7277';
      font(ctx, 16, 'bold');
      text(ctx, n, x, 33);
    });
  }

  private lamp(W: number, H: number, lines: string[], col: string, on: boolean): void {
    const ctx = this.ctx;
    ctx.fillStyle = on ? col : '#2a1d1a';
    ctx.fillRect(0, 0, W, H);
    if (on) {
      const g = ctx.createRadialGradient(W / 2, H / 2, 2, W / 2, H / 2, W * 0.6);
      g.addColorStop(0, 'rgba(255,255,255,0.45)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.fillStyle = on ? '#1a0800' : '#77655f';
    font(ctx, lines.length > 1 ? 18 : 22, 'bold');
    lines.forEach((t, i) => text(ctx, t, W / 2, H / 2 + (i - (lines.length - 1) / 2) * 21));
  }

  private aoaIndexer(c: CockpitContext, W: number, H: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#0d0e10';
    ctx.fillRect(0, 0, W, H);
    const s = c.s;
    const active = s.gearPos > 0.99 && !s.data.weightOnWheels;
    const a = s.data.alpha / DEG;
    const high = active && a > 11.5;
    const on = active && a >= 8.5 && a <= 11.5;
    const low = active && a < 8.5;
    const cx = W / 2;
    ctx.lineWidth = 7;
    ctx.strokeStyle = high ? '#ff8a3a' : '#2a2c2f';
    ctx.beginPath(); ctx.moveTo(cx - 20, 34); ctx.lineTo(cx, 14); ctx.lineTo(cx + 20, 34); ctx.stroke();
    ctx.strokeStyle = on ? '#3ee07a' : '#2a2c2f';
    ctx.beginPath(); ctx.arc(cx, H / 2, 13, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = low ? '#ffcc33' : '#2a2c2f';
    ctx.beginPath(); ctx.moveTo(cx - 20, H - 34); ctx.lineTo(cx, H - 14); ctx.lineTo(cx + 20, H - 34); ctx.stroke();
  }
}
