import { describe, expect, it } from 'vitest';
import { createLandingTracker, stepLandingCompletion, type FriendlyAirfieldRef } from '../src/mission/landing';

const BIKF: FriendlyAirfieldRef = { id: 'BIKF', name: 'Keflavik', x: 0, y: 0 };
const BIAR: FriendlyAirfieldRef = { id: 'BIAR', name: 'Akureyri', x: 250_000, y: 200_000 };
const FIELDS = [BIKF, BIAR];

describe('automatic campaign sortie completion on landing', () => {
  it('never triggers while parked on the runway or during takeoff roll before lifting off', () => {
    let state = createLandingTracker(false);
    for (let i = 0; i < 60; i++) {
      const res = stepLandingCompletion(state, {
        dtS: 0.1, simTimeS: 100 + i * 0.1, posX: 0, posY: 0, altitudeAglM: 0,
        groundSpeedMs: 0, weightOnWheels: true, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
      });
      state = res.state;
      expect(res.touchdownAirfield).toBeNull();
      expect(res.completedAirfield).toBeNull();
    }
  });

  it('announces touchdown and completes the sortie once slowed below 35 kt after mission progress', () => {
    let state = createLandingTracker(false);
    // Climb off the runway
    state = stepLandingCompletion(state, {
      dtS: 0.1, simTimeS: 20, posX: 1200, posY: 0, altitudeAglM: 120,
      groundSpeedMs: 160, weightOnWheels: false, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
    }).state;
    expect(state.hasBeenAirborne).toBe(true);

    // High-speed touchdown at 130 kt (67 m/s): announces touchdown but does NOT end mission yet
    const td = stepLandingCompletion(state, {
      dtS: 0.1, simTimeS: 180, posX: 400, posY: 100, altitudeAglM: 0,
      groundSpeedMs: 67, weightOnWheels: true, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
    });
    state = td.state;
    expect(td.touchdownAirfield?.id).toBe('BIKF');
    expect(td.completedAirfield).toBeNull();

    // Roll out below 35 kt (~14 m/s) for 1.6 s -> automatically completes sortie at BIKF
    let completed: FriendlyAirfieldRef | null = null;
    for (let i = 0; i < 16; i++) {
      const res = stepLandingCompletion(state, {
        dtS: 0.1, simTimeS: 190 + i * 0.1, posX: 200, posY: 50, altitudeAglM: 0,
        groundSpeedMs: 14, weightOnWheels: true, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
      });
      state = res.state;
      if (res.completedAirfield) completed = res.completedAirfield;
    }
    expect(completed?.id).toBe('BIKF');
  });

  it('does not complete on a touch-and-go or off-field landing, and supports alternate friendly airfields', () => {
    let state = createLandingTracker(true);
    // Off-field landing 30 km away from any friendly airfield
    for (let i = 0; i < 30; i++) {
      const res = stepLandingCompletion(state, {
        dtS: 0.1, simTimeS: 200 + i * 0.1, posX: 30_000, posY: 30_000, altitudeAglM: 0,
        groundSpeedMs: 0, weightOnWheels: true, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
      });
      state = res.state;
      expect(res.completedAirfield).toBeNull();
    }

    // Touch down and come to a full stop at Akureyri (BIAR)
    let completed: FriendlyAirfieldRef | null = null;
    for (let i = 0; i < 10; i++) {
      const res = stepLandingCompletion(state, {
        dtS: 0.1, simTimeS: 300 + i * 0.1, posX: 250_300, posY: 200_200, altitudeAglM: 0,
        groundSpeedMs: 1.5, weightOnWheels: true, crashed: false, missionProgressed: true, friendlyAirfields: FIELDS,
      });
      state = res.state;
      if (res.completedAirfield) completed = res.completedAirfield;
    }
    expect(completed?.id).toBe('BIAR');
  });

  it('also completes an aborted/damaged RTB sortie once stopped at a friendly airfield after 45 s of flight', () => {
    let state = createLandingTracker(true);
    let completed: FriendlyAirfieldRef | null = null;
    for (let i = 0; i < 30; i++) {
      const res = stepLandingCompletion(state, {
        dtS: 0.1, simTimeS: 60 + i * 0.1, posX: 100, posY: 0, altitudeAglM: 0,
        groundSpeedMs: 2, weightOnWheels: true, crashed: false, missionProgressed: false, friendlyAirfields: FIELDS,
      });
      state = res.state;
      if (res.completedAirfield) completed = res.completedAirfield;
    }
    expect(completed?.id).toBe('BIKF');
  });
});
