// The quick-start choices: how they turn into game options, how bad input is cleaned up, and that an air start really does hold its height and speed.
import { describe, expect, it } from 'vitest';
import { flyableById } from '../src/data/flyable';
import {
  AIRCRAFT_CHOICES, applyChoice, choiceFromParams, defaultChoice,
  recommendedLoadoutForAircraft, sanitizeChoice,
} from '../src/mission/mission';

const q = (s: string) => new URLSearchParams(s);

describe('defaults and clean-up', () => {
  it('survives junk that is not even an object', () => {
    for (const junk of [null, undefined, 5, 'x', [], true]) expect(sanitizeChoice(junk)).toEqual(defaultChoice());
  });
});

describe('turning choices into game options', () => {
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
      const acSpec = flyableById(ac.id);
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
