// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
// Without React: the sound itself, the engines and the defaults. The
// components are in `@aeronautic/engine-sound/react`, the physics behind them
// in `@aeronautic/engine-sound/physics`

export { EngineSound } from "./EngineSound";
export type {
  EngineSoundAirframe,
  EngineSoundBoomOptions,
  HeardBoom,
} from "./boom/boomOptions";
export type {
  EngineSoundBlades,
  EngineSoundPropellerOptions,
  EngineSoundPropellerWork,
  EngineSoundRotorOptions,
  EngineSoundRotorWork,
  MountedPropeller,
  MountedRotor,
} from "./blades/bladeOptions";
export type { FlownNumber } from "./sources/FlownValue";
export {
  ENGINE_SOUND_PRESETS,
  resolveEngineSound,
  type EngineSoundParams,
  type EngineSoundPresetName,
} from "./engine";
export {
  defaultEngineSoundSettings,
  type EngineSoundFrame,
  type EngineSoundLook,
  type EngineSoundNozzleOptions,
  type EngineSoundOptions,
  type EngineSoundSettings,
  type EngineSoundState,
  type EngineThrottle,
  type MountedNozzle,
} from "./engineSoundOptions";
