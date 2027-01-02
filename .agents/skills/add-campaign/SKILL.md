---
name: add-campaign
description: Workflow for making or changing a campaign (scenario) as data files with a date, for the game or as a drop-in mod, without touching engine .ts files.
---

# Add Campaign Workflow

A campaign is a folder of data: `content/campaigns/<id>/` for the game, `mods/<mod>/campaigns/<id>/` for a mod. Both have the same files and go through the same checks. **A new campaign on an existing map touches zero `.ts` files.** If you find yourself writing `if (pack.id === ...)`, stop: the difference belongs in the campaign's data.

Read `content/campaigns/_template/README.md` first. It explains every file, what an airfield's part means, and what a campaign cannot do yet. `content/campaigns/iceland-1986/` is the example with every field filled in; `mods/example-campaign/` is a small one.

## 1. Settle what it is

Ask for, or choose and say: the **date**, the **map** (`iceland` or `oslo`), what makes this war different, and **what kind of war** it is: a landing like Iceland's, or anything else (an attack, an air war, a siege, an exercise). If the wish needs something from the "cannot do yet" list in the template's README (another map, new enemy aircraft, aircraft of another era), say so before building, and offer the nearest thing that works.

## 2. Check the history for that date

Look up, and put in `sources` in `campaign.json`:
- Which ships, squadrons and missiles were there on that day. Leave out what came later (`"count": 0`, or the ship left out of its group).
- Who was based where, and whether each aircraft can reach the place with its fuel.
- What is known, and what you made up. An invented war is fine; an invented fact presented as history is not.

Standing rules: no Tornado (ADR-075), NATO decoys on NATO aircraft and Soviet ones on Soviet aircraft (ADR-004), nothing unlicensed (ADR-005), never `"flyable": true` on another aircraft (ADR-107).

## 3. Write it

1. Copy `content/campaigns/_template/`. The folder's name is the id. In `content/campaigns/`, also add `"id"`.
2. `campaign.json`: `basedOn` the nearest campaign on the same map. Set `date`, `name`, `shortName`, `subtitle`, `blurb`. Keep `"words": null` and `"story": null` unless the sentences and events of the other campaign really fit.
3. `forces.json`: only what differs. Groups merge, lists are replaced whole, `null` takes a field away.
4. `words.json`: the names first (`homeName`, `country`, `area`, `fleet`, `evacuateTo`, the roads), then `opening` and the chapter `peacetime`. Every sentence has a plain version in `src/campaign/words.ts`; replace a line only to say something better.
5. `story.json` (optional): events with a condition and an effect. See `content/schemas/campaign-story.schema.json`.
6. `war.json` if it is not a landing: fronts, units, goals, flights, squadrons. The template's README has the table, `mods/example-scenarios/` has three examples, `content/campaigns/red-flag-1986/` is a whole exercise, `content/schemas/campaign-war.schema.json` has every field. Goals have to be reachable: the check plays whole wars and says who wins.
7. `follows` (optional): crews and medals of another campaign come along. No campaign is ever locked, and each has to work on its own.

Need a new aircraft? Use `.agents/skills/add-aircraft/SKILL.md` first. New ships and vehicles go in `content/ground/targets.json`.

## 4. Check it

```bash
npx vite-node tools/lab/campaign-audit.ts <id>            # one of the game's
npx vite-node tools/lab/campaign-audit.ts mods/<mod>      # a mod's
```

- **PROBLEM**: it will not load. The line says which file and field.
- **warning**: ships or years in the words that do not fit, and weapons younger than the date. Fix the first two. The third is for the author to decide.
- **wars**: six wars without graphics. A very good pilot should win most of them. If nobody can win, or nobody can lose, change the forces, the distances or `airSuperiorityPct`.

Then start the game, pick the campaign, and read its card, the map, the first briefing and the forecast: no sentence may speak of another campaign.

## 5. A new map

That is a bigger job and does touch code: scenery with `tools/world/build_pack.py`, and an entry in `src/campaign/theaterMaps.ts` (origin, bounds, the two roads, the side the sea is on, the coast line). Campaigns then name it in `map`.

## 6. Finish

- `npx vitest run tests/mods.test.ts tests/architecture.test.ts`. No new test for a campaign: the architecture test loads every one of them.
- `npm run ship` once, if files of the game changed.
- `ARCHITECTURE.md` only if the format itself changed; then also the schemas in `content/schemas/campaign*.schema.json` and the template's README.
