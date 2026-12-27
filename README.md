# Full Reheat

A freeware, open-source, browser-based modern sim of Cold War air combat, with an RAF fast jets "what if" theme.
It is built to take Strike Fighters 2 aircraft mods, but no real one has been tried yet (see [`mods/README.md`](mods/README.md)).
First aircraft: the BAC TSR-2. First theatre: Iceland. A quick-start screen lets you pick the weather, the start (the runway at Keflavik, or already in the air over one of eleven places), the fuel and the graphics level, then fly.
It has real North Atlantic weather: wind that pushes the jet around and matches the waves, three layers of cloud, rain, and cloud shadows on the sea and land.
No working weapons or targets yet (two Sidewinders hang on the wingtips for show). The front cockpit is a first version.

**How to fly it: open [`tsr2manual.html`](tsr2manual.html)**, the aircrew manual of the TSR-2 GR.4: every system, drawings of the panels with the working switches numbered, and all the keys. Where this page and the manual differ on the cockpit, the manual is right. It is made by `npm run manual` (see "The manual" below).

## Just play it (no install)

Double-click `Play-Full-Reheat.html`. The game, the 3D aircraft and a small built-in Keflavik terrain are inside that one file (about 11 MB), so it needs no server and no internet. Click the view first, then press H for the keys. Make a fresh copy after any change with `npm run play`.

**All of Iceland** (the real terrain, satellite photos, forests, roads and every building in the country) lives in a folder called `world` that must sit **next to** `Play-Full-Reheat.html`. With it, the game flies over the whole country and loads the scenery in tiles as you move. Without it, the game still starts, on the small built-in Keflavik terrain with placeholder buildings. The `world` folder is about 260 MB; keep it on the computer (if it lives in OneDrive, right-click it and choose "Always keep on this device", or the scenery will stutter while OneDrive fetches files).

Do not double-click `index.html`: that is the development source, and browsers will not run it from a double-click (it sticks on "Loading Iceland").

## Try it (for developers)

```
npm install
npm run dev          # opens a local server; open the address it prints
npm run play         # builds Play-Full-Reheat.html, the double-click version
```

Add `?demo=takeoff` to the address to watch an automatic take-off, and press any flight key to take over. Add `?menu=0` to skip the quick-start screen and start at once with the defaults (the tools use this).

### Controls

The keys are the Strike Fighters 2 default layout. The full list (all 137 commands, with the ones the sim does not have yet marked "reserved") is in `content/controls/sf2-default.json`; press H in the sim to see the ones that work now.

| Key | Action |
| --- | --- |
| Down / Up arrows | pitch nose up (pull back) / nose down (push forward). Press I to swap them |
| Left / Right arrows | roll left / right |
| `,` and `.` | rudder, and nose-wheel steering on the ground |
| `=` and `-` | throttle up / down (hold). `0`, `9`, `8` jump to idle, military power, full reheat |
| F / V | flaps extend / retract one notch |
| B | wheel brakes (press once to apply, again to release). P is the parking brake |
| G | landing gear up / down |
| U | stability assist on / off (on, it also eases the throttle back to stay under 900 knots indicated; off, nothing does; flying too fast does no damage) |
| F1, F2, F3, Shift+F1 | cockpit: normal, wide, close on the HUD, tilted 45 degrees up (see "The cockpit" below) |
| F5, F6, F11 (or L) | camera: chase, orbit, tower. Drag to move, wheel to zoom, double-click to reset |
| Numpad 7 4 1 / 9 6 3 / 8 / 0, Numpad 5 | in the cockpit, hold to look front-left, left, back-left / the same on the right / ahead / down at the panel; add Numpad 5 to look 45 degrees higher |
| Alt+arrows, Numpad + and -, Numpad . | pan the view, zoom in and out, hide the cockpit (HUD only) |
| Alt+P, Alt+T, Alt+R | pause, time compression (x2, x4, x8, x1), back to x1 |
| Alt+W | next weather (clear, fair, showers, overcast, rain, storm); the sky, wind and sea blend over about 8 seconds |
| Esc | end the flight (it asks first) and go back to the quick-start screen |
| N, H | restart the flight from the start you chose, help |
| X, C | drop a flare, drop chaff (see "Flares and chaff" below) |

Pressing a Strike Fighters 2 key the sim does not have yet (weapons, radar, targeting, padlock, radio menu) shows a short "not built yet" message. On a Mac, Alt is the Option key and the F-keys need fn unless you turn on "Use F1, F2, etc. keys as standard function keys" in System Settings. Browsers reload the page on F5, so the sim blocks that key while it has focus; use Cmd+R to reload.

To take off: the jet starts on whichever end of the runway points into the wind (the HUD's H/X row shows the head wind and the cross wind; a T in front means tail wind). Release the parking brake (P), press 8 for full reheat, keep straight with `,` and `.`, pull gently (Down arrow) at about 140 knots, then raise the gear (G) and retract the flaps (V).

URL options for testing: `warp=4` (faster time), `cam=tower`, `paused=1`, `hud=0`, `pr=1` (lower resolution), `skip=20` (with `demo=takeoff`, jump 20 s ahead). `hull=0` shows the simple built-in aircraft shape instead of the 3D model. `world=0` ignores the `world` folder and uses the small built-in terrain. `vista=east,north,altitude,heading,pitch` parks the camera anywhere in the country (metres east and north of Keflavik, metres above sea level, degrees; heading 0 is north, 90 east) and pauses the aircraft, to look at scenery: for example `vista=32271,18183,900,200,-15` looks at Reykjavik from the south-east.

The sea has its own options: `sea=6` (wind force on the Beaufort scale, 0 to 12; 6 is a typical North Atlantic day), `wind=250` (compass bearing the wind blows from; 250 is west-south-west, the prevailing direction round Iceland), `swell=2.5` (swell height in metres, a long regular wave from a different direction than the wind), `oceanq=low|medium|high` (quality of the wave simulation; `medium` is the default, `low` is cheaper, `high` is finest) and `seat=20` (freeze the waves at that second, for pictures). `oceanfft=0` swaps the wave simulation for the older, cheaper sum of sine waves, which repeats more but costs the graphics card less: try it, or `oceanq=low`, if the frame rate drops over the sea.

The land has its own: `relief=0.7` (how strongly hillsides are shaded by their slope; 0 is off, 1 is strong), `detail=1` (close-up grass, moss and rock texture on the ground; `detail=0` is off, higher is stronger), `roads=0` (leave the roads out) and `trees=0` (leave the trees out). Turning these off is the first thing to try if the frame rate is low over land. `scenery=low|medium|high` sets how much scenery is drawn: the Fast, Balanced and Best graphics levels pick low, medium and high, and this overrides them. High has denser forests of fuller trees out to 4.5 km and draws the detailed ground, roads and buildings about 1.5 times farther out; low has thinner, simpler forests with no swaying and no tree shadows, and a shorter reach.

### The manual (developers)

`npm run manual` writes `tsr2manual.html` from the cockpit's own layout (`content/aircraft/tsr2/gr4-cockpit.json`), the key list (`content/controls/sf2-default.json`) and the words in `tools/manual/` (`controls.mjs` the switches, `keys.mjs` the key caps, `chapters.mjs` the rest). It stops with a list when a switch or key that works has no explanation. The panel drawings use `python3 tools/manual/panel_art.py`, the pictures `npx vite build && node tools/manual/pictures.mjs`; run those only when the cockpit's looks change.

### The cockpit

*This describes the first cockpit. Today's is the TSR-2 GR.4 in `tsr2manual.html`.*

Press F1 for the front cockpit of a "what if" TSR-2 GR.2: the aircraft as it might have been after a mid-1980s update, had it gone into RAF service and the Cold War turned hot. It is in the spirit of the F-15E Strike Eagle of those years, set inside the TSR-2's own canopy (its glazing follows the shape of the 3D model).

- **Head-up display** (wide angle, green): pitch ladder on the real horizon, flight path marker where the jet is actually going, heading scale, airspeed and altitude boxes, Mach, g, angle of attack, radar altitude below 5,000 ft, climb rate, a bank scale, the bearing and distance to the Keflavik beacon, and warnings (a flashing break-X and PULL UP when the ground is a few seconds away, STALL, GEAR). With the gear down in the air it adds an approach angle-of-attack bracket and a 2.5-degree glide path line.
- **Three displays.** Left and right are green monochrome, the centre one is colour. Click the five buttons along the bottom of a display to pick its page: **ADI** (attitude), **TFR** (the terrain-following radar profile: the ground ahead along your track, the clearance you set, your flight path and the climb the TFR would ask for; the top-left button sets 200, 500 or 1,000 ft), **HSI** (compass rose, the way to the Keflavik TACAN, distance, time to go, wind), **ENG** (engines and fuel) and **MAP** (a moving map drawn from the game's own height data; the top-left button sets 10, 20 or 40 NM). They start as ADI (left), MAP (centre) and TFR (right).
- **Instruments, laid out the usual way.** The up-front controller (radio and beacon readout) sits under the HUD. Under the left display is the **basic T** of standby dials: airspeed on the left, attitude in the middle, altitude on the right, the heading indicator under the attitude indicator, then angle of attack and climb rate on the lower row. Under the right display are the engine monitor (RPM, jet pipe temperature, fuel flow, nozzle, oil, both engines), a fuel gauge, a g meter (with tell-tale needles for the highest and lowest g) and a clock. The left side of the main panel has the master warning and fire lamps, the gear and flap lights and the navigation computer's screen (live position, track, ground speed and wind); the right side has the master caution and fire lamps, the radar warning scope and the chaff and flare counters. The AOA indexer stands beside the HUD, and a 24-lamp caution and warning panel is on the right wall (click master caution to reset it).
- **Switches are on the side consoles, not the main panel.** Left console: the throttles, the landing group (gear lever, flap lever, gear lights, landing and taxi lights, anti-skid, nosewheel steering), terrain-following controls, fuel, radio and IFF. Right console: navigation computer keypad, armament, electronic warfare, environment, lighting and oxygen. The emergency gear handle is on the left wall. Only the display buttons, the gear lever and master caution do anything; the rest are for looks.
- **Moving parts:** the stick, the twin throttles (with the reheat gate), the rudder pedals, the gear lever on the left console (click it to raise or lower the gear; forward is down) and the flap lever beside it follow your controls.
- **Looking around:** drag the mouse, wheel to zoom, double-click to reset; the Numpad keys snap your head to the sides, back and down while held. The sun casts shadows of the canopy frame across the cockpit.

Everything else on the panels (switches, knobs, radio, IFF, fuel and lighting panels, the armament panel, countermeasures) is for looks; it does not work yet. Options for pictures and tests: `cam=cockpit` starts in the cockpit, with `cpit=front|wide|narrow|tilted`, `yaw=` and `pitch=` (where the head points, degrees), `fov=` (field of view) and `cart=0` (HUD only).

### Loadouts and the sensor check (build W0)

The weapons work has started with its foundation: what the jet carries, and whether a sensor can see a target. Nothing can be fired yet.

- **Loadouts.** Pick one on the quick-start screen. *Wingtip Sidewinders* (the default: an AIM-9L on a rail at each wingtip), *Clean* (nothing) and *Bay strike* (six 1,000 lb bombs in the bomb bay plus the wingtip Sidewinders) can be flown now; *Heavy strike*, *Low-level retarded*, *Air defence* and *Laser strike* are shown greyed with the build that brings them. The stores are now real weight in the flight model: they add mass, change the moments of inertia and move the centre of gravity, and stores hanging in the airflow add drag (bombs in the closed bay add none). *Bay strike* adds about 2,915 kg, so the take-off run is longer and the jet is slower to roll. Where things can hang is the `stations` list in `content/aircraft/tsr2/aircraft.json`, and each loadout is in `loadouts`. Each weapon is its own data file in `content/weapons/<name>/weapon.json` (Sidewinder, a rear-aspect-only test Sidewinder, Sky Flash, the 1,000 lb bomb, the retarded 1,000 lb bomb, Paveway II and the Pave Spike pod); every number in them is marked cited or estimated. Look at the missiles from the chase, orbit or tower cameras (F5, F6, L). `node tools/store-views.mjs` takes pictures of them.
- **The sensor check (Alt+S, or `?sensors=1`).** Draws what two test sensors can see, with a panel at the bottom left saying why. A **test radar** on a 10 m mast by the Keflavik tower watches you: the line from it is green while it tracks you, amber while it is guessing where you went (memory), red when it has lost you or the ground is in the way. The panel shows how big you look to it (your radar cross section, from the side it sees), the weather loss and how far above the ground the line passes. Fly low behind the hills east-south-east of Keflavik and it loses you; climb and it finds you again. A **test heat-seeker** with AIM-9L numbers sits on your nose and watches an orange target drone that circles 5 km ahead of where you switched the check on. Point the nose at the drone to lock it; fly it into cloud, behind a hill or towards the sun and see what happens to the lock. Press Alt+S again to hide it all.
- **What is under it.** Line of sight follows the real terrain and the curve of the Earth (radio waves bend a little more than light, so radar sees slightly farther). Cloud, rain, haze and water vapour each weaken infrared, visible light, laser and the three radar bands by their own amounts. Seekers search, lock, coast on memory for a moment when they lose the target, and only regain it if it comes back into view. The TSR-2's radar cross section was estimated from its 3D model with `tools/rcs/rcs_po.py` (estimated at X band: about 12 m2 nose-on, 60 to 80 m2 side-on and 2 to 8 m2 from the quarters). All of this is in `src/sim/sensors/` and `src/sim/battle/`, and the full plan is in `WEAPONS-PLAN.md` in the Claude Project.

### Shooting at a Tu-95 Bear (build W3, first part)

There is something to shoot at now, and the wingtip Sidewinders fire.

- **The target.** On the quick-start screen pick Target → *Tu-95 Bear* at 1,000, 10,000, 25,000 or 35,000 ft (or `target=tu-95@10000` in the address). The Bear flies a racetrack at 200 knots indicated (about 232 knots true at 10,000 ft and 347 at 35,000 ft). Its first leg crosses your path about 40 km ahead, left to right, timed to get there about when you do. The model is Alex's Tu-95 (credited in `ATTRIBUTION.md`). It loses a little speed for each engine it loses.
- **Firing.** `Backspace` picks the Sidewinder, `T` picks the target (`Alt+Shift+T` the nearest one). The seeker growls when it can see the target's heat and gives a steady tone when it has locked: the green circle is where it is looking and the yellow box is the target. `Enter` fires. `F9` rides behind the missile until it goes off, then comes back; `Shift+F9` looks from behind the missile towards its target. A line at the top says what the hit did.
- **What the missile does.** It flies on its own motor (about 5 s of burn), turns as hard as its fins and speed allow (much less high up), and steers by proportional navigation. Its seeker re-checks every look, so a target that goes behind a hill or into thick cloud is lost and only found again if it comes back into view; the sun can pull it off. Like a real heat-seeker it steers for the engines, not the middle of the aircraft: far off the four engines blur into one spot, close in it picks one. The fuze sets it off at its closest pass to any part of the Bear, inside 9 m.
- **Damage, part by part.** The Bear is 26 boxes (nose, fuselage sections, wing panels, the fin and tailplanes, four engines, five fuel tanks, the flight deck and the tail gunner), each with its own hit points and what losing it does. The warhead's fragments fly out in a belt (leaning forwards when the missile is going fast) and the blast is strong only close in. A lost engine slows it; fewer than two engines, a destroyed wing, fuselage, fin or flight deck, or a fire that spreads to a tank, brings it down. One Sidewinder rarely does that straight away. From dead astern it usually goes off by the tail and wrecks the tail cone, the gunner or half a tailplane, and the Bear flies on; from the front or side it reaches the engines and often stops one, sometimes starting a fire.

### Flares and chaff (build CM1)

Both aircraft now carry decoys, and every seeker in the game is fooled by them (or not) for the reasons a real one would be.

- **What they carry.** The TSR-2 has four AN/ALE-40 dispensers built flush into its lower rear fuselage: 30 MJU-7 flares and 60 RR-170 chaff cartridges (the RAF fitted ALE-40, with these cartridges, to its Phantoms around 1982). Press `X` for a flare and `C` for chaff; the line at the bottom of the screen counts them down. The Bear has four APP-50 dispensers at the back of its inner engine nacelles (the Tu-95MS carries them in its undercarriage fairings): 64 flares and 64 chaff. Each cartridge is a data file in `content/countermeasures/`, and where the dispensers are is the `countermeasures` block in each aircraft's file.
- **A flare** is a white-hot pellet thrown out downwards: it slows down fast in the air, falls, and burns for about 4.5 seconds, less brightly in thin air. A heat-seeker of the 1980s cannot tell two hot things in its small patch of sky apart; it steers for the middle of everything it sees there, weighted by brightness. A flare brighter than your engines drags that middle towards itself, and as it falls behind, your jet drops out of the patch and the seeker is left on the flare. An MJU-7 is about five times as bright as the TSR-2 at full dry power seen from behind, but a little less than the TSR-2 in full reheat, so from dead astern **come out of reheat before you flare**. The AIM-9L counts a flare at two thirds of its brightness (its small flare rejection); the old rear-aspect test missile and the sensor check's ground heat-seeker have none.
- **Chaff** is a cloud of cut foil: it stops in the air almost at once, drifts with the wind and, for a while, echoes radar as strongly as an aircraft (one RR-170 about four times the TSR-2 seen from the front, but less than the TSR-2 seen from the side). A Doppler radar sorts echoes by speed, and chaff moves with the air, so it only fools one when you **fly across its beam**; flying towards or away from the radar, it ignores the chaff. A pulse radar also sorts by range. Once a radar has been pulled onto the chaff it is the jet it can no longer see. Nothing in the game hunts you by radar yet; Sky Flash (W4) and the SAMs (W7) will use this.
- **The Bear fights back.** Its crew drops flares and chaff when it sees your missile coming. 1980s Bears had no missile-approach warning, so the tail gunner has to spot the missile's smoke: likely from behind within about 8 km, less so from the sides, hardly at all head-on, and not through mist or cloud. After a second or two it throws out six salvos, each two flares and one chaff. Its four turboprops are much cooler than a jet, so its flares outshine them easily: in 20 test shots each, from 2 or 3 km behind the crew saw every missile and every one went for a flare (with no flares all 20 hit); from 700 m behind 8 of 20 still hit (the crew has less time); head-on the crew saw only 6 of 20 and 16 hit; from 2 km in thick mist 15 of 20 hit. So shoot from close in, from the side or the front, or in murk. The HUD says when the crew has seen it, and a miss says what fooled the missile ("went for a flare").
- **Watch it in the sensor check (Alt+S).** A ground heat-seeker now stands beside the test radar, aimed at you by its gunner. Fly away from Keflavik low and at dry power until it says TRACKING, then press `X`: its line jumps to the flare and the panel says DECOYED. For chaff: fly across the radar's line of sight (side-on to it, not low), wait for TRACKING and press `C` several times.

### The quick-start screen

The game opens on a screen where you choose:

- **Aircraft.** Only the BAC TSR-2 so far.
- **Weather.** The six weathers, each with a picture, its wind and its swell. You can still change it in flight with Alt+W.
- **Start.** On the runway at Keflavik facing the wind (the default), on runway 10 (facing east) or 28 (facing west), or **in the air** over one of eleven places: Keflavik airfield, Reykjanes lighthouse, the Blue Lagoon, Reykjavik, Snaefellsjokull, Thingvellir, Hekla, the Westman Islands, Eyjafjallajokull, Jokulsarlon and Akureyri. An air start also asks for a height above the ground (1,500, 5,000, 15,000 or 30,000 ft). It begins with the gear and flaps up, the stability assist on, a believable speed for that height (350 to 450 knots) and the throttle that holds it, so the jet starts level. If mountains lie ahead on the start heading the start is raised so you are not in a hillside within the first minute.
- **Fuel.** Light (about 5,200 kg), standard (10,150 kg, the weight the performance figures use) or full (11,500 kg).
- **Graphics.** Fast (low-quality clouds and sea, no close-up ground detail or trees, no extra sharpness on Retina screens), balanced (the game's normal look) or best (finest clouds and waves).
- **Loadout.** What the jet carries (see "Loadouts and the sensor check" above). Each card says how much weight it adds.
- **Target.** None, or a Tu-95 Bear at one of four heights (see "Shooting at a Tu-95 Bear" above).

It remembers your last choice. While you choose, the country's data loads in the background, so Fly is usually ready when you are. Press Esc in flight to end the flight and come back to the screen. A start place whose scenery is not in your copy of the `world` folder (for example the smaller preview) is greyed out.

The screen only sets the same address options the game already had, so a link does the same thing: `?at=hekla&alt=5000&weather=storm&fuel=full&gfx=fast`. The options are `at=<place>` (`keflavik`, `range`, `reykjanes`, `bluelagoon`, `reykjavik`, `snaefellsjokull`, `thingvellir`, `hekla`, `vestmannaeyjar`, `eyjafjallajokull`, `jokulsarlon`, `akureyri`), `alt=1500|5000|15000|30000`, `weather=`, `end=10|28`, `fuel=light|standard|full`, `gfx=fast|balanced|best`, `load=sidewinders|clean|strike-bay|strike-full|low-level` and `target=none|tu-95@1000|tu-95@10000|tu-95@25000|tu-95@35000`. `sensors=1` starts with the sensor check on. A graphics level only fills in the options the address does not already name, so `gfx=fast&clouds=high` is fast with good clouds. With any of these in the address you still see the screen (they are its starting choices); add `menu=0` to skip it. The screen is also skipped for `vista=` and `demo=` (the test tools).

### Weather

The game starts on a westerly showery day (about force 6 from the west-south-west). Press Alt+W to step through the other weathers, or pick one in the address: `weather=clear|fair|showers|overcast|rain|storm`.

- **Wind** blows the same way over the land and the sea, gets stronger with height and turns a little to the right as it climbs. It comes in gusts that are rougher over land, in cloud and low down. The jet feels it through the air: it crabs into a crosswind, a tail wind lengthens the take-off run, and gusts shake it. The HUD's WIND row shows where the wind comes from (compass bearing) and its speed in knots, and the H/X row shows the head wind and cross wind on the nose.
- **The sea follows the weather.** Wave height, wave direction and swell are worked out from the same wind, so a storm means a big sea and clear weather a gentle one. Changing the weather with Alt+W changes the sea about half way through the 8-second blend.
- **Clouds** come in three layers (low cumulus, medium, high cirrus). They drift with the wind. You can fly into them: the view goes grey and short-sighted. Clouds cast shadows on the sea and the land. The windsocks at both ends of the runway point downwind.
- **Rain** falls out of the cloud in the showers, rain and storm weathers. You see it as streaks, slanted by the wind and by how fast you fly, and the sky, the sea and the ground go darker and greyer.

URL options for weather: `weather=storm` (start in that weather), `clouds=low|medium|high|off` (how carefully the clouds are drawn; `low` is the first thing to try if the frame rate drops, `off` removes the clouds and their shadows), `rain=0` (no rain streaks), `windsim=0` (the jet ignores the wind; the sea and clouds still follow it), `wxt=30` (freeze the weather clock at that second, for pictures), `end=10` or `end=28` (start from that end of the runway instead of the one into the wind), and the older `sea=`, `wind=` and `swell=` options, which still override the weather's own wind and waves.

### The world data (developers)

`world/` is made by scripts in `tools/world/` (Python 3 with numpy, pyproj, rasterio, shapely, opencv-python-headless, duckdb and pyarrow), in this order:

```
python3 tools/world/build_terrain.py <IslandsDEM 20 m .tif> world      # 64 m height tiles + 256 m country grid
python3 tools/world/fetch_eox.py world <cache folder>                  # download the Sentinel-2 photo tiles (about 225 MB)
python3 tools/world/build_imagery.py world <cache folder>              # cut them into a detail photo and an overview per tile
python3 tools/world/fetch_buildings.py <buildings.parquet>               # Overture building footprints for Iceland
python3 tools/world/build_buildings.py <buildings.parquet> world        # rectangles, estimated heights, size classes
python3 tools/world/build_shore.py <IslandsDEM 20 m .tif> world        # shoreline distance map per coastal tile (about 80 s)
python3 tools/world/fetch_forest.py <forest folder>                     # Copernicus tree cover density + leaf type for Iceland (20 m)
# ESA WorldCover 2021 v200: download the eight 3-degree GeoTIFFs N63/N66 x W015/W018/W021/W024 from
#   https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/  (named ESA_WorldCover_10m_2021_v200_<tile>_Map.tif; use curl, GDAL's own web reading fails behind some proxies)
python3 tools/world/fetch_roads.py <roads.parquet>                      # Overture road segments for Iceland
python3 tools/world/build_landcover.py <WorldCover tiles folder> <forest folder> world    # ground-cover class per 20 m cell
python3 tools/world/build_roads.py <roads.parquet> world                # road lines clipped and packed per tile
python3 tools/world/pack_world.py world                                 # index.js, ov.js, buildings.js, shore.js, roads.js, lc/
python3 tools/world/build_los_grid.py world                             # coarsemax.js: highest ground near each 256 m post, for line of sight (numpy only, a few seconds)
```

**Line of sight.** `coarsemax.js` keeps, for each post of the 256 m country grid, the highest of the 64 m fine posts within 128 m of it, so a radar far from the player (where the fine tiles are not loaded) cannot see through a ridge the averaged grid has smoothed away. A world folder without it still works; far-off lines of sight then use the averaged grid with an 80 m safety margin.

**The coast and the sea.** The land mesh only has a post every 64 m or coarser, so it cannot draw a smooth coast by itself: the edge used to follow the mesh and looked jagged. Each tile that touches the sea therefore also has a *shoreline map*: the distance to the water's edge, to a few metres, on a 16 m grid (`world/shore.js`, made from the elevation model's sea mask by `build_shore.py`). The pixel shader reads it to put the water's edge exactly where the real coast is, with wet sand on the land side, and the mesh reads it to decide which triangles are land. The water itself is drawn per pixel by `src/render/ocean.ts`. Its waves come from a real ocean simulation (Tessendorf's method, `src/render/oceanFft.ts` and `oceanFftMath.ts`): a wind sea and a swell from another direction, with the waves' shape and motion worked out by a fast Fourier transform on the graphics card, in three overlapping sizes so the pattern does not visibly repeat. It is lit by the sky with sun glitter, and has whitecaps where waves pile up and foam that lingers and fades behind them. The foam also lines the shore. The same code paints the open-sea sheet and the water pixels of the coastal tiles, so there is no seam. Surf lines and the photo's own shallows show near the beach. An older `world` folder without `shore.js` still works (the coast is then as rough as before).

**The ground, forests and roads.** The satellite photo is flat, so the ground adds its own detail. Each tile has a *ground-cover map* (`world/lc/`, 20 m cells, made by `build_landcover.py` from ESA WorldCover and Iceland's own forest map): grass, moss, bare lava or gravel, snow, wetland, scrub, forest, farmland, built-up or water, and for forest the canopy cover and whether the trees are conifers or birch. The terrain shader uses it for close-up texture (grass tufts, moss cushions, rock) that fades out with distance, and shades hillsides by their slope (`src/render/groundDetail.ts`). The same map decides where the trees go (`src/world/trees.ts`): up to about a kilometre out they are real low-poly spruce and birch (with trunks), out to about 3 km sparser and bigger, and farther away the forest is only colour on the ground. Placement is repeatable, so a forest looks the same every flight. Roads (`world/roads.js`, from Overture Maps, which is OpenStreetMap data) are real strips of geometry that follow the terrain (`src/world/roads.ts`, `src/render/worldRoads.ts`): asphalt with edge lines and centre dashes on main roads, plain asphalt on streets, and gravel on tracks, with soft verges that blend into the photo. Main roads are drawn out to 6 km, streets and tracks within 2 km. A world folder without `lc/` or `roads.js` still works (flat ground colour, no trees, roads only as they appear in the photo).

Every file is a tiny `.js` file that calls `__sf2w("name","base64")`, so a browser can load it from a double-click (where `fetch` of a local file is blocked). `b/`, `ov_cache/`, `shore_cache/`, `lc_cache/`, `rd_cache/` and the `.json` files in `world/` are only inputs to `pack_world.py` and are not needed to play. How it works is in `src/world/` (grid, loading, streaming, level-of-detail rules), `src/render/worldTerrain.ts`, `src/render/worldBuildings.ts`, `src/render/worldRoads.ts` and `src/render/worldTrees.ts`.

## Bombing and terrain following (build W1)

The TSR-2 is now a bomber. Pick a strike loadout on the quick-start screen (or `?load=strike-full` for ten 1000 lb bombs, `?load=low-level` for six retarded bombs) and start at the **Weapons range** (`?at=range`), a lava field on the Reykjanes peninsula with a bombing circle, trucks, tanks, a radar van, a SAM launcher, a bunker, a hangar and a runway section to hit. `?range=0` leaves the targets out.

Keys (Strike Fighters 2 layout where SF2 has the command; ours where it does not). Everything is also a switch in the cockpit: click it.
- **K** terrain following on and off; **Shift+K** clearance (200, 500, 1000 ft); **Ctrl+K** or **Alt+K** ride (soft, medium, hard). It flies the pitch axis only: you steer and set the throttle. It needs the stability assist, wheels and gear up, flaps up and 250 kt or more, and it climbs on its own (FLY UP) if the ground comes closer than the ride allows. Moving the stick switches it off, as with the autopilot in Strike Fighters 2.
- **D** bay doors, **M** master arm, **Alt+D** fuze (impact or delay), **Enter** release, **\\** (backslash) next air-to-ground weapon, **]** and **[** ripple count and interval (with Shift to go back), **E** and **Shift+E** pick a ground target (**Ctrl+E** the closest), **Ctrl+J** jettison all bombs safe. The HUD shows the bomb pipper (CCIP), the release cue and the time of fall.
- `?tfr=1` starts with terrain following on (for tests). `node tools/check-bomber.mjs` flies a scripted terrain-following run and a bombing run in the built game and prints the results.

The numbers behind it (terrain-following ride table, bomb drag, fuze and arming times, blast and fragment effects) are estimates; they are listed on the build page in the Project.

## For developers

```
npm test             # 428 tests: atmosphere, loader, flight model, keyboard and key map, 3D model and gear, world tiles and buildings, shoreline map, ocean waves and whitecaps, ground cover and trees, roads, weather, quick-start screen, cockpit avionics, stores and loadouts, line of sight, weather loss per band, seekers, radar cross section, missile flight and guidance, the Bear's flight and damage, whole Sidewinder shots, flares and chaff
                     # (a few need the real world folder: SF2_WORLD=<folder>, SF2_LOS_WORLD=<folder>; they are skipped without it)
npm run typecheck
npm run build        # static site in dist/
npm run report       # prints take-off, top-speed and handling numbers for the TSR-2
npm run model        # rebuilds content/aircraft/tsr2/tsr2.glb from the OBJ and textures in Aircraft/TSR2 (needs python3, numpy, pillow)
node tools/shot.mjs  # headless screenshots into ./shots (needs a build first)
node tools/check-runway.mjs  # checks the runway paving is not covered by the ground along the take-off run (needs a build first; exit code 1 if covered)
node tools/check-cockpit.mjs # presses keys and clicks through the cockpit (F1, Numpad look, HUD only, display buttons, gear lever, F5) and checks each works (needs a build first)
node tools/cockpit-views.mjs shots/cockpit  # pictures of the cockpit from ten head angles (needs a build first; VIEWS=front,left picks some)
node tools/check-sensors.mjs # the loadout cards, a flight with Bay strike, and the sensor check in the open and behind the hills (needs a build first)
node tools/check-combat.mjs  # the Target row, then a Sidewinder shot at the Bear: lock, fire, ride the missile, the hit (needs a build first)
node tools/check-countermeasures.mjs  # flares and chaff from the TSR-2, the Bear's crew answering a Sidewinder, decoys in the sensor check
python3 tools/targets/usdz_to_glb.py <model.usdz> <out.glb> --length 46.2   # turns a .usdz model (Apple's format) into a .glb, scaled to
                             # a real length (needs numpy and usd-core: pip install usd-core); how the Bear was made
python3 tools/rcs/rcs_po.py content/aircraft/tsr2/aircraft.json  # estimates the TSR-2's radar cross section from its 3D model and writes the tables into aircraft.json (about 2 minutes;
                             # needs numpy and matplotlib; also writes tools/rcs/tsr2-rcs-report.json and a polar plot, tools/rcs/tsr2-rcs-x-band.png)
```

The aircraft's 3D body is the model in `Aircraft/TSR2`, converted to `content/aircraft/tsr2/tsr2.glb`; its size and position come from the "visual" part of `aircraft.json`. To change the model, replace the files in `Aircraft/TSR2/model`, run `npm run model`, then adjust "visual" and the crash points if the shape is different.

Layout: `src/sim` is the pure TypeScript simulation (no browser, no three.js, fixed 100 Hz, doubles); `src/sim/sensors` is line of sight, weather loss and seekers, and `src/sim/battle` is the battlespace that runs sensors and targets alongside the jet; `src/sim/combat` is missile flight, the engagement (firing, guidance, fuzes) and damage by part.
`src/render` is the three.js scene; `src/render/cockpit` is the cockpit (geometry, panels, displays, HUD, the cockpit view), and `src/cockpit/avionics.ts` is the pure maths behind its readouts. `src/world` is the whole-country data (tile grid, file loading, height tiles, streaming, level-of-detail rules); it has no graphics code, and the sim only sees it through the small `HeightField` interface. `src/input`, `src/ui` are controls and HUD.
`content/` holds data: the aircraft (JSON + schema, every number marked cited or estimated), the weapons (`content/weapons`), the targets: the Bear and the sensor-check drone (`content/targets`), the flare and chaff cartridges (`content/countermeasures`), the airfield, and terrain. A data file with a mistake stops the game with a message saying which file, which field and what is wrong.
See `ATTRIBUTION.md` for data sources and licences. Project planning notes are kept in the Claude Project.

World axes in the sim: x east, y north, z up, metres, centred on Keflavik. Body axes: x forward, y right, z down.
Conversion to three.js axes happens in one place: `src/render/frames.ts`.
