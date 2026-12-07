import type { AircraftSpec } from '../sim/aircraft';
import type { WeaponSpec } from '../sim/weapons';
import { loadoutEffect, resolveLoadout, storesEffect } from '../sim/weapons';

export type CustomStoreList = ReadonlyArray<{ station: string; weapon: string; count?: number }>;

// Unrefueled Mission Fuel & Combat-Radius Planner (pure TypeScript — zero DOM/Three.js).
// No air-to-air tankers are modeled in this campaign: every sortie must be flown strictly on
// onboard fuel. TSR-2 variants automatically fit their historical internal bomb-bay auxiliary
// fuel tank (+2,200 kg) when flying with an empty bomb bay (e.g. Recon, Sea Eagle, ALARM, LGB).
// F-4J Phantom II carries 6,060 kg internal fuel with no bomb bay (~315-345 NM combat radius)
// and therefore CANNOT fly the Turn 1 200 NM offshore fleet overflight (~430 NM one-way) without
// risking flameout or diverting to an eastern airfield.

export type FuelVerdict = 'ok' | 'tight' | 'insufficient';

export interface MissionFuelRequest {
  kind: string;
  homeX: number;
  homeY: number;
  ipX: number;
  ipY: number;
  targetX: number;
  targetY: number;
  transitAltFt: number;
  /** True for one-way evacuation/ferry legs (e.g. Keflavik west to Greenland). */
  oneWay?: boolean;
  /** Optional custom pilot-edited flight plan waypoints (overrides straight Home->IP->Target->Home calculation). */
  routeWaypoints?: ReadonlyArray<{ x: number; y: number; altitudeFt: number; kind: string }>;
}

export interface FriendlyDivertCandidate {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface MissionFuelPlan {
  aircraftId: string;
  aircraftName: string;
  loadoutId: string;
  verdict: FuelVerdict;
  /** One-way straight/routed distance from home base to target (NM). */
  oneWayNm: number;
  /** Total planned flight distance (NM) — round-trip for combat/recon, one-way for evacuation. */
  totalDistNm: number;
  /** Base internal tank capacity (kg). */
  baseFuelKg: number;
  /** Internal bomb-bay auxiliary fuel tank fitted when TSR-2 bay is empty (kg). */
  bayAuxFuelKg: number;
  /** Total onboard fuel available at brake release (kg). */
  availableFuelKg: number;
  /** Outbound cruise + low-level ingress burn (kg). */
  outboundFuelKg: number;
  /** Combat / overflight / loiter fuel allowance (kg). */
  combatFuelKg: number;
  /** Return cruise burn back to home airfield (kg; 0 for one-way evacuation). */
  returnFuelKg: number;
  /** Mandatory 12% approach / weather / diversion reserve (kg). */
  reserveFuelKg: number;
  /** Total fuel needed including reserve (kg). */
  requiredFuelKg: number;
  /** Surplus (>0) or shortfall (<0) vs. requiredFuelKg (including reserve). */
  marginKg: number;
  /** Estimated fuel remaining on touchdown at home base (kg, can be negative if aircraft runs dry!). */
  fuelAtHomeKg: number;
  /** Estimated operational Hi-Lo-Hi combat radius (NM) for this aircraft & loadout. */
  combatRadiusNm: number;
  /** Average high-altitude cruise burn rate (kg/NM) for honest Shift+N transit skip. */
  cruiseKgPerNm: number;
  /** Nearest NATO-held diversion airfield closer to the target than home base, if any. */
  divertNote: string | null;
  /** Concise single-line badge label for cards. */
  badgeText: string;
  /** Clear operational explanation or warning shown on Command Screen and Mission Briefing. */
  headline: string;
  detail: string;
}

const NM_M = 1852;
const TSR2_BAY_AUX_FUEL_KG = 2200;

/** True if the aircraft has bomb-bay stations and the chosen loadout (or custom store list) leaves all of them unoccupied. */
export function hasEmptyBombBay(spec: AircraftSpec, loadoutId: string, customStores?: CustomStoreList): boolean {
  const bayIds = new Set((spec.stations ?? []).filter((s) => s.kind === 'bay').map((s) => s.id));
  if (bayIds.size === 0) return false;
  if (customStores) {
    return !customStores.some((st) => bayIds.has(st.station));
  }
  const lo = (spec.loadouts ?? []).find((l) => l.id === loadoutId);
  if (!lo) return true;
  return !lo.stores.some((st) => bayIds.has(st.station));
}

/** Total onboard fuel capacity (kg) for an aircraft + loadout (TSR-2 fits internal bay aux tank when bay is empty). */
export function missionFuelCapacityKg(
  spec: AircraftSpec,
  loadoutId: string,
  customStores?: CustomStoreList,
): { baseFuelKg: number; bayAuxFuelKg: number; totalFuelKg: number } {
  const baseFuelKg = spec.mass.fuelCapacityKg;
  const bayAuxFuelKg = spec.id === 'tsr2' && hasEmptyBombBay(spec, loadoutId, customStores)
    ? TSR2_BAY_AUX_FUEL_KG
    : 0;
  return { baseFuelKg, bayAuxFuelKg, totalFuelKg: baseFuelKg + bayAuxFuelKg };
}

/**
 * Compute realistic unrefueled high-altitude cruise burn (kg/NM) and low-level burn (kg/NM)
 * for an aircraft & loadout from its real AircraftSpec mass, drag, wing area, and SFC.
 *
 * Calibrated to historical 1986 Cold War Hi-Lo-Hi performance with no tankers:
 *   - BAC TSR-2 GR.2 / GR.3A: ~570-630 NM combat radius (empty bay aux tank) / ~460-510 NM (full bay)
 *   - F-4J Phantom II: ~315-345 NM combat radius (clean/CAP) / ~255-285 NM (heavy external bombs)
 */
export function estimateFuelBurnRates(
  spec: AircraftSpec,
  loadoutId: string,
  weapons: ReadonlyMap<string, WeaponSpec>,
  customStores?: CustomStoreList,
): { cruiseKgPerNm: number; lowLevelKgPerNm: number; extraMassKg: number; extraDragM2: number } {
  const effect = customStores
    ? storesEffect(resolveLoadout({ id: 'custom', name: 'Custom', blurb: '', stores: [...customStores] }, spec.stations ?? [], weapons))
    : loadoutEffect(spec, loadoutId, weapons).effect;
  const { totalFuelKg } = missionFuelCapacityKg(spec, loadoutId, customStores);

  // Representative mid-cruise weight & aerodynamic drag drag-rise from external stores
  const midMassKg = spec.mass.emptyKg + spec.mass.crewKg + effect.massKg + totalFuelKg * 0.52;
  const sWing = Math.max(15, spec.geometry.wingAreaM2);
  const storeCd0 = effect.dragAreaM2 / sWing;

  // Base subsonic cruise L/D from aircraft zero-lift drag & induced factor, adjusted for real
  // high-altitude Olympus long-range cruise vs. thirsty J79 turbojet fighter cruise.
  const baseCd0 = spec.aero.cd0.find(([m]) => m >= 0.7)?.[1] ?? spec.aero.cd0[0]?.[1] ?? 0.02;
  const kInd = spec.aero.inducedK.find(([m]) => m >= 0.7)?.[1] ?? spec.aero.inducedK[0]?.[1] ?? 0.27;
  const effCd0 = baseCd0 + storeCd0 * 1.15;
  const rawLD = 1 / (2 * Math.sqrt(Math.max(0.002, effCd0 * kInd)));

  // TSR-2 was purpose-built for long-range high-altitude cruise (Olympus 22R variable-intake efficiency);
  // F-4J J79s suffer higher installed cruise SFC & trim drag on internal fuel only.
  const isTsr2 = spec.id === 'tsr2';
  const cruiseEfficiency = isTsr2 ? 1.48 : 0.86;
  const cruiseLD = rawLD * cruiseEfficiency;
  const cruiseSpeedMs = isTsr2 ? 268 : 242; // M0.90 vs M0.81 high-altitude cruise

  const thrustN = (midMassKg * 9.80665) / Math.max(3.2, cruiseLD);
  const kgPerSec = thrustN * spec.propulsion.sfcDry * 1.04;
  const cruiseKgPerNm = kgPerSec * (NM_M / cruiseSpeedMs);
  const lowLevelKgPerNm = cruiseKgPerNm * (isTsr2 ? 1.42 : 1.55);

  return {
    cruiseKgPerNm,
    lowLevelKgPerNm,
    extraMassKg: effect.massKg,
    extraDragM2: effect.dragAreaM2,
  };
}

/**
 * Evaluate whether `spec` with `loadoutId` has sufficient onboard fuel (no tankers!) to fly `mission`.
 */
export function evaluateMissionFuel(
  spec: AircraftSpec,
  loadoutId: string,
  weapons: ReadonlyMap<string, WeaponSpec>,
  mission: MissionFuelRequest,
  friendlyAirfields: readonly FriendlyDivertCandidate[] = [],
  customStores?: CustomStoreList,
): MissionFuelPlan {
  const { baseFuelKg, bayAuxFuelKg, totalFuelKg } = missionFuelCapacityKg(spec, loadoutId, customStores);
  const { cruiseKgPerNm, lowLevelKgPerNm } = estimateFuelBurnRates(spec, loadoutId, weapons, customStores);

  const isEvac = Boolean(mission.oneWay) || mission.kind === 'EVACUATION';
  const toIpNm = Math.hypot(mission.ipX - mission.homeX, mission.ipY - mission.homeY) / NM_M;
  const ipToTgtNm = Math.hypot(mission.targetX - mission.ipX, mission.targetY - mission.ipY) / NM_M;
  const directHomeTgtNm = Math.hypot(mission.targetX - mission.homeX, mission.targetY - mission.homeY) / NM_M;

  let oneWayNm: number;
  let totalDistNm: number;
  let hiOutboundNm: number;
  let lowIngressNm: number;
  let hiReturnNm: number;
  let lowReturnNm: number;

  if (!isEvac && mission.routeWaypoints && mission.routeWaypoints.length >= 2) {
    const wps = mission.routeWaypoints;
    const tgtIdx = wps.findIndex((w) => w.kind === 'target');
    let outHi = 0;
    let outLo = 0;
    let retHi = 0;
    let retLo = 0;
    for (let i = 1; i < wps.length; i++) {
      const prev = wps[i - 1]!;
      const cur = wps[i]!;
      const legNm = Math.hypot(cur.x - prev.x, cur.y - prev.y) / NM_M;
      // DEP->IP direct transit cruises at altitude and descends into the IP; IP->TGT uses attack alt; custom steer/egress legs use their planned altitude.
      const legAltFt = cur.kind === 'ip' && prev.kind === 'home'
        ? Math.max(mission.transitAltFt, 10000)
        : cur.kind === 'rtb'
          ? (prev.kind === 'egress' ? prev.altitudeFt : Math.max(mission.transitAltFt, 10000))
          : cur.altitudeFt;
      const isLow = legAltFt > 0 && legAltFt <= 2500;
      const isOut = tgtIdx < 0 || i <= tgtIdx;
      if (isOut) {
        if (isLow) outLo += legNm; else outHi += legNm;
      } else {
        if (isLow) retLo += legNm; else retHi += legNm;
      }
    }
    oneWayNm = Math.max(1, outHi + outLo);
    hiOutboundNm = outHi;
    lowIngressNm = outLo;
    hiReturnNm = retHi;
    lowReturnNm = retLo;
    totalDistNm = outHi + outLo + retHi + retLo;
  } else {
    // For Greenland evacuation: ~420 NM one-way ferry to Kulusuk / East Greenland (user flies takeoff + turn west to sea)
    oneWayNm = isEvac ? 420 : Math.max(directHomeTgtNm, toIpNm + ipToTgtNm);
    totalDistNm = isEvac ? oneWayNm : oneWayNm * 2;
    lowIngressNm = isEvac || mission.kind === 'FIGHTER-SWEEP' ? 0 : mission.kind === 'RECON' ? Math.min(20, ipToTgtNm) : Math.min(35, ipToTgtNm);
    hiOutboundNm = Math.max(0, oneWayNm - lowIngressNm);
    hiReturnNm = isEvac ? 0 : oneWayNm;
    lowReturnNm = 0;
  }

  // Takeoff & climb fuel allowance (~4.5% of capacity)
  const climbFuelKg = Math.round(totalFuelKg * 0.045);

  const outboundFuelKg = Math.round(climbFuelKg + hiOutboundNm * cruiseKgPerNm + lowIngressNm * lowLevelKgPerNm);

  // On-station combat / overflight / evasion allowance (higher on weapons-free combat sorties)
  const combatMinutes = isEvac ? 0 : mission.kind === 'RECON' ? 4.5 : 8.5;
  const combatFuelKg = Math.round((combatMinutes / 60) * 480 * lowLevelKgPerNm * (mission.kind === 'RECON' ? 0.55 : 0.72));

  // Return leg (lighter aircraft after weapons/fuel burn → ~90% of outbound cruise rate)
  const returnFuelKg = isEvac ? 0 : Math.round((hiReturnNm * cruiseKgPerNm + lowReturnNm * lowLevelKgPerNm) * 0.90);

  // Mandatory 12% approach / weather / diversion reserve
  const reserveFuelKg = Math.round(totalFuelKg * 0.12);

  const missionBurnKg = outboundFuelKg + combatFuelKg + returnFuelKg;
  const requiredFuelKg = missionBurnKg + reserveFuelKg;
  const marginKg = Math.round(totalFuelKg - requiredFuelKg);
  const fuelAtHomeKg = Math.round(totalFuelKg - missionBurnKg);

  // Operational combat radius (NM) with reserve & standard mission combat allowance
  const usableForLegsKg = Math.max(0, totalFuelKg - climbFuelKg - combatFuelKg - reserveFuelKg);
  const combatRadiusNm = Math.max(40, Math.round(usableForLegsKg / (cruiseKgPerNm * 1.94)));

  let verdict: FuelVerdict;
  if (fuelAtHomeKg < Math.round(totalFuelKg * 0.04) || marginKg < -250) {
    verdict = 'insufficient';
  } else if (marginKg < Math.round(totalFuelKg * 0.08)) {
    verdict = 'tight';
  } else {
    verdict = 'ok';
  }

  // Find nearest NATO-held diversion airfield closer to target than home base (helpful when fuel is tight/short)
  let divertNote: string | null = null;
  if (!isEvac && friendlyAirfields.length > 0) {
    let bestAf: FriendlyDivertCandidate | null = null;
    let bestDistNm = directHomeTgtNm - 35;
    for (const af of friendlyAirfields) {
      if (Math.hypot(af.x - mission.homeX, af.y - mission.homeY) < 8000) continue;
      const dNm = Math.hypot(mission.targetX - af.x, mission.targetY - af.y) / NM_M;
      if (dNm < bestDistNm) {
        bestDistNm = dNm;
        bestAf = af;
      }
    }
    if (bestAf) {
      divertNote = `Nearest NATO divert from target: ${bestAf.name} (${bestAf.id}, ${Math.round(bestDistNm)} NM from target).`;
    }
  }

  const bayTag = bayAuxFuelKg > 0 ? ` (incl. +${bayAuxFuelKg.toLocaleString('en-US')} kg bay aux tank)` : '';
  const roundedOneWay = Math.round(oneWayNm);
  const roundedTotal = Math.round(totalDistNm);

  let badgeText: string;
  let headline: string;
  let detail: string;

  if (verdict === 'insufficient') {
    const shortKg = Math.abs(marginKg);
    badgeText = `INSUFFICIENT FUEL (${combatRadiusNm} NM radius)`;
    headline = `FUEL WARNING: ${spec.name} does NOT have sufficient fuel for this ${roundedOneWay} NM mission!`;
    detail = `Round-trip requires ~${requiredFuelKg.toLocaleString('en-US')} kg (incl. reserve) over ${roundedTotal} NM with no tanker support; ${spec.name} holds only ${totalFuelKg.toLocaleString('en-US')} kg (~${combatRadiusNm} NM combat radius, short by ~${shortKg.toLocaleString('en-US')} kg). Switch to a BAC TSR-2 or prepare to abort / divert to a friendly airfield!${divertNote ? ` ${divertNote}` : ''}`;
  } else if (verdict === 'tight') {
    badgeText = `TIGHT FUEL (${combatRadiusNm} NM radius)`;
    headline = `MARGINAL FUEL: ${spec.name} is near bingo limit for this ${roundedOneWay} NM sortie.`;
    detail = `Onboard fuel ${totalFuelKg.toLocaleString('en-US')} kg${bayTag} vs. ~${missionBurnKg.toLocaleString('en-US')} kg burn (~${Math.max(0, fuelAtHomeKg).toLocaleString('en-US')} kg left on RTB). Minimize afterburner and watch bingo fuel — no air-to-air tankers are available.${divertNote ? ` ${divertNote}` : ''}`;
  } else {
    badgeText = `FUEL OK (${combatRadiusNm} NM radius)`;
    headline = isEvac
      ? `FERRY FUEL OK: ${spec.name} has sufficient one-way fuel to reach Greenland (${roundedOneWay} NM).`
      : `FUEL SUFFICIENT: ${spec.name} comfortably covers this ${roundedOneWay} NM mission (${roundedTotal} NM round-trip).`;
    detail = `Onboard fuel ${totalFuelKg.toLocaleString('en-US')} kg${bayTag} · est. burn ${missionBurnKg.toLocaleString('en-US')} kg · est. ${fuelAtHomeKg.toLocaleString('en-US')} kg remaining at recovery (combat radius ~${combatRadiusNm} NM, no tankers).`;
  }

  return {
    aircraftId: spec.id,
    aircraftName: spec.name,
    loadoutId,
    verdict,
    oneWayNm: roundedOneWay,
    totalDistNm: roundedTotal,
    baseFuelKg,
    bayAuxFuelKg,
    availableFuelKg: totalFuelKg,
    outboundFuelKg,
    combatFuelKg,
    returnFuelKg,
    reserveFuelKg,
    requiredFuelKg,
    marginKg,
    fuelAtHomeKg,
    combatRadiusNm,
    cruiseKgPerNm,
    divertNote,
    badgeText,
    headline,
    detail,
  };
}

/**
 * Honest unrefueled transit fuel burn (kg) for Shift+N autopilot skip or in-flight IP start.
 * Never invents phantom tanker top-offs — if the aircraft lacks the fuel for the leg, fuel drops
 * genuinely toward empty (clamped to a minimal 180 kg flameout-imminent sliver so the player can
 * immediately see BINGO / emergency divert).
 */
export function calculateLegFuelBurnKg(
  spec: AircraftSpec,
  loadoutId: string,
  weapons: ReadonlyMap<string, WeaponSpec>,
  distM: number,
  lowLevel = false,
  customStores?: CustomStoreList,
): number {
  const { cruiseKgPerNm, lowLevelKgPerNm } = estimateFuelBurnRates(spec, loadoutId, weapons, customStores);
  const nm = Math.max(0, distM) / NM_M;
  return Math.round(nm * (lowLevel ? lowLevelKgPerNm : cruiseKgPerNm));
}

export interface WaypointFuelPoint {
  code: string;
  cumDistNm: number;
  fuelRemainingKg: number;
  belowReserve: boolean;
}

/**
 * Compute estimated fuel remaining (kg) at every waypoint along a planned route, including takeoff climb
 * and on-station combat burn at TGT, so the Vertical Mission Profile Strip can plot exact fuel-vs-Bingo!
 */
export function evaluateWaypointFuelProfile(
  spec: AircraftSpec,
  loadoutId: string,
  weapons: ReadonlyMap<string, WeaponSpec>,
  mission: Pick<MissionFuelRequest, 'kind' | 'transitAltFt' | 'oneWay'>,
  waypoints: ReadonlyArray<{ code: string; kind: string; x: number; y: number; altitudeFt: number }>,
  customStores?: CustomStoreList,
): { totalFuelKg: number; reserveFuelKg: number; points: WaypointFuelPoint[] } {
  const { totalFuelKg } = missionFuelCapacityKg(spec, loadoutId, customStores);
  const { cruiseKgPerNm, lowLevelKgPerNm } = estimateFuelBurnRates(spec, loadoutId, weapons, customStores);
  const reserveFuelKg = Math.round(totalFuelKg * 0.12);
  if (waypoints.length === 0) return { totalFuelKg, reserveFuelKg, points: [] };

  const isEvac = Boolean(mission.oneWay) || mission.kind === 'EVACUATION';
  const climbFuelKg = Math.round(totalFuelKg * 0.045);
  const combatMinutes = isEvac ? 0 : mission.kind === 'RECON' ? 4.5 : 8.5;
  const combatFuelKg = Math.round((combatMinutes / 60) * 480 * lowLevelKgPerNm * (mission.kind === 'RECON' ? 0.55 : 0.72));
  const tgtIdx = waypoints.findIndex((w) => w.kind === 'target');

  let fuel = totalFuelKg;
  let cumNm = 0;
  const points: WaypointFuelPoint[] = [
    { code: waypoints[0]!.code, cumDistNm: 0, fuelRemainingKg: Math.round(fuel), belowReserve: false },
  ];

  for (let i = 1; i < waypoints.length; i++) {
    const prev = waypoints[i - 1]!;
    const cur = waypoints[i]!;
    const legNm = Math.hypot(cur.x - prev.x, cur.y - prev.y) / NM_M;
    cumNm += legNm;

    const legAltFt = cur.kind === 'ip' && prev.kind === 'home'
      ? Math.max(mission.transitAltFt, 10_000)
      : cur.kind === 'rtb'
        ? (prev.kind === 'egress' ? prev.altitudeFt : Math.max(mission.transitAltFt, 10_000))
        : cur.altitudeFt;
    const isLow = legAltFt > 0 && legAltFt <= 2500;
    const isReturn = tgtIdx >= 0 && i > tgtIdx;
    const rate = (isLow ? lowLevelKgPerNm : cruiseKgPerNm) * (isReturn ? 0.90 : 1.0);
    fuel -= legNm * rate;
    if (i === 1) fuel -= climbFuelKg;
    if (cur.kind === 'target') fuel -= combatFuelKg;

    points.push({
      code: cur.code,
      cumDistNm: cumNm,
      fuelRemainingKg: Math.round(fuel),
      belowReserve: fuel < reserveFuelKg,
    });
  }

  return { totalFuelKg, reserveFuelKg, points };
}
