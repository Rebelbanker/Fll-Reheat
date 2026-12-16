# Project Agent Rules

## Mandatory Documentation Rule
- **Update `ARCHITECTURE.md` on structural changes**: Whenever you add, remove, rename, or refactor modules, data schemas, campaign mechanics, rendering/audio pipelines, UI workflows, or verification tests, update `ARCHITECTURE.md` before finishing so it stays an accurate blueprint of the codebase. Skip reading or editing `ARCHITECTURE.md` for localized bug fixes, tuning, or copy/comment edits.
- **Respect `DECISIONS.md` & `Aircraftmodel.md`**: Check `DECISIONS.md` before changing core architecture, historical force structure, airframe specs, or asset/licensing rules. Follow `Aircraftmodel.md` for all aircraft physics, `aircraft.json` fields, store drag/inertia math, and GLB fitting. Record any major new architectural or historical decision as an ADR.
- **Use Project Workspace Skills**: Follow `.agents/skills/add-aircraft/SKILL.md`, `.agents/skills/add-expansion-pack/SKILL.md`, and `.agents/skills/visual-qa/SKILL.md` for those workflows.

## Core Project Invariants
- **Pure Simulation (`src/sim/`)**: Never import `three`, DOM/browser globals (`document`, `window`, `navigator`, `requestAnimationFrame`), `src/campaign/`, `src/render/`, or `src/ui/` inside `src/sim/`. Never call `Math.random()`, `Date.now()`, or `performance.now()` in `src/sim/` — use `Rng` (`src/sim/battle/rng.ts`). Keep `tests/architecture.test.ts` 100% green.
- **Scenario & Expansion-Pack Architecture**:
  - In *Operation Northern Watch (Iceland 1986)*, RAF strike packages use **RAF TSR-2** (Strike & BAe ALARM SEAD) and **RAF BAC Lightning F.6** (High-Cover Escort).
  - Keep package/campaign systems data-driven (`ScenarioPackageDoctrine` in `src/campaign/packages.ts`) so future licensed Strike Fighters 2 expansion packs can plug in new theaters, squadrons, aircraft, and weapons cleanly.
- **Preserved Specs**: Keep TSR-2 `vmoKias: 900`, `fuelCapacityKg: 11500` (+ `2200` kg empty-bay aux tank), no aerial refueling tankers, zero copyrighted/unlicensed assets, and leave `src/input/keyboard.ts` untouched unless explicitly requested.
- **Verification**: During iteration, run targeted tests (e.g., `npx vitest run tests/<relevant>.test.ts`). Run `npm run ship` (`tsc --noEmit`, full `vitest run` suite including `tests/architecture.test.ts` and `tests/headlessSortieE2e.test.ts`, `vite build`, and `node tools/pack-single.mjs` to update `Play-SF2-Modern.html`) once as the final verification step before finishing. After completing visual/shader/UI edits, run `npm run visual-qa` once at the end and inspect the screenshots. After any shader (TSL) edit also run `npm run build && npm run wgsl-check`: a WebGPU shader that fails to compile is not caught by `npm run ship` and shows up as a black screen on a real GPU.
