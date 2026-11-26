import { describe, expect, it } from 'vitest';
import {
  AWACS_SWEEP_PERIOD_S, AwacsController, canRadarDetectAir, formatFriendlyAltitude, formatHostileAltitude,
  radarHorizonM, speakHeading, targetAspect, type AwacsAirContact, type AwacsStepInput,
} from '../src/sim';

const NM = 1852;

const baseInput = (overrides: Partial<AwacsStepInput> = {}): AwacsStepInput => ({
  timeS: 10,
  dt: 0.1,
  playerCallsign: 'Vulcan 1',
  playerPos: { x: 0, y: 0, z: 6000 },
  playerVel: { x: 240, y: 0, z: 0 },
  playerWeightOnWheels: false,
  designatedAirId: null,
  radarLockedId: null,
  contacts: [],
  los: null,
  hostilitiesOpen: true,
  homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0, runwayHeadingDeg: 290 },
  weatherLabel: 'Overcast',
  ...overrides,
});

const magicUnit = (alive = true): AwacsAirContact => ({
  id: 'magic-1',
  name: 'MAGIC 01',
  aircraftId: 'e-3a',
  team: 'blue',
  pos: { x: 60_000, y: 110_000, z: 9200 },
  vel: { x: 180, y: 0, z: 0 },
  alive,
});

describe('1986 NATO Iceland AWACS (MAGIC 01) & Rockville GCI (LOKI)', () => {
  it('enforces real 4/3-Earth radar horizon, AN/APY-1 ranges, terrain masking, and Doppler notch', () => {
    // E-3A at 9,200 m (~30,200 ft) has a ~215 NM horizon against a 100 m sea-skimmer
    expect(radarHorizonM(9200, 100) / NM).toBeGreaterThan(210);
    // Ground GCI mast at 95 m loses a 100 m sea-skimmer around ~44 NM
    expect(radarHorizonM(95, 100) / NM).toBeLessThan(48);

    const lowBandit: AwacsAirContact = {
      id: 'b1', name: 'MiG-23MLD', aircraftId: 'mig-23mld', team: 'red',
      pos: { x: 140 * NM, y: 0, z: 120 },
      vel: { x: -240, y: 0, z: 0 }, // hot toward sensor
      alive: true,
    };
    // E-3A detects at 140 NM look-down; ground GCI at 95 m cannot see over Earth curvature
    expect(canRadarDetectAir({ x: 0, y: 0, z: 9200 }, lowBandit, { isAwacs: true, maxRangeM: 300 * NM, los: null })).toBe(true);
    expect(canRadarDetectAir({ x: 0, y: 0, z: 95 }, lowBandit, { isAwacs: false, maxRangeM: 210 * NM, los: null })).toBe(false);

    // Terrain masking blocks detection (a 2,100 m Vatnajokull-scale ridge near the low-flying bandit blocks the look-down beam)
    const mountainLos = { heightAt: (x: number) => (x > 200_000 && x < 245_000 ? 2100 : 0) };
    expect(canRadarDetectAir({ x: 0, y: 0, z: 9200 }, lowBandit, { isAwacs: true, maxRangeM: 300 * NM, los: mountainLos })).toBe(false);

    // Doppler notch: low-altitude aircraft beaming strictly 90 deg to E-3A fades in clutter
    const beamingBandit: AwacsAirContact = {
      ...lowBandit,
      pos: { x: 60 * NM, y: 0, z: 600 },
      vel: { x: 0, y: 250, z: 0 }, // pure cross-track
    };
    expect(canRadarDetectAir({ x: 0, y: 0, z: 9200 }, beamingBandit, { isAwacs: true, maxRangeM: 300 * NM, los: null })).toBe(false);
  });

  it('uses authentic 1986 NATO brevity (never Angels for hostiles, BRAA for Bogey Dope, Bullseye for Picture)', () => {
    expect(formatFriendlyAltitude(6100)).toBe('Angels 20');
    expect(formatHostileAltitude(6100).text).toBe('20,000 FT');
    expect(formatHostileAltitude(6100).spoken).toBe('20 thousand');
    expect(formatHostileAltitude(100).text).toBe('ON THE DECK');
    expect(speakHeading(72)).toBe('zero seven two');
    expect(targetAspect({ x: 0, y: 0, z: 5000 }, { x: 40_000, y: 0, z: 5000 }, { x: -240, y: 0, z: 0 })).toBe('hot');
    expect(targetAspect({ x: 0, y: 0, z: 5000 }, { x: 40_000, y: 0, z: 5000 }, { x: 240, y: 0, z: 0 })).toBe('dragging');

    const ctrl = new AwacsController();
    const bandit: AwacsAirContact = {
      id: 'mig-1', name: 'MiG-23MLD', aircraftId: 'mig-23mld', team: 'red',
      pos: { x: 65_000, y: 20_000, z: 7300 },
      vel: { x: -250, y: -40, z: 0 },
      alive: true,
    };
    const inp = baseInput({ contacts: [magicUnit(true), bandit], designatedAirId: 'mig-1' });
    ctrl.step(inp);
    ctrl.drainCallouts(); // clear initial check-in

    // Bogey Dope -> direct BRAA + NATO reporting name (Flogger)
    ctrl.handleRequest('bogeyDope', inp);
    const dope = ctrl.drainCallouts()[0]!;
    expect(dope.callsign).toBe('MAGIC 01');
    expect(dope.text).toContain('BOGEY DOPE: BRAA');
    expect(dope.text).toContain('HOT');
    expect(dope.text).toContain('Flogger');
    expect(dope.text).not.toContain('ANGELS');

    // Picture -> Bullseye coordinates
    ctrl.handleRequest('picture', inp);
    const pic = ctrl.drainCallouts()[0]!;
    expect(pic.text).toContain('PICTURE');
    expect(pic.text).toContain('BULLSEYE');

    // Declare -> Hostile Bandit
    ctrl.handleRequest('declare', inp);
    const dec = ctrl.drainCallouts()[0]!;
    expect(dec.text).toContain('DECLARED HOSTILE BANDIT');
    expect(dec.text).toContain('FLOGGER');

    // Vector Home Plate
    ctrl.handleRequest('vectorHome', baseInput({ playerPos: { x: 100_000, y: 0, z: 5000 }, contacts: [magicUnit(true)] }));
    const vec = ctrl.drainCallouts()[0]!;
    expect(vec.text).toContain('VECTOR HOME PLATE (BIKF)');
    expect(vec.text).toContain('270°');

    // Judy toggle
    ctrl.handleRequest('judy', inp);
    expect(ctrl.judy).toBe(true);
    expect(ctrl.drainCallouts()[0]!.text).toContain('ROGER JUDY');
  });

  it('calls Soviet contacts BOGEY with Weapons Hold in peacetime Turn 1', () => {
    const ctrl = new AwacsController();
    const bear: AwacsAirContact = {
      id: 'bear-1', name: 'Tu-95 Bear', aircraftId: 'tu-95', team: 'red',
      pos: { x: 90_000, y: 50_000, z: 8500 },
      vel: { x: -180, y: 0, z: 0 },
      alive: true,
    };
    const inp = baseInput({ hostilitiesOpen: false, contacts: [magicUnit(true), bear], designatedAirId: 'bear-1' });
    ctrl.step(inp);
    const checkIn = ctrl.drainCallouts()[0]!;
    expect(checkIn.text).toContain('WEAPONS HOLD');

    ctrl.handleRequest('declare', inp);
    const dec = ctrl.drainCallouts()[0]!;
    expect(dec.text).toContain('BOGEY');
    expect(dec.text).toContain('WEAPONS HOLD');
  });

  it('automatically hands control from MAGIC 01 to LOKI (Rockville GCI) if E-3A is shot down, and calls FADE when masked', () => {
    const ctrl = new AwacsController();
    const bandit: AwacsAirContact = {
      id: 'mig-1', name: 'MiG-29', aircraftId: 'mig-29', team: 'red',
      pos: { x: 55_000, y: 10_000, z: 3000 },
      vel: { x: -240, y: 0, z: 0 },
      alive: true,
    };
    ctrl.step(baseInput({ timeS: 10, contacts: [magicUnit(true), bandit] }));
    expect(ctrl.activeController).toBe('MAGIC 01');
    ctrl.drainCallouts();

    // Shoot down MAGIC 01 -> urgent handover to LOKI
    ctrl.step(baseInput({ timeS: 11, contacts: [magicUnit(false), bandit] }));
    expect(ctrl.activeController).toBe('LOKI');
    const handoff = ctrl.drainCallouts();
    expect(handoff.some((c) => c.callsign === 'LOKI' && c.text.includes('MAGIC 01 OFF-STATION'))).toBe(true);

    // On next 10-second sweep, bandit ducks behind high terrain (LOS blocked) -> controller calls FADE
    ctrl.step(baseInput({
      timeS: 11 + AWACS_SWEEP_PERIOD_S + 0.2,
      dt: AWACS_SWEEP_PERIOD_S + 0.2,
      contacts: [magicUnit(false), bandit],
      los: { heightAt: () => 5000 },
    }));
    const fadeCalls = ctrl.drainCallouts();
    expect(fadeCalls.some((c) => c.text.includes('FADE ON FULCRUM'))).toBe(true);
  });
});
