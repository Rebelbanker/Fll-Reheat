# Frequently Asked Questions (FAQ)

Answers to common questions about flying, modding, and adding aircraft or expansion packs in **Full Reheat**.

---

## 1. Why is only the BAC TSR-2 flyable right now?

In the core game, only **`tsr2`** has `"flyable": true` in `content/aircraft/tsr2/aircraft.json` (**ADR-107**). Every other airframe is kept AI-only until it has a dedicated, polished cockpit, verified player radar/backseat tuning, and explicit sign-off.

You **can** still fly other aircraft immediately in **Quick Start** and **Quick Start · Combat** using **drop-in mods** in [`mods/`](mods/README.md) — any aircraft loaded from `mods/` is automatically selectable on the start screen.

The core `content/aircraft/` library currently includes **30 aircraft**:
- **25 active theater aircraft** (*Operation Northern Watch* & *Oslo 1986*): `tsr2`, `lightning-f6`, `f-15c`, `c-130h`, `c-141b`, `vc10-c1`, `e-3a`, `p-3c`, `hh-3e`, `mig-23mld`, `mig-29`, `su-27s`, `mig-31`, `yak-38`, `su-25`, `tu-95`, `tu-22m3`, `tu-16k`, `a-50`, `il-76md`, `an-12`, `an-22`, `mi-24v`, `mi-8`, `ka-27`.
- **5 pre-populated expansion fighters** (calibrated against flight-manual curves): `f-14a`, `f-16a`, `ja-37`, `mig-21bis`, `mig-25pd`.

---

## 2. How do I use the built-in AI skills to add or update aircraft?

The repository includes project-specific skills under **`.agents/skills/`** that AI coding assistants (Antigravity, Claude Code, Cursor, Codex, etc.) automatically discover and follow:

| Skill | File | What it does |
|---|---|---|
| **`add-aircraft`** | [`.agents/skills/add-aircraft/SKILL.md`](.agents/skills/add-aircraft/SKILL.md) | Step-by-step workflow for adding a new Stage-1 AI/expansion aircraft, creating sub-variants (`F-14B`, `F-14D`, `MiG-23ML`), converting *Strike Fighters 2* `.INI` aircraft, calibrating flight performance, and preparing Stage-2 flyable promotions. |
| **`add-campaign`** | [`.agents/skills/add-campaign/SKILL.md`](.agents/skills/add-campaign/SKILL.md) | Makes a campaign with its own date, forces and words, as a mod or for the game, without touching engine `.ts` code. Template: [`content/campaigns/_template/`](content/campaigns/_template/README.md). |
| **`visual-qa`** | [`.agents/skills/visual-qa/SKILL.md`](.agents/skills/visual-qa/SKILL.md) | Captures headless Chromium screenshots (ramp, cockpit, rain, exterior PBR, tower, clouds) via `npm run visual-qa` and inspects them for visual regressions. |

### Ready-to-use prompts for your AI assistant

You do not need special syntax — name the skill or ask directly in the repository workspace:

- **Add a new AI / expansion aircraft using manual data**:
  > *"Use the `add-aircraft` skill to add the Mirage F1C (`mirage-f1c`) from `content/reference/expansion-fighters.json` into `content/aircraft/mirage-f1c/` and calibrate it with `aircraft-audit.ts`."*
- **Create a sub-variant sharing loadouts or cockpits**:
  > *"Use the `add-aircraft` skill to create an `f-14d` variant from `f-14a` using upgraded propulsion and `modules` / `basedOn` so it shares `loadouts.json` without duplicating files."*
- **Build a drop-in mod for Quick Start**:
  > *"Use the `add-aircraft` skill to create a flyable mod in `mods/my-f16/` based on `f-16a` with custom stores in `loadouts.json`, and verify it loads cleanly."*
- **Convert a Strike Fighters 2 aircraft pack**:
  > *"Use `add-aircraft` to convert this SF2 `.INI` aircraft folder into modular JSON under `content/aircraft/<id>/` and audit its turn rate, climb, and Mach envelope."*
- **Make a campaign**:
  > *"Use `add-campaign` to make a mod with a war over Norway in June 1984, and check it with `campaign-audit.ts`."*

---

## 3. How does the modular SF2-inspired aircraft layout work?

Full Reheat separates each aircraft folder into modular JSON files modeled after *Strike Fighters 2* (`<Name>.INI`, `_DATA.INI`, `_AVIONICS.INI`, `_LOADOUT.INI`, `_COCKPIT.INI`). **Adding or tuning an AI aircraft or variant requires zero changes to TypeScript engine files.**

| File | SF2 Equivalent | Purpose |
|---|---|---|
| `aircraft.json` | `<Name>.INI` + `_DATA.INI` | Identity, `flyable` (Stage 2 only), `role` (`category`, `commandBranch`, `defaultCallsign`, `blurb`, `carrierBased`, `lowLevelStrike`, etc.), optional cross-variant `modules`, mass, aero, propulsion, gear, controls, assist, limits, `signatures` (including `radar.shaping` for automatic X/S/VHF 3D RCS synthesis via `tools/lab/rcs-bake.ts` / `tools/rcs/rcs_po.py`), damage, countermeasures, `visual` (`.glb` or `procedural`), `provenance` |
| `avionics.json` | `_AVIONICS.INI` + `[DetectSystem]` | `hasRwr`, `hasTfr`, `jammerDb`, `standoffJammerDb`, `gciRelayTracks`, `crewCount`, `gun`, unified `radar` (+ optional `player` tuning), `irst`, `searchEmitter`, `backseat` (WSO/RIO/GCI), `provenance` |
| `loadouts.json` | `_LOADOUT.INI` + `[WeaponStation]` | Hardpoint `stations` and named `loadouts` presets referencing `content/weapons/`, `provenance` |
| `ai.json` | AI intercept & sight tables | `fighter` limits/doctrine/cockpit blind cones/missiles/gun, `style` (`turn`/`slash`/`standoff`, break-away, preferences), `qraGroundTypeId`, `provenance` |
| `cockpit.json` | `_COCKPIT.INI` | **Stage-2 flyable only** — `layoutId`, `cockpitEyeM`, `seatRisesWithGearM`, `fireLampLabel`, HUD/camera presets, `provenance` |
| `<id>.glb` | `<Model>.LOD` | Optional licensed 3D hull; otherwise rendered from `visual.procedural` PBR settings |

### How do variants share files cleanly?

In `content/aircraft/<variant>/aircraft.json`, add a `modules` object pointing to sibling files with relative paths instead of copy-pasting:

```json
{
  "schemaVersion": 1,
  "id": "f-14d",
  "name": "Grumman F-14D Super Tomcat",
  "modules": {
    "loadouts": "../f-14a/loadouts.json",
    "ai": "../f-14a/ai.json"
  }
}
```

In **`mods/<mod>/aircraft/<variant>/aircraft.json`**, you can also set `"basedOn": "f-14a"` to inherit and deep-merge overrides onto an existing aircraft, and override only the specific sibling files (`avionics.json`, `loadouts.json`, `ai.json`, `cockpit.json`) you want to change. See [`mods/README.md`](mods/README.md) and [`Aircraftmodel.md`](Aircraftmodel.md).

---

## 4. How do I audit and calibrate a new aircraft?

Run the automated audit script at any time:

```bash
npx vite-node tools/lab/aircraft-audit.ts          # audit all 30 aircraft
npx vite-node tools/lab/aircraft-audit.ts f-14a    # audit one or more specific IDs
```

The audit verifies:
1. All schemas (`content/schemas/aircraft*.schema.json`), mandatory `"cited"` / `"estimated"` `provenance[]` labels, weapon references, `signatures.radar.shaping`, and Stage-1 vs. Stage-2 readiness.
2. **ADR-004**: Soviet aircraft never use NATO countermeasures (`mju-7`, `rr-170`) and NATO aircraft never use Soviet countermeasures (`app-50-*`).
3. **ADR-107**: Only approved Stage-2 aircraft set `"flyable": true`.
4. Live 6-DOF performance metrics (`SL Max`, `SL Dry`, `High M`, `Climb SL`, `STR SL`, `STR 15k ft`, `Range Hi`) side-by-side against published manual curves in [`content/reference/expansion-fighters.json`](content/reference/expansion-fighters.json), plus clean vs. heaviest-loadout X/VHF Radar Cross Section and detection-range multiplier (`×det`).
5. Drop-in *Strike Fighters 2* `.INI` aircraft automatically synthesize multi-band 3D RCS tables from `[Wing]` sweep, `[VerticalTail]`, and `[Engine]` shaping hints, while external weapon classes (`aam-ir`, `aam-sarh`, `agm-tv`, `lgb`, `ashm`, `jp233`, TER/BRU-3/A MER racks) dynamically raise frontal and ventral SAM-aspect RCS.

---

## 5. How do drop-in mods and Strike Fighters 2 `.INI` aircraft work?

You do not need to rebuild the game to fly custom aircraft or SF2 conversions:
1. Create a folder under `mods/<your-mod>/` (or package it as a `.zip`) following [`mods/README.md`](mods/README.md).
2. Launch `Play-Full-Reheat.html` (or `npm run dev`), open the **Mods** section on the start screen, and click **Choose mods folder** (or **Add a .zip** / **Add a folder** on Safari/Firefox).
3. Both modular Full Reheat JSON mods and *Strike Fighters 2* `Objects/Aircraft/<Name>/` (`<Name>.ini` + `<Name>_data.ini` + `_avionics.ini` + `_loadout.ini`) are parsed automatically at runtime.

---

## 6. What rules must every aircraft PR or mod respect?

- **Pure simulation (`src/sim/`)**: Aircraft are data-only — never add `three`, DOM globals, `Math.random()`, or per-aircraft `switch` statements in `src/`.
- **Asset licensing (ADR-005)**: Never commit or distribute copyrighted `.glb`, cockpit, or texture files without explicit author permission; use `visual.procedural` when no licensed `.glb` exists.
- **Historical countermeasures (ADR-004)**: Match each airframe's authentic flare/chaff dispensers (or omit `countermeasures` if none were fitted).
- **Stage-2 flyable gate (ADR-107)**: Leave `"flyable"` omitted / `false` in core `content/aircraft/` until a dedicated cockpit, `cockpit.json`, `radar.player`, and Visual QA are complete and explicitly approved.
- **Preserved TSR-2 specs & fleet test**: Keep `tsr2` at `vmoKias: 900` and `fuelCapacityKg: 11500` (+ `2200` kg empty-bay aux tank), add any new core aircraft ID to `ALL_AIRCRAFT_IDS` in `tests/fleet.test.ts`, and verify with `npm run ship`.
