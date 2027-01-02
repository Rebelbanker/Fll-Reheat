import { bridgeUid } from '../sim';
import { campaignBridges } from './bridges';
import { aboutCount, isLocated, knownCount, newlyLocated } from './intel';
import { reliefHour } from './supply';
import { frontDistanceToCapitalKm, frontPosition, liveCount } from './state';
import { frontDef, theaterPackById } from './theaterPacks';
import {
  LANDING_SHIP_IDS, routeLengthKm, type CampaignState, type DebriefChange, type GroundFormation, type PersistentUnit, type PilotRecord, type SortieReport, type SortieResult, type TurnDebrief,
} from './types';

// The result of one sortie, for the debrief. The mission is judged on the target it was briefed for; anything else that was hit is a bonus, and a
// lost aircraft is counted on its own. Everything written here is something NATO could know: what the flight itself did and saw, what its own
// staff keep count of, and what people along the road pass on.

const FLAGSHIPS = new Set(['ship-kiev', 'ship-kirov', 'ship-slava', 'ship-kresta2', 'ship-sverdlov']);

/** One thing that moved the arrival of the NATO relief, and by how many hours (negative: earlier). */
export interface ReliefShift {
  hours: number;
  why: string;
}

/** What the resolver found out while it applied the sortie. */
export interface SortieFacts {
  crippledUids: ReadonlySet<string>;
  airfieldsDisabled: ReadonlyArray<string>;
  /** Bridges the player's flight dropped, by site id. */
  bridgesDropped: ReadonlyArray<string>;
}

interface Target {
  name: string;
  task: string;
  units: PersistentUnit[];
  need: number;
  /** One of these is enough. */
  prize?: (u: PersistentUnit) => boolean;
  airfieldId?: string;
  bridgeId?: string;
  noun: string;
}

const NUMBER_WORDS = ['no', 'one', 'two', 'three'];
const live = (us: PersistentUnit[]): PersistentUnit[] => us.filter((u) => !u.destroyed);
const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The briefed target and what has to happen to it. */
function targetOf(c: CampaignState, focusId: string): Target | null {
  const tf = c.taskForces.find((t) => t.id === focusId);
  if (tf) {
    const units = live(tf.ships);
    const need = Math.min(2, units.length);
    const prize = units.some((u) => FLAGSHIPS.has(u.typeId));
    return { name: tf.name, units, need, noun: 'ship', task: `Sink ${NUMBER_WORDS[need]} ship${need === 1 ? '' : 's'}${prize ? ', or a cruiser or carrier' : ''}`, prize: (u) => FLAGSHIPS.has(u.typeId) };
  }
  const site = campaignBridges(c).find((b) => bridgeUid(b.id) === focusId);
  if (site) return { name: `${site.river} bridge`, units: [], need: 1, noun: 'bridge', bridgeId: site.id, task: 'Drop the bridge' };
  const fm = c.formations.find((f) => f.id === focusId);
  const field = c.airfields.find((a) => a.id === (fm ? (fm.kind === 'airfield' ? fm.airfieldId : undefined) : focusId));
  if (field) {
    const units = live(c.formations.filter((f) => f.faction === 'soviet' && f.airfieldId === field.id && (field.owner === 'contested' || f.kind === 'airfield')).flatMap((f) => f.units));
    const need = Math.min(2, units.length);
    return field.owner === 'contested'
      ? { name: `${field.name} garrison`, units, need, noun: 'target', task: `Destroy ${NUMBER_WORDS[need]} of the defences` }
      : { name: field.name, units, need, noun: 'target', airfieldId: field.id, task: 'Put the airfield out of use: the runway, or two other targets' };
  }
  if (!fm) return null;
  const units = live(fm.units);
  const need = Math.min(fm.kind === 'armour-column' ? 3 : 2, units.length);
  const noun = fm.kind === 'sam-battery' ? 'launcher or radar' : fm.kind === 'logistics' ? 'truck' : fm.kind === 'site' ? 'target' : 'vehicle';
  const nouns = fm.kind === 'sam-battery' ? 'launchers or radars' : `${noun}s`;
  return { name: fm.name, units, need, noun, task: `Destroy ${NUMBER_WORDS[need]} ${need === 1 ? noun : nouns}` };
}

/** What counts as done for a mission, for the briefing and the debrief. */
export function missionTask(c: CampaignState, m: { kind: string; focusId: string }): string | null {
  if (m.kind === 'RECON') return 'Fly over the target and bring the pictures home';
  if (m.kind === 'FIGHTER-SWEEP') return 'Shoot down two fighters';
  return targetOf(c, m.focusId)?.task ?? null;
}

const TYPE_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/^kamaz-fuel$/, 'fuel truck'], [/^ural/, 'supply truck'], [/^ewr/, 'search radar'], [/^runway$/, 'runway'], [/^fuel-tank$/, 'fuel tank'],
  [/^(qra|parked)-mig(\d+)$/, 'parked MiG-$2'], [/^(qra|parked)-su(\d+)$/, 'parked Su-$2'], [/^(qra|parked)-f5e$/, 'parked F-5E'],
  [/^ammo-dump$/, 'ammunition dump'], [/^naval-infantry$/, 'infantry position'], [/^hangar$|^bunker$/, '$&'], [/^farp-pad$/, 'helicopter pad'], [/^spg-2s3$/, '2S3 gun'], [/^spg-2s1$/, '2S1 gun'], [/^btr-zd$/, 'BTR-ZD anti-aircraft gun'],
];

/** A unit in words: a ship by name, a vehicle by type. */
export function unitWords(u: PersistentUnit): string {
  if (u.typeId.startsWith('ship-')) return u.hullName ?? u.typeId.slice(5);
  for (const [re, words] of TYPE_WORDS) if (re.test(u.typeId)) return words === '$&' ? u.typeId : words;
  const sa = /^(sa-\d+)-(.+)$/.exec(u.typeId);
  if (sa) return `${sa[1]!.toUpperCase()} ${sa[2] === 'radar' ? 'radar' : 'launcher'}`;
  return u.typeId.toUpperCase();
}

/** "Kirov, 2 T-80BV and 1 fuel truck". */
export function listUnits(us: ReadonlyArray<PersistentUnit>): string {
  const counts = new Map<string, number>();
  const parts: string[] = [];
  for (const u of us) {
    const w = unitWords(u);
    if (u.typeId.startsWith('ship-')) parts.push(w);
    else counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  for (const [w, n] of counts) parts.push(n === 1 ? `1 ${w}` : `${n} ${/[a-z]$/.test(w) ? `${w}s` : w}`);
  return parts.length <= 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Judge a sortie on its briefed target. Null when the report does not say what the target was. */
export function judgeSortie(prev: CampaignState, report: SortieReport, facts: SortieFacts): { outcome: TurnDebrief['outcome']; result: SortieResult } | null {
  if (!report.focusId) return null;
  const byAi = new Set(report.aiDestroyedUids ?? []);
  const mine = new Set(report.destroyedUids.filter((u) => !byAi.has(u)));
  const target = targetOf(prev, report.focusId);
  const inTarget = new Set((target?.units ?? []).map((u) => u.uid));
  const known = [...prev.taskForces.flatMap((t) => t.ships), ...prev.formations.filter((f) => f.faction === 'soviet').flatMap((f) => f.units)].filter((u) => !u.destroyed);
  const kills = known.filter((u) => mine.has(u.uid));
  const crippled = known.filter((u) => facts.crippledUids.has(u.uid));
  const isTarget = (u: PersistentUnit): boolean => inTarget.has(u.uid) || u.uid === report.dmpiUid;
  const hits = kills.filter(isTarget);
  const hurt = crippled.filter(isTarget);
  // What the Lightnings, the missile batteries or the sea shot down is theirs, not the flight's.
  const air = report.airKills + (report.wingmanAirKills ?? 0);
  const otherBridges = facts.bridgesDropped.filter((b) => b !== target?.bridgeId);

  let met = false;
  let part = false;
  let done: string;
  const doneParts = [
    hits.length > 0 ? `${listUnits(hits)} ${hits.every((u) => u.typeId.startsWith('ship-')) ? 'sunk' : 'destroyed'}` : '',
    hurt.length > 0 ? `${listUnits(hurt)} on fire and leaving` : '',
  ].filter(Boolean);
  if (report.kind === 'RECON') {
    met = report.reconConfirmed;
    done = met ? 'Seen and photographed' : '';
  } else if (report.kind === 'FIGHTER-SWEEP') {
    met = air >= 2;
    part = air === 1;
    done = air > 0 ? `${air} aircraft shot down` : '';
  } else if (target?.bridgeId) {
    met = facts.bridgesDropped.includes(target.bridgeId);
    const was = prev.bridges?.[target.bridgeId]?.damage ?? 0;
    part = (report.bridgeDamage?.[target.bridgeId] ?? 0) >= was + 0.1;
    done = met ? 'The bridge is in the river' : part ? 'Hit, but still standing' : '';
  } else {
    met = Boolean(report.dmpiUid && mine.has(report.dmpiUid))
      || (target?.airfieldId ? facts.airfieldsDisabled.includes(target.airfieldId) : hits.length + hurt.length >= (target?.need ?? 2))
      || hits.some((u) => target?.prize?.(u));
    part = hits.length + hurt.length > 0;
    done = target?.airfieldId && met && facts.airfieldsDisabled.includes(target.airfieldId) ? `Out of use${hits.length > 0 ? `: ${listUnits(hits)} destroyed` : ''}` : doneParts.join('; ');
  }

  // A bomb at the wrong time is half a success. So is a target hit on a flight that a fighter or a missile battery would have ended.
  const late = report.firstBombLateS;
  const allowed = theaterPackById(prev.packId).war.flights.find((f) => report.missionId === `plan-${f.id}`)?.onTimeS;
  const outOfTime = met && allowed !== undefined && (late === undefined || Math.abs(late) > allowed);
  if (late !== undefined && allowed !== undefined) done = [done, late === 0 ? 'on time to the second' : `${Math.abs(late)} s ${late > 0 ? 'late' : 'early'}`].filter(Boolean).join(', ');

  const extra = kills.filter((u) => report.kind === 'RECON' || report.kind === 'FIGHTER-SWEEP' || !isTarget(u));
  const bonus = [
    extra.length > 0 ? `${listUnits(extra)} ${extra.every((u) => u.typeId.startsWith('ship-')) ? 'sunk' : 'destroyed'}` : '',
    air > 0 && report.kind !== 'FIGHTER-SWEEP' ? `${air} aircraft shot down` : '',
    otherBridges.length > 0 ? `${plural(otherBridges.length, 'other bridge')} dropped` : '',
  ].filter(Boolean);
  const civilians = report.civilShipsSunk ?? [];
  const zone = report.kind === 'FIGHTER-SWEEP' ? 'Soviet fighter patrol' : 'Assigned area';
  return {
    outcome: met && !outOfTime && civilians.length === 0 ? 'SUCCESS' : met || part || bonus.length > 0 || report.reconConfirmed ? 'PARTIAL' : 'FAILED',
    result: {
      target: target?.name ?? zone,
      task: missionTask(prev, { kind: report.kind, focusId: report.focusId }) ?? 'Hit two targets in the area',
      done,
      bonus,
      ...(civilians.length > 0 ? { civilians } : {}),
      aircraftLost: report.playerCrashed || Boolean(report.capturedAtAirfield),
      ...(report.exercise?.deaths.length ? { paperDeath: report.exercise.deaths.map((d) => `Shot down: ${d.by}${d.back ? ', and back in the fight afterwards' : ''}`).join('. ') } : {}),
      ...(report.exercise?.trespassed.length ? { trespass: `You flew into ${report.exercise.trespassed.join(' and ')}. The range office wants a written explanation from the whole crew.` } : {}),
    },
  };
}

const FIELD_WORDS: Record<string, string> = { seized: 'just taken, no aircraft yet', supplying: 'transports flying in', 'fighter-ops': 'fighters flying', cratered: 'out of use' };
const hoursUntil = (c: CampaignState, hour: number | null | undefined): number => Math.max(1, Math.round((hour ?? c.elapsedHours) - c.elapsedHours));

/** The Soviet column nearest the capital. */
function nearestFront(c: CampaignState): { km: number; name: string; id: string } | null {
  const pack = theaterPackById(c.packId);
  const fronts = c.fronts.filter((f) => f.active && c.formations.some((x) => x.faction === 'soviet' && x.kind === 'armour-column' && x.frontId === f.id && liveCount(x.units) > 0));
  return fronts.map((f) => ({ km: frontDistanceToCapitalKm(f, pack.id), name: frontPosition(f).sectorName, id: f.id })).sort((a, b) => a.km - b.km)[0] ?? null;
}

const shortName = (s: string): string => s.replace(/\s*\([^)]*\)/g, '').trim();

/** The before-and-after lines, what they mean, and what else came in. `next` is the state after the turn. */
export function debriefFacts(prev: CampaignState, next: CampaignState, report: SortieReport, facts: SortieFacts, wing: PilotRecord | undefined, result: SortieResult, relief: ReadonlyArray<ReliefShift>):
Pick<TurnDebrief, 'changes' | 'meaning' | 'located' | 'meanwhile' | 'wingman'> {
  const changes: DebriefChange[] = [];
  const meaning: string[] = [];
  const pack = theaterPackById(prev.packId);
  const killed = new Set(report.destroyedUids);
  const gone = (us: PersistentUnit[]): PersistentUnit[] => us.filter((u) => !u.destroyed && killed.has(u.uid));
  const row = (label: string, before: string, after: string, tone: DebriefChange['tone']): void => { if (before !== after) changes.push({ label, before, after, tone }); };

  // Ships are on radar, so they can be counted.
  for (const tf of prev.taskForces) {
    const lost = tf.ships.filter((u) => !u.destroyed && (killed.has(u.uid) || facts.crippledUids.has(u.uid)));
    if (lost.length === 0) continue;
    const landing = (us: PersistentUnit[]): number => us.filter((u) => LANDING_SHIP_IDS.has(u.typeId)).length;
    const was = live(tf.ships);
    const left = was.filter((u) => !lost.includes(u));
    if (landing(lost) > 0) {
      row('Landing ships left', String(landing(was)), String(landing(left)), 'good');
      meaning.push(landing(left) === 0 ? 'No more Soviet troops can come ashore by sea.' : 'Fewer troops and tanks will come ashore with the next landing.');
    } else {
      row(shortName(tf.name), plural(was.length, 'ship'), left.length === 0 ? 'none left' : plural(left.length, 'ship'), 'good');
      if (lost.some((u) => u.typeId === 'ship-kiev')) meaning.push('The Forgers from the Kiev are out of the fight.');
      else if (tf.role === 'supply') meaning.push('What went down with it will not reach the columns.');
      else if (lost.some((u) => FLAGSHIPS.has(u.typeId))) meaning.push('The missile cover over the landing is thinner now.');
    }
  }
  // Ground targets: exact only where the flight counted them.
  for (const fm of prev.formations) {
    const lost = gone(fm.units);
    if (fm.faction !== 'soviet' || fm.kind === 'airfield' || lost.length === 0) continue;
    const left: GroundFormation = { ...fm, units: fm.units.map((u) => (killed.has(u.uid) ? { ...u, destroyed: true } : u)) };
    const n = liveCount(left.units);
    if (fm.kind === 'sam-battery') {
      row(shortName(fm.name), isLocated(prev, fm) ? `${knownCount(prev, fm)} launchers and radars` : 'not located', n === 0 ? 'destroyed' : `${isLocated(prev, fm) ? '' : 'found, '}${n} left`, 'good');
      meaning.push(n === 0 ? 'Strikes can go through that corridor without a missile battery in the way.' : 'The battery is weaker, but what is left can still shoot.');
    } else {
      const before = knownCount(prev, fm);
      const after = knownCount({ ...prev, intel: next.intel }, left);
      row(shortName(fm.name), before, n === 0 ? 'none left' : after === before ? `${lost.length} fewer` : after, 'good');
      if (fm.kind === 'logistics') meaning.push(n === 0 ? 'The column it fed now lives on what it carries.' : 'Less fuel will reach the column.');
      else if (fm.kind === 'site') meaning.push(n === 0 ? 'There is nothing left standing there.' : 'Part of it still stands.');
      else if (n === 0) meaning.push('That column is finished.');
      else if (lost.length >= 2) meaning.push('The column will be slower over the next few hours.');
    }
  }
  for (const id of facts.airfieldsDisabled) {
    const was = prev.airfields.find((a) => a.id === id);
    const now = next.airfields.find((a) => a.id === id);
    if (!was || !now) continue;
    const h = hoursUntil(next, now.repairCompleteHour);
    row(was.name, FIELD_WORDS[was.airheadStage] ?? 'in use', now.operational ? 'repaired' : `out of use, about ${h} h`, 'good');
    meaning.push(`No Soviet aircraft will fly from ${was.name} until the runway is mended.`);
  }
  for (const id of facts.bridgesDropped) {
    const site = campaignBridges(prev).find((b) => b.id === id);
    if (!site) continue;
    const h = Math.ceil(next.bridges?.[id]?.workLeftH ?? 0);
    row(`${site.river} bridge`, 'standing', h > 0 ? `down, about ${h} h of work` : 'down', 'good');
    meaning.push('Tanks, guns and trucks have to wait on the far bank until engineers mend it.');
  }
  const located = newlyLocated(prev, next);

  // What the staff at home keep count of.
  const reliefAt = (c: CampaignState): number | null => (c.hostilitiesOpen && !c.natoReliefArrived ? reliefHour(c) : null);
  const eta0 = reliefAt(prev);
  const eta1 = reliefAt(next);
  if (eta0 !== null && eta1 !== null && Math.abs(eta1 - eta0) >= 1) {
    const d = Math.round(eta1 - eta0);
// Both on the clock after the flight, so the hours that passed anyway do not hide the change.
    const due = (eta: number): string => `due in ${Math.max(1, Math.round(eta - next.elapsedHours))} h`;
    row('NATO relief', due(eta0), due(eta1), d < 0 ? 'good' : 'bad');
  }
  const ready = (c: CampaignState): number => c.squadron.airframesAvailable;
  if (ready(prev) !== ready(next)) row('Squadron aircraft ready', String(ready(prev)), String(ready(next)), ready(next) > ready(prev) ? 'good' : 'bad');
  const was = nearestFront(prev);
  const now = nearestFront(next);
  if (was && now) row(`Nearest Soviet column to ${pack.capitalName}`, `${was.km} km`, `${now.km} km`, now.km < was.km ? 'bad' : now.km > was.km ? 'good' : 'same');

  if (report.kind === 'RECON' && report.reconConfirmed && meaning.length === 0) {
    meaning.push(prev.hostilitiesOpen ? 'Strikes can be planned on what you photographed.' : 'The landing ships are loaded, and the fleet has not turned back.');
  }
  if (meaning.length === 0 && located.length > 0) meaning.push('The next crews can plan their way around the missile battery you found, or go after it.');
  if (meaning.length === 0) meaning.push(report.kind === 'RECON' ? 'Without pictures of the target it will take another flight.' : report.kind === 'AIRFIELD-STRIKE' ? 'The airfield is still in use, and it will take another flight.' : `The target is ${result.done || targetDamaged(prev, report) ? 'damaged' : 'untouched'}, and it will take another flight.`);

  return {
    changes,
    meaning: [...new Set(meaning)].slice(0, 2).join(' '),
    ...(located.length > 0 ? { located } : {}),
    meanwhile: [...reliefLines(relief, prev), ...meanwhile(prev, next)],
    ...(report.wingmanFlew && wing ? {
      wingman: {
        callsign: wing.callsign,
        name: `${wing.rank} ${wing.name.replace(/\s*\([^)]*\)$/, '')}`,
        sorties: wing.sorties,
        status: report.wingmanLost ? 'missing' as const : (report.wingmanDamagePct ?? 0) >= 20 ? 'damaged' as const : 'home' as const,
      },
    } : {}),
  };
}

/** Did the flight leave a mark on the briefed target that the result does not count? */
function targetDamaged(prev: CampaignState, report: SortieReport): boolean {
  const uids = new Set((targetOf(prev, report.focusId ?? '')?.units ?? []).filter((u) => (u.damage ?? 0) < 0.15).map((u) => u.uid));
  return (report.damagedUnits ?? []).some((d) => uids.has(d.uid));
}

/** Why the relief is due earlier or later than before, so that the date never moves without a reason. */
function reliefLines(shifts: ReadonlyArray<ReliefShift>, prev: CampaignState): string[] {
  if (shifts.length === 0 || !prev.hostilitiesOpen || prev.natoReliefArrived) return [];
  return [`NATO relief: ${shifts.map((s) => `${s.why} (${Math.abs(s.hours)} h ${s.hours < 0 ? 'earlier' : 'later'})`).join('; ')}.`];
}

/** What radar and people on the ground reported while the flight was up. */
function meanwhile(prev: CampaignState, next: CampaignState): string[] {
  const out: string[] = [];
  const pack = theaterPackById(next.packId);
  for (const af of next.airfields) {
    const before = prev.airfields.find((a) => a.id === af.id);
    if (!before || before.owner === af.owner) continue;
    const name = shortName(af.name);
    out.push(af.owner === 'soviet' ? `Locals say Soviet troops hold ${name}.` : af.owner === 'contested' ? `There is fighting around ${name}.` : `${name} is back in NATO hands.`);
  }
  for (const f of next.fronts) {
    const col = next.formations.find((x) => x.faction === 'soviet' && x.kind === 'armour-column' && x.frontId === f.id && liveCount(x.units) > 0);
    if (!f.active || !col) continue;
    const old = prev.fronts.find((x) => x.id === f.id);
    // Along the road: round a fjord it leads away from the capital for a while.
    const moved = old?.active ? ((f.progressPct - old.progressPct) / 100) * routeLengthKm(f.route) : 0;
    const side = frontDef(next, f.id).long.toLowerCase();
    const where = frontPosition(f).sectorName;
    const size = `${aboutCount(liveCount(col.units))} vehicles`;
    out.push(moved >= 1
      ? `Locals saw the ${side} column (${size}) near ${where}, ${Math.round(moved)} km further on.`
      : moved <= -1 ? `The ${side} column (${size}) has been pushed back to ${where}.` : `The ${side} column (${size}) has not moved from ${where}.`);
  }
  for (const tf of next.taskForces) {
    if (!prev.taskForces.some((t) => t.id === tf.id) && liveCount(tf.ships) > 0) out.push(`Radar shows ${plural(liveCount(tf.ships), 'ship')} more coming from the east: ${shortName(tf.name)}.`);
  }
  if (next.natoReliefArrived && !prev.natoReliefArrived) out.push('The first NATO relief has landed.');
  return out.slice(0, 4);
}
