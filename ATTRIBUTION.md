# Attribution and data sources

Everything that is not original to this project, with its licence and where it came from.
Update this file whenever a new data source or library is added.

## Terrain

| What | Where it is used | Source and licence |
| --- | --- | --- |
| IslandsDEM v1.0, 10 m elevation model of Iceland | `content/terrain/keflavik/` (a 32 x 32 km window around Keflavik, averaged down to 64 m posts by `tools/terrain/build_keflavik.py`) | National Land Survey of Iceland (Landmælingar Íslands), CC BY 4.0. https://ftp.lmi.is/gisdata/raster/IslandsDEMv1.0_10x10m_isn93_zmasl.tif . Derived from ArcticDEM. |
| ArcticDEM | Source data behind IslandsDEM | Porter, C., et al., 2018, ArcticDEM, Harvard Dataverse, https://doi.org/10.7910/DVN/OHHUKH . Polar Geospatial Center, University of Minnesota, with support from the U.S. National Science Foundation. Acknowledgement requested. |

The terrain in `content/terrain/keflavik/height.f32` is a modified (resampled) version of the above. The runway strip is flattened to the published runway elevations in the simulation and the renderer.

### Whole-Iceland world (the `world` folder)

| What | Where it is used | Source and licence |
| --- | --- | --- |
| IslandsDEM v1.0 at 20 m, whole country (EPSG:3057 / ISN93 grid) | `world/h/`, `world/coarse.js`: averaged down to 64 m posts per 12.8 km tile and to a 256 m country-wide grid by `tools/world/build_terrain.py`; also `world/d/` (20 m detail tiles) and `world/d10/` (10 m pack) by `tools/world/build_detail.py` | National Land Survey of Iceland (Landmælingar Íslands), CC BY 4.0. Same dataset family and licence as the 10 m model above. Derived from ArcticDEM. https://ftp.lmi.is/gisdata/raster/IslandsDEMv1.0_20x20m_isn93_zmasl.tif . |

| Shoreline distance map (801 x 801 signed distances per coastal tile, 16 m grid) | `world/shore.js`, made by `tools/world/build_shore.py` | Derived from the same IslandsDEM 20 m model: its no-data cells that connect to the open ocean are the sea, and the map is the distance to that edge. Same licence (CC BY 4.0, National Land Survey of Iceland). |

The ocean's wave and whitecap model is original code that uses published formulae: the JONSWAP / Pierson-Moskowitz wave spectrum, deep-water wave dispersion, Tessendorf's FFT ocean method and its surface-squeeze (Jacobian) foam criterion (J. Tessendorf, *Simulating Ocean Water*, SIGGRAPH course notes, 2001), Monahan and O'Muircheartaigh's whitecap-coverage law (W = 3.84e-6 U^3.41), Fresnel reflection and the GGX highlight. The fast Fourier transform is written for this project. No third-party code or textures are used.

The Keflavik tile in `world/` replaces the older 32 km window when the `world` folder is present. Heights there differ from the older file by about 1 m RMS: the old pipeline was half a post out of register, the new one is not.

### Ground cover, forests and roads (the `world` folder)

| What | Where it is used | Source and licence |
| --- | --- | --- |
| ESA WorldCover 2021 v200 (10 m land cover: trees, shrub, grass, crops, built-up, bare, snow, wetland, moss, water) | `world/lc/`: one ground-class byte per 20 m cell, made by `tools/world/build_landcover.py`. Drives the close-up ground texture and the tree placement. | © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium. CC BY 4.0. https://esa-worldcover.org |
| Copernicus High Resolution Layer Forest: Tree Cover Density and Dominant Leaf Type 2018 (20 m), as served for Iceland by the Natural Science Institute of Iceland / National Land Survey of Iceland WMS | `world/lc/` (canopy cover 0-7 and the conifer / broadleaved flag), fetched by `tools/world/fetch_forest.py`. Used because WorldCover's tree class marks only a tiny part of Iceland's real forests. | Copernicus Land Monitoring Service, Copernicus HRL data, free and open with attribution ("Produced using Copernicus data and information funded by the European Union - EU-DEM / HRL Forest layers"); distributed in Iceland by the Natural Science Institute of Iceland (Náttúrufræðistofnun Íslands) with the National Land Survey of Iceland (https://gis.lmi.is). The leaf-type and cover values are read from the map's colours, which is approximate. |
| Overture Maps Foundation "transportation" theme (road segments, from OpenStreetMap), same release as the buildings | `world/roads.js`, made by `tools/world/fetch_roads.py` and `tools/world/build_roads.py`. Lines are clipped to tiles and simplified to a metre. Class, paved or not, and bridges come from the source's tags; surface is guessed from the tags where missing (tracks are treated as gravel). | ODbL 1.0, "© OpenStreetMap contributors" and the Overture Maps Foundation. Share-alike applies to the database: the packed `world/roads.js` is a derived database and is released under ODbL too. https://docs.overturemaps.org/attribution/ |

The close-up ground texture (grass, moss, lava rock, gravel) is generated in code from noise; no photos or third-party textures are used. Trees are low-poly shapes written for this project.

## Satellite photos

| What | Where it is used | Source and licence |
| --- | --- | --- |
| Sentinel-2 cloudless 2024 (web-mercator, zoom 13, about 8 m per pixel at this latitude) | `world/i/` (1548 x 1548 px detail photo per 12.8 km tile) and `world/ov.js` (258 x 258 px overview per tile), cut and re-projected into the world's local plane by `tools/world/fetch_eox.py` and `tools/world/build_imagery.py` | "Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)". Licence CC BY-NC-SA 4.0: free to copy and adapt for non-commercial use with credit, and anything derived must be shared under the same licence. This project is non-commercial freeware, which fits. **If the project ever becomes commercial, this imagery must be replaced.** Tiles were fetched from EOX's public tile service: https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/ |

The photos are re-projected and re-compressed (WebP), so they are modified versions of the originals. The Sentinel-2 images are a mosaic of many satellite passes, so they show no sun shadows and a few seams, and they are about 10 m per pixel, so single buildings and cars are not visible in them.

### Nevada 1986 (the `packs/nevada-1986` folder)

| What | Where it is used | Source and licence |
| --- | --- | --- |
| USGS 3D Elevation Program (3DEP), 1/3 arc-second | `world/h/`, `world/d/`, `world/coarse.js`, `world/apron.js` | U.S. Geological Survey, public domain |
| ESA WorldCover 2021 Sentinel-2 composites | `world/apron_i.js` | (c) ESA WorldCover project, CC BY 4.0, contains modified Copernicus Sentinel data |
| Copernicus Sentinel-2 L2A scenes | `world/i/`, `world/ov.js` | Contains modified Copernicus Sentinel data, processed by this project (free and open Copernicus licence) |
| Landsat 5 TM, June 1986 | The same photos where the land has changed: Las Vegas, Lake Mead, Tolicha Peak, Groom Lake | USGS/NASA Landsat, public domain |
| Overture Maps Foundation and OpenStreetMap: roads, buildings, airfield outlines | `world/roads.js`, `world/buildings.js`, `content/airfield-layouts/`; what was built after 1986 is taken out | (c) OpenStreetMap contributors, ODbL 1.0 |
| ESA WorldCover 2021 v200 | `world/lc/` | (c) ESA WorldCover project, CC BY 4.0, contains modified Copernicus Sentinel data |
| Desert ground materials | `world/mat/` | Made from the project's CC0 ground materials by `tools/assets/desert_materials.py`, CC0 |

## Airfield

| What | Source |
| --- | --- |
| Keflavik (BIKF) runway 10/28 threshold coordinates, elevations, length and width | Public airport data listings: https://airportguide.com/airport/info/KEF and https://sprinkle.com/airport/BIKF . Facts only; cross-checked against the 10 m elevation model along the runway. |
| Every other airfield and airstrip in Iceland (101 in all; today's runways, not necessarily those of the 1980s): runway centre lines, widths and surfaces | `content/airfields/*.json`, made by `tools/world/build_airfields.py` from the Overture Maps Foundation "infrastructure" theme (airport runway lines, which are OpenStreetMap data). Names, IATA codes and runway-light flags come from OurAirports (public domain); ground heights at the runway ends come from the project's own terrain. Where a runway has no surface or lights tag the tool guesses (asphalt at 1,200 m or more, gravel below; lit when paved and 1,000 m or more), and the end numbers are worked out from the line's direction with a magnetic variation of about 17.6 degrees west. Keflavik 10/28 keeps its hand-entered values; its 01/19 runway comes from the map data. | ODbL 1.0, "© OpenStreetMap contributors" and the Overture Maps Foundation (share-alike applies to the derived `content/airfields/` database). OurAirports: public domain, https://ourairports.com/data/. |
| Airfield layouts (`content/airfield-layouts/*.json`): taxiways, aprons, hangars, shelters, towers | Keflavik, Reykjavik and Akureyri were drawn by hand over aerial photographs of 1985 and 1986 from the Natural Science Institute of Iceland (Náttúrufræðistofnun, https://www.natt.is), whose open data is CC BY 4.0; the photo service itself does not state a licence. The other fields are from OpenStreetMap, © OpenStreetMap contributors, Open Database License (ODbL) 1.0, https://www.openstreetmap.org/copyright , checked against the same photographs. The layout files made from OpenStreetMap are offered under the ODbL too. The photographs are not in the game. Building heights and colours are estimates. |
| Buildings in the scene | With the `world` folder present: every building in Iceland, from the Overture Maps Foundation buildings theme, release 2026-10-21.0 (see below). Without it, placeholder boxes written for this project (not real data). |

### Buildings (the `world` folder)

| What | Where it is used | Source and licence |
| --- | --- | --- |
| Overture Maps Foundation "buildings" theme, release 2026-10-21.0: about 206,000 footprints in Iceland (OpenStreetMap, Microsoft ML Buildings, Google Open Buildings and others, merged by Overture) | `world/buildings.js`, built by `tools/world/fetch_buildings.py` and `tools/world/build_buildings.py`. Each footprint becomes its smallest enclosing rectangle, shrunk to the same area. | ODbL 1.0 (with attribution "© OpenStreetMap contributors" and the Overture Maps Foundation). Share-alike applies to the database: the packed `world/buildings.js` is a derived database and is released under ODbL too. https://docs.overturemaps.org/attribution/ |

Building heights are mostly **estimated**, not measured: only a few hundred of the 206,000 buildings carry a real height in the source data. The rest get a height from their type (house, warehouse, church and so on), their floor count where known, and their footprint area (`estimate()` in `tools/world/build_buildings.py`). Buildings are shown as they are today, not as in the 1980s, so the Keflavik base areas and Reykjavik show 2020s buildings.

## Aircraft: BAC TSR-2

All numbers in `content/aircraft/tsr2/aircraft.json` carry a `provenance` entry marked `cited` (with a link) or `estimated` (with a note). Cited sources:

- Migflug TSR-2 page, https://migflug.com/aircraft/bac-tsr-2/ : dimensions, empty mass, engine thrust ratings, Mach limiter, landing gear layout.
- Landing gear (secondary sources; the `gear.*` provenance note in `aircraft.json` says which figure came from where): Steve Naylor's HyperScale articles on the Airfix 1/48 TSR.2 main gear, https://hyperscale.com/2009/features/tsr2splaysn_1.htm (quotes the maximum main-gear track of 13 ft 6 in from F. Barnett-Jones's book "TSR-2 Phoenix or Folly?", second-hand) and https://mail.hyperscale.com/2009/features/tsr2splaysn_2.htm (his measurement of an 18 degree leg splay on the starboard leg of XR220 at RAF Cosford); BAE Systems Heritage TSR-2 page, https://heritage.baesystems.com/page/bac-tsr-2 (tandem main wheel units retracting into the fuselage); the PPRuNe thread "TSR-2 (Merged a few times)", https://www.pprune.org/aviation-history-nostalgia/63009-tsr-2-merged-few-times-9.html (an extract from Barnett-Jones's 1997 Aeroplane Monthly article mentioning a tandem wheel configuration, and a poster saying the TSR-2 main gears retracted forward and turned about the ankle joint); and the Migflug page listed above (tandem twin-wheel main units retracting forward into the fuselage sides). None of them gives a main tyre count, so two tyres a bogie is a reading of "tandem". Facts only; nothing copied.
- War Thunder forum thread quoting the BAC TSR.2 Weapons System brochure, https://forum.warthunder.com/t/bac-tsr-2-technical-data-and-discussion/1611 : g limits (secondary source).

Everything else (aerodynamic tables, engine lapse, gear springs, control gains, fuel flow) is an estimate tuned against the cited figures and is marked as such. The 3D body is original work made in Blender (see below). The simple built-in shape the game falls back to (`?hull=0`) and the animated landing gear and afterburner flames are original work built from basic shapes.

### Aircraft, weapon and rack models (ADR-139)

| What | Detail |
| --- | --- |
| Files | `content/aircraft/<id>/<id>.glb`: TSR-2, Lightning F.6, F-14A, F-15C, JA 37, MiG-21bis, MiG-23MLD, MiG-25PD, MiG-29, MiG-31, F-16A, Su-25, Su-27S and Yak-38. |
| Origin | Original work for this project, built by Python scripts in Blender. Paint and markings are painted by the scripts. |
| Shape reference | Three-view drawings, used only to measure outlines and not shipped with the game. TSR-2 and MiG-21bis: Greg Goebel, public domain, from Wikimedia Commons. The other drawings also come from Wikimedia Commons; their authors and licences are still to be noted here before a release. |
| TSR-2 | Replaces the model Alex supplied. Its body sections were checked against that model too, whose origin was never recorded (`Aircraft/TSR2/model/`, no longer used by the game). |

### Wingtip AIM-9L Sidewinders (Build 12)

| What | Detail |
| --- | --- |
| Code | `src/render/sidewinder.ts` draws the missile and its rail from simple shapes. The model is original: nothing was traced from a photograph, drawing or other 3D model. |
| Published facts used | Length 2.87 m, body diameter 127 mm, fin span 0.63 m, launch weight about 190 lb (85 kg): US Air Force AIM-9 Sidewinder fact sheet, https://www.af.mil/About-Us/Fact-Sheets/Display/Article/104557/aim-9-sidewinder/ (the same page describes a cylindrical body with rear wings carrying rollerons and detachable double-delta control surfaces behind the nose). The 279 mm canard span is the "wingspan" figure on the Wikipedia AIM-9 page (my reading: it is the control-surface span). |
| Estimated | Where each part sits along the body, the canard and fin outlines, the dome shape, the rail plate and its size, and all colours (a pale grey body with a yellow band is an artistic choice). |
| Mounting | A what-if: the real TSR-2 never carried an air-to-air missile. The missile hangs on a rail plate at each wingtip, in the manner of the F-16 and F/A-18. The position is measured off the supplied 3D model (now the `tip-l` and `tip-r` stations in `aircraft.json`). Since build W0 the flight model carries their weight and drag. |

## Weapons foundation (build W0)

Everything here is original code written for this project. Methods were taken from published papers and standards; no code was copied.

| What | Source |
| --- | --- |
| Weapon data (`content/weapons/`) | Each file says which numbers are cited and which are estimated, and where they came from. AIM-9L: launch mass 85.3 kg, WDU-17/B warhead 9.4 kg, infrared proximity fuze (Wikipedia, "AIM-9 Sidewinder"); length and fin span from the US Air Force fact sheet (see Build 12). Sky Flash: 193 kg, 3.68 m, 203 mm, 1.02 m span, 39.5 kg warhead, semi-active radar homing, RAF service from 1978 (Wikipedia, "Skyflash"). RAF 1000 lb bomb, No. 107 and No. 117 (retarded) tails: PPRuNe forum discussion; six in the bay and four on wing pylons from a forum thread quoting the book *TSR2: Britain's Lost Bomber*. Paveway II: bang-bang canard steering and laser blocked by cloud, smoke and rain (Afterburner explainer); the UK Paveway II on a British 1000 lb bomb (a mod-maker's reference, still to be confirmed). Pave Spike: 420 lb daylight TV and laser pod on RAF Buccaneers from 1979 (National Museum of the US Air Force; Wikipedia, "Pave Spike" and "TIALD"). Seeker angles, track rates, signal thresholds and everything about how the weapons fly are estimates, marked as such. |
| Field names | The weapon files keep a `sf2` block naming the matching Strike Fighters 2 WeaponData fields (for example SeekerFOV, SeekerGimbleLimit), so SF2 data can be brought across later. The field names are used for compatibility only; no SF2 files are included. |
| Radar cross section tool (`tools/rcs/`) | Physical optics on the triangles of the supplied TSR-2 model, following the method of POFACETS (D. C. Jenn, Naval Postgraduate School; *Radar and Laser Cross Section Engineering*, AIAA) and the exact triangle integral by Gordon (W. B. Gordon, "Far-field approximations to the Kirchhoff-Helmholtz representations of scattered fields", IEEE Trans. Antennas Propagat., 1975). The code is new, checked against the exact answer for a flat plate and a sphere. The hand-added terms for intakes, exhaust cavities, the cockpit and corner reflectors are estimates. The "Swerling 1" fluctuation and the fourth-root range rule are textbook radar (M. I. Skolnik, *Introduction to Radar Systems*). |
| Rain loss on radar | ITU-R Recommendation P.838-3, "Specific attenuation model for rain for use in prediction methods" (coefficients k and alpha at 3 and 10 GHz, horizontal polarisation). |
| Cloud loss on radar | ITU-R Recommendation P.840, "Attenuation due to clouds and fog" (specific attenuation per g/m3 of liquid water at 3 and 10 GHz, about 0 C). How much liquid water each cloud holds is an estimate. |
| Cloud, rain, haze and water vapour on infrared, light and laser | Estimates in the shape of the usual extinction laws (Beer-Lambert, rain extinction as a power of the rain rate); the numbers are marked estimated in `src/sim/sensors/transmission.ts`. |
| Earth's curve | Effective Earth radius factors 4/3 for radar and 7/6 for light are the standard values for a normal atmosphere (ITU-R P.453 / P.834 and any radar textbook). |
| Target drone (`content/targets/drone`) | Invented: a small jet target drone, all numbers estimated. |
| Line-of-sight grid (`world/coarsemax.js`) | Made from the same IslandsDEM heights as the rest of the world folder (see Terrain), by `tools/world/build_los_grid.py`. |

## The Bear and Sidewinder firing (build W3, first part)

| What | Source |
| --- | --- |
| Tu-95 Bear 3D model (`content/targets/tu-95/tu-95.glb`) | "Tu-95 BEAR" by meminbiyikli (https://sketchfab.com/meminbiyikli), licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), from https://sketchfab.com/3d-models/tu-95-bear-8b535275901f421086bbd9fe7626878e, supplied by Alex as a .usdz file. Changes: converted to .glb by `tools/targets/usdz_to_glb.py`, landing gear left off, scaled to the Tu-95's cited 46.2 m length. |
| Tu-95 numbers (`content/targets/tu-95/target.json`) | Length 46.2 m, span 50.1 m, four NK-12 turboprops (Wikipedia, "Tupolev Tu-95"). The 200 knots indicated is Alex's choice for test shots. The radar cross section was computed from the model with `tools/rcs/rcs_po.py` (as for the TSR-2); the heat signature, damage boxes, hit points and what each part's loss does are estimates, marked in the file. |
| Missile flight, guidance and fuze | Proportional navigation and the fuze's closest-pass test are textbook guided-weapon methods (for example P. Zarchan, *Tactical and Strategic Missile Guidance*, AIAA). The Sidewinder's motor, drag and turn limits are estimates marked in `content/weapons/aim-9l/weapon.json`. |
| Damage model | Blast overpressure from Mills' fit to the standard free-air curves (C. A. Mills, "The design of concrete structure to resist explosions and weapon effects", 1987); fragments slowed by air drag; the fragment belt and the per-part hit points follow the Strike Fighters 2 damage idea (parts with hit points and what losing them does) as described in the SF2 research notes. Code and numbers are new; all numbers are estimates. |
| Converting the model | usd-core (Pixar's OpenUSD for Python, Modified Apache 2.0 licence) reads the .usdz; numpy; development only, nothing of it ships in the game. |
| Sounds | The seeker growl and lock tone are made in the browser with the Web Audio API; no sound files. |

## Flares and chaff (build CM1)

| What | Source |
| --- | --- |
| TSR-2 dispensers (`aircraft.json`, `countermeasures`) | An AN/ALE-40 dispenser holds 30 RR-170 chaff cartridges or 15 MJU-7/B flares, and can be mounted flush or internally (Military Periscope, AN/ALE-40: https://www.militaryperiscope.com/weapons/sensorselectronics/electronic-support-measureselectronic-warfare/anale-40/). The RAF fitted ALE-40 to its Phantom FG1 and FGR2 around the time of the Falklands conflict, with RR170 chaff and MJU7 or British PW218 flares; the flares went out through a 45-degree adapter, down and aft, the chaff straight back (David Gledhill, The Phantom: AN/ALE-40: https://david-gledhill.co.uk/the-phantom/an-ale-40). Fitting four flush in the TSR-2's rear fuselage is this what-if's choice (Alex). |
| MJU-7/B flare (`content/countermeasures/mju-7`) | 2 x 1 x 8 inch magnesium/Teflon/Viton flare (Wikipedia, "Flare (countermeasure)"). Net explosive weight 0.63 lb (US National Stock Number 1370-01-038-5111 listing). Self-protection flares burn for under 10 seconds (GlobalSecurity, "Flares"). Brightness, burn shape, drag and the fall-off in thin air are estimates, marked in the file. |
| RR-170 chaff (`content/countermeasures/rr-170`) | The RAF Phantom's chaff cartridge (David Gledhill, as above). Its echo, bloom, drift and fading are estimates. |
| The Bear's dispensers and rounds (`target.json`, `content/countermeasures/app-50-*`) | The Tu-95MS has APP-50 chaff and flare dispensers (Airforce Technology, "Tu-95MS strategic bomber": https://www.airforce-technology.com/projects/tu-95ms-strategic-bomber/), in the undercarriage fairings on the wings (The War Zone, "Watch a Russian Tu-95MS Bear bomber unleash its Cold War-era tail guns": https://www.twz.com/41481/watch-a-russian-tu-95ms-bear-bomber-unleash-its-cold-war-era-tail-guns). The rounds are generic (not named in those sources); the count (128) follows a wargame database; their numbers and the crew's behaviour are estimates. |
| How seekers are fooled | The energy-centroid behaviour of spin-scan and conical-scan infrared seekers and of radar angle trackers, and Doppler and range gating, are textbook (for example M. I. Skolnik, *Introduction to Radar Systems*; R. D. Hudson, *Infrared System Engineering*). The AIM-9M added better infrared counter-countermeasures over the AIM-9L (Wikipedia, "AIM-9 Sidewinder"), which is why the AIM-9L's flare rejection here is small. Code and numbers are new. |

## Controls

| What | Detail |
| --- | --- |
| Key layout | Follows the Default Key Commands in Third Wire's published Strike Fighters Gold and Wings Over Israel manuals (the same engine family as Strike Fighters 2): https://www.thirdwire.com/man/sfg/strike_fighters_gold.htm and https://www.thirdwire.com/man/woi/wings_over_israel.htm. Only which key does what is used; no manual text, art or game files are copied. |
| Not covered | Strike Fighters 2's own manual was not found online, so keys that only SF2 adds are not in `content/controls/sf2-default.json`. |
| Our additions | The commands in the group "ours" in that file (throttle presets, parking brake, stability assist, restart, help, swap pitch arrows) are not from Strike Fighters. |

## Weather

The weather is original work and uses no outside data or code: the wind profile, gust model, cloud noise and shapes, cloud and rain drawing, and the six weather presets (clear, fair, showers, overcast, rain, storm) are written for this project. The preset numbers (wind speed and direction, swell height, cloud amounts) were chosen as plausible for the North Atlantic around Iceland; they are not taken from any weather record, forecast or dataset. The cloud noise texture is generated by the game itself when it starts.

## Quick-start screen

The quick-start screen (`src/ui/missionScreen.ts`, `src/mission/mission.ts`) is original work. The small pictures on its cards (the six weathers, the eleven start places and the aircraft) are screenshots of this game itself, rendered by `tools/make-mission-art.mjs` and baked into `src/ui/missionArt.ts` by `tools/make_mission_art.py`. They therefore show the same third-party scenery as the game and carry its credits (the terrain, satellite photos, land cover, roads and buildings listed in the sections above, and the supplied TSR-2 model). The start places are real locations; their coordinates were worked out from latitude and longitude with the same map projection as the world data. The descriptions of the aircraft and places are written for this project.

## Cockpit

The cockpit (`src/render/cockpit/`, `src/cockpit/avionics.ts`) is original work built in code: no third-party models, textures, fonts or code. It is a "what if" design, not a copy of any real cockpit:

- The canopy and windscreen follow the shape of the supplied TSR-2 3D model (cross-sections measured from its mesh, `src/render/cockpit/canopy.ts`). The deep coaming, raked windscreen posts, high canopy sills, grey tub and yellow-and-black handles echo photographs of the real TSR-2 cockpits that Alex supplied as references (one is a BAE Systems photograph via the Warton Heritage Group); the photographs are not included in the game and nothing was traced from them.
- The instrument layout and every display page, dial, lamp and panel label are invented, in the general style of 1980s strike aircraft such as the F-15E and Tornado GR1. Panel names (for example "TSR-2 GR.4"), the TACAN channel "51X" for Keflavik, the radio frequency, the countermeasure counts and the IFF code are made up. Engine temperatures, nozzle and oil readings are made-up stand-ins driven by the flight model's spool and reheat.
- The TSR-2 GR.4 cockpit model (`content/aircraft/tsr2/gr4-cockpit.glb`, made by `tools/cockpit/build_gr4.py` in Blender) is original work. Its shape was judged by eye from a 360 degree photograph of the prototype's front cockpit that Alex supplied; sizes are estimates, and the photograph is not in the game or in the model's textures. The panel labels are painted with Liberation Sans (SIL Open Font License 1.1). Paint, scratches and shading are computed.
- The moving map is drawn from the game's own height data (see Terrain). The latitude and longitude on the navigation screen are worked out roughly from the game's map frame.

## Explosions

`content/fx/blasts.bin` and `content/fx/blasts.json` are original: made by `tools/fx/bake_explosions.py`, this project's own fluid simulation. No outside pictures or footage were used.

`content/fx/fires.bin` and `content/fx/fires.json` (flames on wrecks and ships) are pictures of a fire worked out with Fire Pro by Daniel Greenheck, https://github.com/dgreenheck/threejs-fire-pro , commit c284f0b, MIT licence. The fire's settings and the pictures are ours (`tools/fx/wreckfire/`). None of Fire Pro's code or pictures are in the game.

## Software

| Library | Licence |
| --- | --- |
| three.js | MIT, Copyright (c) 2010-2025 three.js authors. https://threejs.org |
| Ajv | MIT. https://ajv.js.org |
| Advanced Terrain Erosion Filter and Phacelle Noise | Code: `src/render/tsl/erosionFilter.ts` (rewritten for three.js TSL, slopes only) | Rune Skovbo Johansen, 2025, https://www.shadertoy.com/view/wXcfWn ; after Luke Mitchell's C# version, https://github.com/lpmitchell/AdvancedTerrainErosion . Mozilla Public License 2.0, which covers that file only. |
| beautiful-water (ideas for the sea foam and whitecaps) | Code: `src/render/ocean.ts`, `oceanFft.ts`, `foamPicture.ts` | MIT, Copyright (c) 2026 beautiful-water contributors. https://github.com/VictorZakharov/beautiful-water |
| aeronautic (engine sound, wing vapour and reheat flames) | Code: `src/vendor/aeronautic/` | Romain Le Gall, 2026, https://github.com/Romainlg29/aeronautic , commit 1ab4698. MIT licence, in full in `src/vendor/aeronautic/LICENSE`. |
| Vite, Vitest | MIT |
| EZ-Tree 1.1.0 (tree models in `content/flora/`, leaves in `content/textures/tree-atlas.webp`; used ahead of time only) | MIT, Copyright (c) Daniel Greenheck. https://github.com/dgreenheck/ez-tree |
| Bark in `content/textures/tree-atlas.webp` | Poly Haven, CC0 (oak `bark_brown_02` and a second bark), https://polyhaven.com ; TextureCan, CC0 (birch and pine), https://www.texturecan.com |
| TypeScript | Apache-2.0 |
| tsx, puppeteer-core (development only) | MIT, Apache-2.0 |
| rasterio, pyproj, numpy, pillow, opencv, shapely, duckdb, pyarrow, scipy (world data tools, development only) | BSD / MIT-style |
| matplotlib (radar cross section plot, development only) | PSF-style (matplotlib licence) |

## Trademarks

"Strike Fighters" is a product line of Third Wire Productions. This is an independent, non-commercial fan project and is not affiliated with or endorsed by them. The game is called Full Reheat; "Strike Fighters 2" is used here only to say which mods and key layout it follows.

## Radio rules

Who may speak when on the radio (`src/sim/avionics/radioNet.ts`) follows the idea of `radio.rs` in Sortie (https://github.com/atharvajshinde/Sortie), copyright (c) 2026 The Sortie contributors, MIT licence. Written anew in TypeScript.

<!-- assets:begin (written by tools/assets/attribution.ts from tools/assets/register.json; do not edit by hand) -->
## Outside textures and models

| What | Where it is used | Source and licence |
| --- | --- | --- |
| Icelandic Volcanic Basalt Clinker (nb-basalt) | Terrain material layer `basalt` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Black Basalt Sand (nb-black-sand) | Terrain material layer `black-sand` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Flood-Basalt Cliff (nb-cliff) | Terrain material layer `cliff` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Tussock Meadow Grass (nb-grass) | Terrain material layer `grass` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Volcanic Scree Gravel (nb-gravel) | Terrain material layer `gravel` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Tundra Heath (nb-heath) | Terrain material layer `heath` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Woolly Fringe Moss Lava (nb-moss-lava) | Terrain material layer `moss-lava` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Vatnajokull Glacial Ablation Ice (nb-ice) | Terrain material layer `ice` (`world/mat/`), NB-P1 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Wind-Packed Snowfield (nb-snow) | Terrain material layer `snow` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Mire Wetland Peat (nb-wetland) | Terrain material layer `wetland` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Hayfield Pasture (nb-farmland) | Terrain material layer `farmland` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Ropey Pahoehoe Lava (nb-pahoehoe) | Terrain material layer `pahoehoe` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Basalt Lava Slabs (Variant) (nb-basalt-v2) | Terrain material layer `basalt-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Moss & Fissured Basalt (Variant) (nb-moss-lava-v2) | Terrain material layer `moss-lava-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Domed Pahoehoe Crust (Variant) (nb-pahoehoe-v2) | Terrain material layer `pahoehoe-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Russet Tundra Heath (Variant) (nb-heath-v2) | Terrain material layer `heath-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Matted Winter Meadow Grass (Variant) (nb-grass-v2) | Terrain material layer `grass-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |
| Icelandic Wind-Packed Highland Sastrugi Snow (Variant) (nb-snow-v2) | Terrain material layer `snow-v2` (`world/mat/`), NB-P2 | Full Reheat (first-party generated), Nano Banana 3 + process_nb_pbr.py . CC0 1.0 (public domain dedication). |

Textures are converted to KTX2 with the Basis Universal encoder (Apache 2.0, Binomial LLC) through the `ktx2-encoder` package (MIT).
<!-- assets:end -->
