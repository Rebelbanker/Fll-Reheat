import { describe, expect, it } from 'vitest';
import { Box3, Mesh } from 'three';
import { groundContent } from '../src/data/ground';
import { makeDetailedShipMesh } from '../src/render/models/shipMeshes';
import {
  KELVIN_TAN, buildBowWaveGeometry, buildShipWaterInteraction, shipUnderwaySpeedMs, updateShipWakes,
} from '../src/render/shipWake';

const ALL_SHIPS = groundContent().types.filter((t) => t.kind === 'ship');

describe('ship underway water interaction (Kelvin V-wake + 3D bow waves)', () => {
  it('covers every Soviet Northern Fleet ship class with hull + wake separation', () => {
    expect(ALL_SHIPS.length).toBeGreaterThanOrEqual(14);
    for (const ship of ALL_SHIPS) {
      const mesh = makeDetailedShipMesh(ship);
      expect(mesh, ship.id).not.toBeNull();
      const hull = mesh!.getObjectByName('ship-hull');
      const wake = mesh!.getObjectByName('ship-wake');
      expect(hull, `${ship.id} hull`).toBeTruthy();
      expect(wake, `${ship.id} wake`).toBeTruthy();
      expect(wake!.userData.isWake).toBe(true);
      expect(shipUnderwaySpeedMs(ship.id)).toBeGreaterThan(7);
    }
  });

  it('sweeps 3D bow wave ribbons strictly ASTERN (+z) and OUTWARD (|x|) from the bow stem (-L/2)', () => {
    const L = 210;
    const W = 22;
    for (const side of [-1, 1] as const) {
      const geo = buildBowWaveGeometry(L, W, 2.4, side);
      const pos = geo.getAttribute('position');
      const uv = geo.getAttribute('uv');
      const rows = 6; // segV + 1
      const cols = pos.count / rows;
      expect(cols).toBeGreaterThan(10);

      // Check waterline (iv = 0) and crest (iv = rows - 1) sweep strictly astern (+z) and outward (side * x > 0)
      for (const iv of [0, rows - 1]) {
        let prevZ = -Infinity;
        let prevAbsX = -Infinity;
        for (let iu = 0; iu < cols; iu++) {
          const idx = iu * rows + iv;
          const x = pos.getX(idx);
          const y = pos.getY(idx);
          const z = pos.getZ(idx);
          const u = uv.getX(idx);
          // Every vertex lies on its own side (starboard > 0, port < 0) and above waterline
          expect(Math.sign(x)).toBe(side);
          expect(y).toBeGreaterThan(0);
          // Strictly advancing ASTERN (+z) as u goes 0 -> 1 (proves bow wave is NEVER backward)
          expect(z).toBeGreaterThan(prevZ);
          // Strictly flaring OUTWARD (|x| increasing) as u goes 0 -> 1
          expect(Math.abs(x)).toBeGreaterThan(prevAbsX);
          if (iu === 0 && iv === 0) {
            expect(u).toBeCloseTo(0, 5);
            // Starts right at the bow stem (-L/2)
            expect(z).toBeLessThan(-L * 0.49);
            expect(z).toBeGreaterThan(-L * 0.55);
          }
          if (iu === cols - 1) {
            expect(u).toBeCloseTo(1, 5);
            // Ends aft of bow stem along the bow shoulder
            expect(z).toBeGreaterThan(-L * 0.25);
          }
          prevZ = z;
          prevAbsX = Math.abs(x);
        }
      }
    }
  });

  it('extends the Kelvin V-wake far astern (+z) and wide enough for the 19.47° Kelvin angle', () => {
    const L = 252; // Kirov
    const W = 28.5;
    const wakeGroup = buildShipWaterInteraction('ship-kirov', L, W, 8.5);
    const meshes: Mesh[] = [];
    wakeGroup.traverse((o) => { if ((o as Mesh).isMesh) meshes.push(o as Mesh); });
    // 1 flat Kelvin wake + 2 curved 3D bow-wave ribbons
    expect(meshes.length).toBe(3);
    for (const m of meshes) expect(m.userData.isWake).toBe(true);

    const wakeBox = new Box3().setFromObject(meshes[0]!);
    // Spans from slightly ahead of bow (-L/2) to > 5 ship lengths astern (+5 L)
    expect(wakeBox.min.z).toBeLessThan(-L * 0.5);
    expect(wakeBox.max.z).toBeGreaterThan(L * 5.0);
    // Half-width exceeds the 19.47° Kelvin cusp at 5.5 ship lengths astern
    expect(wakeBox.max.x).toBeGreaterThan(KELVIN_TAN * L * 5.5);
    expect(wakeBox.min.x).toBeLessThan(-KELVIN_TAN * L * 5.5);
  });

  it('shares live time uniform across wake & bow TSL shaders so updateShipWakes() drives animation', async () => {
    const { uWakeTime } = await import('../src/render/shipWake');
    const w1 = buildShipWaterInteraction('ship-kirov', 252, 28.5, 8.5);
    const w2 = buildShipWaterInteraction('ship-krivak', 123, 14.2, 7.0);
    updateShipWakes(42.5);
    expect(uWakeTime.value).toBeCloseTo(42.5, 5);
    for (const group of [w1, w2]) {
      group.traverse((o) => {
        if ((o as Mesh).isMesh) {
          const mat = (o as Mesh).material as { colorNode?: unknown; opacityNode?: unknown };
          expect(mat.colorNode).toBeDefined();
          expect(mat.opacityNode).toBeDefined();
        }
      });
    }
  });
});
