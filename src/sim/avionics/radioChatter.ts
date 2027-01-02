import { registeredAircraftSpec } from '../aircraftRegistry';
import type { Vec3 } from '../vec';
import { ICELAND_BULLSEYE, bearingDegFrom, cardinalTrack, natoReportingName } from './awacs';
import type { WsoCallout } from './wso';

// Pure-sim 1986 Iceland Cold War ATC & Live Event-Driven NATO Tactical Radio Director (zero DOM / Three.js).
// Generates:
//  - Keflavík / regional Tower & Approach ATC (departure, runway conflict, straight-in recovery, live AI ops) -> category: 'atc'
//  - Live event-driven NATO I-HAWK SAM, QRA scramble, VTA track & RAF escort calls -> category: 'tactical'
//  - Truthful theater radio traffic computed from live airborne ATO flights & Bullseye geometry -> category: 'chatter'
// All 'atc' and 'chatter' transmissions are cleanly suppressed when the pilot switches Voice Traffic to "Essential Only".

export interface LiveRadioFlightSnapshot {
  id: string;
  callsign: string;
  aircraftId: string;
  team: 'blue' | 'red';
  pos: Vec3;
  vel: Vec3;
  baseOpsPhase?: string;
  rtb?: boolean;
}

export interface LiveAtcRunwayStatus {
  airfieldId: string;
  occupantCallsign: string | null;
  phase: 'final' | 'runway' | null;
}

export interface RadioChatterStepInput {
  timeS: number;
  playerCallsign: string;
  playerPos: Vec3;
  /** Optional player velocity vector (m/s ENU) used to ensure Approach clearance only fires when closing inbound! */
  playerVel?: Vec3;
  playerSpeedMs: number;
  playerThrottle: number;
  playerWeightOnWheels: boolean;
  playerCrashed: boolean;
  hasBeenAirborne: boolean;
  /** True when RWR lock/launch or close bandits are active (holds ambient background chatter!). */
  inCombat: boolean;
  hostilitiesOpen: boolean;
  weatherLabel: string;
  windFromDeg: number;
  windKt: number;
  homeAirfield: { id: string; name: string; x: number; y: number; runwayId?: string };
  friendlyAirfields: ReadonlyArray<{ id: string; name: string; x: number; y: number }>;
  /** Live friendly NATO aircraft callsigns currently airborne in the theater. */
  friendlyCallsigns: ReadonlyArray<string>;
  /** Optional live flights (friendly + hostile) for truthful telemetry-driven radio transmissions. */
  liveFlights?: ReadonlyArray<LiveRadioFlightSnapshot>;
  /** Optional live runway occupancy at the player's home airfield for Approach conflict calls. */
  homeRunwayStatus?: LiveAtcRunwayStatus | null;
  /** True when E-3A MAGIC 01 is airborne; false falls back to LOKI ground GCI. */
  awacsActive?: boolean;
  /** Radio silence: news waits, unless somebody asks us for help. */
  silent?: boolean;
  /** Optional live QRA alert board states. */
  activeQraAlerts?: ReadonlyArray<{
    airfieldId: string;
    team: 'blue' | 'red';
    callsignPrefix: string;
    state: string;
    remainingS: number | null;
  }>;
}

const NM_M = 1852;
const FT_M = 0.3048;
/** Between two pieces of news about the war. */
const NEWS_GAP_S = 25;

function speakDigits(s: string): string {
  const w = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
  return s.split('').map((ch) => (ch >= '0' && ch <= '9' ? w[Number(ch)]! : ch)).join(' ');
}

function compassFromTo(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const deg = bearingDegFrom(from, to);
  return dirs[Math.round(deg / 45) % 8]!;
}

const AMBIENT_LINES: ReadonlyArray<{ callsign: string; matchPrefix?: string; text: string; spoken: string; hotOnly?: boolean }> = [
  {
    callsign: 'REACH 41',
    matchPrefix: 'REACH',
    text: 'Keflavík Approach, REACH 41 heavy C-141B, 18 miles west descending 4,000 with priority NATO munitions.',
    spoken: 'Keflavik Approach, Reach four one heavy, eighteen miles west descending four thousand with priority NATO munitions.',
  },
  {
    callsign: 'EAGLE 1',
    matchPrefix: 'EAGLE',
    text: 'MAGIC 01, EAGLE 1 flight 57th FIS on GIUK CAP station angels 25, picture clean west sector.',
    spoken: 'Magic zero one, Eagle one flight on CAP station angels twenty five, picture clean west sector.',
  },
  {
    callsign: 'TRIDENT 4',
    matchPrefix: 'TRIDENT',
    text: 'LOKI Control, TRIDENT 4 P-3C holding north of Denmark Strait, sonobuoy barrier active, surface contacts steady.',
    spoken: 'Loki Control, Trident four holding north of Denmark Strait, sonobuoy barrier active.',
  },
  {
    callsign: 'LIGHTNING 1',
    matchPrefix: 'LIGHTNING',
    text: 'LOKI, LIGHTNING 1 QRA has visual on Soviet Bear-Delta shadowing south of Reykjanes, maintaining escort.',
    spoken: 'Loki, Lightning one Q R A has visual on Bear Delta shadowing south of Reykjanes, maintaining escort.',
  },
  {
    callsign: 'ASCOT 07',
    matchPrefix: 'ASCOT',
    text: 'Keflavík Tower, ASCOT 07 RAF VC10 inbound from Brize Norton with aircrew replacements, request straight-in.',
    spoken: 'Keflavik Tower, Ascot zero seven inbound from Brize Norton with aircrew replacements, request straight in.',
    hotOnly: true,
  },
];

function angelsOf(zM: number): number {
  return Math.max(1, Math.round((Math.max(0, zM) * (1 / FT_M)) / 1000));
}

function buildLiveChatterCandidates(
  inp: RadioChatterStepInput,
  awacsCtrl: 'MAGIC 01' | 'LOKI',
): WsoCallout[] {
  const out: WsoCallout[] = [];
  const playerCsUpper = inp.playerCallsign.trim().toUpperCase();
  const flights = inp.liveFlights ?? [];
  const blueFlights = flights.filter((f) => f.team === 'blue');
  const redFlights = flights.filter((f) => f.team === 'red');

  for (const f of blueFlights) {
    const cs = f.callsign.split(' (')[0] ?? f.callsign;
    if (cs.trim().toUpperCase() === playerCsUpper) continue;
    const distHomeNm = Math.max(1, Math.round(Math.hypot(f.pos.x - inp.homeAirfield.x, f.pos.y - inp.homeAirfield.y) / NM_M));
    const dir = compassFromTo(inp.homeAirfield, f.pos);
    const altFt = Math.max(1000, Math.round((Math.max(0, f.pos.z) / FT_M) / 500) * 500);
    const ang = angelsOf(f.pos.z);

    const fCat = registeredAircraftSpec(f.aircraftId)?.role?.category;
    if (fCat === 'transport' || fCat === 'turboprop-transport') {
      if (f.baseOpsPhase === 'hold-short' || f.baseOpsPhase === 'turnaround') continue;
      const stage = f.baseOpsPhase === 'approach' || f.baseOpsPhase === 'final'
        ? `on approach ${inp.homeAirfield.name}`
        : f.baseOpsPhase === 'climbout'
          ? `climbing out of ${inp.homeAirfield.name} passing ${altFt} ft`
          : `${distHomeNm} NM ${dir} of ${inp.homeAirfield.name} at ${altFt} ft`;
      out.push({
        callsign: cs,
        text: `${inp.homeAirfield.id} Approach, ${cs} ${stage}.`,
        spoken: `${inp.homeAirfield.name} Approach, ${cs}, ${stage}.`,
        priority: 'normal',
        category: 'chatter',
      });
    } else if (fCat === 'fighter') {
      let nearestRed: LiveRadioFlightSnapshot | null = null;
      let nearestM = 80 * NM_M;
      for (const r of redFlights) {
        const d = Math.hypot(r.pos.x - f.pos.x, r.pos.y - f.pos.y);
        if (d < nearestM) {
          nearestM = d;
          nearestRed = r;
        }
      }
      const pic = nearestRed
        ? `contact ${natoReportingName(nearestRed.aircraftId, nearestRed.callsign)} ${Math.max(1, Math.round(nearestM / NM_M))} NM ${compassFromTo(f.pos, nearestRed.pos)}, angels ${angelsOf(nearestRed.pos.z)}`
        : 'picture clean';
      out.push({
        callsign: cs,
        text: `${awacsCtrl}, ${cs} on station angels ${ang}, ${pic}.`,
        spoken: `${awacsCtrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}, ${cs} on station angels ${ang}, ${pic}.`,
        priority: 'normal',
        category: 'chatter',
      });
    } else if (fCat === 'patrol') {
      out.push({
        callsign: cs,
        text: `${awacsCtrl}, ${cs} Orion patrol ${distHomeNm} NM ${dir} angels ${ang}, sonobuoy screen active.`,
        spoken: `${awacsCtrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}, ${cs} on maritime patrol ${distHomeNm} miles ${dir} angels ${ang}.`,
        priority: 'normal',
        category: 'chatter',
      });
    }
  }

  for (const r of redFlights) {
    const rCat = registeredAircraftSpec(r.aircraftId)?.role?.category;
    if (rCat !== 'transport' && rCat !== 'turboprop-transport' && rCat !== 'bomber' && rCat !== 'supersonic-bomber') continue;
    const brg = String(Math.round(bearingDegFrom(ICELAND_BULLSEYE, r.pos))).padStart(3, '0');
    const rng = Math.max(1, Math.round(Math.hypot(r.pos.x - ICELAND_BULLSEYE.x, r.pos.y - ICELAND_BULLSEYE.y) / NM_M));
    const ang = angelsOf(r.pos.z);
    const label = natoReportingName(r.aircraftId, r.callsign);
    const trk = cardinalTrack(r.vel.x, r.vel.y);
    out.push({
      callsign: awacsCtrl,
      text: `All players, ${awacsCtrl} track hostile ${label}, Bullseye ${brg} at ${rng} NM, angels ${ang}, tracking ${trk}.`,
      spoken: `${awacsCtrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}, hostile ${label}, Bullseye ${speakDigits(brg)} at ${rng} miles, angels ${ang}, tracking ${trk}.`,
      priority: 'normal',
      category: 'chatter',
    });
  }

  for (const q of inp.activeQraAlerts ?? []) {
    if (q.team === 'blue' && q.state === 'scrambling' && q.remainingS !== null) {
      out.push({
        callsign: `${q.airfieldId} TWR`,
        text: `${q.callsignPrefix} scrambling on alert — liftoff in ${Math.max(5, q.remainingS)} seconds.`,
        spoken: `${q.callsignPrefix} scrambling, liftoff in ${Math.max(5, q.remainingS)} seconds.`,
        priority: 'normal',
        category: 'chatter',
      });
    }
  }

  return out;
}

export class RadioChatterDirector {
  private readonly queue: WsoCallout[] = [];
  private readonly warNews: Array<{ text: string; big?: boolean; asksUs?: boolean }> = [];
  private asked: 'landing' | 'wind' | null = null;
  private nextNewsAtS = 0;
  private departureCleared = false;
  private approachCleared = false;
  private touchdownCalled = false;
  private prevAirborne = false;
  private maxDistFromHomeNm = 0;
  private nextAmbientAtS = 52;
  private ambientCursor = 0;
  private lastSamCallAtS = -30;
  private lastTrafficAtcS = -30;
  private readonly lastCallsignAtS = new Map<string, number>();
  private awacsCtrl: 'MAGIC 01' | 'LOKI' = 'MAGIC 01';

  reset(): void {
    this.queue.length = 0;
    this.warNews.length = 0;
    this.asked = null;
    this.nextNewsAtS = 0;
    this.departureCleared = false;
    this.approachCleared = false;
    this.touchdownCalled = false;
    this.prevAirborne = false;
    this.maxDistFromHomeNm = 0;
    this.nextAmbientAtS = 52;
    this.lastSamCallAtS = -30;
    this.lastTrafficAtcS = -30;
    this.lastCallsignAtS.clear();
    this.awacsCtrl = 'MAGIC 01';
  }

  private canEmitTraffic(callsign: string, timeS: number, urgent = false): boolean {
    if (!urgent && timeS - this.lastTrafficAtcS < 9) return false;
    const prev = this.lastCallsignAtS.get(callsign);
    if (prev !== undefined && timeS - prev < 16) return false;
    if (!urgent) this.lastTrafficAtcS = timeS;
    this.lastCallsignAtS.set(callsign, timeS);
    return true;
  }

  /** The pilot calls the tower. Answered at the next step. */
  askTower(what: 'landing' | 'wind'): void { this.asked = what; }

  /** What NATO has just heard of the war. Said one at a time, and small news waits until nobody is shooting. */
  hearWarNews(items: ReadonlyArray<{ text: string; big?: boolean; asksUs?: boolean }>): void {
    this.warNews.push(...items);
    this.warNews.sort((a, b) => Number(b.big ?? false) - Number(a.big ?? false));
    this.warNews.splice(6);
  }

  /** Called when a live Western NATO MIM-23 I-HAWK or Rapier battery engages a Soviet raider. */
  notifyNatoSamLaunch(timeS: number, systemName: string, airfieldHint = 'KEFLAVIK'): void {
    if (timeS - this.lastSamCallAtS < 18) return;
    this.lastSamCallAtS = timeS;
    const isHawk = systemName.toLowerCase().includes('hawk');
    const txt = isHawk
      ? `Birds away — ${systemName} engaging hostile aircraft approaching western sector!`
      : `Rapier missile away — engaging low-level bandit!`;
    this.queue.push({
      callsign: `${airfieldHint} SAM`,
      text: txt,
      spoken: `${airfieldHint} SAM, ${isHawk ? 'Birds away, Hawk battery engaging hostile aircraft!' : 'Rapier away, engaging low level bandit!'}`,
      priority: 'normal',
      category: 'tactical',
    });
  }

  /** Called when a live Western NATO SAM shoots down a Soviet raider. */
  notifyNatoSamHit(systemName: string, victimName: string, airfieldHint = 'KEFLAVIK'): void {
    this.queue.push({
      callsign: `${airfieldHint} SAM`,
      text: `Splash one hostile ${victimName} — ${systemName} direct hit!`,
      spoken: `${airfieldHint} SAM, splash one hostile ${victimName}!`,
      priority: 'normal',
      category: 'tactical',
    });
  }

  /** Called when a friendly RAF Lightning F.6 escort engages or splashes a Soviet fighter. */
  notifyEscortEvent(callsign: string, text: string, spoken?: string): void {
    this.queue.push({
      callsign,
      text,
      spoken: spoken ?? `${callsign}, ${text}`,
      priority: 'normal',
      category: 'tactical',
    });
  }

  /** Called when an AI flight receives takeoff clearance / begins its runway roll. */
  notifyAiTakeoff(
    timeS: number,
    ev: { name: string; team: 'blue' | 'red'; airfieldId: string; airfieldName: string; runwayId: string; isQra?: boolean; distToPlayerM?: number },
  ): void {
    const cs = ev.name.split(' (')[0] ?? ev.name;
    if (ev.team === 'blue') {
      if ((ev.distToPlayerM ?? 0) > 55 * NM_M) return;
      if (!this.canEmitTraffic(cs, timeS, Boolean(ev.isQra))) return;
      const note = ev.isQra ? 'scramble clearance approved, good hunting.' : 'winds steady, fly heading runway.';
      this.queue.push({
        callsign: `${ev.airfieldId} TWR`,
        text: `${cs}, cleared for takeoff Runway ${ev.runwayId}, ${note}`,
        spoken: `${cs}, ${ev.airfieldName} Tower, cleared for takeoff runway ${speakDigits(ev.runwayId)}, ${note}`,
        priority: 'normal',
        category: 'chatter',
      });
      return;
    }
    if ((ev.distToPlayerM ?? Infinity) >= 30_000 && !ev.isQra) return;
    if (!this.canEmitTraffic(cs, timeS, Boolean(ev.isQra))) return;
    const ctrl = this.awacsCtrl;
    this.queue.push({
      callsign: ctrl,
      text: `${ev.isQra ? 'Bandit QRA scramble' : 'Bandit liftoff'} off ${ev.airfieldId}: ${cs} airborne climbing!`,
      spoken: `${ctrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}, bandit liftoff off ${ev.airfieldId}, ${cs} airborne climbing.`,
      priority: 'normal',
      category: 'tactical',
    });
  }

  /** Called when an AI flight enters straight-in final, holds short, or executes a runway go-around. */
  notifyAiApproach(
    timeS: number,
    ev: { name: string; team: 'blue' | 'red'; airfieldId: string; airfieldName: string; runwayId: string; phase: 'final' | 'go-around' | 'hold-short'; distToPlayerM?: number },
  ): void {
    const cs = ev.name.split(' (')[0] ?? ev.name;
    if (ev.team === 'blue') {
      const limit = ev.phase === 'hold-short' ? 18 * NM_M : 40 * NM_M;
      if ((ev.distToPlayerM ?? 0) > limit) return;
      if (!this.canEmitTraffic(cs, timeS, ev.phase === 'go-around')) return;
      if (ev.phase === 'final') {
        this.queue.push({
          callsign: `${ev.airfieldId} APP`,
          text: `${cs}, cleared straight-in Runway ${ev.runwayId}.`,
          spoken: `${cs}, ${ev.airfieldName} Approach, cleared straight in runway ${speakDigits(ev.runwayId)}.`,
          priority: 'normal',
          category: 'chatter',
        });
      } else if (ev.phase === 'go-around') {
        this.queue.push({
          callsign: `${ev.airfieldId} TWR`,
          text: `${cs}, go around — active Runway ${ev.runwayId} occupied, climb runway heading.`,
          spoken: `${cs}, go around, active runway ${speakDigits(ev.runwayId)} occupied.`,
          priority: 'normal',
          category: 'chatter',
        });
      } else {
        this.queue.push({
          callsign: `${ev.airfieldId} TWR`,
          text: `${cs}, hold short Runway ${ev.runwayId}, traffic on the active.`,
          spoken: `${cs}, hold short runway ${speakDigits(ev.runwayId)}, traffic on the active.`,
          priority: 'normal',
          category: 'chatter',
        });
      }
      return;
    }
    if (ev.phase === 'final' && (ev.distToPlayerM ?? Infinity) < 35_000) {
      if (!this.canEmitTraffic(cs, timeS, false)) return;
      const ctrl = this.awacsCtrl;
      this.queue.push({
        callsign: ctrl,
        text: `VTA contact ${cs} on final approach into ${ev.airfieldId}.`,
        spoken: `${ctrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}, V T A contact ${cs} on final into ${ev.airfieldId}.`,
        priority: 'normal',
        category: 'tactical',
      });
    }
  }

  /** Called when an AI aircraft clears the runway safely after touchdown. */
  notifyAiLanded(
    timeS: number,
    ev: { name: string; team: 'blue' | 'red'; airfieldId: string; distToPlayerM?: number },
  ): void {
    if (ev.team !== 'blue' || (ev.distToPlayerM ?? 0) > 35 * NM_M) return;
    const cs = ev.name.split(' (')[0] ?? ev.name;
    if (!this.canEmitTraffic(cs, timeS, false)) return;
    this.queue.push({
      callsign: `${ev.airfieldId} TWR`,
      text: `${cs}, clear of the active at ${ev.airfieldId}, safe on deck.`,
      spoken: `${cs}, clear of the active at ${ev.airfieldId}, safe on deck.`,
      priority: 'normal',
      category: 'chatter',
    });
  }

  step(inp: RadioChatterStepInput): void {
    if (inp.playerCrashed) return;

    this.awacsCtrl = (inp.awacsActive ?? inp.friendlyCallsigns.some((cs) => cs.toUpperCase().startsWith('MAGIC')))
      ? 'MAGIC 01'
      : 'LOKI';

    const windDir = String(Math.round(((inp.windFromDeg % 360) + 360) % 360 / 10) * 10 || 360).padStart(3, '0');
    const windKt = Math.max(4, Math.round(inp.windKt));
    const rwy = inp.homeAirfield.runwayId ?? '29';

    // Track farthest distance flown from home base so outbound climbs never trigger an inbound Approach clearance
    const distHomeNm = Math.hypot(inp.playerPos.x - inp.homeAirfield.x, inp.playerPos.y - inp.homeAirfield.y) / NM_M;
    if (distHomeNm > this.maxDistFromHomeNm) this.maxDistFromHomeNm = distHomeNm;

    if (this.asked) {
      const near = inp.friendlyAirfields.reduce<{ id: string; name: string; nm: number } | null>((best, af) => {
        const nm = Math.hypot(af.x - inp.playerPos.x, af.y - inp.playerPos.y) / NM_M;
        return best && best.nm <= nm ? best : { id: af.id, name: af.name, nm };
      }, null) ?? { id: inp.homeAirfield.id, name: inp.homeAirfield.name, nm: distHomeNm };
      const home = near.id === inp.homeAirfield.id;
      const busy = home ? inp.homeRunwayStatus?.occupantCallsign?.split(' (')[0] : undefined;
      const wind = `wind ${windDir} at ${windKt} knots`;
      const text = this.asked === 'wind' ? `${near.name}, ${home ? `runway ${rwy}, ` : ''}${wind}.`
        : inp.playerWeightOnWheels ? `${inp.playerCallsign}, you are on the ground.`
          : near.nm > 40 ? `${inp.playerCallsign}, ${near.name} is ${Math.round(near.nm)} miles. Call again inside 40.`
            : `${inp.playerCallsign}, cleared to land, ${near.name}${home ? `, runway ${rwy}` : ''}, ${wind}. Check gear down.${busy ? ` ${busy} is ahead of you.` : ''}`;
      if (this.asked === 'landing' && near.nm <= 18) this.approachCleared = true;
      this.asked = null;
      this.queue.push({ callsign: `${near.id} TWR`, text, spoken: text.replace(windDir, speakDigits(windDir)).replace(`runway ${rwy}`, `runway ${speakDigits(rwy)}`), priority: 'normal', asked: true });
    }

    // 1. Airfield Tower Departure Clearance (when rolling on takeoff throttle)
    if (!this.departureCleared && inp.playerWeightOnWheels && !inp.hasBeenAirborne && inp.playerThrottle > 0.55 && inp.playerSpeedMs > 8) {
      this.departureCleared = true;
      const tailNote = inp.hostilitiesOpen ? 'Good hunting.' : 'Maintain Weapons Hold, safe flight.';
      this.queue.push({
        callsign: `${inp.homeAirfield.id} TWR`,
        text: `${inp.playerCallsign}, cleared for takeoff Runway ${rwy}, wind ${windDir} at ${windKt} kt (${inp.weatherLabel}). ${tailNote}`,
        spoken: `${inp.playerCallsign}, ${inp.homeAirfield.name} Tower, cleared for takeoff runway ${speakDigits(rwy)}, wind ${speakDigits(windDir)} at ${windKt}. ${tailNote}`,
        priority: 'normal',
        category: 'atc',
      });
    }

    // 2. Approach / GCA Clearance when returning inbound within 18 NM of a friendly NATO base after flying outbound
    if (!this.approachCleared && inp.hasBeenAirborne && !inp.playerWeightOnWheels && inp.timeS > 45) {
      for (const af of inp.friendlyAirfields) {
        const dx = af.x - inp.playerPos.x;
        const dy = af.y - inp.playerPos.y;
        const distM = Math.hypot(dx, dy);
        const dNm = distM / NM_M;
        if (dNm > 18 || dNm < 3.5) continue;
        // If velocity is supplied, require actually closing inbound toward the field (not climbing away on departure!)
        if (inp.playerVel && distM > 1) {
          const closingMs = (inp.playerVel.x * dx + inp.playerVel.y * dy) / distM;
          if (closingMs < 25) continue;
        }
        // Passing a field on the way out is not coming home.
        if (this.maxDistFromHomeNm < 22) continue;
        this.approachCleared = true;
        const occ = inp.homeRunwayStatus && inp.homeRunwayStatus.airfieldId === af.id && inp.homeRunwayStatus.occupantCallsign
          ? ` Traffic ${inp.homeRunwayStatus.occupantCallsign.split(' (')[0]} on ${inp.homeRunwayStatus.phase === 'final' ? 'short final' : 'the active runway'}.`
          : '';
        this.queue.push({
          callsign: `${af.id} APP`,
          text: `${inp.playerCallsign}, radar contact ${Math.round(dNm)} NM — cleared straight-in ${af.name}, wind ${windDir} at ${windKt} kt, check gear down.${occ}`,
          spoken: `${inp.playerCallsign}, ${af.name} Approach, radar contact ${Math.round(dNm)} miles, cleared straight in, wind ${speakDigits(windDir)} at ${windKt}, check gear.${occ}`,
          priority: 'normal',
          category: 'atc',
        });
        break;
      }
    }

    // 3. Touchdown Welcome Back
    if (this.prevAirborne && inp.playerWeightOnWheels && !this.touchdownCalled && inp.timeS > 25) {
      this.touchdownCalled = true;
      // The tower of the field he is on; nobody speaks up in the middle of nowhere.
      const at = [inp.homeAirfield, ...inp.friendlyAirfields].find((a) => Math.hypot(a.x - inp.playerPos.x, a.y - inp.playerPos.y) < 5000);
      if (at) this.queue.push({
        callsign: `${at.id} TWR`,
        text: `${at.id === inp.homeAirfield.id ? 'Welcome back' : `Welcome to ${at.name}`} ${inp.playerCallsign} — taxi to dispersal, armourers and fuel bowser standing by.`,
        spoken: `${at.id === inp.homeAirfield.id ? 'Welcome back' : `Welcome to ${at.name}`} ${inp.playerCallsign}, clear the active, armourers standing by.`,
        priority: 'normal',
        category: 'atc',
      });
    }
    this.prevAirborne = !inp.playerWeightOnWheels;

    const next = inp.silent ? this.warNews.findIndex((n) => n.asksUs) : 0;
    if (this.warNews.length > 0 && next >= 0 && inp.timeS >= this.nextNewsAtS && (this.warNews[next]!.big || !inp.inCombat)) {
      this.nextNewsAtS = inp.timeS + NEWS_GAP_S;
      this.nextAmbientAtS = Math.max(this.nextAmbientAtS, inp.timeS + NEWS_GAP_S);
      const { text, asksUs } = this.warNews.splice(next, 1)[0]!;
      this.queue.push({ callsign: this.awacsCtrl, text, spoken: `${this.awacsCtrl === 'MAGIC 01' ? 'Magic zero one' : 'Loki'}. ${text}`, priority: 'normal', category: 'tactical', ...(asksUs ? { breaksSilence: true } : {}) });
    }

    // 4. Live Theater Radio Traffic (truthful live-flight chatter when `liveFlights` is provided; legacy fallback otherwise)
    if (!inp.playerWeightOnWheels && !inp.inCombat && inp.timeS >= this.nextAmbientAtS) {
      this.nextAmbientAtS = inp.timeS + 68 + (this.ambientCursor % 3) * 14;
      if (inp.liveFlights && inp.liveFlights.length > 0) {
        const liveCands = buildLiveChatterCandidates(inp, this.awacsCtrl);
        if (liveCands.length > 0) {
          const picked = liveCands[this.ambientCursor % liveCands.length]!;
          this.ambientCursor += 1;
          this.queue.push(picked);
        }
      } else {
        const playerCsUpper = inp.playerCallsign.trim().toUpperCase();
        for (let tries = 0; tries < AMBIENT_LINES.length; tries++) {
          const cand = AMBIENT_LINES[(this.ambientCursor + tries) % AMBIENT_LINES.length]!;
          if (cand.hotOnly && !inp.hostilitiesOpen) continue;
          // Never transmit ambient chatter using the player's own callsign
          if (cand.callsign.toUpperCase() === playerCsUpper) continue;
          // Require a real live friendly flight matching this callsign prefix to actually be airborne in the theater
          if (cand.matchPrefix) {
            const present = inp.friendlyCallsigns.some((cs) => cs.toUpperCase().startsWith(cand.matchPrefix!));
            if (!present) continue;
          }
          this.ambientCursor = (this.ambientCursor + tries + 1) % AMBIENT_LINES.length;
          // With no AWACS up, the same calls go to the ground controller.
          const awacs = this.awacsCtrl === 'MAGIC 01';
          this.queue.push({
            callsign: cand.callsign,
            text: awacs ? cand.text : cand.text.replace('MAGIC 01', 'LOKI'),
            spoken: awacs ? cand.spoken : cand.spoken.replace('Magic zero one', 'Loki'),
            priority: 'normal',
            category: 'chatter',
          });
          break;
        }
      }
    }
  }

  drainCallouts(): WsoCallout[] {
    if (this.queue.length === 0) return [];
    const out = this.queue.slice();
    this.queue.length = 0;
    return out;
  }
}
