import { addModAircraft, aircraftById, aircraftLibrary, removeModAircraft } from '../data/aircraft';
import { forgetFlyable } from '../data/flyable';
import { addModWeapon, removeModWeapon, weaponLibrary } from '../data/weapons';
import { loadMods, type LoadedMod } from '../mods/modLoader';
import { modsTurnedOff, scanMods, type FolderState } from '../mods/modSources';
import { setModAircraftChoices } from '../mission/mission';

// Puts the player's mods into the game: reads them, adds their aircraft and weapons to the libraries, and lists the aircraft on the start
// screen. Called when the game starts and again whenever the player changes something on the Mods panel, always before a flight.

export interface ModListing {
  mods: Array<LoadedMod & { on: boolean; stored: boolean }>;
  folder: FolderState;
  problems: string[];
}

let inUse: { aircraft: string[]; weapons: string[]; urls: string[] } = { aircraft: [], weapons: [], urls: [] };

export async function refreshMods(): Promise<ModListing> {
  const off = modsTurnedOff();
  const scan = await scanMods();
  for (const id of inUse.aircraft) { removeModAircraft(id); forgetFlyable(id); }
  for (const id of inUse.weapons) removeModWeapon(id);
  for (const url of inUse.urls) URL.revokeObjectURL(url);
  inUse = { aircraft: [], weapons: [], urls: [] };

  const live = scan.mods.filter((m) => !off.has(m.name));
  const loaded = await loadMods(live, { aircraft: aircraftLibrary(), weapons: weaponLibrary() });
  const cards: Array<{ id: string; name: string; blurb: string }> = [];
  for (const mod of loaded) {
    for (const w of mod.weapons) { addModWeapon(w); inUse.weapons.push(w.id); }
    for (const a of mod.aircraft) {
      let url: string | null = null;
      if (a.model) {
        url = URL.createObjectURL(new Blob([(await a.model.read()) as BlobPart], { type: 'model/gltf-binary' }));
        inUse.urls.push(url);
      }
      addModAircraft(a.spec, url, a.basedOn ? aircraftById(a.basedOn) : null);
      inUse.aircraft.push(a.spec.id);
      const by = mod.author ? ` by ${mod.author}` : '';
      cards.push({ id: a.spec.id, name: a.spec.name, blurb: `From the mod "${mod.title}"${by}.${a.fromSf2 ? ' Flies on its Strike Fighters 2 numbers.' : ''}` });
    }
  }
  setModAircraftChoices(cards);

  const mods = [
    ...loaded.map((m) => ({ ...m, on: true, stored: scan.stored.has(m.folder) })),
    ...scan.mods.filter((m) => off.has(m.name)).map((m) => ({
      folder: m.name, title: m.name, author: null, version: null, description: null, readme: null, aircraft: [], weapons: [], problems: [], notes: [], on: false, stored: scan.stored.has(m.name),
    })),
  ].sort((a, b) => a.title.localeCompare(b.title));
  return { mods, folder: scan.folder, problems: scan.problems };
}
