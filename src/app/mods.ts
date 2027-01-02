import { addModCampaign, removeModCampaign } from '../campaign/theaterPacks';
import { addModAircraft, aircraftById, aircraftLibrary, removeModAircraft } from '../data/aircraft';
import { rawCampaigns } from '../data/campaigns';
import { forgetFlyable } from '../data/flyable';
import { addModGun, addModLauncher, removeModGun, removeModLauncher } from '../data/armoury';
import { addModWeapon, removeModWeapon, weaponLibrary } from '../data/weapons';
import { loadMods, type LoadedMod } from '../mods/modLoader';
import type { ModFile } from '../mods/modFiles';
import { modsTurnedOff, scanMods, type FolderState } from '../mods/modSources';
import { setModAircraftChoices } from '../mission/mission';

// Puts the player's mods into the game: reads them, adds their aircraft, weapons and campaigns to the libraries, and lists the aircraft on the
// start screen. Called when the game starts and again whenever the player changes something on the Mods panel, always before a flight.

export interface ModListing {
  mods: Array<LoadedMod & { on: boolean; stored: boolean }>;
  folder: FolderState;
  problems: string[];
}

const nothing = () => ({ aircraft: [] as string[], weapons: [] as string[], guns: [] as string[], launchers: [] as string[], campaigns: [] as string[], urls: [] as string[] });
let inUse = nothing();

async function modelUrl(file: ModFile | null | undefined): Promise<string | null> {
  if (!file) return null;
  const url = URL.createObjectURL(new Blob([(await file.read()) as BlobPart], { type: 'model/gltf-binary' }));
  inUse.urls.push(url);
  return url;
}

export async function refreshMods(): Promise<ModListing> {
  const off = modsTurnedOff();
  const scan = await scanMods();
  for (const id of inUse.aircraft) { removeModAircraft(id); forgetFlyable(id); }
  for (const id of inUse.weapons) removeModWeapon(id);
  for (const id of inUse.guns) removeModGun(id);
  for (const id of inUse.launchers) removeModLauncher(id);
  for (const url of inUse.urls) URL.revokeObjectURL(url);
  for (const id of inUse.campaigns) removeModCampaign(id);
  inUse = nothing();

  const live = scan.mods.filter((m) => !off.has(m.name));
  const loaded = await loadMods(live, { aircraft: aircraftLibrary(), weapons: weaponLibrary(), campaigns: rawCampaigns() });
  const cards: Array<{ id: string; name: string; blurb: string }> = [];
  for (const mod of loaded) {
    for (const g of mod.guns) { addModGun(g); inUse.guns.push(g.id); }
    for (const l of mod.launchers) { addModLauncher(l); inUse.launchers.push(l.id); }
    for (const w of mod.weapons) { addModWeapon(w, await modelUrl(mod.weaponModels.get(w.id))); inUse.weapons.push(w.id); }
    for (const c of mod.campaigns) { addModCampaign(c.file); inUse.campaigns.push(c.file.id); }
    for (const a of mod.aircraft) {
      addModAircraft(a.spec, await modelUrl(a.model), a.basedOn ? aircraftById(a.basedOn) : null);
      inUse.aircraft.push(a.spec.id);
      const by = mod.author ? ` by ${mod.author}` : '';
      cards.push({ id: a.spec.id, name: a.spec.name, blurb: `From the mod "${mod.title}"${by}.${a.fromSf2 ? ' Flies on its Strike Fighters 2 numbers.' : ''}` });
    }
  }
  setModAircraftChoices(cards);

  const mods = [
    ...loaded.map((m) => ({ ...m, on: true, stored: scan.stored.has(m.folder) })),
    ...scan.mods.filter((m) => off.has(m.name)).map((m) => ({
      folder: m.name, title: m.name, author: null, version: null, description: null, readme: null, aircraft: [], weapons: [], weaponModels: new Map(), guns: [], launchers: [], campaigns: [], problems: [], notes: [], on: false, stored: scan.stored.has(m.name),
    })),
  ].sort((a, b) => a.title.localeCompare(b.title));
  return { mods, folder: scan.folder, problems: scan.problems };
}
