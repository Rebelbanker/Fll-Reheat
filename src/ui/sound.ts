// The sim's first sounds (build W3), made by the browser's Web Audio, no sound files: the Sidewinder's growl (it gets louder as the seeker
// sees more heat) and its steady lock tone, a whoosh at launch, a thump for each flare or chaff cartridge, and a thud for a burst (late and quiet
// when it is far away).
// Browsers only allow sound after the person has pressed a key or clicked, so it starts on the first key press. `?sound=0` turns it off.

export class Sound {
  private ctx: AudioContext | null = null;
  private growlGain: GainNode | null = null;
  private growlOsc: OscillatorNode | null = null;
  private lockGain: GainNode | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;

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
      // A second of white noise for whooshes and thuds.
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;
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

  pause(paused: boolean): void {
    if (!this.ctx) return;
    if (paused && this.ctx.state === 'running') void this.ctx.suspend();
    else if (!paused && this.ctx.state === 'suspended') void this.ctx.resume();
  }
}
