import { beaufortOf, describeSea } from '../render/seaField';
import { surfaceWindOf } from '../render/seaWind';
import { airfields } from '../data/airfields';
import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, OSLO_TERRITORIAL_LIMIT_Y_M, OSLOFJORD_COAST_POLYLINE,
  TERRITORIAL_12NM_M, campaignWeatherSetup, computeAwacsOrbits, computeFrontAdvanceRate, computeSovietCapZones, frontCrossings, frontPosition, isBridgeDown, selectSovietQraTypeForAirhead, sovietAirLiveCounts,
  theaterPackById,
  type AwacsOrbitPlan, type CampaignState, type GeneratedMission, type TheaterPackId,
  convoyPosition, convoyTransports,
  natoPosition, REPORTED_WITHIN_M,
} from '../campaign/engine';
import type { QraAlertSnapshot } from '../sim/combat/qraDirector';
import type { MissionFuelPlan } from '../campaign/fuelPlan';
import type { WorldMapVectors } from '../world/loadWorld';
import {
  FogOfWarTracker,
  type ExploredStamp,
  type FogContactInput,
  type FogSnapshot,
  type RadarCone,
  type SensorCircle,
  type FogContactState,
} from '../mission/fogOfWar';
import { bearingDegBetween, type PlannedWaypoint } from '../mission/routePlan';
import type { RouteThreatReport } from '../mission/routeThreat';
import type { AirborneRadar, CombatTarget, GroundTarget, RwrSystem, SimState, WeatherMap, WeatherSystem } from '../sim';
import { ICELAND_BULLSEYE, ICELAND_GCI_SITES, SOVIET_VESSEL_SPECS, isCivilShip, isIdleBridge, sampleWeatherMap } from '../sim';

// High-Detail NATO Tactical Operations Chart (Mission Briefing Interactive Planner + Command Screen + Shift+M In-Flight Map)
// Covers Iceland and the 200 NM east offshore strike envelope (x: -150 km .. +900 km, y: -150 km .. +400 km from Keflavík).

export const THEATER_BOUNDS = {
  xMin: -150_000,
  xMax: 900_000,
  yMin: -150_000,
  yMax: 400_000,
} as const;

export const OSLO_THEATER_BOUNDS = {
  xMin: -150_000,
  xMax: 150_000,
  yMin: -210_000,
  yMax: 145_000,
} as const;

export function theaterBoundsForPack(packId?: TheaterPackId | null): MapViewport {
  return packId === 'oslo-1986' ? OSLO_THEATER_BOUNDS : THEATER_BOUNDS;
}

const X_MIN = THEATER_BOUNDS.xMin;
const X_MAX = THEATER_BOUNDS.xMax;
const Y_MIN = THEATER_BOUNDS.yMin;
const Y_MAX = THEATER_BOUNDS.yMax;

const NM_M = 1852;
const MAJOR_AIRFIELDS = new Set([
  'BIKF', 'BIRK', 'BIAR', 'BIEG', 'BIHN', 'BIIS', 'BIVM',
  'ENGM', 'ENFB', 'ENRY', 'ENTO', 'ENKJ', 'ENNO', 'ENSN',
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

/** Detailed fallback coastline polygon of Iceland (game metres east/north of Keflavík) when DEM isn't loaded yet. */
const ICELAND_COAST: ReadonlyArray<[number, number]> = [
  [-6_000, -19_000], [10_000, -14_000], [31_000, 15_000], [27_000, 40_000], [15_000, 62_000],
  [-12_000, 74_000], [-56_000, 91_000], [-42_000, 108_000], [-6_000, 118_000], [-28_000, 148_000],
  [-68_000, 175_000], [-74_000, 205_000], [-42_000, 232_000], [-18_000, 260_000], [18_000, 250_000],
  [40_000, 210_000], [72_000, 198_000], [98_000, 215_000], [122_000, 245_000], [160_000, 248_000],
  [192_000, 224_000], [208_000, 198_000], [228_000, 245_000], [268_000, 268_000], [312_000, 262_000],
  [355_000, 268_000], [395_000, 248_000], [430_000, 205_000], [442_000, 165_000], [432_000, 128_000],
  [404_000, 96_000], [368_000, 60_000], [335_000, 35_000], [295_000, 12_000], [248_000, -14_000],
  [198_000, -34_000], [148_000, -40_000], [98_000, -24_000], [52_000, -18_000], [16_000, -19_000],
];

/** Iconic Icelandic glaciers for fallback vector rendering (center x, y, rx, ry, rotRad, label). */
const ICELAND_GLACIERS: ReadonlyArray<{ x: number; y: number; rx: number; ry: number; rot: number; name: string }> = [
  { x: 278_000, y: 62_000, rx: 64_000, ry: 42_000, rot: -0.22, name: 'Vatnajökull' },
  { x: 174_000, y: 98_000, rx: 22_000, ry: 17_000, rot: 0.1, name: 'Hofsjökull' },
  { x: 112_000, y: 84_000, rx: 26_000, ry: 13_000, rot: -0.58, name: 'Langjökull' },
  { x: 172_000, y: -15_000, rx: 16_000, ry: 11_000, rot: 0.1, name: 'Mýrdalsjökull' },
];

/** Iceland Ring Road (Route 1) waypoints for authentic Cold War ground-corridor reference. */
const RING_ROAD: ReadonlyArray<[number, number]> = [
  [-886, 1], [32_271, 18_183], [78_448, -5_771], [176_000, -31_000], [313_369, 22_880],
  [356_404, 47_600], [381_899, 169_465], [290_000, 188_000], [206_482, 196_684], [116_000, 174_000],
  [65_000, 122_000], [45_000, 68_000], [32_271, 18_183],
];

// Cached high-resolution topographic relief bitmap keyed by bounds + groundAt reference so dragging waypoints is 60 fps!
const terrainCaches = new Map<string, WeakMap<(x: number, y: number) => number, HTMLCanvasElement>>();

function projectLatLonLocal(lat: number, lon: number, originLat: number, originLon: number): [number, number] {
  const mPerLat = 111_412;
  const mPerLon = 111_320 * Math.cos((originLat * Math.PI) / 180);
  return [(lon - originLon) * mPerLon, (lat - originLat) * mPerLat];
}

function getTerrainBitmap(groundAt: (x: number, y: number) => number, bounds: MapViewport = THEATER_BOUNDS): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const bKey = `${bounds.xMin}:${bounds.xMax}:${bounds.yMin}:${bounds.yMax}`;
  let terrainCache = terrainCaches.get(bKey);
  if (!terrainCache) {
    terrainCache = new WeakMap();
    terrainCaches.set(bKey, terrainCache);
  }
  const cached = terrainCache.get(groundAt);
  if (cached) return cached;

  const cw = 480;
  const ch = 252;
  const off = document.createElement('canvas');
  off.width = cw;
  off.height = ch;
  const ctx = off.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(cw, ch);
  const data = img.data;
  const dxM = (bounds.xMax - bounds.xMin) / cw;
  const dyM = (bounds.yMax - bounds.yMin) / ch;

  // Pre-sample height grid so hillshading and coastal shelf detection are super crisp
  const hGrid = new Float32Array(cw * ch);
  for (let py = 0; py < ch; py++) {
    const y = bounds.yMax - (py + 0.5) * dyM;
    for (let px = 0; px < cw; px++) {
      const x = bounds.xMin + (px + 0.5) * dxM;
      hGrid[py * cw + px] = groundAt(x, y);
    }
  }

  for (let py = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++) {
      const idx = py * cw + px;
      const h = hGrid[idx]!;
      const o = idx * 4;
      if (h <= 0.5) {
        // Ocean bathymetry: brighter coastal shelf near land, deep Cold War naval slate farther east
        let nearLand = false;
        const r = 3;
        for (let oy = -r; oy <= r && !nearLand; oy += 2) {
          const ny = py + oy;
          if (ny < 0 || ny >= ch) continue;
          for (let ox = -r; ox <= r; ox += 2) {
            const nx = px + ox;
            if (nx < 0 || nx >= cw) continue;
            if (hGrid[ny * cw + nx]! > 1.0) { nearLand = true; break; }
          }
        }
        const grad = px / cw;
        if (nearLand) {
          data[o] = 14;
          data[o + 1] = 48;
          data[o + 2] = 74;
        } else {
          data[o] = Math.round(7 + (1 - grad) * 4);
          data[o + 1] = Math.round(25 + (1 - grad) * 9);
          data[o + 2] = Math.round(42 + (1 - grad) * 14);
        }
        data[o + 3] = 255;
      } else {
        // Check coastline edge for crisp shoreline highlight
        const hL = px > 0 ? hGrid[idx - 1]! : h;
        const hR = px < cw - 1 ? hGrid[idx + 1]! : h;
        const hU = py > 0 ? hGrid[idx - cw]! : h;
        const hD = py < ch - 1 ? hGrid[idx + cw]! : h;
        const isCoast = hL <= 0.5 || hR <= 0.5 || hU <= 0.5 || hD <= 0.5;
        if (isCoast) {
          data[o] = 104;
          data[o + 1] = 166;
          data[o + 2] = 148;
          data[o + 3] = 255;
          continue;
        }
        // Hypsometric military chart elevation ramp + NW hillshade
        const slopeX = (hR - hL) / (2 * dxM);
        const slopeY = (hU - hD) / (2 * dyM);
        const shade = Math.max(0.72, Math.min(1.26, 1.0 + (-slopeX * 1.1 + slopeY * 0.9) * 3.2));

        let rCol: number, gCol: number, bCol: number;
        if (h < 180) {
          rCol = 30; gCol = 62; bCol = 47; // Lowland coastal moss
        } else if (h < 480) {
          rCol = 46; gCol = 74; bCol = 53; // Foothills & river valleys
        } else if (h < 820) {
          rCol = 74; gCol = 82; bCol = 64; // Basalt interior highland plateau
        } else if (h < 1120) {
          rCol = 104; gCol = 100; bCol = 86; // Volcanic ridges
        } else {
          rCol = 186; gCol = 208; bCol = 222; // Icelandic glaciers & icecaps!
        }
        data[o] = Math.min(255, Math.round(rCol * shade));
        data[o + 1] = Math.min(255, Math.round(gCol * shade));
        data[o + 2] = Math.min(255, Math.round(bCol * shade));
        data[o + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  terrainCache.set(groundAt, off);
  return off;
}

export function drawBaseTheater(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  layers: MapLayerOptions,
  groundAt?: (x: number, y: number) => number,
  bounds: MapViewport = THEATER_BOUNDS,
  packId: TheaterPackId = 'iceland-1986',
  mapVectors?: WorldMapVectors | null,
): void {
  const pack = theaterPackById(packId);
  const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
  const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
  const pxPerM = W / (vp.xMax - vp.xMin);

  // Ocean backdrop
  const seaGrad = ctx.createLinearGradient(0, 0, W, H);
  seaGrad.addColorStop(0, '#071b2d');
  seaGrad.addColorStop(0.6, '#081f33');
  seaGrad.addColorStop(1, '#051423');
  ctx.fillStyle = seaGrad;
  ctx.fillRect(0, 0, W, H);

  // Topographic relief (real DEM when available, detailed vector coastline fallback otherwise)
  if (layers.terrain) {
    const bmp = groundAt ? getTerrainBitmap(groundAt, bounds) : null;
    if (bmp) {
      const sx = ((vp.xMin - bounds.xMin) / (bounds.xMax - bounds.xMin)) * bmp.width;
      const sy = ((bounds.yMax - vp.yMax) / (bounds.yMax - bounds.yMin)) * bmp.height;
      const sw = ((vp.xMax - vp.xMin) / (bounds.xMax - bounds.xMin)) * bmp.width;
      const sh = ((vp.yMax - vp.yMin) / (bounds.yMax - bounds.yMin)) * bmp.height;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, W, H);
    } else if (mapVectors && mapVectors.coastlines.length > 0) {
      ctx.save();
      ctx.fillStyle = '#243e31';
      ctx.strokeStyle = 'rgba(122,192,168,0.62)';
      ctx.lineWidth = 1.5;
      for (const ring of mapVectors.coastlines) {
        if (ring.length < 3) continue;
        ctx.beginPath();
        ring.forEach(([la, lo], i) => {
          const [lx, ly] = projectLatLonLocal(la, lo, mapVectors.origin.lat, mapVectors.origin.lon);
          const px = pxOf(lx), py = pyOf(ly);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = '#092236';
      for (const lake of mapVectors.inlandWaters) {
        if (lake.length < 3) continue;
        ctx.beginPath();
        lake.forEach(([la, lo], i) => {
          const [lx, ly] = projectLatLonLocal(la, lo, mapVectors.origin.lat, mapVectors.origin.lon);
          const px = pxOf(lx), py = pyOf(ly);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    } else if (pack.isIceland) {
      ctx.save();
      ctx.fillStyle = '#243e31';
      ctx.strokeStyle = 'rgba(122,192,168,0.62)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ICELAND_COAST.forEach(([x, y], i) => {
        const px = pxOf(x), py = pyOf(y);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Glaciers & icecaps
      for (const gl of ICELAND_GLACIERS) {
        const gx = pxOf(gl.x), gy = pyOf(gl.y);
        const rx = gl.rx * pxPerM;
        const ry = gl.ry * (H / (vp.yMax - vp.yMin));
        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(gl.rot);
        ctx.fillStyle = 'rgba(190, 214, 228, 0.45)';
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    } else {
      // Built-in Oslo & Skagerrak coastal fjord silhouette when DEM & map_vectors aren't loaded yet
      ctx.save();
      ctx.fillStyle = '#243e31';
      ctx.fillRect(pxOf(bounds.xMin), pyOf(bounds.yMax), W, H);
      ctx.fillStyle = '#071b2d';
      ctx.strokeStyle = 'rgba(122,192,168,0.62)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      OSLOFJORD_COAST_POLYLINE.forEach(([la, lo], i) => {
        const [lx, ly] = projectLatLonLocal(la, lo, pack.originLat, pack.originLon);
        const px = pxOf(lx), py = pyOf(ly);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      const br = projectLatLonLocal(58.0, 12.6, pack.originLat, pack.originLon);
      const bl = projectLatLonLocal(58.0, 8.2, pack.originLat, pack.originLon);
      ctx.lineTo(pxOf(br[0]), pyOf(br[1]));
      ctx.lineTo(pxOf(bl[0]), pyOf(bl[1]));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (pack.isIceland) {
      // Subtle glacier labels when zoomed in or at theater scale
      ctx.save();
      ctx.font = 'italic 9px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(210, 232, 245, 0.62)';
      for (const gl of ICELAND_GLACIERS) {
        const gx = pxOf(gl.x), gy = pyOf(gl.y);
        if (gx > 20 && gx < W - 60 && gy > 16 && gy < H - 16) {
          ctx.fillText(gl.name, gx - 24, gy + 3);
        }
      }
      ctx.restore();

      // Iceland Ring Road (Route 1)
      ctx.save();
      ctx.strokeStyle = 'rgba(215, 188, 128, 0.30)';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      RING_ROAD.forEach(([x, y], i) => {
        const px = pxOf(x), py = pyOf(y);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }
  }

  // Tactical 50 NM / 100 km grid + lat/lon graticule ticks anchored to pack origin
  if (layers.grid) {
    ctx.save();
    const spanM = vp.xMax - vp.xMin;
    const stepM = spanM < 450_000 ? 50_000 : 100_000;
    const mPerLat = 111_132;
    const mPerLon = 111_320 * Math.cos((pack.originLat * Math.PI) / 180);
    ctx.strokeStyle = 'rgba(130,192,232,0.13)';
    ctx.lineWidth = 1;
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(150,196,224,0.52)';
    const xStart = Math.ceil(vp.xMin / stepM) * stepM;
    for (let x = xStart; x <= vp.xMax; x += stepM) {
      const xx = pxOf(x);
      ctx.beginPath(); ctx.moveTo(xx, 0); ctx.lineTo(xx, H); ctx.stroke();
      const lonDeg = pack.originLon + x / mPerLon;
      const lonLabel = lonDeg < 0 ? `${Math.abs(lonDeg).toFixed(0)}°W` : `${lonDeg.toFixed(1)}°E`;
      if (xx > 34 && xx < W - 40) ctx.fillText(lonLabel, xx + 3, H - 6);
    }
    const yStart = Math.ceil(vp.yMin / stepM) * stepM;
    for (let y = yStart; y <= vp.yMax; y += stepM) {
      const yy = pyOf(y);
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
      const latN = pack.originLat + y / mPerLat;
      if (yy > 18 && yy < H - 20) ctx.fillText(`${latN.toFixed(1)}°N`, 6, yy - 3);
    }
    ctx.restore();
  }

  if (pack.isIceland) {
    // 12 NM Icelandic Territorial Waters line
    const x12 = pxOf(EAST_COAST_X_M + TERRITORIAL_12NM_M);
    ctx.save();
    ctx.strokeStyle = 'rgba(110,215,255,0.48)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x12, pyOf(275_000));
    ctx.lineTo(x12, pyOf(95_000));
    ctx.lineTo(pxOf(356_404 + TERRITORIAL_12NM_M), pyOf(26_000));
    ctx.lineTo(pxOf(175_000), pyOf(-90_000));
    ctx.stroke();
    if (x12 > 10 && x12 < W - 120) {
      ctx.fillStyle = 'rgba(124,224,255,0.82)';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillText('12 NM TERRITORIAL', x12 + 5, Math.max(24, pyOf(256_000)));
    }
    ctx.restore();

    // 200 NM East engagement boundary
    const x200 = pxOf(ENVELOPE_200NM_X_M);
    if (x200 > 0 && x200 < W) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,190,74,0.58)';
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(x200, 0); ctx.lineTo(x200, H); ctx.stroke();
      ctx.fillStyle = '#ffd24a';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillText('200 NM OFFSHORE', Math.max(8, x200 - 118), 18);
      ctx.restore();
    }

    // NATO Bullseye anchor + fixed IADS GCI radar domes (H-1 Rockville, H-3 Stokksnes)
    ctx.save();
    const bx = pxOf(ICELAND_BULLSEYE.x);
    const by = pyOf(ICELAND_BULLSEYE.y);
    ctx.strokeStyle = 'rgba(102, 204, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    for (const ringNm of [50, 100]) {
      ctx.beginPath();
      ctx.arc(bx, by, ringNm * NM_M * pxPerM, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(102, 204, 255, 0.75)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(bx, by, 6, 0, Math.PI * 2);
    ctx.moveTo(bx - 10, by); ctx.lineTo(bx + 10, by);
    ctx.moveTo(bx, by - 10); ctx.lineTo(bx, by + 10);
    ctx.stroke();
    ctx.fillStyle = '#8ee0ff';
    ctx.font = 'bold 9px ui-monospace, monospace';
    ctx.fillText('BULLSEYE', bx + 9, by - 6);

    for (const site of ICELAND_GCI_SITES) {
      const sx = pxOf(site.pos.x);
      const sy = pyOf(site.pos.y);
      ctx.fillStyle = '#66ccff';
      ctx.beginPath();
      ctx.arc(sx, sy, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '8.5px ui-monospace, monospace';
      ctx.fillText(`GCI ${site.id}`, sx + 5, sy + 3);
    }
    ctx.restore();
  } else {
    // Oslo / Skagerrak 12 NM entrance line + Pack Bullseye & GCI Sites
    const y12 = pyOf(OSLO_TERRITORIAL_LIMIT_Y_M);
    if (y12 > 12 && y12 < H - 12) {
      ctx.save();
      ctx.strokeStyle = 'rgba(110,215,255,0.48)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(0, y12); ctx.lineTo(W, y12); ctx.stroke();
      ctx.fillStyle = 'rgba(124,224,255,0.82)';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillText('12 NM OSLOFJORD APPROACH', 14, y12 - 5);
      ctx.restore();
    }

    ctx.save();
    const [bxM, byM] = projectLatLonLocal(pack.bullseye.lat, pack.bullseye.lon, pack.originLat, pack.originLon);
    const bx = pxOf(bxM);
    const by = pyOf(byM);
    ctx.strokeStyle = 'rgba(102, 204, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    for (const ringNm of [30, 60]) {
      ctx.beginPath();
      ctx.arc(bx, by, ringNm * NM_M * pxPerM, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(102, 204, 255, 0.75)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(bx, by, 6, 0, Math.PI * 2);
    ctx.moveTo(bx - 10, by); ctx.lineTo(bx + 10, by);
    ctx.moveTo(bx, by - 10); ctx.lineTo(bx, by + 10);
    ctx.stroke();
    ctx.fillStyle = '#8ee0ff';
    ctx.font = 'bold 9px ui-monospace, monospace';
    ctx.fillText(`BULL · ${pack.bullseye.label}`, bx + 9, by - 6);

    for (const site of pack.gciSites) {
      const [sxM, syM] = projectLatLonLocal(site.lat, site.lon, pack.originLat, pack.originLon);
      const sx = pxOf(sxM);
      const sy = pyOf(syM);
      ctx.fillStyle = '#66ccff';
      ctx.beginPath();
      ctx.arc(sx, sy, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '8.5px ui-monospace, monospace';
      ctx.fillText(`GCI ${site.label}`, sx + 5, sy + 3);
    }
    ctx.restore();
  }
}

/** Draw soft translucent synoptic cloud decks and active rain/storm fronts onto the theater map. */
function drawWeatherOverlay(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  map: WeatherMap,
  driftE = 0,
  driftN = 0,
): void {
  const cols = 64;
  const rows = 36;
  const cellW = W / cols + 1;
  const cellH = H / rows + 1;
  ctx.save();
  for (let r = 0; r < rows; r++) {
    const northM = vp.yMax - ((r + 0.5) / rows) * (vp.yMax - vp.yMin);
    const py = (r / rows) * H;
    for (let c = 0; c < cols; c++) {
      const eastM = vp.xMin + ((c + 0.5) / cols) * (vp.xMax - vp.xMin);
      const px = (c / cols) * W;
      const s = sampleWeatherMap(map, eastM, northM, driftE, driftN);
      if (s.cover > 0.25) {
        const a = Math.min(0.24, (s.cover - 0.25) * 0.30);
        ctx.fillStyle = `rgba(210,228,245,${a.toFixed(3)})`;
        ctx.fillRect(px, py, cellW, cellH);
      }
      if (s.precip > 0.14) {
        const a = Math.min(0.40, (s.precip - 0.12) * 0.50);
        ctx.fillStyle = s.precip > 0.65
          ? `rgba(255,184,76,${a.toFixed(3)})`
          : s.precip > 0.35
            ? `rgba(74,218,175,${a.toFixed(3)})`
            : `rgba(88,184,242,${a.toFixed(3)})`;
        ctx.fillRect(px, py, cellW, cellH);
      }
    }
  }
  ctx.restore();
}

/** Draw a military scale bar (bottom-left) and crisp North compass rose (top-right). */
function drawChartChrome(ctx: CanvasRenderingContext2D, W: number, H: number, vp: MapViewport): void {
  const pxPerM = W / (vp.xMax - vp.xMin);
  // Choose clean NM scale bar length (25, 50, or 100 NM)
  const rawNm = 120 / (NM_M * pxPerM);
  const barNm = rawNm > 75 ? 100 : rawNm > 35 ? 50 : 25;
  const barPx = barNm * NM_M * pxPerM;

  ctx.save();
  // Scale bar pill
  const sx = 12;
  const sy = H - 22;
  ctx.fillStyle = 'rgba(6, 16, 26, 0.72)';
  ctx.fillRect(sx - 5, sy - 14, barPx + 42, 20);
  ctx.strokeStyle = 'rgba(155, 208, 240, 0.75)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(sx, sy); ctx.lineTo(sx + barPx, sy);
  ctx.moveTo(sx, sy - 4); ctx.lineTo(sx, sy + 2);
  ctx.moveTo(sx + barPx * 0.5, sy - 3); ctx.lineTo(sx + barPx * 0.5, sy + 2);
  ctx.moveTo(sx + barPx, sy - 4); ctx.lineTo(sx + barPx, sy + 2);
  ctx.stroke();
  ctx.fillStyle = '#c8e4f5';
  ctx.font = 'bold 9.5px ui-monospace, monospace';
  ctx.fillText(`0`, sx - 2, sy - 5);
  ctx.fillText(`${barNm} NM`, sx + barPx - 14, sy - 5);

  // Compact compass rose (top-right)
  const cx = W - 26;
  const cy = 32;
  ctx.fillStyle = 'rgba(6, 16, 26, 0.68)';
  ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(140, 200, 238, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - 11); ctx.lineTo(cx, cy + 11);
  ctx.moveTo(cx - 11, cy); ctx.lineTo(cx + 11, cy);
  ctx.stroke();
  ctx.fillStyle = '#ffd24a';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 13); ctx.lineTo(cx - 3.5, cy - 5); ctx.lineTo(cx + 3.5, cy - 5);
  ctx.closePath(); ctx.fill();
  ctx.font = 'bold 8.5px ui-monospace, monospace';
  ctx.fillText('N', cx - 3, cy - 17);
  ctx.restore();
}

/** Draw a custom multi-leg flight plan with directional arrowheads, leg bearing/NM pills, and interactive handles. */
function drawPlannedRoute(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  waypoints: ReadonlyArray<PlannedWaypoint>,
  opts: {
    selectedId?: string | null;
    hoveredId?: string | null;
    addPreviewPos?: { x: number; y: number } | null;
    legThreats?: RouteThreatReport | null;
    interactive?: boolean;
  } = {},
): void {
  if (waypoints.length === 0) return;
  const pts = waypoints.map((w) => ({ w, ...worldToCanvas(w.x, w.y, vp, W, H) }));
  const tgtIdx = waypoints.findIndex((w) => w.kind === 'target');

  ctx.save();
  // 1. Draw route legs (outbound solid/dashed emerald or amber if low-level; return leg cool cyan-green)
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const isReturn = tgtIdx >= 0 && i > tgtIdx;
    const isAttackLeg = b.w.kind === 'target';
    const isLow = b.w.altitudeFt > 0 && b.w.altitudeFt <= 2500;
    const strokeCol = isAttackLeg
      ? '#ffd24a'
      : isReturn
        ? 'rgba(104, 214, 255, 0.85)'
        : isLow
          ? '#ffad4d'
          : '#7dff8e';

    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = isAttackLeg ? 2.6 : 2.1;
    ctx.setLineDash(isReturn ? [6, 4] : isAttackLeg ? [] : [8, 4]);
    ctx.beginPath();
    ctx.moveTo(a.px, a.py);
    ctx.lineTo(b.px, b.py);
    ctx.stroke();
    ctx.setLineDash([]);

    // Highlight exact SAM-exposed sub-segments along this leg in bold crimson
    const legReport = opts.legThreats?.legs[i - 1];
    if (legReport && legReport.segments.length > 0) {
      for (const seg of legReport.segments) {
        if (seg.ring.kind === 'cap') continue;
        const x0 = a.px + (b.px - a.px) * seg.t0;
        const y0 = a.py + (b.py - a.py) * seg.t0;
        const x1 = a.px + (b.px - a.px) * seg.t1;
        const y1 = a.py + (b.py - a.py) * seg.t1;
        ctx.strokeStyle = 'rgba(255, 58, 52, 0.36)';
        ctx.lineWidth = 7.5;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.strokeStyle = '#ff4b45';
        ctx.lineWidth = 2.8;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Midpoint directional arrow + compact bearing/distance badge when leg is long enough on screen
    const segPx = Math.hypot(b.px - a.px, b.py - a.py);
    if (segPx >= 28) {
      const mx = (a.px + b.px) * 0.5;
      const my = (a.py + b.py) * 0.5;
      const ang = Math.atan2(b.py - a.py, b.px - a.px);
      ctx.fillStyle = strokeCol;
      ctx.beginPath();
      ctx.moveTo(mx + Math.cos(ang) * 6, my + Math.sin(ang) * 6);
      ctx.lineTo(mx + Math.cos(ang + 2.55) * 6, my + Math.sin(ang + 2.55) * 6);
      ctx.lineTo(mx + Math.cos(ang - 2.55) * 6, my + Math.sin(ang - 2.55) * 6);
      ctx.closePath();
      ctx.fill();

      if (opts.interactive && segPx >= 64) {
        const legNm = Math.round(Math.hypot(b.w.x - a.w.x, b.w.y - a.w.y) / NM_M);
        const brg = bearingDegBetween(a.w.x, a.w.y, b.w.x, b.w.y);
        const tag = `${String(brg).padStart(3, '0')}° · ${legNm} NM`;
        ctx.font = 'bold 9px ui-monospace, monospace';
        const tw = ctx.measureText(tag).width;
        // Offset badge slightly perpendicular to segment
        const ox = -Math.sin(ang) * 12;
        const oy = Math.cos(ang) * 12;
        ctx.fillStyle = 'rgba(6, 16, 26, 0.80)';
        ctx.fillRect(mx + ox - tw * 0.5 - 3, my + oy - 7, tw + 6, 13);
        ctx.fillStyle = strokeCol;
        ctx.fillText(tag, mx + ox - tw * 0.5, my + oy + 2.5);
      }
    }
  }

  // 2. Optional add-waypoint cursor preview
  if (opts.addPreviewPos) {
    const p = worldToCanvas(opts.addPreviewPos.x, opts.addPreviewPos.y, vp, W, H);
    ctx.strokeStyle = 'rgba(125, 255, 142, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(p.px, p.py, 9, 0, Math.PI * 2);
    ctx.moveTo(p.px - 14, p.py); ctx.lineTo(p.px + 14, p.py);
    ctx.moveTo(p.px, p.py - 14); ctx.lineTo(p.px, p.py + 14);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#7dff8e';
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    ctx.fillText('+ CLICK TO ADD WP', p.px + 12, p.py - 6);
  }

  // 3. Draw waypoint nodes & interactive handles
  for (const { w, px, py } of pts) {
    const sel = opts.selectedId === w.id;
    const hov = opts.hoveredId === w.id;
    if (sel || hov) {
      ctx.strokeStyle = sel ? '#ffffff' : 'rgba(125,255,142,0.85)';
      ctx.lineWidth = sel ? 2 : 1.5;
      ctx.beginPath();
      ctx.arc(px, py, w.kind === 'target' ? 16 : 12, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (w.kind === 'target') {
      ctx.strokeStyle = '#ffd24a';
      ctx.lineWidth = 2.2;
      ctx.strokeRect(px - 10, py - 10, 20, 20);
      ctx.beginPath();
      ctx.moveTo(px - 14, py); ctx.lineTo(px - 6, py);
      ctx.moveTo(px + 6, py); ctx.lineTo(px + 14, py);
      ctx.moveTo(px, py - 14); ctx.lineTo(px, py - 6);
      ctx.moveTo(px, py + 6); ctx.lineTo(px, py + 14);
      ctx.stroke();
      ctx.fillStyle = '#ffd24a';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillText(`${w.code}: ${w.label.slice(0, 22)}`, px + 14, py + 4);
    } else if (w.kind === 'home' || w.kind === 'rtb') {
      ctx.strokeStyle = '#5ed4ff';
      ctx.fillStyle = '#091f31';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 6.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#7ce2ff';
      ctx.font = 'bold 9.5px ui-monospace, monospace';
      const yOff = w.kind === 'rtb' ? 17 : -10;
      ctx.fillText(`${w.code} ${w.airfieldId ?? ''}`.trim(), px + 9, py + yOff);
    } else if (w.kind === 'ip') {
      ctx.fillStyle = hov || sel ? '#9dffab' : '#7dff8e';
      ctx.strokeStyle = '#061824';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, py - 8); ctx.lineTo(px + 8, py); ctx.lineTo(px, py + 8); ctx.lineTo(px - 8, py);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#d7ffe0';
      ctx.font = 'bold 10px ui-monospace, monospace';
      ctx.fillText(`IP (${w.altitudeFt >= 1000 ? `${Math.round(w.altitudeFt / 1000)}k` : `${w.altitudeFt}ft`})`, px + 11, py + 4);
    } else {
      const col = w.kind === 'egress' ? '#68d6ff' : '#7dff8e';
      ctx.fillStyle = hov || sel ? '#ffffff' : col;
      ctx.strokeStyle = '#061824';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = 'bold 9.5px ui-monospace, monospace';
      const altTxt = w.altitudeFt >= 1000 ? `${Math.round(w.altitudeFt / 1000)}k` : `${w.altitudeFt}ft`;
      ctx.fillText(`${w.code} (${altTxt})`, px + 9, py - 6);
    }
  }
  ctx.restore();
}

/** Draw a racetrack AWACS station icon and dashed oval on a theater chart canvas. */
function drawAwacsOrbit(
  ctx: CanvasRenderingContext2D,
  orbit: AwacsOrbitPlan,
  pxOf: (x: number) => number,
  pyOf: (y: number) => number,
  pxPerM: number,
  team: 'blue' | 'red',
): void {
  const cx = pxOf(orbit.x);
  const cy = pyOf(orbit.y);
  const halfLenPx = Math.max(12, Math.min(46, orbit.legM * 0.42 * pxPerM));
  const halfWidPx = Math.max(7, Math.min(20, orbit.radiusM * 0.35 * pxPerM));
  const hdgRad = (orbit.headingDeg * Math.PI) / 180;
  const col = team === 'blue' ? 'rgba(94, 224, 255, 0.72)' : 'rgba(255, 108, 128, 0.68)';
  const fill = team === 'blue' ? 'rgba(94, 224, 255, 0.08)' : 'rgba(255, 108, 128, 0.07)';
  const textCol = team === 'blue' ? '#8ce9ff' : '#ff9aad';

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(hdgRad);
  ctx.fillStyle = fill;
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  ctx.ellipse(0, 0, halfWidPx, halfLenPx, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  ctx.save();
  ctx.fillStyle = textCol;
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = 'bold 8.5px ui-monospace, monospace';
  ctx.fillText(`AWACS ${orbit.label}`, cx + 6, cy - 5);
  ctx.restore();
}

/** Draw a compact QRA alert pill beside a fighter airfield on a tactical chart. */
function drawQraBadge(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  text: string,
  state: 'ready' | 'scrambling' | 'airborne' | 'neutralized',
  team: 'blue' | 'red',
): void {
  if (state === 'neutralized') return;
  const fg = state === 'scrambling'
    ? '#ffd24a'
    : state === 'airborne'
      ? '#9fb8c8'
      : team === 'blue'
        ? '#7de8ff'
        : '#ff9b8f';
  const bg = state === 'scrambling'
    ? 'rgba(255, 210, 74, 0.22)'
    : team === 'blue'
      ? 'rgba(18, 48, 72, 0.85)'
      : 'rgba(64, 20, 24, 0.85)';
  ctx.save();
  ctx.font = 'bold 8px ui-monospace, monospace';
  const w = Math.max(36, ctx.measureText(text).width + 8);
  const bx = ax + 6;
  const by = ay + 6;
  ctx.fillStyle = bg;
  ctx.strokeStyle = fg;
  ctx.lineWidth = 0.9;
  ctx.fillRect(bx, by, w, 12);
  ctx.strokeRect(bx, by, w, 12);
  ctx.fillStyle = fg;
  ctx.fillText(text, bx + 4, by + 9);
  ctx.restore();
}

/** Draw the live Operation Northern Watch Strategic Map onto a canvas (Command Screen or Interactive Briefing Planner). */
export function drawCampaignStrategicMap(
  canvas: HTMLCanvasElement,
  c: CampaignState,
  mission: GeneratedMission | null,
  fuelPlan?: MissionFuelPlan | null,
  options: StrategicMapOptions = {},
): void {
  const pack = theaterPackById(c.packId);
  const bounds = theaterBoundsForPack(pack.id);
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width;
  const H = canvas.height;
  const vp = options.viewport ?? bounds;
  const layers: MapLayerOptions = { ...DEFAULT_MAP_LAYERS, ...options.layers };
  const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
  const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
  const pxPerM = W / (vp.xMax - vp.xMin);

  ctx.clearRect(0, 0, W, H);
  drawBaseTheater(ctx, W, H, vp, layers, options.groundAt, bounds, pack.id, options.mapVectors);

  const homeAf = c.airfields.find((a) => a.id === pack.homeBase);
  const homeX = homeAf?.x ?? 0;
  const homeY = homeAf?.y ?? 0;

  // Overlay this turn's weather, the same map the flight uses
  if (layers.weather) {
    drawWeatherOverlay(ctx, W, H, vp, campaignWeatherSetup(c).map);
  }

  // Selected Aircraft Unrefueled Combat Radius Ring from Main Home Airfield
  if (layers.fuelRing && fuelPlan && mission?.kind !== 'EVACUATION') {
    const bx = pxOf(homeX);
    const by = pyOf(homeY);
    const rPx = fuelPlan.combatRadiusNm * NM_M * pxPerM;
    const ringCol = fuelPlan.verdict === 'insufficient'
      ? 'rgba(255, 92, 92, 0.78)'
      : fuelPlan.verdict === 'tight'
        ? 'rgba(255, 210, 74, 0.72)'
        : 'rgba(125, 255, 142, 0.44)';
    ctx.save();
    ctx.strokeStyle = ringCol;
    ctx.lineWidth = fuelPlan.verdict === 'ok' ? 1.3 : 2.0;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.arc(bx, by, rPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = ringCol;
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    const labelX = Math.max(12, Math.min(W - 210, bx + rPx * 0.68));
    const labelY = Math.max(26, Math.min(H - 30, by - rPx * 0.54));
    ctx.fillText(`${fuelPlan.aircraftId.toUpperCase()} COMBAT RADIUS (${fuelPlan.combatRadiusNm} NM)`, labelX, labelY);
    ctx.restore();
  }

  // Combat quick start: the West is NATO's and the East is Soviet; nobody is marching on Reykjavík in one sortie.
  if (options.holdLineXM !== undefined) {
    const lx = pxOf(options.holdLineXM);
    const top = pyOf(268_000), bottom = pyOf(-55_000);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,210,74,0.85)';
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 6]);
    ctx.beginPath(); ctx.moveTo(lx, top); ctx.lineTo(lx, bottom); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = 'bold 10.5px ui-monospace, monospace';
    const ly = Math.max(16, Math.min(H - 12, top - 6));
    ctx.textAlign = 'right';
    ctx.fillStyle = '#5ed4ff';
    ctx.fillText('NATO ◄', lx - 6, ly);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ff6b63';
    ctx.fillText('► SOVIET', lx + 6, ly);
    ctx.restore();
  }

  // Active ground frontlines converging on Reykjavík (BIRK)
  for (const f of c.fronts) {
    if (!f.active || options.holdLineXM !== undefined) continue;
    const fRate = computeFrontAdvanceRate(c, f, 0);
    const counterPush = (fRate.counterPushPct ?? 0) > 0;
    ctx.save();
    ctx.strokeStyle = counterPush ? 'rgba(94,212,255,0.78)' : 'rgba(255,95,87,0.78)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    const pos = frontPosition(f);
    f.route.forEach((pt, idx) => {
      const px = pxOf(pt.x), py = pyOf(pt.y);
      if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
    // Dropped bridges ahead on this road: a gap with a bar at each bank.
    for (const x of frontCrossings(c, f.id as 'north' | 'south')) {
      if (!isBridgeDown(c, x.site.id)) continue;
      const bx = pxOf((x.site.x1 + x.site.x2) / 2), by = pyOf((x.site.y1 + x.site.y2) / 2);
      ctx.fillStyle = '#0b1420';
      ctx.fillRect(bx - 5, by - 5, 10, 10);
      ctx.strokeStyle = '#ffc44d';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx - 5, by - 6); ctx.lineTo(bx - 5, by + 6);
      ctx.moveTo(bx + 5, by - 6); ctx.lineTo(bx + 5, by + 6);
      ctx.stroke();
      ctx.fillStyle = '#ffc44d';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillText(`${x.site.river} BRIDGE DOWN`, bx + 9, by - 7);
    }
    const fpx = pxOf(pos.x), fpy = pyOf(pos.y);
    ctx.fillStyle = counterPush ? '#5ed4ff' : '#ff6b63';
    ctx.beginPath();
    ctx.arc(fpx, fpy, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    ctx.fillText(
      counterPush ? `NATO COUNTER-PUSH ► ${pos.sectorName} (${Math.round(f.progressPct)}%)` : `FRONT: ${pos.sectorName} (${Math.round(f.progressPct)}%)`,
      fpx + 8,
      fpy + 3,
    );
    ctx.restore();
  }

  // Airfields colored by live NATO vs Soviet ownership & staged airhead status
  ctx.font = 'bold 10px ui-monospace, monospace';
  for (const af of c.airfields) {
    const ax = pxOf(af.x), ay = pyOf(af.y);
    ctx.fillStyle = af.owner === 'nato' ? '#5ed4ff' : af.owner === 'contested' ? '#ffd24a' : af.operational ? '#ff4040' : '#9aa4ad';
    ctx.beginPath(); ctx.arc(ax, ay, af.id === pack.capitalBase ? 5.2 : 4.2, 0, Math.PI * 2); ctx.fill();
    const stageTag = af.owner === 'contested'
      ? (af.siegeAttackerFaction === 'nato' ? 'LIBERATION SIEGE' : 'UNDER SIEGE')
      : af.owner === 'soviet'
      ? af.airheadStage === 'fighter-ops'
        ? 'RED FIGHTERS'
        : af.airheadStage === 'supplying'
          ? 'RED STAGING'
          : af.airheadStage === 'seized'
            ? 'RED AIRHEAD'
            : af.repairCompleteHour !== null
              ? `CRATERED (~${Math.max(1, Math.round(af.repairCompleteHour - c.elapsedHours))}h)`
              : 'CRATERED'
      : af.id === pack.capitalBase
        ? pack.capitalName.toUpperCase()
        : '';
    const tag = stageTag ? `${af.id} (${stageTag})` : af.id;
    ctx.fillText(tag, ax + 7, ay + 4);
  }

  // Soviet Task Forces & Naval SAM Threat Envelopes
  for (const tf of c.taskForces) {
    const alive = tf.ships.filter((s) => !s.destroyed).length;
    if (alive === 0) continue;
    const tx = pxOf(tf.x), ty = pyOf(tf.y);
    if (layers.threats && c.hostilitiesOpen && tf.role === 'kug') {
      const rM = tf.anchored ? 70_000 : 62_000;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 72, 72, 0.08)';
      ctx.strokeStyle = 'rgba(255, 92, 92, 0.42)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(tx, ty, rM * pxPerM, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.fillStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx, ty - 7); ctx.lineTo(tx + 7, ty); ctx.lineTo(tx, ty + 7); ctx.lineTo(tx - 7, ty);
    ctx.closePath();
    ctx.stroke();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    const nm = pack.isIceland
      ? Math.max(0, Math.round((tf.x - EAST_COAST_X_M) / NM_M))
      : Math.max(0, Math.round((OSLO_TERRITORIAL_LIMIT_Y_M - tf.y) / NM_M));
    const roleTag = tf.role === 'supply'
      ? (tf.landed ? 'SUPPLY SHIPS, EMPTY' : tf.anchored ? 'SUPPLY SHIPS, UNLOADING' : 'SUPPLY SHIPS')
      : tf.role === 'amphibious'
      ? (tf.anchored ? 'DESO LANDING [ANCHORED]' : 'DESO/OKP')
      : tf.role === 'kug'
        ? (tf.anchored ? 'KUG SAM COVER' : 'KUG KIROV/SLAVA')
        : (pack.isIceland ? 'CARRIER KIEV' : 'SKAGERRAK ASW');
    const label = c.hostilitiesOpen
      ? `${roleTag} (${alive})`
      : `? ${roleTag} (${nm} NM E)`;
    ctx.fillText(label, Math.max(8, tx - 72), ty - 11);
  }

  // NATO relief convoys, in blue
  for (const v of c.natoConvoys ?? []) {
    const p = convoyPosition(c, v);
    const n = convoyTransports(v).length;
    if (!p || n === 0) continue;
    const vx = pxOf(p.x), vy = pyOf(p.y);
    ctx.strokeStyle = '#5ed4ff';
    ctx.fillStyle = '#5ed4ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(vx, vy - 7); ctx.lineTo(vx + 7, vy); ctx.lineTo(vx, vy + 7); ctx.lineTo(vx - 7, vy);
    ctx.closePath();
    ctx.stroke();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    ctx.fillText(`RELIEF CONVOY (${n}) ${Math.max(1, Math.round(p.hoursOut))}h`, Math.max(8, vx - 50), vy - 11);
  }

  // Progressive Soviet CAP Rings (starts tight Yak-38M over carrier Kiev/TF -> expands safely west as airheads & fronts advance)
  if (layers.threats) {
    for (const cap of computeSovietCapZones(c)) {
      const cx = pxOf(cap.x), cy = pyOf(cap.y);
      const rPx = cap.radiusM * pxPerM;
      const isCarrier = cap.tier === 'carrier';
      const isBarrier = cap.tier === 'barrier';
      ctx.save();
      ctx.fillStyle = isCarrier
        ? 'rgba(255, 196, 86, 0.07)'
        : isBarrier
          ? 'rgba(255, 72, 118, 0.07)'
          : 'rgba(255, 110, 72, 0.07)';
      ctx.strokeStyle = isCarrier
        ? 'rgba(255, 196, 86, 0.58)'
        : isBarrier
          ? 'rgba(255, 92, 148, 0.56)'
          : 'rgba(255, 122, 82, 0.55)';
      ctx.setLineDash(isCarrier ? [4, 3] : [7, 4]);
      ctx.lineWidth = isCarrier ? 1.3 : 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, rPx, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = 'bold 8.5px ui-monospace, monospace';
      ctx.fillStyle = isCarrier ? '#ffd178' : isBarrier ? '#ff99bd' : '#ff9f7a';
      const rNm = Math.round(cap.radiusM / NM_M);
      ctx.fillText(`${cap.label} (${rNm} NM)`, cx - Math.min(rPx * 0.72, 62), cy + Math.max(14, rPx * 0.62));
      ctx.restore();
    }
  }

  // Dynamic Frontline-Reactive AWACS Orbits & Airfield QRA Readiness Pills
  const awacsOrbits = computeAwacsOrbits(c);
  if (awacsOrbits.nato) {
    drawAwacsOrbit(ctx, awacsOrbits.nato, pxOf, pyOf, pxPerM, 'blue');
  }
  if (awacsOrbits.soviet && layers.threats) {
    drawAwacsOrbit(ctx, awacsOrbits.soviet, pxOf, pyOf, pxPerM, 'red');
  }
  const bikfAf = c.airfields.find((a) => a.id === 'BIKF');
  if (bikfAf && bikfAf.owner === 'nato' && bikfAf.operational && (c.natoAir?.['lightning-f6']?.available ?? 2) >= 2) {
    drawQraBadge(ctx, pxOf(bikfAf.x), pyOf(bikfAf.y), 'QRA 2× F.6', 'ready', 'blue');
  }
  if (layers.threats) {
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational && (af.airheadStage === 'fighter-ops' || af.airheadStage === 'supplying')) {
        const type = selectSovietQraTypeForAirhead(af, sovietAirLiveCounts(c), theaterPackById(c.packId).siegeBase);
        if (type) drawQraBadge(ctx, pxOf(af.x), pyOf(af.y), `QRA 2× ${c.sovietAir[type].label.split(' ')[0]}`, 'ready', 'red');
      }
    }
  }

  // Live Ground Formations & Land SAM Threat / NATO Western Airfield Defence Rings
  for (const fm of c.formations) {
    const alive = fm.units.filter((u) => !u.destroyed).length;
    if (alive === 0) continue;
    const at = natoPosition(c, fm);
    const fx = pxOf(at.x), fy = pyOf(at.y);
    const isNato = fm.faction === 'nato';
    if (layers.threats && fm.kind === 'sam-battery') {
      if (isNato) {
        const hasHawk = fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-launcher')
          && fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-radar');
        const hasRapier = fm.units.some((u) => !u.destroyed && u.typeId === 'rapier-launcher');
        const ringM = hasHawk ? 40_000 : hasRapier ? 8_500 : 0;
        if (ringM > 0) {
          ctx.save();
          ctx.fillStyle = 'rgba(84, 198, 255, 0.08)';
          ctx.strokeStyle = 'rgba(94, 212, 255, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.25;
          ctx.beginPath(); ctx.arc(fx, fy, ringM * pxPerM, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
      } else {
        const hasSa10 = fm.units.some((u) => !u.destroyed && u.typeId.startsWith('sa-10'));
        const hasSa11 = fm.units.some((u) => !u.destroyed && u.typeId.startsWith('sa-11'));
        const ringM = hasSa10 ? 65_000 : hasSa11 ? 32_000 : 24_000;
        ctx.save();
        ctx.fillStyle = 'rgba(255, 130, 67, 0.08)';
        ctx.strokeStyle = 'rgba(255, 148, 67, 0.48)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(fx, fy, ringM * pxPerM, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    if (fm.kind === 'logistics') {
      ctx.save();
      ctx.fillStyle = '#f5c542';
      ctx.strokeStyle = '#1c1400';
      ctx.lineWidth = 1;
      ctx.translate(fx, fy);
      ctx.rotate(Math.PI / 4);
      ctx.fillRect(-3.8, -3.8, 7.6, 7.6);
      ctx.strokeRect(-3.8, -3.8, 7.6, 7.6);
      ctx.restore();
      ctx.font = 'bold 8.5px ui-monospace, monospace';
      ctx.fillStyle = '#ffe082';
      ctx.fillText('SUP', fx + 6, fy + 3);
    } else if (isNato && fm.kind === 'armour-column') {
      ctx.save();
      ctx.fillStyle = '#5ed4ff';
      ctx.strokeStyle = '#e6f9ff';
      ctx.lineWidth = 1.2;
      ctx.fillRect(fx - 4.5, fy - 4.5, 9, 9);
      ctx.strokeRect(fx - 4.5, fy - 4.5, 9, 9);
      ctx.restore();
      ctx.font = 'bold 8.5px ui-monospace, monospace';
      ctx.fillStyle = '#9ee9ff';
      ctx.fillText('NATO', fx + 6, fy + 3);
    } else {
      if (at.located) {
        ctx.fillStyle = isNato ? '#5ed4ff' : fm.kind === 'sam-battery' ? '#ff9f43' : '#ff4d4d';
        ctx.fillRect(fx - 4, fy - 4, 8, 8);
      } else {
        // Somewhere in this circle, say the locals.
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = '#ff9f43';
        ctx.fillStyle = 'rgba(255, 159, 67, 0.16)';
        ctx.beginPath(); ctx.arc(fx, fy, Math.max(5, REPORTED_WITHIN_M * pxPerM), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      if (fm.kind === 'sam-battery' && layers.threats) {
        ctx.font = 'bold 8.5px ui-monospace, monospace';
        ctx.fillStyle = isNato ? '#88e3ff' : '#ffb86b';
        const hasHawk = isNato && fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-launcher');
        ctx.fillText(isNato ? (hasHawk ? 'I-HAWK' : 'RAPIER') : at.located ? 'SAM' : 'SAM reported', fx + 6, fy + 3);
      }
    }
  }

  // Selected Mission Route: custom multi-leg waypoints when supplied, else default BIKF -> IP -> TARGET
  if (options.waypoints && options.waypoints.length > 0) {
    drawPlannedRoute(ctx, W, H, vp, options.waypoints, {
      selectedId: options.selectedWaypointId,
      hoveredId: options.hoveredWaypointId,
      addPreviewPos: options.addPreviewPos,
      legThreats: layers.threats ? options.legThreats : null,
      interactive: options.interactive,
    });
  } else if (mission) {
    const bx = pxOf(0), by = pyOf(0);
    const ix = pxOf(mission.ipX), iy = pyOf(mission.ipY);
    const tx = pxOf(mission.targetX), ty = pyOf(mission.targetY);
    ctx.save();
    ctx.strokeStyle = '#7dff8e';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ix, iy); ctx.lineTo(tx, ty); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = '#7dff8e';
    ctx.beginPath(); ctx.arc(ix, iy, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#ffd24a';
    ctx.strokeRect(tx - 10, ty - 10, 20, 20);
    ctx.fillStyle = '#7dff8e';
    ctx.font = 'bold 10px ui-monospace, monospace';
    if (mission.kind === 'EVACUATION') {
      ctx.fillText('← EVAC WEST TO GREENLAND', Math.max(8, tx - 105), ty - 14);
    } else {
      ctx.fillText('IP', ix - 5, iy + 16);
      ctx.fillStyle = '#ffd24a';
      ctx.fillText(mission.kind, tx + 13, ty + 4);
    }
    ctx.restore();
  }

  // Secondary / Opportunity Target overlay (amber diamond + dashed alternate vector from Primary TGT)
  if (mission?.secondaryTarget && mission.kind !== 'EVACUATION') {
    const sec = mission.secondaryTarget;
    const tx = pxOf(mission.targetX), ty = pyOf(mission.targetY);
    const sx = pxOf(sec.x), sy = pyOf(sec.y);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 184, 77, 0.78)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(sx, sy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffb84d';
    ctx.strokeStyle = '#071828';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 6.5);
    ctx.lineTo(sx + 6.5, sy);
    ctx.lineTo(sx, sy + 6.5);
    ctx.lineTo(sx - 6.5, sy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    ctx.fillStyle = '#ffcf7d';
    const shortSec = sec.name.split(' — ')[0]!.replace(/\s*\([^)]*\)$/, '').slice(0, 26);
    ctx.fillText(`2ND TGT · ${shortSec}`, sx + 9, sy + 3);
    ctx.restore();
  }

  // Optional strategic Fog of War veil showing live NATO GCI/airfield radar coverage vs. unreconnoitered offshore waters
  if (options.fogOfWar) {
    const stratCircles: SensorCircle[] = [];
    const sovietAfs = c.airfields.filter((af) => af.owner === 'soviet');
    if (pack.isIceland) {
      for (const site of ICELAND_GCI_SITES) {
        const captured = sovietAfs.some((af) => Math.hypot(af.x - site.pos.x, af.y - site.pos.y) < 65_000);
        if (captured) continue;
        stratCircles.push({ x: site.pos.x, y: site.pos.y, radiusM: Math.min(145_000, site.maxRangeM), kind: 'gci', label: site.name });
      }
    } else {
      for (const site of pack.gciSites) {
        const [sxM, syM] = projectLatLonLocal(site.lat, site.lon, pack.originLat, pack.originLon);
        const captured = sovietAfs.some((af) => Math.hypot(af.x - sxM, af.y - syM) < 40_000);
        if (captured) continue;
        stratCircles.push({ x: sxM, y: syM, radiusM: 120_000, kind: 'gci', label: site.label });
      }
    }
    for (const af of c.airfields) {
      if (af.owner === 'nato') {
        stratCircles.push({ x: af.x, y: af.y, radiusM: 36_000, kind: 'airfield', label: af.id });
      }
    }
    const stratExplored: ExploredStamp[] = [];
    if (mission) {
      stratExplored.push({ x: mission.targetX, y: mission.targetY, radiusM: c.hostilitiesOpen ? 72_000 : 88_000 });
      stratExplored.push({ x: mission.ipX, y: mission.ipY, radiusM: 48_000 });
    }
    drawFogOfWarOverlay(ctx, W, H, vp, stratCircles, null, stratExplored, {
      veilAlpha: 0.54,
      drawCones: true,
    });
  }

  drawChartChrome(ctx, W, H, vp);
}

// Lazily allocated offscreen canvas + diagonal tactical hatch pattern for 60 fps Fog-of-War compositing.
let sharedFogCanvas: HTMLCanvasElement | null = null;
let sharedHatchPattern: CanvasPattern | null = null;

function ensureFogCanvas(W: number, H: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (!sharedFogCanvas) sharedFogCanvas = document.createElement('canvas');
  if (sharedFogCanvas.width !== W || sharedFogCanvas.height !== H) {
    sharedFogCanvas.width = W;
    sharedFogCanvas.height = H;
  }
  const fctx = sharedFogCanvas.getContext('2d')!;
  if (!sharedHatchPattern) {
    const tile = document.createElement('canvas');
    tile.width = 16;
    tile.height = 16;
    const tctx = tile.getContext('2d')!;
    tctx.strokeStyle = 'rgba(130, 195, 238, 0.06)';
    tctx.lineWidth = 1;
    tctx.beginPath();
    tctx.moveTo(0, 16);
    tctx.lineTo(16, 0);
    tctx.stroke();
    sharedHatchPattern = fctx.createPattern(tile, 'repeat');
  }
  return { canvas: sharedFogCanvas, ctx: fctx };
}

/**
 * Draw the 3-tier NATO Fog-of-War mask (Unexplored Fog -> Softly Explored Corridor -> Crisp Live Sensor Coverage)
 * plus optional cyan/emerald surveillance perimeter rims and the player's rotating airborne radar cone.
 */
function drawFogOfWarOverlay(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  circles: ReadonlyArray<SensorCircle>,
  radarCone: RadarCone | null,
  explored: ReadonlyArray<ExploredStamp>,
  opts: { veilAlpha?: number; drawCones?: boolean } = {},
): void {
  const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
  const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
  const pxPerM = W / (vp.xMax - vp.xMin);
  const veilAlpha = opts.veilAlpha ?? 0.72;

  const { canvas: fogC, ctx: fctx } = ensureFogCanvas(W, H);
  fctx.save();
  fctx.globalCompositeOperation = 'source-over';
  fctx.globalAlpha = 1;
  fctx.clearRect(0, 0, W, H);
  fctx.fillStyle = `rgba(4, 11, 20, ${veilAlpha})`;
  fctx.fillRect(0, 0, W, H);
  if (sharedHatchPattern) {
    fctx.fillStyle = sharedHatchPattern;
    fctx.fillRect(0, 0, W, H);
  }

  // Punch out explored corridor (partial reveal — dimmer than live active radar)
  fctx.globalCompositeOperation = 'destination-out';
  for (const e of explored) {
    const cx = pxOf(e.x);
    const cy = pyOf(e.y);
    const r = Math.max(8, e.radiusM * pxPerM);
    if (cx + r < 0 || cx - r > W || cy + r < 0 || cy - r > H) continue;
    const g = fctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
    g.addColorStop(0, 'rgba(0,0,0,0.56)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    fctx.fillStyle = g;
    fctx.beginPath();
    fctx.arc(cx, cy, r, 0, Math.PI * 2);
    fctx.fill();
  }

  // Punch out live sensor coverage circles (GCI, AWACS, NATO airfields, friendly flights, player visual)
  for (const c of circles) {
    const cx = pxOf(c.x);
    const cy = pyOf(c.y);
    const r = Math.max(10, c.radiusM * pxPerM);
    if (cx + r < 0 || cx - r > W || cy + r < 0 || cy - r > H) continue;
    const g = fctx.createRadialGradient(cx, cy, r * 0.72, cx, cy, r);
    g.addColorStop(0, 'rgba(0,0,0,0.97)');
    g.addColorStop(0.88, 'rgba(0,0,0,0.82)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    fctx.fillStyle = g;
    fctx.beginPath();
    fctx.arc(cx, cy, r, 0, Math.PI * 2);
    fctx.fill();
  }

  // Punch out active player airborne radar sweep cone
  if (radarCone && radarCone.rangeM > 0) {
    const cx = pxOf(radarCone.x);
    const cy = pyOf(radarCone.y);
    const r = radarCone.rangeM * pxPerM;
    // Canvas angle: heading 0 = North (-pi/2 in canvas), heading +pi/2 = East (0 in canvas)
    const midAng = radarCone.headingRad - Math.PI * 0.5;
    const g = fctx.createRadialGradient(cx, cy, r * 0.78, cx, cy, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0.2)');
    fctx.fillStyle = g;
    fctx.beginPath();
    fctx.moveTo(cx, cy);
    fctx.arc(cx, cy, r, midAng - radarCone.halfAngleRad, midAng + radarCone.halfAngleRad);
    fctx.closePath();
    fctx.fill();
  }
  fctx.restore();

  // Composite Fog of War mask onto the tactical chart
  ctx.drawImage(fogC, 0, 0);

  if (opts.drawCones !== false) {
    drawSensorRims(ctx, W, H, vp, circles, radarCone);
  }
}

/** Draw subtle NATO radar coverage perimeter rims & active ownship radar wedge outline. */
function drawSensorRims(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  circles: ReadonlyArray<SensorCircle>,
  radarCone: RadarCone | null,
): void {
  const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
  const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
  const pxPerM = W / (vp.xMax - vp.xMin);

  ctx.save();
  for (const c of circles) {
    if (c.kind === 'airfield' || c.kind === 'player-visual') continue;
    const cx = pxOf(c.x);
    const cy = pyOf(c.y);
    const r = c.radiusM * pxPerM;
    if (cx + r < 0 || cx - r > W || cy + r < 0 || cy - r > H) continue;
    ctx.strokeStyle = c.kind === 'awacs'
      ? 'rgba(124, 214, 255, 0.34)'
      : c.kind === 'gci'
        ? 'rgba(94, 212, 255, 0.22)'
        : 'rgba(125, 255, 142, 0.22)';
    ctx.lineWidth = c.kind === 'awacs' ? 1.3 : 1;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (c.label && (c.kind === 'gci' || c.kind === 'awacs')) {
      ctx.fillStyle = c.kind === 'awacs' ? 'rgba(140, 224, 255, 0.82)' : 'rgba(110, 198, 236, 0.65)';
      ctx.font = 'bold 8.5px ui-monospace, monospace';
      ctx.fillText(c.kind === 'awacs' ? `AWACS ${c.label}` : `GCI ${c.label}`, cx + 6, cy - 5);
    }
  }

  if (radarCone && radarCone.rangeM > 0) {
    const cx = pxOf(radarCone.x);
    const cy = pyOf(radarCone.y);
    const r = radarCone.rangeM * pxPerM;
    const midAng = radarCone.headingRad - Math.PI * 0.5;
    ctx.fillStyle = 'rgba(125, 255, 142, 0.055)';
    ctx.strokeStyle = 'rgba(125, 255, 142, 0.48)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, midAng - radarCone.halfAngleRad, midAng + radarCone.halfAngleRad);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

export interface TheaterMapRenderOptions {
  state: SimState;
  simTimeS?: number;
  groundAt: (x: number, y: number) => number;
  radar: AirborneRadar;
  rwr: RwrSystem;
  groundTargets: ReadonlyArray<GroundTarget>;
  airTargets?: ReadonlyArray<CombatTarget>;
  designatedGroundUid: string | null;
  mission?: GeneratedMission | null;
  routeWaypoints?: ReadonlyArray<PlannedWaypoint>;
  weather?: WeatherSystem | null;
  /** Optional active NATO airfield IDs (defaults to all airfields when omitted). */
  friendlyAirfieldIds?: ReadonlySet<string>;
  /** When true (Full Realism / Paper Chart mode), locks Fog of War ON so the pilot cannot toggle full intel. */
  fogOfWar?: boolean;
  /** Live NATO GCI site IDs (`'H-1'`, `'H-3'`) still operational for Fog-of-War & GCI coverage rings. */
  activeGciIds?: ReadonlySet<string>;
  /** Require authoritative radar/RWR/IADS/AWACS detections & LOS visual rather than geometric map X-ray. */
  authoritativeSensors?: boolean;
  /** Hostile air IDs held on live `NatoIads` / `AwacsController` tracks. */
  iadsAirIds?: ReadonlySet<string>;
  /** Hostile aircraft given away by their condensation trails to the player or another NATO crew. */
  trailAirIds?: ReadonlySet<string>;
  /** Effective daylight/twilight visual radius around the player jet (m). */
  playerVisualRadiusM?: number;
  /** Terrain height lookup for line-of-sight masking on player visual detection. */
  envLos?: { heightAt(x: number, y: number): number } | null;
  /** Optional campaign-reactive AWACS stations (`MAGIC 01` & `MAINSTAY 1`). */
  awacsOrbits?: { nato?: AwacsOrbitPlan | null; soviet?: AwacsOrbitPlan | null };
  /** Live IADS-driven QRA parked/scrambling/airborne status badges by airfield. */
  qraAlerts?: ReadonlyArray<QraAlertSnapshot>;
}

export class TheaterMap {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly infoEl: HTMLDivElement;
  private readonly cursorEl: HTMLDivElement;
  private readonly zoomBadgeEl: HTMLSpanElement;
  private readonly followBtn: HTMLButtonElement;
  private readonly fogBtn: HTMLButtonElement;
  private readonly wxBtn: HTMLButtonElement;
  private readonly samBtn: HTMLButtonElement;
  private readonly coneBtn: HTMLButtonElement;
  private readonly fogTracker = new FogOfWarTracker();

  visible = false;
  private bounds: MapViewport = { ...THEATER_BOUNDS };
  private packId: TheaterPackId = 'iceland-1986';
  private mapVectors: WorldMapVectors | null = null;
  private readonly titleSpan: HTMLElement;
  private viewport: MapViewport = { ...DEFAULT_VIEWPORT };
  private readonly MAP_W = 1020;
  private readonly MAP_H = 520;
  private readonly ASPECT = 1020 / 520;

  private followJet = false;
  private fogEnabled = true;
  private fogLocked = false;
  private showWeather = true;
  private showSams = true;
  private showCones = true;

  private panning = false;
  private panStartPx = { x: 0, y: 0 };
  private panStartVp: MapViewport = { ...DEFAULT_VIEWPORT };
  private hoverWorld: { x: number; y: number } | null = null;
  private lastOpts: TheaterMapRenderOptions | null = null;
  private lastFogSnap: FogSnapshot | null = null;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;inset:0;z-index:20;display:none;place-items:center;background:rgba(4,10,16,0.82);backdrop-filter:blur(4px);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
    const box = document.createElement('div');
    box.style.cssText =
      'width:min(95vw,1080px);background:#09131c;border:1px solid rgba(124,196,255,0.38);border-radius:10px;padding:11px 14px;box-shadow:0 22px 54px rgba(0,0,0,0.72);color:#d7e8f5;';

    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:7px;font-size:12.5px;letter-spacing:0.06em;';
    const titleSpan = document.createElement('strong');
    titleSpan.textContent = 'ICELAND TACTICAL THEATER CHART · GIUK GAP (1986)';
    this.titleSpan = titleSpan;
    const hintSpan = document.createElement('span');
    hintSpan.style.cssText = 'color:#8aa8bd;font-size:11px;';
    hintSpan.textContent = 'Drag to Pan · Wheel / +− to Zoom · F Follow Jet · Shift+M or Esc Close';
    hdr.append(titleSpan, hintSpan);

    // Interactive Map Toolbar (Pan/Zoom/Follow + Fog-of-War & Layer Toggles)
    const toolbar = document.createElement('div');
    toolbar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px;';

    const mkBtn = (text: string, title: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.title = title;
      b.style.cssText =
        'cursor:pointer;padding:4px 9px;border-radius:6px;font:600 11px ui-monospace,SFMono-Regular,Menlo,monospace;color:#cfe2ee;background:rgba(255,255,255,0.05);border:1px solid rgba(124,196,255,0.28);transition:background 0.1s,border-color 0.1s;';
      b.addEventListener('click', onClick);
      return b;
    };

    this.followBtn = mkBtn('🎯 Follow Jet', 'Keep chart centered on your aircraft (F)', () => {
      this.followJet = !this.followJet;
      if (this.followJet && this.lastOpts) {
        const p = this.lastOpts.state.pos;
        if (this.viewport.xMax - this.viewport.xMin > (this.bounds.xMax - this.bounds.xMin) * 0.5) {
          this.viewport = zoomViewport(this.viewport, 0.42, p.x, p.y, this.ASPECT, this.bounds);
        }
        this.viewport = centerViewportOn(this.viewport, p.x, p.y, this.ASPECT, this.bounds);
      }
      this.syncToolbar();
      this.rerenderLast();
    });

    const fullBtn = mkBtn('Theater 1×', 'Reset to full theater chart (R)', () => {
      this.followJet = false;
      this.viewport = { ...this.bounds };
      this.syncToolbar();
      this.rerenderLast();
    });

    const fitBtn = mkBtn('Fit Route', 'Frame your planned route & current jet position', () => {
      this.followJet = false;
      const pts: Array<{ x: number; y: number }> = [];
      if (this.lastOpts?.routeWaypoints?.length) {
        for (const w of this.lastOpts.routeWaypoints) pts.push({ x: w.x, y: w.y });
      } else if (this.lastOpts?.mission) {
        const homeAf = airfields().find((a) => a.id === this.lastOpts!.mission!.homeAirfield);
        pts.push({ x: homeAf?.x ?? 0, y: homeAf?.y ?? 0 }, { x: this.lastOpts.mission.ipX, y: this.lastOpts.mission.ipY }, { x: this.lastOpts.mission.targetX, y: this.lastOpts.mission.targetY });
      }
      if (this.lastOpts) pts.push({ x: this.lastOpts.state.pos.x, y: this.lastOpts.state.pos.y });
      this.viewport = pts.length >= 2 ? fitViewportToWaypoints(pts, this.ASPECT, this.bounds) : { ...this.bounds };
      this.syncToolbar();
      this.rerenderLast();
    });

    const zoomInBtn = mkBtn('+', 'Zoom in (+)', () => this.zoomBy(0.68));
    const zoomOutBtn = mkBtn('−', 'Zoom out (-)', () => this.zoomBy(1.45));

    this.fogBtn = mkBtn('☁ Fog of War: ON', 'Toggle realistic NATO radar/GCI/AWACS Fog of War & Last-Known-Position contacts', () => {
      if (this.fogLocked) return;
      this.fogEnabled = !this.fogEnabled;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.wxBtn = mkBtn('Weather', 'Toggle synoptic weather radar overlay', () => {
      this.showWeather = !this.showWeather;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.samBtn = mkBtn('SAM Rings', 'Toggle detected SAM threat rings', () => {
      this.showSams = !this.showSams;
      this.syncToolbar();
      this.rerenderLast();
    });
    this.coneBtn = mkBtn('Radar Cones', 'Toggle NATO GCI/AWACS/ownship radar coverage rims', () => {
      this.showCones = !this.showCones;
      this.syncToolbar();
      this.rerenderLast();
    });

    this.zoomBadgeEl = document.createElement('span');
    this.zoomBadgeEl.style.cssText = 'margin-left:auto;font-size:11px;color:#8ad4ff;font-weight:700;';
    this.zoomBadgeEl.textContent = 'ZOOM 1.0×';

    const closeBtn = mkBtn('× Close', 'Close Theater Map (Esc / Shift+M)', () => this.hide());
    toolbar.append(
      this.followBtn, fullBtn, fitBtn, zoomInBtn, zoomOutBtn,
      this.fogBtn, this.wxBtn, this.samBtn, this.coneBtn,
      this.zoomBadgeEl, closeBtn,
    );

    this.canvas = document.createElement('canvas');
    this.canvas.width = this.MAP_W;
    this.canvas.height = this.MAP_H;
    this.canvas.style.cssText =
      'width:100%;height:auto;display:block;border-radius:6px;background:#071828;border:1px solid rgba(124,196,255,0.22);cursor:grab;touch-action:none;';
    this.ctx = this.canvas.getContext('2d')!;

    this.cursorEl = document.createElement('div');
    this.cursorEl.style.cssText =
      'margin-top:6px;padding:4px 8px;border-radius:5px;background:rgba(124,196,255,0.08);border:1px solid rgba(124,196,255,0.16);font-size:11px;color:#a9d5ee;min-height:17px;';
    this.cursorEl.textContent = 'Hover chart for LAT/LON, BRAA from your jet, terrain elevation & NATO radar coverage status · Drag to pan · Wheel to zoom';

    this.infoEl = document.createElement('div');
    this.infoEl.style.cssText = 'margin-top:6px;font-size:11.5px;color:#9fc0d4;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;';

    box.append(hdr, toolbar, this.canvas, this.cursorEl, this.infoEl);
    this.root.append(box);
    parent.append(this.root);

    this.bindInteractions();
    this.syncToolbar();
  }

  /** Switch active theater pack bounds, map vectors, and chart title. */
  setPack(packId: TheaterPackId, mapVectors?: WorldMapVectors | null): void {
    this.packId = packId;
    this.bounds = theaterBoundsForPack(packId);
    this.mapVectors = mapVectors ?? null;
    this.viewport = { ...this.bounds };
    this.titleSpan.textContent = packId === 'oslo-1986'
      ? 'OSLOFJORD TACTICAL THEATER CHART · SKAGERRAK (1986)'
      : 'ICELAND TACTICAL THEATER CHART · GIUK GAP (1986)';
    this.syncToolbar();
  }

  /** Reset sortie exploration & Last-Known-Position contact memory (call on sortie restart). */
  resetFog(): void {
    this.fogTracker.reset();
    this.lastFogSnap = null;
  }

  /** Lightweight ~1 Hz background Fog-of-War update while the map overlay is closed so flight corridors & LKP contacts stay tracked. */
  updateFogOnly(opts: TheaterMapRenderOptions): void {
    this.lastOpts = opts;
    this.computeFog(opts);
  }

  /** The hostile units and aircraft the player's sensors hold, as of the last update. */
  heldContacts(): ReadonlyArray<FogContactState> { return this.lastFogSnap?.visibleContacts ?? []; }

  private computeFog(opts: TheaterMapRenderOptions): {
    fogSnap: FogSnapshot;
    contacts: FogContactInput[];
    groundById: Map<string, GroundTarget>;
    friendlyAfs: Array<{ id: string; x: number; y: number }>;
  } {
    const p = opts.state.pos;
    const allAfs = airfields();
    const friendlyAfs: Array<{ id: string; x: number; y: number }> = [];
    for (const a of allAfs) {
      if (!opts.friendlyAirfieldIds || opts.friendlyAirfieldIds.has(a.id)) {
        friendlyAfs.push({ id: a.id, x: a.x, y: a.y });
      }
    }

    const contacts: FogContactInput[] = [];
    const groundById = new Map<string, GroundTarget>();
    for (const g of opts.groundTargets) {
      if (g.destroyed || g.type.scoring || isIdleBridge(g)) continue;
      groundById.set(g.uid, g);
      const isNato = g.type.faction === 'nato';
      const vessel = SOVIET_VESSEL_SPECS[g.type.id];
      const samRangeM = isNato
        ? (g.type.id === 'ihawk-launcher' ? 40_000 : g.type.id === 'rapier-launcher' ? 8_500 : 0)
        : vessel
          ? (vessel.aaArmament.primarySam?.maxRangeM ?? 0)
          : g.type.id.startsWith('sa-10') ? 68_000
          : g.type.id.startsWith('sa-11') ? 32_000
          : g.type.id.startsWith('sa-6') ? 24_000
          : g.type.id.startsWith('sa-8') ? 12_000 : 0;
      const kind: FogContactInput['kind'] =
        g.type.kind === 'ship' ? 'ship' : g.type.kind === 'sam' ? 'sam' : g.type.kind === 'radar' ? 'radar' : 'ground';
      contacts.push({
        id: g.uid,
        kind,
        name: g.type.name,
        x: g.pos.x,
        y: g.pos.y,
        z: g.pos.z + Math.max(4, g.type.sizeM[2]),
        team: isNato ? 'blue' : 'red',
        samRangeM: samRangeM > 0 ? samRangeM : undefined,
      });
    }

    const friendlyAir: Array<{ id: string; name: string; x: number; y: number; z?: number; isAwacs?: boolean }> = [];
    for (const a of opts.airTargets ?? []) {
      if (a.down) continue;
      const hdgA = Math.atan2(a.entity.vel.x, a.entity.vel.y);
      contacts.push({
        id: a.id,
        kind: 'air',
        name: a.data.name,
        x: a.entity.pos.x,
        y: a.entity.pos.y,
        z: a.entity.pos.z,
        headingRad: hdgA,
        team: a.team === 'blue' ? 'blue' : 'red',
      });
      if (a.team === 'blue') {
        friendlyAir.push({
          id: a.id,
          name: a.data.name,
          x: a.entity.pos.x,
          y: a.entity.pos.y,
          z: a.entity.pos.z,
          isAwacs: /e-3|awacs|magic/i.test(a.data.name),
        });
      }
    }

    const radarContactIds = new Set<string>(opts.radar.contacts.map((c) => c.id));
    const rwrThreatIds = new Set<string>(opts.rwr.threats.map((th) => th.id));
    const radarRangeM = opts.radar.mode !== 'OFF' ? opts.radar.rangeNm * NM_M : 0;

    const fogSnap = this.fogTracker.update({
      simTimeS: opts.simTimeS ?? opts.state.time,
      playerX: p.x,
      playerY: p.y,
      playerZ: p.z,
      playerHeadingRad: opts.state.data.heading,
      playerRadarRangeM: radarRangeM,
      playerRadarMode: opts.radar.mode,
      radarContactIds,
      rwrThreatIds,
      friendlyAircraft: friendlyAir,
      friendlyAirfields: friendlyAfs,
      activeGciIds: opts.activeGciIds,
      contacts,
      authoritativeSensors: opts.authoritativeSensors,
      iadsAirIds: opts.iadsAirIds,
      trailAirIds: opts.trailAirIds,
      playerVisualRadiusM: opts.playerVisualRadiusM,
      envLos: opts.envLos,
    });
    this.lastFogSnap = fogSnap;
    return { fogSnap, contacts, groundById, friendlyAfs };
  }

  /** Expose current viewport for unit tests / telemetry inspection. */
  getViewport(): MapViewport {
    return { ...this.viewport };
  }

  private stylePill(btn: HTMLButtonElement, on: boolean, accent = '#7dff8e'): void {
    btn.style.borderColor = on ? accent : 'rgba(124,196,255,0.26)';
    btn.style.background = on ? 'rgba(125,255,142,0.16)' : 'rgba(255,255,255,0.04)';
    btn.style.color = on ? '#eefef2' : '#9fb8c8';
  }

  private syncToolbar(): void {
    this.stylePill(this.followBtn, this.followJet, '#7cc4ff');
    this.followBtn.textContent = this.followJet ? '🎯 Follow Jet: ON' : '🎯 Follow Jet';
    const fogActive = this.fogLocked || this.fogEnabled;
    this.stylePill(this.fogBtn, fogActive, '#ffd24a');
    this.fogBtn.textContent = this.fogLocked ? '☁ Fog of War: LOCKED' : fogActive ? '☁ Fog of War: ON' : '☁ Fog of War: OFF';
    this.fogBtn.style.opacity = this.fogLocked ? '0.85' : '1';
    this.stylePill(this.wxBtn, this.showWeather, '#7cc4ff');
    this.stylePill(this.samBtn, this.showSams, '#ff7b6b');
    this.stylePill(this.coneBtn, this.showCones, '#7dff8e');
    const zoomScale = (this.bounds.xMax - this.bounds.xMin) / Math.max(1, this.viewport.xMax - this.viewport.xMin);
    this.zoomBadgeEl.textContent = `ZOOM ${zoomScale.toFixed(1)}×`;
  }

  private zoomBy(factor: number, anchor?: { x: number; y: number }): void {
    const ax = anchor ? anchor.x : (this.viewport.xMin + this.viewport.xMax) * 0.5;
    const ay = anchor ? anchor.y : (this.viewport.yMin + this.viewport.yMax) * 0.5;
    this.viewport = zoomViewport(this.viewport, factor, ax, ay, this.ASPECT, this.bounds);
    if (this.followJet && this.lastOpts) {
      this.viewport = centerViewportOn(this.viewport, this.lastOpts.state.pos.x, this.lastOpts.state.pos.y, this.ASPECT, this.bounds);
    }
    this.syncToolbar();
    this.rerenderLast();
  }

  private rerenderLast(): void {
    if (this.visible && this.lastOpts) this.render(this.lastOpts);
  }

  private bindInteractions(): void {
    const toCanvasPx = (ev: MouseEvent | PointerEvent | WheelEvent): { px: number; py: number } => {
      const rect = this.canvas.getBoundingClientRect();
      return {
        px: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * this.MAP_W,
        py: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * this.MAP_H,
      };
    };

    this.canvas.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const { px, py } = toCanvasPx(ev);
      this.panning = true;
      this.panStartPx = { x: px, y: py };
      this.panStartVp = { ...this.viewport };
      this.canvas.style.cursor = 'grabbing';
      this.canvas.setPointerCapture(ev.pointerId);
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      const { px, py } = toCanvasPx(ev);
      if (this.panning) {
        const dxPx = px - this.panStartPx.x;
        const dyPx = py - this.panStartPx.y;
        if (Math.hypot(dxPx, dyPx) > 3) this.followJet = false;
        this.viewport = panViewportByPixels(this.panStartVp, dxPx, dyPx, this.MAP_W, this.MAP_H, this.ASPECT, this.bounds);
        this.syncToolbar();
        this.rerenderLast();
      }
      this.hoverWorld = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.updateCursorTelemetry();
    });

    const endPan = (ev: PointerEvent) => {
      if (!this.panning) return;
      this.panning = false;
      this.canvas.style.cursor = 'grab';
      try { this.canvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    };
    this.canvas.addEventListener('pointerup', endPan);
    this.canvas.addEventListener('pointercancel', endPan);
    this.canvas.addEventListener('pointerleave', () => {
      this.hoverWorld = null;
    });

    this.canvas.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const { px, py } = toCanvasPx(ev);
      const anchor = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.zoomBy(ev.deltaY < 0 ? 0.80 : 1.25, anchor);
    }, { passive: false });

    this.canvas.addEventListener('dblclick', (ev) => {
      const { px, py } = toCanvasPx(ev);
      const anchor = canvasToWorld(px, py, this.viewport, this.MAP_W, this.MAP_H);
      this.followJet = false;
      this.viewport = zoomViewport(this.viewport, 0.58, anchor.x, anchor.y, this.ASPECT, this.bounds);
      this.viewport = centerViewportOn(this.viewport, anchor.x, anchor.y, this.ASPECT, this.bounds);
      this.syncToolbar();
      this.rerenderLast();
    });

    // Keyboard pan & zoom shortcuts while the Tactical Map overlay is open
    window.addEventListener('keydown', (e) => {
      if (!this.visible) return;
      const panStep = (this.viewport.xMax - this.viewport.xMin) * 0.14;
      if (e.code === 'Equal' || e.code === 'NumpadAdd') {
        e.preventDefault(); e.stopPropagation();
        this.zoomBy(0.75);
      } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
        e.preventDefault(); e.stopPropagation();
        this.zoomBy(1.33);
      } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault(); e.stopPropagation();
        this.followJet = false;
        const dx = e.code === 'ArrowRight' ? panStep : e.code === 'ArrowLeft' ? -panStep : 0;
        const dy = e.code === 'ArrowUp' ? panStep : e.code === 'ArrowDown' ? -panStep : 0;
        this.viewport = clampViewport(
          { xMin: this.viewport.xMin + dx, xMax: this.viewport.xMax + dx, yMin: this.viewport.yMin + dy, yMax: this.viewport.yMax + dy },
          this.ASPECT,
          this.bounds,
        );
        this.syncToolbar();
        this.rerenderLast();
      } else if (e.code === 'KeyF' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        this.followBtn.click();
      } else if (e.code === 'KeyR' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        this.followJet = false;
        this.viewport = { ...this.bounds };
        this.syncToolbar();
        this.rerenderLast();
      }
    }, true);
  }

  private updateCursorTelemetry(): void {
    if (!this.hoverWorld || !this.lastOpts) return;
    const { x, y } = this.hoverWorld;
    const p = this.lastOpts.state.pos;
    const pack = theaterPackById(this.packId);
    const mPerLon = 111_320 * Math.cos((pack.originLat * Math.PI) / 180);
    const eastNm = Math.round(x / NM_M);
    const northNm = Math.round(y / NM_M);
    const latN = (pack.originLat + y / 111_132).toFixed(2);
    const lonDeg = pack.originLon + x / mPerLon;
    const lonTxt = lonDeg < 0 ? `${Math.abs(lonDeg).toFixed(2)}°W` : `${lonDeg.toFixed(2)}°E`;
    const brgFromJet = bearingDegBetween(p.x, p.y, x, y);
    const distFromJetNm = Math.round(Math.hypot(x - p.x, y - p.y) / NM_M);
    const elevFt = Math.round(Math.max(0, this.lastOpts.groundAt(x, y)) / 0.3048);
    const elevTxt = elevFt > 10 ? `ELEV ${elevFt.toLocaleString('en-US')} ft` : 'OPEN SEA';
    const fogActive = this.fogLocked || this.fogEnabled;
    let fogTxt = '';
    if (fogActive && this.lastFogSnap) {
      const tier = this.fogTracker.classifyPoint(x, y, this.lastFogSnap.circles, this.lastFogSnap.radarCone);
      fogTxt = tier === 'live'
        ? ' · 🟢 LIVE RADAR COVERAGE'
        : tier === 'explored'
          ? ' · 🟡 RECON CORRIDOR (STALE)'
          : ' · ☁ FOG OF WAR (NO COVERAGE)';
    }
    this.cursorEl.textContent =
      `${latN}°N ${lonTxt} (${eastNm >= 0 ? `${eastNm}E` : `${-eastNm}W`}, ${northNm >= 0 ? `${northNm}N` : `${-northNm}S`} NM) · FROM JET: ${String(brgFromJet).padStart(3, '0')}° / ${distFromJetNm} NM · ${elevTxt}${fogTxt}`;
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.root.style.display = this.visible ? 'grid' : 'none';
    if (this.visible) this.syncToolbar();
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  render(opts: TheaterMapRenderOptions): void {
    this.lastOpts = opts;
    if (Boolean(opts.fogOfWar) !== this.fogLocked) {
      this.fogLocked = Boolean(opts.fogOfWar);
      if (this.fogLocked) this.fogEnabled = true;
      this.syncToolbar();
    }
    if (!this.visible) return;

    const p = opts.state.pos;
    if (this.followJet) {
      this.viewport = centerViewportOn(this.viewport, p.x, p.y, this.ASPECT, this.bounds);
    }

    const ctx = this.ctx;
    const W = this.MAP_W;
    const H = this.MAP_H;
    const vp = this.viewport;
    const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
    const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
    const pxPerM = W / (vp.xMax - vp.xMin);

    ctx.clearRect(0, 0, W, H);
    drawBaseTheater(ctx, W, H, vp, { ...DEFAULT_MAP_LAYERS, weather: this.showWeather }, opts.groundAt, this.bounds, this.packId, this.mapVectors);
    if (this.showWeather && opts.weather?.weatherMap) {
      drawWeatherOverlay(ctx, W, H, vp, opts.weather.weatherMap, opts.weather.mapDrift[0], opts.weather.mapDrift[1]);
    }

    // Icelandic airfields
    const allAfs = airfields();
    ctx.font = '10px ui-monospace, monospace';
    for (const a of allAfs) {
      const isFriendly = !opts.friendlyAirfieldIds || opts.friendlyAirfieldIds.has(a.id);
      const ax = pxOf(a.x);
      const ay = pyOf(a.y);
      const major = MAJOR_AIRFIELDS.has(a.id);
      ctx.fillStyle = isFriendly
        ? (major ? '#6be0ff' : 'rgba(107,224,255,0.45)')
        : '#ff645c';
      ctx.beginPath(); ctx.arc(ax, ay, major ? 3.6 : 2.1, 0, Math.PI * 2); ctx.fill();
      if (major) ctx.fillText(a.id, ax + 5, ay + 3);
    }

    const { fogSnap, contacts, groundById } = this.computeFog(opts);

    const fogActive = this.fogLocked || this.fogEnabled;

    // Render Fog of War veil (or sensor cones alone when Fog of War is toggled OFF)
    if (fogActive) {
      drawFogOfWarOverlay(ctx, W, H, vp, fogSnap.circles, fogSnap.radarCone, fogSnap.explored, {
        veilAlpha: 0.72,
        drawCones: this.showCones,
      });
    } else if (this.showCones) {
      drawSensorRims(ctx, W, H, vp, fogSnap.circles, fogSnap.radarCone);
    }

    // Custom planned route (or fallback BIKF -> IP -> TARGET) — always drawn clearly over fog
    if (opts.routeWaypoints && opts.routeWaypoints.length > 0) {
      drawPlannedRoute(ctx, W, H, vp, opts.routeWaypoints, { interactive: false });
    } else if (opts.mission) {
      const homeAf = allAfs.find((a) => a.id === opts.mission!.homeAirfield);
      const bx = pxOf(homeAf?.x ?? 0), by = pyOf(homeAf?.y ?? 0);
      const ix = pxOf(opts.mission.ipX), iy = pyOf(opts.mission.ipY);
      const tx = pxOf(opts.mission.targetX), ty = pyOf(opts.mission.targetY);
      ctx.save();
      ctx.strokeStyle = 'rgba(125,255,142,0.78)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(ix, iy); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = '#ffd24a';
      ctx.strokeRect(tx - 9, ty - 9, 18, 18);
      ctx.fillStyle = '#ffd24a';
      ctx.fillText(`TGT: ${opts.mission.kind}`, tx + 11, ty + 3);
      ctx.restore();
    }

    // Secondary Target diamond & dashed alternate vector on in-flight Shift+M tactical map
    if (opts.mission?.secondaryTarget && opts.mission.kind !== 'EVACUATION') {
      const sec = opts.mission.secondaryTarget;
      const tx = pxOf(opts.mission.targetX), ty = pyOf(opts.mission.targetY);
      const sx = pxOf(sec.x), sy = pyOf(sec.y);
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 184, 77, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffb84d';
      ctx.beginPath();
      ctx.moveTo(sx, sy - 5.5);
      ctx.lineTo(sx + 5.5, sy);
      ctx.lineTo(sx, sy + 5.5);
      ctx.lineTo(sx - 5.5, sy);
      ctx.closePath();
      ctx.fill();
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillStyle = '#ffcf7d';
      const shortSec = sec.name.split(' — ')[0]!.replace(/\s*\([^)]*\)$/, '').slice(0, 24);
      ctx.fillText(`2ND: ${shortSec}`, sx + 8, sy + 3);
      ctx.restore();
    }

    // Contacts to render: Fog-filtered live + LKP contacts when Fog is ON, or full live picture when Fog is OFF
    const renderList = fogActive
      ? fogSnap.visibleContacts
      : contacts.map((c) => ({
          ...c,
          visibility: 'live' as const,
          source: (c.team === 'blue' ? 'friendly' : 'radar') as 'friendly' | 'radar',
          ageS: 0,
          alpha: 1,
        }));

    for (const c of renderList) {
      const cx = pxOf(c.x);
      const cy = pyOf(c.y);
      if (cx < -120 || cx > W + 120 || cy < -120 || cy > H + 120) continue;
      const isBlue = c.team === 'blue';
      const isLkp = c.visibility === 'lkp';
      const des = c.id === opts.designatedGroundUid;

      ctx.save();
      ctx.globalAlpha = c.alpha;

      // SAM threat ring
      if (this.showSams && c.samRangeM && c.samRangeM > 0) {
        ctx.strokeStyle = isBlue
          ? 'rgba(94,212,255,0.34)'
          : isLkp
            ? 'rgba(255,176,72,0.28)'
            : 'rgba(255,82,82,0.38)';
        ctx.lineWidth = isLkp ? 1 : 1.2;
        if (isLkp) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(cx, cy, c.samRangeM * pxPerM, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (c.kind === 'air') {
        if (isLkp) {
          // Stale Last-Known-Position ghost diamond
          ctx.strokeStyle = '#ffb84d';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, cy - 5); ctx.lineTo(cx + 5, cy); ctx.lineTo(cx, cy + 5); ctx.lineTo(cx - 5, cy);
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle = '#ffd080';
          ctx.font = 'bold 9px ui-monospace, monospace';
          ctx.fillText(`? ${c.name.split(' ')[0]} (${Math.round(c.ageS)}s)`, cx + 7, cy + 3);
        } else {
          const col = isBlue ? '#59e0ff' : '#ff5c5c';
          if (c.headingRad !== undefined) {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.sin(c.headingRad) * 14, cy - Math.cos(c.headingRad) * 14);
            ctx.stroke();
          }
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(cx, cy, 3.4, 0, Math.PI * 2); ctx.fill();
          ctx.font = 'bold 9.5px ui-monospace, monospace';
          ctx.fillText(c.name.split(' ')[0] ?? c.id, cx + 6, cy + 3);
        }
      } else {
        if (isLkp) {
          ctx.strokeStyle = '#ff9f43';
          ctx.lineWidth = 1.3;
          ctx.strokeRect(cx - 4, cy - 4, 8, 8);
          ctx.fillStyle = '#ffc57a';
          ctx.font = '9px ui-monospace, monospace';
          ctx.fillText(`? LKP ${Math.round(c.ageS)}s`, cx + 7, cy + 3);
        } else {
          const held = groundById.get(c.id);
          const civil = held !== undefined && isCivilShip(held);
          ctx.fillStyle = des ? '#ffd24a' : isBlue ? '#5ed4ff' : civil ? '#d6e0e6' : c.kind === 'ship' ? '#ff8844' : '#ff5f57';
          ctx.fillRect(cx - 3.5, cy - 3.5, 7, 7);
          if (des) {
            ctx.strokeStyle = '#ffd24a';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(cx - 7.5, cy - 7.5, 15, 15);
          }
          if (pxPerM > 0.0022 || des || c.kind === 'ship') {
            ctx.fillStyle = des ? '#ffd24a' : isBlue ? '#8de5ff' : civil ? '#d6e0e6' : '#ffb199';
            ctx.font = '9px ui-monospace, monospace';
            const tag = c.source === 'rwr' ? `[RWR] ${c.name.slice(0, 14)}` : c.name.slice(0, 16);
            ctx.fillText(tag, cx + 7, cy + 3);
          }
        }
      }
      ctx.restore();
    }

    // Live RWR emitter bearing strobes from ownship (shows hostile radars lighting you up even deep inside Fog!)
    if (opts.awacsOrbits?.nato) {
      drawAwacsOrbit(ctx, opts.awacsOrbits.nato, pxOf, pyOf, pxPerM, 'blue');
    }
    if (opts.awacsOrbits?.soviet && (!fogActive || contacts.some((c) => c.team === 'red' && c.id && c.name.includes('A-50')))) {
      drawAwacsOrbit(ctx, opts.awacsOrbits.soviet, pxOf, pyOf, pxPerM, 'red');
    }
    if (opts.qraAlerts) {
      for (const qa of opts.qraAlerts) {
        if (qa.team === 'red' && fogActive) continue;
        const af = allAfs.find((a) => a.id === qa.airfieldId);
        if (!af) continue;
        const tag = qa.state === 'scrambling'
          ? `SCRAMBLE ${Math.ceil(qa.remainingS ?? 0)}s`
          : qa.state === 'airborne'
            ? 'QRA AIRBORNE'
            : `QRA ${qa.count}× ${qa.aircraftId.toUpperCase()}`;
        drawQraBadge(ctx, pxOf(af.x), pyOf(af.y), tag, qa.state, qa.team);
      }
    }
    const px = pxOf(p.x);
    const py = pyOf(p.y);
    const hdg = opts.state.data.heading;
    if (opts.rwr.threats.length > 0) {
      ctx.save();
      for (const th of opts.rwr.threats) {
        const brgRad = hdg + (th.relBearingDeg * Math.PI) / 180;
        const gMatch = groundById.get(th.id);
        const lenPx = gMatch
          ? Math.min(260, Math.hypot(pxOf(gMatch.pos.x) - px, pyOf(gMatch.pos.y) - py))
          : Math.min(220, Math.hypot(pxOf(th.pos.x) - px, pyOf(th.pos.y) - py));
        ctx.strokeStyle = th.level === 'launch'
          ? 'rgba(255, 64, 64, 0.88)'
          : th.level === 'lock'
            ? 'rgba(255, 138, 64, 0.72)'
            : 'rgba(255, 196, 78, 0.52)';
        ctx.lineWidth = th.level === 'launch' ? 1.9 : th.level === 'lock' ? 1.4 : 1.05;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.sin(brgRad) * lenPx, py - Math.cos(brgRad) * lenPx);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Player jet + heading vector
    ctx.save();
    ctx.strokeStyle = '#7dff8e';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.sin(hdg) * 24, py - Math.cos(hdg) * 24);
    ctx.stroke();
    ctx.fillStyle = '#7dff8e';
    ctx.beginPath(); ctx.arc(px, py, 4.8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#071828';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    drawChartChrome(ctx, W, H, vp);

    const eastNm = (p.x / NM_M).toFixed(0);
    const northNm = (p.y / NM_M).toFixed(0);
    const altFt = Math.round(p.z / 0.3048).toLocaleString('en-US');
    const wind = opts.weather ? surfaceWindOf(opts.weather)(p.x, p.y) : null;
    const windMs = wind ? Math.hypot(wind.east, wind.north) : 0;
    const wxWords = opts.weather ? ` · WX: ${opts.weather.localLabelAt(p.x, p.y)} · SEA: FORCE ${Math.round(beaufortOf(windMs))}, ${describeSea(windMs).toLowerCase()}` : '';
    const fogSummary = fogActive
      ? ` · PICTURE: ${fogSnap.liveHostileCount} LIVE / ${fogSnap.lkpHostileCount} LKP / ${fogSnap.hiddenHostileCount} UNSPOTTED`
      : ` · INTEL: ALL (${contacts.filter((c) => c.team === 'red').length} RED)`;
    this.infoEl.innerHTML =
      `<span>POS: ${eastNm} NM E, ${northNm} NM N · ALT ${altFt} ft · HDG ${String(Math.round(((hdg * 180) / Math.PI + 360) % 360)).padStart(3, '0')}°${wxWords}</span>` +
      `<span>${opts.mission ? opts.mission.title + ' · ' : ''}RDR ${opts.radar.mode} (${opts.radar.contacts.length}) · RWR ${opts.rwr.threats.length}${fogSummary}</span>`;

    if (this.hoverWorld) this.updateCursorTelemetry();
  }
}
