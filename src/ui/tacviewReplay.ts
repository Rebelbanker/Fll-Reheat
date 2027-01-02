import { theaterPackById } from '../campaign/engine';
import { airfields } from '../data/airfields';
import { formatMissionTime, type TimelineEntry } from '../mission/debrief';
import { sampleTapeAt, type TacviewTape } from '../mission/tacviewTape';

// Interactive Post-Sortie "Tacview" 2D Tactical Map & Altitude/Speed Profile Replay Widget.
// Embedded inside the Debrief modal so pilots can scrub, play back (1x..16x), zoom/pan, and jump
// directly to any timeline event (launches, SAM evasion, weapon hits, kills, touchdown).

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

const ICELAND_GLACIERS: ReadonlyArray<{ x: number; y: number; rx: number; ry: number; rot: number }> = [
  { x: 278_000, y: 62_000, rx: 64_000, ry: 42_000, rot: -0.22 },
  { x: 174_000, y: 98_000, rx: 22_000, ry: 17_000, rot: 0.1 },
  { x: 112_000, y: 84_000, rx: 26_000, ry: 13_000, rot: -0.58 },
  { x: 172_000, y: -15_000, rx: 16_000, ry: 11_000, rot: 0.1 },
];

const MAJOR_AIRFIELDS = new Set(['BIKF', 'BIRK', 'BIAR', 'BIEG', 'BIHN', 'BIIS', 'BIVM']);
const SPEEDS = [1, 2, 4, 8, 16] as const;
const M_TO_FT = 3.28084;
const NM_M = 1852;

export interface TacviewReplayHandle {
  element: HTMLElement;
  seekTo: (timeS: number, autoPlay?: boolean) => void;
  togglePlay: () => void;
  dispose: () => void;
}

interface ViewBox {
  cx: number;
  cy: number;
  /** Half-width in metres. */
  halfW: number;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...kids: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const kid of kids) if (kid != null) n.append(kid);
  return n;
}

function altColor(altM: number): string {
  const ft = altM * M_TO_FT;
  if (ft < 1000) return '#56f5ff';
  if (ft < 6000) return '#7dff8e';
  if (ft < 18000) return '#ffd24a';
  return '#ff8a5c';
}

function drawChevron(ctx: CanvasRenderingContext2D, px: number, py: number, hdgRad: number, size: number, fill: string, stroke: string): void {
  ctx.save();
  ctx.translate(px, py);
  // Canvas y points down; heading 0 = North (0, -1), +PI/2 = East (+1, 0)
  ctx.rotate(hdgRad);
  ctx.beginPath();
  ctx.moveTo(0, -size * 1.15);
  ctx.lineTo(size * 0.85, size * 0.9);
  ctx.lineTo(0, size * 0.42);
  ctx.lineTo(-size * 0.85, size * 0.9);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}

export interface TacviewReplayOptions {
  packId?: string;
  homeId?: string;
}

export function createTacviewReplayWidget(
  tape: TacviewTape,
  timeline: ReadonlyArray<TimelineEntry>,
  onTimeUpdate?: (timeS: number) => void,
  opts?: TacviewReplayOptions,
): TacviewReplayHandle {
  const pack = theaterPackById(opts?.packId);
  const isIceland = pack.isIceland;
  const allAirfields = isIceland ? airfields().filter((a) => MAJOR_AIRFIELDS.has(a.id)) : airfields();
  const homeId = opts?.homeId ?? pack.homeBase;

  let playing = true;
  let speedIdx = tape.durationS > 180 ? 2 : tape.durationS > 60 ? 1 : 0; // Start at 4x/2x/1x depending on sortie length
  let playheadS = 0;
  let followPlayer = false;
  let showSamRings = true;
  let showLabels = true;
  let disposed = false;
  let rafId = 0;
  let lastWallMs = performance.now();

  const initialBox = (): ViewBox => {
    const cx = (tape.bounds.minX + tape.bounds.maxX) * 0.5;
    const cy = (tape.bounds.minY + tape.bounds.maxY) * 0.5;
    const spanX = Math.max(24_000, tape.bounds.maxX - tape.bounds.minX);
    const spanY = Math.max(14_000, tape.bounds.maxY - tape.bounds.minY);
    // Canvas aspect is ~2.1 : 1
    const halfW = Math.max(spanX * 0.52, (spanY * 0.54) * 2.05);
    return { cx, cy, halfW };
  };
  let view: ViewBox = initialBox();

  // ---- DOM Layout ----
  const mapCanvas = el('canvas', { class: 'tacview-canvas' });
  const profileCanvas = el('canvas', { class: 'tacview-profile' });

  const playBtn = el('button', { type: 'button', class: 'tacview-btn tacview-btn-accent' }, '⏸ Pause');
  const speedBtn = el('button', { type: 'button', class: 'tacview-btn' }, `${SPEEDS[speedIdx]}×`);
  const followBtn = el('button', { type: 'button', class: 'tacview-btn' }, 'Follow Jet');
  const fitBtn = el('button', { type: 'button', class: 'tacview-btn' }, 'Fit Sortie');
  const samBtn = el('button', { type: 'button', class: 'tacview-btn tacview-btn-on' }, 'SAM Rings');
  const lblBtn = el('button', { type: 'button', class: 'tacview-btn tacview-btn-on' }, 'Labels');
  const zoomInBtn = el('button', { type: 'button', class: 'tacview-btn', title: 'Zoom In' }, '+');
  const zoomOutBtn = el('button', { type: 'button', class: 'tacview-btn', title: 'Zoom Out' }, '−');
  const timeLabel = el('span', { class: 'tacview-time' }, `T+00:00 / ${formatMissionTime(tape.durationS)}`);

  const controls = el('div', { class: 'tacview-controls' },
    playBtn,
    speedBtn,
    timeLabel,
    el('span', { class: 'tacview-spacer' }),
    followBtn,
    fitBtn,
    samBtn,
    lblBtn,
    zoomInBtn,
    zoomOutBtn,
  );

  const header = el('div', { class: 'tacview-head' },
    el('span', { class: 'tacview-title' }, 'TACVIEW TACTICAL REPLAY'),
    el('span', { class: 'tacview-hint' }, 'Drag pan · Scroll zoom · Space play/pause · ←/→ scrub · [ / ] speed · F follow'),
  );

  const root = el('div', { class: 'tacview-wrap' }, header, mapCanvas, profileCanvas, controls);

  const syncButtons = () => {
    playBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
    speedBtn.textContent = `${SPEEDS[speedIdx]}×`;
    followBtn.classList.toggle('tacview-btn-on', followPlayer);
    samBtn.classList.toggle('tacview-btn-on', showSamRings);
    lblBtn.classList.toggle('tacview-btn-on', showLabels);
  };
  syncButtons();

  // ---- Interaction (Zoom / Pan / Scrub) ----
  let draggingMap = false;
  let dragStartPx = 0;
  let dragStartPy = 0;
  let dragStartCx = 0;
  let dragStartCy = 0;

  const worldPerPx = () => {
    const w = Math.max(mapCanvas.clientWidth, 320);
    return (view.halfW * 2) / w;
  };

  mapCanvas.addEventListener('pointerdown', (e) => {
    draggingMap = true;
    followPlayer = false;
    syncButtons();
    dragStartPx = e.clientX;
    dragStartPy = e.clientY;
    dragStartCx = view.cx;
    dragStartCy = view.cy;
    mapCanvas.setPointerCapture(e.pointerId);
  });
  mapCanvas.addEventListener('pointermove', (e) => {
    if (!draggingMap) return;
    const mpp = worldPerPx();
    view.cx = dragStartCx - (e.clientX - dragStartPx) * mpp;
    view.cy = dragStartCy + (e.clientY - dragStartPy) * mpp;
  });
  const endDrag = () => { draggingMap = false; };
  mapCanvas.addEventListener('pointerup', endDrag);
  mapCanvas.addEventListener('pointercancel', endDrag);

  mapCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = mapCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const aspect = rect.width / Math.max(rect.height, 1);
    const halfH = view.halfW / aspect;
    const wx = view.cx - view.halfW + (mx / rect.width) * view.halfW * 2;
    const wy = view.cy + halfH - (my / rect.height) * halfH * 2;
    const factor = e.deltaY > 0 ? 1.18 : 0.85;
    const nextHalfW = Math.max(4_000, Math.min(600_000, view.halfW * factor));
    const scale = nextHalfW / view.halfW;
    view.halfW = nextHalfW;
    if (!followPlayer) {
      view.cx = wx - (wx - view.cx) * scale;
      view.cy = wy - (wy - view.cy) * scale;
    }
  }, { passive: false });

  let scrubbing = false;
  let hoverX: number | null = null;
  const scrubFromClientX = (clientX: number) => {
    const rect = profileCanvas.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(rect.width, 1)));
    playheadS = frac * tape.durationS;
    onTimeUpdate?.(playheadS);
  };
  profileCanvas.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    scrubFromClientX(e.clientX);
    profileCanvas.setPointerCapture(e.pointerId);
  });
  profileCanvas.addEventListener('pointermove', (e) => {
    const rect = profileCanvas.getBoundingClientRect();
    hoverX = e.clientX - rect.left;
    if (scrubbing) scrubFromClientX(e.clientX);
  });
  profileCanvas.addEventListener('pointerleave', () => {
    hoverX = null;
    profileCanvas.title = '';
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (disposed || e.defaultPrevented) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!playing && playheadS >= tape.durationS - 0.1) playheadS = 0;
      playing = !playing;
      syncButtons();
    } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      e.preventDefault();
      const step = (e.shiftKey ? 15 : 5) * (e.code === 'ArrowRight' ? 1 : -1);
      playheadS = Math.max(0, Math.min(tape.durationS, playheadS + step));
      onTimeUpdate?.(playheadS);
    } else if (e.key === '[' || e.key === ']') {
      e.preventDefault();
      speedIdx = Math.max(0, Math.min(SPEEDS.length - 1, speedIdx + (e.key === ']' ? 1 : -1)));
      syncButtons();
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      followPlayer = !followPlayer;
      if (followPlayer) view.halfW = Math.min(view.halfW, 45_000);
      syncButtons();
    }
  };
  window.addEventListener('keydown', onKeyDown);
  const endScrub = () => { scrubbing = false; };
  profileCanvas.addEventListener('pointerup', endScrub);
  profileCanvas.addEventListener('pointercancel', endScrub);

  playBtn.addEventListener('click', () => {
    if (!playing && playheadS >= tape.durationS - 0.1) playheadS = 0;
    playing = !playing;
    syncButtons();
  });
  speedBtn.addEventListener('click', () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    syncButtons();
  });
  followBtn.addEventListener('click', () => {
    followPlayer = !followPlayer;
    if (followPlayer) view.halfW = Math.min(view.halfW, 45_000);
    syncButtons();
  });
  fitBtn.addEventListener('click', () => {
    followPlayer = false;
    view = initialBox();
    syncButtons();
  });
  samBtn.addEventListener('click', () => {
    showSamRings = !showSamRings;
    syncButtons();
  });
  lblBtn.addEventListener('click', () => {
    showLabels = !showLabels;
    syncButtons();
  });
  zoomInBtn.addEventListener('click', () => { view.halfW = Math.max(4_000, view.halfW * 0.72); });
  zoomOutBtn.addEventListener('click', () => { view.halfW = Math.min(600_000, view.halfW * 1.38); });

  // ---- Drawing ----
  const drawMap = (W: number, H: number, dpr: number) => {
    const ctx = mapCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const state = sampleTapeAt(tape, playheadS);
    if (followPlayer) {
      view.cx = state.player.x;
      view.cy = state.player.y;
    }

    const aspect = W / Math.max(H, 1);
    const halfW = view.halfW;
    const halfH = halfW / aspect;
    const xMin = view.cx - halfW;
    const yMax = view.cy + halfH;
    const toPx = (wx: number, wy: number): [number, number] => [
      ((wx - xMin) / (halfW * 2)) * W,
      ((yMax - wy) / (halfH * 2)) * H,
    ];
    const pxPerM = W / (halfW * 2);

    // 1. Deep North Atlantic CRT chart background
    ctx.fillStyle = '#071421';
    ctx.fillRect(0, 0, W, H);

    // 2. Tactical 20 NM / 50 NM grid
    const gridNm = halfW > 180_000 ? 50 : halfW > 70_000 ? 20 : halfW > 22_000 ? 10 : 5;
    const gridStepM = gridNm * NM_M;
    const gx0 = Math.floor(xMin / gridStepM) * gridStepM;
    const gy0 = Math.floor((view.cy - halfH) / gridStepM) * gridStepM;
    ctx.strokeStyle = 'rgba(110, 175, 220, 0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = gx0; gx <= view.cx + halfW; gx += gridStepM) {
      const [px] = toPx(gx, 0);
      ctx.moveTo(px, 0);
      ctx.lineTo(px, H);
    }
    for (let gy = gy0; gy <= yMax; gy += gridStepM) {
      const [, py] = toPx(0, gy);
      ctx.moveTo(0, py);
      ctx.lineTo(W, py);
    }
    ctx.stroke();

    // 3. Iceland landmass + glaciers (omitted on other theater packs so Oslo does not render Iceland's coast)
    if (isIceland) {
      ctx.save();
      ctx.beginPath();
      ICELAND_COAST.forEach(([x, y], i) => {
        const [px, py] = toPx(x, y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = '#13242b';
      ctx.fill();
      ctx.strokeStyle = 'rgba(130, 198, 225, 0.34)';
      ctx.lineWidth = 1.25;
      ctx.stroke();

      for (const gl of ICELAND_GLACIERS) {
        const [gx, gy] = toPx(gl.x, gl.y);
        ctx.save();
        ctx.translate(gx, gy);
        ctx.rotate(-gl.rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, Math.max(2, gl.rx * pxPerM), Math.max(2, gl.ry * pxPerM), 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(198, 224, 240, 0.12)';
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    // 4. Airfields
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const af of allAirfields) {
      const [ax, ay] = toPx(af.x, af.y);
      if (ax < -20 || ax > W + 20 || ay < -20 || ay > H + 20) continue;
      ctx.strokeStyle = af.id === homeId ? '#7dff8e' : '#6cb4d8';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ax, ay, af.id === homeId ? 4.5 : 3.2, 0, Math.PI * 2);
      ctx.stroke();
      if (showLabels) {
        ctx.fillStyle = af.id === homeId ? '#95ffaa' : 'rgba(165, 212, 236, 0.78)';
        ctx.fillText(af.id, ax + 6, ay + 3);
      }
    }

    // 5. Ground & Naval Units (+ SAM rings)
    for (const g of state.ground) {
      const [gx, gy] = toPx(g.x, g.y);
      if (showSamRings && !g.destroyed && g.samRangeM && g.samRangeM > 0) {
        const rPx = g.samRangeM * pxPerM;
        if (rPx >= 4 && gx + rPx > -10 && gx - rPx < W + 10 && gy + rPx > -10 && gy - rPx < H + 10) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = 'rgba(255, 102, 84, 0.28)';
          ctx.fillStyle = 'rgba(255, 76, 60, 0.05)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(gx, gy, rPx, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
      if (gx < -20 || gx > W + 20 || gy < -20 || gy > H + 20) continue;
      if (g.destroyed) {
        ctx.strokeStyle = 'rgba(255, 92, 82, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(gx - 4, gy - 4);
        ctx.lineTo(gx + 4, gy + 4);
        ctx.moveTo(gx + 4, gy - 4);
        ctx.lineTo(gx - 4, gy + 4);
        ctx.stroke();
      } else if (g.kind === 'ship') {
        ctx.fillStyle = g.burning ? '#ff963c' : '#ff5f57';
        ctx.beginPath();
        ctx.moveTo(gx, gy - 5);
        ctx.lineTo(gx + 4.5, gy);
        ctx.lineTo(gx, gy + 5);
        ctx.lineTo(gx - 4.5, gy);
        ctx.closePath();
        ctx.fill();
        if (g.burning) {
          ctx.strokeStyle = 'rgba(255, 196, 84, 0.85)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(gx, gy, 7.5 + Math.sin(playheadS * 5) * 1.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = g.kind === 'sam' || g.kind === 'radar' ? '#ff7d57' : '#d6a45a';
        ctx.fillRect(gx - 3, gy - 3, 6, 6);
      }
      if (showLabels && (g.kind === 'ship' || g.kind === 'sam') && halfW < 140_000) {
        ctx.fillStyle = g.destroyed ? 'rgba(255,120,110,0.55)' : 'rgba(255,190,175,0.82)';
        ctx.fillText(g.name.slice(0, 18), gx + 7, gy + 3);
      }
    }

    // 6. Future full sortie path (faint dotted preview)
    if (tape.frames.length > 1) {
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = 'rgba(130, 200, 240, 0.22)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      tape.frames.forEach((f, i) => {
        const [px, py] = toPx(f.player.x, f.player.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();

      // Past player path colored by altitude band
      for (let i = 1; i <= state.frameIndex; i++) {
        const a = tape.frames[i - 1]!.player;
        const b = tape.frames[i]!.player;
        const [ax, ay] = toPx(a.x, a.y);
        const [bx, by] = toPx(b.x, b.y);
        ctx.strokeStyle = altColor((a.z + b.z) * 0.5);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
      if (state.frameIndex < tape.frames.length) {
        const lastP = tape.frames[state.frameIndex]!.player;
        const [ax, ay] = toPx(lastP.x, lastP.y);
        const [bx, by] = toPx(state.player.x, state.player.y);
        ctx.strokeStyle = altColor(state.player.z);
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }

      // Past wingman path
      ctx.save();
      ctx.strokeStyle = 'rgba(102, 240, 200, 0.58)';
      ctx.lineWidth = 1.4;
      let started = false;
      ctx.beginPath();
      for (let i = 0; i <= state.frameIndex; i++) {
        const wm = tape.frames[i]!.wingman;
        if (!wm || !wm.alive) { started = false; continue; }
        const [wx, wy] = toPx(wm.x, wm.y);
        if (!started) { ctx.moveTo(wx, wy); started = true; }
        else ctx.lineTo(wx, wy);
      }
      if (started && state.wingman?.alive) {
        const [wx, wy] = toPx(state.wingman.x, state.wingman.y);
        ctx.lineTo(wx, wy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 7. Recent bandit/escort trails (last 18 samples)
    const trailStart = Math.max(0, state.frameIndex - 18);
    const trailById = new Map<string, Array<[number, number, 'blue' | 'red']>>();
    for (let i = trailStart; i <= state.frameIndex; i++) {
      for (const a of tape.frames[i]!.air) {
        if (a.down) continue;
        let arr = trailById.get(a.id);
        if (!arr) { arr = []; trailById.set(a.id, arr); }
        arr.push([a.x, a.y, a.team]);
      }
    }
    for (const pts of trailById.values()) {
      if (pts.length < 2) continue;
      const team = pts[0]![2];
      ctx.strokeStyle = team === 'red' ? 'rgba(255, 96, 86, 0.35)' : 'rgba(108, 212, 255, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      pts.forEach(([x, y], idx) => {
        const [px, py] = toPx(x, y);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    // 8. Live Missiles / SAMs / Bombs in flight
    for (const m of state.missiles) {
      const [mx, my] = toPx(m.x, m.y);
      if (mx < -12 || mx > W + 12 || my < -12 || my > H + 12) continue;
      const col = m.kind === 'sam'
        ? '#ff4f42'
        : m.kind === 'bomb'
          ? '#ffd24a'
          : m.team === 'blue'
            ? '#ffffff'
            : '#ff7d54';
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(mx, my, m.kind === 'sam' ? 3.2 : 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = m.kind === 'sam' ? 'rgba(255,80,68,0.55)' : 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(mx, my, 6.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 9. Animated Event Flashes (Explosions, Kills, SAM launches, CIWS intercepts)
    for (const fl of state.activeFlashes) {
      const [fx, fy] = toPx(fl.x, fl.y);
      const frac = Math.min(1, fl.ageS / 5.5);
      const fade = (1 - frac) * (1 - frac);
      const r = 5 + frac * (fl.kind === 'kill' || fl.kind === 'explosion' ? 24 : 15);
      const col = fl.kind === 'kill'
        ? `rgba(125, 255, 142, ${fade})`
        : fl.kind === 'explosion'
          ? `rgba(255, 180, 72, ${fade})`
          : fl.kind === 'sam' || fl.kind === 'ciws'
            ? `rgba(255, 92, 74, ${fade})`
            : `rgba(180, 224, 255, ${fade * 0.7})`;
      ctx.strokeStyle = col;
      ctx.lineWidth = fl.kind === 'kill' ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.arc(fx, fy, r, 0, Math.PI * 2);
      ctx.stroke();
      if (fl.label && frac < 0.75) {
        ctx.fillStyle = col;
        ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(fl.label, fx + r * 0.55 + 4, fy - 4);
      }
    }

    // 10. Air Contacts (Bandits & NATO Escorts)
    for (const a of state.air) {
      const [ax, ay] = toPx(a.x, a.y);
      if (ax < -20 || ax > W + 20 || ay < -20 || ay > H + 20) continue;
      if (a.down) continue;
      const fill = a.team === 'red' ? '#ff5f57' : '#66d4ff';
      drawChevron(ctx, ax, ay, a.hdgRad, 6.5, fill, '#06111c');
      if (showLabels) {
        ctx.fillStyle = a.team === 'red' ? '#ffaaa4' : '#a8e4ff';
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`${a.name.slice(0, 14)} ${Math.round((a.z * M_TO_FT) / 100)}k`, ax + 9, ay + 3);
      }
    }

    // 11. Wingman
    if (state.wingman && state.wingman.alive) {
      const [wx, wy] = toPx(state.wingman.x, state.wingman.y);
      drawChevron(ctx, wx, wy, state.wingman.hdgRad, 7, '#66f0c8', '#04121b');
      if (showLabels) {
        ctx.fillStyle = '#8ef5d8';
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText('WINGMAN', wx + 9, wy + 3);
      }
    }

    // 12. Player Jet Chevron + Live Callout
    const [px, py] = toPx(state.player.x, state.player.y);
    drawChevron(
      ctx,
      px,
      py,
      state.player.hdgRad,
      8.5,
      state.player.alive ? '#7dff8e' : '#ff6b63',
      '#041118',
    );
    const altFt = Math.max(0, Math.round(state.player.z * M_TO_FT));
    const spdKt = Math.max(0, Math.round(state.player.speedKt));
    const hdgDeg = ((Math.round((state.player.hdgRad * 180) / Math.PI) % 360) + 360) % 360;
    if (showLabels) {
      ctx.fillStyle = '#c8ffd0';
      ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(`YOU · ${altFt.toLocaleString()}ft · ${spdKt}kt`, px + 11, py - 4);
    }

    // 13. Top-left CRT telemetry strip + Scale bar bottom-right
    ctx.fillStyle = 'rgba(7, 18, 30, 0.78)';
    ctx.fillRect(8, 8, 286, 22);
    ctx.strokeStyle = 'rgba(124, 196, 255, 0.25)';
    ctx.strokeRect(8, 8, 286, 22);
    ctx.fillStyle = '#b9e3ff';
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      `HDG ${String(hdgDeg).padStart(3, '0')}°  ALT ${String(altFt).padStart(5, ' ')} FT  SPD ${String(spdKt).padStart(3, ' ')} KT  MSL ${state.missiles.length}`,
      15,
      22,
    );

    const scaleNm = halfW > 180_000 ? 50 : halfW > 70_000 ? 20 : halfW > 22_000 ? 10 : 5;
    const scalePx = scaleNm * NM_M * pxPerM;
    ctx.strokeStyle = 'rgba(190, 226, 246, 0.72)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(W - 14 - scalePx, H - 14);
    ctx.lineTo(W - 14, H - 14);
    ctx.moveTo(W - 14 - scalePx, H - 18);
    ctx.lineTo(W - 14 - scalePx, H - 10);
    ctx.moveTo(W - 14, H - 18);
    ctx.lineTo(W - 14, H - 10);
    ctx.stroke();
    ctx.fillStyle = 'rgba(190, 226, 246, 0.85)';
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`${scaleNm} NM`, W - 14 - scalePx, H - 20);
  };

  const drawProfile = (W: number, H: number, dpr: number) => {
    const ctx = profileCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#091622';
    ctx.fillRect(0, 0, W, H);

    const dur = Math.max(tape.durationS, 1);
    const padT = 10;
    const padB = 8;
    const usableH = H - padT - padB;

    // Altitude filled curve
    if (tape.frames.length >= 2) {
      ctx.beginPath();
      tape.frames.forEach((f, i) => {
        const x = (f.t / dur) * W;
        const y = H - padB - Math.min(1, (f.player.z * M_TO_FT) / Math.max(tape.maxAltFt, 500)) * usableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo((tape.frames[tape.frames.length - 1]!.t / dur) * W, H - padB);
      ctx.lineTo((tape.frames[0]!.t / dur) * W, H - padB);
      ctx.closePath();
      ctx.fillStyle = 'rgba(86, 245, 255, 0.14)';
      ctx.fill();

      // Altitude line
      ctx.beginPath();
      tape.frames.forEach((f, i) => {
        const x = (f.t / dur) * W;
        const y = H - padB - Math.min(1, (f.player.z * M_TO_FT) / Math.max(tape.maxAltFt, 500)) * usableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#56f5ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Speed line (amber dashed)
      ctx.save();
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      tape.frames.forEach((f, i) => {
        const x = (f.t / dur) * W;
        const y = H - padB - Math.min(1, f.player.speedKt / Math.max(tape.maxSpeedKt, 200)) * usableH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = 'rgba(255, 210, 74, 0.72)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();
    }

    // Timeline event tick marks along the scrubber
    let hoverEv: { ev: TimelineEntry; x: number } | null = null;
    let bestHoverDist = 12;
    for (const ev of timeline) {
      const x = Math.max(1, Math.min(W - 1, (ev.timeS / dur) * W));
      const col = ev.tag === 'KILL'
        ? '#7dff8e'
        : ev.tag === 'WPN' || ev.tag === 'HIT'
          ? '#ffd24a'
          : ev.tag === 'THREAT' || ev.tag === 'DMG'
            ? '#ff6b63'
            : '#7cc4ff';
      ctx.fillStyle = col;
      ctx.fillRect(x - 1, 2, 2.5, ev.tag === 'KILL' || ev.tag === 'DMG' ? 10 : 6);
      if (hoverX !== null) {
        const d = Math.abs(x - hoverX);
        if (d < bestHoverDist) {
          bestHoverDist = d;
          hoverEv = { ev, x };
        }
      }
    }

    // Playhead vertical cursor
    const px = Math.max(1, Math.min(W - 1, (playheadS / dur) * W));
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, H);
    ctx.stroke();

    // Micro legend
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#73e9f5';
    ctx.fillText(`ALT (max ${tape.maxAltFt.toLocaleString()}ft)`, 6, 11);
    ctx.fillStyle = '#ffd24a';
    ctx.fillText(`SPD (max ${tape.maxSpeedKt}kt)`, 124, 11);

    if (hoverEv) {
      const { ev, x } = hoverEv;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 1.5, 0, 3, 14);
      const fullLabel = `${formatMissionTime(ev.timeS)} [${ev.tag}] ${ev.text}`;
      profileCanvas.title = fullLabel;
      const shown = fullLabel.length > 56 ? `${fullLabel.slice(0, 55)}…` : fullLabel;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(shown).width + 10;
      const bx = Math.max(4, Math.min(W - tw - 4, x - tw * 0.5));
      const by = Math.max(15, H - 19);
      ctx.fillStyle = 'rgba(7, 18, 30, 0.94)';
      ctx.fillRect(bx, by, tw, 16);
      ctx.strokeStyle = 'rgba(124, 196, 255, 0.72)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, tw, 16);
      ctx.fillStyle = '#e6f5ff';
      ctx.fillText(shown, bx + 5, by + 11);
    } else if (profileCanvas.title) {
      profileCanvas.title = '';
    }
  };

  const renderLoop = (nowMs: number) => {
    if (disposed) return;
    const dtWall = Math.min(0.1, Math.max(0, (nowMs - lastWallMs) / 1000));
    lastWallMs = nowMs;

    if (playing && !scrubbing) {
      playheadS += dtWall * SPEEDS[speedIdx]!;
      if (playheadS >= tape.durationS) {
        playheadS = tape.durationS;
        playing = false;
        syncButtons();
      }
      onTimeUpdate?.(playheadS);
    }
    timeLabel.textContent = `${formatMissionTime(playheadS)} / ${formatMissionTime(tape.durationS)}`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const mw = Math.max(300, Math.floor(mapCanvas.clientWidth || 680));
    const mh = Math.max(220, Math.floor(mapCanvas.clientHeight || 300));
    if (mapCanvas.width !== mw * dpr || mapCanvas.height !== mh * dpr) {
      mapCanvas.width = mw * dpr;
      mapCanvas.height = mh * dpr;
    }
    const pw = Math.max(300, Math.floor(profileCanvas.clientWidth || 680));
    const ph = Math.max(46, Math.floor(profileCanvas.clientHeight || 54));
    if (profileCanvas.width !== pw * dpr || profileCanvas.height !== ph * dpr) {
      profileCanvas.width = pw * dpr;
      profileCanvas.height = ph * dpr;
    }

    drawMap(mw, mh, dpr);
    drawProfile(pw, ph, dpr);
    rafId = requestAnimationFrame(renderLoop);
  };
  rafId = requestAnimationFrame(renderLoop);

  return {
    element: root,
    seekTo(timeS: number, autoPlay = false) {
      playheadS = Math.max(0, Math.min(tape.durationS, timeS));
      if (autoPlay) playing = true;
      syncButtons();
      onTimeUpdate?.(playheadS);
    },
    togglePlay() {
      if (!playing && playheadS >= tape.durationS - 0.1) playheadS = 0;
      playing = !playing;
      syncButtons();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
    },
  };
}
