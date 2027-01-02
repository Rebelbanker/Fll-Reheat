import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { listExternalAircraft, resolveDesignatedSubject } from '../src/app/cameraSubjects';
import { aircraftById } from '../src/data/aircraft';
import { CameraRig } from '../src/render/cameras';
import { CombatView } from '../src/render/combatView';
import { toThreeAt } from '../src/render/frames';
import { Engagement, SIM_DT, flatWorld, startAirborne } from '../src/sim';
import { targetData } from '../tools/lab/common';

describe('cameras that follow another aircraft', () => {
  it('see it stand still at 60 pictures a second, though the simulation takes 100 steps', () => {
    const sim = startAirborne(aircraftById('tsr2'), flatWorld(), { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 220, fuelKg: 9000, throttle: 0.7 });
    const eng = new Engagement({ env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: sim.state, playerSignatures: null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0, seed: 1 });
    const jet = eng.addTarget(targetData('mig-23mld', 'RED 1', 500), { px: 2000, py: 9000, headingRad: 1, legM: 40_000, turnRadiusM: 6000, z: 5000, right: true }, 1000, 'red');
    const view = new CombatView(null, 1), camera = new PerspectiveCamera(52, 1.6, 1, 50_000);
    const rig = new CameraRig(camera, () => 0, new Vector3());
    rig.setMode('aircraft');
    const seen: Vector3[] = [], zoomed: number[] = [];
    let acc = 0;
    for (let f = 0; f < 90; f++) {
      for (acc += 1 / 60; acc >= SIM_DT; acc -= SIM_DT) { view.rememberAttitudes(eng); eng.step(SIM_DT); }
      const ahead = acc - SIM_DT, s = listExternalAircraft(eng, null)[0]!;
      const pos = toThreeAt(s.pos, s.vel!, ahead);
      rig.update(1 / 60, new Vector3(), camera.quaternion.clone(), { subject: { ...s, pos } });
      view.update(eng, camera, 1080, ahead, f / 60);
      const drawn = (view as unknown as { drawn: Map<string, { root: { position: Vector3 } }> }).drawn.get(jet.id)!.root.position;
      seen.push(drawn.clone().sub(camera.position));
      zoomed.push(resolveDesignatedSubject(eng, new Vector3(), ahead)!.pos.distanceTo(drawn));
    }
    // With the camera at the plain position of the last step this is 2.5 m.
    expect(Math.max(...seen.map((v) => v.distanceTo(seen[0]!)))).toBeLessThan(0.01);
    expect(Math.max(...zoomed)).toBeLessThan(0.01);
  });
});
