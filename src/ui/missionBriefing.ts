import {
  applyDmpiToMission, buildStrategicForecast, buildStrikePackage, computeSovietCapZones, formatTotOffset,
  friendlyNatoAirfields, listDmpiCandidatesAt, QUICK_COMBAT_FRONT_X_M, isQuickCombatMissionId,
  sequelOf, squadronCanFlyWingman, theaterPackById, type CampaignState, type DmpiCandidate, type GeneratedMission,
  type PackageEditOverrides, type StrikePackagePlan,
  missionTask, natoPosition,
} from '../campaign/engine';
import type { WorldMapVectors } from '../world/loadWorld';
import { evaluateWaypointFuelProfile, type MissionFuelPlan } from '../campaign/fuelPlan';
import { campaignWeatherWords } from '../campaign/campaignWeather';
import { buildBriefingDossier } from '../campaign/narrative';
import { airfieldById } from '../data/airfields';
import type { StationAssignment } from '../mission/loadoutBuilder';
import { AIRCRAFT_CHOICES, AIRCRAFT_SKINS, loadoutLine, realismForChoice, type LoadoutCard, type MissionChoice } from '../mission/mission';
import { describeRealism } from '../mission/realism';
import {
  WAYPOINT_ALTITUDES_FT, buildDefaultMissionRoute, insertWaypointAt, moveWaypoint, removeWaypoint,
  setRecoveryAirfield, setWaypointAltitude, summarizeRouteLegs,
  type PlannedWaypoint, type RoutePresetId,
} from '../mission/routePlan';
import {
  analyzeRouteLegThreats, autoFlankRouteAroundThreats, extractCampaignThreatRings, sampleRouteElevationProfile,
  type RouteThreatReport,
} from '../mission/routeThreat';
import { registeredAircraftSpec, type AircraftSpec, type LoadoutSpec, type WeaponSpec } from '../sim';
import { loadVoiceTrafficMode, saveVoiceTrafficMode, voiceTrafficLabel, type VoiceTrafficMode } from './crewComms';
import { createLoadoutMakerWidget } from './loadoutMaker';
import { drawRouteProfileCanvas } from './routeProfileCanvas';
import { createWeatherBriefingCard } from './weatherBriefingCard';
import {
  DEFAULT_MAP_LAYERS, canvasToWorld, clampViewport, drawCampaignStrategicMap,
  fitViewportToWaypoints, theaterBoundsForPack, worldToCanvas, zoomViewport,
  type MapLayerOptions, type MapViewport,
} from './theaterMap';

// Dedicated full-screen 1986 RAF / NATO Mission Briefing Room with Interactive Tactical Theater Map
// & Drag-and-Drop Flight-Plan Waypoint Planner + Post-Sortie Narrative Debrief.

export type BriefingResult = 'launch' | 'launch-ip' | 'back' | 'new-campaign' | 'deploy-next';

export interface BriefingOutcome {
  action: BriefingResult;
  waypoints: PlannedWaypoint[];
  /** Updated mission (including any pilot-selected DMPI aimpoint). */
  mission?: GeneratedMission;
  /** Edited Falcon 4.0 strike package plan (SEAD/Escort/Wingman toggles & TOT offsets). */
  packagePlan?: StrikePackagePlan | null;
  /** Custom or re-selected loadout for Lead (#1) from the interactive Loadout Maker inside Mission Briefing. */
  customLoadout?: LoadoutSpec | null;
  /** Optional independent loadout for Wingman (#2) when flying a 2-ship element. */
  wingmanLoadout?: LoadoutSpec | null;
  /** True when Wingman (#2) is enabled in the package editor. */
  includeWingman?: boolean;
  /** Selected preset loadout ID (or 'custom' if modified per-station). */
  loadoutId?: string;
  /** True when Unlimited Sandbox mode was enabled inside Briefing. */
  sandboxUnlimited?: boolean;
}

export interface MissionBriefingOptions {
  campaign: CampaignState;
  mission: GeneratedMission;
  choice: MissionChoice;
  aircraftName?: string;
  /** Optional full AircraftSpec + WeaponSpec map to enable the interactive per-station Loadout Maker & live fuel profile. */
  aircraftSpec?: AircraftSpec;
  weapons?: ReadonlyMap<string, WeaponSpec>;
  initialCustomStores?: ReadonlyArray<StationAssignment>;
  loadout?: LoadoutCard;
  weaponsList: string[];
  fuelPlan?: MissionFuelPlan | null;
  /** Optional real Iceland DEM sampler for topographic relief & cursor terrain elevation readout. */
  groundAt?: (x: number, y: number) => number;
  /** Optional live fuel re-evaluator called whenever the pilot edits waypoints or custom station ordnance. */
  evaluateFuelForRoute?: (
    waypoints: ReadonlyArray<PlannedWaypoint>,
    customStores?: ReadonlyArray<StationAssignment>,
  ) => MissionFuelPlan;
  /** Optional initial custom waypoints if returning from a previous edit. */
  initialWaypoints?: ReadonlyArray<PlannedWaypoint>;
  /** Optional expansion pack shoreline/lake vectors from world/map_vectors.js. */
  mapVectors?: WorldMapVectors | null;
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

function fmtAlt(ft: number, kind: PlannedWaypoint['kind']): string {
  if (kind === 'home' || kind === 'rtb') return 'GND / Rwy';
  if (ft <= 200) return '200 ft (TFR)';
  if (ft <= 500) return '500 ft (LO)';
  return `${ft.toLocaleString('en-US')} ft`;
}

/** Check whether world point `(x, y)` lies inside any live hostile SAM / progressive Soviet CAP threat ring. */
function threatWarningAt(c: CampaignState, x: number, y: number): string | null {
  if (!c.hostilitiesOpen) return null;
  for (const tf of c.taskForces) {
    const alive = tf.ships.filter((s) => !s.destroyed).length;
    if (alive === 0) continue;
    const d = Math.hypot(x - tf.x, y - tf.y);
    if (tf.role === 'kug' && d <= (tf.anchored ? 70_000 : 62_000)) return 'INSIDE KUG SA-N-6 / SA-N-4 ENVELOPE';
  }
  for (const cap of computeSovietCapZones(c)) {
    if (Math.hypot(x - cap.x, y - cap.y) <= cap.radiusM) {
      return `INSIDE ${cap.label} (${Math.round(cap.radiusM / 1852)} NM)`;
    }
  }
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || !fm.units.some((u) => !u.destroyed)) continue;
    const hasSa10 = fm.units.some((u) => !u.destroyed && u.typeId.startsWith('sa-10'));
    const hasSa11 = fm.units.some((u) => !u.destroyed && u.typeId.startsWith('sa-11'));
    const ringM = hasSa10 ? 65_000 : hasSa11 ? 32_000 : 24_000;
    const at = natoPosition(c, fm);
    if (Math.hypot(x - at.x, y - at.y) <= ringM) return `INSIDE ${fm.name.toUpperCase()} SAM RING`;
  }
  return null;
}

/**
 * Show the full-screen RAF / NATO Mission Briefing Room before launching a Campaign sortie.
 * Includes a high-detail interactive Tactical Theater Map where the pilot can zoom/pan, toggle
 * terrain/weather/SAM/fuel layers, drag existing steerpoints & IP attack axis, insert/remove
 * custom waypoints, adjust leg altitudes, choose a friendly NATO recovery airfield, and see
 * live fuel & range recalculation before takeoff.
 */
export function showMissionBriefing(opts: MissionBriefingOptions): Promise<BriefingOutcome> {
  const root = document.getElementById('mission') as HTMLElement;
  const { campaign: c, mission: m, choice, loadout, weaponsList } = opts;
  const acName = opts.aircraftName ?? AIRCRAFT_CHOICES.find((a) => a.id === choice.aircraft)?.name ?? choice.aircraft;
  const skinName = choice.skin ? AIRCRAFT_SKINS[choice.aircraft]?.find((s) => s.id === choice.skin)?.name : undefined;
  const callsign = (registeredAircraftSpec(choice.aircraft)?.role?.defaultCallsign ?? 'VULCAN 1').toUpperCase().replace(/^VULCAN/, theaterPackById(c.packId).forces.strikePackage.roles.strike.callsignPrefix);
  const acLabel = skinName ? `${acName} · ${skinName}` : acName;
  const d = buildBriefingDossier(c, m, acName);
  // The combat quick start borrows this room but has no campaign behind it: no turns, no forecast, no depot.
  const quick = isQuickCombatMissionId(m.id);

  const pack = theaterPackById(c.packId);
  const packBounds = theaterBoundsForPack(pack.id);
  const homeAf = airfieldById(m.homeAirfield) ?? {
    id: pack.homeBase,
    ...pack.forces.airfields[pack.homeBase]!,
  };
  const friendlyAfs = friendlyNatoAirfields(c);

  let activeMission: GeneratedMission = { ...m };
  const dmpiCandidates: DmpiCandidate[] = listDmpiCandidatesAt(c, m);
  let selectedDmpiUid: string | null = m.dmpiUid ?? null;
  let sandboxUnlimited = quick;
  const pkgOverrides: PackageEditOverrides = { sandboxUnlimited };

  // ---- Interactive Route, Loadout & Map State ----
  let waypoints: PlannedWaypoint[] = opts.initialWaypoints && opts.initialWaypoints.length >= 2
    ? opts.initialWaypoints.map((w) => ({ ...w }))
    : buildDefaultMissionRoute(activeMission, homeAf, 'default');
  let activePreset: RoutePresetId | 'custom' = 'default';
  let activeLoadoutId: string = loadout?.id ?? choice.loadout;
  let activeLoadoutLabel: string = loadout?.name ?? choice.loadout;
  let activeStores: ReadonlyArray<StationAssignment> | undefined = opts.initialCustomStores;
  let activeCustomLoadout: LoadoutSpec | null = null;
  let activeWingmanLoadout: LoadoutSpec | null = null;

  const threatRings = extractCampaignThreatRings(c);
  const hasSamRings = threatRings.some((r) => r.kind !== 'cap');
  let currentLegThreats: RouteThreatReport = analyzeRouteLegThreats(waypoints, threatRings);

  let currentFuelPlan: MissionFuelPlan | null = opts.evaluateFuelForRoute
    ? opts.evaluateFuelForRoute(waypoints, activeStores)
    : (opts.fuelPlan ?? null);

  let toolMode: 'move' | 'add' = 'move';
  let selectedWpId: string | null = waypoints.find((w) => w.kind === 'ip')?.id ?? waypoints.find((w) => w.movable)?.id ?? null;
  let hoveredWpId: string | null = null;
  let draggingWpId: string | null = null;
  let panning = false;
  let panStartPx = { x: 0, y: 0 };
  let panStartVp: MapViewport = { ...packBounds };
  let addPreviewPos: { x: number; y: number } | null = null;

  const layers: MapLayerOptions = { ...DEFAULT_MAP_LAYERS };
  let briefFogOfWar = !quick;
  const MAP_W = 1080;
  const MAP_H = 500;
  const ASPECT = MAP_W / MAP_H;
  let viewport: MapViewport = { ...packBounds };

  // ---- Header ----
  const roeEl = el('span', { class: `roe-badge roe-${d.roeTone}` }, d.roeBadge);
  let briefVoiceMode: VoiceTrafficMode = loadVoiceTrafficMode();
  const voiceBriefBtn = el('button', {
    type: 'button',
    class: 'mpill',
    title: 'Filter voice radio traffic: All (ATC + ambient chatter + combat), Essential Only (urgent calls and the headings from the navigator), or Muted',
  }, voiceTrafficLabel(briefVoiceMode)) as HTMLButtonElement;
  const syncVoiceBriefBtn = (): void => {
    voiceBriefBtn.textContent = briefVoiceMode === 'all'
      ? '🔊 Voice: All Radio'
      : briefVoiceMode === 'essential'
        ? '🎯 Voice: Essential Only'
        : '🔇 Voice: Muted';
  };
  syncVoiceBriefBtn();
  voiceBriefBtn.addEventListener('click', () => {
    briefVoiceMode = briefVoiceMode === 'all' ? 'essential' : briefVoiceMode === 'essential' ? 'muted' : 'all';
    saveVoiceTrafficMode(briefVoiceMode);
    syncVoiceBriefBtn();
  });
  let lmHandle: ReturnType<typeof createLoadoutMakerWidget> | null = null;
  const sandboxBtn = !quick
    ? el('button', {
        type: 'button',
        class: 'mpill',
        title: 'Unlimited Sandbox bypasses Keflavik Ordnance Depot & OOB limits for this sortie',
      }, '🔓 Sandbox: OFF') as HTMLButtonElement
    : null;
  const topBar = el('div', { class: 'brief-top' },
    el('span', { class: 'brand' }, d.classification),
    el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, sandboxBtn, voiceBriefBtn, roeEl));
  const realismDesc = describeRealism(realismForChoice(choice));
  const head = el('header', { class: 'brief-head' },
    topBar,
    el('h1', {}, `${m.kind}: ${m.title}`),
    el('p', { class: 'brief-sub' }, `${d.dateLabel} · ${d.zuluClock}${quick ? '' : ` (T+${Math.floor(c.elapsedHours)}h)`} · Weather: ${campaignWeatherWords(c)} · Realism: ${realismDesc} · Callsign: ${callsign} (${acLabel})`));

  // ---- Live Fuel Banner (recalculates dynamically as waypoints move!) ----
  const fuelBanner = el('div', { class: 'fuel-banner ok' });
  const renderFuelBanner = (): void => {
    if (!currentFuelPlan) {
      fuelBanner.hidden = true;
      return;
    }
    fuelBanner.hidden = false;
    fuelBanner.className = `fuel-banner ${currentFuelPlan.verdict}`;
    fuelBanner.setAttribute('role', currentFuelPlan.verdict === 'insufficient' ? 'alert' : 'status');
    fuelBanner.replaceChildren(
      el('div', { class: 'fuel-banner-h' }, currentFuelPlan.headline),
      el('div', { class: 'fuel-banner-d' }, currentFuelPlan.detail),
    );
  };

  // ---- Interactive Tactical Theater Map Hero Card ----
  const mapCanvas = el('canvas', { width: String(MAP_W), height: String(MAP_H), class: 'brief-map interactive' }) as HTMLCanvasElement;
  const cursorReadout = el('div', { class: 'map-readout' }, 'Drag any green/cyan waypoint or IP diamond on the chart to bend your route around SAM rings & storms · Double-click map to add a steerpoint · Scroll wheel to zoom');

  const mkPill = (label: string, onClick: () => void, cls = 'mpill'): HTMLButtonElement => {
    const b = el('button', { type: 'button', class: cls }, label) as HTMLButtonElement;
    b.addEventListener('click', onClick);
    return b;
  };

  const moveModeBtn = mkPill('✋ Move Waypoints', () => { toolMode = 'move'; addPreviewPos = null; syncToolbar(); redrawMap(); });
  const addModeBtn = mkPill('+ Add Waypoint', () => { toolMode = toolMode === 'add' ? 'move' : 'add'; if (toolMode !== 'add') addPreviewPos = null; syncToolbar(); redrawMap(); });
  const autoFlankBtn = m.kind !== 'EVACUATION' && hasSamRings
    ? mkPill('⚡ Auto-Flank SAMs', () => {
        const res = autoFlankRouteAroundThreats(waypoints, threatRings);
        if (res.bypassedCount > 0) {
          waypoints = res.waypoints;
          activePreset = 'custom';
          onRouteChanged();
        }
      }, 'mpill flank')
    : null;
  const addSecTargetBtn = m.kind !== 'EVACUATION' && m.secondaryTarget
    ? mkPill('+ Add 2nd Target', () => {
        const sec = m.secondaryTarget!;
        const ins = insertWaypointAt(waypoints, sec.x, sec.y, m.transitAltFt);
        if (ins.insertedId) {
          waypoints = ins.waypoints;
          selectedWpId = ins.insertedId;
          activePreset = 'custom';
          onRouteChanged();
        }
      }, 'mpill flank')
    : null;
  const resetRouteBtn = mkPill('↺ Reset', () => {
    waypoints = buildDefaultMissionRoute(activeMission, homeAf, 'default');
    activePreset = 'default';
    selectedWpId = waypoints.find((w) => w.kind === 'ip')?.id ?? null;
    onRouteChanged();
  });

  const presetBtns: Array<{ id: RoutePresetId; btn: HTMLButtonElement }> = (
    [
      ['default', 'Standard'],
      ['direct', 'Direct'],
      ['north-flank', 'North Flank'],
      ['south-coast', theaterPackById(c.packId).desert ? 'South Flank' : 'South Coast'],
    ] as const
  ).map(([id, label]) => ({
    id,
    btn: mkPill(label, () => {
      waypoints = buildDefaultMissionRoute(activeMission, homeAf, id);
      activePreset = id;
      selectedWpId = waypoints.find((w) => w.kind === 'ip')?.id ?? null;
      onRouteChanged();
    }),
  }));

  const layerBtns: Array<{ key: keyof MapLayerOptions; btn: HTMLButtonElement }> = (
    [
      ['terrain', 'Terrain'],
      ['weather', 'Weather'],
      ['threats', 'SAM Rings'],
      ['fuelRing', 'Fuel Ring'],
    ] as const
  ).map(([key, label]) => ({
    key,
    btn: mkPill(label, () => {
      layers[key] = !layers[key];
      syncToolbar();
      redrawMap();
    }),
  }));

  const briefFogBtn = mkPill('☁ Fog of War', () => {
    briefFogOfWar = !briefFogOfWar;
    syncToolbar();
    redrawMap();
  });

  const zoomFullBtn = mkPill('Theater 1×', () => { viewport = { ...packBounds }; redrawMap(); });
  const zoomFitBtn = mkPill('Fit Route', () => { viewport = fitViewportToWaypoints(waypoints, ASPECT, packBounds); redrawMap(); });
  const zoomInBtn = mkPill('+', () => {
    const cx = (viewport.xMin + viewport.xMax) * 0.5;
    const cy = (viewport.yMin + viewport.yMax) * 0.5;
    viewport = zoomViewport(viewport, 0.68, cx, cy, ASPECT, packBounds);
    redrawMap();
  });
  const zoomOutBtn = mkPill('−', () => {
    const cx = (viewport.xMin + viewport.xMax) * 0.5;
    const cy = (viewport.yMin + viewport.yMax) * 0.5;
    viewport = zoomViewport(viewport, 1.45, cx, cy, ASPECT, packBounds);
    redrawMap();
  });

  const mapToolbar = el('div', { class: 'map-toolbar' },
    el('div', { class: 'map-tb-group' },
      el('span', { class: 'map-tb-lbl' }, 'ROUTE:'),
      moveModeBtn, addModeBtn, autoFlankBtn, addSecTargetBtn, resetRouteBtn),
    m.kind !== 'EVACUATION'
      ? el('div', { class: 'map-tb-group' },
          el('span', { class: 'map-tb-lbl' }, 'PROFILE:'),
          ...presetBtns.map((p) => p.btn))
      : null,
    el('div', { class: 'map-tb-group' },
      el('span', { class: 'map-tb-lbl' }, 'LAYERS:'),
      ...layerBtns.map((l) => l.btn), briefFogBtn),
    el('div', { class: 'map-tb-group' },
      el('span', { class: 'map-tb-lbl' }, 'VIEW:'),
      zoomFullBtn, zoomFitBtn, zoomInBtn, zoomOutBtn));

  const mapLegend = el('div', { class: 'map-legend' },
    el('span', {}, el('i', { class: 'leg-sw hi' }), 'High Cruise'),
    el('span', {}, el('i', { class: 'leg-sw lo' }), 'Low-Level (≤2.5k ft)'),
    el('span', {}, el('i', { class: 'leg-sw atk' }), 'IP → Target Attack'),
    el('span', {}, el('i', { class: 'leg-sw ret' }), 'Egress / RTB'),
    el('span', {}, el('i', { class: 'leg-sw sam' }), 'Soviet SAM / CAP Ring'),
    el('span', {}, el('i', { class: 'leg-sw af' }), 'NATO Base & I-HAWK / Rapier SAM'));

  const samExpBadge = el('span', { class: 'sam-exp-badge clear' }, '0 NM SAM EXPOSURE ✓');
  const profileCanvas = el('canvas', { class: 'route-profile-canvas' }) as HTMLCanvasElement;
  const profileMetaEl = el('span', {}, '');
  const profileWrap = el('div', { class: 'route-profile-wrap' },
    el('div', { class: 'route-profile-head' },
      el('strong', {}, 'VERTICAL TERRAIN, SAM EXPOSURE & FUEL-PER-WAYPOINT PROFILE'),
      profileMetaEl),
    profileCanvas);

  const mapCard = el('div', { class: 'brief-box brief-map-hero' },
    el('div', { class: 'brief-top' },
      el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' },
        m.kind === 'EVACUATION'
          ? 'INTERACTIVE TACTICAL THEATER CHART · EVACUATION WEST TO GREENLAND'
          : 'INTERACTIVE TACTICAL THEATER CHART · DRAG WAYPOINTS & PLAN ATTACK AXIS'),
      el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
        samExpBadge,
        el('span', { class: 'wp-note', style: 'margin:0;' }, 'Drag waypoints · Double-click to add · Wheel to zoom'))),
    mapToolbar,
    mapCanvas,
    cursorReadout,
    profileWrap,
    mapLegend);

  const weatherCard = createWeatherBriefingCard({ campaign: c, home: homeAf, ...(opts.groundAt ? { groundAt: opts.groundAt } : {}) });

  // ---- Interactive Flight Plan Table ----
  const wpTableBody = el('tbody', {});
  const wpRouteSummaryEl = el('div', { class: 'wp-summary' }, '');
  const flightPlanCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-top' },
      el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' }, 'FLIGHT PLAN & WAYPOINT EDITOR (UNREFUELED — NO TANKERS)'),
      wpRouteSummaryEl),
    el('table', { class: 'wp-table' },
      el('thead', {}, el('tr', {},
        el('th', {}, 'WP'), el('th', {}, 'Waypoint / Recovery'), el('th', {}, 'Leg'), el('th', {}, 'Brg'), el('th', {}, 'Planned Alt'), el('th', {}, ''))),
      wpTableBody));

  const renderWaypointTable = (): void => {
    const sum = summarizeRouteLegs(waypoints);
    wpRouteSummaryEl.textContent = m.kind === 'EVACUATION'
      ? `One-Way Evac · ~420 NM to Greenland`
      : `Out ${sum.outboundNm} NM · Return ${sum.returnNm} NM · Total ${sum.totalNm} NM${sum.lowLevelOutboundNm + sum.lowLevelReturnNm > 0 ? ` (${sum.lowLevelOutboundNm + sum.lowLevelReturnNm} NM low-level)` : ''}`;

    wpTableBody.replaceChildren();
    sum.legs.forEach((leg, idx) => {
      const w = leg.waypoint;
      const isSel = selectedWpId === w.id;
      const tr = el('tr', { class: isSel ? 'wp-row sel' : 'wp-row' });
      tr.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).tagName === 'SELECT' || (ev.target as HTMLElement).tagName === 'BUTTON') return;
        selectedWpId = w.id;
        renderWaypointTable();
        redrawMap();
      });

      const eastNm = Math.round(w.x / 1852);
      const northNm = Math.round(w.y / 1852);
      const elevFt = opts.groundAt ? Math.round(Math.max(0, opts.groundAt(w.x, w.y)) / 0.3048) : null;
      const threat = w.kind !== 'home' && w.kind !== 'rtb' ? threatWarningAt(c, w.x, w.y) : null;
      const legThreat = idx > 0 ? currentLegThreats.legs[idx - 1] : null;
      const legSamWarn = !threat && legThreat && legThreat.exposedSamNm > 0
        ? `LEG CROSSES SAM RING (${legThreat.exposedSamNm} NM)`
        : null;

      let detailNode: Child;
      if (w.kind === 'rtb' && friendlyAfs.length > 1) {
        const selAf = el('select', { class: 'wp-select', 'aria-label': 'Recovery airfield' }) as HTMLSelectElement;
        for (const af of friendlyAfs) {
          const opt = el('option', { value: af.id }, `${af.id} — ${af.name}${af.id === homeAf.id ? ' (Home)' : ' (NATO Divert)'}`) as HTMLOptionElement;
          if (af.id === (w.airfieldId ?? homeAf.id)) opt.selected = true;
          selAf.append(opt);
        }
        selAf.addEventListener('change', () => {
          const picked = friendlyAfs.find((a) => a.id === selAf.value);
          if (picked) {
            waypoints = setRecoveryAirfield(waypoints, picked);
            activePreset = 'custom';
            onRouteChanged();
          }
        });
        detailNode = el('div', {}, selAf, el('span', { class: 'wp-note' }, 'Switch to any friendly NATO base for recovery'));
      } else {
        const hintParts = [
          w.movable ? 'Draggable on map' : w.kind === 'target' ? 'Objective' : 'Departure',
          `${eastNm >= 0 ? `${eastNm}E` : `${-eastNm}W`}, ${northNm >= 0 ? `${northNm}N` : `${-northNm}S`} NM`,
          elevFt !== null && elevFt > 10 ? `Terrain ${elevFt.toLocaleString('en-US')} ft` : 'Sea level',
        ];
        detailNode = el('div', {},
          el('strong', {}, w.label),
          el('span', { class: 'wp-note' }, hintParts.join(' · ')),
          threat ? el('span', { class: 'wp-warn' }, `⚠ ${threat}`) : legSamWarn ? el('span', { class: 'wp-warn' }, `⚠ ${legSamWarn}`) : null);
      }

      let altNode: Child;
      if (w.kind === 'home' || w.kind === 'rtb') {
        altNode = el('span', { class: 'wp-alt' }, 'GND / Rwy');
      } else {
        const altSel = el('select', { class: 'wp-select sm', 'aria-label': `Altitude for ${w.code}` }) as HTMLSelectElement;
        const altChoices = [...WAYPOINT_ALTITUDES_FT];
        if (!altChoices.includes(w.altitudeFt as (typeof WAYPOINT_ALTITUDES_FT)[number])) altChoices.push(w.altitudeFt as never);
        altChoices.sort((a, b) => a - b);
        for (const ft of altChoices) {
          const opt = el('option', { value: String(ft) }, fmtAlt(ft, w.kind)) as HTMLOptionElement;
          if (ft === w.altitudeFt) opt.selected = true;
          altSel.append(opt);
        }
        altSel.addEventListener('change', () => {
          waypoints = setWaypointAltitude(waypoints, w.id, Number(altSel.value));
          activePreset = 'custom';
          onRouteChanged();
        });
        altNode = altSel;
      }

      let actionNode: Child = null;
      if (w.removable) {
        const delBtn = el('button', { type: 'button', class: 'wp-del', title: 'Remove steerpoint', 'aria-label': `Remove ${w.code}` }, '×') as HTMLButtonElement;
        delBtn.addEventListener('click', () => {
          waypoints = removeWaypoint(waypoints, w.id);
          if (selectedWpId === w.id) selectedWpId = null;
          activePreset = 'custom';
          onRouteChanged();
        });
        actionNode = delBtn;
      }

      tr.append(
        el('td', { class: 'wp-leg' }, w.code),
        el('td', {}, detailNode),
        el('td', { class: 'wp-num' }, leg.legDistNm !== null ? `${leg.legDistNm} NM` : '—'),
        el('td', { class: 'wp-num' }, leg.bearingDeg !== null ? `${String(leg.bearingDeg).padStart(3, '0')}°` : '—'),
        el('td', { class: 'wp-alt' }, altNode),
        el('td', { class: 'wp-act' }, actionNode),
      );
      wpTableBody.append(tr);
    });
  };

  const renderSamBadge = (): void => {
    currentLegThreats = analyzeRouteLegThreats(waypoints, threatRings);
    if (!c.hostilitiesOpen || !hasSamRings) {
      samExpBadge.className = 'sam-exp-badge clear';
      samExpBadge.textContent = 'PEACETIME / NO SAM ENVELOPES';
      return;
    }
    if (currentLegThreats.totalSamExposedNm > 0) {
      const nSites = currentLegThreats.samRingsCrossed.length;
      samExpBadge.className = 'sam-exp-badge warn';
      samExpBadge.textContent = `⚠ ${currentLegThreats.totalSamExposedNm} NM IN SAM RINGS (${nSites} ${nSites === 1 ? 'site' : 'sites'})`;
    } else {
      samExpBadge.className = 'sam-exp-badge clear';
      samExpBadge.textContent = '0 NM SAM EXPOSURE ✓';
    }
  };

  const renderRouteProfile = (): void => {
    const profile = sampleRouteElevationProfile(waypoints, opts.groundAt, threatRings);
    const fallbackCap = currentFuelPlan?.availableFuelKg ?? 11_500;
    const fuelProf = opts.aircraftSpec && opts.weapons
      ? evaluateWaypointFuelProfile(
          opts.aircraftSpec,
          activeLoadoutId,
          opts.weapons,
          { kind: activeMission.kind, transitAltFt: activeMission.transitAltFt, oneWay: activeMission.oneWay },
          waypoints,
          activeStores,
        )
      : {
          totalFuelKg: fallbackCap,
          reserveFuelKg: Math.round(fallbackCap * 0.12),
          points: [],
        };
    drawRouteProfileCanvas(profileCanvas, {
      profile,
      fuelPoints: fuelProf.points,
      totalFuelKg: fuelProf.totalFuelKg,
      reserveFuelKg: fuelProf.reserveFuelKg,
    });
    const lastPt = fuelProf.points[fuelProf.points.length - 1];
    const rtbPct = lastPt && fuelProf.totalFuelKg > 0 ? Math.max(0, Math.round((lastPt.fuelRemainingKg / fuelProf.totalFuelKg) * 100)) : 0;
    const rtbTxt = lastPt ? `Est. RTB Fuel: ${lastPt.fuelRemainingKg.toLocaleString('en-US')} kg (${rtbPct}%)` : '';
    const clrTxt = profile.lowClearanceCount > 0
      ? `⚠ Min Terrain Clearance ${profile.minClearanceFt} ft`
      : `Min Terrain Clearance ${profile.minClearanceFt.toLocaleString('en-US')} ft`;
    profileMetaEl.textContent = [clrTxt, rtbTxt].filter(Boolean).join(' · ');
  };

  const syncToolbar = (): void => {
    moveModeBtn.classList.toggle('on', toolMode === 'move');
    addModeBtn.classList.toggle('on', toolMode === 'add');
    mapCanvas.style.cursor = draggingWpId ? 'grabbing' : toolMode === 'add' ? 'crosshair' : hoveredWpId ? 'grab' : panning ? 'grabbing' : 'default';
    for (const p of presetBtns) p.btn.classList.toggle('on', activePreset === p.id);
    for (const l of layerBtns) l.btn.classList.toggle('on', layers[l.key]);
    briefFogBtn.classList.toggle('on', briefFogOfWar);
  };

  const redrawMap = (): void => {
    drawCampaignStrategicMap(mapCanvas, c, activeMission, currentFuelPlan, {
      groundAt: opts.groundAt,
      viewport,
      layers,
      waypoints,
      selectedWaypointId: selectedWpId,
      hoveredWaypointId: hoveredWpId,
      addPreviewPos,
      legThreats: currentLegThreats,
      fogOfWar: briefFogOfWar,
      ...(quick ? { holdLineXM: QUICK_COMBAT_FRONT_X_M } : {}),
      interactive: true,
      mapVectors: opts.mapVectors,
    });
  };

  let redrawReconPlate: (() => void) | null = null;
  const onRouteChanged = (): void => {
    renderSamBadge();
    if (opts.evaluateFuelForRoute) {
      currentFuelPlan = opts.evaluateFuelForRoute(waypoints, activeStores);
    }
    renderFuelBanner();
    renderWaypointTable();
    renderPackageCard();
    renderRouteProfile();
    weatherCard.update(waypoints);
    syncToolbar();
    redrawMap();
    redrawReconPlate?.();
    updateLaunchButtonLabel();
  };

  // ---- Canvas Pointer / Wheel Interaction (Drag Waypoints, Double-Click Add, Pan & Zoom) ----
  const eventToCanvasPx = (ev: MouseEvent | PointerEvent | WheelEvent): { px: number; py: number } => {
    const rect = mapCanvas.getBoundingClientRect();
    return {
      px: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * MAP_W,
      py: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * MAP_H,
    };
  };

  const hitTestWaypoint = (px: number, py: number, movableOnly = false): PlannedWaypoint | null => {
    let best: PlannedWaypoint | null = null;
    let bestDist = 17;
    for (const w of waypoints) {
      if (movableOnly && !w.movable) continue;
      const p = worldToCanvas(w.x, w.y, viewport, MAP_W, MAP_H);
      const dist = Math.hypot(p.px - px, p.py - py);
      if (dist < bestDist) {
        bestDist = dist;
        best = w;
      }
    }
    return best;
  };

  const updateCursorReadout = (wx: number, wy: number, dragWp?: PlannedWaypoint | null): void => {
    const mPerLon = 111_320 * Math.cos((pack.originLat * Math.PI) / 180);
    const eastNm = Math.round(wx / 1852);
    const northNm = Math.round(wy / 1852);
    const latN = (pack.originLat + wy / 111_132).toFixed(2);
    const lonDeg = pack.originLon + wx / mPerLon;
    const lonTxt = lonDeg < 0 ? `${Math.abs(lonDeg).toFixed(2)}°W` : `${lonDeg.toFixed(2)}°E`;
    const elevFt = opts.groundAt ? Math.round(Math.max(0, opts.groundAt(wx, wy)) / 0.3048) : null;
    const warn = threatWarningAt(c, wx, wy);
    const prefix = dragWp
      ? `MOVING ${dragWp.code} (${dragWp.label}) · `
      : toolMode === 'add'
        ? 'ADD WAYPOINT MODE · '
        : '';
    const elevTxt = elevFt !== null ? (elevFt > 5 ? ` · ELEV ${elevFt.toLocaleString('en-US')} ft` : ' · OPEN SEA') : '';
    const warnTxt = warn ? ` · ⚠ ${warn}` : '';
    cursorReadout.textContent = `${prefix}${latN}°N ${lonTxt} (${eastNm >= 0 ? `${eastNm}E` : `${-eastNm}W`}, ${northNm >= 0 ? `${northNm}N` : `${-northNm}S`} NM)${elevTxt}${warnTxt}`;
    cursorReadout.classList.toggle('warn', Boolean(warn));
  };

  mapCanvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const { px, py } = eventToCanvasPx(ev);
    const wpt = canvasToWorld(px, py, viewport, MAP_W, MAP_H);

    if (toolMode === 'add') {
      const ins = insertWaypointAt(waypoints, wpt.x, wpt.y, m.transitAltFt);
      if (ins.insertedId) {
        waypoints = ins.waypoints;
        selectedWpId = ins.insertedId;
        activePreset = 'custom';
        toolMode = 'move';
        addPreviewPos = null;
        onRouteChanged();
      }
      return;
    }

    const hitMovable = hitTestWaypoint(px, py, true);
    if (hitMovable) {
      draggingWpId = hitMovable.id;
      selectedWpId = hitMovable.id;
      mapCanvas.setPointerCapture(ev.pointerId);
      syncToolbar();
      renderWaypointTable();
      redrawMap();
      updateCursorReadout(hitMovable.x, hitMovable.y, hitMovable);
      return;
    }

    const hitAny = hitTestWaypoint(px, py, false);
    if (hitAny) {
      selectedWpId = hitAny.id;
      renderWaypointTable();
      redrawMap();
      return;
    }

    // Pan viewport if zoomed in
    if ((viewport.xMax - viewport.xMin) < (packBounds.xMax - packBounds.xMin) - 5000) {
      panning = true;
      panStartPx = { x: px, y: py };
      panStartVp = { ...viewport };
      mapCanvas.setPointerCapture(ev.pointerId);
      syncToolbar();
    }
  });

  mapCanvas.addEventListener('pointermove', (ev) => {
    const { px, py } = eventToCanvasPx(ev);
    const wpt = canvasToWorld(px, py, viewport, MAP_W, MAP_H);

    if (draggingWpId) {
      waypoints = moveWaypoint(waypoints, draggingWpId, wpt.x, wpt.y);
      activePreset = 'custom';
      const moved = waypoints.find((w) => w.id === draggingWpId) ?? null;
      renderSamBadge();
      if (opts.evaluateFuelForRoute) currentFuelPlan = opts.evaluateFuelForRoute(waypoints, activeStores);
      renderFuelBanner();
      renderWaypointTable();
      renderPackageCard();
      renderRouteProfile();
      redrawMap();
      updateLaunchButtonLabel();
      updateCursorReadout(moved?.x ?? wpt.x, moved?.y ?? wpt.y, moved);
      return;
    }

    if (panning) {
      const dxM = ((panStartPx.x - px) / MAP_W) * (panStartVp.xMax - panStartVp.xMin);
      const dyM = ((py - panStartPx.y) / MAP_H) * (panStartVp.yMax - panStartVp.yMin);
      viewport = clampViewport(
        { xMin: panStartVp.xMin + dxM, xMax: panStartVp.xMax + dxM, yMin: panStartVp.yMin + dyM, yMax: panStartVp.yMax + dyM },
        ASPECT,
        packBounds,
      );
      redrawMap();
      return;
    }

    if (toolMode === 'add') {
      addPreviewPos = wpt;
      redrawMap();
      updateCursorReadout(wpt.x, wpt.y);
      return;
    }

    const hit = hitTestWaypoint(px, py, true);
    const nextHover = hit?.id ?? null;
    if (nextHover !== hoveredWpId) {
      hoveredWpId = nextHover;
      syncToolbar();
      redrawMap();
    }
    updateCursorReadout(wpt.x, wpt.y);
  });

  const endDrag = (ev: PointerEvent): void => {
    if (draggingWpId || panning) {
      draggingWpId = null;
      panning = false;
      try { mapCanvas.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
      renderPackageCard();
      syncToolbar();
      redrawMap();
    }
  };
  mapCanvas.addEventListener('pointerup', endDrag);
  mapCanvas.addEventListener('pointercancel', endDrag);
  mapCanvas.addEventListener('pointerleave', () => {
    if (!draggingWpId && !panning) {
      hoveredWpId = null;
      addPreviewPos = null;
      syncToolbar();
      redrawMap();
    }
  });

  mapCanvas.addEventListener('dblclick', (ev) => {
    const { px, py } = eventToCanvasPx(ev);
    if (hitTestWaypoint(px, py, false)) return;
    const wpt = canvasToWorld(px, py, viewport, MAP_W, MAP_H);
    const ins = insertWaypointAt(waypoints, wpt.x, wpt.y, m.transitAltFt);
    if (ins.insertedId) {
      waypoints = ins.waypoints;
      selectedWpId = ins.insertedId;
      activePreset = 'custom';
      onRouteChanged();
    }
  });

  mapCanvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const { px, py } = eventToCanvasPx(ev);
    const anchor = canvasToWorld(px, py, viewport, MAP_W, MAP_H);
    const factor = ev.deltaY < 0 ? 0.80 : 1.25;
    viewport = zoomViewport(viewport, factor, anchor.x, anchor.y, ASPECT, packBounds);
    redrawMap();
  }, { passive: false });

  // ---- Narrative, Tactical Guide, Threat Intel & Support Cards ----
  const narrativeCard = el('div', { class: 'brief-box brief-narrative' },
    el('div', { class: 'brief-kicker' }, d.chapterTitle),
    el('h2', { class: 'brief-h2' }, d.situationHeadline),
    ...d.narrativeParagraphs.map((p) => el('p', { class: 'brief-p' }, p)),
    d.lastTurnBanner ? el('div', { class: 'brief-callout' }, d.lastTurnBanner) : null,
    d.luckBanner ? el('div', { class: 'brief-callout luck' }, d.luckBanner) : null);

  const briefForecast = buildStrategicForecast(c);
  const milestoneCard = quick ? null : el('div', { class: 'brief-box' },
    el('div', { class: 'brief-top' },
      el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' }, 'STRATEGIC SITUATION FORECAST & SQUADRON READINESS'),
      el('span', { class: `forecast-posture ${briefForecast.theaterPosture}` }, briefForecast.theaterPosture)),
    el('div', { class: `forecast-race ${briefForecast.reliefRace.verdict}`, style: 'margin:6px 0;' }, briefForecast.reliefRace.summary),
    briefForecast.toWin.length > 0
      ? el('div', { class: 'forecast-clocks', style: 'margin-bottom:6px;' },
          el('div', { class: 'brief-kicker' }, 'TO WIN THE WAR'),
          ...briefForecast.toWin.map((w) =>
            el('div', { class: `forecast-clock ${w.done ? 'info' : 'warn'}` },
              el('span', {}, w.text),
              el('strong', {}, w.done ? 'DONE' : 'TO DO'))))
      : null,
    briefForecast.supplies.length > 0
      ? el('div', { class: 'forecast-clocks', style: 'margin-bottom:6px;' },
          el('div', { class: 'brief-kicker' }, 'SUPPLIES'),
          ...briefForecast.supplies.map((l) =>
            el('div', { class: `forecast-clock ${l.side === 'nato' ? 'info' : 'warn'}` },
              el('span', {}, l.text),
              el('strong', {}, l.side === 'nato' ? 'NATO' : 'SOVIET'))))
      : null,
    briefForecast.upcomingClocks.length > 0
      ? el('div', { class: 'forecast-clocks', style: 'margin-bottom:6px;' },
          ...briefForecast.upcomingClocks.slice(0, 5).map((ck) =>
            el('div', { class: `forecast-clock ${ck.severity}` },
              el('span', {}, ck.label),
              el('strong', { style: 'white-space:nowrap;' }, `T+${ck.hoursRemaining}h`))))
      : null,
    briefForecast.squadron.maintenanceQueue.length > 0
      ? el('div', { class: 'forecast-clock warn', style: 'margin-bottom:4px;' },
          el('span', {}, `HAS Maint: ${briefForecast.squadron.maintenanceQueue.map((mq) => `${mq.callsign} (~${mq.hoursRemaining}h)`).join(', ')}`),
          el('strong', {}, `${briefForecast.squadron.airframesReady}/${briefForecast.squadron.airframesMax} READY`))
      : null,
    briefForecast.squadron.lowOrdnanceAlerts.length > 0
      ? el('div', { class: 'forecast-clock critical' },
          el('span', {}, `Depot Alert: ${briefForecast.squadron.lowOrdnanceAlerts.join(' · ')}`),
          el('strong', {}, briefForecast.squadron.nextResupplyHours === null ? 'NO MORE COMING' : `RESUPPLY ~${briefForecast.squadron.nextResupplyHours}h`))
      : null);

  const homeLabel = pack.words.homeName;
  const departLabel = m.kind === 'EVACUATION'
    ? `${homeLabel} Runway (Forced Evac Takeoff)`
    : choice.start === 'ip'
      ? 'In-Flight Near Objective'
      : choice.start === 'air'
        ? `Airborne over ${homeLabel}`
        : `${homeLabel} Runway`;
  const hasInteractiveHangar = Boolean(opts.aircraftSpec && opts.weapons && (opts.aircraftSpec.stations?.length ?? 0) > 0);
  const tacLoadTitleEl = el('strong', {}, loadout ? `${loadout.name} (${loadoutLine(loadout)})` : choice.loadout);
  const tacLoadWeaponsEl = el('span', { class: 'wp-note' }, weaponsList.length > 0 ? weaponsList.join(' · ') : `Internal fuel & avionics pods · Departure: ${departLabel}`);
  const tacCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, hasInteractiveHangar ? 'TACTICAL EMPLOYMENT & DOCTRINE' : 'ASSIGNED LOADOUT & TACTICAL EMPLOYMENT'),
    hasInteractiveHangar ? null : el('div', { class: 'brief-load' }, tacLoadTitleEl, tacLoadWeaponsEl),
    el('ul', { class: 'brief-list' }, ...d.tacticalGuidance.map((line) => el('li', {}, line))));

  const threatRows = d.threatIntel.map((t) => el('div', { class: `threat-row sev-${t.severity}` },
    el('div', { class: 'threat-name' }, t.name),
    el('div', { class: 'threat-det' }, t.detail)));
  const threatCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'ORDER OF BATTLE & THREAT INTELLIGENCE (1986 NORTHERN FLEET)'),
    ...threatRows);

  const supportCard = el('div', { class: 'brief-box' },
    el('div', { class: 'brief-kicker' }, 'SQUADRON STATUS, FRIENDLY AIRFIELDS & NATO SUPPORT'),
    el('ul', { class: 'brief-list' }, ...d.friendlySupport.map((s) => el('li', {}, s))));

  // ---- Falcon 4.0–style Editable Coordinated ATO Strike Package, DMPI Recon Plate & TOT Card ----
  const initialSum = summarizeRouteLegs(waypoints);
  let activePkg: StrikePackagePlan = buildStrikePackage(c, activeMission, {
    outboundNm: choice.start === 'ip' ? undefined : initialSum.outboundNm,
    startAtIp: choice.start === 'ip',
    playerAircraftId: choice.aircraft,
    playerAircraftLabel: acName,
    playerLoadoutId: activeLoadoutId,
    playerLoadoutLabel: activeLoadoutLabel,
    homePos: homeAf,
    overrides: pkgOverrides,
  });
  const pkgControls = el('div', { class: 'map-toolbar', style: 'margin-bottom:8px;' });
  const pkgBody = el('tbody', {});
  const pkgTotSummary = el('div', { class: 'wp-summary' }, '');
  const wingmanAvailable = () => sandboxUnlimited || squadronCanFlyWingman(c);
  const escortsAvailable = (): number => (c.natoAir ? c.natoAir['lightning-f6'].available : 2);

  const rebuildPackage = (): void => {
    const sum = summarizeRouteLegs(waypoints);
    activePkg = buildStrikePackage(c, activeMission, {
      outboundNm: choice.start === 'ip' ? undefined : sum.outboundNm,
      startAtIp: choice.start === 'ip',
      playerAircraftId: choice.aircraft,
      playerAircraftLabel: acName,
      playerLoadoutId: activeLoadoutId,
      playerLoadoutLabel: activeLoadoutLabel,
      homePos: homeAf,
      overrides: pkgOverrides,
    });
  };

  const renderPackageCard = (): void => {
    rebuildPackage();
    const hasSead = activePkg.flights.some((fl) => fl.role === 'sead' && !fl.isPlayer);
    const seadFl = activePkg.flights.find((fl) => fl.role === 'sead' && !fl.isPlayer);
    const hasEscort = activePkg.flights.some((fl) => fl.role === 'escort' && !fl.isPlayer);
    const escFl = activePkg.flights.find((fl) => fl.role === 'escort' && !fl.isPlayer);
    const hasWing = Boolean(activePkg.includeWingman);

    const wingAllowed = wingmanAvailable();
    const wingBtn = el('button', {
      type: 'button',
      class: `mpill${hasWing ? ' on' : ''}`,
      ...(wingAllowed ? {} : { disabled: 'true' }),
      title: wingAllowed ? 'Toggle #2 AI Wingman (1-ship solo vs 2-ship element)' : 'No 2nd airframe or pilot available in squadron roster (enable Sandbox to bypass)',
    }, `✈ Wingman #2: ${hasWing ? 'ON' : 'SOLO'}`) as HTMLButtonElement;
    wingBtn.addEventListener('click', () => {
      pkgOverrides.includeWingman = !hasWing;
      renderPackageCard();
      lmHandle?.setWingmanEnabled(Boolean(activePkg.includeWingman));
    });

    const seadAllowed = m.kind !== 'SEAD' && m.kind !== 'FIGHTER-SWEEP' && (c.hostilitiesOpen || sandboxUnlimited);
    const seadBtn = el('button', {
      type: 'button',
      class: `mpill${hasSead ? ' on' : ''}`,
      ...(seadAllowed ? {} : { disabled: 'true' }),
      title: seadAllowed ? 'Toggle BANSHEE 1-2 BAe ALARM SEAD flight' : 'SEAD escort requires active hostilities or Sandbox Mode',
    }, `⚡ SEAD: ${hasSead ? 'ON' : 'OFF'}`) as HTMLButtonElement;
    seadBtn.addEventListener('click', () => {
      pkgOverrides.includeSead = !hasSead;
      renderPackageCard();
    });
    const seadMinus = mkPill('−15s', () => {
      pkgOverrides.seadTotOffsetS = Math.max(-180, (seadFl?.totOffsetS ?? -75) - 15);
      renderPackageCard();
    });
    const seadPlus = mkPill('+15s', () => {
      pkgOverrides.seadTotOffsetS = Math.min(30, (seadFl?.totOffsetS ?? -75) + 15);
      renderPackageCard();
    });

    const escLeft = escortsAvailable();
    const escAllowed = sandboxUnlimited || escLeft > 0;
    const escBtn = el('button', {
      type: 'button',
      class: `mpill${hasEscort ? ' on' : ''}`,
      ...(escAllowed ? {} : { disabled: 'true' }),
      title: escAllowed ? 'Toggle SWORD 1-2 BAC Lightning F.6 High Cover' : 'No Lightning F.6 interceptors left in NATO OOB (enable Sandbox to bypass)',
    }, `🛡 Escort (${sandboxUnlimited ? '∞' : escLeft}): ${hasEscort ? 'ON' : 'OFF'}`) as HTMLButtonElement;
    escBtn.addEventListener('click', () => {
      pkgOverrides.includeEscort = !hasEscort;
      renderPackageCard();
    });
    const escMinus = mkPill('−15s', () => {
      pkgOverrides.escortTotOffsetS = Math.max(-120, (escFl?.totOffsetS ?? -45) - 15);
      renderPackageCard();
    });
    const escPlus = mkPill('+15s', () => {
      pkgOverrides.escortTotOffsetS = Math.min(60, (escFl?.totOffsetS ?? -45) + 15);
      renderPackageCard();
    });

    pkgControls.replaceChildren(
      el('div', { class: 'map-tb-group' }, wingBtn),
      el('div', { class: 'map-tb-group' }, seadBtn, ...(hasSead ? [seadMinus, seadPlus] : [])),
      el('div', { class: 'map-tb-group' }, escBtn, ...(hasEscort ? [escMinus, escPlus] : [])),
    );

    const totM = Math.floor(activePkg.strikeTotS / 60);
    const totS = activePkg.strikeTotS % 60;
    pkgTotSummary.textContent = `PKG ${activePkg.packageNumber} · Strike TOT T+${String(totM).padStart(2, '0')}:${String(totS).padStart(2, '0')}${sandboxUnlimited ? ' · UNLIMITED SANDBOX' : ''} · ${activePkg.packName}`;
    pkgBody.replaceChildren(
      ...activePkg.flights.map((fl) => {
        const fM = Math.floor(fl.totS / 60);
        const fS = fl.totS % 60;
        const roleCol = fl.role === 'sead' ? '#ffd24a' : fl.role === 'escort' ? '#7cc4ff' : '#7dff8e';
        const priEl = el('div', { class: 'tgt-pri' },
          `PRI (${fl.primaryTarget.kind}): ${fl.primaryTarget.name}`,
          el('span', { class: 'tgt-det' }, fl.primaryTarget.detail),
          fl.isPlayer && missionTask(c, m) ? el('span', { class: 'tgt-det' }, `Counts as done: ${missionTask(c, m)!.replace(/^./, (x) => x.toLowerCase())}.`) : null);
        const secEl = fl.secondaryTarget
          ? el('div', { class: 'tgt-sec' },
              `2ND (${fl.secondaryTarget.kind}): ${fl.secondaryTarget.name}`,
              el('span', { class: 'tgt-det' }, fl.secondaryTarget.detail))
          : el('div', { class: 'wp-note' }, '2ND: None assigned');
        return el('tr', { class: fl.isPlayer ? 'wp-row sel' : 'wp-row' },
          el('td', { style: `font-weight:700;color:${roleCol};white-space:nowrap;` }, `${fl.role.toUpperCase()}${fl.isPlayer ? ' ★' : ''}`),
          el('td', {}, el('strong', {}, fl.callsign), el('span', { class: 'wp-note' }, `${fl.aircraftCount}× ${fl.aircraftLabel}`)),
          el('td', {},
            el('span', {}, fl.loadoutLabel),
            el('span', { class: 'wp-note' }, fl.taskSummary),
            el('div', { class: 'tgt-badges' }, priEl, secEl)),
          el('td', { style: 'white-space:nowrap;font-family:ui-monospace,monospace;' },
            `T+${String(fM).padStart(2, '0')}:${String(fS).padStart(2, '0')}`,
            el('span', { class: 'wp-note' }, `TOT ${formatTotOffset(fl.totOffsetS)}`)));
      }),
    );
  };
  const packageCard = m.kind !== 'EVACUATION'
    ? el('div', { class: 'brief-box' },
        el('div', { class: 'brief-top' },
          el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' }, 'COORDINATED ATO STRIKE PACKAGE & TIME-ON-TARGET (TOT)'),
          pkgTotSummary),
        pkgControls,
        el('table', { class: 'wp-table' },
          el('thead', {}, el('tr', {},
            el('th', {}, 'Role'), el('th', {}, 'Flight / Aircraft'), el('th', {}, 'Ordnance, Primary & Secondary Targets'), el('th', {}, 'TOT'))),
          pkgBody))
    : null;

  // ---- DMPI Aimpoint Selector & Target-Area Recon Plate ----
  const dmpiSelect = el('select', { class: 'wp-select', 'aria-label': 'Select DMPI aimpoint' }) as HTMLSelectElement;
  const autoOpt = el('option', { value: '' }, 'Auto (Highest-Value Target)') as HTMLOptionElement;
  dmpiSelect.append(autoOpt);
  for (const dc of dmpiCandidates) {
    const opt = el('option', { value: dc.uid }, `${dc.name} (${dc.kind})`) as HTMLOptionElement;
    if (dc.uid === selectedDmpiUid) opt.selected = true;
    dmpiSelect.append(opt);
  }
  const reconCanvas = el('canvas', {
    width: '380',
    height: '190',
    style: 'width:100%;height:auto;display:block;border-radius:8px;border:1px solid rgba(124,196,255,0.28);background:#071828;margin:6px 0;',
  }) as HTMLCanvasElement;
  const reconMetaEl = el('div', { class: 'wp-note' }, '');

  redrawReconPlate = () => {
    const tx = activeMission.targetX;
    const ty = activeMission.targetY;
    drawCampaignStrategicMap(reconCanvas, c, activeMission, null, {
      groundAt: opts.groundAt,
      viewport: { xMin: tx - 16_000, xMax: tx + 16_000, yMin: ty - 8_000, yMax: ty + 8_000 },
      layers: { terrain: true, weather: false, threats: true, fuelRing: false, grid: true },
      waypoints,
      fogOfWar: false,
      ...(quick ? { holdLineXM: QUICK_COMBAT_FRONT_X_M } : {}),
    });
    const ipWp = waypoints.find((w) => w.kind === 'ip');
    const atkHdg = ipWp
      ? Math.round(((Math.atan2(tx - ipWp.x, ty - ipWp.y) * 180) / Math.PI + 360) % 360)
      : Math.round(((Math.atan2(tx - activeMission.ipX, ty - activeMission.ipY) * 180) / Math.PI + 360) % 360);
    const elevFt = opts.groundAt ? Math.round(Math.max(0, opts.groundAt(tx, ty)) / 0.3048) : null;
    const warn = threatWarningAt(c, tx, ty);
    reconMetaEl.textContent = [
      `DMPI: ${activeMission.dmpiName ?? 'Auto Lead'}`,
      `Attack Axis: ${String(atkHdg).padStart(3, '0')}°`,
      elevFt !== null ? (elevFt > 5 ? `Elev ${elevFt.toLocaleString('en-US')} ft` : 'Open Water (0 ft)') : null,
      warn ? `⚠ ${warn}` : 'Outside Strategic SAM Ring',
    ].filter(Boolean).join(' · ');
  };

  dmpiSelect.addEventListener('change', () => {
    const picked = dmpiCandidates.find((d1) => d1.uid === dmpiSelect.value) ?? null;
    selectedDmpiUid = picked?.uid ?? null;
    activeMission = applyDmpiToMission(m, picked);
    waypoints = waypoints.map((w) => (w.kind === 'target'
      ? { ...w, x: activeMission.targetX, y: activeMission.targetY, label: activeMission.targetName }
      : w));
    onRouteChanged();
  });

  const dmpiCard = m.kind !== 'EVACUATION' && m.kind !== 'FIGHTER-SWEEP'
    ? el('div', { class: 'brief-box' },
        el('div', { class: 'brief-top' },
          el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' }, 'TARGET AIMPOINT (DMPI) & RECONNAISSANCE PLATE'),
          dmpiCandidates.length > 0 ? dmpiSelect : el('span', { class: 'wp-note' }, 'Fixed sector coordinates')),
        reconCanvas,
        reconMetaEl)
    : null;

  const leftCol = el('div', { class: 'brief-col' }, flightPlanCard, narrativeCard, tacCard);
  const rightCol = el('div', { class: 'brief-col' }, packageCard, dmpiCard, milestoneCard, threatCard, supportCard);

  // ---- Footer Buttons ----
  const backBtn = el('button', { type: 'button', class: 'card brief-btn' }, quick ? '← Back to Start Screen' : '← Back to Command Map');
  const sequel = !quick && c.status === 'victory' ? sequelOf(pack.id) : null;
  const deployBtn = sequel
    ? el('button', { type: 'button', class: 'fly', style: 'background:#1e6f43;border-color:#7dff8e;' }, `Deploy to ${sequel.words.country} — ${sequel.operation} →`)
    : null;
  const resetBtn = c.status !== 'active'
    ? el('button', { type: 'button', class: 'card brief-btn' }, 'Start New Campaign (Day 1)')
    : null;
  const launchIpBtn = m.kind !== 'EVACUATION' && choice.start !== 'ip'
    ? el('button', { type: 'button', class: 'card brief-btn' }, 'Start In-Flight Near Objective')
    : null;
  const launchBtn = el('button', { type: 'button', class: 'fly' }, 'Launch Sortie') as HTMLButtonElement;
  const updateLaunchButtonLabel = (): void => {
    launchBtn.textContent = m.kind === 'EVACUATION'
      ? `Take Off West to ${pack.words.evacuateTo}`
      : choice.start === 'ip'
        ? 'Launch In-Flight Near Objective'
        : c.status === 'victory'
          ? 'Fly Victory Patrol'
          : c.status === 'stalemate'
          ? 'Fly Ceasefire Patrol'
          : currentFuelPlan?.verdict === 'insufficient'
            ? 'Launch Anyway (Low Fuel Risk)'
            : !c.hostilitiesOpen
              ? 'Launch Overflight Recon'
              : 'Launch Sortie';
  };
  const btnWrap = el('div', { class: 'brief-actions' }, backBtn, resetBtn, deployBtn, launchIpBtn, launchBtn);
  const summary = el('div', { class: 'summary' },
    `${acLabel} · ${activeLoadoutLabel} · ${departLabel} · ${realismDesc}`);
  const footer = el('footer', {}, summary, btnWrap);

  // ---- Interactive Per-Station Visual Loadout Maker ("Ordnance Hangar": Lead #1 + Wingman #2) ----
  const loadoutMakerCard = hasInteractiveHangar
    ? (() => {
        lmHandle = createLoadoutMakerWidget({
          spec: opts.aircraftSpec!,
          weapons: opts.weapons!,
          initialLoadoutId: activeLoadoutId,
          initialStores: activeStores,
          wingmanEnabled: Boolean(activePkg.includeWingman),
          sandboxUnlimited,
          depot: quick ? undefined : c.ordnanceDepot,
          onChange: (nextLoadout, _sum, presetId) => {
            activeLoadoutId = presetId;
            activeLoadoutLabel = nextLoadout.name;
            activeStores = nextLoadout.stores;
            activeCustomLoadout = nextLoadout;
            summary.textContent = `${acLabel} · ${activeLoadoutLabel} · ${departLabel} · ${realismDesc}`;
            onRouteChanged();
          },
          onWingmanChange: (nextWing) => {
            activeWingmanLoadout = nextWing;
          },
        });
        activeWingmanLoadout = lmHandle.getWingmanLoadout();
        return el('div', { class: 'brief-box' },
          el('div', { class: 'brief-top' },
            el('div', { class: 'brief-kicker', style: 'margin-bottom:0;' },
              `INTERACTIVE ORDNANCE HANGAR · LEAD #1 & WINGMAN #2 (${opts.aircraftSpec!.name.toUpperCase()})`),
            el('span', { class: 'wp-note', style: 'margin:0;' },
              'Click any station · Configure #1 & #2 independently · Live Weight, External Drag, Supercruise & Depot Stock')),
          lmHandle.element);
      })()
    : null;

  sandboxBtn?.addEventListener('click', () => {
    sandboxUnlimited = !sandboxUnlimited;
    pkgOverrides.sandboxUnlimited = sandboxUnlimited;
    sandboxBtn.classList.toggle('on', sandboxUnlimited);
    sandboxBtn.textContent = sandboxUnlimited ? '🔓 Unlimited Sandbox: ON' : '🔓 Sandbox: OFF';
    renderPackageCard();
    lmHandle?.setSandboxUnlimited(sandboxUnlimited);
    lmHandle?.setWingmanEnabled(Boolean(activePkg.includeWingman));
  });

  // Initial render
  renderSamBadge();
  renderFuelBanner();
  renderPackageCard();
  renderWaypointTable();
  syncToolbar();
  redrawMap();
  redrawReconPlate?.();
  updateLaunchButtonLabel();

  weatherCard.update(waypoints);
  root.replaceChildren(
    el('div', { class: 'sheet brief-sheet' }, head, fuelBanner, mapCard, weatherCard.element, loadoutMakerCard, el('div', { class: 'brief-grid' }, leftCol, rightCol)),
    footer,
  );
  root.hidden = false;
  requestAnimationFrame(() => renderRouteProfile());
  launchBtn.focus({ preventScroll: true });

  return new Promise<BriefingOutcome>((resolve) => {
    const finish = (action: BriefingResult): void => {
      window.removeEventListener('keydown', onKey);
      const outcome: BriefingOutcome = {
        action,
        waypoints: waypoints.map((w) => ({ ...w })),
        mission: activeMission,
        packagePlan: m.kind !== 'EVACUATION' ? activePkg : null,
        customLoadout: activeCustomLoadout,
        wingmanLoadout: activeWingmanLoadout,
        includeWingman: m.kind !== 'EVACUATION' ? Boolean(activePkg.includeWingman) : false,
        loadoutId: activeLoadoutId,
        sandboxUnlimited: quick ? undefined : sandboxUnlimited,
      };
      if (action === 'launch' || action === 'launch-ip') {
        root.classList.add('leaving');
        window.setTimeout(() => {
          root.hidden = true;
          root.classList.remove('leaving');
          root.replaceChildren();
          resolve(outcome);
        }, 160);
      } else {
        root.replaceChildren();
        resolve(outcome);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.code === 'Escape') { e.preventDefault(); finish('back'); }
      else if (e.code === 'Enter' && tag !== 'BUTTON' && tag !== 'SELECT' && tag !== 'INPUT') { e.preventDefault(); finish('launch'); }
    };
    window.addEventListener('keydown', onKey);
    backBtn.addEventListener('click', () => finish('back'));
    deployBtn?.addEventListener('click', () => finish('deploy-next'));
    resetBtn?.addEventListener('click', () => finish('new-campaign'));
    launchIpBtn?.addEventListener('click', () => finish('launch-ip'));
    launchBtn.addEventListener('click', () => finish('launch'));
  });
}
