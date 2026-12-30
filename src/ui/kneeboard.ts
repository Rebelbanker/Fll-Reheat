import {
  DEG,
  computeBingoJokerKg,
  dryCruiseKgPerM,
  type AiRunwayRef,
  type AircraftSpec,
  type PackageTotSnapshot,
  type Vec3,
} from '../sim';
import type { CommsLogEntry } from './crewComms';
import type { HudFlashKind } from './hud';

// 1986 RAF Laminated Flight Card / Kneeboard (toggleable non-pausing side card):
//  - NAV / TOT: Planned route legs, Bullseye anchor & live ownship Bullseye, package callsigns & TOT status.
//  - DIVERT & FUEL: Fuel on board, endurance/bingo estimate, nearest operational NATO strips with feasibility.
//  - COMMS & BDA: Reverse-chronological log of recent radio calls & combat BDA/damage events.

export type KneeboardTab = 'nav' | 'divert' | 'comms';

export interface KneeboardLogItem {
  timeS: number;
  tag: string;
  tone: 'ics' | 'awacs' | 'flight' | 'atc' | 'bda' | 'damage' | 'nav' | 'weather';
  text: string;
}

export interface KneeboardState {
  simTimeS: number;
  pos: Vec3;
  fuelKg: number;
  fuelCapKg: number;
  storesDragM2: number;
  spec: AircraftSpec;
  missionTitle: string;
  callsign: string;
  bullseye: { name: string; x: number; y: number };
  waypoints: ReadonlyArray<{ code: string; label?: string; kind?: string; x: number; y: number }>;
  activeWaypointIdx: number;
  packageTot: PackageTotSnapshot | null;
  packageCallsigns: ReadonlyArray<{ role: string; callsign: string; aircraft: string }>;
  runways: ReadonlyArray<AiRunwayRef>;
  homeAirfieldId: string;
}

const NM_M = 1852;
const MAX_LOG = 24;

function fmtMissionTime(s: number): string {
  const sec = Math.max(0, Math.floor(s));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `T+${mm}:${ss}`;
}

function fmtSignedSec(s: number): string {
  const abs = Math.round(Math.abs(s));
  const sign = s >= 0 ? '-' : '+';
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

function bearingDist(from: { x: number; y: number }, to: { x: number; y: number }): { brg: string; nm: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const brgDeg = Math.round(((Math.atan2(dx, dy) / DEG) + 360) % 360) % 360;
  return { brg: String(brgDeg).padStart(3, '0'), nm: Math.hypot(dx, dy) / NM_M };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class Kneeboard {
  readonly root: HTMLDivElement;
  private tab: KneeboardTab = 'nav';
  private nvis = false;
  private lastDrawMs = -1e9;
  private readonly logs: KneeboardLogItem[] = [];
  private readonly tabBtns = new Map<KneeboardTab, HTMLButtonElement>();
  private readonly bodyEl: HTMLDivElement;
  private readonly headerMetaEl: HTMLDivElement;
  private lastState: KneeboardState | null = null;
  onVisibilityChange?: (visible: boolean) => void;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.id = 'raf-kneeboard';
    this.root.hidden = true;
    this.root.style.cssText = [
      'position:fixed;left:16px;top:56px;width:min(372px,90vw);max-height:74vh;z-index:22;',
      'display:none;flex-direction:column;border-radius:8px;overflow:hidden;',
      'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;',
      'box-shadow:0 14px 36px rgba(0,0,0,0.68);backdrop-filter:blur(6px);',
      'pointer-events:auto;user-select:text;',
    ].join('');

    // Prevent map/cockpit camera drags or wheel zoom when interacting with the kneeboard card.
    for (const evName of ['pointerdown', 'pointerup', 'click', 'wheel', 'dblclick'] as const) {
      this.root.addEventListener(evName, (e) => e.stopPropagation());
    }

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 11px;border-bottom:1px solid rgba(255,255,255,0.14);';
    const titleWrap = document.createElement('div');
    titleWrap.innerHTML = `<div style="font-size:10px;letter-spacing:0.14em;opacity:0.75;font-weight:700;">RAF FLIGHT CARD · 1986</div>`;
    this.headerMetaEl = document.createElement('div');
    this.headerMetaEl.style.cssText = 'font-size:12px;font-weight:800;letter-spacing:0.04em;';
    titleWrap.append(this.headerMetaEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'CLOSE (?)';
    closeBtn.style.cssText = 'all:unset;cursor:pointer;font-size:10px;font-weight:700;padding:3px 7px;border-radius:4px;border:1px solid currentColor;opacity:0.8;';
    closeBtn.addEventListener('click', () => this.hide());
    head.append(titleWrap, closeBtn);

    const tabBar = document.createElement('div');
    tabBar.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid rgba(255,255,255,0.12);';
    const defs: ReadonlyArray<{ id: KneeboardTab; label: string }> = [
      { id: 'nav', label: 'NAV / TOT' },
      { id: 'divert', label: 'DIVERT' },
      { id: 'comms', label: 'COMMS / BDA' },
    ];
    for (const d of defs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = d.label;
      btn.style.cssText = 'all:unset;cursor:pointer;text-align:center;padding:6px 4px;font-size:10.5px;font-weight:800;letter-spacing:0.06em;border-bottom:2px solid transparent;';
      btn.addEventListener('click', () => {
        this.tab = d.id;
        this.syncTabStyles();
        this.renderNow();
      });
      this.tabBtns.set(d.id, btn);
      tabBar.append(btn);
    }

    this.bodyEl = document.createElement('div');
    this.bodyEl.style.cssText = 'padding:9px 11px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;line-height:1.4;';

    this.root.append(head, tabBar, this.bodyEl);
    parent.append(this.root);
    this.applyTheme();
    this.syncTabStyles();
  }

  get visible(): boolean {
    return !this.root.hidden;
  }

  show(): void {
    if (!this.root.hidden) return;
    this.root.hidden = false;
    this.root.style.display = 'flex';
    this.onVisibilityChange?.(true);
    this.renderNow();
  }

  hide(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.root.style.display = 'none';
    this.onVisibilityChange?.(false);
  }

  toggle(): boolean {
    if (this.visible) this.hide();
    else this.show();
    return this.visible;
  }

  setNvis(on: boolean): void {
    if (this.nvis === on) return;
    this.nvis = on;
    this.applyTheme();
    this.syncTabStyles();
    if (this.visible) this.renderNow();
  }

  pushComms(entry: CommsLogEntry): void {
    this.pushLog({
      timeS: entry.timeS,
      tag: entry.callsign,
      tone: entry.urgent ? 'damage' : entry.channel,
      text: entry.text,
    });
  }

  pushHudEvent(timeS: number, kind: HudFlashKind, text: string): void {
    if (kind === 'action') return;
    const tag = kind === 'bda' ? 'BDA' : kind === 'damage' ? 'DMG' : kind === 'weather' ? 'WX' : kind === 'prompt' ? 'TASK' : 'NAV';
    const tone: KneeboardLogItem['tone'] = kind === 'prompt' ? 'nav' : kind;
    this.pushLog({ timeS, tag, tone, text });
  }

  clearLogs(): void {
    this.logs.length = 0;
    if (this.visible && this.tab === 'comms') this.renderNow();
  }

  private pushLog(item: KneeboardLogItem): void {
    const prev = this.logs[0];
    if (prev && prev.tag === item.tag && prev.text === item.text && Math.abs(item.timeS - prev.timeS) < 2) return;
    this.logs.unshift(item);
    if (this.logs.length > MAX_LOG) this.logs.length = MAX_LOG;
    if (this.visible && this.tab === 'comms') this.renderNow();
  }

  update(state: KneeboardState, nowMs: number): void {
    this.lastState = state;
    if (!this.visible) return;
    if (nowMs - this.lastDrawMs < 480) return;
    this.lastDrawMs = nowMs;
    this.renderNow();
  }

  private applyTheme(): void {
    if (this.nvis) {
      this.root.style.background = 'rgba(5,18,10,0.92)';
      this.root.style.border = '1px solid rgba(90,255,140,0.45)';
      this.root.style.color = '#9effbe';
    } else {
      this.root.style.background = 'rgba(13,20,28,0.93)';
      this.root.style.border = '1px solid rgba(176,204,224,0.34)';
      this.root.style.color = '#e6eef4';
    }
  }

  private syncTabStyles(): void {
    const accent = this.nvis ? '#6dff9b' : '#ffd24a';
    for (const [id, btn] of this.tabBtns) {
      const on = id === this.tab;
      btn.style.color = on ? accent : 'inherit';
      btn.style.opacity = on ? '1' : '0.62';
      btn.style.borderBottomColor = on ? accent : 'transparent';
      btn.style.background = on ? 'rgba(255,255,255,0.06)' : 'transparent';
    }
  }

  private renderNow(): void {
    const st = this.lastState;
    if (!st) {
      this.headerMetaEl.textContent = 'STANDBY';
      this.bodyEl.innerHTML = '<div style="opacity:0.7;">Flight data initialising…</div>';
      return;
    }
    this.headerMetaEl.textContent = `${st.callsign} · ${st.spec.name}`;
    if (this.tab === 'nav') this.renderNav(st);
    else if (this.tab === 'divert') this.renderDivert(st);
    else this.renderComms();
  }

  private renderNav(st: KneeboardState): void {
    const be = bearingDist(st.bullseye, st.pos);
    const mutColor = this.nvis ? '#67c888' : '#8fb0c4';
    const hiColor = this.nvis ? '#7dff9a' : '#ffd24a';
    const rows = st.waypoints.map((wp, idx) => {
      const prev = idx > 0 ? st.waypoints[idx - 1]! : st.pos;
      const leg = bearingDist(prev, wp);
      const fromMe = bearingDist(st.pos, wp);
      const active = idx === st.activeWaypointIdx;
      return `<tr style="${active ? `background:rgba(255,210,74,0.14);color:${hiColor};font-weight:700;` : ''}">
        <td style="padding:3px 4px;">${active ? '▸ ' : ''}${esc(wp.code)}</td>
        <td style="padding:3px 4px;">${esc((wp.label ?? '').slice(0, 14))}</td>
        <td style="padding:3px 4px;text-align:right;">${leg.brg}°</td>
        <td style="padding:3px 4px;text-align:right;">${fromMe.nm.toFixed(1)}</td>
      </tr>`;
    }).join('');

    const pkgRows = st.packageCallsigns.length > 0
      ? st.packageCallsigns.map((p) => `<div style="display:flex;justify-content:space-between;"><span>${esc(p.role)} · <b>${esc(p.callsign)}</b></span><span style="color:${mutColor};">${esc(p.aircraft)}</span></div>`).join('')
      : `<div style="color:${mutColor};">Single-ship / Free Flight</div>`;

    const totHtml = st.packageTot
      ? `<div style="padding:5px 7px;border-radius:5px;background:rgba(255,255,255,0.05);display:flex;justify-content:space-between;">
          <span>PKG ${st.packageTot.packageNumber} TOT</span>
          <b style="color:${hiColor};">${fmtSignedSec(st.packageTot.timeToTotS)} · REQ ${st.packageTot.requiredSpeedKt} KT</b>
        </div>`
      : '';

    this.bodyEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:8px;border-bottom:1px dashed rgba(255,255,255,0.16);padding-bottom:5px;">
        <span style="font-weight:700;">${esc(st.missionTitle)}</span>
        <span style="color:${hiColor};white-space:nowrap;">BE ${be.brg}/${Math.round(be.nm)}</span>
      </div>
      ${totHtml}
      <div>
        <div style="font-size:10px;letter-spacing:0.1em;color:${mutColor};margin-bottom:3px;">ROUTE LEGS (BRG / REM NM)</div>
        ${rows.length > 0
          ? `<table style="width:100%;border-collapse:collapse;font-size:11px;">
              <thead><tr style="color:${mutColor};font-size:9.5px;border-bottom:1px solid rgba(255,255,255,0.14);">
                <th style="text-align:left;padding:2px 4px;">WPT</th>
                <th style="text-align:left;padding:2px 4px;">NAME</th>
                <th style="text-align:right;padding:2px 4px;">LEG</th>
                <th style="text-align:right;padding:2px 4px;">RNG</th>
              </tr></thead>
              <tbody>${rows}</tbody>
            </table>`
          : `<div style="color:${mutColor};">No route waypoints programmed.</div>`}
      </div>
      <div style="border-top:1px dashed rgba(255,255,255,0.16);padding-top:5px;">
        <div style="font-size:10px;letter-spacing:0.1em;color:${mutColor};margin-bottom:3px;">FLIGHT &amp; PACKAGE FREQ CARD</div>
        <div style="display:flex;flex-direction:column;gap:2px;font-size:11px;">
          ${pkgRows}
          <div style="display:flex;justify-content:space-between;"><span>AWACS / GCI</span><span style="color:${mutColor};">MAGIC 01 / LOKI</span></div>
          <div style="display:flex;justify-content:space-between;"><span>BULLSEYE</span><span style="color:${mutColor};">${esc(st.bullseye.name)}</span></div>
        </div>
      </div>
    `;
  }

  private renderDivert(st: KneeboardState): void {
    const mutColor = this.nvis ? '#67c888' : '#8fb0c4';
    const okColor = this.nvis ? '#7dff9a' : '#52ff86';
    const warnColor = this.nvis ? '#d9ff70' : '#ffd24a';
    const badColor = '#ff6b5e';

    const est = computeBingoJokerKg(st.spec, st.pos, st.fuelKg, st.fuelCapKg, st.storesDragM2, st.runways, st.homeAirfieldId);
    const totalMassKg = st.spec.mass.emptyKg + st.spec.mass.crewKg + Math.max(0, st.fuelKg);
    const kgPerM = dryCruiseKgPerM(st.spec, totalMassKg, st.storesDragM2);
    const reserveKg = Math.max(450, Math.max(st.spec.mass.fuelCapacityKg, st.fuelCapKg) * 0.065);

    const friendly = st.runways
      .filter((r) => r.operational && r.faction === 'nato')
      .map((r) => {
        const [e0, e1] = r.runway.ends;
        const mid = { x: 0.5 * (e0.xM + e1.xM), y: 0.5 * (e0.yM + e1.yM) };
        const bd = bearingDist(st.pos, mid);
        const reqKg = Math.hypot(mid.x - st.pos.x, mid.y - st.pos.y) * kgPerM + reserveKg;
        const marginKg = st.fuelKg - reqKg;
        return { r, bd, reqKg, marginKg, rwyId: `${e0.id}/${e1.id}` };
      })
      .sort((a, b) => a.bd.nm - b.bd.nm)
      .slice(0, 6);

    const rows = friendly.map(({ r, bd, reqKg, marginKg, rwyId }) => {
      const status = marginKg >= 400 ? 'OK' : marginKg >= 0 ? 'TIGHT' : 'LOW';
      const col = status === 'OK' ? okColor : status === 'TIGHT' ? warnColor : badColor;
      const isHome = r.airfieldId === st.homeAirfieldId;
      return `<tr>
        <td style="padding:3px 4px;"><b>${esc(r.airfieldId)}</b>${isHome ? ' ★' : ''}<div style="font-size:9.5px;color:${mutColor};">RWY ${esc(rwyId)}</div></td>
        <td style="padding:3px 4px;text-align:right;">${bd.brg}°</td>
        <td style="padding:3px 4px;text-align:right;">${bd.nm.toFixed(1)}</td>
        <td style="padding:3px 4px;text-align:right;">${Math.round(reqKg).toLocaleString('en-US')}</td>
        <td style="padding:3px 4px;text-align:right;font-weight:800;color:${col};">${status}</td>
      </tr>`;
    }).join('');

    this.bodyEl.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
        <div style="padding:5px 7px;border-radius:5px;background:rgba(255,255,255,0.05);">
          <div style="font-size:9.5px;color:${mutColor};">ON BOARD</div>
          <div style="font-size:13px;font-weight:800;">${Math.round(st.fuelKg).toLocaleString('en-US')} kg</div>
        </div>
        <div style="padding:5px 7px;border-radius:5px;background:rgba(255,255,255,0.05);">
          <div style="font-size:9.5px;color:${mutColor};">JOKER</div>
          <div style="font-size:13px;font-weight:800;color:${warnColor};">${Math.round(est.jokerKg).toLocaleString('en-US')}</div>
        </div>
        <div style="padding:5px 7px;border-radius:5px;background:rgba(255,255,255,0.05);">
          <div style="font-size:9.5px;color:${mutColor};">BINGO</div>
          <div style="font-size:13px;font-weight:800;color:${est.mustDivert ? badColor : okColor};">${Math.round(est.bingoKg).toLocaleString('en-US')}</div>
        </div>
      </div>
      ${est.mustDivert && est.diversion ? `<div style="padding:5px 8px;border-radius:5px;background:rgba(255,91,91,0.16);border:1px solid rgba(255,91,91,0.5);color:#ffb4a8;font-weight:700;">RECOMMEND DIVERT → ${esc(est.diversion.airfieldId)} (${esc(est.diversion.name)})</div>` : ''}
      <div>
        <div style="font-size:10px;letter-spacing:0.1em;color:${mutColor};margin-bottom:3px;">OPERATIONAL NATO AIRFIELDS</div>
        <table style="width:100%;border-collapse:collapse;font-size:11px;">
          <thead><tr style="color:${mutColor};font-size:9.5px;border-bottom:1px solid rgba(255,255,255,0.14);">
            <th style="text-align:left;padding:2px 4px;">FIELD</th>
            <th style="text-align:right;padding:2px 4px;">BRG</th>
            <th style="text-align:right;padding:2px 4px;">NM</th>
            <th style="text-align:right;padding:2px 4px;">REQ kg</th>
            <th style="text-align:right;padding:2px 4px;">FUEL</th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="5" style="padding:6px;color:${mutColor};">No friendly runways available.</td></tr>`}</tbody>
        </table>
      </div>
    `;
  }

  private renderComms(): void {
    const mutColor = this.nvis ? '#67c888' : '#8fb0c4';
    if (this.logs.length === 0) {
      this.bodyEl.innerHTML = `<div style="color:${mutColor};padding:8px 0;">No radio calls or combat events logged yet.</div>`;
      return;
    }
    const toneColor: Record<KneeboardLogItem['tone'], string> = {
      ics: this.nvis ? '#7dff9a' : '#6ef08d',
      awacs: this.nvis ? '#9effbe' : '#66d0ff',
      flight: this.nvis ? '#d9ff70' : '#ffd65c',
      atc: this.nvis ? '#9effbe' : '#9ac4e2',
      bda: this.nvis ? '#7dff9a' : '#52ff86',
      damage: '#ff6b5e',
      weather: '#ffb84d',
      nav: this.nvis ? '#9effbe' : '#66d0ff',
    };
    this.bodyEl.innerHTML = this.logs.map((it) => {
      const col = toneColor[it.tone];
      return `<div style="padding:4px 6px;border-radius:4px;background:rgba(255,255,255,0.04);border-left:2.5px solid ${col};">
        <div style="display:flex;justify-content:space-between;font-size:10px;margin-bottom:1px;">
          <b style="color:${col};">${esc(it.tag)}</b>
          <span style="color:${mutColor};">${fmtMissionTime(it.timeS)}</span>
        </div>
        <div style="font-size:11px;">${esc(it.text)}</div>
      </div>`;
    }).join('');
  }
}
