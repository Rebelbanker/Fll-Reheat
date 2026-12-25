import { Rng } from '../sim';
import type { CampaignState, GroundFormation, IntelFix, PersistentUnit, SortieReport, UnitSighting } from './types';

// What NATO knows. Radar plots ships and aircraft, and people on the ground pass on what they see from the road, but a missile battery dug in off
// the road is only "reported near" a place until a flight finds it: by eye, on radar, on the warning receiver, or by being shot at.
// A battery once found stays found, since none of them move. `intel` is missing in saves from before this and in the combat quick start: there
// everything counts as known.

/** How far off a battery that has only been reported may be from where the map puts it. */
export const REPORTED_WITHIN_M = 5_000;
/** Vehicles on the road were counted properly only if the flight saw most of them this recently. */
const COUNT_GOOD_FOR_H = 6;

const isSovietBattery = (fm: GroundFormation): boolean => fm.faction === 'soviet' && fm.kind === 'sam-battery';

/** Does NATO know exactly where this formation is? Only missile batteries are ever in doubt. */
export function isLocated(c: Pick<CampaignState, 'intel'>, fm: GroundFormation): boolean {
  return !c.intel || !isSovietBattery(fm) || fm.units.some((u) => c.intel![u.uid]);
}

/** Where NATO's map puts a formation: its true place, or near it when it has only been reported. */
export function natoPosition(c: Pick<CampaignState, 'intel' | 'seed'>, fm: GroundFormation): { x: number; y: number; located: boolean } {
  if (isLocated(c, fm)) return { x: fm.x, y: fm.y, located: true };
  let h = c.seed;
  for (let i = 0; i < fm.id.length; i++) h = (Math.imul(h, 31) + fm.id.charCodeAt(i)) >>> 0;
  const rng = new Rng(h);
  const bearing = rng.next() * Math.PI * 2;
  const off = REPORTED_WITHIN_M * (0.55 + 0.35 * rng.next());
  return { x: Math.round(fm.x + Math.sin(bearing) * off), y: Math.round(fm.y + Math.cos(bearing) * off), located: false };
}

/** Units of the batteries that have not been found, so that maps and steering can leave them out. */
export function unlocatedUids(c: CampaignState): Map<string, string> {
  const out = new Map<string, string>();
  for (const fm of c.formations) if (!isLocated(c, fm)) for (const u of fm.units) out.set(u.uid, fm.id);
  return out;
}

/** A count as somebody at the roadside would give it. */
export function aboutCount(n: number): string {
  if (n <= 0) return 'no';
  if (n <= 2) return 'one or two';
  if (n <= 5) return 'a few';
  if (n <= 8) return 'about half a dozen';
  return `about ${Math.round(n / 5) * 5}`;
}

/** How many of a formation NATO can speak of: the exact number if a flight counted them lately, else a rough one. */
export function knownCount(c: Pick<CampaignState, 'intel' | 'elapsedHours'>, fm: GroundFormation): string {
  const live = fm.units.filter((u) => !u.destroyed);
  if (!c.intel || fm.faction !== 'soviet') return String(live.length);
  const seen = live.filter((u) => {
    const fix = c.intel![u.uid];
    return fix && (fm.kind === 'sam-battery' || c.elapsedHours - fix.hour <= COUNT_GOOD_FOR_H);
  }).length;
  return seen >= live.length * 0.6 ? String(live.length) : aboutCount(live.length);
}

/** "4 vehicles", "about 20 vehicles", "one or two vehicles". */
export const knownVehicles = (c: Pick<CampaignState, 'intel' | 'elapsedHours'>, fm: GroundFormation, noun = 'vehicles'): string => {
  const n = knownCount(c, fm);
  return `${n} ${n === '1' ? noun.replace(/s$/, '') : noun}`;
};

/** `n` vehicles of these formations together: exact only if every one of them was counted lately. */
export function knownTotal(c: Pick<CampaignState, 'intel' | 'elapsedHours'>, fms: readonly GroundFormation[], n: number): string {
  const live = fms.filter((fm) => fm.units.some((u) => !u.destroyed));
  return live.every((fm) => /^\d+$/.test(knownCount(c, fm))) ? String(n) : aboutCount(n);
}

/** The Soviet columns on one front, or on all of them. */
export const sovietColumns = (c: Pick<CampaignState, 'formations'>, frontId?: string): GroundFormation[] =>
  c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && (!frontId || f.frontId === frontId));

/** How NATO describes a missile battery on the target list. */
export function batteryReport(c: CampaignState, fm: GroundFormation): string {
  return isLocated(c, fm)
    ? `Position known, ${knownVehicles(c, fm, 'launchers and radars')}.`
    : `Reported by locals within ${REPORTED_WITHIN_M / 1000} km of here. Exact position not known: it will show itself when its radar comes on.`;
}

/** Fuel as it can be judged from outside: is the column moving, and are trucks reaching it? */
export function fuelReport(loads: number): string {
  if (loads <= 0) return 'out of fuel, stopped';
  return loads < 1.5 ? 'short of fuel' : 'still moving, no sign of fuel trouble';
}

/** Write a flight's sightings into the record. Whatever it destroyed, it saw, and a photographed target is seen in full. */
export function recordSightings(c: CampaignState, report: SortieReport): void {
  if (!c.intel) return;
  const hour = c.elapsedHours;
  const living = new Set(c.formations.filter((f) => f.faction === 'soviet').flatMap((f) => f.units.map((u) => u.uid)));
  const note = (uid: string, fix: IntelFix): void => {
    if (!living.has(uid)) return;
    const old = c.intel![uid];
    c.intel![uid] = old ? { ...old, hour } : fix;
  };
  for (const s of report.sightings ?? []) note(s.uid, { hour, source: s.source, ...(s.by ? { by: s.by } : {}) });
  const byAi = new Set(report.aiDestroyedUids ?? []);
  for (const uid of report.destroyedUids) note(uid, { hour, source: 'seen', ...(byAi.has(uid) ? { by: 'another NATO crew' } : {}) });
  if (report.reconConfirmed && report.focusId) {
    for (const u of c.formations.find((f) => f.id === report.focusId)?.units ?? []) note(u.uid, { hour, source: 'seen' });
  }
  for (const uid of Object.keys(c.intel)) if (!living.has(uid)) delete c.intel[uid];
}

const SOURCE_WORDS: Record<UnitSighting['source'], (by: string) => string> = {
  fired: (by) => `It fired at ${by}.`,
  seen: (by) => `Seen by ${by}.`,
  radar: (by) => `Picked up on radar by ${by}.`,
  'warning-receiver': (by) => `Its radar was heard by ${by}.`,
};
const FOUND_ORDER: ReadonlyArray<UnitSighting['source']> = ['fired', 'seen', 'radar', 'warning-receiver'];

/** Batteries that were only reported before the sortie and are on the map now, with how they were found. */
export function newlyLocated(prev: CampaignState, next: CampaignState): Array<{ id: string; text: string }> {
  if (!prev.intel || !next.intel) return [];
  const out: Array<{ id: string; text: string }> = [];
  for (const fm of prev.formations) {
    if (!isSovietBattery(fm) || isLocated(prev, fm)) continue;
    const fixes = fm.units.map((u: PersistentUnit) => next.intel![u.uid]).filter((f): f is IntelFix => Boolean(f));
    const best = fixes.sort((a, b) => FOUND_ORDER.indexOf(a.source) - FOUND_ORDER.indexOf(b.source))[0];
    if (best) out.push({ id: fm.id, text: `${fm.name}. ${SOURCE_WORDS[best.source](best.by ?? 'your flight')}` });
  }
  return out;
}
