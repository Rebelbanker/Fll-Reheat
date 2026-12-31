import type { OrdnanceDepot } from '../campaign/types';
import {
  compatibleWeaponsForStation,
  depotCountForWeapon,
  evaluateLoadoutPerformance,
  findMirrorStation,
  makeCustomLoadoutSpec,
  type LoadoutPerformanceSummary,
  type StationAssignment,
} from '../mission/loadoutBuilder';
import {
  STATION_DRAG_INTERFERENCE,
  allowedRackCountsFor,
  maxRackCountFor,
  resolveLoadout,
  storesEffect,
  type AircraftSpec,
  type LoadoutSpec,
  type StationSpec,
  type WeaponSpec,
} from '../sim';

// Interactive Per-Station Visual Loadout Maker ("Ordnance Hangar") for the Mission Briefing Room.
// Renders a clickable top-down aircraft planform with L/R symmetry mirror, station weapon picker,
// Keflavik Ordnance Depot stock counters, and live Weight / Internal-vs-External Drag / Dry Supercruise /
// Max Dash Mach / TSR-2 Internal Aux Fuel Tank readouts.

export interface LoadoutMakerOptions {
  spec: AircraftSpec;
  weapons: ReadonlyMap<string, WeaponSpec>;
  initialLoadoutId: string;
  initialStores?: ReadonlyArray<StationAssignment>;
  /** Optional initial Wingman #2 stores (defaults to matching Lead #1 until modified independently). */
  initialWingmanStores?: ReadonlyArray<StationAssignment>;
  /** Whether Wingman #2 is part of the flight (default false to keep single-ship UI unless opted in). */
  wingmanEnabled?: boolean;
  /** Unlimited Sandbox Mode bypasses Keflavik Ordnance Depot limits cleanly. */
  sandboxUnlimited?: boolean;
  depot?: OrdnanceDepot;
  /** Called on every station or preset edit with Lead #1's live LoadoutSpec, summary, and preset ID (or 'custom'). */
  onChange: (loadout: LoadoutSpec, summary: LoadoutPerformanceSummary, presetId: string) => void;
  /** Called whenever Wingman #2's loadout or depot summary updates. */
  onWingmanChange?: (loadout: LoadoutSpec, summary: LoadoutPerformanceSummary, presetId: string) => void;
}

export interface LoadoutMakerHandle {
  element: HTMLElement;
  getLoadout: () => LoadoutSpec;
  getWingmanLoadout: () => LoadoutSpec;
  getSummary: () => LoadoutPerformanceSummary;
  setWingmanEnabled: (enabled: boolean) => void;
  setSandboxUnlimited: (unlimited: boolean) => void;
}

type Child = Node | string | null | false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function shortWeaponTag(w: WeaponSpec): string {
  const id = w.id;
  if (id === 'sea-eagle') return 'SEA EAG';
  if (id === 'alarm') return 'ALARM';
  if (id === 'paveway-ii-1000') return 'GBU-16';
  if (id === 'agm-65d') return 'MAV-D';
  if (id === 'bl755') return 'BL755';
  if (id === 'jp233') return 'JP233';
  if (id === 'mc-1000') return '1000lb';
  if (id === 'mc-1000-ret') return '1000R';
  if (id === 'skyflash') return 'SKYFL';
  if (id === 'aim-9l') return 'AIM-9L';
  if (id === 'red-top') return 'REDTOP';
  if (id === 'tiald') return 'TIALD';
  if (id === 'sky-shadow') return 'ECM';
  if (id === 'pave-spike') return 'SPIKE';
  return w.name.slice(0, 7).toUpperCase();
}

function kindLabel(kind: StationSpec['kind']): string {
  if (kind === 'bay') return 'INTERNAL BAY · 0.00 m² DRAG';
  if (kind === 'pylon') return `UNDERWING PYLON · ${STATION_DRAG_INTERFERENCE.pylon.toFixed(2)}× DRAG`;
  if (kind === 'cheek') return `CHEEK POD MOUNT · ${STATION_DRAG_INTERFERENCE.cheek.toFixed(2)}× DRAG`;
  return 'WINGTIP RAIL · 1.00× DRAG';
}

function aircraftOutlineSvg(acId: string): string {
  if (acId === 'tsr2') {
    // Slender needle-nose TSR-2 with cranked delta wings, rear tailplane, and central internal bomb bay dashed frame
    return `
      <svg viewBox="0 0 320 230" class="lm-svg" aria-hidden="true">
        <defs>
          <linearGradient id="lmHull" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#354a5c" stop-opacity="0.92"/>
            <stop offset="100%" stop-color="#1e2d3a" stop-opacity="0.95"/>
          </linearGradient>
        </defs>
        <!-- Slender fuselage -->
        <path d="M160 8 L171 42 L175 186 L170 218 L150 218 L145 186 L149 42 Z" fill="url(#lmHull)" stroke="#6fa8c9" stroke-width="1.4"/>
        <!-- Intakes -->
        <path d="M148 76 L138 82 L139 145 L146 148 Z M172 76 L182 82 L181 145 L174 148 Z" fill="#263847" stroke="#5b8ca8" stroke-width="1"/>
        <!-- Cranked delta wings -->
        <path d="M146 112 L34 156 L34 176 L146 172 Z M174 112 L286 156 L286 176 L174 172 Z" fill="url(#lmHull)" stroke="#6fa8c9" stroke-width="1.4"/>
        <!-- All-moving tailplane -->
        <path d="M150 188 L108 210 L112 220 L151 212 Z M170 188 L212 210 L208 220 L169 212 Z" fill="#263847" stroke="#5b8ca8" stroke-width="1.1"/>
        <!-- Cockpit canopy -->
        <ellipse cx="160" cy="48" rx="5.5" ry="15" fill="#10202d" stroke="#7cc4ff" stroke-width="1"/>
        <!-- Internal bomb bay cutout -->
        <rect x="147" y="76" width="26" height="72" rx="4" fill="rgba(125,255,142,0.08)" stroke="#7dff8e" stroke-dasharray="4 3" stroke-width="1.2"/>
        <text x="160" y="71" text-anchor="middle" fill="#7dff8e" font-size="8" font-family="ui-monospace,monospace" font-weight="700">INTERNAL BAY (0 DRAG)</text>
      </svg>`;
  }
  // Swept Cold War fighter silhouette (F-4J / Lightning / future SF2 pack aircraft)
  return `
    <svg viewBox="0 0 320 230" class="lm-svg" aria-hidden="true">
      <path d="M160 12 L173 50 L176 184 L168 214 L152 214 L144 184 L147 50 Z" fill="#273948" stroke="#6fa8c9" stroke-width="1.4"/>
      <path d="M146 92 L42 152 L48 172 L146 160 Z M174 92 L278 152 L272 172 L174 160 Z" fill="#273948" stroke="#6fa8c9" stroke-width="1.4"/>
      <path d="M150 184 L106 208 L112 218 L152 208 Z M170 184 L214 208 L208 218 L168 208 Z" fill="#1f2e3b" stroke="#5b8ca8" stroke-width="1.1"/>
      <ellipse cx="160" cy="54" rx="6" ry="16" fill="#10202d" stroke="#7cc4ff" stroke-width="1"/>
    </svg>`;
}

/** Map station real body coords [fwd, right, down] into crisp non-overlapping planform percentages (0..100). */
function stationPlanformPercent(spec: AircraftSpec, st: StationSpec): { leftPct: number; topPct: number } {
  const stations = spec.stations ?? [];
  const maxAbsY = Math.max(4.5, ...stations.map((s) => Math.abs(s.posM[1])));
  const xs = stations.map((s) => s.posM[0]);
  const minX = Math.min(-10, ...xs);
  const maxX = Math.max(3, ...xs);
  const spanX = Math.max(6, maxX - minX);

  // Special tidy layout for TSR-2's 6-slot internal bomb bay so all 6 buttons stay crisp and clickable
  if (st.kind === 'bay') {
    const bayList = stations.filter((s) => s.kind === 'bay');
    const idx = bayList.findIndex((s) => s.id === st.id);
    const col = st.posM[1] < 0 ? 44.5 : st.posM[1] > 0 ? 55.5 : 50;
    const row = Math.floor(idx / 2);
    const top = 38 + row * 12;
    return { leftPct: col, topPct: top };
  }
  if (st.kind === 'cheek') {
    return { leftPct: st.posM[1] < 0 ? 33 : 67, topPct: 28 };
  }
  if (st.kind === 'wingtip') {
    return { leftPct: st.posM[1] < 0 ? 8.5 : 91.5, topPct: 74 };
  }
  // Pylons: map lateral Y cleanly to [17%..83%] and longitudinal X to [24%..84%]
  const yNorm = st.posM[1] / maxAbsY; // -1 .. +1
  const leftPct = 50 + yNorm * 34;
  const xFrac = (maxX - st.posM[0]) / spanX; // 0 = nose, 1 = tail
  const topPct = 24 + xFrac * 54;
  return { leftPct: Math.max(8, Math.min(92, leftPct)), topPct: Math.max(16, Math.min(88, topPct)) };
}

export function createLoadoutMakerWidget(opts: LoadoutMakerOptions): LoadoutMakerHandle {
  const { spec, weapons, depot, onChange, onWingmanChange } = opts;
  const stations = spec.stations ?? [];
  const flyablePresets = (spec.loadouts ?? []).filter((l) => !l.comingIn);

  const initialPreset = flyablePresets.find((l) => l.id === opts.initialLoadoutId) ?? flyablePresets[0] ?? null;
  let wingmanEnabled = Boolean(opts.wingmanEnabled);
  let sandboxUnlimited = Boolean(opts.sandboxUnlimited);
  let activeShip: 'lead' | 'wingman' = 'lead';
  let leadPresetId = opts.initialStores ? 'custom' : (initialPreset?.id ?? 'clean');
  let wingPresetId = opts.initialWingmanStores ? 'custom' : leadPresetId;
  let wingLinked = !opts.initialWingmanStores;
  let mirrorSymmetry = true;
  let selectedStationId: string = stations.find((s) => s.kind === 'pylon')?.id ?? stations[0]?.id ?? '';

  const leadSlotMap = new Map<string, { weapon: string; count: number }>();
  const seedStores = opts.initialStores ?? initialPreset?.stores ?? [];
  for (const s of seedStores) {
    leadSlotMap.set(s.station, { weapon: s.weapon, count: Math.max(1, s.count ?? 1) });
  }
  const wingSlotMap = new Map<string, { weapon: string; count: number }>();
  const seedWingStores = opts.initialWingmanStores ?? seedStores;
  for (const s of seedWingStores) {
    wingSlotMap.set(s.station, { weapon: s.weapon, count: Math.max(1, s.count ?? 1) });
  }

  const slotAssignmentsFor = (map: ReadonlyMap<string, { weapon: string; count: number }>): StationAssignment[] => {
    const list: StationAssignment[] = [];
    for (const st of stations) {
      const entry = map.get(st.id);
      if (entry) {
        list.push(entry.count > 1 ? { station: st.id, weapon: entry.weapon, count: entry.count } : { station: st.id, weapon: entry.weapon });
      }
    }
    return list;
  };

  const buildLoadoutFor = (map: ReadonlyMap<string, { weapon: string; count: number }>, presetId: string): LoadoutSpec => {
    const presetMatch = flyablePresets.find((p) => p.id === presetId);
    const assigns = slotAssignmentsFor(map);
    if (presetMatch && presetId !== 'custom') {
      return { ...presetMatch, stores: assigns };
    }
    return makeCustomLoadoutSpec(assigns, 'custom', 'Custom Rack');
  };

  const currentMap = (): Map<string, { weapon: string; count: number }> =>
    activeShip === 'wingman' && wingmanEnabled ? wingSlotMap : leadSlotMap;
  const currentPresetId = (): string => (activeShip === 'wingman' && wingmanEnabled ? wingPresetId : leadPresetId);
  const effectiveDepot = (): OrdnanceDepot | undefined => (sandboxUnlimited ? undefined : depot);

  const evalSummaryFor = (ship: 'lead' | 'wingman'): LoadoutPerformanceSummary => {
    const dep = effectiveDepot();
    const primary = slotAssignmentsFor(ship === 'lead' ? leadSlotMap : wingSlotMap);
    const extra = wingmanEnabled
      ? slotAssignmentsFor(ship === 'lead' ? wingSlotMap : leadSlotMap)
      : undefined;
    return evaluateLoadoutPerformance(spec, primary, weapons, dep, extra);
  };

  let lastSummary = evalSummaryFor('lead');

  // ---- Top Control Bar ----
  const leadTabBtn = el('button', { type: 'button', class: 'mpill on' }, 'Lead (#1)') as HTMLButtonElement;
  const wingTabBtn = el('button', { type: 'button', class: 'mpill', title: 'Customize Wingman (#2) independent ordnance' }, 'Wingman (#2)') as HTMLButtonElement;
  const copyToWingBtn = el('button', { type: 'button', class: 'mpill', title: 'Copy Lead (#1) rack to Wingman (#2)' }, 'Copy #1 → #2') as HTMLButtonElement;

  const presetSelect = el('select', { class: 'wp-select', 'aria-label': 'Preset loadout template' }) as HTMLSelectElement;
  for (const p of flyablePresets) {
    const opt = el('option', { value: p.id }, p.name) as HTMLOptionElement;
    if (p.id === leadPresetId) opt.selected = true;
    presetSelect.append(opt);
  }
  const customOpt = el('option', { value: 'custom' }, '★ Custom Rack') as HTMLOptionElement;
  if (leadPresetId === 'custom') customOpt.selected = true;
  presetSelect.append(customOpt);

  const mirrorBtn = el('button', { type: 'button', class: 'mpill on', title: 'Automatically mirror left/right wing & bay stations' }, '⇄ Mirror L/R: ON') as HTMLButtonElement;
  const clearBtn = el('button', { type: 'button', class: 'mpill', title: 'Strip active aircraft to Clean configuration' }, 'Clear All') as HTMLButtonElement;

  const syncShipButtons = (): void => {
    wingTabBtn.hidden = !wingmanEnabled;
    copyToWingBtn.hidden = !wingmanEnabled;
    if (!wingmanEnabled && activeShip === 'wingman') activeShip = 'lead';
    leadTabBtn.classList.toggle('on', activeShip === 'lead');
    wingTabBtn.classList.toggle('on', activeShip === 'wingman' && wingmanEnabled);
    presetSelect.value = currentPresetId();
  };

  const topControls = el('div', { class: 'lm-toolbar' },
    leadTabBtn,
    wingTabBtn,
    copyToWingBtn,
    el('span', { class: 'map-tb-lbl' }, 'PRESET:'),
    presetSelect,
    mirrorBtn,
    clearBtn);

  // ---- Interactive Planform + Station Picker Grid ----
  const planformStage = el('div', { class: 'lm-stage' });
  const pickerPanel = el('div', { class: 'lm-picker' });
  const perfStrip = el('div', { class: 'lm-perf' });
  const warnBar = el('div', { class: 'lm-warn', hidden: 'true' });

  const root = el('div', { class: 'lm-wrap' },
    topControls,
    el('div', { class: 'lm-grid' }, planformStage, pickerPanel),
    perfStrip,
    warnBar);

  const syncLeadToWing = (): void => {
    wingSlotMap.clear();
    for (const [k, v] of leadSlotMap.entries()) wingSlotMap.set(k, { ...v });
    wingPresetId = leadPresetId;
  };

  const emitChange = (notifyParent = true) => {
    if (wingLinked) syncLeadToWing();
    const leadSummary = evalSummaryFor('lead');
    const wingSummary = evalSummaryFor('wingman');
    lastSummary = activeShip === 'wingman' && wingmanEnabled ? wingSummary : leadSummary;
    syncShipButtons();
    renderAll();
    if (notifyParent) {
      onChange(buildLoadoutFor(leadSlotMap, leadPresetId), leadSummary, leadPresetId);
      onWingmanChange?.(buildLoadoutFor(wingSlotMap, wingPresetId), wingSummary, wingPresetId);
    }
  };

  leadTabBtn.addEventListener('click', () => {
    activeShip = 'lead';
    emitChange(false);
  });
  wingTabBtn.addEventListener('click', () => {
    if (!wingmanEnabled) return;
    activeShip = 'wingman';
    emitChange(false);
  });
  copyToWingBtn.addEventListener('click', () => {
    if (!wingmanEnabled) return;
    wingLinked = true;
    syncLeadToWing();
    emitChange(true);
  });

  const setStationWeapon = (stationId: string, weaponId: string | null, requestedCount?: number) => {
    const slotMap = currentMap();
    const st = stations.find((s) => s.id === stationId);
    const w = weaponId ? weapons.get(weaponId) : null;
    const prev = slotMap.get(stationId);
    const desiredCount = requestedCount ?? (prev && prev.weapon === weaponId ? prev.count : 1);
    const clampedCount = st && w ? Math.max(1, Math.min(desiredCount, maxRackCountFor(st, w))) : 1;

    if (weaponId) slotMap.set(stationId, { weapon: weaponId, count: clampedCount });
    else slotMap.delete(stationId);

    if (mirrorSymmetry) {
      const mirror = findMirrorStation(spec, stationId);
      if (mirror) {
        // Don't force-mirror asymmetric targeting/ECM pods (e.g. TIALD + Sky Shadow on cheek stations) unless clearing
        if (!weaponId || (w && w.class !== 'pod')) {
          if (weaponId && w && w.carriage.stations.includes(mirror.kind) && w.physical.massKg <= mirror.maxKg) {
            const mirrorCount = Math.max(1, Math.min(clampedCount, maxRackCountFor(mirror, w)));
            slotMap.set(mirror.id, { weapon: weaponId, count: mirrorCount });
          } else if (!weaponId) {
            slotMap.delete(mirror.id);
          }
        }
      }
    }
    if (activeShip === 'wingman' && wingmanEnabled) {
      wingLinked = false;
      wingPresetId = 'custom';
    } else {
      leadPresetId = 'custom';
    }
    emitChange(true);
  };

  presetSelect.addEventListener('change', () => {
    const picked = flyablePresets.find((p) => p.id === presetSelect.value);
    if (!picked) return;
    const slotMap = currentMap();
    slotMap.clear();
    for (const s of picked.stores) {
      slotMap.set(s.station, { weapon: s.weapon, count: Math.max(1, s.count ?? 1) });
    }
    if (activeShip === 'wingman' && wingmanEnabled) {
      wingLinked = false;
      wingPresetId = picked.id;
    } else {
      leadPresetId = picked.id;
    }
    emitChange(true);
  });

  mirrorBtn.addEventListener('click', () => {
    mirrorSymmetry = !mirrorSymmetry;
    mirrorBtn.classList.toggle('on', mirrorSymmetry);
    mirrorBtn.textContent = mirrorSymmetry ? '⇄ Mirror L/R: ON' : '⇄ Mirror L/R: OFF';
  });

  clearBtn.addEventListener('click', () => {
    const slotMap = currentMap();
    slotMap.clear();
    const cleanId = flyablePresets.some((p) => p.id === 'clean') ? 'clean' : 'custom';
    if (activeShip === 'wingman' && wingmanEnabled) {
      wingLinked = false;
      wingPresetId = cleanId;
    } else {
      leadPresetId = cleanId;
    }
    emitChange(true);
  });

  const renderPlanform = () => {
    const slotMap = currentMap();
    planformStage.innerHTML = aircraftOutlineSvg(spec.id);
    const auxActive = lastSummary.bayAuxFuelKg > 0;
    for (const st of stations) {
      const { leftPct, topPct } = stationPlanformPercent(spec, st);
      const entry = slotMap.get(st.id);
      const w = entry ? weapons.get(entry.weapon) : null;
      const count = entry?.count ?? 1;
      const isSel = st.id === selectedStationId;
      const tag = w
        ? (count > 1 ? `${count}× ${shortWeaponTag(w)}` : shortWeaponTag(w))
        : (st.kind === 'bay' && auxActive ? 'AUX' : '—');
      const cls = `lm-node kind-${st.kind}${w ? ' loaded' : ''}${count > 1 ? ' mer' : ''}${isSel ? ' sel' : ''}`;
      const btn = el('button', {
        type: 'button',
        class: cls,
        style: `left:${leftPct.toFixed(1)}%;top:${topPct.toFixed(1)}%;`,
        title: `${st.name} (${w ? (count > 1 ? `${count}× ${w.name} (${count >= 4 ? 'BRU-3/A MER' : 'TER'})` : w.name) : 'Empty'})`,
      }, tag);
      btn.addEventListener('click', () => {
        selectedStationId = st.id;
        renderPlanform();
        renderPicker();
      });
      planformStage.append(btn);
    }
  };

  const renderPicker = () => {
    const slotMap = currentMap();
    const dep = effectiveDepot();
    const st = stations.find((s) => s.id === selectedStationId);
    if (!st) {
      pickerPanel.replaceChildren(el('div', { class: 'wp-note' }, 'Click any station on the aircraft planform to load weapons.'));
      return;
    }
    const curEntry = slotMap.get(st.id) ?? null;
    const curWid = curEntry?.weapon ?? null;
    const curCount = curEntry?.count ?? 1;
    const curWpn = curWid ? weapons.get(curWid) ?? null : null;
    const mirror = findMirrorStation(spec, st.id);
    const compat = compatibleWeaponsForStation(st, weapons, 'nato');

    // Count how many of each weapon are already loaded across the committed flight (#1 + #2 if wingman active)
    const usedCounts = new Map<string, number>();
    const addCounts = (map: ReadonlyMap<string, { weapon: string; count: number }>) => {
      for (const entry of map.values()) {
        const bucket = entry.weapon === 'mc-1000-ret' ? 'mc-1000' : entry.weapon;
        usedCounts.set(bucket, (usedCounts.get(bucket) ?? 0) + entry.count);
      }
    };
    addCounts(leadSlotMap);
    if (wingmanEnabled) addCounts(wingSlotMap);

    const merCapNote = (st.merMaxCount ?? 1) > 1
      ? ` · BRU-3/A MER up to ${st.merMaxCount}× (${st.merMaxKg ?? st.maxKg} kg)`
      : '';
    const shipTag = wingmanEnabled ? `${activeShip === 'wingman' ? 'WINGMAN #2' : 'LEAD #1'} · ` : '';
    const head = el('div', { class: 'lm-pick-head' },
      el('strong', {}, `${shipTag}${st.name}`),
      el('span', { class: `lm-kind-badge kind-${st.kind}` }, kindLabel(st.kind)),
      el('span', { class: 'wp-note' }, `Max ${st.maxKg} kg${merCapNote}${mirror && mirrorSymmetry ? ` · Mirrors ${mirror.name}` : ''}`));

    // F-111 BRU-3/A MER / TER rack quantity selector when the currently mounted weapon supports multi-racking
    let merBar: HTMLElement | null = null;
    if (curWpn) {
      const rackChoices = allowedRackCountsFor(st, curWpn);
      if (rackChoices.length > 1) {
        const rackLabel = (n: number): string => {
          if (n === 1) return '1× Single';
          if (n === 2) return '2× Twin';
          if (n === 3) return '3× TER';
          return `${n}× MER`;
        };
        const preview = storesEffect(
          resolveLoadout(makeCustomLoadoutSpec([{ station: st.id, weapon: curWpn.id, count: curCount }]), [st], weapons),
          0,
        );
        const pills = rackChoices.map((n) => {
          const p = el('button', {
            type: 'button',
            class: `lm-mer-pill${curCount === n ? ' on' : ''}`,
            title: n >= 4
              ? `Mount ${n}× ${curWpn.name} on an F-111 style BRU-3/A Multiple Ejection Rack`
              : n === 3
                ? `Mount 3× ${curWpn.name} on a Triple Ejection Rack (TER)`
                : `Mount ${n}× ${curWpn.name} on ${st.name}`,
          }, rackLabel(n));
          p.addEventListener('click', () => setStationWeapon(st.id, curWpn.id, n));
          return p;
        });
        merBar = el('div', { class: 'lm-mer-bar' },
          el('div', { class: 'lm-mer-top' },
            el('span', { class: 'lm-mer-lbl' }, 'F-111 RACK:'),
            el('span', { class: 'lm-mer-stat' }, `${Math.round(preview.massKg)} kg · +${preview.dragAreaM2.toFixed(2)} m²`)),
          el('div', { class: 'lm-mer-pills' }, ...pills));
      }
    }

    const emptyBtn = el('button', {
      type: 'button',
      class: `lm-wpn-btn${curWid === null ? ' active' : ''}`,
    },
      el('span', { class: 'lm-wpn-name' }, st.kind === 'bay' && (spec.role?.bayAuxFuelKg ?? 0) > 0 ? 'Empty (Frees Bay Aux Fuel Tank)' : 'Empty Station'),
      el('span', { class: 'lm-wpn-meta' }, '0 kg'));
    emptyBtn.addEventListener('click', () => setStationWeapon(st.id, null));

    const wpnButtons = compat.map((w) => {
      const stock = depotCountForWeapon(dep, w.id);
      const bucket = w.id === 'mc-1000-ret' ? 'mc-1000' : w.id;
      const used = usedCounts.get(bucket) ?? 0;
      const outOfStock = stock !== null && stock - used <= 0 && curWid !== w.id;
      const stockTxt = stock === null
        ? (sandboxUnlimited && w.class !== 'pod' ? '∞ SANDBOX' : 'POD')
        : `${Math.max(0, stock - used)}/${stock} flight`;
      const maxMer = maxRackCountFor(st, w);
      const merTag = maxMer > 1 ? ` · up to ${maxMer}×` : '';
      const dragTag = st.kind === 'bay'
        ? '0 drag (bay)'
        : `+${((w.physical.carriageDragAreaM2 + w.carriage.launcherDragAreaM2 + st.pylonDragAreaM2) * STATION_DRAG_INTERFERENCE[st.kind]).toFixed(2)} m²`;

      const b = el('button', {
        type: 'button',
        class: `lm-wpn-btn${curWid === w.id ? ' active' : ''}${outOfStock ? ' oos' : ''}`,
      },
        el('span', { class: 'lm-wpn-name' }, curWid === w.id && curCount > 1 ? `${curCount}× ${w.name}` : w.name),
        el('span', { class: 'lm-wpn-meta' }, `${Math.round(w.physical.massKg)} kg · ${dragTag}${merTag} · ${stockTxt}`));
      b.addEventListener('click', () => setStationWeapon(st.id, w.id, curWid === w.id ? curCount : 1));
      return b;
    });

    pickerPanel.replaceChildren(...(merBar ? [head, merBar] : [head]), el('div', { class: 'lm-wpn-list' }, emptyBtn, ...wpnButtons));
  };

  const renderPerf = () => {
    const s = lastSummary;
    const kpi = (lbl: string, val: string, sub: string, tone = '#e8f2f8') =>
      el('div', { class: 'lm-kpi' },
        el('div', { class: 'lm-kpi-l' }, lbl),
        el('div', { class: 'lm-kpi-v', style: `color:${tone};` }, val),
        el('div', { class: 'lm-kpi-s' }, sub));

    const scVal = s.drySupercruiseMach ? `M${s.drySupercruiseMach.toFixed(2)} ✓` : 'SUBSONIC';
    const scTone = s.drySupercruiseMach ? '#7dff8e' : '#ffd24a';
    const scSub = s.drySupercruiseMach ? 'Dry military supercruise' : 'External drag blocks dry M1+';

    const auxVal = s.bayAuxFuelKg > 0 ? `+${s.bayAuxFuelKg.toLocaleString('en-US')} kg` : '0 kg';
    const auxTone = s.bayAuxFuelKg > 0 ? '#7dff8e' : '#8ea7b8';
    const auxSub = s.bayAuxFuelKg > 0 ? `Total ${s.totalFuelKg.toLocaleString('en-US')} kg (empty bay)` : `Bay armed (${s.totalFuelKg.toLocaleString('en-US')} kg fuel)`;

    const dragTone = s.externalDragM2 <= 0.12 ? '#7dff8e' : s.externalDragM2 <= 0.55 ? '#ffd24a' : '#ff8a65';

    perfStrip.replaceChildren(
      kpi('GROSS WEIGHT', `${(s.grossWeightKg / 1000).toFixed(1)} t`, `Stores ${Math.round(s.effect.massKg)} kg (${s.internalCount} int / ${s.externalCount} ext)`),
      kpi('AERO DRAG PENALTY', `+${s.externalDragM2.toFixed(2)} m²`, `Internal bay: 0.00 m² · Max M${s.maxDashMach.toFixed(2)}`, dragTone),
      kpi('DRY SUPERCRUISE', scVal, scSub, scTone),
      kpi('BAY AUX FUEL', auxVal, auxSub, auxTone),
    );

    const warnings: string[] = [];
    if (s.asymmetricWarning) {
      warnings.push(`⚠ Lateral CG imbalance (${s.cgLateralM >= 0 ? 'Right' : 'Left'} ${Math.abs(s.cgLateralM).toFixed(2)} m) — consider balancing wing pylons.`);
    }
    for (const sh of s.depotShortfalls) {
      warnings.push(`⚠ Keflavík Depot Shortfall: ${sh.weaponName} needs ${sh.needed}, only ${sh.available} in stock.`);
    }
    if (warnings.length > 0) {
      warnBar.hidden = false;
      warnBar.textContent = warnings.join('  ');
    } else {
      warnBar.hidden = true;
      warnBar.textContent = '';
    }
  };

  const renderAll = () => {
    syncShipButtons();
    renderPlanform();
    renderPicker();
    renderPerf();
  };

  renderAll();

  return {
    element: root,
    getLoadout: () => buildLoadoutFor(leadSlotMap, leadPresetId),
    getWingmanLoadout: () => buildLoadoutFor(wingSlotMap, wingPresetId),
    getSummary: () => lastSummary,
    setWingmanEnabled: (enabled: boolean) => {
      if (wingmanEnabled === enabled) return;
      wingmanEnabled = enabled;
      emitChange(true);
    },
    setSandboxUnlimited: (unlimited: boolean) => {
      if (sandboxUnlimited === unlimited) return;
      sandboxUnlimited = unlimited;
      emitChange(true);
    },
  };
}
