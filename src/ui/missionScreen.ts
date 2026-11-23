// The home screen: choose Campaign (Operation Northern Watch 1986 — dynamic TSR-2 GR.2 campaign)
// or Quick Start (free flight in the BAC TSR-2 GR.2 over Iceland), then press Fly.
import {
  AIRCRAFT_CHOICES, AIRCRAFT_SKINS, FUEL_HINTS, GRAPHICS_HINTS, MISSION_STORAGE_KEY, START_ALTITUDES_FT, START_PLACES, defaultChoice, describeChoice, loadoutLine, parseTargetChoice,
  sanitizeChoice, startSpeedKt, weatherCards,
  type FuelChoice, type GraphicsChoice, type LoadoutCard, type MissionChoice, type TargetCard,
} from '../mission/mission';
import { airfieldById, airfields } from '../data/airfields';
import { DIFFICULTY_PRESETS, type DifficultyId } from '../campaign/theater';
import {
  generateMissions, loadSavedCampaign, newCampaign, saveCampaign,
  type CampaignState, type GeneratedMission, type TurnDebrief,
} from '../campaign/engine';
import { runwayFrame } from '../sim';
import { TIME_OF_DAY_PRESETS, clockText } from '../sim/timeOfDay';
import { MISSION_ART } from './missionArt';
import { drawCampaignStrategicMap } from './theaterMap';

/** What the screen needs to know about the loaded world: which start places have scenery. */
export interface WorldInfo {
  placeAvailable(placeId: string): boolean;
  airfieldAvailable?(airfieldId: string): boolean;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const facingWords = (deg: number): string => `facing ${COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]}`;

export interface MissionScreenOptions {
  initial: MissionChoice;
  worldReady: Promise<WorldInfo>;
  loadouts: LoadoutCard[];
  loadoutsFor?: (aircraftId: string) => LoadoutCard[];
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

export function showMissionScreen(opts: MissionScreenOptions): Promise<MissionChoice> {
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
  let mode: 'campaign' | 'quick' = choice.campaign || loadSavedCampaign() !== null ? 'campaign' : 'campaign';
  // If user explicitly opened Quick Start previously with no saved campaign, honour quick mode unless ?cmp= was set
  if (!choice.campaign && loadSavedCampaign() === null && opts.initial.target !== 'none') mode = 'quick';

  let cmpMissions: GeneratedMission[] = generateMissions(campaign);
  let pickedMissionId = (choice.campaign && cmpMissions.some((m) => m.id === choice.campaign))
    ? choice.campaign
    : (cmpMissions[0]?.id ?? '');
  let cmpLoadoutId = cmpMissions.find((m) => m.id === pickedMissionId)?.recommendedLoadout ?? 'maritime-strike';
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
    el('span', { class: 'cline' }, 'Dynamic TSR-2 GR.2 campaign: 200 NM maritime recon, anti-ship strikes, Soviet landing on East Iceland, SEAD & ground war.'));
  const modeQuickBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Quick Start / Free Flight'),
    el('span', { class: 'cline' }, 'Free flight and weapons range practice in the BAC TSR-2 GR.2 anywhere in Iceland.'));
  const modeBar = section('Mode', null, el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Game mode' }, modeCmpBtn, modeQuickBtn));

  // ---- Dynamic Campaign Command Panel ----
  const cmpMapCanvas = el('canvas', { width: '920', height: '420' }) as HTMLCanvasElement;
  cmpMapCanvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:10px;border:1px solid rgba(124,196,255,0.28);background:#071828;margin-bottom:10px;';
  const cmpStatusBar = el('div', { class: 'card on' });
  const cmpIntelBox = el('div', { class: 'card' });
  const cmpDiffWrap = el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Campaign difficulty' });
  const cmpDiffBtns = new Map<DifficultyId, HTMLButtonElement>();
  for (const d of DIFFICULTY_PRESETS) {
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      el('span', { class: 'ctitle' }, d.label),
      el('span', { class: 'cline' }, d.blurb));
    b.addEventListener('click', () => {
      campaign.difficulty = d.id;
      saveCampaign(campaign);
      refresh();
    });
    cmpDiffBtns.set(d.id, b);
    cmpDiffWrap.append(b);
  }
  const newCmpBtn = el('button', { type: 'button', class: 'card' },
    el('span', { class: 'ctitle' }, 'Start New Campaign (Day 1 · 200 NM Fleet)'),
    el('span', { class: 'cline' }, 'Reset theater to Day 1 Turn 1 with Soviet Task Forces 200 NM east of Iceland.'));
  newCmpBtn.addEventListener('click', () => {
    campaign = newCampaign(campaign.difficulty, Math.floor(Date.now() % 100000));
    saveCampaign(campaign);
    cmpMissions = generateMissions(campaign);
    pickedMissionId = cmpMissions[0]?.id ?? '';
    cmpLoadoutId = cmpMissions[0]?.recommendedLoadout ?? 'maritime-strike';
    refresh();
  });

  const cmpMissionWrap = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'Available TSR-2 missions' });
  const cmpBriefing = el('div', { class: 'card on' });

  const cmpLoadoutWrap = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'TSR-2 campaign loadout' });
  const cmpLoadBtns = new Map<string, HTMLButtonElement>();
  const flyableLoadouts = opts.loadouts.filter((l) => !l.comingIn);
  for (const l of flyableLoadouts) {
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      el('span', { class: 'ctitle' }, l.name),
      el('span', { class: 'cline' }, l.blurb),
      el('span', { class: 'cline dim' }, loadoutLine(l)));
    b.addEventListener('click', () => {
      cmpLoadoutId = l.id;
      refresh();
    });
    cmpLoadBtns.set(l.id, b);
    cmpLoadoutWrap.append(b);
  }

  const cmpLaunchRunwayBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Keflavik Runway Take-off'),
    el('span', { class: 'cline' }, 'Launch from BIKF runway into the wind. Press Alt+N in flight to skip transit to the IP with real fuel burn.'));
  const cmpLaunchAirBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'Airborne Over Keflavik (5,000 ft)'),
    el('span', { class: 'cline' }, 'Start already airborne heading east; press Alt+N anytime to jump straight to the mission IP.'));
  const cmpLaunchIpBtn = el('button', { type: 'button', class: 'card', role: 'radio' },
    el('span', { class: 'ctitle' }, 'In-Flight Near Objective (15 NM)'),
    el('span', { class: 'cline' }, 'Start trimmed and airborne 15 NM from the objective, pointed straight in with radar & WSO hot (fast testing).'));
  cmpLaunchRunwayBtn.addEventListener('click', () => { cmpStartMode = 'auto'; refresh(); });
  cmpLaunchAirBtn.addEventListener('click', () => { cmpStartMode = 'air'; refresh(); });
  cmpLaunchIpBtn.addEventListener('click', () => { cmpStartMode = 'ip'; refresh(); });

  const campaignPanel = el('div', {},
    section('Theater Situation · Iceland & 200 NM Offshore Envelope',
      'You fly the BAC TSR-2 GR.2. All other NATO (BAC Lightning F.6 QRA, F-15C CAP, C-130/C-141/VC10 Atlantic cargo, E-3A AWACS) and Soviet aircraft operate dynamically around you.',
      cmpMapCanvas, cmpStatusBar, cmpIntelBox),
    section('Active TSR-2 GR.2 Tasking (This Turn)', 'Generated from live fleet and frontline positions. Pick your mission, adjust your TSR-2 loadout if desired, and press Fly.', cmpMissionWrap, el('h3', {}, 'Mission Briefing'), cmpBriefing),
    section('TSR-2 GR.2 Ordnance Loadout', 'Pre-selected for this mission; you can swap to any flyable TSR-2 GR.2 loadout.', cmpLoadoutWrap),
    section('Departure', null, el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Departure' }, cmpLaunchRunwayBtn, cmpLaunchAirBtn, cmpLaunchIpBtn)),
    section('Campaign Difficulty & Controls', 'Difficulty adjusts Soviet SAM reaction times, pilot skill and warhead lethality.', cmpDiffWrap, el('div', { style: 'margin-top:10px' }, newCmpBtn)),
  );

  const rebuildCampaignMissions = (): void => {
    cmpMissions = generateMissions(campaign);
    if (!cmpMissions.some((m) => m.id === pickedMissionId)) {
      pickedMissionId = cmpMissions[0]?.id ?? '';
      cmpLoadoutId = cmpMissions[0]?.recommendedLoadout ?? cmpLoadoutId;
    }
    cmpMissionWrap.replaceChildren();
    for (const m of cmpMissions) {
      const b = el('button', { type: 'button', class: `card${m.id === pickedMissionId ? ' on' : ''}`, role: 'radio', 'aria-checked': String(m.id === pickedMissionId) },
        el('span', { class: 'cline dim' }, `${m.kind} · Turn ${m.turn} · ${m.weather}, ${m.timeOfDay}`),
        el('span', { class: 'ctitle' }, m.title),
        el('span', { class: 'cline' }, m.summary));
      b.addEventListener('click', (ev) => {
        pickedMissionId = m.id;
        cmpLoadoutId = m.recommendedLoadout;
        refresh();
        if (ev.detail > 0) fly.focus({ preventScroll: true });
      });
      cmpMissionWrap.append(b);
    }
  };

  const applyCampaignToChoice = (): GeneratedMission | null => {
    const m = cmpMissions.find((x) => x.id === pickedMissionId) ?? cmpMissions[0] ?? null;
    if (!m) return null;
    choice.aircraft = 'tsr2';
    choice.campaign = m.id;
    choice.difficulty = campaign.difficulty;
    choice.loadout = cmpLoadoutId;
    choice.weather = m.weather;
    choice.timeOfDay = m.timeOfDay;
    choice.start = cmpStartMode;
    choice.airfield = m.homeAirfield;
    choice.place = 'keflavik';
    choice.altitudeFt = 5000;
    choice.fuel = m.transitAltFt >= 20_000 ? 'full' : 'standard';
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
    for (const l of list) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        el('span', { class: 'ctitle' }, l.name),
        el('span', { class: 'cline' }, l.blurb),
        el('span', { class: 'cline dim' }, loadoutLine(l)));
      if (l.comingIn) {
        b.disabled = true;
        b.classList.add('na');
        b.title = `Not flyable yet: its weapons come in build ${l.comingIn}`;
      } else {
        b.addEventListener('click', (ev) => {
          choice.loadout = l.id;
          refresh();
          if (ev.detail > 0) fly.focus({ preventScroll: true });
        });
      }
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
  for (const ac of AIRCRAFT_CHOICES) {
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      MISSION_ART[`a-${ac.id}`] ? thumb(`a-${ac.id}`) : null,
      el('span', { class: 'ctitle' }, ac.name),
      el('span', { class: 'cline' }, ac.blurb));
    b.addEventListener('click', (ev) => {
      choice.aircraft = ac.id;
      rebuildSkins();
      rebuildLoadouts();
      refresh();
      if (ev.detail > 0) fly.focus({ preventScroll: true });
    });
    acButtons.set(ac.id, b);
    acWrap.append(b);
  }
  refreshers.push(() => {
    for (const [v, b] of acButtons) {
      const on = choice.aircraft === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    }
  });
  const aircraft = section('Aircraft', 'Free Flight aircraft selector (Operation Northern Watch Campaign remains BAC TSR-2 GR.2).', acWrap);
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

  const quickPanel = el('div', {}, aircraft, skinSection, weather, time, start, loadout, targets ?? '', fuel);

  const graphics = section('Graphics', null, group('Graphics', 'graphics', [
    { value: 'fast', title: 'Fast', lines: [GRAPHICS_HINTS.fast] },
    { value: 'balanced', title: 'Balanced', lines: [GRAPHICS_HINTS.balanced] },
    { value: 'best', title: 'Best', lines: [GRAPHICS_HINTS.best] },
  ], 'row'));

  modeCmpBtn.addEventListener('click', () => { mode = 'campaign'; refresh(); });
  modeQuickBtn.addEventListener('click', () => {
    mode = 'quick';
    delete choice.campaign;
    delete choice.difficulty;
    rebuildSkins();
    rebuildLoadouts();
    refresh();
  });

  // ---- Footer ----
  const summary = el('div', { class: 'summary' });
  const fly = el('button', { type: 'button', class: 'fly', disabled: '' }, 'Loading Iceland…');
  const footer = el('footer', {}, summary, fly);

  const head = el('header', {},
    el('div', { class: 'brand' }, 'STRIKE FIGHTERS 2 MODERN · ICELAND 1986'),
    el('h1', {}, 'Operation Northern Watch'),
    el('p', {}, 'Fly the 1986 BAC TSR-2 GR.2 in a dynamic Cold War campaign defending Iceland against a Soviet Northern Fleet amphibious invasion, or pick Quick Start for free flight.'));

  root.replaceChildren(el('div', { class: 'sheet' }, head, modeBar, campaignPanel, quickPanel, graphics), footer);
  root.hidden = false;

  const refresh = (): void => {
    modeCmpBtn.classList.toggle('on', mode === 'campaign');
    modeCmpBtn.setAttribute('aria-checked', String(mode === 'campaign'));
    modeQuickBtn.classList.toggle('on', mode === 'quick');
    modeQuickBtn.setAttribute('aria-checked', String(mode === 'quick'));
    campaignPanel.hidden = mode !== 'campaign';
    quickPanel.hidden = mode !== 'quick';

    if (mode === 'campaign') {
      rebuildCampaignMissions();
      const activeM = applyCampaignToChoice();
      drawCampaignStrategicMap(cmpMapCanvas, campaign, activeM);

      const phaseNames: Record<number, string> = {
        1: campaign.hostilitiesOpen ? 'Phase 1 · Surprise Invasion & VDV Airhead' : 'Phase 1 · Cold War Shadowing (Weapons Hold)',
        2: 'Phase 2 · East Iceland Airfields & Beachheads',
        3: 'Phase 3 · Battle for Iceland (Ring Road Fronts)',
        4: 'Phase 4 · Endgame',
      };
      const shipsAlive = campaign.taskForces.reduce((a, tf) => a + tf.ships.filter((s) => !s.destroyed).length, 0);
      const groundAlive = campaign.formations.filter((f) => f.kind !== 'airfield').reduce((a, f) => a + f.units.filter((u) => !u.destroyed).length, 0);
      const redAirheads = campaign.airfields.filter((a) => a.owner === 'soviet' && a.operational).map((a) => a.id);
      const airStatus = !campaign.hostilitiesOpen
        ? 'ROE: Peacetime Shadowing (Fleet Holding Fire)'
        : redAirheads.length > 0
          ? `Soviet Airhead ACTIVE (${redAirheads.join(', ')}) — MiG-29/Su-27 Airborne!`
          : 'Soviet East Airheads NEUTRALIZED — Kola Fighters Out of Range';
      cmpStatusBar.replaceChildren(
        el('span', { class: 'ctitle' }, `Day ${campaign.day} · Turn ${campaign.turn} · ${phaseNames[campaign.phase]} · ${campaign.weather.toUpperCase()} / ${campaign.timeOfDay.toUpperCase()}`),
        el('span', { class: 'cline' },
          campaign.status === 'victory' ? `CAMPAIGN VICTORY — ${campaign.statusReason}`
            : campaign.status === 'defeat' ? `CAMPAIGN DEFEAT — ${campaign.statusReason}`
            : `1986 Northern Fleet: ${shipsAlive} warships/LSTs · ${groundAlive} ground/SAM units · ${airStatus} · Score: ${campaign.score.shipsSunk} ships, ${campaign.score.airfieldsDisabled} airfields, ${campaign.score.samsDestroyed} SAMs`),
      );
      const recent = campaign.history.slice(0, 4);
      cmpIntelBox.replaceChildren(
        el('span', { class: 'ctitle' }, 'Theater Intelligence & Dynamic AI Activity'),
        ...recent.map((line) => el('span', { class: 'cline' }, `• ${line}`)),
      );
      if (activeM) {
        cmpBriefing.replaceChildren(
          el('span', { class: 'ctitle' }, `${activeM.kind}: ${activeM.title}`),
          el('span', { class: 'cline' }, activeM.briefing),
          el('span', { class: 'cline dim' }, `Keys: Alt+N Autopilot Skip to IP / RTB · Alt+M Theater Map · Tab AI WSO Menu · Z Sky Shadow ECM · PageUp Blue Vixen Mode · \\ Cycle A/G Weapons · E Designate Target · Enter Fire`),
        );
      }
      for (const [id, b] of cmpDiffBtns) {
        b.classList.toggle('on', id === campaign.difficulty);
        b.setAttribute('aria-checked', String(id === campaign.difficulty));
      }
      for (const [id, b] of cmpLoadBtns) {
        b.classList.toggle('on', id === cmpLoadoutId);
        b.setAttribute('aria-checked', String(id === cmpLoadoutId));
      }
      cmpLaunchRunwayBtn.classList.toggle('on', cmpStartMode === 'auto');
      cmpLaunchRunwayBtn.setAttribute('aria-checked', String(cmpStartMode === 'auto'));
      cmpLaunchAirBtn.classList.toggle('on', cmpStartMode === 'air');
      cmpLaunchAirBtn.setAttribute('aria-checked', String(cmpStartMode === 'air'));
      cmpLaunchIpBtn.classList.toggle('on', cmpStartMode === 'ip');
      cmpLaunchIpBtn.setAttribute('aria-checked', String(cmpStartMode === 'ip'));
      if (world) fly.textContent = campaign.status === 'active' ? 'Mission Briefing →' : 'View Epilogue Briefing →';
    } else {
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
    if (mode === 'campaign') {
      const activeM = cmpMissions.find((x) => x.id === pickedMissionId);
      summary.textContent = activeM
        ? `Day ${campaign.day} T${campaign.turn} · ${activeM.kind}: ${activeM.title} · TSR-2 GR.2 (${opts.loadouts.find((l) => l.id === cmpLoadoutId)?.name ?? cmpLoadoutId})`
        : 'Operation Northern Watch';
    } else {
      summary.textContent = describeChoice(choice, curLoadouts.find((l) => l.id === choice.loadout)?.name, tc ? opts.targetName?.(tc.id) : undefined);
    }
  };

  buildStartCards();
  refresh();

  return new Promise<MissionChoice>((resolve) => {
    let ready = false;
    const go = (): void => {
      if (!ready) return;
      if (mode === 'campaign') {
        applyCampaignToChoice();
        saveCampaign(campaign);
      } else {
        delete choice.campaign;
        delete choice.difficulty;
      }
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
      ? 'All ships, SAMs and vehicles you destroyed (and recon progress) will be recorded, the Soviet fleet & frontlines will advance 6 hours, and you will see the debrief.'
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
