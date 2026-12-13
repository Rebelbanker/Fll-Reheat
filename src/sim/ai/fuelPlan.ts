import type { AircraftSpec } from '../aircraft';
import { lookup } from '../tables';
import { G0, type Vec3 } from '../vec';
import type { AiRunwayRef } from './runwayOps';

export interface BingoJokerEstimate {
  bingoKg: number;
  jokerKg: number;
  home: AiRunwayRef | null;
  diversion: AiRunwayRef | null;
  targetField: AiRunwayRef | null;
  mustDivert: boolean;
  homeReqKg: number;
  targetReqKg: number;
}

const CRUISE_SPEED_MS = 255;
const CRUISE_MACH = 0.85;
const CRUISE_RHO = 0.59; // ~7,000 m FL230 economical dry cruise

function runwayMid(r: AiRunwayRef): { x: number; y: number } {
  const [e0, e1] = r.runway.ends;
  return { x: 0.5 * (e0.xM + e1.xM), y: 0.5 * (e0.yM + e1.yM) };
}

/** Estimate economical dry cruise fuel burn per metre (kg/m) from real aircraft aero & TSFC tables. */
export function dryCruiseKgPerM(spec: AircraftSpec, totalMassKg: number, storesDragM2: number): number {
  const area = Math.max(8, spec.geometry.wingAreaM2);
  const qS = 0.5 * CRUISE_RHO * CRUISE_SPEED_MS * CRUISE_SPEED_MS * area;
  const cd0 = lookup(spec.aero.cd0, CRUISE_MACH) + Math.max(0, storesDragM2) / area;
  const k = lookup(spec.aero.inducedK, CRUISE_MACH);
  const cl = (Math.max(4_000, totalMassKg) * G0) / Math.max(1, qS);
  const dragN = qS * (cd0 + k * cl * cl);
  const sfc = spec.propulsion.sfcDry * lookup(spec.propulsion.sfcMachFactor, CRUISE_MACH);
  const kgPerS = dragN * sfc * 1.12; // includes ~12% descent/maneuver allowance
  return Math.max(0.004, kgPerS / CRUISE_SPEED_MS);
}

/**
 * Compute distance-based Joker & Bingo fuel thresholds against all operational friendly runways,
 * automatically recommending the nearest reachable diversion airfield when home plate is out of range (Stage 4).
 */
export function computeBingoJokerKg(
  spec: AircraftSpec,
  pos: Vec3,
  fuelKg: number,
  maxFuelKg: number,
  storesDragM2: number,
  runways: ReadonlyArray<AiRunwayRef>,
  preferredAirfieldId = 'BIKF',
): BingoJokerEstimate {
  const cap = Math.max(spec.mass.fuelCapacityKg, maxFuelKg);
  const reserveKg = Math.max(450, cap * 0.065);
  const friendly = runways.filter((r) => r.operational && r.faction === 'nato');
  if (friendly.length === 0) {
    const fallbackBingo = cap * 0.18;
    return {
      bingoKg: fallbackBingo,
      jokerKg: Math.min(cap * 0.85, fallbackBingo * 1.25),
      home: null,
      diversion: null,
      targetField: null,
      mustDivert: false,
      homeReqKg: fallbackBingo,
      targetReqKg: fallbackBingo,
    };
  }

  const totalMassKg = spec.mass.emptyKg + spec.mass.crewKg + Math.max(0, fuelKg);
  const kgPerM = dryCruiseKgPerM(spec, totalMassKg, storesDragM2);
  const reqFor = (r: AiRunwayRef): number => {
    const m = runwayMid(r);
    return Math.hypot(m.x - pos.x, m.y - pos.y) * kgPerM + reserveKg;
  };

  let nearest: { r: AiRunwayRef; req: number } | null = null;
  for (const r of friendly) {
    const req = reqFor(r);
    if (!nearest || req < nearest.req) nearest = { r, req };
  }

  const home = friendly.find((r) => r.airfieldId === preferredAirfieldId) ?? nearest!.r;
  const homeReqKg = reqFor(home);
  const altDiv = nearest && nearest.r.airfieldId !== home.airfieldId && nearest.req < homeReqKg ? nearest : null;

  // Divert whenever fuel drops below what is needed to make home plate safely and a closer operational field exists.
  const mustDivert = Boolean(altDiv && fuelKg < homeReqKg * 1.02);
  const targetField = mustDivert && altDiv ? altDiv.r : home;
  const targetReqKg = mustDivert && altDiv ? altDiv.req : homeReqKg;
  const bingoKg = homeReqKg;
  const jokerKg = Math.min(cap * 0.88, Math.max(reserveKg * 1.4, bingoKg * 1.25));

  return {
    bingoKg,
    jokerKg,
    home,
    diversion: altDiv ? altDiv.r : null,
    targetField,
    mustDivert,
    homeReqKg,
    targetReqKg,
  };
}
