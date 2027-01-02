import {
  AIRHEAD_TYPES, RampPlaces, airheadTypes, isGuest, TRANSPORT_TYPES, aircraftLabelOf, parkedTarget, spawnCampaignRampAircraft, stationAircraft,
  type CampaignState, type RampField, type RampSite, type SovietAirTypeId, type TheaterAtoPlan,
} from '../campaign/engine';
import { isClearOfAirfieldRunways } from '../campaign/atmospherePlan';
import { qRotate, type CombatTarget, type Engagement, type GroundTarget } from '../sim';

// The Soviet aircraft on the captured airfields during a flight (ADR-081). Every one the campaign has in Iceland is either up or stands here as a
// target: what lands is parked, what takes off leaves its place, and what the war brings or loses meanwhile is added or taken away out of sight.

/** Nothing is added to or taken off an airfield closer to the player than this, unless it has just landed. */
const UNSEEN_M = 40_000;
/** Closer than this, an aircraft that has landed clear of the runway stays where it stopped. */
const WATCHED_M = 25_000;
/** An aircraft that has landed is not ready again for this long. */
const REST_S = 90 * 60;
/** A transport that has been unloaded flies home after this. */
const UNLOAD_S = 40 * 60;

const AIRHEAD: ReadonlySet<string> = new Set(AIRHEAD_TYPES);
const LIVES_HERE = { has: (id: string): boolean => AIRHEAD.has(id) || isGuest(id) };
const LANDS_HERE = { has: (id: string): boolean => LIVES_HERE.has(id) || TRANSPORT_TYPES.includes(id) };

type Pos = { x: number; y: number };

export class SovietRamp {
  private readonly done = new Set<string>();
  private readonly landedAtS = new Map<string, number>();
  private serial = 0;

  constructor(private readonly eng: Engagement, private readonly fields: ReadonlyArray<RampField>, private readonly site: Omit<RampSite, 'taken'>) {}

  /** At the start, once the flights are up and the alert pairs stand ready. */
  fill(war: CampaignState, ato: Pick<TheaterAtoPlan, 'sovietRampAircraft'>): void {
    this.eng.strike.addGround(spawnCampaignRampAircraft(ato, this.fields, { ...this.site, taken: this.eng.strike.ground }));
    this.sync(war, null);
  }

  /** About every second: what has landed goes to its place. */
  watch(timeS: number, player: Pos): void {
    for (const t of this.eng.targets) {
      if (t.team !== 'red' || !LANDS_HERE.has(t.data.id) || this.done.has(t.id) || t.down || t.fall) continue;
      const stopped = t.baseTraffic?.phase === 'turnaround' && t.baseTraffic.acrossM >= 58;
      if (t.landed || stopped) this.park(t, timeS, player);
    }
    for (const [uid, sinceS] of this.landedAtS) {
      const g = this.eng.strike.ground.find((x) => x.uid === uid);
      if (!g || LIVES_HERE.has(g.qraAircraftId!) || g.destroyed || timeS - sinceS < UNLOAD_S || !far(g.pos, player)) continue;
      this.remove(g);
    }
  }

  /** With each step of the war: as many aircraft as the campaign has. `player` null: nobody is watching yet. */
  sync(war: CampaignState, player: Pos | null): void {
    if (!war.hostilitiesOpen) return;
    const stationed = stationAircraft(war);
    for (const id of airheadTypes(war)) {
      const wanted = [...stationed.values()].reduce((n, f) => n + (f[id] ?? 0), 0);
      const here = this.eng.strike.ground.filter((g) => g.qraAircraftId === id && g.type.faction === 'soviet');
      // Those shot down or bombed in this flight still count: the campaign books them at landing.
      const up = this.eng.targets.filter((t) => t.team === 'red' && t.data.id === id && !t.landed).length;
      let missing = wanted - up - here.length;
      const at = (field: string): number => here.filter((g) => g.qraAirfieldId === field).length;
      const open = this.fields
        .filter((f) => f.runways[0] && (stationed.get(f.id)?.[id] ?? 0) > 0 && (!player || far(middle(f), player)))
        .map((f) => ({ f, short: stationed.get(f.id)![id]! - at(f.id) }));
      for (; missing > 0 && open.length > 0; missing--) {
        const to = open.reduce((a, b) => (b.short > a.short ? b : a));
        to.short--;
        this.add(to.f, id, this.places(to.f).next(id), `ramp-new-${++this.serial}`);
      }
      const spare = here.filter((g) => !g.destroyed && g.damage === 0 && !g.qraPairId && (!player || far(g.pos, player)));
      for (; missing < 0 && spare.length > 0; missing++) this.remove(spare.pop()!);
    }
  }

  /** A jet of this type that can take off now, from this airfield if it has one. Undefined: this type does not live on the airfields. */
  ready(id: string, prefer: string | undefined, timeS: number): GroundTarget | null | undefined {
    if (!LIVES_HERE.has(id)) return undefined;
    const can = this.eng.strike.ground.filter((g) => g.qraAircraftId === id && !g.destroyed && g.damage === 0 && !g.qraPairId
      && timeS - (this.landedAtS.get(g.uid) ?? -Infinity) > REST_S && this.eng.runwayOf(g.qraAirfieldId, 'red'));
    return can.find((g) => g.qraAirfieldId === prefer) ?? can[0] ?? null;
  }

  /** It has left its place. */
  remove(g: GroundTarget): void {
    const i = this.eng.strike.ground.indexOf(g);
    if (i >= 0) this.eng.strike.ground.splice(i, 1);
    if (this.eng.strike.designatedUid === g.uid) this.eng.strike.designatedUid = null;
    this.landedAtS.delete(g.uid);
  }

  private park(t: CombatTarget, timeS: number, player: Pos): void {
    this.done.add(t.id);
    const p = { ...t.entity.pos };
    const nose = qRotate(t.entity.q, { x: 1, y: 0, z: 0 });
    this.eng.leave(t);
    const near = this.fields.filter((f) => f.runways[0]).reduce<RampField | null>((a, f) => (!a || dist(middle(f), p) < dist(middle(a), p) ? f : a), null);
    if (!near) return;
    const id = t.data.id as SovietAirTypeId;
    const stays = dist(p, player) < WATCHED_M && isClearOfAirfieldRunways(near.runways, p.x, p.y, 40);
    const at = stays ? { x: p.x, y: p.y, headingRad: Math.atan2(nose.x, nose.y) } : this.places(near).next(id);
    const uid = `ramp-${t.id}`;
    this.add(near, id, at, uid);
    this.landedAtS.set(uid, timeS);
  }

  private places(f: RampField): RampPlaces {
    return new RampPlaces(f, { ...this.site, taken: this.eng.strike.ground.filter((g) => dist(g.pos, middle(f)) < 6000) });
  }

  private add(f: RampField, id: SovietAirTypeId, at: { x: number; y: number; headingRad: number }, uid: string): void {
    const g = parkedTarget({ uid, airfieldId: f.id, aircraftId: id, aircraftLabel: aircraftLabelOf(id) }, at, this.site);
    if (g) this.eng.strike.addGround([g]);
  }
}

const dist = (a: Pos, b: Pos): number => Math.hypot(a.x - b.x, a.y - b.y);
const far = (a: Pos, b: Pos): boolean => dist(a, b) > UNSEEN_M;
const middle = (f: RampField): Pos => {
  const [a, b] = f.runways[0]!.ends;
  return { x: (a.xM + b.xM) / 2, y: (a.yM + b.yM) / 2 };
};
