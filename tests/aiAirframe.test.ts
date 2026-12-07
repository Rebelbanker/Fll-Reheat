import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { createAiAirframe, flyAiAirframe, type AirframeView } from '../src/sim/ai/airframe';
import type { FlightIntent } from '../src/sim/ai/hands';
import { atmosphere, attitudeFromEuler } from '../src/sim';

// The AI pilot's hands on the player's flight model: it goes where it is told, holds the speed it is told, and does not fly into things.

const TYPES = ['yak-38', 'mig-23mld', 'mig-29', 'su-27s', 'mig-31', 'lightning-f6', 'f-15c', 'f-4j', 'tornado-f3', 'sea-harrier'];
const DEG = Math.PI / 180;

function view(typeId: string, z: number, speedMs: number, headingDeg = 0, gammaDeg = 0): AirframeView {
  const h = headingDeg * DEG;
  const g = gammaDeg * DEG;
  return {
    pos: { x: 0, y: 0, z },
    vel: { x: Math.sin(h) * Math.cos(g) * speedMs, y: Math.cos(h) * Math.cos(g) * speedMs, z: Math.sin(g) * speedMs },
    q: attitudeFromEuler(h, g, 0),
    headingRad: h,
    pitchRad: g,
    bankRad: 0,
    speedMs,
    fuelKg: aircraftById(typeId).mass.defaultFuelKg * 0.7,
    lastG: 1,
  };
}

interface Flown { v: AirframeView; minAgl: number; maxG: number; crashed: string | null }

function fly(
  typeId: string, v: AirframeView, seconds: number, intent: (v: AirframeView, t: number) => FlightIntent,
  ground: (x: number, y: number) => number = () => 0,
): Flown {
  const af = createAiAirframe(aircraftById(typeId), v, ground);
  let minAgl = Infinity;
  let maxG = 0;
  const dt = 0.1;
  for (let i = 0; i < Math.round(seconds / dt) && !af.crashed; i++) {
    flyAiAirframe(af, v, intent(v, i * dt), null, ground, dt);
    minAgl = Math.min(minAgl, v.pos.z - Math.max(0, ground(v.pos.x, v.pos.y)));
    maxG = Math.max(maxG, Math.abs(v.lastG));
  }
  return { v, minAgl, maxG, crashed: af.crashed };
}

const cruise = (aimX: number, aimY: number, aimZ: number, speedMs: number): FlightIntent => ({
  aim: { x: aimX, y: aimY, z: aimZ }, maxG: 3, speedMs, power: 1, hard: false, floorM: 120,
});

describe('AI airframe: holding height and speed', () => {
  for (const id of TYPES) {
    it(`${id} holds 5,000 m and its cruise speed for two minutes`, () => {
      const speed = 0.72 * atmosphere(5000).soundSpeed;
      const r = fly(id, view(id, 5000, speed), 120, (v) => cruise(v.pos.x, v.pos.y + 15_000, 5000, speed));
      expect(r.crashed).toBeNull();
      expect(Math.abs(r.v.pos.z - 5000)).toBeLessThan(150);
      expect(Math.abs(r.v.speedMs - speed)).toBeLessThan(speed * 0.05);
      expect(Math.abs(r.v.bankRad)).toBeLessThan(5 * DEG);
    });
  }
});

describe('AI airframe: turning', () => {
  for (const id of TYPES) {
    it(`${id} reverses course in a hard turn without losing much height`, () => {
      const r = fly(id, view(id, 3000, 230), 90, () => ({ aim: { x: 0, y: -400_000, z: 3000 }, maxG: 5, speedMs: 230, power: 2, hard: true, floorM: 120 }));
      expect(r.crashed).toBeNull();
      const south = Math.atan2(r.v.vel.x, r.v.vel.y);
      expect(Math.abs(Math.abs(south) - Math.PI)).toBeLessThan(6 * DEG);
      expect(r.minAgl).toBeGreaterThan(2700);
      expect(r.maxG).toBeGreaterThan(2);
      expect(r.maxG).toBeLessThan(aircraftById(id).assist.nzMax + 0.6);
    });
  }
});

describe('AI airframe: keeping off the ground', () => {
  for (const id of TYPES) {
    it(`${id} pulls out of a 40 degree dive at the sea`, () => {
      const r = fly(id, view(id, 2500, 260, 0, -40), 40, () => ({ aim: { x: 0, y: 3000, z: -500 }, maxG: 6, speedMs: null, power: 2, hard: true, floorM: 120 }));
      expect(r.crashed).toBeNull();
      expect(r.minAgl).toBeGreaterThan(20);
    });

    it(`${id} turns hard at 200 m without touching the sea`, () => {
      const r = fly(id, view(id, 200, 240), 60, () => ({ aim: { x: 0, y: -400_000, z: 60 }, maxG: 6, speedMs: null, power: 2, hard: true, floorM: 90 }));
      expect(r.crashed).toBeNull();
      expect(r.minAgl).toBeGreaterThan(40);
    });

    it(`${id} climbs over a 1,500 m ridge it is told to fly under`, () => {
      const ridge = (_x: number, y: number) => (Math.abs(y - 25_000) < 5_000 ? 1500 * Math.cos(((y - 25_000) / 5_000) * (Math.PI / 2)) : 0);
      const r = fly(id, view(id, 400, 230), 160, (v) => ({ aim: { x: 0, y: v.pos.y + 8_000, z: 300 }, maxG: 5, speedMs: 230, power: 1, hard: true, floorM: 120 }), ridge);
      expect(r.crashed).toBeNull();
      expect(r.v.pos.y).toBeGreaterThan(30_000);
      expect(r.minAgl).toBeGreaterThan(30);
    });
  }
});

describe('AI airframe: outside changes and determinism', () => {
  it('rebuilds itself where it has been moved to', () => {
    const v = view('mig-29', 5000, 250);
    const af = createAiAirframe(aircraftById('mig-29'), v);
    const intent = cruise(0, 400_000, 5000, 250);
    for (let i = 0; i < 20; i++) flyAiAirframe(af, v, intent, null, () => 0, 0.1);
    v.pos = { x: 10_000, y: -3_000, z: 1_000 };
    v.vel = { x: 200, y: 0, z: 0 };
    flyAiAirframe(af, v, cruise(400_000, -3_000, 1_000, 200), null, () => 0, 0.1);
    expect(v.pos.x).toBeGreaterThan(10_000);
    expect(v.pos.x).toBeLessThan(10_050);
    expect(Math.abs(v.pos.z - 1_000)).toBeLessThan(5);
    expect(v.headingRad).toBeCloseTo(Math.PI / 2, 1);
  });

  it('flies the same way every time', () => {
    const run = () => fly('su-27s', view('su-27s', 800, 250), 45, (v, t) => ({ aim: { x: Math.sin(t / 5) * 4000, y: v.pos.y + 3000, z: 200 }, maxG: 6, speedMs: null, power: 2, hard: true, floorM: 120 })).v;
    expect(run()).toEqual(run());
  });
});
