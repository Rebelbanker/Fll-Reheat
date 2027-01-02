# Full Reheat

A freeware, open-source, browser-based modern sim of 1986 Cold War air combat with an RAF fast-jets "what if" theme — the **BAC TSR-2** entered RAF service, and the North Atlantic turned hot. It is built to take drop-in Strike Fighters 2 aircraft mods (see [`mods/README.md`](mods/README.md)).

- **FAQ, modding & AI aircraft skills**: See [`FAQ.md`](FAQ.md) and [`mods/README.md`](mods/README.md) for using the built-in `add-aircraft` / `add-campaign` skills, modular SF2-inspired aircraft files, variant sharing, and drop-in mods.
- **Aircrew manual**: Open [`tsr2manual.html`](tsr2manual.html) for the interactive TSR-2 GR.4 manual (systems, switch-by-switch cockpit diagrams, and key caps).
- **Full key map**: See [`CONTROLS.md`](CONTROLS.md) for all 153 commands, browser remaps, and notes.

---

## Just play it (no install)

Double-click **`Play-Full-Reheat.html`** (about 80 MB) or launch **`Play-Full-Reheat.exe`** on Windows. The game, 3D aircraft, cockpit, Web Audio sound synthesis, WebGPU/WebGL shaders, and built-in Keflavík terrain are self-contained inside that single HTML file — no server and no internet connection required. Click the view once to capture keyboard focus, then press `H` at any time for Controls, Joystick axis/button mapping, and Graphics/Realism settings. Rebuild the offline bundle after any code change with `npm run play`.

- **Whole-Iceland scenery (`world/` folder)**: Optional high-resolution terrain, Sentinel-2 satellite imagery, land cover, forests, roads, buildings, and 1986 airfield layouts live in an adjacent `world/` directory (~2.5 GB) next to `Play-Full-Reheat.html`. With `world/` present, the sim streams all of Iceland as you fly; without it, the game still runs cleanly on the built-in Keflavík terrain. If `world/` is stored in OneDrive, right-click it and choose **"Always keep on this device"** so tile streaming does not stutter.
- **First-flight training**: The opening campaign **RECON** sortie in the TSR-2 includes a live in-flight tutorial covering takeoff, terrain-following flight, photo recon, and landing (toggleable on its card or in the `H` menu).
- **Do not double-click `index.html`**: That is the Vite development entry point; browsers block local module fetches from `file://`.

---

## What's included

### Dynamic campaigns & theaters
- **Operation Northern Watch (Iceland 1986)** and **Oslo 1986** theater packs (`src/campaign/`):
  - Continuous 5-minute war clock running across the ops room, rest periods, and live 3D sorties.
  - Sea-lane & overland logistics: Soviet amphibious waves, supply ships, truck convoys, destructible road bridges, and NATO relief convoys.
  - Persistent battlefield scars, craters, wrecks, and cut runways with realistic repair times (including `JP233` single-pass runway-denial runs).
  - Live NATO and Soviet IADS (ground EWRs, `A-50 Mainstay`, `E-3A Sentry`, `QRA` scrambles, SAM batteries, and naval surface groups).
  - Coordinated multi-flight strike packages (TSR-2 Strike + `BAe ALARM` SEAD + `BAC Lightning F.6` high-cover escort) with Time-on-Target guidance.
  - Fog-of-war intelligence, interactive route/fuel briefing planner, post-sortie **Tacview** 3D/profile tactical replay debrief, and browser + folder campaign saves (see [`savedmissions/README.md`](savedmissions/README.md)).

### Flyable aircraft, fleet & mods
- **BAC TSR-2 GR.4**: Photoreal baked 3D cockpit with British dials, animated pilot legs and arms, wide-angle HUD, 3 MFDs (`ADI`, `TFR`, `HSI`, `ENG`, `MAP`, `RDR`, `HSD`), built-in ECM jammer, and AI WSO backseater.
- The TSR-2 is the only flyable aircraft for now (**ADR-107**); others join when they are complete and polished.
- **30 modular aircraft** (**25** active NATO/Soviet theater aircraft + **5** calibrated expansion fighters `f-14a`, `f-16a`, `ja-37`, `mig-21bis`, `mig-25pd`, using an SF2-inspired `aircraft.json` + `avionics.json` + `loadouts.json` + `ai.json` + `cockpit.json` split across `tsr2`, `f-15c`, `lightning-f6`, `e-3a`, `p-3c`, `vc10-c1`, `c-130h`, `c-141b`, `hh-3e`, `mig-23mld`, `mig-29`, `mig-31`, `su-25`, `su-27s`, `tu-16k`, `tu-22m3`, `tu-95`, `a-50`, `yak-38`, `an-12`, `an-22`, `il-76md`, `ka-27`, `mi-8`, `mi-24v`, plus the 5 expansion fighters) and drop-in mods ([`mods/README.md`](mods/README.md)).

### Flight physics, sensors & weapons
- **100 Hz deterministic 6-DOF flight model**: Olympus 22R Brayton-cycle propulsion & SFC curves, blown flaps, slim-delta vortex lift, ground effect, transonic shock buffet, high-alpha departure/spin (guarded computer for keyboard, full-envelope for joystick), negative-G / push-pull pilot physiology, and terrain-following radar (`TFR`) with grazing-ray radar shadow and Ku-band rain attenuation.
- **Sensors & countermeasures**: Terrain-masked, Earth-curved, weather-attenuated radar, IR, and laser seekers; kinematic Dynamic Launch Zone (`DLZ`) & post-launch `TTI` telemetry; Pure/Augmented PN missile guidance with autopilot lag, lofting, chaff corridors, and throttle-aware IRCCM; plus SAM/AAA/naval flak with aerodynamic shell drag and wind-compensated lead.
- **20 weapons**: `AIM-9L`, `Sky Flash`, `AIM-7M`, `Sea Eagle`, `BAe ALARM`, `AGM-65D`, `Paveway II`, `JP233`, `BL755`, `MC-1000` (slick & retarded), `R-60M`, `R-73`, `R-24R`, `R-27R`, `R-33`, `Red Top`, `TIALD`, `Sky Shadow`, and `Pave Spike`.

### North Atlantic world & graphics
- **WebGPU (`three/webgpu` + TSL)** with automatic `WebGLBackend` fallback and 4 hardware-scaled graphics tiers (`Low`, `Medium`, `High`, `Ultra`).
- Tessendorf FFT ocean waves, whitecaps, and coastal surf; 3-layer volumetric clouds with rain and cloud shadows; 5-layer thermal wind with mountain wind shelter; March 1986 moon and northern lights; persistent contrails; wind-bent smoke plumes; and blast-felled trees.

---

## Quick controls reference

Full 153-command layout: [`CONTROLS.md`](CONTROLS.md). Clickable cockpit controls: [`tsr2manual.html`](tsr2manual.html).

| Key | Action |
| --- | --- |
| `Down` / `Up` | Pitch nose up (pull back) / nose down (`I` swaps arrows) |
| `Left` / `Right` | Roll left / right |
| `,` / `.` | Rudder & nose-wheel steering |
| `=` / `-`, `0` / `9` / `8` | Throttle up / down; jump to idle / full military / full reheat |
| `G`, `F` / `V`, `S` | Landing gear, flaps extend / retract, airbrakes |
| `B`, `P`, `Shift+Space`, `U` | Wheel brakes, parking brake, brake chute, stability assist |
| `K` / `Shift+K` / `Shift+L` | Terrain-following radar on/off, clearance (`100–1000 ft`), ride (`soft/medium/hard`) |
| `A`, `Shift+U`, `/`, `J` | Autopilot hold, speed hold, steer home / ILS, HUD approach tunnel |
| `M`, `Backspace`, `\`, `Enter`, `Space` | Master arm, select A-A / A-G weapon, launch/release, fire gun (aircraft that have one; the TSR-2 has none) |
| `D`, `Shift+D`, `]` / `[` | Bomb bay doors, fuze (instant/delay), ripple count & interval |
| `T` / `Q`, `E` / `Shift+Q` | Next / closest air target; next / closest ground target |
| `PgUp` / `PgDn` / `Home` / `End` | Radar mode, range, target cycle, STT lock (`Del` unlocks, `Shift+End` off) |
| `X`, `C`, `Z`, `Tab` | Flare, chaff, jammer, command menu (wingman, navigator, radar controller, tower) |
| `1`–`3`, `4`–`7`, `L`, `Shift+V` | Cockpit views, chase / orbit / weapon / HUD-only, tower, target padlock |
| `Shift+M`, `Shift+N`, `Shift+P`, `O` / `Shift+O` | In-flight theater map, skip ahead, pause, time compression (`x2–x8` / `x1`) |
| `H`, `Esc` | Controls / Joystick mapper / Settings (pauses), end sortie / debrief |

---

## Adding aircraft, mods & using AI skills (FAQ)

See [`FAQ.md`](FAQ.md) for the full FAQ, SF2-inspired modular file table, and modder rules.

- **Drop-in mods & SF2 `.INI` imports**: Put a JSON mod (`basedOn` + overrides) or a *Strike Fighters 2* `Objects/Aircraft/<Name>/` folder into `mods/` and load it from the start screen's **Mods** button — no build required ([`mods/README.md`](mods/README.md)).
- **Built-in AI workflow skills (`.agents/skills/`)**:
  - **Add or tune aircraft** ([`.agents/skills/add-aircraft/SKILL.md`](.agents/skills/add-aircraft/SKILL.md)): Ask your AI assistant *"Use `add-aircraft` to add `<aircraft>` from `content/reference/expansion-fighters.json`"* or *"Use `add-aircraft` to create an `<variant>` using `modules` / `basedOn`."* Zero engine `.ts` edits are required for Stage-1 AI/expansion aircraft.
  - **Make a campaign** ([`.agents/skills/add-campaign/SKILL.md`](.agents/skills/add-campaign/SKILL.md)): a folder of data with a date, forces and words, as a mod or for the game. Check it with `npx vite-node tools/lab/campaign-audit.ts <id or mods/folder>`.
  - **Verify visually** ([`.agents/skills/visual-qa/SKILL.md`](.agents/skills/visual-qa/SKILL.md)): Capture and inspect headless Chrome screenshots via `npm run visual-qa`.
- **Audit flight performance & schemas**: Run `npx vite-node tools/lab/aircraft-audit.ts [id]` to check modular files, `provenance`, **ADR-004** countermeasures, **ADR-107** `"flyable"` rules, and flight-manual benchmarks (`SL Max`, `High M`, climb, sustained turn, range).

---

## For developers

```bash
npm install               # install dependencies
npm run dev               # local Vite dev server
npm run check             # tsc --noEmit && vitest run (62 files, 186 tests)
npx vite-node tools/lab/aircraft-audit.ts   # audit modular aircraft files & performance
npm run ship              # full verification + Vite build + Play-Full-Reheat.html pack
npm run play              # production build + Play-Full-Reheat.html pack
npm run wgsl-check        # validate WebGPU WGSL compilation & <=16 sampler budget
npm run visual-qa         # headless Chromium screenshot matrix into shots/visual-qa/
npm run perf              # real-GPU low-level fly-through frame/GPU timing into shots/
npm run manual            # rebuild tsr2manual.html from cockpit layout & keymap
npm run controls-doc      # rebuild CONTROLS.md from content/controls/sf2-default.json
```

Useful URL parameters for testing: `?menu=0` (skip quick-start screen), `?demo=takeoff` (auto takeoff), `?world=0` (force built-in Keflavík terrain), `?gfx=low|medium|high|ultra`, `?weather=clear|fair|showers|overcast|rain|storm`, and `?vista=east,north,altM,hdgDeg,pitchDeg` (park camera anywhere).

### Architecture
- `content/` — JSON specs & schemas (`aircraft`, `weapons`, `countermeasures`, `targets`, `airfields`, `airfield-layouts`, `controls`) and 3D `.glb` / `.webp` assets.
- `src/sim/` — 100% pure, deterministic 100 Hz simulation (zero `three`, DOM, or wall-clock dependencies; enforced by `tests/architecture.test.ts`).
- `src/campaign/` & `src/mission/` — Dynamic war clock, logistics, bridges, intel, ATO packages, route/fuel planning, briefing, and debrief telemetry.
- `src/render/` & `src/ui/` — Three.js WebGPU/TSL renderer, 3D cockpits, HUD/MFDs, Tacview replay, and Web Audio.
- `src/app/` & `src/main.ts` — Orchestration controllers, frame loop, and composition root.
- `tools/world/` — Python/GDAL/DuckDB pipeline for building whole-Iceland `world/` data.

See [`ARCHITECTURE.md`](ARCHITECTURE.md), [`DECISIONS.md`](DECISIONS.md), and [`Aircraftmodel.md`](Aircraftmodel.md) for deep technical details.

---

## Attribution, trademarks & license

- See [`ATTRIBUTION.md`](ATTRIBUTION.md) for full data, terrain, satellite imagery, 3D model, and software attributions.
- "Strike Fighters" is a product line of Third Wire Productions. Full Reheat is an independent, non-commercial fan project and is not affiliated with or endorsed by them.
- Code is licensed under [`LICENSE`](LICENSE); `content/` and `world/` datasets carry their respective licenses listed in [`ATTRIBUTION.md`](ATTRIBUTION.md).
