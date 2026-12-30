import type { AircraftSpec } from '../aircraft';
import { estimateOptimalCruiseBurn } from '../engine';
import type { Vec3 } from '../vec';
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

function runwayMid(r: AiRunwayRef): { x: number; y: number } {
  const [e0, e1] = r.runway.ends;
  return { x: 0.5 * (e0.xM + e1.xM), y: 0.5 * (e0.yM + e1.yM) };
}

/** Estimate economical dry cruise fuel burn per metre (kg/m) from the live flight model's aero & engine solver. */
export function dryCruiseKgPerM(spec: AircraftSpec, totalMassKg: number, storesDragM2: number): number {
  const burn = estimateOptimalCruiseBurn(spec, totalMassKg, storesDragM2, 'high');
  return Math.max(0.0005, burn.kgPerM * 1.08); // includes ~8% climb/descent/maneuver allowance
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

  const home = friendly.find((r) => r.airfieldId === preferredAirfieldId) ?? friendly[0]!;
  const homeMid = runwayMid(home);
  const homeDistM = Math.hypot(homeMid.x - pos.x, homeMid.y - pos.y);
  const baseMassKg = spec.mass.emptyKg + spec.mass.crewKg + reserveKg;
  const kgPerM0 = dryCruiseKgPerM(spec, baseMassKg + cap * 0.15, storesDragM2);
  const midReturnFuelKg = Math.min(cap * 0.5, 0.5 * homeDistM * kgPerM0);
  const kgPerM = dryCruiseKgPerM(spec, baseMassKg + midReturnFuelKg, storesDragM2);
  const reqFor = (r: AiRunwayRef): number => {
    const m = runwayMid(r);
    return Math.hypot(m.x - pos.x, m.y - pos.y) * kgPerM + reserveKg;
  };

  let nearest: { r: AiRunwayRef; req: number } | null = null;
  for (const r of friendly) {
    const req = reqFor(r);
    if (!nearest || req < nearest.req) nearest = { r, req };
  }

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
