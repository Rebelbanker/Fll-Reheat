import { computeSovietCapZones, natoPosition, type CampaignState } from '../campaign/engine';
import { clampRoutePoint, type PlannedWaypoint } from './routePlan';

// Pure TypeScript route-vs-SAM intersection analyzer, vertical terrain/fuel profile sampler,
// and 1-click "Auto-Flank SAMs" dogleg router (zero DOM / Three.js).

export interface ThreatRing {
  id: string;
  name: string;
  kind: 'sam' | 'naval-sam' | 'cap';
  x: number;
  y: number;
  radiusM: number;
}

export interface LegThreatSegment {
  ring: ThreatRing;
  /** Parametric start/end [0..1] along the leg segment inside this threat ring. */
  t0: number;
  t1: number;
  exposedNm: number;
}

export interface RouteLegThreatAnalysis {
  legIndex: number;
  from: PlannedWaypoint;
  to: PlannedWaypoint;
  legNm: number;
  segments: LegThreatSegment[];
  exposedSamNm: number;
  exposedCapNm: number;
}

export interface RouteThreatReport {
  legs: RouteLegThreatAnalysis[];
  totalSamExposedNm: number;
  totalCapExposedNm: number;
  samRingsCrossed: string[];
}

export interface RouteProfileSample {
  cumDistNm: number;
  terrainFt: number;
  plannedAltFt: number;
  inSamRing: boolean;
  clearanceFt: number;
}

export interface RouteElevationProfile {
  totalNm: number;
  maxAltFt: number;
  minClearanceFt: number;
  lowClearanceCount: number;
  samples: RouteProfileSample[];
  waypointMarkers: Array<{
    code: string;
    kind: PlannedWaypoint['kind'];
    cumDistNm: number;
    plannedAltFt: number;
    terrainFt: number;
  }>;
}

const NM_M = 1852;
const M_TO_FT = 3.28084;

/** Extract all live hostile SAM rings (land + naval KUG) and active Soviet CAP rings from CampaignState. */
export function extractCampaignThreatRings(c: CampaignState): ThreatRing[] {
  if (!c.hostilitiesOpen) return [];
  const rings: ThreatRing[] = [];

  for (const tf of c.taskForces) {
    const alive = tf.ships.some((s) => !s.destroyed);
    if (!alive) continue;
    if (tf.role === 'kug') {
      rings.push({
        id: `tf-${tf.id}`,
        name: `${tf.name} (SA-N-6)`,
        kind: 'naval-sam',
        x: tf.x,
        y: tf.y,
        radiusM: tf.anchored ? 68_000 : 60_000,
      });
    } else if (tf.role === 'carrier' && tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed)) {
      rings.push({
        id: `tf-${tf.id}`,
        name: `${tf.name} (SA-N-3)`,
        kind: 'naval-sam',
        x: tf.x,
        y: tf.y,
        radiusM: 36_000,
      });
    }
  }

  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || !fm.units.some((u) => !u.destroyed)) continue;
    const live = (prefix: string): boolean => fm.units.some((u) => !u.destroyed && u.typeId.startsWith(prefix));
    const radiusM = live('sa-10') ? 64_000 : live('sa-11') ? 32_000 : live('sa-6') ? 24_000 : live('sa-8') ? 12_000 : 5_000;
    const at = natoPosition(c, fm);
    rings.push({
      id: `fm-${fm.id}`,
      name: at.located ? fm.name : `${fm.name}, reported near here`,
      kind: 'sam',
      x: at.x,
      y: at.y,
      radiusM,
    });
  }

  for (const cap of computeSovietCapZones(c)) {
    rings.push({
      id: `cap-${cap.id}`,
      name: cap.label,
      kind: 'cap',
      x: cap.x,
      y: cap.y,
      radiusM: cap.radiusM,
    });
  }

  return rings;
}

/** Exact parametric intersection `[t0, t1]` in `[0, 1]` of segment A→B with circle (cx, cy, r), or null if clear. */
export function segmentCircleIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  r: number,
): { t0: number; t1: number } | null {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;
  const a = dx * dx + dy * dy;
  if (a < 1e-6) {
    return fx * fx + fy * fy <= r * r ? { t0: 0, t1: 1 } : null;
  }
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return null;
  const sq = Math.sqrt(disc);
  const r1 = (-b - sq) / (2 * a);
  const r2 = (-b + sq) / (2 * a);
  const t0 = Math.max(0, Math.min(1, r1));
  const t1 = Math.max(0, Math.min(1, r2));
  if (t1 - t0 <= 1e-4) return null;
  return { t0, t1 };
}

/** Analyze every flight-plan leg against all live SAM & CAP rings (exact segment-vs-circle exposure!). */
export function analyzeRouteLegThreats(
  waypoints: ReadonlyArray<PlannedWaypoint>,
  rings: ReadonlyArray<ThreatRing>,
): RouteThreatReport {
  const legs: RouteLegThreatAnalysis[] = [];
  const crossedSamNames = new Set<string>();
  let totalSamExposedNm = 0;
  let totalCapExposedNm = 0;

  for (let i = 1; i < waypoints.length; i++) {
    const from = waypoints[i - 1]!;
    const to = waypoints[i]!;
    const legM = Math.hypot(to.x - from.x, to.y - from.y);
    const legNm = legM / NM_M;
    const segments: LegThreatSegment[] = [];
    const samIntervals: Array<[number, number]> = [];
    const capIntervals: Array<[number, number]> = [];

    for (const ring of rings) {
      const hit = segmentCircleIntersection(from.x, from.y, to.x, to.y, ring.x, ring.y, ring.radiusM);
      if (!hit) continue;
      const exposedNm = (hit.t1 - hit.t0) * legNm;
      segments.push({ ring, t0: hit.t0, t1: hit.t1, exposedNm });
      if (ring.kind === 'cap') {
        capIntervals.push([hit.t0, hit.t1]);
      } else {
        samIntervals.push([hit.t0, hit.t1]);
        crossedSamNames.add(ring.name);
      }
    }

    const unionLen = (ivs: Array<[number, number]>): number => {
      if (ivs.length === 0) return 0;
      ivs.sort((a, b) => a[0] - b[0]);
      let total = 0;
      let [cs, ce] = ivs[0]!;
      for (let k = 1; k < ivs.length; k++) {
        const [ns, ne] = ivs[k]!;
        if (ns <= ce) ce = Math.max(ce, ne);
        else {
          total += ce - cs;
          cs = ns;
          ce = ne;
        }
      }
      return total + (ce - cs);
    };

    const exposedSamNm = unionLen(samIntervals) * legNm;
    const exposedCapNm = unionLen(capIntervals) * legNm;
    totalSamExposedNm += exposedSamNm;
    totalCapExposedNm += exposedCapNm;

    legs.push({
      legIndex: i - 1,
      from,
      to,
      legNm,
      segments,
      exposedSamNm,
      exposedCapNm,
    });
  }

  return {
    legs,
    totalSamExposedNm: Math.round(totalSamExposedNm * 10) / 10,
    totalCapExposedNm: Math.round(totalCapExposedNm * 10) / 10,
    samRingsCrossed: [...crossedSamNames],
  };
}

/**
 * 1-click "Auto-Flank SAMs" smart dogleg router:
 * Inspects transit legs (`DEP → IP` and `TGT → RTB`) against hostile SAM rings that do NOT physically contain
 * the objective target itself, and inserts/nudges bypass steerpoints around the outside of blocking SAM rings
 * with a clean 12 km safety buffer, choosing whichever flank (North or South) is shorter and safer.
 */
export function autoFlankRouteAroundThreats(
  waypoints: ReadonlyArray<PlannedWaypoint>,
  rings: ReadonlyArray<ThreatRing>,
): { waypoints: PlannedWaypoint[]; bypassedCount: number } {
  const samRings = rings.filter((r) => r.kind === 'sam' || r.kind === 'naval-sam');
  if (samRings.length === 0 || waypoints.length < 3) {
    return { waypoints: waypoints.map((w) => ({ ...w })), bypassedCount: 0 };
  }

  const tgt = waypoints.find((w) => w.kind === 'target');
  const home = waypoints[0]!;
  const rtb = waypoints[waypoints.length - 1]!;
  const ip = waypoints.find((w) => w.kind === 'ip');
  const cruiseAlt = waypoints.find((w) => w.kind === 'steer')?.altitudeFt ?? 15_000;

  // Exclude any SAM ring that encloses the target itself (we must enter it on final IP->TGT run)
  const avoidableRings = samRings.filter((r) => {
    if (tgt && Math.hypot(tgt.x - r.x, tgt.y - r.y) <= r.radiusM + 4_000) return false;
    if (Math.hypot(home.x - r.x, home.y - r.y) <= r.radiusM) return false;
    return true;
  });

  if (avoidableRings.length === 0) {
    return { waypoints: waypoints.map((w) => ({ ...w })), bypassedCount: 0 };
  }

  const BUFFER_M = 12_000;

  const buildSafeTransit = (
    start: PlannedWaypoint,
    end: PlannedWaypoint,
    idPrefix: string,
    labelPrefix: string,
    kind: 'steer' | 'egress',
    altFt: number,
  ): { inserted: PlannedWaypoint[]; bypassed: number } => {
    // Find worst blocking ring along start -> end
    let worst: ThreatRing | null = null;
    let worstLen = 0;
    for (const r of avoidableRings) {
      const hit = segmentCircleIntersection(start.x, start.y, end.x, end.y, r.x, r.y, r.radiusM + 4_000);
      if (hit && hit.t1 - hit.t0 > worstLen) {
        worstLen = hit.t1 - hit.t0;
        worst = r;
      }
    }
    if (!worst) return { inserted: [], bypassed: 0 };

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    // Two unit normals perpendicular to start -> end
    const nx = -dy / len;
    const ny = dx / len;
    const clearR = worst.radiusM + BUFFER_M;

    const candA = clampRoutePoint(worst.x + nx * clearR, worst.y + ny * clearR);
    const candB = clampRoutePoint(worst.x - nx * clearR, worst.y - ny * clearR);

    const scoreCandidate = (pt: { x: number; y: number }): number => {
      const dist = Math.hypot(pt.x - start.x, pt.y - start.y) + Math.hypot(end.x - pt.x, end.y - pt.y);
      let penalty = 0;
      for (const r of avoidableRings) {
        const h1 = segmentCircleIntersection(start.x, start.y, pt.x, pt.y, r.x, r.y, r.radiusM);
        const h2 = segmentCircleIntersection(pt.x, pt.y, end.x, end.y, r.x, r.y, r.radiusM);
        if (h1) penalty += (h1.t1 - h1.t0) * 500_000;
        if (h2) penalty += (h2.t1 - h2.t0) * 500_000;
      }
      return dist + penalty;
    };

    const chosen = scoreCandidate(candA) <= scoreCandidate(candB) ? candA : candB;
    return {
      inserted: [{
        id: `${idPrefix}-flank`,
        code: kind === 'egress' ? 'EGR' : 'ING',
        label: `${labelPrefix} (SAM Bypass)`,
        kind,
        x: Math.round(chosen.x),
        y: Math.round(chosen.y),
        altitudeFt: altFt,
        movable: true,
        removable: true,
      }],
      bypassed: 1,
    };
  };

  // Rebuild clean flanked route: DEP -> [auto-flank ING] -> IP (pushed outside avoidable rings if needed) -> TGT -> [auto-flank EGR] -> RTB
  let safeIp = ip ? { ...ip } : null;
  let bypassedCount = 0;
  if (safeIp && tgt) {
    for (const r of avoidableRings) {
      const d = Math.hypot(safeIp.x - r.x, safeIp.y - r.y);
      if (d < r.radiusM + BUFFER_M) {
        const pushX = safeIp.x - r.x;
        const pushY = safeIp.y - r.y;
        const n = Math.max(1, Math.hypot(pushX, pushY));
        const moved = clampRoutePoint(r.x + (pushX / n) * (r.radiusM + BUFFER_M), r.y + (pushY / n) * (r.radiusM + BUFFER_M));
        safeIp = { ...safeIp, x: Math.round(moved.x), y: Math.round(moved.y) };
        bypassedCount++;
      }
    }
  }

  const out: PlannedWaypoint[] = [{ ...home }];
  const outboundDest = safeIp ?? tgt ?? rtb;
  const outRes = buildSafeTransit(home, outboundDest, 'ing', 'Ingress Flank', 'steer', cruiseAlt);
  out.push(...outRes.inserted);
  bypassedCount += outRes.bypassed;

  if (safeIp) out.push(safeIp);
  if (tgt && tgt.id !== outboundDest.id) out.push({ ...tgt });

  if (rtb.id !== home.id && tgt && rtb.id !== tgt.id) {
    const egrRes = buildSafeTransit(tgt, rtb, 'egr', 'Egress Flank', 'egress', cruiseAlt);
    out.push(...egrRes.inserted);
    bypassedCount += egrRes.bypassed;
    out.push({ ...rtb });
  }

  return { waypoints: out, bypassedCount };
}

/** Fallback synthetic Iceland relief (m) when high-res DEM world tiles are not yet loaded. */
function fallbackIcelandHeightM(x: number, y: number): number {
  // Approximate Icelandic central highlands + Vatnajokull glacier dome so the elevation profile stays meaningful offline
  const inIsland = x > -25_000 && x < 435_000 && y > -40_000 && y < 260_000;
  if (!inIsland) return 0;
  const vatna = Math.exp(-(((x - 278_000) / 72_000) ** 2 + ((y - 62_000) / 48_000) ** 2)) * 1650;
  const hofs = Math.exp(-(((x - 174_000) / 36_000) ** 2 + ((y - 98_000) / 28_000) ** 2)) * 1350;
  const lang = Math.exp(-(((x - 112_000) / 34_000) ** 2 + ((y - 84_000) / 24_000) ** 2)) * 1150;
  const ridges = Math.max(0, Math.sin(x / 31_000) * Math.cos(y / 27_000) * 320 + 260);
  // Coastal taper near Keflavik & shorelines
  const coastTaper = Math.min(1, Math.hypot(x + 886, y - 1) / 32_000);
  return Math.max(0, (vatna + hofs + lang + ridges) * coastTaper);
}

/**
 * Sample vertical terrain elevation, planned altitude, clearance, and SAM-exposure along the entire flight plan.
 */
export function sampleRouteElevationProfile(
  waypoints: ReadonlyArray<PlannedWaypoint>,
  groundAt: ((x: number, y: number) => number) | undefined,
  rings: ReadonlyArray<ThreatRing>,
  samplesPerLeg = 18,
): RouteElevationProfile {
  const heightFn = groundAt ?? fallbackIcelandHeightM;
  const samRings = rings.filter((r) => r.kind === 'sam' || r.kind === 'naval-sam');
  const samples: RouteProfileSample[] = [];
  const waypointMarkers: RouteElevationProfile['waypointMarkers'] = [];

  if (waypoints.length === 0) {
    return { totalNm: 0, maxAltFt: 15_000, minClearanceFt: 0, lowClearanceCount: 0, samples, waypointMarkers };
  }

  let cumNm = 0;
  let maxAltFt = 5_000;
  let minClearanceFt = Infinity;
  let lowClearanceCount = 0;

  const first = waypoints[0]!;
  const firstTerrFt = Math.max(0, heightFn(first.x, first.y) * M_TO_FT);
  waypointMarkers.push({ code: first.code, kind: first.kind, cumDistNm: 0, plannedAltFt: Math.max(first.altitudeFt, firstTerrFt), terrainFt: firstTerrFt });

  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1]!;
    const b = waypoints[i]!;
    const legNm = Math.hypot(b.x - a.x, b.y - a.y) / NM_M;
    const altA = a.kind === 'home' ? Math.max(firstTerrFt, 400) : a.altitudeFt;
    const altB = b.kind === 'rtb' ? Math.max(heightFn(b.x, b.y) * M_TO_FT, 400) : b.altitudeFt;

    for (let s = 0; s <= samplesPerLeg; s++) {
      if (i > 1 && s === 0) continue;
      const t = s / samplesPerLeg;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const terrainFt = Math.max(0, heightFn(x, y) * M_TO_FT);
      // Smooth climb-out from DEP (first 18% of leg) and descent to RTB (last 18% of leg)
      let plannedAltFt: number;
      if (a.kind === 'home') {
        const climbFrac = Math.min(1, t / 0.18);
        plannedAltFt = altA + (altB - altA) * climbFrac;
      } else if (b.kind === 'rtb') {
        const descFrac = t > 0.82 ? (t - 0.82) / 0.18 : 0;
        plannedAltFt = altA + (altB - altA) * descFrac;
      } else {
        plannedAltFt = altA + (altB - altA) * t;
      }
      // For TFR low-level legs (<= 500 ft AGL), planned altitude rides AGL over terrain!
      if ((b.altitudeFt <= 500 && b.kind !== 'rtb') && t > 0.15) {
        plannedAltFt = Math.max(plannedAltFt, terrainFt + Math.max(200, b.altitudeFt));
      }

      const inSamRing = samRings.some((r) => Math.hypot(x - r.x, y - r.y) <= r.radiusM);
      const clearanceFt = plannedAltFt - terrainFt;
      if (t > 0.12 && t < 0.88 && a.kind !== 'home' && b.kind !== 'rtb') {
        if (clearanceFt < minClearanceFt) minClearanceFt = clearanceFt;
        if (clearanceFt < 450 && b.altitudeFt > 500) lowClearanceCount++;
      }
      maxAltFt = Math.max(maxAltFt, plannedAltFt, terrainFt + 1500);
      samples.push({
        cumDistNm: cumNm + legNm * t,
        terrainFt,
        plannedAltFt,
        inSamRing,
        clearanceFt,
      });
    }

    cumNm += legNm;
    const endTerrFt = Math.max(0, heightFn(b.x, b.y) * M_TO_FT);
    waypointMarkers.push({
      code: b.code,
      kind: b.kind,
      cumDistNm: cumNm,
      plannedAltFt: b.kind === 'rtb' ? endTerrFt : Math.max(b.altitudeFt, endTerrFt + (b.altitudeFt <= 500 ? b.altitudeFt : 0)),
      terrainFt: endTerrFt,
    });
  }

  return {
    totalNm: Math.max(1, cumNm),
    maxAltFt: Math.ceil(maxAltFt / 5000) * 5000,
    minClearanceFt: Number.isFinite(minClearanceFt) ? Math.round(minClearanceFt) : 0,
    lowClearanceCount,
    samples,
    waypointMarkers,
  };
}
