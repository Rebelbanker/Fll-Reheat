// What every control in the GR.4 cockpit does, for tsr2manual.html. A control is either in WORKS (it works a system) or in SHOW (it moves and
// clicks and does nothing else). build-manual.mjs stops with an error when a control of the cockpit is in neither, or is in the wrong one.

/** id: [name, what it does, key]. Controls that do the same thing share one number on the diagram: '=other' points at the first of them. */
export const WORKS = {
  hud_brt: ['HUD BRT', 'Brightness of the head-up display, five steps. Click the right half of the knob for brighter, the left half for dimmer.'],
  btn_hudFlir: ['NIGHT VIS', 'Night vision: a heat picture of the ground on the head-up display.', 'Shift+F'],
  btn_nvis: ['CKPT LTG', 'Cockpit lighting: day, or green for night vision.', 'Shift+G'],
  ufc_com: ['COM', 'The radio and navigator menu.', 'Tab'],
  ufc_nav: ['NAV', 'Next waypoint of the route.', 'W'],
  ufc_tcn: ['TCN', 'Steer home: the head-up display leads you to the home airfield. Press again to switch it off.', '/'],
  ufc_ils: ['ILS', 'Steer to the runway: down the centre line and the 3 degree glide slope. Press again to switch it off.', '/'],
  ufc_ap: ['A/P', 'Autopilot: route (or heading) and height together. Press again to switch everything off.', 'A'],
  btn_modeNav: ['NAV', 'Navigation mode.', 'Shift+Z'],
  btn_modeAa: ['A-A', 'Air-to-air mode: missiles, radar target box.', 'Shift+Z'],
  btn_modeAg: ['A-G', 'Air-to-ground mode: bombs, bomb sight.', 'Shift+Z'],
  btn_chaff: ['CHF', 'Drops chaff, against radar missiles. The number is what is left.', 'C'],
  btn_flare: ['FLR', 'Drops flares, against heat-seeking missiles. The number is what is left.', 'X'],
  btn_bayMode: ['BAY', 'Bomb bay doors: AUTO (they open and shut by themselves) or OPEN.', 'D'],
  btn_wsoCue: ['WSO', 'Points the navigator\'s camera and radar at what is in the middle of your head-up display.', 'Shift+C'],

  fire_ext: ['FIRE BOTTLES', 'Puts out every fire on board. There are two bottles; the window beside it counts them.', 'Shift+H'],
  ldg_lamp: ['LAMP', 'Landing lamp in the nose: off, taxi or landing. It is lit only while the wheels are down.'],

  btn_mcaution: ['MASTER CAUTION', 'Click to put the light out after you have read the warning panel.'],
  master_arm: ['MASTER ARM', 'ARM lets weapons go. SAFE stops every release and launch.', 'M'],
  jettison: ['CLEAR STORES', 'Drops everything on the pylons at once, except air-to-air missiles.', 'Shift+J'],
  g_reset: ['G RESET', 'Puts the high and low needles of the g meter back to 1.'],
  hud_dec: ['DECLUT', 'Takes words off the head-up display. N: everything. R: no g, angle of attack, climb rate or bank scale. M: only what you need to fly.'],

  hdg_set: ['HDG SET', 'Heading hold: click the right half to turn 10 degrees right, the left half to turn 10 degrees left. Switches the hold on if it is off.'],

  btn_gear: ['Wheel lights', 'Three greens: wheels down and locked. Click to raise or lower them.', 'G'],
  btn_flap: ['Flap lights', 'UP, T-O or LAND. Click for the next setting.', 'F, V'],
  tfr_on: ['TFR ON / OFF', 'Terrain following: the aircraft flies itself up and down over the ground.', 'K'],
  tfr_alt: ['CLEARANCE', 'Height it keeps above the ground: 100, 200, 500 or 1,000 ft.', 'Shift+K'],

  gear_lever: ['GEAR', 'Wheels up or down. Forward is down.', 'G'],
  flap_lever: ['FLAP', 'Blown flaps: UP, T-O (take-off) or LAND.', 'F, V'],
  brake_chute: ['CHUTE', 'Brake parachute. On the runway, below 200 kt. Click again to drop it.', 'Shift+Space'],
  tfr_master: ['TFR', 'Terrain following on or off.', 'K'],
  tfr_clearance: ['CLEAR FT', 'Terrain-following height: 100, 200, 500 or 1,000 ft.', 'Shift+K'],
  tfr_ride: ['RIDE', 'How hard terrain following pulls: soft, medium or hard. Hard hugs the hills closest.', 'Shift+L'],

  ap_hdg: ['HDG', 'Heading hold: keeps the heading you are on.'],
  ap_alt: ['ALT', 'Height hold: keeps the height you are at.'],
  ap_mach: ['MACH', 'Speed hold: works the throttles to keep the speed you are at.', 'Shift+U'],
  ap_trk: ['TRK', 'Route hold: follows the waypoints, or the way home when that is switched on.'],

  trigger_mode: ['A-A / A-G', 'What Enter fires: missiles at aircraft, or bombs and missiles at the ground.', 'Shift+Z'],
  bay_doors: ['BAY', 'Bomb bay doors: AUTO or OPEN.', 'D'],
  fuze: ['FUZE', 'INST goes off on touching the ground. DLY goes off just after, for runways, bunkers and bridges.', 'Shift+D'],
  toss: ['TOSS', 'Toss bombing: the bombs let go by themselves while you pull up.', 'Shift+Enter'],
  pylon_sel: ['PYLON', 'Which pylon SEL JETT drops: left outer, left inner, all, right inner, right outer.'],
  wpn_type: ['TYPE', 'Next kind of bomb or ground missile.', '\\'],
  wpn_ripple: ['RIPPLE', 'How many bombs one press of Enter drops.', ']'],
  wpn_intvl: ['INTVL', 'Time between the bombs of a ripple.', '['],
  wpn_tgt: ['TGT', 'Next ground target.', 'E'],
  wpn_near: ['NEAR', 'Closest ground target.', 'Shift+Q'],
  sel_jett: ['SEL JETT', 'Drops what hangs on the pylon picked with the PYLON knob.'],

  jammer: ['JAM', 'The jammer built into the aircraft. OFF; SBY, where the navigator switches it on when a radar locks on; JAM, on all the time. Z switches it on or off.', 'Z'],
  cm_auto: ['CMDS', 'AUTO: the navigator drops chaff and flares for you. MAN: only you do.'],
  cm_jett: ['FLR JETT', 'Drops six flares, one after the other.'],
  cm_prog: ['PROGRAM', 'How many cartridges one press of X or C drops: 1 to 4.'],

  lt_panel: ['PANEL', 'Brightness of the lettering on the main panel at night.'],
  lt_console: ['CONSOLE', 'Brightness of the lettering on the side consoles at night.'],
  lt_flood: ['FLOOD', 'Brightness of the floodlight.'],
  lt_warn: ['WARN', 'Brightness of the warning lights.'],
  nav_lights: ['NAV LTS', 'Navigation lights: off (as every flight starts), flashing or steady.', 'N'],
  anti_ice: ['ANTI-ICE', 'Ice protection for the wings and engines. The navigator normally works it.', 'Shift+I'],

  emerg_gear: ['EMERG U/C', 'Blows the wheels down when the gear is jammed. They stay down after that.', 'G then G'],
  cwp_test: ['TEST', 'Lights every warning light for three seconds.'],
};

/** Moves and clicks, and that is all. */
export const SHOW = new Set(('ufc_iff wipe demist alt_baro sadi_cage antiskid nws stab_pitch stab_roll stab_yaw pump_fwd pump_aft pump_wing xfeed fuel_dump bingo ' +
  'trim_yaw trim_roll trim_stby uhf_f1 uhf_f2 uhf_f3 uhf_f4 uhf_mode uhf_vol uhf_tone uhf_sql iff_m1 iff_m2 iff_m3a iff_m4 iff_master iff_ident cvr hudcam rec_event ' +
  'rwr_pwr rwr_test rwr_mode rwr_pri cab_temp cab_flow suit_temp g_suit anticoll formation intake_l intake_r pitot ram_air gen_l gen_r batt apu hyd ' +
  'oxy_main oxy_100 oxy_emerg oxy_test canopy_release ins_1 ins_2 ins_3 ins_4 ins_5 ins_6 ins_7 ins_8 ins_9 ins_clr ins_0 ins_ent ins_mode ins_pos ins_wpt ins_wind ins_fix ' +
  'throttle_friction start_l hp_cock_l start_r hp_cock_r ignition start_master ics_vol ics_mode telebrief canopy_jett cb_hud cb_mfd_l cb_mfd_c cb_mfd_r cb_rwr cb_ins cb_tfr cb_uhf ' +
  'cb_iff cb_bay cb_flap cb_gear cb_trim cb_pump cb_lamp cwp_dim hold_temp canopy_switch stick_trim stick_release stick_tdc stick_ap_cut stick_trigger stick_brake').split(' '));

/** Instruments the game draws, by the name the layout gives them: what they show. */
export const DIALS = {
  ufc: ['Radio window', 'Bearing and distance to the home beacon, and the radio frequency.'],
  mwarn: ['MASTER WARNING', 'Red: something needs you at once.'], firel: ['ENG FIRE', 'An engine is burning.'],
  aoa: ['Angle of attack', 'Degrees between the wing and the airflow. The stall is at 27.'], gmeter: ['g meter', 'g now, with the highest and lowest so far.'],
  asi: ['KNOTS', 'Indicated airspeed.'], sadi: ['STBY ATT', 'Standby horizon. It works when the displays do not.'], alt: ['ALTITUDE', 'Height above the sea.'],
  vvi: ['CLIMB', 'Climb and descent rate.'], hdg: ['HEADING', 'Where the nose points.'], clock: ['CLOCK', 'Time of day.'],
  rwr: ['Radar warning', 'Who is looking at you with radar, and from where. Up is ahead.'],
  caution: ['CENTRAL WARNING', 'The 15 warning lights. See "Warnings".'], emd: ['Engines and fuel', 'Power of both engines, fuel, fuel flow.'],
  ins: ['Navigation computer', 'Position, track, ground speed and wind.'], fuel: ['Fuel gauge', 'Fuel, in tonnes.'], aoaidx: ['Approach lights', 'Angle of attack on the approach: too slow, right, too fast.'],
};

/** The pictures of the panels: which panel, which part of it (u0, v0, u1, v1 in metres, whole panel when left out), and the words above it. */
export const DIAGRAMS = [
  { id: 'ufc', panel: 'ufc', title: 'Up-front controller', where: 'Right under the head-up display. The things you use most.', wide: true },
  { id: 'stripL', panel: 'stripL', title: 'Left strip', where: 'Slopes down to the left from the up-front controller: fire, lamp.', wide: true },
  { id: 'stripR', panel: 'stripR', title: 'Right strip', where: 'Slopes down to the right: master arm, emergency release, g meter.', wide: true },
  { id: 'centre', panel: 'centre', title: 'Main panel', where: 'Three displays over six standby dials.', wide: true },
  { id: 'wingL', panel: 'wingL', title: 'Left lower panel', where: 'Wheels, radar warning, flaps, terrain following.' },
  { id: 'wingR', panel: 'wingR', title: 'Right lower panel', where: 'Warning lights, engines and fuel.' },
  { id: 'landing', panel: 'conL', crop: [-0.012, 0.215, 0.148, 0.555], title: 'Left console: landing and terrain following', where: 'Beside the throttles, front end.' },
  { id: 'autopilot', panel: 'conL', crop: [-0.012, -0.055, 0.148, 0.218], title: 'Left console: autopilot and fuel', where: 'Beside the throttles, just behind the landing panel.' },
  { id: 'weapons', panel: 'conR', crop: [-0.1475, 0.25, 0.1475, 0.442], title: 'Right console: weapons', where: 'Front end of the right console.' },
  { id: 'defence', panel: 'conR', crop: [-0.1475, 0.112, 0.1475, 0.248], title: 'Right console: self-defence', where: 'Behind the weapon panel.' },
  { id: 'lighting', panel: 'conR', crop: [-0.1475, -0.232, 0.1475, 0.108], title: 'Right console: lights, cabin air, engines', where: 'Beside your right hip.' },
  { id: 'wallL', panel: 'wallL', title: 'Left wall', where: 'Above the left console: the emergency wheels handle.', wide: true },
  { id: 'wallR', panel: 'wallR', title: 'Right wall', where: 'Above the right console: circuit breakers and the light test.', wide: true },
];
/** Panels with nothing on them that works a system. They are named in the text and not drawn. */
export const ONLY_SHOW_PANELS = { boxR: 'navigation computer keys', quadrant: 'throttle friction', podR: 'canopy switch', podL: '', aoaIndexer: '' };
