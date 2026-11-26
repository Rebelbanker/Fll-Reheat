import { airfields } from '../data/airfields';
import { ENVELOPE_200NM_X_M, frontPosition, type CampaignState, type GeneratedMission } from '../campaign/engine';
import type { AirborneRadar, CombatTarget, GroundTarget, RwrSystem, SimState, WeatherMap, WeatherSystem } from '../sim';
import { ICELAND_BULLSEYE, ICELAND_GCI_SITES, SOVIET_VESSEL_SPECS, generateWeatherMap, sampleWeatherMap } from '../sim';

// Alt+M In-Flight Theater Map + Campaign Strategic Map covering Iceland and the 200 NM east offshore strike envelope
// (x: -150 km .. +900 km east of Keflavik, y: -150 km .. +400 km north of Keflavik).

const X_MIN = -150_000;
const X_MAX = 900_000;
const Y_MIN = -150_000;
const Y_MAX = 400_000;

const MAJOR_AIRFIELDS = new Set(['BIKF', 'BIRK', 'BIAR', 'BIEG', 'BIHN', 'BIIS', 'BIVM']);

/** Rough closed polygon of Iceland's coastline in game metres (east, north of Keflavik) for crisp strategic map rendering. */
const ICELAND_COAST: ReadonlyArray<[number, number]> = [
  [-12_000, -18_000], [32_000, 16_000], [20_000, 72_000], [-56_000, 92_000], [-30_000, 150_000],
  [-45_000, 235_000], [25_000, 260_000], [95_000, 210_000], [150_000, 250_000], [210_000, 200_000],
  [270_000, 265_000], [375_000, 260_000], [435_000, 185_000], [425_000, 115_000], [360_000, 52_000],
  [280_000, 5_000], [180_000, -38_000], [95_000, -20_000], [20_000, -16_000],
];

const toPx = (x: number, W: number) => ((x - X_MIN) / (X_MAX - X_MIN)) * W;
const toPy = (y: number, H: number) => (1 - (y - Y_MIN) / (Y_MAX - Y_MIN)) * H;

function drawBaseTheater(ctx: CanvasRenderingContext2D, W: number, H: number, groundAt?: (x: number, y: number) => number): void {
  ctx.fillStyle = '#071b2d';
  ctx.fillRect(0, 0, W, H);

  // 100 km tactical grid
  ctx.strokeStyle = 'rgba(120,175,215,0.12)';
  ctx.lineWidth = 1;
  for (let x = -100_000; x <= 900_000; x += 100_000) {
    const xx = toPx(x, W);
    ctx.beginPath(); ctx.moveTo(xx, 0); ctx.lineTo(xx, H); ctx.stroke();
  }
  for (let y = -100_000; y <= 400_000; y += 100_000) {
    const yy = toPy(y, H);
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W, yy); ctx.stroke();
  }

  // Iceland landmass
  if (groundAt) {
    ctx.fillStyle = '#25392c';
    const stepM = 8000;
    const cellW = Math.ceil((stepM / (X_MAX - X_MIN)) * W) + 1;
    const cellH = Math.ceil((stepM / (Y_MAX - Y_MIN)) * H) + 1;
    for (let x = -120_000; x <= 460_000; x += stepM) {
      for (let y = -90_000; y <= 310_000; y += stepM) {
        if (groundAt(x, y) > 1) ctx.fillRect(toPx(x, W) - cellW / 2, toPy(y, H) - cellH / 2, cellW, cellH);
      }
    }
  } else {
    ctx.fillStyle = '#243a2e';
    ctx.strokeStyle = 'rgba(130,190,150,0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ICELAND_COAST.forEach(([x, y], i) => {
      const px = toPx(x, W), py = toPy(y, H);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 200 NM East engagement boundary
  const x200 = toPx(ENVELOPE_200NM_X_M, W);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,190,74,0.65)';
  ctx.setLineDash([7, 5]);
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x200, 0); ctx.lineTo(x200, H); ctx.stroke();
  ctx.fillStyle = '#ffd24a';
  ctx.font = 'bold 11px ui-monospace, monospace';
  ctx.fillText('200 NM TSR-2 ENVELOPE', x200 - 155, 18);
  ctx.restore();

  // Authentic NATO Bullseye anchor (Central Iceland / Hofsjökull) with 50 & 100 NM range rings + fixed IADS GCI radar domes (H-1 Rockville, H-3 Stokksnes)
  ctx.save();
  const bx = toPx(ICELAND_BULLSEYE.x, W);
  const by = toPy(ICELAND_BULLSEYE.y, H);
  const pxPerM = W / (X_MAX - X_MIN);
  ctx.strokeStyle = 'rgba(102, 204, 255, 0.34)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const ringNm of [50, 100]) {
    ctx.beginPath();
    ctx.arc(bx, by, ringNm * 1852 * pxPerM, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(102, 204, 255, 0.72)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(bx, by, 7, 0, Math.PI * 2);
  ctx.moveTo(bx - 11, by); ctx.lineTo(bx + 11, by);
  ctx.moveTo(bx, by - 11); ctx.lineTo(bx, by + 11);
  ctx.stroke();
  ctx.fillStyle = '#8ee0ff';
  ctx.font = 'bold 9.5px ui-monospace, monospace';
  ctx.fillText(`BULLSEYE (${ICELAND_BULLSEYE.name})`, bx + 10, by - 6);

  for (const site of ICELAND_GCI_SITES) {
    const sx = toPx(site.pos.x, W);
    const sy = toPy(site.pos.y, H);
    ctx.strokeStyle = 'rgba(102, 204, 255, 0.55)';
    ctx.fillStyle = '#66ccff';
    ctx.beginPath();
    ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText(`GCI ${site.id}`, sx + 6, sy + 3);
  }
  ctx.restore();
}

/** Draw soft translucent synoptic cloud decks and active rain/storm fronts onto the theater map. */
function drawWeatherOverlay(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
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
    const northM = Y_MAX - ((r + 0.5) / rows) * (Y_MAX - Y_MIN);
    const py = (r / rows) * H;
    for (let c = 0; c < cols; c++) {
      const eastM = X_MIN + ((c + 0.5) / cols) * (X_MAX - X_MIN);
      const px = (c / cols) * W;
      const s = sampleWeatherMap(map, eastM, northM, driftE, driftN);
      if (s.cover > 0.25) {
        const a = Math.min(0.26, (s.cover - 0.25) * 0.34);
        ctx.fillStyle = `rgba(210,228,245,${a.toFixed(3)})`;
        ctx.fillRect(px, py, cellW, cellH);
      }
      if (s.precip > 0.14) {
        // Weather-radar style precipitation echo: soft cyan-green light rain -> amber heavy storm core
        const a = Math.min(0.42, (s.precip - 0.12) * 0.52);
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

/** Draw the live Operation Northern Watch Strategic Map onto a canvas on the Campaign Command Home Screen. */
export function drawCampaignStrategicMap(canvas: HTMLCanvasElement, c: CampaignState, mission: GeneratedMission | null): void {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  drawBaseTheater(ctx, W, H);
  // Overlay this turn's synoptic Iceland weather fronts (same seed as the 3D flight!)
  const cmpWxMap = generateWeatherMap({ seed: c.seed + c.turn * 1013, anchorPreset: c.weather, anchorEastM: 0, anchorNorthM: 0 });
  drawWeatherOverlay(ctx, W, H, cmpWxMap);

  // Active ground frontlines (Northern & Southern Ring Roads)
  for (const f of c.fronts) {
    if (!f.active) continue;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,95,87,0.75)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    const pos = frontPosition(f);
    f.route.forEach((pt, idx) => {
      const px = toPx(pt.x, W), py = toPy(pt.y, H);
      if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.fillStyle = '#ff6b63';
    ctx.beginPath();
    ctx.arc(toPx(pos.x, W), toPy(pos.y, H), 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = 'bold 10px ui-monospace, monospace';
    ctx.fillText(`FRONT: ${pos.sectorName}`, toPx(pos.x, W) + 8, toPy(pos.y, H) + 3);
    ctx.restore();
  }

  // Airfields colored by live ownership & Soviet airhead operational status
  ctx.font = 'bold 11px ui-monospace, monospace';
  for (const af of c.airfields) {
    const ax = toPx(af.x, W), ay = toPy(af.y, H);
    ctx.fillStyle = af.owner === 'nato' ? '#5ed4ff' : af.owner === 'contested' ? '#ffd24a' : af.operational ? '#ff4040' : '#888f96';
    ctx.beginPath(); ctx.arc(ax, ay, 4.5, 0, Math.PI * 2); ctx.fill();
    const tag = af.owner === 'soviet' ? `${af.id} (${af.operational ? 'RED AIRHEAD' : 'CRATERED'})` : af.id;
    ctx.fillText(tag, ax + 7, ay + 4);
  }

  // Soviet Task Forces (3 authentic 1986 Northern Fleet detachments: DESO+OKP, KUG, KPUG)
  for (const tf of c.taskForces) {
    const alive = tf.ships.filter((s) => !s.destroyed).length;
    if (alive === 0) continue;
    const tx = toPx(tf.x, W), ty = toPy(tf.y, H);
    ctx.strokeStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.fillStyle = c.hostilitiesOpen ? '#ff5c5c' : '#ffd24a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(tx, ty - 7); ctx.lineTo(tx + 7, ty); ctx.lineTo(tx, ty + 7); ctx.lineTo(tx - 7, ty);
    ctx.closePath();
    ctx.stroke();
    ctx.font = 'bold 10px ui-monospace, monospace';
    const nm = Math.max(0, Math.round((tf.x - 435_200) / 1852));
    const roleTag = tf.role === 'amphibious' ? 'DESO/OKP' : tf.role === 'kug' ? 'KUG (KIROV/SLAVA)' : 'KPUG (KIEV)';
    const label = c.hostilitiesOpen
      ? `${roleTag} (${alive} ships, ${nm} NM)`
      : `? EXERCISE OR INVASION: ${roleTag} (${nm} NM E)`;
    ctx.fillText(label, tx - 85, ty - 11);
  }

  // Live Soviet ground formations
  for (const fm of c.formations) {
    const alive = fm.units.filter((u) => !u.destroyed).length;
    if (alive === 0) continue;
    const fx = toPx(fm.x, W), fy = toPy(fm.y, H);
    ctx.fillStyle = fm.kind === 'sam-battery' ? '#ff9f43' : '#ff4d4d';
    ctx.fillRect(fx - 4, fy - 4, 8, 8);
  }

  // Selected TSR-2 Mission Route: BIKF -> IP -> TARGET
  if (mission) {
    const bx = toPx(0, W), by = toPy(0, H);
    const ix = toPx(mission.ipX, W), iy = toPy(mission.ipY, H);
    const tx = toPx(mission.targetX, W), ty = toPy(mission.targetY, H);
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
    ctx.fillText('IP (Shift+N)', ix - 22, iy + 16);
    ctx.fillStyle = '#ffd24a';
    ctx.fillText(mission.kind, tx + 13, ty + 4);
    ctx.restore();
  }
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
      'width:min(94vw,980px);background:#09131c;border:1px solid rgba(124,196,255,0.35);border-radius:10px;padding:12px 14px;box-shadow:0 20px 50px rgba(0,0,0,0.65);color:#d7e8f5;';
    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:13px;letter-spacing:0.06em;';
    hdr.innerHTML = '<strong>ICELAND THEATRE MAP · 200 NM OFFSHORE ENVELOPE</strong><span style="color:#8aa8bd">Shift+M or Esc to close · Shift+N skip to IP/RTB</span>';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 940;
    this.canvas.height = 490;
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
    weather?: WeatherSystem | null;
    /** When true (Full Realism / Paper Chart mode), hides unspotted enemy ground & air units — only radar/RWR contacts & friendlies show. */
    fogOfWar?: boolean;
  }): void {
    if (!this.visible) return;
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    drawBaseTheater(ctx, W, H, opts.groundAt);
    if (opts.weather?.weatherMap) {
      drawWeatherOverlay(ctx, W, H, opts.weather.weatherMap, opts.weather.mapDrift[0], opts.weather.mapDrift[1]);
    }

    // Icelandic airfields
    ctx.font = '10px ui-monospace, monospace';
    for (const a of airfields()) {
      const ax = toPx(a.x, W);
      const ay = toPy(a.y, H);
      const major = MAJOR_AIRFIELDS.has(a.id);
      ctx.fillStyle = major ? '#6be0ff' : 'rgba(107,224,255,0.45)';
      ctx.beginPath(); ctx.arc(ax, ay, major ? 3.5 : 2, 0, Math.PI * 2); ctx.fill();
      if (major) ctx.fillText(a.id, ax + 5, ay + 3);
    }

    // Mission route (BIKF -> IP -> TARGET)
    if (opts.mission) {
      const bx = toPx(0, W), by = toPy(0, H);
      const ix = toPx(opts.mission.ipX, W), iy = toPy(opts.mission.ipY, H);
      const tx = toPx(opts.mission.targetX, W), ty = toPy(opts.mission.targetY, H);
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

    // Ground targets, naval ships & SAM rings (in Fog of War mode, only show contacts currently seen by Blue Vixen radar or RWR).
    const detectedIds = opts.fogOfWar
      ? new Set<string>([
          ...opts.radar.contacts.map((c) => c.id),
          ...opts.rwr.threats.map((th) => th.id),
        ])
      : null;
    for (const g of opts.groundTargets) {
      if (g.destroyed || g.type.scoring) continue;
      if (detectedIds && !detectedIds.has(g.uid)) continue;
      const gx = toPx(g.pos.x, W);
      const gy = toPy(g.pos.y, H);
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

    // Dynamic AI air traffic: friendly blue (Lightnings, F-15Cs, C-130/C-141/VC10, AWACS) vs hostile red (only when detected in Fog of War).
    for (const a of opts.airTargets ?? []) {
      if (a.down) continue;
      if (detectedIds && a.team !== 'blue' && !detectedIds.has(a.id)) continue;
      const ax = toPx(a.entity.pos.x, W);
      const ay = toPy(a.entity.pos.y, H);
      ctx.fillStyle = a.team === 'blue' ? '#59e0ff' : '#ff5c5c';
      ctx.beginPath(); ctx.arc(ax, ay, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillText(a.data.name.split(' ')[0] ?? a.data.id, ax + 5, ay + 3);
    }

    // Player TSR-2 + heading vector
    const p = opts.state.pos;
    const px = toPx(p.x, W);
    const py = toPy(p.y, H);
    const hdg = opts.state.data.heading;
    ctx.strokeStyle = '#7dff8e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.sin(hdg) * 24, py - Math.cos(hdg) * 24);
    ctx.stroke();
    ctx.fillStyle = '#7dff8e';
    ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill();

    const eastNm = (p.x / 1852).toFixed(0);
    const northNm = (p.y / 1852).toFixed(0);
    const altFt = Math.round(p.z / 0.3048).toLocaleString('en-US');
    const wxWords = opts.weather ? ` · WX: ${opts.weather.localLabelAt(p.x, p.y)}` : '';
    this.infoEl.innerHTML =
      `<span>POS: ${eastNm} NM E, ${northNm} NM N of BIKF · ALT ${altFt} ft · HDG ${String(Math.round(((hdg * 180) / Math.PI + 360) % 360)).padStart(3, '0')}°${wxWords}</span>` +
      `<span>${opts.mission ? opts.mission.title + ' · ' : ''}RDR ${opts.radar.mode} (${opts.radar.contacts.length}) · RWR ${opts.rwr.threats.length}</span>`;
  }
}
