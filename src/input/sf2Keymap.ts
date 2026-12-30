import raw from '../../content/controls/sf2-default.json';
import { parseKeymap } from './keymap';

// The Strike Fighters 2 key layout, checked once when the app starts. The lists below are everything the app can do from
// the keyboard; the JSON file says which key does each one, and the check refuses a file that disagrees with these lists.

/** Flight-control actions that last while the key is held down. */
export const FLIGHT_HOLD_ACTIONS = ['rollLeft', 'rollRight', 'pitchUp', 'pitchDown', 'rudderLeft', 'rudderRight', 'throttleUp', 'throttleDown', 'fireGun'] as const;

/** Looking about (cockpit head moves, view pan and zoom) while the key is held. These never count as touching the flight controls. */
export const VIEW_HOLD_ACTIONS = [
  'lookForward', 'lookFrontLeft', 'lookLeft', 'lookRearLeft', 'lookFrontRight', 'lookRight', 'lookRearRight', 'lookDown', 'lookTiltUp',
  'panUp', 'panDown', 'panLeft', 'panRight', 'zoomIn', 'zoomOut',
] as const;

/** Actions that last while the key is held down. */
export const HOLD_ACTIONS = [...FLIGHT_HOLD_ACTIONS, ...VIEW_HOLD_ACTIONS] as const;

/** Actions that happen once per key press. */
export const PRESS_ACTIONS = [
  'flapsExtend', 'flapsRetract', 'speedBrake', 'wheelBrakes', 'gearToggle', 'navLights', 'eject',
  'pause', 'timeCompression', 'timeNormal', 'autopilot', 'wingLeveler', 'waypointNext', 'waypointPrev',
  'viewChase', 'viewRear', 'viewOrbit', 'viewAircraftPrev', 'viewGroundNext', 'viewGroundPrev', 'viewTargetEnlarged', 'viewLosTarget', 'viewFlyby', 'viewTower',
  'viewCockpit', 'viewCockpitWide', 'viewCockpitNarrow', 'viewCockpitTilted', 'cockpitArt', 'padlock',
  'throttleIdle', 'throttleMilitary', 'throttleReheat',
  'parkingBrake', 'stabilityAssist', 'help', 'invertPitch', 'endMission', 'sensorCheck',
  'weaponAaNext', 'weaponAaPrev', 'fireWeapon', 'targetAirNext', 'targetAirPrev', 'targetAirClosest', 'viewWeapon', 'viewLosWeapon',
  'dropFlare', 'dropChaff',
  'weaponAgNext', 'weaponAgPrev', 'rippleNext', 'ripplePrev', 'rippleIntervalNext', 'rippleIntervalPrev', 'jettisonStores', 'jettisonTanks',
  'targetGroundNext', 'targetGroundPrev', 'targetGroundClosest', 'tfrToggle', 'tfrClearance', 'tfrRide', 'bayDoors', 'masterArm', 'fuzeToggle', 'hitsToggle',
  'masterModeCycle', 'cueWso', 'hudFlirToggle', 'cockpitNvisToggle', 'extinguishFire',
  'steerCycle', 'brakeChute', 'tossToggle', 'antiIce', 'apSpeed', 'kneeboardToggle',
  'radioMenu', 'theaterMap', 'skipEncounter', 'ecmJammer', 'radarOff', 'radarModeNext', 'radarModePrev', 'radarRangeNext', 'radarRangePrev', 'radarTargetNext', 'radarTargetPrev', 'radarLock', 'radarDeselect',
] as const;

/** Press actions the main loop carries out (the rest are handled inside KeyboardControls). */
export type KeyEvent =
  | 'gearToggle' | 'parkingBrake' | 'flapsExtend' | 'flapsRetract' | 'speedBrake' | 'navLights' | 'eject' | 'stabilityAssist' | 'autopilot' | 'wingLeveler' | 'waypointNext' | 'waypointPrev' | 'padlock'
  | 'viewChase' | 'viewRear' | 'viewOrbit' | 'viewAircraftPrev' | 'viewGroundNext' | 'viewGroundPrev' | 'viewTargetEnlarged' | 'viewLosTarget' | 'viewFlyby' | 'viewTower'
  | 'viewCockpit' | 'viewCockpitWide' | 'viewCockpitNarrow' | 'viewCockpitTilted' | 'cockpitArt'
  | 'pause' | 'timeCompression' | 'timeNormal' | 'help' | 'endMission' | 'sensorCheck'
  | 'weaponAaNext' | 'weaponAaPrev' | 'fireWeapon' | 'targetAirNext' | 'targetAirPrev' | 'targetAirClosest' | 'viewWeapon' | 'viewLosWeapon'
  | 'dropFlare' | 'dropChaff'
  | 'weaponAgNext' | 'weaponAgPrev' | 'rippleNext' | 'ripplePrev' | 'rippleIntervalNext' | 'rippleIntervalPrev' | 'jettisonStores' | 'jettisonTanks'
  | 'targetGroundNext' | 'targetGroundPrev' | 'targetGroundClosest' | 'tfrToggle' | 'tfrClearance' | 'tfrRide' | 'bayDoors' | 'masterArm' | 'fuzeToggle' | 'hitsToggle'
  | 'masterModeCycle' | 'cueWso' | 'hudFlirToggle' | 'cockpitNvisToggle' | 'extinguishFire'
  | 'steerCycle' | 'brakeChute' | 'tossToggle' | 'antiIce' | 'apSpeed' | 'kneeboardToggle'
  | 'radioMenu' | 'theaterMap' | 'skipEncounter' | 'ecmJammer' | 'radarOff' | 'radarModeNext' | 'radarModePrev' | 'radarRangeNext' | 'radarRangePrev' | 'radarTargetNext' | 'radarTargetPrev' | 'radarLock' | 'radarDeselect';

export const sf2Keymap = parseKeymap(raw, { hold: HOLD_ACTIONS, press: PRESS_ACTIONS });
