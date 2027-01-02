import type { SoundMix } from './soundMix';

// The cockpit of a fast jet, as its crew hears it under helmet and earplugs. What is loudest is not the engine but the air: the flow over the canopy,
// which grows with dynamic pressure, and the cabin conditioning, which never stops. On the live intercom, your own breath.

export interface CabinState {
  casMs: number;
  /** Mean spool speed of the engines, 0..1: they feed the cabin air. */
  rpm: number;
  buffet: number;
  /** Wheels on the runway: ground speed, m/s; 0 in the air. */
  rollMs: number;
  gear: number;
  airbrake: number;
  flapBlow: number;
  rain: number;
  nz: number;
  alive: boolean;
}

/** The dynamic pressure of 600 knots counts as one. */
const FULL_CAS_MS = 309;
const LEVEL = { airflow: 1.15, conditioning: 0.3, gear: 0.34, airbrake: 0.5, buffet: 0.8, roll: 0.2, blow: 0.16, rain: 0.5, fans: 0.006 } as const;

/** Two ears of pink noise that loop without a seam: partly the same in both, as low notes are, and partly not, so that the cabin is all round the head. */
function pinkLoop(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const rate = 24000;
  const n = seconds * rate;
  const lap = rate / 2;
  const b = ctx.createBuffer(2, n, rate);
  const pink = (): Float32Array => {
    const raw = new Float32Array(n + lap);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      raw[i] = (b0 + b1 + b2 + w * 0.1848) * 0.16;
    }
    return raw;
  };
  const both = pink();
  for (let ear = 0; ear < 2; ear++) {
    const raw = pink();
    for (let i = 0; i < raw.length; i++) raw[i] = 0.8 * both[i]! + 0.6 * raw[i]!;
    const d = b.getChannelData(ear);
    for (let i = 0; i < n; i++) {
      const k = i / lap;
      d[i] = k < 1 ? raw[i]! * Math.sqrt(k) + raw[n + i]! * Math.sqrt(1 - k) : raw[i]!;
    }
  }
  return b;
}

/** Slow, uneven strength, about 1: gusts and shaking. */
function unevenLoop(ctx: BaseAudioContext, hz: number, depth: number): AudioBuffer {
  const rate = 3000;
  const n = rate * 11;
  const b = ctx.createBuffer(1, n, rate);
  const d = b.getChannelData(0);
  const waves = Array.from({ length: 9 }, () => ({ turns: Math.round(11 * hz * (0.35 + 1.3 * Math.random())), phase: Math.random() * 6.283 }));
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const w of waves) s += Math.sin((6.2832 * w.turns * i) / n + w.phase);
    d[i] = (s / 3) * depth;
  }
  return b;
}

// How a fast-jet pilot breathes into the mask: slow and even in the cruise, quick when working, and under g the straining drill (a breath held
// against the load for about three seconds, then a quick snatch of air).

/** How hard the load makes the pilot work, 0..1. */
const strainOf = (nz: number): number => Math.min(1, Math.max(0, (nz - 2.2) / 4.5));

interface Breath { inS: number; holdS: number; outS: number; restS: number; loudness: number; outLoudness: number }

function breathOf(strain: number, nz: number): Breath {
  if (nz > 4) return { inS: 0.4, holdS: 2.6, outS: 0.35, restS: 0.05, loudness: 0.42, outLoudness: 1.1 };
  return {
    inS: 1.25 - 0.55 * strain, holdS: 0.12, outS: 1.3 - 0.5 * strain, restS: 1.3 * (1 - strain) ** 2 + 0.15, loudness: 0.13 + 0.16 * strain, outLoudness: 0.6,
  };
}

interface Layer { gain: GainNode; filter: BiquadFilterNode }

export class CockpitSound {
  private readonly airflow: Layer;
  private readonly conditioning: Layer;
  private readonly rough: Layer;
  private readonly shake: Layer;
  private readonly roll: Layer;
  private readonly blow: Layer;
  private readonly rain: Layer;
  private readonly fans: GainNode;
  private readonly breathIn: GainNode;
  private readonly breathNoise: AudioBuffer;
  private nextBreath = 0;
  private strain = 0;

  constructor(private readonly ctx: BaseAudioContext, mix: SoundMix, private readonly breathes: boolean) {
    const pink = pinkLoop(ctx, 9);
    let n = 0;
    const layer = (type: BiquadFilterType, hz: number, q: number, out: AudioNode): Layer => {
      const src = ctx.createBufferSource();
      src.buffer = pink;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = hz;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(out);
      // Each layer from its own place in the loop, and each at its own pace, so that they never line up.
      src.playbackRate.value = 1 + 0.013 * n;
      src.start(0, (n++ * 1.37) % 9);
      return { gain, filter };
    };
    const uneven = (hz: number, depth: number): GainNode => {
      const through = ctx.createGain();
      const src = ctx.createBufferSource();
      src.buffer = unevenLoop(ctx, hz, depth);
      src.loop = true;
      src.connect(through.gain);
      src.start();
      return through;
    };
    const gusts = uneven(0.7, 0.14);
    gusts.connect(mix.cabin);
    const shaking = uneven(9, 0.5);
    shaking.connect(mix.body);

    this.airflow = layer('bandpass', 600, 0.45, gusts);
    this.conditioning = layer('bandpass', 1500, 0.5, mix.cabin);
    this.rough = layer('bandpass', 210, 0.7, shaking);
    this.shake = layer('lowpass', 120, 0, shaking);
    this.roll = layer('lowpass', 150, 0, mix.body);
    this.blow = layer('bandpass', 1300, 0.8, mix.cabin);
    this.rain = layer('bandpass', 2400, 0.5, mix.cabin);
    this.breathIn = ctx.createGain();
    this.breathIn.connect(mix.headset);
    this.breathNoise = pink;

    // The avionics run on 400-cycle current, and the intercom picks a little of it up.
    this.fans = ctx.createGain();
    this.fans.gain.value = 0;
    for (const [hz, g] of [[400, 1], [800, 0.4], [1200, 0.25]] as const) {
      const osc = ctx.createOscillator();
      osc.frequency.value = hz;
      const a = ctx.createGain();
      a.gain.value = g;
      osc.connect(a).connect(this.fans);
      osc.start();
    }
    this.fans.connect(mix.headset);
  }

  update(s: CabinState, inCockpit: boolean): void {
    const t = this.ctx.currentTime;
    const on = s.alive ? 1 : 0;
    const v = s.casMs / FULL_CAS_MS;
    const q = Math.min(v * v, 2.2);
    const set = (l: Layer, gain: number, hz?: number, ease = 0.1): void => {
      l.gain.gain.setTargetAtTime(gain * on, t, ease);
      if (hz) l.filter.frequency.setTargetAtTime(hz, t, ease);
    };
    set(this.airflow, LEVEL.airflow * q ** 0.85, 420 + 480 * Math.min(v, 1.4));
    // The engines' bleed air blows the cabin: at idle less of it, and nothing once they stop.
    set(this.conditioning, LEVEL.conditioning * Math.min(1, s.rpm * 1.25), undefined, 0.6);
    set(this.rough, (LEVEL.gear * s.gear * Math.min(1, v * 2.2) + LEVEL.airbrake * s.airbrake * Math.min(1, q * 2)) * (s.rollMs > 0 ? 0.5 : 1), 170 + 120 * v);
    set(this.shake, LEVEL.buffet * s.buffet, undefined, 0.06);
    const roll = Math.min(1, s.rollMs / 75);
    set(this.roll, LEVEL.roll * roll ** 0.8, 70 + 110 * roll);
    set(this.blow, LEVEL.blow * s.flapBlow, undefined, 0.3);
    set(this.rain, LEVEL.rain * s.rain * (0.35 + 0.65 * Math.min(1, v * 1.6)), 1900 + 1400 * Math.min(v, 1));
    this.fans.gain.setTargetAtTime(LEVEL.fans * on * Math.min(1, s.rpm * 2), t, 0.4);
    if (this.breathes) this.breathe(t, s, inCockpit && s.alive);
  }

  private breathe(t: number, s: CabinState, on: boolean): void {
    this.breathIn.gain.setTargetAtTime(on ? 1 : 0, t, 0.05);
    // Work and g leave the pilot short of breath for a while.
    this.strain = Math.max(this.strain * 0.9985, strainOf(s.nz));
    if (!on || t < this.nextBreath) return;
    const b = breathOf(this.strain, s.nz);
    this.puff(t, b.inS, 1250, b.loudness);
    this.puff(t + b.inS + b.holdS, b.outS, 620, b.loudness * b.outLoudness);
    this.nextBreath = t + b.inS + b.holdS + b.outS + b.restS * (0.85 + 0.3 * Math.random());
  }

  /** Air through the oxygen mask: the valve opens, it rushes, it eases off. */
  private puff(t: number, durS: number, hz: number, loudness: number): void {
    const { ctx } = this;
    const src = ctx.createBufferSource();
    src.buffer = this.breathNoise;
    src.playbackRate.value = 0.95 + 0.1 * Math.random();
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.1;
    f.frequency.setValueAtTime(hz * 0.8, t);
    f.frequency.linearRampToValueAtTime(hz * 1.15, t + durS * 0.4);
    f.frequency.linearRampToValueAtTime(hz * 0.85, t + durS);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loudness, t + Math.min(0.12, durS * 0.3));
    g.gain.linearRampToValueAtTime(loudness * 0.7, t + durS * 0.7);
    g.gain.linearRampToValueAtTime(0, t + durS);
    src.connect(f).connect(g).connect(this.breathIn);
    src.start(t, Math.random() * 6);
    src.stop(t + durS + 0.02);
    src.onended = () => g.disconnect();
  }
}
