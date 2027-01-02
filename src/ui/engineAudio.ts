import { Object3D, type Matrix4 } from 'three';
import type { AircraftSpec } from '../sim';
import { Flight } from '../vendor/aeronautic/core/index';
import { EngineSound, resolveEngineSound, type EngineSoundParams } from '../vendor/aeronautic/engine-sound/index';
import { createEngineRun, runEngine } from '../vendor/aeronautic/engine-sound/exhaust';
import { createFanNoise, fanNoise } from '../vendor/aeronautic/engine-sound/noise/fanNoise';
import { createJetNoise, jetNoise } from '../vendor/aeronautic/engine-sound/noise/jetNoise';
import { EngineVoice } from '../vendor/aeronautic/engine-sound/voice/EngineVoice';
import type { SoundMix } from './soundMix';

// The player's engines, heard. Outside, the aeronautic library (src/vendor/aeronautic) works out the roar, the crackle of reheat, the shocks and the
// fan from what each engine is doing, and sends them to the camera at the speed of sound: late, bent in pitch as the jet goes by, and with its sonic
// boom. In the cockpit the same engines are heard through the airframe: no delay and no bend, the high notes taken out.

/** How loud the engines play, of what the library asks for. */
const OUTSIDE_VOLUME = 1;
/** And through the airframe, before the helmet takes its share (soundMix.ts). Behind the crew and outrun by the jet, the engines come second to the air. */
const CABIN_VOLUME = 0.42;
const ALONG_VOLUME = 0.13;
/** What full reheat adds. The library already gives it the deeper, crackling sound; close by, its loudness stops at what an ear can take. */
const REHEAT_GAIN = 0.4;
/** In the seat it is the one time the engines are heard over the air. */
const REHEAT_IN_CABIN = 0.9;
/** What the airframe lets through, hertz. */
const CABIN_CUTOFF_HZ = 1100;
/** The loudest the ear is given in the cabin, decibels, and how much closer quiet and loud are brought. */
const CABIN_FULL_SCALE_DB = 152;
const CABIN_ADAPTATION = 0.55;
/** Which way the cabin's sound left the jet, from dead ahead: towards the tail, so that reheat brings its deep roar in. */
const CABIN_COSINE = Math.cos((112 * Math.PI) / 180);
/** Faster than this the air going by no longer hushes the engines in the cabin (m/s). */
const CABIN_MAX_TAS = 180;

export interface EngineAudioFrame {
  /** Game seconds since the last frame; 0 while paused. */
  dt: number;
  engines: readonly { n: number; reheat: number }[];
  tasMs: number;
  alphaRad: number;
  betaRad: number;
  altitudeM: number;
  nz: number;
  humidity: number;
  inCockpit: boolean;
  /** The camera flies along with the jet, rather than standing still as it goes by. */
  cameraAlong: boolean;
  alive: boolean;
}

/** The game's spool speed and reheat (0..1) as the library's throttle: 0 idle, 1 full dry power, 1.1 full reheat, below 0 stopped. */
export function throttleFor(n: number, reheat: number): number {
  if (n < 0.12) return -1;
  const dry = Math.min(Math.max((n * n - 0.08) / 0.92, 0), 1);
  return reheat > 0.02 && dry > 0.85 ? 1 + 0.1 * Math.min(reheat, 1) : dry;
}

/** An aircraft's engine as the library describes one: sized so that its jet gives the thrust the flight model has at sea level. */
export function engineFor(spec: AircraftSpec): EngineSoundParams {
  const p = spec.propulsion;
  const wet = p.reheatThrustSeaLevelN > p.dryThrustSeaLevelN * 1.05;
  const base = resolveEngineSound(wet ? { fanStages: 5 } : { exitMach: 0.95, pressureRatio: 1, exitTemperatureKelvin: 760, dryTemperatureKelvin: 760, fanStages: 4 });
  const run = runEngine(base, wet ? 1.1 : 1, new Flight().values, createEngineRun());
  const thrustN = Math.max(run.massFlowKilogramsPerSecond * run.jetMetersPerSecond, 1);
  const size = Math.sqrt((wet ? p.reheatThrustSeaLevelN : p.dryThrustSeaLevelN) / thrustN);
  return {
    ...base,
    nozzleRadiusMeters: base.nozzleRadiusMeters * size,
    fanDiameterMeters: base.fanDiameterMeters * size,
    fanRevolutionsPerMinute: base.fanRevolutionsPerMinute / size,
  };
}

const gainOf = (db: number): number => (Number.isFinite(db) ? 10 ** (db / 20) : 0);

export class EngineAudio {
  private readonly ctx: BaseAudioContext;
  private readonly flight = new Flight();
  private readonly cabinFlight = new Flight();
  private readonly outside: EngineSound;
  private readonly nozzles: { on: boolean; throttle: unknown }[] = [];
  private readonly params: EngineSoundParams;
  private readonly cabinOut: GainNode;
  /** The same in outside views that outrun the sound. */
  private readonly alongOut: GainNode;
  private readonly outsideOut: GainNode;
  private readonly cabin: { voice: EngineVoice; run: ReturnType<typeof createEngineRun>; jet: ReturnType<typeof createJetNoise>; fan: ReturnType<typeof createFanNoise> }[] = [];

  constructor(mix: SoundMix, spec: AircraftSpec, private readonly jet: Object3D, private readonly ears: { matrixWorld: Matrix4 }, onBoom: () => void) {
    const ctx = this.ctx = mix.ctx;
    this.params = engineFor(spec);
    this.outsideOut = ctx.createGain();
    this.outsideOut.gain.value = 0;
    this.outsideOut.connect(mix.own);
    const at = spec.visual?.exhaustM ?? [[-spec.geometry.lengthM / 2, 0, 0]];
    this.outside = new EngineSound({
      object: jet,
      flight: this.flight,
      // It asks three's AudioListener only for these three.
      listener: { context: ctx, getInput: () => this.outsideOut, matrixWorld: ears.matrixWorld } as never,
      volume: 1,
      boom: { lengthMeters: spec.geometry.lengthM, crossSectionSquareMeters: 0.0085 * spec.geometry.lengthM ** 2, massKilograms: spec.mass.referenceMassKg, onBoom },
    });
    const engines = Math.max(spec.propulsion.engineCount, 1);
    for (let i = 0; i < engines; i++) {
      const [forward, right, down] = at[Math.min(i, at.length - 1)]!;
      this.nozzles.push(this.outside.addNozzle({ at: [right, -down, -forward], ...this.params, throttle: 0 }));
    }

    const soft = ctx.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = CABIN_CUTOFF_HZ;
    soft.Q.value = -5;
    this.cabinOut = ctx.createGain();
    this.cabinOut.gain.value = 0;
    this.alongOut = ctx.createGain();
    this.alongOut.gain.value = 0;
    soft.connect(this.cabinOut).connect(mix.cabin);
    soft.connect(this.alongOut).connect(mix.own);
    for (let i = 0; i < Math.min(engines, 2); i++) {
      this.cabin.push({ voice: new EngineVoice(soft, this.params.fanBlades, i), run: createEngineRun(), jet: createJetNoise(), fan: createFanNoise() });
    }
  }

  /** Make one more of the sounds everything is mixed from; false once all are made. Each takes some milliseconds, so they are made while the game loads. */
  prepare(): boolean {
    for (const s of [...this.outside._sources.map((x) => x.voice), ...this.cabin.map((c) => c.voice)]) if (s?.addPart()) return true;
    return false;
  }

  /** The jet was put somewhere else. */
  reset(): void {
    this.outside.reset();
  }

  update(f: EngineAudioFrame): void {
    const now = this.ctx.currentTime;
    const run = f.alive ? f.dt : 0;
    const air = { altitudeMeters: Math.max(f.altitudeM, 0), relativeHumidity: f.humidity };
    this.flight.set({ ...air, airspeedMetersPerSecond: f.tasMs, angleOfAttackRadians: f.alphaRad, sideslipRadians: f.betaRad, loadFactor: f.nz });
    this.cabinFlight.set({ ...air, airspeedMetersPerSecond: Math.min(f.tasMs, CABIN_MAX_TAS) });
    const e = f.engines;
    this.nozzles.forEach((nozzle, i) => {
      const s = e[Math.min(i, e.length - 1)];
      const t = s ? throttleFor(s.n, s.reheat) : -1;
      nozzle.on = t >= 0;
      nozzle.throttle = Math.max(t, 0);
    });
    this.hearAt();
    this.outside.update(run);

    // Faster than sound, a camera that flies ahead of or beside the jet meets no sound at all. That is right, and dull: some of the airframe's stays.
    const silent = f.cameraAlong && this.outside.delaySeconds < 0;
    const lit = 1 + REHEAT_GAIN * e.reduce((most, s) => Math.max(most, s.reheat), 0);
    const along = run && !f.inCockpit && silent ? ALONG_VOLUME * lit : 0;
    const cabin = run && f.inCockpit ? CABIN_VOLUME * (1 + ((lit - 1) * REHEAT_IN_CABIN) / REHEAT_GAIN) : 0;
    this.outsideOut.gain.setTargetAtTime(run && !f.inCockpit ? OUTSIDE_VOLUME * lit : 0, now, 0.05);
    this.alongOut.gain.setTargetAtTime(along, now, along ? 0.4 : 0.05);
    this.cabinOut.gain.setTargetAtTime(cabin, now, 0.05);
    if (cabin + along > 0) this.playCabin(e);
  }

  private playCabin(engines: readonly { n: number; reheat: number }[]): void {
    const values = this.cabinFlight.values;
    const { params } = this;
    this.cabin.forEach((c, i) => {
      const s = engines[Math.min(i, engines.length - 1)];
      const t = s ? throttleFor(s.n, s.reheat) : -1;
      if (t < 0) {
        c.voice.silence();
        return;
      }
      runEngine(params, t, values, c.run);
      jetNoise(c.run, values, CABIN_COSINE, c.jet);
      fanNoise(c.run, 60, c.fan);
      // The intakes and compressors are nearer the cockpit than the jet is, and the airframe carries their turning.
      const hiss = c.fan.hissDecibels - 4;
      const whine = c.fan.toneDecibels - 6;
      const buzz = c.fan.buzzDecibels - 2;
      const total = 10 * Math.log10([c.jet.mixingDecibels, c.jet.shockDecibels - 8, hiss, whine, buzz].reduce((sum, db) => sum + 10 ** (db / 10), 0));
      const moved = Math.min(total - CABIN_FULL_SCALE_DB, 0) * (1 - CABIN_ADAPTATION) - 18 - total;
      const roar = gainOf(c.jet.mixingDecibels + moved);
      const large = roar * Math.sqrt(c.jet.largeShare);
      c.voice.play('fine', roar * Math.sqrt(1 - c.jet.largeShare), c.jet.mixingHertz);
      c.voice.play('large', large * Math.sqrt(1 - c.jet.crackleShare), c.jet.mixingHertz);
      c.voice.play('crackle', large * Math.sqrt(c.jet.crackleShare), c.jet.mixingHertz);
      c.voice.play('shock', gainOf(c.jet.shockDecibels - 8 + moved), c.jet.shockHertz);
      c.voice.play('hiss', gainOf(hiss + moved), c.fan.hissHertz);
      c.voice.play('whine', gainOf(whine + moved), c.run.bladeHertz);
      c.voice.play('buzz', gainOf(buzz + moved), c.run.bladeHertz / Math.max(params.fanBlades, 1));
      const m = this.ears.matrixWorld.elements;
      c.voice.place({ x: m[12]!, y: m[13]!, z: m[14]! }, 20000);
    });
  }

  /** Put the browser's ears where the camera is, facing the way it does. */
  private hearAt(): void {
    this.jet.updateWorldMatrix(true, false);
    const l = this.ctx.listener;
    const m = this.ears.matrixWorld.elements as unknown as number[];
    const v = [m[12]!, m[13]!, m[14]!, -m[8]!, -m[9]!, -m[10]!, m[4]!, m[5]!, m[6]!];
    if (l.positionX) {
      const p = [l.positionX, l.positionY, l.positionZ, l.forwardX, l.forwardY, l.forwardZ, l.upX, l.upY, l.upZ];
      p.forEach((x, i) => { x.value = v[i]!; });
    } else {
      l.setPosition(v[0]!, v[1]!, v[2]!);
      l.setOrientation(v[3]!, v[4]!, v[5]!, v[6]!, v[7]!, v[8]!);
    }
  }

  /** For the check tools. */
  get state(): { decibels: number; delaySeconds: number } {
    return { decibels: this.outside.soundPressureDecibels, delaySeconds: this.outside.delaySeconds };
  }
}

/** Another aircraft near the camera, in outside views. */
export interface OtherJet {
  id: string;
  spec: AircraftSpec;
  /** Where it is, and which way its nose points, in the picture's axes. */
  pos: { x: number; y: number; z: number };
  nose: { x: number; y: number; z: number };
  speedMs: number;
  power: number;
  reheat: number;
}

/** Jets farther away than this are not worth a voice of their own, m. */
const OTHERS_REACH_M = 6000;

/** The one or two jets nearest the camera, heard with the same library as our own: late, bent in pitch, with their sonic booms. None in the cockpit. */
export class OtherJets {
  private readonly slots: { id: string; flight: Flight; at: Object3D; sound: EngineSound; nozzle: { on: boolean; throttle: unknown }; wet: boolean }[] = [];
  private readonly out: GainNode;

  constructor(private readonly mix: SoundMix, private readonly ears: { matrixWorld: Matrix4 }, private readonly onBoom: () => void, private readonly most = 2) {
    this.out = mix.ctx.createGain();
    this.out.connect(mix.own);
  }

  reset(): void {
    for (const s of this.slots.splice(0)) s.sound.dispose();
  }

  update(jets: Iterable<OtherJet>, f: EngineAudioFrame): void {
    if (f.inCockpit || !f.dt) {
      if (f.inCockpit && this.slots.length) this.reset();
      else for (const s of this.slots) s.sound.update(0);
      return;
    }
    const m = this.ears.matrixWorld.elements;
    const near: { jet: OtherJet; d: number }[] = [];
    for (const jet of jets) {
      const d = Math.hypot(jet.pos.x - m[12]!, jet.pos.y - m[13]!, jet.pos.z - m[14]!);
      // One that has a voice keeps it until another is clearly nearer.
      if (d < OTHERS_REACH_M) near.push({ jet, d: this.slots.some((s) => s.id === jet.id) ? d * 0.7 : d });
    }
    near.sort((a, b) => a.d - b.d).splice(this.most);
    for (let i = this.slots.length - 1; i >= 0; i--) {
      if (!near.some((n) => n.jet.id === this.slots[i]!.id)) this.slots.splice(i, 1)[0]!.sound.dispose();
    }
    for (const { jet } of near) {
      const s = this.slots.find((x) => x.id === jet.id) ?? this.add(jet);
      s.at.position.set(jet.pos.x, jet.pos.y, jet.pos.z);
      s.at.lookAt(jet.pos.x - jet.nose.x, jet.pos.y - jet.nose.y, jet.pos.z - jet.nose.z);
      s.at.updateMatrixWorld(true);
      s.flight.set({ altitudeMeters: Math.max(jet.pos.y, 0), relativeHumidity: f.humidity, airspeedMetersPerSecond: jet.speedMs });
      s.nozzle.on = jet.power > 0.02 || jet.reheat > 0.02;
      s.nozzle.throttle = s.wet && jet.reheat > 0.05 ? 1 + 0.1 * Math.min(jet.reheat, 1) : Math.min(Math.max(jet.power, 0), 1);
      s.sound.update(f.dt);
    }
  }

  private add(jet: OtherJet): (typeof this.slots)[number] {
    const { spec } = jet;
    const flight = new Flight();
    const at = new Object3D();
    const sound = new EngineSound({
      object: at,
      flight,
      listener: { context: this.mix.ctx, getInput: () => this.out, matrixWorld: this.ears.matrixWorld } as never,
      volume: 1,
      boom: { lengthMeters: spec.geometry.lengthM, crossSectionSquareMeters: 0.0085 * spec.geometry.lengthM ** 2, massKilograms: spec.mass.referenceMassKg, onBoom: this.onBoom },
    });
    // One voice for all its engines: as loud as they are together.
    const one = engineFor(spec);
    const n = Math.sqrt(Math.max(spec.propulsion.engineCount, 1));
    const nozzle = sound.addNozzle({ at: [0, 0, spec.geometry.lengthM / 2], ...one, nozzleRadiusMeters: one.nozzleRadiusMeters * n, throttle: 0 });
    const slot = { id: jet.id, flight, at, sound, nozzle, wet: spec.propulsion.reheatThrustSeaLevelN > spec.propulsion.dryThrustSeaLevelN * 1.05 };
    this.slots.push(slot);
    return slot;
  }
}
