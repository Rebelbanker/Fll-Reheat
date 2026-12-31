// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
// Without React: the batch that draws the plumes, its material and pass, and
// the presets and defaults. The components are in `@aeronautic/afterburner/react`,
// the physics behind the look in `@aeronautic/afterburner/physics`

export { AfterburnerBatch, type AfterburnerStats } from "./AfterburnerBatch";
export {
  defaultAfterburnerBatchSettings,
  type AfterburnerBatchOptions,
  type AfterburnerBatchSettings,
} from "./afterburnerBatchOptions";
export {
  AfterburnerNozzle,
  type AfterburnerNozzleOptions,
  type AfterburnerOffset,
} from "./AfterburnerNozzle";
export { AFTERBURNER_ATTRIBUTES } from "./afterburnerAttributes";
export { createAfterburnerMaterial } from "./afterburnerMaterial";
export {
  type AfterburnerBackdrop,
  type AfterburnerHooks,
  type AfterburnerOutline,
  type AfterburnerPixel,
} from "./afterburnerHooks";
export { type Fuel, type Propellant } from "./propellant";
export { AFTERBURNER_MAX_THROTTLE, clampThrottle } from "./plumeProfile";
export {
  AFTERBURNER_PRESETS,
  AFTERBURNER_QUALITY,
  getAfterburnerPreset,
  resolveAfterburnerParams,
  resolveAfterburnerProfile,
  resolveAfterburnerQuality,
  type AfterburnerSettings,
  type AfterburnerPreset,
  type AfterburnerPresetName,
  type AfterburnerQualityInput,
} from "./presets";
export {
  defaultAfterburnerParams,
  defaultAfterburnerProfile,
  defaultAfterburnerQuality,
  type AfterburnerParams,
  type AfterburnerProfile,
  type AfterburnerQuality,
} from "./types";
