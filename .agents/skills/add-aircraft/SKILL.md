---
name: add-aircraft
description: Step-by-step workflow for adding a new aircraft (licensed GLB or procedural PBR mesh) to Strike Fighters 2 Modern while preserving schema validity, 1986 historical accuracy, and tests.
---

# Add Aircraft Workflow

Follow this checklist whenever adding a new flyable or AI aircraft to the project.

## 1. Historical & Spec Audit
- Verify authentic period flight limits (Vmo, Mach limit, empty/max weight, fuel capacity, ceiling), weapons/hardpoints, radar/IR signatures, and **authentic countermeasure dispensers** (never assign US `mju-7`/`rr-170` to Soviet aircraft; omit `countermeasures` completely if the historical variant carried none—see `DECISIONS.md` ADR-004).
- Confirm any external 3D `.glb` or texture asset has explicit author permission (zero unlicensed assets—see ADR-005).

## 2. Data Files (`content/` & `src/data/`)
1. Create `content/aircraft/<id>/aircraft.json` conforming to `content/schemas/aircraft.schema.json`.
2. If the aircraft is also an AI target with standalone target overrides, add/update `content/targets/<id>/target.json`.
3. Register the aircraft in `src/data/aircraft.ts` (and `src/data/targets.ts` if applicable), wiring the optional `.glb` URL or relying on procedural PBR meshes.
4. If the aircraft uses new weapons or countermeasures, add `content/weapons/<wid>/weapon.json` or `content/countermeasures/<cid>.json` and register them in `src/data/weapons.ts` / `src/data/countermeasures.ts`.

## 3. Rendering (`src/render/`)
- Add or verify a calibrated PBR procedural mesh in `src/render/models/aircraftMeshes.ts` (using `aircraftSkinMaps()` from `src/render/pbrTextures.ts` and `MeshStandardMaterial`) and add its `[lengthM, spanM, heightM]` to `FALLBACK_DIMS`.
- If **player-flyable**:
  - Add to `AIRCRAFT_CHOICES` (and skins/loadouts) in `src/mission/mission.ts`.
  - Add cockpit eye offsets (`visual.cockpitEyeM`) and cockpit model/profile wiring in `src/render/cockpit/` and `src/sim/avionics/wso.ts`.

## 4. Verification & Documentation
1. Update `ARCHITECTURE.md` (and `DECISIONS.md` if introducing a notable historical/spec constraint).
2. Run `npm run ship` (`tsc --noEmit`, full Vitest suite including `tests/architecture.test.ts` and content integrity checks, Vite build, and `Play-SF2-Modern.html` pack).
3. If visual geometry changed, run `npm run visual-qa` and inspect the output screenshots via `read_file`.
