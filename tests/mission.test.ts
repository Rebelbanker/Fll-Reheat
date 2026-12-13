// The quick-start choices: how they turn into game options, how bad input is cleaned up, and that an air start really does hold its height and speed.
import { describe, expect, it } from 'vitest';
import { DEG, SIM_DT, WEATHER_PRESETS, flatRunwayWorld, flatWorld, neutralInput, startAirborne, trimThrottle } from '../src/sim';
import { aircraftById } from '../src/data/aircraft';
import {
  AIRCRAFT_CHOICES, GRAPHICS_PRESETS, START_ALTITUDES_FT, START_PLACES, applyChoice, applyGraphicsParam, choiceFromParams, compassName, defaultChoice,
  describeChoice, fuelKgFor, placeById, recommendedLoadoutForAircraft, sanitizeChoice, showsMissionScreen, startAltitudeMslM, startSpeedKt, weatherCards,
} from '../src/mission/mission';
import { FT, KT, loadSpec, runway } from './helpers';

const spec = loadSpec();
const q = (s: string) => new URLSearchParams(s);

describe('defaults and clean-up', () => {
  it('the default choice is valid and is the game\'s own default start', () => {
    const c = defaultChoice();
    expect(sanitizeChoice(c)).toEqual(c);
    expect(c.start).toBe('auto');
    expect(c.graphics).toBe('medium');
    expect(WEATHER_PRESETS.some((w) => w.id === c.weather)).toBe(true);
    expect(AIRCRAFT_CHOICES.some((a) => a.id === c.aircraft)).toBe(true);
  });

  it('sanitizeChoice replaces anything wrong with the default and keeps what is right', () => {
    const c = sanitizeChoice({ aircraft: 'nope', weather: 'storm', start: 'sideways', place: 'atlantis', altitudeFt: 777, fuel: 'full', graphics: 'bogus-tier' });
    expect(c.weather).toBe('storm');
    expect(c.fuel).toBe('full');
    expect(c.aircraft).toBe(defaultChoice().aircraft);
    expect(c.start).toBe('auto');
    expect(c.place).toBe('keflavik');
    expect(c.altitudeFt).toBe(defaultChoice().altitudeFt);
    expect(c.graphics).toBe('medium');
  });

  it('survives junk that is not even an object', () => {
    for (const junk of [null, undefined, 5, 'x', [], true]) expect(sanitizeChoice(junk)).toEqual(defaultChoice());
  });
});

describe('start places', () => {
  it('has unique ids and sensible headings', () => {
    expect(new Set(START_PLACES.map((p) => p.id)).size).toBe(START_PLACES.length);
    for (const p of START_PLACES) {
      expect(p.headingDeg).toBeGreaterThanOrEqual(0);
      expect(p.headingDeg).toBeLessThan(360);
      expect(placeById(p.id)).toBe(p);
    }
  });
  it('keeps every place inside Iceland\'s extent around Keflavik', () => {
    for (const p of START_PLACES) {
      expect(Math.abs(p.x)).toBeLessThan(400_000);
      expect(p.y).toBeGreaterThan(-100_000);
      expect(p.y).toBeLessThan(260_000);
    }
  });
});

describe('turning choices into game options', () => {
  it('a runway choice sets the end and nothing about the air', () => {
    const o = applyChoice(q(''), { ...defaultChoice(), start: '28', weather: 'rain' });
    expect(o.get('end')).toBe('28');
    expect(o.get('weather')).toBe('rain');
    expect(o.has('at')).toBe(false);
    expect(o.has('alt')).toBe(false);
  });
  it('auto start leaves the runway end to the wind', () => {
    expect(applyChoice(q('end=10'), defaultChoice()).has('end')).toBe(false);
  });
  it('an air start sets the place and height and no runway end', () => {
    const o = applyChoice(q('end=10'), { ...defaultChoice(), start: 'air', place: 'hekla', altitudeFt: 5000 });
    expect(o.get('at')).toBe('hekla');
    expect(o.get('alt')).toBe('5000');
    expect(o.has('end')).toBe(false);
  });
  it('an in-flight near-objective start sets at=ip and clears runway end and alt', () => {
    const o = applyChoice(q('end=10&alt=5000'), { ...defaultChoice(), start: 'ip' });
    expect(o.get('at')).toBe('ip');
    expect(o.has('end')).toBe(false);
    expect(o.has('alt')).toBe(false);
    expect(choiceFromParams(o).start).toBe('ip');
    expect(sanitizeChoice({ start: 'ip' }).start).toBe('ip');
  });
  it('keeps unrelated options such as the debug ones', () => {
    const o = applyChoice(q('hull=0&warp=4&world=./w/'), defaultChoice());
    expect(o.get('hull')).toBe('0');
    expect(o.get('warp')).toBe('4');
    expect(o.get('world')).toBe('./w/');
  });
  it('a graphics level fills in only what the address did not name', () => {
    const low = applyChoice(q('clouds=high'), { ...defaultChoice(), graphics: 'low' });
    expect(low.get('clouds')).toBe('high');
    expect(low.get('oceanq')).toBe(GRAPHICS_PRESETS.low.oceanq);
    expect(applyChoice(q(''), defaultChoice()).get('clouds')).toBe('medium');
  });
  it('writes the graphics level down so the game knows it', () => {
    expect(applyChoice(q(''), { ...defaultChoice(), graphics: 'low' }).get('gfx')).toBe('low');
    expect(choiceFromParams(applyChoice(q(''), { ...defaultChoice(), graphics: 'high' })).graphics).toBe('high');
    expect(choiceFromParams(applyChoice(q(''), { ...defaultChoice(), graphics: 'ultra' })).graphics).toBe('ultra');
  });
  it('a bare gfx= option works cleanly (including legacy fast/balanced/best aliases)', () => {
    expect(applyGraphicsParam(q('gfx=fast&scenery=high')).get('scenery')).toBe('high');
    expect(applyGraphicsParam(q('gfx=fast')).get('scenery')).toBe('low');
    expect(applyGraphicsParam(q('gfx=best')).get('scenery')).toBe('high');
    expect(applyGraphicsParam(q('gfx=balanced')).get('scenery')).toBe('medium');
    expect(applyGraphicsParam(q('gfx=ultra')).get('shadows')).toBe('ultra');
    expect(applyGraphicsParam(q('gfx=weird')).toString()).toBe('gfx=weird');
  });
  it('round-trips: a choice written as options and read back is the same choice', () => {
    for (const start of ['auto', '10', '28', 'air', 'ip'] as const) {
      const c = { ...defaultChoice(), start, place: 'thingvellir', altitudeFt: 15000, weather: 'overcast', fuel: 'light' as const };
      const back = choiceFromParams(applyChoice(q(''), c));
      expect(back.start).toBe(start);
      expect(back.weather).toBe('overcast');
      expect(back.fuel).toBe('light');
      expect(back.graphics).toBe('medium');
      if (start === 'air') {
        expect(back.place).toBe('thingvellir');
        expect(back.altitudeFt).toBe(15000);
      }
    }
  });
  it('reads an address that asks for things including legacy gfx aliases', () => {
    const c = choiceFromParams(q('weather=storm&at=akureyri&alt=30000&fuel=full&gfx=best'));
    expect(c).toMatchObject({ weather: 'storm', start: 'air', place: 'akureyri', altitudeFt: 30000, fuel: 'full', graphics: 'high' });
    expect(choiceFromParams(q('gfx=fast')).graphics).toBe('low');
    expect(choiceFromParams(q('end=28')).start).toBe('28');
    expect(choiceFromParams(q('at=nowhere&alt=abc')).start).toBe('auto');
  });
  it('preserves chosen aircraft and squadron skin in campaign choices across URL round-trip', () => {
    const f4 = { ...defaultChoice(), aircraft: 'f-4j', campaign: 't1-recon-shadow', loadout: 'fleet-cap', start: 'ip' as const };
    const f4Back = choiceFromParams(applyChoice(q(''), f4));
    expect(f4Back.aircraft).toBe('f-4j');
    expect(f4Back.campaign).toBe('t1-recon-shadow');
    expect(f4Back.loadout).toBe('fleet-cap');
    expect(f4Back.start).toBe('ip');

    const tsr = { ...defaultChoice(), aircraft: 'tsr2', campaign: 't2-maritime', loadout: 'maritime-strike' };
    const tsrBack = choiceFromParams(applyChoice(q(''), tsr));
    expect(tsrBack.aircraft).toBe('tsr2');
    expect(tsrBack.campaign).toBe('t2-maritime');
    expect(tsrBack.loadout).toBe('maritime-strike');
  });
  it('resolves a valid flyable campaign loadout for every flyable aircraft and mission role', () => {
    const missionRoles: Array<[string, string]> = [
      ['RECON', 'bvr-skyflash'],
      ['CAP', 'bvr-skyflash'],
      ['ANTI-SHIP', 'maritime-strike'],
      ['AIRFIELD STRIKE', 'strike-lgb'],
      ['SEAD', 'sead-alarm'],
      ['CAS', 'cas-maverick'],
    ];
    for (const ac of AIRCRAFT_CHOICES) {
      const acSpec = aircraftById(ac.id);
      const cards = (acSpec.loadouts ?? []).map((l) => ({
        id: l.id, name: l.name, blurb: l.blurb, extraKg: 0, comingIn: l.comingIn,
      }));
      const flyableIds = new Set(cards.filter((c) => !c.comingIn).map((c) => c.id));
      for (const [kind, preferred] of missionRoles) {
        const resolved = recommendedLoadoutForAircraft(kind, preferred, cards);
        expect(flyableIds.has(resolved), `${ac.id} on ${kind} -> ${resolved}`).toBe(true);
      }
      // Verify role-appropriate picks on F-4J Phantom II
      if (ac.id === 'f-4j') {
        expect(recommendedLoadoutForAircraft('RECON', 'bvr-skyflash', cards)).toBe('fleet-cap');
        expect(recommendedLoadoutForAircraft('SEAD', 'sead-alarm', cards)).toBe('sead-wild-weasel');
        expect(recommendedLoadoutForAircraft('CAS', 'cas-maverick', cards)).toBe('cluster-strike');
      }
    }
  });
});

describe('when the screen shows', () => {
  it('shows by default and steps aside for tools and debug cameras', () => {
    expect(showsMissionScreen(q(''))).toBe(true);
    expect(showsMissionScreen(q('weather=rain'))).toBe(true);
    expect(showsMissionScreen(q('menu=0'))).toBe(false);
    expect(showsMissionScreen(q('vista=0,0,1000,90,0'))).toBe(false);
    expect(showsMissionScreen(q('demo=takeoff'))).toBe(false);
  });
});

describe('text for the screen', () => {
  it('gives a card per weather preset with a readable summary', () => {
    const cards = weatherCards();
    expect(cards.map((c) => c.id)).toEqual(WEATHER_PRESETS.map((w) => w.id));
    for (const c of cards) {
      expect(c.blurb.length).toBeGreaterThan(10);
      expect(c.summary).toMatch(/^\d+ kt from [NESW]+, swell \d\.\d m$/);
    }
  });
  it('names compass points', () => {
    expect(compassName(0)).toBe('N');
    expect(compassName(90)).toBe('E');
    expect(compassName(235)).toBe('SW');
    expect(compassName(-10)).toBe('N');
    expect(compassName(359)).toBe('N');
  });
  it('describes a choice in one line', () => {
    expect(describeChoice(defaultChoice())).toContain('runway, into the wind');
    expect(describeChoice({ ...defaultChoice(), start: 'air', place: 'hekla', altitudeFt: 5000 })).toContain('Hekla, 5,000 ft');
    expect(describeChoice({ ...defaultChoice(), start: 'ip' })).toContain('in-flight near objective (15 NM)');
  });
});

describe('fuel and speed', () => {
  const mass = spec.mass;
  it('light < standard < full, and full is the tank size', () => {
    const l = fuelKgFor('light', mass);
    const s = fuelKgFor('standard', mass);
    const f = fuelKgFor('full', mass);
    expect(l).toBeLessThan(s);
    expect(s).toBeLessThan(f);
    expect(f).toBe(mass.fuelCapacityKg);
    expect(s).toBe(mass.defaultFuelKg);
    expect(l % 50).toBe(0);
  });
  it('start speed rises with height', () => {
    const v = START_ALTITUDES_FT.map(startSpeedKt);
    for (let i = 1; i < v.length; i++) expect(v[i]!).toBeGreaterThanOrEqual(v[i - 1]!);
  });
});

describe('start height', () => {
  const at = { x: 0, y: 0, headingDeg: 90 };
  it('is the asked-for height above flat ground', () => {
    expect(startAltitudeMslM(() => 120, at, 1500)).toBeCloseTo(120 + 1500 * 0.3048, 6);
    expect(startAltitudeMslM(() => -30, at, 5000)).toBeCloseTo(5000 * 0.3048, 6); // below sea level counts as sea level
  });
  it('is raised when a ridge lies ahead, but not when it is behind or off to the side', () => {
    const ridgeAhead = (x: number) => (x > 8000 && x < 9000 ? 1200 : 50);
    expect(startAltitudeMslM((x) => ridgeAhead(x), at, 1500)).toBeCloseTo(1500, 6); // 1200 + 300 m clearance
    expect(startAltitudeMslM((x) => ridgeAhead(-x), at, 1500)).toBeCloseTo(50 + 1500 * 0.3048, 6);
    expect(startAltitudeMslM((_x, y) => (y > 6000 ? 2000 : 50), at, 1500)).toBeCloseTo(50 + 1500 * 0.3048, 6);
  });
  it('ignores ground further out than 14 km', () => {
    expect(startAltitudeMslM((x) => (x > 15000 ? 3000 : 0), at, 1500)).toBeCloseTo(1500 * 0.3048, 6);
  });
});

describe('an airborne start', () => {
  const world = flatRunwayWorld(runway, 0);
  for (const altFt of START_ALTITUDES_FT) {
    it(`holds its speed and height for 20 s at ${altFt.toLocaleString('en-US')} ft`, () => {
      const kt = startSpeedKt(altFt);
      const o = { x: 0, y: -30000, altitudeMslM: altFt * FT + 60, headingRad: 0, speedMs: kt * KT };
      const throttle = trimThrottle(spec, world, o);
      expect(throttle).toBeGreaterThan(0.15);
      expect(throttle).toBeLessThanOrEqual(1);
      const sim = startAirborne(spec, world, { ...o, throttle });
      const input = { ...neutralInput(), throttle, gearDown: false, assist: true };
      for (let i = 0; i < 20 / SIM_DT; i++) sim.step(input);
      const s = sim.state;
      expect(s.crashed).toBeNull();
      expect(s.data.weightOnWheels).toBe(false);
      const v = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
      expect(Math.abs(v - kt * KT) / KT).toBeLessThan(8);
      expect(Math.abs(s.pos.z - o.altitudeMslM) / FT).toBeLessThan(250);
      expect(Math.abs(s.data.roll / DEG)).toBeLessThan(5);
      expect(Math.abs(s.pos.x)).toBeLessThan(500);
    });
  }
  it('starts with gear and flaps up and uses the fuel it was given', () => {
    const sim = startAirborne(spec, world, { x: 0, y: -30000, altitudeMslM: 3000, headingRad: 0, speedMs: 200, fuelKg: 6000, throttle: 0.4 });
    expect(sim.state.fuelKg).toBeCloseTo(6000, 0);
    expect(sim.state.gearPos).toBe(0);
  });
  it('starts at the asked-for airspeed in a headwind and in a tailwind', () => {
    for (const windY of [-15, 15]) {
      const w = flatWorld(0, { x: 0, y: windY, z: 0 });
      const sim = startAirborne(spec, w, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 200, throttle: 0.4 });
      expect(Math.abs(sim.state.data.tas - 200)).toBeLessThan(1);
      // ...and over the ground it is slower into a headwind, faster with a tailwind.
      expect(Math.sign(sim.state.data.groundSpeed - 200)).toBe(Math.sign(windY));
    }
  });
  it('starts on the heading it was given', () => {
    const sim = startAirborne(spec, world, { x: 0, y: -30000, altitudeMslM: 3000, headingRad: 90 * DEG, speedMs: 200, throttle: 0.4 });
    expect(Math.abs(sim.state.data.heading / DEG - 90)).toBeLessThan(0.5);
  });
});

describe('loadout choice (W0)', () => {
  it('defaults to the wingtip Sidewinders, reads ?load=, writes load=, and keeps a sensible id only', async () => {
    const m = await import('../src/mission/mission');
    expect(m.defaultChoice().loadout).toBe('sidewinders');
    const c = m.choiceFromParams(new URLSearchParams('load=strike-bay'));
    expect(c.loadout).toBe('strike-bay');
    expect(m.applyChoice(new URLSearchParams(), c).get('load')).toBe('strike-bay');
    expect(m.sanitizeChoice({ loadout: 'Bad Id!' }).loadout).toBe('sidewinders');
    expect(m.CHOICE_PARAMS).toContain('load');
    expect(m.describeChoice(c, 'Bay strike')).toMatch(/· Bay strike$/);
    expect(m.loadoutLine({ id: 'a', name: 'A', blurb: '', extraKg: 2914.6 })).toBe('Adds 2,915 kg');
    expect(m.loadoutLine({ id: 'a', name: 'A', blurb: '', extraKg: 0 })).toBe('Adds no weight');
    expect(m.loadoutLine({ id: 'a', name: 'A', blurb: '', extraKg: 10, comingIn: 'W4' })).toBe('Coming in build W4');
  });
});

describe('time of day', () => {
  it('defaults to the afternoon, the sun the game always had', () => {
    expect(defaultChoice().timeOfDay).toBe('afternoon');
  });
  it('only accepts the named times on the screen; anything else falls back', () => {
    expect(sanitizeChoice({ timeOfDay: 'dusk' }).timeOfDay).toBe('dusk');
    expect(sanitizeChoice({ timeOfDay: 'midnight' }).timeOfDay).toBe('afternoon');
    expect(sanitizeChoice({ timeOfDay: 7 }).timeOfDay).toBe('afternoon');
  });
  it('is written into the options and read back from a link', () => {
    const out = applyChoice(q(''), { ...defaultChoice(), timeOfDay: 'dawn' });
    expect(out.get('tod')).toBe('dawn');
    expect(choiceFromParams(out).timeOfDay).toBe('dawn');
    expect(choiceFromParams(q('tod=dusk')).timeOfDay).toBe('dusk');
  });
  it('is in the one-line description of the choice', () => {
    expect(describeChoice({ ...defaultChoice(), timeOfDay: 'dusk' })).toContain('dusk');
  });
});

describe('graphics levels and the newer effects', () => {
  it('scales clouds, shadows, ocean, scenery, and resolution cleanly from low to ultra', () => {
    expect(GRAPHICS_PRESETS.low.bloom).toBe('0');
    expect(GRAPHICS_PRESETS.low.shadows).toBe('low');
    expect(GRAPHICS_PRESETS.low.airfx).toBe('low');
    expect(GRAPHICS_PRESETS.low.resscale).toBe('0.75');
    expect(GRAPHICS_PRESETS.medium.shadows).toBe('medium');
    expect(GRAPHICS_PRESETS.high.shadows).toBe('high');
    expect(GRAPHICS_PRESETS.ultra.shadows).toBe('ultra');
    expect(GRAPHICS_PRESETS.ultra.clouds).toBe('ultra');
    expect(GRAPHICS_PRESETS.low.trees).toBeUndefined();
    expect(GRAPHICS_PRESETS.low.scenery).toBe('low');
    expect(GRAPHICS_PRESETS.high.scenery).toBe('high');
  });
});
