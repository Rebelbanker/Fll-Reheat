import { aboutCount, isLocated } from './intel';
import { isSupplyTruck } from './supply';
import { registeredWeapon, standardLoads } from '../sim/weaponRegistry';
import { weaponCall } from '../sim/weapons';
import { LANDING_SHIP_IDS, type CampaignState, type GroundFormation, type PersistentUnit } from './types';

// What the squadron's other TSR-2 crews attack (ADR-115, ADR-126). The player gives one standing order; the crews plan their strikes by it, by
// dice in the war clock (squadronStrike.ts) or for real in the player's flight (skyTimetable.ts). Without an order they go for the columns.
// When there is nothing left of what was ordered, or no weapons for it, they go for the columns too.

export type SquadronOrder = 'columns' | 'supply' | 'sams' | 'parked' | 'ships' | 'rest';

interface OrderSpec {
  id: SquadronOrder;
  label: string;
  /** Why one would want it, and what it costs. */
  blurb: string;
  /** Their chance of hitting something, compared with the columns. */
  hit: number;
  /** Chance for each jet to be shot down by what defends the target itself. Fighters and batteries nearby come on top. */
  defence: number;
}

export const SQUADRON_ORDERS: readonly OrderSpec[] = [
  { id: 'columns', label: 'Armoured columns', blurb: 'Slows the march on the capital.', hit: 1, defence: 0.01 },
  { id: 'supply', label: 'Supply trucks', blurb: 'Lets the columns run dry. Little resistance.', hit: 1, defence: 0.004 },
  { id: 'sams', label: 'Missile sites', blurb: 'Opens the way for you. Only sites that have been found. They shoot back.', hit: 0.85, defence: 0.04 },
  { id: 'parked', label: 'Aircraft on the ground', blurb: 'Fewer fighters and gunships in the air. Well defended.', hit: 0.75, defence: 0.03 },
  { id: 'ships', label: 'Landing and supply ships', blurb: 'Stops what is still aboard. The most dangerous.', hit: 0.55, defence: 0.07 },
  { id: 'rest', label: 'Stay on the ground', blurb: 'Saves weapons. Nobody flies but you.', hit: 0, defence: 0 },
];

export const orderSpec = (id: SquadronOrder): OrderSpec => SQUADRON_ORDERS.find((o) => o.id === id)!;

/** What the crews need for an order (content/weapons/standard-loads.json): which stock, what it is called, and how many. */
export function orderWeapon(id: SquadronOrder): { key: string; name: string; count: number } {
  const { weapon, count } = standardLoads().squadronOrders[id]!;
  const w = registeredWeapon(weapon)!;
  return { key: w.supply?.pool ?? w.id, name: weaponCall(w), count };
}
export const squadronOrder = (c: Pick<CampaignState, 'squadron'>): SquadronOrder => (c.squadron.orders && SQUADRON_ORDERS.some((o) => o.id === c.squadron.orders) ? c.squadron.orders : 'columns');

/** Something to attack: a group of vehicles or ships, or the aircraft on a field. */
export interface OrderTarget {
  name: string;
  x: number;
  y: number;
  /** Empty for aircraft on the ground, which the campaign counts by type only. */
  units: PersistentUnit[];
}

const first = (c: CampaignState, kind: GroundFormation['kind'], pick: (u: PersistentUnit) => boolean, ok: (f: GroundFormation) => boolean = () => true): OrderTarget | null => {
  for (const f of c.formations) {
    if (f.faction !== 'soviet' || f.kind !== kind || !ok(f)) continue;
    const units = f.units.filter((u) => !u.destroyed && pick(u));
    if (units.length > 0) return { name: f.name, x: f.x, y: f.y, units };
  }
  return null;
};

/** What the crews would go for under this order, or null when there is nothing of the kind. */
export function orderTarget(c: CampaignState, order: SquadronOrder): OrderTarget | null {
  switch (order) {
    case 'columns': return first(c, 'armour-column', () => true);
    case 'supply': return first(c, 'logistics', isSupplyTruck);
    case 'sams': return first(c, 'sam-battery', () => true, (f) => isLocated(c, f));
    case 'parked': {
      // Jets that stand on a field with a cut runway are still there to be hit.
      const field = c.airfields.find((a) => a.owner === 'soviet' && (a.airheadStage === 'fighter-ops' || a.airheadStage === 'supplying' || a.airheadStage === 'cratered'));
      return field ? { name: `the aircraft at ${field.name}`, x: field.x, y: field.y, units: [] } : null;
    }
    case 'ships': {
      for (const tf of c.taskForces) {
        if (tf.role !== 'amphibious' && tf.role !== 'supply') continue;
        const units = tf.ships.filter((s) => !s.destroyed && !s.withdrawing && (LANDING_SHIP_IDS.has(s.typeId) || (s.supplyLoads ?? 0) > 0));
        if (units.length > 0) return { name: tf.name, x: tf.x, y: tf.y, units };
      }
      return null;
    }
    default: return null;
  }
}

/** The order as it can be carried out now: back to the columns where there is no target or no weapon for it. */
export function workingOrder(c: CampaignState): SquadronOrder {
  const order = squadronOrder(c);
  if (order === 'rest' || order === 'columns') return order;
  const { key, count } = orderWeapon(order);
  const armed = !c.ordnanceDepot || (c.ordnanceDepot[key] ?? 0) >= count;
  return armed && orderTarget(c, order) ? order : 'columns';
}

/** These can be attacked with the cluster bombs and guns the other crew carries in the player's flight; the rest is settled by dice. */
export const flownInFlight = (order: SquadronOrder): boolean => order === 'columns' || order === 'supply' || order === 'sams';

/** One line for the ops room: what there is to attack, as far as NATO knows. */
export function orderReport(c: CampaignState, order: SquadronOrder): string {
  if (order === 'rest') return 'No sorties by the other crews.';
  const t = orderTarget(c, order);
  if (!t) return order === 'sams' ? 'No site has been found yet.' : 'Nothing of the kind at the moment.';
  const { key, name, count } = orderWeapon(order);
  const left = c.ordnanceDepot?.[key];
  if (order !== 'columns' && left !== undefined && left < count) return `No ${name} left for it.`;
  return t.units.length > 0 ? `${t.name}: ${aboutCount(t.units.length)} ${order === 'ships' ? 'ships' : 'vehicles'}.` : `Now: ${t.name}.`;
}
