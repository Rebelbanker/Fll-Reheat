import { runwayFrame, type BattleZone, type RouteWaypoint, type RunwaySpec } from '../sim';
import {
  frontPosition,
  isNatoInContactWithFront,
  NORTH_ROUTE,
  SOUTH_ROUTE,
  type AirfieldStatus,
  type AirheadStage,
  type CampaignState,
} from './engine';
import { StandPlan, bearingVector, standSizeFor, type AirfieldStand } from '../world/airfieldLayout';

// Pure-TypeScript Stage-Appropriate Airbase & Ground-War Atmosphere Planner (zero DOM / three.js).
//
// Translates the live CampaignState (phase, hostilitiesOpen, airfield ownership & clock staging,
// front progressPct, NATO ground relief state, and victory/defeat status) into:
//   1. Per-airfield ramp & base-life layouts (parked NATO or Soviet aircraft, hardened shelters /
//      revetments, ground support & air-defense vehicles, radar dishes, rotating beacons & QRA
//      alert strobes, runway craters when cratered, and ramp fires/burn pits).
//   2. Stage-accurate Ground-War BattleZones (smoke columns, burning cities, beachhead fire,
//      Murmansk naval bombardment, one-sided Soviet Route 1 push vs. two-sided NATO Marine defense).
//
// Every single placed apron object is checked against EVERY runway on the airfield (including
// crossing runways like BIKF 01/19 and BIRK 13/31) so nothing can ever obstruct a takeoff or landing.

export type BeaconMode =
  | 'peacetime'
  | 'wartime-surge'
  | 'crisis-alert'
  | 'evacuation'
  | 'soviet-active'
  | 'cratered-blackout';

export interface AirfieldGeometryRef {
  id: string;
  name: string;
  x: number;
  y: number;
  runways: readonly RunwaySpec[];
  /** Where aircraft park. Without them they stand in rows beside the longest runway. */
  stands?: readonly AirfieldStand[];
}

export interface ParkedAircraftPlacement {
  aircraftId: string;
  x: number;
  y: number;
  headingDeg: number;
  faction: 'nato' | 'soviet';
  /** True for damaged/abandoned wrecks (e.g., Evacuation far ramp or cratered Soviet strip). */
  damaged?: boolean;
}

export interface BasePropPlacement {
  kind:
    | 'has-shelter'
    | 'revetment'
    | 'radar-tower'
    | 'beacon-tower'
    | 'alert-strobe'
    | 'fuel-truck'
    | 'ammo-stack'
    | 'repair-truck'
    | 'nato-sam'
    | 'nato-vehicle'
    | 'soviet-vehicle'
    | 'runway-crater';
  x: number;
  y: number;
  headingDeg: number;
  /** Optional colour tag for strobes ('amber' | 'red' | 'green'). */
  color?: 'amber' | 'red' | 'green';
  /** Optional scale multiplier (used for runway craters). */
  scale?: number;
}

export interface AirbaseAtmosphere {
  airfieldId: string;
  name: string;
  x: number;
  y: number;
  owner: 'nato' | 'contested' | 'soviet';
  airheadStage: AirheadStage;
  beaconMode: BeaconMode;
  aircraft: ParkedAircraftPlacement[];
  props: BasePropPlacement[];
}

export interface CampaignAtmospherePlan {
  hostilitiesOpen: boolean;
  airbases: AirbaseAtmosphere[];
  battleZones: BattleZone[];
  routes: {
    north: ReadonlyArray<RouteWaypoint>;
    south: ReadonlyArray<RouteWaypoint>;
  };
}

/** Distance (m) from map point (x, y) to the nearest point on a runway strip (including 90 m overruns). */
export function distanceToRunwayM(spec: RunwaySpec, x: number, y: number): number {
  const rw = runwayFrame(spec);
  const dx = x - rw.x0;
  const dy = y - rw.y0;
  const along = dx * rw.ux + dy * rw.uy;
  const across = -dx * rw.uy + dy * rw.ux;
  const clampedAlong = Math.max(-90, Math.min(rw.length + 90, along));
  const halfW = spec.widthM * 0.5;
  const dAlong = along - clampedAlong;
  const dAcross = Math.max(0, Math.abs(across) - halfW);
  return Math.hypot(dAlong, dAcross);
}

/** True iff (x, y) stays at least `clearanceM` clear of EVERY runway edge on the airfield. */
export function isClearOfAirfieldRunways(
  runways: readonly RunwaySpec[],
  x: number,
  y: number,
  clearanceM = 95,
): boolean {
  for (const rw of runways) {
    if (distanceToRunwayM(rw, x, y) < clearanceM) return false;
  }
  return true;
}

/** Convert (along, across) relative to an airfield's primary runway into map (x, y) and compass heading. */
function runwayLocalToWorld(
  spec: RunwaySpec,
  alongM: number,
  acrossM: number,
  yawOffsetDeg = 0,
): { x: number; y: number; headingDeg: number } {
  const rw = runwayFrame(spec);
  const x = rw.x0 + rw.ux * alongM - rw.uy * acrossM;
  const y = rw.y0 + rw.uy * alongM + rw.ux * acrossM;
  const rwHeadingDeg = (Math.atan2(rw.ux, rw.uy) * 180) / Math.PI;
  const headingDeg = ((rwHeadingDeg + yawOffsetDeg) % 360 + 360) % 360;
  return { x, y, headingDeg };
}

/** Bearing (compass radians) from point A to point B. */
function bearingRad(ax: number, ay: number, bx: number, by: number): number {
  return Math.atan2(bx - ax, by - ay);
}

function addClearedAircraft(
  list: ParkedAircraftPlacement[],
  runways: readonly RunwaySpec[],
  primary: RunwaySpec,
  alongM: number,
  acrossM: number,
  yawOffsetDeg: number,
  aircraftId: string,
  faction: 'nato' | 'soviet',
  damaged = false,
): void {
  const p = runwayLocalToWorld(primary, alongM, acrossM, yawOffsetDeg);
  if (!isClearOfAirfieldRunways(runways, p.x, p.y, 100)) return;
  list.push({ aircraftId, x: p.x, y: p.y, headingDeg: p.headingDeg, faction, ...(damaged ? { damaged: true } : {}) });
}

function addClearedProp(
  list: BasePropPlacement[],
  runways: readonly RunwaySpec[],
  primary: RunwaySpec,
  alongM: number,
  acrossM: number,
  yawOffsetDeg: number,
  kind: BasePropPlacement['kind'],
  extra: Pick<BasePropPlacement, 'color' | 'scale'> = {},
  clearanceM = 90,
): void {
  const p = runwayLocalToWorld(primary, alongM, acrossM, yawOffsetDeg);
  if (kind !== 'runway-crater' && !isClearOfAirfieldRunways(runways, p.x, p.y, clearanceM)) return;
  list.push({ kind, x: p.x, y: p.y, headingDeg: p.headingDeg, ...extra });
}

/** Parks an aircraft on the best free stand; false when the airfield has none left. */
function park(list: ParkedAircraftPlacement[], plan: StandPlan, aircraftId: string, faction: 'nato' | 'soviet', opts: { alert?: boolean; damaged?: boolean } = {}): AirfieldStand | null {
  const s = plan.take(aircraftId, opts.alert ? 'alert' : standSizeFor(aircraftId));
  if (s) list.push({ aircraftId, x: s.x, y: s.y, headingDeg: s.hdg, faction, ...(opts.damaged ? { damaged: true } : {}) });
  return s;
}

/** Puts something beside a stand: `ahead` and `right` in metres from the aircraft on it. */
function beside(list: BasePropPlacement[], s: AirfieldStand | null | undefined, ahead: number, right: number, kind: BasePropPlacement['kind'], yawDeg = 0, extra: Pick<BasePropPlacement, 'color' | 'scale'> = {}): void {
  if (!s) return;
  const [ux, uy] = bearingVector(s.hdg);
  list.push({ kind, x: s.x + ux * ahead + uy * right, y: s.y + uy * ahead - ux * right, headingDeg: (s.hdg + yawDeg + 360) % 360, ...extra });
}

/**
 * Keflavík as it was in March 1986: TSR-2s in the row on the main ramp where the Orions stood, the alert jets beside their four-bay hangar at the
 * runway 10 end, transports around the big hangar. The shelters, hangars and tower are buildings of the airfield itself (airfieldBuildings.ts).
 */
function parkAtKeflavik(stands: readonly AirfieldStand[], c: CampaignState | null, isHot: boolean, isVictory: boolean, isCrisis: boolean, isEvac: boolean, aircraft: ParkedAircraftPlacement[], props: BasePropPlacement[]): void {
  const plan = new StandPlan(stands);
  const have = (id: 'c-141b' | 'c-130h' | 'vc10-c1'): boolean => (c?.natoAir?.[id].available ?? 1) > 0;
  const alert = stands.filter((s) => s.size === 'alert');
  const strobe = isEvac || isCrisis ? 'red' : 'amber';
  if (isEvac) {
    const wreck = park(aircraft, plan, 'tsr2', 'nato', { damaged: true });
    beside(props, wreck, 0, 24, 'fuel-truck');
    park(aircraft, plan, 'c-141b', 'nato');
    park(aircraft, plan, 'vc10-c1', 'nato');
    beside(props, alert[0], 16, -14, 'alert-strobe', 0, { color: strobe });
    return;
  }
  const available = c ? c.squadron.airframesAvailable : 14;
  const tsrs = Math.max(2, Math.min(5, Math.round(available / 3)));
  for (let i = 0; i < tsrs; i++) {
    const s = park(aircraft, plan, 'tsr2', 'nato');
    if (i === 0 || i === 3) beside(props, s, -4, 21, 'fuel-truck');
    if (isHot && (i === 1 || i === 2)) beside(props, s, -14, 21, 'ammo-stack', 90);
  }
  // The other half of the alert pair's ramp: Lightnings while any are left, F-15Cs once NATO relief has come.
  const lightnings = Math.min(2, c?.natoAir?.['lightning-f6'].available ?? 2);
  for (let i = 0; i < 2; i++) {
    const id = c?.natoReliefArrived ? 'f-15c' : i < lightnings ? 'lightning-f6' : null;
    if (id) park(aircraft, plan, id, 'nato', { alert: true });
  }
  if (isHot || isVictory) {
    for (const id of ['c-141b', 'vc10-c1', 'c-130h'] as const) if (have(id)) beside(props, park(aircraft, plan, id, 'nato'), 2, id === 'c-141b' ? 30 : 27, 'fuel-truck', 180);
  } else if (have('c-130h')) {
    beside(props, park(aircraft, plan, 'c-130h', 'nato'), 2, 27, 'fuel-truck', 180);
  }
  park(aircraft, plan, 'hh-3e', 'nato');
  if (!isHot) return;
  beside(props, alert[0], 17, -14, 'alert-strobe', 0, { color: strobe });
  beside(props, alert[2], 17, 12, 'alert-strobe', 0, { color: strobe });
}

/** Build NAS Keflavík (BIKF) ramp, QRA alert pad, airlift line, and base defenses tailored to the campaign stage. */
function buildKeflavikAtmosphere(
  geom: AirfieldGeometryRef,
  c: CampaignState | null,
): AirbaseAtmosphere {
  const primary = geom.runways[0]!;
  const aircraft: ParkedAircraftPlacement[] = [];
  const props: BasePropPlacement[] = [];

  const isEvac = c?.status === 'defeat';
  const isVictory = c?.status === 'victory' || c?.status === 'stalemate';
  const isHot = Boolean(c?.hostilitiesOpen) && !isVictory;
  const maxFront = c ? Math.max(...c.fronts.map((f) => f.progressPct)) : 0;
  const isCrisis = isHot && !isEvac && (c!.phase >= 3 || maxFront >= 60);

  const beaconMode: BeaconMode = isEvac
    ? 'evacuation'
    : isCrisis
      ? 'crisis-alert'
      : isHot
        ? 'wartime-surge'
        : 'peacetime';

  // Permanent NAS Keflavík infrastructure: rotating beacon + surveillance radar + hardened HAS dispersal bays north of RWY 10/28
  addClearedProp(props, geom.runways, primary, 940, -195, 0, 'beacon-tower');
  addClearedProp(props, geom.runways, primary, 1340, geom.stands?.length ? 190 : 290, 0, 'radar-tower');
  if (geom.stands?.length) {
    parkAtKeflavik(geom.stands, c, isHot, isVictory, isCrisis, isEvac, aircraft, props);
    // Air defence on the open ground between the runways and the north taxiway.
    if (isHot || isEvac) {
      addClearedProp(props, geom.runways, primary, 520, 210, 270, 'nato-sam');
      addClearedProp(props, geom.runways, primary, 1960, 210, 80, 'nato-sam');
    }
    return { airfieldId: geom.id, name: geom.name, x: geom.x, y: geom.y, owner: 'nato', airheadStage: 'none', beaconMode, aircraft, props };
  }

  for (let i = 0; i < 4; i++) {
    addClearedProp(props, geom.runways, primary, 760 + i * 115, 255, 180, 'has-shelter');
  }

  if (isEvac) {
    // Stage 6 Evacuation: ramp largely cleared as jets escape west! Only 1 damaged/unserviceable TSR-2 + departing C-141B/VC10 + red strobes
    addClearedAircraft(aircraft, geom.runways, primary, 990, 210, 180, 'tsr2', 'nato', true);
    addClearedAircraft(aircraft, geom.runways, primary, 1680, -185, 270, 'c-141b', 'nato');
    addClearedAircraft(aircraft, geom.runways, primary, 1840, -210, 270, 'vc10-c1', 'nato');
    addClearedProp(props, geom.runways, primary, 650, -145, 0, 'alert-strobe', { color: 'red' }, 70);
    addClearedProp(props, geom.runways, primary, 1280, -145, 0, 'alert-strobe', { color: 'red' }, 70);
    addClearedProp(props, geom.runways, primary, 1180, 195, 90, 'fuel-truck');
    addClearedProp(props, geom.runways, primary, 520, 180, 270, 'nato-sam');
  } else {
    // RAF No. 617 Sqn TSR-2 dispersal line on the north ramp (scaled realistically to squadron airframes available)
    const sqAvail = c ? c.squadron.airframesAvailable : 14;
    const tsrCount = Math.max(2, Math.min(5, Math.round(sqAvail / 3)));
    for (let i = 0; i < tsrCount; i++) {
      addClearedAircraft(aircraft, geom.runways, primary, 760 + i * 115, 195, 180, 'tsr2', 'nato');
    }

    // QRA alert pair of RAF Lightnings (while any are left) close to the SW apron beside RWY 10. The F-15Cs
    // join them only once NATO relief has arrived. The E-3A and P-3C work from Greenland and are never parked here.
    const lightnings = Math.min(2, c?.natoAir?.['lightning-f6'].available ?? 2);
    for (let i = 0; i < lightnings; i++) {
      addClearedAircraft(aircraft, geom.runways, primary, 560 + i * 75, -165, 25, 'lightning-f6', 'nato');
    }
    if (c?.natoReliefArrived) {
      addClearedAircraft(aircraft, geom.runways, primary, 760, -170, 15, 'f-15c', 'nato');
      addClearedAircraft(aircraft, geom.runways, primary, 835, -170, 15, 'f-15c', 'nato');
    }

    // Military airlift ramp
    const haveType = (id: 'c-141b' | 'c-130h' | 'vc10-c1'): boolean => (c?.natoAir?.[id].available ?? 1) > 0;
    if (isHot || isVictory) {
      // Wartime airbridge: C-141B Starlifter, C-130H Hercules & RAF VC10 cargo flights unloading ordnance & troops
      if (haveType('c-141b')) addClearedAircraft(aircraft, geom.runways, primary, 1800, -205, 330, 'c-141b', 'nato');
      if (haveType('c-130h')) addClearedAircraft(aircraft, geom.runways, primary, 1950, -195, 330, 'c-130h', 'nato');
      if (haveType('vc10-c1')) addClearedAircraft(aircraft, geom.runways, primary, 1320, -215, 350, 'vc10-c1', 'nato');
    } else if (haveType('c-130h')) {
      // Peacetime: single routine MATS/RAF C-130H transport
      addClearedAircraft(aircraft, geom.runways, primary, 1800, -200, 335, 'c-130h', 'nato');
    }

    if (isCrisis) {
      // Crisis alert: CSAR Jolly Green Giant on the ramp
      addClearedAircraft(aircraft, geom.runways, primary, 1140, -175, 20, 'hh-3e', 'nato');
    }

    // Ground support vehicles & ordnance carts along the aprons
    addClearedProp(props, geom.runways, primary, 815, 160, 90, 'fuel-truck');
    addClearedProp(props, geom.runways, primary, 1045, 160, 90, 'fuel-truck');
    addClearedProp(props, geom.runways, primary, 1540, -165, 270, 'fuel-truck');

    if (isHot) {
      // High-tempo surge: rearming ordnance stacks, QRA amber/red scramble strobes, and NATO base air-defense pickets
      addClearedProp(props, geom.runways, primary, 700, 225, 0, 'ammo-stack');
      addClearedProp(props, geom.runways, primary, 1210, 225, 0, 'ammo-stack');
      const strobeCol = isCrisis ? 'red' : 'amber';
      addClearedProp(props, geom.runways, primary, 530, -138, 0, 'alert-strobe', { color: strobeCol }, 70);
      addClearedProp(props, geom.runways, primary, 860, -138, 0, 'alert-strobe', { color: strobeCol }, 70);
      addClearedProp(props, geom.runways, primary, 960, 145, 0, 'alert-strobe', { color: 'amber' }, 70);
      addClearedProp(props, geom.runways, primary, 420, 220, 60, 'nato-sam');
      addClearedProp(props, geom.runways, primary, 1860, 230, 80, 'nato-sam');
      if (c?.natoReliefArrived) {
        // Emergency NATO Marine airlift convoy staging out of Keflavík east toward Reykjavík
        for (let k = 0; k < 4; k++) {
          addClearedProp(props, geom.runways, primary, 1620 + k * 42, -280, 90, 'nato-vehicle');
        }
      }
    }
  }

  return {
    airfieldId: geom.id,
    name: geom.name,
    x: geom.x,
    y: geom.y,
    owner: 'nato',
    airheadStage: 'none',
    beaconMode,
    aircraft,
    props,
  };
}

/** Build a secondary NATO airfield (BIRK, BIAR, BIIS, BIEG, BIHN while NATO-held) or Soviet-captured airhead. */
function buildSecondaryAirfieldAtmosphere(
  geom: AirfieldGeometryRef,
  status: AirfieldStatus | undefined,
  c: CampaignState | null,
  skipSovietRampAircraft = false,
): AirbaseAtmosphere {
  const primary = geom.runways[0]!;
  const rw = runwayFrame(primary);
  const mid = rw.length * 0.5;
  const owner = status?.owner ?? 'nato';
  const stage: AirheadStage = status?.airheadStage ?? 'none';
  const aircraft: ParkedAircraftPlacement[] = [];
  const props: BasePropPlacement[] = [];
  const plan = new StandPlan(geom.stands ?? []);
  /** On a stand of the ramp where there is a free one, otherwise beside the runway. */
  const put = (id: string, faction: 'nato' | 'soviet', along: number, across: number, yaw: number, damaged = false): AirfieldStand | null => {
    const s = park(aircraft, plan, id, faction, { damaged });
    if (!s) addClearedAircraft(aircraft, geom.runways, primary, along, across, yaw, id, faction, damaged);
    return s;
  };

  if (owner === 'nato') {
    const isHot = Boolean(c?.hostilitiesOpen) && c?.status !== 'victory' && c?.status !== 'stalemate';
    addClearedProp(props, geom.runways, primary, mid - 120, -155, 0, 'beacon-tower');
    if (geom.id === 'BIRK' || geom.id === 'BIAR') {
      addClearedProp(props, geom.runways, primary, mid + 140, -175, 0, 'radar-tower');
      const s = put('c-130h', 'nato', mid - 40, -150, 90);
      put('hh-3e', 'nato', mid + 65, -145, 90);
      if (s) beside(props, s, 2, 26, 'fuel-truck', 180);
      else addClearedProp(props, geom.runways, primary, mid + 15, -185, 0, 'fuel-truck');
    } else {
      const s = put('hh-3e', 'nato', mid, -140, 90);
      if (s) beside(props, s, 0, 17, 'fuel-truck', 180);
      else addClearedProp(props, geom.runways, primary, mid + 50, -145, 0, 'fuel-truck');
    }
    if (isHot && geom.id === 'BIRK' && c?.natoReliefArrived) {
      addClearedProp(props, geom.runways, primary, mid - 220, 165, 90, 'nato-sam');
      addClearedProp(props, geom.runways, primary, mid - 160, 175, 90, 'nato-vehicle');
      addClearedProp(props, geom.runways, primary, mid - 110, 175, 90, 'nato-vehicle');
    }
    return {
      airfieldId: geom.id,
      name: geom.name,
      x: geom.x,
      y: geom.y,
      owner: 'nato',
      airheadStage: 'none',
      beaconMode: isHot ? 'wartime-surge' : 'peacetime',
      aircraft,
      props,
    };
  }

  // ---- SOVIET-CAPTURED AIRFIELD (staged realistically by airheadStage!) ----
  if (stage === 'cratered') {
    // Cratered runway: visible dark bomb craters along the strip, Soviet repair trucks, ruined aircraft, NO intact fighters!
    // The holes of the bombs that did it are there already if a flight dropped them (scars.ts).
    for (const frac of c?.scars?.some((s) => s.f === geom.id && s.t === 'crater') ? [] : [0.24, 0.44, 0.58, 0.76]) {
      const p = runwayLocalToWorld(primary, rw.length * frac, (frac - 0.5) * 10, 0);
      props.push({ kind: 'runway-crater', x: p.x, y: p.y, headingDeg: 0, scale: 1.15 });
    }
    addClearedProp(props, geom.runways, primary, mid - 80, -125, 45, 'repair-truck');
    addClearedProp(props, geom.runways, primary, mid + 110, 125, 225, 'repair-truck');
    if (!skipSovietRampAircraft) put('su-25', 'soviet', mid + 40, -155, 110, true);
    addClearedProp(props, geom.runways, primary, mid - 160, 155, 270, 'soviet-vehicle');
    return {
      airfieldId: geom.id,
      name: geom.name,
      x: geom.x,
      y: geom.y,
      owner: 'soviet',
      airheadStage: stage,
      beaconMode: 'cratered-blackout',
      aircraft,
      props,
    };
  }

  // Captured Reykjavík (BIRK) on Stage 6 Defeat: Soviet armour occupying the capital strip
  if (geom.id === 'BIRK') {
    for (let k = 0; k < 4; k++) {
      addClearedProp(props, geom.runways, primary, mid - 180 + k * 95, -145, 270, 'soviet-vehicle');
    }
    if (!skipSovietRampAircraft) put('mi-8', 'soviet', mid + 120, -170, 270);
    return {
      airfieldId: geom.id,
      name: geom.name,
      x: geom.x,
      y: geom.y,
      owner: 'soviet',
      airheadStage: stage,
      beaconMode: 'cratered-blackout',
      aircraft,
      props,
    };
  }

  // Operational Soviet airhead (seized -> supplying -> fighter-ops): earthen revetments, radar & support vehicles
  for (let k = 0; k < 3; k++) {
    addClearedProp(props, geom.runways, primary, mid - 180 + k * 110, 165, 180, 'revetment');
  }
  addClearedProp(props, geom.runways, primary, mid + 210, 175, 270, 'radar-tower');
  addClearedProp(props, geom.runways, primary, mid - 240, -155, 0, 'fuel-truck');
  addClearedProp(props, geom.runways, primary, mid + 240, -165, 0, 'ammo-stack');
  addClearedProp(props, geom.runways, primary, mid - 290, 145, 270, 'soviet-vehicle');

  // When live destructible ATO ramp aircraft are spawned as GroundTargets, skip cosmetic duplicates here
  if (!skipSovietRampAircraft) {
    if (stage === 'seized') {
      put('il-76md', 'soviet', mid - 60, -155, 250);
      put('an-12', 'soviet', mid + 95, -150, 240);
      put('mi-8', 'soviet', mid - 180, 145, 270);
    } else if (stage === 'supplying') {
      put('an-22', 'soviet', mid - 70, -165, 260);
      put('su-25', 'soviet', mid - 180, 145, 180);
      put('mig-23mld', 'soviet', mid - 70, 145, 180);
      put('mi-24v', 'soviet', mid + 40, 145, 180);
    } else {
      put('il-76md', 'soviet', mid - 90, -165, 260);
      put('su-27s', 'soviet', mid - 180, 145, 180);
      put(geom.id === 'BIAR' ? 'mig-31' : 'mig-29', 'soviet', mid - 70, 145, 180);
      put('su-25', 'soviet', mid + 40, 145, 180);
    }
  }

  return {
    airfieldId: geom.id,
    name: geom.name,
    x: geom.x,
    y: geom.y,
    owner: 'soviet',
    airheadStage: stage,
    beaconMode: 'soviet-active',
    aircraft,
    props,
  };
}

/** Build stage-accurate Ground War BattleZones for the current campaign snapshot. */
function buildCampaignBattleZones(c: CampaignState): BattleZone[] {
  const zones: BattleZone[] = [];

  // Stage 1 Peacetime (Weapons Hold): ZERO fires, ZERO tracers, ZERO explosions across Iceland!
  if (!c.hostilitiesOpen) return zones;

  // Stage 7 NATO Victory: fading aftermath smoke at former east-coast battle sites only
  if (c.status === 'victory' || c.status === 'stalemate') {
    for (const afId of ['BIEG', 'BIHN']) {
      const af = c.airfields.find((a) => a.id === afId);
      if (!af) continue;
      zones.push({
        id: `aftermath-${afId.toLowerCase()}`,
        kind: 'aftermath',
        x: af.x + 180,
        y: af.y - 120,
        radiusM: 600,
        smokeIntensity: 0.35,
        fireIntensity: 0,
        plumeHeightM: 180,
        visibleRangeM: 22_000,
        tracerRateHz: 0,
        twoSided: false,
        fireBearingRad: 0,
        artilleryRateHz: 0,
        flareRateHz: 0,
      });
    }
    return zones;
  }

  // Stage 6 Defeat (Evacuation West to Greenland): Reykjavík burning on the eastern horizon + Keflavík burn pits!
  if (c.status === 'defeat') {
    const birk = c.airfields.find((a) => a.id === 'BIRK') ?? { x: 32_536, y: 16_257 };
    const rvkOffsets: Array<[number, number, number]> = [
      [0, 0, 720],
      [-950, 780, 620],
      [1150, 520, 680],
      [620, -760, 540],
      [-480, -450, 590],
    ];
    rvkOffsets.forEach(([ox, oy, h], idx) => {
      zones.push({
        id: `burning-reykjavik-${idx + 1}`,
        kind: 'burning-city',
        x: birk.x + ox,
        y: birk.y + oy,
        radiusM: 320,
        smokeIntensity: 0.95,
        fireIntensity: 0.85,
        plumeHeightM: h,
        visibleRangeM: 75_000, // Clearly visible 32 km away from Keflavík runway!
        tracerRateHz: idx === 0 ? 0.55 : 0,
        twoSided: false,
        fireBearingRad: -Math.PI * 0.5,
        artilleryRateHz: idx === 0 ? 0.14 : 0,
        flareRateHz: 0,
      });
    });

    // Keflavík far-ramp classified burn pits & red evacuation flares (far clear of Runway 10/28 and 01/19!)
    const bikf = c.airfields.find((a) => a.id === 'BIKF') ?? { x: -886, y: 1 };
    zones.push({
      id: 'keflavik-evac-burn-pit',
      kind: 'evac-burn-pit',
      x: bikf.x - 420,
      y: bikf.y - 380,
      radiusM: 120,
      smokeIntensity: 0.65,
      fireIntensity: 0.55,
      plumeHeightM: 220,
      visibleRangeM: 28_000,
      tracerRateHz: 0,
      twoSided: false,
      fireBearingRad: 0,
      artilleryRateHz: 0,
      flareRateHz: 0.12,
    });
    return zones;
  }

  // ---- ACTIVE WARTIME CAMPAIGN (Stages 2–5) ----

  // 1. Keflavík QRA scramble flares during crisis stages (Phase 3–4 or front >= 60%)
  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  if (c.phase >= 3 || maxFront >= 60) {
    const bikf = c.airfields.find((a) => a.id === 'BIKF');
    if (bikf) {
      zones.push({
        id: 'keflavik-qra-alert',
        kind: 'qra-alert',
        x: bikf.x - 620,
        y: bikf.y - 260,
        radiusM: 160,
        smokeIntensity: 0,
        fireIntensity: 0,
        plumeHeightM: 0,
        visibleRangeM: 12_000,
        tracerRateHz: 0,
        twoSided: false,
        fireBearingRad: 0,
        artilleryRateHz: 0,
        flareRateHz: 0.08,
      });
    }
  }

  // 2. Soviet-captured airheads: cratered smoke/fires OR active seizure/staging haze
  for (const af of c.airfields) {
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered') {
      zones.push({
        id: `cratered-${af.id.toLowerCase()}`,
        kind: 'cratered-airhead',
        x: af.x,
        y: af.y,
        radiusM: 420,
        smokeIntensity: 0.9,
        fireIntensity: 0.7,
        plumeHeightM: 380,
        visibleRangeM: 42_000,
        tracerRateHz: 0,
        twoSided: false,
        fireBearingRad: 0,
        artilleryRateHz: 0,
        flareRateHz: 0,
      });
    } else if (af.airheadStage === 'seized') {
      zones.push({
        id: `seizure-${af.id.toLowerCase()}`,
        kind: 'airhead-seizure',
        x: af.x + 140,
        y: af.y - 110,
        radiusM: 520,
        smokeIntensity: 0.55,
        fireIntensity: 0.35,
        plumeHeightM: 210,
        visibleRangeM: 32_000,
        tracerRateHz: 0.45,
        twoSided: false,
        fireBearingRad: -Math.PI * 0.5,
        artilleryRateHz: 0.08,
        flareRateHz: 0.05,
      });
    }
  }

  // 3. Hornafjörður (BIHN) Landing Beachhead & Murmansk 152mm Naval Shore Bombardment
  const deso = c.taskForces.find((tf) => tf.id === 'tf-deso');
  const bihn = c.airfields.find((a) => a.id === 'BIHN');
  const murmanskAlive = Boolean(deso?.ships.some((s) => s.uid === 'okp-murmansk' && !s.destroyed));
  if (bihn && deso && deso.anchored) {
    if (murmanskAlive && deso.offloadWaves < 3) {
      zones.push({
        id: 'murmansk-shore-bombardment',
        kind: 'shore-bombardment',
        x: 358_000,
        y: 52_000,
        radiusM: 950,
        smokeIntensity: 0.5,
        fireIntensity: 0.4,
        plumeHeightM: 240,
        visibleRangeM: 38_000,
        tracerRateHz: 0.25,
        twoSided: false,
        fireBearingRad: -Math.PI * 0.65,
        artilleryRateHz: 0.28,
        flareRateHz: 0,
        requireUnitUid: 'okp-murmansk',
      });
    }
    if (deso.landed) {
      zones.push({
        id: 'bihn-beachhead',
        kind: 'beachhead',
        x: 355_904,
        y: 55_834,
        radiusM: 850,
        smokeIntensity: 0.6,
        fireIntensity: 0.35,
        plumeHeightM: 250,
        visibleRangeM: 36_000,
        tracerRateHz: 0.35,
        twoSided: false,
        fireBearingRad: -Math.PI * 0.55,
        artilleryRateHz: 0.12,
        flareRateHz: 0.04,
      });
    }
  }

  // 4. Active Route 1 Ground Frontlines — strictly faithful to NATO Ground Strength (0 vs. T+48h Marine Relief!)
  for (const front of c.fronts) {
    if (!front.active || front.progressPct <= 0) continue;
    const hasLiveColumn = c.formations.some(
      (fm) => fm.frontId === front.id && fm.kind === 'armour-column' && fm.units.some((u) => !u.destroyed),
    );
    if (!hasLiveColumn) continue;

    const p = frontPosition(front);
    const birk = c.airfields.find((a) => a.id === 'BIRK') ?? { x: 32_536, y: 16_257 };
    const toRvk = bearingRad(p.x, p.y, birk.x, birk.y);
    const natoFighting = front.natoStrength > 0 && isNatoInContactWithFront(c, front).inContact;

    zones.push({
      id: `front-${front.id}`,
      kind: natoFighting ? 'frontline-battle' : 'frontline-unopposed',
      x: p.x,
      y: p.y,
      radiusM: natoFighting ? 1200 : 750,
      smokeIntensity: natoFighting ? 0.78 : 0.42,
      fireIntensity: natoFighting ? 0.55 : 0.28,
      plumeHeightM: natoFighting ? 310 : 190,
      visibleRangeM: natoFighting ? 44_000 : 32_000,
      tracerRateHz: natoFighting ? 1.45 : 0.45,
      twoSided: natoFighting,
      fireBearingRad: toRvk,
      artilleryRateHz: natoFighting ? 0.32 : 0.14,
      flareRateHz: natoFighting ? 0.06 : 0.03,
    });
  }

  // 5. NATO Emergency Marine Defense Line east of Reykjavík once T+48h relief has landed
  if (c.natoReliefArrived) {
    zones.push({
      id: 'nato-hellisheidi-line',
      kind: 'nato-defense-line',
      x: 51_000,
      y: 9_500,
      radiusM: 650,
      smokeIntensity: 0.25,
      fireIntensity: 0.12,
      plumeHeightM: 120,
      visibleRangeM: 25_000,
      tracerRateHz: 0,
      twoSided: false,
      fireBearingRad: Math.PI * 0.5,
      artilleryRateHz: 0,
      flareRateHz: 0.05,
    });
  }

  return zones;
}

const MAJOR_AIRFIELD_IDS = new Set(['BIKF', 'BIRK', 'BIAR', 'BIIS', 'BIEG', 'BIHN']);

/**
 * Build the complete stage-appropriate CampaignAtmospherePlan for any Operation Northern Watch state.
 */
export function buildCampaignAtmospherePlan(
  c: CampaignState,
  airfieldGeoms: ReadonlyArray<AirfieldGeometryRef>,
  opts?: { skipSovietRampAircraft?: boolean },
): CampaignAtmospherePlan {
  const airbases: AirbaseAtmosphere[] = [];
  for (const geom of airfieldGeoms) {
    if (!MAJOR_AIRFIELD_IDS.has(geom.id) || geom.runways.length === 0) continue;
    if (geom.id === 'BIKF') {
      airbases.push(buildKeflavikAtmosphere(geom, c));
    } else {
      const status = c.airfields.find((a) => a.id === geom.id);
      airbases.push(buildSecondaryAirfieldAtmosphere(geom, status, c, opts?.skipSovietRampAircraft));
    }
  }
  return {
    hostilitiesOpen: c.hostilitiesOpen,
    airbases,
    battleZones: buildCampaignBattleZones(c),
    routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE },
  };
}

/**
 * Build a calm 1986 Cold War peacetime base-life plan for Quick Start / Free Flight (no fires or tracers).
 */
export function buildFreeFlightAtmospherePlan(
  airfieldGeoms: ReadonlyArray<AirfieldGeometryRef>,
): CampaignAtmospherePlan {
  const airbases: AirbaseAtmosphere[] = [];
  for (const geom of airfieldGeoms) {
    if (!MAJOR_AIRFIELD_IDS.has(geom.id) || geom.runways.length === 0) continue;
    if (geom.id === 'BIKF') {
      airbases.push(buildKeflavikAtmosphere(geom, null));
    } else {
      airbases.push(buildSecondaryAirfieldAtmosphere(geom, undefined, null));
    }
  }
  return {
    hostilitiesOpen: false,
    airbases,
    battleZones: [],
    routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE },
  };
}

/** Takes trucks, masts and earth banks away from where a real aircraft is parked. */
export function clearRoundParked(plan: CampaignAtmospherePlan, parked: ReadonlyArray<{ x: number; y: number; half: number }>): void {
  for (const base of plan.airbases) {
    base.props = base.props.filter((p) => p.kind === 'runway-crater' || !parked.some((a) => Math.hypot(a.x - p.x, a.y - p.y) < a.half + 9));
  }
}

const OFF_PAVING: ReadonlySet<BasePropPlacement['kind']> = new Set(['radar-tower', 'beacon-tower', 'has-shelter', 'revetment', 'nato-sam']);

/** Moves masts, launchers and earth banks that would stand on a ramp or taxiway to the nearest open ground (`isOpen`); drops those that find none within 400 m. */
export function keepPavingClear(plan: CampaignAtmospherePlan, airfieldGeoms: ReadonlyArray<AirfieldGeometryRef>, isOpen: (x: number, y: number) => boolean): void {
  for (const base of plan.airbases) {
    const runways = airfieldGeoms.find((g) => g.id === base.airfieldId)?.runways ?? [];
    base.props = base.props.flatMap((p) => {
      if (!OFF_PAVING.has(p.kind) || isOpen(p.x, p.y)) return [p];
      for (let r = 15; r <= 400; r += 15) {
        for (let k = 0; k < 16; k++) {
          const x = p.x + r * Math.sin((k * Math.PI) / 8);
          const y = p.y + r * Math.cos((k * Math.PI) / 8);
          if (isOpen(x, y) && isClearOfAirfieldRunways(runways, x, y, 90)) return [{ ...p, x, y }];
        }
      }
      return [];
    });
  }
}
