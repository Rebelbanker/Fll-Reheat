import type { CockpitSystems } from '../../app/flightSystems';
import type { HitsRunway } from '../../cockpit/hits';
import { CanvasTexture, LinearFilter, SRGBColorSpace } from 'three';
import { SKY_LIGHT } from '../sky';
import { DEG, clamp, estimateOptimalCruiseBurn, stormScope, type AirborneRadar, type AircraftSpec, type BomberStatus, type DlzZone, type PackageTotSnapshot, type RwrSystem, type SimState, type StormField, type WsoDirector } from '../../sim';
import {
  FT, KT, NM, bearingTo, compass3, enduranceMin, engineReadout, flightPathMarker, groundTrack, headingDelta, mapHeights, radarAltitudeFt,
  terrainProfile, tfrDemand, tfrRadarProfile,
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
  /** The storm cells round the aircraft, for the weather echoes on the radar page (sim/storms.ts). */
  storms?: StormField;
  /** Live rain intensity at the cockpit (0..1) for animated windshield rain streaks. */
  rain?: number;
  /** Exterior navigation, anti-collision strobe, and nose landing lights state (toggleable via cockpit switch or N key). */
  navLights?: NavLightMode;
  /** Live chaff and flare cartridges remaining on the aircraft (for the under-HUD CMDS counter). */
  countermeasures?: { chaff: number; flare: number };
  /** Effective mission fuel capacity (kg), including TSR-2's +2,200 kg empty-bay aux tank when fitted. */
  fuelCapacityKg?: number;
  /** Optional planned campaign route waypoints (world metres) for Center CRT 4-Color Map + HUD nav cue. */
  routeWaypoints?: ReadonlyArray<{ code: string; label?: string; kind?: string; x: number; y: number }>;
  /** Index of the active steerpoint in `routeWaypoints`. */
  activeWaypointIdx?: number;
  /** True when the HUD 1:1 green phosphor Night Vision (FLIR) terrain overlay is active. */
  hudFlirOn?: boolean;
  /** True when cockpit lighting is toggled to NIGHT-NVIS green backlighting. */
  cockpitNvis?: boolean;
  /** The aircraft's systems: which displays work, the warnings, the steering home, the threat circles, where the switches stand. */
  systems?: CockpitSystems;
  /** Head-up display declutter, 0 (everything) to 2 (only what is needed to fly). */
  hudDeclutter?: number;
  /** Brief CRT static-flicker intensity (0..1) triggered on battle-damage hits. */
  hitFlicker?: number;
  /** Pre-briefed theater Bullseye anchor (metres) for cockpit MAP/RDR Bullseye readouts. */
  bullseye?: { name: string; x: number; y: number };
  /** Coordinated strike package Time-On-Target status (for TSR-2 HUD TOT caret & MAP ETE/TOT). */
  packageTot?: PackageTotSnapshot | null;
  /** Live weapon-system battle damage status for the SMS MFD page and HUD gun/bay cues. */
  weaponDamage?: {
    inopStations: readonly string[];
    bayJammed: boolean;
    gunInop: boolean;
    fireControlInop: boolean;
  };
  /** Dynamic Launch Zone (DLZ) bracket for selected A/A or standoff A/G missile. */
  dlz?: {
    weaponLabel: string;
    rangeM: number;
    rMaxM: number;
    rNeM: number;
    rMinM: number;
    tofS?: number;
    zone?: DlzZone;
    inRange: boolean;
    locked: boolean;
  } | null;
  /** Internal/podded gun telemetry for lead-computing HUD sight on gun-armed fighters. */
  gunSight?: { hasGun: boolean; rounds: number; maxRounds: number } | null;
}

export type MfdPage = 'ADI' | 'TFR' | 'HSI' | 'ENG' | 'MAP' | 'RDR' | 'TGP' | 'FUEL' | 'SMS';
export const MFD_PAGES: MfdPage[] = ['ADI', 'TFR', 'HSI', 'ENG', 'MAP'];

/** Which button is which: 0-4 along the top (left to right), 5-9 down the right, 10-14 along the bottom (left to right), 15-19 down the left. */
export const OSB_COUNT = 20;

const TFR_CLEARANCES_FT = [100, 200, 500, 1000];
const MAP_RANGES_NM = [10, 20, 40, 80, 160];
const BINGO_STEPS_KG = [1500, 2000, 2500, 3000];

/** Heights for the moving map, sampled a few rows per frame so it never causes a hitch, then turned into a picture. */
export class MovingMap {
  static readonly N = 256;
  readonly image: HTMLCanvasElement;
  /** The same ground as a printed chart, for a display that projects one from film. */
  readonly chart: HTMLCanvasElement;
  private work = new Float32Array(MovingMap.N * MovingMap.N);
  private row = MovingMap.N;
  private pending = { cx: 0, cy: 0, half: 0 };
  /** Where the finished picture is centred and how far it reaches (m). */
  shown = { cx: 0, cy: 0, half: 0 };

  constructor() {
    this.image = document.createElement('canvas');
    this.image.width = MovingMap.N;
    this.image.height = MovingMap.N;
    this.chart = document.createElement('canvas');
    this.chart.width = MovingMap.N;
    this.chart.height = MovingMap.N;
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
    const rows = 8;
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
    this.paintChart(step);
    this.shown = { ...this.pending };
  }

  /** Layer tints, brown contours, a dark coast and a grid, as on the low-flying charts of the time. */
  private paintChart(step: number): void {
    const N = MovingMap.N;
    const ctx = this.chart.getContext('2d')!;
    const img = ctx.createImageData(N, N);
    const h = this.work;
    const far = this.pending.half > 60000;
    const every = far ? 300 : 120;
    const grid = far ? 50000 : 10000;
    const west = this.pending.cx - this.pending.half;
    const north = this.pending.cy + this.pending.half;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i;
        const z = h[k]!;
        const right = i + 1 < N ? h[k + 1]! : z;
        const down = j + 1 < N ? h[k + N]! : z;
        const sea = z <= 0.5;
        let c = sea ? [136, 172, 184] : z < 150 ? [206, 212, 172] : z < 400 ? [224, 214, 168] : z < 800 ? [220, 190, 138] : z < 1200 ? [200, 160, 112] : [236, 236, 232];
        if (!sea) {
          const shade = clamp(1 - ((right - z) * 0.9 - (down - z) * 0.9) / step, 0.72, 1.12);
          c = c.map((v) => v * shade);
          const band = Math.floor(z / every);
          if (band !== Math.floor(right / every) || band !== Math.floor(down / every)) c = [c[0]! * 0.74, c[1]! * 0.62, c[2]! * 0.5];
        }
        if (sea !== right <= 0.5 || sea !== down <= 0.5) c = [44, 62, 84];
        else if (Math.floor((west + i * step) / grid) !== Math.floor((west + (i + 1) * step) / grid) || Math.floor((north - j * step) / grid) !== Math.floor((north - (j + 1) * step) / grid)) c = c.map((v) => v * 0.86);
        img.data[k * 4] = clamp(c[0]!, 0, 255);
        img.data[k * 4 + 1] = clamp(c[1]!, 0, 255);
        img.data[k * 4 + 2] = clamp(c[2]!, 0, 255);
        img.data[k * 4 + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
}

export class Mfd {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: CanvasTexture;
  page: MfdPage;
  /** When true (TSR.2 GR.4 Left CRT), auto-switches between A-A Radar and TFR Profile with Master Mode. */
  autoSensor: boolean;
  private tfrIndex = 2;
  private mapIndex = 1;
  private bingoIndex = 1;
  private fuelInLb = false;
  private flirWhiteHot = true;
  private mapShowRadar = true;
  private mapShowSams = true;
  private gray: HTMLCanvasElement | null = null;
  /** Weather echoes on the radar page: a coarse grid, looked up again about once a second. */
  private echoes: Float32Array | null = null;
  private echoesAt = -1e9;

  constructor(readonly name: string, readonly colour: boolean, page: MfdPage, private map: MovingMap, readonly size = 512, autoSensor = false, private readonly film = false) {
    this.page = page;
    this.autoSensor = autoSensor;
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
    if (i === 8) return 'SMS';
    if (i === 15 && this.name === 'Left display') return this.autoSensor ? 'AUTO' : 'MAN';
    if (this.page === 'TFR') return i === 0 ? 'CLR' : i === 1 ? 'TFR' : i === 2 ? 'RIDE' : '';
    if (this.page === 'MAP') return i === 0 ? 'RNG' : i === 1 ? 'RDR' : i === 2 ? 'SAM' : '';
    if (this.page === 'RDR') return i === 0 ? 'MOD' : i === 1 ? 'RNG' : i === 2 ? 'LCK' : '';
    if (this.page === 'TGP') return i === 0 ? (this.flirWhiteHot ? 'WHOT' : 'BHOT') : i === 1 ? 'CUE' : i === 2 ? 'ECM' : '';
    if (this.page === 'FUEL') return i === 0 ? 'BNGO' : i === 1 ? (this.fuelInLb ? 'LB' : 'KG') : '';
    if (this.page === 'SMS') return i === 0 ? 'BAY' : i === 1 ? 'FUZE' : i === 2 ? 'RIPL' : i === 3 ? 'JET' : '';
    return '';
  }

  /** A press on button i. Returns a short message for the screen, or null. */
  press(i: number): string | null {
    if (i === 15 && this.name === 'Left display') {
      this.autoSensor = !this.autoSensor;
      return `Left CRT: ${this.autoSensor ? 'AUTO (tracks Master Mode)' : 'MANUAL'}`;
    }
    if (i >= 10 && i <= 14) {
      this.autoSensor = false;
      this.page = MFD_PAGES[i - 10]!;
      return `${this.name}: ${this.page}`;
    }
    if (i === 5) { this.autoSensor = false; this.page = 'RDR'; return `${this.name}: RDR`; }
    if (i === 6) { this.autoSensor = false; this.page = 'TGP'; return `${this.name}: TGP`; }
    if (i === 7) { this.autoSensor = false; this.page = 'FUEL'; return `${this.name}: FUEL & RANGE`; }
    if (i === 8) { this.autoSensor = false; this.page = 'SMS'; return `${this.name}: SMS`; }
    // The terrain-following settings belong to the autopilot itself (W1), so these buttons pass the action up: the same as the K keys and the console.
    if (this.page === 'TFR' && i === 0) return 'do:tfrClearance';
    if (this.page === 'TFR' && i === 1) return 'do:tfrToggle';
    if (this.page === 'TFR' && i === 2) return 'do:tfrRide';
    if (this.page === 'MAP' && i === 0) {
      this.mapIndex = (this.mapIndex + 1) % MAP_RANGES_NM.length;
      return `Map range ${this.mapRangeNm} NM`;
    }
    if (this.page === 'MAP' && i === 1) {
      this.mapShowRadar = !this.mapShowRadar;
      return `Map radar overlay: ${this.mapShowRadar ? 'ON' : 'OFF'}`;
    }
    if (this.page === 'MAP' && i === 2) {
      this.mapShowSams = !this.mapShowSams;
      return `Map SAM threat rings: ${this.mapShowSams ? 'ON' : 'OFF'}`;
    }
    if (this.page === 'RDR' && i === 0) return 'do:radarModeNext';
    if (this.page === 'RDR' && i === 1) return 'do:radarRangeNext';
    if (this.page === 'RDR' && i === 2) return 'do:radarLock';
    if (this.page === 'TGP' && i === 0) {
      this.flirWhiteHot = !this.flirWhiteHot;
      return `FLIR Repeater: ${this.flirWhiteHot ? 'WHITE HOT' : 'BLACK HOT'}`;
    }
    if (this.page === 'TGP' && i === 1) return 'do:cueWso';
    if (this.page === 'TGP' && i === 2) return 'do:ecmJammer';
    if (this.page === 'FUEL' && i === 0) {
      this.bingoIndex = (this.bingoIndex + 1) % BINGO_STEPS_KG.length;
      return `Bingo fuel set to ${BINGO_STEPS_KG[this.bingoIndex]!.toLocaleString('en-US')} kg`;
    }
    if (this.page === 'FUEL' && i === 1) {
      this.fuelInLb = !this.fuelInLb;
      return `Fuel MPD units: ${this.fuelInLb ? 'LB' : 'KG'}`;
    }
    if (this.page === 'SMS' && i === 0) return 'do:bayDoors';
    if (this.page === 'SMS' && i === 1) return 'do:fuzeToggle';
    if (this.page === 'SMS' && i === 2) return 'do:rippleNext';
    if (this.page === 'SMS' && i === 3) return 'do:jettisonPylon';
    return null;
  }

  private ink(alpha = 1): string {
    return this.colour ? `rgba(240,246,250,${alpha})` : alpha === 1 ? CRT_GREEN : `rgba(89,255,138,${alpha})`;
  }

  draw(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    // Dynamic Left CRT auto-switching: A-A -> Air-to-Air Radar, NAV / A-G -> TFR Terrain Profile
    if (this.autoSensor && c.bomber) {
      this.page = c.bomber.masterMode === 'aa' ? 'RDR' : 'TFR';
    }
    ctx.save();
    ctx.fillStyle = this.colour ? '#020406' : CRT_BG;
    ctx.fillRect(0, 0, S, S);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const av = c.avionics ?? 1;
    const id = this.name.startsWith('Left') ? 'L' : this.name.startsWith('Right') ? 'R' : 'C';
    if (c.systems && !c.systems.screens[id]) {
      // A dark display (battle damage): a faint, torn line now and then, nothing to read.
      if (Math.floor(c.now / 90) % 23 === 0) {
        ctx.fillStyle = this.colour ? 'rgba(120,160,255,0.25)' : 'rgba(89,255,138,0.25)';
        ctx.fillRect(0, S * 0.46, S, 3);
      }
      ctx.restore();
      crtFinish(ctx, S, S);
      this.texture.needsUpdate = true;
      return;
    }
    if (av < 0.14) {
      font(ctx, 26, 'bold');
      ctx.fillStyle = this.colour ? '#ff4842' : CRT_GREEN;
      text(ctx, 'NO SIGNAL', S / 2, S / 2);
      ctx.restore();
      crtFinish(ctx, S, S);
      this.texture.needsUpdate = true;
      return;
    }
    if (this.page === 'MAP') this.drawMap(c);
    else if (this.page === 'ADI') this.drawAdi(c);
    else if (this.page === 'TFR') this.drawTfr(c);
    else if (this.page === 'HSI') this.drawHsi(c);
    else if (this.page === 'RDR') this.drawRdr(c);
    else if (this.page === 'TGP') this.drawTgp(c);
    else if (this.page === 'FUEL') this.drawFuel(c);
    else if (this.page === 'SMS') this.drawSms(c);
    else this.drawEng(c);
    this.drawLabels();
    // Visceral CRT static/phosphor tear on battle damage or recent hit
    const staticAmt = Math.max(av < 0.85 ? (0.85 - av) * 1.1 : 0, c.hitFlicker ?? 0);
    if (staticAmt > 0.04) {
      const seed = Math.floor(c.now / 45);
      const bands = Math.min(18, Math.ceil(staticAmt * 14));
      for (let k = 0; k < bands; k++) {
        const y = ((seed * 73 + k * 97) % (S - 12));
        const h = 2 + ((seed + k * 13) % 6);
        ctx.fillStyle = this.colour
          ? (k % 3 === 0 ? `rgba(255,72,66,${(0.32 * staticAmt).toFixed(2)})` : `rgba(82,255,134,${(0.28 * staticAmt).toFixed(2)})`)
          : `rgba(110,255,155,${(0.35 * staticAmt).toFixed(2)})`;
        ctx.fillRect(0, y, S, h);
      }
    }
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
        || (i === 7 && this.page === 'FUEL')
        || (i === 8 && this.page === 'SMS')
        || (this.page === 'MAP' && ((i === 1 && this.mapShowRadar) || (i === 2 && this.mapShowSams)))
        || (i === 15 && this.name === 'Left display' && this.autoSensor);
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
    const { masked: profile, shadowed, effectiveRangeM } = tfrRadarProfile(c.groundAt, s, rangeM, n, c.rain ?? 0);
    const b = c.bomber?.tfr;
    const effRange = Math.min(rangeM, b?.effectiveRangeM ?? effectiveRangeM);
    const visN = Math.max(1, Math.min(n, Math.round((effRange / rangeM) * n)));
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
    // Terrain (masked for radar shadow behind ridges, clipped at rain-attenuated look-ahead range).
    const xVisEnd = X((visN / n) * rangeM);
    ctx.beginPath();
    ctx.moveTo(x0, S - 92);
    ctx.lineTo(x0, Y(c.groundAt(s.pos.x, s.pos.y)));
    for (let i = 0; i < visN; i++) ctx.lineTo(X(((i + 1) / n) * rangeM), Y(profile[i]!));
    ctx.lineTo(xVisEnd, S - 92);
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
    for (let i = 0; i < visN; i++) {
      const x = X(((i + 1) / n) * rangeM);
      const y = Y(profile[i]!);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Highlight shadowed ridge-behind-ridge blind zones distinctly.
    ctx.strokeStyle = this.colour ? 'rgba(255,179,71,0.55)' : this.ink(0.45);
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 5]);
    for (let i = 1; i < visN; i++) {
      if (shadowed[i]) {
        line(ctx, X((i / n) * rangeM), Y(profile[i - 1]!), X(((i + 1) / n) * rangeM), Y(profile[i]!));
      }
    }
    ctx.setLineDash([]);
    // The clearance the TFR keeps, as a dashed line above the ground.
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = this.ink(0.7);
    ctx.beginPath();
    for (let i = 0; i < visN; i++) {
      const x = X(((i + 1) / n) * rangeM);
      const y = Y(profile[i]! + clr);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (effRange < rangeM * 0.95) {
      ctx.strokeStyle = this.colour ? '#ffb347' : this.ink(0.8);
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      line(ctx, xVisEnd, 72, xVisEnd, S - 92);
      ctx.setLineDash([]);
    }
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
    if (b?.rainDegraded || (c.rain ?? 0) > 0.35) {
      ctx.fillStyle = this.colour ? '#ffb347' : this.ink();
      text(ctx, 'RAIN ATTEN', S / 2, 48);
      ctx.fillStyle = this.ink();
    }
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
    // Live optimal dry-cruise burn from the flight model so pilot always sees true dry-cruise reach even in reheat
    const optCruise = estimateOptimalCruiseBurn(c.spec, Math.max(c.spec.mass.emptyKg, s.data.massKg), 0, 'high');
    const optKgPerNm = optCruise.kgPerM * NM;
    const optRangeNm = optKgPerNm > 0.1 ? Math.min(9999, Math.round(fuelKg / optKgPerNm)) : 0;
    const specNmPerTon = totalFlowKgS > 0.05 && refKt > 50 ? ((refKt / 3600) / totalFlowKgS) * 1000 : null;

    // Home / TACAN return distance, bearing & projected fuel remaining at recovery
    const homeNav = bearingTo(s.pos, c.tacan);
    const homeDistNm = homeNav.rangeM / NM;
    const homeBrg = compass3(homeNav.bearing);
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

  /**
   * 1986 6×6" 4-Color Vector Shadow-Mask Center CRT — Unified Moving Tactical Map + Marconi RWR Threat Ring.
   * Strictly adheres to the crisp 4-color palette on black: Green (ownship/nav), Amber (selected target/caution),
   * Red (enemy/RWR emitters/threats), and Cyan (waypoints/route/data).
   */
  private drawMap(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const s = c.s;
    const rangeNm = this.mapRangeNm;
    this.map.update(c.groundAt, s.pos.x, s.pos.y, rangeNm);
    const m = this.map.shown;
    const track = groundTrack(s);
    // Centred slightly below midpoint so the Marconi RWR ring has full 360° visibility around ownship
    const ox = S / 2;
    const oy = S * 0.56;
    const pxPerM = (S * 0.42) / (rangeNm * NM);

    const COL_GRN = this.colour ? '#52ff86' : CRT_GREEN;
    const COL_AMB = this.colour ? '#ffc845' : CRT_GREEN;
    const COL_RED = this.colour ? '#ff4842' : CRT_GREEN;
    const COL_CYN = this.colour ? '#4ce8ff' : CRT_GREEN;

    ctx.save();
    ctx.beginPath();
    ctx.rect(4, 30, S - 8, S - 64);
    ctx.clip();
    if (m.half > 0) {
      ctx.save();
      ctx.translate(ox, oy);
      ctx.rotate(-track);
      const dx = (m.cx - s.pos.x) * pxPerM;
      const dy = -(m.cy - s.pos.y) * pxPerM;
      const size = 2 * m.half * pxPerM;
      ctx.imageSmoothingEnabled = true;
      // Keep the topographic relief subdued in monochrome dark-green so the 4-color vectors pop cleanly
      ctx.globalAlpha = this.film ? (c.cockpitNvis ? 0.18 : 0.4 - 0.26 * Math.max(SKY_LIGHT.night, SKY_LIGHT.twilight * 0.55)) : this.colour ? 0.34 : 0.48;
      ctx.drawImage(this.film ? this.map.chart : this.greenMap(), dx - size / 2, dy - size / 2, size, size);
      ctx.restore();
    }

    const plot = (x: number, y: number) => {
      const ddx = x - s.pos.x;
      const ddy = y - s.pos.y;
      const ang = Math.atan2(ddx, ddy) - track;
      const r = Math.hypot(ddx, ddy) * pxPerM;
      return { x: ox + Math.sin(ang) * r, y: oy - Math.cos(ang) * r };
    };

    // How far each known missile site reaches at this height, plus dashed unjammed WEZ & solid ECM burn-through ring when jamming.
    let ecmActiveOnRings = false;
    if (this.mapShowSams) {
      for (const ring of c.systems?.threats ?? []) {
        const p = plot(ring.x, ring.y);
        const r = ring.reachM * pxPerM;
        if (p.x < -r || p.x > S + r || p.y < -r || p.y > S + r) continue;
        const hasBurn = ring.burnThroughM != null && ring.burnThroughM < ring.reachM - 250;
        if (hasBurn) {
          ecmActiveOnRings = true;
          // Outer unjammed WEZ ring (dashed) vs solid inner burn-through ring
          ctx.save();
          ctx.strokeStyle = COL_RED;
          ctx.lineWidth = 1.4;
          ctx.globalAlpha = 0.42;
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(3, r), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
          const rb = ring.burnThroughM! * pxPerM;
          ctx.strokeStyle = ring.insideBurnThrough ? COL_RED : COL_AMB;
          ctx.lineWidth = ring.insideBurnThrough ? 3.2 : 2.0;
          ctx.globalAlpha = ring.insideBurnThrough ? 1 : 0.88;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(3, rb), 0, Math.PI * 2);
          ctx.stroke();
          if (ring.insideBurnThrough) {
            ctx.globalAlpha = 0.14;
            ctx.fillStyle = COL_RED;
            ctx.fill();
          }
        } else {
          ctx.strokeStyle = COL_RED;
          ctx.lineWidth = ring.inside ? 3.4 : 1.8;
          ctx.globalAlpha = ring.inside ? 1 : 0.8;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(3, r), 0, Math.PI * 2);
          ctx.stroke();
          if (ring.inside) {
            ctx.globalAlpha = 0.12;
            ctx.fillStyle = COL_RED;
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = COL_RED;
        font(ctx, 14, 'bold');
        text(ctx, ring.symbol, p.x, p.y);
      }
    }

    // Ownship radar contacts ONLY (1986 authentic — zero Link-16 AWACS/friendly datalink).
    const ownRadar = c.avionicsData?.radar;
    if (this.mapShowRadar && ownRadar && ownRadar.mode !== 'OFF') {
      for (const ct of ownRadar.contacts) {
        const cp = plot(ct.pos.x, ct.pos.y);
        if (cp.x < 8 || cp.x > S - 8 || cp.y < 32 || cp.y > S - 36) continue;
        ctx.strokeStyle = ct.locked ? COL_RED : ct.selected ? COL_AMB : COL_CYN;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = ct.locked ? 2.6 : 1.8;
        if (ct.kind === 'air') {
          ctx.strokeRect(cp.x - 5, cp.y - 5, 10, 10);
          const spd = Math.hypot(ct.vel.x, ct.vel.y);
          if (spd > 20) {
            const hdgRel = Math.atan2(ct.vel.x, ct.vel.y) - track;
            line(ctx, cp.x, cp.y, cp.x + Math.sin(hdgRel) * 14, cp.y - Math.cos(hdgRel) * 14);
          }
        } else {
          ctx.beginPath();
          ctx.moveTo(cp.x, cp.y - 6); ctx.lineTo(cp.x + 6, cp.y); ctx.lineTo(cp.x, cp.y + 6); ctx.lineTo(cp.x - 6, cp.y);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }

    // Static pre-briefed Bullseye anchor (+BE)
    if (c.bullseye) {
      const bp = plot(c.bullseye.x, c.bullseye.y);
      if (bp.x > 16 && bp.x < S - 16 && bp.y > 38 && bp.y < S - 40) {
        ctx.strokeStyle = COL_CYN;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(bp.x, bp.y, 7, 0, Math.PI * 2);
        ctx.stroke();
        line(ctx, bp.x - 11, bp.y, bp.x + 11, bp.y);
        line(ctx, bp.x, bp.y - 11, bp.x, bp.y + 11);
        font(ctx, 12, 'bold');
        ctx.fillStyle = COL_CYN;
        text(ctx, 'BE', bp.x + 13, bp.y - 6, 'left');
      }
    }

    // Friendly airfields (Green)
    ctx.strokeStyle = COL_GRN;
    if (c.otherRunways) {
      ctx.lineWidth = 2.5;
      const reach = 70 * 1852;
      for (const o of c.otherRunways) {
        if (Math.abs(o.x0 - s.pos.x) > reach || Math.abs(o.y0 - s.pos.y) > reach) continue;
        const p = plot(o.x0, o.y0);
        const q = plot(o.x1, o.y1);
        line(ctx, p.x, p.y, q.x, q.y);
      }
    }
    const a = plot(c.runway.x0, c.runway.y0);
    const b = plot(c.runway.x1, c.runway.y1);
    ctx.lineWidth = 5;
    line(ctx, a.x, a.y, b.x, b.y);
    const t = plot(c.tacan.x, c.tacan.y);
    ctx.fillStyle = COL_CYN;
    font(ctx, 15, 'bold');
    boxedText(ctx, c.tacan.ident, t.x + 26, t.y - 12, 'center', 3, '#020406', COL_CYN);

    // Planned Campaign Route Line & Steerpoints (Cyan)
    if (c.routeWaypoints && c.routeWaypoints.length >= 2) {
      ctx.strokeStyle = COL_CYN;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      c.routeWaypoints.forEach((wp, idx) => {
        const pt = plot(wp.x, wp.y);
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();
      c.routeWaypoints.forEach((wp, idx) => {
        const pt = plot(wp.x, wp.y);
        const isActive = idx === (c.activeWaypointIdx ?? -1);
        const isTgt = wp.kind === 'target';
        ctx.strokeStyle = isTgt ? COL_RED : isActive ? COL_AMB : COL_CYN;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = isActive || isTgt ? 2.8 : 2;
        if (isTgt) {
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y - 9); ctx.lineTo(pt.x + 9, pt.y); ctx.lineTo(pt.x, pt.y + 9); ctx.lineTo(pt.x - 9, pt.y);
          ctx.closePath();
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, isActive ? 6 : 4.5, 0, Math.PI * 2);
          ctx.stroke();
        }
        font(ctx, 13, 'bold');
        text(ctx, wp.code, pt.x + 12, pt.y - 6, 'left');
      });
    }

    // Selected Target Diamond (Amber)
    const desigPos = c.bomber?.agMissile?.targetPos ?? (c.bomber?.target && !c.bomber.target.destroyed ? c.bomber.target.pos : null);
    if (desigPos) {
      const dp = plot(desigPos.x, desigPos.y);
      ctx.strokeStyle = COL_AMB;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(dp.x, dp.y - 11); ctx.lineTo(dp.x + 11, dp.y); ctx.lineTo(dp.x, dp.y + 11); ctx.lineTo(dp.x - 11, dp.y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();

    // Concentric Range / Marconi RWR Threat Ring (Cyan outer nav ticks + Red inner RWR ring)
    const rOuter = S * 0.36;
    const rInner = S * 0.19;
    ctx.strokeStyle = this.colour ? 'rgba(76,232,255,0.48)' : CRT_DIM;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(ox, oy, rOuter, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = this.colour ? 'rgba(255,72,66,0.42)' : CRT_DIM;
    ctx.beginPath();
    ctx.arc(ox, oy, rInner, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    // 12 o'clock / 3 / 6 / 9 RWR azimuth ticks
    ctx.strokeStyle = this.colour ? 'rgba(76,232,255,0.65)' : CRT_DIM;
    ctx.lineWidth = 2;
    for (let deg = 0; deg < 360; deg += 30) {
      const ar = deg * DEG;
      const tick = deg % 90 === 0 ? 11 : 6;
      line(ctx, ox + Math.sin(ar) * (rOuter - tick), oy - Math.cos(ar) * (rOuter - tick), ox + Math.sin(ar) * rOuter, oy - Math.cos(ar) * rOuter);
    }

    // Integrated Marconi RWR Threat Symbols (Red emitters, flashing rings on lock/launch)
    const rwr = c.avionicsData?.rwr;
    const flash = Math.floor(c.now / 220) % 2 === 0;
    if (rwr) {
      font(ctx, 16, 'bold');
      for (const th of rwr.threats.slice(0, 10)) {
        const aRad = th.relBearingDeg * DEG;
        const frac = th.level === 'launch' ? 0.42 : th.level === 'lock' ? 0.64 : 0.88;
        const tx = ox + Math.sin(aRad) * rOuter * frac;
        const ty = oy - Math.cos(aRad) * rOuter * frac;
        ctx.fillStyle = COL_RED;
        ctx.strokeStyle = COL_RED;
        // Bearing line to lethal threats
        if (th.level === 'lock' || th.level === 'launch') {
          ctx.lineWidth = th.level === 'launch' ? 2.2 : 1.3;
          ctx.setLineDash(th.level === 'launch' ? [] : [4, 5]);
          line(ctx, ox + Math.sin(aRad) * 20, oy - Math.cos(aRad) * 20, tx, ty);
          ctx.setLineDash([]);
        }
        if (th.level === 'launch' && flash) {
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.arc(tx, ty, 16, 0, Math.PI * 2);
          ctx.stroke();
        } else if (th.level === 'lock') {
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(tx, ty, 14, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#020406';
        ctx.fillRect(tx - 11, ty - 9, 22, 18);
        ctx.fillStyle = COL_RED;
        text(ctx, th.symbol, tx, ty + 1);
      }
      if (rwr.ecmOn) {
        font(ctx, 15, 'bold');
        ctx.fillStyle = COL_AMB;
        boxedText(ctx, 'ECM JAM', S - 92, S - 54, 'center', 4, '#020406', COL_AMB);
      }
      if (rwr.threats.some((th) => th.level === 'launch') && flash) {
        font(ctx, 18, 'bold');
        ctx.fillStyle = COL_RED;
        boxedText(ctx, 'MSL LAUNCH', ox, 92, 'center', 4, '#020406', COL_RED);
      }
    }

    // Ownship TSR-2 delta symbol (Green)
    ctx.strokeStyle = COL_GRN;
    ctx.fillStyle = COL_GRN;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ox, oy - 16); ctx.lineTo(ox + 12, oy + 10); ctx.lineTo(ox, oy + 5); ctx.lineTo(ox - 12, oy + 10); ctx.closePath();
    ctx.stroke();

    // Header telemetry (Green heading + Cyan range + RWR tag)
    font(ctx, 22, 'bold');
    ctx.fillStyle = COL_GRN;
    boxedText(ctx, compass3(track), S / 2, 54, 'center', 4, '#020406', COL_GRN);
    font(ctx, 16, 'bold');
    ctx.fillStyle = COL_CYN;
    text(ctx, `MAP ${rangeNm}NM`, 64, 54, 'left');
    if (ecmActiveOnRings || rwr?.ecmOn) {
      font(ctx, 12, 'bold');
      ctx.fillStyle = COL_AMB;
      boxedText(ctx, 'ECM', 64, 74, 'left', 3, '#020406', COL_AMB);
    }
    font(ctx, 16, 'bold');
    ctx.fillStyle = rwr && rwr.threats.some((th) => th.level !== 'search') ? COL_RED : COL_GRN;
    text(ctx, rwr ? `RWR ${rwr.threats.length}` : 'RWR OK', S - 64, 54, 'right');

    // Bottom INS/Doppler strip: Bullseye bearing/range (NATO: FROM Bullseye TO ownship), wind vector, & leg ETE/TOT
    font(ctx, 13, 'bold');
    if (c.bullseye) {
      const dxBe = s.pos.x - c.bullseye.x;
      const dyBe = s.pos.y - c.bullseye.y;
      const beBrg = compass3(Math.atan2(dxBe, dyBe));
      const beNm = Math.round(Math.hypot(dxBe, dyBe) / NM);
      ctx.fillStyle = COL_CYN;
      text(ctx, `BE ${beBrg}/${beNm}`, 62, S - 48, 'left');
    } else {
      const wx = s.data.wind.x;
      const wy = s.data.wind.y;
      const wspd = Math.hypot(wx, wy) / KT;
      const wFrom = compass3(Math.atan2(wx, wy) + Math.PI);
      ctx.fillStyle = COL_GRN;
      text(ctx, wspd < 1 ? 'WND CALM' : `WND ${wFrom}/${Math.round(wspd)}`, 62, S - 48, 'left');
    }
    const wx = s.data.wind.x;
    const wy = s.data.wind.y;
    const wspd = Math.hypot(wx, wy) / KT;
    if (c.bullseye) {
      const wFrom = compass3(Math.atan2(wx, wy) + Math.PI);
      ctx.fillStyle = COL_GRN;
      text(ctx, wspd < 1 ? 'WND CALM' : `${wFrom}/${Math.round(wspd)}KT`, ox, S - 48);
    }
    const activeWp = c.routeWaypoints && c.routeWaypoints.length > 0 && (c.activeWaypointIdx ?? -1) >= 0
      ? c.routeWaypoints[Math.min(c.activeWaypointIdx!, c.routeWaypoints.length - 1)]
      : null;
    if (c.packageTot) {
      const absTot = Math.round(Math.abs(c.packageTot.timeToTotS));
      const sgn = c.packageTot.timeToTotS >= 0 ? '-' : '+';
      const totText = `TOT ${sgn}${String(Math.floor(absTot / 60)).padStart(2, '0')}:${String(absTot % 60).padStart(2, '0')}`;
      ctx.fillStyle = c.packageTot.windowState === 'ON TIME' || c.packageTot.windowState === 'WINDOW OPEN' ? COL_GRN : COL_AMB;
      text(ctx, totText, S - 62, S - 72, 'right');
    } else if (activeWp) {
      const remM = Math.hypot(activeWp.x - s.pos.x, activeWp.y - s.pos.y);
      const gs = Math.max(40, s.data.groundSpeed);
      const eteS = Math.min(5999, Math.round(remM / gs));
      ctx.fillStyle = COL_CYN;
      text(ctx, `ETE ${String(Math.floor(eteS / 60)).padStart(2, '0')}:${String(eteS % 60).padStart(2, '0')}`, S - 62, S - 72, 'right');
    }
  }

  /** Storms as soft patches behind the contacts, brightest in their cores (three steps of brightness; green, amber and red on a colour display). */
  private drawStormEchoes(c: CockpitContext, x0: number, y0: number, w: number, h: number, halfDeg: number, rangeM: number): void {
    if (!c.storms) return;
    const NA = 48;
    const NR = 40;
    if (!this.echoes || c.now - this.echoesAt > 900 || c.now < this.echoesAt) {
      this.echoesAt = c.now;
      const p = c.s.pos;
      this.echoes = stormScope(c.storms, p.x, p.y, p.z, c.s.data.heading, halfDeg * DEG, rangeM, NA, NR, this.echoes ?? undefined);
    }
    const ctx = this.ctx;
    const cw = w / NA;
    const ch = h / NR;
    for (let j = 0; j < NR; j++) {
      for (let i = 0; i < NA; i++) {
        const e = this.echoes[j * NA + i]!;
        if (e < 0.12) continue;
        const level = e < 0.34 ? 0 : e < 0.6 ? 1 : 2;
        ctx.fillStyle = this.colour
          ? ['rgba(40,170,70,0.42)', 'rgba(225,175,40,0.50)', 'rgba(225,55,45,0.60)'][level]!
          : this.ink([0.13, 0.26, 0.44][level]!);
        ctx.fillRect(x0 + i * cw, y0 + h - (j + 1) * ch, cw + 0.5, ch + 0.5);
      }
    }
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
    const radarTitle = (radar?.profile.name ?? 'BLUE VIXEN').toUpperCase();
    text(ctx, `${radarTitle} · ${radar ? radar.mode : 'OFF'}`, x0, 52, 'left');
    text(ctx, `${radar ? radar.rangeNm : 40} NM`, x0 + w, 52, 'right');

    if (!radar || radar.mode === 'OFF') {
      font(ctx, 24, 'bold');
      text(ctx, 'RADAR STBY / OFF', x0 + w / 2, y0 + h / 2);
    } else {
      const halfScope = radar.profile.spec.gimbalDeg || 60;
      const isModernPd = radar.profile.aircraftId !== 'lightning-f6' && radar.profile.supportedModes.includes('TWS');
      const dlzW = isModernPd && c.dlz ? 16 : 0;
      const scopeW = w - dlzW;
      // Standoff barrage EW jamming strobes (e.g. Tu-16K Badger-H)
      for (const st of radar.jammingStrobes ?? []) {
        const x1 = x0 + clamp((st.azDeg - st.halfWidthDeg + halfScope) / (2 * halfScope), 0.01, 0.99) * scopeW;
        const x2 = x0 + clamp((st.azDeg + st.halfWidthDeg + halfScope) / (2 * halfScope), 0.01, 0.99) * scopeW;
        const xc = x0 + clamp((st.azDeg + halfScope) / (2 * halfScope), 0.03, 0.97) * scopeW;
        ctx.save();
        ctx.fillStyle = this.colour ? 'rgba(255,190,48,0.10)' : 'rgba(130,255,130,0.08)';
        ctx.fillRect(x1, y0, Math.max(4, x2 - x1), h);
        ctx.strokeStyle = this.colour ? 'rgba(255,190,48,0.65)' : this.ink(0.55);
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 6]);
        line(ctx, xc, y0, xc, y0 + h);
        ctx.restore();
        font(ctx, 12, 'bold');
        ctx.fillStyle = this.colour ? '#ffd24a' : this.ink();
        text(ctx, 'JAM', xc, y0 + 18, 'center');
      }
      this.drawStormEchoes(c, x0, y0, scopeW, h, halfScope, radar.rangeM);
      // Scan bar
      const sx = x0 + ((radar.scanPhase + 1) * 0.5) * scopeW;
      ctx.strokeStyle = this.ink(0.45);
      ctx.lineWidth = 2;
      line(ctx, sx, y0, sx, y0 + h);
      // Contacts (using true per-radar gimbal azimuth)
      const maxR = Math.max(radar.rangeM, 1);
      for (const ct of radar.contacts) {
        const px = x0 + clamp((ct.azDeg + halfScope) / (2 * halfScope), 0.03, 0.97) * scopeW;
        const py = y0 + (1 - clamp(ct.rangeM / maxR, 0.03, 0.97)) * h;
        ctx.strokeStyle = ct.locked ? (this.colour ? '#ff5555' : CRT_GREEN) : ct.selected ? (this.colour ? '#ffd24a' : CRT_GREEN) : this.ink();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = ct.locked ? 3 : 2;
        if (ct.kind === 'air') {
          ctx.strokeRect(px - 7, py - 7, 14, 14);
          if (isModernPd) {
            const spd = Math.hypot(ct.vel.x, ct.vel.y);
            if (spd > 20) {
              const relHdg = Math.atan2(ct.vel.x, ct.vel.y) - c.s.data.heading;
              line(ctx, px, py, px + Math.sin(relHdg) * 16, py - Math.cos(relHdg) * 16);
            }
          }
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
      // Pulse-Doppler DLZ bar along right edge of scope (open Rmax..Rne staple + solid NEZ block)
      if (isModernPd && c.dlz) {
        const dx = x0 + scopeW + 3;
        const dw = 10;
        const topY = y0 + 16;
        const botY = y0 + h - 18;
        const span = Math.max(20, botY - topY);
        const rScale = Math.max(c.dlz.rMaxM * 1.15, radar.rangeM * 0.4, 1);
        const yAt = (m: number) => botY - clamp(m / rScale, 0, 1) * span;
        const yMax = yAt(c.dlz.rMaxM);
        const yNe = yAt(c.dlz.rNeM);
        const yMin = yAt(c.dlz.rMinM);
        const yTgt = yAt(c.dlz.rangeM);
        const zone: DlzZone = c.dlz.zone ?? (c.dlz.rangeM < c.dlz.rMinM ? 'min' : c.dlz.rangeM <= c.dlz.rNeM ? 'ne' : c.dlz.rangeM <= c.dlz.rMaxM ? 'max' : 'out');
        ctx.strokeStyle = this.ink(0.35);
        ctx.lineWidth = 1;
        line(ctx, dx + dw / 2, topY, dx + dw / 2, botY);
        ctx.strokeStyle = this.colour ? '#ffd24a' : this.ink();
        ctx.lineWidth = 2;
        // Open staple from Rmax to Rne
        line(ctx, dx + 1, yMax, dx + dw, yMax);
        line(ctx, dx + dw, yMax, dx + dw, yNe);
        line(ctx, dx + 1, yNe, dx + dw, yNe);
        // Rmin floor tick & solid No-Escape Zone bar
        line(ctx, dx + 1, yMin, dx + dw, yMin);
        ctx.fillStyle = this.colour ? 'rgba(82,255,134,0.48)' : this.ink(0.45);
        ctx.fillRect(dx + 2, yNe, dw - 4, Math.max(4, yMin - yNe));
        const caretCol = zone === 'ne'
          ? (this.colour ? '#52ff86' : CRT_GREEN)
          : zone === 'max'
            ? (this.colour ? '#ffd24a' : CRT_GREEN)
            : zone === 'min'
              ? (this.colour ? '#ff5f57' : this.ink())
              : this.ink(0.75);
        ctx.fillStyle = caretCol;
        ctx.beginPath();
        ctx.moveTo(dx - 2, yTgt);
        ctx.lineTo(dx - 9, yTgt - 5);
        ctx.lineTo(dx - 9, yTgt + 5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = caretCol;
        font(ctx, 9, 'bold');
        const tag = zone === 'ne' ? 'NEZ' : zone === 'max' ? 'RNG' : zone === 'min' ? 'MIN' : 'OUT';
        text(ctx, c.dlz.tofS != null && c.dlz.inRange ? `${tag} ${Math.round(c.dlz.tofS)}s` : tag, dx + dw, botY + 11, 'right');
      }
      const sel = radar.contacts.find((x) => x.selected);
      if (sel) {
        font(ctx, 14, 'bold');
        ctx.fillStyle = this.ink();
        if (isModernPd && sel.kind === 'air') {
          const vcKt = Math.round(sel.closingMs / KT);
          const relHdg = Math.atan2(sel.vel.x, sel.vel.y) - Math.atan2(c.s.pos.x - sel.pos.x, c.s.pos.y - sel.pos.y);
          const cosAsp = Math.cos(relHdg);
          const aspect = cosAsp > 0.55 ? 'HOT' : cosAsp < -0.55 ? 'CLD' : 'FLK';
          const beTag = c.bullseye
            ? ` · BE ${compass3(Math.atan2(sel.pos.x - c.bullseye.x, sel.pos.y - c.bullseye.y))}/${Math.round(Math.hypot(sel.pos.x - c.bullseye.x, sel.pos.y - c.bullseye.y) / NM)}`
            : '';
          text(ctx, `${sel.locked ? 'STT ' : ''}${sel.name.slice(0, 14)} · ${(sel.rangeM / NM).toFixed(1)}NM · Vc${vcKt >= 0 ? '+' : ''}${vcKt} ${aspect}${beTag}`, x0, y0 + h + 22, 'left');
        } else {
          text(ctx, `${sel.locked ? 'STT ' : ''}${sel.name.slice(0, 22)} · ${(sel.rangeM / NM).toFixed(1)} NM`, x0, y0 + h + 22, 'left');
        }
      }
      const am = c.bomber?.activeMissile;
      if (am) {
        font(ctx, 12, 'bold');
        const warnFlash = am.gimbalWarn && Math.floor(c.now / 250) % 2 === 0;
        ctx.fillStyle = warnFlash && this.colour ? '#ffd24a' : this.ink();
        const amLabel = am.needsIllum
          ? `${am.weaponLabel} ${am.phase} T${Math.round(am.ttiS)}s · ${Math.round(am.offBoresightDeg)}°/${Math.round(am.gimbalLimitDeg)}°`
          : `${am.weaponLabel} ${am.phase} T${Math.round(am.ttiS)}s`;
        text(ctx, amLabel, x0 + 6, y0 + h - 8, 'left');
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
   * 1986 TSR.2 GR.4 Right CRT (5×5" Mono Green) — Split AI-WSO Targeting & Live Weapons/MER Strip:
   *  - Top ~64%: Live TIALD FLIR thermal aperture tracked by the AI back-seater (crosshair, gimbal, LASING 1688).
   *  - Bottom ~36%: Live Stores & F-111 MER Rack Strip showing remaining bombs/missiles and selected weapon quantity.
   */
  private drawTgp(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const st = c.avionicsData?.wso.status;
    const b = c.bomber;
    const x0 = 58, y0 = 62, w = S - 122, h = 250;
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
    const elPx = clamp(-(st?.elDeg ?? 0) * 1.8, -h * 0.35, h * 0.35);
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
    const reticleCol = whot ? this.ink(0.88) : 'rgba(6,24,12,0.88)';

    // Target thermal silhouette driven by the WSO's active backseat track
    if (st && st.targetName && st.mode === 'TRACK') {
      const sz = clamp(240000 / Math.max(st.slantRangeM, 1400), 15, 56);
      const tLow = st.targetName.toLowerCase();
      const isShip = /kiev|kirov|slava|ustinov|sverdlov|murmansk|kresta|sovremenny|udaloy|kashin|krivak|alligator|ropucha|chilikin|balzam|ro-ro|cruiser|frigate|destroyer|lst|oiler|ship/.test(tLow);
      const isRunway = /runway|airfield|bieg|bihn|biar/.test(tLow);
      const isSam = /sa-|sam|radar|zsu|shilka|buk|osa|tor/.test(tLow);

      ctx.save();
      ctx.translate(cx, cy);
      if (isShip) {
        ctx.fillStyle = warmFill;
        ctx.beginPath();
        ctx.moveTo(sz * 0.65, 0); ctx.lineTo(sz * 2.0, -sz * 0.26); ctx.lineTo(sz * 2.0, sz * 0.26); ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-sz * 0.85, 0); ctx.lineTo(-sz * 0.55, -sz * 0.16); ctx.lineTo(sz * 0.72, -sz * 0.16); ctx.lineTo(sz * 0.78, sz * 0.16); ctx.lineTo(-sz * 0.55, sz * 0.16); ctx.closePath();
        ctx.fill();
        ctx.fillStyle = hotFill;
        ctx.fillRect(-sz * 0.25, -sz * 0.12, sz * 0.55, sz * 0.24);
        ctx.beginPath(); ctx.arc(sz * 0.12, 0, Math.max(3, sz * 0.11), 0, Math.PI * 2); ctx.fill();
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
        ctx.beginPath(); ctx.arc(0, -sz * 0.08, Math.max(3, sz * 0.20), 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(sz * 0.18, -sz * 0.14, sz * 0.22, sz * 0.28);
      } else {
        ctx.fillStyle = warmFill;
        ctx.fillRect(-sz * 0.52, -sz * 0.22, sz * 1.04, sz * 0.44);
        ctx.fillStyle = hotFill;
        ctx.fillRect(-sz * 0.22, -sz * 0.12, sz * 0.44, sz * 0.24);
      }
      ctx.restore();

      const laserBlink = st.laserOn && Math.floor(c.now / 260) % 2 === 0;
      ctx.strokeStyle = st.laserOn && this.colour ? (laserBlink ? '#ff4d42' : '#ffd24a') : reticleCol;
      ctx.lineWidth = st.laserOn ? 2.6 : 2;
      const gx = sz * 0.85, gy = sz * 0.58;
      ctx.strokeRect(cx - gx, cy - gy, gx * 2, gy * 2);
      if (st.laserOn) {
        ctx.fillStyle = this.colour ? '#ff4d42' : hotFill;
        ctx.beginPath(); ctx.arc(cx, cy, 3.5, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Stabilized FLIR crosshairs
    ctx.strokeStyle = reticleCol;
    ctx.lineWidth = 2;
    line(ctx, cx - 64, cy, cx - 16, cy);
    line(ctx, cx + 16, cy, cx + 64, cy);
    line(ctx, cx, cy - 64, cx, cy - 16);
    line(ctx, cx, cy + 16, cx, cy + 64);

    // Gimbal azimuth/elevation indicator (top-right inside aperture)
    const bx = x0 + w - 34, by = y0 + 44, br = 20;
    ctx.strokeStyle = reticleCol;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(bx - br, by - br, br * 2, br * 2);
    line(ctx, bx - br, by, bx + br, by);
    line(ctx, bx, by - br, bx, by + br);
    const dotX = bx + clamp((st?.azDeg ?? 0) / 120, -0.9, 0.9) * br;
    const dotY = by - clamp((st?.elDeg ?? 0) / 90, -0.9, 0.9) * br;
    ctx.fillStyle = hotFill;
    ctx.beginPath(); ctx.arc(dotX, dotY, 3, 0, Math.PI * 2); ctx.fill();

    // Target track & LASING overlay inside top FLIR zone
    if (st) {
      font(ctx, 15, 'bold');
      ctx.fillStyle = whot ? this.ink() : '#061c0c';
      if (st.targetName) {
        text(ctx, `TRK: ${st.targetName.slice(0, 20)}`, x0 + 8, y0 + 20, 'left');
        text(ctx, `RNG ${(st.slantRangeM / NM).toFixed(1)} NM`, x0 + 8, y0 + 40, 'left');
      } else {
        text(ctx, 'WSO SCAN · PRESS E / CUE', cx, cy + 78);
      }
      if (st.laserOn) {
        const blink = Math.floor(c.now / 260) % 2 === 0;
        if (blink) boxedText(ctx, 'LASING 1688', x0 + 68, y0 + h - 18, 'center', 3, whot ? '#031208' : '#72c98e', reticleCol);
      } else if (st.weaponLock.cueText) {
        text(ctx, st.weaponLock.cueText.slice(0, 30), x0 + 8, y0 + h - 14, 'left');
      }
    }
    ctx.restore();

    ctx.strokeStyle = this.ink(0.6);
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, w, h);

    ctx.fillStyle = this.ink();
    font(ctx, 16, 'bold');
    text(ctx, `WSO FLIR · ${st ? st.podName : 'TIALD'}`, x0, 48, 'left');
    text(ctx, `${whot ? 'WHOT' : 'BHOT'} · ${st ? st.mode : 'STBY'}`, x0 + w, 48, 'right');

    // ---- Bottom ~36%: Live Stores & F-111 MER Rack Strip ----
    const sy0 = y0 + h + 10;
    const sh = S - sy0 - 44;
    ctx.fillStyle = '#030d07';
    ctx.fillRect(x0, sy0, w, sh);
    ctx.strokeStyle = this.ink(0.55);
    ctx.lineWidth = 1.8;
    ctx.strokeRect(x0, sy0, w, sh);

    const armWord = b?.armed ? 'ARM' : 'SAFE';
    const bayWord = b && (b.bayDoor > 0.05 || b.bayCommand === 'open') ? 'BAY OPEN' : 'BAY AUTO';
    const modeWord = (b?.masterMode ?? 'nav').toUpperCase();
    font(ctx, 14, 'bold');
    ctx.fillStyle = this.ink();
    text(ctx, `STORES · ${modeWord} · ${armWord}`, x0 + 8, sy0 + 17, 'left');
    text(ctx, bayWord, x0 + w - 8, sy0 + 17, 'right');
    ctx.strokeStyle = this.ink(0.32);
    line(ctx, x0 + 6, sy0 + 28, x0 + w - 6, sy0 + 28);

    const items = b?.storesSummary ?? [];
    if (items.length === 0) {
      font(ctx, 16, 'bold');
      ctx.fillStyle = this.ink(0.65);
      text(ctx, 'CLEAN / WINCHESTER', x0 + w / 2, sy0 + sh * 0.62);
    } else {
      // Draw up to 4 bold weapon/pod chips across the top row of the Stores Strip
      const shown = items.slice(0, 4);
      const colW = (w - 16) / shown.length;
      shown.forEach((it, idx) => {
        const bx1 = x0 + 8 + idx * colW;
        const bw = colW - 6;
        const by1 = sy0 + 34;
        const bh = 38;
        if (it.selected) {
          ctx.fillStyle = this.ink();
          ctx.fillRect(bx1, by1, bw, bh);
          ctx.fillStyle = '#031107';
        } else {
          ctx.strokeStyle = this.ink(0.45);
          ctx.lineWidth = 1.4;
          ctx.strokeRect(bx1, by1, bw, bh);
          ctx.fillStyle = this.ink();
        }
        font(ctx, 13, 'bold');
        text(ctx, it.shortTag, bx1 + bw / 2, by1 + 13);
        font(ctx, 15, 'bold');
        text(ctx, it.kind === 'pod' ? 'POD' : `×${it.count}`, bx1 + bw / 2, by1 + 29);
      });

      // Bottom sub-row: live per-pylon F-111 MER rack breakdown (e.g. L-OUT 6/6 | L-IN 6/6 | R-IN 6/6 | R-OUT 6/6)
      const mers = b?.merPylons ?? [];
      if (mers.length > 0) {
        const mw = (w - 16) / mers.length;
        mers.forEach((mp, idx) => {
          const mx = x0 + 8 + idx * mw + mw / 2;
          font(ctx, 12, 'bold');
          ctx.fillStyle = this.ink(0.75);
          text(ctx, mp.label, mx, sy0 + 86);
          font(ctx, 15, 'bold');
          ctx.fillStyle = this.ink();
          text(ctx, `${mp.count}/${mp.maxCount}`, mx, sy0 + 104);
        });
      } else {
        font(ctx, 14, 'bold');
        ctx.fillStyle = this.ink(0.8);
        const bayCount = items.reduce((acc, it) => acc + it.inBay, 0);
        const subLine = b?.bomb
          ? `RIPPLE ${b.rippleWords}  FUZE ${b.fuze.toUpperCase()}  BAY ${bayCount}`
          : bayCount > 0
            ? `INTERNAL BAY STORES: ${bayCount}`
            : `INTERNAL BAY: AUX FUEL (+2.2T)`;
        text(ctx, subLine, x0 + w / 2, sy0 + 96);
      }
    }
  }

  /**
   * 1986 Stores Management System (SMS) Page (OSB 8):
   * Planform wing + internal weapons bay diagram, live MER/station counts, Master Arm / Fuze / Ripple,
   * Chaff/Flare counters, and live battle-damage `INOP` / `BAY JAM` / `WPN BUS` alerts.
   */
  private drawSms(c: CockpitContext): void {
    const ctx = this.ctx;
    const S = this.size;
    const b = c.bomber;
    const dmg = c.weaponDamage;
    const colGrn = this.colour ? '#52ff86' : CRT_GREEN;
    const colAmb = this.colour ? '#ffc845' : CRT_GREEN;
    const colRed = this.colour ? '#ff4842' : CRT_GREEN;
    const colCyn = this.colour ? '#4ce8ff' : CRT_GREEN;
    const flash = Math.floor(c.now / 260) % 2 === 0;

    // Header bar
    font(ctx, 18, 'bold');
    ctx.fillStyle = b?.armed ? colRed : colGrn;
    text(ctx, `SMS · ${b?.armed ? 'ARMED' : 'SAFE'}`, 62, 52, 'left');
    ctx.fillStyle = colCyn;
    text(ctx, `MODE ${(b?.masterMode ?? 'nav').toUpperCase()}`, S - 64, 52, 'right');

    if (dmg?.fireControlInop && flash) {
      font(ctx, 15, 'bold');
      ctx.fillStyle = colRed;
      boxedText(ctx, 'WPN BUS FAIL', S / 2, 76, 'center', 4, '#020406', colRed);
    }

    // Swept-delta planform silhouette (centered around cx, cy)
    const cx = S / 2;
    const cy = 198;
    ctx.strokeStyle = this.ink(0.42);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 110);       // nose
    ctx.lineTo(cx + 18, cy - 62);
    ctx.lineTo(cx + 22, cy - 16);
    ctx.lineTo(cx + 150, cy + 48);  // right wingtip
    ctx.lineTo(cx + 150, cy + 72);
    ctx.lineTo(cx + 26, cy + 68);
    ctx.lineTo(cx + 20, cy + 106);
    ctx.lineTo(cx - 20, cy + 106);
    ctx.lineTo(cx - 26, cy + 68);
    ctx.lineTo(cx - 150, cy + 72);  // left wingtip
    ctx.lineTo(cx - 150, cy + 48);
    ctx.lineTo(cx - 22, cy - 16);
    ctx.lineTo(cx - 18, cy - 62);
    ctx.closePath();
    ctx.stroke();

    // Internal Weapons Bay box (centerline)
    const items = b?.storesSummary ?? [];
    const bayItems = items.filter((it) => it.inBay > 0);
    const bayCount = bayItems.reduce((acc, it) => acc + it.inBay, 0);
    const baySelected = bayItems.some((it) => it.selected);
    const bayOpen = Boolean(b && (b.bayDoor > 0.08 || b.bayCommand === 'open'));
    const bayJam = Boolean(dmg?.bayJammed);
    const bayCol = bayJam ? colRed : baySelected ? colAmb : bayOpen ? colGrn : this.ink(0.75);
    ctx.fillStyle = '#03080d';
    ctx.fillRect(cx - 34, cy - 38, 68, 86);
    ctx.strokeStyle = bayCol;
    ctx.lineWidth = baySelected || bayJam ? 2.6 : 1.8;
    ctx.strokeRect(cx - 34, cy - 38, 68, 86);
    font(ctx, 12, 'bold');
    ctx.fillStyle = bayCol;
    text(ctx, bayJam ? 'BAY JAM' : bayOpen ? 'BAY OPEN' : 'C-BAY', cx, cy - 22);
    if (bayCount > 0) {
      const lead = bayItems[0]!;
      font(ctx, 13, 'bold');
      text(ctx, lead.shortTag.slice(0, 8), cx, cy + 2);
      font(ctx, 16, 'bold');
      text(ctx, `×${bayCount}`, cx, cy + 24);
    } else {
      const cap = c.fuelCapacityKg ?? c.spec.mass.fuelCapacityKg;
      const hasAux = cap > c.spec.mass.fuelCapacityKg + 500;
      font(ctx, 12, 'bold');
      ctx.fillStyle = this.ink(0.6);
      text(ctx, hasAux ? 'AUX FUEL' : 'EMPTY', cx, cy + 8);
      if (hasAux) text(ctx, '+2.2T', cx, cy + 25);
    }
    if (bayJam) {
      ctx.strokeStyle = colRed;
      ctx.lineWidth = 2;
      line(ctx, cx - 32, cy - 36, cx + 32, cy + 46);
      line(ctx, cx - 32, cy + 46, cx + 32, cy - 36);
    }

    // 4 Wing Pylon Stations (L-OUT, L-IN, R-IN, R-OUT)
    const inop = new Set((dmg?.inopStations ?? []).map((id) => id.toLowerCase()));
    const mers = b?.merPylons ?? [];
    const extItems = items.filter((it) => it.count > it.inBay);
    const pylonDefs = [
      { label: 'L-OUT', keys: ['wing-l-outer', 'l-out', 'left-outer', 'pylon-l-outer'], px: cx - 122, py: cy + 68 },
      { label: 'L-IN', keys: ['wing-l-inner', 'l-in', 'left-inner', 'pylon-l-inner'], px: cx - 64, py: cy + 68 },
      { label: 'R-IN', keys: ['wing-r-inner', 'r-in', 'right-inner', 'pylon-r-inner'], px: cx + 64, py: cy + 68 },
      { label: 'R-OUT', keys: ['wing-r-outer', 'r-out', 'right-outer', 'pylon-r-outer'], px: cx + 122, py: cy + 68 },
    ];
    pylonDefs.forEach((pd, idx) => {
      const mer = mers.find((m) => m.label.toUpperCase() === pd.label) ?? mers[idx];
      const isInop = pd.keys.some((k) => inop.has(k)) || [...inop].some((id) => id.includes(pd.label.toLowerCase()));
      const fallbackItem = mers.length === 0 ? extItems[idx % Math.max(1, extItems.length)] : undefined;
      const countText = isInop
        ? 'INOP'
        : mer
          ? `${mer.count}/${mer.maxCount}`
          : fallbackItem
            ? (fallbackItem.kind === 'pod' ? 'POD' : `×${fallbackItem.count - fallbackItem.inBay}`)
            : '---';
      const active = Boolean(mer && mer.count > 0 && b?.agMissile?.id === 'agm-65d') || Boolean(fallbackItem?.selected);
      const col = isInop ? colRed : active ? colAmb : (mer && mer.count > 0) || fallbackItem ? colGrn : this.ink(0.42);
      const bw = 54;
      const bh = 44;
      ctx.fillStyle = '#03080d';
      ctx.fillRect(pd.px - bw / 2, pd.py, bw, bh);
      ctx.strokeStyle = col;
      ctx.lineWidth = active || isInop ? 2.4 : 1.5;
      ctx.strokeRect(pd.px - bw / 2, pd.py, bw, bh);
      font(ctx, 11, 'bold');
      ctx.fillStyle = col;
      text(ctx, pd.label, pd.px, pd.py + 14);
      font(ctx, 14, 'bold');
      text(ctx, countText, pd.px, pd.py + 32);
    });

    // Bottom selected store + release + CMDS panel
    const botY = 336;
    ctx.strokeStyle = this.ink(0.45);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(58, botY, S - 116, S - botY - 46);
    const selName = b?.trigger === 'ground'
      ? (b.agMissile ? `${b.agMissile.name} (${b.agMissile.count})` : b.bomb ? `${b.bomb.name} (${b.bomb.count})` : 'NO A/G STORE')
      : (b?.aaTarget?.weaponName ? `${b.aaTarget.weaponName} (${b.aaTarget.weaponCount})` : 'NO A/A STORE');
    font(ctx, 15, 'bold');
    ctx.fillStyle = colAmb;
    text(ctx, `SEL: ${selName.slice(0, 28)}`, S / 2, botY + 24);
    font(ctx, 14, 'bold');
    ctx.fillStyle = colGrn;
    const fuzeTxt = b ? `FUZE ${b.fuze.toUpperCase()}` : 'FUZE INST';
    const riplTxt = b ? `RIPL ${b.rippleWords}${b.ripple > 1 ? ` @${b.rippleIntervalS}s` : ''}` : 'RIPL SGL';
    text(ctx, `${fuzeTxt}  ·  ${riplTxt}`, S / 2, botY + 52);
    const chf = c.countermeasures?.chaff ?? 0;
    const flr = c.countermeasures?.flare ?? 0;
    ctx.fillStyle = chf === 0 || flr === 0 ? colAmb : colCyn;
    text(ctx, `CHAFF ${chf}   ·   FLARE ${flr}`, S / 2, botY + 80);
    if (c.gunSight?.hasGun) {
      ctx.fillStyle = dmg?.gunInop ? colRed : colGrn;
      text(ctx, dmg?.gunInop ? 'GUN INOP' : `GUN ${c.gunSight.rounds}/${c.gunSight.maxRounds} RDS`, S / 2, botY + 104);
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
