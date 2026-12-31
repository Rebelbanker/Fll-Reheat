import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { airfields, allRunways } from '../src/data/airfields';
import { buildRunwayStations, runwaySurfaceHeight } from '../src/render/airfield';
import { makeTerrainWorld, runwayFrame } from '../src/sim';
import { spinUp, tyreSmokeAmount, wheelThrow, type RollingSurface } from '../src/sim/airEffects';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';
import { meshHeightAt } from '../src/world/tileMesh';

describe('terrain-conforming runway surface', () => {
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

describe('what wheels throw up', () => {
  it('is smoke at touchdown only, and spray, slush or snow by the weather while rolling fast', () => {
    const smoke = (spin: number) => tyreSmokeAmount(75 - spin, 1.5);
    let spin = 0;
    expect(smoke(spin)).toBeGreaterThan(0.5);
    for (let i = 0; i < 100; i++) spin = spinUp(spin, 75, true, 0.01);
    expect(smoke(spin)).toBe(0);
    const dry: RollingSurface = { kind: 'asphalt', wet: 0, frozen: false, slushy: false, heightM: 40, snowlineM: 68 };
    expect(wheelThrow(75, dry)).toBeNull();
    expect(wheelThrow(75, { ...dry, wet: 0.8 })?.kind).toBe('spray');
    expect(wheelThrow(75, { ...dry, wet: 0.8, slushy: true })?.kind).toBe('slush');
    expect(wheelThrow(75, { ...dry, wet: 0.8, frozen: true })?.kind).toBe('snow');
    expect(wheelThrow(75, { ...dry, kind: 'grass' })?.kind).toBe('dust');
    expect(wheelThrow(6, { ...dry, wet: 0.8 })).toBeNull();
  });
});
