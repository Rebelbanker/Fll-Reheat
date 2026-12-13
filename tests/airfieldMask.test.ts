import { describe, expect, it } from 'vitest';
import { airfieldById } from '../src/data/airfields';
import { runwayFrame } from '../src/sim';
import { buildAirfieldSurfaceMask, MOWN_VERGE_WIDTH_M } from '../src/world/airfieldMask';

describe('airfield surface & pavement mask', () => {
  const bikf = airfieldById('BIKF')!;
  const mask = buildAirfieldSurfaceMask([bikf], 'BIKF', false);
  const rw = runwayFrame(bikf.runways[0]!);
  const lx = -rw.uy;
  const ly = rw.ux;

  it('marks active runway centerline and tarmac shoulders as paved', () => {
    const midX = rw.x0 + rw.ux * (rw.length * 0.5);
    const midY = rw.y0 + rw.uy * (rw.length * 0.5);
    expect(mask.sampleZone(midX, midY).zone).toBe('paved');
    expect(mask.isClearedForObstacles(midX, midY)).toBe(true);

    // Threshold overrun blast pad
    expect(mask.sampleZone(rw.x0 - rw.ux * 30, rw.y0 - rw.uy * 30).zone).toBe('paved');
  });

  it('provides a mown graded grass verge immediately outside the runway shoulder', () => {
    const midX = rw.x0 + rw.ux * (rw.length * 0.5);
    const midY = rw.y0 + rw.uy * (rw.length * 0.5);
    const edgeOffset = rw.spec.widthM * 0.5 + 15;
    const verge = mask.sampleZone(midX + lx * edgeOffset, midY + ly * edgeOffset);
    expect(verge.zone).toBe('mown');
    expect(verge.distToPavedM).toBeCloseTo(10, 1); // 15 - 5m shoulder
    expect(mask.isClearedForObstacles(midX + lx * edgeOffset, midY + ly * edgeOffset)).toBe(true);
  });

  it('masks Keflavik HAS QRA dispersal aprons as paved', () => {
    // Shelter 1 center: along = 360 + 74 = 434, across = 275 (keflavikBase.ts)
    const hasX = rw.x0 + rw.ux * 434 + lx * 275;
    const hasY = rw.y0 + rw.uy * 434 + ly * 275;
    expect(mask.sampleZone(hasX, hasY).zone).toBe('paved');
  });

  it('transitions to wild tundra outside the graded verge instead of a 2.5 km blanket blackout', () => {
    const midX = rw.x0 + rw.ux * (rw.length * 0.5);
    const midY = rw.y0 + rw.uy * (rw.length * 0.5);
    // Just 120 m off the north-east runway shoulder should already be wild tundra!
    const offset = rw.spec.widthM * 0.5 + 5 + MOWN_VERGE_WIDTH_M + 35;
    const sample = mask.sampleZone(midX - lx * offset, midY - ly * offset);
    expect(sample.zone).toBe('wild');
    expect(mask.isClearedForObstacles(midX - lx * offset, midY - ly * offset)).toBe(false);

    // Distant coordinate fast-rejects cleanly
    expect(mask.sampleZone(bikf.x + 25000, bikf.y - 18000).zone).toBe('wild');
  });
});
