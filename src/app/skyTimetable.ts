import { sovietFightersUp, sovietAirLiveCounts, natoAirLiveCounts, liveCount, frontPosition, type CampaignState, type WarNews } from '../campaign/engine';
import {
  Rng, createAiBaseTrafficState, registeredAircraftSpec, targetDataFromAircraft,
  type AiFlightSpawn, type AircraftSpec, type CombatTarget, type Engagement,
} from '../sim';
import type { SovietRamp } from './sovietRamp';

// The sky on a timetable (ADR-066). Flights do their job, go home and are followed by the next one, as long as the campaign has jets for it.
// A new flight takes off from its runway, or comes in from far outside the player's radar. One more crew of the squadron flies a strike of
// its own, and a pair of Backfires may go for the home runway.

/** How long a flight without a fuel gauge of its own stays (minutes). Types left out stay on station, or go round by themselves. */
const STAY_MIN: Readonly<Record<string, number>> = { 'tu-22m3': 30, 'tu-16k': 50, 'su-25': 35, 'mi-24v': 45, tsr2: 45 };
/** Minutes before the next flight takes the place of one that went home, or of one that was lost. */
const NEXT_MIN = 10;
const NEXT_AFTER_LOSS_MIN = 25;
/** Nothing appears or disappears closer to the player than this, unless it uses a runway. */
const OUT_OF_SIGHT_M = 160_000;
const COME_FROM_M = 150_000;
/** More aircraft than this at once cost too much time per frame. */
const MOST_IN_THE_AIR = 32;
/** The jets the squadron keeps back: the player's and the wingman's. */
const PLAYERS_JETS = 2;

const RAID_CHANCE = 0.12;
/** The Backfires let go this far from the runway, and the missiles take this long. */
const RAID_RELEASE_M = 150_000;
const RAID_MISSILE_S = 150;
const RAID_HIT_CHANCE = 0.55;

interface Slot {
  name: string;
  type: string;
  id: string;
  sinceS: number;
  goneAtS: number | null;
  lost: boolean;
  goingHome: boolean;
  once: boolean;
  home?: string;
}

export interface SkyContext {
  war: CampaignState;
  timeS: number;
  player: { x: number; y: number };
  /** The flights the war as it stands would have up. */
  wanted: () => AiFlightSpawn[];
}

export interface SkyReport {
  news: WarNews[];
  /** The home runway has just been hit. */
  homeHit: boolean;
}

export class SkyTimetable {
  private readonly slots = new Map<string, Slot>();
  private readonly rng: Rng;
  private readonly strikeAtS: number;
  private readonly raidAtS: number;
  private strike: { slot: Slot; uids: Set<string>; told: boolean } | null = null;
  private raid: { slots: Slot[]; hitsAtS: number | null; told: boolean } | null = null;

  constructor(
    private readonly eng: Engagement,
    private readonly home: { id: string; x: number; y: number },
    private readonly aircraft: (id: string) => AircraftSpec | undefined,
    seed: number,
    /** Where the Soviet jets in Iceland stand. A new flight of theirs takes one from here. */
    private readonly ramp: SovietRamp | null = null,
  ) {
    this.rng = new Rng(seed);
    this.strikeAtS = 60 * (4 + 12 * this.rng.next());
    this.raidAtS = this.rng.chance(RAID_CHANCE) ? 60 * (12 + 25 * this.rng.next()) : Infinity;
  }

  /** A flight that is up from the start. */
  enter(name: string, t: CombatTarget, sinceS: number): Slot {
    const slot: Slot = { name, type: t.data.id, id: t.id, sinceS, goneAtS: null, lost: false, goingHome: false, once: false, home: t.rtbAirfieldId };
    this.slots.set(name, slot);
    return slot;
  }

  /** Every few seconds: who goes home, who has gone, the strike and the raid. */
  watch(ctx: SkyContext): SkyReport {
    const out: SkyReport = { news: [], homeHit: false };
    for (const s of this.slots.values()) {
      if (s.goneAtS !== null) continue;
      const t = this.eng.target(s.id);
      if (!t || t.landed || t.down || t.fall) {
        s.goneAtS = ctx.timeS;
        s.lost = !t || !t.landed;
        continue;
      }
      if (!s.goingHome && (ctx.timeS - s.sinceS > (STAY_MIN[s.type] ?? Infinity) * 60 || Boolean(t.cas?.rtbHandedOff))) this.sendHome(s, t);
      if (s.goingHome) this.checkHome(s, t, ctx);
    }
    this.stepStrike(ctx, out);
    this.stepRaid(ctx, out);
    return out;
  }

  /** With each step of the war: the next flights, where a place is free and a jet is left. */
  refill(ctx: SkyContext): void {
    const left = this.jetsLeft(ctx.war);
    let up = this.eng.targets.filter((t) => !t.landed && !t.down && !t.fall).length;
    for (const f of ctx.wanted()) {
      const name = slotName(f);
      const old = this.slots.get(name);
      if (f.escortPlayer || f.role.startsWith('Package') || up >= MOST_IN_THE_AIR) continue;
      if (old && (old.goneAtS === null || ctx.timeS - old.goneAtS < (old.lost ? NEXT_AFTER_LOSS_MIN : NEXT_MIN) * 60)) continue;
      const parked = this.ramp?.ready(f.data.id, f.rtbAirfieldId, ctx.timeS);
      const n = left.get(f.data.id);
      if (parked === null || (parked === undefined && n !== undefined && n <= 0)) continue;
      const t = this.launch(parked ? { ...f, rtbAirfieldId: parked.qraAirfieldId } : f, ctx);
      if (!t) continue;
      if (parked) this.ramp!.remove(parked);
      this.enter(name, t, ctx.timeS);
      if (n !== undefined) left.set(f.data.id, n - 1);
      up++;
    }
  }

  /** Jets by type that are neither up, lost, nor just back from a flight. */
  private jetsLeft(war: CampaignState): Map<string, number> {
    const left = new Map<string, number>(Object.entries({ ...natoAirLiveCounts(war), ...sovietAirLiveCounts(war) }));
    for (const t of this.eng.targets) {
      const n = left.get(t.data.id);
      if (n !== undefined && !t.externalPilot) left.set(t.data.id, n - 1);
    }
    return left;
  }

  private launch(f: AiFlightSpawn, ctx: SkyContext): CombatTarget | null {
    const far = (p: { x: number; y: number }, m: number): boolean => Math.hypot(p.x - ctx.player.x, p.y - ctx.player.y) > m;
    const opts = {
      weaponIdOverride: f.weaponIdOverride, initialFuelFrac: undefined as number | undefined, rtbAirfieldId: f.rtbAirfieldId, casRole: f.casRole,
    };
    const ref = this.eng.runwayOf(f.rtbAirfieldId, f.team);
    const second = / 2$|Wing/.test(`${f.data.name.split(' (')[0]}`) || f.role.includes('Wing');
    const fSpec = f.data.airframe ?? registeredAircraftSpec(f.data.id);
    const fighter = fSpec?.role?.category === 'fighter' || /CAP|Interceptor/.test(f.role);
    if (fSpec?.role?.carrierBased) return far({ x: f.track.px, y: f.track.py }, 60_000) ? this.eng.addTarget(f.data, f.track, f.s0, f.team, opts) : null;
    // From far outside: the Soviets from the east, NATO from the west. The Eagles come over the ocean, or take off where that would be seen.
    const from = { x: f.track.px + (f.team === 'red' ? COME_FROM_M : -COME_FROM_M), y: f.track.py };
    if (fighter && ref && !(f.role.startsWith('57th') && far(from, OUT_OF_SIGHT_M))) {
      return this.eng.addTarget(f.data, f.track, 0, f.team, {
        ...opts,
        runwayLaunch: { runway: ref.runway, airfieldId: ref.airfieldId, releaseDelayS: second ? 26 : 20, alongM: second ? 45 : 90, offsetM: second ? 9 : -9 },
      });
    }
    if (f.casRole && ref && !f.role.startsWith('Allied CAS')) {
      return this.eng.addTarget(f.data, f.track, 0, f.team, { ...opts, baseOps: { airfieldId: ref.airfieldId, mode: 'departure', startDelayS: ctx.timeS + 15 } });
    }
    if (!far(from, OUT_OF_SIGHT_M)) return null;
    const t = this.eng.addTarget(f.data, f.track, f.s0, f.team, { ...opts, ...(f.baseOps ? { baseOps: { ...f.baseOps, mode: 'arrival' as const, startDelayS: ctx.timeS } } : {}) });
    this.eng.moveTo(t, { ...from, z: Math.max(f.track.z, 2500) });
    return t;
  }

  private sendHome(s: Slot, t: CombatTarget): void {
    s.goingHome = true;
    t.cas = null;
    if (t.baseTraffic?.initialMode === 'arrival') return;
    const ref = this.eng.runwayOf(s.home, t.team);
    const field = ref && (s.type === 'tsr2' || s.type === 'su-25' || s.type === 'mi-24v') ? ref : null;
    if (field) {
      const [a, b] = field.runway.ends;
      t.track = { ...t.track, px: (a.xM + b.xM) / 2, py: (a.yM + b.yM) / 2, legM: 8000 };
      t.baseTraffic = createAiBaseTrafficState(field, t.data.id, { mode: 'arrival', turnaroundDurS: Infinity });
    } else {
      t.track = { ...t.track, px: t.entity.pos.x + (t.team === 'red' ? 600_000 : -600_000), py: t.entity.pos.y };
    }
  }

  /** Out of everybody's sight a flight that goes home is home, or gone from the map. */
  private checkHome(s: Slot, t: CombatTarget, ctx: SkyContext): void {
    const p = t.entity.pos;
    const seen = Math.hypot(p.x - ctx.player.x, p.y - ctx.player.y);
    const atField = t.baseTraffic ? Math.hypot(p.x - t.track.px, p.y - t.track.py) < 15_000 && seen > 45_000 : seen > OUT_OF_SIGHT_M;
    if (atField) this.eng.leave(t);
    else if (t.baseTraffic?.phase === 'turnaround') s.goneAtS = ctx.timeS;
  }

  // ---- The other crew ----

  private stepStrike(ctx: SkyContext, out: SkyReport): void {
    const c = ctx.war;
    if (!this.strike) {
      if (ctx.timeS < this.strikeAtS || !otherCrewCanGo(c)) return;
      const col = c.formations.filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && liveCount(f.units) > 0);
      const front = c.fronts.find((f) => col.some((x) => x.frontId === f.id));
      const spec = this.aircraft('tsr2');
      const ref = this.eng.runwayOf(this.home.id, 'blue');
      if (!front || !spec || !ref || this.slots.size === 0) return;
      const at = frontPosition(front);
      const crew = c.squadron.roster?.filter((p) => !p.isPlayer && p.status === 'active').at(-1);
      const name = crew?.callsign ?? 'VULCAN 6';
      const track = { px: at.x - 12_000, py: at.y, headingRad: Math.PI / 2, legM: 24_000, turnRadiusM: 4500, z: 700, right: true };
      const t = this.eng.addTarget(targetDataFromAircraft(spec, 420, name), track, 0, 'blue', {
        rtbAirfieldId: this.home.id, casRole: 'fixed-wing', baseOps: { airfieldId: ref.airfieldId, mode: 'departure', startDelayS: ctx.timeS + 10 },
      });
      const slot = this.enter(name, t, ctx.timeS);
      slot.once = true;
      this.strike = { slot, uids: new Set(), told: false };
      out.news.push(news(c, `${name} is taking off for a strike on the ${front.id} road.`));
      return;
    }
    const { slot, uids } = this.strike;
    const t = this.eng.target(slot.id);
    if (this.strike.told || !t) return;
    if (slot.goneAtS !== null && slot.lost) {
      this.strike.told = true;
      out.news.push(news(c, `${slot.name} has been lost.`, true, t.entity.pos));
      return;
    }
    // Once it is on its way it no longer belongs to the traffic round the field.
    if (t.baseTraffic?.phase === 'cruise' && !slot.goingHome) t.baseTraffic = null;
    const aim = t.cas?.phase === 'attack-run' ? t.cas.targetUid : null;
    if (aim) uids.add(aim);
    if (((t.cas && t.cas.passesLeft <= 0) || slot.goingHome) && !this.eng.strike.bombs.some((b) => b.ownerId === slot.id)) {
      this.strike.told = true;
      const hit = this.eng.strike.ground.filter((g) => uids.has(g.uid) && g.destroyed).length;
      out.news.push(news(c, `${slot.name} is off target${hit > 0 ? `, ${hit} vehicle${hit > 1 ? 's' : ''} destroyed` : ', no hits seen'}.`, false, t.entity.pos));
      if (!slot.goingHome) this.sendHome(slot, t);
    }
  }

  // ---- The Backfires ----

  private stepRaid(ctx: SkyContext, out: SkyReport): void {
    const c = ctx.war;
    if (!this.raid) {
      const spec = this.aircraft('tu-22m3');
      const start = { x: this.home.x + 420_000, y: this.home.y + 160_000 };
      const free = (this.jetsLeft(c).get('tu-22m3') ?? 0) >= 2;
      if (ctx.timeS < this.raidAtS || !spec || !free || !c.hostilitiesOpen || !c.sovietsKnowTsr2) return;
      if (Math.hypot(start.x - ctx.player.x, start.y - ctx.player.y) < OUT_OF_SIGHT_M) return;
      const slots = [1, 2].map((n) => {
        const name = `BACKFIRE 1${n}`;
        const track = { px: this.home.x, py: this.home.y + n * 1500, headingRad: -Math.PI / 2, legM: 20_000, turnRadiusM: 9000, z: 9000 + n * 150, right: true };
        const t = this.eng.addTarget(targetDataFromAircraft(spec, 400, name), track, 0, 'red');
        this.eng.moveTo(t, { x: start.x, y: start.y + n * 1500, z: track.z });
        const slot = this.enter(name, t, ctx.timeS);
        slot.once = true;
        return slot;
      });
      this.raid = { slots, hitsAtS: null, told: false };
      return;
    }
    const raid = this.raid;
    if (raid.hitsAtS !== null) {
      if (ctx.timeS < raid.hitsAtS) return;
      raid.hitsAtS = Infinity;
      // Whoever is landing or taking off there is left alone.
      const clear = Math.hypot(this.home.x - ctx.player.x, this.home.y - ctx.player.y) > 40_000;
      if (clear && this.rng.chance(RAID_HIT_CHANCE)) out.homeHit = true;
      else out.news.push(news(c, 'The missiles missed the home runway.', true));
      return;
    }
    const flying = raid.slots.filter((s) => s.goneAtS === null && !s.goingHome);
    if (flying.length === 0) return;
    const lead = this.eng.target(flying[0]!.id)!;
    const d = Math.hypot(lead.entity.pos.x - this.home.x, lead.entity.pos.y - this.home.y);
    if (!raid.told && d < 330_000) {
      raid.told = true;
      out.news.push(news(c, `Radar shows ${flying.length === 2 ? 'two Soviet bombers' : 'a Soviet bomber'} heading for the home base.`, true, lead.entity.pos));
    }
    if (d < RAID_RELEASE_M) {
      raid.hitsAtS = ctx.timeS + RAID_MISSILE_S;
      for (const s of flying) this.sendHome(s, this.eng.target(s.id)!);
      out.news.push(news(c, 'The bombers have launched missiles and turned away.', true));
    }
  }
}

/** Two pairs can share a callsign, so the job is part of the place on the timetable. */
export const slotName = (f: Pick<AiFlightSpawn, 'data' | 'role'>): string => `${f.data.name}|${f.role}`;

const news = (c: CampaignState, text: string, big = false, at?: { x: number; y: number }): WarNews =>
  ({ hour: c.elapsedHours, text, ...(big ? { big } : {}), ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });

/** The same rule as the dice in the war clock: no Soviet fighters over the coast, and a jet and a crew to spare. */
function otherCrewCanGo(c: CampaignState): boolean {
  return c.hostilitiesOpen && c.sovietsKnowTsr2 !== undefined && !sovietFightersUp(c) && c.squadron.airframesAvailable > PLAYERS_JETS
    && (c.squadron.roster?.filter((p) => !p.isPlayer && p.status === 'active').length ?? 0) >= 2;
}
