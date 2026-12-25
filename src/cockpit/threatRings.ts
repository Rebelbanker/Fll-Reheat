import { SAM_CATALOG, type GroundTarget, type RwrThreat } from '../sim';

// Circles on the moving map: how far each known missile site can reach the aircraft at the height it flies now. A radar cannot see below its horizon,
// so the lower the aircraft, the smaller the circle. Known sites are the ones NATO had found when the flight was planned, or finds during it (they do not move);
// ships and vehicles on the move appear once the radar warning receiver has heard them, and stay where they were last heard.

export interface ThreatRing {
  uid: string;
  symbol: string;
  x: number;
  y: number;
  /** Reach at the present height, metres. */
  reachM: number;
  /** Reach against a high aircraft, metres. */
  fullM: number;
  /** The aircraft is inside it. */
  inside: boolean;
}

/** How far a radar on a mast can see an aircraft at this height above the ground, metres (4/3 earth radius, the usual radar rule). */
export function radarHorizonM(mastM: number, aglM: number): number {
  return Math.sqrt(2 * 8_495_000) * (Math.sqrt(Math.max(0, mastM)) + Math.sqrt(Math.max(0, aglM)));
}

const MAST_M = 6;
const SHIP_MAST_M = 25;

export class ThreatMap {
  private readonly heard = new Map<string, { x: number; y: number }>();

  update(ground: readonly GroundTarget[], heard: readonly RwrThreat[], pos: { x: number; y: number }, aglM: number, hidden?: (uid: string) => boolean): ThreatRing[] {
    for (const t of heard) if (t.isEmitter) this.heard.set(t.id, { x: t.pos.x, y: t.pos.y });
    const out: ThreatRing[] = [];
    for (const g of ground) {
      if (g.destroyed || g.type.faction === 'nato') continue;
      const sam = SAM_CATALOG[g.type.id];
      if (!sam) continue;
      const known = this.heard.get(g.uid);
      const mobile = g.type.kind === 'ship' || g.moving;
      if ((mobile || hidden?.(g.uid)) && !known) continue;
      const at = mobile ? known! : g.pos;
      const reachM = Math.min(sam.maxRangeM, radarHorizonM(g.type.kind === 'ship' ? SHIP_MAST_M : MAST_M, aglM));
      const range = Math.hypot(at.x - pos.x, at.y - pos.y);
      out.push({ uid: g.uid, symbol: sam.symbol, x: at.x, y: at.y, reachM, fullM: sam.maxRangeM, inside: range < reachM });
    }
    return out;
  }
}
