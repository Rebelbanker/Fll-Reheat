# Weapons

Everything the game knows about a weapon, a gun or a rack is in a file. The layout follows Strike Fighters 2: one folder per thing, guns apart from weapons, and the aircraft says what its stations take. The program knows weapon **classes** (how a laser-guided bomb works), never a weapon by name.

| Folder | One file for each | Strike Fighters 2 |
|---|---|---|
| `content/weapons/<id>/weapon.json` | missile, bomb, rocket or pod | `Objects/Weapons/<Name>/<Name>_data.ini` |
| `content/guns/<id>/gun.json` | gun, on an aircraft, a ship or the ground | `Objects/Guns/<Name>/<Name>_data.ini` |
| `content/launchers/<id>/launcher.json` | rack for several stores | weapon classes `TER`, `MER`, `2BR` |
| `content/aircraft/<id>/loadouts.json` | aircraft: stations and named loads | `[WeaponStation]` and `_LOADOUT.INI` |
| `content/sams/<launcher>/sam.json` | launcher of anti-aircraft missiles | ground object with a missile |
| `content/ground/armament.json`, `vessels.json` | which guns stand on which vehicle or ship | ground object `[GunnerSystem]` |

Two files cover all weapons at once. `class-defaults.json` holds what a weapon may leave out, by class; the weapon's own file wins, field by field. `standard-loads.json` says which weapon the game picks when nobody chose one. Smoke trails and motor flames are in `content/fx/missile-motors.json`.

## A weapon file

Lengths in metres, weights in kilograms, angles in degrees, times in seconds. Schema: `content/schemas/weapon.schema.json`.

| Group | What it says | Strike Fighters 2 fields |
|---|---|---|
| `name`, `class`, `inServiceYear`, `side` | what it is; `side` keeps it off the other side's load page | `TypeName`, `FullName`, `WeaponDataType`, `StartYear`, `NationName` |
| `physical` | weight, size, drag when carried, radar size | `Mass`, `Diameter`, `Length`, `SubsonicDragCoeff` |
| `carriage` | kinds of station (`pylon`, `bay`, `wingtip`, `cheek`, `rocket-pod`), weight and drag of its launcher | `AttachmentType`, `SpecificStationCode` |
| `seeker` | field of view, gimbal, tracking, range, notch | `GuidanceType`, `SeekerFOV`, `SeekerGimbleLimit`, `SeekerTrackRate`, `SeekerRange` |
| `motor` | thrust and burn time of both stages | `BoosterDuration`, `BoosterAccel`, `SustainerDuration`, `SustainerAccel` |
| `aero`, `guidance` | drag, limit in g, steering, longest flight, reliability | `MaxTurnRate`, `MaxLaunchG`, `Accuracy`, `LaunchReliability`, `Duration` |
| `warhead`, `fuze` | explosive, fragments, bomblets, arming, proximity | `Explosives`, `WarheadType`, `ArmingTime`, `FusingDistance` |
| `pod`, `runwayDispenser` | targeting or jamming pod; JP233 | classes `LP`, `EP`, `DLP` |
| `labels` | `tag` (display), `call` (radio), `hud`, `short`, `brevity` ("Rifle") | `FullName` |
| `supply` | campaign stock it draws on, how much there is and what the airlift brings | `NumSquadrons` stock in campaign files |
| `employment` | ranges for a shot, and what blocks one | `MinLaunchRange`, `MaxLaunchRange` |
| `profile` | sea-skimming or loitering flight | (none) |
| `ai` | how the computer's pilots use it, and on what | `AIM_...` weights in the mission files |
| `looks` | `model` (a `.glb` in the folder), `shape` (a drawing of ours without one), `motor` | `ModelName`, `EffectClassName` |
| `looks.rail` | the rail of a wingtip missile, a model in `content/launchers/` | `LaunchRailNodeName` |
| `testOnly` | true: for tests, never on a load page | |

## A station

In `loadouts.json`. Only `id`, `name`, `kind`, `posM` and `maxKg` are needed.

| Field | Strike Fighters 2 |
|---|---|
| `kind`, `posM`, `maxKg` | `StationType`, `AttachmentPosition`, `LoadLimit` |
| `lengthLimitM`, `diameterLimitM` | `LengthLimit`, `DiameterLimit` |
| `allowedClasses` | `AllowedWeaponClass` |
| `attachment` | `AttachmentType`: `["nato"]`, `["soviet"]` or both; left out, all fit |
| `pylonMassKg`, `pylonDragAreaM2` | `PylonMass`, `PylonDragArea` |
| `racks`, `merMaxCount` | rack classes in `AllowedWeaponClass`; most stores on one station |

## Models

One of our Blender models (`lod0` to `lod2`) hangs by its marker `at_hang`. A rack's model has `at_mount` and `at_slot_1` and on; a store hangs on the marker nearest to its place in `slotsM`. An aircraft's model says where its pylons end (`at_station_<station id>`) and may bring the pylon itself (`pylon_<station id>`); then no plain one is drawn. Nodes `stowed` and `deployed` are fins folded and open. `looks.model` in a `sam.json` is a folder in `content/sams/`, shared by every launcher of that missile. A mod's rack is drawn as a plain beam.

## A rack

`slotsM` says where the stores sit, one list for each number of stores: `[forward, right, down]` from the pylon. The first rack a station allows that has a list for the number, and takes the weapon's class, weight and length, is used. `massKg` and `dragAreaM2` are added to the aircraft and stay when the stores are gone.

## A gun

`caliberMm`, then a block for each use: `aircraft` (muzzle speed, rounds, damage, spread), `antiAir`, `ground`, `shell` (ships' large guns). An aircraft names it in `avionics.json`: `"gun": { "type": "gsh-23l", "maxRounds": 150 }`, and may change single figures there.

## Where figures come from

Every file ends with `provenance`: which fields are `cited` and which are `estimated`. Our own files must cover every field; a mod need not. Players' mods use the same files: see [`../../mods/README.md`](../../mods/README.md).
