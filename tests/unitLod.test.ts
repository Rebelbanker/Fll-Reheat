import { describe, expect, it } from 'vitest';
import { Mesh } from 'three';
import { aircraftById } from '../src/data/aircraft';
import {
  makeLowMesh  ,
} from '../src/render/unitLod';
import { buildSimpleAircraftMesh } from '../src/render/models/aircraftMeshes';
import { makeGroundTarget } from '../src/render/strikeView';
import { groundContent } from '../src/data/ground';

describe('unit distance levels (build U1)', () => {
  it('every aircraft and ground unit gets a one-draw-call low mesh with no more triangles than its model', () => {
    for (const id of ['mig-29', 'f-15c', 'tu-95', 'e-3a', 'mi-24v', 'tsr2']) {
      const full = buildSimpleAircraftMesh(id, aircraftById(id))!.group;
      let tris = 0;
      full.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position!.count) / 3;
      });
      const low = makeLowMesh(`test-aircraft:${id}`, full)!;
      expect(low).not.toBeNull();
      expect(low.geometry.attributes.position!.count / 3).toBeLessThanOrEqual(tris);
    }
    for (const t of groundContent().types) {
      if (t.kind === 'runway' || t.kind === 'marker') continue;
      const g = makeGroundTarget(t);
      const root = g.getObjectByName('ship-hull') ?? g;
      const low = makeLowMesh(`test-ground:${t.id}`, root, (o) => o.name === 'ship-night-lights' || o.name === 'ship-wake');
      expect(low, t.id).not.toBeNull();
    }
  });
});
