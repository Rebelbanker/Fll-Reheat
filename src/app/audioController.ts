import { angleBetween, overspeedWarning, type AircraftSpec, type Engagement, type SimState, type Vec3 } from '../sim';
import type { GPhysiologyState } from '../sim/gLoad';
import type { CameraMode } from '../render/cameras';
import type { EngineAudioInput } from '../ui/sound';

// Extracted from src/main.ts: stereo 3D pan helpers and per-frame flight audio / cockpit FX coordinator.

export interface ThreeVecLike {
  x: number;
  y: number;
  z: number;
}

const PAN_CLAMP = 0.92;

/** Compute stereo pan (-0.92..+0.92) from a simulation-space ENU position relative to the Three.js camera. */
export function stereoPanFromSimPos(targetPos: Vec3, cameraPosThree: ThreeVecLike, cameraRightThree: ThreeVecLike): number {
  // Sim ENU (east, north, up) -> Three.js (east, up, -north)
  const dx = targetPos.x - cameraPosThree.x;
  const dy = targetPos.z - cameraPosThree.y;
  const dz = -targetPos.y - cameraPosThree.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1) return 0;
  const dot = (dx * cameraRightThree.x + dy * cameraRightThree.y + dz * cameraRightThree.z) / dist;
  return Math.max(-PAN_CLAMP, Math.min(PAN_CLAMP, dot));
}

/** Compute stereo pan (-0.92..+0.92) from a camera-relative horizontal (east, north) offset in metres. */
export function stereoPanFromRelEn(relEast: number, relNorth: number, cameraRightThree: ThreeVecLike): number {
  const dist = Math.hypot(relEast, relNorth);
  if (dist < 1) return 0;
  const dot = (relEast * cameraRightThree.x + (-relNorth) * cameraRightThree.z) / dist;
  return Math.max(-PAN_CLAMP, Math.min(PAN_CLAMP, dot));
}

export interface FlightAudioDeps {
  sound: {
    seeker(level: number, locked: boolean, on: boolean): void;
    airbrake(pos: number, tasMs: number, on: boolean): void;
    vulcan(firing: boolean): void;
    engine(inp: EngineAudioInput): void;
    rwrTone(level: 'none' | 'search' | 'lock' | 'launch', nowS: number): void;
    sonicBoom(): void;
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
  cameraMode: CameraMode;
  cameraPosThree: ThreeVecLike;
  aircraftPosThree: ThreeVecLike;
  aircraftVelThree: ThreeVecLike;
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

        // Subtle fly-by / tower Doppler pitch shift based on radial closing velocity toward camera
        let doppler = 1.0;
        if (!inp.inCockpit && (inp.cameraMode === 'flyby' || inp.cameraMode === 'tower') && camDist > 8) {
          const toCamX = (inp.cameraPosThree.x - inp.aircraftPosThree.x) / camDist;
          const toCamY = (inp.cameraPosThree.y - inp.aircraftPosThree.y) / camDist;
          const toCamZ = (inp.cameraPosThree.z - inp.aircraftPosThree.z) / camDist;
          const closing = inp.aircraftVelThree.x * toCamX + inp.aircraftVelThree.y * toCamY + inp.aircraftVelThree.z * toCamZ;
          doppler = 340 / Math.max(200, Math.min(540, 340 - closing * 0.45));
        }

        const flapBlowActive = spec.aero.flapBlow && simState.flapPos > 0.1
          ? Math.min(1, simState.flapPos * Math.max(0.25, rpmAvg))
          : 0;

        sound.engine({
          rpm: rpmAvg,
          reheat: rhAvg,
          casMs: simState.data.cas,
          tasMs: simState.data.tas,
          aoaDeg: (simState.data.alpha * 180) / Math.PI,
          buffet: spec.aero.highAlpha ? simState.data.buffet : undefined,
          nz: simState.data.nz,
          groundSpeedMs: simState.data.groundSpeed,
          weightOnWheels: simState.data.weightOnWheels,
          inCockpit: inp.inCockpit,
          cameraDistM: camDist,
          doppler,
          mach: simState.data.mach,
          flapBlowActive,
          alive: !simState.crashed && !ejectionActive,
        });
        sound.rwrTone(rwrTop, nowS);

        if (!prevMachAbove1 && simState.data.mach >= 1.0) {
          sound.sonicBoom();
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
          rpm: 0, reheat: 0, casMs: 0, tasMs: 0, aoaDeg: 0, nz: 1,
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
