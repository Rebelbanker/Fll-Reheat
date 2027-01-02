import { PerspectiveCamera, Vector3, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { AirFires } from '../src/render/airFires';
import { SmokeWind } from '../src/render/smokeWind';

const make = (): AirFires => new (AirFires as unknown as new (p: unknown, w: SmokeWind) => AirFires)(null, new SmokeWind(() => ({ x: 5, y: 0 })));
const camera = new PerspectiveCamera(50, 1.5, 0.5, 50_000);
camera.position.set(0, 1000, 300);
const reach = (f: AirFires, mesh: number): number => {
  const m = f.group.children[mesh] as Mesh, p = m.geometry.getAttribute('position').array, i = m.geometry.index!.array;
  let lo = Infinity, hi = -Infinity;
  for (let n = 0; n < m.geometry.drawRange.count; n++) { const x = p[i[n]! * 3]!; expect(Number.isFinite(x)).toBe(true); lo = Math.min(lo, x); hi = Math.max(hi, x); }
  return hi - lo;
};
const fly = (kind: 'engine' | 'wreck', speed: number): AirFires => {
  const f = make();
  for (let t = 0; t < 4; t += 1 / 60) { f.burn('a', kind, 22, new Vector3(speed * t, 1000, 0), speed); f.update(1 / 60, camera, 800); }
  return f;
};

describe('fire on aircraft', () => {
  it('draws a destroyed jet with a far larger fire than a burning engine, and leaves the smoke where the jet flew', () => {
    const engine = fly('engine', 230), wreck = fly('wreck', 230);
    expect(reach(wreck, 1)).toBeGreaterThan(4 * reach(engine, 1));
    expect(reach(engine, 0)).toBeGreaterThan(700);
    for (let t = 4; t < 25; t += 0.1) engine.update(0.1, camera, 800);
    expect(reach(engine, 0)).toBe(0);
  });
  it('hands a slow fire to the upright flames', () => {
    const f = fly('wreck', 10);
    expect([f.upright.length, f.lights.length]).toEqual([1, 0]);
  });
});
