import { describe, expect, it } from 'vitest';
import { FogOfWarTracker, isPointInRadarCone, type FogContactInput } from '../src/mission/fogOfWar';
import {
  DEFAULT_VIEWPORT,
  THEATER_BOUNDS,
  centerViewportOn,
  clampViewport,
  panViewportByPixels,
  zoomViewport,
} from '../src/ui/theaterMap';

describe('Tactical Fog of War & Sensor Memory (fogOfWar.ts)', () => {
  it('gates radar cone detection accurately by range and azimuth including North wraparound', () => {
    const coneNorth = { x: 0, y: 0, headingRad: 0, halfAngleRad: (58 * Math.PI) / 180, rangeM: 120_000 };
    expect(isPointInRadarCone(10_000, 80_000, coneNorth)).toBe(true);
    expect(isPointInRadarCone(-10_000, 80_000, coneNorth)).toBe(true); // wraparound left of 000°
    expect(isPointInRadarCone(0, -40_000, coneNorth)).toBe(false); // behind jet
    expect(isPointInRadarCone(0, 140_000, coneNorth)).toBe(false); // beyond range
  });

  it('hides distant unspotted hostiles under fog, reveals them on radar, and preserves fading LKP ghosts', () => {
    const fog = new FogOfWarTracker();
    const kirov: FogContactInput = {
      id: 'ship-kirov-1',
      kind: 'ship',
      name: 'CGN Kirov',
      x: 520_000,
      y: 60_000,
      team: 'red',
      samRangeM: 68_000,
    };
    const baseInput = {
      simTimeS: 10,
      playerX: 430_000,
      playerY: 60_000,
      playerHeadingRad: -Math.PI / 2, // pointing West, away from Kirov
      playerRadarRangeM: 120_000,
      playerRadarMode: 'SEA',
      radarContactIds: new Set<string>(),
      rwrThreatIds: new Set<string>(),
      friendlyAircraft: [],
      friendlyAirfields: [{ id: 'BIKF', x: 0, y: 0 }],
      activeGciIds: new Set<string>(),
      contacts: [kirov],
    };

    // 1. Pointing away: Kirov is hidden under Fog of War
    const s1 = fog.update(baseInput);
    expect(s1.liveHostileCount).toBe(0);
    expect(s1.hiddenHostileCount).toBe(1);
    expect(s1.visibleContacts).toHaveLength(0);

    // 2. Turn nose East toward Kirov with SEA radar active -> LIVE detection
    const s2 = fog.update({ ...baseInput, simTimeS: 20, playerHeadingRad: Math.PI / 2 });
    expect(s2.liveHostileCount).toBe(1);
    expect(s2.visibleContacts[0]!.visibility).toBe('live');
    expect(s2.visibleContacts[0]!.source).toBe('radar');

    // 3. Turn radar OFF and wait 40s -> frozen at Last Known Position (LKP) ghost
    const s3 = fog.update({ ...baseInput, simTimeS: 60, playerRadarMode: 'OFF', playerRadarRangeM: 0 });
    expect(s3.liveHostileCount).toBe(0);
    expect(s3.lkpHostileCount).toBe(1);
    expect(s3.visibleContacts[0]!.visibility).toBe('lkp');
    expect(s3.visibleContacts[0]!.ageS).toBe(40);
    expect(s3.visibleContacts[0]!.alpha).toBeLessThan(1);
    expect(s3.visibleContacts[0]!.alpha).toBeGreaterThan(0.2);

    // 4. After LKP surface timeout (>420s), stale ghost clears back into fog
    const s4 = fog.update({ ...baseInput, simTimeS: 500, playerRadarMode: 'OFF', playerRadarRangeM: 0 });
    expect(s4.lkpHostileCount).toBe(0);
    expect(s4.hiddenHostileCount).toBe(1);
  });

  it('reveals RWR emitters inside fog, AWACS long-range air picture, and explored flight corridors', () => {
    const fog = new FogOfWarTracker();
    const sa10: FogContactInput = { id: 'sam-1', kind: 'sam', name: 'SA-10 Grumble', x: 600_000, y: 80_000, team: 'red', samRangeM: 68_000 };
    const bear: FogContactInput = { id: 'air-bear', kind: 'air', name: 'Tu-95RTs Bear', x: 350_000, y: 120_000, team: 'red' };

    // Fly over (500 km, -100 km) first — well outside AWACS 230 km radius — to stamp an explored corridor
    fog.update({
      simTimeS: 10,
      playerX: 500_000,
      playerY: -100_000,
      playerHeadingRad: Math.PI / 2,
      playerRadarRangeM: 0,
      playerRadarMode: 'OFF',
      radarContactIds: new Set(),
      rwrThreatIds: new Set(),
      friendlyAircraft: [],
      friendlyAirfields: [],
      activeGciIds: new Set(),
      contacts: [],
    });

    // Move to (320 km, 10 km); AWACS at (250 km, 120 km) spots Bear, RWR detects SA-10 deep inside fog
    const snap = fog.update({
      simTimeS: 30,
      playerX: 320_000,
      playerY: 10_000,
      playerHeadingRad: Math.PI / 2,
      playerRadarRangeM: 0,
      playerRadarMode: 'OFF',
      radarContactIds: new Set(),
      rwrThreatIds: new Set(['sam-1']),
      friendlyAircraft: [{ id: 'awacs-1', name: 'MAGIC 01 E-3A', x: 250_000, y: 120_000, isAwacs: true }],
      friendlyAirfields: [],
      activeGciIds: new Set(),
      contacts: [sa10, bear],
    });

    expect(snap.liveHostileCount).toBe(2);
    const samVis = snap.visibleContacts.find((c) => c.id === 'sam-1')!;
    const bearVis = snap.visibleContacts.find((c) => c.id === 'air-bear')!;
    expect(samVis.source).toBe('rwr');
    expect(bearVis.source).toBe('gci');

    // Verify 3-tier point classification: live vs previously explored outside AWACS vs deep fog
    expect(fog.classifyPoint(320_000, 10_000, snap.circles, snap.radarCone)).toBe('live');
    expect(fog.classifyPoint(500_000, -100_000, snap.circles, snap.radarCone)).toBe('explored');
    expect(fog.classifyPoint(820_000, 350_000, snap.circles, snap.radarCone)).toBe('fog');
  });
});

describe('TheaterMap pan, zoom & centering viewport math (theaterMap.ts)', () => {
  const ASPECT = 1020 / 520;

  it('zooms tightly down to 60 km tactical scale while clamping cleanly inside theater bounds', () => {
    let vp = { ...DEFAULT_VIEWPORT };
    for (let i = 0; i < 12; i++) {
      vp = zoomViewport(vp, 0.7, 250_000, 80_000, ASPECT);
    }
    expect(vp.xMax - vp.xMin).toBeCloseTo(60_000, -1);
    expect(vp.xMin).toBeGreaterThanOrEqual(THEATER_BOUNDS.xMin);
    expect(vp.xMax).toBeLessThanOrEqual(THEATER_BOUNDS.xMax);
    expect(vp.yMin).toBeGreaterThanOrEqual(THEATER_BOUNDS.yMin);
    expect(vp.yMax).toBeLessThanOrEqual(THEATER_BOUNDS.yMax);
  });

  it('pans smoothly by pixel drag and re-centers on jet coordinates without changing zoom width', () => {
    const zoomed = zoomViewport(DEFAULT_VIEWPORT, 0.35, 100_000, 50_000, ASPECT);
    const w0 = zoomed.xMax - zoomed.xMin;

    // Drag pointer right (+100 px) -> viewport shifts West (lower xMin)
    const panned = panViewportByPixels(zoomed, 100, 0, 1020, 520, ASPECT);
    expect(panned.xMin).toBeLessThan(zoomed.xMin);
    expect(panned.xMax - panned.xMin).toBeCloseTo(w0, 0);

    // Center on Keflavik (0, 0)
    const centered = centerViewportOn(zoomed, 0, 0, ASPECT);
    expect(centered.xMax - centered.xMin).toBeCloseTo(w0, 0);
    expect(clampViewport(centered, ASPECT)).toEqual(centered);
  });
});
