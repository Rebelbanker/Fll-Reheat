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
    aircraft/my-jet/aircraft.json    an aircraft
    aircraft/my-jet/my-jet.glb       its 3D model (optional)
    weapons/my-missile/weapon.json   a weapon
```

The quickest way to start is to copy `example-arrow`. Its aircraft file says `"basedOn": "mig-29"` and then only what is different. Anything left out comes from the aircraft it is based on. The folder's name is the aircraft's id, so it has to be one that is not in use. Every field is described in `content/schemas/aircraft.schema.json` and `content/schemas/weapon.schema.json`.

A 3D model is one `.glb` file with its pictures inside it, not packed with Draco or Meshopt. Name it in the aircraft file: `"visual": { "model": "my-jet.glb" }`.

`mod.json` has `"format": 1`. That number goes up only if old mods would stop working.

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
