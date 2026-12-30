import { isLocated, unlocatedUids, type CampaignState, type UnitSighting } from '../campaign/engine';
import type { FogContactState } from '../mission/fogOfWar';
import { K_OPTICAL, PLAYER, WINGMAN, lineOfSight, type CombatTarget, type GroundTarget, type LosTerrain } from '../sim';

// Who found what during a sortie. The player's own radar, warning receiver and eyes come from the map's fog of war; the wingman and the other NATO
// aircraft add what they fly close to; and a battery that shoots at anybody has given itself away. The campaign keeps the result
// (campaign/intel.ts), steering and the moving map follow it in flight, and the replay leaves out whatever nobody knew about.

/** How near another NATO aircraft has to fly to a unit to report it. */
export const FRIEND_SEES_M = 8_000;

const SOURCES: Partial<Record<FogContactState['source'], UnitSighting['source']>> = { radar: 'radar', rwr: 'warning-receiver', visual: 'seen' };

export interface IntelScene {
  contacts: ReadonlyArray<FogContactState>;
  ground: ReadonlyArray<GroundTarget>;
  air: ReadonlyArray<CombatTarget>;
  los: LosTerrain | null;
  /** 1 by day, less in the dark. */
  daylight: number;
  /** Hostile aircraft that ground radar or the AWACS holds. */
  trackedAir: ReadonlySet<string>;
}

export class SortieIntel {
  private readonly found = new Map<string, UnitSighting>();
  /** Batteries nobody has pinned down yet: unit → battery. */
  private readonly unlocated: Map<string, string>;
  private readonly known = new Set<string>();
  private readonly airSeen = new Set<string>();
  private readonly news: string[] = [];

  constructor(private campaign: CampaignState | null) {
    this.unlocated = new Map();
    if (campaign) this.meet(campaign);
  }

  /** What NATO knows of the units in this state of the war. Called again when more of them have come during the flight. */
  meet(campaign: CampaignState): void {
    this.campaign = campaign;
    for (const [uid, battery] of unlocatedUids(campaign)) if (!this.known.has(uid) && !this.found.has(uid)) this.unlocated.set(uid, battery);
    // Ships are on radar, airfields are where they always were.
    for (const tf of campaign.taskForces) for (const s of tf.ships) this.known.add(s.uid);
    for (const fm of campaign.formations) {
      if (fm.faction === 'nato' || fm.kind === 'airfield' || (fm.kind === 'sam-battery' && isLocated(campaign, fm))) for (const u of fm.units) this.known.add(u.uid);
    }
  }

  /** A unit whose place NATO does not have, so nothing in the cockpit may point at it. */
  hidden = (uid: string): boolean => this.unlocated.has(uid);

  /** May the replay show this unit? */
  shows = (uid: string): boolean => !this.campaign?.intel || this.known.has(uid) || this.found.has(uid);

  /** Is this hostile aircraft on somebody's screen or in somebody's sight just now? */
  seesAir = (id: string): boolean => !this.campaign?.intel || this.airSeen.has(id);

  note(uid: string, source: UnitSighting['source'], by: string): void {
    const old = this.found.get(uid);
    if (old && (old.source === 'fired' || source !== 'fired')) return;
    this.found.set(uid, { uid, source, by });
    const battery = this.unlocated.get(uid);
    if (battery === undefined) return;
    for (const [u, b] of this.unlocated) if (b === battery) { this.unlocated.delete(u); this.known.add(u); }
    this.news.push(this.campaign!.formations.find((f) => f.id === battery)?.name ?? 'Missile battery');
  }

  /** Somebody had a good look at this one, so the replay may show it. */
  reveal(uid: string): void { this.known.add(uid); }

  /** A missile battery fired, and at whom. */
  launched(shooterUid: string, targetId: string | undefined, air: ReadonlyArray<CombatTarget>): void {
    const victim = !targetId || targetId === PLAYER ? 'you' : targetId === WINGMAN ? 'your wingman' : friendWords(air.find((t) => t.id === targetId));
    this.note(shooterUid, 'fired', victim);
  }

  /** About once a second. */
  look(s: IntelScene): void {
    this.airSeen.clear();
    for (const id of s.trackedAir) this.airSeen.add(id);
    const soviet = new Set<string>();
    for (const g of s.ground) if (!g.destroyed && !g.type.scoring && g.type.faction === 'soviet') soviet.add(g.uid);
    for (const c of s.contacts) {
      if (c.team !== 'red' || c.visibility !== 'live') continue;
      if (c.kind === 'air') { this.airSeen.add(c.id); continue; }
      const source = SOURCES[c.source];
      if (source && soviet.has(c.id)) this.note(c.id, source, 'you');
    }
    const reach = FRIEND_SEES_M * s.daylight;
    for (const t of s.air) {
      if (t.team !== 'blue' || t.down || t.fall) continue;
      const p = t.entity.pos;
      for (const g of s.ground) {
        if (!soviet.has(g.uid) || this.found.has(g.uid)) continue;
        if (Math.abs(g.pos.x - p.x) > reach || Math.abs(g.pos.y - p.y) > reach || Math.hypot(g.pos.x - p.x, g.pos.y - p.y) > reach) continue;
        if (s.los && !lineOfSight(s.los, p, { x: g.pos.x, y: g.pos.y, z: g.pos.z + 5 }, { k: K_OPTICAL, stepM: 120 }).clear) continue;
        this.note(g.uid, 'seen', t.id === WINGMAN ? 'your wingman' : friendWords(t));
      }
    }
  }

  /** Batteries pinned down since the last call, by name. */
  takeNews(): string[] { return this.news.splice(0); }

  sightings(): UnitSighting[] { return [...this.found.values()]; }
}

const friendWords = (t: CombatTarget | undefined): string => (t ? `a NATO ${t.data.name}` : 'another NATO crew');
