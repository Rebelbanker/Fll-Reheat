# Campaign template

Copy this folder, give the copy a name of its own, and change what you like. The folder's name is the campaign's id: small letters, digits and hyphens, such as `norway-1983`.

- For yourself and other players: `mods/<your-mod>/campaigns/<id>/`. Nothing needs building; press **Mods** on the start screen.
- For the game itself: `content/campaigns/<id>/`, and add `"id": "<id>"` to `campaign.json`. Folders that start with `_` are left alone.

As it stands it is a complete campaign: the forces of Iceland 1986 on a day in October 1985, told in plain words. **The one line to change first is `"date"`.** The moon, the daylight, the snow and the temperature follow from it.

## The files

| File | What is in it | Needed |
|---|---|---|
| `campaign.json` | Names, the date, the map, which airfield plays which part, the evacuation | Yes |
| `forces.json` | Airfields, squadrons, ships, missile batteries, who flies with the player | Only what differs |
| `words.json` | What the briefing, the map and the debrief say | Only what differs |
| `story.json` | Things that may happen along the way | Only what differs |
| `war.json` | What kind of war it is, if it is not a landing | No |

Anything left out comes from the campaign in `"basedOn"`. A group `{ }` is merged field by field; a list `[ ]` is replaced as a whole, so write all of it. `null` takes a field away. `"words": null` in `campaign.json` drops all of the other campaign's sentences, so that yours does not talk about 1986, and `"story": null` drops its events. To use them after all, take those two lines out.

Leave `"basedOn"` out to write everything yourself. `content/campaigns/iceland-1986/` is the full example, with every field filled in.

## The parts that an airfield plays (`bases`)

| Name | Part |
|---|---|
| `home` | The player's squadron |
| `capital` | The campaign is lost when the enemy gets here |
| `airhead` | The paratroops land here on the first day of war; start of the northern road |
| `beachhead` | The landing ships unload here; start of the southern road |
| `siege` | The NATO airfield on the northern road |
| `reserve` | A quiet one behind the front |

Every one of them must be in `airfields` in `forces.json`. Places are metres east and north of the map's origin.

## Another kind of war (`war.json`)

Without this file the campaign is a landing: paratroops, landing ships, two roads, six days. With it, you say how it goes. `mods/example-scenarios/` has three short ones: an attack by NATO, a war in the air only, and a week of training. Every field is described in `content/schemas/campaign-war.schema.json`.

| Field | What it does |
|---|---|
| `landing` | `false`: no paratroops, no landing, no relief force. Then `goals` are needed |
| `kind` | `exercise`: everybody who was hit is back in the evening (`resetsAtZulu`) |
| `sides` | Other names than Soviet and NATO, such as Red and Blue |
| `startsAtHour`, `endsAtHour`, `atTheEnd` | When the shooting starts, when it stops, and what that counts as |
| `fronts` | Roads that are fought over, from the enemy's end to yours. `"enemy": "holds"`: he defends and your side attacks. `[]`: no war on the ground |
| `airfields` | Who holds which on the first day |
| `units` | Columns, missile batteries and places to bomb, each from its own hour (`fromHour`) |
| `goals` | `win`: all of them. `lose`: any one of them. Destroy something, hold an airfield, push back a front, shoot down so many, fly so many flights, last until an hour |
| `flights` | Missions with your own briefing, one after the other (`after`). `onlyFlights`: nothing else while one of them can be flown |
| `jumpToFlights` | The clock goes from one of these flights to the next by itself |
| `enemyAir` | How many aircraft the enemy flies from an hour on, by type, and where they wait (`over`) |
| `range` | Exercise: a hit is only counted, range control says who is dead, and the navigator talks the crew through it. Where the dead come back alive, and where nobody may fly (`keepOut`) |
| `squadrons` | The player picks one if there are several. The first is the one on the card |

A flight can also say how to go (`via`, `home`), who comes along (`with`; `pair` is two more bombers that attack from another side just after the player), how close to the time over target the first bomb has to be (`onTimeS`), and that it is only there after the player was shot down in an exercise (`when`). A unit group can stand in another place in every new campaign (`oneOf`) and go away again (`untilHour`). Goals can count flights survived and flights that did their task. `content/campaigns/red-flag-1986/` uses all of it.

A war without a landing needs only `home` and `capital` in `bases`. If it is `basedOn` a landing, take out what belongs to that: `"evacuation": null` in `campaign.json`, `"fleet": null` and `"supplyShips": null` in `forces.json`. Own groups of ships may have any id.

## The fleet of a landing

It always has three groups, because the landing is written around them: `tf-deso` lands the troops, `tf-kug` shields it, `tf-kpug` stands off, with a carrier or without. Each has a place on the first day (`start`), one when the shooting begins (`atWar`) and one where it ends up (`station`). What a landing ship puts ashore is its `cargo`, in waves 1, 2 and 3. Each `uid` may be used only once. Start the uid of an SA-8 that lands by ship with `amp-mrd-sa8`, and it will drive with the column instead of staying on the beach.

Ships: see `ship-...` in `content/ground/targets.json`. An aircraft with `"count": 0` is not there.

## Words

Every sentence, with a plain version of each, is in `src/campaign/words.ts`. `{capital}`, `{home}` and the other names in curly brackets are filled in by the game; the list is at the top of that file.

## Check it

```bash
npx vite-node tools/lab/campaign-audit.ts mods/<your-mod>
```

It says in plain English what is wrong, warns about ships and years that do not fit, and plays six whole wars without graphics to see that it can be won. The game makes the same checks when it loads the mod, and leaves out a campaign that has a mistake.

## What a campaign cannot do yet

- **Maps:** `iceland` or `oslo`. A new map needs scenery made for it (`tools/world/`).
- **Sides:** the player's side flies the aircraft of `natoAir`, the enemy those of `sovietAir`, whatever they are called. The player flies the TSR-2.
- **Aircraft:** the lists in `natoAir` and `sovietAir` are fixed. Numbers, names and who escorts the player can change; new types cannot join.
- **Year:** any date works for the sky and the season. The machines stay those of the 1980s, whatever the date says. The check names weapons that are too young, and the game lets them fly.
- **Season:** March is what the scenery was made for. Other months are worked out from it and are estimates; no month is snowier than March.
