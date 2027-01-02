import { expect, it } from 'vitest';
import { makeTrailMakers } from '../src/app/trailMakers';
import { aircraftById } from '../src/data/aircraft';
import { smokeOutlook, sootOf } from '../src/sim';

it('a MiG-29 smokes far more than a MiG-21, less in reheat and not at idle, and its smoke starts at the tail', () => {
  const smoke = (id: string, power: number, reheat: number): number => {
    const s = aircraftById(id);
    return smokeOutlook(sootOf(s.visual)!, s.propulsion.dryThrustSeaLevelN * s.propulsion.engineCount, power, reheat, 1000, 200).strength;
  };
  expect(smoke('mig-29', 1, 0)).toBeGreaterThan(5 * smoke('mig-21bis', 1, 0));
  expect(smoke('mig-29', 1, 1)).toBeLessThan(0.5 * smoke('mig-29', 1, 0));
  expect(smoke('mig-29', 0.1, 0)).toBe(0);
  expect(sootOf(aircraftById('f-16a').visual)).toBeNull();

  const entity = { pos: { x: 0, y: 0, z: 1000 }, vel: { x: 200, y: 0, z: 0 }, q: { w: 0, x: 1, y: 0, z: 0 }, engine: { power: 1, reheat: 0 } };
  const target = (id: string) => ({ id, data: { id }, entity });
  const me = { crashed: true };
  const made = [...makeTrailMakers({ targets: [target('mig-29'), target('c-141b'), target('f-16a')] } as never, me as never)].filter((m) => m.smoke);
  expect(made.map((m) => m.id)).toEqual(['mig-29:smoke0', ...[0, 1, 2, 3].map((i) => `c-141b:smoke${i}`)]);
  expect(made[0]!.pos.x).toBeCloseTo(-10);
});
