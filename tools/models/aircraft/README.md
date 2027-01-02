# Full Reheat Blender kit (shared by aircraft, ships, ground vehicles)
Owner: thread "Build new Blender aircraft models". Goes into the game's repo as tools/models/kit/. Change it by adding, not by altering what others call.
Status: conventions fixed 2027-01-01. Code: see the files beside this one (`fr_kit.py` when it is there).

## Axes and units
Metres. Build in Blender with +X right (starboard), +Y forward, +Z up. Export "+Y up", so the game file has x right, y up, -z forward.
Origin: aircraft = the game's centre of gravity (nose at y = +noseToCgM of aircraft.json); ship = waterline, mid length; vehicle = on the ground, mid length.
No scaling or turning in the game: what is in the file is the real size.

## One GLB per type: content/<aircraft|targets|...>/<id>/<id>.glb
- Top nodes `lod0`, `lod1`, `lod2`. lod0 about 25 to 40 thousand triangles (fighter), lod1 about a fifth, lod2 a few hundred, one mesh each for lod1 and lod2 unless a part must move.
- Moving part: an object `ctl_<role>` with its origin ON the hinge, local axes straight, and custom properties `axis` [x,y,z] in GAME axes, `min`, `max` in radians (or `spin: true`). Aircraft surfaces use the roles in src/render/aircraftModel.ts.
- Marker: an empty `at_<kind>_<n>` (gun, launcher, funnel, light, fire, nozzle, pylon, seat, wheel).
- Everything that does not move is joined per material.

## Materials
- `skin`: the one textured material (base colour, normal, and occlusion/roughness/metal in one picture). Aircraft have one set each; ships share one set between them; vehicles share one set between them.
- `glass`: no picture. Nothing else unless it earns its draw call.
- Vertex colours (COLOR_0) multiply the base colour, so a family that shares a trim picture can carry paint colour and baked shade there.
- Pictures: WebP inside the GLB (EXT_texture_webp), sides a power of two. Normal maps are glTF style (green up).
- Nothing traced or copied from a three-view or photo ends up in a picture. Three-views are for shape only; note the source of each in SOURCES.md.

## Distance versions
Chosen by size on screen in src/render/unitLod.ts: lod0 above about 220 px, lod1 above 60 px, lod2 below. This thread writes the one loader for all three families.

## Aircraft, second round (2027-01-01 20:10Z)
- `plane.py` is the class for AI aircraft (tables in drawing pixels), one short script per type; `gear.py` detailed legs; `weapons.py` all weapons, racks and SAMs; `tsr2.py` the player's aircraft.
- Quick build: `KIT_PACK=AABB python3 <id>.py --size 1024`. Both pictures plus outline check: `python3 both.py <id>`. `lineup.py` puts many files in one picture.
- Run `./back.sh <id>` on every new file: surfaces that face inwards show magenta. They are invisible in the game.
- lod3 is about 200 triangles, below 15 px. Gear, pylons, swing wings, props and rotors stay separate nodes; see ADR-139 and Aircraftmodel.md.
