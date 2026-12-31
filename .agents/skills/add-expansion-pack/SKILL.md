---
name: add-expansion-pack
description: Step-by-step recipe for adding a new Full Reheat theater expansion pack (theater, scenario package doctrine, squadrons, airfields, and campaign OOB) without modifying core engine code.
---

# Add Theater Expansion Pack Workflow

Use this workflow when adding a new Full Reheat theater or campaign expansion pack.

## 1. Confirm Asset Rights & Historical Doctrine
- Confirm all 3D models, skins, and data assets in the expansion pack are freeware/licensed with author permission (`DECISIONS.md` ADR-005).
- Define the pack's force structure: which aircraft & squadrons fill `strike`, `sead`, `escort`, and `recon` roles.

## 2. Register the Scenario Package Doctrine (`src/campaign/packages.ts`)
Register a `ScenarioPackageDoctrine` via `registerPackageDoctrine(...)` (never overwrite `OPERATION_NORTHERN_WATCH_DOCTRINE`, which stays strictly RAF TSR-2 + Lightning F.6 for Iceland 1986):
- Set unique `packId`, `packName`, `factionName`, `description`.
- Configure `roles.strike`, `roles.sead`, `roles.escort`, and optional `roles.recon` with valid `aircraftId`s from `content/aircraft/`, `loadoutId`s, `callsignPrefix`, `cruiseKt`, `cruiseAltFt`, `totOffsetS` (negative = pushes ahead of Strike TOT), and `aircraftCount`.

## 3. Wire Theater Data & Campaign State
- **Airfields & Terrain**: Add theater airfields under `content/airfields/`, pack manifests in `packs/<pack-id>/theater.json` (built with `tools/world/build_pack.py`), and optional streamed terrain tiles under `world/`.
- **Aircraft, Weapons & Ground/Naval OOB**: Follow `.agents/skills/add-aircraft/SKILL.md` to add any missing modular aircraft folders under `content/aircraft/<id>/` (referencing published benchmarks in `content/reference/expansion-fighters.json`) and calibrate them with `npx vite-node tools/lab/aircraft-audit.ts <id>`. Add new weapons or ground/naval OOB entries under `content/weapons/` and `content/ground/targets.json`.
- **Campaign Modules**: Keep all campaign logic in `src/campaign/` pure (zero `three` or DOM imports) and pass `{ packId }` into `buildStrikePackage(...)`.

## 4. Tests, Documentation & Packaging
1. Add a unit test in `tests/osloTheaterPack.test.ts` (or one new file for the pack, two short tests at most) verifying the new pack's doctrine resolves valid aircraft/weapons and steps cleanly through `StrikePackageDirector`.
2. Update `ARCHITECTURE.md` with the new pack's `packId`, aircraft roster, and theater details.
3. Run `npm run ship` to confirm TypeScript, all Vitest suites (including referential integrity checks in `tests/architecture.test.ts`), Vite production build, and `Play-Full-Reheat.html` packing are 100% green.
