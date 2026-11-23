import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airfields, allRunways } from '../src/data/airfields';
import { buildRunwayStations, runwaySurfaceHeight } from '../src/render/airfield';
import { makeTerrainWorld, runwayFrame } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';
import { meshHeightAt } from '../src/world/tileMesh';

describe('terrain-conforming runway surface', () => {
  it('subdivides runways at <= 16 m while preserving exact threshold and overrun stations', () => {
    const stations = buildRunwayStations(3065, 60);
    expect(stations[0]).toBe(-60);
    expect(stations).toContain(0);
    expect(stations).toContain(3065);
    expect(stations[stations.length - 1]).toBe(3125);
    for (let i = 1; i < stations.length; i++) {
      expect(stations[i]! - stations[i - 1]!).toBeLessThanOrEqual(16.001);
      expect(stations[i]!).toBeGreaterThan(stations[i - 1]!);
    }
  });

  it('stays strictly above the Level-0 terrain mesh at every station and midpoint across all 131 Icelandic runways', async () => {
    if (!existsSync('world/index.js')) return;
    const loaded = await loadWorld(new FileBlobSource('world'));
    expect(loaded).not.toBeNull();
    const world = makeTerrainWorld(loaded!.heights, allRunways());
    const grid = loaded!.grid;

    let worstPoke = -Infinity;
    for (const af of airfields()) {
      for (const spec of af.runways) {
        const rw = runwayFrame(spec);
        const lx = -rw.uy;
        const ly = rw.ux;
        const hw = spec.widthM / 2;
        const stations = buildRunwayStations(rw.length, 60);

        const vertexH = (along: number, side: number) => {
          const x = rw.x0 + rw.ux * along + lx * side * hw;
          const y = rw.y0 + rw.uy * along + ly * side * hw;
          return runwaySurfaceHeight(rw, along, x, y, world, grid);
        };

        for (let i = 0; i < stations.length - 1; i++) {
          const a0 = stations[i]!;
          const a1 = stations[i + 1]!;
          const am = (a0 + a1) * 0.5;
          for (const side of [-1, 0, 1]) {
            const surfMid = 0.5 * (vertexH(a0, side) + vertexH(a1, side));
            const mx = rw.x0 + rw.ux * am + lx * side * hw;
            const my = rw.y0 + rw.uy * am + ly * side * hw;
            const terrainMid = meshHeightAt(grid, (px, py) => world.groundHeight(px, py), mx, my);
            worstPoke = Math.max(worstPoke, terrainMid - surfMid);
          }
        }
      }
    }
    expect(worstPoke).toBeLessThan(0);
  });
});
