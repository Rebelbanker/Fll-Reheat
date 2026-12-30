import type { WaypointFuelPoint } from '../campaign/fuelPlan';
import type { RouteElevationProfile } from '../mission/routeThreat';

// Vertical Terrain, Planned Altitude, SAM Exposure & Fuel-Per-Waypoint Profile Canvas Renderer.
// Embedded directly beneath the 2D Iceland Tactical Chart inside the Mission Briefing Room.

export interface RouteProfileDrawOptions {
  profile: RouteElevationProfile;
  fuelPoints: ReadonlyArray<WaypointFuelPoint>;
  totalFuelKg: number;
  reserveFuelKg: number;
}

export function drawRouteProfileCanvas(canvas: HTMLCanvasElement, opts: RouteProfileDrawOptions): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(420, Math.floor(canvas.clientWidth || 780));
  const H = Math.max(108, Math.floor(canvas.clientHeight || 118));
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
    canvas.width = W * dpr;
    canvas.height = H * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const { profile, fuelPoints, totalFuelKg, reserveFuelKg } = opts;
  const padL = 44;
  const padR = 46;
  const padT = 20;
  const padB = 20;
  const plotW = Math.max(100, W - padL - padR);
  const plotH = Math.max(40, H - padT - padB);
  const totalNm = Math.max(1, profile.totalNm);
  const maxAltFt = Math.max(5000, profile.maxAltFt);

  const xOf = (nm: number) => padL + (nm / totalNm) * plotW;
  const yAlt = (ft: number) => padT + plotH - (Math.max(0, Math.min(maxAltFt, ft)) / maxAltFt) * plotH;
  const yFuel = (kg: number) => padT + plotH - (Math.max(0, Math.min(totalFuelKg, kg)) / Math.max(1, totalFuelKg)) * plotH;

  // 1. Background
  ctx.fillStyle = '#07131e';
  ctx.fillRect(0, 0, W, H);

  // 2. Horizontal altitude reference lines
  ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.strokeStyle = 'rgba(124, 196, 255, 0.12)';
  ctx.lineWidth = 1;
  const altSteps = maxAltFt >= 25_000 ? [0, 10_000, 20_000, 30_000] : [0, 5_000, 10_000, 15_000];
  for (const ft of altSteps) {
    if (ft > maxAltFt) continue;
    const y = yAlt(ft);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
    ctx.fillStyle = 'rgba(154, 196, 222, 0.72)';
    ctx.textAlign = 'right';
    ctx.fillText(ft === 0 ? 'SEA' : `${ft / 1000}k`, padL - 5, y + 3);
  }

  // Right axis fuel ticks
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 210, 74, 0.78)';
  ctx.fillText(`${(totalFuelKg / 1000).toFixed(1)}t`, W - padR + 5, padT + 6);
  const yRes = yFuel(reserveFuelKg);
  ctx.strokeStyle = 'rgba(255, 107, 99, 0.45)';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, yRes);
  ctx.lineTo(W - padR, yRes);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#ff8a82';
  ctx.fillText('BINGO', W - padR + 5, yRes + 3);

  // 3. Red translucent SAM-exposed vertical bands
  const samples = profile.samples;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    if (!a.inSamRing && !b.inSamRing) continue;
    const x0 = xOf(a.cumDistNm);
    const x1 = xOf(b.cumDistNm);
    ctx.fillStyle = 'rgba(255, 76, 62, 0.16)';
    ctx.fillRect(x0, padT, Math.max(1.5, x1 - x0), plotH);
  }

  // 4. Filled Icelandic terrain / glacier relief silhouette
  if (samples.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(xOf(samples[0]!.cumDistNm), padT + plotH);
    for (const s of samples) {
      ctx.lineTo(xOf(s.cumDistNm), yAlt(s.terrainFt));
    }
    ctx.lineTo(xOf(samples[samples.length - 1]!.cumDistNm), padT + plotH);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(182, 208, 224, 0.55)');
    grad.addColorStop(0.55, 'rgba(72, 102, 114, 0.62)');
    grad.addColorStop(1, 'rgba(28, 46, 56, 0.85)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = xOf(s.cumDistNm);
      const y = yAlt(s.terrainFt);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(164, 206, 226, 0.62)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // 5. Planned flight altitude polyline (color-coded: cyan low-level, emerald cruise, red warning if terrain clearance < 450 ft)
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      ctx.beginPath();
      ctx.moveTo(xOf(a.cumDistNm), yAlt(a.plannedAltFt));
      ctx.lineTo(xOf(b.cumDistNm), yAlt(b.plannedAltFt));
      const lowClear = b.clearanceFt < 450 && b.plannedAltFt > 500;
      ctx.strokeStyle = lowClear
        ? '#ff5a52'
        : b.plannedAltFt <= 2500
          ? '#56f5ff'
          : '#7dff8e';
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }
  }

  // 6. Gold dashed Fuel-Remaining curve & per-waypoint fuel labels
  if (fuelPoints.length >= 2) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = '#ffd24a';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    fuelPoints.forEach((fp, i) => {
      const x = xOf(fp.cumDistNm);
      const y = yFuel(fp.fuelRemainingKg);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    for (const fp of fuelPoints) {
      const x = xOf(fp.cumDistNm);
      const y = yFuel(fp.fuelRemainingKg);
      ctx.fillStyle = fp.belowReserve ? '#ff6b63' : '#ffd24a';
      ctx.beginPath();
      ctx.arc(x, y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 7. Waypoint vertical markers & labels along bottom axis
  ctx.textAlign = 'center';
  for (let i = 0; i < profile.waypointMarkers.length; i++) {
    const m = profile.waypointMarkers[i]!;
    const x = xOf(m.cumDistNm);
    ctx.strokeStyle = 'rgba(200, 226, 244, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();

    ctx.fillStyle = m.kind === 'target' ? '#ff8b80' : m.kind === 'ip' ? '#ffd24a' : '#b7d6ea';
    ctx.fillText(m.code, x, H - 6);

    const fp = fuelPoints[i];
    if (fp && (i === 0 || i === profile.waypointMarkers.length - 1 || m.kind === 'ip' || m.kind === 'target')) {
      const labelKg = `${(Math.max(0, fp.fuelRemainingKg) / 1000).toFixed(1)}t`;
      ctx.fillStyle = fp.belowReserve ? '#ff6b63' : '#ffe384';
      ctx.fillText(labelKg, x, Math.max(padT + 9, yFuel(fp.fuelRemainingKg) - 5));
    }
  }

  // 8. Top legend bar inside canvas
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9ad0ec';
  ctx.fillText('VERTICAL TERRAIN, ALTITUDE & FUEL PROFILE', padL, 12);
  ctx.fillStyle = '#7dff8e';
  ctx.fillText('━ ALT', padL + 240, 12);
  ctx.fillStyle = '#ffd24a';
  ctx.fillText('┅ FUEL (t)', padL + 286, 12);
  ctx.fillStyle = '#ff7d73';
  ctx.fillText('█ SAM RING', padL + 356, 12);
  if (profile.lowClearanceCount > 0) {
    ctx.fillStyle = '#ff5c54';
    ctx.fillText(`⚠ TERRAIN CLEARANCE <450 FT`, padL + 436, 12);
  }
}
