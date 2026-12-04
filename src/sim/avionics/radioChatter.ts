import type { Vec3 } from '../vec';
import type { WsoCallout } from './wso';

// Pure-sim 1986 Iceland Cold War ATC & Ambient NATO Tactical Radio Director (zero DOM / Three.js).
// Generates:
//  - Keflavík Tower / Approach ATC (departure clearance, GCA straight-in recovery, touchdown welcome) -> category: 'atc'
//  - Live event-driven NATO I-HAWK SAM & RAF Lightning F.6 escort tactical calls -> category: 'tactical'
//  - Occasional distant ambient GIUK/Keflavík background chatter (when not in immediate combat) -> category: 'chatter'
// All 'atc' and 'chatter' transmissions are cleanly suppressed when the pilot switches Voice Traffic to "Essential Only".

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
}

const NM_M = 1852;

function speakDigits(s: string): string {
  const w = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
  return s.split('').map((ch) => (ch >= '0' && ch <= '9' ? w[Number(ch)]! : ch)).join(' ');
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
  {
    callsign: 'DEVIL 1',
    matchPrefix: 'DEVIL',
    text: 'MAGIC 01, DEVIL 1 flight USMC Phantoms holding central corridor angels 19, fuel state 9 point 5.',
    spoken: 'Magic zero one, Devil one flight holding central corridor angels nineteen, fuel state nine point five.',
    hotOnly: true,
  },
];

export class RadioChatterDirector {
  private readonly queue: WsoCallout[] = [];
  private departureCleared = false;
  private approachCleared = false;
  private touchdownCalled = false;
  private prevAirborne = false;
  private maxDistFromHomeNm = 0;
  private nextAmbientAtS = 52;
  private ambientCursor = 0;
  private lastSamCallAtS = -30;

  reset(): void {
    this.queue.length = 0;
    this.departureCleared = false;
    this.approachCleared = false;
    this.touchdownCalled = false;
    this.prevAirborne = false;
    this.maxDistFromHomeNm = 0;
    this.nextAmbientAtS = 52;
    this.lastSamCallAtS = -30;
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

  step(inp: RadioChatterStepInput): void {
    if (inp.playerCrashed) return;

    const windDir = String(Math.round(((inp.windFromDeg % 360) + 360) % 360 / 10) * 10 || 360).padStart(3, '0');
    const windKt = Math.max(4, Math.round(inp.windKt));
    const rwy = inp.homeAirfield.runwayId ?? '29';

    // Track farthest distance flown from home base so outbound climbs never trigger an inbound Approach clearance
    const distHomeNm = Math.hypot(inp.playerPos.x - inp.homeAirfield.x, inp.playerPos.y - inp.homeAirfield.y) / NM_M;
    if (distHomeNm > this.maxDistFromHomeNm) this.maxDistFromHomeNm = distHomeNm;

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
        } else if (af.id === inp.homeAirfield.id && this.maxDistFromHomeNm < 22 && inp.timeS < 80) {
          continue;
        }
        this.approachCleared = true;
        this.queue.push({
          callsign: `${af.id} APP`,
          text: `${inp.playerCallsign}, radar contact ${Math.round(dNm)} NM — cleared straight-in ${af.name}, wind ${windDir} at ${windKt} kt, check gear down.`,
          spoken: `${inp.playerCallsign}, ${af.name} Approach, radar contact ${Math.round(dNm)} miles, cleared straight in, wind ${speakDigits(windDir)} at ${windKt}, check gear.`,
          priority: 'normal',
          category: 'atc',
        });
        break;
      }
    }

    // 3. Touchdown Welcome Back
    if (this.prevAirborne && inp.playerWeightOnWheels && !this.touchdownCalled && inp.timeS > 25) {
      this.touchdownCalled = true;
      this.queue.push({
        callsign: `${inp.homeAirfield.id} TWR`,
        text: `Welcome back ${inp.playerCallsign} — taxi to dispersal, armourers and fuel bowser standing by.`,
        spoken: `Welcome back ${inp.playerCallsign}, clear the active, armourers standing by.`,
        priority: 'normal',
        category: 'atc',
      });
    }
    this.prevAirborne = !inp.playerWeightOnWheels;

    // 4. Occasional Distant Ambient NATO Radio Chatter (only when airborne & not under combat stress!)
    if (!inp.playerWeightOnWheels && !inp.inCombat && inp.timeS >= this.nextAmbientAtS) {
      this.nextAmbientAtS = inp.timeS + 68 + (this.ambientCursor % 3) * 14;
      const playerCsUpper = inp.playerCallsign.trim().toUpperCase();
      for (let tries = 0; tries < AMBIENT_LINES.length; tries++) {
        const cand = AMBIENT_LINES[(this.ambientCursor + tries) % AMBIENT_LINES.length]!;
        if (cand.hotOnly && !inp.hostilitiesOpen) continue;
        // Never transmit ambient chatter using the player's own callsign (e.g. DEVIL 1 when player is flying F-4J!)
        if (cand.callsign.toUpperCase() === playerCsUpper) continue;
        // Require a real live friendly flight matching this callsign prefix to actually be airborne in the theater
        if (cand.matchPrefix) {
          const present = inp.friendlyCallsigns.some((cs) => cs.toUpperCase().startsWith(cand.matchPrefix!));
          if (!present) continue;
        }
        this.ambientCursor = (this.ambientCursor + tries + 1) % AMBIENT_LINES.length;
        this.queue.push({
          callsign: cand.callsign,
          text: cand.text,
          spoken: cand.spoken,
          priority: 'normal',
          category: 'chatter',
        });
        break;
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
