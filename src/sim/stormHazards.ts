import type { WeatherSample } from './weather';
import { clamp } from './vec';

// What a storm does to an aircraft beyond shaking it: hail dents and cracks, and lightning strikes that upset the electrics. Pure and seeded.
// The violent air itself comes through WeatherSystem.windAt, and ice through icing.ts (the rising core of a storm is full of supercooled water).
//
// Hail does harm by speed: the same stones that rattle at 150 m/s break a radome at 300. A strike seldom brings an aircraft down (every airliner is
// struck about once a year), but it can knock out instruments for a while and sometimes burns a small hole.

export interface StormEvent {
  kind: 'hail' | 'strike';
  /** Hit points of damage, to be laid on a front part for hail and any part for a strike (0: no harm done). */
  points: number;
  /** How long the electrics are upset, seconds (strikes). */
  upsetS: number;
}

export class StormHazards {
  /** Seconds of upset electrics left. */
  upsetS = 0;
  private hailDose = 0;
  private strikeDose = 0;
  private strikeAt: number;
  private seed: number;

  constructor(seed = 1986) {
    this.seed = seed >>> 0;
    this.strikeAt = this.nextStrike();
  }

  private rand(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Strikes come at random: the dose at which the next one lands. */
  private nextStrike(): number {
    return -Math.log(1 - this.rand() * 0.999);
  }

  /** How much of the electrics works, 0 to 1. */
  get electrics(): number {
    return this.upsetS <= 0 ? 1 : clamp(0.85 - this.upsetS * 0.12, 0.12, 0.8);
  }

  step(dt: number, air: Pick<WeatherSample, 'hail' | 'strikesPerS'>, tasMs: number, airborne: boolean): StormEvent[] {
    const out: StormEvent[] = [];
    this.upsetS = Math.max(0, this.upsetS - dt);
    if (!airborne) return out;
    if (air.hail > 0.05) {
      // Energy goes with speed squared; below about 90 m/s the stones only rattle.
      this.hailDose += air.hail * Math.max(0, (tasMs / 200) ** 2 - 0.2) * dt;
      if (this.hailDose >= 4) {
        this.hailDose -= 4;
        out.push({ kind: 'hail', points: 3 + 5 * this.rand() * air.hail, upsetS: 0 });
      }
    } else {
      this.hailDose = Math.max(0, this.hailDose - dt * 0.1);
    }
    this.strikeDose += air.strikesPerS * dt;
    if (this.strikeDose >= this.strikeAt) {
      this.strikeDose = 0;
      this.strikeAt = this.nextStrike();
      const upset = 2.5 + this.rand() * 5;
      this.upsetS = Math.max(this.upsetS, upset);
      out.push({ kind: 'strike', points: this.rand() < 0.3 ? 4 + this.rand() * 8 : 0, upsetS: upset });
    }
    return out;
  }
}
