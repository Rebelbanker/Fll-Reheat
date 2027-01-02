import type { Rng } from '../sim';
import { heldCrossing, supplyRoadCut } from './bridges';
import { isDarkAt } from './daylight';
import { truckReach } from './roadMarch';
import { campaignTempoById, difficultyById } from './theater';
import { aboutCount, fuelReport } from './intel';
import { landShippedBattery } from './samSites';
import { headingIn } from './startForces';
import { frontDef, theaterPackById, type TheaterPackDescriptor } from './theaterPacks';
import {
  routeLengthKm, type CampaignState, type CampaignSupply, type GroundFront, type NatoConvoy, type NavalTaskForce, type PersistentUnit,
} from './types';

// Supply by ship and truck. Soviet stores reach the beach only aboard ships, and the columns only aboard trucks; the NATO relief comes on a
// convoy. Everything on the way can be sunk or burnt, and nothing that is lost comes back.
//
// The unit is the "load": what one column burns and shoots in a three-hour turn on the move.

export const SUPPLY_FORCE_ID = 'tf-supply';
/** What a column carries with it, in loads. */
export const COLUMN_STORES = 3;
/** Loads one truck brings forward in a turn. */
const LOADS_PER_TRUCK = 0.5;
export const TRUCKS_PER_CONVOY = 4;
const LOADS_PER_SUPPLY_SHIP = 8;
const TRUCKS_PER_SUPPLY_SHIP = 3;
/** Loads one ship can put ashore in a turn. */
const UNLOAD_PER_TURN = 4;
const TURN_H = 3;
const CONVOY_KMH = 16 * 1.852;
/**
 * Hours before arrival at which a convoy passes the waters where a Soviet submarine may be waiting. Few boats were to be spared for the
 * Atlantic (most guard the missile submarines at home), and the relief looks like the cargo traffic that feeds Iceland, so most convoys
 * are never found.
 */
const SUBMARINE_HOURS_OUT = 12;
const SUBMARINE_FINDS = 0.35;
const TORPEDO_ATTACKS = 2;
const TORPEDO_HIT = 0.6;
/** The second convoy is a day behind the first. */
export const SECOND_CONVOY_H = 24;

const afloat = (s: PersistentUnit): boolean => !s.destroyed && !s.withdrawing;
const half = (n: number): number => Math.round(n * 2) / 2;
export const isSupplyTruck = (u: PersistentUnit): boolean => u.typeId === 'ural-4320' || u.typeId === 'kamaz-fuel';

/** Stores and trucks aboard each ship of the landing force. */
const LANDING_STORES: Record<string, { loads: number; trucks: number }> = {
  'ship-alligator': { loads: 3, trucks: 2 },
  'ship-ropucha': { loads: 2, trucks: 1 },
  'ship-roro': { loads: 6, trucks: 2 },
  'ship-chilikin': { loads: 6, trucks: 0 },
};

/** Load the landing force. Ships that have been loaded once are left alone. */
export function loadLandingStores(c: CampaignState): void {
  for (const tf of c.taskForces) {
    if (tf.id !== 'tf-deso') continue;
    // A save from before supplies were counted: the waves already ashore took their share.
    const share = Math.max(0, 3 - tf.offloadWaves) / 3;
    for (const s of tf.ships) {
      const st = LANDING_STORES[s.typeId];
      if (!st || s.supplyLoads !== undefined) continue;
      s.supplyLoads = s.destroyed ? 0 : Math.round(st.loads * share);
      s.supplyTrucks = s.destroyed || tf.offloadWaves > 0 ? 0 : st.trucks;
    }
  }
}

function supplyShips(pack: TheaterPackDescriptor): PersistentUnit[] {
  const spec: Array<[string, number, number]> = [
    ['ship-roro', 0, 0], ['ship-roro', 1100, 700], ['ship-roro', 1100, -700], ['ship-chilikin', 2200, 0],
    ['ship-krivak', -1500, 1100], ['ship-krivak', -1500, -1100],
  ];
  return spec.map(([typeId, dx, dy], i) => ({
    uid: `supply-${i + 1}`, typeId, hullName: pack.forces.supplyShips[i]!, dx, dy, headingDeg: headingIn(pack), destroyed: false,
  }));
}

const NATO_SHIPS: Record<1 | 2, { transports: string[]; escorts: string[] }> = {
  1: { transports: ['MV Contender Argent', 'USNS Mercury', 'RFA Sir Bedivere', 'USNS Jupiter'], escorts: ['HMS Alacrity', 'USS Klakring'] },
  2: { transports: ['USNS Meteor', 'MV Baltic Ferry'], escorts: ['HMS Avenger'] },
};

function natoConvoy(n: 1 | 2): NatoConvoy {
  const { transports, escorts } = NATO_SHIPS[n];
  const ship = (typeId: string, uid: string, hullName: string, dx: number, dy: number): PersistentUnit =>
    ({ uid, typeId, hullName, dx, dy, headingDeg: 60, destroyed: false });
  return {
    id: `nato-convoy-${n}`,
    name: n === 1 ? 'NATO Relief Convoy' : 'NATO Second Convoy',
    landed: false,
    ships: [
      ...transports.map((h, i) => ship('ship-nato-transport', `nato-convoy-${n}-t${i + 1}`, h, i % 2 === 0 ? 500 : -500, -900 * Math.floor(i / 2))),
      ...escorts.map((h, i) => ship('ship-nato-frigate', `nato-convoy-${n}-e${i + 1}`, h, i === 0 ? 1600 : -1600, 900)),
    ],
  };
}

/** The convoys that carry the NATO relief, or none where the pack brings it without ships. */
export function createNatoConvoys(c: Pick<CampaignState, 'packId'>): NatoConvoy[] {
  return theaterPackById(c.packId).reliefSeaRoute ? [natoConvoy(1), natoConvoy(2)] : [];
}

export function createSupply(c: Pick<CampaignState, 'packId' | 'campaignTempo' | 'elapsedHours'>): CampaignSupply {
  const clock = campaignTempoById(c.campaignTempo).sovietClockScale;
  return {
    // What the paratroops brought with them.
    ashoreLoads: 6,
    truckPool: 4,
    atFront: Object.fromEntries(theaterPackById(c.packId).fronts.map((f) => [f.id, 2])),
    inPort: supplyShips(theaterPackById(c.packId)),
    sailHour: c.elapsedHours + Math.round(30 * clock),
  };
}

/** Put one wave's share of the stores ashore. The last wave lands everything that is left. */
export function landStores(c: CampaignState, tf: NavalTaskForce, last: boolean): number {
  const sup = c.supply;
  if (!sup) return 0;
  let landed = 0;
  for (const s of tf.ships) {
    if (s.destroyed || s.burning || s.withdrawing) continue;
    const aboard = s.supplyLoads ?? 0;
    const n = last ? aboard : Math.ceil(aboard / Math.max(1, 4 - tf.offloadWaves));
    s.supplyLoads = aboard - n;
    landed += n;
    sup.truckPool += s.supplyTrucks ?? 0;
    s.supplyTrucks = 0;
  }
  sup.ashoreLoads += landed;
  return landed;
}

/** Is there still a beach to unload at? */
function beachHeld(c: CampaignState): boolean {
  const beach = theaterPackById(c.packId).beachheadBase;
  return c.airfields.some((a) => a.id === beach && a.owner !== 'nato');
}

/** What went down with a ship, for the debrief; the cargo is gone after this. */
export function loseCargo(s: PersistentUnit): string | null {
  const loads = s.supplyLoads ?? 0;
  const trucks = s.supplyTrucks ?? 0;
  s.supplyLoads = 0;
  s.supplyTrucks = 0;
  const battery = s.carriesBattery ? ' A missile battery bound for the road behind it is lost too.' : '';
  s.carriesBattery = false;
  if (loads + trucks === 0) return null;
  return `Fuel and ammunition for a Soviet column${trucks > 0 ? ` and ${aboutCount(trucks)} trucks` : ''} went down with ${s.hullName ?? 'the ship'}.${battery}`;
}

/** Sail the supply ships: out of port, to the beach, unload, home, load again. Moving them is the war clock's job, as for every task force. Cargo goes ashore once per watch (`unload`). */
export function runSupplyShips(c: CampaignState, events: string[], unload: boolean): void {
  const sup = c.supply;
  if (!sup) return;
  const pack = theaterPackById(c.packId);
  const clock = campaignTempoById(c.campaignTempo).sovietClockScale;
  const tf = c.taskForces.find((t) => t.id === SUPPLY_FORCE_ID);
  if (!tf) {
    const carriers = sup.inPort.filter((s) => !s.destroyed && s.typeId !== 'ship-krivak');
    if (carriers.length === 0 || c.elapsedHours < sup.sailHour || !beachHeld(c)) return;
    const landing = c.taskForces.find((t) => t.id === 'tf-deso');
    for (const s of carriers) { s.supplyLoads = LOADS_PER_SUPPLY_SHIP; s.supplyTrucks = s.typeId === 'ship-roro' ? TRUCKS_PER_SUPPLY_SHIP : 0; }
    for (const s of carriers) {
      if (s.typeId !== 'ship-roro' || (c.batteriesShipped ?? 0) >= pack.sams.shipped) continue;
      s.carriesBattery = true;
      c.batteriesShipped = (c.batteriesShipped ?? 0) + 1;
    }
    c.taskForces.push({
      id: SUPPLY_FORCE_ID,
      name: pack.words.supplyConvoy,
      role: 'supply',
      x: pack.supplySeaPoint.x, y: pack.supplySeaPoint.y,
      destX: (landing?.destX ?? 0) + 4_000, destY: (landing?.destY ?? 0) + (pack.seaSide === 'east' ? 1_500 : -4_000),
      speedKt: 16, spotted: true, anchored: false, landed: false, offloadWaves: 0, nextOffloadHour: null,
      ships: sup.inPort.filter((s) => !s.destroyed),
    });
    sup.inPort = [];
    events.push(`SUPPLY CONVOY SIGHTED: ${carriers.length} Soviet supply ships are ${Math.round(kmToGo(c.taskForces[c.taskForces.length - 1]!))} km from the ${pack.beachheadBase} beach. Sink them and the columns go hungry.`);
    return;
  }
  const live = tf.ships.filter(afloat);
  if (live.length === 0) { c.taskForces.splice(c.taskForces.indexOf(tf), 1); return; }
  if (tf.landed) {
    // On the way home.
    if (kmToGo(tf) > 1) { tf.anchored = false; return; }
    c.taskForces.splice(c.taskForces.indexOf(tf), 1);
    sup.inPort = live.map((s) => { const back = { ...s, burning: false, damage: 0 }; delete back.worldX; delete back.worldY; return back; });
    sup.sailHour = c.elapsedHours + Math.round(12 * clock);
    return;
  }
  const goHome = (): void => {
    tf.landed = true; tf.anchored = false;
    tf.destX = pack.supplySeaPoint.x; tf.destY = pack.supplySeaPoint.y;
    for (const s of tf.ships) s.headingDeg = (s.headingDeg + 180) % 360;
  };
  if (!beachHeld(c)) { goHome(); events.push('The Soviet supply convoy has turned back: there is no beach left to unload at.'); return; }
  if (!unload || !tf.anchored || isDarkAt(c, c.elapsedHours)) return;
  let landed = 0;
  for (const s of live) {
    const n = Math.min(UNLOAD_PER_TURN, s.supplyLoads ?? 0);
    s.supplyLoads = (s.supplyLoads ?? 0) - n;
    landed += n;
    sup.truckPool += s.supplyTrucks ?? 0;
    s.supplyTrucks = 0;
    if (s.carriesBattery) { s.carriesBattery = false; landShippedBattery(c, s.uid); }
  }
  sup.ashoreLoads += landed;
  if (landed > 0) events.push(`The Soviet supply convoy is unloading at ${pack.beachheadBase}: locals see fuel and ammunition going ashore.`);
  if (live.every((s) => (s.supplyLoads ?? 0) === 0)) goHome();
}

const kmToGo = (tf: NavalTaskForce): number => Math.hypot(tf.destX - tf.x, tf.destY - tf.y) / 1000;

export function liveTrucks(c: CampaignState, frontId: string): number {
  return c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'logistics' && f.frontId === frontId)
    .reduce((n, f) => n + f.units.filter((u) => !u.destroyed && isSupplyTruck(u)).length, 0);
}

/** Loads the column on this front has left; a state without supply accounting never runs dry. */
export const columnLoads = (c: Pick<CampaignState, 'supply'>, frontId: string): number => c.supply?.atFront[frontId] ?? COLUMN_STORES;

const marching = (c: CampaignState, front: GroundFront): PersistentUnit[] => c.formations
  .filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id).flatMap((f) => f.units).filter((u) => !u.destroyed && !u.brokenDown);

/** A column with vehicles that can use the fuel: not all of them wait at a dropped bridge. */
const canMove = (c: CampaignState, front: GroundFront): boolean => marching(c, front).some((u) => !heldCrossing(c, front.id, u));

const kmLeft = (front: GroundFront): number => (1 - front.progressPct / 100) * routeLengthKm(front.route);

/**
 * Who gets fuel and trucks first (ADR-136). Soviet supply went to the main effort first, and success was reinforced, not failure (DTIC ADA383295,
 * FM 100-2-1): the column with the least road left before the capital is the main effort. But one that is about to stop comes before one
 * that is not, and one that waits at a dropped bridge comes last.
 */
export function supplyOrder(c: CampaignState): GroundFront[] {
  if (!theaterPackById(c.packId).isIceland) return c.fronts;
  const need = (f: GroundFront): number => (!canMove(c, f) ? 2 : columnLoads(c, f.id) < 1 ? 0 : 1);
  return [...c.fronts].sort((a, b) => need(a) - need(b) || kmLeft(a) - kmLeft(b));
}

/**
 * Trucks bring stores forward from the beach, and the column uses them up. In the dark both go at the night `pace`, and past
 * the trucks' reach (`kmOut` from the beach) every load takes longer.
 */
export function feedColumn(c: CampaignState, front: GroundFront, advanced: boolean, pace = 1, kmOut = 0): void {
  const sup = c.supply;
  if (!sup) return;
  // Close to the beach the column fetches its own.
  const held = sup.atFront[front.id] ?? 0;
  const carried = front.progressPct < 8 ? COLUMN_STORES : supplyRoadCut(c, front) ? 0 : liveTrucks(c, front.id) * LOADS_PER_TRUCK * pace * truckReach(kmOut);
  const brought = Math.min(carried, sup.ashoreLoads, COLUMN_STORES - held);
  sup.ashoreLoads = half(sup.ashoreLoads - brought);
  sup.atFront[front.id] = half(Math.max(0, held + brought - (advanced ? Math.max(0.5, pace) : 0.5)));
}

/** Draw trucks for a convoy from those that have come ashore. */
export function drawTrucks(c: CampaignState, wanted: number): number {
  if (!c.supply) return wanted;
  const n = Math.min(wanted, c.supply.truckPool);
  c.supply.truckPool -= n;
  return n;
}

// ---- NATO ----

export const convoyTransports = (v: NatoConvoy): PersistentUnit[] => v.ships.filter((s) => !s.destroyed && s.typeId === 'ship-nato-transport');

export const convoyEtaHour = (c: CampaignState, v: NatoConvoy): number => c.natoReliefEtaHour + (v.id === 'nato-convoy-2' ? SECOND_CONVOY_H : 0);

/** Hour at which the first relief still on its way arrives; null when every transport has been sunk. */
export function reliefHour(c: CampaignState): number | null {
  if (c.natoReliefArrived || !c.natoConvoys || c.natoConvoys.length === 0) return c.natoReliefEtaHour;
  const next = c.natoConvoys.find((v) => !v.landed && convoyTransports(v).length > 0);
  return next ? convoyEtaHour(c, next) : null;
}

/** Where the convoy is now, worked back along its route from the hour it is due. Null while it is still far out in the Atlantic. */
export function convoyPosition(c: CampaignState, v: NatoConvoy): { x: number; y: number; headingDeg: number; hoursOut: number } | null {
  const route = theaterPackById(c.packId).reliefSeaRoute;
  if (!route || v.landed || !c.hostilitiesOpen) return null;
  const hoursOut = Math.max(0, convoyEtaHour(c, v) - c.elapsedHours);
  let left = hoursOut * CONVOY_KMH * 1000;
  for (let i = route.length - 1; i > 0; i--) {
    const a = route[i - 1]!;
    const b = route[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= len) {
      const t = left / len;
      return {
        x: Math.round(b.x + (a.x - b.x) * t), y: Math.round(b.y + (a.y - b.y) * t),
        headingDeg: Math.round(((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI + 360) % 360), hoursOut,
      };
    }
    left -= len;
  }
  return null;
}

/** A submarine may find a convoy once, on its way in. It sinks one ship or two at the most, and never comes back for more. */
export function resolveSubmarineAttack(c: CampaignState, v: NatoConvoy, rng: Rng, events: string[], impacts: string[]): void {
  if (v.landed || v.pastSubmarines || !c.hostilitiesOpen || convoyEtaHour(c, v) - c.elapsedHours > SUBMARINE_HOURS_OUT) return;
  v.pastSubmarines = true;
  if (convoyTransports(v).length === 0 || !rng.chance(Math.min(0.6, SUBMARINE_FINDS * difficultyById(c.difficulty).lethalityScale))) return;
  const sunk: PersistentUnit[] = [];
  for (let i = 0; i < TORPEDO_ATTACKS; i++) {
    const live = v.ships.filter((s) => !s.destroyed);
    if (live.length === 0 || !rng.chance(TORPEDO_HIT)) continue;
    const victim = live[Math.min(live.length - 1, Math.floor(rng.next() * live.length))]!;
    victim.destroyed = true;
    sunk.push(victim);
  }
  const left = convoyTransports(v).length;
  events.push(sunk.length > 0
    ? `CONVOY HIT: a Soviet submarine found the ${v.name} south of ${theaterPackById(c.packId).capitalName} and sank ${sunk.map((s) => s.hullName).join(' and ')}. ${left} transport${left === 1 ? '' : 's'} still coming.`
    : `CONVOY ATTACKED: a Soviet submarine fired at the ${v.name} and missed. The frigates and the Orions drove it off.`);
  reportConvoyLosses(c, v, sunk, impacts);
}

export function reportConvoyLosses(c: CampaignState, v: NatoConvoy, sunk: PersistentUnit[], impacts: string[]): void {
  if (!sunk.some((s) => s.typeId === 'ship-nato-transport')) return;
  const left = convoyTransports(v).length;
  if (left > 0) impacts.push('Transports sunk → the vehicles aboard them will not reach the front.');
  else impacts.push(reliefHour(c) === null
    ? 'The last relief transports are gone → no NATO army is coming.'
    : `The whole ${v.name} is gone → the brigade aboard it is lost.`);
}

/** The state of both sides' supply in plain lines, for the campaign screen and the briefing. */
export function supplyReport(c: CampaignState): Array<{ side: 'soviet' | 'nato'; text: string }> {
  const sup = c.supply;
  if (!sup || c.status !== 'active' || !c.hostilitiesOpen) return [];
  const out: Array<{ side: 'soviet' | 'nato'; text: string }> = [];
  const fronts = c.fronts.filter((f) => f.active && c.formations.some((x) => x.faction === 'soviet' && x.kind === 'armour-column' && x.frontId === f.id && x.units.some((u) => !u.destroyed)));
  const trucks = sup.truckPool + c.fronts.reduce((n, f) => n + liveTrucks(c, f.id), 0);
  const hours = Math.round((sup.ashoreLoads * TURN_H) / Math.max(1, fronts.length));
  out.push({ side: 'soviet', text: `Soviet dumps: ${sup.ashoreLoads === 0 ? 'empty, say locals' : hours <= 9 ? 'running low' : 'well stocked'}, ${aboutCount(trucks)} trucks` });
  for (const f of fronts) {
    const n = sup.atFront[f.id] ?? 0;
    const name = `${frontDef(c, f.id).short} column`;
    out.push({ side: 'soviet', text: `${name}: ${fuelReport(n)}${n > 0 && f.progressPct >= 8 && liveTrucks(c, f.id) === 0 ? ', no trucks reaching it' : ''}` });
  }
  const tf = c.taskForces.find((t) => t.id === SUPPLY_FORCE_ID);
  const carrying = tf?.ships.filter((s) => afloat(s) && (s.supplyLoads ?? 0) > 0).length ?? 0;
  if (tf && !tf.landed && carrying > 0) {
    out.push({ side: 'soviet', text: tf.anchored ? `Supply convoy unloading: ${carrying} ships` : `Supply convoy: ${carrying} loaded ships, ${Math.round(kmToGo(tf))} km from the beach` });
  }
  for (const v of c.natoConvoys ?? []) {
    if (v.landed) continue;
    const n = convoyTransports(v).length;
    const h = Math.max(1, Math.round(convoyEtaHour(c, v) - c.elapsedHours));
    out.push({ side: 'nato', text: n === 0 ? `${v.name}: every transport sunk` : `${v.name}: ${n} transport${n === 1 ? '' : 's'}, ${h} h from ${theaterPackById(c.packId).capitalName}` });
  }
  return out;
}
