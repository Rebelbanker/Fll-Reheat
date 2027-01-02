import { SAM_CATALOG, clamp, entityRcsAt, jammingLossDb, radarRangeForRcs, type GroundTarget, type Quat, type RadarBand, type RwrThreat, type Signatures, type StoresRcsProfile, type Vec3 } from '../sim';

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
  /** Active ECM burn-through radius (metres) when ownship jamming shrinks a radar SAM's effective lock envelope. */
  burnThroughM?: number;
  insideBurnThrough?: boolean;
}

/** How far a radar on a mast can see an aircraft at this height above the ground, metres (4/3 earth radius, the usual radar rule). */
export function radarHorizonM(mastM: number, aglM: number): number {
  return Math.sqrt(2 * 8_495_000) * (Math.sqrt(Math.max(0, mastM)) + Math.sqrt(Math.max(0, aglM)));
}

const MAST_M = 6;
const SHIP_MAST_M = 25;

export class ThreatMap {
  private readonly heard = new Map<string, { x: number; y: number }>();

  update(
    ground: readonly GroundTarget[],
    heard: readonly RwrThreat[],
    pos: { x: number; y: number },
    aglM: number,
    hidden?: (uid: string) => boolean,
    ecm?: { ecmDb: number; vel: Vec3 },
    rcs?: { pos: Vec3; q: Quat; signatures: Signatures | null; gearDown: number; bayOpen: number; storesRcsM2: number; storesRcs?: StoresRcsProfile; mach?: number },
  ): ThreatRing[] {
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
      let burnThroughM: number | undefined;
      let insideBurnThrough: boolean | undefined;
      if (sam.guidanceMode !== 'ir') {
        const samBand: RadarBand = sam.radar.band === 'radar-s' ? 's' : sam.radar.band === 'radar-vhf' ? 'vhf' : 'x';
        const sigma = rcs ? entityRcsAt(rcs, { x: at.x, y: at.y, z: 0 }, samBand, 5.0) : 5.0;
        const radarDetM = rcs ? radarRangeForRcs(sam.radar.refRangeM, sigma) : reachM;
        const lossDb = ecm && ecm.ecmDb > 0
          ? jammingLossDb(ecm.ecmDb, { x: pos.x, y: pos.y, z: aglM }, ecm.vel, { x: at.x, y: at.y, z: 0 }, sam.radar.radar?.jamFactor)
          : 0;
        if (lossDb > 0.5) {
          const baseM = rcs ? radarDetM : reachM;
          burnThroughM = Math.round(clamp(baseM * 10 ** (-lossDb / 40), Math.min(sam.minRangeM, reachM), reachM));
          insideBurnThrough = range < burnThroughM;
        } else if (rcs && radarDetM < reachM - 250) {
          burnThroughM = Math.round(clamp(radarDetM, Math.min(sam.minRangeM, reachM), reachM));
          insideBurnThrough = range < burnThroughM;
        }
      }
      out.push({
        uid: g.uid,
        symbol: sam.symbol,
        x: at.x,
        y: at.y,
        reachM,
        fullM: sam.maxRangeM,
        inside: range < reachM,
        ...(burnThroughM !== undefined ? { burnThroughM, insideBurnThrough } : {}),
      });
    }
    return out;
  }
}
