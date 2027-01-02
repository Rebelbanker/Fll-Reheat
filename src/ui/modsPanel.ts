import type { ModListing } from '../app/mods';
import { addMods, chooseModsFolder, forgetModsFolder, removeStoredMod, setModOn, unlockModsFolder } from '../mods/modSources';

// The Mods part of the start screen: choose the mods folder, add a zip, turn mods on and off, and read who made them and what went wrong.
// Everything a mod says about itself is shown as plain text.

type Child = Node | string | null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids.filter((k): k is Node | string => k !== null));
  return e;
}

export interface ModsPanelOptions {
  listing: ModListing;
  /** Read the mods again and put them in the game. */
  refresh(): Promise<ModListing>;
  /** The aircraft and campaigns on offer have changed. */
  changed(): void;
}

export function buildModsPanel(opts: ModsPanelOptions): HTMLElement {
  let listing = opts.listing;
  const status = el('p', { class: 'mod-status', role: 'status' });
  const buttons = el('div', { class: 'mod-buttons' });
  const list = el('div', { class: 'mod-list' });
  const body = el('div', { class: 'mods' }, buttons, status, list);

  const again = async (work: () => Promise<string | void>): Promise<void> => {
    body.classList.add('busy');
    status.textContent = 'Reading mods...';
    let said: string | void;
    try {
      said = await work();
      listing = await opts.refresh();
      opts.changed();
    } catch (e) {
      said = (e as Error).message;
    }
    draw();
    if (said) status.textContent = said;
    body.classList.remove('busy');
  };
  const button = (label: string, work: () => Promise<string | void>): HTMLButtonElement => {
    const b = el('button', { type: 'button' }, label);
    b.addEventListener('click', () => void again(work));
    return b;
  };

  const zipInput = el('input', { type: 'file', accept: '.zip,application/zip', multiple: '', hidden: '' });
  const dirInput = el('input', { type: 'file', webkitdirectory: '', hidden: '' });
  for (const input of [zipInput, dirInput]) {
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
      input.value = '';
      if (files.length > 0) void again(async () => `Added ${(await addMods(files)).join(', ')}.`);
    });
  }
  const pick = (label: string, input: HTMLInputElement): HTMLButtonElement => {
    const b = el('button', { type: 'button' }, label);
    b.addEventListener('click', () => input.click());
    return b;
  };
  body.addEventListener('dragover', (e) => e.preventDefault());
  body.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.zip$/i.test(f.name)).map((file) => ({ path: file.name, file }));
    if (files.length > 0) void again(async () => `Added ${(await addMods(files)).join(', ')}.`);
    else status.textContent = 'Drop a .zip file here, or use the buttons for a folder.';
  });

  const card = (m: ModListing['mods'][number]): HTMLElement => {
    const box = el('input', { type: 'checkbox', 'aria-label': `Use ${m.title}` });
    box.checked = m.on;
    box.addEventListener('change', () => void again(async () => setModOn(m.folder, box.checked)));
    const by = [m.version ? `version ${m.version}` : null, m.author ? `by ${m.author}` : null].filter(Boolean).join(', ');
    const has = [...m.aircraft.map((a) => a.spec.name), ...m.weapons.map((w) => w.name), ...m.guns.map((g) => `${g.name} (gun)`), ...m.launchers.map((l) => `${l.name} (rack)`), ...m.campaigns.map((c) => `${c.file.name} (campaign)`)].join(', ');
    const out = el('div', { class: m.on ? 'mod' : 'mod off' },
      el('label', {}, box, el('strong', {}, m.title), by ? el('span', { class: 'mod-by' }, by) : null),
      m.on ? null : el('p', {}, 'Turned off.'),
      m.description ? el('p', {}, m.description) : null,
      has ? el('p', {}, `In the game: ${has}.`) : null,
      ...m.problems.map((p) => el('p', { class: 'mod-bad' }, `Left out. ${p}`)),
      ...m.notes.map((p) => el('p', { class: 'mod-note' }, p)),
      m.readme ? el('details', {}, el('summary', {}, 'Read me and credits'), el('pre', {}, m.readme)) : null);
    if (m.stored) out.append(button('Remove', async () => { await removeStoredMod(m.folder); return `${m.title} was removed.`; }));
    return out;
  };

  const draw = (): void => {
    const f = listing.folder;
    const parts: HTMLElement[] = [];
    if (f.state === 'none') parts.push(button('Choose mods folder', async () => { await chooseModsFolder(); }));
    if (f.state === 'locked') parts.push(button(`Open "${f.name}" again`, unlockModsFolder));
    if (f.state === 'open') parts.push(button(`Read "${f.name}" again`, async () => undefined));
    if (f.state === 'open' || f.state === 'locked') parts.push(button('Stop using this folder', forgetModsFolder));
    parts.push(pick('Add a .zip', zipInput), pick('Add a folder', dirInput));
    buttons.replaceChildren(...parts);
    status.textContent = f.state === 'locked'
      ? `The browser needs one click before it opens "${f.name}" again.`
      : listing.mods.length === 0 ? 'No mods yet. Put each mod in its own folder inside one mods folder, then choose that folder.' : '';
    list.replaceChildren(...listing.problems.map((p) => el('p', { class: 'mod-bad' }, p)), ...listing.mods.map(card));
  };
  draw();
  body.append(zipInput, dirInput);
  return body;
}
