import { describe, expect, it } from 'vitest';
import { createCampaignAtStage, friendlyNatoAirfields, generateMissions } from '../src/campaign/engine';
import { evaluateMissionFuel } from '../src/campaign/fuelPlan';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  buildDefaultMissionRoute, insertWaypointAt, moveWaypoint, removeWaypoint,
  setRecoveryAirfield, setWaypointAltitude, summarizeRouteLegs,
} from '../src/mission/routePlan';
import { buildWaypointRoute } from '../src/mission/waypoints';
import {
  DEFAULT_VIEWPORT, canvasToWorld, fitViewportToWaypoints, worldToCanvas, zoomViewport,
} from '../src/ui/theaterMap';

describe('Interactive Mission Briefing Waypoint Planner & Tactical Map', () => {
  const weapons = weaponLibrary();
  const tsr2 = aircraftById('tsr2');
  const bikf = airfieldById('BIKF')!;
  const cmp = createCampaignAtStage('stage-2-hot-bieg', 'normal', 42);
  const missions = generateMissions(cmp);
  const strikeMission = missions.find((m) => m.kind === 'ANTI-SHIP') ?? missions[0]!;

  it('builds editable default and flank route presets with movable steerpoints & IP and locked departure/target', () => {
    const defRoute = buildDefaultMissionRoute(strikeMission, bikf, 'default');
    const directRoute = buildDefaultMissionRoute(strikeMission, bikf, 'direct');
    const northRoute = buildDefaultMissionRoute(strikeMission, bikf, 'north-flank');
    const southRoute = buildDefaultMissionRoute(strikeMission, bikf, 'south-coast');

    expect(defRoute[0]!.kind).toBe('home');
    expect(defRoute[0]!.movable).toBe(false);
    expect(defRoute.some((w) => w.kind === 'ip' && w.movable)).toBe(true);
    expect(defRoute.some((w) => w.kind === 'target' && !w.movable)).toBe(true);
    expect(defRoute[defRoute.length - 1]!.kind).toBe('rtb');

    const defSum = summarizeRouteLegs(defRoute);
    const directSum = summarizeRouteLegs(directRoute);
    const northSum = summarizeRouteLegs(northRoute);
    const southSum = summarizeRouteLegs(southRoute);

    expect(directSum.totalNm).toBeLessThanOrEqual(defSum.totalNm);
    expect(northSum.outboundNm).toBeGreaterThan(directSum.outboundNm);
    expect(southSum.lowLevelOutboundNm).toBeGreaterThan(directSum.lowLevelOutboundNm);
  });

  it('moves, inserts, re-altitudes, switches recovery airfield, and deletes custom waypoints cleanly', () => {
    let route = buildDefaultMissionRoute(strikeMission, bikf, 'direct');
    const ip = route.find((w) => w.kind === 'ip')!;
    const origIpX = ip.x;

    // Drag IP 30 km north-west to change attack axis
    route = moveWaypoint(route, ip.id, ip.x - 15_000, ip.y + 30_000);
    expect(route.find((w) => w.kind === 'ip')!.x).toBe(Math.round(origIpX - 15_000));

    // Locked departure & target refuse to move
    route = moveWaypoint(route, 'dep', 99999, 99999);
    expect(route[0]!.x).toBe(bikf.x);

    // Insert a custom steerpoint near the outbound midpoint
    const midX = (bikf.x + strikeMission.ipX) * 0.5;
    const midY = (bikf.y + strikeMission.ipY) * 0.5 + 40_000;
    const ins = insertWaypointAt(route, midX, midY, 15000);
    expect(ins.insertedId).not.toBeNull();
    route = ins.waypoints;
    expect(route.some((w) => w.id === ins.insertedId && w.movable && w.removable)).toBe(true);

    // Change custom steerpoint to 200 ft TFR low-level
    route = setWaypointAltitude(route, ins.insertedId!, 200);
    expect(route.find((w) => w.id === ins.insertedId)!.altitudeFt).toBe(200);

    // Switch RTB recovery to Akureyri (BIAR)
    const biar = airfieldById('BIAR')!;
    route = setRecoveryAirfield(route, biar);
    expect(route[route.length - 1]!.airfieldId).toBe('BIAR');
    expect(route[route.length - 1]!.x).toBe(biar.x);

    // Remove the custom steerpoint
    route = removeWaypoint(route, ins.insertedId!);
    expect(route.some((w) => w.id === ins.insertedId)).toBe(false);
  });

  it('recalculates unrefueled fuel burn live when waypoints dogleg, drop low-level, or divert to a closer recovery base', () => {
    const friendly = friendlyNatoAirfields(cmp);
    const baseReq = {
      kind: strikeMission.kind,
      homeX: bikf.x,
      homeY: bikf.y,
      ipX: strikeMission.ipX,
      ipY: strikeMission.ipY,
      targetX: strikeMission.targetX,
      targetY: strikeMission.targetY,
      transitAltFt: strikeMission.transitAltFt,
    };

    const directRoute = buildDefaultMissionRoute(strikeMission, bikf, 'direct');
    const northRoute = buildDefaultMissionRoute(strikeMission, bikf, 'north-flank');
    const southLowRoute = buildDefaultMissionRoute(strikeMission, bikf, 'south-coast');

    const directFuel = evaluateMissionFuel(tsr2, 'maritime-strike', weapons, { ...baseReq, routeWaypoints: directRoute }, friendly);
    const northFuel = evaluateMissionFuel(tsr2, 'maritime-strike', weapons, { ...baseReq, routeWaypoints: northRoute }, friendly);
    const southFuel = evaluateMissionFuel(tsr2, 'maritime-strike', weapons, { ...baseReq, routeWaypoints: southLowRoute }, friendly);

    expect(northFuel.totalDistNm).toBeGreaterThan(directFuel.totalDistNm);
    expect(northFuel.requiredFuelKg).toBeGreaterThan(directFuel.requiredFuelKg);
    expect(southFuel.outboundFuelKg).toBeGreaterThan(directFuel.outboundFuelKg);

    // Recovering at Akureyri (BIAR, closer to east coast) reduces return fuel burn vs returning all the way to BIKF
    const biar = airfieldById('BIAR')!;
    const divertRoute = setRecoveryAirfield(directRoute, biar);
    const divertFuel = evaluateMissionFuel(tsr2, 'maritime-strike', weapons, { ...baseReq, routeWaypoints: divertRoute }, friendly);
    expect(divertFuel.returnFuelKg).toBeLessThan(directFuel.returnFuelKg);
  });

  it('wires custom briefing waypoints directly into live in-flight waypoint navigation while tracking moving targets', () => {
    const custom = buildDefaultMissionRoute(strikeMission, bikf, 'north-flank');
    const byId = new Map(groundContent().types.map((t) => [t.id, t]));
    const liveShip = {
      uid: 'kpug-kiev',
      type: byId.get('ship-kiev')!,
      pos: { x: strikeMission.targetX + 4200, y: strikeMission.targetY - 1500, z: 0 },
      headingRad: 0,
      damage: 0,
      destroyed: false,
    };

    const inFlightRoute = buildWaypointRoute({
      playerPos: { x: bikf.x, y: bikf.y, z: 500 },
      homeAirfield: bikf,
      groundAt: () => 0,
      mission: strikeMission,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: [liveShip],
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: true,
      rangeEnabled: false,
      customWaypoints: custom,
    });

    // Contains WP 1 (North Flank), IP, TGT (live ship pos!), EGR, RTB, and 2ND (secondary target)
    expect(inFlightRoute.map((w) => w.code)).toEqual(['WP 1', 'IP', 'TGT', 'EGR', 'RTB', '2ND']);
    const wp1 = inFlightRoute.find((w) => w.code === 'WP 1')!;
    const customWp1 = custom.find((w) => w.kind === 'steer')!;
    expect(wp1.pos.x).toBe(customWp1.x);
    expect(wp1.pos.y).toBe(customWp1.y);
    const tgt = inFlightRoute.find((w) => w.code === 'TGT')!;
    expect(tgt.pos.x).toBe(liveShip.pos.x);
    expect(tgt.pos.y).toBe(liveShip.pos.y);
  });

  it('projects world <-> canvas coordinates accurately across zoomed and fitted viewports', () => {
    const W = 1080;
    const H = 500;
    const aspect = W / H;
    const fitted = fitViewportToWaypoints(buildDefaultMissionRoute(strikeMission, bikf, 'default'), aspect);
    const zoomed = zoomViewport(fitted, 0.5, 250_000, 120_000, aspect);
    expect(zoomed.xMax - zoomed.xMin).toBeLessThan(DEFAULT_VIEWPORT.xMax - DEFAULT_VIEWPORT.xMin);

    const p = worldToCanvas(250_000, 120_000, zoomed, W, H);
    const back = canvasToWorld(p.px, p.py, zoomed, W, H);
    expect(back.x).toBeCloseTo(250_000, 1);
    expect(back.y).toBeCloseTo(120_000, 1);
  });
});
