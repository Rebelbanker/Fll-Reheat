import { ensureCampaignAccounting, formatCampaignClockForState, withoutRoutePoints, type CampaignState } from './engine';
import { refreshCampaignWeather } from './campaignWeather';
import { isTheaterPackId } from './theaterPacks';

// Campaign Save & Snapshot Manager for Operation Northern Watch (1986).
// Supports three complementary persistence layers so progress never gets lost in a browser-based sim:
//   1. Browser multi-slot save library (`localStorage`), including an autosave after every flight.
//   2. Direct local `savedmissions/` directory sync via the File System Access API (`showDirectoryPicker`) when available.
//   3. Universal `.sf2save.json` file export & import (works in all browsers and standalone `file://` Play-Full-Reheat.html).

export const CAMPAIGN_SAVE_FORMAT = 'sf2-northern-watch-save' as const;
export const CAMPAIGN_SAVE_VERSION = 1 as const;
export const CAMPAIGN_SAVES_STORAGE_KEY = 'sf2.campaign.saves.v2';
/** Where campaigns with three-hour turns were kept. They do not fit the war clock (ADR-066) and are removed once. */
const OBSOLETE_KEYS = ['sf2.campaign.v4', 'sf2.campaign.v4.oslo-1986', 'sf2.campaign.saves.v1'] as const;
export const CAMPAIGN_SAVE_EXT = '.sf2save.json';
const MAX_BROWSER_SAVES = 24;

export interface CampaignSaveMetadata {
  aircraft?: string;
  skin?: string;
  loadout?: string;
  missionId?: string;
  notes?: string;
  autosave?: boolean;
}

export interface CampaignSaveFile {
  format: typeof CAMPAIGN_SAVE_FORMAT;
  saveVersion: typeof CAMPAIGN_SAVE_VERSION;
  id: string;
  name: string;
  savedAt: string;
  autosave?: boolean;
  notes?: string;
  aircraft?: string;
  skin?: string;
  loadout?: string;
  missionId?: string;
  campaign: CampaignState;
}

export interface DiskCampaignSave {
  filename: string;
  save: CampaignSaveFile;
}

// Minimal structural types for File System Access API (no extra @types package required).
export interface FsWritable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}
export interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}
export interface FsDirectoryHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<FsFileHandle | { kind: string; name: string }>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
  removeEntry(name: string): Promise<void>;
}

/** Remove the campaigns of the turn-based war from this browser. Nothing else is touched. */
export function removeObsoleteSaves(): void {
  try {
    for (const key of OBSOLETE_KEYS) localStorage.removeItem(key);
  } catch {
    /* private window */
  }
}

/** Deep-clone a CampaignState safely so modifying live theater state never mutates a stored snapshot. */
export function cloneCampaignState(c: CampaignState): CampaignState {
  return JSON.parse(JSON.stringify(c)) as CampaignState;
}

/** Validate that an unknown value is a structurally sound v4 (or legacy v3) CampaignState. */
export function isValidCampaignState(v: unknown): v is CampaignState {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return (c.version === 4 || c.version === 3)
    && typeof c.day === 'number' && Number.isFinite(c.day)
    && typeof c.turn === 'number' && Number.isFinite(c.turn)
    && typeof c.phase === 'number'
    && typeof c.weather === 'string'
    && typeof c.timeOfDay === 'string'
    && typeof c.difficulty === 'string'
    && Array.isArray(c.taskForces)
    && Array.isArray(c.airfields)
    && Array.isArray(c.formations)
    && Array.isArray(c.fronts)
    && Boolean(c.score && typeof c.score === 'object');
}

/** Upgrade a legacy v3 CampaignState snapshot in-place to v4 defaults so old saved files remain loadable. */
function normalizeCampaignState(raw: CampaignState): CampaignState {
  if (raw.packId && !isTheaterPackId(raw.packId)) {
    throw new Error(`This save is from the campaign "${raw.packId}", which the game does not have now. Add or switch on the mod it came with, and load it again.`);
  }
  const c = cloneCampaignState(raw) as CampaignState & Record<string, unknown>;
  if ((c.version as number) !== 4) {
    c.version = 4;
    if (typeof c.elapsedHours !== 'number') c.elapsedHours = Math.max(0, (c.turn - 1) * 3);
    if (typeof c.territorialWatersBreached !== 'boolean') c.territorialWatersBreached = Boolean(c.hostilitiesOpen);
    if (typeof c.natoReliefArrived !== 'boolean') c.natoReliefArrived = false;
    if (!c.campaignTempo) c.campaignTempo = 'standard';
    if (!c.squadron) {
      c.squadron = {
        name: 'RAF No. 617 Sqn Detachment (NAS Keflavík)',
        homeBase: 'BIKF',
        airframesAvailable: 14,
        airframesMax: 16,
        airframesLost: 0,
        nextReplacementHour: c.elapsedHours + 12,
        sortieTempo: c.hostilitiesOpen ? 'surge' : 'routine',
      };
    }
    if (typeof c.score.airKills !== 'number') c.score.airKills = 0;
    for (const af of c.airfields) {
      if (!af.airheadStage) af.airheadStage = af.owner === 'soviet' ? (af.operational ? 'fighter-ops' : 'cratered') : 'none';
      if (af.stageNextHour === undefined) af.stageNextHour = null;
      if (af.repairCompleteHour === undefined) af.repairCompleteHour = null;
      if (af.siegeAttackerFaction === undefined) af.siegeAttackerFaction = af.owner === 'contested' ? 'soviet' : null;
    }
    for (const tf of c.taskForces) {
      if (typeof tf.anchored !== 'boolean') tf.anchored = false;
      if (typeof tf.offloadWaves !== 'number') tf.offloadWaves = tf.landed ? 1 : 0;
      if (tf.nextOffloadHour === undefined) tf.nextOffloadHour = null;
    }
  }
  if (!c.campaignTempo) c.campaignTempo = 'standard';
  for (const af of c.airfields) {
    if (af.siegeAttackerFaction === undefined) af.siegeAttackerFaction = af.owner === 'contested' ? 'soviet' : null;
  }
  const out = ensureCampaignAccounting(c);
  refreshCampaignWeather(out);
  return out;
}

/** "Day 2, 14:35Z" */
export const warTime = (c: CampaignState): string => `Day ${c.day}, ${formatCampaignClockForState(c).zuluTime}`;

/** Generate a readable default snapshot name for this moment of the war. */
export function defaultSaveName(c: CampaignState, label?: string): string {
  const clean = label?.trim();
  if (clean) return clean;
  const phaseTag = !c.hostilitiesOpen
    ? 'Peacetime Shadowing'
    : c.status === 'victory'
      ? 'Victory'
      : c.status === 'defeat'
        ? 'Evacuation'
      : c.status === 'stalemate'
        ? 'Ceasefire'
        : `Phase ${c.phase}`;
  return `${warTime(c)} · ${phaseTag}`;
}

/** Build a filesystem-safe `.sf2save.json` filename from a save name and the time of the war. */
export function saveFilename(name: string, c: CampaignState): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const prefix = `day${c.day}-${formatCampaignClockForState(c).zuluTime.replace(':', '').toLowerCase()}`;
  const base = slug && !slug.startsWith(prefix) ? `${prefix}-${slug}` : (slug || `${prefix}-campaign`);
  return `${base}${CAMPAIGN_SAVE_EXT}`;
}

/** Create a self-contained CampaignSaveFile snapshot from the active campaign state. */
export function createCampaignSave(
  campaign: CampaignState,
  name?: string,
  meta: CampaignSaveMetadata = {},
  now = new Date(),
): CampaignSaveFile {
  const finalName = defaultSaveName(campaign, name);
  const id = `save-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const save: CampaignSaveFile = {
    format: CAMPAIGN_SAVE_FORMAT,
    saveVersion: CAMPAIGN_SAVE_VERSION,
    id,
    name: finalName,
    savedAt: now.toISOString(),
    campaign: cloneCampaignState(campaign),
  };
  if (meta.autosave) save.autosave = true;
  if (meta.notes?.trim()) save.notes = meta.notes.trim();
  if (meta.aircraft) save.aircraft = meta.aircraft;
  if (meta.skin) save.skin = meta.skin;
  if (meta.loadout) save.loadout = meta.loadout;
  if (meta.missionId) save.missionId = meta.missionId;
  return save;
}

/** Serialize a CampaignSaveFile to formatted human-readable JSON for disk storage. */
export function serializeCampaignSave(save: CampaignSaveFile): string {
  return JSON.stringify({ ...save, campaign: withoutRoutePoints(save.campaign) }, null, 2);
}

/**
 * Parse and validate a saved campaign from JSON text or a parsed object.
 * Accepts both the full `CampaignSaveFile` envelope and a raw v3 `CampaignState` export.
 */
export function parseCampaignSave(input: string | unknown, fallbackName = 'Imported Campaign'): CampaignSaveFile {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new Error('Selected file is not valid JSON.');
    }
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('Save file does not contain a valid campaign object.');
  }
  const obj = raw as Record<string, unknown>;
  // Full save envelope
  if (obj.format === CAMPAIGN_SAVE_FORMAT && isValidCampaignState(obj.campaign)) {
    const c = normalizeCampaignState(obj.campaign);
    return {
      format: CAMPAIGN_SAVE_FORMAT,
      saveVersion: CAMPAIGN_SAVE_VERSION,
      id: typeof obj.id === 'string' && obj.id ? obj.id : `imp-${Date.now().toString(36)}`,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : defaultSaveName(c, fallbackName),
      savedAt: typeof obj.savedAt === 'string' && obj.savedAt ? obj.savedAt : new Date().toISOString(),
      autosave: Boolean(obj.autosave),
      notes: typeof obj.notes === 'string' ? obj.notes : undefined,
      aircraft: typeof obj.aircraft === 'string' ? obj.aircraft : undefined,
      skin: typeof obj.skin === 'string' ? obj.skin : undefined,
      loadout: typeof obj.loadout === 'string' ? obj.loadout : undefined,
      missionId: typeof obj.missionId === 'string' ? obj.missionId : undefined,
      campaign: c,
    };
  }
  // Raw CampaignState fallback
  if (isValidCampaignState(obj)) {
    return createCampaignSave(normalizeCampaignState(obj), fallbackName);
  }
  throw new Error('Unrecognized or outdated campaign save file (expected Operation Northern Watch save).');
}

/** Concise one-line theater summary for a save card. */
export function summarizeSave(save: CampaignSaveFile): string {
  const c = save.campaign;
  const shipsAlive = c.taskForces.reduce((a, tf) => a + tf.ships.filter((s) => !s.destroyed).length, 0);
  const redAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.operational).length;
  const status = c.status === 'victory' ? 'VICTORY' : c.status === 'defeat' ? 'DEFEAT' : c.status === 'stalemate' ? 'CEASEFIRE' : `Phase ${c.phase}`;
  const airheadNote = redAirheads > 0 ? `${redAirheads} Red airhead${redAirheads > 1 ? 's' : ''}` : 'no Red airheads';
  return `${warTime(c)} · ${status} · ${shipsAlive} ships afloat · ${airheadNote} · ${c.score.shipsSunk} sunk / ${c.score.sortiesFlown} sorties`;
}

/** Human-friendly timestamp for a save card. */
export function formatSaveTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ---- Layer 1: Multi-Slot Browser Save Library (`localStorage`) ----

export function listBrowserSaves(): CampaignSaveFile[] {
  try {
    const raw = localStorage.getItem(CAMPAIGN_SAVES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: CampaignSaveFile[] = [];
    for (const item of parsed) {
      try {
        valid.push(parseCampaignSave(item));
      } catch {
        /* ignore corrupted entries */
      }
    }
    return valid.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  } catch {
    return [];
  }
}

function writeBrowserSaves(list: CampaignSaveFile[]): void {
  try {
    const trimmed = list
      .slice()
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .slice(0, MAX_BROWSER_SAVES)
      .map((s) => ({ ...s, campaign: withoutRoutePoints(s.campaign) }));
    localStorage.setItem(CAMPAIGN_SAVES_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* ignore quota / private-window errors */
  }
}

export function upsertBrowserSave(save: CampaignSaveFile): CampaignSaveFile[] {
  const existing = listBrowserSaves().filter((s) => s.id !== save.id);
  const next = [save, ...existing];
  writeBrowserSaves(next);
  return listBrowserSaves();
}

export function deleteBrowserSave(id: string): CampaignSaveFile[] {
  const next = listBrowserSaves().filter((s) => s.id !== id);
  writeBrowserSaves(next);
  return next;
}

/** Save an automatic checkpoint after a flight (a flight flown again overwrites it if it lands in the same minute). */
export function recordTurnAutosave(campaign: CampaignState, aircraft?: string): CampaignSaveFile {
  const autoId = `autosave-${Math.round(campaign.elapsedHours * 60)}`;
  const save: CampaignSaveFile = {
    ...createCampaignSave(campaign, `Autosave · ${warTime(campaign)}`, { aircraft, autosave: true }),
    id: autoId,
  };
  upsertBrowserSave(save);
  return save;
}

// ---- Layer 2: Direct `savedmissions/` Folder Sync (File System Access API) ----

type PickerWindow = Window & {
  showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite'; startIn?: string }) => Promise<FsDirectoryHandle>;
  showSaveFilePicker?: (opts?: { suggestedName?: string; types?: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<FsFileHandle>;
};

let connectedDir: FsDirectoryHandle | null = null;

/** True when the browser supports connecting a local `savedmissions/` folder directly (Chrome/Edge on secure contexts). */
export function supportsDirectorySync(): boolean {
  return typeof window !== 'undefined'
    && typeof (window as PickerWindow).showDirectoryPicker === 'function'
    && window.isSecureContext;
}

export function getConnectedSaveDir(): FsDirectoryHandle | null {
  return connectedDir;
}

export function disconnectSaveDir(): void {
  connectedDir = null;
}

/** Prompt the user to pick their `savedmissions/` folder for direct read/write access. */
export async function connectSaveDirectory(): Promise<FsDirectoryHandle> {
  const w = window as PickerWindow;
  if (typeof w.showDirectoryPicker !== 'function') {
    throw new Error('Direct folder sync requires Chrome or Edge on localhost/HTTPS. Use Export / Import .json files instead.');
  }
  const dir = await w.showDirectoryPicker({ id: 'sf2-savedmissions', mode: 'readwrite' });
  connectedDir = dir;
  return dir;
}

/** Read all valid campaign save `.json` files from a connected `savedmissions/` directory. */
export async function listDiskSaves(dir: FsDirectoryHandle | null = connectedDir): Promise<DiskCampaignSave[]> {
  if (!dir) return [];
  const out: DiskCampaignSave[] = [];
  for await (const entry of dir.values()) {
    if (entry.kind !== 'file' || !entry.name.toLowerCase().endsWith('.json')) continue;
    try {
      const file = await (entry as FsFileHandle).getFile();
      const text = await file.text();
      const save = parseCampaignSave(text, entry.name.replace(/(\.sf2save)?\.json$/i, ''));
      out.push({ filename: entry.name, save });
    } catch {
      /* ignore non-save JSON files */
    }
  }
  return out.sort((a, b) => b.save.savedAt.localeCompare(a.save.savedAt));
}

/** Write a CampaignSaveFile directly into the connected `savedmissions/` folder. */
export async function writeDiskSave(save: CampaignSaveFile, dir: FsDirectoryHandle | null = connectedDir): Promise<string> {
  if (!dir) throw new Error('No savedmissions folder connected.');
  const filename = saveFilename(save.name, save.campaign);
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(serializeCampaignSave(save));
  await writable.close();
  return filename;
}

/** Delete a save file from the connected `savedmissions/` folder. */
export async function deleteDiskSave(filename: string, dir: FsDirectoryHandle | null = connectedDir): Promise<void> {
  if (!dir) return;
  await dir.removeEntry(filename);
}

// ---- Layer 3: Universal File Export & Import (Works Everywhere Including `file://`) ----

/**
 * Export a campaign snapshot as a `.sf2save.json` file.
 * Uses native `showSaveFilePicker` when available so the user can save straight into `savedmissions/`,
 * and falls back to a standard browser download everywhere else (Safari, Firefox, `file://`).
 */
export async function exportSaveToFile(save: CampaignSaveFile): Promise<string> {
  const filename = saveFilename(save.name, save.campaign);
  const text = serializeCampaignSave(save);
  const w = typeof window !== 'undefined' ? (window as PickerWindow) : null;
  if (w && typeof w.showSaveFilePicker === 'function' && window.isSecureContext) {
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'Full Reheat Operation Northern Watch Campaign Save', accept: { 'application/json': ['.sf2save.json', '.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return handle.name || filename;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      // Fall through to Blob download if picker fails on file:// or restricted context
    }
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

/** Parse one or more user-selected `.json` / `.sf2save.json` files from `<input type="file">`. */
export async function readUploadedSaveFiles(files: FileList | readonly File[]): Promise<CampaignSaveFile[]> {
  const loaded: CampaignSaveFile[] = [];
  for (const file of Array.from(files)) {
    const text = await file.text();
    const fallbackName = file.name.replace(/(\.sf2save)?\.json$/i, '');
    loaded.push(parseCampaignSave(text, fallbackName));
  }
  return loaded;
}
