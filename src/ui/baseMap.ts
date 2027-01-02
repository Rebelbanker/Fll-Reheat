// Draws the map itself: ground, coast, glaciers, roads and airfields.

import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, OSLO_TERRITORIAL_LIMIT_Y_M, OSLOFJORD_COAST_POLYLINE,
  TERRITORIAL_12NM_M,
  theaterPackById,
  type TheaterPackId,
} from '../campaign/engine';
import type { WorldMapVectors } from '../world/loadWorld';
import { ICELAND_BULLSEYE, ICELAND_GCI_SITES } from '../sim';
import { type MapViewport, THEATER_BOUNDS, type MapLayerOptions, NM_M } from './mapViewport';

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

export function projectLatLonLocal(lat: number, lon: number, originLat: number, originLon: number): [number, number] {
  const mPerLat = 111_412;
  const mPerLon = 111_320 * Math.cos((originLat * Math.PI) / 180);
  return [(lon - originLon) * mPerLon, (lat - originLat) * mPerLat];
}

function getTerrainBitmap(groundAt: (x: number, y: number) => number, bounds: MapViewport = THEATER_BOUNDS, desert = false): HTMLCanvasElement | null {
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
        if (desert) {
          // Sand and bare rock, brighter as it gets higher, and snow on the tops.
          const [r, g, b] = h < 400 ? [70, 66, 50] : h < 1000 ? [88, 78, 58] : h < 1500 ? [106, 92, 68] : h < 2000 ? [124, 108, 82] : h < 2400 ? [142, 128, 104] : [186, 196, 204];
          rCol = r!; gCol = g!; bCol = b!;
        } else if (h < 180) {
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
    const bmp = groundAt ? getTerrainBitmap(groundAt, bounds, pack.desert) : null;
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

  // Airspace where nobody flies, whatever the exercise.
  for (const k of pack.war.range?.keepOut ?? []) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(pxOf(k.at[0]), pyOf(k.at[1]), k.radiusKm * 1000 * pxPerM, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(200, 40, 30, 0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 110, 90, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd0c4';
    ctx.fillText(k.name.toUpperCase(), pxOf(k.at[0]), pyOf(k.at[1]) - 2);
    ctx.fillText('KEEP OUT', pxOf(k.at[0]), pyOf(k.at[1]) + 10);
    ctx.restore();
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
