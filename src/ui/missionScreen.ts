// The quick-start screen: choose aircraft, weather, time of day, where to start, fuel and graphics, then press Fly.
//
// This file is only the screen (DOM). What the choices mean lives in src/mission/mission.ts, which has no DOM and is tested on its own.
import {
  AIRCRAFT_CHOICES, FUEL_HINTS, GRAPHICS_HINTS, MISSION_STORAGE_KEY, START_ALTITUDES_FT, START_PLACES, defaultChoice, describeChoice, loadoutLine, parseTargetChoice,
  sanitizeChoice, startSpeedKt, weatherCards,
  type FuelChoice, type GraphicsChoice, type LoadoutCard, type MissionChoice, type TargetCard,
} from '../mission/mission';
import { airfieldById, airfields } from '../data/airfields';
import { runwayFrame } from '../sim';
import { TIME_OF_DAY_PRESETS, clockText } from '../sim/timeOfDay';
import { MISSION_ART } from './missionArt';

/** What the screen needs to know about the loaded world: which start places have scenery. */
export interface WorldInfo {
  placeAvailable(placeId: string): boolean;
  /** Whether an airfield's surroundings are in this copy of the game (without the `world` folder only Keflavik is). */
  airfieldAvailable?(airfieldId: string): boolean;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
/** "facing east" for a heading in degrees true. */
export const facingWords = (deg: number): string => `facing ${COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]}`;

export interface MissionScreenOptions {
  initial: MissionChoice;
  /** Settles when the world data is in (it never rejects: a failed load is reported by the game itself). The Fly button waits for it. */
  worldReady: Promise<WorldInfo>;
  /** The aircraft's loadouts (W0). Ones not flyable yet are shown greyed. */
  loadouts: LoadoutCard[];
  /** Practice targets (W3): 'none' first, then each target at each of its heights. */
  targets: TargetCard[];
  /** Name of a target id, for the summary line. */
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

/** The last choice, kept in the browser. Reading and writing are allowed to fail (private windows, blocked storage). */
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
    /* not saved: the screen simply starts from the defaults next time */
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

/**
 * Show the screen and wait for Fly. Resolves with the final choice (already saved for next time) and removes the screen.
 */
export function showMissionScreen(opts: MissionScreenOptions): Promise<MissionChoice> {
  const root = document.getElementById('mission') as HTMLElement;
  const choice = sanitizeChoice(opts.initial);
  let world: WorldInfo | null = null;
  const refreshers: Array<() => void> = [];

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

  // ---- Sections ----
  const aircraft = section('Aircraft', null,
    group('Aircraft', 'aircraft', AIRCRAFT_CHOICES.map((a) => ({ value: a.id, title: a.name, lines: [a.blurb], art: `a-${a.id}` })), 'wide'));

  const weather = section('Weather', 'The wind, the sea and the sky all follow the weather you pick. You can change it in flight with Alt+W.',
    group('Weather', 'weather', weatherCards().map((w) => ({ value: w.id, title: w.label, lines: [w.summary, w.blurb], art: `w-${w.id}` })), 'weather'));

  const time = section('Time of day', 'The sun, the colour of the sky and the sea follow it, and the sun keeps moving as you fly.',
    group('Time of day', 'timeOfDay', TIME_OF_DAY_PRESETS.map((t) => ({ value: t.id, title: t.label, lines: [`about ${clockText(t.hour)}`, t.blurb] })), 'row'));

  // The airfield and its runways. The runway cards are rebuilt whenever the airfield changes.
  const aptSelect = el('select', { class: 'aptselect', 'aria-label': 'Airfield' });
  const aptOptions = new Map<string, HTMLOptionElement>();
  const optGroups: Array<[string, boolean]> = [['Airports', true], ['Airstrips and gravel strips', false]];
  for (const [label, airport] of optGroups) {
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
    if (choice.start !== 'auto' && choice.start !== 'air') choice.start = 'auto'; // a runway number from the old airfield may not exist here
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
      const surface = rw.surface ?? 'asphalt';
      const info = `${Math.round(f.length).toLocaleString('en-US')} m ${surface}`;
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

  const fuelCards: Array<Card<FuelChoice>> = [
    { value: 'light', title: 'Light', lines: [FUEL_HINTS.light] },
    { value: 'standard', title: 'Standard', lines: [FUEL_HINTS.standard] },
    { value: 'full', title: 'Full', lines: [FUEL_HINTS.full] },
  ];
  const loadGroup = group('Loadout', 'loadout', opts.loadouts.map((l) => ({ value: l.id, title: l.name, lines: [l.blurb, loadoutLine(l)] })), 'loadouts');
  const loadButtons = Array.from(loadGroup.querySelectorAll('button'));
  opts.loadouts.forEach((l, i) => {
    if (!l.comingIn) return;
    const b = loadButtons[i]!;
    b.disabled = true;
    b.classList.add('na');
    b.title = `Not flyable yet: its weapons come in build ${l.comingIn}`;
  });
  const loadout = section('Loadout', 'What the TSR-2 carries. Stores count in its weight, drag and balance. The Sidewinders can be fired (Backspace picks one, Enter fires); greyed loadouts arrive with their weapons.', loadGroup);

  const targets = opts.targets.length > 1
    ? section('Target', 'Something to shoot at. The Bear flies a racetrack at 200 knots indicated, crossing your path about 40 km ahead. T picks it, Backspace picks a Sidewinder, Enter fires. Nothing shoots back.',
      group('Target', 'target', opts.targets.map((t) => ({ value: t.value, title: t.title, lines: t.lines })), 'loadouts'))
    : null;

  const fuel = section('Fuel', null, group('Fuel', 'fuel', fuelCards, 'row'));

  const gfxCards: Array<Card<GraphicsChoice>> = [
    { value: 'fast', title: 'Fast', lines: [GRAPHICS_HINTS.fast] },
    { value: 'balanced', title: 'Balanced', lines: [GRAPHICS_HINTS.balanced] },
    { value: 'best', title: 'Best', lines: [GRAPHICS_HINTS.best] },
  ];
  const graphics = section('Graphics', null, group('Graphics', 'graphics', gfxCards, 'row'));

  // ---- Footer ----
  const summary = el('div', { class: 'summary' });
  const fly = el('button', { type: 'button', class: 'fly', disabled: '' }, 'Loading Iceland…');
  const footer = el('footer', {}, summary, fly);

  const head = el('header', {},
    el('div', { class: 'brand' }, 'STRIKE FIGHTERS 2 MODERN'),
    el('h1', {}, 'Quick start'),
    el('p', {}, 'Free flight over Iceland, with a practice target if you want one. Nothing shoots back, no mission to fail. Pick what you want to fly and press Fly.'));

  root.replaceChildren(el('div', { class: 'sheet' }, head, aircraft, weather, time, start, loadout, targets, fuel, graphics), footer);
  root.hidden = false;

  const refresh = (): void => {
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
    // A saved or linked loadout that is not flyable (yet) falls back to the first one that is.
    if (!opts.loadouts.some((l) => l.id === choice.loadout && !l.comingIn)) choice.loadout = opts.loadouts.find((l) => !l.comingIn)?.id ?? choice.loadout;
    for (const r of refreshers) r();
    if (!opts.targets.some((t) => t.value === choice.target)) choice.target = 'none';
    const tc = parseTargetChoice(choice.target);
    summary.textContent = describeChoice(choice, opts.loadouts.find((l) => l.id === choice.loadout)?.name, tc ? opts.targetName?.(tc.id) : undefined);
  };
  buildStartCards();
  refresh();

  return new Promise<MissionChoice>((resolve) => {
    let ready = false;
    const go = (): void => {
      if (!ready) return;
      window.removeEventListener('keydown', onKey);
      const final = sanitizeChoice(choice);
      saveChoice(final);
      root.classList.add('leaving');
      window.setTimeout(() => {
        root.hidden = true;
        root.classList.remove('leaving');
        root.replaceChildren();
        resolve(final);
      }, 180);
    };
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (e.code === 'Enter' && !(t && t.tagName === 'BUTTON')) go();
    };
    window.addEventListener('keydown', onKey);
    fly.addEventListener('click', go);
    opts.worldReady.then((w) => {
      world = w;
      ready = true;
      fly.disabled = false;
      fly.textContent = 'Fly';
      refresh();
      fly.focus({ preventScroll: true });
    });
  });
}

/** In flight: ask whether to leave the flight and return to this screen. Resolves true for "end flight". */
export function confirmEndMission(): Promise<boolean> {
  const dialog = document.getElementById('endmission') as HTMLElement;
  const yes = el('button', { type: 'button', class: 'fly small' }, 'End flight');
  const no = el('button', { type: 'button', class: 'card' }, 'Keep flying');
  dialog.replaceChildren(el('div', { class: 'box' }, el('h2', {}, 'End this flight?'), el('p', {}, 'You will go back to the quick-start screen. Press Y to end the flight, or N or Esc to keep flying.'), el('div', { class: 'buttons' }, no, yes)));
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
      else if (!['Enter', 'Space', 'Tab', 'NumpadEnter'].includes(e.code)) e.stopPropagation(); // flight keys do nothing while the question is up
    };
    window.addEventListener('keydown', onKey, true);
    yes.addEventListener('click', () => close(true));
    no.addEventListener('click', () => close(false));
  });
}
