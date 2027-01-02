import type { RoutePoint } from '../campaign/campaignFile';
import type { AirfieldStatus, GeneratedMission } from '../campaign/engine';
import type { FriendlyDivertCandidate } from '../campaign/fuelPlan';

// Pure TypeScript interactive mission flight-plan & waypoint editor model (zero DOM / Three.js).
// Used by the Mission Briefing interactive tactical theater map and wired directly into the
// live 3D flight's waypoint cycle (`W` / `Shift+W`), IP attack axis (`Shift+N`), and `Shift+M` map.

export type PlannedWaypointKind = 'home' | 'steer' | 'ip' | 'target' | 'egress' | 'rtb';

export type RoutePresetId = 'default' | 'direct' | 'north-flank' | 'south-coast';

export const WAYPOINT_ALTITUDES_FT = [200, 500, 2000, 5000, 15000, 25000, 35000] as const;

export interface PlannedWaypoint {
  id: string;
  /** Short tactical code ('DEP', 'ING', 'WP 1', 'IP', 'TGT', 'EGR', 'RTB'). */
  code: string;
  label: string;
  kind: PlannedWaypointKind;
  /** World metres east of Keflavík. */
  x: number;
  /** World metres north of Keflavík. */
  y: number;
  /** Planned leg altitude in feet (low-level <= 2,000 ft burns higher low-altitude fuel). */
  altitudeFt: number;
  /** True if the pilot can drag/move this waypoint on the tactical briefing map. */
  movable: boolean;
  /** True if the pilot can delete this waypoint from the flight plan. */
  removable: boolean;
  /** Optional friendly airfield ICAO code (for 'home' / 'rtb' endpoints). */
  airfieldId?: string;
}

export interface RouteLegSummary {
  waypoint: PlannedWaypoint;
  legDistNm: number | null;
  cumDistNm: number;
  bearingDeg: number | null;
  /** True when the leg altitude is low-level (<= 2,500 ft). */
  lowLevel: boolean;
}

const NM_M = 1852;

/** World-space bounds for editable tactical theater waypoints (matches the Iceland + 200 NM chart). */
export const ROUTE_BOUNDS = {
  xMin: -140_000,
  xMax: 890_000,
  yMin: -140_000,
  yMax: 390_000,
} as const;

export function clampRoutePoint(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.max(ROUTE_BOUNDS.xMin, Math.min(ROUTE_BOUNDS.xMax, x)),
    y: Math.max(ROUTE_BOUNDS.yMin, Math.min(ROUTE_BOUNDS.yMax, y)),
  };
}

export function bearingDegBetween(x1: number, y1: number, x2: number, y2: number): number {
  return Math.round(((Math.atan2(x2 - x1, y2 - y1) * 180) / Math.PI + 360) % 360);
}

/**
 * Build the initial tactical waypoint route for a generated campaign mission.
 * Supports quick route presets ('default' | 'direct' | 'north-flank' | 'south-coast')
 * so pilots can flank around SAM belts, Soviet task forces, or Icelandic storm fronts.
 */
export function buildDefaultMissionRoute(
  mission: GeneratedMission,
  home: { id: string; name: string; x: number; y: number },
  preset: RoutePresetId = 'default',
): PlannedWaypoint[] {
  if (mission.kind === 'EVACUATION') {
    const midX = (home.x + mission.targetX) * 0.5;
    const midY = (home.y + mission.targetY) * 0.5;
    return [
      { id: 'dep', code: 'DEP', label: `${home.id} (${home.name})`, kind: 'home', x: home.x, y: home.y, altitudeFt: 0, movable: false, removable: false, airfieldId: home.id },
      { id: 'steer-evac', code: 'WP 1', label: 'Coast Out Westbound', kind: 'steer', x: midX, y: midY, altitudeFt: 15000, movable: true, removable: true },
      { id: 'tgt', code: 'EVAC', label: 'Denmark Strait → Greenland', kind: 'target', x: mission.targetX, y: mission.targetY, altitudeFt: 25000, movable: false, removable: false },
    ];
  }

  const cruiseAlt = mission.transitAltFt >= 25000 ? 25000 : mission.transitAltFt >= 15000 ? 15000 : 15000;
  const attackAlt = mission.kind === 'FIGHTER-SWEEP' ? 25000 : mission.kind === 'RECON' ? 500 : mission.kind === 'ANTI-SHIP' ? 200 : 500;

  const dx = mission.targetX - home.x;
  const dy = mission.targetY - home.y;
  const totalDist = Math.max(1, Math.hypot(dx, dy));
  // Left-of-track unit normal (roughly north on eastbound routes)
  const nx = -dy / totalDist;
  const ny = dx / totalDist;
  const northSign = ny >= 0 ? 1 : -1;

  // Compute IP & optional ingress/egress steerpoints per preset
  let ipX = mission.ipX;
  let ipY = mission.ipY;
  const wps: PlannedWaypoint[] = [
    {
      id: 'dep',
      code: 'DEP',
      label: `${home.id} (${home.name})`,
      kind: 'home',
      x: home.x,
      y: home.y,
      altitudeFt: 0,
      movable: false,
      removable: false,
      airfieldId: home.id,
    },
  ];

  const along = (at: readonly RoutePoint[], id: string, kind: 'steer' | 'egress'): void => at.forEach(([x, y, label, altitudeFt], i) => wps.push({
    id: `${id}-${i + 1}`, code: kind === 'steer' ? 'ING' : 'EGR', label, kind, x, y, altitudeFt, movable: true, removable: true,
  }));
  // A flight with a briefing of its own can say how to go.
  const briefed = preset === 'default';

  if (briefed && mission.via) along(mission.via, 'ing', 'steer');
  else if (preset === 'north-flank') {
    // Dogleg ~75 km north over northern highlands / north of southern SAM cover, attacking from NW/N
    const mid = clampRoutePoint(home.x + dx * 0.48 + nx * northSign * 78_000, home.y + dy * 0.48 + ny * northSign * 78_000);
    const ipPt = clampRoutePoint(mission.targetX - dx / totalDist * 22_000 + nx * northSign * 26_000, mission.targetY - dy / totalDist * 22_000 + ny * northSign * 26_000);
    ipX = ipPt.x;
    ipY = ipPt.y;
    wps.push({
      id: 'ing-1',
      code: 'ING',
      label: 'North Flank Steerpoint',
      kind: 'steer',
      x: mid.x,
      y: mid.y,
      altitudeFt: cruiseAlt,
      movable: true,
      removable: true,
    });
  } else if (preset === 'south-coast') {
    // Low-level coastal flank ~65 km south of direct line, attacking from SW/S
    const mid = clampRoutePoint(home.x + dx * 0.48 - nx * northSign * 68_000, home.y + dy * 0.48 - ny * northSign * 68_000);
    const ipPt = clampRoutePoint(mission.targetX - dx / totalDist * 22_000 - nx * northSign * 24_000, mission.targetY - dy / totalDist * 22_000 - ny * northSign * 24_000);
    ipX = ipPt.x;
    ipY = ipPt.y;
    wps.push({
      id: 'ing-1',
      code: 'ING',
      label: 'South Coast Steerpoint',
      kind: 'steer',
      x: mid.x,
      y: mid.y,
      altitudeFt: 2000,
      movable: true,
      removable: true,
    });
  } else if (preset === 'default' && totalDist > 120_000) {
    // Slight realistic midpoint steerpoint (easy to grab & bend around weather or SAMs)
    const mid = clampRoutePoint(home.x + dx * 0.46 + nx * northSign * 14_000, home.y + dy * 0.46 + ny * northSign * 14_000);
    wps.push({
      id: 'ing-1',
      code: 'ING',
      label: 'Ingress Steerpoint',
      kind: 'steer',
      x: mid.x,
      y: mid.y,
      altitudeFt: cruiseAlt,
      movable: true,
      removable: true,
    });
  }

  // Initial Point (IP) — always movable so the pilot controls the exact attack axis!
  const clampedIp = clampRoutePoint(ipX, ipY);
  wps.push({
    id: 'ip',
    code: 'IP',
    label: `IP · Attack Axis`,
    kind: 'ip',
    x: clampedIp.x,
    y: clampedIp.y,
    altitudeFt: attackAlt,
    movable: true,
    removable: false,
  });

  // Objective Target (fixed on objective)
  wps.push({
    id: 'tgt',
    code: 'TGT',
    label: mission.targetName,
    kind: 'target',
    x: mission.targetX,
    y: mission.targetY,
    altitudeFt: attackAlt,
    movable: false,
    removable: false,
  });

  // Optional Egress Steerpoint (on non-direct routes > 90 km so pilot can plan an escape vector)
  if (briefed && mission.home) along(mission.home, 'egr', 'egress');
  else if (preset !== 'direct' && totalDist > 90_000) {
    const egrOff = preset === 'north-flank' ? -40_000 : preset === 'south-coast' ? 45_000 : -26_000;
    const egr = clampRoutePoint(home.x + dx * 0.56 + nx * northSign * egrOff, home.y + dy * 0.56 + ny * northSign * egrOff);
    wps.push({
      id: 'egr-1',
      code: 'EGR',
      label: 'Egress Steerpoint',
      kind: 'egress',
      x: egr.x,
      y: egr.y,
      altitudeFt: cruiseAlt,
      movable: true,
      removable: true,
    });
  }

  // Recovery Airfield (RTB — can be switched to any friendly NATO airfield)
  wps.push({
    id: 'rtb',
    code: 'RTB',
    label: `${home.id} (${home.name})`,
    kind: 'rtb',
    x: home.x,
    y: home.y,
    altitudeFt: 0,
    movable: false,
    removable: false,
    airfieldId: home.id,
  });

  return renumberWaypoints(wps);
}

/** Keep steerpoint codes cleanly numbered after inserts/deletes. */
export function renumberWaypoints(wps: ReadonlyArray<PlannedWaypoint>): PlannedWaypoint[] {
  let steerIdx = 1;
  let egressIdx = 1;
  return wps.map((w) => {
    if (w.kind === 'steer') {
      const code = `WP ${steerIdx++}`;
      return { ...w, code };
    }
    if (w.kind === 'egress') {
      const code = egressIdx === 1 ? 'EGR' : `EGR ${egressIdx}`;
      egressIdx++;
      return { ...w, code };
    }
    return { ...w };
  });
}

/** Move a movable waypoint to a new world coordinate (clamped to theater bounds). */
export function moveWaypoint(
  wps: ReadonlyArray<PlannedWaypoint>,
  id: string,
  x: number,
  y: number,
): PlannedWaypoint[] {
  const c = clampRoutePoint(x, y);
  return wps.map((w) => (w.id === id && w.movable ? { ...w, x: Math.round(c.x), y: Math.round(c.y) } : w));
}

/** Update the planned altitude (ft) of a waypoint. */
export function setWaypointAltitude(
  wps: ReadonlyArray<PlannedWaypoint>,
  id: string,
  altitudeFt: number,
): PlannedWaypoint[] {
  const clamped = Math.max(200, Math.min(45000, Math.round(altitudeFt)));
  return wps.map((w) => (w.id === id && w.kind !== 'home' && w.kind !== 'rtb' ? { ...w, altitudeFt: clamped } : w));
}

/** Switch the recovery (RTB) waypoint to any friendly NATO airfield. */
export function setRecoveryAirfield(
  wps: ReadonlyArray<PlannedWaypoint>,
  af: Pick<AirfieldStatus | FriendlyDivertCandidate, 'id' | 'name' | 'x' | 'y'>,
): PlannedWaypoint[] {
  return wps.map((w) =>
    w.kind === 'rtb'
      ? { ...w, label: `${af.id} (${af.name})`, x: af.x, y: af.y, airfieldId: af.id }
      : w,
  );
}

/** Distance from point (px, py) to line segment (ax, ay)-(bx, by). */
function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/**
 * Insert a new custom movable steerpoint at `(x, y)` on the closest route segment
 * (before `TGT` as an ingress steerpoint, or after `TGT` as an egress steerpoint).
 * Enforces a clean maximum of 6 custom steerpoints so the flight plan stays readable.
 */
export function insertWaypointAt(
  wps: ReadonlyArray<PlannedWaypoint>,
  x: number,
  y: number,
  defaultAltFt = 15000,
): { waypoints: PlannedWaypoint[]; insertedId: string | null } {
  const customCount = wps.filter((w) => w.removable).length;
  if (customCount >= 6 || wps.length < 2) return { waypoints: [...wps], insertedId: null };

  const c = clampRoutePoint(x, y);
  const tgtIdx = wps.findIndex((w) => w.kind === 'target');
  const ipIdx = wps.findIndex((w) => w.kind === 'ip');

  // Find closest segment (never insert between IP and TGT so the IP->TGT attack leg stays direct!)
  let bestSeg = 0;
  let bestDist = Infinity;
  for (let i = 0; i < wps.length - 1; i++) {
    if (ipIdx >= 0 && tgtIdx === ipIdx + 1 && i === ipIdx) continue;
    const a = wps[i]!;
    const b = wps[i + 1]!;
    const d = pointToSegDist(c.x, c.y, a.x, a.y, b.x, b.y);
    if (d < bestDist) {
      bestDist = d;
      bestSeg = i;
    }
  }

  const insertIdx = bestSeg + 1;
  const isAfterTarget = tgtIdx >= 0 && insertIdx > tgtIdx;
  const id = `custom-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`;
  const neighborAlt = wps[bestSeg]?.altitudeFt || defaultAltFt;
  const newWp: PlannedWaypoint = {
    id,
    code: isAfterTarget ? 'EGR' : 'WP',
    label: isAfterTarget ? 'Custom Egress' : 'Custom Steerpoint',
    kind: isAfterTarget ? 'egress' : 'steer',
    x: Math.round(c.x),
    y: Math.round(c.y),
    altitudeFt: neighborAlt >= 200 ? neighborAlt : defaultAltFt,
    movable: true,
    removable: true,
  };
  const next = [...wps.slice(0, insertIdx), newWp, ...wps.slice(insertIdx)];
  return { waypoints: renumberWaypoints(next), insertedId: id };
}

/** Remove a removable custom waypoint by id. */
export function removeWaypoint(wps: ReadonlyArray<PlannedWaypoint>, id: string): PlannedWaypoint[] {
  const next = wps.filter((w) => !(w.id === id && w.removable));
  return renumberWaypoints(next);
}

/** Compute leg-by-leg distance (NM), cumulative distance, bearing, and low-level flag for the flight plan table. */
export function summarizeRouteLegs(wps: ReadonlyArray<PlannedWaypoint>): {
  legs: RouteLegSummary[];
  outboundNm: number;
  returnNm: number;
  totalNm: number;
  lowLevelOutboundNm: number;
  lowLevelReturnNm: number;
} {
  const legs: RouteLegSummary[] = [];
  let cumNm = 0;
  let outboundNm = 0;
  let returnNm = 0;
  let lowLevelOutboundNm = 0;
  let lowLevelReturnNm = 0;
  const tgtIdx = wps.findIndex((w) => w.kind === 'target');

  for (let i = 0; i < wps.length; i++) {
    const w = wps[i]!;
    if (i === 0) {
      legs.push({ waypoint: w, legDistNm: null, cumDistNm: 0, bearingDeg: null, lowLevel: false });
      continue;
    }
    const prev = wps[i - 1]!;
    const distNm = Math.hypot(w.x - prev.x, w.y - prev.y) / NM_M;
    const brg = bearingDegBetween(prev.x, prev.y, w.x, w.y);
    const legAltFt = w.kind === 'ip' && prev.kind === 'home'
      ? 15000
      : w.kind === 'rtb'
        ? (prev.kind === 'egress' ? prev.altitudeFt : 15000)
        : w.altitudeFt;
    const low = legAltFt > 0 && legAltFt <= 2500;
    cumNm += distNm;
    const isOutbound = tgtIdx < 0 || i <= tgtIdx;
    if (isOutbound) {
      outboundNm += distNm;
      if (low) lowLevelOutboundNm += distNm;
    } else {
      returnNm += distNm;
      if (low) lowLevelReturnNm += distNm;
    }
    legs.push({
      waypoint: w,
      legDistNm: Math.round(distNm),
      cumDistNm: Math.round(cumNm),
      bearingDeg: brg,
      lowLevel: low,
    });
  }

  return {
    legs,
    outboundNm: Math.round(outboundNm),
    returnNm: Math.round(returnNm),
    totalNm: Math.round(cumNm),
    lowLevelOutboundNm: Math.round(lowLevelOutboundNm),
    lowLevelReturnNm: Math.round(lowLevelReturnNm),
  };
}
