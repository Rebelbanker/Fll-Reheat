// Draws the campaign map: forces, routes, weather, and the fog over what NATO does not know.

import {
  EAST_COAST_X_M, OSLO_TERRITORIAL_LIMIT_Y_M,
  campaignWeatherSetup, computeAwacsOrbits, computeFrontAdvanceRate, computeSovietCapZones, frontCrossings, frontPosition, isBridgeDown, selectSovietQraTypeForAirhead, sovietAirLiveCounts,
  theaterPackById,
  type AwacsOrbitPlan, type CampaignState, type GeneratedMission,
  convoyPosition, convoyTransports,
  natoPosition, REPORTED_WITHIN_M,
} from '../campaign/engine';
import type { MissionFuelPlan } from '../campaign/fuelPlan';
import {
  type ExploredStamp,
  type RadarCone,
  type SensorCircle,
} from '../mission/fogOfWar';
import { bearingDegBetween, type PlannedWaypoint } from '../mission/routePlan';
import type { RouteThreatReport } from '../mission/routeThreat';
import type { WeatherMap } from '../sim';
import { ICELAND_GCI_SITES, sampleWeatherMap } from '../sim';
import {
  type MapViewport, NM_M, worldToCanvas, type StrategicMapOptions, theaterBoundsForPack, type MapLayerOptions, DEFAULT_MAP_LAYERS,
} from './mapViewport';
import { drawBaseTheater, projectLatLonLocal } from './baseMap';

/** Draw soft translucent synoptic cloud decks and active rain/storm fronts onto the theater map. */
export function drawWeatherOverlay(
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
export function drawChartChrome(ctx: CanvasRenderingContext2D, W: number, H: number, vp: MapViewport): void {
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
export function drawPlannedRoute(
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
export function drawAwacsOrbit(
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
export function drawQraBadge(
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
    for (const x of frontCrossings(c, f.id)) {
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
        : (pack.words.carrierTag);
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
  const bikfAf = c.airfields.find((a) => a.id === pack.homeBase);
  if (bikfAf && bikfAf.owner === 'nato' && bikfAf.operational && (c.natoAir?.['lightning-f6']?.available ?? 2) >= 2) {
    drawQraBadge(ctx, pxOf(bikfAf.x), pyOf(bikfAf.y), 'QRA 2× F.6', 'ready', 'blue');
  }
  if (layers.threats) {
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational && (af.airheadStage === 'fighter-ops' || af.airheadStage === 'supplying')) {
        const type = selectSovietQraTypeForAirhead(af, sovietAirLiveCounts(c), theaterPackById(c.packId).siegeBase);
        if (type) drawQraBadge(ctx, pxOf(af.x), pyOf(af.y), `QRA 2× ${c.sovietAir[type]!.label.split(' ')[0]}`, 'ready', 'red');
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
export function drawFogOfWarOverlay(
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
export function drawSensorRims(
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
