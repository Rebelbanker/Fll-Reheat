// The part of the map that is on screen: its edges, pan, zoom, and which layers are on.

import {
  theaterPackById,
  type TheaterPackId,
} from '../campaign/engine';
import type { WorldMapVectors } from '../world/loadWorld';
import { type PlannedWaypoint } from '../mission/routePlan';
import type { RouteThreatReport } from '../mission/routeThreat';

// High-Detail NATO Tactical Operations Chart (Mission Briefing Interactive Planner + Command Screen + Shift+M In-Flight Map)
// Covers Iceland and the 200 NM east offshore strike envelope (x: -150 km .. +900 km, y: -150 km .. +400 km from Keflavík).

export const THEATER_BOUNDS = {
  xMin: -150_000,
  xMax: 900_000,
  yMin: -150_000,
  yMax: 400_000,
} as const;

export function theaterBoundsForPack(packId?: TheaterPackId | null): MapViewport {
  return theaterPackById(packId).chart ?? THEATER_BOUNDS;
}

const X_MIN = THEATER_BOUNDS.xMin;
const X_MAX = THEATER_BOUNDS.xMax;
const Y_MIN = THEATER_BOUNDS.yMin;
const Y_MAX = THEATER_BOUNDS.yMax;

export const NM_M = 1852;
export const MAJOR_AIRFIELDS = new Set([
  'BIKF', 'BIRK', 'BIAR', 'BIEG', 'BIHN', 'BIIS', 'BIVM',
  'ENGM', 'ENFB', 'ENRY', 'ENTO', 'ENKJ', 'ENNO', 'ENSN',
  'KLSV', 'KINS', 'KTNX', 'KLAS', 'KTPH', 'US-7200',
]);

/** World-space rectangular viewport for interactive zoom & pan on the briefing map. */
export interface MapViewport {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export const DEFAULT_VIEWPORT: MapViewport = { xMin: X_MIN, xMax: X_MAX, yMin: Y_MIN, yMax: Y_MAX };

export interface MapLayerOptions {
  terrain: boolean;
  weather: boolean;
  threats: boolean;
  fuelRing: boolean;
  grid: boolean;
}

export const DEFAULT_MAP_LAYERS: MapLayerOptions = {
  terrain: true,
  weather: true,
  threats: true,
  fuelRing: true,
  grid: true,
};

export interface StrategicMapOptions {
  groundAt?: (x: number, y: number) => number;
  viewport?: MapViewport;
  layers?: Partial<MapLayerOptions>;
  waypoints?: ReadonlyArray<PlannedWaypoint>;
  selectedWaypointId?: string | null;
  hoveredWaypointId?: string | null;
  /** Optional world position preview when in Add-Waypoint mode. */
  addPreviewPos?: { x: number; y: number } | null;
  /** Optional leg-vs-SAM intersection report to highlight exposed route segments in crimson. */
  legThreats?: RouteThreatReport | null;
  /** Optional tactical Fog of War veil showing NATO GCI/airfield surveillance coverage vs. dark offshore waters. */
  fogOfWar?: boolean;
  /** A fixed NATO / Soviet dividing line (world east, m), drawn in place of the campaign's invasion routes (combat quick start). */
  holdLineXM?: number;
  /** True on the Mission Briefing map to highlight draggable waypoint handles and leg data. */
  interactive?: boolean;
  /** Optional expansion pack map vectors (coastlines/inland lakes) from world/map_vectors.js. */
  mapVectors?: WorldMapVectors | null;
}

/** Convert world metres (east, north of BIKF) into canvas pixels for a viewport. */
export function worldToCanvas(x: number, y: number, vp: MapViewport, W: number, H: number): { px: number; py: number } {
  return {
    px: ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W,
    py: (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H,
  };
}

/** Convert canvas pixels back into world metres (east, north of BIKF). */
export function canvasToWorld(px: number, py: number, vp: MapViewport, W: number, H: number): { x: number; y: number } {
  return {
    x: vp.xMin + (px / W) * (vp.xMax - vp.xMin),
    y: vp.yMin + (1 - py / H) * (vp.yMax - vp.yMin),
  };
}

/** Clamp a zoomed/panned viewport cleanly inside theater limits while preserving canvas aspect ratio. */
export function clampViewport(vp: MapViewport, aspectWOverH: number, bounds: MapViewport = THEATER_BOUNDS): MapViewport {
  const fullW = bounds.xMax - bounds.xMin;
  const fullH = bounds.yMax - bounds.yMin;
  const minW = fullW >= 600_000 ? 60_000 : 40_000;
  let w = Math.max(minW, Math.min(fullW, vp.xMax - vp.xMin));
  let h = w / aspectWOverH;
  if (h > fullH) {
    h = fullH;
    w = Math.min(fullW, h * aspectWOverH);
  }
  let cx = (vp.xMin + vp.xMax) * 0.5;
  let cy = (vp.yMin + vp.yMax) * 0.5;
  cx = Math.max(bounds.xMin + w * 0.5, Math.min(bounds.xMax - w * 0.5, cx));
  cy = Math.max(bounds.yMin + h * 0.5, Math.min(bounds.yMax - h * 0.5, cy));
  return { xMin: cx - w * 0.5, xMax: cx + w * 0.5, yMin: cy - h * 0.5, yMax: cy + h * 0.5 };
}

/** Re-center a viewport on `(x, y)` while keeping its current zoom span. */
export function centerViewportOn(vp: MapViewport, x: number, y: number, aspectWOverH: number, bounds: MapViewport = THEATER_BOUNDS): MapViewport {
  const hw = (vp.xMax - vp.xMin) * 0.5;
  const hh = (vp.yMax - vp.yMin) * 0.5;
  return clampViewport({ xMin: x - hw, xMax: x + hw, yMin: y - hh, yMax: y + hh }, aspectWOverH, bounds);
}

/** Pan a viewport by a canvas-pixel delta `(dxPx, dyPx)` (positive dxPx = pointer dragged right = view shifts left). */
export function panViewportByPixels(
  vp: MapViewport,
  dxPx: number,
  dyPx: number,
  W: number,
  H: number,
  aspectWOverH: number,
  bounds: MapViewport = THEATER_BOUNDS,
): MapViewport {
  const worldDx = -(dxPx / Math.max(1, W)) * (vp.xMax - vp.xMin);
  const worldDy = (dyPx / Math.max(1, H)) * (vp.yMax - vp.yMin);
  return clampViewport(
    { xMin: vp.xMin + worldDx, xMax: vp.xMax + worldDx, yMin: vp.yMin + worldDy, yMax: vp.yMax + worldDy },
    aspectWOverH,
    bounds,
  );
}

/** Zoom a viewport around a world anchor point (`factor < 1` zooms in, `factor > 1` zooms out). */
export function zoomViewport(vp: MapViewport, factor: number, anchorX: number, anchorY: number, aspectWOverH: number, bounds: MapViewport = THEATER_BOUNDS): MapViewport {
  const w = vp.xMax - vp.xMin;
  const h = vp.yMax - vp.yMin;
  const tx = (anchorX - vp.xMin) / w;
  const ty = (anchorY - vp.yMin) / h;
  const nw = w * factor;
  const nh = h * factor;
  return clampViewport(
    { xMin: anchorX - tx * nw, xMax: anchorX + (1 - tx) * nw, yMin: anchorY - ty * nh, yMax: anchorY + (1 - ty) * nh },
    aspectWOverH,
    bounds,
  );
}

/** Compute a comfortable viewport framing all mission waypoints with tactical padding. */
export function fitViewportToWaypoints(wps: ReadonlyArray<{ x: number; y: number }>, aspectWOverH: number, bounds: MapViewport = THEATER_BOUNDS): MapViewport {
  if (wps.length === 0) return { ...bounds };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of wps) {
    if (w.x < minX) minX = w.x;
    if (w.x > maxX) maxX = w.x;
    if (w.y < minY) minY = w.y;
    if (w.y > maxY) maxY = w.y;
  }
  const padX = Math.max(45_000, (maxX - minX) * 0.22);
  const padY = Math.max(40_000, (maxY - minY) * 0.28);
  let w = (maxX - minX) + padX * 2;
  let h = (maxY - minY) + padY * 2;
  if (w / h < aspectWOverH) w = h * aspectWOverH;
  else h = w / aspectWOverH;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  return clampViewport({ xMin: cx - w * 0.5, xMax: cx + w * 0.5, yMin: cy - h * 0.5, yMax: cy + h * 0.5 }, aspectWOverH, bounds);
}
