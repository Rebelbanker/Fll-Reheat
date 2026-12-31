// @ts-nocheck
// From aeronautic (https://github.com/Romainlg29/aeronautic, commit 1ab4698), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.
// Only the parts of the core package that the sound, the vapour and the flames use.
export { EffectTimer } from "./EffectClock";
export { Flight, type FlightInput, type FlightValues, defaultFlightInput } from "./Flight";
export { StatefulEffect } from "./StatefulEffect";
export { SteadyVelocity } from "./SteadyVelocity";
export { AIR_CP, AIR_GAMMA, AIR_GAS_CONSTANT, LATENT_HEAT, type MoistAir, SEA_LEVEL_KELVIN, SEA_LEVEL_PASCALS, VAPOUR_RATIO, mixingRatio, moistAir, ramPressure, saturationPressure, speedOfSound, standardAtmosphere } from "./atmosphere";
export { type AirframeViews, type CaptureOptions, type DepthView, canonicalFrame, captureViewSteps, captureViews, runAsync } from "./capture";
export { attitudeBetween, flightSteps, velocityThroughAir } from "./flightPath";
export { STANDARD_GRAVITY } from "./gravity";
export { isUnchanged } from "./isUnchanged";
export { type BooleanNode, type FloatNode, type Vector2Node, type Vector3Node, type Vector4Node } from "./nodeTypes";
export { hashCell, valueNoise } from "./noise";
export { placeRigid } from "./placeRigid";
export { REHEAT_FIRST_ZONE, REHEAT_LIGHT_OFF, THROTTLE_MAX, clampThrottle, reheatShare } from "./reheat";
export { type SceneFogUniforms, createSceneFog, sceneColor, sceneFogFactor, sceneViewZ, writeSceneFog } from "./scene";
export { pickSettings, takeSettings } from "./settings";
export { type SceneBackdrop } from "./volumePass";
