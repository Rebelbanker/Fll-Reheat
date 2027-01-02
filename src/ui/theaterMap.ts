import { beaufortOf, describeSea } from '../render/seaField';
import { surfaceWindOf } from '../render/seaWind';
import { airfields } from '../data/airfields';
import {
  theaterPackById,
  type AwacsOrbitPlan, type GeneratedMission, type TheaterPackId,
} from '../campaign/engine';
import type { QraAlertSnapshot } from '../sim/combat/qraDirector';
import type { WorldMapVectors } from '../world/loadWorld';
import {
  FogOfWarTracker,
  type FogContactInput,
  type FogSnapshot,
  type FogContactState,
} from '../mission/fogOfWar';
import { bearingDegBetween, type PlannedWaypoint } from '../mission/routePlan';
import type { AirborneRadar, CombatTarget, GroundTarget, RwrSystem, SimState, WeatherSystem } from '../sim';
import { SOVIET_VESSEL_SPECS, isCivilShip, isIdleBridge, isSilentSam, samReachM, samSpecOf } from '../sim';
import {
  type MapViewport, THEATER_BOUNDS, DEFAULT_VIEWPORT, zoomViewport, centerViewportOn, fitViewportToWaypoints, theaterBoundsForPack, NM_M,
  panViewportByPixels, canvasToWorld, clampViewport, DEFAULT_MAP_LAYERS, MAJOR_AIRFIELDS,
} from './mapViewport';
import { drawBaseTheater } from './baseMap';
import {
  drawWeatherOverlay, drawFogOfWarOverlay, drawSensorRims, drawPlannedRoute, drawAwacsOrbit, drawQraBadge, drawChartChrome,
} from './strategicMap';

// Moved to their own files; still offered here for the code that asks this file for them.
export {
  THEATER_BOUNDS, theaterBoundsForPack, type MapViewport, DEFAULT_VIEWPORT, type MapLayerOptions, DEFAULT_MAP_LAYERS,
  type StrategicMapOptions, worldToCanvas, canvasToWorld, clampViewport, centerViewportOn, panViewportByPixels, zoomViewport,
  fitViewportToWaypoints,
} from './mapViewport';
export { drawBaseTheater } from './baseMap';
export { drawCampaignStrategicMap } from './strategicMap';

export interface TheaterMapRenderOptions {
  state: SimState;
  simTimeS?: number;
  groundAt: (x: number, y: number) => number;
  radar: AirborneRadar;
  rwr: RwrSystem;
  groundTargets: ReadonlyArray<GroundTarget>;
  airTargets?: ReadonlyArray<CombatTarget>;
  designatedGroundUid: string | null;
  mission?: GeneratedMission | null;
  routeWaypoints?: ReadonlyArray<PlannedWaypoint>;
  weather?: WeatherSystem | null;
  /** Optional active NATO airfield IDs (defaults to all airfields when omitted). */
  friendlyAirfieldIds?: ReadonlySet<string>;
  /** When true (Full Realism / Paper Chart mode), locks Fog of War ON so the pilot cannot toggle full intel. */
  fogOfWar?: boolean;
  /** Live NATO GCI site IDs (`'H-1'`, `'H-3'`) still operational for Fog-of-War & GCI coverage rings. */
  activeGciIds?: ReadonlySet<string>;
  /** Require authoritative radar/RWR/IADS/AWACS detections & LOS visual rather than geometric map X-ray. */
  authoritativeSensors?: boolean;
  /** Hostile air IDs held on live `NatoIads` / `AwacsController` tracks. */
  iadsAirIds?: ReadonlySet<string>;
  /** Hostile aircraft given away by their condensation trails to the player or another NATO crew. */
  trailAirIds?: ReadonlySet<string>;
  /** Effective daylight/twilight visual radius around the player jet (m). */
  playerVisualRadiusM?: number;
  /** Terrain height lookup for line-of-sight masking on player visual detection. */
  envLos?: { heightAt(x: number, y: number): number } | null;
  /** Optional campaign-reactive AWACS stations (`MAGIC 01` & `MAINSTAY 1`). */
  awacsOrbits?: { nato?: AwacsOrbitPlan | null; soviet?: AwacsOrbitPlan | null };
  /** Live IADS-driven QRA parked/scrambling/airborne status badges by airfield. */
  qraAlerts?: ReadonlyArray<QraAlertSnapshot>;
}

export class TheaterMap {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly infoEl: HTMLDivElement;
  private readonly cursorEl: HTMLDivElement;
  private readonly zoomBadgeEl: HTMLSpanElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly fogBtn: HTMLButtonElement;
  private readonly wxBtn: HTMLButtonElement;
  private readonly samBtn: HTMLButtonElement;
  private readonly coneBtn: HTMLButtonElement;
  private readonly fogTracker = new FogOfWarTracker();

  visible = false;
  private bounds: MapViewport = { ...THEATER_BOUNDS };
  private packId: TheaterPackId = 'iceland-1986';
  private mapVectors: WorldMapVectors | null = null;
  private readonly titleSpan: HTMLElement;
  private viewport: MapViewport = { ...DEFAULT_VIEWPORT };
  private readonly MAP_W = 1020;
  private readonly MAP_H = 520;
  private readonly ASPECT = 1020 / 520;

  private followJet = false;
  private fogEnabled = true;
  private fogLocked = false;
  private showWeather = true;
  private showSams = true;
  private showCones = true;

  private panning = false;
  private panStartPx = { x: 0, y: 0 };
  private panStartVp: MapViewport = { ...DEFAULT_VIEWPORT };
  private hoverWorld: { x: number; y: number } | null = null;
  private lastOpts: TheaterMapRenderOptions | null = null;
  private lastFogSnap: FogSnapshot | null = null;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;inset:0;z-index:20;display:none;place-items:center;background:rgba(4,10,16,0.82);backdrop-filter:blur(4px);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
    const box = document.createElement('div');
    box.style.cssText =
      'width:min(95vw,1080px);background:#09131c;border:1px solid rgba(124,196,255,0.38);border-radius:10px;padding:11px 14px;box-shadow:0 22px 54px rgba(0,0,0,0.72);color:#d7e8f5;';

    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:7px;font-size:12.5px;letter-spacing:0.06em;';
    const titleSpan = document.createElement('strong');
    titleSpan.textContent = 'ICELAND TACTICAL THEATER CHART · GIUK GAP (1986)';
    this.titleSpan = titleSpan;
    const hintSpan = document.createElement('span');
    hintSpan.style.cssText = 'color:#8aa8bd;font-size:11px;';
    hintSpan.textContent = 'Drag to Pan · Wheel / +− to Zoom · F Follow Jet · Shift+M or Esc Close';
    hdr.append(titleSpan, hintSpan);

    // Interactive Map Toolbar (Pan/Zoom/Follow + Fog-of-War & Layer Toggles)
    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px;';

    const mkBtn = (text: string, title: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.title = title;
      b.style.cssText =
        'cursor:pointer;padding:4px 9px;border-radius:6px;font:600 11px ui-monospace,SFMono-Regular,Menlo,monospace;color:#cfe2ee;background:rgba(255,255,255,0.05);border:1px solid rgba(124,196,255,0.28);transition:background 0.1s,border-color 0.1s;';
      b.addEventListener('click', onClick);
      return b;
    };

    this.followBtn = mkBtn('🎯 Follow Jet', 'Keep chart centered on your aircraft (F)', () => {
      this.followJet = !this.followJet;
      if (this.followJet && this.lastOpts) {
        const p = this.lastOpts.state.pos;
        if (this.viewport.xMax - this.viewport.xMin > (this.bounds.xMax - this.bounds.xMin) * 0.5) {
          this.viewport = zoomViewport(this.viewport, 0.42, p.x, p.y, this.ASPECT, this.bounds);
        }
        this.viewport = centerViewportOn(this.viewport, p.x, p.y, this.ASPECT, this.bounds);
      }
      this.syncToolbar();
      this.rerenderLast();
    });

    const fullBtn = mkBtn('Theater 1×', 'Reset to full theater chart (R)', () => {
      this.followJet = false;
      this.viewport = { ...this.bounds };
      this.syncToolbar();
      this.rerenderLast();
    });

    const fitBtn = mkBtn('Fit Route', 'Frame your planned route & current jet position', () => {
      this.followJet = false;
      const pts: Array<{ x: number; y: number }> = [];
      if (this.lastOpts?.routeWaypoints?.length) {
        for (const w of this.lastOpts.routeWaypoints) pts.push({ x: w.x, y: w.y });
      } else if (this.lastOpts?.mission) {
        const homeAf = airfields().find((a) => a.id === this.lastOpts!.mission!.homeAirfield);
        pts.push({ x: homeAf?.x ?? 0, y: homeAf?.y ?? 0 }, { x: this.lastOpts.mission.ipX, y: this.lastOpts.mission.ipY }, { x: this.lastOpts.mission.targetX, y: this.lastOpts.mission.targetY });
      }
      if (this.lastOpts) pts.push({ x: this.lastOpts.state.pos.x, y: this.lastOpts.state.pos.y });
      this.viewport = pts.length >= 2 ? fitViewportToWaypoints(pts, this.ASPECT, this.bounds) : { ...this.bounds };
      this.syncToolbar();
      this.rerenderLast();
    });

    const zoomInBtn = mkBtn('+', 'Zoom in (+)', () => this.zoomBy(0.68));
    const zoomOutBtn = mkBtn('−', 'Zoom out (-)', () => this.zoomBy(1.45));

    this.fogBtn = mkBtn('☁ Fog of War: ON', 'Toggle realistic NATO radar/GCI/AWACS Fog of War & Last-Known-Position contacts', () => {
      if (this.fogLocked) return;
      this.fogEnabled = !this.fogEnabled;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.wxBtn = mkBtn('Weather', 'Toggle synoptic weather radar overlay', () => {
      this.showWeather = !this.showWeather;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.samBtn = mkBtn('SAM Rings', 'Toggle detected SAM threat rings', () => {
      this.showSams = !this.showSams;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.coneBtn = mkBtn('Radar Cones', 'Toggle NATO GCI/AWACS/ownship radar coverage rims', () => {
      this.showCones = !this.showCones;
      this.syncToolbar();
      this.rerenderLast();
    });

    this.zoomBadgeEl = document.createElement('span');
    this.zoomBadgeEl.style.cssText = 'margin-left:auto;font-size:11px;color:#8ad4ff;font-weight:700;';
    this.zoomBadgeEl.textContent = 'ZOOM 1.0×';

    const closeBtn = mkBtn('× Close', 'Close Theater Map (Esc / Shift+M)', () => this.hide());
    toolbar.append(
      this.followBtn, fullBtn, fitBtn, zoomInBtn, zoomOutBtn,
      this.fogBtn, this.wxBtn, this.samBtn, this.coneBtn,
      this.zoomBadgeEl, closeBtn,
    );

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.MAP_W;
    this.canvas.height = this.MAP_H;
    this.canvas.style.cssText =
      'width:100%;height:auto;display:block;border-radius:6px;background:#071828;border:1px solid rgba(124,196,255,0.22);cursor:grab;touch-action:none;';
    this.ctx = this.canvas.getContext('2d')!;

    this.cursorEl = document.createElement('div');
    this.cursorEl.style.cssText =
      'margin-top:6px;padding:4px 8px;border-radius:5px;background:rgba(124,196,255,0.08);border:1px solid rgba(124,196,255,0.16);font-size:11px;color:#a9d5ee;min-height:17px;';
    this.cursorEl.textContent = 'Hover chart for LAT/LON, BRAA from your jet, terrain elevation & NATO radar coverage status · Drag to pan · Wheel to zoom';

    this.infoEl = document.createElement('div');
    this.infoEl.style.cssText = 'margin-top:6px;font-size:11.5px;color:#9fc0d4;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;';

    box.append(hdr, toolbar, this.canvas, this.cursorEl, this.infoEl);
    this.root.append(box);
    parent.append(this.root);

    this.bindInteractions();
    this.syncToolbar();
  }

  /** Switch active theater pack bounds, map vectors, and chart title. */
  setPack(packId: TheaterPackId, mapVectors?: WorldMapVectors | null): void {
    this.packId = packId;
    this.bounds = theaterBoundsForPack(packId);
    this.mapVectors = mapVectors ?? null;
    this.viewport = { ...this.bounds };
    const pack = theaterPackById(packId);
    this.titleSpan.textContent = `${pack.words.chartTitle.toUpperCase()} (${pack.start.year})`;
    this.syncToolbar();
  }

  /** Reset sortie exploration & Last-Known-Position contact memory (call on sortie restart). */
  resetFog(): void {
    this.fogTracker.reset();
    this.lastFogSnap = null;
  }

  /** Lightweight ~1 Hz background Fog-of-War update while the map overlay is closed so flight corridors & LKP contacts stay tracked. */
  updateFogOnly(opts: TheaterMapRenderOptions): void {
    this.lastOpts = opts;
    this.computeFog(opts);
  }

  /** The hostile units and aircraft the player's sensors hold, as of the last update. */
  heldContacts(): ReadonlyArray<FogContactState> { return this.lastFogSnap?.visibleContacts ?? []; }

  private computeFog(opts: TheaterMapRenderOptions): {
    fogSnap: FogSnapshot;
    contacts: FogContactInput[];
    groundById: Map<string, GroundTarget>;
    friendlyAfs: Array<{ id: string; x: number; y: number }>;
  } {
    const p = opts.state.pos;
    const allAfs = airfields();
    const friendlyAfs: Array<{ id: string; x: number; y: number }> = [];
    for (const a of allAfs) {
      if (!opts.friendlyAirfieldIds || opts.friendlyAirfieldIds.has(a.id)) {
        friendlyAfs.push({ id: a.id, x: a.x, y: a.y });
      }
    }

    const contacts: FogContactInput[] = [];
    const groundById = new Map<string, GroundTarget>();
    for (const g of opts.groundTargets) {
      if (g.destroyed || g.type.scoring || isIdleBridge(g)) continue;
      groundById.set(g.uid, g);
      const isNato = g.type.faction === 'nato';
      const vessel = SOVIET_VESSEL_SPECS[g.type.id];
      const samRangeM = vessel && !isNato ? (vessel.aaArmament.primarySam?.maxRangeM ?? 0) : isNato ? (samSpecOf(g.type.id)?.maxRangeM ?? 0) : isSilentSam(g.type.id) ? 0 : samReachM(g.type.id);
      const kind: FogContactInput['kind'] =
        g.type.kind === 'ship' ? 'ship' : g.type.kind === 'sam' ? 'sam' : g.type.kind === 'radar' ? 'radar' : 'ground';
      contacts.push({
        id: g.uid,
        kind,
        name: g.type.name,
        x: g.pos.x,
        y: g.pos.y,
        z: g.pos.z + Math.max(4, g.type.sizeM[2]),
        team: isNato ? 'blue' : 'red',
        samRangeM: samRangeM > 0 ? samRangeM : undefined,
      });
    }

    const friendlyAir: Array<{ id: string; name: string; x: number; y: number; z?: number; isAwacs?: boolean }> = [];
    for (const a of opts.airTargets ?? []) {
      if (a.down) continue;
      const hdgA = Math.atan2(a.entity.vel.x, a.entity.vel.y);
      contacts.push({
        id: a.id,
        kind: 'air',
        name: a.data.name,
        x: a.entity.pos.x,
        y: a.entity.pos.y,
        z: a.entity.pos.z,
        headingRad: hdgA,
        team: a.team === 'blue' ? 'blue' : 'red',
      });
      if (a.team === 'blue') {
        friendlyAir.push({
          id: a.id,
          name: a.data.name,
          x: a.entity.pos.x,
          y: a.entity.pos.y,
          z: a.entity.pos.z,
          isAwacs: /e-3|awacs|magic/i.test(a.data.name),
        });
      }
    }

    const radarContactIds = new Set<string>(opts.radar.contacts.map((c) => c.id));
    const rwrThreatIds = new Set<string>(opts.rwr.threats.map((th) => th.id));
    const radarRangeM = opts.radar.mode !== 'OFF' ? opts.radar.rangeNm * NM_M : 0;

    const fogSnap = this.fogTracker.update({
      simTimeS: opts.simTimeS ?? opts.state.time,
      playerX: p.x,
      playerY: p.y,
      playerZ: p.z,
      playerHeadingRad: opts.state.data.heading,
      playerRadarRangeM: radarRangeM,
      playerRadarMode: opts.radar.mode,
      radarContactIds,
      rwrThreatIds,
      friendlyAircraft: friendlyAir,
      friendlyAirfields: friendlyAfs,
      activeGciIds: opts.activeGciIds,
      contacts,
      authoritativeSensors: opts.authoritativeSensors,
      iadsAirIds: opts.iadsAirIds,
      trailAirIds: opts.trailAirIds,
      playerVisualRadiusM: opts.playerVisualRadiusM,
      envLos: opts.envLos,
    });
    this.lastFogSnap = fogSnap;
    return { fogSnap, contacts, groundById, friendlyAfs };
  }

  /** Expose current viewport for unit tests / telemetry inspection. */
  getViewport(): MapViewport {
    return { ...this.viewport };
  }

  private stylePill(btn: HTMLButtonElement, on: boolean, accent = '#7dff8e'): void {
    btn.style.borderColor = on ? accent : 'rgba(124,196,255,0.26)';
    btn.style.background = on ? 'rgba(125,255,142,0.16)' : 'rgba(255,255,255,0.04)';
    btn.style.color = on ? '#eefef2' : '#9fb8c8';
  }

  private syncToolbar(): void {
    this.stylePill(this.followBtn, this.followJet, '#7cc4ff');
    this.followBtn.textContent = this.followJet ? '🎯 Follow Jet: ON' : '🎯 Follow Jet';
    const fogActive = this.fogLocked || this.fogEnabled;
    this.stylePill(this.fogBtn, fogActive, '#ffd24a');
    this.fogBtn.textContent = this.fogLocked ? '☁ Fog of War: LOCKED' : fogActive ? '☁ Fog of War: ON' : '☁ Fog of War: OFF';
    this.fogBtn.style.opacity = this.fogLocked ? '0.85' : '1';
    this.stylePill(this.wxBtn, this.showWeather, '#7cc4ff');
    this.stylePill(this.samBtn, this.showSams, '#ff7b6b');
    this.stylePill(this.coneBtn, this.showCones, '#7dff8e');
    const zoomScale = (this.bounds.xMax - this.bounds.xMin) / Math.max(1, this.viewport.xMax - this.viewport.xMin);
    this.zoomBadgeEl.textContent = `ZOOM ${zoomScale.toFixed(1)}×`;
  }

  private zoomBy(factor: number, anchor?: { x: number; y: number }): void {
    const ax = anchor ? anchor.x : (this.viewport.xMin + this.viewport.xMax) * 0.5;
    const ay = anchor ? anchor.y : (this.viewport.yMin + this.viewport.yMax) * 0.5;
    this.viewport = zoomViewport(this.viewport, factor, ax, ay, this.ASPECT, this.bounds);
    if (this.followJet && this.lastOpts) {
      this.viewport = centerViewportOn(this.viewport, this.lastOpts.state.pos.x, this.lastOpts.state.pos.y, this.ASPECT, this.bounds);
    }
    this.syncToolbar();
    this.rerenderLast();
  }

  private rerenderLast(): void {
    if (this.visible && this.lastOpts) this.render(this.lastOpts);
  }

  private bindInteractions(): void {
    const toCanvasPx = (ev: MouseEvent | PointerEvent | WheelEvent): { px: number; py: number } => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        px: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * this.MAP_W,
        py: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * this.MAP_H,
      };
    };

    this.canvas.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const { px, py } = toCanvasPx(ev);
      this.panning = true;
      this.panStartPx = { x: px, y: py };
      this.panStartVp = { ...this.viewport };
      this.canvas.style.cursor = 'grabbing';
      this.canvas.setPointerCapture(ev.pointerId);
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      const { px, py } = toCanvasPx(ev);
      if (this.panning) {
        const dxPx = px - this.panStartPx.x;
        const dyPx = py - this.panStartPx.y;
        if (Math.hypot(dxPx, dyPx) > 3) this.followJet = false;
        this.viewport = panViewportByPixels(this.panStartVp, dxPx, dyPx, this.MAP_W, this.MAP_H, this.ASPECT, this.bounds);
        this.syncToolbar();
        this.rerenderLast();
      }
      this.hoverWorld = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.updateCursorTelemetry();
    });

    const endPan = (ev: PointerEvent) => {
      if (!this.panning) return;
      this.panning = false;
      this.canvas.style.cursor = 'grab';
      try { this.canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    };
    this.canvas.addEventListener('pointerup', endPan);
    this.canvas.addEventListener('pointercancel', endPan);
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverWorld = null;
    });

    this.canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const { px, py } = toCanvasPx(ev);
      const anchor = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.zoomBy(ev.deltaY < 0 ? 0.80 : 1.25, anchor);
    }, { passive: false });

    this.canvas.addEventListener('dblclick', (ev) => {
      const { px, py } = toCanvasPx(ev);
      const anchor = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.followJet = false;
      this.viewport = zoomViewport(this.viewport, 0.58, anchor.x, anchor.y, this.ASPECT, this.bounds);
      this.viewport = centerViewportOn(this.viewport, anchor.x, anchor.y, this.ASPECT, this.bounds);
      this.syncToolbar();
      this.rerenderLast();
    });

    // Keyboard pan & zoom shortcuts while the Tactical Map overlay is open
    window.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      const panStep = (this.viewport.xMax - this.viewport.xMin) * 0.14;
      if (e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault(); e.stopPropagation();
        this.zoomBy(0.75);
      } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault(); e.stopPropagation();
        this.zoomBy(1.33);
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault(); e.stopPropagation();
        this.followJet = false;
        const dx = e.code === 'ArrowRight' ? panStep : e.code === 'ArrowLeft' ? -panStep : 0;
        const dy = e.code === 'ArrowUp' ? panStep : e.code === 'ArrowDown' ? -panStep : 0;
        this.viewport = clampViewport(
          { xMin: this.viewport.xMin + dx, xMax: this.viewport.xMax + dx, yMin: this.viewport.yMin + dy, yMax: this.viewport.yMax + dy },
          this.ASPECT,
          this.bounds,
        );
        this.syncToolbar();
        this.rerenderLast();
      } else if (e.code === 'KeyF' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        this.followBtn.click();
      } else if (e.code === 'KeyR' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        this.followJet = false;
        this.viewport = { ...this.bounds };
        this.syncToolbar();
        this.rerenderLast();
      }
    }, true);
  }

  private updateCursorTelemetry(): void {
    if (!this.hoverWorld || !this.lastOpts) return;
    const { x, y } = this.hoverWorld;
    const p = this.lastOpts.state.pos;
    const pack = theaterPackById(this.packId);
    const mPerLon = 111_320 * Math.cos((pack.originLat * Math.PI) / 180);
    const eastNm = Math.round(x / NM_M);
    const northNm = Math.round(y / NM_M);
    const latN = (pack.originLat + y / 111_132).toFixed(2);
    const lonDeg = pack.originLon + x / mPerLon;
    const lonTxt = lonDeg < 0 ? `${Math.abs(lonDeg).toFixed(2)}°W` : `${lonDeg.toFixed(2)}°E`;
    const brgFromJet = bearingDegBetween(p.x, p.y, x, y);
    const distFromJetNm = Math.round(Math.hypot(x - p.x, y - p.y) / NM_M);
    const elevFt = Math.round(Math.max(0, this.lastOpts.groundAt(x, y)) / 0.3048);
    const elevTxt = elevFt > 10 ? `ELEV ${elevFt.toLocaleString('en-US')} ft` : 'OPEN SEA';
    const fogActive = this.fogLocked || this.fogEnabled;
    let fogTxt = '';
    if (fogActive && this.lastFogSnap) {
      const tier = this.fogTracker.classifyPoint(x, y, this.lastFogSnap.circles, this.lastFogSnap.radarCone);
      fogTxt = tier === 'live'
        ? ' · 🟢 LIVE RADAR COVERAGE'
        : tier === 'explored'
          ? ' · 🟡 RECON CORRIDOR (STALE)'
          : ' · ☁ FOG OF WAR (NO COVERAGE)';
    }
    this.cursorEl.textContent =
      `${latN}°N ${lonTxt} (${eastNm >= 0 ? `${eastNm}E` : `${-eastNm}W`}, ${northNm >= 0 ? `${northNm}N` : `${-northNm}S`} NM) · FROM JET: ${String(brgFromJet).padStart(3, '0')}° / ${distFromJetNm} NM · ${elevTxt}${fogTxt}`;
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.root.style.display = this.visible ? 'grid' : 'none';
    if (this.visible) this.syncToolbar();
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  render(opts: TheaterMapRenderOptions): void {
    this.lastOpts = opts;
    if (Boolean(opts.fogOfWar) !== this.fogLocked) {
      this.fogLocked = Boolean(opts.fogOfWar);
      if (this.fogLocked) this.fogEnabled = true;
      this.syncToolbar();
    }
    if (!this.visible) return;

    const p = opts.state.pos;
    if (this.followJet) {
      this.viewport = centerViewportOn(this.viewport, p.x, p.y, this.ASPECT, this.bounds);
    }

    const ctx = this.ctx;
    const W = this.MAP_W;
    const H = this.MAP_H;
    const vp = this.viewport;
    const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
    const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
    const pxPerM = W / (vp.xMax - vp.xMin);

    ctx.clearRect(0, 0, W, H);
    drawBaseTheater(ctx, W, H, vp, { ...DEFAULT_MAP_LAYERS, weather: this.showWeather }, opts.groundAt, this.bounds, this.packId, this.mapVectors);
    if (this.showWeather && opts.weather?.weatherMap) {
      drawWeatherOverlay(ctx, W, H, vp, opts.weather.weatherMap, opts.weather.mapDrift[0], opts.weather.mapDrift[1]);
    }

    // Icelandic airfields
    const allAfs = airfields();
    ctx.font = '10px ui-monospace, monospace';
    for (const a of allAfs) {
      const isFriendly = !opts.friendlyAirfieldIds || opts.friendlyAirfieldIds.has(a.id);
      const ax = pxOf(a.x);
      const ay = pyOf(a.y);
      const major = MAJOR_AIRFIELDS.has(a.id);
      ctx.fillStyle = isFriendly
        ? (major ? '#6be0ff' : 'rgba(107,224,255,0.45)')
        : '#ff645c';
      ctx.beginPath(); ctx.arc(ax, ay, major ? 3.6 : 2.1, 0, Math.PI * 2); ctx.fill();
      if (major) ctx.fillText(a.id, ax + 5, ay + 3);
    }

    const { fogSnap, contacts, groundById } = this.computeFog(opts);

    const fogActive = this.fogLocked || this.fogEnabled;

    // Render Fog of War veil (or sensor cones alone when Fog of War is toggled OFF)
    if (fogActive) {
      drawFogOfWarOverlay(ctx, W, H, vp, fogSnap.circles, fogSnap.radarCone, fogSnap.explored, {
        veilAlpha: 0.72,
        drawCones: this.showCones,
      });
    } else if (this.showCones) {
      drawSensorRims(ctx, W, H, vp, fogSnap.circles, fogSnap.radarCone);
    }

    // Custom planned route (or fallback BIKF -> IP -> TARGET) — always drawn clearly over fog
    if (opts.routeWaypoints && opts.routeWaypoints.length > 0) {
      drawPlannedRoute(ctx, W, H, vp, opts.routeWaypoints, { interactive: false });
    } else if (opts.mission) {
      const homeAf = allAfs.find((a) => a.id === opts.mission!.homeAirfield);
      const bx = pxOf(homeAf?.x ?? 0), by = pyOf(homeAf?.y ?? 0);
      const ix = pxOf(opts.mission.ipX), iy = pyOf(opts.mission.ipY);
      const tx = pxOf(opts.mission.targetX), ty = pyOf(opts.mission.targetY);
      ctx.save();
      ctx.strokeStyle = 'rgba(125,255,142,0.78)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ix, iy); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#ffd24a';
      ctx.strokeRect(tx - 9, ty - 9, 18, 18);
      ctx.fillStyle = '#ffd24a';
      ctx.fillText(`TGT: ${opts.mission.kind}`, tx + 11, ty + 3);
      ctx.restore();
    }

    // Secondary Target diamond & dashed alternate vector on in-flight Shift+M tactical map
    if (opts.mission?.secondaryTarget && opts.mission.kind !== 'EVACUATION') {
      const sec = opts.mission.secondaryTarget;
      const tx = pxOf(opts.mission.targetX), ty = pyOf(opts.mission.targetY);
      const sx = pxOf(sec.x), sy = pyOf(sec.y);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 184, 77, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffb84d';
      ctx.beginPath();
      ctx.moveTo(sx, sy - 5.5);
      ctx.lineTo(sx + 5.5, sy);
      ctx.lineTo(sx, sy + 5.5);
      ctx.lineTo(sx - 5.5, sy);
      ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillStyle = '#ffcf7d';
      const shortSec = sec.name.split(' — ')[0]!.replace(/\s*\([^)]*\)$/, '').slice(0, 24);
      ctx.fillText(`2ND: ${shortSec}`, sx + 8, sy + 3);
      ctx.restore();
    }

    // Contacts to render: Fog-filtered live + LKP contacts when Fog is ON, or full live picture when Fog is OFF
    const renderList = fogActive
      ? fogSnap.visibleContacts
      : contacts.map((c) => ({
          ...c,
          visibility: 'live' as const,
          source: (c.team === 'blue' ? 'friendly' : 'radar') as 'friendly' | 'radar',
          ageS: 0,
          alpha: 1,
        }));

    for (const c of renderList) {
      const cx = pxOf(c.x);
      const cy = pyOf(c.y);
      if (cx < -120 || cx > W + 120 || cy < -120 || cy > H + 120) continue;
      const isBlue = c.team === 'blue';
      const isLkp = c.visibility === 'lkp';
      const des = c.id === opts.designatedGroundUid;

      ctx.save();
      ctx.globalAlpha = c.alpha;

      // SAM threat ring
      if (this.showSams && c.samRangeM && c.samRangeM > 0) {
        ctx.strokeStyle = isBlue
          ? 'rgba(94,212,255,0.34)'
          : isLkp
            ? 'rgba(255,176,72,0.28)'
            : 'rgba(255,82,82,0.38)';
        ctx.lineWidth = isLkp ? 1 : 1.2;
        if (isLkp) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(cx, cy, c.samRangeM * pxPerM, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (c.kind === 'air') {
        if (isLkp) {
          // Stale Last-Known-Position ghost diamond
          ctx.strokeStyle = '#ffb84d';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, cy - 5); ctx.lineTo(cx + 5, cy); ctx.lineTo(cx, cy + 5); ctx.lineTo(cx - 5, cy);
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle = '#ffd080';
          ctx.font = 'bold 9px ui-monospace, monospace';
          ctx.fillText(`? ${c.name.split(' ')[0]} (${Math.round(c.ageS)}s)`, cx + 7, cy + 3);
        } else {
          const col = isBlue ? '#59e0ff' : '#ff5c5c';
          if (c.headingRad !== undefined) {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.sin(c.headingRad) * 14, cy - Math.cos(c.headingRad) * 14);
            ctx.stroke();
          }
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(cx, cy, 3.4, 0, Math.PI * 2); ctx.fill();
          ctx.font = 'bold 9.5px ui-monospace, monospace';
          ctx.fillText(c.name.split(' ')[0] ?? c.id, cx + 6, cy + 3);
        }
      } else {
        if (isLkp) {
          ctx.strokeStyle = '#ff9f43';
          ctx.lineWidth = 1.3;
          ctx.strokeRect(cx - 4, cy - 4, 8, 8);
          ctx.fillStyle = '#ffc57a';
          ctx.font = '9px ui-monospace, monospace';
          ctx.fillText(`? LKP ${Math.round(c.ageS)}s`, cx + 7, cy + 3);
        } else {
          const held = groundById.get(c.id);
          const civil = held !== undefined && isCivilShip(held);
          ctx.fillStyle = des ? '#ffd24a' : isBlue ? '#5ed4ff' : civil ? '#d6e0e6' : c.kind === 'ship' ? '#ff8844' : '#ff5f57';
          ctx.fillRect(cx - 3.5, cy - 3.5, 7, 7);
          if (des) {
            ctx.strokeStyle = '#ffd24a';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(cx - 7.5, cy - 7.5, 15, 15);
          }
          if (pxPerM > 0.0022 || des || c.kind === 'ship') {
            ctx.fillStyle = des ? '#ffd24a' : isBlue ? '#8de5ff' : civil ? '#d6e0e6' : '#ffb199';
            ctx.font = '9px ui-monospace, monospace';
            const tag = c.source === 'rwr' ? `[RWR] ${c.name.slice(0, 14)}` : c.name.slice(0, 16);
            ctx.fillText(tag, cx + 7, cy + 3);
          }
        }
      }
      ctx.restore();
    }

    // Live RWR emitter bearing strobes from ownship (shows hostile radars lighting you up even deep inside Fog!)
    if (opts.awacsOrbits?.nato) {
      drawAwacsOrbit(ctx, opts.awacsOrbits.nato, pxOf, pyOf, pxPerM, 'blue');
    }
    if (opts.awacsOrbits?.soviet && (!fogActive || contacts.some((c) => c.team === 'red' && c.id && c.name.includes('A-50')))) {
      drawAwacsOrbit(ctx, opts.awacsOrbits.soviet, pxOf, pyOf, pxPerM, 'red');
    }
    if (opts.qraAlerts) {
      for (const qa of opts.qraAlerts) {
        if (qa.team === 'red' && fogActive) continue;
        const af = allAfs.find((a) => a.id === qa.airfieldId);
        if (!af) continue;
        const tag = qa.state === 'scrambling'
          ? `SCRAMBLE ${Math.ceil(qa.remainingS ?? 0)}s`
          : qa.state === 'airborne'
            ? 'QRA AIRBORNE'
            : `QRA ${qa.count}× ${qa.aircraftId.toUpperCase()}`;
        drawQraBadge(ctx, pxOf(af.x), pyOf(af.y), tag, qa.state, qa.team);
      }
    }
    const px = pxOf(p.x);
    const py = pyOf(p.y);
    const hdg = opts.state.data.heading;
    if (opts.rwr.threats.length > 0) {
      ctx.save();
      for (const th of opts.rwr.threats) {
        const brgRad = hdg + (th.relBearingDeg * Math.PI) / 180;
        const gMatch = groundById.get(th.id);
        const lenPx = gMatch
          ? Math.min(260, Math.hypot(pxOf(gMatch.pos.x) - px, pyOf(gMatch.pos.y) - py))
          : Math.min(220, Math.hypot(pxOf(th.pos.x) - px, pyOf(th.pos.y) - py));
        ctx.strokeStyle = th.level === 'launch'
          ? 'rgba(255, 64, 64, 0.88)'
          : th.level === 'lock'
            ? 'rgba(255, 138, 64, 0.72)'
            : 'rgba(255, 196, 78, 0.52)';
        ctx.lineWidth = th.level === 'launch' ? 1.9 : th.level === 'lock' ? 1.4 : 1.05;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.sin(brgRad) * lenPx, py - Math.cos(brgRad) * lenPx);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Player jet + heading vector
    ctx.save();
    ctx.strokeStyle = '#7dff8e';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.sin(hdg) * 24, py - Math.cos(hdg) * 24);
    ctx.stroke();
    ctx.fillStyle = '#7dff8e';
    ctx.beginPath(); ctx.arc(px, py, 4.8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#071828';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    drawChartChrome(ctx, W, H, vp);

    const eastNm = (p.x / NM_M).toFixed(0);
    const northNm = (p.y / NM_M).toFixed(0);
    const altFt = Math.round(p.z / 0.3048).toLocaleString('en-US');
    const wind = opts.weather ? surfaceWindOf(opts.weather)(p.x, p.y) : null;
    const windMs = wind ? Math.hypot(wind.east, wind.north) : 0;
    const wxWords = opts.weather ? ` · WX: ${opts.weather.localLabelAt(p.x, p.y)} · SEA: FORCE ${Math.round(beaufortOf(windMs))}, ${describeSea(windMs).toLowerCase()}` : '';
    const fogSummary = fogActive
      ? ` · PICTURE: ${fogSnap.liveHostileCount} LIVE / ${fogSnap.lkpHostileCount} LKP / ${fogSnap.hiddenHostileCount} UNSPOTTED`
      : ` · INTEL: ALL (${contacts.filter((c) => c.team === 'red').length} RED)`;
    this.infoEl.innerHTML =
      `<span>POS: ${eastNm} NM E, ${northNm} NM N · ALT ${altFt} ft · HDG ${String(Math.round(((hdg * 180) / Math.PI + 360) % 360)).padStart(3, '0')}°${wxWords}</span>` +
      `<span>${opts.mission ? opts.mission.title + ' · ' : ''}RDR ${opts.radar.mode} (${opts.radar.contacts.length}) · RWR ${opts.rwr.threats.length}${fogSummary}</span>`;

    if (this.hoverWorld) this.updateCursorTelemetry();
  }
}
