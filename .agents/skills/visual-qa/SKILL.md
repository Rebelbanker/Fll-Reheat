---
name: visual-qa
description: Capture deterministic headless Chromium screenshots of key flight-sim views (cockpit, rain, Keflavik ramp, exterior PBR, storm weather) and inspect them visually after rendering, shader, or UI changes.
---

# Visual QA ("AI Eyes") Workflow

Run this workflow whenever modifying shaders, PBR materials, cockpits, rain/weather, airfields, missiles/explosions, or HUD/UI overlays.

## 1. Build & Capture Visual QA Matrix
```bash
npm run build && npm run visual-qa
```
- `tools/visual-qa.mjs` launches headless Chrome against `dist/` via `vite preview` and writes deterministic screenshots into `shots/visual-qa/`:
  - `01-keflavik-ramp.png` — Living 1986 NAS Keflavík ramp, HAS shelters, QRA jets, ALSF-2 lights, PBR airframe.
  - `02-cockpit-clear.png` — Front 3D cockpit, HUD, CRTs, canopy anti-reflective tint.
  - `03-cockpit-rain.png` — Storm/rain canopy streaks (verify aft-sweeping flow direction, HUD legibility).
  - `04-flight-exterior.png` — Airborne PBR reflection, reheat plume, sky/clouds/ocean.
  - `05-tower-view.png` — Airfield tower view of runway & takeoff roll.
- Optional single-shot filter: `node tools/visual-qa.mjs 03-cockpit-rain`
- Any console error or uncaught page exception fails the script immediately with exit code 1.
- Note: Requires network/localhost binding outside the standard sandbox if blocked (`BypassSandbox: true` only for the preview/Puppeteer step, or run locally).

## 2. Inspect Screenshots Directly
- Open each captured PNG in `shots/visual-qa/` using `read_file`.
- Check specifically for:
  - Shader compile glitches, black/NaN pixels, blown-out bloom, Z-fighting on runways/coastlines.
  - Cockpit rain direction (must stream UP and AFT along canopy airflow), HUD clipping, overlapping banners.
  - PBR metallic/roughness balance under sun & overcast skies.

## 3. Clean Up / Report
- Fix any visual defect found, re-run `npm run build && npm run visual-qa`, and re-verify before finishing.
