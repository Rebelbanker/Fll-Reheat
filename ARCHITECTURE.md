# Architecture & Developer Guide

This document explains how **Strike Fighters 2 Modern (Operation Northern Watch — Iceland 1986)** is structured, how its major systems interact, which architectural invariants are enforced by tests, and how to extend the codebase—including plugging in future **Strike Fighters 2 expansion packs** (new theaters, squadrons, aircraft, and weapons).

> **Living Document Rule (`AGENTS.md`)**: Every development turn that modifies code, data schemas, campaign systems, rendering/audio pipelines, UI, or tests must update this `ARCHITECTURE.md` in the same turn so it always matches the live codebase.

---

## 1. High-Level Architecture & Golden Rules

The codebase follows a strict unidirectional dependency flow:

```
content/ (JSON specs, schemas, GLBs)
   ↓
src/data/ (validated content loaders)
   ↓
src/sim/ (100% pure, deterministic physics, sensors, combat & AI)
   ↓
src/campaign/ & src/mission/ (dynamic war engine, ATO packages, route/fuel planning, sortie & Tacview telemetry)
   ↓
src/render/ & src/ui/ (Three.js PBR renderer, 3D cockpits, VFX, briefing, HUD, Tacview replay, Web Audio)
   ↓
src/app/ (unit-testable orchestration controllers)
   ↓
src/main.ts (composition root & frame loop)
```

### Enforced Invariants

1. **Pure Simulation Layer (`src/sim/`)** — Enforced automatically by `tests/architecture.test.ts` (65+ checks):
   - **Zero** imports from `three`, `src/render/`, `src/ui/`, `src/campaign/`, or browser globals (`document`, `window`, `navigator`, `requestAnimationFrame`).
   - **Zero** `Math.random()`, `Date.now()`, or `performance.now()` calls. All randomness flows through the deterministic seeded `Rng` (`src/sim/battle/rng.ts`).
   - Note: `tests/architecture.test.ts` runs a regex over stripped source text—avoid standalone occurrences of browser global identifiers (such as the standalone word `window`) even inside string literals in `src/sim/`.
2. **Coordinate System Convention**:
   - **Simulation Space (`src/sim/`, `src/campaign/`, `src/mission/`)**: Right-handed ENU metres relative to Keflavík (`+x` East, `+y` North, `+z` Up; heading `0` = North, `+π/2` = East).
   - **Three.js Render Space (`src/render/`)**: `+x` East, `+y` Up, `-z` North. Always convert using `toThree()` / `fromThree()` in `src/render/frames.ts`.
3. **Self-Contained Single-File Distribution**:
   - `npm run build && node tools/pack-single.mjs` (or `npm run play`) packs the compiled app, procedural Web Audio, PBR procedural textures, built-in Keflavík terrain, and bundled GLBs into a single offline `Play-SF2-Modern.html`.
   - Optional high-resolution whole-Iceland scenery lives externally in the adjacent `world/` directory and streams in on demand when present.
4. **Input & Airframe Guardrails**:
   - Default keyboard bindings follow `content/controls/sf2-default.json` via `src/input/sf2Keymap.ts`.
   - TSR-2 specifications preserve `vmoKias: 900`, `fuelCapacityKg: 11500` (+ `2200` kg empty-bay aux tank when fitted), and no aerial refueling tankers in the 1986 Iceland scenario.

---

## 2. Directory & Module Map

### `content/` — Data-Driven Assets & JSON Specs
- `content/aircraft/<id>/aircraft.json` (+ optional `.glb` hull): Flight model tables, mass/fuel, engine thrust/SFC curves, radar/IR/visual signatures, damage boxes, hardpoints, loadouts, and historical 1986 countermeasure fits.
- `content/weapons/<id>/weapon.json`: AAM, AShM, AGM, ARM (BAe ALARM), LGB, retarded/free-fall/cluster bomb kinematics, seeker specs, warhead blast/fragmentation, and CIWS vulnerability.
- `content/ground/targets.json`: 1986 Soviet Northern Fleet warships (16 classes) and ground units (SAMs, radars, armour, airfields, infrastructure).
- `content/countermeasures/`: Authentic NATO (`mju-7`, `rr-170`, etc.) and Soviet (`app-50-flare`, `app-50-chaff`) decoy physics.
- `content/airfields/`: Icelandic airfields and runway definitions (`BIKF`, `BIRK`, `BIAR`, `BIEG`, `BIHN`, `BIIS`, `BIVM`, plus regional strips).
- `content/schemas/`: JSON schemas validated by `src/data/` loaders and tests.

### `src/sim/` — Pure Deterministic Flight, Sensor & Combat Engine
- **Flight & World**:
  - `sim.ts`, `aero.ts`, `engine.ts`, `gear.ts`, `structure.ts`, `controls.ts`, `attitude.ts`: 6-DOF flight dynamics, twin-engine spool/reheat, undercarriage, ground roll, structural G/overspeed limits. **Yaw sign convention** (`controls.ts`): `input.yaw` `+` is the right pedal and nose-wheel steering takes it directly; the rudder surface `+` is trailing edge left (nose left), so the rudder command is `-input.yaw`.
  - TSR-2 speed envelope (data in `content/aircraft/tsr2/aircraft.json`, ADR-008): `aero.cd0` wave drag sets the dry supercruise top (about Mach 1.2 to 1.3); `propulsion.inletTempFade*` sets the reheat top (about Mach 2.35), not drag; `limits.vmoKias` 900 holds the low-level top speed on reheat.
  - `thermal.ts`: kinetic-heating budget and temperature limit from `propulsion.heatSoak` (`heatSoak`, `heatMinutesLeft`, `heatLimited` in `SimState`). `limiterHeat()` feeds `engine.ts`; `heatWarningText()` is the single wording shared by `ui/hud.ts` and `render/cockpit/headUp.ts`. Optional `warnFromHeat`/`releaseHeat` give the TSR-2 its latched limit (countdown above ~M2.2, ~5 min at M2.35, ADR-007); `main.ts` sounds the master-caution tone when the countdown starts and when the limit trips. Other aircraft keep the gradual fade.
  - `weapons.ts`: Weapon/station specs, **F-111 BRU-3/A Multiple Ejection Rack (MER) & Triple Ejection Rack (TER)** multi-store expansion (`merMaxCount`, `merMaxKg`, `stores[].count`, `maxRackCountFor`, `allowedRackCountsFor`, `MER_BEAM_MASS_KG`, `MER_BEAM_DRAG_M2`), and aerodynamic store effects (`storesEffect`, `STATION_DRAG_INTERFERENCE`, `STORE_DRAG_MACH`)—internal bay weapons carry **zero** drag/RCS penalty while bay doors are shut, whereas external stores apply station interference (`pylon: 1.35×`, `cheek: 1.15×`, `wingtip: 1.00×`), `0.78×` tandem wake shielding on secondary MER slots (`1..5`), steep transonic/supersonic area-rule wave-drag rise (up to `2.75×` at Mach 1.08), and single-pylon + MER-beam residual drag/mass after ordnance is expended. MER/TER beams cantilever forward beneath the wing leading edge (`+0.85 m` forward bias on `6×` MER) and TSR-2's main landing gear sits beneath the wing-root leading edge (`-1.95 m`, `freeLengthM: 2.56`) with pylons on the main wing box (`-5.4 m` / `-6.6 m`), preserving >8% nosewheel ground load even with 24× AGM-65D Mavericks or 24× BL755 bombs at light fuel. On TSR-2, all 4 wing pylons support up to **6× AGM-65D Mavericks per pylon (24× total)** via the `mer-tankbuster` preset or custom Loadout Maker.
  - `tfr.ts`, `autopilot.ts`, `demoPilot.ts`: Terrain-Following Radar (100/200/500/1000 ft), cruise heading/altitude autopilot, wing leveler.
  - `weather.ts`, `weatherMap.ts`, `clouds.ts`, `atmosphere.ts`, `timeOfDay.ts`: Shared synoptic weather, wind, visibility, and cloud layers consumed identically by flight physics, optical/IR/radar sensors, and shaders.
  - `ejection.ts`, `crashPhysics.ts`: Martin-Baker ejection seat/chute and deterministic physics-based ground skids, cartwheeling bounces, hydrodynamic water slams, mid-air breakups, detached ballistic airframe debris (10–14 parts), and timed secondary fuel cook-off blasts.
- **Avionics (`src/sim/avionics/`)**:
  - `radar.ts` (per-aircraft player `AirborneRadar` profiles via `playerRadarProfileFor` with clamped `rangeIndex`: TSR-2 **Blue Vixen** 160 NM multi-mode AA/SEA/GMTI, F-4J **AN/AWG-10** 80 NM, Lightning F.6 **AI.23B Airpass** 40 NM RWS/STT-only with `15 dB` look-down clutter, 4/3-Earth SEA/GMTI horizon checks, plus `Tu-16K` barrage EW strobe attenuation and exposed `jammingStrobes`), `rwr.ts` (Sky Guardian / APR-36 RWR wired truthfully via `samDefense.rwrState()` and `NavalGunSystem.activeRadarLockUids()` so SEAD/EMCON-suppressed, scooting, radar-destroyed, or passive-IR `SA-13` SAM batteries emit no false RF threat, `zsu-23-4` Gun Dish reports locks truthfully, all ground & airborne emitters obey 4/3-Earth radar horizon + terrain LOS, and `A-50`/`Tu-22M3`/`Tu-95`/`Ka-27PL` emit airborne search radar strobes), `wso.ts` (AI backseat WSO/RIO operating radar, TIALD/FLIR lasing with 81mm `Tucha` smoke obscuration & `"cut reheat"` IR launch callouts, ECM & chaff/flare, Moskva high-cover radar distraction awareness, with authentic hostile altitude brevity, daylight/weather/size/reheat/rear-window/optical-IR visual spotting, sensor-gated auto-ground designation with `+0.5 × sizeM[2]` target elevation offsets, passive-IR `SA-13` ALARM exclusion, and deduplicated player-only launch alerts), `awacs.ts` (`MAGIC 01` E-3A / `LOKI` GCI interactive BRAA, Picture, Declare, Vector Home, radar-equipped EMCON ambush alerts, dynamic surviving `activeGciSites` keeping `H-3` Stokksnes active, pyramid-accelerated 32 m terrain LOS, RCS range scaling, and `Tu-16K` barrage EW degradation), `radioChatter.ts` (ambient NATO theater radio strictly matched to live non-player airborne callsigns).
- **Sensors (`src/sim/sensors/`)**:
  - `seeker.ts` & `observe.ts`: Unified IR/radar/laser seeker state machine (`stepSeeker`, `observeHeat`, `observeRadar`, `observeFlare`, `observeChaff`) featuring **throttle-aware IRCCM** (`effectiveIrDecoyRejection` scaling flare discrimination up when targets leave afterburners lit and down on idle chops, preserving dry-cruise baselines) plus shared optical visibility scaling (`daylightVisualFactor`, `visualSizeFactor`).
- **Combat Hub (`src/sim/combat/`)**:
  - `engagement.ts` (orchestrator facade routing player & AI air targets through symmetric `SovietIads`—including Phase 2+ `A-50 Mainstay` look-down AWACS vectoring even without surviving ground EWRs—and `NatoIads` GCI/AWACS networks with `Tu-16K` barrage EW passed to both `NatoIads` and Blue AI fighters, unified SPO-15 Berioza counter-detection for Soviet and NATO interceptors, player `Lightning F.6` zero-RWR gating, AAA spot & Gun Dish lock sync, symmetric NATO & Soviet SAM salvos/impacts + ARM EMCON blink, player `BAe ALARM` passive-IR `SA-13` rejection & sustained `95 s` parachute loiter, `E-3A`/`P-3C`/`A-50` HVA retrograde, multi-point forward mountain avoidance for non-fighter tracks/evasion, crippled/radar-blind AI abort & RTB, midpoint missile ridge-impact collision guard, and WSO/RWR updates) + `engagementTypes.ts` (shared pure types/events including `samEvade`).
  - `combatGuidance.ts`: Proportional-navigation missile guidance (AAM, AShM, ARM with `BAe ALARM` emitter-dark parachute/glide loiter and adjacent-emitter re-acquisition, TV-AGM with `Tucha` smoke memory hold on `AGM-65D`) with clean truth-differentiated LOS rate and closing-velocity scaling, continuous analytical segment-vs-box impact detection (`segmentIntersectsBox`), forward-canted proximity fuzing & inter-tick CPA continuity (`checkMissileFuzeAgainstAirframe` against both AI targets and player damage boxes), and terminal shipboard AK-630 CIWS & PK-2 chaff evaluation.
  - `combatGuns.ts` & `gun.ts`: Player 20mm Vulcan / 30mm ADEN cannon and bomber defensive tail guns engaging opposing AI interceptors and player alike (with ECM tail-radar lock slowdown and AI part damage `byPlayer = false`).
  - `aiCrewCm.ts`: AI bomber/fighter/escort defensive countermeasure reaction queues (`stepAiCrews`) responding to both A/A missiles and incoming `samMissiles` (strictly honoring each aircraft's real 1986 RWR & dispenser fit via `aircraftHasRwr()` and night booster vs. coasting smoke plume scaling—e.g. Yak-38M, Lightning F.6, An-12/22, Mi-8, Ka-27PL, HH-3E carry no RWR).
  - `strike.ts`, `bombs.ts`, `groundTargets.ts`: Bomb bay doors, CCIP impact forecasting, ripple release, instant/delay fuzing, blast/fragmentation BDA, moving convoy/ship targets, uneven convoy halt friction (`haltedRemainingS`), 81mm `Tucha` smoke deployment (`canDeployTuchaSmoke`, `isTargetObscuredBySmoke`), and slow mobile SAM relocation (`scheduleMobileSamScoot`).
  - `samSite.ts`: Hostile ground & naval SAM batteries (`SA-10`, `SA-11`, `SA-6`, `SA-8`, passive-IR `SA-13`, `SA-N-6`, `SA-N-3`, `SA-N-4`, `SA-N-7`, `SA-N-1`) + friendly NATO `MIM-23B I-HAWK` / `Rapier FS.B2` defenses (`samOriginOf()` mast/vehicle height LOS origin preventing hillside self-occlusion, SARH & TVM seeker-to-target LOS plus TVM/command uplink-to-missile terrain LOS masking, midpoint ridge impact guard, `stepFriendlySams` with live decoy seduction, symmetric sector lockout & dish slew, milder high-cover magnet, ordnance saturation, cold-surprise, `Mk XII` IFF corridor hesitation `iffHesitating`, Rapier `onOpticalSpot` cueing, & `liveFriendlyThreatZones()`) featuring truth-differentiated PN guidance (`guideUTruth`/`Vc`), vertical cold-launch VLS ejection (`SA-10`/`SA-N-6`), midcourse lofting, daylight-scaled `command-eo` optical SHORAD backup, fire-and-forget passive-IR (`guidanceMode: 'ir'`) seeker & flare seduction, shoot-shoot 2-missile salvos gated by per-system WEZ (`evaluateSamWez`, tightened receding tail-chase on short-burn SHORAD) and channel/theater caps, realistic 1986 per-generation defect/failure rates (`ignition`, `guidance`, `fuze-dud`, `fuze-early`), active engagement sector dish lockout & physical slew (`sectorHalfDeg`, `dishSlewDegS`, high-cover magnet starving off-axis low-level shots), IADS cold-surprise reaction (`coldSurpriseS`), incoming-ordnance saturation, 1986 `Kremniy-2`/`Parol` IFF corridor hesitation (`iffHesitating`), slow post-salvo / near-miss mobile SAM shoot-and-scoot (`isSamScooting`), multi-target engagement across all live NATO aircraft (`alliedTargets`), SEAD EMCON radar suppression & reactive incoming-ARM EMCON blink (`suppressArea`, `stepArmBlink`, `rwrState`), and shared `avoidSamThreatRings()` detour routing used by both NATO and Soviet flights.
  - `navalRadar.ts`, `sovietIads.ts`, & `natoIads.ts`: Unified 1986 Soviet air-search radar (`VMF` warships, `PVO` `P-37 Bar Lock` / `P-18 Spoon Rest` / `30N6 Flap Lid` / airborne `A-50 Mainstay` `Shmel-M` with RCS/ECM scaling, `Army` `9S18 Snow Drift` / `1S91 Straight Flush`) + siloed 3-branch `SovietIads` AND symmetric NATO `NatoIads` (`AN/FPS-93A` `H-1` Rockville & `H-3` Stokksnes radomes with mast-height jammer LOS offset, `I-HAWK` PAR/CWAR, airborne `E-3A MAGIC 01` `AN/APY-1` look-down AWACS with symmetric RCS/ECM & `Tu-16K` EW scaling, `m163-vads`/`rapier` spot relays) with `Tu-16K` standoff barrage EW jamming, pyramid-accelerated 32 m `lineOfSight()` (and 200 m no-DEM fallback), rotating mechanical beams (`scanPeriodS`), 2-sweep low-level clutter correlation, high-cover scope fixation (`blockedBy: 'distracted'`, stronger on Soviet scopes than NATO), branch-stovepiped Soviet relay delays (`1.0 s` same-ship CIC, `0.8–1.5 s` PVO digital/clear-sky, `6–10 s` VMF/Army/cluttered manual plots, `32–36 s` cross-branch HQ voice), faster NATO NADGE/AWACS relay (`3.0–5.5 s`), delayed coarse AAA/optical spot vectors (`coarse: true`, `±1,600–2,200 m`), and live EWR/radome/AWACS node pruning (`pruneDeadNodes`).
  - `navalGuns.ts` & `navalSpecs.ts`: Historical 1986 Northern Fleet DP flak (`AK-130`, `AK-100`, `AK-726`), autocannons (`AK-725`, `AK-230`), `AK-630` 30mm rotary CIWS, Soviet `AZP-23` Shilka, and NATO `M163 VADS` 20mm SPAAG anti-air/anti-ordnance fire resolving 3D `shellVsJet` box hits, midpoint shell terrain impact checks, mountain-attenuated acoustic wake-ups, and multi-target proximity flak against **both NATO and Soviet aircraft** (`playerHits`, `aiHits`) while emitting throttled `AaaSpotReport` detections (`spottedContacts`) and truthful Gun Dish lock states (`activeRadarLockUids`), featuring 3D turret slew rate limits (`maxSlewDegS`), 2-pass supersonic ballistic lead, LOS crossing-rate tracking error (`computeCrossingRateDegS`, `trackRateDegS`), radar-vs-optical acquisition delay & LOS-loss lock decay, daylight/twilight optical range scaling, Sky Shadow ECM & visible-weather degradation, branch-filtered & NATO IADS cueing, and cold-surprise / Mach-1 acoustic arrival (`acousticWarningRangeM`) crew response times.
  - `damage.ts`, `airframeFx.ts`, `weaponDamage.ts`, & `limpFlight.ts`: 3D body-frame fragmentation/blast damage, `AirframeFx` (wing lift loss, roll/pitch/yaw authority, hydraulic rate, asymmetric wing drag yaw `dragLeftM2`/`dragRightM2`, per-engine thrust fraction with `< 55%` reheat cutoff & `0 N` dead-engine thrust, fuel leaks, avionics), `evaluateWeaponDamage()` / `aiWeaponAvailability()` disabling hit wing pylons/rails, jamming bomb bays (`BAY JAM`), knocking out cannon (`GUN INOP`), and cutting weapon/radar buses (`WPN BUS`), plus deterministic ring-capped exterior `SurfaceDamageMark` telemetry (`marks`, max 96).
  - `fighterAi.ts`, `wingman.ts`, `aiTraffic.ts`, `groundWar.ts`: Per-aircraft 1986 interceptor/escort specifications carrying explicit `aircraftId` (`F-15C` `AN/APG-63`, `Tornado F.3` `AI.24`, `F-4J` `AN/AWG-10`, `Sea Harrier` `Blue Fox`, `Lightning F.6` `AI.23B`, `MiG-31` `Zaslon`, `Su-27S` `N001`/`OEPS-27`, `MiG-29` `N019`/`OLS-29`, `MiG-23MLD` `Sapfir-23`/`TP-23M`, `Yak-38M`) featuring multi-point forward mountain look-ahead (`1.5..9.0 s`) + `nextGnd + 65 m` AGL clearance floor, multi-target sensor-gated acquisition (`selectFighterTarget`: GCI, onboard radar with `<350 m AGL` multipath fade `lowAltMultipathDb`, `Tu-16K` barrage EW jamming, passive IRST with downward nose-radome mask `minElDeg` & look-down thermal clutter, unified RWR gating, pyramid-accelerated 32 m `lineOfSight()` checks, and `evaluateFighterVisual` with fuselage `bellyBlindDeg`, `rearBlindHalfAngleDeg`, `lookDownCamoFactor`, crew-count visual dwell `visualDwellS`, daylight/size scaling, sunlit high-alt contrails, and sun-glare blind cone), pair `"clear my six"` ally-defense priority (`threateningAlly`), coarse AAA corridor search (`coarseSearchActive` overriding Lazur EMCON without pinpoint lock until own-sensor pickup), proactive SAM threat-ring avoidance (`avoidSamThreatRings`) + active SAM & CW SARH missile beam/dive evasion, live airframe & weapon battle-damage degradation (`airframeFx`, `weaponAvail`), dynamic kinematic WEZ & Pk shot discipline, sensor-gated AI wingman route/attack/TFR-dash/SAM-avoidance/flare-defense director (`detectBanditSensor` using pyramid-accelerated 32 m LOS), living campaign airspace generator, and ground battle zones.
  - `strikePackage.ts`: Pure-sim **Coordinated Multi-Flight Strike Package & TOT Director** (`StrikePackageDirector`).

### `src/campaign/` — Dynamic Campaign Hub (*Operation Northern Watch*)
Re-exported cleanly through the barrel `src/campaign/engine.ts`:
- `types.ts`: Campaign state schema, persistent unit/fleet/front/airhead/depot interfaces, Iceland invasion routes (`NORTH_ROUTE`, `SOUTH_ROUTE`), Soviet air inventory types.
- `oob.ts` & `state.ts`: Initial 1986 NATO & Soviet Northern Fleet Order of Battle, continuous campaign clock (`14 MAY 1986 06:00Z`), airhead staging (`seized → supplying → fighter-ops → cratered`), amphibious offload waves, NATO Air Superiority index (with persistent `+4%/A-50` AEW kill bonus), shared `computeFrontAdvanceRate()` formula, and persistent accounting (including squadron `maintenanceQueue` & `a-50` backfill).
- `capZones.ts`: Western NATO SAM belts and progressive Soviet CAP ring geometry (shared single source of truth between the 2D tactical map, briefing threat warnings, and 3D AI spawns).
- `missions.ts`: Dynamic mission tasking board (`RECON`, `ANTI-SHIP`, `AIRFIELD-STRIKE`, `SEAD`, `GROUND-ATTACK`, `EVACUATION`) with `primaryTarget` + live `secondaryTarget` assignments (`selectSecondaryMissionTarget`), and 3D world target spawner (`spawnCampaignWorldTargets`, preserving persisted ship & ground damage).
- `packages.ts`: **Pluggable Scenario Package Doctrine & ATO Package Builder** assigning role-specific `primaryTarget` and `secondaryTarget` objectives to every package flight (`SEAD`, `ESCORT`, `STRIKE`, `RECON`) (see Section 3 below).
- `forecast.ts`: Pure **Strategic Situation Forecast & Squadron Readiness** engine (`buildStrategicForecast`) calculating frontline advance ETAs to Reykjavík vs. NATO Marine Relief ETA (`losing` / `race` / `safe`), chronologically sorted theater clocks, ranked SACLANT priorities, HAS maintenance timers, and low-ordnance depot warnings.
- `turnResolver.ts`: Post-sortie strategic resolution—persistent ship/ground kills & partial damage, burning withdrawing capital ships, Soviet airframe attrition, Keflavík ordnance depot deductions & 12h resupply, battle-damage HAS maintenance queue (6h repair), real AI wingman kill/MIA tracking, airfield cratering & engineer repair timers, ground front advance, NATO Marine relief ETA, optional 3-hour squadron stand-down (`advanceCampaignStandDown`), and victory/defeat evaluation.
- `fuelPlan.ts`, `atmospherePlan.ts`, `narrative.ts`, `saves.ts`, `presets.ts`, `theater.ts`: Unrefueled fuel/range calculator (with `customStores` support and `evaluateWaypointFuelProfile()`), theater battle-atmosphere planner, intelligence briefings, browser + disk `.json` save manager, and developer stage-jump presets.

### `src/mission/` — Sortie Planning, Loadout Physics, Telemetry & Tacview Tape
- `mission.ts`, `realism.ts`, `routePlan.ts`, `waypoints.ts`, `landing.ts`: Quick-start/campaign choice parsing, realism presets, interactive route waypoint builder & leg summarizer, live steerpoint resolution (including cycleable `2ND` Secondary Target steerpoints via `W`), and friendly/hostile airfield recovery detection.
- `loadoutBuilder.ts`: Pure per-station Loadout Maker compatibility, geometry-based L/R mirror station matching (`findMirrorStation`), and live flight-model performance evaluator (`evaluateLoadoutPerformance`: gross weight, internal vs. external drag, TSR-2 `+2,200 kg` empty-bay aux fuel tank, 11 km dry supercruise & reheat max dash Mach, lateral CG imbalance warning, and Keflavík `OrdnanceDepot` stock shortfalls).
- `routeThreat.ts`: Pure leg-vs-SAM/CAP intersection analyzer (`analyzeRouteLegThreats`), 1-click `autoFlankRouteAroundThreats()` SAM dogleg bypass router, and `sampleRouteElevationProfile()` vertical terrain/clearance/SAM sampler.
- `fogOfWar.ts`: Pure 3-tier 1986 NATO Fog-of-War & Sensor Picture Tracker (`FogOfWarTracker`, `isPointInRadarCone`)—computes live sensor bubbles, explored flight corridor stamps, RWR emitter detections inside fog, and fading Last-Known-Position (LKP) contact ghosts; in live `authoritativeSensors` mode relies strictly on player radar/RWR/daylight LOS visual + `NatoIads`/`AwacsController` (`iadsAirIds`) + LOS-gated friendly air-to-air visual spots (zero X-ray ground reveals), using curved-Earth `lineOfSight()`.
- `debrief.ts`: `SortieLog` KPI aggregator, landing sink-rate grader (`GREASER` / `GOOD` / `FIRM` / `HARD`), and chronological event timeline.
- `tacviewTape.ts`: Pure 1 Hz sortie telemetry recorder (`TacviewRecorder`, memory-bounded via automatic thinning) and 60 fps interpolated playback sampler (`sampleTapeAt`).

### `src/render/` — Calibrated PBR Three.js Engine & VFX
- **Materials, Lighting & Post-FX**:
  - `pbrTextures.ts`: Shared procedural `DataTexture` bump/roughness maps (riveted aircraft skin, welded naval hull steel, rolled armour, cockpit crinkle-coat enamel, brushed metal).
  - `sunShadow.ts`: 2048/4096 directional shadow maps clamped to GPU `maxTextureSize`.
  - `postfx.ts`: ACES Filmic tone mapping, selective HDR bloom, and screen-space optical sun corona / anamorphic streak / lens ghost ring (occluded cleanly by cockpit frames).
- **Environment & Living Airbases**:
  - `sky.ts` (Rayleigh/Mie sky, Arctic cirrus filaments, anti-solar Belt of Venus twilight band), `ocean.ts` / `oceanFft.ts` (FFT wave simulation with backlit emerald subsurface scattering & HDR glitter), `weatherRig.ts` / `cloudShader.ts` / `cloudVolumes.ts` (half-res raymarched volumetric clouds + 3×3 depth-aware denoiser), `rain.ts`.
  - `airfield.ts` & `runwayLights.ts`: Conformal PBR asphalt/concrete/gravel runways with wet-weather puddles, PAPI glideslope bars, and **ALSF-2 sequenced "running rabbit" approach strobes** (2 Hz shader pulse on paved runways ≥ 1,600 m).
  - `keflavikBase.ts` & `airfieldField.ts`: Living 1986 NAS Keflavík (`BIKF`) with 6 NATO Hardened Aircraft Shelters (HAS), parked 1986 QRA/patrol aircraft (`F-15C`, `F-4J`, `Lightning F.6`, `P-3C`, `E-3A`, `HH-3E`), rotating ASR-8 ATC surveillance radar + obstruction beacons, Oshkosh P-19 crash tenders with flashing lightbars, JP-4 fuel bowsers, and 2 live ambient NATO pattern traffic aircraft.
- **Combat, Models & Cockpits**:
  - `aircraftModel.ts`, `hull.ts`, & `damageDecals.ts`: GLB/procedural airframe rig (`buildAircraftModel`), articulated flight control surfaces, reheat plumes, nav lights, and **conformal exterior battle-damage decals** (`AircraftDamageDecals`) projecting procedural PBR `<canvas>` bullet holes, autocannon punctures, shrapnel clusters, and soot blast scorches onto opaque exterior hull/wing/control meshes via Three.js `DecalGeometry` (strictly excluding canopy glass).
  - `models/` (`aircraftMeshes.ts`, `f4jMesh.ts`, `shipMeshes.ts`, `groundMeshes.ts`): Calibrated PBR procedural meshes, including spinning shipboard Top Pair/Top Steer radar dishes.
  - `volumetricPuffs.ts`: Instanced camera-aligned volumetric pyroclastic & smoke quads (`VolumetricPuffPool`) with 3-octave cauliflower fBM, finite-difference 3D sun normals, backlit silver-lining scattering, soft waterline/camera-near fades, and physical black-body cooling inside dark soot shells, paired with velocity-stretched ballistic spark streaks (`SparkStreakPool`).
  - `missileTrail.ts`: Continuous camera-aligned triangle-strip missile smoke ribbons (`MissileTrailSystem`) with turbulent fBM edges, 3D sun lighting, backlit scattering, and warm rocket-throat scatter (eliminating point-sprite beads).
  - `explosionFx.ts`: Dual-shell GLSL rocket motor & AI afterburner plumes with pulsing Mach shock diamonds, brief Wilson condensation shock-rings, 3-slot dynamic blast `PointLight` pool, preset-driven documentary detonations (`airburst`, `aircraftKill`, `groundBlast`, `waterSplash`, `shipCookoff`), and 3D tumbling airframe crash debris.
  - `combatView.ts`: Continuous ribbon missile trails, instanced volumetric smoke/pyroclastic pools, volumetric AI/wingman Mach-diamond afterburners, 4-point diffraction star-glint flares, chaff, tracers, VLS cold-launch ejection puffs + delayed SAM booster ignition, launch smoke plumes, air/surface SAM detonations (`samLaunch`, `natoSamLaunch`, `samHit`, `natoSamHit`, `samMiss`), and AI aircraft rendering.
  - `strikeView.ts`: Dual-layer HDR glowing naval tracers (emerald-gold AK-630 CIWS, amber autocannon, fiery 100/130 mm DP shells), deck muzzle flashes, low-altitude sea-impact shell splashes, unified documentary bomb/ship explosions via `ExplosionManager`, crippled ship damage list/draft, 52-second progressive capsizing & sinking animation with boiler steam and magazine cook-offs, scooting mobile SAM pose/dust sync (halting road dust on stopped convoy vehicles), and billowing 81mm `Tucha` aerosol smoke clouds.
  - `cockpit/` (`cockpitView.ts`, `tsr2Cockpit.ts`, `f4jCockpit.ts`, `headUp.ts`, `mfd.ts`, `instruments.ts`, `panel.ts`): Dedicated near-plane 1986 **BAC TSR.2 GR.4** 3D cockpit painted in matte Dark Admiralty Grey (`BS381C 632`) + Matte Black (`RAL 9005`) bezels with slimmed windscreen posts, **3 deep-recessed 1:1 square curved CRTs** (Left 5×5" Mono Green auto-switching `A-A Radar / TFR Profile` with dynamic per-aircraft radar titles & `Tu-16K` `JAM` EW strobes, Center 6×6" 4-Color Vector `Unified Tactical Map + Marconi RWR`, Right 5×5" Mono Green `WSO TIALD FLIR + Live Stores/MER Strip`), 3-dial mechanical standby row, Olympus 22R vertical engine/fuel LED bar (`BINGO FUEL`), backlit 8-tile CWP, ~10 front-panel clickable controls (`Master Arm`, 3-way `NAV / A-A / A-G` Master Mode, `Gear`, `Blown Flaps + BLC`, `Internal Bay AUTO/OPEN`, `TFR 100/200/500/1000 FT`, `HUD FLIR`, `DAY/NIGHT-NVIS`, `Stores Jettison`, `Halon Fire Extinguisher`, plus `Cue WSO`), optional 1:1 green phosphor **HUD FLIR** terrain contour overlay, CRT battle-damage static flicker, helmeted rear-seat AI Navigator/WSO silhouette with rear CRT bounce glow, and directional aft-sweeping 3D canopy rain streaks.

### `src/ui/` — Briefing, Loadout Hangar, HUD, Comms, Audio & Debrief Replay
- `missionScreen.ts`, `missionBriefing.ts`, `theaterMap.ts`: Command screen (with live **Strategic Situation Forecast**, Frontline-vs-Relief Race, chronological theater clocks, Squadron Roster & HAS Maintenance drawer, `Stand Down +3h`, and **PRI/2ND** tasking cards), live OOB drawer, interactive drag-and-drop waypoint/fuel/TOT tactical chart with crimson SAM-exposed leg highlights, **`⚡ Auto-Flank SAMs`** 1-click bypass, **`+ Add 2nd Target`** route insertion, **Coordinated ATO Strike Package** table displaying Primary & Secondary targets for every flight, and **movable/zoomable Tactical Theater Maps** (Command Screen, Mission Briefing, and In-Flight `Shift+M`) featuring amber `2ND TGT` markers, click-drag pan, cursor-anchored wheel/keyboard zoom (down to 60 km tactical scale), `Follow Jet` tracking, live cursor BRAA-from-jet telemetry, and 3-tier **Fog of War** (offscreen composited mask, rotating player radar cone, NATO GCI/AWACS coverage rims, explored flight corridor, RWR emitter bearing strobes, and fading LKP ghosts).
- `loadoutMaker.ts`: Single authoritative Interactive Per-Station Visual Loadout Maker ("Ordnance Hangar") for campaign sorties, embedded directly inside Mission Briefing (Command Screen auto-selects the mission's recommended preset without duplicating the picker)—clickable top-down aircraft planform with `6× MAV-D` MER badges, L/R symmetry mirror toggle (mirroring both weapon and rack count), F-111 MER/TER rack quantity selector (`1× · 2× · 3× TER · 4× MER · 6× MER`), station weapon picker with Keflavík depot stock counters, and live Gross Weight / External Drag / Dry Supercruise / Bay Aux Fuel KPI strip.
- `routeProfileCanvas.ts`: Vertical Terrain, Planned Altitude, SAM Exposure & Fuel-Per-Waypoint profile strip rendered live beneath the 2D tactical briefing chart with 12% Bingo reserve line and `< 450 ft` low-clearance terrain warnings.
- `hud.ts`, `weaponHud.ts`, `cameraBar.ts`, `wsoMenu.ts`, `cockpitFx.ts`: Flight/weapon HUDs (including the top-center Falcon-style **TOT & SEAD Window Strip**), clickable camera bar, `Tab` radio menu (WSO/RIO, Wingman, `Tab → 0` AWACS/GCI), G-LOC/damage vignette.
- `debriefModal.ts` & `tacviewReplay.ts`: Post-sortie KPI & campaign intelligence modal with embedded interactive **Tacview 2D Tactical Replay** (1×–16× playback, zoom/pan, Follow Jet, SAM rings, scrubbable altitude/speed profile, clickable timeline jump).
- `sound.ts` & `crewComms.ts`: Zero-asset procedural Web Audio soundscape (with distinct ICS mic-click vs. UHF open/close PTT squelch) and 4-channel nationality-matched cockpit radio/voice system (`ICS` WSO/RIO, `UHF` Flight & Package, `AWACS` MAGIC 01/LOKI, `ATC` Tower/Approach/SAM) with strict BCP-47 national accent pools (`en-GB` RAF, `en-US` USAF/USN/USMC/NAS Keflavík, `en-IE`/`en-GB` Icelandic regional towers, plus extensible `en-AU`/`en-CA` expansion-pack pools), service badges, universal `polishRadioSpeech()` TTS normalizer, Chrome/Safari speech-stall watchdog, duplicate/squelch throttling, pause/restart cleanup, and Voice Traffic filtering (`Essential` / `All` / `Mute`).

### `src/app/` & `src/main.ts` — App Orchestration
- `preFlightFlow.ts`: Handles Mission Setup → Command Map → Interactive Briefing flow, returning finalized waypoints and any custom per-station `LoadoutSpec` to `main.ts`.
- `worldSetup.ts`: Loads streamed Iceland tiles (`world/`) or built-in Keflavík DEM + airfields.
- `bomberCommands.ts`: Handles all bomber, TFR, Blue Vixen radar, Sky Shadow ECM, WSO orders, and unrefueled IP/RTB autopilot-skip commands.
- `inputDispatcher.ts`: Unified keyboard & HOTAS/gamepad event router across cameras, targeting, weapons, countermeasures, sensors, and flight systems.
- `combatEventRouter.ts`: Typed router turning `CombatEvent`s into audio, HUD flashes, crew comms, `SortieLog` entries, and `TacviewRecorder` flashes—filtering AI-vs-AI missile launches/misses/kills and distinguishing bomber defensive tail guns (`isTailGun: true`) from fighter forward nose cannons (`isTailGun: false`).
- `debriefCollector.ts`: Computes persistent `SortieReport` kills, crippled ship/ground partial damage, airframe battle-damage percentage (`computeAirframeDamagePct`), AI wingman kills/survival, secondary target BDA focus, Keflavík ordnance expenditure, and recovery status.
- `cameraSubjects.ts` & `cameraBarController.ts`: External camera target cycling and camera bar bindings.
- `main.ts`: Top-level composition root wiring `Simulation`, `Engagement`, `StrikePackageDirector`, `WingmanDirector`, `AwacsController`, `CrashSequence`, `TacviewRecorder`, Three.js scenes, and the fixed-timestep (`SIM_DT`) loop.

### AI-Assisted Development Infrastructure
- `AGENTS.md`: Always-on workspace rules enforcing `ARCHITECTURE.md` sync, pure-sim invariants, and verification commands.
- `DECISIONS.md`: Architectural & Historical Decision Records (ADR-001 through ADR-008) explaining *why* core design & historical choices exist so they are never accidentally reverted.
- `Aircraftmodel.md`: Complete aircraft engineering, `aircraft.json` schema, 6-DOF flight/propulsion/inertia/store-drag equations, GLB fitting (`fitHull`), and live weight/fuel modeling reference for developers adding new aircraft.
- `.agents/skills/`: Auto-discovered project skills (`add-aircraft`, `add-expansion-pack`, `visual-qa`) providing repeatable step-by-step checklists.
- `tools/visual-qa.mjs`: Automated headless Chromium screenshot suite (`npm run visual-qa`) capturing `shots/visual-qa/*.png` and failing on any WebGL/console error so rendering and UI changes can be visually inspected directly.

---

## 3. How Coordinated Strike Packages & TOT Work

The Falcon 4.0–style package system is split cleanly across two layers so `src/sim/` stays pure and future SF2 expansion packs plug in without touching core code:

1. **Planning Layer (`src/campaign/packages.ts`)**:
   - Every campaign scenario selects a `ScenarioPackageDoctrine` specifying which aircraft, loadouts, callsigns, altitudes, cruise speeds, and TOT offsets fill `strike`, `sead`, `escort`, and `recon`.
   - `OPERATION_NORTHERN_WATCH_DOCTRINE` (`iceland-1986-raf`) uses Britain's emergency Iceland deployment:
     - **SEAD (`BANSHEE 1-2`)**: 2× **RAF TSR-2** (`sead-alarm`), `totOffsetS: -75` (`-55` on IP starts).
     - **Escort (`SWORD 1-2`)**: 2× **RAF BAC Lightning F.6** (`aim-9l`), `totOffsetS: -45` (`-35` on IP starts), 22,000 ft high cover.
     - **Strike (`VULCAN 1-2`)**: Player **RAF TSR-2** flight at `totOffsetS: 0`.
   - `buildStrikePackage()` computes a realistic `strikeTotS` from the player's actual planned route length (or IP start distance). Editing waypoints in `missionBriefing.ts` calls `recomputePackageTot()` live.
2. **Execution Layer (`src/sim/combat/strikePackage.ts` + `src/sim/combat/samSite.ts` + `src/sim/combat/aiTraffic.ts`)**:
   - At sortie start, `main.ts` converts `StrikePackagePlan` into:
     - Live 3D support flights via `buildCampaignAirTraffic({ packageFlights })` (spawning real 3D TSR-2 SEAD and Lightning F.6 Escort aircraft).
     - A pure `StrikePackageDirector` stepped every `SIM_DT`.
   - Ahead of Strike TOT:
     - `SWORD 1` checks in at high cover and actively bounces Soviet interceptors.
     - `BANSHEE 1` pushes IP, then calls **`MAGNUM!`**—triggering `eng.samDefense.suppressArea(targetX, targetY, 58_000, simTime, 115, eng.strike.ground)`.
     - All hostile SAM batteries and warship fire-control radars inside 58 km drop into **115-second defensive EMCON shutdown** (breaking active locks & SARH missile guidance), and 1 emitting land SAM radar/TEL takes a deterministic ALARM direct hit (producing a 3D explosion & Tacview flash).
     - At 20 s remaining, `BANSHEE 1` calls Winchester ALARM and warns that Soviet radars are coming back hot.
   - `weaponHud.ts` renders the live top-center TOT strip (`PKG # · TOT -MM:SS · REQ NNN KT [ON TIME / EARLY / LATE / SEAD WINDOW OPEN] · BANSHEE 1-2: SAMs SUPPRESSED Ns`).

---

## 4. Extending the Sim for Future SF2 Expansion Packs

### A. Registering a New Expansion-Pack Strike Package Doctrine
When adding a licensed third-party SF2 expansion pack (e.g. Central Europe, Falklands, Norway, Vietnam), register its package doctrine at startup—zero changes to `packages.ts` or `strikePackage.ts` are required:

```ts
import { registerPackageDoctrine } from './campaign/engine';

registerPackageDoctrine({
  packId: 'sf2-europe-1986-raf',
  packName: 'SF2 Central Europe 1986',
  factionName: 'RAF Germany / NATO 2ATAF',
  description: 'Tornado GR.1 strike paired with F-4G Wild Weasel SEAD and F-15C sweep.',
  roles: {
    strike: {
      aircraftId: 'tornado-gr1',
      aircraftLabel: 'Panavia Tornado GR.1',
      loadoutId: 'strike-lgb',
      loadoutLabel: 'JP233 / Paveway II',
      callsignPrefix: 'TORNADO',
      cruiseKt: 490,
      cruiseAltFt: 250,
      totOffsetS: 0,
      aircraftCount: 2,
    },
    sead: {
      aircraftId: 'f-4g',
      aircraftLabel: 'F-4G Wild Weasel',
      loadoutId: 'sead-harm',
      loadoutLabel: '4× AGM-88 HARM',
      callsignPrefix: 'WEASEL',
      cruiseKt: 470,
      cruiseAltFt: 1000,
      totOffsetS: -90,
      aircraftCount: 2,
    },
    escort: {
      aircraftId: 'f-15c',
      aircraftLabel: 'F-15C Eagle',
      loadoutId: 'bvr-cap',
      loadoutLabel: '4× AIM-7M + 4× AIM-9M',
      callsignPrefix: 'EAGLE',
      cruiseKt: 480,
      cruiseAltFt: 25_000,
      totOffsetS: -60,
      aircraftCount: 2,
    },
  },
});
```

Then pass `{ packId: 'sf2-europe-1986-raf' }` into `buildStrikePackage(...)`.

### B. Adding a New Aircraft (Licensed Asset or Procedural)
1. Create `content/aircraft/<id>/aircraft.json` conforming to `content/schemas/aircraft.schema.json` (include authentic `countermeasures` dispensers or omit them if the historical airframe carried none).
2. Optionally drop a licensed GLB model into `content/aircraft/<id>/` and wire its URL in `src/data/aircraft.ts`, or add a PBR procedural fallback in `src/render/models/aircraftMeshes.ts`.
3. If player-flyable, add an entry to `AIRCRAFT_CHOICES` in `src/mission/mission.ts`, add cockpit geometry/offsets in `src/render/cockpit/`, and configure WSO/RIO profile in `src/sim/avionics/wso.ts`.

### C. Adding a New Weapon or Ground/Naval Unit
- **Weapons**: Add `content/weapons/<id>/weapon.json` (validated against `content/schemas/weapon.schema.json`), register in `src/data/weapons.ts`, and reference its ID in aircraft loadouts.
- **Ships / SAMs / Ground Units**: Add the unit to `content/ground/targets.json`, add a PBR procedural mesh in `src/render/models/shipMeshes.ts` or `groundMeshes.ts`, and (if armed) add SAM parameters to `SAM_CATALOG` in `src/sim/combat/samSite.ts` and gun/CIWS suites to `src/sim/combat/navalGuns.ts` + `navalSpecs.ts`.

---

## 5. Development, Testing & Packaging Workflow

```bash
npm install               # install dependencies
npm run dev               # local Vite dev server
npm run check             # fast verification: tsc --noEmit && vitest run
npm run ship              # full pre-release verification + production build + Play-SF2-Modern.html pack
npm run visual-qa         # capture headless Chromium visual-QA PNG matrix into shots/visual-qa/
npm run play              # production Vite build + standalone Play-SF2-Modern.html pack
```

### Key Verification Suites
- `tests/architecture.test.ts` — Enforces 100% pure determinism across `src/sim/`, layer boundaries across `src/campaign/` & `src/mission/`, `content/` referential integrity (aircraft, weapons, countermeasures, package doctrines), and preserved TSR-2 specs.
- `tests/rudder.test.ts` — Right pedal turns the nose right (and left, left) in flight with assist on and off, on the take-off roll, and on every aircraft in the library (helicopters included).
- `tests/engine-altitude.test.ts` — Intake and thrust against height and Mach, the TSR-2 drag guard rails (dry supercruise at about Mach 1.2 to 1.3 and no faster, reheat to Mach 2.3, ADR-008), and the temperature limit (rates, latch, warning wording, a full flight into the limit and out again).
- `tests/headlessSortieE2e.test.ts` — Full headless campaign sortie simulation in Node (`< 250 ms`): 6-DOF TSR-2 flight, RAF TSR-2 SEAD + Lightning F.6 package execution, ALARM `MAGNUM` SAM suppression, naval kill, Tacview tape recording/playback, and `resolveCampaignTurn()`.
- `tests/strikePackages.test.ts` — Validates RAF Iceland 1986 package composition, pluggable SF2 expansion-pack doctrines, AI ALARM `MAGNUM` execution, and SAM EMCON suppression.
- `tests/tacviewAndAtmosphere.test.ts` — Validates Tacview 1 Hz recording & interpolation, ALSF-2 approach strobes, living NAS Keflavík scenery/traffic, and naval CIWS/sinking VFX.
- `tests/fighterAndNatoDetection.test.ts` — Validates 200 ft TSR-2 under-flying MiG-29 unspotted (radar `elFovDeg`/multipath, IRST `minElDeg`, cockpit `bellyBlindDeg` + look-down camouflage shrinkage), per-aircraft `F-15C` `AN/APG-63` vs `Lightning F.6` `AI.23B Airpass` look-down radar contrast, `ZSU-23-4` Shilka spot -> coarse delayed vector corridor search, and symmetric `NatoIads` + NATO `I-HAWK`/`Rapier` SAM realism (`sectorHalfDeg`, high-cover distraction, cold-surprise, `Mk XII` IFF hesitation) + Blue sensor-gated targeting.
- `tests/spottingAndCombatAiRealism.test.ts` — Validates daylight/twilight/size/contrail/sun-glare visual limits (`fighterAi`, optical AAA), sensor-gated `WingmanDirector` & `WsoDirector` (no Lazur EMCON ESP or rear-window ESP), `aircraftHasRwr()` & night plume scaling, bomber tail gunners vs AI interceptors + ECM slowdown, `E-3A` retrograde, damaged bomber / radar-blind BVR RTB, pair `"clear my six"` ally defense, passive-IR `SA-13` zero RWR & flare seduction, `Tu-16K` barrage EW vs `NatoIads`, airborne `A-50 Mainstay` relay, and `BAe ALARM` EMCON blink/loiter/re-acquire.
- `tests/packARealism.test.ts` — Validates Pack A sensor/radar consistency: `SA-13` excluded from `RwrSystem` & AI SEAD `BAe ALARM` hard-kill, `ZSU-23-4` truthful `activeRadarLockUids`, airborne `A-50`/`Tu-22M3` RWR strobes, Phase 2+ `A-50 Mainstay` campaign spawning & inventory backfill, per-aircraft player `AirborneRadar` profiles (`Blue Vixen` vs `AN/AWG-10` vs `AI.23B Airpass`) + `Tu-16K` barrage EW jamming, `AwacsController` surviving `activeGciSites`/RCS/EW scaling, `FogOfWarTracker` `authoritativeSensors` mode blocking X-ray/cone cheats, and **SPO-15 Berioza** counter-detection rewarding EMCON `radar OFF`.
- `tests/terrainMaskingAndBugfixes.test.ts` — Validates fine mountain ridge (`300 m`) terrain LOS masking across `navalRadar` (LOS & fallback), `fighterAi`, `awacs`, `natoIads`, `sovietIads` (`A-50`), `navalGuns`, `samSite` (acquisition + SARH/TVM seeker LOS + TVM/command uplink LOS), and `FogOfWarTracker`, sloped-hillside non-self-occlusion, fast-projectile midpoint ridge collision checks, AI fighter & non-fighter multi-point mountain avoidance (`1,200 m` wall), mountain-attenuated AAA acoustics, `BAe ALARM` parachute loiter, real 3D `H-3` Stokksnes radome & `E-3A` EW scaling, `A-50 Mainstay` GCI without EWRs + HVA retrograde + RCS/ECM scaling + campaign debrief bonus, `Lightning F.6` clamped `40 NM` `AI.23B` & player/AI zero RWR, `BAe ALARM` rejecting passive-IR `SA-13`, `Tu-16K` MFD `jammingStrobes`, and Blue AI EW attenuation.
- `tests/loadoutMakerAndPlanner.test.ts` — Validates interactive Loadout Maker station compatibility, L/R mirror pairing, TSR-2 internal-bay zero-drag supercruise vs. external drag penalty, CG & depot shortfall alerts, custom-store fuel profiles, leg-vs-SAM intersections, Auto-Flank routing, and vertical terrain clearance sampling.
- `tests/fogOfWarAndMap.test.ts` — Validates radar cone azimuth/range gating, 3-tier Fog of War (`live` / `explored` / `fog`), fading LKP contact ghosts, RWR/AWACS detection inside fog, and TheaterMap pan/zoom/center viewport clamping.
- `tests/appControllers.test.ts` — Unit tests for `src/app/` orchestration controllers.
- `tests/campaign.test.ts` & `tests/campaignAccounting.test.ts` — End-to-end dynamic campaign state machine, OOB persistence, airhead staging, and ordnance depot accounting.
- `tests/forecastAndFlightTargets.test.ts` — Validates Strategic Situation Forecast (`buildStrategicForecast`, Frontline-vs-Relief race, `computeFrontAdvanceRate` parity), per-mission and per-flight (`SEAD`, `ESCORT`, `STRIKE`) Primary & Secondary target assignments, `2ND` steerpoint cycling, HAS battle-damage maintenance queue, real wingman credit, ground partial damage persistence, and `advanceCampaignStandDown()`.
- `tests/crashPhysics.test.ts`, `tests/renderQuality.test.ts`, `tests/sovietCountermeasures.test.ts`, `tests/missileAndAiRealism.test.ts`, `tests/damageModelAndDecals.test.ts`, `tests/samBehaviorRealism.test.ts`, `tests/packCAndIrccm.test.ts` — Physics crash sequences, PBR & volumetric VFX rendering checks, 1986 Soviet countermeasure historical accuracy, swept AA missile fuzing / multi-target AI shot discipline, player/AI wing/engine/weapon damage + 3D AAA/explosion routing + conformal exterior decal projection, SAM PN guidance / VLS cold-launch / salvo & defect rates / multi-target NATO & Soviet SAM avoidance & evasion / truthful EMCON RWR coupling, and Pack C ground convoy friction / 81mm `Tucha` smoke / slow SAM shoot-and-scoot + throttle-aware IRCCM.

### Recommended Next Milestones
- **Finish `src/main.ts` Decomposition**: Extract the per-frame simulation/render loop (`src/app/frameLoop.ts`) to keep `main.ts` under ~500 lines (`bomberCommands.ts` and `inputDispatcher.ts` are now extracted).
- **Cockpit HSD Tactical MFD Page**: Add an HSD page to `src/render/cockpit/mfd.ts` overlaying briefing waypoints, live SAM rings, AWACS picture, and coordinated package flights.
- **Spatial 3D Audio & Storm Lightning**: Add stereo 3D panning + Doppler flybys in `src/ui/sound.ts` and dynamic sheet/fork lightning + distance-delayed thunder in `src/render/weatherRig.ts`.
- **Scenario Pack Manifest Loader**: Formalize a `content/packs/<pack-id>/pack.json` manifest loader bundling a theater's `ScenarioPackageDoctrine`, airfields, campaign OOB, and aircraft roster for plug-and-play SF2 expansion packs.
