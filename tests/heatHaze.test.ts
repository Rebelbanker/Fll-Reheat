import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { HAZE_MAX, hazeLengthM, hazeSource } from '../src/render/heatHaze';

// Camera 30 m behind and 6 m above the nozzle, looking forward (-Z), the gas flowing back (+Z) towards it.
function rig(camZ = 30) {
  const cam = new PerspectiveCamera(60, 16 / 9, 0.5, 40000);
  cam.position.set(0, 6, camZ);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  return cam;
}
const NOZZLE = new Vector3(0, 0, 0);
const BACK = new Vector3(0, 0, 1);

describe('heat haze source', () => {
  it('places the nozzle on screen and runs the cone from it', () => {
    const s = hazeSource(rig(), NOZZLE, BACK, 1, 1280, 720)!;
    expect(s).not.toBeNull();
    expect(s.x0).toBeGreaterThan(600);
    expect(s.x0).toBeLessThan(680);
    expect(Math.hypot(s.x1 - s.x0, s.y1 - s.y0)).toBeGreaterThan(20);
    expect(s.r1).toBeGreaterThan(s.r0);
    expect(s.amp).toBeGreaterThan(0.5);
  });

  it('draws nothing for a cool engine, or one behind the camera or far away', () => {
    expect(hazeSource(rig(), NOZZLE, BACK, 0.01, 1280, 720)).toBeNull();
    // A camera looking the other way, so the nozzle is behind it.
    const away = new PerspectiveCamera(60, 16 / 9, 0.5, 40000);
    away.position.set(0, 6, 30);
    away.lookAt(0, 6, 60);
    away.updateMatrixWorld(true);
    expect(hazeSource(away, NOZZLE, BACK, 1, 1280, 720)).toBeNull();
    expect(hazeSource(rig(2000), NOZZLE, BACK, 1, 1280, 720)).toBeNull();
  });

  it('stops the cone before it reaches a camera close behind the engine', () => {
    const near = hazeSource(rig(8), NOZZLE, BACK, 1, 1280, 720)!;
    expect(near).not.toBeNull();
    expect(Number.isFinite(near.x1) && Number.isFinite(near.y1) && Number.isFinite(near.r1)).toBe(true);
  });

  it('is stronger for a hotter engine and longer too', () => {
    const cool = hazeSource(rig(), NOZZLE, BACK, 0.3, 1280, 720)!;
    const hot = hazeSource(rig(), NOZZLE, BACK, 1, 1280, 720)!;
    expect(hot.amp).toBeGreaterThan(cool.amp);
    expect(hazeLengthM(1)).toBeGreaterThan(hazeLengthM(0.3));
  });

  it('takes the pass up to four engines', () => {
    expect(HAZE_MAX).toBe(4);
  });
});
