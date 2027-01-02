import Ajv from 'ajv';
import { parseCampaignDate } from '../campaign/calendar';
import { FLEET_IDS, TARGET_GROUPS, type CampaignFile, type WarFile } from '../campaign/campaignFile';
import { DEFAULT_WORDS, STEADY_NAMES } from '../campaign/words';
import campaignSchema from '../../content/schemas/campaign.schema.json';
import forcesSchema from '../../content/schemas/campaign-forces.schema.json';
import storySchema from '../../content/schemas/campaign-story.schema.json';
import warSchema from '../../content/schemas/campaign-war.schema.json';
import tsr2Loadouts from '../../content/aircraft/tsr2/loadouts.json';
import groundTypes from '../../content/ground/targets.json';
import { SOVIET_VESSEL_SPECS } from '../sim/combat/navalSpecs';
import { isGuest } from '../campaign/airheadAircraft';
import { registeredAircraftSpec } from '../sim/aircraftRegistry';
import { aircraftLibrary } from './aircraft';
import { DataFileError, plainEnglish, type ErrorLike } from './dataErrors';
import { isObject, mergeData, type Json } from './mergeData';

// Reads a campaign folder: campaign.json, and beside it forces.json, words.json, story.json and war.json. A campaign that says "basedOn" starts from
// another one and holds only what is different. What comes out has been checked, or a DataFileError says in plain English what is wrong.

const ajv = new Ajv({ allErrors: true, strict: false });
const checks = { campaign: ajv.compile(campaignSchema), forces: ajv.compile(forcesSchema), story: ajv.compile(storySchema), war: ajv.compile(warSchema) };

/** What a campaign does not take over from the one it is based on. The climate goes with the date. */
const OWN = ['id', 'order', 'follows', 'climate', 'sources'] as const;

const body = (v: unknown): unknown => { if (!isObject(v)) return v; const { $schema: _, ...rest } = v; return rest; };

/** One raw campaign out of the files of its folder. `file` gives a file beside campaign.json, or undefined. */
export function composeCampaign(main: Json, file: (name: string) => unknown, baseOf: (id: string) => Json | undefined): Json {
  const { basedOn, ...own } = body(main) as Json;
  const raw: Json = { ...own };
  for (const part of ['forces', 'words', 'story', 'war'] as const) {
    const given = body(file(`${part}.json`));
    if (given !== undefined) raw[part] = given;
  }
  if (basedOn === undefined) return { ...raw, words: raw.words ?? {}, story: raw.story ?? { events: [] } };
  const base = typeof basedOn === 'string' ? baseOf(basedOn) : undefined;
  if (!base) throw new DataFileError('The campaign', [`"basedOn" is "${String(basedOn)}", but there is no campaign called that.`]);
  const from = { ...base };
  for (const k of OWN) delete from[k];
  // "words": null or "story": null in campaign.json: none of the other campaign's, but the plain words, or no events.
  for (const k of ['words', 'story'] as const) {
    if (own[k] !== null) continue;
    delete from[k];
    raw[k] ??= k === 'words' ? {} : { events: [] };
  }
  // deliveriesEveryHours is the one field here where null means something.
  const merged = mergeData(from, raw, true) as Json;
  if (raw.deliveriesEveryHours === null) merged.deliveriesEveryHours = null;
  // So are these two in war.json.
  if (isObject(raw.war) && isObject(merged.war)) for (const k of ['endsAtHour', 'alliesFromHour']) if (raw.war[k] === null) merged.war[k] = null;
  return merged;
}

const names = (line: string): string[] => [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

function checkLine(at: string, given: unknown, like: string | string[], live: readonly string[], out: string[]): void {
  const lines = Array.isArray(like) ? given : [given];
  if (!Array.isArray(lines) || lines.some((l) => typeof l !== 'string') || (Array.isArray(like) && Array.isArray(given) && given.length !== like.length && !live.includes('*'))) {
    out.push(`"${at}" should be ${Array.isArray(like) ? `a list of ${live.includes('*') ? '' : `${like.length} `}texts` : 'text'}.`);
    return;
  }
  for (const n of new Set((lines as string[]).flatMap(names))) {
    if (!STEADY_NAMES.includes(n) && !live.includes(n)) out.push(`"${at}" uses {${n}}, which has no meaning there. It can use: ${[...live.filter((x) => x !== '*'), ...STEADY_NAMES].map((x) => `{${x}}`).join(' ')}.`);
  }
}

function checkWords(words: unknown): string[] {
  const out: string[] = [];
  if (!isObject(words)) return ['words.json should hold one group of fields, { ... }.'];
  for (const [k, v] of Object.entries(words)) {
    if (k === 'chapters') continue;
    const like = (DEFAULT_WORDS as unknown as Record<string, string | string[]>)[k];
    if (like === undefined) out.push(`words.json has "${k}", which the game does not use. Check the spelling; every word is in src/campaign/words.ts.`);
    else checkLine(`words.${k}`, v, like, [...new Set([like].flat().flatMap(names))], out);
  }
  const live = ['*', 'aircraft', 'landingShips', 'ships', 'front', 'natoGround', 'fields', 'days', 'hours', 'sorties', 'shipsSunk', 'fieldsClosed', 'reason', 'carrierNote', 'landingNote', 'airheadNote', 'groundNote'];
  for (const [id, chapter] of Object.entries(isObject(words.chapters) ? words.chapters : {})) {
    const like = (DEFAULT_WORDS.chapters as Record<string, unknown>)[id] as Record<string, string | string[]> | undefined;
    if (!like || !isObject(chapter)) { out.push(`words.chapters has "${id}". The chapters are: ${Object.keys(DEFAULT_WORDS.chapters).join(', ')}.`); continue; }
    for (const [k, v] of Object.entries(chapter)) {
      if (like[k] === undefined) out.push(`words.chapters.${id} has "${k}". A chapter has: ${Object.keys(like).join(', ')}.`);
      else checkLine(`words.chapters.${id}.${k}`, v, like[k], live, out);
    }
  }
  return out;
}

/** war.json: everything that is named has to be there. */
function checkWar(f: CampaignFile, war: WarFile, { field, unit, out }: { field: (at: string, id: string) => void; unit: (at: string, id: string) => void; out: string[] }): void {
  const landing = war.landing ?? true;
  if (!landing && !war.goals) out.push('war.json has "landing": false, so it needs "goals": nobody else can say what wins.');
  if (landing && war.kind === 'exercise') out.push('war.json: an exercise needs "landing": false.');
  if (landing && war.fronts) out.push('war.json: a landing uses the two roads of its map. For "fronts" of your own, put "landing": false.');
  const fronts = landing ? ['north', 'south'] : (war.fronts ?? []).map((x) => x.id);
  const groups = (war.units ?? []).map((u) => u.id);
  const fields = Object.keys(f.forces.airfields);
  const targets = [...groups, ...Object.keys(f.forces.fleet), ...fields];
  const one = (at: string, id: string, list: readonly string[], what: string): void => { if (!list.includes(id)) out.push(`${at} names ${what} "${id}", which is not there. There is: ${list.join(', ') || 'nothing'}.`); };
  const twice = (what: string, ids: readonly string[]): void => { for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) out.push(`war.json has two ${what} called "${id}".`); };
  twice('unit groups', groups);
  twice('fronts', fronts);
  twice('flights', (war.flights ?? []).map((x) => x.id));
  for (const x of war.fronts ?? []) for (const id of [x.base, ...(x.enemyTakes ?? []), ...(x.ownTakes ?? [])]) if (id) field(`The front ${x.id}`, id);
  for (const id of Object.keys(war.airfields ?? {})) field('war.airfields', id);
  for (const u of war.units ?? []) {
    for (const t of u.units) unit(`The group ${u.id}`, typeof t === 'string' ? t : t.type);
    if (u.airfield) field(`The group ${u.id}`, u.airfield);
    if (u.kind === 'column') one(`The group ${u.id}`, u.front ?? '', fronts, 'the front');
    else if (!u.at && !u.oneOf && !u.airfield) out.push(`The group ${u.id} needs a place: "at" or "airfield".`);
  }
  const flights = (war.flights ?? []).map((x) => x.id);
  for (const x of war.flights ?? []) {
    if (typeof x.target === 'string') one(`The flight ${x.id}`, x.target, targets, 'the target');
    for (const id of x.after ?? []) one(`The flight ${x.id}`, id, flights, 'the flight');
    if (x.loadout) one(`The flight ${x.id}`, x.loadout, tsr2Loadouts.loadouts.map((l) => l.id), 'the loadout');
  }
  for (const g of [...(war.goals?.win ?? []), ...(war.goals?.lose ?? [])]) {
    if (g.destroy) one(`The goal "${g.text}"`, g.destroy, [...TARGET_GROUPS, ...targets], 'the target');
    if (g.front) one(`The goal "${g.text}"`, g.front.id, fronts, 'the front');
    for (const id of [g.ownField, g.enemyField]) if (id) field(`The goal "${g.text}"`, id);
    if (Object.keys(g).every((k) => k === 'text' || k === 'share')) out.push(`The goal "${g.text}" says nothing that can be checked, such as "destroy" or "hour".`);
    if (typeof g.flights === 'string' && g.flights !== 'all') out.push(`The goal "${g.text}": "flights" is a number or "all".`);
  }
  for (const e of war.enemyAir ?? []) for (const id of Object.keys(e.aircraft)) one('war.enemyAir', id, Object.keys(f.forces.sovietAir), 'the aircraft');
  if (war.range && war.kind !== 'exercise') out.push('war.json: "range" belongs to an exercise.');
  for (const s of war.squadrons ?? []) field(`The squadron ${s.id}`, s.base);
}

const NONE_OF = { airheadAir: { supplying: [], fighterOps: [], siege: [], limits: {}, fightersAfterH: 0, supplyingText: 'transports', fighterText: 'fighters' },
  sams: { dropped: [], airlifted: [], beach: [], beachSecond: [], followOn: [], shipped: 0 }, paratroops: { column: ['btr-80'], airfieldGun: 'zsu-23-4' } };
const NO_EVACUATION = { id: '', title: '', summary: '', briefing: '', targetName: '', target: [0, 0], then: { bearingDeg: 0, distanceNm: 0 } };

/** A war without a landing may leave out everything that only a landing has, and the aircraft that neither side brings. */
function fillIn(raw: Json): Json {
  if (!isObject(raw.war) || raw.war.landing !== false || !isObject(raw.forces) || !isObject(raw.bases)) return raw;
  const none = (ids: readonly string[], of: (id: string) => Json): Json => Object.fromEntries(ids.map((id) => [id, of(id)]));
  const air = forcesSchema.properties;
  return {
    evacuation: NO_EVACUATION, fronts: { north: '', south: '' }, supplyFrom: [0, 0], deliveriesEveryHours: null, radarSites: [], awacsBase: raw.bases.home, ...raw,
    bases: { airhead: '', beachhead: '', siege: '', reserve: '', ...raw.bases },
    forces: {
      natoSams: [], sovietsReactToTsr2: false, fleet: {}, supplyShips: [], truckEscort: 'btr-80', ...NONE_OF, ...raw.forces,
      natoAir: { ...none(air.natoAir.required, (id) => ({ name: id.toUpperCase(), count: 0 })), ...(raw.forces.natoAir as Json | undefined) },
      sovietAir: { ...none(air.sovietAir.required, (id) => ({ label: id.toUpperCase(), group: 'airhead', base: '-', count: 0 })), ...(raw.forces.sovietAir as Json | undefined) },
    },
  };
}

/** What the schema cannot see: days that do not exist, airfields and units that are named but not there. */
function crossChecks(f: CampaignFile): string[] {
  const out: string[] = [];
  const { forces } = f;
  if (!parseCampaignDate(f.date)) out.push(`"date" is "${f.date}", which is not a day. Write it as year-month-day, such as 1986-03-14.`);
  const fields = Object.keys(forces.airfields);
  const field = (at: string, id: string): void => { if (!fields.includes(id)) out.push(`${at} is "${id}", but forces.json has no such airfield. It has: ${fields.join(', ')}.`); };
  const landing = f.war?.landing ?? true;
  for (const [role, id] of Object.entries(f.bases)) if (landing || id !== '' || role === 'home' || role === 'capital') field(`bases.${role}`, id);
  for (const s of forces.natoSams) field(`The airfield of ${s.id}`, s.airfield);
  const known = new Set([...groundTypes.types.map((t) => t.id)]);
  const unit = (at: string, id: string): void => { if (!known.has(id)) out.push(`${at} has the unit "${id}", which the game does not have. The units are in content/ground/targets.json.`); };
  const uids = new Set<string>();
  const once = (at: string, uid: string): void => { if (uids.has(uid)) out.push(`${at}: the uid "${uid}" is used twice.`); uids.add(uid); };
  for (const s of forces.natoSams) for (const u of s.units) { unit(s.name, u.type); once(s.name, u.uid); }
  if (landing) {
    if (Object.values(f.evacuation).includes('')) out.push('The evacuation has an empty text. A landing needs one, for when it is lost.');
    for (const id of FLEET_IDS) if (!forces.fleet[id]) out.push(`forces.json has no ships called "${id}". A landing needs ${FLEET_IDS.join(', ')}. For a war without one, put "landing": false in war.json.`);
  }
  if ((f.war?.enemySupply ?? landing) && forces.supplyShips.length !== 6) out.push('forces.json needs the names of six supply ships: three cargo ships, an oiler, two frigates.');
  for (const [id, group] of Object.entries(forces.fleet)) {
    for (const s of group.ships) {
      once(id, s.uid);
      if (!(s.type in SOVIET_VESSEL_SPECS) || !known.has(s.type)) out.push(`${id}: "${s.type}" is not a ship the game has. It has: ${Object.keys(SOVIET_VESSEL_SPECS).filter((x) => known.has(x)).join(', ')}.`);
      for (const u of s.cargo ?? []) { unit(`The cargo of ${s.name}`, u.type); once(s.name, u.uid); }
    }
  }
  for (const u of [...forces.paratroops.column, forces.paratroops.airfieldGun]) unit('paratroops', u);
  unit('truckEscort', forces.truckEscort);
  const enemyAir = Object.keys(forces.sovietAir);
  for (const id of enemyAir.filter(isGuest)) {
    if (!(aircraftLibrary().get(id) ?? registeredAircraftSpec(id))?.ai?.fighter) out.push(`sovietAir has "${id}", which is not a fighter that the computer can fly. Look in content/aircraft/.`);
  }
  for (const k of ['supplying', 'fighterOps', 'siege'] as const) {
    for (const [id] of forces.airheadAir[k]) if (!enemyAir.includes(id)) out.push(`airheadAir.${k} has "${id}", which is not in sovietAir.`);
  }
  if (f.war) checkWar(f, f.war, { field, unit, out });
  for (const k of ['dropped', 'airlifted', 'beach', 'beachSecond', 'followOn'] as const) for (const u of forces.sams[k]) unit(`sams.${k}`, u);
  return out;
}

/** Check a composed campaign. */
export function parseCampaign(given: Json): CampaignFile {
  const raw = fillIn(given);
  const what = `The campaign ${typeof raw.id === 'string' ? `"${raw.id}"` : 'file'}`;
  const problems: string[] = [];
  const parts = [[checks.campaign, raw, ''], [checks.forces, raw.forces, 'forces.json: '], [checks.story, raw.story, 'story.json: ']] as const;
  for (const [check, value, name] of [...parts, ...(raw.war === undefined ? [] : [[checks.war, raw.war, 'war.json: '] as const])]) {
    if (!check(value)) problems.push(...(check.errors ?? []).map((e) => name + plainEnglish(e as ErrorLike)));
  }
  problems.push(...checkWords(raw.words));
  if (problems.length === 0) problems.push(...crossChecks(raw as unknown as CampaignFile));
  if (problems.length > 0) throw new DataFileError(what, problems);
  return { ...(raw as unknown as CampaignFile), story: (raw.story as { events: CampaignFile['story'] }).events };
}
