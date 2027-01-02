# Mods

Put each mod in its own folder in here. Then, on the start screen, find **Mods** and press **Choose mods folder**, and choose this folder. The game reads it again each time it starts. Your browser may ask for one click first.

Safari and Firefox cannot open a folder by themselves. There, use **Add a .zip** or **Add a folder**; the mod is copied into the browser.

Mod aircraft fly in Quick Start and Quick Start · Combat, not in the campaign. A mod's campaign joins the list at the top of the start screen. If something in a mod is wrong, only that part is left out, and the Mods list says which file and why.

## What a mod looks like

```
mods/
  my-mod/
    mod.json                         name, author, version, description (optional)
    readme.txt                       shown in the game, for credits and thanks
    aircraft/my-jet/aircraft.json    flight model, role, modules, visual (required)
    aircraft/my-jet/avionics.json    RWR, radar, IRST, gun, crew (optional)
    aircraft/my-jet/loadouts.json    pylons/stations and loadouts (optional)
    aircraft/my-jet/ai.json          AI doctrine and sight geometry (optional)
    aircraft/my-jet/cockpit.json     player cockpit config (optional)
    aircraft/my-jet/my-jet.glb       licensed 3D model (optional)
    weapons/my-missile/weapon.json   a missile, bomb or pod
    weapons/my-missile/my-missile.glb  its 3D model (optional)
    guns/my-gun/gun.json             a gun for aircraft
    launchers/my-rack/launcher.json  a rack for several stores
    campaigns/my-war/campaign.json   a campaign, with forces.json, words.json and story.json beside it
```

The quickest way to start is to copy `example-arrow`. Its aircraft file says `"basedOn": "mig-29"` and then only what is different. Anything left out comes from the aircraft it is based on, and sibling modular files (`avionics.json`, `loadouts.json`, `ai.json`, `cockpit.json`) can override just that section. You can also share files between variants using `"modules": { "loadouts": "../f-14a/loadouts.json" }` in `aircraft.json`. The folder's name is the aircraft's id, so it has to be one that is not in use. Every field is described in `content/schemas/aircraft*.schema.json`, `content/schemas/weapon.schema.json`, `gun-type.schema.json`, `launcher.schema.json`, and [`../Aircraftmodel.md`](../Aircraftmodel.md).

A 3D model is one `.glb` file with its pictures inside it, not packed with Draco or Meshopt. Name it in the aircraft file: `"visual": { "model": "my-jet.glb" }`. If you do not have a `.glb`, configure `"visual": { "model": "my-jet.procedural", "procedural": { "archetype": "twin-fin-fighter", "scheme": "usaf-grey", "badge": "blue" } }` to generate a procedural PBR silhouette automatically.

`mod.json` has `"format": 1`. That number goes up only if old mods would stop working.

## Weapons, guns and racks

Copy `example-weapons`: a heat-seeking missile, a bomb, a gun and a twin rack, each in one short file. What a weapon file leaves out comes from the weapon it is `basedOn`, and after that from its class. Every field, and the Strike Fighters 2 field it matches, is in [`../content/weapons/README.md`](../content/weapons/README.md).

- To carry them, name them in your aircraft's `loadouts.json`: the weapon in a load, the rack in a station's `"racks": ["my-rack"]` with `"merMaxCount": 2`. Name the gun in `avionics.json`: `"gun": { "type": "my-gun", "maxRounds": 150 }`.
- A 3D model is a `.glb`, nose towards -z, up +y, in metres, its middle at the origin: `"looks": { "model": "my-missile.glb" }`. Without one, pick a drawing of ours with `"looks": { "shape": "sparrow" }`.
- A weapon based on one of ours draws on the same campaign stock unless it has a `supply` of its own.
- A mod's rack is used only on stations whose `"racks"` name it, so it never changes the loads of other aircraft.
- A campaign that is already running gets the opening stock of a new weapon when you next load it.

## A campaign

Copy `example-campaign`: the Iceland war moved to November 1983, in three short files. Or start from [`../content/campaigns/_template/`](../content/campaigns/_template/README.md), which explains every part. Change `"date"` and the moon, daylight, snow and temperature follow. Progress is kept when you switch the mod off, and comes back with it.

Not a landing but something else? `example-scenarios` has an attack by NATO, a war in the air and a week of training. Copy one and change its `war.json`.

There are limits for now: two maps (Iceland and Oslo), and the machines of the 1980s whatever the date. With an AI assistant, use the [`add-campaign`](../.agents/skills/add-campaign/SKILL.md) skill. Check your work with `npx vite-node tools/lab/campaign-audit.ts mods/my-mod`.

## Using the `add-aircraft` AI skill & audit tool

If you are working inside a clone of the repository with an AI coding assistant, use the built-in skills under `.agents/skills/` instead of hand-writing tables from scratch:

- **[`add-aircraft`](../.agents/skills/add-aircraft/SKILL.md)**: Guides modular aircraft creation (`aircraft.json` + `avionics.json` + `loadouts.json` + `ai.json`), variant sharing (`basedOn` / `modules`), SF2 `.INI` conversion, and manual-calibrated tuning against [`../content/reference/expansion-fighters.json`](../content/reference/expansion-fighters.json).
  - Example prompt: *"Follow the `add-aircraft` skill to create a drop-in `f-14b` mod in `mods/tomcat-pack/aircraft/f-14b/` based on `f-14a` with F110 engines and custom `loadouts.json`."*
- **Audit your aircraft**: Run `npx vite-node tools/lab/aircraft-audit.ts [id]` to verify schemas, provenance labels, countermeasure faction rules (ADR-004), and flight performance (max speed, climb rate, sustained turn, range).
- **More help**: See [`../FAQ.md`](../FAQ.md) for common questions and ready-to-use prompts.

## Strike Fighters 2 aircraft

Drop in the aircraft's own folder, or a whole pack with its `Objects/Aircraft/...` folders. The game looks for `Name/Name.ini` with `Name_data.ini` beside it. `example-swallow` is an invented jet laid out that way.

What is used: weight, size, lift, drag, balance and control of each part, engine thrust and fuel use, limits, fuel tanks, weapon stations, loadouts, guns, flares and chaff, and the pilot's position.

What is not used yet:

- `.LOD` 3D models. A simple stand-in shape is shown. A `Name.glb` beside the `.ini` is used instead if there is one.
- Cockpits, sounds, skins, maps and Strike Fighters 2 campaigns.
- Files packed inside `.CAT` archives, and propeller aircraft.
- Weapons this game does not have. The nearest one is used, or the weapon is left off and named in the list.

No real Strike Fighters 2 mod has been tried yet, so expect surprises.

## Other people's work

Only use mods you are allowed to use, and only pass on what you have written permission to pass on. The game never copies a mod anywhere except your own browser.
