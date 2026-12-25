import { isKievAlive } from './state';
import { LANDING_SHIP_IDS, type CampaignState, type NavalTaskForce } from './types';

// What the Soviets know about the TSR-2s, and what they do about it (ADR-063).
// Background: the squadron was on its way home from Red Flag, so nobody in the Northern Fleet expected it in Iceland. The invasion was
// planned against Lightnings, which cannot reach the fleet. The first reconnaissance flight gives the TSR-2s away. What is loaded cannot
// be changed by then; where the ships stand and how many jets are up can. Campaigns without `sovietsKnowTsr2` (old saves, Oslo) skip all of it.

/** The empty ships need this long to form up and leave. */
const FORM_UP_H = 3;
const EMPTY_SHIP_IDS = new Set([...LANDING_SHIP_IDS, 'ship-roro', 'ship-chilikin']);

/** Kiev's jets in the air at a time: none while nobody expects an attacker, a second pair once the TSR-2s are known. */
export function kievJetsUp(c: CampaignState): number {
  const left = isKievAlive(c) ? c.sovietAir['yak-38'].available : 0;
  const wanted = c.sovietsKnowTsr2 ? 4 : c.sovietsKnowTsr2 === false && !c.hostilitiesOpen ? 0 : 2;
  return Math.min(left, left >= 6 ? wanted : Math.min(wanted, 2));
}

/** True while Soviet fighters can cover the coast: Kiev's jets, or fighters flying from a captured airfield. */
export function sovietFightersUp(c: CampaignState): boolean {
  return kievJetsUp(c) > 0 || c.airfields.some((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops');
}

/** The missile ships close in around the landing, a radar ship goes out on the Keflavík side, and Kiev comes nearer the shore. */
export function closeUpFleet(c: CampaignState): void {
  if (!c.sovietsKnowTsr2) return;
  const kug = c.taskForces.find((t) => t.id === 'tf-kug');
  const carrier = c.taskForces.find((t) => t.id === 'tf-kpug');
  if (kug) {
    kug.x = 368_000; kug.y = 38_000; kug.destX = 362_000; kug.destY = 35_000;
    const picket = kug.ships.find((s) => s.typeId === 'ship-kashin');
    if (picket) { picket.dx = -22_000; picket.dy = -20_000; }
  }
  if (carrier) { carrier.x = 394_000; carrier.y = 24_000; carrier.destX = 386_000; carrier.destY = 26_000; }
}

/**
 * The landing runs to its timetable whatever it costs: without Iceland the American convoys get through and Europe is lost. So the ships
 * never wait for air cover or for dark. Only once everything is ashore do the empty ones leave; the gunfire ships stay.
 */
export function sendEmptyShipsHome(c: CampaignState, tf: NavalTaskForce, events: string[]): void {
  if (!c.sovietsKnowTsr2 || tf.goneHome || tf.nextOffloadHour !== null || tf.offloadWaves === 0) return;
  if (!tf.ships.some((s) => !s.destroyed && EMPTY_SHIP_IDS.has(s.typeId))) return;
  if (tf.leaveHour === undefined) { tf.leaveHour = c.elapsedHours + FORM_UP_H; return; }
  if (c.elapsedHours < tf.leaveHour) return;
  tf.ships = tf.ships.filter((s) => s.destroyed || !EMPTY_SHIP_IDS.has(s.typeId));
  tf.goneHome = true;
  tf.name = 'Murmansk Gunfire Group';
  events.push('The empty Soviet landing ships have left for home. The gunfire ships stay off the beach.');
}
