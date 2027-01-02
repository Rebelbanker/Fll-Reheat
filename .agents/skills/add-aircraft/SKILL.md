---
name: add-aircraft
description: Systematic SF2-inspired modular workflow for adding, extending, calibrating, or promoting aircraft (AI airframes, variant sub-models, SF2 conversions, or Stage-2 ADR-107 flyable jets) without touching engine .ts files.
---

# Add Aircraft Workflow (SF2-Inspired Modular Architecture)

Full Reheat separates every aircraft into modular, schema-validated JSON files under `content/aircraft/<id>/` (or `mods/<mod>/aircraft/<id>/`), inspired by *Strike Fighters 2* (`<Name>.INI`, `_DATA.INI`, `_AVIONICS.INI`, `_LOADOUT.INI`, `_COCKPIT.INI`). **Adding or tuning an aircraft or variant normally touches zero `.ts` engine files.**

Every airframe progresses through **two explicit gates**:
- **Stage 1 — AI / Campaign / Expansion Airframe** (all core data, sensors, loadouts, AI doctrine, procedural or licensed `.glb` visual, calibrated performance; `"flyable"` omitted / `false`).
- **Stage 2 — ADR-107 Flyable Player Aircraft** (dedicated 3D cockpit + `cockpit.json`, player radar `player` block, WSO/RIO `backseat` config, visual QA, and **explicit user sign-off from Alex** before setting `"flyable": true`).

---

## 1. Modular Folder Layout (`content/aircraft/<id>/`)

| File | SF2 Equivalent | Required When | Contents |
|---|---|---|---|
| `aircraft.json` | `<Name>.INI` + `_DATA.INI` | **Always** | Identity, `flyable` (Stage 2 only), `role`, optional `modules`, `mass`, `geometry`, `aero`, `propulsion`, `gear`, `controls`, `assist`, `limits`, `signatures`, `damage`, `countermeasures`, `visual` (`.glb` or `procedural`), `provenance` |
| `avionics.json` | `_AVIONICS.INI` + `[DetectSystem]` | **Always** | `hasRwr`, `hasTfr`, `jammerDb`, `standoffJammerDb`, `gciRelayTracks`, `crewCount`, `gun`, `radar` (unified AI + optional `player` tuning), `irst`, `searchEmitter`, `backseat`, `provenance` |
| `loadouts.json` | `_LOADOUT.INI` + `[WeaponStation]` | Combat / strike jets | `stations` (`pylon` / `wingtip` / `bay`) and named `loadouts` referencing IDs in `content/weapons/`, `provenance` |
| `ai.json` | AI tactical & sight tables | Fighters | `fighter` (G/Mach/fuel/leash/doctrine/cockpit blind cones/salvo weapons/gun), `style` (`turn`/`slash`/`standoff`, breaks, dash burn), `qraGroundTypeId`, `alternatingPairBreak`, `friendlyInterceptWarning`, `provenance` |
| `cockpit.json` | `_COCKPIT.INI` | **Stage 2 Flyable only** | `layoutId`, `cockpitEyeM`, `seatRisesWithGearM`, `hideExteriorInCockpit`, `fireLampLabel`, `showPackageTotOnHud`, camera `presets`, `provenance` |
| `<id>.glb` | `<Model>.LOD` | Optional | Licensed 3D hull mesh (zero unlicensed assets, **ADR-005**); otherwise rendered via `visual.procedural` |

Schemas live in `content/schemas/aircraft*.schema.json` and are enforced automatically by `src/data/aircraftLoader.ts` (`composeAircraftFolder` + `parseAircraft`) and `tests/architecture.test.ts`.

---

## 2. Historical & Spec Audit (Do First)

1. **Check local reference archives first** before estimating numbers:
   - `content/reference/expansion-fighters.json` (and `src/data/expansionCatalog.ts`) — pre-populated engine, radar, IRST, AAM, and flight-manual benchmarks (`sustainedTurnDegS`, `maxMach`, SFC, idle spool floors, G limits).
   - `content/reference/baa43a3ahy-archive.md` — primary-source Soviet/Czechoslovak/Polish/US manual excerpts and engineering notes.
   - `Aircraftmodel.md` — physics equations, store drag/inertia conventions, inertial/Mach tables, and `gear` suspension rules.
   - `DECISIONS.md` — mandatory constraints including **ADR-004** (countermeasure faction authenticity), **ADR-005** (zero unlicensed assets), **ADR-075** (no Tornado), and **ADR-107** (`"flyable": true` gated).
2. **Enforce countermeasure authenticity (ADR-004)**:
   - NATO dispensers use NATO decoys (`mju-7`, `rr-170`); Soviet aircraft use Soviet decoys (`app-50-flare`, `app-50-chaff`) or omit `countermeasures` completely if the historical variant carried none.
3. **Never add engine hardcoding**:
   - All per-aircraft behavior (GCI command branch, QRA apron unit ID, RWR presence, TFR, standoff EW, APD-518 track relay, AWACS/HVA retrograde distance, backseat WSO/RIO profile, procedural 3D silhouette/scheme/smoke/beacons) belongs in `aircraft.json` (`role.*`, `visual.*`), `avionics.json`, `ai.json`, and `cockpit.json` — never in `switch (aircraftId)` blocks inside `src/`.

---

## 3. Authoring Stage-1 AI / Expansion Aircraft

### Option A: Standalone New Airframe (`content/aircraft/<id>/`)
1. Copy the closest existing sibling folder in `content/aircraft/` (e.g., `f-16a`, `mig-21bis`, `f-14a`, `tu-22m3`) as your starting template, matching folder name `<id>` to `"id"` in `aircraft.json`.
2. Populate `aircraft.json`:
   - Omit `"flyable"` (or leave `false`) until Stage-2 sign-off.
   - Set `role`: `category`, `commandBranch` (`pvo`/`vvs`/`vmf`/`army`/`raf`/`usaf`/`usn`/`usmc`/`nato`), `natoReportingName` (if WP), `defaultCallsign`, `blurb`, `notInCampaign`, `carrierBased`, `lowLevelStrike`, `highValue`, `heavyNoJink`, `hvaRetrogradeM`, `gearLiftM`, `parkedGearHeightM`.
   - Set authentic `mass`, `geometry`, `aero` (including Mach `cd0`, `inducedK`, `inducedHard`), `propulsion` (`intakeRecovery`, `thrustPerPtDry/Reheat`, `inletTempFade*`, optional `maxDeltaT2`, `sfcMinDry`, `idleNByAltM`, `highMachIdle`), `gear`, `controls`, `assist` (use `nzMaxByMach` when structural G varies with Mach, e.g. MiG-31/MiG-23MLD), `limits`, `signatures` (including `radar.shaping`: `intake`, `leadingEdgeSweepDeg`, `canopy`, `fins`, `skin`, `rotors`), `damage`, and `countermeasures`.
   - Bake multi-band X/S/VHF radar RCS tables by adding the airframe to `SHAPING_PROFILES` in `tools/lab/rcs-bake.ts` and running `npx vite-node tools/lab/rcs-bake.ts` (or `python3 tools/rcs/rcs_po.py content/aircraft/<id>/aircraft.json` when a `.glb` is supplied; `rcs_po.py` derives extras directly from `signatures.radar.shaping`).
   - Set `visual`: either a licensed `<id>.glb` (`yawDeg: 180` if +Z forward) or `"model": "<id>.procedural"` + `"procedural": { "archetype": ..., "scheme": ..., "badge": ..., ... }`, plus `engineSmoke` if its engines leave dark smoke (`gPerKg` 0.8 a faint haze, 2.5 plainly smoky, 6 notorious; `reheatShare`, the part left in full reheat; see `src/sim/engineSmoke.ts`), `exhaustM`, `wingtipM`, `vaporConeM`.
   - Cover every field in `provenance` (`"cited"` or `"estimated"`).
3. Populate `avionics.json`: `hasRwr`, `crewCount`, `gun` (or `null`), `radar` (unified `FighterRadarSpec` / `UnifiedRadarSpec` fields, or `null`), `irst` (or `null`), optional `searchEmitter` (for AWACS/bomber/ASW helo search radars), `backseat`, `provenance`.
4. Populate `loadouts.json` (combat/strike types): hardpoint `stations` in CG-relative `[forward, right, down]` metres and `loadouts` using IDs in `content/weapons/`.
5. Populate `ai.json` (fighters): `fighter` (limits, AI patrol/intercept speeds, cockpit blind cones, close/BVR missiles, gun) and `style` (close-fight doctrine, break-away, preferences, odds limit, `controlled`, `dashBurnKgS`), plus `qraGroundTypeId` if the fighter scrambles from campaign airfields.
6. If adding new campaign weapons or QRA/target overrides, add those as `content/weapons/<wid>/weapon.json` (guide: `content/weapons/README.md`) or `content/ground/targets.json` and campaign squadrons (`content/campaigns/<id>/forces.json` via `.agents/skills/add-campaign/SKILL.md`).

### Option B: Variant Sharing (`basedOn` or `modules` Pointers)
To build a related variant (e.g. `f-14b` or `f-14d` from `f-14a`, or `mig-23ml` from `mig-23mld`) without duplicating unchanged files:
- **In core `content/aircraft/<variant>/`**: point `modules` in `aircraft.json` at shared sibling files using relative paths:
  ```json
  "modules": {
    "loadouts": "../f-14a/loadouts.json",
    "ai": "../f-14a/ai.json"
  }
  ```
  and supply only the variant's modified files (e.g. updated `aircraft.json` engines + new `avionics.json` APG-71 radar).
- **In drop-in `mods/<mod>/aircraft/<variant>/`**: set `"basedOn": "f-14a"` in `aircraft.json` to deep-merge overrides onto the base aircraft, and optionally add sibling `avionics.json`, `loadouts.json`, `ai.json`, `cockpit.json`, or `modules` relative pointers. Note that any override fields must be covered in `provenance`.

### Option C: Strike Fighters 2 (`.INI`) Conversion
Drop-in SF2 folders (`Objects/Aircraft/<Name>/` with `<Name>.ini`, `_DATA.ini`, `_AVIONICS.ini`, `_LOADOUT.ini`) are parsed automatically at runtime by `src/mods/sf2/aircraft.ts`. When promoting an SF2 aircraft into permanent `content/aircraft/<id>/` JSON:
- `<Name>.ini` (`[AircraftData]`) + `_DATA.ini` (`[MissionData]`, `[FlightControl]`, `[Engine*]`, `[Fuselage]`/`[Wing]`) → `aircraft.json` (`role`, `limits`, `assist`, `propulsion`, `aero`, `gear`).
- `[DetectSystem]` + `_AVIONICS.ini` → `avionics.json` (`radar` with `player` block, `rwr`, `irst`).
- `[WeaponStation]` + `_LOADOUT.ini` → `loadouts.json` (`stations` and `loadouts`).
- `[Pilot]` eye point + `_COCKPIT.ini` → `cockpit.json` (Stage 2 only).

---

## 4. Stage-1 Calibration & Audit Gate

Run the automated audit and compare telemetry against manual benchmarks:
```bash
npx vite-node tools/lab/aircraft-audit.ts <id>
```
Verify:
1. **Zero schema, provenance, weapon-link, `signatures.radar.shaping`, or ADR-004/ADR-107 errors**.
2. **RCS & Loadout Signature table** (`Clean Nose X`, `Beam X`, `VHF Nose`, heaviest preset `Loaded Nose / SAM`, and fourth-root `×det` range factor) looks physically sound for the airframe's shaping and external stores.
2. **Flight test metrics** (`SL Max`, `SL Dry`, `High M`, `Climb SL`, `STR SL`, `STR 15k ft`, `Range Hi`) match historical manuals within tolerance:
   - High Mach short? Check supersonic `cd0`, `intakeRecovery`, `thrustPerPtReheat`, and `inletTempFadeStartK`/`EndK`.
   - SL dry > Vmo or too slow? Adjust `thrustPerPtDry` around `M0.8–1.05` and transonic wave-drag `cd0`.
   - Sustained turn too high/low? Tune `inducedK` (including Mach schedule for variable-sweep wings) and `inducedHard` (`fromCl`, `k`).
   - Fleet stability check: run `npx vitest run tests/fleet.test.ts --maxWorkers=2` (verifies runway settle and 5-second trimmed cruise without crash). Add `<id>` to `ALL_AIRCRAFT_IDS` in `tests/fleet.test.ts`!

---

## 5. Stage-2 Flyable Promotion (ADR-107 — Requires Alex's Explicit Approval)

Never set `"flyable": true` until **all** of the following are complete and Alex confirms the airframe is polished:
1. **3D Cockpit & Instruments**: dedicated 3D cockpit model (extending `src/render/cockpit/`) or verified `cockpit.json` (`layoutId`, `cockpitEyeM`, `seatRisesWithGearM`, `fireLampLabel`, `showPackageTotOnHud`, camera `presets`).
2. **Player Radar & Backseat**: populate `radar.player` in `avionics.json` (`supportedModes`, `maxRangeIndex`, `elGimbalDeg`, `beamDeg`, `clutterLossDb`, `dopplerGateMs`, `seekerRefRangeM`) and `backseat` if two-crew (WSO/RIO) or `GCI` callout profile.
3. **Campaign & Start-Screen Copy**: verify `role.blurb`, `role.defaultCallsign`, `role.notInCampaign`, and `loadouts.json` blurbs.
4. **Gate Audit & Visual QA**:
   - Run `npx vite-node tools/lab/aircraft-audit.ts <id>` and confirm Stage-2 status is `FLYABLE` (or `POLISHED (off)` prior to final flip).
   - Capture and visually inspect screenshots (`npm run visual-qa` + `read_file`) to confirm cockpit eye alignment, HUD collimation, stores placement, and exterior PBR lighting.
   - Set `"flyable": true` in `aircraft.json` only after explicit sign-off from Alex.

---

## 6. Final Verification Checklist

Before finishing any aircraft addition or modification:
1. Update `tests/fleet.test.ts` (`ALL_AIRCRAFT_IDS`) if adding/removing a core aircraft in `content/aircraft/`.
2. Update `ARCHITECTURE.md` (if changing fleet inventory, schemas, or modules) and `DECISIONS.md` (for notable spec/historical rulings).
3. Run:
   - `npx vite-node tools/lab/aircraft-audit.ts`
   - `npm run ship` (`tsc --noEmit`, Vitest suite including `tests/architecture.test.ts`, Vite build, and `Play-Full-Reheat.html` bundle)
   - `npm run visual-qa` (if visual geometry, cockpit, or shaders changed) and inspect the output images.
