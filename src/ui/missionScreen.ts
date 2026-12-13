// The home screen: choose Campaign (Operation Northern Watch 1986 — dynamic Cold War Iceland campaign),
// Quick Start (free flight over Iceland) or Quick Start with Combat (one unsaved wartime sortie), pick your aircraft, and press Fly.
import {
  AIRCRAFT_CHOICES, AIRCRAFT_SKINS, FUEL_HINTS, MISSION_STORAGE_KEY, START_ALTITUDES_FT, START_PLACES, defaultChoice, describeChoice, loadoutLine, parseTargetChoice,
  realismForChoice, recommendedLoadoutForAircraft, sanitizeChoice, startSpeedKt, weatherCards,
  type FuelChoice, type LoadoutCard, type MissionChoice, type TargetCard,
} from '../mission/mission';
import type { GraphicsOverrides, GraphicsTier } from '../mission/graphics';
import { getCachedBenchmark, runHardwareBenchmark, type GpuBenchmarkResult } from '../render/hardwareBenchmark';
import { createGraphicsPanel } from './graphicsPanel';
import {
  ENEMY_SKILL_OPTIONS, FLIGHT_MODEL_OPTIONS, HUD_OPTIONS, REALISM_PRESETS, TARGETING_OPTIONS, VIEW_OPTIONS, WAYPOINT_OPTIONS,
  describeRealism, matchRealismPreset,
  type RealismOption, type RealismPresetId, type RealismSettings,
} from '../mission/realism';
import { airfieldById, airfields } from '../data/airfields';
import {
  DEV_CAMPAIGN_STAGES, advanceCampaignRest, advanceCampaignStandDown, buildStrategicForecast, buildTheaterAto,
  createCampaignAtStage, formatCampaignClock, friendlyNatoAirfields, frontDistanceToReykjavikKm, generateMissions,
  isQuickCombatMissionId, loadSavedCampaign, newCampaign, saveCampaign,
  type AirfieldStatus, type CampaignState, type GeneratedMission, type TurnDebrief,
} from '../campaign/engine';
import type { MissionFuelPlan } from '../campaign/fuelPlan';
import { buildOrderOfBattle } from '../campaign/oob';
import {
  cloneCampaignState, connectSaveDirectory, createCampaignSave, deleteBrowserSave, deleteDiskSave, disconnectSaveDir,
  exportSaveToFile, formatSaveTime, getConnectedSaveDir, listBrowserSaves, listDiskSaves, readUploadedSaveFiles,
  summarizeSave, supportsDirectorySync, upsertBrowserSave, writeDiskSave,
  type CampaignSaveFile, type DiskCampaignSave,
} from '../campaign/saves';
import { runwayFrame } from '../sim';
import { TIME_OF_DAY_PRESETS, clockText } from '../sim/timeOfDay';
import { createCombatPanel } from './combatQuickPanel';
import { MISSION_ART } from './missionArt';
import {
  DEFAULT_VIEWPORT, canvasToWorld, drawCampaignStrategicMap, fitViewportToWaypoints, panViewportByPixels, zoomViewport,
  type MapViewport,
} from './theaterMap';

/** What the screen needs to know about the loaded world: which start places have scenery. */
export interface WorldInfo {
  placeAvailable(placeId: string): boolean;
  airfieldAvailable?(airfieldId: string): boolean;
  groundAt?(x: number, y: number): number;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const facingWords = (deg: number): string => `facing ${COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]}`;

export interface MissionScreenOptions {
  initial: MissionChoice;
  worldReady: Promise<WorldInfo>;
  loadouts: LoadoutCard[];
  loadoutsFor?: (aircraftId: string) => LoadoutCard[];
  fuelEvaluator?: (
    aircraftId: string,
    loadoutId: string,
    mission: GeneratedMission,
    friendlyAirfields: readonly AirfieldStatus[],
  ) => MissionFuelPlan;
  targets: TargetCard[];
  targetName?: (id: string) => string | undefined;
}

type Child = Node | string | null | false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

export function loadSavedChoice(): MissionChoice {
  try {
    const raw = localStorage.getItem(MISSION_STORAGE_KEY);
    return sanitizeChoice(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultChoice();
  }
}

export function saveChoice(choice: MissionChoice): void {
  try {
    localStorage.setItem(MISSION_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    /* ignore storage errors */
  }
}

function thumb(key: string): HTMLElement {
  const art = MISSION_ART[key];
  const t = el('div', { class: `thumb ${key.slice(0, 1)}-${key.slice(2)}` });
  if (art) t.style.backgroundImage = `url(${art})`;
  return t;
}

interface Card<T extends string | number> {
  value: T;
  title: string;
  lines: string[];
  art?: string;
}

export interface MissionScreenResult extends MissionChoice {
  /** Combat quick start only: the player asked for the briefing room instead of flying straight away. */
  openBriefing?: boolean;
}

export function showMissionScreen(opts: MissionScreenOptions): Promise<MissionScreenResult> {
  const root = document.getElementById('mission') as HTMLElement;
  const choice = sanitizeChoice(opts.initial);
  if (!AIRCRAFT_CHOICES.some((a) => a.id === choice.aircraft)) choice.aircraft = AIRCRAFT_CHOICES[0]!.id;
  let world: WorldInfo | null = null;
  const refreshers: Array<() => void> = [];

  // Load existing dynamic campaign or create a fresh Day 1 Turn 1 theater state with random Icelandic weather!
  let campaign: CampaignState = loadSavedCampaign() ?? (() => {
    const fresh = newCampaign(choice.difficulty ?? 'normal', Math.floor(Math.random() * 900_000) + 1000);
    saveCampaign(fresh);
    return fresh;
  })();
  const wasCombat = isQuickCombatMissionId(choice.campaign);
  let mode: 'campaign' | 'quick' | 'combat' = choice.campaign || loadSavedCampaign() !== null ? 'campaign' : 'campaign';
  // If user explicitly opened Quick Start previously with no saved campaign, honour quick mode unless ?cmp= was set
  if (!choice.campaign && loadSavedCampaign() === null && opts.initial.target !== 'none') mode = 'quick';
  if (wasCombat) mode = 'combat';

  const loadoutsForAircraft = (acId: string): LoadoutCard[] => (opts.loadoutsFor ? opts.loadoutsFor(acId) : opts.loadouts);
  const aircraftNameOf = (acId: string): string => AIRCRAFT_CHOICES.find((a) => a.id === acId)?.name ?? acId;

  let cmpMissions: GeneratedMission[] = generateMissions(campaign);
  let pickedMissionId = (choice.campaign && cmpMissions.some((m) => m.id === choice.campaign))
    ? choice.campaign
    : (cmpMissions[0]?.id ?? '');
  const initMission = cmpMissions.find((m) => m.id === pickedMissionId) ?? cmpMissions[0];
  const initAcLoadouts = loadoutsForAircraft(choice.aircraft);
  let cmpLoadoutId = (choice.campaign && !wasCombat && initAcLoadouts.some((l) => l.id === choice.loadout && !l.comingIn))
    ? choice.loadout
    : initMission
      ? recommendedLoadoutForAircraft(initMission.kind, initMission.recommendedLoadout, initAcLoadouts)
      : (initAcLoadouts.find((l) => !l.comingIn)?.id ?? 'maritime-strike');
  let cmpStartMode: 'auto' | 'air' | 'ip' = choice.start === 'ip' ? 'ip' : choice.start === 'air' ? 'air' : 'auto';

  const group = <T extends string | number>(label: string, key: keyof MissionChoice, cards: Array<Card<T>>, cls: string): HTMLElement => {
    const wrap = el('div', { class: `group ${cls}`, role: 'radiogroup', 'aria-label': label });
    const buttons = new Map<T, HTMLButtonElement>();
    for (const c of cards) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        c.art ? thumb(c.art) : null,
        el('span', { class: 'ctitle' }, c.title),
        ...c.lines.map((l, i) => el('span', { class: i === 0 ? 'cline' : 'cline dim' }, l)));
      b.addEventListener('click', (ev) => {
        (choice[key] as T) = c.value as never;
        buildStartCards();
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      buttons.set(c.value, b);
      wrap.append(b);
    }
    refreshers.push(() => {
      for (const [v, b] of buttons) {
        const on = choice[key] === v;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      }
    });
    return wrap;
  };

  const section = (title: string, hint: string | null, ...body: Child[]): HTMLElement =>
    el('section', {}, el('h2', {}, title), hint ? el('p', { class: 'shint' }, hint) : null, ...body);

  // ---- Top Mode Switcher ----
  const modeCmpBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Campaign · Operation Northern Watch (1986)'),
    el('span', { class: 'cline' }, 'Dynamic Cold War campaign: 200 NM maritime recon, anti-ship strikes, Soviet landing on East Iceland, SEAD & ground war in your chosen aircraft.'));
  const modeQuickBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Quick Start / Free Flight'),
    el('span', { class: 'cline' }, 'Free flight and weapons range practice anywhere in Iceland.'));
  const modeCombatBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Quick Start · Combat'),
    el('span', { class: 'cline' }, 'One wartime sortie: Soviet fleet and East Iceland, NATO West. Pick a mission and loadout; nothing is saved.'));
  const modeBar = section('Mode', null, el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Game mode' }, modeCmpBtn, modeQuickBtn, modeCombatBtn));

  // ---- Dynamic Campaign Command Panel (Movable, Zoomable Strategic Chart + Fog of War) ----
  const CMP_MAP_W = 920;
  const CMP_MAP_H = 420;
  const CMP_MAP_ASPECT = CMP_MAP_W / CMP_MAP_H;
  const cmpMapCanvas = el('canvas', { width: String(CMP_MAP_W), height: String(CMP_MAP_H) }) as HTMLCanvasElement;
  cmpMapCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:10px;border:1px solid rgba(124,196,255,0.28);background:#071828;margin-bottom:10px;cursor:grab;touch-action:none;';
  let cmpMapVp: MapViewport = { ...DEFAULT_VIEWPORT };
  let cmpMapFog = true;
  let cmpMapPanning = false;
  let cmpPanStartPx = { x: 0, y: 0 };
  let cmpPanStartVp: MapViewport = { ...DEFAULT_VIEWPORT };
  let lastCmpDraw: { mission: GeneratedMission | null; fuel: MissionFuelPlan | null } = { mission: null, fuel: null };

  const redrawCmpMap = (): void => {
    drawCampaignStrategicMap(cmpMapCanvas, campaign, lastCmpDraw.mission, lastCmpDraw.fuel, {
      groundAt: world?.groundAt,
      viewport: cmpMapVp,
      fogOfWar: cmpMapFog,
    });
    const zoomX = (DEFAULT_VIEWPORT.xMax - DEFAULT_VIEWPORT.xMin) / Math.max(1, cmpMapVp.xMax - cmpMapVp.xMin);
    cmpMapZoomLbl.textContent = `ZOOM ${zoomX.toFixed(1)}×`;
    cmpMapFogBtn.classList.toggle('on', cmpMapFog);
    cmpMapFogBtn.textContent = cmpMapFog ? '☁ Fog of War: ON' : '☁ Fog of War: OFF';
  };
  const mkCmpMapPill = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = el('button', { type: 'button', class: 'mpill' }, label) as HTMLButtonElement;
    b.addEventListener('click', onClick);
    return b;
  };
  const cmpMapFogBtn = mkCmpMapPill('☁ Fog of War: ON', () => { cmpMapFog = !cmpMapFog; redrawCmpMap(); });
  const cmpMapFullBtn = mkCmpMapPill('Theater 1×', () => { cmpMapVp = { ...DEFAULT_VIEWPORT }; redrawCmpMap(); });
  const cmpMapFitBtn = mkCmpMapPill('Fit Mission', () => {
    const m = lastCmpDraw.mission;
    cmpMapVp = m
      ? fitViewportToWaypoints([{ x: 0, y: 0 }, { x: m.ipX, y: m.ipY }, { x: m.targetX, y: m.targetY }], CMP_MAP_ASPECT)
      : { ...DEFAULT_VIEWPORT };
    redrawCmpMap();
  });
  const cmpMapZoomIn = mkCmpMapPill('+', () => {
    const cx = (cmpMapVp.xMin + cmpMapVp.xMax) * 0.5;
    const cy = (cmpMapVp.yMin + cmpMapVp.yMax) * 0.5;
    cmpMapVp = zoomViewport(cmpMapVp, 0.68, cx, cy, CMP_MAP_ASPECT);
    redrawCmpMap();
  });
  const cmpMapZoomOut = mkCmpMapPill('−', () => {
    const cx = (cmpMapVp.xMin + cmpMapVp.xMax) * 0.5;
    const cy = (cmpMapVp.yMin + cmpMapVp.yMax) * 0.5;
    cmpMapVp = zoomViewport(cmpMapVp, 1.45, cx, cy, CMP_MAP_ASPECT);
    redrawCmpMap();
  });
  const cmpMapZoomLbl = el('span', { class: 'map-tb-lbl', style: 'margin-left:auto;' }, 'ZOOM 1.0×');
  const cmpMapBar = el('div', { class: 'map-toolbar', style: 'margin-bottom:6px;' },
    el('div', { class: 'map-tb-group' },
      el('span', { class: 'map-tb-lbl' }, 'CHART:'),
      cmpMapFullBtn, cmpMapFitBtn, cmpMapZoomIn, cmpMapZoomOut, cmpMapFogBtn),
    el('span', { class: 'wp-note', style: 'margin:0;' }, 'Drag to pan · Scroll wheel to zoom'),
    cmpMapZoomLbl);

  const cmpCanvasPx = (ev: MouseEvent | PointerEvent | WheelEvent) => {
    const rect = cmpMapCanvas.getBoundingClientRect();
    return {
      px: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * CMP_MAP_W,
      py: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * CMP_MAP_H,
    };
  };
  cmpMapCanvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const { px, py } = cmpCanvasPx(ev);
    cmpMapPanning = true;
    cmpPanStartPx = { x: px, y: py };
    cmpPanStartVp = { ...cmpMapVp };
    cmpMapCanvas.style.cursor = 'grabbing';
    cmpMapCanvas.setPointerCapture(ev.pointerId);
  });
  cmpMapCanvas.addEventListener('pointermove', (ev) => {
    if (!cmpMapPanning) return;
    const { px, py } = cmpCanvasPx(ev);
    cmpMapVp = panViewportByPixels(cmpPanStartVp, px - cmpPanStartPx.x, py - cmpPanStartPx.y, CMP_MAP_W, CMP_MAP_H, CMP_MAP_ASPECT);
    redrawCmpMap();
  });
  const endCmpPan = (ev: PointerEvent) => {
    if (!cmpMapPanning) return;
    cmpMapPanning = false;
    cmpMapCanvas.style.cursor = 'grab';
    try { cmpMapCanvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
  };
  cmpMapCanvas.addEventListener('pointerup', endCmpPan);
  cmpMapCanvas.addEventListener('pointercancel', endCmpPan);
  cmpMapCanvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const { px, py } = cmpCanvasPx(ev);
    const anchor = canvasToWorld(px, py, cmpMapVp, CMP_MAP_W, CMP_MAP_H);
    cmpMapVp = zoomViewport(cmpMapVp, ev.deltaY < 0 ? 0.80 : 1.25, anchor.x, anchor.y, CMP_MAP_ASPECT);
    redrawCmpMap();
  }, { passive: false });
  const cmpSf2Strip = el('div', { class: 'sf2-strip' });
  const cmpStatusBar = el('div', { class: 'card on' });
  const cmpAirfieldBar = el('div', { class: 'card' });
  const cmpOobBody = el('div', { class: 'oob-grid' });
  const cmpOobSummary = el('span', { class: 'cline dim' }, '');
  const cmpOobDrawer = el('details', { class: 'dev-drawer oob-drawer' },
    el('summary', {},
      el('span', {}, 'SACLANT Order of Battle · Live Soviet Forces, Losses & Locations'),
      cmpOobSummary),
    cmpOobBody);
  const cmpForecastPanel = el('div', { class: 'forecast-panel' });
  const cmpRosterBody = el('div', { style: 'padding:8px 12px 10px;' });
  const cmpRosterSummary = el('span', { class: 'cline dim' }, '');
  const cmpRosterDrawer = el('details', { class: 'dev-drawer oob-drawer' },
    el('summary', {},
      el('span', {}, 'RAF No. 617 Squadron Readiness · Flight Roster & HAS Maintenance'),
      cmpRosterSummary),
    cmpRosterBody);
  const cmpAtoBody = el('div', { class: 'oob-grid' });
  const cmpAtoSummary = el('span', { class: 'cline dim' }, '');
  const cmpAtoDrawer = el('details', { class: 'dev-drawer oob-drawer' },
    el('summary', {},
      el('span', {}, '3-Hour Theater ATO Schedule · NATO & Soviet Air Tasking + Ramp Targets'),
      cmpAtoSummary),
    cmpAtoBody);
  const cmpIntelBox = el('div', { class: 'card' });
  const cmpFuelBanner = el('div', { class: 'fuel-banner ok' });
  const newCmpBtn = el('button', { type: 'button', class: 'card' },
    el('span', { class: 'ctitle' }, 'Start New Campaign (Day 1 · 200 NM Fleet)'),
    el('span', { class: 'cline' }, 'Reset theater to Day 1 Turn 1 with Soviet Task Forces 200 NM east of Iceland.'));
  newCmpBtn.addEventListener('click', () => {
    campaign = newCampaign(realism.enemySkill, Math.floor(Date.now() % 100000));
    saveCampaign(campaign);
    cmpMissions = generateMissions(campaign);
    pickedMissionId = cmpMissions[0]?.id ?? '';
    rebuildCampaignLoadouts(true);
    setSaveStatus('Started a fresh Day 1 Turn 1 campaign. Your saved snapshots remain intact below.');
    refresh();
  });

  // ---- Developer Option: Jump to Any Campaign Stage ----
  const devGrid = el('div', { class: 'dev-grid' });
  for (const st of DEV_CAMPAIGN_STAGES) {
    const b = el('button', { type: 'button', class: 'card' },
      el('span', { class: 'ctitle' }, st.label),
      el('span', { class: 'cline' }, st.blurb));
    b.addEventListener('click', () => {
      campaign = createCampaignAtStage(st.id, realism.enemySkill, Math.floor(Date.now() % 100000));
      saveCampaign(campaign);
      cmpMissions = generateMissions(campaign);
      pickedMissionId = cmpMissions[0]?.id ?? '';
      rebuildCampaignLoadouts(true);
      setSaveStatus(`Developer Jump: Loaded "${st.label}" (${formatCampaignClock(campaign.elapsedHours).full}).`);
      refresh();
    });
    devGrid.append(b);
  }
  const devDrawer = el('details', { class: 'dev-drawer' },
    el('summary', {}, el('span', {}, 'Developer Option · Jump to Any Campaign Stage (7 Presets)'), el('span', { class: 'cline dim' }, 'Click to expand ▾')),
    devGrid);

  // ---- Campaign Saves & Versions (Browser Library + `savedmissions/` Folder + .sf2save.json Import/Export) ----
  const saveNameInput = el('input', {
    type: 'text',
    class: 'save-input',
    placeholder: 'Snapshot name (optional, e.g. Before BIEG Strike · Try F-4J)',
    'aria-label': 'Campaign snapshot name',
  }) as HTMLInputElement;
  const saveSnapBtn = el('button', { type: 'button', class: 'save-btn primary' }, 'Save Snapshot');
  const exportSaveBtn = el('button', { type: 'button', class: 'save-btn' }, 'Export .json File');
  const importSaveBtn = el('button', { type: 'button', class: 'save-btn' }, 'Import .json File(s)');
  const connectDirBtn = supportsDirectorySync()
    ? el('button', { type: 'button', class: 'save-btn' }, 'Connect savedmissions/ Folder')
    : null;
  const disconnectDirBtn = supportsDirectorySync()
    ? el('button', { type: 'button', class: 'save-btn sm' }, 'Disconnect')
    : null;
  if (disconnectDirBtn) disconnectDirBtn.hidden = true;
  const importFileInput = el('input', {
    type: 'file',
    accept: '.json,.sf2save.json,application/json',
    multiple: '',
    hidden: '',
  }) as HTMLInputElement;
  const saveStatusEl = el('div', { class: 'save-status', role: 'status' }, '');
  const saveListEl = el('div', { class: 'save-list' });
  let diskSaves: DiskCampaignSave[] = [];

  const setSaveStatus = (msg: string, isError = false): void => {
    saveStatusEl.textContent = msg;
    saveStatusEl.classList.toggle('err', isError);
  };

  const applyLoadedSave = (save: CampaignSaveFile, sourceLabel: string): void => {
    campaign = cloneCampaignState(save.campaign);
    campaign.difficulty = realism.enemySkill;
    saveCampaign(campaign);
    cmpMissions = generateMissions(campaign);
    pickedMissionId = (save.missionId && cmpMissions.some((m) => m.id === save.missionId))
      ? save.missionId
      : (cmpMissions[0]?.id ?? '');
    rebuildCampaignLoadouts(true);
    setSaveStatus(`Loaded "${save.name}" (${sourceLabel}) — choose any aircraft & mission above and press Mission Briefing.`);
    refresh();
  };

  const renderSaveList = (): void => {
    const dir = getConnectedSaveDir();
    if (connectDirBtn) {
      connectDirBtn.textContent = dir ? `Refresh Folder (${dir.name}/)` : 'Connect savedmissions/ Folder';
    }
    if (disconnectDirBtn) disconnectDirBtn.hidden = !dir;

    const browserSaves = listBrowserSaves();
    interface CombinedEntry {
      save: CampaignSaveFile;
      diskFilename?: string;
      inBrowser: boolean;
    }
    const byId = new Map<string, CombinedEntry>();
    for (const ds of diskSaves) {
      byId.set(ds.save.id, { save: ds.save, diskFilename: ds.filename, inBrowser: false });
    }
    for (const bs of browserSaves) {
      const hit = byId.get(bs.id);
      if (hit) hit.inBrowser = true;
      else byId.set(bs.id, { save: bs, inBrowser: true });
    }
    const entries = [...byId.values()].sort((a, b) => b.save.savedAt.localeCompare(a.save.savedAt));

    saveListEl.replaceChildren();
    if (entries.length === 0) {
      saveListEl.append(
        el('div', { class: 'cline dim' },
          'No saved campaign versions yet. Click Save Snapshot to store a checkpoint in this browser (or Export .json File into your savedmissions/ folder) so you can branch and replay turns in different aircraft.'),
      );
      return;
    }

    for (const entry of entries) {
      const s = entry.save;
      const badgeText = entry.diskFilename ? `DISK · ${dir?.name ?? 'savedmissions'}/${entry.diskFilename}` : s.autosave ? 'AUTO' : 'BROWSER';
      const badgeCls = entry.diskFilename ? 'save-tag disk' : s.autosave ? 'save-tag auto' : 'save-tag';
      const timeStr = formatSaveTime(s.savedAt);
      const acTag = s.aircraft ? ` · Saved with ${aircraftNameOf(s.aircraft)}` : '';

      const loadBtn = el('button', { type: 'button', class: 'save-btn sm primary' }, 'Load');
      loadBtn.addEventListener('click', () => applyLoadedSave(s, entry.diskFilename ? `${dir?.name ?? 'savedmissions'}/${entry.diskFilename}` : 'browser slot'));

      const expBtn = el('button', { type: 'button', class: 'save-btn sm' }, 'Export');
      expBtn.addEventListener('click', () => {
        void exportSaveToFile(s).then(
          (fn) => setSaveStatus(`Exported "${s.name}" as ${fn}. Move it into savedmissions/ to keep it organized.`),
          (err) => {
            if ((err as { name?: string })?.name !== 'AbortError') setSaveStatus(`Export failed: ${(err as Error).message}`, true);
          },
        );
      });

      const delBtn = el('button', { type: 'button', class: 'save-btn sm danger' }, 'Delete');
      delBtn.addEventListener('click', () => {
        void (async () => {
          try {
            if (entry.inBrowser) deleteBrowserSave(s.id);
            if (entry.diskFilename && getConnectedSaveDir()) {
              await deleteDiskSave(entry.diskFilename);
              diskSaves = await listDiskSaves();
            }
            setSaveStatus(`Deleted saved snapshot "${s.name}".`);
            renderSaveList();
          } catch (err) {
            setSaveStatus(`Could not delete snapshot: ${(err as Error).message}`, true);
          }
        })();
      });

      saveListEl.append(
        el('div', { class: 'save-row' },
          el('div', { class: 'save-meta' },
            el('div', { class: 'save-titleline' },
              el('span', { class: 'save-name' }, s.name),
              el('span', { class: badgeCls }, badgeText),
              timeStr ? el('span', { class: 'cline dim' }, timeStr) : null),
            el('div', { class: 'save-sub' }, `${summarizeSave(s)}${acTag}`)),
          el('div', { class: 'save-actions' }, loadBtn, expBtn, delBtn)),
      );
    }
  };

  const makeCurrentSnapshot = (): CampaignSaveFile => {
    const activeM = cmpMissions.find((x) => x.id === pickedMissionId) ?? cmpMissions[0];
    return createCampaignSave(campaign, saveNameInput.value, {
      aircraft: choice.aircraft,
      skin: choice.skin,
      loadout: cmpLoadoutId,
      missionId: activeM?.id,
    });
  };

  saveSnapBtn.addEventListener('click', () => {
    void (async () => {
      try {
        const snap = makeCurrentSnapshot();
        upsertBrowserSave(snap);
        const dir = getConnectedSaveDir();
        if (dir) {
          const filename = await writeDiskSave(snap, dir);
          diskSaves = await listDiskSaves(dir);
          setSaveStatus(`Saved "${snap.name}" to ${dir.name}/${filename} and browser library.`);
        } else {
          setSaveStatus(`Saved "${snap.name}" to browser library. Click Export .json File to also keep a copy in savedmissions/.`);
        }
        saveNameInput.value = '';
        renderSaveList();
      } catch (err) {
        setSaveStatus(`Save failed: ${(err as Error).message}`, true);
      }
    })();
  });

  exportSaveBtn.addEventListener('click', () => {
    void (async () => {
      try {
        const snap = makeCurrentSnapshot();
        upsertBrowserSave(snap);
        const filename = await exportSaveToFile(snap);
        saveNameInput.value = '';
        setSaveStatus(`Exported "${snap.name}" → ${filename} (place in your savedmissions/ folder to reload anytime).`);
        renderSaveList();
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setSaveStatus(`Export failed: ${(err as Error).message}`, true);
        }
      }
    })();
  });

  importSaveBtn.addEventListener('click', () => {
    importFileInput.value = '';
    importFileInput.click();
  });

  importFileInput.addEventListener('change', () => {
    const files = importFileInput.files;
    if (!files || files.length === 0) return;
    void (async () => {
      try {
        const imported = await readUploadedSaveFiles(files);
        for (const s of imported) upsertBrowserSave(s);
        if (imported.length === 1) {
          applyLoadedSave(imported[0]!, 'imported file');
        } else if (imported.length > 1) {
          applyLoadedSave(imported[0]!, `imported ${imported.length} files`);
        }
        renderSaveList();
      } catch (err) {
        setSaveStatus(`Import failed: ${(err as Error).message}`, true);
      }
    })();
  });

  connectDirBtn?.addEventListener('click', () => {
    void (async () => {
      try {
        const dir = getConnectedSaveDir() ?? await connectSaveDirectory();
        diskSaves = await listDiskSaves(dir);
        setSaveStatus(`Connected folder "${dir.name}/" — found ${diskSaves.length} saved campaign file${diskSaves.length === 1 ? '' : 's'}.`);
        renderSaveList();
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setSaveStatus(`Could not open folder: ${(err as Error).message}`, true);
        }
      }
    })();
  });

  disconnectDirBtn?.addEventListener('click', () => {
    disconnectSaveDir();
    diskSaves = [];
    setSaveStatus('Disconnected savedmissions/ folder (your files on disk are untouched).');
    renderSaveList();
  });

  // If a directory handle was already connected earlier in this tab session, refresh its listing.
  if (getConnectedSaveDir()) {
    void listDiskSaves().then((list) => {
      diskSaves = list;
      renderSaveList();
    });
  }

  const savePanel = el('div', { class: 'save-panel' },
    el('div', { class: 'save-bar' }, saveNameInput, saveSnapBtn, exportSaveBtn, importSaveBtn, connectDirBtn, disconnectDirBtn, importFileInput),
    saveStatusEl,
    saveListEl);
  renderSaveList();

  const cmpMissionWrap = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'Available campaign missions' });
  const cmpBriefing = el('div', { class: 'card on' });

  // Campaign ordnance selection lives exclusively inside the Mission Briefing Room's interactive
  // Per-Station Ordnance Hangar; here we keep cmpLoadoutId synced to the mission's recommended preset
  // so aircraft fuel-feasibility pills and the briefing hanger start on the optimal loadout.
  const rebuildCampaignLoadouts = (resetToRecommended = false): void => {
    const list = loadoutsForAircraft(choice.aircraft);
    const flyable = list.filter((l) => !l.comingIn);
    const activeM = cmpMissions.find((x) => x.id === pickedMissionId) ?? cmpMissions[0];
    if (resetToRecommended || !flyable.some((l) => l.id === cmpLoadoutId)) {
      cmpLoadoutId = activeM
        ? recommendedLoadoutForAircraft(activeM.kind, activeM.recommendedLoadout, list)
        : (flyable[0]?.id ?? '');
    }
  };
  rebuildCampaignLoadouts(false);

  const cmpLaunchRunwayBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Keflavik Runway Take-off'),
    el('span', { class: 'cline' }, 'Launch from BIKF runway into the wind. Press Shift+N in flight to skip transit to the IP with real fuel burn.'));
  const cmpLaunchAirBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Airborne Over Keflavik (5,000 ft)'),
    el('span', { class: 'cline' }, 'Start already airborne heading east; press Shift+N anytime to jump straight to the mission IP.'));
  const cmpLaunchIpBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'In-Flight Near Objective (15 NM)'),
    el('span', { class: 'cline' }, 'Start trimmed and airborne 15 NM from the objective, pointed straight in with radar & WSO/RIO hot (fast testing).'));
  cmpLaunchRunwayBtn.addEventListener('click', () => { cmpStartMode = 'auto'; refresh(); });
  cmpLaunchAirBtn.addEventListener('click', () => { cmpStartMode = 'air'; refresh(); });
  cmpLaunchIpBtn.addEventListener('click', () => { cmpStartMode = 'ip'; refresh(); });

  const campaignPanel = el('div', {},
    section('Theater Situation · Iceland & 200 NM Offshore Envelope',
      'Strike Fighters 2–style dynamic campaign: 200 NM uncertain overflight → 12 NM breach & Egilsstaðir falls (HOT!) → high-tempo TSR-2 sorties defending Reykjavík with no tankers and zero initial NATO ground forces.',
      cmpSf2Strip, cmpMapBar, cmpMapCanvas, cmpStatusBar, cmpAirfieldBar, cmpForecastPanel, cmpAtoDrawer, cmpRosterDrawer, cmpOobDrawer, cmpIntelBox),
    section('Active Tasking (This Turn)', 'Generated from live fleet, airfield and frontline positions. Pick your aircraft & mission, check fuel feasibility (no tankers), then customize presets & per-station ordnance in Mission Briefing.', cmpFuelBanner, cmpMissionWrap, el('h3', {}, 'Mission Summary'), cmpBriefing),
    section('Departure', null, el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Departure' }, cmpLaunchRunwayBtn, cmpLaunchAirBtn, cmpLaunchIpBtn)),
    section('Campaign Saves, Versions & Developer Stage Jump',
      'Save named snapshots into savedmissions/, reset to Day 1, or use the Developer drawer to jump directly to any stage of the invasion.',
      savePanel, newCmpBtn, devDrawer),
  );

  const rebuildCampaignMissions = (): void => {
    cmpMissions = generateMissions(campaign);
    if (!cmpMissions.some((m) => m.id === pickedMissionId)) {
      pickedMissionId = cmpMissions[0]?.id ?? '';
      rebuildCampaignLoadouts(true);
    }
    cmpMissionWrap.replaceChildren();
    for (const m of cmpMissions) {
      const priLine = m.primaryTarget
        ? el('span', { class: 'tgt-pri' }, `PRI: ${m.primaryTarget.name}`)
        : null;
      const secLine = m.secondaryTarget
        ? el('span', { class: 'tgt-sec' }, `2ND: ${m.secondaryTarget.name}`)
        : null;
      const b = el('button', { type: 'button', class: `card${m.id === pickedMissionId ? ' on' : ''}`, role: 'radio', 'aria-checked': String(m.id === pickedMissionId) },
        el('span', { class: 'cline dim' }, `${m.kind} · Turn ${m.turn} · ${m.weather}, ${m.timeOfDay}`),
        el('span', { class: 'ctitle' }, m.title),
        el('span', { class: 'cline' }, m.summary),
        (priLine || secLine) ? el('div', { class: 'tgt-badges' }, priLine, secLine) : null);
      b.addEventListener('click', (ev) => {
        pickedMissionId = m.id;
        cmpLoadoutId = recommendedLoadoutForAircraft(m.kind, m.recommendedLoadout, loadoutsForAircraft(choice.aircraft));
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      cmpMissionWrap.append(b);
    }
  };

  const applyCampaignToChoice = (): GeneratedMission | null => {
    const m = cmpMissions.find((x) => x.id === pickedMissionId) ?? cmpMissions[0] ?? null;
    if (!m) return null;
    choice.campaign = m.id;
    choice.difficulty = campaign.difficulty;
    choice.loadout = cmpLoadoutId;
    choice.weather = m.weather;
    choice.timeOfDay = m.timeOfDay;
    // On final Greenland Evacuation mission, always force Keflavík runway takeoff!
    choice.start = m.kind === 'EVACUATION' ? 'auto' : cmpStartMode;
    choice.airfield = m.homeAirfield;
    choice.place = 'keflavik';
    choice.altitudeFt = 5000;
    choice.fuel = 'full';
    choice.target = 'none';
    return m;
  };

  // ---- Quick Start Panel (Free Flight: TSR-2 GR.2 or F-4J Phantom II) ----
  const loadGroup = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'Loadout' });
  const loadButtons = new Map<string, HTMLButtonElement>();
  const loadHint = el('p', { class: 'shint' }, 'What the aircraft carries. Stores count in weight, drag and balance.');
  const rebuildLoadouts = (): void => {
    const list = opts.loadoutsFor ? opts.loadoutsFor(choice.aircraft) : opts.loadouts;
    const flyable = list.filter((l) => !l.comingIn);
    if (!flyable.some((l) => l.id === choice.loadout)) {
      choice.loadout = flyable[0]?.id ?? list[0]?.id ?? '';
    }
    loadButtons.clear();
    loadGroup.replaceChildren();
    const acName = AIRCRAFT_CHOICES.find((a) => a.id === choice.aircraft)?.name ?? choice.aircraft;
    loadHint.textContent = `What the ${acName} carries. Stores count in weight, drag and balance.`;
    for (const l of flyable) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        el('span', { class: 'ctitle' }, l.name),
        el('span', { class: 'cline' }, l.blurb),
        el('span', { class: 'cline dim' }, loadoutLine(l)));
      b.addEventListener('click', (ev) => {
        choice.loadout = l.id;
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      loadButtons.set(l.id, b);
      loadGroup.append(b);
    }
  };
  refreshers.push(() => {
    for (const [v, b] of loadButtons) {
      const on = choice.loadout === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });

  const skinGroup = el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Squadron Livery' });
  const skinButtons = new Map<string, HTMLButtonElement>();
  const skinSection = section('Squadron Livery', 'Choose an imported RAF squadron camouflage scheme.', skinGroup);
  const rebuildSkins = (): void => {
    const skins = AIRCRAFT_SKINS[choice.aircraft] ?? [];
    skinSection.hidden = skins.length === 0;
    skinButtons.clear();
    skinGroup.replaceChildren();
    if (skins.length === 0) {
      delete choice.skin;
      return;
    }
    if (!skins.some((s) => s.id === choice.skin)) choice.skin = skins[0]!.id;
    for (const s of skins) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        el('span', { class: 'ctitle' }, s.name),
        el('span', { class: 'cline' }, s.blurb));
      b.addEventListener('click', (ev) => {
        choice.skin = s.id;
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      skinButtons.set(s.id, b);
      skinGroup.append(b);
    }
  };
  refreshers.push(() => {
    for (const [v, b] of skinButtons) {
      const on = choice.skin === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });

  const acWrap = el('div', { class: 'group wide', role: 'radiogroup', 'aria-label': 'Aircraft' });
  const acButtons = new Map<string, HTMLButtonElement>();
  const acFuelPills = new Map<string, HTMLElement>();
  for (const ac of AIRCRAFT_CHOICES) {
    const pill = el('span', { class: 'fuel-pill ok', hidden: '' }, '');
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      MISSION_ART[`a-${ac.id}`] ? thumb(`a-${ac.id}`) : null,
      el('span', { class: 'ctitle' }, ac.name),
      el('span', { class: 'cline' }, ac.blurb),
      pill);
    b.addEventListener('click', (ev) => {
      choice.aircraft = ac.id;
      rebuildSkins();
      rebuildLoadouts();
      rebuildCampaignLoadouts(true);
      combat.resetLoadout();
      refresh();
      if (ev.detail > 0) fly.focus({ preventScroll: true });
    });
    acButtons.set(ac.id, b);
    acFuelPills.set(ac.id, pill);
    acWrap.append(b);
  }
  refreshers.push(() => {
    for (const [v, b] of acButtons) {
      const on = choice.aircraft === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });
  const aircraft = section('Aircraft', 'Choose your aircraft for Campaign sorties, free flight or a combat quick start.', acWrap);
  rebuildSkins();

  const weather = section('Weather', 'The wind, the sea and the sky all follow the weather you pick for this flight.',
    group('Weather', 'weather', weatherCards().map((w) => ({ value: w.id, title: w.label, lines: [w.summary, w.blurb], art: `w-${w.id}` })), 'weather'));

  const time = section('Time of day', 'The sun, the colour of the sky and the sea follow it, and the sun keeps moving as you fly.',
    group('Time of day', 'timeOfDay', TIME_OF_DAY_PRESETS.map((t) => ({ value: t.id, title: t.label, lines: [`about ${clockText(t.hour)}`, t.blurb] })), 'row'));

  const aptSelect = el('select', { class: 'aptselect', 'aria-label': 'Airfield' });
  const aptOptions = new Map<string, HTMLOptionElement>();
  for (const [label, airport] of [['Airports', true], ['Airstrips and gravel strips', false]] as Array<[string, boolean]>) {
    const og = el('optgroup', { label });
    for (const a of airfields().filter((f) => f.airport === airport)) {
      const o = el('option', { value: a.id }, `${a.name} · ${a.runways.length} runway${a.runways.length === 1 ? '' : 's'}, longest ${a.longestM.toLocaleString('en-US')} m`);
      aptOptions.set(a.id, o);
      og.append(o);
    }
    aptSelect.append(og);
  }
  aptSelect.addEventListener('change', () => {
    choice.airfield = aptSelect.value;
    if (choice.start !== 'auto' && choice.start !== 'air') choice.start = 'auto';
    buildStartCards();
    refresh();
  });

  const startGroup = el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Start' });
  const startButtons = new Map<string, HTMLButtonElement>();
  const buildStartCards = (): void => {
    startButtons.clear();
    const af = airfieldById(choice.airfield) ?? airfields()[0]!;
    const cards: Array<Card<string>> = [{ value: 'auto', title: 'Runway, into the wind', lines: [`Parked at ${af.name}, facing the wind`] }];
    for (const rw of af.runways) {
      const f = runwayFrame(rw);
      const headingDeg = (f.heading * 180) / Math.PI;
      const info = `${Math.round(f.length).toLocaleString('en-US')} m ${rw.surface ?? 'asphalt'}`;
      cards.push({ value: rw.ends[0].id, title: `Runway ${rw.ends[0].id}`, lines: [`Parked, ${facingWords(headingDeg)}`, info] });
      cards.push({ value: rw.ends[1].id, title: `Runway ${rw.ends[1].id}`, lines: [`Parked, ${facingWords(headingDeg + 180)}`, info] });
    }
    cards.push({ value: 'air', title: 'In the air', lines: ['Already flying, anywhere in Iceland'] });
    startGroup.replaceChildren();
    for (const c of cards) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' }, el('span', { class: 'ctitle' }, c.title),
        ...c.lines.map((l, i) => el('span', { class: i === 0 ? 'cline' : 'cline dim' }, l)));
      b.addEventListener('click', (ev) => {
        choice.start = c.value;
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      startButtons.set(c.value, b);
      startGroup.append(b);
    }
  };
  refreshers.push(() => {
    aptSelect.value = choice.airfield;
    for (const [v, b] of startButtons) {
      const on = choice.start === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });
  const placeGroup = group('Place', 'place', START_PLACES.map((p) => ({ value: p.id, title: p.name, lines: [p.note], art: `p-${p.id}` })), 'places');
  const placeButtons = Array.from(placeGroup.querySelectorAll('button'));
  const altGroup = group('Height', 'altitudeFt', START_ALTITUDES_FT.map((a) => ({ value: a as number, title: `${a.toLocaleString('en-US')} ft`, lines: [`about ${startSpeedKt(a)} kt`] })), 'row small');
  const naNote = el('p', { class: 'shint', hidden: '' }, 'Greyed-out places are not in this copy of the game. They need the full `world` folder next to the game file.');
  const airBlock = el('div', { class: 'airblock' }, el('h3', {}, 'Where'), placeGroup, naNote, el('h3', {}, 'Height above the ground (raised if mountains lie ahead)'), altGroup);
  const aptBlock = el('div', { class: 'aptblock' }, el('h3', {}, 'Airfield'), aptSelect, el('h3', {}, 'Start'));
  const start = section('Start', 'Every airport, airstrip and gravel strip in Iceland has a runway you can start from. Highway in the Sky (H) leads you in to any of them.', aptBlock, startGroup, airBlock);

  rebuildLoadouts();
  const loadout = el('section', {}, el('h2', {}, 'Loadout'), loadHint, loadGroup);

  const targets = opts.targets.length > 1
    ? section('Target', 'Practice air target for free flight.',
      group('Target', 'target', opts.targets.map((t) => ({ value: t.value, title: t.title, lines: t.lines })), 'loadouts'))
    : null;

  const fuel = section('Fuel', null, group('Fuel', 'fuel', [
    { value: 'light', title: 'Light', lines: [FUEL_HINTS.light] },
    { value: 'standard', title: 'Standard', lines: [FUEL_HINTS.standard] },
    { value: 'full', title: 'Full', lines: [FUEL_HINTS.full] },
  ], 'row'));

  const quickPanel = el('div', {}, weather, time, start, loadout, targets ?? '', fuel);

  // ---- Customizable Difficulty & Realism (shared across Campaign & Quick Start, SF2-style) ----
  const realism: RealismSettings = realismForChoice(choice);
  if (mode === 'campaign' && !choice.realism) realism.enemySkill = campaign.difficulty;
  choice.realism = { ...realism };

  const realismBadge = el('span', { class: 'realism-badge' }, '');
  const presetWrap = el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Realism preset' });
  const presetBtns = new Map<RealismPresetId, HTMLButtonElement>();
  for (const p of REALISM_PRESETS) {
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      el('span', { class: 'ctitle' }, p.label),
      el('span', { class: 'cline' }, p.blurb));
    b.addEventListener('click', () => {
      Object.assign(realism, p.settings);
      choice.realism = { ...realism };
      if (mode === 'campaign') {
        campaign.difficulty = realism.enemySkill;
        saveCampaign(campaign);
      }
      refresh();
    });
    presetBtns.set(p.id, b);
    presetWrap.append(b);
  }

  function makeLever<K extends keyof RealismSettings>(title: string, key: K, options: readonly RealismOption<RealismSettings[K]>[]): HTMLElement {
    const pills = el('div', { class: 'realism-pills', role: 'radiogroup', 'aria-label': title });
    const hintEl = el('div', { class: 'realism-hint' }, '');
    const btns = new Map<RealismSettings[K], HTMLButtonElement>();
    for (const o of options) {
      const b = el('button', { type: 'button', class: 'rpill', role: 'radio' }, o.label);
      b.addEventListener('click', () => {
        realism[key] = o.value;
        choice.realism = { ...realism };
        if (key === 'enemySkill' && mode === 'campaign') {
          campaign.difficulty = realism.enemySkill;
          saveCampaign(campaign);
        }
        refresh();
      });
      btns.set(o.value, b);
      pills.append(b);
    }
    refreshers.push(() => {
      const cur = realism[key];
      for (const [v, b] of btns) {
        const on = cur === v;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      }
      hintEl.textContent = options.find((o) => o.value === cur)?.hint ?? '';
    });
    return el('div', { class: 'realism-lever' }, el('div', { class: 'realism-ltitle' }, title), pills, hintEl);
  }

  const realismGrid = el('div', { class: 'realism-grid' },
    makeLever('Enemy AI & Air Defence Skill', 'enemySkill', ENEMY_SKILL_OPTIONS),
    makeLever('Camera Views', 'views', VIEW_OPTIONS),
    makeLever('HUD & On-Screen Aids', 'hud', HUD_OPTIONS),
    makeLever('Target Selection', 'targeting', TARGETING_OPTIONS),
    makeLever('Waypoints & Objectives', 'waypoints', WAYPOINT_OPTIONS),
    makeLever('Flight Control Model', 'flightModel', FLIGHT_MODEL_OPTIONS),
  );
  refreshers.push(() => {
    const matched = matchRealismPreset(realism);
    realismBadge.textContent = matched === 'custom' ? 'Custom Realism' : REALISM_PRESETS.find((p) => p.id === matched)!.label;
    for (const [id, b] of presetBtns) {
      const on = id === matched;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });
  const realismSection = el('section', {},
    el('div', { class: 'realism-head' }, el('h2', {}, 'Difficulty & Realism'), realismBadge),
    el('p', { class: 'shint' }, 'Pick a Strike Fighters 2 preset or customize any lever independently — from Arcade 3D waypoints & target boxes to Full Realism cockpit-only instruments.'),
    presetWrap,
    realismGrid,
  );

  // ---- Quick Start · Combat panel (its own weather and time pickers stay in step with the free-flight ones) ----
  const combat = createCombatPanel({
    choice,
    loadoutsFor: loadoutsForAircraft,
    difficulty: () => realism.enemySkill,
    groundAt: () => world?.groundAt,
    fuelEvaluator: opts.fuelEvaluator,
    weatherSection: section('Weather', null,
      group('Weather', 'weather', weatherCards().map((w) => ({ value: w.id, title: w.label, lines: [w.summary, w.blurb], art: `w-${w.id}` })), 'weather')),
    timeSection: section('Time of day', null,
      group('Time of day', 'timeOfDay', TIME_OF_DAY_PRESETS.map((t) => ({ value: t.id, title: t.label, lines: [`about ${clockText(t.hour)}`, t.blurb] })), 'row')),
    changed: (fromMouse) => {
      refresh();
      if (fromMouse) fly.focus({ preventScroll: true });
    },
  });

  let benchResult: GpuBenchmarkResult | null = getCachedBenchmark();
  let benchRunning = false;
  let userTouchedGfx = false;
  let hasSavedMission = false;
  try { hasSavedMission = localStorage.getItem(MISSION_STORAGE_KEY) !== null; } catch { /* ignore */ }

  const gfxPanel = createGraphicsPanel({
    initial: {
      tier: choice.graphics,
      overrides: choice.graphicsOverrides,
      benchmark: benchResult,
      benchmarkRunning: benchRunning,
    },
    onChange: (tier: GraphicsTier, overrides?: GraphicsOverrides) => {
      userTouchedGfx = true;
      choice.graphics = tier;
      if (overrides && Object.keys(overrides).length > 0) choice.graphicsOverrides = overrides;
      else delete choice.graphicsOverrides;
      refresh();
    },
    onRerunBenchmark: () => {
      void runBench(true);
    },
  });

  const syncGfxPanel = (): void => {
    gfxPanel.setState({
      tier: choice.graphics,
      overrides: choice.graphicsOverrides,
      benchmark: benchResult,
      benchmarkRunning: benchRunning,
    });
  };
  refreshers.push(syncGfxPanel);

  const runBench = async (applyRec: boolean): Promise<void> => {
    if (benchRunning) return;
    benchRunning = true;
    syncGfxPanel();
    const res = await runHardwareBenchmark();
    benchRunning = false;
    benchResult = res;
    if (applyRec) {
      choice.graphics = res.recommended;
      delete choice.graphicsOverrides;
    }
    refresh();
  };

  if (!benchResult) {
    void runBench(!hasSavedMission && !userTouchedGfx);
  }

  const graphics = section('Graphics', 'Four hardware tiers from Apple M1 playable floor to Apple M2 Max showcase, plus live subsystem controls.', gfxPanel.element);

  // A campaign sortie flies in the campaign's weather and light. Keep the player's own picks aside for the two quick starts.
  const ownSky = { weather: choice.weather, timeOfDay: choice.timeOfDay };
  const leaveCampaignSky = (): void => {
    if (mode === 'campaign') Object.assign(choice, ownSky);
  };
  modeCombatBtn.addEventListener('click', () => {
    leaveCampaignSky();
    mode = 'combat';
    rebuildSkins();
    refresh();
  });
  modeCmpBtn.addEventListener('click', () => {
    if (mode !== 'campaign') Object.assign(ownSky, { weather: choice.weather, timeOfDay: choice.timeOfDay });
    mode = 'campaign';
    rebuildCampaignLoadouts(false);
    refresh();
  });
  modeQuickBtn.addEventListener('click', () => {
    leaveCampaignSky();
    mode = 'quick';
    delete choice.campaign;
    delete choice.difficulty;
    if (choice.start === 'ip') choice.start = 'auto';
    buildStartCards();
    rebuildSkins();
    rebuildLoadouts();
    refresh();
  });

  // ---- Footer ----
  const summary = el('div', { class: 'summary' });
  const fly = el('button', { type: 'button', class: 'fly', disabled: '' }, 'Loading Iceland…');
  const briefBtn = el('button', { type: 'button', class: 'card brief-btn', disabled: '', hidden: '' }, 'Briefing & custom loadout');
  const footer = el('footer', {}, summary, el('div', { class: 'brief-actions' }, briefBtn, fly));

  const head = el('header', {},
    el('div', { class: 'brand' }, 'STRIKE FIGHTERS 2 MODERN · ICELAND 1986'),
    el('h1', {}, 'Operation Northern Watch'),
    el('p', {}, 'Fly the BAC TSR-2 GR.2, BAC TSR-2 GR.3A, or McDonnell Douglas F-4J Phantom II in a dynamic Cold War campaign defending Iceland against a Soviet Northern Fleet amphibious invasion, or pick Quick Start for free flight, or Quick Start · Combat for a single wartime sortie.'));

  root.replaceChildren(el('div', { class: 'sheet' }, head, modeBar, aircraft, skinSection, campaignPanel, quickPanel, combat.element, realismSection, graphics), footer);
  root.hidden = false;

  /** Live fuel feasibility badge right on each aircraft card, for the sortie picked in Campaign or Combat mode. */
  const showFuelPills = (mission: GeneratedMission | null, loadoutId: string, friendly: readonly AirfieldStatus[]): void => {
    for (const ac of AIRCRAFT_CHOICES) {
      const pill = acFuelPills.get(ac.id);
      if (!pill) continue;
      if (mission && opts.fuelEvaluator) {
        const acLoad = ac.id === choice.aircraft
          ? loadoutId
          : recommendedLoadoutForAircraft(mission.kind, mission.recommendedLoadout, loadoutsForAircraft(ac.id));
        const fp = opts.fuelEvaluator(ac.id, acLoad, mission, friendly);
        pill.hidden = false;
        pill.className = `fuel-pill ${fp.verdict}`;
        pill.textContent = fp.badgeText;
      } else {
        pill.hidden = true;
      }
    }
  };

  const refresh = (): void => {
    modeCmpBtn.classList.toggle('on', mode === 'campaign');
    modeCmpBtn.setAttribute('aria-checked', String(mode === 'campaign'));
    modeQuickBtn.classList.toggle('on', mode === 'quick');
    modeQuickBtn.setAttribute('aria-checked', String(mode === 'quick'));
    modeCombatBtn.classList.toggle('on', mode === 'combat');
    modeCombatBtn.setAttribute('aria-checked', String(mode === 'combat'));
    campaignPanel.hidden = mode !== 'campaign';
    quickPanel.hidden = mode !== 'quick';
    combat.element.hidden = mode !== 'combat';
    briefBtn.hidden = mode !== 'combat';

    if (mode === 'campaign') {
      rebuildCampaignMissions();
      const activeM = applyCampaignToChoice();
      const natoFields = friendlyNatoAirfields(campaign);
      const activeFuelPlan = activeM && opts.fuelEvaluator
        ? opts.fuelEvaluator(choice.aircraft, cmpLoadoutId, activeM, natoFields)
        : null;

      showFuelPills(activeM, cmpLoadoutId, natoFields);

      lastCmpDraw = { mission: activeM, fuel: activeFuelPlan };
      redrawCmpMap();

      // SF2 Campaign Clock, Tempo, NATO Ground Forces, Squadron & Reykjavík Defense Strip
      const clk = formatCampaignClock(campaign.elapsedHours);
      const maxFront = Math.max(0, ...campaign.fronts.map((f) => f.progressPct));
      const nearestFront = campaign.fronts.filter((f) => f.active).sort((a, b) => b.progressPct - a.progressPct)[0];
      const distRvkKm = nearestFront ? frontDistanceToReykjavikKm(nearestFront) : null;
      const natoGround = Math.max(0, ...campaign.fronts.map((f) => f.natoStrength));
      cmpSf2Strip.replaceChildren(
        el('div', { class: 'sf2-stat' },
          el('div', { class: 'sf2-stat-k' }, 'CAMPAIGN CLOCK'),
          el('div', { class: 'sf2-stat-v' }, `${clk.dateLabel} · ${clk.zuluTime}`),
          el('div', { class: 'sf2-stat-s' }, `T+${campaign.elapsedHours}h · ${campaign.squadron.sortieTempo === 'surge' ? 'HIGH-TEMPO 3h SURGE' : 'ROUTINE SHADOWING'}`)),
        el('div', { class: 'sf2-stat' },
          el('div', { class: 'sf2-stat-k' }, 'NATO GROUND FORCES'),
          el('div', { class: 'sf2-stat-v', style: natoGround <= 0 ? 'color:#ffd24a;' : 'color:#7dff8e;' }, natoGround <= 0 ? 'NONE (AIR POWER ONLY)' : `${natoGround}% MARINE RELIEF`),
          el('div', { class: 'sf2-stat-s' }, natoGround <= 0 ? 'TSR-2 sorties are sole defense' : 'Air-landed via Keflavík')),
        el('div', { class: 'sf2-stat' },
          el('div', { class: 'sf2-stat-k' }, 'REYKJAVÍK THREAT'),
          el('div', { class: 'sf2-stat-v', style: maxFront >= 75 ? 'color:#ff6b63;' : '' }, campaign.status === 'defeat' ? 'CITY CAPTURED (100%)' : maxFront > 0 ? `${maxFront}% (${distRvkKm} km away)` : '0% (FLEET OFFSHORE)'),
          el('div', { class: 'sf2-bar', role: 'progressbar', 'aria-valuenow': String(maxFront), 'aria-valuemin': '0', 'aria-valuemax': '100' },
            el('div', { class: 'sf2-bar-fill', style: `width:${maxFront}%;` }))),
        el('div', { class: 'sf2-stat' },
          el('div', { class: 'sf2-stat-k' }, 'SQUADRON & ORDNANCE DEPOT'),
          el('div', { class: 'sf2-stat-v' }, `${campaign.squadron.airframesAvailable}/${campaign.squadron.airframesMax} Airframes`),
          el('div', { class: 'sf2-stat-s' }, campaign.ordnanceDepot
            ? `Depot: ${campaign.ordnanceDepot.seaEagle} Sea Eagle · ${campaign.ordnanceDepot.alarm} ALARM · ${campaign.ordnanceDepot.paveway} LGB · ${campaign.ordnanceDepot.aim9l} AIM-9L`
            : `${campaign.squadron.name.split(' (')[0]} · ${campaign.squadron.airframesLost} lost`)),
      );

      const phaseNames: Record<number, string> = {
        1: campaign.hostilitiesOpen ? 'Phase 1 · 12 NM Breached & BIEG Taken (HOT!)' : 'Phase 1 · 200 NM Peacetime Shadowing (Weapons Hold)',
        2: 'Phase 2 · Anchored Air Cover, Kiev Support & Landing Waves',
        3: 'Phase 3 · Ring Road Battle for Reykjavík',
        4: 'Phase 4 · Endgame',
      };
      const oob = buildOrderOfBattle(campaign);
      const shipsAlive = oob.totals.shipsAlive;
      const groundAlive = oob.totals.groundAlive;
      cmpStatusBar.replaceChildren(
        el('span', { class: 'ctitle' }, `Day ${campaign.day} · Turn ${campaign.turn} · ${phaseNames[campaign.phase]} · ${campaign.weather.toUpperCase()} / ${campaign.timeOfDay.toUpperCase()}`),
        el('span', { class: 'cline' },
          campaign.status === 'victory' ? `CAMPAIGN VICTORY — ${campaign.statusReason}`
            : campaign.status === 'defeat' ? `REYKJAVÍK CAPTURED — ${campaign.statusReason}`
            : `Soviet OOB Live: ${shipsAlive}/${oob.totals.shipsTotal} ships (${oob.totals.landingCraftAlive} landing craft) · ${groundAlive} ground/SAM units · ${oob.totals.airAvailable} aircraft (${oob.totals.airLost} lost) · ${oob.natoImpact.summaryLine}`),
      );

      // Accurate SACLANT Order of Battle & Force Accounting Drawer
      cmpOobSummary.textContent = `${shipsAlive}/${oob.totals.shipsTotal} Ships · ${oob.totals.airAvailable} Air (${oob.totals.airLost} lost) · NATO Air Sup ${oob.natoImpact.airSuperiorityPct}% ▾`;
      const embarkedBadge = oob.totals.embarkedUnitsAfloat > 0 ? ` · ${oob.totals.embarkedUnitsAfloat} embarked` : '';
      const navalSec = el('div', { class: 'oob-col' },
        el('div', { class: 'oob-head' }, `SOVIET NAVAL TASK FORCES (${shipsAlive}/${oob.totals.shipsTotal} AFLOAT${embarkedBadge})`),
        ...oob.naval.map((tf) => el('div', { class: 'oob-card' },
          el('div', { class: 'oob-row' },
            el('strong', {}, tf.name),
            el('span', { class: `oob-badge ${tf.aliveCount === 0 ? 'dead' : tf.posture === 'ANCHORED' ? 'hot' : 'live'}` }, `${tf.aliveCount}/${tf.totalCount} · ${tf.posture}`)),
          el('div', { class: 'oob-loc' }, `Location: ${tf.locationLabel}`),
          el('div', { class: 'oob-note' }, tf.strategicNote),
          el('div', { class: 'oob-ships' }, ...tf.ships.map((s) =>
            el('span', { class: `oob-ship${s.destroyed ? ' sunk' : ''}` },
              s.destroyed
                ? `✕ ${s.name}`
                : s.embarkedCount > 0
                  ? `${s.name} [${s.embarkedCount} aboard: ${s.embarkedSummary}]`
                  : s.name),
          )),
        )),
      );
      const airGroundSec = el('div', { class: 'oob-col' },
        el('div', { class: 'oob-head' }, `SOVIET AIR FORCES (${oob.totals.airAvailable} LIVE · ${oob.totals.airLost} LOST)`),
        ...oob.air.map((ag) => el('div', { class: 'oob-card' },
          el('div', { class: 'oob-row' },
            el('strong', {}, ag.title),
            el('span', { class: `oob-badge ${ag.availableTotal === 0 && ag.committedTotal > 0 ? 'dead' : ag.availableTotal > 0 ? 'hot' : 'dim'}` }, `${ag.availableTotal}/${ag.committedTotal} LIVE`)),
          el('div', { class: 'oob-loc' }, ag.statusLabel),
          el('div', { class: 'oob-ships' }, ...ag.wings.map((w) =>
            el('span', { class: `oob-ship${w.committed > 0 && w.available === 0 ? ' sunk' : ''}` },
              `${w.label}: ${w.available}/${w.committed}${w.lost > 0 ? ` (-${w.lost})` : ''}`),
          )),
        )),
        el('div', { class: 'oob-head', style: 'margin-top:6px;' }, `SOVIET GROUND FORCES ON ICELAND (${groundAlive}/${oob.totals.groundTotal})`),
        ...(oob.ground.length === 0
          ? [el('div', { class: 'oob-card' }, el('div', { class: 'oob-loc' }, 'No Soviet ground troops ashore yet (fleet still offshore).'))]
          : oob.ground.map((g) => el('div', { class: 'oob-card' },
            el('div', { class: 'oob-row' },
              el('strong', {}, g.name),
              el('span', { class: `oob-badge ${g.aliveCount === 0 ? 'dead' : 'hot'}` }, `${g.aliveCount}/${g.totalCount}`)),
            el('div', { class: 'oob-loc' }, `Location: ${g.locationLabel}`),
            el('div', { class: 'oob-note' }, g.statusNote),
          ))),
        el('div', { class: 'oob-card nato-impact' },
          el('div', { class: 'oob-head', style: 'margin:0 0 3px;color:#7dff8e;' }, 'NATO STRATEGIC IMPACT & ABILITY TO FIGHT BACK'),
          el('div', { class: 'oob-note', style: 'color:#dff5e6;' }, oob.natoImpact.summaryLine)),
      );
      cmpOobBody.replaceChildren(navalSec, airGroundSec);

      // Live Airfield Control & Safe Divert Bar
      cmpAirfieldBar.replaceChildren(
        el('span', { class: 'ctitle' }, 'Iceland Airfield Control (Blue = Safe Friendly Divert · Red = Soviet Airhead)'),
        el('div', { class: 'af-pills' }, ...campaign.airfields.map((af) => {
          const cls = af.owner === 'nato' ? 'nato' : af.owner === 'contested' ? 'cratered' : af.airheadStage === 'cratered' ? 'cratered' : 'soviet';
          const status = af.owner === 'nato'
            ? 'NATO DIVERT'
            : af.owner === 'contested'
              ? `UNDER SIEGE (~${Math.max(1, af.siegeHoursLeft ?? 3)}h)`
              : af.airheadStage === 'cratered'
                ? `CRATERED (~${Math.max(1, (af.repairCompleteHour ?? campaign.elapsedHours) - campaign.elapsedHours)}h)`
                : af.airheadStage.toUpperCase();
          return el('span', { class: `af-pill ${cls}` }, `${af.id} · ${status}`);
        })),
      );

      // Strategic Situation Forecast & Squadron Readiness
      const forecast = buildStrategicForecast(campaign);
      const sq = forecast.squadron;
      const fatBadgeStyle = sq.fatigueStatus === 'EXHAUSTED'
        ? 'color:#ff6b63;border-color:#ff6b63;'
        : sq.fatigueStatus === 'TIRED'
          ? 'color:#ffd24a;border-color:#ffd24a;'
          : 'color:#7dff8e;border-color:#3a7a52;';
      const fatiguePill = el('span', {
        class: 'oob-badge live',
        style: `margin-right:6px;${fatBadgeStyle}`,
        title: 'Consecutive 3h surge sorties build crew fatigue and slow WSO/wingman reactions; Sleep (+6h/+9h) restores alertness while ATO crews fly.',
      }, `CREW ${sq.fatigueStatus} · ${sq.fatiguePct}%`);

      const makeRestBtn = (hours: 3 | 6 | 9, label: string, tip: string) => {
        const sb = el('button', { type: 'button', class: 'save-btn sm', title: tip }, label) as HTMLButtonElement;
        sb.addEventListener('click', () => {
          campaign = advanceCampaignRest(campaign, hours);
          saveCampaign(campaign);
          cmpMissions = generateMissions(campaign);
          if (!cmpMissions.some((m) => m.id === pickedMissionId)) pickedMissionId = cmpMissions[0]?.id ?? '';
          rebuildCampaignLoadouts(true);
          setSaveStatus(`Crew rested +${hours}h (fatigue ${campaign.squadron.fatiguePct ?? 0}%, ${formatCampaignClock(campaign.elapsedHours).full}).`);
          refresh();
        });
        return sb;
      };

      const restControls = el('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;' },
        fatiguePill,
        ...(campaign.hostilitiesOpen && campaign.status === 'active'
          ? [
              makeRestBtn(3, '⏳ Stand Down +3h', 'Skip 1 surge cycle (+3h): repairs & resupply advance while NATO ATO sorties fly'),
              makeRestBtn(6, '🛏 Sleep +6h', 'Crew sleep (+6h / 2 cycles): recover major fatigue while relief squadron crews fly ATO missions'),
              makeRestBtn(9, '🛏 Rest +9h', 'Full crew rest (+9h / 3 cycles): reset fatigue to 0% while the war progresses'),
            ]
          : []));

      const frontCards = forecast.fronts.map((ff) => {
        const etaTxt = !ff.active
          ? 'Not yet landed'
          : ff.spearheadUnits === 0
            ? 'Spearhead shattered (halted)'
            : ff.estimatedHoursToReykjavik !== null
              ? `~${ff.estimatedPushPctPerTurn}%/turn · ETA Reykjavík ~${ff.estimatedHoursToReykjavik}h (${ff.estimatedTurnsToReykjavik}t)`
              : 'Held by NATO Marines';
        return el('div', { class: `forecast-front ${ff.threatLevel}` },
          el('div', { class: 'oob-row' },
            el('strong', {}, ff.name),
            el('span', { class: `oob-badge ${ff.threatLevel === 'critical' ? 'hot' : ff.threatLevel === 'halted' || ff.threatLevel === 'inactive' ? 'dead' : 'live'}` }, `${ff.progressPct}% · ${ff.distanceToReykjavikKm} km`)),
          el('div', { class: 'oob-loc' }, `${ff.sectorName} · ${ff.spearheadUnits} spearhead units · ${etaTxt}`),
          ff.modifiers.length > 0 ? el('div', { class: 'oob-note' }, ff.modifiers.join(' · ')) : null);
      });

      const clockNodes = forecast.upcomingClocks.slice(0, 6).map((ck) =>
        el('div', { class: `forecast-clock ${ck.severity}` },
          el('span', {}, ck.label),
          el('strong', { style: 'white-space:nowrap;' }, `T+${ck.hoursRemaining}h`)),
      );

      const prioNodes = forecast.recommendedPriorities.map((pr) =>
        el('div', { class: 'forecast-prio' },
          el('strong', {}, `#${pr.rank} ${pr.label}`),
          ` — ${pr.rationale}`),
      );

      cmpForecastPanel.replaceChildren(
        el('div', { class: 'forecast-head' },
          el('div', { class: 'forecast-title-wrap' },
            el('span', { class: 'ctitle', style: 'margin:0;' }, 'Strategic Situation Forecast'),
            el('span', { class: `forecast-posture ${forecast.theaterPosture}` }, forecast.theaterPosture)),
          restControls),
        el('div', { class: `forecast-race ${forecast.reliefRace.verdict}` }, forecast.headline),
        el('div', { class: 'forecast-grid' }, ...frontCards),
        ...(forecast.upcomingClocks.length > 0
          ? [el('div', { class: 'forecast-clocks' },
              el('div', { class: 'oob-head' }, 'UPCOMING THEATER CLOCKS (CHRONOLOGICAL)'),
              ...clockNodes)]
          : []),
        ...(forecast.recommendedPriorities.length > 0
          ? [el('div', { class: 'forecast-prios' },
              el('div', { class: 'oob-head' }, 'SACLANT RECOMMENDED PRIORITIES'),
              ...prioNodes)]
          : []),
      );

      // 3-Hour Theater ATO Schedule & Destructible Ramp Aircraft Intel
      const activeAtoMission = cmpMissions.find((x) => x.id === pickedMissionId) ?? cmpMissions[0] ?? null;
      const ato = buildTheaterAto(campaign, activeAtoMission);
      const rampCount = ato.sovietRampAircraft.length;
      cmpAtoSummary.textContent = `${ato.clockWindowLabel} · ${ato.natoFlights.length} NATO · ${ato.sovietFlights.length} Soviet · ${rampCount} Ramp Targets ▾`;
      const natoAtoCol = el('div', { class: 'oob-col' },
        el('div', { class: 'oob-head' }, `NATO 3H ATO (${ato.natoFlights.length} FLIGHTS)`),
        ...ato.natoFlights.map((fl) => el('div', { class: 'oob-card' },
          el('div', { class: 'oob-row' },
            el('strong', {}, `${fl.callsign} (${fl.count}× ${fl.aircraftLabel})`),
            el('span', { class: `oob-badge ${fl.status === 'qra-alert' ? 'dim' : 'live'}` }, `${fl.role} · ${fl.windowLabel}`)),
          el('div', { class: 'oob-loc' }, `Base: ${fl.baseId} · Status: ${fl.status.toUpperCase()}`),
          el('div', { class: 'oob-note' }, fl.targetSummary),
        )));
      const rampByBase = new Map<string, typeof ato.sovietRampAircraft>();
      for (const r of ato.sovietRampAircraft) {
        const arr = rampByBase.get(r.airfieldId) ?? [];
        arr.push(r);
        rampByBase.set(r.airfieldId, arr);
      }
      const sovAtoCol = el('div', { class: 'oob-col' },
        el('div', { class: 'oob-head' }, `SOVIET 3H ATO & VULNERABLE RAMP AIRCRAFT (${rampCount} ON GROUND)`),
        ...ato.sovietFlights.map((fl) => el('div', { class: 'oob-card' },
          el('div', { class: 'oob-row' },
            el('strong', {}, `${fl.callsign} (${fl.count}× ${fl.aircraftLabel})`),
            el('span', { class: `oob-badge ${fl.status === 'qra-alert' ? 'warn' : 'hot'}` }, `${fl.role} · ${fl.windowLabel}`)),
          el('div', { class: 'oob-loc' }, `Base: ${fl.baseId} · ${fl.status.toUpperCase()}`),
          el('div', { class: 'oob-note' }, fl.targetSummary),
        )),
        ...(rampCount > 0
          ? [...rampByBase.entries()].map(([afId, list]) => el('div', { class: 'oob-card' },
              el('div', { class: 'oob-row' },
                el('strong', {}, `${afId} Ramp / Revetments (Bombable On Ground)`),
                el('span', { class: 'oob-badge hot' }, `${list.length} PARKED`)),
              el('div', { class: 'oob-ships' }, ...list.map((r) =>
                el('span', { class: 'oob-ship' }, `${r.aircraftLabel} (${r.status})`),
              ))))
          : [el('div', { class: 'oob-card' }, el('div', { class: 'oob-loc' }, 'No non-QRA Soviet ramp aircraft exposed on Icelandic airfields right now.'))]));
      cmpAtoBody.replaceChildren(natoAtoCol, sovAtoCol);

      // Squadron Roster, HAS Maintenance Queue & Low-Ordnance Depot Alerts
      cmpRosterSummary.textContent = `${sq.airframesReady}/${sq.airframesMax} Ready · ${sq.airframesInMaintenance} Maint · Crew ${sq.fatigueStatus} · Resupply ~${sq.nextResupplyHours}h ▾`;
      cmpRosterBody.replaceChildren(
        sq.maintenanceQueue.length > 0
          ? el('div', { class: 'forecast-clock warn', style: 'margin-bottom:6px;' },
              el('span', {}, `HAS Battle-Damage Queue: ${sq.maintenanceQueue.map((m) => `${m.callsign} (${m.reason}, ready in ~${m.hoursRemaining}h)`).join(' · ')}`),
              el('strong', {}, `${sq.airframesInMaintenance} IN REPAIR`))
          : el('div', { class: 'cline dim', style: 'margin-bottom:4px;' }, 'All flyable airframes cleared for combat surge; no jets in HAS battle-damage repair.'),
        ...(sq.lowOrdnanceAlerts.length > 0
          ? [el('div', { class: 'forecast-clock critical', style: 'margin-bottom:6px;' },
              el('span', {}, `Low Depot Munitions: ${sq.lowOrdnanceAlerts.join(' · ')}`),
              el('strong', {}, `RESUPPLY ~${sq.nextResupplyHours}h`))]
          : []),
        el('table', { class: 'roster-table' },
          el('thead', {}, el('tr', {},
            el('th', {}, 'Callsign'), el('th', {}, 'Pilot'), el('th', {}, 'Status'), el('th', {}, 'Sorties'), el('th', {}, 'Kills (A/N/G)'), el('th', {}, 'Awards'))),
          el('tbody', {}, ...sq.roster.map((p) => {
            const kTot = p.airKills + p.navalKills + p.groundKills;
            return el('tr', {},
              el('td', { style: p.isPlayer ? 'color:#7dff8e;font-weight:700;' : 'font-weight:600;' }, p.callsign),
              el('td', {}, `${p.rank} ${p.name}`),
              el('td', { style: p.status === 'mia' ? 'color:#ff6b63;font-weight:700;' : 'color:#9ad0ec;' }, p.status.toUpperCase()),
              el('td', {}, String(p.sorties)),
              el('td', {}, `${kTot} (${p.airKills}/${p.navalKills}/${p.groundKills})`),
              el('td', { style: 'color:#ffd24a;' }, p.medals.length > 0 ? p.medals.join(', ') : '—'));
          }))),
      );

      const recent = campaign.history.slice(0, 4);
      cmpIntelBox.replaceChildren(
        el('span', { class: 'ctitle' }, 'Theater Intelligence & Dynamic AI Log'),
        ...recent.map((line) => el('span', { class: 'cline' }, `• ${line}`)),
      );

      // Prominent Fuel Feasibility Warning Banner (No Air-to-Air Tankers!)
      if (activeFuelPlan) {
        cmpFuelBanner.hidden = false;
        cmpFuelBanner.className = `fuel-banner ${activeFuelPlan.verdict}`;
        cmpFuelBanner.setAttribute('role', activeFuelPlan.verdict === 'insufficient' ? 'alert' : 'status');
        cmpFuelBanner.replaceChildren(
          el('div', { class: 'fuel-banner-h' }, activeFuelPlan.headline),
          el('div', { class: 'fuel-banner-d' }, activeFuelPlan.detail),
        );
      } else {
        cmpFuelBanner.hidden = true;
      }

      if (activeM) {
        const isF4 = choice.aircraft === 'f-4j';
        const isLightning = choice.aircraft === 'lightning-f6';
        const crewLabel = isF4 ? 'RIO' : 'WSO';
        const radarLabel = isF4 ? 'AWG-10' : isLightning ? 'AI.23B Airpass' : 'Blue Vixen';
        const ecmLabel = isF4 ? 'ALQ-101 ECM' : 'Sky Shadow ECM';
        cmpBriefing.replaceChildren(
          el('span', { class: 'ctitle' }, `${activeM.kind}: ${activeM.title}`),
          el('span', { class: 'cline' }, activeM.briefing),
          el('span', { class: 'cline dim' }, activeM.kind === 'EVACUATION'
            ? 'Final Mission: Take off from BIKF runway, climb out, and turn West (225°-315°) out to sea — sortie auto-completes once feet-wet westbound!'
            : `Keys: Shift+N Unrefueled Cruise Skip · Shift+M Theater Map · W Cycle Waypoints/Diverts · Tab AI ${crewLabel} Menu · Z ${ecmLabel} · PageUp ${radarLabel} Mode · \\ Weapons · E Designate`),
        );
      }
      const isEvac = activeM?.kind === 'EVACUATION';
      cmpLaunchRunwayBtn.classList.toggle('on', isEvac || cmpStartMode === 'auto');
      cmpLaunchRunwayBtn.setAttribute('aria-checked', String(isEvac || cmpStartMode === 'auto'));
      cmpLaunchAirBtn.hidden = Boolean(isEvac);
      cmpLaunchIpBtn.hidden = Boolean(isEvac);
      cmpLaunchAirBtn.classList.toggle('on', !isEvac && cmpStartMode === 'air');
      cmpLaunchAirBtn.setAttribute('aria-checked', String(!isEvac && cmpStartMode === 'air'));
      cmpLaunchIpBtn.classList.toggle('on', !isEvac && cmpStartMode === 'ip');
      cmpLaunchIpBtn.setAttribute('aria-checked', String(!isEvac && cmpStartMode === 'ip'));
      if (world) fly.textContent = isEvac ? 'Evacuation Briefing →' : campaign.status === 'active' ? 'Mission Briefing →' : 'View Victory Briefing →';
    } else if (mode === 'combat') {
      const picked = combat.refresh();
      showFuelPills(picked.mission, picked.loadoutId, picked.friendly);
      if (world) fly.textContent = 'Fly';
    } else {
      for (const pill of acFuelPills.values()) pill.hidden = true;
      if (world) fly.textContent = 'Fly';
    }

    airBlock.hidden = choice.start !== 'air';
    if (world) {
      const aptOk = (id: string): boolean => world!.airfieldAvailable?.(id) ?? true;
      for (const [id, o] of aptOptions) {
        o.disabled = !aptOk(id);
        if (!aptOk(id)) o.title = 'The scenery for this airfield is not in this copy of the game';
      }
      if (!aptOk(choice.airfield)) {
        choice.airfield = 'BIKF';
        if (choice.start !== 'air') choice.start = 'auto';
        buildStartCards();
      }
      placeButtons.forEach((b, i) => {
        const p = START_PLACES[i]!;
        const ok = world!.placeAvailable(p.id);
        b.disabled = !ok;
        b.classList.toggle('na', !ok);
        b.title = ok ? '' : 'The scenery for this place is not in this copy of the game';
      });
      naNote.hidden = START_PLACES.every((p) => world!.placeAvailable(p.id));
      const picked = START_PLACES.find((p) => p.id === choice.place);
      if (picked && !world.placeAvailable(picked.id)) choice.place = START_PLACES.find((p) => world!.placeAvailable(p.id))?.id ?? 'keflavik';
    }
    const curLoadouts = opts.loadoutsFor ? opts.loadoutsFor(choice.aircraft) : opts.loadouts;
    if (!curLoadouts.some((l) => l.id === choice.loadout && !l.comingIn)) choice.loadout = curLoadouts.find((l) => !l.comingIn)?.id ?? choice.loadout;
    for (const r of refreshers) r();
    if (!opts.targets.some((t) => t.value === choice.target)) choice.target = 'none';
    const tc = parseTargetChoice(choice.target);
    choice.realism = { ...realism };
    if (mode === 'campaign') {
      const activeM = cmpMissions.find((x) => x.id === pickedMissionId);
      const acName = aircraftNameOf(choice.aircraft);
      summary.textContent = activeM
        ? `Day ${campaign.day} T${campaign.turn} · ${acName} · ${activeM.kind}: ${activeM.title} · ${describeRealism(realism)}`
        : `Operation Northern Watch · ${acName}`;
    } else if (mode === 'combat') {
      const m = combat.apply();
      const loadName = curLoadouts.find((l) => l.id === choice.loadout)?.name ?? choice.loadout;
      summary.textContent = `Combat quick start · ${aircraftNameOf(choice.aircraft)} · ${m ? `${m.kind}: ${m.targetName}` : ''} · ${loadName} · ${describeRealism(realism)}`;
    } else {
      summary.textContent = `${describeChoice(choice, curLoadouts.find((l) => l.id === choice.loadout)?.name, tc ? opts.targetName?.(tc.id) : undefined)} · ${describeRealism(realism)}`;
    }
  };

  buildStartCards();
  refresh();

  return new Promise<MissionScreenResult>((resolve) => {
    let ready = false;
    const go = (openBriefing = false): void => {
      if (!ready) return;
      if (mode === 'campaign') {
        applyCampaignToChoice();
        campaign.difficulty = realism.enemySkill;
        choice.difficulty = realism.enemySkill;
        choice.realism = { ...realism };
        saveCampaign(campaign);
      } else if (mode === 'combat') {
        combat.apply();
        choice.realism = { ...realism };
      } else {
        delete choice.campaign;
        choice.difficulty = realism.enemySkill;
        choice.realism = { ...realism };
      }
      window.removeEventListener('keydown', onKey);
      const final = sanitizeChoice(choice);
      saveChoice(final);
      root.classList.add('leaving');
      window.setTimeout(() => {
        root.hidden = true;
        root.classList.remove('leaving');
        root.replaceChildren();
        resolve(openBriefing ? { ...final, openBriefing: true } : final);
      }, 180);
    };
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (e.code === 'Enter' && !(t && (t.tagName === 'BUTTON' || t.tagName === 'INPUT' || t.tagName === 'SELECT'))) go();
    };
    window.addEventListener('keydown', onKey);
    fly.addEventListener('click', () => go());
    briefBtn.addEventListener('click', () => go(true));
    opts.worldReady.then((w) => {
      world = w;
      ready = true;
      fly.disabled = false;
      briefBtn.disabled = false;
      fly.textContent = mode === 'campaign' ? 'Mission Briefing →' : 'Fly';
      refresh();
      fly.focus({ preventScroll: true });
    });
  });
}

/** In flight: ask whether to end the flight (in Campaign mode, resolves the turn and opens the Debrief). */
export function confirmEndMission(isCampaign = false): Promise<boolean> {
  const dialog = document.getElementById('endmission') as HTMLElement;
  const yes = el('button', { type: 'button', class: 'fly small' }, isCampaign ? 'End Sortie & Debrief' : 'End flight');
  const no = el('button', { type: 'button', class: 'card' }, 'Keep flying');
  dialog.replaceChildren(el('div', { class: 'box' },
    el('h2', {}, isCampaign ? 'End sortie and advance campaign turn?' : 'End this flight?'),
    el('p', {}, isCampaign
      ? 'All ships, SAMs and vehicles you destroyed (and recon progress) will be recorded, the Soviet fleet & frontlines will advance, and you will see the debrief.'
      : 'You will go back to the home screen. Press Y to end the flight, or N or Esc to keep flying.'),
    el('div', { class: 'buttons' }, no, yes)));
  dialog.hidden = false;
  no.focus();
  return new Promise<boolean>((resolve) => {
    const close = (v: boolean): void => {
      window.removeEventListener('keydown', onKey, true);
      dialog.hidden = true;
      dialog.replaceChildren();
      resolve(v);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.code === 'Escape' || e.code === 'KeyN') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.code === 'KeyY') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (!['Enter', 'Space', 'Tab', 'NumpadEnter'].includes(e.code)) e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    yes.addEventListener('click', () => close(true));
    no.addEventListener('click', () => close(false));
  });
}

/** Show the Campaign Turn Debrief modal after a sortie completes, then return to the Campaign Command Screen. */
export function showCampaignDebrief(debrief: TurnDebrief, nextState: CampaignState): Promise<void> {
  const dialog = document.getElementById('endmission') as HTMLElement;
  const cont = el('button', { type: 'button', class: 'fly small' }, `Continue to Day ${nextState.day} · Turn ${nextState.turn}`);
  const box = el('div', { class: 'box', style: 'width:min(580px,94vw);' },
    el('h2', {}, `Sortie Debrief · Day ${debrief.day} Turn ${debrief.turnCompleted} (${debrief.outcome})`),
    el('p', { style: 'color:#e8f2f8;font-weight:600;' }, debrief.playerSummary),
    ...debrief.theaterEvents.map((ev) => el('p', { style: 'margin:4px 0;font-size:12px;' }, `• ${ev}`)),
    nextState.status !== 'active'
      ? el('p', { style: 'color:#ffd24a;font-weight:700;margin-top:10px;' }, `${nextState.status.toUpperCase()}: ${nextState.statusReason ?? ''}`)
      : null,
    el('div', { class: 'buttons', style: 'margin-top:14px;' }, cont));
  dialog.replaceChildren(box);
  dialog.hidden = false;
  cont.focus();
  return new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener('keydown', onKey, true);
      dialog.hidden = true;
      dialog.replaceChildren();
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Enter' || e.code === 'Escape' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); done(); }
    };
    window.addEventListener('keydown', onKey, true);
    cont.addEventListener('click', done);
  });
}
