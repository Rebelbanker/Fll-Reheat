// The sim's first sounds (build W3), made by the browser's Web Audio, no sound files: the Sidewinder's growl (it gets louder as the seeker
// sees more heat) and its steady lock tone, a whoosh at launch, a thump for each flare or chaff cartridge, and a thud for a burst (late and quiet
// when it is far away).
// Browsers only allow sound after the person has pressed a key or clicked, so it starts on the first key press. `?sound=0` turns it off.

export class Sound {
  private ctx: AudioContext | null = null;
  private growlGain: GainNode | null = null;
  private growlOsc: OscillatorNode | null = null;
  private lockGain: GainNode | null = null;
  private airbrakeGain: GainNode | null = null;
  private vulcanGain: GainNode | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private nextRwrToneAt = 0;

  constructor(private readonly enabled: boolean) {
    if (!enabled) return;
    const start = () => this.unlock();
    window.addEventListener('keydown', start);
    window.addEventListener('pointerdown', start);
  }

  private unlock(): void {
    if (this.ctx || !this.enabled) {
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(ctx.destination);
      // Growl: a buzzy low tone, warbling, through a soft filter.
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
      // Lock tone: a steady high note.
      const tone = ctx.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = 1150;
      this.lockGain = ctx.createGain();
      this.lockGain.gain.value = 0;
      tone.connect(this.lockGain).connect(this.master);
      tone.start();
      // A second of white noise for whooshes, thuds and continuous aerodynamic buffet.
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;

      // Continuous speedbrake wind-buffet loop (modulated by airbrakePos × airspeed).
      const abSrc = ctx.createBufferSource();
      abSrc.buffer = buf;
      abSrc.loop = true;
      const abFilter = ctx.createBiquadFilter();
      abFilter.type = 'bandpass';
      abFilter.frequency.value = 310;
      abFilter.Q.value = 0.9;
      this.airbrakeGain = ctx.createGain();
      this.airbrakeGain.gain.value = 0;
      abSrc.connect(abFilter).connect(this.airbrakeGain).connect(this.master);
      abSrc.start();

      // Continuous M61A1 20mm Vulcan rotary cannon buzz (~100 Hz firing rate sawtooth).
      const vOsc = ctx.createOscillator();
      vOsc.type = 'sawtooth';
      vOsc.frequency.value = 98;
      const vFilt = ctx.createBiquadFilter();
      vFilt.type = 'bandpass';
      vFilt.frequency.value = 420;
      vFilt.Q.value = 1.4;
      this.vulcanGain = ctx.createGain();
      this.vulcanGain.gain.value = 0;
      vOsc.connect(vFilt).connect(this.vulcanGain).connect(this.master);
      vOsc.start();
    } catch {
      this.ctx = null;
    }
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

  private burstOfNoise(delayS: number, durS: number, cutoffHz: number, volume: number): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = cutoffHz;
    const g = this.ctx.createGain();
    const t = this.ctx.currentTime + delayS;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(volume, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0005, t + durS);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + durS + 0.05);
  }

  /** A dispenser firing a cartridge: a short, dull thump. */
  pop(): void {
    this.burstOfNoise(0, 0.12, 900, 0.3);
  }

  /** A bomb leaving the rack: a dull clunk. */
  clunk(): void {
    this.burstOfNoise(0, 0.22, 500, 0.35);
  }

  /** A round hits the jet: a sharp crack over a dull thud, louder for a harder hit (`strength` 0 to 1). */
  thump(strength: number): void {
    const k = Math.max(0.2, Math.min(1, strength));
    this.burstOfNoise(0, 0.25, 220, 0.5 * k);
    this.burstOfNoise(0, 0.07, 3500, 0.35 * k);
  }

  /** A cannon burst from `distanceM` away: a ripple of short cracks lasting `durS` (the sound arrives late from far off). */
  cannon(distanceM: number, durS: number): void {
    const vol = Math.min(0.5, 700 / Math.max(distanceM, 250));
    if (vol < 0.03) return;
    const lag = Math.min(distanceM / 340, 8);
    const n = Math.min(14, Math.max(3, Math.round(durS * 8)));
    for (let i = 0; i < n; i++) this.burstOfNoise(lag + (i * durS) / n, 0.06, 2500, vol * (0.7 + 0.3 * Math.random()));
  }

  launch(): void {
    this.burstOfNoise(0, 1.1, 2500, 0.5);
  }

  /** A burst `distanceM` away: sound takes time to arrive and fades with distance. */
  boom(distanceM: number): void {
    const vol = Math.min(0.9, 1200 / Math.max(distanceM, 300));
    if (vol < 0.02) return;
    this.burstOfNoise(Math.min(distanceM / 340, 20), 1.6, 300, vol);
  }

  /** Cockpit ICS headset mic-click squelch before a WSO/RIO callout (plus brief double-chirp on urgent warnings). */
  intercom(urgent = false): void {
    if (!this.ctx || !this.noise || !this.master) return;
    const t = this.ctx.currentTime;
    // Bandpass radio squelch pop (35 ms)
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
      // Short 2-tone cockpit attention beep (960 Hz -> 1280 Hz)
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

  /** Continuous aerodynamic rumble when airbrakes are extended at speed. */
  airbrake(pos: number, tasMs: number, on: boolean): void {
    if (!this.ctx || !this.airbrakeGain) return;
    const spd = Math.max(0, Math.min(1, (tasMs - 55) / 220));
    const g = on ? pos * spd * 0.28 : 0;
    this.airbrakeGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.08);
  }

  /** Continuous 6,000 rpm M61A1 20mm Vulcan cannon brrrt while trigger is held. */
  vulcan(firing: boolean): void {
    if (!this.ctx || !this.vulcanGain) return;
    this.vulcanGain.gain.setTargetAtTime(firing ? 0.34 : 0, this.ctx.currentTime, 0.018);
  }

  /** Hydraulic thump & whine when cycling landing gear or flaps. */
  gearClunk(): void {
    this.burstOfNoise(0, 0.24, 340, 0.32);
    this.burstOfNoise(0.16, 0.14, 720, 0.18);
  }

  /** Transonic pressure thump when crossing Mach 1.0. */
  sonicBoom(): void {
    this.burstOfNoise(0, 0.45, 190, 0.42);
  }

  /** Distinct Sky Guardian / APR-36 RWR audio alerts (search chirp, lock pulse, urgent missile-launch warble). */
  rwrTone(level: 'none' | 'search' | 'lock' | 'launch', nowS: number): void {
    if (!this.ctx || !this.master || level === 'none') return;
    if (nowS < this.nextRwrToneAt) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (level === 'launch') {
      // Piercing alternating high-low warble every 0.26 s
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
      // Rapid crisp pulse-Doppler lock beep every 0.48 s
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
      // Soft periodic search radar sweep ping every 2.8 s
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
    src.connect(f).connect(g).connect(this.master);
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
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.38);
  }

  /** Distinct 1986 UHF military radio squelch burst for AWACS (MAGIC 01) & GCI (LOKI) transmissions. */
  radioSquelch(urgent = false): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime;
    // Bandpass white-noise UHF squelch burst (1.6 kHz, narrow radio bandwidth)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1650;
    f.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(urgent ? 0.14 : 0.09, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.12);

    // Subtle crisp carrier tone pip (higher dual-tone for urgent POP-UP / MERGED)
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(urgent ? 1280 : 940, t);
    if (urgent) osc.frequency.setValueAtTime(1520, t + 0.045);
    og.gain.setValueAtTime(0.0005, t);
    og.gain.linearRampToValueAtTime(urgent ? 0.075 : 0.045, t + 0.008);
    og.gain.exponentialRampToValueAtTime(0.0005, t + (urgent ? 0.095 : 0.06));
    osc.connect(og).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.11);
  }

  pause(paused: boolean): void {
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') void this.ctx.suspend();
    else if (!paused && this.ctx.state === 'suspended') void this.ctx.resume();
  }
}
