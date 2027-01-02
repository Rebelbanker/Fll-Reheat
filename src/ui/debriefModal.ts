import { sequelOf, theaterPackById, type CampaignState, type DebriefWingman, type SortieResult, type TurnDebrief } from '../campaign/engine';
import { createCampaignSave, exportSaveToFile, upsertBrowserSave, warTime } from '../campaign/saves';
import { formatMissionTime, type LandingGrade, type SortieSummaryStats, type TimelineTag } from '../mission/debrief';
import type { TacviewTape } from '../mission/tacviewTape';
import { drawDebriefMap, type DebriefMapData } from './debriefMap';
import { createTacviewReplayWidget, type TacviewReplayHandle } from './tacviewReplay';

// The debrief after a flight: one page with the result, and a tab for the replay. The news of the war is on the campaign screen.
// A campaign sortie, the combat quick start and free flight all use it; what belongs to the war is left out where there is none.

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...kids: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const kid of kids) if (kid != null) n.append(kid);
  return n;
}

const TAG_COLORS: Record<TimelineTag, string> = {
  LAUNCH: '#7cc4ff',
  NAV: '#9ad0ec',
  WAR: '#c9b8ff',
  WPN: '#ffd24a',
  HIT: '#ffb84d',
  KILL: '#7dff8e',
  WINGMAN: '#66f0c8',
  THREAT: '#ff9654',
  DMG: '#ff6b63',
  LANDING: '#7dff8e',
  EJECT: '#ffd24a',
};
const LANDING_WORDS: Partial<Record<LandingGrade, string>> = { GREASER: 'Perfect landing.', GOOD: 'Good landing.', FIRM: 'Firm landing.', HARD: 'Hard landing.' };

export type DebriefChoice = 'continue' | 'fly-again' | 'deploy-next';

export interface DebriefModalOptions {
  stats: SortieSummaryStats;
  /** Recorded flight for the replay and the map; units nobody knew about are already left out. */
  tape?: TacviewTape | null;
  map?: Omit<DebriefMapData, 'tape'> | null;
  campaign?: { debrief: TurnDebrief; nextState: CampaignState; aircraftId?: string } | null;
  /** The combat quick start: a mission that is judged, without a war behind it. */
  single?: Pick<TurnDebrief, 'outcome' | 'result' | 'wingman'> | null;
}

/** "2 T-80BV, 1 ZSU-23-4 Shilka" */
export function countNames(names: ReadonlyArray<string>): string {
  const n = new Map<string, number>();
  for (const name of names) {
    const short = name.split(' — ')[0]!.replace(/\s*\([^)]*\)/g, '').trim();
    n.set(short, (n.get(short) ?? 0) + 1);
  }
  return [...n].map(([k, v]) => (v > 1 ? `${v} ${k}` : k)).join(', ');
}

/** The headline: how the mission went, and in which colour. */
export function debriefHeadline(stats: SortieSummaryStats, outcome: TurnDebrief['outcome'] | null, result: SortieResult | undefined, recon = false): { text: string; tone: 'good' | 'amb' | 'bad' } {
  const lost = result?.aircraftLost ?? (stats.endReason === 'crashed' || stats.endReason === 'ejected');
  if (!outcome || !result) {
    if (lost) return { text: 'Aircraft lost', tone: 'bad' };
    const kills = stats.playerAirKills + stats.playerNavalKills + stats.playerGroundKills;
    return { text: kills > 0 ? `Flight over: ${kills} target${kills === 1 ? '' : 's'} destroyed` : 'Flight over', tone: 'good' };
  }
  const main = result.civilians?.length ? 'Civilian ship sunk' : outcome === 'SUCCESS' ? 'Mission done' : result.done ? 'Target hit, but not enough' : outcome === 'PARTIAL' ? (stats.playerHits.length === 0 && stats.wingmanHits.length > 0 ? 'Target missed, your wingman hit something else' : result.bonus.length > 0 ? 'Target missed, something else hit' : 'Target missed') : recon ? 'No pictures of the target' : 'Target not hit';
  const hurt = lost || Boolean(result.paperDeath);
  return { text: lost ? `${main}, aircraft lost` : hurt ? `${main}, shot down on paper` : main, tone: result.civilians?.length ? 'bad' : outcome === 'SUCCESS' ? (hurt ? 'amb' : 'good') : outcome === 'PARTIAL' ? 'amb' : 'bad' };
}

/** Who came home, in one sentence, with the flight time and how the weapons did. */
export function homeLine(stats: SortieSummaryStats, wing: DebriefWingman | undefined, captured: boolean): string {
  const lost = stats.endReason === 'crashed' ? 'You did not come back' : stats.endReason === 'ejected' ? 'You ejected' : captured ? 'You landed at a field the Soviets hold' : null;
  const you = lost ?? (stats.landedAirfield ? `You are down at ${stats.landedAirfield.replace(/\s*\([^)]*\)/g, '')}` : 'You are on the way home');
  const both = !lost && wing && wing.status !== 'missing';
  const who = both ? you.replace('You are', `You and ${titleCase(wing.callsign)} are`) : you;
  const missing = wing?.status === 'missing' ? ` ${titleCase(wing.callsign)} is missing.` : '';
  const minutes = Math.round(stats.durationS / 60);
  const fired = stats.missilesFired + stats.bombsReleased;
  return `${who}.${missing} ${minutes < 1 ? 'Less than a minute' : `${minutes} minute${minutes === 1 ? '' : 's'}`} in the air${fired > 0 ? `, ${Math.min(fired, stats.weaponHits)} of ${fired} weapons hit` : ''}.`;
}

const titleCase = (s: string): string => s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;

const heading = (text: string): HTMLElement => el('h3', {}, text);

function resultPage(opts: DebriefModalOptions): HTMLElement {
  const { stats, campaign } = opts;
  const debrief = campaign?.debrief;
  const result = debrief?.result ?? opts.single?.result;
  const wing = debrief?.wingman ?? opts.single?.wingman;
  const right: Node[] = [];
  const left: Node[] = [];

  if (opts.map) {
    const canvas = el('canvas', { class: 'debrief-map', width: '1280', height: '780', role: 'img', 'aria-label': 'Map of the flight' });
    drawDebriefMap(canvas, { ...opts.map, tape: opts.tape ?? null }, campaign?.nextState ?? null, new Set((debrief?.located ?? []).map((l) => l.id)));
    left.push(canvas);
  }
  if (debrief?.meaning) left.push(el('p', { class: 'debrief-next' }, debrief.meaning));
  if (debrief?.located?.length) left.push(heading('New on the map'), ...debrief.located.map((l) => el('p', {}, l.text)));

  if (debrief?.changes?.length) {
    right.push(heading('What your mission changed'), el('table', {}, ...debrief.changes.map((r) =>
      el('tr', {}, el('td', {}, r.label), el('td', { class: 'n' }, el('span', { class: 'was' }, `${r.before} → `), el('b', { class: r.tone }, r.after))))));
  }
  if (result?.paperDeath) right.push(heading('On paper'), el('p', { class: 'bad' }, `${result.paperDeath}.`));
  if (result?.trespass) right.push(heading('Forbidden airspace'), el('p', { class: 'bad' }, result.trespass));
  if (result?.civilians?.length) right.push(heading('Civilian ships'), el('p', { class: 'bad' }, `You sank the ${result.civilians.join(' and the ')}. This mission does not count as a success.`));
  if (result?.bonus.length) right.push(heading('Bonus'), el('p', {}, `${result.bonus.join('. ')}.`));

  const crew = (name: string, status: string, tone: string, did: string, note: string): HTMLElement =>
    el('div', { class: 'debrief-crew' }, el('b', {}, name), el('b', { class: tone }, status), el('span', { class: 'dim' }, did), el('span', { class: 'amb' }, note));
  const lead = campaign?.nextState.squadron.roster?.find((p) => p.isPlayer);
  const medals = (who: string | undefined): string => {
    const line = who ? debrief?.strategicImpacts?.find((s) => s.startsWith('DECORATION') && s.includes(who)) : undefined;
    return line ? `${/Bar to the DFC/.test(line) ? 'Bar to the DFC' : /\(DSO\)/.test(line) ? 'DSO' : 'DFC'} awarded` : '';
  };
  const lost = result?.aircraftLost ?? (stats.endReason === 'crashed' || stats.endReason === 'ejected');
  const landing = LANDING_WORDS[stats.landingGrade] ?? '';
  const unused = stats.missilesFired + stats.bombsReleased + stats.gunRoundsFired === 0;
  const did = (hits: ReadonlyArray<string>, hurt = false, silent = false): string => (hits.length > 0 ? `${countNames(hits)}.` : hurt ? 'Hit something, but destroyed nothing.' : silent ? '' : 'Hit nothing.');
  right.push(heading('Your flight'), crew(
    lead ? `You, ${lead.rank} ${lead.name.replace(/\s*\([^)]*\)$/, '')}` : `You, ${stats.aircraftName}`,
    stats.endReason === 'ejected' ? 'Ejected' : lost ? 'Aircraft lost' : stats.landedAirfield ? 'Home' : campaign?.nextState.evacuationFlown ? 'Away safely' : 'On the way home', lost ? 'bad' : 'good',
    `${did(stats.playerHits, stats.weaponHits > 0, unused)} ${landing}`.trim(), medals(lead?.name),
  ));
  if (wing) {
    right.push(crew(
      `${titleCase(wing.callsign)}, ${wing.name}`,
      wing.status === 'missing' ? 'Missing' : wing.status === 'damaged' ? 'Home, damaged' : 'Home', wing.status === 'missing' ? 'bad' : wing.status === 'damaged' ? 'amb' : 'good',
      `${did(stats.wingmanHits, stats.wingmanDamaged)}${campaign ? ` ${wing.sorties === 1 ? 'First mission' : `${ordinal(wing.sorties)} mission`} with you.` : ''}`, medals(wing.name.split(' ').slice(-1)[0]),
    ));
  }
  if (stats.hitsTaken.length) right.push(heading('What hit you, and from where'), ...stats.hitsTaken.map((line) => el('p', {}, line)));
  if (debrief?.meanwhile?.length) right.push(heading('Meanwhile'), ...debrief.meanwhile.map((m) => el('p', {}, m)));

  return el('div', { class: left.length > 0 ? 'debrief-page debrief-cols' : 'debrief-page' }, left.length > 0 ? el('div', {}, ...left) : null, el('div', {}, ...right));
}

function endingWords(s: CampaignState): string {
  const pack = theaterPackById(s.packId);
  // The file of an exercise has its own last words.
  if (pack.war.kind === 'exercise') return s.statusReason ?? 'The exercise is over.';
  const what = s.status === 'victory' ? 'The war is won' : s.status === 'stalemate' ? 'Ceasefire' : s.evacuationFlown ? `${pack.words.area} evacuated` : `${pack.capitalName} has fallen: one last flight, the evacuation`;
  // Once the evacuation is flown, the order to fly it is old news.
  const why = s.evacuationFlown ? (s.statusReason ?? '').split(/(?<=[.!]) /)[0]! : s.statusReason ?? '';
  return `${what}. ${why}`;
}

export function showDetailedDebriefModal(opts: DebriefModalOptions): Promise<DebriefChoice> {
  const { stats, tape, campaign } = opts;
  const dialog = document.getElementById('endmission') as HTMLElement;
  const debrief = campaign?.debrief;
  const next = campaign?.nextState;
  const result = debrief?.result ?? opts.single?.result;
  const wing = debrief?.wingman ?? opts.single?.wingman;
  const head = debrief && !result
    // An evacuation, or a patrol after the war: no target to be judged on.
    ? { text: debrief.outcome === 'SUCCESS' ? 'Flight done' : 'Aircraft lost', tone: debrief.outcome === 'SUCCESS' ? 'good' : 'bad' }
    : debriefHeadline(stats, debrief?.outcome ?? opts.single?.outcome ?? null, result, /^RECON/.test(stats.missionTitle));

  // ---- Replay, built when its tab is first opened ----
  let replay: TacviewReplayHandle | null = null;
  const canReplay = Boolean(tape && tape.frames.length >= 2);
  const rows: Array<{ row: HTMLElement; timeS: number }> = [];
  const replayPage = (): HTMLElement => {
    const list = el('div', { class: 'debrief-timeline' }, ...stats.timeline.map((e) => {
      const row = el('div', { class: canReplay ? 'debrief-tl-row clickable' : 'debrief-tl-row' },
        el('span', { class: 'debrief-tl-time' }, formatMissionTime(e.timeS)),
        el('span', { class: 'debrief-tl-tag', style: `color:${TAG_COLORS[e.tag]};border-color:${TAG_COLORS[e.tag]}55;` }, e.tag),
        el('span', { class: 'debrief-tl-text' }, e.text));
      if (canReplay) row.addEventListener('click', () => replay?.seekTo(Math.max(0, e.timeS - 1.5), true));
      rows.push({ row, timeS: e.timeS });
      return row;
    }));
    let lit = -1;
    if (canReplay) {
      replay = createTacviewReplayWidget(tape!, stats.timeline, (t) => {
        let now = -1;
        rows.forEach((r, i) => { if (r.timeS <= t + 0.5) now = i; });
        if (now === lit) return;
        rows[lit]?.row.classList.remove('active');
        rows[now]?.row.classList.add('active');
        lit = now;
      }, { packId: opts.map?.packId ?? opts.campaign?.nextState.packId, homeId: opts.map?.homeId });
    }
    return el('div', { class: 'debrief-page' }, replay?.element ?? null, heading(canReplay ? 'What happened, click a line to jump there' : 'What happened'), list);
  };

  // ---- Tabs ----
  const makers: Array<[string, () => HTMLElement]> = [['Result', () => resultPage(opts)], ['Replay', replayPage]];
  const pages: Array<HTMLElement | null> = makers.map(() => null);
  const body = el('div', { class: 'debrief-body' });
  const tabs = makers.map(([name], i) => {
    const b = el('button', { type: 'button', role: 'tab', class: 'debrief-tab' }, name);
    b.addEventListener('click', () => open(i));
    return b;
  });
  let current = -1;
  const open = (i: number): void => {
    if (i === current || !makers[i]) return;
    current = i;
    pages.forEach((p) => { if (p) p.hidden = true; });
    if (!pages[i]) { pages[i] = makers[i]![1](); body.append(pages[i]!); }
    pages[i]!.hidden = false;
    tabs.forEach((t, k) => t.setAttribute('aria-selected', String(k === i)));
    body.scrollTop = 0;
  };
  const onReplay = (): boolean => current === 1 && replay !== null;

  // ---- Buttons ----
  const contBtn = el('button', { type: 'button', class: 'fly small' }, !next ? 'Back to the menu'
    : next.status === 'victory' ? 'View victory briefing'
      : next.status === 'stalemate' ? 'View ceasefire briefing'
        : next.status === 'defeat' ? (next.evacuationFlown || !theaterPackById(next.packId).evacId ? 'Back to the campaign' : `Fly out to ${theaterPackById(next.packId).words.evacuateTo}`)
          : 'Next mission');
  const sequel = next?.status === 'victory' ? sequelOf(next.packId) : null;
  const deployBtn = sequel ? el('button', { type: 'button', class: 'card' }, `Deploy to ${sequel.words.country}`) : null;
  const againBtn = !campaign ? el('button', { type: 'button', class: 'card' }, 'Fly again') : null;
  const note = el('span', { class: 'debrief-note' });
  let saveBtn: HTMLButtonElement | null = null;
  if (campaign && debrief && next) {
    saveBtn = el('button', { type: 'button', class: 'card' }, 'Save to a file');
    saveBtn.addEventListener('click', () => {
      const snap = createCampaignSave(next, `${warTime(next)} · ${debrief.outcome}`, { aircraft: campaign.aircraftId });
      upsertBrowserSave(snap);
      void exportSaveToFile(snap).then(
        (fn) => { note.textContent = `Saved ${fn}. Keep it in savedmissions/ to load it any time.`; },
        (err) => { if ((err as { name?: string })?.name !== 'AbortError') note.textContent = `Save failed: ${(err as Error).message}`; },
      );
    });
  }

  const box = el('div', { class: 'box debrief-box' },
    el('div', { class: 'debrief-top' },
      el('div', {},
        el('div', { class: 'dim' }, `${debrief ? `${debrief.clockLabel || `Day ${debrief.day}`}. ` : ''}${stats.missionTitle.replace(/^[A-Z-]+: /, '')}`),
        el('h2', { class: head.tone }, head.text),
        result ? el('p', { class: 'debrief-done' }, result.done ? `${result.target}: ${result.done}.` : `${result.target}. The task was: ${result.task[0]!.toLowerCase()}${result.task.slice(1)}.`) : null,
        el('p', {}, debrief && !result ? debrief.playerSummary : homeLine(stats, wing, Boolean(result?.aircraftLost && stats.endReason === 'landed')))),
      el('div', { class: 'debrief-tabs', role: 'tablist' }, ...tabs)),
    next && next.status !== 'active' ? el('p', { class: `debrief-ending ${next.status}` }, endingWords(next)) : null,
    body,
    el('div', { class: 'buttons' }, note, saveBtn, againBtn, deployBtn, contBtn));

  dialog.replaceChildren(box);
  dialog.hidden = false;
  open(0);
  contBtn.focus({ preventScroll: true });

  return new Promise<DebriefChoice>((resolve) => {
    const done = (choice: DebriefChoice): void => {
      replay?.dispose();
      window.removeEventListener('keydown', onKey, true);
      dialog.hidden = true;
      dialog.replaceChildren();
      resolve(choice);
    };
    const onKey = (e: KeyboardEvent): void => {
      const stop = (): void => { e.preventDefault(); e.stopPropagation(); };
      if (e.code === 'Space') {
        // Space is the trigger in flight, so a press left over from the fight must not close the page.
        stop();
        if (onReplay()) replay!.togglePlay();
      } else if ((e.code === 'ArrowRight' || e.code === 'ArrowLeft') && !onReplay()) {
        stop();
        open((current + (e.code === 'ArrowRight' ? 1 : makers.length - 1)) % makers.length);
      } else if (e.code === 'Escape' || (e.code === 'Enter' && !(document.activeElement instanceof HTMLButtonElement && box.contains(document.activeElement)))) {
        stop();
        done('continue');
      }
    };
    window.addEventListener('keydown', onKey, true);
    contBtn.addEventListener('click', () => done('continue'));
    deployBtn?.addEventListener('click', () => done('deploy-next'));
    againBtn?.addEventListener('click', () => done('fly-again'));
  });
}
