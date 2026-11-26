import type { CampaignState, GeneratedMission, TurnDebrief } from '../campaign/engine';
import { buildBriefingDossier } from '../campaign/narrative';
import { createCampaignSave, exportSaveToFile, upsertBrowserSave } from '../campaign/saves';
import { AIRCRAFT_CHOICES, AIRCRAFT_SKINS, loadoutLine, realismForChoice, type LoadoutCard, type MissionChoice } from '../mission/mission';
import { describeRealism } from '../mission/realism';
import { drawCampaignStrategicMap } from './theaterMap';

// Dedicated full-screen 1986 RAF / NATO Mission Briefing Room & Post-Sortie Narrative Debrief.

export type BriefingResult = 'launch' | 'launch-ip' | 'back' | 'new-campaign';

export interface MissionBriefingOptions {
  campaign: CampaignState;
  mission: GeneratedMission;
  choice: MissionChoice;
  aircraftName?: string;
  loadout?: LoadoutCard;
  weaponsList: string[];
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

/**
 * Show the full-screen RAF / NATO Mission Briefing Room before launching a Campaign sortie.
 * Displays the dynamic campaign narrative (from uncertain Soviet intentions through wartime luck,
 * airfield battles, and Victory or Evacuation of Iceland), strategic route map, flight plan,
 * live threat intelligence, and loadout tactical guidance.
 */
export function showMissionBriefing(opts: MissionBriefingOptions): Promise<BriefingResult> {
  const root = document.getElementById('mission') as HTMLElement;
  const { campaign: c, mission: m, choice, loadout, weaponsList } = opts;
  const acName = opts.aircraftName ?? AIRCRAFT_CHOICES.find((a) => a.id === choice.aircraft)?.name ?? choice.aircraft;
  const skinName = choice.skin ? AIRCRAFT_SKINS[choice.aircraft]?.find((s) => s.id === choice.skin)?.name : undefined;
  const callsign = choice.aircraft === 'f-4j' ? 'DEVIL 1' : 'VULCAN 1';
  const acLabel = skinName ? `${acName} · ${skinName}` : acName;
  const d = buildBriefingDossier(c, m, acName);

  // ---- Header ----
  const roeEl = el('span', { class: `roe-badge roe-${d.roeTone}` }, d.roeBadge);
  const topBar = el('div', { class: 'brief-top' },
    el('span', { class: 'brand' }, d.classification),
    roeEl);
  const realismDesc = describeRealism(realismForChoice(choice));
  const head = el('header', { class: 'brief-head' },
    topBar,
    el('h1', {}, `${m.kind}: ${m.title}`),
    el('p', { class: 'brief-sub' }, `Day ${c.day} · Turn ${c.turn} · ${d.zuluClock} · Weather: ${c.weather.toUpperCase()} · Realism: ${realismDesc} · Callsign: ${callsign} (${acLabel})`));

  // ---- Left Column: Dynamic War Narrative + Flight Plan + Tactical Guide ----
  const narrativeCard = el('div', { class: 'brief-box brief-narrative' },
    el('div', { class: 'brief-kicker' }, d.chapterTitle),
    el('h2', { class: 'brief-h2' }, d.situationHeadline),
    ...d.narrativeParagraphs.map((p) => el('p', { class: 'brief-p' }, p)),
    d.lastTurnBanner ? el('div', { class: 'brief-callout' }, d.lastTurnBanner) : null,
    d.luckBanner ? el('div', { class: 'brief-callout luck' }, d.luckBanner) : null);

  const wpRows = d.waypoints.map((w) => el('tr', {},
    el('td', { class: 'wp-leg' }, w.leg),
    el('td', {}, el('strong', {}, w.label), el('div', { class: 'wp-note' }, w.notes)),
    el('td', { class: 'wp-num' }, w.distNm !== null ? `${w.distNm} NM` : '—'),
    el('td', { class: 'wp-num' }, w.bearingDeg !== null ? `${String(w.bearingDeg).padStart(3, '0')}°` : '—'),
    el('td', { class: 'wp-alt' }, w.altFt)));
  const flightPlanCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'FLIGHT PLAN & PROFILE'),
    el('table', { class: 'wp-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, 'WP'), el('th', {}, 'Point / Notes'), el('th', {}, 'Leg'), el('th', {}, 'Brg'), el('th', {}, 'Altitude'))),
      el('tbody', {}, ...wpRows)));

  const departLabel = choice.start === 'ip'
    ? 'In-Flight Near Objective (15 NM)'
    : choice.start === 'air'
      ? 'Airborne over Keflavik'
      : 'Keflavik Runway';
  const tacCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'ASSIGNED LOADOUT & TACTICAL EMPLOYMENT'),
    el('div', { class: 'brief-load' },
      el('strong', {}, loadout ? `${loadout.name} (${loadoutLine(loadout)})` : choice.loadout),
      el('span', { class: 'wp-note' }, weaponsList.length > 0 ? weaponsList.join(' · ') : `Internal fuel & avionics pods · Departure: ${departLabel}`)),
    el('ul', { class: 'brief-list' }, ...d.tacticalGuidance.map((line) => el('li', {}, line))));

  const leftCol = el('div', { class: 'brief-col' }, narrativeCard, flightPlanCard, tacCard);

  // ---- Right Column: Tactical Route Map + Threat Intel + Friendly Support ----
  const mapCanvas = el('canvas', { width: '920', height: '440', class: 'brief-map' }) as HTMLCanvasElement;
  drawCampaignStrategicMap(mapCanvas, c, m);
  const mapCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'THEATER PLOT · BIKF → IP (Shift+N) → TARGET'),
    mapCanvas);

  const threatRows = d.threatIntel.map((t) => el('div', { class: `threat-row sev-${t.severity}` },
    el('div', { class: 'threat-name' }, t.name),
    el('div', { class: 'threat-det' }, t.detail)));
  const threatCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'ORDER OF BATTLE & THREAT INTELLIGENCE (1986 NORTHERN FLEET)'),
    ...threatRows);

  const supportCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'DYNAMIC NATO AIRSPACE & SUPPORT FLIGHTS'),
    el('ul', { class: 'brief-list' }, ...d.friendlySupport.map((s) => el('li', {}, s))));

  const rightCol = el('div', { class: 'brief-col' }, mapCard, threatCard, supportCard);

  // ---- Footer Buttons ----
  const backBtn = el('button', { type: 'button', class: 'card brief-btn' }, '← Back to Command Map');
  const resetBtn = c.status !== 'active'
    ? el('button', { type: 'button', class: 'card brief-btn' }, 'Start New Campaign (Day 1)')
    : null;
  const launchIpBtn = choice.start !== 'ip'
    ? el('button', { type: 'button', class: 'card brief-btn' }, 'Start Near Objective (15 NM)')
    : null;
  const launchLabel = choice.start === 'ip'
    ? 'Launch Near Objective (15 NM)'
    : c.status === 'defeat'
      ? 'Fly Last Evacuation Patrol'
      : c.status === 'victory'
        ? 'Fly Victory Patrol'
        : !c.hostilitiesOpen
          ? 'Launch Overflight Recon'
          : 'Launch Sortie';
  const launchBtn = el('button', { type: 'button', class: 'fly' }, launchLabel);
  const btnWrap = el('div', { class: 'brief-actions' }, backBtn, resetBtn, launchIpBtn, launchBtn);
  const summary = el('div', { class: 'summary' },
    `${acLabel} · ${loadout?.name ?? choice.loadout} · ${departLabel} · ${realismDesc}`);
  const footer = el('footer', {}, summary, btnWrap);

  root.replaceChildren(
    el('div', { class: 'sheet brief-sheet' }, head, el('div', { class: 'brief-grid' }, leftCol, rightCol)),
    footer,
  );
  root.hidden = false;
  launchBtn.focus({ preventScroll: true });

  return new Promise<BriefingResult>((resolve) => {
    const finish = (res: BriefingResult): void => {
      window.removeEventListener('keydown', onKey);
      if (res === 'launch' || res === 'launch-ip') {
        root.classList.add('leaving');
        window.setTimeout(() => {
          root.hidden = true;
          root.classList.remove('leaving');
          root.replaceChildren();
          resolve(res);
        }, 160);
      } else {
        root.replaceChildren();
        resolve(res);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.code === 'Escape') { e.preventDefault(); finish('back'); }
      else if (e.code === 'Enter' && (e.target as HTMLElement | null)?.tagName !== 'BUTTON') { e.preventDefault(); finish('launch'); }
    };
    window.addEventListener('keydown', onKey);
    backBtn.addEventListener('click', () => finish('back'));
    resetBtn?.addEventListener('click', () => finish('new-campaign'));
    launchIpBtn?.addEventListener('click', () => finish('launch-ip'));
    launchBtn.addEventListener('click', () => finish('launch'));
  });
}

/** Show the narrative-rich Campaign Turn Debrief modal after a sortie completes. */
export function showCampaignDebriefModal(debrief: TurnDebrief, nextState: CampaignState, aircraftId?: string): Promise<void> {
  const dialog = document.getElementById('endmission') as HTMLElement;
  const contLabel = nextState.status === 'victory'
    ? 'View Victory Briefing'
    : nextState.status === 'defeat'
      ? 'View Evacuation Dispatch'
      : `Continue to Day ${nextState.day} · Turn ${nextState.turn}`;
  const cont = el('button', { type: 'button', class: 'fly small' }, contLabel);
  const exportBtn = el('button', { type: 'button', class: 'card' }, 'Save Progress (.json)');
  const exportNote = el('p', { style: 'margin:8px 0 0;font-size:12px;color:#8ad4ff;min-height:16px;' }, '');
  exportBtn.addEventListener('click', () => {
    const snap = createCampaignSave(nextState, `Day ${nextState.day} Turn ${nextState.turn} · After Turn ${debrief.turnCompleted} (${debrief.outcome})`, { aircraft: aircraftId });
    upsertBrowserSave(snap);
    void exportSaveToFile(snap).then(
      (fn) => { exportNote.textContent = `Saved ${fn} — store it in savedmissions/ to reload anytime.`; },
      (err) => {
        if ((err as { name?: string })?.name !== 'AbortError') exportNote.textContent = `Save failed: ${(err as Error).message}`;
      },
    );
  });
  const outcomeTone = debrief.outcome === 'SUCCESS' ? '#7dff8e' : debrief.outcome === 'PARTIAL' ? '#ffd24a' : '#ff6b63';
  const box = el('div', { class: 'box', style: 'width:min(640px,94vw);max-height:86vh;overflow-y:auto;' },
    el('div', { style: 'font-size:11px;letter-spacing:0.18em;color:#ffd24a;margin-bottom:4px;' }, 'NATO INTELLIGENCE DEBRIEF · OPERATION NORTHERN WATCH'),
    el('h2', {}, `Day ${debrief.day} · Turn ${debrief.turnCompleted} — `, el('span', { style: `color:${outcomeTone};` }, debrief.outcome)),
    el('p', { style: 'color:#f0f6fa;font-size:13.5px;line-height:1.5;background:rgba(255,210,74,0.08);border-left:3px solid #ffd24a;padding:9px 12px;border-radius:4px;' }, debrief.narrativeDispatch),
    el('p', { style: 'color:#d7e8f5;font-weight:600;margin-top:10px;' }, debrief.playerSummary),
    debrief.luckEvent ? el('p', { style: 'color:#7cc4ff;font-size:12.5px;background:rgba(124,196,255,0.09);padding:7px 10px;border-radius:6px;' }, debrief.luckEvent) : null,
    ...debrief.theaterEvents.map((ev) => el('p', { style: 'margin:4px 0;font-size:12px;color:#b2c6d4;' }, `• ${ev}`)),
    nextState.status !== 'active'
      ? el('p', { style: `color:${nextState.status === 'victory' ? '#7dff8e' : '#ff6b63'};font-weight:700;margin-top:12px;font-size:14px;` },
        `${nextState.status === 'victory' ? 'CAMPAIGN VICTORY' : 'EVACUATION OF ICELAND'}: ${nextState.statusReason ?? ''}`)
      : null,
    exportNote,
    el('div', { class: 'buttons', style: 'margin-top:12px;' }, exportBtn, cont));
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
