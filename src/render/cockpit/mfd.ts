import type { HitsRunway } from '../../cockpit/hits';
import { CanvasTexture, LinearFilter, SRGBColorSpace } from 'three';
import { DEG, clamp, type AirborneRadar, type AircraftSpec, type BomberStatus, type RwrSystem, type SimState, type WsoDirector } from '../../sim';
import {
  FT, KT, NM, bearingTo, compass3, enduranceMin, engineReadout, flightPathMarker, groundTrack, headingDelta, mapHeights, radarAltitudeFt,
  terrainProfile, tfrDemand,
} from '../../cockpit/avionics';
import { CRT_BG, CRT_DIM, CRT_GREEN, boxedText, crtFinish, font, glow, glowOff, line, text } from './draw';

// The three CRT displays of the "what if" 1980s TSR-2 front cockpit: two monochrome green multi-function displays either
// side and a colour one in the middle (in the spirit of the F-15E's two MPDs and its colour MPCD). Each has twenty push
// buttons round the edge; the bottom five pick the page, the top-left one changes a setting on pages that have one.
// Pages: ADI (attitude), TFR (terrain-following radar profile, the TSR-2's party piece), HSI (compass and the way home
// to the Keflavik TACAN), ENG (engines and fuel) and MAP (a moving map drawn from the game's own height data).

export type NavLightMode = 'off' | 'flash' | 'steady';

export interface CockpitContext {
  s: SimState;
  spec: AircraftSpec;
  /** Ground height (m above sea level) at a map point (m east, m north of Keflavik). */
  groundAt: (x: number, y: number) => number;
  /** Frame time, ms. */
  now: number;
  /** The navigation beacon the HSI and the UFC point at. */
  tacan: { x: number; y: number; ident: string; channel: string };
  /** Runway ends (map metres), for the map and the HSI. */
  runway: { x0: number; y0: number; x1: number; y1: number };
  /** Every other runway in the country, drawn thinner on the maps so an approach to any airfield can be seen on them. */
  otherRunways?: ReadonlyArray<{ x0: number; y0: number; x1: number; y1: number }>;
  /** The bomber's switches and sights (W1): the terrain-following mode, master arm, bay doors, the bomb picked, the pipper. */
  bomber?: BomberStatus;
  /** What is wrong with the aircraft after damage (build D1), most urgent first; shown on the head-up display. */
  damage?: string[];
  /** How much of the avionics still works, 0 to 1 (after damage): the displays flicker and fail below about a half. */
  avionics?: number;
  /** Highway in the sky (build D3): whether the head-up display draws the approach tunnel, and the approaches it may draw (one per runway end). */
  hits?: { on: boolean; ends: HitsRunway[] };
  /** Phase B avionics: Blue Vixen multi-mode radar, Sky Guardian RWR & AI WSO backseat targeting pod. */
  avionicsData?: { radar: AirborneRadar; rwr: RwrSystem; wso: WsoDirector };
  /** Live rain intensity at the cockpit (0..1) for animated windshield rain streaks. */
  rain?: number;
  /** Exterior navigation, anti-collision strobe, and nose landing lights state (toggleable via cockpit switch or N key). */
  navLights?: NavLightMode;
  /** Live chaff and flare cartridges remaining on the aircraft (for the under-HUD CMDS counter). */
  countermeasures?: { chaff: number; flare: number };
  /** Effective mission fuel capacity (kg), including TSR-2's +2,200 kg empty-bay aux tank when fitted. */
  fuelCapacityKg?: number;
}

export type MfdPage = 'ADI' | 'TFR' | 'HSI' | 'ENG' | 'MAP' | 'RDR' | 'TGP' | 'FUEL';
export const MFD_PAGES: MfdPage[] = ['ADI', 'TFR', 'HSI', 'ENG', 'MAP'];

/** Which button is which: 0-4 along the top (left to right), 5-9 down the right, 10-14 along the bottom (left to right), 15-19 down the left. */
export const OSB_COUNT = 20;

const TFR_CLEARANCES_FT = [200, 500, 1000];
const MAP_RANGES_NM = [10, 20, 40, 80, 160];
const BINGO_STEPS_KG = [1500, 2000, 2500, 3000];

/** Heights for the moving map, sampled a few rows per frame so it never causes a hitch, then turned into a picture. */
export class MovingMap {
  static readonly N = 128;
  readonly image: HTMLCanvasElement;
  private work = new Float32Array(MovingMap.N * MovingMap.N);
  private row = MovingMap.N;
  private pending = { cx: 0, cy: 0, half: 0 };
  /** Where the finished picture is centred and how far it reaches (m). */
  shown = { cx: 0, cy: 0, half: 0 };

  constructor() {
    this.image = document.createElement('canvas');
    this.image.width = MovingMap.N;
    this.image.height = MovingMap.N;
  }

  /** Keep sampling; start a new picture when the aircraft has moved far enough from the centre of the old one or the range changed. */
  update(groundAt: (x: number, y: number) => number, x: number, y: number, rangeNm: number): void {
    const half = rangeNm * NM * 1.5;
    const N = MovingMap.N;
    if (this.row >= N) {
      const moved = Math.hypot(x - this.shown.cx, y - this.shown.cy);
      if (this.shown.half !== half || moved > half * 0.18) {
        this.pending = { cx: x, cy: y, half };
        this.row = 0;
      }
      return;
    }
    const rows = 12;
    const end = Math.min(N, this.row + rows);
    mapHeights(groundAt, this.pending.cx, this.pending.cy, this.pending.half, N, this.work, this.row, end);
    this.row = end;
    if (this.row >= N) this.paint();
  }

  private paint(): void {
    const N = MovingMap.N;
    const ctx = this.image.getContext('2d')!;
    const img = ctx.createImageData(N, N);
    const h = this.work;
    const step = (2 * this.pending.half) / N;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i;
        const z = h[k]!;
        let r: number, g: number, b: number;
        if (z <= 0.5) {
          [r, g, b] = [10, 34, 70];
        } else {
          const zl = h[j * N + Math.max(0, i - 1)]!;
          const zr = h[j * N + Math.min(N - 1, i + 1)]!;
          const zu = h[Math.max(0, j - 1) * N + i]!;
          const zd = h[Math.min(N - 1, j + 1) * N + i]!;
          // Light from the north-west, as on paper maps.
          const gx = (zr - zl) / (2 * step);
          const gy = (zu - zd) / (2 * step);
          const shade = clamp(0.78 + (-gx * 0.7 + gy * 0.7) * 2.2, 0.35, 1.25);
          const c = z < 60 ? [64, 112, 58] : z < 250 ? [96, 132, 70] : z < 600 ? [150, 138, 92] : z < 1100 ? [128, 102, 76] : [214, 220, 226];
          [r, g, b] = [c[0]! * shade, c[1]! * shade, c[2]! * shade];
        }
        img.data[k * 4] = clamp(r, 0, 255);
        img.data[k * 4 + 1] = clamp(g, 0, 255);
        img.data[k * 4 + 2] = clamp(b, 0, 255);
        img.data[k * 4 + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    this.shown = { ...this.pending };
  }
}

export class Mfd {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: CanvasTexture;
  page: MfdPage;
  private tfrIndex = 1;
  private mapIndex = 1;
  private bingoIndex = 1;
  private fuelInLb = false;
  private flirWhiteHot = true;
  private gray: HTMLCanvasElement | null = null;

  constructor(readonly name: string, readonly colour: boolean, page: MfdPage, private map: MovingMap, readonly size = 512) {
    this.page = page;
    this.canvas = document.createElement('canvas');
    this.canvas.width = size;
    this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
  }

  get tfrClearanceFt(): number { return TFR_CLEARANCES_FT[this.tfrIndex]!; }
  get mapRangeNm(): number { return MAP_RANGES_NM[this.mapIndex]!; }

  osbLabel(i: number): string {
    if (i >= 10 && i <= 14) return MFD_PAGES[i - 10]!;
    if (i === 5) return 'RDR';
    if (i === 6) return 'FLIR';
    if (i === 7) return 'FUEL';
    if (this.page === 'TFR') return i === 0 ? 'CLR' : i === 1 ? 'TFR' : i === 2 ? 'RIDE' : '';
    if (i === 0 && this.page === 'MAP') return 'RNG';
    if (this.page === 'RDR') return i === 0 ? 'MOD' : i === 1 ? 'RNG' : i === 2 ? 'LCK' : '';
    if (this.page === 'TGP') return i === 0 ? (this.flirWhiteHot ? 'WHOT' : 'BHOT') : i === 1 ? 'THR' : i === 2 ? 'ECM' : '';
    if (this.page === 'FUEL') return i === 0 ? 'BNGO' : i === 1 ? (this.fuelInLb ? 'LB' : 'KG') : '';
    return '';
  }

  /** A press on button i. Returns a short message for the screen, or null. */
  press(i: number): string | null {
    if (i >= 10 && i <= 14) {
      this.page = MFD_PAGES[i - 10]!;
      return `${this.name}: ${this.page}`;
    }
    if (i === 5) { this.page = 'RDR'; return `${this.name}: RDR`; }
    if (i === 6) { this.page = 'TGP'; return `${this.name}: TGP`; }
    if (i === 7) { this.page = 'FUEL'; return `${this.name}: FUEL & RANGE`; }
    // The terrain-following settings belong to the autopilot itself (W1), so these buttons pass the action up: the same as the K keys and the console.
    if (this.page === 'TFR' && i === 0) return 'do:tfrClearance';
    if (this.page === 'TFR' && i === 1) return 'do:tfrToggle';
    if (this.page === 'TFR' && i === 2) return 'do:tfrRide';
    if (i === 0 && this.page === 'MAP') {
      this.mapIndex = (this.mapIndex + 1) % MAP_RANGES_NM.length;
      return `Map range ${this.mapRangeNm} NM`;
    }
    if (this.page === 'RDR' && i === 0) return 'do:radarModeNext';
    if (this.page === 'RDR' && i === 1) return 'do:radarRangeNext';
    if (this.page === 'RDR' && i === 2) return 'do:radarLock';
    if (this.page === 'TGP' && i === 0) {
      this.flirWhiteHot = !this.flirWhiteHot;
      return `FLIR Repeater: ${this.flirWhiteHot ? 'WHITE HOT' : 'BLACK HOT'}`;
    }
    if (this.page === 'TGP' && i === 1) return 'do:wsoAcquireThreat';
    if (this.page === 'TGP' && i === 2) return 'do:ecmJammer';
    if (this.page === 'FUEL' && i === 0) {
      this.bingoIndex = (this.bingoIndex + 1) % BINGO_STEPS_KG.length;
      return `Bingo fuel set to ${BINGO_STEPS_KG[this.bingoIndex]!.toLocaleString('en-US')} kg`;
    }
    if (this.page === 'FUEL' && i === 1) {
      this.fuelInLb = !this.fuelInLb;
      return `Fuel MPD units: ${this.fuelInLb ? 'LB' : 'KG'}`;
    }
    return null;
  }

  private ink(alpha = 1): string {
    return this.colour ? `rgba(240,246,250,${alpha})` : alpha === 1 ? CRT_GREEN : `rgba(89,255,138,${alpha})`;
  }

  draw(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    ctx.save();
    ctx.fillStyle = this.colour ? '#03060a' : CRT_BG;
    ctx.fillRect(0, 0, S, S);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.page === 'MAP') this.drawMap(c);
    else if (this.page === 'ADI') this.drawAdi(c);
    else if (this.page === 'TFR') this.drawTfr(c);
    else if (this.page === 'HSI') this.drawHsi(c);
    else if (this.page === 'RDR') this.drawRdr(c);
    else if (this.page === 'TGP') this.drawTgp(c);
    else if (this.page === 'FUEL') this.drawFuel(c);
    else this.drawEng(c);
    this.drawLabels();
    ctx.restore();
    crtFinish(ctx, S, S);
    this.texture.needsUpdate = true;
  }

  /** Button legends along the edges of the screen, next to the buttons on the bezel. The selected page is boxed. */
  private drawLabels(): void {
    const ctx = this.ctx;
    const S = this.size;
    glowOff(ctx);
    font(ctx, 19, 'bold');
    ctx.fillStyle = this.ink();
    for (let i = 0; i < OSB_COUNT; i++) {
      const t = this.osbLabel(i);
      if (!t) continue;
      const { x, y } = osbScreenPos(i, S);
      const selected = (i >= 10 && i <= 14 && MFD_PAGES[i - 10] === this.page)
        || (i === 5 && this.page === 'RDR')
        || (i === 6 && this.page === 'TGP')
        || (i === 7 && this.page === 'FUEL');
      if (selected) {
        boxedText(ctx, t, x, y, 'center', 4, this.colour ? '#03060a' : CRT_BG, this.ink());
      } else {
        text(ctx, t, x, y);
      }
    }
  }

  // ---------------- pages ----------------

  private drawAdi(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const d = c.s.data;
    const cx = S / 2;
    const cy = S * 0.47;
    const R = S * 0.36;
    const ppd = R / 32;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-d.roll);
    ctx.translate(0, (d.pitch / DEG) * ppd);
    ctx.fillStyle = this.colour ? '#1f5fa8' : 'rgba(0,0,0,1)';
    ctx.fillRect(-S, -S * 2, S * 2, S * 2);
    ctx.fillStyle = this.colour ? '#6b4524' : 'rgba(89,255,138,0.16)';
    ctx.fillRect(-S, 0, S * 2, S * 2);
    ctx.strokeStyle = this.ink();
    ctx.fillStyle = this.ink();
    ctx.lineWidth = 3;
    line(ctx, -S, 0, S, 0);
    font(ctx, 17, 'bold');
    for (let p = -80; p <= 80; p += 5) {
      if (p === 0) continue;
      const y = -p * ppd;
      const len = p % 10 === 0 ? 60 : 30;
      ctx.lineWidth = 2;
      if (p < 0) ctx.setLineDash([8, 6]);
      line(ctx, -len, y, len, y);
      ctx.setLineDash([]);
      if (p % 10 === 0) {
        text(ctx, String(Math.abs(p)), -len - 18, y);
        text(ctx, String(Math.abs(p)), len + 18, y);
      }
    }
    ctx.restore();

    // Bank scale and pointer.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = this.ink();
    ctx.fillStyle = this.ink();
    ctx.lineWidth = 3;
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const ar = a * DEG;
      const l = a % 30 === 0 ? 18 : 10;
      line(ctx, Math.sin(ar) * R, -Math.cos(ar) * R, Math.sin(ar) * (R + l), -Math.cos(ar) * (R + l));
    }
    ctx.rotate(-d.roll);
    ctx.beginPath();
    ctx.moveTo(0, -R + 2);
    ctx.lineTo(-10, -R + 20);
    ctx.lineTo(10, -R + 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Aircraft symbol and flight path marker.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = this.colour ? '#ffd24a' : this.ink();
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-90, 0); ctx.lineTo(-30, 0); ctx.lineTo(-30, 14);
    ctx.moveTo(90, 0); ctx.lineTo(30, 0); ctx.lineTo(30, 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 4, 0, Math.PI * 2);
    ctx.stroke();
    const fpm = flightPathMarker(c.s);
    if (fpm.valid) {
      const x = clamp(Math.atan(fpm.x) / DEG * ppd, -R * 0.8, R * 0.8);
      const y = clamp(-Math.atan(fpm.y) / DEG * ppd, -R * 0.8, R * 0.8);
      ctx.strokeStyle = this.ink();
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.moveTo(x - 10, y); ctx.lineTo(x - 24, y);
      ctx.moveTo(x + 10, y); ctx.lineTo(x + 24, y);
      ctx.moveTo(x, y - 10); ctx.lineTo(x, y - 22);
      ctx.stroke();
    }
    ctx.restore();

    // Readouts.
    ctx.fillStyle = this.ink();
    font(ctx, 24, 'bold');
    boxedText(ctx, (d.cas / KT).toFixed(0), 62, 70, 'center', 5, '#000', this.ink(0.8));
    boxedText(ctx, Math.round(d.altitudeMsl / FT).toLocaleString('en-US'), S - 70, 70, 'center', 5, '#000', this.ink(0.8));
    font(ctx, 18, 'bold');
    text(ctx, `M ${d.mach.toFixed(2)}`, 62, 104);
    text(ctx, `G ${d.nz.toFixed(1)}`, 62, 128);
    text(ctx, `R ${Math.round(radarAltitudeFt(c.s))}`, S - 70, 104);
    text(ctx, `${Math.round((d.verticalSpeed / FT) * 60 / 100) * 100}`, S - 70, 128);
    // Heading tape under the ball.
    this.headingTape(c.s.data.heading, cx, S * 0.86, S * 0.56);
  }

  private headingTape(heading: number, cx: number, y: number, width: number): void {
    const ctx = this.ctx;
    const hdg = ((heading / DEG) % 360 + 360) % 360;
    const ppd = width / 50;
    ctx.save();
    ctx.beginPath();
    ctx.rect(cx - width / 2, y - 30, width, 50);
    ctx.clip();
    ctx.strokeStyle = this.ink();
    ctx.fillStyle = this.ink();
    ctx.lineWidth = 2;
    font(ctx, 16, 'bold');
    for (let h = Math.floor(hdg - 30); h <= hdg + 30; h++) {
      if (h % 5 !== 0) continue;
      const x = cx + (h - hdg) * ppd;
      line(ctx, x, y, x, y - (h % 10 === 0 ? 12 : 6));
      if (h % 10 === 0) text(ctx, String(((h % 360) + 360) % 360 / 10).padStart(2, '0'), x, y + 12);
    }
    ctx.restore();
    ctx.fillStyle = this.ink();
    ctx.beginPath();
    ctx.moveTo(cx, y - 14);
    ctx.lineTo(cx - 7, y - 26);
    ctx.lineTo(cx + 7, y - 26);
    ctx.fill();
  }

  private drawTfr(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const d = s.data;
    const rangeM = 6 * NM;
    const n = 48;
    const profile = terrainProfile(c.groundAt, s, rangeM, n);
    const b = c.bomber?.tfr;
    const clearFt = b?.clearanceFt ?? this.tfrClearanceFt;
    const clr = clearFt * FT;
    // While the autopilot is flying, the dashed line is what it is really asking for; otherwise what it would ask for.
    const demand = b && (b.mode === 'on' || b.mode === 'flyup') ? b.gammaCmdDeg * DEG : tfrDemand(profile, rangeM, d.altitudeMsl, clr);
    const x0 = 58;
    const x1 = S - 30;
    const yAc = S * 0.36;
    const mPerPx = (1500 * FT) / 100; // 1,500 ft per 100 px
    const X = (dist: number) => x0 + (dist / rangeM) * (x1 - x0);
    const Y = (z: number) => yAc - (z - d.altitudeMsl) / mPerPx;
    ctx.strokeStyle = this.ink(0.35);
    ctx.fillStyle = this.ink();
    ctx.lineWidth = 1.5;
    font(ctx, 15, 'bold');
    for (let k = 1; k <= 6; k++) {
      const x = X(k * NM);
      ctx.setLineDash([3, 6]);
      line(ctx, x, 70, x, S - 90);
      ctx.setLineDash([]);
      text(ctx, String(k), x, S - 78);
    }
    text(ctx, 'NM', x0 - 26, S - 78);
    // Terrain.
    ctx.beginPath();
    ctx.moveTo(x0, S - 92);
    ctx.lineTo(x0, Y(c.groundAt(s.pos.x, s.pos.y)));
    for (let i = 0; i < n; i++) ctx.lineTo(X(((i + 1) / n) * rangeM), Y(profile[i]!));
    ctx.lineTo(x1, S - 92);
    ctx.closePath();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = this.colour ? 'rgba(150,120,80,0.6)' : this.ink(0.22);
    ctx.fillRect(0, 0, S, S);
    ctx.restore();
    ctx.strokeStyle = this.colour ? '#e0c890' : this.ink();
    ctx.lineWidth = 3;
    glow(ctx, this.ink(0.7), 6);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = X(((i + 1) / n) * rangeM);
      const y = Y(profile[i]!);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // The clearance the TFR keeps, as a dashed line above the ground.
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = this.ink(0.7);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = X(((i + 1) / n) * rangeM);
      const y = Y(profile[i]! + clr);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // Where we are going now, and the climb the TFR would ask for.
    const gamma = d.gamma;
    ctx.strokeStyle = this.ink();
    ctx.lineWidth = 3;
    line(ctx, x0, yAc, X(rangeM), Y(d.altitudeMsl + Math.tan(gamma) * rangeM));
    ctx.strokeStyle = this.colour ? '#ffcf3a' : this.ink();
    ctx.setLineDash([14, 8]);
    line(ctx, x0, yAc, X(rangeM), Y(d.altitudeMsl + Math.tan(clamp(demand, -0.5, 0.5)) * rangeM));
    ctx.setLineDash([]);
    glowOff(ctx);
    // Aircraft symbol.
    ctx.fillStyle = this.ink();
    ctx.beginPath();
    ctx.moveTo(x0 + 10, yAc);
    ctx.lineTo(x0 - 14, yAc - 9);
    ctx.lineTo(x0 - 14, yAc + 9);
    ctx.fill();
    // Readouts.
    font(ctx, 20, 'bold');
    text(ctx, `CLR ${clearFt}${b ? `  ${b.ride.toUpperCase()}` : ''}`, S - 40, 48, 'right');
    text(ctx, `RALT ${Math.round(radarAltitudeFt(s))}`, 40, 48, 'left');
    font(ctx, 17, 'bold');
    text(ctx, `FPA ${(gamma / DEG >= 0 ? '+' : '')}${(gamma / DEG).toFixed(1)}`, 40, S - 120, 'left');
    text(ctx, `CMD ${(demand / DEG >= 0 ? '+' : '')}${(demand / DEG).toFixed(1)}`, S - 40, S - 120, 'right');
    const err = (demand - gamma) / DEG;
    font(ctx, 26, 'bold');
    const slow = Math.floor(c.now / 350) % 2 === 0;
    if (b && b.mode === 'flyup') {
      if (slow) text(ctx, 'FLY UP', S / 2, S * 0.69);
    } else if (b && b.mode === 'on') {
      text(ctx, 'TFR ON', S / 2, S * 0.69);
    } else if (b && b.mode === 'standby') {
      font(ctx, 20, 'bold');
      text(ctx, `TFR STBY  ${b.reason}`, S / 2, S * 0.69);
    } else if (d.weightOnWheels) {
      font(ctx, 20, 'bold');
      text(ctx, 'TFR OFF  WOW', S / 2, S * 0.69);
    } else {
      const msg = err > 6 ? 'PULL UP' : err > 1.5 ? 'CLIMB' : err < -6 ? 'DIVE' : 'ON PATH';
      if (msg !== 'PULL UP' || slow) text(ctx, msg, S / 2, S * 0.69);
      font(ctx, 17, 'bold');
      if (b) text(ctx, 'TFR OFF', S / 2, S * 0.69 + 26);
    }
  }

  private drawHsi(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const d = s.data;
    const cx = S / 2;
    const cy = S * 0.54;
    const R = S * 0.33;
    const hdg = d.heading;
    ctx.strokeStyle = this.ink();
    ctx.fillStyle = this.ink();
    glow(ctx, this.ink(0.6), 5);
    // Compass rose, heading up.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-hdg);
    ctx.lineWidth = 2.5;
    font(ctx, 20, 'bold');
    for (let a = 0; a < 360; a += 5) {
      const ar = a * DEG;
      const l = a % 30 === 0 ? 20 : a % 10 === 0 ? 13 : 7;
      line(ctx, Math.sin(ar) * R, -Math.cos(ar) * R, Math.sin(ar) * (R - l), -Math.cos(ar) * (R - l));
      if (a % 30 === 0) {
        ctx.save();
        ctx.translate(Math.sin(ar) * (R - 38), -Math.cos(ar) * (R - 38));
        ctx.rotate(ar);
        text(ctx, a === 0 ? 'N' : a === 90 ? 'E' : a === 180 ? 'S' : a === 270 ? 'W' : String(a / 10), 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
    // Bearing pointer to the TACAN, and the beacon itself if it is inside the ring.
    const brg = bearingTo(s.pos, c.tacan);
    const rel = headingDelta(hdg, brg.bearing);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rel);
    ctx.lineWidth = 4;
    line(ctx, 0, -R + 26, 0, R - 26);
    ctx.beginPath();
    ctx.moveTo(0, -R + 6);
    ctx.lineTo(-12, -R + 30);
    ctx.lineTo(12, -R + 30);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    const rangeNm = 20;
    const scale = (R - 30) / (rangeNm * NM);
    const plot = (x: number, y: number) => {
      const dx = x - s.pos.x;
      const dy = y - s.pos.y;
      const ang = Math.atan2(dx, dy) - hdg;
      const r = Math.hypot(dx, dy) * scale;
      return { x: cx + Math.sin(ang) * r, y: cy - Math.cos(ang) * r, r };
    };
    ctx.setLineDash([4, 8]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, (R - 30) / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (c.otherRunways) {
      ctx.lineWidth = 3;
      for (const o of c.otherRunways) {
        const p = plot(o.x0, o.y0);
        const q = plot(o.x1, o.y1);
        if (p.r < R - 30 && q.r < R - 30) line(ctx, p.x, p.y, q.x, q.y);
      }
    }
    const a = plot(c.runway.x0, c.runway.y0);
    const b = plot(c.runway.x1, c.runway.y1);
    if (a.r < R - 30 && b.r < R - 30) {
      ctx.lineWidth = 5;
      line(ctx, a.x, a.y, b.x, b.y);
    }
    const t = plot(c.tacan.x, c.tacan.y);
    if (t.r < R - 30) {
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const an = (k / 6) * Math.PI * 2;
        ctx[k === 0 ? 'moveTo' : 'lineTo'](t.x + Math.cos(an) * 9, t.y + Math.sin(an) * 9);
      }
      ctx.closePath();
      ctx.stroke();
    }
    // Ownship and lubber line.
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 16); ctx.lineTo(cx, cy + 16);
    ctx.moveTo(cx - 14, cy - 2); ctx.lineTo(cx + 14, cy - 2);
    ctx.moveTo(cx - 6, cy + 13); ctx.lineTo(cx + 6, cy + 13);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - R - 2);
    ctx.lineTo(cx - 9, cy - R - 18);
    ctx.lineTo(cx + 9, cy - R - 18);
    ctx.closePath();
    ctx.fill();
    glowOff(ctx);
    font(ctx, 26, 'bold');
    boxedText(ctx, compass3(hdg), cx, 58, 'center', 5, '#000', this.ink(0.8));
    font(ctx, 18, 'bold');
    ctx.fillStyle = this.ink();
    text(ctx, `GS ${Math.round(d.groundSpeed / KT)}`, 36, 58, 'left');
    text(ctx, `TAS ${Math.round(d.tas / KT)}`, 36, 82, 'left');
    text(ctx, `${c.tacan.ident} ${c.tacan.channel}`, S - 36, 58, 'right');
    text(ctx, `${(brg.rangeM / NM).toFixed(1)} NM`, S - 36, 82, 'right');
    text(ctx, `BRG ${compass3(brg.bearing)}`, S - 36, 106, 'right');
    const wind = d.wind;
    const wspd = Math.hypot(wind.x, wind.y) / KT;
    if (wspd > 0.5) {
      const from = Math.atan2(-wind.x, -wind.y);
      text(ctx, `${compass3(from)}/${Math.round(wspd)}`, 36, S - 110, 'left');
      ctx.save();
      ctx.translate(60, S - 150);
      ctx.rotate(from - hdg + Math.PI);
      ctx.strokeStyle = this.ink();
      ctx.lineWidth = 3;
      line(ctx, 0, 16, 0, -16);
      ctx.beginPath();
      ctx.moveTo(0, -18); ctx.lineTo(-7, -6); ctx.lineTo(7, -6); ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    const gs = d.groundSpeed;
    if (gs > 20) {
      const ete = brg.rangeM / gs;
      text(ctx, `ETE ${Math.floor(ete / 60)}:${String(Math.floor(ete % 60)).padStart(2, '0')}`, S - 36, S - 110, 'right');
    }
  }

  private drawEng(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const engines = s.engines.map(engineReadout);
    ctx.fillStyle = this.ink();
    ctx.strokeStyle = this.ink();
    const bars: Array<{ title: string; get: (i: number) => number; min: number; max: number; red?: number; fmt: (v: number) => string }> = [
      { title: 'RPM', get: (i) => engines[i]?.rpmPct ?? 0, min: 40, max: 110, red: 103, fmt: (v) => v.toFixed(0) },
      { title: 'JPT', get: (i) => engines[i]?.jptC ?? 0, min: 300, max: 800, red: 720, fmt: (v) => v.toFixed(0) },
      { title: 'FF', get: (i) => engines[i]?.ffKgMin ?? 0, min: 0, max: 300, fmt: (v) => v.toFixed(0) },
    ];
    const top = 92;
    const bottom = 300;
    font(ctx, 18, 'bold');
    bars.forEach((b, k) => {
      const gx = 70 + k * 135;
      text(ctx, b.title, gx + 25, top - 26);
      for (let e = 0; e < 2; e++) {
        const x = gx + e * 34;
        const v = b.get(e);
        const f = clamp((v - b.min) / (b.max - b.min), 0, 1);
        ctx.lineWidth = 2;
        ctx.strokeStyle = this.ink(0.8);
        ctx.strokeRect(x, top, 18, bottom - top);
        const hot = b.red !== undefined && v >= b.red;
        ctx.fillStyle = this.colour ? (hot ? '#ff4a3a' : k === 1 ? '#ffb347' : '#5be37f') : this.ink(hot ? 1 : 0.8);
        ctx.fillRect(x + 3, bottom - 3 - f * (bottom - top - 6), 12, f * (bottom - top - 6));
        if (b.red !== undefined) {
          const ry = bottom - ((b.red - b.min) / (b.max - b.min)) * (bottom - top);
          ctx.strokeStyle = this.colour ? '#ff4a3a' : this.ink();
          ctx.lineWidth = 3;
          line(ctx, x - 4, ry, x + 22, ry);
        }
        ctx.fillStyle = this.ink();
        font(ctx, 15, 'bold');
        text(ctx, b.fmt(v), x + 9, bottom + 16);
      }
      font(ctx, 13, 'bold');
      text(ctx, 'L', gx + 9, top - 8);
      text(ctx, 'R', gx + 43, top - 8);
      font(ctx, 18, 'bold');
    });
    font(ctx, 17, 'bold');
    ctx.fillStyle = this.ink();
    text(ctx, `NOZ  ${engines.map((e) => e.nozPct.toFixed(0).padStart(3, ' ')).join('  ')}`, 60, 352, 'left');
    text(ctx, `OIL  ${engines.map((e) => e.oilPsi.toFixed(0).padStart(3, ' ')).join('  ')}`, 60, 376, 'left');
    const total = s.engines.reduce((a, e) => a + e.fuelFlowKgS, 0) * 3600;
    font(ctx, 30, 'bold');
    boxedText(ctx, Math.round(s.fuelKg).toLocaleString('en-US'), S - 80, 352, 'center', 5, '#000', this.ink(0.8));
    font(ctx, 15, 'bold');
    text(ctx, 'FUEL KG', S - 80, 322);
    text(ctx, `FLOW ${Math.round(total).toLocaleString('en-US')} KG/H`, S - 40, 388, 'right');
    const endu = enduranceMin(s);
    text(ctx, `TIME ${endu === null ? '--' : Math.min(999, Math.round(endu))} MIN`, S - 40, 410, 'right');
    const reheat = engines.some((e) => e.reheat);
    if (reheat) {
      font(ctx, 20, 'bold');
      text(ctx, 'REHEAT', 60, 410, 'left');
    }
  }

  /** Dedicated Fuel & Range MPD page: live fuel state, tank breakdown, burn rate, endurance, live & dry-cruise range, and RTB fuel margin. */
  private drawFuel(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const capKg = Math.max(1, c.fuelCapacityKg ?? c.spec.mass.fuelCapacityKg);
    const hasBayAux = capKg > c.spec.mass.fuelCapacityKg + 100;
    const fuelKg = Math.max(0, s.fuelKg);
    const frac = clamp(fuelKg / capKg, 0, 1);
    const bingoKg = BINGO_STEPS_KG[this.bingoIndex]!;
    const emergKg = Math.round(capKg * 0.09);
    const unitMul = this.fuelInLb ? 2.20462 : 1;
    const unitLbl = this.fuelInLb ? 'LB' : 'KG';
    const fmtFuel = (kg: number) => Math.round(kg * unitMul).toLocaleString('en-US');

    const totalFlowKgS = s.engines.reduce((a, e) => a + e.fuelFlowKgS, 0);
    const flowPerHrKg = totalFlowKgS * 3600;
    const reheat = s.engines.some((e) => e.reheat > 0.05);
    const gsKt = Math.max(0, s.data.groundSpeed / KT);
    const tasKt = Math.max(0, s.data.tas / KT);
    const refKt = gsKt > 60 ? gsKt : tasKt;

    // Live remaining range at current burn (NM) and optimal high-altitude dry-cruise range estimate (NM)
    const enduMin = enduranceMin(s);
    const curRangeNm = enduMin !== null && refKt > 50 ? Math.min(9999, Math.round((enduMin / 60) * refKt)) : null;
    // Estimate optimal dry-cruise burn rate (~M0.85, L/D ~9.4 on TSR-2 / ~7.5 on F-4J) so pilot always sees dry-cruise reach even in reheat!
    const optLd = c.spec.id === 'tsr2' ? 9.2 : 7.0;
    const optCruiseKt = c.spec.id === 'tsr2' ? 500 : 460;
    const optBurnKgS = ((s.data.massKg * 9.80665) / optLd) * c.spec.propulsion.sfcDry * 1.05;
    const optRangeNm = optBurnKgS > 0.05 ? Math.min(9999, Math.round((fuelKg / optBurnKgS / 3600) * optCruiseKt)) : 0;
    const specNmPerTon = totalFlowKgS > 0.05 && refKt > 50 ? ((refKt / 3600) / totalFlowKgS) * 1000 : null;

    // Home / TACAN return distance, bearing & projected fuel remaining at recovery
    const homeNav = bearingTo(s.pos, c.tacan);
    const homeDistNm = homeNav.rangeM / NM;
    const homeBrg = compass3(homeNav.bearing);
    const optKgPerNm = optCruiseKt > 1 ? (optBurnKgS * 3600) / optCruiseKt : 5;
    const homeReqKg = homeDistNm * optKgPerNm * 1.06;
    const remAtHomeKg = fuelKg - homeReqKg;

    const isEmerg = fuelKg <= emergKg;
    const isBingo = fuelKg <= bingoKg;
    const statusCol = this.colour
      ? (isEmerg ? '#ff4a3a' : isBingo ? '#ffb347' : '#5be37f')
      : this.ink();
    const cyan = this.colour ? '#66dcff' : this.ink(0.85);
    const amber = this.colour ? '#ffb347' : this.ink();
    const red = this.colour ? '#ff5247' : this.ink();

    glow(ctx, statusCol, 5);
    font(ctx, 18, 'bold');
    ctx.fillStyle = cyan;
    text(ctx, hasBayAux ? 'FUEL & RANGE (+BAY AUX)' : 'FUEL & RANGE', S / 2, 58);

    // Big total onboard fuel readout + status badge
    font(ctx, 38, 'bold');
    ctx.fillStyle = statusCol;
    text(ctx, `${fmtFuel(fuelKg)} ${unitLbl}`, 56, 102, 'left');
    font(ctx, 17, 'bold');
    const stateTag = isEmerg ? 'EMERG' : isBingo ? 'BINGO' : `${Math.round(frac * 100)}%`;
    boxedText(ctx, stateTag, S - 78, 98, 'center', 5, '#000', statusCol);

    // Master horizontal fuel gauge bar with EMERG & BINGO tick marks
    const bx = 54, by = 122, bw = S - 128, bh = 22;
    ctx.strokeStyle = this.ink(0.75);
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = statusCol;
    ctx.fillRect(bx + 3, by + 3, Math.max(0, (bw - 6) * frac), bh - 6);
    const bingoX = bx + bw * clamp(bingoKg / capKg, 0, 1);
    const emergX = bx + bw * clamp(emergKg / capKg, 0, 1);
    ctx.strokeStyle = amber;
    ctx.lineWidth = 2.5;
    line(ctx, bingoX, by - 4, bingoX, by + bh + 4);
    ctx.strokeStyle = red;
    line(ctx, emergX, by - 4, emergX, by + bh + 4);

    // Three proportional tank indicators (FWD / AFT / WING)
    const tankFracs = [
      { label: 'FWD', f: clamp((frac - 0.15) / 0.85, 0, 1) },
      { label: 'AFT', f: clamp((frac - 0.05) / 0.90, 0, 1) },
      { label: 'WING', f: clamp(frac / 0.85, 0, 1) },
    ];
    font(ctx, 13, 'bold');
    tankFracs.forEach((tk, i) => {
      const tx = bx + i * 128;
      const ty = 158;
      ctx.fillStyle = this.ink(0.78);
      text(ctx, tk.label, tx, ty + 10, 'left');
      ctx.strokeStyle = this.ink(0.5);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(tx + 44, ty + 2, 70, 12);
      ctx.fillStyle = statusCol;
      ctx.fillRect(tx + 46, ty + 4, 66 * tk.f, 8);
    });

    // Divider
    ctx.strokeStyle = this.ink(0.28);
    ctx.lineWidth = 1.5;
    line(ctx, 50, 186, S - 72, 186);

    // Live Fuel Flow, Endurance & Specific Range
    font(ctx, 16, 'bold');
    ctx.fillStyle = this.ink(0.75);
    text(ctx, 'FLOW', 56, 208, 'left');
    text(ctx, 'ENDURANCE', S / 2 + 12, 208, 'left');
    font(ctx, 24, 'bold');
    ctx.fillStyle = reheat ? amber : this.ink();
    text(ctx, `${fmtFuel(flowPerHrKg)} ${unitLbl}/H`, 56, 234, 'left');
    ctx.fillStyle = statusCol;
    const enduTxt = enduMin === null
      ? '--:--'
      : `${Math.floor(Math.min(599, enduMin) / 60)}H ${String(Math.round(enduMin) % 60).padStart(2, '0')}M`;
    text(ctx, enduTxt, S / 2 + 12, 234, 'left');

    font(ctx, 15, 'bold');
    ctx.fillStyle = reheat ? red : cyan;
    text(ctx, reheat ? 'REHEAT ACTIVE (HIGH BURN)' : specNmPerTon ? `SPEC RNG ${specNmPerTon.toFixed(0)} NM / 1000 KG` : 'DRY POWER · GROUND / IDLE', 56, 258, 'left');

    // Divider
    ctx.strokeStyle = this.ink(0.28);
    line(ctx, 50, 274, S - 72, 274);

    // Live Range vs Optimal Dry-Cruise Range
    font(ctx, 15, 'bold');
    ctx.fillStyle = this.ink(0.75);
    text(ctx, 'CURRENT RANGE', 54, 296, 'left');
    text(ctx, 'DRY CRUISE RNG', S / 2 + 4, 296, 'left');
    font(ctx, 30, 'bold');
    ctx.fillStyle = reheat ? amber : statusCol;
    text(ctx, curRangeNm !== null ? `${curRangeNm} NM` : '--- NM', 54, 328, 'left');
    ctx.fillStyle = cyan;
    text(ctx, `${optRangeNm} NM`, S / 2 + 4, 328, 'left');

    // Home Base / RTB Return Margin Box
    const rtbCol = this.colour
      ? (remAtHomeKg < 300 ? '#ff4a3a' : remAtHomeKg < bingoKg * 0.75 ? '#ffb347' : '#5be37f')
      : this.ink();
    ctx.strokeStyle = rtbCol;
    ctx.lineWidth = 2;
    ctx.strokeRect(52, 348, S - 124, 88);
    font(ctx, 15, 'bold');
    ctx.fillStyle = cyan;
    text(ctx, `RTB ${c.tacan.ident}  ${Math.round(homeDistNm)} NM · BRG ${homeBrg}°`, 64, 370, 'left');
    font(ctx, 15, 'bold');
    ctx.fillStyle = this.ink(0.82);
    text(ctx, `REQ ${fmtFuel(homeReqKg)} ${unitLbl}   BINGO ${fmtFuel(bingoKg)}`, 64, 394, 'left');
    font(ctx, 18, 'bold');
    ctx.fillStyle = rtbCol;
    const marginPrefix = remAtHomeKg >= 0 ? '+' : '-';
    const marginVerdict = remAtHomeKg < 300 ? 'DIVERT' : remAtHomeKg < bingoKg * 0.75 ? 'TIGHT' : 'OK';
    text(ctx, `AT HOME: ${marginPrefix}${fmtFuel(Math.abs(remAtHomeKg))} ${unitLbl} (${marginVerdict})`, 64, 422, 'left');
  }

  private drawMap(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const rangeNm = this.mapRangeNm;
    this.map.update(c.groundAt, s.pos.x, s.pos.y, rangeNm);
    const m = this.map.shown;
    const track = groundTrack(s);
    const ox = S / 2;
    const oy = S * 0.66;
    const pxPerM = (S * 0.56) / (rangeNm * NM);
    ctx.save();
    ctx.beginPath();
    ctx.rect(4, 30, S - 8, S - 64);
    ctx.clip();
    if (m.half > 0) {
      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(-track);
      // Map picture is north-up, centred on (m.cx, m.cy); we sit at s.pos.
      const dx = (m.cx - s.pos.x) * pxPerM;
      const dy = -(m.cy - s.pos.y) * pxPerM;
      const size = 2 * m.half * pxPerM;
      ctx.imageSmoothingEnabled = true;
      if (this.colour) {
        ctx.drawImage(this.map.image, dx - size / 2, dy - size / 2, size, size);
      } else {
        ctx.drawImage(this.greenMap(), dx - size / 2, dy - size / 2, size, size);
      }
      ctx.restore();
    }
    const plot = (x: number, y: number) => {
      const ddx = x - s.pos.x;
      const ddy = y - s.pos.y;
      const ang = Math.atan2(ddx, ddy) - track;
      const r = Math.hypot(ddx, ddy) * pxPerM;
      return { x: ox + Math.sin(ang) * r, y: oy - Math.cos(ang) * r };
    };
    ctx.strokeStyle = this.colour ? '#f2f2f2' : CRT_GREEN;
    if (c.otherRunways) {
      ctx.lineWidth = 3;
      const reach = 60 * 1852; // only the runways within the map's range
      for (const o of c.otherRunways) {
        if (Math.abs(o.x0 - s.pos.x) > reach || Math.abs(o.y0 - s.pos.y) > reach) continue;
        const p = plot(o.x0, o.y0);
        const q = plot(o.x1, o.y1);
        line(ctx, p.x, p.y, q.x, q.y);
      }
    }
    const a = plot(c.runway.x0, c.runway.y0);
    const b = plot(c.runway.x1, c.runway.y1);
    ctx.lineWidth = 6;
    line(ctx, a.x, a.y, b.x, b.y);
    const t = plot(c.tacan.x, c.tacan.y);
    ctx.fillStyle = this.colour ? '#ffffff' : CRT_GREEN;
    font(ctx, 17, 'bold');
    boxedText(ctx, c.tacan.ident, t.x + 30, t.y - 14, 'center', 3, 'rgba(0,0,0,0.6)');
    ctx.restore();
    // Range rings and ownship.
    ctx.strokeStyle = this.colour ? 'rgba(255,255,255,0.7)' : CRT_DIM;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 7]);
    for (const k of [0.5, 1]) {
      ctx.beginPath();
      ctx.arc(ox, oy, S * 0.56 * k, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = this.colour ? '#ffffff' : CRT_GREEN;
    font(ctx, 15, 'bold');
    text(ctx, String(rangeNm / 2), ox + S * 0.28 * Math.cos(-0.6) + 4, oy + S * 0.28 * Math.sin(-0.6) - 6);
    ctx.strokeStyle = this.colour ? '#ffd24a' : CRT_GREEN;
    ctx.fillStyle = this.colour ? '#ffd24a' : CRT_GREEN;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(ox, oy - 18); ctx.lineTo(ox, oy + 16);
    ctx.moveTo(ox - 16, oy - 2); ctx.lineTo(ox + 16, oy - 2);
    ctx.moveTo(ox - 7, oy + 13); ctx.lineTo(ox + 7, oy + 13);
    ctx.stroke();
    font(ctx, 24, 'bold');
    ctx.fillStyle = this.colour ? '#ffffff' : CRT_GREEN;
    boxedText(ctx, compass3(track), S / 2, 58, 'center', 5, '#000', this.colour ? '#ffffff' : CRT_GREEN);
    font(ctx, 16, 'bold');
    text(ctx, `${rangeNm} NM`, 76, 58, 'left');
    // North arrow.
    ctx.save();
    ctx.translate(S - 52, 78);
    ctx.rotate(-track);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = this.colour ? '#ffffff' : CRT_GREEN;
    line(ctx, 0, 12, 0, -12);
    ctx.beginPath();
    ctx.moveTo(0, -16); ctx.lineTo(-6, -6); ctx.lineTo(6, -6); ctx.closePath();
    ctx.fill();
    font(ctx, 13, 'bold');
    text(ctx, 'N', 0, -26);
    ctx.restore();
  }

  /** Blue Vixen multi-mode radar B-scope + Sky Guardian 200 RWR threat inset (Phase B). */
  private drawRdr(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const av = c.avionicsData;
    const radar = av?.radar;
    const rwr = av?.rwr;
    const x0 = 62, y0 = 68, w = S - 134, h = S - 144;
    ctx.strokeStyle = this.ink(0.35);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, y0, w, h);
    for (let k = 1; k < 4; k++) {
      const yy = y0 + (h * k) / 4;
      line(ctx, x0, yy, x0 + w, yy);
      const xx = x0 + (w * k) / 4;
      line(ctx, xx, y0, xx, y0 + h);
    }
    ctx.fillStyle = this.ink();
    font(ctx, 18, 'bold');
    text(ctx, `BLUE VIXEN · ${radar ? radar.mode : 'OFF'}`, x0, 52, 'left');
    text(ctx, `${radar ? radar.rangeNm : 40} NM`, x0 + w, 52, 'right');

    if (!radar || radar.mode === 'OFF') {
      font(ctx, 24, 'bold');
      text(ctx, 'RADAR STBY / OFF', x0 + w / 2, y0 + h / 2);
    } else {
      // Scan bar
      const sx = x0 + ((radar.scanPhase + 1) * 0.5) * w;
      ctx.strokeStyle = this.ink(0.45);
      ctx.lineWidth = 2;
      line(ctx, sx, y0, sx, y0 + h);
      // Contacts
      const maxR = Math.max(radar.rangeM, 1);
      for (const ct of radar.contacts) {
        const px = x0 + clamp((ct.azDeg + 60) / 120, 0.03, 0.97) * w;
        const py = y0 + (1 - clamp(ct.rangeM / maxR, 0.03, 0.97)) * h;
        ctx.strokeStyle = ct.locked ? (this.colour ? '#ff5555' : CRT_GREEN) : ct.selected ? (this.colour ? '#ffd24a' : CRT_GREEN) : this.ink();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = ct.locked ? 3 : 2;
        if (ct.kind === 'air') {
          ctx.strokeRect(px - 7, py - 7, 14, 14);
        } else {
          ctx.beginPath();
          ctx.moveTo(px, py - 8); ctx.lineTo(px + 8, py); ctx.lineTo(px, py + 8); ctx.lineTo(px - 8, py);
          ctx.closePath();
          ctx.stroke();
        }
        if (ct.locked) {
          ctx.beginPath();
          ctx.arc(px, py, 14, 0, Math.PI * 2);
          ctx.stroke();
        }
        font(ctx, 13, 'bold');
        const altK = Math.round((ct.altitudeM / FT) / 1000);
        text(ctx, ct.kind === 'air' ? `${altK}K` : ct.kind === 'ship' ? 'SHP' : 'GND', px + 14, py + 4, 'left');
      }
      const sel = radar.contacts.find((x) => x.selected);
      if (sel) {
        font(ctx, 15, 'bold');
        ctx.fillStyle = this.ink();
        text(ctx, `${sel.locked ? 'STT ' : ''}${sel.name.slice(0, 22)} · ${(sel.rangeM / NM).toFixed(1)} NM`, x0, y0 + h + 22, 'left');
      }
    }

    // Sky Guardian 200 RWR inset (bottom-right of scope)
    if (rwr) {
      const rx = x0 + w - 58, ry = y0 + h - 58, rr = 52;
      ctx.fillStyle = 'rgba(3,8,12,0.86)';
      ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = this.ink(0.7);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath(); ctx.arc(rx, ry, rr * 0.45, 0, Math.PI * 2); ctx.stroke();
      font(ctx, 12, 'bold');
      for (const th of rwr.threats.slice(0, 8)) {
        const a = th.relBearingDeg * DEG;
        const distFrac = th.level === 'launch' ? 0.35 : th.level === 'lock' ? 0.55 : 0.82;
        const tx = rx + Math.sin(a) * rr * distFrac;
        const ty = ry - Math.cos(a) * rr * distFrac;
        ctx.fillStyle = th.level !== 'search' && this.colour ? '#ff5c4d' : this.ink();
        text(ctx, th.symbol, tx, ty + 4);
      }
      ctx.fillStyle = rwr.ecmOn && this.colour ? '#ffd24a' : this.ink();
      text(ctx, rwr.ecmOn ? 'ECM' : 'RWR', rx, ry + 4);
    }
  }

  /**
   * Live WSO-operated TIALD / FLIR Thermal Repeater (front cockpit monitor).
   * All slewing, target tracking, and laser designation are performed automatically by the AI WSO in the rear seat;
   * the pilot views the live thermal picture and can flip WHOT / BHOT repeater polarity.
   */
  private drawTgp(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const st = c.avionicsData?.wso.status;
    const x0 = 62, y0 = 68, w = S - 134, h = S - 144;
    const cx = x0 + w / 2, cy = y0 + h / 2;
    const whot = this.flirWhiteHot;

    // Thermal FLIR backdrop (cold dark sky/sea vs warm terrain) with subtle phosphor scanlines
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, w, h);
    ctx.clip();

    const grad = ctx.createLinearGradient(0, y0, 0, y0 + h);
    if (whot) {
      grad.addColorStop(0, '#040e08');
      grad.addColorStop(0.42, '#0a1e13');
      grad.addColorStop(1, '#123020');
    } else {
      grad.addColorStop(0, '#72c98e');
      grad.addColorStop(0.42, '#53a86f');
      grad.addColorStop(1, '#36754c');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(x0, y0, w, h);

    // Subtle stabilized pitch/roll horizon reference inside the FLIR aperture
    const roll = c.s.data.roll;
    const elPx = clamp(-(st?.elDeg ?? 0) * 2.2, -h * 0.35, h * 0.35);
    ctx.save();
    ctx.translate(cx, cy + elPx);
    ctx.rotate(-roll);
    ctx.strokeStyle = whot ? 'rgba(130,255,170,0.22)' : 'rgba(5,24,12,0.35)';
    ctx.lineWidth = 1.5;
    line(ctx, -w, 0, w, 0);
    ctx.restore();

    // Fine thermal sensor scanlines
    ctx.fillStyle = whot ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.08)';
    for (let y = y0; y < y0 + h; y += 4) ctx.fillRect(x0, y, w, 1.5);

    const hotFill = whot ? 'rgba(228,255,236,0.92)' : 'rgba(8,22,12,0.90)';
    const warmFill = whot ? 'rgba(135,235,168,0.58)' : 'rgba(22,58,34,0.62)';
    const reticleCol = whot ? this.ink(0.85) : 'rgba(6,24,12,0.88)';

    // Target thermal silhouette driven by the WSO's active backseat track
    if (st && st.targetName && st.mode === 'TRACK') {
      const sz = clamp(280000 / Math.max(st.slantRangeM, 1400), 16, 66);
      const tLow = st.targetName.toLowerCase();
      const isShip = /kiev|kirov|slava|ustinov|sverdlov|murmansk|kresta|sovremenny|udaloy|kashin|krivak|alligator|ropucha|chilikin|balzam|ro-ro|cruiser|frigate|destroyer|lst|oiler|ship/.test(tLow);
      const isRunway = /runway|airfield|bieg|bihn|biar/.test(tLow);
      const isSam = /sa-|sam|radar|zsu|shilka|buk|osa|tor/.test(tLow);

      ctx.save();
      ctx.translate(cx, cy);
      if (isShip) {
        // Warm turbulent stern wake + hull silhouette + white-hot gas-turbine/boiler funnels
        ctx.fillStyle = warmFill;
        ctx.beginPath();
        ctx.moveTo(sz * 0.65, 0);
        ctx.lineTo(sz * 2.1, -sz * 0.28);
        ctx.lineTo(sz * 2.1, sz * 0.28);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = warmFill;
        ctx.beginPath();
        ctx.moveTo(-sz * 0.85, 0);
        ctx.lineTo(-sz * 0.55, -sz * 0.16);
        ctx.lineTo(sz * 0.72, -sz * 0.16);
        ctx.lineTo(sz * 0.78, sz * 0.16);
        ctx.lineTo(-sz * 0.55, sz * 0.16);
        ctx.closePath();
        ctx.fill();
        // Hot superstructure & exhaust stacks
        ctx.fillStyle = hotFill;
        ctx.fillRect(-sz * 0.25, -sz * 0.12, sz * 0.55, sz * 0.24);
        ctx.beginPath();
        ctx.arc(sz * 0.12, 0, Math.max(3, sz * 0.11), 0, Math.PI * 2);
        ctx.fill();
      } else if (isRunway) {
        ctx.rotate(0.25);
        ctx.fillStyle = warmFill;
        ctx.fillRect(-sz * 1.15, -sz * 0.18, sz * 2.3, sz * 0.36);
        ctx.fillStyle = hotFill;
        ctx.fillRect(-sz * 0.4, -sz * 0.42, sz * 0.28, sz * 0.18);
        ctx.fillRect(sz * 0.25, sz * 0.24, sz * 0.32, sz * 0.18);
      } else if (isSam) {
        ctx.fillStyle = warmFill;
        ctx.fillRect(-sz * 0.45, -sz * 0.26, sz * 0.9, sz * 0.52);
        ctx.fillStyle = hotFill;
        ctx.beginPath();
        ctx.arc(0, -sz * 0.08, Math.max(3, sz * 0.20), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(sz * 0.18, -sz * 0.14, sz * 0.22, sz * 0.28);
      } else {
        // Generic thermal vehicle / aircraft hot signature
        ctx.fillStyle = warmFill;
        ctx.fillRect(-sz * 0.52, -sz * 0.22, sz * 1.04, sz * 0.44);
        ctx.fillStyle = hotFill;
        ctx.fillRect(-sz * 0.22, -sz * 0.12, sz * 0.44, sz * 0.24);
      }
      ctx.restore();

      // WSO auto-track gate box (flashes red/amber when WSO laser designator is firing)
      const laserBlink = st.laserOn && Math.floor(c.now / 260) % 2 === 0;
      ctx.strokeStyle = st.laserOn && this.colour ? (laserBlink ? '#ff4d42' : '#ffd24a') : reticleCol;
      ctx.lineWidth = st.laserOn ? 2.8 : 2;
      const gx = sz * 0.85, gy = sz * 0.58;
      ctx.strokeRect(cx - gx, cy - gy, gx * 2, gy * 2);
      if (st.laserOn) {
        ctx.fillStyle = this.colour ? '#ff4d42' : hotFill;
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Stabilized FLIR crosshairs
    ctx.strokeStyle = reticleCol;
    ctx.lineWidth = 2;
    line(ctx, cx - 78, cy, cx - 20, cy);
    line(ctx, cx + 20, cy, cx + 78, cy);
    line(ctx, cx, cy - 78, cx, cy - 20);
    line(ctx, cx, cy + 20, cx, cy + 78);

    // Gimbal azimuth/elevation pointing indicator box (top-right inside aperture)
    const bx = x0 + w - 42, by = y0 + 56, br = 24;
    ctx.strokeStyle = reticleCol;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx - br, by - br, br * 2, br * 2);
    line(ctx, bx - br, by, bx + br, by);
    line(ctx, bx, by - br, bx, by + br);
    const dotX = bx + clamp((st?.azDeg ?? 0) / 120, -0.9, 0.9) * br;
    const dotY = by - clamp((st?.elDeg ?? 0) / 90, -0.9, 0.9) * br;
    ctx.fillStyle = hotFill;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    ctx.strokeStyle = this.ink(0.55);
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, w, h);

    ctx.fillStyle = this.ink();
    font(ctx, 17, 'bold');
    text(ctx, `${st ? st.callsign : 'WSO'} FLIR · ${st ? st.podName : 'TIALD'}`, x0, 52, 'left');
    text(ctx, `${whot ? 'WHOT' : 'BHOT'} · ${st ? st.mode : 'STBY'}`, x0 + w, 52, 'right');

    if (st) {
      font(ctx, 15, 'bold');
      ctx.fillStyle = whot ? this.ink() : '#061c0c';
      if (st.targetName) {
        text(ctx, `${st.callsign} TRACK: ${st.targetName.slice(0, 22)}`, x0 + 10, y0 + 22, 'left');
        text(ctx, `RNG ${(st.slantRangeM / NM).toFixed(1)} NM · AZ ${Math.round(st.azDeg)}° EL ${Math.round(st.elDeg)}°`, x0 + 10, y0 + 42, 'left');
      } else {
        text(ctx, `${st.callsign} SCANNING · PRESS E OR TAB`, cx, cy + 98);
      }
      ctx.fillStyle = st.laserOn && this.colour ? '#ffd24a' : (whot ? this.ink() : '#061c0c');
      text(ctx, st.laserOn ? `LASER ON · CODE 1688 · ${st.laserReason}` : st.laserReason, x0 + 10, y0 + h - 14, 'left');
      if (st.weaponLock.cueText) {
        ctx.fillStyle = st.weaponLock.locked && this.colour ? '#7dff8e' : this.ink();
        text(ctx, st.weaponLock.cueText.slice(0, 34), x0 + w / 2, y0 + h + 22);
      }
    }
  }

  /** The moving map in shades of green, for the monochrome displays. */
  private greenMap(): HTMLCanvasElement {
    const src = this.map.image;
    if (!this.gray) {
      this.gray = document.createElement('canvas');
      this.gray.width = src.width;
      this.gray.height = src.height;
    }
    const g = this.gray.getContext('2d')!;
    g.filter = 'grayscale(1)';
    g.drawImage(src, 0, 0);
    g.filter = 'none';
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = '#5cff8f';
    g.fillRect(0, 0, src.width, src.height);
    g.globalCompositeOperation = 'source-over';
    return this.gray;
  }
}

/** Where a button's legend sits on the screen (pixels), matching the button positions on the bezel. */
export function osbScreenPos(i: number, S: number): { x: number; y: number } {
  const t = (k: number) => S * (0.16 + 0.17 * k);
  if (i < 5) return { x: t(i), y: 18 };
  if (i < 10) return { x: S - 30, y: t(i - 5) };
  if (i < 15) return { x: t(i - 10), y: S - 18 };
  return { x: 30, y: t(i - 15) };
}
