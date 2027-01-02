// Whose ears: everything heard goes through one of five ways to them, and the view decides what each lets through.
//  cabin:   the noise in the cockpit air (airflow over the canopy, cabin conditioning, engines, rain)
//  body:    what shakes the airframe and is felt as much as heard (bomb racks, gear, hits, buffet, missiles leaving)
//  headset: warning tones, seeker, intercom clicks, radio squelch and the crew's breathing: a radio's narrow band, never muffled
//  world:   things outside in the air (bombs, guns, rocket motors, thunder, other jets)
//  own:     our own engines from outside
// In the cockpit a helmet and earplugs cover the ears: low notes come through, high ones hardly, and the world is all but gone.

/** A flying helmet takes next to nothing at 125 Hz and over 30 dB at 4 kHz (Mk 3 helmet, ntrs.nasa.gov 19790002689); the earplugs under it take the rest. */
const HELMET_HZ = 400;
/** What still leaks in of the high notes, so that the air conditioning is a hiss and not a hum. */
const HELMET_LEAK = 0.045;
/** A bang outside, through canopy, helmet and earplugs. */
const WORLD_IN_COCKPIT = { gain: 0.5, hz: 210 };
const BODY_IN_COCKPIT = { gain: 0.8, hz: 560 };
/** How far the cabin noise steps back while somebody talks: the ear follows the voice. */
const TALK_DUCK = 0.68;
/** The cabin under it all: well below the voices, which a crew turns up until they are clear. */
const CABIN_LEVEL = 0.42;
const OPEN_HZ = 20000;

export interface View {
  inCockpit: boolean;
  /** From the camera to our jet, m. */
  distanceM: number;
}

export class SoundMix {
  readonly cabin: GainNode;
  readonly body: GainNode;
  readonly headset: GainNode;
  readonly own: GainNode;
  /** Replaced when the jet is put somewhere else, so that sounds still on their way are dropped. */
  world: GainNode;
  private readonly cabinOut: GainNode;
  private readonly bodyFilter: BiquadFilterNode;
  private readonly bodyOut: GainNode;
  private readonly headsetOut: GainNode;
  private readonly worldFilter: BiquadFilterNode;
  private readonly worldOut: GainNode;
  private talking = false;
  private inCockpit: boolean | null = null;

  constructor(readonly ctx: BaseAudioContext) {
    const gain = (value: number): GainNode => {
      const g = ctx.createGain();
      g.gain.value = value;
      return g;
    };
    const low = (hz: number, q = -3): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = hz;
      f.Q.value = q;
      return f;
    };
    // The ear, or the recordist's limiter: a bang close by pushes the rest down for a moment instead of breaking up.
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -9;
    limit.knee.value = 6;
    limit.ratio.value = 14;
    limit.attack.value = 0.002;
    limit.release.value = 0.3;
    // The browser makes up for the limiter's squeeze by itself; take that out again.
    const level = gain(0.6);
    limit.connect(level).connect(ctx.destination);

    this.cabin = gain(1);
    this.cabinOut = gain(0);
    const helmet = low(HELMET_HZ);
    const leak = gain(HELMET_LEAK);
    this.cabin.connect(helmet).connect(this.cabinOut);
    this.cabin.connect(leak).connect(this.cabinOut);
    this.cabinOut.connect(limit);

    this.body = gain(1);
    this.bodyFilter = low(BODY_IN_COCKPIT.hz);
    this.bodyOut = gain(0);
    this.body.connect(this.bodyFilter).connect(this.bodyOut).connect(limit);

    this.headset = gain(1);
    const radioLow = ctx.createBiquadFilter();
    radioLow.type = 'highpass';
    radioLow.frequency.value = 300;
    this.headsetOut = gain(1);
    this.headset.connect(radioLow).connect(low(3400)).connect(this.headsetOut).connect(limit);

    this.worldFilter = low(OPEN_HZ);
    this.worldOut = gain(0);
    this.world = gain(1);
    this.world.connect(this.worldFilter).connect(this.worldOut).connect(limit);

    this.own = gain(1);
    this.own.connect(limit);
  }

  look(v: View): void {
    const t = this.ctx.currentTime;
    const swift = this.inCockpit === v.inCockpit ? 0.08 : 0.02;
    this.inCockpit = v.inCockpit;
    const near = Math.min(1, 40 / Math.max(v.distanceM, 30));
    this.cabinOut.gain.setTargetAtTime(v.inCockpit ? (this.talking ? TALK_DUCK : 1) * CABIN_LEVEL : 0, t, v.inCockpit && swift > 0.05 ? 0.12 : swift);
    this.bodyOut.gain.setTargetAtTime(v.inCockpit ? BODY_IN_COCKPIT.gain : near * 0.5, t, swift);
    this.bodyFilter.frequency.setTargetAtTime(v.inCockpit ? BODY_IN_COCKPIT.hz : 6000, t, swift);
    this.worldOut.gain.setTargetAtTime(v.inCockpit ? WORLD_IN_COCKPIT.gain : 1, t, swift);
    this.worldFilter.frequency.setTargetAtTime(v.inCockpit ? WORLD_IN_COCKPIT.hz : OPEN_HZ, t, swift);
    this.headsetOut.gain.setTargetAtTime(v.inCockpit ? 1 : 0.6, t, swift);
  }

  talk(on: boolean): void {
    this.talking = on;
  }

  /** The jet was put somewhere else: what was still on its way never arrives. */
  dropWorld(): void {
    this.world.disconnect();
    this.world = this.ctx.createGain();
    this.world.connect(this.worldFilter);
  }
}
