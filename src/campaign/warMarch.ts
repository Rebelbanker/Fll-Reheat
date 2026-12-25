import { holdSpearheadAtBridges, natoStopPct } from './bridges';
import { sovietPace } from './daylight';
import { garrisonsAirfield } from './endings';
import {
  computeFrontAdvanceRate, isNatoInContactWithFront, liberateSovietAirfield, liveCount, routeProgressPctNear, spawnCapturedAirfieldFacilities,
} from './state';
import type { StoryEvaluationResult } from './storyEvents';
import { campaignTempoById } from './theater';
import { theaterPackById } from './theaterPacks';
import { routeLengthKm, type CampaignState, type GroundFormation, type GroundFront, type PersistentUnit } from './types';

// The war on the ground, one short step of the war clock at a time (ADR-066): sieges, the march of both sides, and the fighting where they meet.

type FrontId = GroundFront['id'];

/** Where a step writes down what happened. */
export interface WarNotes { events: string[]; impacts: string[]; stories?: StoryEvaluationResult[]; }

/** The rates in `computeFrontAdvanceRate` are for three hours of war. */
export const RATE_HOURS = 3;
const NATO_MARCH_KM = 42;
/** The least a NATO column gains in three hours once no Soviet column is left in front of it. */
const OPEN_ROAD_PCT = 6;
/** Fine enough that a five-minute step is not rounded away. */
export const fine = (pct: number): number => Math.round(pct * 1e4) / 1e4;
export const toMinute = (hours: number): number => Math.round(hours * 60) / 60;

/** Vehicles the column lost to the air in the last three hours; they slow it down. */
const shockKills = (c: CampaignState, id: FrontId): number => {
  const s = c.war?.shock?.[id];
  return s && c.elapsedHours < s.untilHour ? s.kills : 0;
};

function countSovietAirfieldGarrison(c: CampaignState, afId: string): number {
  const pack = theaterPackById(c.packId);
  return c.formations
    .filter((f) => garrisonsAirfield(f, afId, pack.airheadBase))
    .reduce((acc, f) => acc + liveCount(f.units), 0);
}

function checkNatoAirfieldLiberation(
  c: CampaignState,
  front: GroundFront,
  leadNato: GroundFormation | undefined,
  contactGapPct: number,
  events: string[],
  strategicImpacts: string[],
): boolean {
  const pack = theaterPackById(c.packId);
  const targetIds: ReadonlyArray<string> = front.id === 'north' ? [pack.siegeBase, pack.airheadBase] : [pack.beachheadBase];
  const candidates = c.airfields
    .filter((a) => a.owner === 'soviet' && targetIds.includes(a.id))
    .map((a) => ({ af: a, afPct: routeProgressPctNear(front.route, a.x, a.y) }))
    .sort((a, b) => b.afPct - a.afPct);

  const natoAtFrontPct = leadNato ? (leadNato.routeProgressPct ?? front.progressPct) : front.progressPct;
  for (const { af, afPct } of candidates) {
    if (front.progressPct > afPct + 2 || natoAtFrontPct > afPct + 4) continue;
    const garrisonUnits = countSovietAirfieldGarrison(c, af.id);
    if (garrisonUnits >= 2) {
      af.owner = 'contested';
      af.siegeHoursLeft = 3;
      af.siegeAttackerFront = front.id;
      af.siegeAttackerFaction = 'nato';
      front.progressPct = Math.max(front.progressPct, afPct);
      if (leadNato) {
        leadNato.routeProgressPct = Math.min(99.5, Math.max(front.progressPct + contactGapPct, afPct + contactGapPct));
      }
      events.push(
        `NATO LIBERATION SIEGE AT ${af.name.toUpperCase()} (${af.id})! Eastbound Marine column locked Soviet perimeter defenders in battle (~3h siege — fly CAS to clear garrison faster)!`,
      );
      strategicImpacts.push(`NATO Marines assaulting Soviet-held ${af.id} (3h liberation siege) — CAS/OCA strikes reopen the diversion strip faster.`);
      return true;
    }
    const libRes = liberateSovietAirfield(c, af, front.id);
    const evacNote = libRes.jetsEvacuated > 0 ? ` (${libRes.jetsEvacuated} forward Soviet jets knocked out/captured)` : '';
    events.push(`${af.name.toUpperCase()} (${af.id}) LIBERATED! Eastbound NATO Marines overran weakened Soviet defenders${evacNote} — ${af.id} is OPEN again as a friendly diversion runway!`);
    strategicImpacts.push(`${af.id} liberated immediately by NATO counter-offensive${evacNote} — diversion airfield reopened.`);
    return true;
  }
  return false;
}

/** Stop what cannot swim at the dropped bridges. `fromPct` gives the place of vehicles that were in the player's flight. */
export function holdAtBridges(c: CampaignState, front: GroundFront, prevPct: number, out: WarNotes, fromPct?: (u: PersistentUnit) => number | undefined): void {
  const before = new Set(c.formations.flatMap((f) => f.units.filter((u) => u.heldAtBridge && !u.destroyed).map((u) => u.uid)));
  const held = holdSpearheadAtBridges(c, front, (u) => fromPct?.(u) ?? prevPct);
  for (const x of held) {
    const units = c.formations.filter((f) => f.frontId === front.id).flatMap((f) => f.units).filter((u) => !u.destroyed && u.heldAtBridge === x.site.id);
    const newly = units.filter((u) => !before.has(u.uid)).length;
    if (newly > 0) {
      out.events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: ${newly} vehicle${newly === 1 ? '' : 's'} stopped at the dropped ${x.site.river} bridge (about ${Math.ceil(c.bridges![x.site.id]!.workLeftH)}h until engineers open it).`);
    }
  }
}

/** Fighting for an airfield goes on for `hours`. */
export function stepSieges(c: CampaignState, hours: number, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  const tp = campaignTempoById(c.campaignTempo);
  for (const af of c.airfields) {
    if (af.owner !== 'contested') continue;
    const frontId = af.siegeAttackerFront ?? (af.id === pack.beachheadBase ? 'south' : 'north');
    const attFaction = af.siegeAttackerFaction ?? 'soviet';

    if (attFaction === 'nato') {
      const natoCols = c.formations.filter((f) => f.faction === 'nato' && f.frontId === frontId && f.kind === 'armour-column');
      const natoLive = natoCols.reduce((acc, f) => acc + liveCount(f.units), 0);
      const frontObj = c.fronts.find((fr) => fr.id === frontId);
      if (natoLive === 0 || (frontObj?.natoStrength ?? 0) <= 0) {
        af.owner = 'soviet';
        af.siegeHoursLeft = null;
        af.siegeAttackerFront = null;
        af.siegeAttackerFaction = null;
        out.events.push(`LIBERATION ASSAULT REPULSED AT ${af.id}: NATO assault group broken — Soviet garrison holds ${af.name}!`);
        continue;
      }
      const garrisonUnits = countSovietAirfieldGarrison(c, af.id);
      af.siegeHoursLeft = toMinute(Math.max(0, (af.siegeHoursLeft ?? 0) - hours));
      if (garrisonUnits === 0 || af.siegeHoursLeft <= 0) {
        const libRes = liberateSovietAirfield(c, af, frontId);
        const evacNote = libRes.jetsEvacuated > 0 ? ` (${libRes.jetsEvacuated} forward Soviet aircraft knocked out/captured)` : '';
        out.events.push(`${af.name.toUpperCase()} (${af.id}) LIBERATED! Eastbound NATO Marines cleared the perimeter${evacNote} — ${af.id} is OPEN again as a friendly diversion runway!`);
        out.impacts.push(`${af.id} liberated by NATO forces${evacNote} — friendly diversion runway reopened & forward Soviet air staging pushed back!`);
      }
      continue;
    }

    const attCols = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === frontId && f.kind === 'armour-column');
    const attLive = attCols.reduce((acc, f) => acc + liveCount(f.units), 0);
    if (attLive === 0) {
      af.owner = 'nato';
      af.siegeHoursLeft = null;
      af.siegeAttackerFront = null;
      af.siegeAttackerFaction = null;
      out.events.push(`SIEGE LIFTED AT ${af.id}: Soviet spearhead shattered — NATO garrison retains ${af.name}!`);
      continue;
    }
    af.siegeHoursLeft = toMinute(Math.max(0, (af.siegeHoursLeft ?? 0) - hours));
    if (af.siegeHoursLeft <= 0) {
      af.siegeHoursLeft = null;
      af.siegeAttackerFront = null;
      af.siegeAttackerFaction = null;
      const defFm = c.formations.find((f) => f.id === `nato-sam-${af.id.toLowerCase()}`);
      if (defFm) for (const u of defFm.units) u.destroyed = true;
      spawnCapturedAirfieldFacilities(c, af, frontId, 'seized');
      af.stageNextHour = c.elapsedHours + Math.max(3, Math.round(6 * tp.sovietClockScale)); // Realistic ~6h airhead prep before tactical ops
      out.events.push(`${af.name.toUpperCase()} (${af.id}) CAPTURED! Soviet column cleared NATO defenders after siege — ${af.id} is NO LONGER a friendly diversion airfield (VTA airhead staging in ~6h)!`);
      out.impacts.push(`${af.id} fell to Soviet forces after siege — diversion closed & forward Soviet staging underway.`);
    }
  }
}

/**
 * Both sides drive for `hours`, which end at the campaign's clock. `share` is the part of a three-hour march in that time: 0 while the vehicles
 * are being driven one by one in the player's flight, so that they do not cover the same road twice.
 */
export function marchFronts(c: CampaignState, hours: number, share: number, out: WarNotes, fromPct?: (u: PersistentUnit) => number | undefined): void {
  const pack = theaterPackById(c.packId);
  const tp = campaignTempoById(c.campaignTempo);
  for (const front of c.fronts) {
    if (!front.active) continue;
    const prevPct = front.progressPct;
    const totalKm = Math.max(120, routeLengthKm(front.route));
    const natoCols = c.formations.filter((f) => f.faction === 'nato' && f.frontId === front.id && f.kind === 'armour-column' && liveCount(f.units) > 0);
    const leadNato = natoCols.find((f) => f.id === `nato-relief-${front.id}`) ?? natoCols[0];
    const w2Nato = natoCols.find((f) => f.id === `nato-relief-w2-${front.id}`);

    const rate = computeFrontAdvanceRate(c, front, shockKills(c, front.id), sovietPace(c, c.elapsedHours - hours, hours));
    const spearheadUnits = rate.spearheadUnits;
    const natoFromPct = leadNato?.routeProgressPct;
    const w2FromPct = w2Nato?.routeProgressPct;
    const natoMarchKm = NATO_MARCH_KM * share;
    const natoStepPct = (natoMarchKm / totalKm) * 100;
    const contactGapPct = (2.4 / totalKm) * 100;
    const natoBesieged = c.airfields.some(
      (a) => a.owner === 'contested' && a.siegeAttackerFront === front.id && (a.siegeAttackerFaction ?? 'soviet') === 'nato',
    );

    if (spearheadUnits > 0) {
      const counterPushing = rate.counterPushPct > 0 && !natoBesieged;
      if (counterPushing) {
        front.progressPct = fine(Math.max(0, front.progressPct - rate.counterPushExactPct * share));
        if (leadNato) leadNato.routeProgressPct = Math.min(99.5, front.progressPct + contactGapPct);
        checkNatoAirfieldLiberation(c, front, leadNato, contactGapPct, out.events, out.impacts);
      } else if (!natoBesieged) {
        const sovPushPct = rate.pushExactPct * share;
        const sTarget = fine(Math.min(100, front.progressPct + sovPushPct));
        // The city holds only while there is someone left to hold it.
        const cap = front.natoStrength > 0 ? 99 : 100;

        if (leadNato) {
          const curNatoPct = leadNato.routeProgressPct ?? Math.min(99.5, Math.max(98.5, front.progressPct + 0.6));
          const nTarget = Math.max(front.progressPct, curNatoPct - natoStepPct);
          if (nTarget <= sTarget + contactGapPct) {
            if (curNatoPct <= front.progressPct + contactGapPct + 1.5) {
              // Already locked in battle on Route 1
              front.progressPct = Math.min(cap, sTarget);
              leadNato.routeProgressPct = Math.min(99.5, front.progressPct + contactGapPct);
            } else {
              // Eastbound NATO & westbound Soviet columns collide along Route 1!
              const gap = Math.max(0, curNatoPct - front.progressPct - contactGapPct);
              const sovietPart = gap * (sovPushPct / Math.max(0.01, sovPushPct + natoStepPct));
              const meetPct = fine(front.progressPct + sovietPart);
              front.progressPct = Math.max(front.progressPct, Math.min(cap, meetPct));
              leadNato.routeProgressPct = Math.min(99.5, front.progressPct + contactGapPct);
            }
          } else {
            front.progressPct = sTarget;
            leadNato.routeProgressPct = fine(nTarget);
          }
        } else {
          front.progressPct = sTarget;
        }
      }

      if (!counterPushing) {
        holdAtBridges(c, front, prevPct, out, fromPct);
      }
      if (leadNato?.routeProgressPct !== undefined && natoFromPct !== undefined) {
        leadNato.routeProgressPct = natoStopPct(c, front.id, natoFromPct, leadNato.routeProgressPct);
      }

      if (w2Nato) {
        const leadPct = leadNato?.routeProgressPct ?? front.progressPct;
        const nextW2 = Math.max(leadPct + 0.3, (w2Nato.routeProgressPct ?? 98.5) - natoStepPct);
        w2Nato.routeProgressPct = natoStopPct(c, front.id, w2FromPct ?? 98.5, fine(nextW2));
        if (leadNato && w2Nato.routeProgressPct <= leadPct + 2.0) {
          for (const u of w2Nato.units) {
            if (!u.destroyed && !leadNato.units.some((lu) => lu.uid === u.uid)) leadNato.units.push(u);
          }
          const idx = c.formations.indexOf(w2Nato);
          if (idx >= 0) c.formations.splice(idx, 1);
          out.events.push(`REINFORCEMENTS LINKED UP (${front.id === 'north' ? 'North' : 'South'}): NATO 2nd Brigade echelon joined the main relief column along Route 1!`);
        }
      }

      const postContact = isNatoInContactWithFront(c, front);
      // Dynamic Airfield Siege & Capture along Northern Route: Akureyri (BIAR) or Kjeller (ENKJ)
      if (front.id === 'north' && !counterPushing && !natoBesieged) {
        const biar = c.airfields.find((a) => a.id === pack.siegeBase);
        if (biar && biar.owner === 'nato') {
          const biarPct = routeProgressPctNear(front.route, biar.x, biar.y);
          if (front.progressPct >= biarPct) {
            front.progressPct = biarPct;
            const biarDef = c.formations.find((f) => f.id === `nato-sam-${pack.siegeBase.toLowerCase()}`);
            const defLive = biarDef ? liveCount(biarDef.units) : 0;
            if (defLive > 0 || (postContact.inContact && front.natoStrength > 0)) {
              biar.owner = 'contested';
              biar.siegeHoursLeft = 3;
              biar.siegeAttackerFront = 'north';
              biar.siegeAttackerFaction = 'soviet';
              out.events.push(`${biar.name.toUpperCase()} (${biar.id}) UNDER SIEGE! NATO Rapier/VADS garrison is delaying the Soviet spearhead at the perimeter (~3h siege)!`);
            } else {
              spawnCapturedAirfieldFacilities(c, biar, 'north', 'seized');
              biar.stageNextHour = c.elapsedHours + Math.max(3, Math.round(6 * tp.sovietClockScale));
              out.events.push(`${biar.name.toUpperCase()} (${biar.id}) CAPTURED! Unopposed Soviet column overran ${biar.id} — no longer a friendly diversion airfield!`);
            }
          }
        }
      }
    } else if (front.natoStrength > 0) {
      if (!natoBesieged) {
        // Nobody left in front of them: NATO drives east.
        front.progressPct = fine(Math.max(0, front.progressPct - Math.max(OPEN_ROAD_PCT, rate.counterPushExactPct) * share));
        for (const nfm of natoCols) {
          const curPct = nfm.routeProgressPct ?? 98.5;
          nfm.routeProgressPct = natoStopPct(c, front.id, curPct, fine(Math.max(front.progressPct + 0.5, curPct - natoStepPct)));
        }
        checkNatoAirfieldLiberation(c, front, leadNato, contactGapPct, out.events, out.impacts);
      }
    }
  }
}

/** What three hours of fighting cost both sides wherever they are in contact. */
export function fightFronts(c: CampaignState, rng: { chance(p: number): boolean }, out: WarNotes): void {
  const pack = theaterPackById(c.packId);
  for (const front of c.fronts) {
    if (!front.active || front.natoStrength <= 0) continue;
    const rate = computeFrontAdvanceRate(c, front, shockKills(c, front.id));
    if (rate.spearheadUnits === 0 || !isNatoInContactWithFront(c, front).inContact) continue;
    const besieged = c.airfields.some((a) => a.owner === 'contested' && a.siegeAttackerFront === front.id && a.siegeAttackerFaction === 'nato');
    const countering = rate.counterPushPct > 0 && !besieged;
    const live = (faction: GroundFormation['faction']): PersistentUnit[] => c.formations
      .filter((f) => f.faction === faction && f.frontId === front.id && f.kind === 'armour-column').flatMap((f) => f.units).filter((u) => !u.destroyed);
    if (countering) {
      for (const u of live('soviet').slice(0, front.natoStrength >= 50 && rng.chance(0.45) ? 2 : 1)) u.destroyed = true;
    }
    const artyFactor = (rate.artilleryCount > 0 ? 0.28 : 0.14) * (countering ? 0.6 : 1);
    front.natoStrength = Math.max(0, front.natoStrength - Math.round(rate.spearheadUnits * artyFactor));
    if (front.natoStrength === 0) {
      for (const u of live('nato')) u.destroyed = true;
      out.events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: the NATO relief column is broken. Only air power is left between the Soviet spearhead and ${pack.capitalName}.`);
    }
  }
}
