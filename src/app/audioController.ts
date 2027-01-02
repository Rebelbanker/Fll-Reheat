import { angleBetween, overspeedWarning, qRotate, registeredAircraftSpec, type AircraftSpec, type Engagement, type SimState, type Vec3 } from '../sim';
import type { GPhysiologyState } from '../sim/gLoad';
import type { OtherJet } from '../ui/engineAudio';
import type { EngineAudioInput } from '../ui/sound';

// Extracted from src/main.ts: stereo 3D pan helpers and per-frame flight audio / cockpit FX coordinator.

export interface ThreeVecLike {
  x: number;
  y: number;
  z: number;
}

const PAN_CLAMP = 0.92;

/** Compute stereo pan (-0.92..+0.92) from a camera-relative horizontal (east, north) offset in metres. */
export function stereoPanFromRelEn(relEast: number, relNorth: number, cameraRightThree: ThreeVecLike): number {
  const dist = Math.hypot(relEast, relNorth);
  if (dist < 1) return 0;
  const dot = (relEast * cameraRightThree.x + (-relNorth) * cameraRightThree.z) / dist;
  return Math.max(-PAN_CLAMP, Math.min(PAN_CLAMP, dot));
}

/** Everybody else with an engine running, where the picture has them. */
export function* otherJets(eng: Engagement): Iterable<OtherJet> {
  for (const t of eng.targets) {
    if (t.down || t.landed || t.fall) continue;
    const spec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    if (!spec) continue;
    const { pos, vel, q, engine } = t.entity;
    const nose = qRotate(q, { x: 1, y: 0, z: 0 });
    yield {
      id: t.id, spec, pos: { x: pos.x, y: pos.z, z: -pos.y }, nose: { x: nose.x, y: nose.z, z: -nose.y },
      speedMs: Math.hypot(vel.x, vel.y, vel.z), power: engine.power, reheat: engine.reheat,
    };
  }
}

export interface FlightAudioDeps {
  sound: {
    seeker(level: number, locked: boolean, on: boolean): void;
    airbrake(pos: number, tasMs: number, on: boolean): void;
    vulcan(firing: boolean): void;
    engine(inp: EngineAudioInput): void;
    resetEngines(): void;
    rwrTone(level: 'none' | 'search' | 'lock' | 'launch', nowS: number): void;
    touchdownChirp(sinkMs: number): void;
    overspeedClacker(nowS: number): void;
    masterCaution(nowS: number): void;
    pullUpTone(nowS: number): void;
    rainPatter(precip: number, casMs: number, inCockpit: boolean, alive: boolean): void;
    pause(paused: boolean): void;
  };
  cockpitFx: {
    update(inp: {
      dt: number;
      nz: number;
      casMs: number;
      precip: number;
      inCockpit: boolean;
      active: boolean;
      icingSeverity: number;
      greyOut: number;
      redOut: number;
    }): void;
  };
  crewComms: { setPaused(paused: boolean): void };
}

export interface FlightAudioFrameInput {
  dt: number;
  nowMs: number;
  paused: boolean;
  simState: SimState;
  spec: AircraftSpec;
  eng: Engagement;
  missionCapKg: number;
  ejectionActive: boolean;
  hasBeenAirborne: boolean;
  inCockpit: boolean;
  weaponCamActive: boolean;
  cameraPosThree: ThreeVecLike;
  aircraftPosThree: ThreeVecLike;
  localPrecip: number;
  gPhys: GPhysiologyState;
  addCockpitImpulse?: (strength: number) => void;
}

export interface FlightAudioController {
  reset(weightOnWheels: boolean): void;
  updateFrame(inp: FlightAudioFrameInput): void;
}

/** Create the per-frame audio & cockpit physiological FX coordinator. */
export function createFlightAudioController(deps: FlightAudioDeps, initialWeightOnWheels: boolean): FlightAudioController {
  let prevWeightOnWheels = initialWeightOnWheels;
  let prevMachAbove1 = false;
  let prevHeatLevel = 0;
  let lastHeatS = -Infinity;

  return {
    reset(weightOnWheels: boolean): void {
      deps.sound.resetEngines();
      prevWeightOnWheels = weightOnWheels;
      prevMachAbove1 = false;
      prevHeatLevel = 0;
      lastHeatS = -Infinity;
    },

    updateFrame(inp: FlightAudioFrameInput): void {
      const { sound, cockpitFx, crewComms } = deps;
      const { simState, spec, eng, paused, ejectionActive } = inp;
      const r = eng.rail;
      const o = r?.last?.obs;
      const inView = r && o && !o.blocked && angleBetween(r.state.pointing, o.dir) <= (r.spec.fovDeg / 2) * (Math.PI / 180);
      sound.seeker(inView ? Math.min(1, o.snr / (r.spec.acquireSnr * 4)) : 0, r?.state.mode === 'tracking', !!r && !paused);
      sound.airbrake(simState.speedBrakePos, simState.data.tas, !paused && !simState.crashed);
      sound.vulcan(eng.playerGunFiring && !paused);

      const rwrTop = eng.rwr.threats.some((t) => t.level === 'launch')
        ? 'launch'
        : eng.rwr.threats.some((t) => t.level === 'lock')
          ? 'lock'
          : eng.rwr.threats.length > 0
            ? 'search'
            : 'none';

      if (!paused && !simState.crashed) {
        const nowS = inp.nowMs / 1000;
        const nEng = Math.max(1, simState.engines.length);
        const rpmAvg = simState.engines.reduce((s, e) => s + e.n, 0) / nEng;
        const rhAvg = simState.engines.reduce((s, e) => s + e.reheat, 0) / nEng;
        const camDist = inp.inCockpit
          ? 0
          : Math.hypot(
            inp.cameraPosThree.x - inp.aircraftPosThree.x,
            inp.cameraPosThree.y - inp.aircraftPosThree.y,
            inp.cameraPosThree.z - inp.aircraftPosThree.z,
          );

        const flapBlowActive = spec.aero.flapBlow && simState.flapPos > 0.1
          ? Math.min(1, simState.flapPos * Math.max(0.25, rpmAvg))
          : 0;

        sound.engine({
          reheat: rhAvg,
          rpm: rpmAvg,
          gear: simState.gearPos,
          casMs: simState.data.cas,
          tasMs: simState.data.tas,
          aoaDeg: (simState.data.alpha * 180) / Math.PI,
          buffet: spec.aero.highAlpha ? simState.data.buffet : undefined,
          nz: simState.data.nz,
          groundSpeedMs: simState.data.groundSpeed,
          weightOnWheels: simState.data.weightOnWheels,
          inCockpit: inp.inCockpit,
          cameraDistM: camDist,
          mach: simState.data.mach,
          flapBlowActive,
          alive: !simState.crashed && !ejectionActive,
        });
        sound.rwrTone(rwrTop, nowS);

        if (!prevMachAbove1 && simState.data.mach >= 1.0) {
          // No bang in the cockpit: the crew flies ahead of its own boom. Outside it arrives with the shock wave (engineAudio.ts).
          inp.addCockpitImpulse?.(0.45);
        }
        prevMachAbove1 = simState.data.mach >= 0.98;

        // Touchdown tyre chirp & oleo thump when wheels kiss the runway
        if (!prevWeightOnWheels && simState.data.weightOnWheels && inp.hasBeenAirborne) {
          sound.touchdownChirp(Math.max(1.2, -simState.vel.z));
          inp.addCockpitImpulse?.(Math.min(0.9, 0.35 + Math.abs(simState.vel.z) * 0.12));
        }
        prevWeightOnWheels = simState.data.weightOnWheels;

        // Authentic RAF cockpit audio warnings: overspeed clacker, low-AGL terrain pull-up, bingo caution
        if (overspeedWarning(simState, spec)) sound.overspeedClacker(nowS);

        // Temperature limit (TSR-2): a tone when the countdown starts, and again when the limit takes the power away.
        const heatLevel = simState.heatLimited ? 2 : spec.propulsion.heatSoak.releaseHeat !== undefined && simState.heatMinutesLeft !== null ? 1 : 0;
        if (heatLevel > prevHeatLevel && (heatLevel === 2 || nowS - lastHeatS > 20)) sound.masterCaution(nowS);
        if (heatLevel > 0) lastHeatS = nowS;
        prevHeatLevel = heatLevel;

        if (!simState.data.weightOnWheels && simState.data.altitudeAgl < 42 && simState.vel.z < -8 && !simState.gearPos) {
          sound.pullUpTone(nowS);
        }
        if (simState.fuelKg < inp.missionCapKg * 0.14 && !simState.data.weightOnWheels) {
          sound.masterCaution(nowS);
        }
      } else {
        sound.engine({
          reheat: 0, rpm: 0, gear: 0, casMs: 0, tasMs: 0, aoaDeg: 0, nz: 1,
          groundSpeedMs: 0, weightOnWheels: true, inCockpit: true, cameraDistM: 0, alive: false,
        });
      }

      cockpitFx.update({
        dt: inp.dt,
        nz: simState.data.nz,
        casMs: simState.data.cas,
        precip: inp.localPrecip,
        inCockpit: inp.inCockpit && !inp.weaponCamActive,
        active: !paused && !simState.crashed && !ejectionActive,
        icingSeverity: simState.data.icingSeverity,
        greyOut: inp.gPhys.greyOut,
        redOut: inp.gPhys.redOut,
      });
      sound.rainPatter(inp.localPrecip, simState.data.cas, inp.inCockpit && !inp.weaponCamActive, !paused && !simState.crashed);
      sound.pause(paused);
      if (paused) crewComms.setPaused(true);
    },
  };
}
