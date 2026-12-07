import type { CampaignState, TurnDebrief } from '../campaign/engine';
import { createCampaignSave, exportSaveToFile, upsertBrowserSave } from '../campaign/saves';
import { formatMissionTime, type SortieSummaryStats, type TimelineTag } from '../mission/debrief';
import type { TacviewTape } from '../mission/tacviewTape';
import { createTacviewReplayWidget, type TacviewReplayHandle } from './tacviewReplay';

// Detailed SF2-style Sortie Debrief & Chronological Flight Timeline modal.
// Works cleanly for BOTH Campaign sorties (integrating the intelligence dispatch & campaign save export)
// and Quick Start / Free Flight sorties.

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
  WPN: '#ffd24a',
  HIT: '#ffb84d',
  KILL: '#7dff8e',
  WINGMAN: '#66f0c8',
  THREAT: '#ff9654',
  DMG: '#ff6b63',
  LANDING: '#7dff8e',
  EJECT: '#ffd24a',
};

export interface DebriefModalOptions {
  stats: SortieSummaryStats;
  /** Optional recorded sortie telemetry tape for interactive Post-Sortie Tacview tactical replay. */
  tape?: TacviewTape | null;
  campaign?: {
    debrief: TurnDebrief;
    nextState: CampaignState;
    aircraftId?: string;
  } | null;
}

export function showDetailedDebriefModal(opts: DebriefModalOptions): Promise<'continue' | 'fly-again'> {
  const { stats, tape, campaign } = opts;
  const dialog = document.getElementById('endmission') as HTMLElement;

  const totalKills = stats.playerAirKills + stats.playerNavalKills + stats.playerGroundKills;
  const headline = campaign
    ? `${campaign.debrief.clockLabel || `Day ${campaign.debrief.day}`} · Turn ${campaign.debrief.turnCompleted} — ${campaign.debrief.outcome}`
    : stats.endReason === 'ejected'
      ? 'PILOT EJECTED — SORTIE TERMINATED'
      : stats.endReason === 'crashed'
        ? 'AIRCRAFT LOST — SORTIE TERMINATED'
        : totalKills > 0 || stats.reconConfirmed
          ? 'SORTIE COMPLETE — MISSION ACCOMPLISHED'
          : stats.endReason === 'landed'
            ? 'RTB SAFE — SORTIE COMPLETE'
            : 'SORTIE DEBRIEF';

  const tone = campaign
    ? (campaign.debrief.outcome === 'SUCCESS' ? '#7dff8e' : campaign.debrief.outcome === 'PARTIAL' ? '#ffd24a' : '#ff6b63')
    : stats.endReason === 'crashed'
      ? '#ff6b63'
      : stats.endReason === 'ejected'
        ? '#ffd24a'
        : '#7dff8e';

  const kpiCard = (title: string, value: string, sub: string, color = '#eef4f8') =>
    el('div', { class: 'debrief-kpi' },
      el('div', { class: 'debrief-kpi-label' }, title),
      el('div', { class: 'debrief-kpi-val', style: `color:${color};` }, value),
      el('div', { class: 'debrief-kpi-sub' }, sub));

  const killBreakdown = [
    stats.playerAirKills ? `${stats.playerAirKills} Air` : null,
    stats.playerNavalKills ? `${stats.playerNavalKills} Naval` : null,
    stats.playerGroundKills ? `${stats.playerGroundKills} Ground` : null,
  ].filter(Boolean).join(' · ') || 'No kills recorded';

  const wpnSummary = [
    stats.missilesFired ? `${stats.missilesFired} MSL` : null,
    stats.bombsReleased ? `${stats.bombsReleased} BMB` : null,
    stats.gunRoundsFired ? `${stats.gunRoundsFired} 20mm` : null,
  ].filter(Boolean).join(' · ') || 'No ordnance expended';

  const gradeColor = stats.landingGrade === 'GREASER' || stats.landingGrade === 'GOOD'
    ? '#7dff8e'
    : stats.landingGrade === 'FIRM' || stats.landingGrade === 'EJECTED' || stats.landingGrade === 'IN-FLIGHT RTB'
      ? '#ffd24a'
      : '#ff6b63';

  const kpiRow = el('div', { class: 'debrief-kpis' },
    kpiCard('TARGETS DESTROYED', String(totalKills), killBreakdown, totalKills > 0 ? '#7dff8e' : '#d0dbe4'),
    kpiCard(
      'WEAPONS & HIT RATE',
      stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—',
      wpnSummary,
      stats.accuracyPct !== null && stats.accuracyPct >= 50 ? '#ffd24a' : '#d0dbe4',
    ),
    kpiCard(
      'RECOVERY / STATUS',
      stats.landingGrade,
      stats.landedAirfield
        ? `${stats.landedAirfield}${stats.touchdownFpm !== null ? ` · ${stats.touchdownFpm} fpm` : ''}`
        : `Flight time ${formatMissionTime(stats.durationS).slice(2)}`,
      gradeColor,
    ),
    kpiCard(
      'FUEL & WINGMAN',
      `${stats.fuelRemainingPct}% FUEL`,
      `Max ${stats.maxSpeedKt} kt · Wingman: ${stats.wingmanKills} kill${stats.wingmanKills === 1 ? '' : 's'}`,
      '#7cc4ff',
    ),
  );

  // Campaign narrative block (if in campaign mode)
  const campaignNodes: Node[] = [];
  let exportBtn: HTMLButtonElement | null = null;
  let exportNote: HTMLElement | null = null;
  if (campaign) {
    const { debrief, nextState, aircraftId } = campaign;
    campaignNodes.push(
      el('p', {
        style: 'color:#f0f6fa;font-size:13px;line-height:1.5;background:rgba(255,210,74,0.08);border-left:3px solid #ffd24a;padding:8px 11px;border-radius:4px;margin:10px 0 6px;',
      }, debrief.narrativeDispatch),
      el('p', { style: 'color:#d7e8f5;font-weight:600;margin:4px 0 6px;font-size:12.5px;' }, debrief.playerSummary),
    );
    if (debrief.strategicImpacts && debrief.strategicImpacts.length > 0) {
      campaignNodes.push(
        el('div', {
          style: 'background:rgba(125,255,142,0.08);border:1px solid rgba(125,255,142,0.34);border-radius:7px;padding:8px 11px;margin:6px 0;',
        },
          el('div', { style: 'font-size:10.5px;letter-spacing:0.14em;text-transform:uppercase;color:#7dff8e;font-weight:700;margin-bottom:4px;' }, 'STRATEGIC IMPACT ON CAMPAIGN'),
          ...debrief.strategicImpacts.map((imp) =>
            el('p', { style: 'margin:2px 0;font-size:11.8px;color:#e6f7ea;line-height:1.4;' }, `★ ${imp}`),
          ),
        ),
      );
    }
    if (debrief.luckEvent) {
      campaignNodes.push(
        el('p', { style: 'color:#7cc4ff;font-size:12px;background:rgba(124,196,255,0.09);padding:6px 10px;border-radius:6px;margin:4px 0;' }, debrief.luckEvent),
      );
    }
    for (const ev of debrief.theaterEvents) {
      campaignNodes.push(el('p', { style: 'margin:3px 0;font-size:11.5px;color:#b2c6d4;' }, `• ${ev}`));
    }
    if (nextState.status !== 'active') {
      campaignNodes.push(
        el('p', {
          style: `color:${nextState.status === 'victory' ? '#7dff8e' : '#ff6b63'};font-weight:700;margin-top:8px;font-size:13.5px;`,
        }, `${nextState.status === 'victory' ? 'CAMPAIGN VICTORY' : nextState.evacuationFlown ? 'ICELAND EVACUATED — GREENLAND BOUND' : 'REYKJAVÍK CAPTURED — FINAL EVACUATION ORDERED'}: ${nextState.statusReason ?? ''}`),
      );
    }
    if (nextState.squadron.roster && nextState.squadron.roster.length > 0) {
      campaignNodes.push(
        el('div', { class: 'debrief-section' },
          el('div', { class: 'debrief-sec-h' }, `${nextState.squadron.name.toUpperCase()} — FLIGHT ROSTER & KILL MARKINGS`),
          ...nextState.squadron.roster.map((p) => {
            const kTot = p.airKills + p.navalKills + p.groundKills;
            const medals = p.medals.length > 0 ? ` · 🎖 ${p.medals.join(', ')}` : '';
            const stCol = p.status === 'mia' ? '#ff6b63' : p.isPlayer ? '#7dff8e' : '#cfe5f4';
            return el('div', {
              class: 'debrief-list-item',
              style: `color:${stCol};display:flex;justify-content:space-between;gap:8px;`,
            },
              el('span', {}, `${p.callsign} · ${p.rank} ${p.name}${medals}`),
              el('span', { style: 'opacity:0.88;white-space:nowrap;' },
                p.status === 'mia'
                  ? 'MIA'
                  : `${p.sorties} Sorties · ${kTot} Kills (${p.airKills}A / ${p.navalKills}N / ${p.groundKills}G)`));
          }),
        ),
      );
    }
    exportNote = el('p', { style: 'margin:6px 0 0;font-size:11.5px;color:#8ad4ff;min-height:14px;' }, '');
    exportBtn = el('button', { type: 'button', class: 'card' }, 'Save Progress (.json)');
    exportBtn.addEventListener('click', () => {
      const snap = createCampaignSave(
        nextState,
        `Day ${nextState.day} Turn ${nextState.turn} · After Turn ${debrief.turnCompleted} (${debrief.outcome})`,
        { aircraft: aircraftId },
      );
      upsertBrowserSave(snap);
      void exportSaveToFile(snap).then(
        (fn) => { if (exportNote) exportNote.textContent = `Saved ${fn} — store it in savedmissions/ to reload anytime.`; },
        (err) => {
          if ((err as { name?: string })?.name !== 'AbortError' && exportNote) {
            exportNote.textContent = `Save failed: ${(err as Error).message}`;
          }
        },
      );
    });
  }

  // Chronological Event Timeline (clicking any event jumps the Tacview replay right to that moment!)
  let replay: TacviewReplayHandle | null = null;
  const timelineRows: Array<{ row: HTMLElement; timeS: number }> = [];
  const timelineList = el('div', { class: 'debrief-timeline' },
    ...stats.timeline.map((e) => {
      const row = el('div', { class: tape && tape.frames.length >= 2 ? 'debrief-tl-row clickable' : 'debrief-tl-row' },
        el('span', { class: 'debrief-tl-time' }, formatMissionTime(e.timeS)),
        el('span', { class: 'debrief-tl-tag', style: `color:${TAG_COLORS[e.tag]};border-color:${TAG_COLORS[e.tag]}55;` }, e.tag),
        el('span', { class: 'debrief-tl-text' }, e.text),
      );
      if (tape && tape.frames.length >= 2) {
        row.addEventListener('click', () => {
          replay?.seekTo(Math.max(0, e.timeS - 1.5), true);
        });
      }
      timelineRows.push({ row, timeS: e.timeS });
      return row;
    }),
  );

  let lastActiveIdx = -1;
  if (tape && tape.frames.length >= 2) {
    replay = createTacviewReplayWidget(tape, stats.timeline, (t) => {
      let activeIdx = -1;
      for (let i = 0; i < timelineRows.length; i++) {
        if (timelineRows[i]!.timeS <= t + 0.5) activeIdx = i;
      }
      if (activeIdx !== lastActiveIdx) {
        if (lastActiveIdx >= 0) timelineRows[lastActiveIdx]!.row.classList.remove('active');
        if (activeIdx >= 0) timelineRows[activeIdx]!.row.classList.add('active');
        lastActiveIdx = activeIdx;
      }
    });
  }

  const contLabel = campaign
    ? (campaign.nextState.status === 'victory'
        ? 'View Victory Briefing'
        : campaign.nextState.status === 'defeat'
          ? (campaign.nextState.evacuationFlown ? 'Return to Command Screen' : 'Proceed to Greenland Evacuation')
          : `Continue to Day ${campaign.nextState.day} · Turn ${campaign.nextState.turn}`)
    : 'Return to Mission Setup';
  const contBtn = el('button', { type: 'button', class: 'fly small' }, contLabel);
  const flyAgainBtn = !campaign ? el('button', { type: 'button', class: 'card' }, 'Fly Again') : null;

  const box = el('div', { class: 'box debrief-box' },
    el('div', { class: 'debrief-eyebrow' }, campaign ? 'NATO INTELLIGENCE DEBRIEF · OPERATION NORTHERN WATCH' : 'RAF / NATO POST-SORTIE DEBRIEF'),
    el('h2', { style: 'margin:0 0 2px;' }, el('span', { style: `color:${tone};` }, headline)),
    el('div', { class: 'debrief-subtitle' }, `${stats.aircraftName} · ${stats.loadoutName} · ${stats.missionTitle} · Flight ${formatMissionTime(stats.durationS).slice(2)}`),
    kpiRow,
    stats.hitsTaken.length
      ? el('div', { class: 'debrief-section' },
          el('div', { class: 'debrief-sec-h' }, 'WHAT HIT YOU, AND FROM WHERE'),
          ...stats.hitsTaken.map((line) => el('div', { class: 'debrief-list-item' }, line)))
      : null,
    replay?.element ?? null,
    ...campaignNodes,
    el('div', { class: 'debrief-tl-head' }, `CHRONOLOGICAL FLIGHT TIMELINE (${stats.timeline.length} events${replay ? ' · click any row to jump replay' : ''})`),
    timelineList,
    exportNote,
    el('div', { class: 'buttons', style: 'margin-top:12px;' }, exportBtn, flyAgainBtn, contBtn),
  );

  dialog.replaceChildren(box);
  dialog.hidden = false;
  contBtn.focus();

  return new Promise<'continue' | 'fly-again'>((resolve) => {
    const done = (result: 'continue' | 'fly-again') => {
      replay?.dispose();
      window.removeEventListener('keydown', onKey, true);
      dialog.hidden = true;
      dialog.replaceChildren();
      resolve(result);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && replay) {
        e.preventDefault();
        e.stopPropagation();
        replay.togglePlay();
        return;
      }
      if (e.code === 'Enter' || e.code === 'Escape' || (e.code === 'Space' && !replay)) {
        e.preventDefault();
        e.stopPropagation();
        done('continue');
      }
    };
    window.addEventListener('keydown', onKey, true);
    contBtn.addEventListener('click', () => done('continue'));
    flyAgainBtn?.addEventListener('click', () => done('fly-again'));
  });
}
