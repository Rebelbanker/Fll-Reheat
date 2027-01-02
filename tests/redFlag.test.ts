import { describe, expect, it } from 'vitest';
import '../src/data/aircraft';
import { newCampaignForPack } from '../src/campaign/engine';
import { resolveCampaignTurn } from '../src/campaign/turnResolver';
import { plannedFlights } from '../src/campaign/warPlan';
import type { SortieReport } from '../src/campaign/types';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { SkyTimetable } from '../src/app/skyTimetable';
import { Engagement, flatWorld, loadoutEffect, startAirborne, targetDataFromAircraft } from '../src/sim';
import { ExerciseDirector, type ExerciseView } from '../src/sim/exercise';

describe('Red Flag', () => {
  it('goes from flight to flight, counts who came home alive, and offers the rescue to those who did not', () => {
    let c = newCampaignForPack('red-flag-1986', { seed: 7 });
    const fly = (dead: boolean): void => {
      const m = plannedFlights(c)[0]!;
      const report: SortieReport = {
        missionId: m.id, kind: m.kind, focusId: m.focusId, destroyedUids: [], reconConfirmed: true, playerCrashed: false, landedAtAirfield: 'KLSV', airKills: 0,
        exercise: { deaths: dead ? [{ by: 'AIM-9L', back: false }] : [], trespassed: [] },
      };
      c = resolveCampaignTurn(c, report);
    };
    expect(plannedFlights(c).map((m) => m.id)).toEqual(['plan-learn']);
    fly(false);
    expect(plannedFlights(c).map((m) => m.id)).toEqual(['plan-time']);
    fly(true);
    expect(plannedFlights(c).map((m) => m.id)).toEqual(['plan-rescue']);
    fly(false);
    expect(plannedFlights(c).map((m) => m.id)).toEqual(['plan-convoy']);
    expect(c.tally).toEqual({ survived: 1, successes: 1 });
    expect(c.squadron.airframesAvailable).toBe(16);
  });

  it('talks a crew that was shot down through the climbing roll and back to Student Gap, once', () => {
    const d = new ExerciseDirector({ callsign: 'Limey One', control: 'Range Control', backAt: { x: 0, y: 0, name: 'Student Gap' } });
    const v: ExerciseView = { timeS: 100, pos: { x: 50_000, y: 0, z: 1_000 }, vel: { x: -250, y: 0, z: 50 }, rollRate: 2, onGround: false, fuel: 0.8, target: null };
    const run = (s: number): string[] => {
      const said: string[] = [];
      for (let i = 0; i < s * 10; i++) { v.timeS += 0.1; said.push(...d.step(0.1, v).lines.map((l) => l.text)); }
      return said;
    };
    d.hit('AIM-9L', v.timeS);
    const said = run(15).join(' ');
    for (const words of ['you are dead. AIM-9L', 'Switches safe', 'roll her', 'Student Gap']) expect(said).toContain(words);
    expect(d.steerTo()).toMatchObject({ name: 'Student Gap' });
    v.pos = { x: 1_000, y: 0, z: 6_000 };
    expect(run(1).join(' ')).toContain('alive again');
    d.hit('SA-8', v.timeS);
    run(15);
    expect(d.steerTo()).toBe('home');
  });
});

describe('What the Buccaneer crews did (ADR-146)', () => {
  const arena = () => {
    const tsr2 = aircraftById('tsr2'), weapons = weaponLibrary(), { effect } = loadoutEffect(tsr2, 'low-level', weapons);
    const sim = startAirborne(tsr2, flatWorld(), { x: 0, y: 0, altitudeMslM: 50, headingRad: 0, speedMs: 270, fuelKg: 7000, stores: effect, throttle: 0.9 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: sim.state, playerSignatures: null, playerStoresRcsM2: 1, stores: effect.stores,
      groundAt: () => 0, playerAircraftId: 'tsr2', hostileWeapons: weapons, exercise: true, playerDamage: tsr2.damage,
    });
    eng.hostilitiesOpen = true;
    return { eng, sim };
  };

  it('a retarded bomb in the face counts as a kill, and the other pair bombs from another side', () => {
    const { eng } = arena();
    const f5 = eng.addTarget(targetDataFromAircraft(aircraftById('f-5e'), 480, 'BANDIT 1'), { px: 0, py: 40_000, headingRad: 0, legM: 20_000, turnRadiusM: 4000, z: 60, right: true }, 0, 'red');
    const bomb = weaponLibrary().get('mc-1000-ret')!;
    eng.strike.burstWarhead({ ...f5.entity.pos, x: f5.entity.pos.x + 25, z: 0 }, bomb.name, bomb.warhead!, false, { pos: { x: 0, y: 9_000, z: 50 } } as never);
    eng.step(0.02);
    expect(f5.calledDead).toBeTruthy();

    const at = { x: 0, y: 50_000 }, truck = groundContent().types.find((t) => t.id === 'ural-4320')!;
    eng.strike.addGround([0, 40, 80].map((x, i) => ({ uid: `t${i}`, type: truck, pos: { x, y: at.y, z: 0 }, headingRad: 0, damage: 0, destroyed: false })));
    const sky = new SkyTimetable(eng, { id: 'KLSV', x: 0, y: -100_000 }, (id) => aircraftById(id), 3);
    const pair = { ...at, callsigns: ['LIMEY 3', 'LIMEY 4'] as const, avoid: [{ x: 50_000, y: 40_000 }], groundAt: () => 0 };
    const war = newCampaignForPack('red-flag-1986', { seed: 7 });
    for (let t = 0; t < 260; t += 0.05) {
      eng.step(0.05);
      if (Math.round(t * 20) % 100 === 0) sky.watch({ war, timeS: t, player: { x: 0, y: 0 }, wanted: () => [], pair });
      if (t === 0) for (const n of pair.callsigns) expect(eng.targets.find((x) => x.data.name.startsWith(n))!.entity.pos.x).toBeLessThan(-40_000);
    }
    expect(eng.strike.ground.filter((g) => g.uid.startsWith('t') && g.destroyed).length).toBeGreaterThan(0);
  });
});
