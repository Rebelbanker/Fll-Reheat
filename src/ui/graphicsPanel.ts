import {
  GRAPHICS_TIERS, GRAPHICS_TIER_HINTS, GRAPHICS_TIER_LABELS, MAX_DPR_CHOICES, RESOLUTION_SCALES, resolveGraphicsProfile,
  type AirFxTier, type AoTier, type CloudTier, type FoliageTier, type GraphicsOverrides, type GraphicsTier, type OceanTier, type SceneryTier, type ShadowTier,
} from '../mission/graphics';
import type { GpuBenchmarkResult } from '../render/hardwareBenchmark';

export interface GraphicsPanelState {
  tier: GraphicsTier;
  overrides?: GraphicsOverrides;
  benchmark?: GpuBenchmarkResult | null;
  benchmarkRunning?: boolean;
  liveBackend?: 'WebGPU' | 'WebGL2';
}

export interface GraphicsPanelOptions {
  initial: GraphicsPanelState;
  compact?: boolean;
  onChange: (tier: GraphicsTier, overrides?: GraphicsOverrides) => void;
  onRerunBenchmark: () => void;
  /** In flight: a line saying what the picture is drawn at now (e.g. "Drawing 2560 x 1440"). */
  describeResolution?: () => string;
  /** In flight: the frame-rate box (Build C0). Omit to hide the switch. */
  perfOverlay?: { get: () => boolean; set: (on: boolean) => void; note?: string };
  /** In flight: settings that only take effect on the next flight are marked so. */
  live?: boolean;
}

export interface GraphicsPanelController {
  readonly element: HTMLElement;
  setState(next: GraphicsPanelState): void;
}

const mkEl = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...kids: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids) if (k !== null && k !== undefined) n.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return n;
};

export function createGraphicsPanel(opts: GraphicsPanelOptions): GraphicsPanelController {
  let state: GraphicsPanelState = { ...opts.initial };
  let advOpen = opts.live === true;

  const root = mkEl('div', { class: opts.compact ? 'gfx-panel compact' : 'gfx-panel' });

  // Hardware & benchmark status bar
  const backendBadge = mkEl('span', { class: 'gfx-backend-badge' });
  const benchText = mkEl('span', { class: 'gfx-bench-text' });
  const rerunBtn = mkEl('button', { type: 'button', class: 'gfx-mini-btn' }, 'Re-run Hardware Test');
  const benchBar = mkEl('div', { class: 'gfx-bench-bar' }, backendBadge, benchText, rerunBtn);

  // 4-tier radio cards
  const tierWrap = mkEl('div', { class: 'group row gfx-tiers', role: 'radiogroup', 'aria-label': 'Graphics Tier' });
  const tierBtns = new Map<GraphicsTier, { btn: HTMLButtonElement; badge: HTMLElement }>();

  for (const t of GRAPHICS_TIERS) {
    const recBadge = mkEl('span', { class: 'gfx-rec-badge', hidden: '' }, 'RECOMMENDED');
    const titleRow = mkEl('span', { class: 'gfx-ctitle-row' }, mkEl('span', { class: 'ctitle' }, GRAPHICS_TIER_LABELS[t]), recBadge);
    const hint = mkEl('span', { class: 'cline' }, opts.compact ? `${t.toUpperCase()} preset` : GRAPHICS_TIER_HINTS[t]);
    const btn = mkEl('button', { type: 'button', class: 'card gfx-tier-card', role: 'radio' }, titleRow, hint);
    btn.addEventListener('click', () => {
      state = { ...state, tier: t, overrides: undefined };
      render();
      opts.onChange(state.tier, state.overrides);
    });
    tierBtns.set(t, { btn, badge: recBadge });
    tierWrap.append(btn);
  }

  // Collapsible Advanced drawer
  const advToggle = mkEl('button', { type: 'button', class: 'gfx-adv-toggle' }, advOpen ? 'Advanced ▴' : 'Advanced ▾');
  const resetOvBtn = mkEl('button', { type: 'button', class: 'gfx-mini-btn', hidden: '' }, 'Reset Overrides');
  const advHead = mkEl('div', { class: 'gfx-adv-head' }, advToggle, resetOvBtn);
  const advDrawer = mkEl('div', { class: 'gfx-adv-drawer' });
  advDrawer.hidden = !advOpen;
  const resLine = mkEl('div', { class: 'gfx-res-line' });

  const mkSelect = <T extends string>(
    label: string,
    values: ReadonlyArray<{ value: T; label: string }>,
    onPick: (v: T) => void,
  ): { row: HTMLElement; sel: HTMLSelectElement } => {
    const sel = mkEl('select', { class: 'gfx-select', 'aria-label': label });
    for (const v of values) sel.append(mkEl('option', { value: v.value }, v.label));
    sel.addEventListener('change', () => onPick(sel.value as T));
    const row = mkEl('label', { class: 'gfx-adv-row' }, mkEl('span', { class: 'gfx-adv-lbl' }, label), sel);
    return { row, sel };
  };

  const setOverride = <K extends keyof GraphicsOverrides>(key: K, val: GraphicsOverrides[K]) => {
    const nextOv: GraphicsOverrides = { ...(state.overrides ?? {}), [key]: val };
    const base = resolveGraphicsProfile(state.tier);
    if (nextOv[key] === base[key]) delete nextOv[key];
    state = { ...state, overrides: Object.keys(nextOv).length > 0 ? nextOv : undefined };
    render();
    opts.onChange(state.tier, state.overrides);
  };

  const cloudCtrl = mkSelect<CloudTier>(
    'Clouds',
    [
      { value: 'off', label: 'Off' },
      { value: 'low', label: 'Low (24 steps)' },
      { value: 'medium', label: 'Medium (44 steps)' },
      { value: 'high', label: 'High (68 steps)' },
      { value: 'ultra', label: 'Ultra (92 steps)' },
    ],
    (v) => setOverride('clouds', v),
  );
  const shadowCtrl = mkSelect<ShadowTier>(
    'Shadows',
    [
      { value: 'off', label: 'Off' },
      { value: 'low', label: 'Low (1 cascade)' },
      { value: 'medium', label: 'Medium (2 cascades)' },
      { value: 'high', label: 'High (3 cascades · 2.5 km)' },
      { value: 'ultra', label: 'Ultra (3 cascades · 4 km)' },
    ],
    (v) => setOverride('shadows', v),
  );
  // The sun's shadow layers are built into every lit material when it is first drawn, so in flight only Off (and the reach) changes at
  // once; the number of layers and the map size follow at the next mission start.
  shadowCtrl.row.append(mkEl('span', { class: 'gfx-note' }, 'Layers change at the next mission start'));
  const oceanCtrl = mkSelect<OceanTier>(
    'Ocean',
    [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium (FFT)' },
      { value: 'high', label: 'High (Full FFT)' },
    ],
    (v) => setOverride('ocean', v),
  );
  const sceneryCtrl = mkSelect<SceneryTier>(
    'Scenery',
    [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ],
    (v) => setOverride('scenery', v),
  );
  const foliageCtrl = mkSelect<FoliageTier>(
    'Foliage Density',
    [
      { value: 'off', label: 'Off' },
      { value: 'low', label: 'Low (M1)' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High (M2 Max)' },
      { value: 'ultra', label: 'Ultra' },
    ],
    (v) => setOverride('foliage', v),
  );
  const resCtrl = mkSelect<string>(
    'Resolution Scale',
    RESOLUTION_SCALES.map((s) => ({ value: String(s), label: `${Math.round(s * 100)}%` })),
    (v) => setOverride('resolutionScale', Number(v)),
  );

  const onOff = [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }] as const;
  const mkToggle = (label: string, key: 'taa' | 'autoExposure' | 'bloom' | 'mountainShadows' | 'fineTerrain' | 'groundMaterials' | 'physicalSky' | 'seaReflections' | 'wetReflections') =>
    mkSelect<'on' | 'off'>(label, onOff, (v) => setOverride(key, v === 'on'));
  const dprCtrl = mkSelect<string>(
    'Pixel Density Cap',
    MAX_DPR_CHOICES.map((d) => ({ value: String(d), label: d === 1 ? '1x (fastest on Retina / 4K)' : d === 2 ? '2x (full Retina)' : `${d}x` })),
    (v) => setOverride('maxDpr', Number(v)),
  );
  const taaCtrl = mkToggle('Temporal Anti-Aliasing', 'taa');
  const aoCtrl = mkSelect<AoTier>(
    'Ambient Occlusion',
    [
      { value: 'off', label: 'Off' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'ultra', label: 'Ultra' },
    ],
    (v) => setOverride('ao', v),
  );
  const bloomCtrl = mkToggle('Glow (Bloom)', 'bloom');
  const expCtrl = mkToggle('Eye Adaptation', 'autoExposure');
  const mtnCtrl = mkToggle('Mountain Shadows', 'mountainShadows');
  const fineTerrainCtrl = mkToggle('Fine Terrain Relief (20 m)', 'fineTerrain');
  const groundMatCtrl = mkToggle('Ground Materials', 'groundMaterials');
  const physSkyCtrl = mkToggle('Physical Sky Colours', 'physicalSky');
  const seaReflCtrl = mkToggle('Sea Reflections', 'seaReflections');
  const wetReflCtrl = mkToggle('Wet-Ground Reflections', 'wetReflections');
  const airfxCtrl = mkSelect<AirFxTier>(
    opts.live ? 'Contrails & Vapour (next flight)' : 'Contrails & Vapour',
    [
      { value: 'off', label: 'Off' },
      { value: 'low', label: 'Low (no vapour cone)' },
      { value: 'high', label: 'Full' },
    ],
    (v) => setOverride('airfx', v),
  );
  const group = (title: string) => mkEl('div', { class: 'gfx-adv-group' }, title);
  advDrawer.append(
    group('Detail'), cloudCtrl.row, shadowCtrl.row, oceanCtrl.row, sceneryCtrl.row, foliageCtrl.row,
    group('Image'), resCtrl.row, dprCtrl.row, taaCtrl.row, aoCtrl.row, bloomCtrl.row, expCtrl.row,
    group('Light & Reflections'), mtnCtrl.row, fineTerrainCtrl.row, groundMatCtrl.row, physSkyCtrl.row, seaReflCtrl.row, wetReflCtrl.row,
    group('Effects'), airfxCtrl.row,
  );
  let perfBox: HTMLInputElement | null = null;
  if (opts.perfOverlay) {
    perfBox = mkEl('input', { type: 'checkbox' });
    const pc = opts.perfOverlay;
    perfBox.addEventListener('change', () => pc.set(perfBox!.checked));
    advDrawer.append(
      group('Diagnostics'),
      mkEl('label', { class: 'gfx-adv-row gfx-check-row' }, perfBox, mkEl('span', {}, 'Show frame rate and timings'), pc.note ? mkEl('span', { class: 'gfx-note' }, pc.note) : null),
    );
  }
  advToggle.addEventListener('click', () => {
    advOpen = !advOpen;
    advDrawer.hidden = !advOpen;
    advToggle.textContent = advOpen ? 'Advanced ▴' : 'Advanced ▾';
  });
  resetOvBtn.addEventListener('click', () => {
    state = { ...state, overrides: undefined };
    render();
    opts.onChange(state.tier, undefined);
  });
  rerunBtn.addEventListener('click', () => {
    opts.onRerunBenchmark();
  });

  root.append(benchBar, tierWrap, resLine, advHead, advDrawer);

  const render = (): void => {
    const b = state.benchmark;
    const backendLabel = b?.backend ?? state.liveBackend ?? (typeof navigator !== 'undefined' && 'gpu' in navigator ? 'WebGPU' : 'WebGL2');
    backendBadge.textContent = backendLabel;
    backendBadge.className = `gfx-backend-badge ${backendLabel === 'WebGPU' ? 'webgpu' : 'webgl2'}`;

    if (state.benchmarkRunning) {
      benchText.textContent = 'Running ~1.2s GPU hardware benchmark…';
      rerunBtn.disabled = true;
    } else if (b) {
      benchText.textContent = b.summary;
      rerunBtn.disabled = false;
    } else {
      benchText.textContent = 'No benchmark cached yet · click to measure GPU speed';
      rerunBtn.disabled = false;
    }

    for (const t of GRAPHICS_TIERS) {
      const entry = tierBtns.get(t)!;
      const on = state.tier === t;
      entry.btn.classList.toggle('on', on);
      entry.btn.setAttribute('aria-checked', String(on));
      const isRec = b?.recommended === t;
      const isUltraViable = t === 'ultra' && Boolean(b?.ultraViable);
      entry.badge.hidden = !(isRec || isUltraViable);
      entry.badge.textContent = isUltraViable ? 'VIABLE' : 'RECOMMENDED';
      entry.badge.className = isUltraViable ? 'gfx-rec-badge viable' : 'gfx-rec-badge';
    }

    const prof = resolveGraphicsProfile(state.tier, state.overrides);
    cloudCtrl.sel.value = prof.clouds;
    shadowCtrl.sel.value = prof.shadows;
    oceanCtrl.sel.value = prof.ocean;
    sceneryCtrl.sel.value = prof.scenery;
    foliageCtrl.sel.value = prof.foliage;
    resCtrl.sel.value = String(prof.resolutionScale);
    dprCtrl.sel.value = String(prof.maxDpr);
    const oo = (b: boolean) => (b ? 'on' : 'off');
    taaCtrl.sel.value = oo(prof.taa);
    aoCtrl.sel.value = prof.ao;
    bloomCtrl.sel.value = oo(prof.bloom);
    expCtrl.sel.value = oo(prof.autoExposure);
    mtnCtrl.sel.value = oo(prof.mountainShadows);
    fineTerrainCtrl.sel.value = oo(prof.fineTerrain);
    groundMatCtrl.sel.value = oo(prof.groundMaterials);
    physSkyCtrl.sel.value = oo(prof.physicalSky);
    seaReflCtrl.sel.value = oo(prof.seaReflections);
    wetReflCtrl.sel.value = oo(prof.wetReflections);
    wetReflCtrl.sel.disabled = !prof.seaReflections;
    wetReflCtrl.sel.title = prof.seaReflections ? '' : 'Needs sea reflections on';
    airfxCtrl.sel.value = prof.airfx;
    if (perfBox && opts.perfOverlay) perfBox.checked = opts.perfOverlay.get();
    const res = opts.describeResolution?.() ?? '';
    resLine.textContent = res;
    resLine.hidden = res === '';
    resetOvBtn.hidden = !state.overrides || Object.keys(state.overrides).length === 0;
  };

  render();

  return {
    element: root,
    setState: (next) => {
      state = { ...next };
      render();
    },
  };
}
