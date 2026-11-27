import { airfields } from '../data/airfields';
import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, TERRITORIAL_12NM_M, frontPosition,
  type CampaignState, type GeneratedMission,
} from '../campaign/engine';
import type { MissionFuelPlan } from '../campaign/fuelPlan';
import { bearingDegBetween, type PlannedWaypoint } from '../mission/routePlan';
import type { AirborneRadar, CombatTarget, GroundTarget, RwrSystem, SimState, WeatherMap, WeatherSystem } from '../sim';
import { ICELAND_BULLSEYE, ICELAND_GCI_SITES, SOVIET_VESSEL_SPECS, generateWeatherMap, sampleWeatherMap } from '../sim';

// High-Detail NATO Tactical Operations Chart (Mission Briefing Interactive Planner + Command Screen + Shift+M In-Flight Map)
// Covers Iceland and the 200 NM east offshore strike envelope (x: -150 km .. +900 km, y: -150 km .. +400 km from Keflavík).

export const THEATER_BOUNDS = {
  xMin: -150_000,
  xMax: 900_000,
  yMin: -150_000,
  yMax: 400_000,
} as const;

const X_MIN = THEATER_BOUNDS.xMin;
const X_MAX = THEATER_BOUNDS.xMax;
const Y_MIN = THEATER_BOUNDS.yMin;
const Y_MAX = THEATER_BOUNDS.yMax;

const NM_M = 1852;
const MAJOR_AIRFIELDS = new Set(['BIKF', 'BIRK', 'BIAR', 'BIEG', 'BIHN', 'BIIS', 'BIVM']);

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
  /** True on the Mission Briefing map to highlight draggable waypoint handles and leg data. */
  interactive?: boolean;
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
export function clampViewport(vp: MapViewport, aspectWOverH: number): MapViewport {
  const fullW = X_MAX - X_MIN;
  const fullH = Y_MAX - Y_MIN;
  let w = Math.max(180_000, Math.min(fullW, vp.xMax - vp.xMin));
  let h = w / aspectWOverH;
  if (h > fullH) {
    h = fullH;
    w = Math.min(fullW, h * aspectWOverH);
  }
  let cx = (vp.xMin + vp.xMax) * 0.5;
  let cy = (vp.yMin + vp.yMax) * 0.5;
  cx = Math.max(X_MIN + w * 0.5, Math.min(X_MAX - w * 0.5, cx));
  cy = Math.max(Y_MIN + h * 0.5, Math.min(Y_MAX - h * 0.5, cy));
  return { xMin: cx - w * 0.5, xMax: cx + w * 0.5, yMin: cy - h * 0.5, yMax: cy + h * 0.5 };
}

/** Zoom a viewport around a world anchor point (`factor < 1` zooms in, `factor > 1` zooms out). */
export function zoomViewport(vp: MapViewport, factor: number, anchorX: number, anchorY: number, aspectWOverH: number): MapViewport {
  const w = vp.xMax - vp.xMin;
  const h = vp.yMax - vp.yMin;
  const tx = (anchorX - vp.xMin) / w;
  const ty = (anchorY - vp.yMin) / h;
  const nw = w * factor;
  const nh = h * factor;
  return clampViewport(
    { xMin: anchorX - tx * nw, xMax: anchorX + (1 - tx) * nw, yMin: anchorY - ty * nh, yMax: anchorY + (1 - ty) * nh },
    aspectWOverH,
  );
}

/** Compute a comfortable viewport framing all mission waypoints with tactical padding. */
export function fitViewportToWaypoints(wps: ReadonlyArray<{ x: number; y: number }>, aspectWOverH: number): MapViewport {
  if (wps.length === 0) return { ...DEFAULT_VIEWPORT };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const w of wps) {
    if (w.x < minX) minX = w.x;
    if (w.x > maxX) maxX = w.x;
    if (w.y < minY) minY = w.y;
    if (w.y > maxY) maxY = w.y;
  }
  const padX = Math.max(65_000, (maxX - minX) * 0.22);
  const padY = Math.max(55_000, (maxY - minY) * 0.28);
  let w = (maxX - minX) + padX * 2;
  let h = (maxY - minY) + padY * 2;
  if (w / h < aspectWOverH) w = h * aspectWOverH;
  else h = w / aspectWOverH;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  return clampViewport({ xMin: cx - w * 0.5, xMax: cx + w * 0.5, yMin: cy - h * 0.5, yMax: cy + h * 0.5 }, aspectWOverH);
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

// Cached high-resolution topographic relief bitmap keyed by groundAt function reference so dragging waypoints is 60 fps!
const terrainCache = new WeakMap<(x: number, y: number) => number, HTMLCanvasElement>();

function getTerrainBitmap(groundAt: (x: number, y: number) => number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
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
  const dxM = (X_MAX - X_MIN) / cw;
  const dyM = (Y_MAX - Y_MIN) / ch;

  // Pre-sample height grid so hillshading and coastal shelf detection are super crisp
  const hGrid = new Float32Array(cw * ch);
  for (let py = 0; py < ch; py++) {
    const y = Y_MAX - (py + 0.5) * dyM;
    for (let px = 0; px < cw; px++) {
      const x = X_MIN + (px + 0.5) * dxM;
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

function drawBaseTheater(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  vp: MapViewport,
  layers: MapLayerOptions,
  groundAt?: (x: number, y: number) => number,
): void {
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

  // Topographic relief (real Iceland DEM when available, detailed vector + glaciers fallback otherwise)
  if (layers.terrain) {
    const bmp = groundAt ? getTerrainBitmap(groundAt) : null;
    if (bmp) {
      const sx = ((vp.xMin - X_MIN) / (X_MAX - X_MIN)) * bmp.width;
      const sy = ((Y_MAX - vp.yMax) / (Y_MAX - Y_MIN)) * bmp.height;
      const sw = ((vp.xMax - vp.xMin) / (X_MAX - X_MIN)) * bmp.width;
      const sh = ((vp.yMax - vp.yMin) / (Y_MAX - Y_MIN)) * bmp.height;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, W, H);
    } else {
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
    }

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

  // Tactical 50 NM / 100 km grid + approximate lat/lon graticule ticks (BIKF ≈ 63.98°N, 22.61°W)
  if (layers.grid) {
    ctx.save();
    const spanM = vp.xMax - vp.xMin;
    const stepM = spanM < 450_000 ? 50_000 : 100_000;
    ctx.strokeStyle = 'rgba(130,192,232,0.13)';
    ctx.lineWidth = 1;
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(150,196,224,0.52)';
    const xStart = Math.ceil(vp.xMin / stepM) * stepM;
    for (let x = xStart; x <= vp.xMax; x += stepM) {
      const xx = pxOf(x);
      ctx.beginPath(); ctx.moveTo(xx, 0); ctx.lineTo(xx, H); ctx.stroke();
      const lonW = 22.61 - x / 48_800;
      const lonLabel = lonW >= 0 ? `${lonW.toFixed(0)}°W` : `${Math.abs(lonW).toFixed(0)}°E`;
      if (xx > 34 && xx < W - 40) ctx.fillText(lonLabel, xx + 3, H - 6);
    }
    const yStart = Math.ceil(vp.yMin / stepM) * stepM;
    for (let y = yStart; y <= vp.yMax; y += stepM) {
      const yy = pyOf(y);
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
      const latN = 63.98 + y / 111_132;
      if (yy > 18 && yy < H - 20) ctx.fillText(`${latN.toFixed(1)}°N`, 6, yy - 3);
    }
    ctx.restore();
  }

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

/** Draw the live Operation Northern Watch Strategic Map onto a canvas (Command Screen or Interactive Briefing Planner). */
export function drawCampaignStrategicMap(
  canvas: HTMLCanvasElement,
  c: CampaignState,
  mission: GeneratedMission | null,
  fuelPlan?: MissionFuelPlan | null,
  options: StrategicMapOptions = {},
): void {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width;
  const H = canvas.height;
  const vp = options.viewport ?? DEFAULT_VIEWPORT;
  const layers: MapLayerOptions = { ...DEFAULT_MAP_LAYERS, ...options.layers };
  const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
  const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;
  const pxPerM = W / (vp.xMax - vp.xMin);

  ctx.clearRect(0, 0, W, H);
  drawBaseTheater(ctx, W, H, vp, layers, options.groundAt);

  // Overlay this turn's synoptic Iceland weather fronts (same seed as the 3D flight!)
  if (layers.weather) {
    const cmpWxMap = generateWeatherMap({ seed: c.seed + c.turn * 1013, anchorPreset: c.weather, anchorEastM: 0, anchorNorthM: 0 });
    drawWeatherOverlay(ctx, W, H, vp, cmpWxMap);
  }

  // Selected Aircraft Unrefueled Combat Radius Ring from Keflavík (BIKF)
  if (layers.fuelRing && fuelPlan && mission?.kind !== 'EVACUATION') {
    const bx = pxOf(0);
    const by = pyOf(0);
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

  // Active ground frontlines converging on Reykjavík (BIRK)
  for (const f of c.fronts) {
    if (!f.active) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,95,87,0.78)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    const pos = frontPosition(f);
    f.route.forEach((pt, idx) => {
      const px = pxOf(pt.x), py = pyOf(pt.y);
      if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
    const fpx = pxOf(pos.x), fpy = pyOf(pos.y);
    ctx.fillStyle = '#ff6b63';
    ctx.beginPath();
    ctx.arc(fpx, fpy, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    ctx.fillText(`FRONT: ${pos.sectorName} (${f.progressPct}%)`, fpx + 8, fpy + 3);
    ctx.restore();
  }

  // Airfields colored by live NATO vs Soviet ownership & staged airhead status
  ctx.font = 'bold 10px ui-monospace, monospace';
  for (const af of c.airfields) {
    const ax = pxOf(af.x), ay = pyOf(af.y);
    ctx.fillStyle = af.owner === 'nato' ? '#5ed4ff' : af.owner === 'contested' ? '#ffd24a' : af.operational ? '#ff4040' : '#9aa4ad';
    ctx.beginPath(); ctx.arc(ax, ay, af.id === 'BIRK' ? 5.2 : 4.2, 0, Math.PI * 2); ctx.fill();
    const stageTag = af.owner === 'soviet'
      ? af.airheadStage === 'fighter-ops'
        ? 'RED FIGHTERS'
        : af.airheadStage === 'supplying'
          ? 'RED STAGING'
          : af.airheadStage === 'seized'
            ? 'RED AIRHEAD'
            : af.repairCompleteHour !== null
              ? `CRATERED (~${Math.max(1, af.repairCompleteHour - c.elapsedHours)}h)`
              : 'CRATERED'
      : af.id === 'BIRK'
        ? 'REYKJAVÍK'
        : '';
    const tag = stageTag ? `${af.id} (${stageTag})` : af.id;
    ctx.fillText(tag, ax + 7, ay + 4);
  }

  // Soviet Task Forces & SAM / Carrier Air-Support Threat Envelopes
  for (const tf of c.taskForces) {
    const alive = tf.ships.filter((s) => !s.destroyed).length;
    if (alive === 0) continue;
    const tx = pxOf(tf.x), ty = pyOf(tf.y);
    if (layers.threats && c.hostilitiesOpen) {
      if (tf.role === 'kug') {
        const rM = tf.anchored ? 70_000 : 62_000;
        ctx.save();
        ctx.fillStyle = 'rgba(255, 72, 72, 0.08)';
        ctx.strokeStyle = 'rgba(255, 92, 92, 0.42)';
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(tx, ty, rM * pxPerM, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      } else if (tf.role === 'carrier' && tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed)) {
        ctx.save();
        ctx.fillStyle = 'rgba(255, 168, 76, 0.07)';
        ctx.strokeStyle = 'rgba(255, 168, 76, 0.45)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(tx, ty, 55_000 * pxPerM, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    ctx.strokeStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.fillStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx, ty - 7); ctx.lineTo(tx + 7, ty); ctx.lineTo(tx, ty + 7); ctx.lineTo(tx - 7, ty);
    ctx.closePath();
    ctx.stroke();
    ctx.font = 'bold 9.5px ui-monospace, monospace';
    const nm = Math.max(0, Math.round((tf.x - EAST_COAST_X_M) / NM_M));
    const roleTag = tf.role === 'amphibious'
      ? (tf.anchored ? 'DESO LANDING [ANCHORED]' : 'DESO/OKP')
      : tf.role === 'kug'
        ? (tf.anchored ? 'KUG SAM COVER' : 'KUG KIROV/SLAVA')
        : 'CARRIER KIEV';
    const label = c.hostilitiesOpen
      ? `${roleTag} (${alive})`
      : `? ${roleTag} (${nm} NM E)`;
    ctx.fillText(label, Math.max(8, tx - 72), ty - 11);
  }

  // Live Soviet ground formations & land SAM threat rings
  for (const fm of c.formations) {
    const alive = fm.units.filter((u) => !u.destroyed).length;
    if (alive === 0) continue;
    const fx = pxOf(fm.x), fy = pyOf(fm.y);
    if (layers.threats && fm.kind === 'sam-battery') {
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
    ctx.fillStyle = fm.kind === 'sam-battery' ? '#ff9f43' : '#ff4d4d';
    ctx.fillRect(fx - 4, fy - 4, 8, 8);
    if (fm.kind === 'sam-battery' && layers.threats) {
      ctx.font = 'bold 8.5px ui-monospace, monospace';
      ctx.fillStyle = '#ffb86b';
      ctx.fillText('SAM', fx + 6, fy + 3);
    }
  }

  // Selected Mission Route: custom multi-leg waypoints when supplied, else default BIKF -> IP -> TARGET
  if (options.waypoints && options.waypoints.length > 0) {
    drawPlannedRoute(ctx, W, H, vp, options.waypoints, {
      selectedId: options.selectedWaypointId,
      hoveredId: options.hoveredWaypointId,
      addPreviewPos: options.addPreviewPos,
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
      ctx.fillText('IP (Shift+N)', ix - 22, iy + 16);
      ctx.fillStyle = '#ffd24a';
      ctx.fillText(mission.kind, tx + 13, ty + 4);
    }
    ctx.restore();
  }

  drawChartChrome(ctx, W, H, vp);
}

export class TheaterMap {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly infoEl: HTMLDivElement;
  visible = false;

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;inset:0;z-index:20;display:none;place-items:center;background:rgba(4,10,16,0.78);backdrop-filter:blur(3px);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;';
    const box = document.createElement('div');
    box.style.cssText =
      'width:min(94vw,1040px);background:#09131c;border:1px solid rgba(124,196,255,0.35);border-radius:10px;padding:12px 14px;box-shadow:0 20px 50px rgba(0,0,0,0.65);color:#d7e8f5;';
    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:13px;letter-spacing:0.06em;';
    hdr.innerHTML = '<strong>ICELAND THEATRE MAP · 200 NM OFFSHORE ENVELOPE</strong><span style="color:#8aa8bd">Shift+M or Esc to close · W Cycle Waypoints · Shift+N skip to IP/RTB</span>';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 980;
    this.canvas.height = 510;
    this.canvas.style.cssText = 'width:100%;height:auto;display:block;border-radius:6px;background:#071828;border:1px solid rgba(255,255,255,0.12);';
    this.ctx = this.canvas.getContext('2d')!;
    this.infoEl = document.createElement('div');
    this.infoEl.style.cssText = 'margin-top:8px;font-size:12px;color:#9fc0d4;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;';
    box.append(hdr, this.canvas, this.infoEl);
    this.root.append(box);
    parent.append(this.root);
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.root.style.display = this.visible ? 'grid' : 'none';
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  render(opts: {
    state: SimState;
    groundAt: (x: number, y: number) => number;
    radar: AirborneRadar;
    rwr: RwrSystem;
    groundTargets: ReadonlyArray<GroundTarget>;
    airTargets?: ReadonlyArray<CombatTarget>;
    designatedGroundUid: string | null;
    mission?: GeneratedMission | null;
    routeWaypoints?: ReadonlyArray<PlannedWaypoint>;
    weather?: WeatherSystem | null;
    /** When true (Full Realism / Paper Chart mode), hides unspotted enemy ground & air units — only radar/RWR contacts & friendlies show. */
    fogOfWar?: boolean;
  }): void {
    if (!this.visible) return;
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const vp = DEFAULT_VIEWPORT;
    const pxOf = (x: number) => ((x - vp.xMin) / (vp.xMax - vp.xMin)) * W;
    const pyOf = (y: number) => (1 - (y - vp.yMin) / (vp.yMax - vp.yMin)) * H;

    ctx.clearRect(0, 0, W, H);
    drawBaseTheater(ctx, W, H, vp, DEFAULT_MAP_LAYERS, opts.groundAt);
    if (opts.weather?.weatherMap) {
      drawWeatherOverlay(ctx, W, H, vp, opts.weather.weatherMap, opts.weather.mapDrift[0], opts.weather.mapDrift[1]);
    }

    // Icelandic airfields
    ctx.font = '10px ui-monospace, monospace';
    for (const a of airfields()) {
      const ax = pxOf(a.x);
      const ay = pyOf(a.y);
      const major = MAJOR_AIRFIELDS.has(a.id);
      ctx.fillStyle = major ? '#6be0ff' : 'rgba(107,224,255,0.45)';
      ctx.beginPath(); ctx.arc(ax, ay, major ? 3.5 : 2, 0, Math.PI * 2); ctx.fill();
      if (major) ctx.fillText(a.id, ax + 5, ay + 3);
    }

    // Custom planned route (or fallback BIKF -> IP -> TARGET)
    if (opts.routeWaypoints && opts.routeWaypoints.length > 0) {
      drawPlannedRoute(ctx, W, H, vp, opts.routeWaypoints, { interactive: false });
    } else if (opts.mission) {
      const bx = pxOf(0), by = pyOf(0);
      const ix = pxOf(opts.mission.ipX), iy = pyOf(opts.mission.ipY);
      const tx = pxOf(opts.mission.targetX), ty = pyOf(opts.mission.targetY);
      ctx.save();
      ctx.strokeStyle = 'rgba(125,255,142,0.7)';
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

    // Ground targets, naval ships & SAM rings (in Fog of War mode, only show contacts currently seen by radar or RWR).
    const detectedIds = opts.fogOfWar
      ? new Set<string>([
          ...opts.radar.contacts.map((c) => c.id),
          ...opts.rwr.threats.map((th) => th.id),
        ])
      : null;
    for (const g of opts.groundTargets) {
      if (g.destroyed || g.type.scoring) continue;
      if (detectedIds && !detectedIds.has(g.uid)) continue;
      const gx = pxOf(g.pos.x);
      const gy = pyOf(g.pos.y);
      const des = g.uid === opts.designatedGroundUid;
      if (!opts.fogOfWar && (g.type.kind === 'sam' || g.type.kind === 'radar' || g.type.kind === 'ship')) {
        const vessel = SOVIET_VESSEL_SPECS[g.type.id];
        const ringM = vessel
          ? (vessel.aaArmament.primarySam?.maxRangeM ?? 0)
          : g.type.id.startsWith('sa-10') ? 68_000
          : g.type.id.startsWith('sa-11') ? 32_000
          : g.type.id.startsWith('sa-6') ? 24_000
          : g.type.id.startsWith('sa-8') ? 12_000 : 0;
        if (ringM > 0) {
          ctx.strokeStyle = 'rgba(255,82,82,0.22)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(gx, gy, (ringM / (X_MAX - X_MIN)) * W, 0, Math.PI * 2); ctx.stroke();
        }
      }
      ctx.fillStyle = des ? '#ffd24a' : g.type.kind === 'ship' ? '#ff8844' : '#ff5f57';
      ctx.fillRect(gx - 3, gy - 3, 6, 6);
      if (des) {
        ctx.strokeStyle = '#ffd24a';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(gx - 7, gy - 7, 14, 14);
      }
    }

    // Dynamic AI air traffic
    for (const a of opts.airTargets ?? []) {
      if (a.down) continue;
      if (detectedIds && a.team !== 'blue' && !detectedIds.has(a.id)) continue;
      const ax = pxOf(a.entity.pos.x);
      const ay = pyOf(a.entity.pos.y);
      ctx.fillStyle = a.team === 'blue' ? '#59e0ff' : '#ff5c5c';
      ctx.beginPath(); ctx.arc(ax, ay, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(a.data.name.split(' ')[0] ?? a.data.id, ax + 5, ay + 3);
    }

    // Player jet + heading vector
    const p = opts.state.pos;
    const px = pxOf(p.x);
    const py = pyOf(p.y);
    const hdg = opts.state.data.heading;
    ctx.strokeStyle = '#7dff8e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.sin(hdg) * 24, py - Math.cos(hdg) * 24);
    ctx.stroke();
    ctx.fillStyle = '#7dff8e';
    ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();

    drawChartChrome(ctx, W, H, vp);

    const eastNm = (p.x / NM_M).toFixed(0);
    const northNm = (p.y / NM_M).toFixed(0);
    const altFt = Math.round(p.z / 0.3048).toLocaleString('en-US');
    const wxWords = opts.weather ? ` · WX: ${opts.weather.localLabelAt(p.x, p.y)}` : '';
    this.infoEl.innerHTML =
      `<span>POS: ${eastNm} NM E, ${northNm} NM N of BIKF · ALT ${altFt} ft · HDG ${String(Math.round(((hdg * 180) / Math.PI + 360) % 360)).padStart(3, '0')}°${wxWords}</span>` +
      `<span>${opts.mission ? opts.mission.title + ' · ' : ''}RDR ${opts.radar.mode} (${opts.radar.contacts.length}) · RWR ${opts.rwr.threats.length}</span>`;
  }
}
