import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import {
  clearStoryEvents, evaluateStoryEvents, newCampaign, registerStoryEvent, resolveCampaignTurn,
  type SortieReport, type StoryEventDefinition,
} from '../src/campaign/engine';
import { createFixedStepRunner } from '../src/app/frameLoop';
import { LocalSessionTransport } from '../src/app/sessionTransport';
import {
  Engagement, PLAYER, Rng, WeatherSystem, attitudeFromEuler, createIcingState, flatWorld,
  icingAeroModifier, marchAirTemperatureC, playerRadarProfileFor, registerPlayerRadarProfile,
  resolveAircraftCrewCount, resolveAircraftGun, resolveAircraftHasRwr, startAirborne, stepIcing,
  weatherField, weatherPreset,
  type AircraftSpec, type TargetData,
} from '../src/sim';

describe('WeatherSample & pure-sim icing seam', () => {
  it('WeatherSystem.sampleAt() returns consistent deterministic weather and March temperatures', () => {
    const storm = weatherPreset('storm')!;
    const wx = new WeatherSystem(storm);
    const a = wx.sampleAt(10_000, -5_000, 1_500, 42);
    const b = wx.sampleAt(10_000, -5_000, 1_500, 42);
    expect(a).toEqual(b);
    expect(a.temperatureC).toBeCloseTo(marchAirTemperatureC(1_500), 6);
    expect(a.temperatureC).toBeLessThan(0);
    expect(a.rainRate).toBeGreaterThan(0);
    expect(a.liquidWaterGPerM3).toBeGreaterThan(0);
    expect(Number.isFinite(a.wind.x)).toBe(true);
    expect(a.turbulence).toBeGreaterThan(0);
  });

  it('stepIcing() accretes supercooled ice, melts with anti-ice or high-Mach ram heat, and stays bounded', () => {
    let st = createIcingState(false);
    expect(st.zone).toBe('none');
    for (let i = 0; i < 600; i++) {
      st = stepIcing(st, { temperatureC: -12, liquidWaterGPerM3: 0.9, rainRate: 0.4 }, 110, 0.25, false);
    }
    expect(st.iceMassKg).toBeGreaterThan(20);
    expect(st.iceMassKg).toBeLessThanOrEqual(120);
    expect(st.zone).not.toBe('none');
    const mod = icingAeroModifier(st);
    expect(mod.extraMassKg).toBe(st.iceMassKg);
    expect(mod.extraCd0).toBeGreaterThan(0);
    expect(mod.clMaxScale).toBeLessThan(1);

    // High-Mach kinetic ram heating melts accumulated ice even without anti-ice.
    const hotBefore = st.iceMassKg;
    const ramMelted = stepIcing(st, { temperatureC: -12, liquidWaterGPerM3: 0.9, rainRate: 0 }, 520, 2.0, false);
    expect(ramMelted.iceMassKg).toBeLessThan(hotBefore);

    // Anti-ice sheds ice and applies bleed-air thrust penalty.
    const bled = stepIcing(st, { temperatureC: -12, liquidWaterGPerM3: 0.9, rainRate: 0 }, 110, 5.0, true);
    expect(bled.iceMassKg).toBeLessThan(st.iceMassKg);
    expect(icingAeroModifier(bled).thrustLossFrac).toBe(0.02);
  });
});

describe('Data-driven aircraft avionics & radar registry seam', () => {
  it('resolves legacy 1986 defaults and honors explicit AircraftSpec.avionics overrides', () => {
    expect(resolveAircraftHasRwr('tsr2')).toBe(true);
    expect(resolveAircraftHasRwr('lightning-f6')).toBe(false);
    expect(resolveAircraftCrewCount('tsr2')).toBe(2);
    expect(resolveAircraftCrewCount('lightning-f6')).toBe(1);
    expect(resolveAircraftGun('f-4j')?.name).toBe('20mm Vulcan');
    expect(resolveAircraftGun('tsr2')).toBeNull();

    const base = aircraftById('tsr2');
    const customSpec: AircraftSpec = {
      ...base,
      id: 'tornado-gr1',
      name: 'Panavia Tornado GR.1',
      avionics: {
        hasRwr: false,
        crewCount: 2,
        radarProfileId: 'tornado-custom',
        gun: {
          name: '27mm Mauser BK-27',
          caliberMm: 27,
          maxRounds: 360,
          muzzleMs: 1025,
          stepS: 0.04,
          roundsPerBurst: 3,
          damage: 45,
        },
      },
    };
    registerPlayerRadarProfile({
      ...playerRadarProfileFor('tsr2'),
      aircraftId: 'tornado-custom',
      name: 'Tornado TFR/Attack',
      maxRangeIndex: 3,
    });
    expect(resolveAircraftHasRwr(customSpec.id, customSpec)).toBe(false);
    expect(resolveAircraftCrewCount(customSpec.id, customSpec)).toBe(2);
    expect(resolveAircraftGun(customSpec.id, customSpec)?.name).toBe('27mm Mauser BK-27');
    expect(playerRadarProfileFor(customSpec.id, customSpec).name).toBe('Tornado TFR/Attack');
  });
});

describe('Branching story arc & random events seam', () => {
  const emptyReport = (kind: SortieReport['kind'] = 'ANTI-SHIP'): SortieReport => ({
    missionId: 'm-1',
    kind,
    destroyedUids: [],
    reconConfirmed: false,
    expendedWeapons: {},
    playerCrashed: false,
    landedAtAirfield: 'BIKF',
    airKills: 0,
  });

  it('evaluates flag-gated and RNG-gated branching events without altering empty-catalog turns', () => {
    const c = newCampaign('normal', 1986);
    const catalog: StoryEventDefinition[] = [
      {
        id: 'ev-turn1-warning',
        title: 'GIUK Storm Warning',
        once: true,
        priority: 10,
        condition: { outcomes: ['FAILED'], forbiddenFlags: ['stormWarned'], chance: 1 },
        effect: {
          setFlags: { stormWarned: true },
          weatherOverride: 'storm',
          theaterEvent: 'METEOROLOGY: Severe polar low sweeps across Keflavik.',
          strategicImpact: 'Storm fronts degrade visual sorties.',
          narrativeDispatch: 'STORM OVER ICELAND — Sortie aborted under gale-force squalls.',
        },
      },
      {
        id: 'ev-followup',
        title: 'Backup Convoys',
        once: true,
        condition: { requiredFlags: { stormWarned: true }, outcomes: ['SUCCESS'] },
        effect: {
          setFlags: { reliefAlerted: true },
          theaterEvent: 'SACLANT: Advance convoy diversion ordered.',
        },
      },
    ];

    const r1 = evaluateStoryEvents(c, emptyReport(), 'FAILED', new Rng(11), catalog);
    expect(r1.triggered.map((t) => t.id)).toEqual(['ev-turn1-warning']);
    expect(c.weather).toBe('storm');
    expect(c.storyFlags?.stormWarned).toBe(true);
    expect(r1.narrativeOverride).toContain('STORM OVER ICELAND');

    // Second FAILED run must not re-fire once:true event.
    const r1b = evaluateStoryEvents(c, emptyReport(), 'FAILED', new Rng(12), catalog);
    expect(r1b.triggered).toHaveLength(0);

    // SUCCESS run now satisfies requiredFlags: { stormWarned: true }.
    const r2 = evaluateStoryEvents(c, emptyReport(), 'SUCCESS', new Rng(13), catalog);
    expect(r2.triggered.map((t) => t.id)).toEqual(['ev-followup']);
    expect(c.storyFlags?.reliefAlerted).toBe(true);
  });

  it('wires registered story events through resolveCampaignTurn() and stays a no-op when empty', () => {
    clearStoryEvents();
    try {
      const cClean = newCampaign('normal', 2026);
      const afterClean = resolveCampaignTurn(cClean, emptyReport('RECON'));
      expect(afterClean.lastDebrief?.storyEventsTriggered).toBeUndefined();

      registerStoryEvent({
        id: 'test-hook-ev',
        title: 'Test Hook Event',
        condition: { minTurn: 1 },
        effect: { setFlags: { hooked: true }, theaterEvent: 'HOOK: Registered event fired.' },
      });
      const cHooked = newCampaign('normal', 2026);
      const afterHooked = resolveCampaignTurn(cHooked, emptyReport('RECON'));
      expect(afterHooked.storyFlags?.hooked).toBe(true);
      expect(afterHooked.lastDebrief?.storyEventsTriggered?.map((e) => e.id)).toEqual(['test-hook-ev']);
      expect(afterHooked.lastDebrief?.theaterEvents).toContain('HOOK: Registered event fired.');
    } finally {
      clearStoryEvents();
    }
  });
});

describe('Multiplayer Engagement pilot IDs & App FrameLoop/Transport seams', () => {
  it('supports custom localPilotId and lists external piloted entities alongside local pilot', () => {
    const tsr2 = aircraftById('tsr2');
    const world = flatWorld(0);
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 1500, headingRad: 0, speedMs: 220 });
    const wx = new WeatherSystem(weatherPreset('clear')!);
    const eng = new Engagement({
      env: { los: { heightAt: (x, y) => world.groundHeight(x, y) }, air: weatherField(wx), sunDir: { x: 0, y: -1, z: 0.4 } },
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: (x, y) => world.groundHeight(x, y),
      playerAircraftId: tsr2.id,
      playerAircraftSpec: tsr2,
      localPilotId: 'pilot-alpha',
    });

    expect(eng.localPilotId).toBe('pilot-alpha');
    expect(eng.isLocalPilot('pilot-alpha')).toBe(true);
    expect(eng.isLocalPilot(PLAYER)).toBe(false);
    expect(eng.pilotedIds()).toEqual(['pilot-alpha']);

    const peerData: TargetData = {
      id: 'tsr2',
      name: 'VULCAN 2',
      signatures: tsr2.signatures!,
      power: { power: 0.7, reheat: 0 },
      cruiseMs: 220,
    };
    eng.addPiloted(peerData, { pos: { x: 500, y: 0, z: 1500 }, vel: { x: 0, y: 220, z: 0 }, q: attitudeFromEuler(0, 0, 0), mach: 0.7 }, { id: 'pilot-bravo' });
    expect(eng.pilotedIds()).toEqual(['pilot-alpha', 'pilot-bravo']);
  });

  it('LocalSessionTransport & createFixedStepRunner step deterministically and gate pause/ejection', () => {
    const transport = new LocalSessionTransport('pilot-1');
    expect(transport.mode).toBe('local');
    expect(transport.localPilotId).toBe('pilot-1');
    expect(transport.pollRemotePilots()).toEqual([]);

    let steps = 0;
    let ejectSteps = 0;
    const runner = createFixedStepRunner({
      simDt: 0.01,
      onStep: () => { steps++; },
      onEjectionStep: () => { ejectSteps++; },
    });

    const ran = runner.advance({ dt: 0.025, warp: 1, paused: false, crashed: false, ejectionActive: false, nowMs: () => 0 });
    expect(ran).toBe(2);
    expect(steps).toBe(2);
    expect(runner.alpha(false)).toBeCloseTo(0.5, 5);

    const ejectRan = runner.advance({ dt: 0.02, warp: 1, paused: false, crashed: true, ejectionActive: true, nowMs: () => 0 });
    expect(ejectRan).toBe(2);
    expect(ejectSteps).toBe(2);

    const pausedRan = runner.advance({ dt: 0.02, warp: 1, paused: true, crashed: false, ejectionActive: false, nowMs: () => 0 });
    expect(pausedRan).toBe(0);
    expect(runner.accumulator).toBe(0);
    expect(runner.alpha(true)).toBe(1);
  });
});
