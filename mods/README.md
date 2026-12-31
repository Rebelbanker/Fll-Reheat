# Mods

Put each mod in its own folder in here. Then, on the start screen, find **Mods** and press **Choose mods folder**, and choose this folder. The game reads it again each time it starts. Your browser may ask for one click first.

Safari and Firefox cannot open a folder by themselves. There, use **Add a .zip** or **Add a folder**; the mod is copied into the browser.

Mod aircraft fly in Quick Start and Quick Start · Combat, not in the campaign. If something in a mod is wrong, only that part is left out, and the Mods list says which file and why.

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
    weapons/my-missile/weapon.json   a weapon
```

The quickest way to start is to copy `example-arrow`. Its aircraft file says `"basedOn": "mig-29"` and then only what is different. Anything left out comes from the aircraft it is based on, and sibling modular files (`avionics.json`, `loadouts.json`, `ai.json`, `cockpit.json`) can override just that section. You can also share files between variants using `"modules": { "loadouts": "../f-14a/loadouts.json" }` in `aircraft.json`. The folder's name is the aircraft's id, so it has to be one that is not in use. Every field is described in `content/schemas/aircraft*.schema.json`, `content/schemas/weapon.schema.json`, and [`../Aircraftmodel.md`](../Aircraftmodel.md).

A 3D model is one `.glb` file with its pictures inside it, not packed with Draco or Meshopt. Name it in the aircraft file: `"visual": { "model": "my-jet.glb" }`. If you do not have a `.glb`, configure `"visual": { "model": "my-jet.procedural", "procedural": { "archetype": "twin-fin-fighter", "scheme": "usaf-grey", "badge": "blue" } }` to generate a procedural PBR silhouette automatically.

`mod.json` has `"format": 1`. That number goes up only if old mods would stop working.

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
- Cockpits, sounds, skins, maps and campaigns.
- Files packed inside `.CAT` archives, and propeller aircraft.
- Weapons this game does not have. The nearest one is used, or the weapon is left off and named in the list.

No real Strike Fighters 2 mod has been tried yet, so expect surprises.

## Other people's work

Only use mods you are allowed to use, and only pass on what you have written permission to pass on. The game never copies a mod anywhere except your own browser.
