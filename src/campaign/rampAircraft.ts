import { runwayFrame, type GroundTarget, type GroundTargetType, type RunwaySpec } from '../sim';
import { StandPlan, bearingVector, halfSpanM, standSizeFor, type AirfieldStand } from '../world/airfieldLayout';
import type { ParkedRampAircraftEntry, TheaterAtoPlan } from './ato';
import { isClearOfAirfieldRunways } from './atmospherePlan';
import { ensureDryLandPosition, isFlatTestTerrain } from './placement';

// Soviet aircraft on the ground as real targets (ADR-081). Each takes a stand of its airfield; when those are full it stands in a second row or
// elsewhere on the ramp, and after that dispersed on level ground beside the runway.

export const PARKED_AIRCRAFT_GROUND_TYPE: Record<string, string> = {
  'mig-23mld': 'qra-mig23',
  'mig-29': 'qra-mig29',
  'su-27s': 'qra-su27',
  'mig-31': 'qra-mig31',
  'su-25': 'parked-su25',
  'mi-24v': 'parked-mi24v',
  'il-76md': 'parked-il76md',
  'an-22': 'parked-an22',
  'an-12': 'parked-an12',
  'mi-8': 'parked-mi8',
  'f-15c': 'qra-f15c',
  'f-5e': 'parked-f5e',
};

export interface RampField { id: string; runways: readonly RunwaySpec[]; stands?: readonly AirfieldStand[] }

export interface RampSite {
  types: ReadonlyArray<GroundTargetType>;
  groundAt: (x: number, y: number) => number;
  /** What lies there: 'building', a kind of paving, or null for open ground. */
  surfaceAt?: (x: number, y: number) => string | null;
  /** What stands there already. */
  taken?: ReadonlyArray<GroundTarget>;
  /** Burnt-out aircraft and vehicles of earlier flights (scars.ts). */
  wrecks?: ReadonlyArray<{ x: number; y: number }>;
}

/** Free places of one airfield, handed out one by one. */
export class RampPlaces {
  private readonly plan: StandPlan;

  constructor(private readonly field: RampField, private readonly site: RampSite) {
    this.plan = new StandPlan(field.stands ?? []);
    for (const w of site.wrecks ?? []) this.plan.occupy(w.x, w.y, 9);
    for (const g of site.taken ?? []) {
      if (g.type.kind === 'runway' || g.type.kind === 'marker') continue;
      this.plan.occupy(g.pos.x, g.pos.y, g.qraAircraftId ? halfSpanM(g.qraAircraftId) : Math.max(g.type.sizeM[0], g.type.sizeM[1]) / 2);
    }
  }

  next(aircraftId: string): { x: number; y: number; headingRad: number } {
    const stand = this.plan.take(aircraftId, standSizeFor(aircraftId));
    if (stand) return { x: stand.x, y: stand.y, headingRad: (stand.hdg * Math.PI) / 180 };
    const half = halfSpanM(aircraftId);
    const at = this.secondRow(half) ?? this.elsewhereOnApron(half) ?? this.besideRunway(half, 1.5) ?? this.besideRunway(half, 5) ?? this.anywhere();
    this.plan.occupy(at.x, at.y, half);
    return at;
  }

  /** On the ramp, in front of or behind the stands. */
  private secondRow(half: number): { x: number; y: number; headingRad: number } | null {
    const surfaceAt = this.site.surfaceAt;
    if (!surfaceAt) return null;
    const paved = (x: number, y: number): boolean => { const s = surfaceAt(x, y); return s !== null && s !== 'building'; };
    for (const back of [2, -2, 3.4, -3.4]) {
      for (const s of this.field.stands ?? []) {
        const [ux, uy] = bearingVector(s.hdg);
        const x = s.x - ux * back * Math.max(half, 13);
        const y = s.y - uy * back * Math.max(half, 13);
        const reach = half + 2;
        if (![[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]].every(([a, b]) => paved(x + ux * a! + uy * b!, y + uy * a! - ux * b!))) continue;
        if (this.plan.isFree(x, y, half) && isClearOfAirfieldRunways(this.field.runways, x, y, 60 + half)) return { x, y, headingRad: (s.hdg * Math.PI) / 180 };
      }
    }
    return null;
  }

  /** Any free paving near the stands, the nearest first. */
  private elsewhereOnApron(half: number): { x: number; y: number; headingRad: number } | null {
    const surfaceAt = this.site.surfaceAt;
    const stands = this.field.stands ?? [];
    if (!surfaceAt || stands.length === 0) return null;
    let best: { x: number; y: number; headingRad: number } | null = null;
    let bestD = Infinity;
    for (const s of stands) {
      for (let dx = -120; dx <= 120; dx += 10) {
        for (let dy = -120; dy <= 120; dy += 10) {
          const d = Math.hypot(dx, dy);
          const x = s.x + dx;
          const y = s.y + dy;
          if (d >= bestD || !this.plan.isFree(x, y, half) || !isClearOfAirfieldRunways(this.field.runways, x, y, 60 + half)) continue;
          let paved = true;
          for (let k = 0; k < 8 && paved; k++) {
            const on = surfaceAt(x + (half + 2) * Math.sin((k * Math.PI) / 4), y + (half + 2) * Math.cos((k * Math.PI) / 4));
            paved = on !== null && on !== 'building';
          }
          if (!paved) continue;
          best = { x, y, headingRad: (s.hdg * Math.PI) / 180 };
          bestD = d;
        }
      }
    }
    return best;
  }

  /** Dispersed on open ground along the runway, nearest the ramp first, nose to the runway. */
  private besideRunway(half: number, maxSlopeM: number): { x: number; y: number; headingRad: number } | null {
    const { groundAt, surfaceAt } = this.site;
    const primary = this.field.runways[0]!;
    const rw = runwayFrame(primary);
    const stands = this.field.stands ?? [];
    const mid = stands.length > 0
      ? { x: stands.reduce((a, s) => a + s.x, 0) / stands.length, y: stands.reduce((a, s) => a + s.y, 0) / stands.length }
      : { x: rw.x0 + (rw.ux * rw.length) / 2, y: rw.y0 + (rw.uy * rw.length) / 2 };
    const dry = isFlatTestTerrain(groundAt);
    let best: { x: number; y: number; headingRad: number } | null = null;
    let bestD = Infinity;
    for (const side of [-1, 1]) {
      for (const row of [100, 155, 210]) {
        const across = side * (primary.widthM / 2 + row + half);
        for (let along = 60; along < rw.length - 60; along += 12) {
          const x = rw.x0 + rw.ux * along - rw.uy * across;
          const y = rw.y0 + rw.uy * along + rw.ux * across;
          const d = Math.hypot(x - mid.x, y - mid.y);
          if (d >= bestD || !this.plan.isFree(x, y, half + 4) || !isClearOfAirfieldRunways(this.field.runways, x, y, 95)) continue;
          let lo = Infinity;
          let hi = -Infinity;
          let clear = true;
          for (let k = 0; k < 9 && clear; k++) {
            const r = k === 8 ? 0 : half + 5;
            const px = x + r * Math.sin((k * Math.PI) / 4);
            const py = y + r * Math.cos((k * Math.PI) / 4);
            if (surfaceAt?.(px, py)) clear = false;
            const h = groundAt(px, py);
            lo = Math.min(lo, h);
            hi = Math.max(hi, h);
          }
          if (!clear || hi - lo > maxSlopeM || (!dry && lo < 0.6)) continue;
          best = { x, y, headingRad: Math.atan2(rw.uy * side, -rw.ux * side) };
          bestD = d;
        }
      }
    }
    return best;
  }

  private anywhere(): { x: number; y: number; headingRad: number } {
    const rw = runwayFrame(this.field.runways[0]!);
    const p = ensureDryLandPosition(rw.x0 + (rw.ux * rw.length) / 2 + rw.uy * 158, rw.y0 + (rw.uy * rw.length) / 2 - rw.ux * 158, this.site.groundAt, { minElevationM: 0.6, maxSpreadM: 12 });
    return { x: p.x, y: p.y, headingRad: rw.heading };
  }
}

type Parked = Pick<ParkedRampAircraftEntry, 'uid' | 'airfieldId' | 'aircraftId' | 'aircraftLabel'> & { status?: string };

/** One parked aircraft as a target, or null for a type that has no ground target. */
export function parkedTarget(e: Parked, at: { x: number; y: number; headingRad: number }, site: Pick<RampSite, 'types' | 'groundAt'>): GroundTarget | null {
  const type = site.types.find((t) => t.id === PARKED_AIRCRAFT_GROUND_TYPE[e.aircraftId]);
  if (!type) return null;
  return {
    uid: e.uid,
    type: { ...type, faction: 'soviet', name: `${e.aircraftLabel} (${e.status ?? 'parked'})` },
    pos: { x: at.x, y: at.y, z: Math.max(0, site.groundAt(at.x, at.y)) },
    headingRad: at.headingRad,
    damage: 0,
    destroyed: false,
    qraAircraftId: e.aircraftId,
    qraAirfieldId: e.airfieldId,
  };
}

/** Every Soviet aircraft of the schedule that is on the ground and not on alert, on its airfield. */
export function spawnCampaignRampAircraft(
  ato: Pick<TheaterAtoPlan, 'sovietRampAircraft'>,
  fields: ReadonlyArray<RampField>,
  site: RampSite,
): GroundTarget[] {
  const places = new Map<string, RampPlaces>();
  const out: GroundTarget[] = [];
  // The big ones first: they need the big stands.
  const big = (e: Parked): number => halfSpanM(e.aircraftId);
  for (const e of [...ato.sovietRampAircraft].sort((a, b) => big(b) - big(a))) {
    const field = fields.find((f) => f.id === e.airfieldId);
    if (!field?.runways[0] || !PARKED_AIRCRAFT_GROUND_TYPE[e.aircraftId]) continue;
    let p = places.get(field.id);
    if (!p) places.set(field.id, (p = new RampPlaces(field, site)));
    const t = parkedTarget(e, p.next(e.aircraftId), site);
    if (t) out.push(t);
  }
  return out;
}
