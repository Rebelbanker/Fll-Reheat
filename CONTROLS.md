# Full Reheat: Controls and keyboard map

Last updated: 2027-01-01. Data file: `content/controls/sf2-default.json`. This page is generated from it (`npm run controls-doc`), so change the data file and regenerate rather than editing the tables by hand.

This is the Strike Fighters 2 default keyboard layout: 128 commands from the manuals plus 26 of our own, 154 in all. **115** have a feature in the sim and **39** are reserved: the key is mapped now, and the feature can be added later without touching the key list. Pressing a reserved key shows a short "not built yet" message instead of doing nothing.

## Where the list comes from

- [Strike Fighters Gold manual, Default Key Commands](https://www.thirdwire.com/man/sfg/strike_fighters_gold.htm)
- [Wings Over Israel manual, Default Key Commands (SF2 engine family)](https://www.thirdwire.com/man/woi/wings_over_israel.htm)

The two manuals give the same key list. Every key in them is mapped here, and nothing was added that they do not list, except the group marked "Our own additions" and the alternates shown as "also". Strike Fighters 2 itself shares this engine family, but its own manual was not found online, so SF2-only additions (for example tailhook or wing-sweep keys) are not in this list. If you know a key SF2 has that is missing, tell Claude and it goes into the data file.

## Things that differ from the first build's keys

The first build used its own layout. These are the changes:

| Action | Old key | New key |
| --- | --- | --- |
| Pitch (push / pull) | W / S (or Up / Down) | Up / Down arrows only (Down pulls the nose up, Up pushes it down; I swaps them) |
| Roll | A / D (or Left / Right) | Left / Right arrows only |
| Rudder and nose wheel | Q / E | , and . |
| Throttle up / down | R / F | = and - |
| Idle / full military / full reheat | Z / X / V | 0 / 9 / 8 |
| Flaps | , and . | F extend, V retract |
| Wheel brakes | B (hold) | B (toggle, as in SF2) |
| Stability assist | T | U |
| Camera | C (cycle) | F5 chase, F6 orbit, F11 or L tower |
| Camera reset | Backspace | Double-click the view (SF2 uses Backspace for weapon select) |
| Pause | Space | Alt+P (SF2 uses Space to fire the gun) |
| Restart at runway | Enter | N (SF2 uses Enter to fire weapons) |
| Time compression | URL option only | Alt+T cycles x2, x4, x8, x1; Alt+R back to x1 |
| Gear, parking brake, help | G, P, H | unchanged |

Throttle: SF2 has no preset keys, so 0, 9 and 8 are our additions for idle, full military power and full reheat. The radio menu uses the digits 1 to 9 only while it is open; it is not built yet, so 8 and 9 work as throttle presets in flight.

## Practical limits: browser and Mac

- Key names are KeyboardEvent.code values, which are physical key positions on a US-style keyboard.
- Modifiers must match exactly: Shift+Escape is eject and does not also trigger Escape. Keys held with Cmd (Mac) are left to the browser.
- browserRisk=reserved means the browser may never pass the key to the page, so the alternate key is the one to rely on. browserRisk=intercepts means the browser has its own action (F5 reloads, F6 goes to the address bar, Tab moves focus) and the game calls preventDefault. Whether a browser lets a page override each of these on a real keyboard has not been tested.
- On a Mac, F1 to F12 need the fn key unless 'Use F1, F2, etc. keys as standard function keys' is switched on. MacBooks have no numeric keypad, Insert, or PrintScreen.
- Keys with a working alternate show it as "also" in the table.
- Mouse commands from SF2 (left and right buttons zoom, mouse movement pans) are not part of this keyboard map. In the sim, drag moves the camera, the wheel zooms and double-click resets it.
- The Numpad 2 key is not in the manual's list, so it is not mapped.

## The full map

Status: **Sim has it** means the feature exists in the sim. **Reserved** means the key is mapped and the feature is still to build. "hold" keys act while held down; "press" keys act once per press.

### Flight controls

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `Left` | Roll left | hold | Sim has it |  |
| `Right` | Roll right | hold | Sim has it |  |
| `Down` | Pitch nose up (pull back) | hold | Sim has it | Down arrow pulls the nose up and Up arrow pushes it down, like pushing and pulling a stick. The manual does not say which arrow is which; Alex found the first guess (Up = nose up) inverted, so this is the other way round. Press I in the sim to flip the two arrows. |
| `Up` | Pitch nose down (push forward) | hold | Sim has it |  |
| `,` | Rudder left | hold | Sim has it | Also steers the nose wheel on the ground. |
| `.` | Rudder right | hold | Sim has it |  |
| `=` | Increase throttle | hold | Sim has it |  |
| `-` | Decrease throttle | hold | Sim has it |  |
| `F` | Extend flaps one notch | press | Sim has it |  |
| `V` | Retract flaps one notch | press | Sim has it |  |
| `S` | Speed brake / airbrakes (toggle) | press | Sim has it |  |
| `B` | Wheel brakes (toggle) | press | Sim has it |  |
| `G` | Landing gear up or down | press | Sim has it |  |
| `N` | Navigation & landing lights: off, flashing, steady (also clickable in cockpit) | press | Sim has it | Remapped from SF2 Ctrl+L so browsers never focus the address bar; also toggleable via the cockpit NAV LTS switch. |
| `Ctrl+I` | Engine on or off | press | Reserved |  |
| `Shift+Esc` (also `Shift+X`) | Emergency ejection (parachute descent & end sortie) | press | Sim has it | Shift+Escape (or Shift+X) fires the Martin-Baker ejection seat and ends the sortie on touchdown. |

### Program, time, waypoints

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `Esc` | End mission and show debrief | press | Sim has it | Asks first, then goes back to the quick-start screen. There is no debrief yet. |
| `Alt+Q` | Quit game immediately | press | Reserved |  |
| `Shift+P` | Pause | press | Sim has it | Remapped from SF2 Alt+P to avoid browser/OS Alt-key conflicts. |
| `O` | Cycle time compression (x2, x4, x8, x1) | press | Sim has it | Remapped from SF2 Alt+T to avoid browser Tools-menu / Option-key conflicts. |
| `Shift+O` | Reset time compression to x1 | press | Sim has it | Remapped from SF2 Alt+R to avoid browser conflicts. |
| `Shift+N` | Skip ahead: out to a point beyond missile reach (TSR-2 at 200 ft, terrain following on), or home | press | Sim has it | Remapped from SF2 Alt+N so browsers never open a new tab or dead-key accent. |
| `Tab` | Command menu: wingman, navigator, radar controller, tower | press | Sim has it | Browser moves focus on Tab, so the game must call preventDefault. |
| `` ` `` | Chat with team (multiplayer) | press | Reserved |  |
| `` Shift+` `` | Chat with an enemy player (multiplayer) | press | Reserved |  |
| `` Ctrl+` `` | Chat with a friendly player (multiplayer) | press | Reserved |  |
| `` Alt+` `` | Chat with the visual target (multiplayer) | press | Reserved |  |
| `A` | Cruise autopilot — heading & altitude hold (toggle) | press | Sim has it |  |
| `Shift+A` | Wing leveler (toggle) | press | Sim has it |  |
| `W` | Next route waypoint | press | Sim has it |  |
| `Shift+W` | Previous route waypoint | press | Sim has it |  |
| `Shift+M` | In-flight theater map | press | Sim has it | Remapped from SF2 Alt+M to avoid browser/OS Alt-key conflicts. |
| `PrtScrn` | Save screenshot | press | Reserved | No PrintScreen key on a MacBook; use the Mac screenshot shortcut for now. |

### Views

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `1` (also `F1`) | Cockpit view, front | press | Sim has it | 1 (or F1) opens the front cockpit. Drag the mouse to look around, wheel to zoom, double-click to reset. 1 avoids browser F1 Help and Mac fn+F1. |
| `2` (also `F2`) | Cockpit view, wide | press | Sim has it |  |
| `3` (also `F3`) | Cockpit view, narrow (gunsight) | press | Sim has it | 3 avoids browser F3 Find-in-page. |
| `Shift+F1` | Cockpit view, front tilted 45 degrees up | press | Sim has it |  |
| `Shift+V` (also `F4`) | Padlock designated target in cockpit (toggle) | press | Sim has it | Shift+V (or F4) tracks the designated air or ground target smoothly in the cockpit view. It lets go 8 seconds after the pilot loses sight of it: behind a hill, in cloud, too far away, hidden by the jet or in the sun. |
| `Numpad 8` | Look forward (hold) | hold | Sim has it |  |
| `Numpad 7` | Look front-left (hold) | hold | Sim has it |  |
| `Numpad 4` | Look left (hold) | hold | Sim has it |  |
| `Numpad 1` | Look rear-left (hold) | hold | Sim has it |  |
| `Numpad 9` | Look front-right (hold) | hold | Sim has it |  |
| `Numpad 6` | Look right (hold) | hold | Sim has it |  |
| `Numpad 3` | Look rear-right (hold) | hold | Sim has it |  |
| `Numpad 0` | Look down at the dashboard (hold) | hold | Sim has it | Numpad keys: on a laptop without a number pad, use the mouse or Shift + arrows instead. |
| `Numpad 5` | Add 45 degrees of upward tilt to a look direction (hold) | hold | Sim has it |  |
| `Shift+Up` | Pan view up (hold) | hold | Sim has it | Remapped from SF2 Alt+Arrows so Alt+Left/Right never triggers browser Back/Forward. |
| `Shift+Down` | Pan view down (hold) | hold | Sim has it |  |
| `Shift+Left` | Pan view left (hold) | hold | Sim has it |  |
| `Shift+Right` | Pan view right (hold) | hold | Sim has it |  |
| `7` (also `Numpad .`) | Show or hide cockpit art (HUD only) | press | Sim has it | Hides the cockpit so only the HUD is left, as in SF2. |
| `Numpad +` (also `Shift+=`) | Zoom in (hold) | hold | Sim has it | In the cockpit it narrows the field of view; outside it moves the camera closer. |
| `Numpad -` (also `Shift+-`) | Zoom out (hold) | hold | Sim has it |  |
| `4` (also `F5`) | External chase view | press | Sim has it | 4 avoids browser F5 page reload and Mac fn+F5. |
| `Shift+F5` | External rear (nose-on) view | press | Sim has it |  |
| `5` (also `F6`) | External orbit / next aircraft view | press | Sim has it | 5 (or F6) enters orbit view; pressing again cycles wingman and enemy aircraft. |
| `Shift+F6` | Previous external aircraft view | press | Sim has it |  |
| `F7` | Next naval ship / ground-object view | press | Sim has it |  |
| `Shift+F7` | Previous naval ship / ground-object view | press | Sim has it |  |
| `F8` | Enlarged telephoto view of designated target | press | Sim has it |  |
| `Shift+F8` | Line-of-sight action view (own jet + target) | press | Sim has it |  |
| `Ctrl+F8` | Line-of-sight view, own aircraft centred | press | Reserved |  |
| `6` (also `F9`) | Weapon camera (missiles & bombs) | press | Sim has it | 6 (or F9) rides behind your last missile or bomb until impact, then holds briefly. |
| `Shift+F9` | Line-of-sight view, weapon centred | press | Sim has it | Added with build W3: from behind your last missile or bomb, looking at its target. |
| `Ctrl+F9` | Line-of-sight view, own aircraft centred (weapon) | press | Reserved |  |
| `F10` | External fly-by view | press | Sim has it |  |
| `L` (also `F11`) | View from the nearest tower | press | Sim has it | L (or F11) switches to tower view; L avoids browser F11 fullscreen. |

### Weapons and countermeasures

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `Backspace` | Next air-to-air weapon | press | Sim has it | Added with build W3. Picks the heat-seeking missile on the rails, then none. The seeker growls when it sees the target and gives a steady tone when locked. |
| `Shift+Backspace` | Previous air-to-air weapon | press | Sim has it | Added with build W3. |
| `\` | Next air-to-ground weapon | press | Sim has it | Added with build W1. Picks the next bomb type on board (and the ground bombing mode); the last press picks none. The HUD shows the bomb and how many are left. |
| `Shift+\` | Previous air-to-ground weapon | press | Sim has it | Added with build W1. |
| `Space` | Fire gun (hold; the TSR-2 has none) | hold | Sim has it |  |
| `Enter` | Fire or release selected missile, bomb or rocket | press | Sim has it | Added with build W3 and W1: fires the selected missile, or releases the selected bomb (several, if ripple is set). Bombs need MASTER ARM on (M) and, for the bay, the doors open themselves for the drop. |
| `Shift+B` | Jettison external fuel tanks | press | Sim has it | Remapped from SF2 Ctrl+D so browsers never open the Bookmark dialog. |
| `Shift+J` | Jettison all external stores except air-to-air missiles | press | Sim has it | Remapped from SF2 Ctrl+J so browsers never open Downloads. Drops every bomb safe; missiles stay. |
| `'` | Next gunsight mode (CAGE, A/A, A/G) | press | Reserved |  |
| `Shift+'` | Previous gunsight mode | press | Reserved |  |
| `]` | Next ripple setting (bombs per release) | press | Sim has it | Added with build W1: 1, 2, 3, 4 or 6 bombs, or all, per press of Enter. |
| `Shift+]` | Previous ripple setting | press | Sim has it | Added with build W1. |
| `[` | Next ripple interval | press | Sim has it | Added with build W1: 0.1 to 1.0 seconds between bombs in a ripple. |
| `Shift+[` | Previous ripple interval | press | Sim has it | Added with build W1. |
| `;` | Next gun group | press | Reserved |  |
| `Shift+;` | Previous gun group | press | Reserved |  |
| `Z` | Radar jammer (toggle) | press | Sim has it |  |
| `X` | Drop flare | press | Sim has it | Added with build CM1: one MJU-7 flare from the next of the TSR-2's two flare dispensers (30 in all). It pulls a heat-seeker off you if it is brighter than your engines: at dry power yes, from dead astern in full reheat usually not. |
| `C` | Drop chaff | press | Sim has it | Added with build CM1: one RR-170 chaff cartridge (60 in all). A Doppler radar sorts chaff out unless you fly across its beam; a few cartridges then pull it off you. |

### Radar

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `Shift+End` | Radar off (PageUp turns it back on) | press | Sim has it | Remapped from SF2 Ctrl+PageUp so browsers never switch tabs. |
| `PgUp` | Next radar mode (RWS/TWS/SEA/GMTI) | press | Sim has it |  |
| `Shift+PgUp` | Previous radar mode | press | Sim has it |  |
| `PgDn` | Next radar range (10-160 NM) | press | Sim has it |  |
| `Shift+PgDn` | Previous radar range | press | Sim has it |  |
| `Home` | Select next radar target | press | Sim has it |  |
| `Shift+Home` | Select previous radar target | press | Sim has it |  |
| `Ins` (also `End`) | Lock the selected radar target (STT) | press | Sim has it | MacBooks have no Insert key, so End (fn+Right) is the working key there. |
| `Shift+Ins` | Slew radar to the visual target and try to lock | press | Reserved |  |
| `Del` | Deselect / unlock radar target | press | Sim has it |  |

### Visual targeting

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `T` | Next enemy or unknown aircraft | press | Sim has it | Added with build W3. The missile seeker looks at the picked target when it is within its 40 degrees. |
| `Shift+T` | Previous enemy or unknown aircraft | press | Sim has it | Added with build W3. |
| `Q` | Closest enemy or unknown aircraft | press | Sim has it | Remapped from SF2 Ctrl+T so browsers never open a new tab. |
| `Y` | Next friendly or neutral aircraft | press | Reserved |  |
| `Shift+Y` | Previous friendly or neutral aircraft | press | Reserved |  |
| `Ctrl+Y` | Closest friendly or neutral aircraft | press | Reserved |  |
| `E` | Next enemy ground object | press | Sim has it | Added with build W1: steps through the range's ground targets nearest first. The HUD boxes it and shows its range. |
| `Shift+E` | Previous enemy ground object | press | Sim has it | Added with build W1. |
| `Shift+Q` | Closest enemy ground object | press | Sim has it | Remapped from SF2 Ctrl+E so browsers never focus address-bar search. |
| `Numpad *` (also `Alt+E`) | Object nearest the centre of view | press | Reserved |  |
| `R` | Last object named in a radio call | press | Reserved |  |
| `Shift+R` | Caller of the last radio call | press | Reserved |  |
| `Ctrl+R` | Use the radar target as the visual target | press | Reserved |  |

### Add-on animation keys

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `Shift+1` | Animation key 1 (for add-on aircraft) | press | Reserved |  |
| `Shift+2` | Animation key 2 (for add-on aircraft) | press | Reserved |  |
| `Shift+3` | Animation key 3 (for add-on aircraft) | press | Reserved |  |
| `Shift+4` | Animation key 4 (for add-on aircraft) | press | Reserved |  |
| `Shift+5` | Animation key 5 (for add-on aircraft) | press | Reserved |  |
| `Shift+6` | Animation key 6 (for add-on aircraft) | press | Reserved |  |
| `Shift+7` | Animation key 7 (for add-on aircraft) | press | Reserved |  |
| `Shift+8` | Animation key 8 (for add-on aircraft) | press | Reserved |  |
| `Shift+9` | Animation key 9 (for add-on aircraft) | press | Reserved |  |

### Radio menu (only while the menu is open)

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `1` | Radio menu: choose option 1 | press | Reserved |  |
| `2` | Radio menu: choose option 2 | press | Reserved |  |
| `3` | Radio menu: choose option 3 | press | Reserved |  |
| `4` | Radio menu: choose option 4 | press | Reserved |  |
| `5` | Radio menu: choose option 5 | press | Reserved |  |
| `6` | Radio menu: choose option 6 | press | Reserved |  |
| `7` | Radio menu: choose option 7 | press | Reserved |  |
| `8` | Radio menu: choose option 8 | press | Reserved |  |
| `9` | Radio menu: choose option 9 | press | Reserved |  |

### Our own additions (not in SF2)

| Key | Action | Type | Status | Notes |
| --- | --- | --- | --- | --- |
| `0` | Throttle to idle | press | Sim has it |  |
| `9` | Throttle to full military (dry) power | press | Sim has it | SF2 has no throttle presets. While the radio menu is open the digits choose menu options instead. |
| `8` | Throttle to full reheat (afterburner) | press | Sim has it |  |
| `P` | Parking brake (toggle) | press | Sim has it |  |
| `U` | Stability assist (toggle) | press | Sim has it | With assist on the throttle is also eased back automatically to stay under the 900 knot indicated speed limit (HUD: LIM); with it off nothing holds it back. Flying too fast does no damage. |
| `H` | Show or hide the key list (pauses sim) | press | Sim has it |  |
| `I` | Swap the pitch arrows (Up = nose up) | press | Sim has it | Added because the manual does not say which arrow pitches up. Press again to swap back to Up = nose down. |
| `K` | Terrain following radar (switch on or off) | press | Sim has it | Added with build W1. Switch it on and the TSR-2 flies itself up and down over the ground at the set clearance. It waits (STBY) until the gear and flaps are up and you are above 250 knots, drops out if you move the pitch stick, and flies up if the radar sees something it cannot clear. The cockpit has the same switch on the left console. SF2 has no such mode. |
| `Shift+K` | Terrain following clearance (100, 200, 500, 1000 ft) | press | Sim has it | Added with build W1. Same as the CLEARANCE FT knob on the left console. |
| `Shift+L` | Terrain following ride (soft, medium, hard) | press | Sim has it | Remapped from Ctrl+K / Alt+K so browsers never focus address-bar search. Same as the RIDE knob on the left console. |
| `J` | Highway in the sky (approach tunnel on the head-up display, on or off) | press | Sim has it | Added with build D3. Inside the cockpit, when you are lined up within about 45 km of a runway end and heading towards it, the head-up display draws a tunnel of boxes down a 3 degree glide slope to the touchdown zone, so an approach can be flown in cloud, rain or at night: fly the flight path marker through the next box. SF2 has no such display. |
| `D` | Bomb bay doors (open or close) | press | Sim has it | Added with build W1. Open takes about a second and a half and adds drag. The doors open and close by themselves for a bay drop, but you can open them early. Same as the BAY DOORS switch on the right console. |
| `M` | Master arm (armed or safe) | press | Sim has it | Added with build W1. Safe stops every release and missile launch. Same as the guarded MASTER ARM switch on the right console. |
| `Shift+D` | Bomb fuze (instant or delay) | press | Sim has it | Remapped from Alt+D so browsers never focus the address bar. Instant goes off on touching the ground; Delay buries the bomb for 0.15 s for bunkers and runways. |
| `Shift+S` | Sensor check: show lines of sight, radar and seeker states (and a target drone) | press | Sim has it | Remapped from Alt+S to avoid browser menu conflicts. Press again to hide. |
| `Shift+Z` | Cycle Master Mode (NAV / A-A / A-G) | press | Sim has it |  |
| `Shift+C` | Cue AI WSO / target nearest HUD boresight | press | Sim has it |  |
| `Shift+F` | HUD Night Vision FLIR terrain overlay (toggle) | press | Sim has it |  |
| `Shift+G` | Cockpit lighting DAY / NIGHT-NVIS green (toggle) | press | Sim has it |  |
| `Shift+H` | Discharge cockpit Halon fire extinguisher bottle | press | Sim has it |  |
| `/` | Steer home on the head-up display (home, runway, off) | press | Sim has it | Put the flight path marker on the round cue. Same as the TCN and ILS buttons under the head-up display. |
| `Shift+Space` | Brake parachute (press again to drop it) | press | Sim has it | Opens on the runway only, below 200 kt. |
| `Shift+Enter` | Toss bombing: automatic release (toggle) | press | Sim has it | Pick a bomb and a ground target, arm, fly at it and pull up on the cue. Same as the TOSS switch. |
| `Shift+I` | Ice protection (toggle) | press | Sim has it | The navigator switches it on by himself when ice builds. |
| `Shift+U` | Autopilot speed hold (toggle) | press | Sim has it | Works the throttle for you; moving the throttle takes over. Same as the MACH button. |
| `Shift+/` | 1986 RAF kneeboard & comms log (toggle) | press | Sim has it |  |

## Wired in (Build 3)

- One place turns key events into actions: `src/input/keymap.ts` checks and looks up the data file, `src/input/keyboard.ts` applies it.
- preventDefault is called on every bound key so the page does not scroll, reload or change focus; Cmd shortcuts are left alone.
- A reserved key shows a short "not built yet" message.
- The H help screen is generated from the data file, so it always shows the real keys.
- Three commands were already possible in the sim and are now on their SF2 keys: Alt+P pause, Alt+T and Alt+R time compression.
- A test checks the data (no key used twice, every action known, counts) and the keyboard (every flight key, exact modifiers, reserved keys).

Still open:

- The pitch arrows: the manual does not say which is which. Alex found the first guess (Up = nose up) backwards, so the default is now Down = nose up (pull back) and Up = nose down (push forward). Press I in the sim to swap them.
- Browser-level keys (F5, F6, F11, Ctrl+L, Tab) were not tested on a real keyboard, only with simulated key events.
- Later (Phase 13): remapping, gamepad axes, and saving settings in the browser.
