// The "Quick Start · Combat" part of the start screen: the fixed wartime picture of Iceland, the sorties on offer, the loadout and
// where you take off from. Nothing here is saved: the battlefield is rebuilt from scratch each time (see campaign/quickCombat.ts).
import {
  QUICK_COMBAT_FRONT_X_M, createQuickCombatTheatre, friendlyNatoAirfields, generateQuickCombatMissions,
  type AirfieldStatus, type CampaignState, type GeneratedMission,
} from '../campaign/engine';
import type { MissionFuelPlan } from '../campaign/fuelPlan';
import type { DifficultyId } from '../campaign/theater';
import { loadoutLine, recommendedLoadoutForAircraft, type LoadoutCard, type MissionChoice } from '../mission/mission';
import { DEFAULT_VIEWPORT, drawCampaignStrategicMap, fitViewportToWaypoints } from './theaterMap';

export interface CombatPanelDeps {
  /** The start screen's live choice: aircraft, weather and time of day are read from it. */
  choice: MissionChoice;
  loadoutsFor: (aircraftId: string) => LoadoutCard[];
  difficulty: () => DifficultyId;
  groundAt: () => ((x: number, y: number) => number) | undefined;
  fuelEvaluator?: (aircraftId: string, loadoutId: string, mission: GeneratedMission, friendly: readonly AirfieldStatus[]) => MissionFuelPlan;
  /** Weather and time-of-day pickers, built by the start screen so they stay in step with the free-flight ones. */
  weatherSection: HTMLElement;
  timeSection: HTMLElement;
  /** Redraw the whole start screen after a pick; `fromMouse` moves keyboard focus back to the Fly button. */
  changed: (fromMouse: boolean) => void;
}

export interface CombatPanel {
  element: HTMLElement;
  /** Pick the recommended loadout again (after the aircraft or the mission changes). */
  resetLoadout(): void;
  /** Write the picked sortie into the choice. Returns the mission, or null if there is none. */
  apply(): GeneratedMission | null;
  /** Redraw cards, map and fuel check. Returns what the aircraft cards need for their fuel badges. */
  refresh(): { mission: GeneratedMission | null; friendly: readonly AirfieldStatus[]; loadoutId: string };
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

const section = (title: string, hint: string | null, ...body: Child[]): HTMLElement =>
  el('section', {}, el('h2', {}, title), hint ? el('p', { class: 'shint' }, hint) : null, ...body);

const radio = (on: boolean, b: HTMLElement): void => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-checked', String(on));
};

const MAP_W = 920;
const MAP_H = 420;

export function createCombatPanel(deps: CombatPanelDeps): CombatPanel {
  const { choice } = deps;

  let theatreKey = '';
  let theatre!: CampaignState;
  let missions: GeneratedMission[] = [];
  const rebuildTheatre = (): void => {
    const key = `${deps.difficulty()}|${choice.weather}|${choice.timeOfDay}`;
    if (key === theatreKey) return;
    theatreKey = key;
    theatre = createQuickCombatTheatre({ difficulty: deps.difficulty(), weather: choice.weather, timeOfDay: choice.timeOfDay });
    missions = generateQuickCombatMissions(theatre);
  };
  rebuildTheatre();

  let missionId = missions.find((m) => m.id === choice.campaign)?.id ?? missions[0]?.id ?? '';
  const current = (): GeneratedMission | null => missions.find((m) => m.id === missionId) ?? missions[0] ?? null;
  const flyable = (): LoadoutCard[] => deps.loadoutsFor(choice.aircraft).filter((l) => !l.comingIn);
  const recommended = (): string => {
    const m = current();
    const list = deps.loadoutsFor(choice.aircraft);
    return m ? recommendedLoadoutForAircraft(m.kind, m.recommendedLoadout, list) : (flyable()[0]?.id ?? '');
  };
  // Coming back to the screen after a combat sortie keeps the loadout that was flown.
  let loadoutId = choice.campaign === missionId && flyable().some((l) => l.id === choice.loadout) ? choice.loadout : recommended();
  let startMode: 'auto' | 'air' | 'ip' = choice.start === 'ip' ? 'ip' : choice.start === 'air' ? 'air' : 'auto';

  // ---- Situation map ----
  const canvas = el('canvas', { width: String(MAP_W), height: String(MAP_H), 'aria-label': 'Situation map' });
  canvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:10px;border:1px solid rgba(124,196,255,0.28);background:#071828;';
  let fitMission = false;
  const drawMap = (): void => {
    const m = current();
    drawCampaignStrategicMap(canvas, theatre, m, null, {
      groundAt: deps.groundAt(),
      viewport: fitMission && m
        ? fitViewportToWaypoints([{ x: 0, y: 0 }, { x: m.ipX, y: m.ipY }, { x: m.targetX, y: m.targetY }], MAP_W / MAP_H)
        : { ...DEFAULT_VIEWPORT },
      fogOfWar: false,
      holdLineXM: QUICK_COMBAT_FRONT_X_M,
    });
    wholeBtn.classList.toggle('on', !fitMission);
    fitBtn.classList.toggle('on', fitMission);
  };
  const wholeBtn = el('button', { type: 'button', class: 'mpill' }, 'Whole Theatre');
  const fitBtn = el('button', { type: 'button', class: 'mpill' }, 'Zoom to Mission');
  wholeBtn.addEventListener('click', () => { fitMission = false; drawMap(); });
  fitBtn.addEventListener('click', () => { fitMission = true; drawMap(); });
  const mapBar = el('div', { class: 'map-toolbar', style: 'margin-bottom:6px;' },
    el('div', { class: 'map-tb-group' }, el('span', { class: 'map-tb-lbl' }, 'CHART:'), wholeBtn, fitBtn));

  // ---- Missions ----
  const fuelBanner = el('div', { class: 'fuel-banner ok' });
  const missionWrap = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'Combat missions' });
  const briefing = el('div', { class: 'card on' });
  const missionButtons = new Map<string, HTMLButtonElement>();
  let builtFor: GeneratedMission[] | null = null;
  const buildMissionCards = (): void => {
    if (builtFor === missions) return;
    builtFor = missions;
    missionButtons.clear();
    missionWrap.replaceChildren();
    for (const m of missions) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        el('span', { class: 'cline dim' }, m.kind),
        el('span', { class: 'ctitle' }, m.title),
        el('span', { class: 'cline' }, m.summary));
      b.addEventListener('click', (ev) => {
        missionId = m.id;
        loadoutId = recommended();
        deps.changed(ev.detail > 0);
      });
      missionButtons.set(m.id, b);
      missionWrap.append(b);
    }
  };

  // ---- Loadout ----
  const loadHint = el('p', { class: 'shint' }, '');
  const loadWrap = el('div', { class: 'group loadouts', role: 'radiogroup', 'aria-label': 'Combat loadout' });
  const loadButtons = new Map<string, HTMLButtonElement>();
  let loadBuiltFor = '';
  const buildLoadoutCards = (): void => {
    if (loadBuiltFor === choice.aircraft) return;
    loadBuiltFor = choice.aircraft;
    loadButtons.clear();
    loadWrap.replaceChildren();
    for (const l of flyable()) {
      const b = el('button', { type: 'button', class: 'card', role: 'radio' },
        el('span', { class: 'ctitle' }, l.name),
        el('span', { class: 'cline' }, l.blurb),
        el('span', { class: 'cline dim' }, loadoutLine(l)));
      b.addEventListener('click', (ev) => {
        loadoutId = l.id;
        deps.changed(ev.detail > 0);
      });
      loadButtons.set(l.id, b);
      loadWrap.append(b);
    }
  };

  // ---- Departure ----
  const departureCard = (mode: 'auto' | 'air' | 'ip', title: string, line: string): HTMLButtonElement => {
    const b = el('button', { type: 'button', class: 'card', role: 'radio' },
      el('span', { class: 'ctitle' }, title),
      el('span', { class: 'cline' }, line));
    b.addEventListener('click', (ev) => {
      startMode = mode;
      deps.changed(ev.detail > 0);
    });
    return b;
  };
  const departures = {
    auto: departureCard('auto', 'Keflavik Runway Take-off', 'Launch from BIKF into the wind. Shift+N in flight skips the transit, with real fuel burn.'),
    air: departureCard('air', 'Airborne Over Keflavik (5,000 ft)', 'Already flying. Shift+N skips ahead to a point out of missile range.'),
    ip: departureCard('ip', 'In-Flight Near Objective', 'Just out of missile range, pointed at the objective. The TSR-2 starts at 200 ft with terrain following on.'),
  };

  const element = el('div', {},
    section('The Situation',
      'The Soviet fleet is off the south-east coast and Soviet forces hold East Iceland, with fighter patrols overhead. The West is NATO’s, behind I-HAWK and Rapier. Nothing you do here is saved.',
      mapBar, canvas),
    section('Mission', null, fuelBanner, missionWrap, el('h3', {}, 'Mission Summary'), briefing),
    section('Loadout', null, loadHint, loadWrap),
    section('Departure', null, el('div', { class: 'group row', role: 'radiogroup', 'aria-label': 'Departure' }, departures.auto, departures.air, departures.ip)),
    deps.weatherSection,
    deps.timeSection,
  );

  const apply = (): GeneratedMission | null => {
    rebuildTheatre();
    const m = current();
    if (!m) return null;
    if (!flyable().some((l) => l.id === loadoutId)) loadoutId = recommended();
    choice.campaign = m.id;
    choice.loadout = loadoutId;
    choice.difficulty = deps.difficulty();
    choice.start = startMode;
    choice.airfield = m.homeAirfield;
    choice.place = 'keflavik';
    choice.altitudeFt = 5000;
    choice.fuel = 'full';
    choice.target = 'none';
    return m;
  };

  const refresh: CombatPanel['refresh'] = () => {
    const m = apply();
    const friendly = friendlyNatoAirfields(theatre);
    buildMissionCards();
    buildLoadoutCards();
    for (const [id, b] of missionButtons) radio(id === m?.id, b);
    for (const [id, b] of loadButtons) radio(id === loadoutId, b);
    for (const [mode, b] of Object.entries(departures)) radio(mode === startMode, b);
    const rec = recommended();
    loadHint.textContent = `Recommended for this mission: ${flyable().find((l) => l.id === rec)?.name ?? rec}. Pick any other here, or build your own station by station under “Briefing & custom loadout”.`;
    if (m) {
      briefing.replaceChildren(
        el('span', { class: 'ctitle' }, `${m.kind}: ${m.title}`),
        el('span', { class: 'cline' }, m.briefing),
        el('span', { class: 'cline dim' }, 'Keys: Shift+N Skip Ahead · Shift+M Theatre Map · W Cycle Waypoints · T Pick Air Target · Backspace Pick Weapon · Enter Fire'));
      const plan = deps.fuelEvaluator?.(choice.aircraft, loadoutId, m, friendly);
      fuelBanner.hidden = !plan;
      if (plan) {
        fuelBanner.className = `fuel-banner ${plan.verdict}`;
        fuelBanner.setAttribute('role', plan.verdict === 'insufficient' ? 'alert' : 'status');
        fuelBanner.replaceChildren(
          el('div', { class: 'fuel-banner-h' }, plan.headline),
          el('div', { class: 'fuel-banner-d' }, plan.detail));
      }
    } else {
      fuelBanner.hidden = true;
    }
    drawMap();
    return { mission: m, friendly, loadoutId };
  };

  return { element, resetLoadout: () => { loadoutId = recommended(); }, apply, refresh };
}
