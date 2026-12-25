import { DEG } from '../vec';
import { speakHeading } from './awacs';
import { clockFromDeg, milesText, plainName, toSpoken, type WsoCallout } from './wso';

// What the back-seater says when nobody is shooting: the way to go and when to turn, missile sites on the way and how to go round them, the fuel
// it takes to get home, what is left on board, and the last check before landing. The warnings and the attack itself are in wso.ts.
// A good navigator is mostly quiet. So each thing is said once, never two within a few seconds, and nothing routine while a radar or a missile
// is after the aircraft: what still matters is said afterwards. Pure: map metres, radians clockwise from north.

export interface NavigatorSite { uid: string; name: string; x: number; y: number; reachM: number; inside: boolean }

export interface NavigatorView {
  timeS: number;
  onGround: boolean;
  casMs: number;
  aglM: number;
  pos: { x: number; y: number };
  vel: { x: number; y: number };
  gearDown: boolean;
  /** The waypoint being flown to. `turn`: a corner of the route, with the next point behind it. */
  steer: { kind: 'target' | 'home' | 'turn' | 'other'; name: string; x: number; y: number; next?: { x: number; y: number }; done?: boolean } | null;
  home: { x: number; y: number; name: string };
  /** The nearest friendly airfield. */
  nearest: { x: number; y: number; name: string };
  fuelKg: number;
  fuelCapacityKg: number;
  /** Fuel for a metre of quiet cruise. */
  cruiseKgPerM: number;
  decoys: { chaff: number; flare: number };
  weaponsLeft: number;
  /** Known enemy missile sites; none before the war has started. */
  sites: readonly NavigatorSite[];
  overSea: boolean;
  /** A radar is locked on, a missile is in the air, or he is already talking. */
  busy: boolean;
  /** Our own condensation trail: how plainly it shows us (0..1), and the height below which there is none, feet (null: nowhere useful). */
  trail?: { show: number; belowFt: number | null };
  /** Enemy aircraft the crew can see by their trails. */
  trailsSeen?: ReadonlyArray<{ id: string; x: number; y: number; high: boolean }>;
  /** Those the wingman or the navigator has called already. */
  trailsCalled?: Set<string>;
  /** Somebody else is talking the pilot through this flight. */
  quiet: boolean;
}

const KT_MS = 0.514444;
const NM_M = 1852;
/** Shortest pause between two routine calls, s. */
const PAUSE_S = 9;
/** A missile site is called this long before its reach is entered, s. */
const SITE_WARNING_S = 60;
/** Speed to reckon times with, while the aircraft is still slow, m/s. */
const PLANNING_SPEED_MS = 220;
/** Fuel to land with, share of the tanks; and what a climb and a detour add to the way home. */
const RESERVE = 0.08;
const DETOUR = 1.2;

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from: { x: number; y: number }, to: { x: number; y: number }): number => Math.atan2(to.x - from.x, to.y - from.y);
const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(b.x - a.x, b.y - a.y);
const degrees = (rad: number): number => ((Math.round(rad / DEG) % 360) + 360) % 360;
const kilos = (kg: number): string => `${(Math.round(kg / 100) * 100).toLocaleString('en-US')} kilos`;

function minutesText(s: number): string {
  const m = Math.max(1, Math.round(s / 60));
  return m === 1 ? '1 minute' : `${m} minutes`;
}

/** How far ahead on this heading a circle begins, metres; Infinity when the line misses it or it lies behind. */
function distanceToCircle(pos: { x: number; y: number }, heading: number, c: { x: number; y: number; reachM: number }): number {
  const range = distance(pos, c);
  if (range <= c.reachM) return 0;
  const off = wrap(bearing(pos, c) - heading);
  const along = range * Math.cos(off);
  const miss = Math.abs(range * Math.sin(off));
  return along <= 0 || miss >= c.reachM ? Infinity : along - Math.sqrt(c.reachM * c.reachM - miss * miss);
}

/** The smallest turn that passes outside a site without running into another one, whole 5 degrees, right positive; null when there is none worth making. */
export function turnToAvoid(pos: { x: number; y: number }, heading: number, site: NavigatorSite, all: readonly NavigatorSite[]): number | null {
  const range = distance(pos, site);
  if (range <= site.reachM) return null;
  for (let turn = 5; turn <= 60; turn += 5) {
    for (const side of [1, -1]) {
      const h = heading + side * turn * DEG;
      if (all.every((o) => o.inside || distanceToCircle(pos, h, { ...o, reachM: o.reachM * 1.05 }) > range + site.reachM)) return side * turn;
    }
  }
  return null;
}

export class NavigatorCalls {
  private readonly callouts: WsoCallout[] = [];
  private readonly said = new Set<string>();
  private readyAtS = 0;
  private airborneSinceS: number | null = null;
  private steerKey = '';
  private wasOverSea: boolean | null = null;
  private coastSinceS = 0;
  private lastCoastS = -Infinity;
  private full = { chaff: 0, flare: 0 };
  private hadWeapons = false;
  private gearWasUp = false;
  private advance = false;
  private trailSinceS = 0;

  constructor(private readonly callsign: WsoCallout['callsign']) {}

  drain(): WsoCallout[] { return this.callouts.splice(0); }

  /** True once when a corner of the route has been reached and the next leg should be steered. */
  takeAdvance(): boolean {
    const a = this.advance;
    this.advance = false;
    return a;
  }

  private say(v: NavigatorView, key: string, text: string, priority: WsoCallout['priority'] = 'normal'): boolean {
    if (this.said.has(key)) return false;
    if (priority === 'normal' && (v.busy || v.timeS < this.readyAtS)) return false;
    this.said.add(key);
    if (v.quiet && priority === 'normal') return false;
    this.readyAtS = v.timeS + PAUSE_S;
    const spoken = toSpoken(text.replace(/heading (\d{3})/g, (_, d: string) => `heading ${speakHeading(Number(d))}`));
    this.callouts.push({ callsign: this.callsign, text, spoken, priority });
    return true;
  }

  /** A few times a second. */
  step(v: NavigatorView): void {
    this.full = { chaff: Math.max(this.full.chaff, v.decoys.chaff), flare: Math.max(this.full.flare, v.decoys.flare) };
    if (v.weaponsLeft > 0) this.hadWeapons = true;
    if (v.onGround) {
      if (this.airborneSinceS === null && v.casMs > 100 * KT_MS) this.say(v, 'roll', '100 knots. Looks good.');
      return;
    }
    this.airborneSinceS ??= v.timeS;
    const speed = Math.hypot(v.vel.x, v.vel.y);
    if (speed < 40) return;
    const track = Math.atan2(v.vel.x, v.vel.y);

    this.fuel(v, track);
    this.sites(v, track, speed);
    this.route(v, track, speed);
    this.stores(v);
    this.landing(v, track);
    this.coast(v);
    this.trails(v, track);
  }

  /** "Come right, heading 085", or "On the nose" when there is nothing to turn. */
  private turnText(track: number, to: number): string {
    const off = wrap(to - track) / DEG;
    const heading = `heading ${String(degrees(to)).padStart(3, '0')}`;
    return Math.abs(off) < 8 ? `Steady, ${heading}` : `Come ${off > 0 ? 'right' : 'left'}, ${heading}`;
  }

  private route(v: NavigatorView, track: number, speed: number): void {
    const s = v.steer;
    if (!s || v.timeS - this.airborneSinceS! < 5 || v.aglM < 120) return;
    const range = distance(v.pos, s);
    const to = bearing(v.pos, s);
    const timeS = range / Math.max(speed, PLANNING_SPEED_MS);

    if (s.kind === 'turn') {
      const key = `${Math.round(s.x)},${Math.round(s.y)}`;
      const ahead = Math.cos(wrap(to - track)) > 0;
      // Turn a little early, so that the corner is cut and not overshot; a corner passed wide counts too.
      if (range < Math.max(1_500, speed * 7) || (!ahead && range < 8_000)) {
        this.advance = true;
        if (s.next) this.say(v, `turn:${key}`, `Turn now. ${this.turnText(track, bearing(v.pos, s.next))}, ${milesText(distance(v.pos, s.next))}.`);
        this.steerKey = 'on the route';
        return;
      }
      if (s.next && ahead && timeS < 60 && timeS > 20) {
        const turn = Math.round(wrap(bearing(s, s.next) - to) / DEG / 5) * 5;
        this.say(v, `corner:${key}`, turn === 0 ? 'One minute to the next point, then straight on.' : `One minute, next turn ${turn > 0 ? 'right' : 'left'} ${Math.abs(turn)} degrees.`);
      }
    }

    // A new place to go: which way, how far, how long. Moving targets do not count as new.
    const where = s.kind === 'turn' ? 'on the route' : s.kind;
    if (where !== this.steerKey && !v.busy && v.timeS >= this.readyAtS) {
      const first = this.steerKey === '';
      this.steerKey = where;
      const way = `${this.turnText(track, to)}.`;
      if (s.kind === 'home') {
        if (range > 15_000) this.say(v, `home:${Math.round(v.timeS)}`, `${s.done && !first ? "That's us done. " : ''}${way} Home is ${milesText(range)}, ${minutesText(timeS)}.`);
      } else if (s.kind === 'target' && range > 12_000) {
        this.say(v, `leg:${Math.round(v.timeS)}`, `${way} Target is ${milesText(range)}, ${minutesText(timeS)}.`);
      } else if (s.kind === 'turn') {
        this.say(v, `leg:${Math.round(v.timeS)}`, `${way} ${milesText(range)} to the first turn.`);
      }
      if (timeS < 420) this.said.add('5min');
    }
    if (s.kind === 'target' && timeS < 300 && timeS > 200) this.say(v, '5min', '5 minutes to the target.');
  }

  private sites(v: NavigatorView, track: number, speed: number): void {
    if (v.busy || v.timeS < this.readyAtS) return;
    let first: NavigatorSite | null = null;
    let soonest = Math.max(speed, 100) * SITE_WARNING_S;
    for (const s of v.sites) {
      if (this.said.has(`site:${s.uid}`)) continue;
      const d = distanceToCircle(v.pos, track, s);
      if (d < soonest) { soonest = d; first = s; }
    }
    if (!first) return;
    const range = distance(v.pos, first);
    const clock = clockFromDeg(wrap(bearing(v.pos, first) - track) / DEG);
    const where = `${plainName(first.name)} ahead, ${clock === 'on the nose' ? '' : `${clock}, `}${milesText(range)}`;
    const atTarget = v.steer?.kind === 'target' && distance(v.steer, first) < first.reachM;
    const turn = atTarget ? null : turnToAvoid(v.pos, track, first, v.sites);
    const advice = atTarget ? 'It covers the target. Stay low and fast'
      : turn !== null ? `Come ${turn > 0 ? 'right' : 'left'} ${Math.abs(turn)} degrees to go round it`
        : v.overSea ? 'No way round. Stay low' : 'No way round. Stay low, keep a hill between us';
    // A battery is one threat, however many vehicles it has; so is a fleet that cannot be gone round.
    for (const s of v.sites) if (s !== first && distance(s, first) < (turn === null ? 40_000 : 6_000)) this.said.add(`site:${s.uid}`);
    this.say(v, `site:${first.uid}`, `${where}. ${advice}.`);
  }

  private fuel(v: NavigatorView, track: number): void {
    const reserve = v.fuelCapacityKg * RESERVE;
    const homeM = distance(v.pos, v.home);
    const need = homeM * v.cruiseKgPerM * DETOUR + reserve;
    const goingHome = v.steer?.kind === 'home' && Math.abs(wrap(bearing(v.pos, v.home) - track)) < 60 * DEG;
    if (v.fuelKg < homeM * v.cruiseKgPerM + reserve * 0.25) {
      const other = v.nearest.name !== v.home.name && distance(v.pos, v.nearest) < homeM * 0.8;
      this.say(v, 'fuel:short', other
        ? `We won't make it home. ${v.nearest.name} is ${milesText(distance(v.pos, v.nearest))}. ${this.turnText(track, bearing(v.pos, v.nearest))}.`
        : `Fuel is very low, ${kilos(v.fuelKg)}. Climb, throttle back and go straight home.`, 'urgent');
    } else if (v.fuelKg < need && homeM > 15_000) {
      if (goingHome) this.say(v, 'fuel:bingo', `Fuel is tight, ${kilos(v.fuelKg)}. Climb and throttle back.`);
      else this.say(v, 'fuel:bingo', `Bingo fuel, ${kilos(v.fuelKg)}. ${this.turnText(track, bearing(v.pos, v.home))}. Home is ${milesText(homeM)}.`, 'urgent');
    } else if (!goingHome && v.fuelKg < need + v.fuelCapacityKg * 0.1 && homeM > 15_000) {
      this.say(v, 'fuel:joker', `${kilos(v.fuelKg)} left. We must turn for home soon.`);
    }
  }

  private stores(v: NavigatorView): void {
    for (const kind of ['chaff', 'flare'] as const) {
      const name = kind === 'chaff' ? 'chaff' : 'flares';
      if (this.full[kind] < 4) continue;
      if (v.decoys[kind] === 0) {
        this.said.add(`low:${kind}`);
        this.say(v, `out:${kind}`, kind === 'chaff' ? "That's all the chaff gone." : "That's all the flares gone.");
      } else if (v.decoys[kind] <= this.full[kind] * 0.25) this.say(v, `low:${kind}`, `Only ${v.decoys[kind]} ${name} left.`);
    }
    if (this.hadWeapons && v.weaponsLeft === 0) this.say(v, 'weapons', "That's everything dropped. Guns only.");
  }

  private landing(v: NavigatorView, track: number): void {
    if (!v.gearDown) this.gearWasUp = true;
    const homeM = distance(v.pos, v.home);
    if (v.steer?.kind !== 'home' || homeM > 10 * NM_M) return;
    if (!v.gearDown && homeM > 4 * NM_M) {
      this.say(v, 'field', `Field is ${milesText(homeM)}, ${clockFromDeg(wrap(bearing(v.pos, v.home) - track) / DEG)}. Slow down for the gear.`);
    } else if (v.gearDown && this.gearWasUp && v.aglM < 900) this.say(v, 'greens', 'Three greens. Good to land.');
  }

  /** Trails in the sky give everybody away: ours, once a flight, and those of the enemy, once each. */
  private trails(v: NavigatorView, track: number): void {
    for (const t of v.trailsSeen ?? []) {
      if (v.trailsCalled?.has(t.id)) continue;
      const clock = clockFromDeg(wrap(bearing(v.pos, t) - track) / DEG);
      if (this.say(v, `trail:${t.id}`, `Contrail, ${clock}${t.high ? ' high' : ''}, ${milesText(distance(v.pos, t))}.`)) {
        // Aircraft that fly together are one call.
        for (const o of v.trailsSeen!) if (distance(o, t) < 8_000) {
          this.said.add(`trail:${o.id}`);
          v.trailsCalled?.add(o.id);
        }
        return;
      }
    }
    if (!v.trail || v.trail.show < 0.5) { this.trailSinceS = v.timeS; return; }
    if (v.timeS - this.trailSinceS < 8) return;
    this.say(v, 'trail:own', v.trail.belowFt === null ? "We're leaving a trail. They can see us for miles."
      : `We're leaving a trail. Go below ${(Math.floor(v.trail.belowFt / 500) * 500).toLocaleString('en-US')} feet to lose it.`);
  }

  private coast(v: NavigatorView): void {
    if (this.wasOverSea === null) this.wasOverSea = v.overSea;
    if (v.overSea === this.wasOverSea) { this.coastSinceS = v.timeS; return; }
    if (v.timeS - this.coastSinceS < 12) return;
    this.wasOverSea = v.overSea;
    if (v.timeS - this.lastCoastS < 300) return;
    this.lastCoastS = v.timeS;
    const text = this.callsign === 'RIO' ? (v.overSea ? 'Feet wet.' : 'Feet dry.') : v.overSea ? 'Coasting out.' : 'Coasting in.';
    this.say(v, `coast:${Math.round(v.timeS)}`, text);
  }
}
