// Procedural Web Audio soundscape (zero external audio files, 100% self-contained in Play-Full-Reheat.html):
//  - Continuous twin-jet turbine whine + exhaust roar + afterburner light-off thump & crackling reheat
//  - Dynamic pressure (q) cockpit wind rush, high-AoA/low-level buffet rumble, runway rolling rumble, G-suit strain
//  - Sidewinder IR seeker growl & lock tone, M61A1 Vulcan cannon brrrt, missile launch, bomb clunk, chaff/flare pops,
//    distant flak/explosions with speed-of-sound delay, sonic boom, gear hydraulic clunk, tyre touchdown chirp
//  - Sky Guardian / APR-36 RWR search/lock/launch tones, RAF cockpit warnings (Master Caution, Pull-Up, Overspeed clacker)
//  - Distinct ICS intercom click & UHF AWACS/GCI/ATC radio squelch.
// Browsers only allow audio after a user gesture, so unlock happens on first key/click. `?sound=0` turns it off.

export interface EngineAudioInput {
  /** Normalized engine spool RPM (0 idle .. 1 full military/reheat). */
  rpm: number;
  /** Reheat / afterburner fraction (0..1). */
  reheat: number;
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
  /** Optional Doppler pitch multiplier (1.0 in cockpit/chase, ~0.75..1.35 in fly-by/tower). */
  doppler?: number;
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
  private airbrakeGain: GainNode | null = null;
  private vulcanGain: GainNode | null = null;

  // Continuous engine, reheat, wind, buffet & G-suit nodes
  private turbineOsc: OscillatorNode | null = null;
  private turbineOsc2: OscillatorNode | null = null;
  private turbineGain: GainNode | null = null;
  private jetFilter: BiquadFilterNode | null = null;
  private jetGain: GainNode | null = null;
  private reheatFilter: BiquadFilterNode | null = null;
  private reheatGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private buffetGain: GainNode | null = null;
  private gSuitGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  private master: GainNode | null = null;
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
      this.master.gain.value = 0.52;
      this.master.connect(ctx.destination);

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

      // ---- Continuous twin-jet compressor turbine whine (slightly detuned twin Olympus 320 / J79 harmonic pair) ----
      const tOsc1 = ctx.createOscillator();
      tOsc1.type = 'triangle';
      tOsc1.frequency.value = 340;
      const tOsc2 = ctx.createOscillator();
      tOsc2.type = 'sine';
      tOsc2.frequency.value = 684;
      const tFilt = ctx.createBiquadFilter();
      tFilt.type = 'bandpass';
      tFilt.frequency.value = 900;
      tFilt.Q.value = 1.4;
      this.turbineGain = ctx.createGain();
      this.turbineGain.gain.value = 0;
      tOsc1.connect(tFilt);
      tOsc2.connect(tFilt);
      tFilt.connect(this.turbineGain).connect(this.master);
      tOsc1.start();
      tOsc2.start();
      this.turbineOsc = tOsc1;
      this.turbineOsc2 = tOsc2;

      // ---- Continuous dry jet exhaust rumble ----
      const jSrc = ctx.createBufferSource();
      jSrc.buffer = buf;
      jSrc.loop = true;
      const jFilt = ctx.createBiquadFilter();
      jFilt.type = 'lowpass';
      jFilt.frequency.value = 260;
      this.jetGain = ctx.createGain();
      this.jetGain.gain.value = 0;
      jSrc.connect(jFilt).connect(this.jetGain).connect(this.master);
      jSrc.start();
      this.jetFilter = jFilt;

      // ---- Continuous afterburner / reheat roar & crackle ----
      const rSrc = ctx.createBufferSource();
      rSrc.buffer = buf;
      rSrc.loop = true;
      const rFilt = ctx.createBiquadFilter();
      rFilt.type = 'bandpass';
      rFilt.frequency.value = 165;
      rFilt.Q.value = 0.65;
      this.reheatGain = ctx.createGain();
      this.reheatGain.gain.value = 0;
      rSrc.connect(rFilt).connect(this.reheatGain).connect(this.master);
      rSrc.start();
      this.reheatFilter = rFilt;

      // ---- Dynamic pressure (q) cockpit wind rush ----
      const wSrc = ctx.createBufferSource();
      wSrc.buffer = buf;
      wSrc.loop = true;
      const wFilt = ctx.createBiquadFilter();
      wFilt.type = 'bandpass';
      wFilt.frequency.value = 920;
      wFilt.Q.value = 0.85;
      this.windGain = ctx.createGain();
      this.windGain.gain.value = 0;
      wSrc.connect(wFilt).connect(this.windGain).connect(this.master);
      wSrc.start();
      this.windFilter = wFilt;

      // ---- Low-frequency AoA / low-level turbulence / runway roll buffet rumble ----
      const bSrc = ctx.createBufferSource();
      bSrc.buffer = buf;
      bSrc.loop = true;
      const bFilt = ctx.createBiquadFilter();
      bFilt.type = 'lowpass';
      bFilt.frequency.value = 95;
      this.buffetGain = ctx.createGain();
      this.buffetGain.gain.value = 0;
      bSrc.connect(bFilt).connect(this.buffetGain).connect(this.master);
      bSrc.start();

      // ---- Anti-G suit inflation hiss & pilot strain under sustained high G ----
      const gSrc = ctx.createBufferSource();
      gSrc.buffer = buf;
      gSrc.loop = true;
      const gFilt = ctx.createBiquadFilter();
      gFilt.type = 'bandpass';
      gFilt.frequency.value = 2100;
      gFilt.Q.value = 2.2;
      this.gSuitGain = ctx.createGain();
      this.gSuitGain.gain.value = 0;
      gSrc.connect(gFilt).connect(this.gSuitGain).connect(this.master);
      gSrc.start();

      // ---- Continuous speedbrake wind-buffet loop ----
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
      vOsc.connect(vFilt).connect(this.vulcanGain).connect(this.master);
      vOsc.start();

      // ---- Continuous F1 cockpit canopy rain patter ----
      const rnSrc = ctx.createBufferSource();
      rnSrc.buffer = buf;
      rnSrc.loop = true;
      const rnFilt = ctx.createBiquadFilter();
      rnFilt.type = 'bandpass';
      rnFilt.frequency.value = 1850;
      rnFilt.Q.value = 0.7;
      this.rainGain = ctx.createGain();
      this.rainGain.gain.value = 0;
      rnSrc.connect(rnFilt).connect(this.rainGain).connect(this.master);
      rnSrc.start();
      this.rainFilter = rnFilt;
    } catch {
      this.ctx = null;
    }
  }

  /**
   * Update continuous twin-jet engine whine, exhaust roar, afterburner crackle, high-speed wind rush,
   * AoA/runway buffet, and anti-G suit strain every animation frame.
   */
  engine(inp: EngineAudioInput): void {
    if (!this.ctx || !this.turbineGain || !this.jetGain || !this.reheatGain || !this.windGain || !this.buffetGain || !this.gSuitGain) return;
    const t = this.ctx.currentTime;
    if (!inp.alive) {
      this.turbineGain.gain.setTargetAtTime(0, t, 0.15);
      this.jetGain.gain.setTargetAtTime(0, t, 0.15);
      this.reheatGain.gain.setTargetAtTime(0, t, 0.12);
      this.windGain.gain.setTargetAtTime(0, t, 0.15);
      this.buffetGain.gain.setTargetAtTime(0, t, 0.12);
      this.gSuitGain.gain.setTargetAtTime(0, t, 0.12);
      this.prevReheatOn = false;
      this.prevReheatStage = 0;
      return;
    }

    const rpm = Math.max(0, Math.min(1, inp.rpm));
    const reheat = Math.max(0, Math.min(1, inp.reheat));
    const doppler = Math.max(0.65, Math.min(1.45, inp.doppler ?? 1.0));
    // Distance attenuation in external/fly-by/tower cameras (full in cockpit & close chase)
    const distAtten = inp.inCockpit ? 1.0 : Math.min(1.0, 58 / Math.max(36, inp.cameraDistM));
    const extBoost = inp.inCockpit ? 0.42 : 1.0;

    // Trigger visceral afterburner ignition thump + 2-stage Olympus 22R throttle detent click!
    const reheatOn = reheat > 0.12;
    if (reheatOn && !this.prevReheatOn) {
      this.reheatLightOff(distAtten);
    }
    this.prevReheatOn = reheatOn;
    const rhStage: 0 | 1 | 2 = reheat > 0.60 ? 2 : reheat > 0.05 ? 1 : 0;
    if (rhStage !== this.prevReheatStage) {
      if (inp.inCockpit) this.switchClick(rhStage === 2);
      this.prevReheatStage = rhStage;
    }

    // 1. Twin turbine compressor whine
    const baseHz = (255 + rpm * 540 + reheat * 95) * doppler;
    this.turbineOsc?.frequency.setTargetAtTime(baseHz, t, 0.08);
    this.turbineOsc2?.frequency.setTargetAtTime(baseHz * 2.015, t, 0.08);
    const turbVol = (0.014 + rpm * 0.036) * (inp.inCockpit ? 0.72 : 1.15) * distAtten;
    this.turbineGain.gain.setTargetAtTime(turbVol, t, 0.08);

    // 2. Dry jet exhaust rumble (deeper inside insulated cockpit, roaring externally)
    this.jetFilter?.frequency.setTargetAtTime((inp.inCockpit ? 210 : 480) + rpm * 340, t, 0.08);
    const jetVol = (0.03 + rpm * rpm * 0.18) * extBoost * distAtten;
    this.jetGain.gain.setTargetAtTime(jetVol, t, 0.08);

    // 3. Afterburner / reheat roar & crackle
    this.reheatFilter?.frequency.setTargetAtTime((inp.inCockpit ? 135 : 280) + reheat * 260, t, 0.07);
    const rhVol = reheat * (inp.inCockpit ? 0.15 : 0.34) * distAtten;
    this.reheatGain.gain.setTargetAtTime(rhVol, t, 0.07);

    // 4. Cockpit dynamic-pressure wind rush (dramatically conveys 600–900 KIAS low-level speed) + blown-flap bleed hiss
    const kias = inp.casMs / 0.514444;
    const windFrac = Math.max(0, Math.min(1, (kias - 160) / 720));
    const blowFrac = Math.max(0, Math.min(1, inp.flapBlowActive ?? 0));
    this.windFilter?.frequency.setTargetAtTime(520 + windFrac * 1400 + blowFrac * 650, t, 0.08);
    const windVol = (inp.inCockpit ? windFrac * windFrac * 0.16 : windFrac * 0.04 * distAtten) + (inp.inCockpit ? blowFrac * 0.032 : 0);
    this.windGain.gain.setTargetAtTime(windVol, t, 0.08);

    // 5. Aerodynamic buffet (high AoA > 13°, transonic 0.95–1.06 Mach shock, or runway roll rumble)
    const aoaBuf = inp.weightOnWheels ? 0 : inp.buffet ?? Math.max(0, Math.min(1, (Math.abs(inp.aoaDeg) - 12.5) / 10));
    const rwyBuf = inp.weightOnWheels ? Math.max(0, Math.min(1, (inp.groundSpeedMs - 10) / 80)) * 0.65 : 0;
    const speedBuf = !inp.weightOnWheels && kias > 740 ? Math.min(0.45, (kias - 740) / 360) : 0;
    const mach = inp.mach ?? 0;
    const transonicBuf = !inp.weightOnWheels && mach > 0.95 && mach < 1.06 ? Math.sin(((mach - 0.95) / 0.11) * Math.PI) * 0.42 : 0;
    const bufVol = Math.min(0.28, (aoaBuf * 0.24 + rwyBuf * 0.18 + speedBuf * 0.16 + transonicBuf * 0.22) * (inp.inCockpit ? 1.0 : 0.35));
    this.buffetGain.gain.setTargetAtTime(bufVol, t, 0.06);

    // 6. Anti-G suit inflation hiss above +4.2 G in cockpit view
    const gFrac = inp.inCockpit ? Math.max(0, Math.min(1, (inp.nz - 4.0) / 3.0)) : 0;
    this.gSuitGain.gain.setTargetAtTime(gFrac * 0.075, t, 0.09);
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
    src.connect(f).connect(g).connect(this.master);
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
      osc.connect(og).connect(this.master);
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
      osc.connect(og).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.025);
    } else if (mode === 'osb') {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 1420;
      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.04, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.018);
      osc.connect(og).connect(this.master);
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
    osc.connect(f).connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + durS + 0.02);
  }

  /** Subtle canopy rain patter inside F1 cockpit view, shifting higher with airspeed. */
  rainPatter(precip: number, casMs: number, inCockpit: boolean, alive: boolean): void {
    if (!this.ctx || !this.rainGain || !this.rainFilter) return;
    const t = this.ctx.currentTime;
    if (!alive || !inCockpit || precip <= 0.12) {
      this.rainGain.gain.setTargetAtTime(0, t, 0.12);
      return;
    }
    const p = Math.min(1, (precip - 0.12) / 0.75);
    const kias = casMs / 0.514444;
    const windBlend = Math.max(0.35, 1 - Math.max(0, kias - 220) / 520);
    this.rainFilter.frequency.setTargetAtTime(1600 + Math.min(1, kias / 400) * 1400, t, 0.1);
    this.rainGain.gain.setTargetAtTime(p * 0.055 * windBlend, t, 0.1);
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
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.7);
  }

  /** Deep muffled combustion thump when Olympus 320 / J79 afterburners light off. */
  private reheatLightOff(atten = 1.0): void {
    this.burstOfNoise(0, 0.34, 155, 0.36 * atten);
  }

  /** Touchdown main-wheel tyre chirp + oleo strut thump. */
  touchdownChirp(sinkMs = 2.0): void {
    if (!this.ctx || !this.master) return;
    const k = Math.max(0.4, Math.min(1.0, sinkMs / 4.5));
    this.burstOfNoise(0, 0.24, 210, 0.42 * k);
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1650, t);
    osc.frequency.exponentialRampToValueAtTime(920, t + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.09 * k, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.15);
    osc.connect(g).connect(this.master);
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
    this.burstOfNoise(0, 0.045, 2400, 0.16);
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

  private outputFor(pan = 0): AudioNode {
    const master = this.master!;
    if (!this.ctx || Math.abs(pan) < 0.02 || typeof this.ctx.createStereoPanner !== 'function') return master;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = Math.max(-0.92, Math.min(0.92, pan));
    panner.connect(master);
    return panner;
  }

  private burstOfNoise(delayS: number, durS: number, cutoffHz: number, volume: number, pan = 0): void {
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
    src.connect(f).connect(g).connect(this.outputFor(pan));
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
  cannon(distanceM: number, durS: number, pan = 0): void {
    const vol = Math.min(0.5, 700 / Math.max(distanceM, 250));
    if (vol < 0.03) return;
    const lag = Math.min(distanceM / 340, 8);
    const n = Math.min(14, Math.max(3, Math.round(durS * 8)));
    for (let i = 0; i < n; i++) this.burstOfNoise(lag + (i * durS) / n, 0.06, 2500, vol * (0.7 + 0.3 * Math.random()), pan);
  }

  launch(): void {
    this.burstOfNoise(0, 1.1, 2500, 0.5);
  }

  /** A burst `distanceM` away: sound takes time to arrive and fades with distance. */
  boom(distanceM: number, pan = 0): void {
    const vol = Math.min(0.9, 1200 / Math.max(distanceM, 300));
    if (vol < 0.02) return;
    this.burstOfNoise(Math.min(distanceM / 340, 20), 1.6, 300, vol, pan);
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

  /** Brake parachute mortar pop, fabric billow, and harness arrest tug. */
  brakeChute(): void {
    this.burstOfNoise(0, 0.14, 780, 0.38);
    this.burstOfNoise(0.06, 0.45, 420, 0.28);
    this.burstOfNoise(0.14, 0.22, 160, 0.30);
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
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 1.2);
  }

  /** Nearby proximity flak crack / naval shell impact thump. */
  flakBurst(intensity = 0.5, pan = 0): void {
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
    src.connect(f).connect(g).connect(this.outputFor(pan));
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
    const out = this.outputFor(pan);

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
