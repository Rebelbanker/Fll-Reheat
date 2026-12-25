import type { Vec3 } from '../vec';
import type { GroundTarget, GroundTargetType } from './groundTargets';

// Road bridges as things that can be bombed, and what a dropped one means for the vehicles that want to cross.
//
// A bridge is a ground target that belongs to nobody. While it stands, vehicles drive over its deck. When it falls, vehicles that can swim leave the
// road at the bank, cross beside it and climb out on the far side; everything else stops at the bank and queues (groundWar.ts moves them,
// campaign/bridges.ts carries the hold-up through the campaign's turns until engineers have the crossing open again).

export interface BridgeSite {
  /** Stable: campaign saves name bridges by it. */
  id: string;
  river: string;
  /** Where the deck meets each bank, on the middle of the road the convoys use. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** A second carriageway on its own bridge: how far to the right of the first (looking from end 1 to end 2). Both fall together. */
  twinOffsetM?: number;
}

export interface BridgeState {
  site: BridgeSite;
  /** Where the hole is, metres from end 1 along the deck. */
  gapAtM: number;
}

/** Width of one carriageway's deck (m): two lanes and the edge beams. */
export const BRIDGE_DECK_WIDTH_M = 9;
/** How far each side of the hole the deck comes down (m), at most: one span on each side of the pier that was hit. */
const GAP_HALF_M = 22;
/** Clear height under the deck over the highest ground of the crossing (m). The map's ground has no river bed cut into it, so the deck is lifted. */
const CLEARANCE_M = 3.8;
/** The approach embankments climb one metre in this many. */
const RAMP_RUN = 16;

/**
 * Units that swim as built, by type. The PT-76, the BTR and BMP families, the BMD, the MT-LB and the SA-8 and SA-13 vehicles float and drive with
 * tracks, wheels or water jets; so do the American LAV-25 and M113. Tanks (which need a prepared deep ford and hours of work), self-propelled
 * howitzers (the light 2S1 swims), the ZSU-23-4, rocket launchers and trucks do not.
 */
const SWIMMERS: ReadonlySet<string> = new Set([
  'pt-76', 'btr-80', 'btr-60pb', 'bmp-2', 'bmd-1', 'bmd-2', 'btr-zd', 'spg-2s1', 'mt-lb', 'sa-8-telar', 'sa-13-telar', 'naval-infantry', 'lav-25', 'm113',
]);

export const canSwim = (typeId: string): boolean => SWIMMERS.has(typeId);

export const bridgeUid = (siteId: string): string => `bridge-${siteId}`;

export const bridgeLengthM = (s: BridgeSite): number => Math.hypot(s.x2 - s.x1, s.y2 - s.y1);

/**
 * What it takes to drop a span, in kilograms of TNT on the deck (`killKpa` of a bridge means this, as it does for a ship). One 1000 lb bomb is
 * worth 153 with an instantaneous fuze and 243 with a delay, so one good hit drops a short bridge and the long river bridges with their deep
 * girders take two. An estimate for the game.
 */
export const bridgeStrengthKg = (lengthM: number): number => Math.min(300, Math.max(130, 110 + lengthM * 0.6));

export interface BridgeDeck {
  /** Height of the deck's road at each end (m above sea level). */
  z1: number;
  z2: number;
  /** Ground at each end. */
  g1: number;
  g2: number;
  /** Length of the approach embankment at each end (m). */
  ramp1M: number;
  ramp2M: number;
}

/** Where the deck lies over this ground: a straight line from bank to bank, high enough to clear everything between. */
export function bridgeDeck(s: BridgeSite, groundAt: (x: number, y: number) => number): BridgeDeck {
  const g1 = Math.max(0, groundAt(s.x1, s.y1));
  const g2 = Math.max(0, groundAt(s.x2, s.y2));
  const n = Math.max(4, Math.ceil(bridgeLengthM(s) / 12));
  let lift = 1.4;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    lift = Math.max(lift, Math.max(0, groundAt(s.x1 + (s.x2 - s.x1) * t, s.y1 + (s.y2 - s.y1) * t)) + CLEARANCE_M - (g1 + (g2 - g1) * t));
  }
  // A bump in the coarse ground must not turn the crossing into a flyover.
  lift = Math.min(lift, 7);
  return { z1: g1 + lift, z2: g2 + lift, g1, g2, ramp1M: lift * RAMP_RUN, ramp2M: lift * RAMP_RUN };
}

/** Height of the road `alongM` metres from end 1 (negative or past the far end: on the approaches), or null off the bridge and its ramps. */
export function bridgeRoadHeight(d: BridgeDeck, lengthM: number, alongM: number, groundM: number): number | null {
  if (alongM < -d.ramp1M || alongM > lengthM + d.ramp2M) return null;
  if (alongM < 0) return groundM + (d.z1 - d.g1) * (1 + alongM / d.ramp1M);
  if (alongM > lengthM) return groundM + (d.z2 - d.g2) * (1 - (alongM - lengthM) / d.ramp2M);
  return d.z1 + (d.z2 - d.z1) * (alongM / Math.max(1, lengthM));
}

/** The stretch of deck that is down, metres from end 1. */
export function bridgeGap(lengthM: number, gapAtM: number): [number, number] {
  return [Math.max(0, gapAtM - GAP_HALF_M), Math.min(lengthM, gapAtM + GAP_HALF_M)];
}

function bridgeType(s: BridgeSite, heightM: number): GroundTargetType {
  const lengthM = bridgeLengthM(s);
  return {
    id: 'road-bridge',
    name: `${s.river} bridge`,
    kind: 'bridge',
    faction: 'neutral',
    sizeM: [lengthM, BRIDGE_DECK_WIDTH_M + Math.abs(s.twinOffsetM ?? 0), heightM],
    killKpa: bridgeStrengthKg(lengthM),
    fragHitsToKill: null,
    presentedM2: 0,
    hard: true,
    burns: false,
    scoring: false,
  };
}

/** Put the bridges on the ground. `down` holds the ones already lying in the river, with the place of the hole. */
export function makeBridgeTargets(
  sites: ReadonlyArray<BridgeSite>,
  groundAt: (x: number, y: number) => number,
  down: ReadonlyMap<string, { gapAtM: number }> = new Map(),
  damage: ReadonlyMap<string, number> = new Map(),
): GroundTarget[] {
  return sites.map((site) => {
    const lengthM = bridgeLengthM(site);
    const headingRad = Math.atan2(site.x2 - site.x1, site.y2 - site.y1);
    const side = (site.twinOffsetM ?? 0) / 2;
    const x = (site.x1 + site.x2) / 2 + Math.cos(headingRad) * side;
    const y = (site.y1 + site.y2) / 2 - Math.sin(headingRad) * side;
    const z = Math.max(0, groundAt(x, y));
    const deck = bridgeDeck(site, groundAt);
    const hole = down.get(site.id);
    return {
      uid: bridgeUid(site.id),
      type: bridgeType(site, Math.max(1, (deck.z1 + deck.z2) / 2 - z)),
      pos: { x, y, z },
      headingRad,
      damage: hole ? 1 : (damage.get(site.id) ?? 0),
      destroyed: Boolean(hole),
      bridge: { site, gapAtM: hole?.gapAtM ?? lengthM / 2 },
    };
  });
}

/** Set a bridge's height by the ground as it is known now: far from the aircraft only coarse heights are loaded. */
export function settleBridge(g: GroundTarget, groundAt: (x: number, y: number) => number): void {
  const deck = bridgeDeck(g.bridge!.site, groundAt);
  g.pos.z = Math.max(0, groundAt(g.pos.x, g.pos.y));
  g.type.sizeM[2] = Math.max(1, (deck.z1 + deck.z2) / 2 - g.pos.z);
}

/** Distance along the deck from end 1 of the point nearest to `p`. */
export function alongBridgeM(s: BridgeSite, p: Pick<Vec3, 'x' | 'y'>): number {
  const len = bridgeLengthM(s);
  const t = ((p.x - s.x1) * (s.x2 - s.x1) + (p.y - s.y1) * (s.y2 - s.y1)) / Math.max(1, len);
  return Math.max(0, Math.min(len, t));
}

/**
 * True for a bridge nobody has been sent against. There are about eighty along the ring road: pilots, crew, sensors and target lists pass them
 * over until one is the mission's aim point or has been picked on purpose.
 */
export const isIdleBridge = (g: GroundTarget): boolean => g.type.kind === 'bridge' && !g.tasked;
