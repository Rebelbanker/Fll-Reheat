// Procedural Web Audio soundscape (zero external audio files, 100% self-contained in Play-Full-Reheat.html):
//  - soundMix.ts: who hears what. In the cockpit a helmet and earplugs cover the ears; outside everything is open. Every sound here goes to one of its ways.
//  - cockpitSound.ts: airflow, cabin conditioning, buffet, runway, rain, breathing. worldSound.ts: bombs, guns, rockets, from afar and late.
//  - engineAudio.ts: the player's engines and, outside, the jets nearby
//  - Here: what the aircraft itself does (switches, gear, racks, hits), the warning tones and the radio's clicks
// Browsers only allow audio after a user gesture, so unlock happens on first key/click. `?sound=0` turns it off.

import type { Object3D, PerspectiveCamera } from 'three';
import type { AircraftSpec } from '../sim';
import type { Vec3 } from '../sim';
import { CockpitSound } from './cockpitSound';
import { EngineAudio, OtherJets, type EngineAudioFrame, type OtherJet } from './engineAudio';
import { SoundMix } from './soundMix';
import { WorldSound } from './worldSound';

export interface EngineAudioInput {
  /** Reheat / afterburner fraction (0..1). */
  reheat: number;
  /** Mean spool speed of the engines, 0..1. */
  rpm: number;
  /** Landing gear, 0 up to 1 down. */
  gear: number;
  /** Calibrated airspeed (m/s) for dynamic-pressure wind rush. */
  casMs: number;
  /** True airspeed (m/s). */
  tasMs: number;
  /** Angle of attack (degrees) for aerodynamic buffet. */
  aoaDeg: number;
  /** Shaking near the stall, 0..1, for aircraft that model it; otherwise worked out from the angle of attack. */
  buffet?: number;
  /** Normal G-load for anti-G suit hiss / breathing strain. */
  nz: number;
  /** Ground speed (m/s) when weight-on-wheels. */
  groundSpeedMs: number;
  weightOnWheels: boolean;
  /** True in F1 cockpit view (muffles exterior roar, emphasizes wind/avionics/buffet). */
  inCockpit: boolean;
  /** Distance from camera to aircraft (m), 0 in cockpit, > 0 in external/fly-by cameras. */
  cameraDistM: number;
  /** Mach number for transonic shock buffet rumble. */
  mach?: number;
  /** Blown-flap bleed air intensity (0..1) when flaps are extended on blown-flap aircraft. */
  flapBlowActive?: number;
  /** False when crashed or engines completely dead. */
  alive: boolean;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private growlGain: GainNode | null = null;
  private growlOsc: OscillatorNode | null = null;
  private lockGain: GainNode | null = null;
  private vulcanGain: GainNode | null = null;

  private jets: EngineAudio | null = null;
  /** The audio context before the first key or click: the engines' sounds are made in it while the game loads. */
  private early: SoundMix | null = null;
  private others: OtherJets | null = null;

  private mix: SoundMix | null = null;
  private cabin: CockpitSound | null = null;
  private world: WorldSound | null = null;
  /** What the pilot hears in the headset: tones and clicks. */
  private master: GainNode | null = null;
  private airbrakePos = 0;
  private rain = 0;
  private noise: AudioBuffer | null = null;
  private nextRwrToneAt = 0;
  private nextPullUpAt = 0;
  private nextOverspeedAt = 0;
  private nextMasterCautionAt = 0;
  private prevReheatOn = false;
  private prevReheatStage: 0 | 1 | 2 = 0;

  constructor(private readonly enabled: boolean) {
    if (!enabled) return;
    const start = () => this.unlock();
    window.addEventListener('keydown', start);
    window.addEventListener('pointerdown', start);
  }

  /** The noises everything is mixed from take a moment to make: do it while the game loads, not on the first key. */
  private makeNoises(mix: SoundMix): void {
    this.cabin ??= new CockpitSound(mix.ctx, mix, !/[?&]breath=0/.test(window.location.search));
    this.world ??= new WorldSound(mix.ctx, () => mix.world);
  }

  private open(): SoundMix {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    return new SoundMix(new Ctx());
  }

  /** Give the player's aircraft its engines. Await it while the game loads: it makes the noise they are mixed from, a few milliseconds at a time. */
  async attachEngines(spec: AircraftSpec, jet: Object3D, camera: PerspectiveCamera, nextFrame: () => Promise<unknown>): Promise<void> {
    if (!this.enabled || this.jets) return;
    try {
      if (!this.mix) this.early ??= this.open();
      this.makeNoises((this.mix ?? this.early)!);
      await nextFrame();
      const jets = new EngineAudio((this.mix ?? this.early)!, spec, jet, camera, () => this.boomGoingBy());
      while (jets.prepare()) await nextFrame();
      this.jets = jets;
      this.others = new OtherJets((this.mix ?? this.early)!, camera, () => this.boomGoingBy());
    } catch (err) {
      console.warn('No engine sound.', err);
    }
  }

  /** The engines, every frame, once the camera and the jet are where they will be drawn. */
  engines(f: EngineAudioFrame & { others?: Iterable<OtherJet>; ears: { pos: Vec3; vel: Vec3; right: Vec3 }; distanceM: number; warp: number }): void {
    if (!this.mix) return;
    this.mix.look({ inCockpit: f.inCockpit, distanceM: f.distanceM });
    if (this.world) {
      this.world.ears = f.ears;
      this.world.warp = f.warp;
      this.world.inCockpit = f.inCockpit;
    }
    this.jets?.update(f);
    if (f.others) this.others?.update(f.others, f);
  }

  /** The jet was put somewhere else. */
  resetEngines(): void {
    this.jets?.reset();
    this.others?.reset();
    this.mix?.dropWorld();
  }

  /** For the check tools. */
  get enginesHeard(): EngineAudio['state'] | null {
    return this.jets?.state ?? null;
  }

  private unlock(): void {
    if (this.ctx || !this.enabled) {
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const mix = this.early ?? this.open();
      const ctx = mix.ctx as AudioContext;
      this.early = null;
      this.ctx = ctx;
      this.mix = mix;
      this.master = ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(mix.headset);
      if (ctx.state === 'suspended') void ctx.resume();

      // 2 seconds of white noise for continuous loops & percussive effects (reduces audible loop seam)
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;

      // ---- Sidewinder IR seeker growl & lock tone ----
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 180;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 23;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 40;
      lfo.connect(lfoGain).connect(osc.frequency);
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 900;
      this.growlGain = ctx.createGain();
      this.growlGain.gain.value = 0;
      osc.connect(filter).connect(this.growlGain).connect(this.master);
      osc.start();
      lfo.start();
      this.growlOsc = osc;

      const tone = ctx.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = 1150;
      this.lockGain = ctx.createGain();
      this.lockGain.gain.value = 0;
      tone.connect(this.lockGain).connect(this.master);
      tone.start();

      this.makeNoises(mix);

      // ---- Continuous M61A1 20mm Vulcan rotary cannon buzz ----
      const vOsc = ctx.createOscillator();
      vOsc.type = 'sawtooth';
      vOsc.frequency.value = 98;
      const vFilt = ctx.createBiquadFilter();
      vFilt.type = 'bandpass';
      vFilt.frequency.value = 420;
      vFilt.Q.value = 1.4;
      this.vulcanGain = ctx.createGain();
      this.vulcanGain.gain.value = 0;
      vOsc.connect(vFilt).connect(this.vulcanGain).connect(mix.body);
      vOsc.start();

    } catch (err) {
      console.warn('No sound.', err);
      this.ctx = null;
    }
  }

  /** What the cockpit hears of the flight, and the reheat lighting, every frame. */
  engine(inp: EngineAudioInput): void {
    if (!this.ctx || !this.cabin) return;
    const kias = inp.casMs / 0.514444;
    const mach = inp.mach ?? 0;
    const air = !inp.weightOnWheels;
    const stall = inp.buffet ?? Math.max(0, Math.min(1, (Math.abs(inp.aoaDeg) - 12.5) / 10));
    const fast = kias > 740 ? Math.min(0.45, (kias - 740) / 360) * 0.5 : 0;
    const transonic = mach > 0.95 && mach < 1.06 ? Math.sin(((mach - 0.95) / 0.11) * Math.PI) * 0.35 : 0;
    this.cabin.update({
      casMs: inp.casMs, rpm: inp.rpm, buffet: air ? Math.min(1, stall + fast + transonic) : 0, rollMs: air ? 0 : Math.max(0, inp.groundSpeedMs - 2),
      gear: inp.gear, airbrake: this.airbrakePos, flapBlow: inp.flapBlowActive ?? 0, rain: this.rain, nz: inp.nz, alive: inp.alive,
    }, inp.inCockpit);

    const reheat = inp.alive ? Math.max(0, Math.min(1, inp.reheat)) : 0;
    const reheatOn = reheat > 0.12;
    // In the seat it is a shove in the back and a soft thump; outside the light-off itself is heard.
    if (reheatOn && !this.prevReheatOn) this.bodyNoise(0, 0.4, 130, 0.3);
    this.prevReheatOn = reheatOn;
    const stage: 0 | 1 | 2 = reheat > 0.60 ? 2 : reheat > 0.05 ? 1 : 0;
    if (stage !== this.prevReheatStage) {
      if (inp.inCockpit && inp.alive) this.switchClick(stage === 2);
      this.prevReheatStage = stage;
    }
  }

  /** Tactile 1986 mechanical cockpit switch audio (`toggle` | `heavy` | `rotary` | `osb`, or legacy boolean). */
  switchClick(style: boolean | 'toggle' | 'heavy' | 'rotary' | 'osb' = false): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const mode = style === true ? 'heavy' : style === false ? 'toggle' : style;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = mode === 'heavy' ? 1050 : mode === 'rotary' ? 2200 : mode === 'osb' ? 2900 : 1900;
    const g = this.ctx.createGain();
    const vol = mode === 'heavy' ? 0.22 : mode === 'rotary' ? 0.16 : mode === 'osb' ? 0.085 : 0.14;
    const dur = mode === 'heavy' ? 0.036 : mode === 'osb' ? 0.015 : 0.022;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f).connect(g).connect(this.mix!.body);
    src.start(t);
    src.stop(t + dur + 0.008);
    if (mode === 'heavy') {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, t);
      osc.frequency.exponentialRampToValueAtTime(95, t + 0.03);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.14, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.034);
      osc.connect(og).connect(this.mix!.body);
      osc.start(t);
      osc.stop(t + 0.04);
    } else if (mode === 'rotary') {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(640, t);
      osc.frequency.exponentialRampToValueAtTime(320, t + 0.018);
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.08, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.022);
      osc.connect(og).connect(this.mix!.body);
      osc.start(t);
      osc.stop(t + 0.025);
    } else if (mode === 'osb') {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 1420;
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.04, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.018);
      osc.connect(og).connect(this.mix!.body);
      osc.start(t);
      osc.stop(t + 0.022);
    }
  }

  /** Subdued cockpit hydraulic actuator servo whine for bay doors and flap transit. */
  hydraulicTransit(durS = 0.52): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.linearRampToValueAtTime(330, t + durS * 0.35);
    osc.frequency.linearRampToValueAtTime(280, t + durS);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 560;
    f.Q.value = 2.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0008, t);
    g.gain.linearRampToValueAtTime(0.045, t + 0.05);
    g.gain.setValueAtTime(0.04, t + durS - 0.07);
    g.gain.exponentialRampToValueAtTime(0.0008, t + durS);
    osc.connect(f).connect(g).connect(this.mix!.body);
    osc.start(t);
    osc.stop(t + durS + 0.02);
  }

  /** Rain on the canopy. */
  rainPatter(precip: number, _casMs: number, inCockpit: boolean, alive: boolean): void {
    this.rain = alive && inCockpit ? Math.max(0, Math.min(1, (precip - 0.12) / 0.75)) : 0;
  }

  /** Pressurized Halon fire-extinguisher bottle discharge burst. */
  halonHiss(): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(2600, t);
    f.frequency.exponentialRampToValueAtTime(1400, t + 0.65);
    f.Q.value = 1.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0008, t + 0.68);
    src.connect(f).connect(g).connect(this.mix!.body);
    src.start(t);
    src.stop(t + 0.7);
  }

  /** Touchdown main-wheel tyre chirp + oleo strut thump. */
  touchdownChirp(sinkMs = 2.0): void {
    if (!this.ctx || !this.master) return;
    const k = Math.max(0.4, Math.min(1.0, sinkMs / 4.5));
    this.bodyNoise(0, 0.28, 190, 0.75 * k);
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1650, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.09 * k, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.15);
    osc.connect(g).connect(this.mix!.body);
    osc.start(t);
    osc.stop(t + 0.16);
  }

  /** RAF Cockpit Master Caution / Bingo attention-getter dual chime. */
  masterCaution(nowS: number): void {
    if (!this.ctx || !this.master || nowS < this.nextMasterCautionAt) return;
    this.nextMasterCautionAt = nowS + 4.5;
    const t = this.ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = i === 0 ? 780 : 620;
      const g = this.ctx.createGain();
      const ts = t + i * 0.14;
      g.gain.setValueAtTime(0.0005, ts);
      g.gain.linearRampToValueAtTime(0.11, ts + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0005, ts + 0.12);
      osc.connect(g).connect(this.master);
      osc.start(ts);
      osc.stop(ts + 0.13);
    }
  }

  /** Urgent low-altitude terrain clearance / TFR PULL-UP swept whoop tone. */
  pullUpTone(nowS: number): void {
    if (!this.ctx || !this.master || nowS < this.nextPullUpAt) return;
    this.nextPullUpAt = nowS + 0.55;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(1260, t + 0.24);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0005, t);
    g.gain.linearRampToValueAtTime(0.12, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.26);
    osc.connect(f).connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.27);
  }

  /** Mechanical cockpit overspeed clacker when exceeding structural Vmo placard. */
  overspeedClacker(nowS: number): void {
    if (!this.ctx || !this.master || nowS < this.nextOverspeedAt) return;
    this.nextOverspeedAt = nowS + 0.22;
    this.click(0.045, 1900, 0.5);
  }

  private click(durS: number, hz: number, volume: number): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = hz;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(volume, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + durS);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + durS + 0.01);
  }

  /** The seeker tone: `level` 0 (silent) to 1 (the seeker sees a strong target), `locked` gives the steady lock tone instead. */
  seeker(level: number, locked: boolean, on: boolean): void {
    if (!this.ctx || !this.growlGain || !this.lockGain || !this.growlOsc) return;
    const t = this.ctx.currentTime;
    const g = on && !locked ? 0.05 + 0.25 * Math.max(0, Math.min(1, level)) : 0;
    this.growlGain.gain.setTargetAtTime(g, t, 0.05);
    this.growlOsc.frequency.setTargetAtTime(170 + 140 * Math.max(0, Math.min(1, level)), t, 0.1);
    this.lockGain.gain.setTargetAtTime(on && locked ? 0.12 : 0, t, 0.03);
  }

  /** A thud or a crack in the airframe. */
  private bodyNoise(delayS: number, durS: number, cutoffHz: number, volume: number): void {
    if (!this.ctx || !this.noise || !this.mix) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = cutoffHz;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime + delayS;
    g.gain.setValueAtTime(0, t);
    // The duller the thud, the less of the noise is left to hear: make up for it.
    g.gain.linearRampToValueAtTime(volume * Math.min(3.2, Math.max(1, Math.sqrt(2400 / cutoffHz))), t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0005, t + durS);
    src.connect(f).connect(g).connect(this.mix.body);
    src.start(t, Math.random());
    src.stop(t + durS + 0.05);
  }

  /** A dispenser firing a cartridge: a short, dull thump. */
  pop(): void {
    this.bodyNoise(0, 0.12, 900, 0.3);
  }

  /** A bomb leaving the rack: a dull clunk. */
  clunk(): void {
    this.bodyNoise(0, 0.22, 500, 0.35);
  }

  /** A round hits the jet: a sharp crack over a dull thud, louder for a harder hit (`strength` 0 to 1). */
  thump(strength: number): void {
    const k = Math.max(0.2, Math.min(1, strength));
    this.bodyNoise(0, 0.6, 220, 1.1 * k);
    this.bodyNoise(0, 0.12, 3500, 0.8 * k);
  }

  /** A missile leaving our own rail: the motor tears past the canopy. */
  launch(): void {
    if (!this.ctx || !this.mix || !this.world) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.world.rockets;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.85, this.ctx.currentTime);
    g.gain.setTargetAtTime(0, this.ctx.currentTime + 0.35, 0.45);
    src.connect(g).connect(this.mix.body);
    src.start();
  }

  /** Something blew up at `pos`, as strong as `kg` of TNT. It is heard when its sound gets here, if it ever does. */
  explosion(pos: Vec3, kg: number): void {
    this.world?.explosion(pos, kg);
  }

  /** Our own jet blew up or hit the ground. */
  explosionHere(): void {
    if (this.mix) this.world?.explosionHere(this.mix.own, 0.95);
  }

  /** Somebody else's missile left its rail. */
  motor(pos: Vec3, big: boolean): void {
    this.world?.motor(pos, big);
  }

  /** Somebody else's cannon. */
  cannon(pos: Vec3, durS: number): void {
    this.world?.burst(pos, durS, Math.min(14, Math.max(3, Math.round(durS * 18))));
  }

  /** One round from a ship's or a ground gun. */
  gunRound(pos: Vec3, caliberMm: number): void {
    this.world?.round(pos, caliberMm);
  }

  /** Cockpit ICS headset mic-click squelch before a WSO/RIO callout (plus brief double-chirp on urgent warnings). */
  intercom(urgent = false): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1550;
    bp.Q.value = 2.6;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.linearRampToValueAtTime(urgent ? 0.24 : 0.16, t + 0.006);
    ng.gain.exponentialRampToValueAtTime(0.0005, t + 0.042);
    src.connect(bp).connect(ng).connect(this.master);
    src.start(t);
    src.stop(t + 0.05);

    if (urgent) {
      for (let k = 0; k < 2; k++) {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.value = k === 0 ? 960 : 1280;
        const g = this.ctx.createGain();
        const ts = t + k * 0.085;
        g.gain.setValueAtTime(0.0001, ts);
        g.gain.linearRampToValueAtTime(0.14, ts + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0005, ts + 0.072);
        osc.connect(g).connect(this.master);
        osc.start(ts);
        osc.stop(ts + 0.08);
      }
    }
  }

  /** Airbrakes: the air tearing at them shakes the jet (cockpitSound.ts). */
  airbrake(pos: number, _tasMs: number, on: boolean): void {
    this.airbrakePos = on ? pos : 0;
  }

  /** Somebody is talking on the intercom or the radio: the cabin steps back. */
  talking(on: boolean): void {
    (this.mix ?? this.early)?.talk(on);
  }

  /** Continuous 6,000 rpm M61A1 20mm Vulcan cannon brrrt while trigger is held. */
  vulcan(firing: boolean): void {
    if (!this.ctx || !this.vulcanGain) return;
    this.vulcanGain.gain.setTargetAtTime(firing ? 0.34 : 0, this.ctx.currentTime, 0.018);
  }

  /** Hydraulic thump & whine when cycling landing gear or flaps. */
  gearClunk(): void {
    this.bodyNoise(0, 0.24, 340, 0.32);
    this.bodyNoise(0.16, 0.14, 720, 0.18);
  }

  /** Brake parachute mortar pop, fabric billow, and harness arrest tug. */
  brakeChute(): void {
    this.bodyNoise(0, 0.14, 780, 0.38);
    this.bodyNoise(0.06, 0.45, 420, 0.28);
    this.bodyNoise(0.14, 0.22, 160, 0.30);
  }

  /** The two bangs of a sonic boom going by, under the library's own pressure wave, which small speakers can't play. */
  private boomGoingBy(): void {
    if (!this.mix || !this.world) return;
    this.world.explosionHere(this.mix.own, 0.5, 2.4);
    window.setTimeout(() => this.mix && this.world?.explosionHere(this.mix.own, 0.45, 2.1), 110);
  }

  /** Distinct Sky Guardian / APR-36 RWR audio alerts (search chirp, lock pulse, urgent missile-launch warble). */
  rwrTone(level: 'none' | 'search' | 'lock' | 'launch', nowS: number): void {
    if (!this.ctx || !this.master || level === 'none') return;
    if (nowS < this.nextRwrToneAt) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (level === 'launch') {
      this.nextRwrToneAt = nowS + 0.26;
      osc.type = 'square';
      osc.frequency.setValueAtTime(1480, t);
      osc.frequency.setValueAtTime(1960, t + 0.11);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.13, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.22);
      osc.connect(g).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.23);
    } else if (level === 'lock') {
      this.nextRwrToneAt = nowS + 0.48;
      osc.type = 'triangle';
      osc.frequency.value = 1120;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.10, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.12);
      osc.connect(g).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.13);
    } else {
      this.nextRwrToneAt = nowS + 2.8;
      osc.type = 'sine';
      osc.frequency.value = 660;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.05, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.07);
      osc.connect(g).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.08);
    }
  }

  /** Martin-Baker ejection seat cartridge blast + rocket roar. */
  ejectionBoom(): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1400, t);
    f.frequency.exponentialRampToValueAtTime(180, t + 1.1);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.65, t + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.15);
    src.connect(f).connect(g).connect(this.mix!.body);
    src.start(t);
    src.stop(t + 1.2);
  }

  /** Nearby proximity flak crack / naval shell impact thump. */
  flakBurst(intensity = 0.5): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 260;
    f.Q.value = 0.7;
    const g = this.ctx.createGain();
    const amp = Math.min(0.45, Math.max(0.08, intensity * 0.4));
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
    src.connect(f).connect(g).connect(this.mix!.body);
    src.start(t);
    src.stop(t + 0.38);
  }

  /** Distinct 1986 UHF military radio squelch burst for AWACS (MAGIC 01), GCI (LOKI), Flight UHF & ATC transmissions. */
  radioSquelch(urgent = false, isTail = false): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = isTail ? 2100 : 1650;
    f.Q.value = isTail ? 2.4 : 1.8;
    const g = this.ctx.createGain();
    const dur = isTail ? 0.068 : 0.11;
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(isTail ? 0.065 : urgent ? 0.13 : 0.085, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.01);

    if (isTail) return; // release tail is pure brief static "kshh" without a wake chirp

    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(urgent ? 1280 : 940, t);
    if (urgent) osc.frequency.setValueAtTime(1520, t + 0.045);
    og.gain.setValueAtTime(0.0005, t);
    og.gain.linearRampToValueAtTime(urgent ? 0.072 : 0.042, t + 0.008);
    og.gain.exponentialRampToValueAtTime(0.0005, t + (urgent ? 0.095 : 0.055));
    osc.connect(og).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.105);
  }

  /** Distance-delayed thunderstorm crack & deep rolling rumble (343 m/s propagation). */
  thunder(distanceM: number, strength = 1, pan = 0): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const delay = Math.max(0.05, Math.min(18, Math.max(0, distanceM) / 343));
    const t = this.ctx.currentTime + delay;
    const distAtt = Math.max(0.18, Math.min(1.0, 4200 / Math.max(distanceM, 1800)));
    const amp = Math.min(0.85, 0.55 * strength * distAtt);
    const out = this.ctx.createStereoPanner();
    out.pan.value = Math.max(-0.85, Math.min(0.85, pan));
    out.connect(distanceM < 200 ? this.mix!.body : this.mix!.world);

    // Sharp initial thunderclap crack (brighter when close)
    if (distanceM < 9000) {
      const crack = this.ctx.createBufferSource();
      crack.buffer = this.noise;
      const cf = this.ctx.createBiquadFilter();
      cf.type = 'bandpass';
      cf.frequency.setValueAtTime(190, t);
      cf.Q.value = 0.7;
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.001, t);
      cg.gain.linearRampToValueAtTime(amp * 0.75, t + 0.03);
      cg.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      crack.connect(cf).connect(cg).connect(out);
      crack.start(t);
      crack.stop(t + 0.60);
    }

    // Deep sub-bass rolling echo (multiple reflections through mountain valleys & clouds)
    const roll = this.ctx.createBufferSource();
    roll.buffer = this.noise;
    roll.loop = true;
    const rf = this.ctx.createBiquadFilter();
    rf.type = 'lowpass';
    rf.frequency.setValueAtTime(145 * distAtt + 55, t);
    rf.frequency.exponentialRampToValueAtTime(38, t + 3.8);
    const rg = this.ctx.createGain();
    rg.gain.setValueAtTime(0.001, t);
    rg.gain.linearRampToValueAtTime(amp, t + 0.14);
    rg.gain.setValueAtTime(amp * 0.62, t + 0.85);
    rg.gain.linearRampToValueAtTime(amp * 0.72, t + 1.15);
    rg.gain.exponentialRampToValueAtTime(0.0008, t + 4.1);
    roll.connect(rf).connect(rg).connect(out);
    roll.start(t);
    roll.stop(t + 4.2);
  }

  pause(paused: boolean): void {
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') void this.ctx.suspend();
    else if (!paused && this.ctx.state === 'suspended') void this.ctx.resume();
  }
}
