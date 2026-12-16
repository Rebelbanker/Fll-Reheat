import type { CarriedStore, WeaponSpec } from '../weapons';
import type { DamageState } from './damage';
import { isStationOperable } from './weaponDamage';

// Pure player store queries & balanced A/G pylon selection helpers (extracted from Engagement).

export interface AirToAirStoreSummary {
  id: string;
  name: string;
  count: number;
}

export interface AgMissileStoreSummary {
  id: string;
  name: string;
  count: number;
  inBay: number;
  weapon: WeaponSpec;
}

export interface AgWeaponSlot {
  kind: 'bomb' | 'agm' | 'none';
  id: string | null;
  name: string | null;
}

/** Air-to-air missiles still on the jet (IR Sidewinders and SARH Sky Flash), excluding damaged stations. */
export function listAirToAirStores(stores: ReadonlyArray<CarriedStore>, playerDamage: DamageState | null): AirToAirStoreSummary[] {
  const out = new Map<string, AirToAirStoreSummary>();
  for (const c of stores) {
    if ((c.weapon.class !== 'aam-ir' && c.weapon.class !== 'aam-sarh') || !c.weapon.motor) continue;
    if (!isStationOperable(playerDamage, c.station.id)) continue;
    const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0 };
    e.count++;
    out.set(c.weapon.id, e);
  }
  return [...out.values()];
}

/** Standoff air-to-surface missiles still on the jet (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle), excluding damaged stations. */
export function listAgMissilesOnBoard(stores: ReadonlyArray<CarriedStore>, playerDamage: DamageState | null): AgMissileStoreSummary[] {
  const out = new Map<string, AgMissileStoreSummary>();
  for (const c of stores) {
    if (c.weapon.class !== 'agm-tv' && c.weapon.class !== 'agm-arm' && c.weapon.class !== 'ashm') continue;
    if (!isStationOperable(playerDamage, c.station.id)) continue;
    const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0, inBay: 0, weapon: c.weapon };
    e.count++;
    if (c.station.kind === 'bay') e.inBay++;
    out.set(c.weapon.id, e);
  }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Balanced firing order for standoff A/G missiles:
 * 1. Wing pylons first (shedding external drag/weight), innermost-to-outermost, port before starboard.
 * 2. Internal bomb-bay stations last, skipping queued/inoperable stations.
 */
export function pickBalancedAgMissileStore(
  stores: ReadonlyArray<CarriedStore>,
  queuedStations: ReadonlySet<string>,
  playerDamage: DamageState | null,
  weaponId: string,
): CarriedStore | null {
  const candidates = stores.filter(
    (c) => c.weapon.id === weaponId && !queuedStations.has(c.station.id) && isStationOperable(playerDamage, c.station.id),
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const aBay = a.station.kind === 'bay' ? 1 : 0;
    const bBay = b.station.kind === 'bay' ? 1 : 0;
    if (aBay !== bBay) return aBay - bBay;
    const aSpan = Math.abs(a.station.posM[1]);
    const bSpan = Math.abs(b.station.posM[1]);
    if (Math.abs(aSpan - bSpan) > 0.05) return aSpan - bSpan;
    if (Math.abs(a.station.posM[1] - b.station.posM[1]) > 0.05) return a.station.posM[1] - b.station.posM[1];
    return b.station.posM[0] - a.station.posM[0];
  });
  return candidates[0] ?? null;
}

/** Cycle across bombs and standoff A/G missiles on board plus none. */
export function selectNextAgWeaponSlot(opts: {
  bombs: ReadonlyArray<{ id: string; name: string }>;
  agMissiles: ReadonlyArray<{ id: string; name: string }>;
  currentBombId: string | null;
  currentAgMissileId: string | null;
  dir?: 1 | -1;
}): AgWeaponSlot {
  const { bombs, agMissiles, currentBombId, currentAgMissileId, dir = 1 } = opts;
  const slots: AgWeaponSlot[] = [
    { kind: 'none', id: null, name: null },
    ...bombs.map((b) => ({ kind: 'bomb' as const, id: b.id, name: b.name })),
    ...agMissiles.map((m) => ({ kind: 'agm' as const, id: m.id, name: m.name })),
  ];
  const curIdx = currentBombId
    ? slots.findIndex((s) => s.kind === 'bomb' && s.id === currentBombId)
    : currentAgMissileId
      ? slots.findIndex((s) => s.kind === 'agm' && s.id === currentAgMissileId)
      : 0;
  return slots[(Math.max(0, curIdx) + dir + slots.length) % slots.length]!;
}
