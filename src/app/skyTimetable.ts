import { flownInFlight, orderTarget, strikeForce, workingOrder, sovietAirLiveCounts, natoAirLiveCounts, type CampaignState, type WarNews } from '../campaign/engine';
import {
  JOB_CAP, Rng, registeredAircraftSpec, targetDataFromAircraft,
  type AiFlightSpawn, type AircraftSpec, type CombatTarget, type Engagement,
} from '../sim';
import type { SovietRamp } from './sovietRamp';

// The sky on a timetable (ADR-066). Flights do their job, go home and are followed by the next one, as long as the campaign has jets for it.
// A new flight takes off from its runway, or comes in from far outside the player's radar. Two more crews of the squadron fly a strike of
// their own behind a pair of Lightnings, and a pair of Backfires may go for the home runway.

/** How long a flight's job takes (minutes). Types left out stay until they are out of weapons or low on fuel (ADR-133). */
const STAY_MIN: Readonly<Record<string, number>> = { 'tu-22m3': 30, 'tu-16k': 50 };
/** Minutes before the next flight takes the place of one that went home, or of one that was lost. */
const NEXT_MIN = 10;
const NEXT_AFTER_LOSS_MIN = 25;
/** Nothing appears or disappears closer to the player than this, unless it uses a runway. */
const OUT_OF_SIGHT_M = 160_000;
const COME_FROM_M = 150_000;
/** More aircraft than this at once cost too much time per frame. */
const MOST_IN_THE_AIR = 32;
/** The Lightnings wait this far in front of the other crews' target, and take off this long after the order to go. */
const ESCORT_SHORT_M = 20_000;
const ESCORT_ALT_M = 6500;
const ESCORT = 'Strike escort CAP';
/** They let everything go by that is farther than this from the place they make for, or they would burn their fuel chasing it on the way. */
const ESCORT_MINDS_M = 45_000;

/** A fighter far from its place turns for home, so one on its way there is given a place this far ahead of it at a time. */
const STEP_AHEAD_M = 40_000;

/** A second pair of the player's formation comes in when he is this near the target: from another side, this far round, and a little farther out, so that their bombs fall after his. */
const PAIR_FROM_M = 60_000;
const PAIR_ROUND_RAD = (75 * Math.PI) / 180;
const PAIR_LATER_M = 7_000;
const PAIR_LOW_M = 150;
const PAIR_TARGET_M = 1_500;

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
  told?: boolean;
  /** Where a fighter is to wait, until it is near enough. */
  station?: { x: number; y: number };
  home?: string;
}

export interface SkyContext {
  war: CampaignState;
  timeS: number;
  player: { x: number; y: number };
  /** The flights the war as it stands would have up. */
  wanted: () => AiFlightSpawn[];
  /** Two more jets attack the player's target with him. They keep away from `avoid`. */
  pair?: { x: number; y: number; callsigns: readonly [string, string]; avoid: ReadonlyArray<{ x: number; y: number }>; groundAt: (x: number, y: number) => number };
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
  private strike: { jets: Slot[]; escort: Slot[]; uids: Set<string>; ordered: Set<string>; told: boolean } | null = null;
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
      if (!s.goingHome && (ctx.timeS - s.sinceS > (STAY_MIN[s.type] ?? Infinity) * 60 || Boolean(t.cas?.rtbHandedOff) || Boolean(t.tanks?.goingHome))) this.sendHome(s, t);
      if (s.goingHome) this.checkHome(s, t, ctx);
    }
    for (const s of this.slots.values()) this.bringToStation(s);
    this.stepStrike(ctx, out);
    this.stepRaid(ctx, out);
    return out;
  }

  /** With each step of the war: the next flights, where a place is free and a jet is left. */
  refill(ctx: SkyContext): void {
    const left = this.jetsLeft(ctx.war);
    let up = this.eng.targets.filter((t) => !t.landed && !t.down && !t.fall).length;
    const wanted = ctx.wanted();
    // A pair whose job is over goes home and lands.
    const jobs = new Set(wanted.map(slotName));
    for (const [name, s] of this.slots) {
      const t = this.eng.target(s.id);
      if (name.startsWith(JOB_CAP) && !jobs.has(name) && s.goneAtS === null && !s.goingHome && t) this.sendHome(s, t);
    }
    for (const f of wanted) {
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
      this.toStation(this.enter(name, t, ctx.timeS), f);
      if (n !== undefined) left.set(f.data.id, n - 1);
      up++;
    }
  }

  private toStation(s: Slot, f: AiFlightSpawn): Slot {
    s.station = { x: f.track.px, y: f.track.py };
    this.bringToStation(s);
    return s;
  }

  private bringToStation(s: Slot): void {
    const t = s.station && s.goneAtS === null && !s.goingHome ? this.eng.target(s.id) : undefined;
    if (!s.station || !t?.fighterAi || t.fighterAi.carrierTethered) return;
    const { pos } = t.entity;
    const d = Math.hypot(s.station.x - pos.x, s.station.y - pos.y);
    const k = Math.min(1, STEP_AHEAD_M / Math.max(1, d));
    t.fighterAi.homePos = { ...t.fighterAi.homePos, x: pos.x + (s.station.x - pos.x) * k, y: pos.y + (s.station.y - pos.y) * k };
    if (k === 1) delete s.station;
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
    if (t.fighterAi) { t.fighterAi.leaving = 'passes'; return; }
    if (!t.tanks?.goingHome) this.eng.flyHome(t);
  }

  /** Out of everybody's sight a flight that goes home is home, or gone from the map. */
  private checkHome(s: Slot, t: CombatTarget, ctx: SkyContext): void {
    const p = t.entity.pos;
    const seen = Math.hypot(p.x - ctx.player.x, p.y - ctx.player.y);
    const atField = t.baseTraffic ? Math.hypot(p.x - t.track.px, p.y - t.track.py) < 15_000 && seen > 45_000 : seen > OUT_OF_SIGHT_M;
    if (atField) this.eng.leave(t);
    else if (t.baseTraffic?.phase === 'turnaround') s.goneAtS = ctx.timeS;
  }

  // ---- The other crews ----

  private stepStrike(ctx: SkyContext, out: SkyReport): void {
    const c = ctx.war;
    if (!this.strike) {
      if (ctx.pair) this.startPair(ctx, ctx.pair, out);
      else if (ctx.timeS >= this.strikeAtS) this.startStrike(ctx, out);
      return;
    }
    const s = this.strike;
    if (s.told) return;
    let busy = 0;
    for (const slot of s.jets) {
      const t = this.eng.target(slot.id);
      if (slot.goneAtS !== null && slot.lost) {
        if (slot.told) continue;
        slot.told = true;
        out.news.push(news(c, `${slot.name} has been lost.`, true, t?.entity.pos));
        continue;
      }
      if (slot.goneAtS !== null || !t) continue;
      // Once it is on its way it no longer belongs to the traffic round the field.
      if (t.baseTraffic?.phase === 'cruise' && !slot.goingHome) t.baseTraffic = null;
      if (t.cas?.phase === 'search' && !t.baseTraffic && t.cas.passesLeft > 0) this.pointAt(t, s.ordered);
      const aim = t.cas?.phase === 'attack-run' ? t.cas.targetUid : null;
      if (aim) s.uids.add(aim);
      if (!slot.goingHome && t.cas && t.cas.passesLeft <= 0) this.sendHome(slot, t);
      if (!slot.goingHome || this.eng.strike.bombs.some((b) => b.ownerId === slot.id)) busy++;
    }
    if (busy > 0) return;
    s.told = true;
    for (const e of s.escort) {
      const t = this.eng.target(e.id);
      if (t && e.goneAtS === null && !e.goingHome) this.sendHome(e, t);
    }
    const back = s.jets.filter((j) => !j.lost);
    if (back.length === 0) return;
    const hit = this.eng.strike.ground.filter((g) => s.uids.has(g.uid) && g.destroyed).length;
    out.news.push(news(c, `${back.map((j) => j.name).join(' and ')} ${back.length > 1 ? 'are' : 'is'} off target${hit > 0 ? `, ${hit} ${ctx.pair ? 'target' : 'vehicle'}${hit > 1 ? 's' : ''} destroyed` : ', no hits seen'}.`, false, this.eng.target(back[0]!.id)?.entity.pos));
  }

  private startStrike(ctx: SkyContext, out: SkyReport): void {
    const c = ctx.war;
    const order = workingOrder(c);
    const goal = c.hostilitiesOpen && c.sovietsKnowTsr2 !== undefined && flownInFlight(order) ? orderTarget(c, order) : null;
    const spec = this.aircraft('tsr2');
    const ref = this.eng.runwayOf(this.home.id, 'blue');
    const force = strikeForce(c, true);
    if (!goal || !spec || !ref || force.crews.length === 0 || this.slots.size === 0) return;
    const once = (name: string, t: CombatTarget): Slot => Object.assign(this.enter(name, t, ctx.timeS), { once: true });
    const jets = force.crews.map(({ callsign }, i) => {
      const track = { px: goal.x - 12_000 - i * 1500, py: goal.y - i * 1000, headingRad: Math.PI / 2, legM: 24_000, turnRadiusM: 4500, z: 700 + i * 120, right: true };
      return once(callsign, this.eng.addTarget(targetDataFromAircraft(spec, 420, callsign), track, 0, 'blue', {
        rtbAirfieldId: this.home.id, casRole: 'fixed-wing', baseOps: { airfieldId: ref.airfieldId, mode: 'departure', startDelayS: ctx.timeS + 10 + i * 40 },
      }));
    });
    const escort: Slot[] = [];
    const lightning = this.aircraft('lightning-f6');
    if (force.escort >= 2 && lightning && (this.jetsLeft(c).get('lightning-f6') ?? 0) >= 2) {
      const d = Math.max(1, Math.hypot(goal.x - this.home.x, goal.y - this.home.y));
      const k = Math.max(0, d - ESCORT_SHORT_M) / d;
      for (const i of [0, 1]) {
        const name = `SABRE ${i + 1}`;
        const track = {
          px: this.home.x + (goal.x - this.home.x) * k - i * 900, py: this.home.y + (goal.y - this.home.y) * k - i * 700,
          headingRad: Math.PI / 2, legM: 40_000, turnRadiusM: 5000, z: ESCORT_ALT_M + i * 150, right: true,
        };
        const f: AiFlightSpawn = { team: 'blue', role: i ? `${ESCORT} Wing` : ESCORT, data: targetDataFromAircraft(lightning, 420, name), track, s0: 0, weaponIdOverride: lightning.ai?.fighter?.campaignMissileWeaponId, rtbAirfieldId: this.home.id };
        const t = this.launch(f, ctx);
        if (t?.fighterAi) t.fighterAi.spec = { ...t.fighterAi.spec, gciAlertRadiusM: ESCORT_MINDS_M };
        if (t) escort.push(this.toStation(once(name, t), f));
      }
    }
    this.strike = { jets, escort, uids: new Set(), ordered: new Set(goal.units.map((u) => u.uid)), told: false };
    const names = jets.map((j) => j.name).join(' and ');
    out.news.push(news(c, `${names} ${jets.length > 1 ? 'are' : 'is'} taking off for a strike on ${goal.name}${escort.length > 0 ? ', with two Lightnings in front' : ''}.`));
  }

  /** The other half of the player's formation. They are put in far to his side, so nobody has to fly with him all the way, and a skip of the way out changes nothing. */
  private startPair(ctx: SkyContext, at: NonNullable<SkyContext['pair']>, out: SkyReport): void {
    const dx = ctx.player.x - at.x, dy = ctx.player.y - at.y, d = Math.hypot(dx, dy);
    const spec = this.aircraft('tsr2');
    if (d > PAIR_FROM_M || d < PAIR_LATER_M || !spec) return;
    const from = [1, -1].map((side) => {
      const way = Math.atan2(dx, dy) + side * PAIR_ROUND_RAD, r = d + PAIR_LATER_M;
      const p = { x: at.x + Math.sin(way) * r, y: at.y + Math.cos(way) * r, way };
      // How near their way in comes to a place nobody may fly over.
      const clear = Math.min(Infinity, ...at.avoid.flatMap((a) => [0, 0.33, 0.67, 1].map((k) => Math.hypot(at.x + (p.x - at.x) * k - a.x, at.y + (p.y - at.y) * k - a.y))));
      return { ...p, clear };
    }).reduce((a, b) => (b.clear > a.clear ? b : a));
    const ordered = new Set(this.eng.strike.ground.filter((g) => !g.destroyed && Math.hypot(g.pos.x - at.x, g.pos.y - at.y) < PAIR_TARGET_M).map((g) => g.uid));
    const jets = at.callsigns.map((name, i) => {
      const back = i * 1_200, x = from.x + Math.sin(from.way) * back, y = from.y + Math.cos(from.way) * back;
      const z = Math.max(0, at.groundAt(x, y)) + PAIR_LOW_M + i * 40;
      const track = { px: at.x, py: at.y, headingRad: from.way + Math.PI, legM: 24_000, turnRadiusM: 4500, z, right: true };
      const t = this.eng.addTarget(targetDataFromAircraft(spec, 480, name), track, 0, 'blue', { rtbAirfieldId: this.home.id, casRole: 'fixed-wing' });
      this.eng.moveTo(t, { x, y, z });
      return Object.assign(this.enter(name, t, ctx.timeS), { once: true });
    });
    this.strike = { jets, escort: [], uids: new Set(), ordered, told: false };
    const side = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round((((from.way / (2 * Math.PI)) % 1) + 1) * 8) % 8]!;
    out.news.push(news(ctx.war, `${at.callsigns[0]} and ${at.callsigns[1]} run in from the ${side}, just behind your bombs.`));
  }

  /** They look for what they were ordered to hit before they take whatever is nearest. */
  private pointAt(t: CombatTarget, ordered: ReadonlySet<string>): void {
    const p = t.entity.pos;
    const near = this.eng.strike.ground.filter((g) => !g.destroyed && ordered.has(g.uid) && Math.hypot(g.pos.x - p.x, g.pos.y - p.y) < 45_000);
    if (near.length === 0) return;
    const g = near.reduce((a, b) => (Math.hypot(a.pos.x - p.x, a.pos.y - p.y) <= Math.hypot(b.pos.x - p.x, b.pos.y - p.y) ? a : b));
    Object.assign(t.cas!, { targetUid: g.uid, phase: 'ingress', phaseTimeS: 0, attackHeadingRad: Math.atan2(g.pos.x - p.x, g.pos.y - p.y) });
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

/** Two pairs can share a callsign, so the job is part of the place on the timetable; a pair that covers something is known by that alone. */
export const slotName = (f: Pick<AiFlightSpawn, 'data' | 'role'>): string => (f.role.startsWith(JOB_CAP) ? f.role : `${f.data.name}|${f.role}`);

const news = (c: CampaignState, text: string, big = false, at?: { x: number; y: number }): WarNews =>
  ({ hour: c.elapsedHours, text, ...(big ? { big } : {}), ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
