# Aircraft Model & Flight Physics Reference (`Aircraftmodel.md`)

This guide documents **exactly how aircraft are defined, validated, simulated, loaded with weapons, and rendered** in **Full Reheat**, so developers and expansion-pack authors can add new flyable or AI aircraft cleanly with zero guesswork. For quick usage examples and AI skill prompts, see [`FAQ.md`](FAQ.md) and [`.agents/skills/add-aircraft/SKILL.md`](.agents/skills/add-aircraft/SKILL.md).

---

## 1. Units, Coordinate Systems & Sign Conventions

All fields in `content/aircraft/<id>/aircraft.json` use **SI units** (`m`, `kg`, `N`, `s`, `rad`) unless a field name explicitly specifies otherwise (`Deg`, `Kias`, `Ft`, `Minutes`, `K`, `Nm`).

| Frame | +X | +Y | +Z | Origin |
| --- | --- | --- | --- | --- |
| **Aircraft Body (`src/sim/`, `aircraft.json`)** | Forward (nose) | Right (starboard wing) | Down (belly) | Clean aircraft CG |
| **Simulation World (`src/sim/`, `src/campaign/`)** | East | North | Up | Sea level at Keflavík |
| **Three.js Render / Model (`src/render/`)** | Right (starboard) | Up | Aft (`-Z` = forward) | Clean aircraft CG |

### Control Surface Sign Conventions
- **Elevator (`+`)**: Trailing edge **down** → **nose-down** pitching moment (`cmDeltaEPerRad` is negative).
- **Aileron (`+`)**: Right aileron up / left down → **roll right** (`clDeltaAPerRad` is positive).
- **Rudder (`+`)**: Trailing edge **left** → **nose-left** yawing moment (`cnDeltaRPerRad` is negative).

---

## 2. Modular File Layout & Automatic Validation

Every aircraft lives in its own modular folder under `content/aircraft/<id>/` (mirrored by `mods/<mod>/aircraft/<id>/`), inspired by *Strike Fighters 2*:

```
content/aircraft/<id>/
├── aircraft.json          # Required — role, modules, mass, aero, propulsion, gear, assist, limits, visual, provenance
├── avionics.json          # Required — hasRwr, hasTfr, EW/relay, crew, gun, unified radar (+ player block), irst, backseat
├── loadouts.json          # Optional — hardpoint stations[] and loadouts[] (required for fighters/strikers)
├── ai.json                # Optional — AI fighter envelope, blind-zone sight geometry, tactical style, QRA unit link
├── cockpit.json           # Optional (Stage-2 flyable only) — layoutId, cockpitEyeM, seat travel, HUD/lamp config
├── <id>.glb               # Optional — licensed 3D hull (falls back to visual.procedural PBR mesh)
└── skins/                 # Optional — alternate squadron diffuse textures
```

Variants can share unchanged sibling files cleanly using `modules` relative file paths in `aircraft.json` (e.g. `"modules": { "loadouts": "../f-14a/loadouts.json" }`) or `"basedOn"` in drop-in mods.

When composed and loaded by `composeAircraftFolder()` + `parseAircraft()` (`src/data/aircraftLoader.ts`), and synchronized into `src/sim/aircraftRegistry.ts` (`syncAircraftRuntime()`), every folder passes:
1. **AJV JSON Schema validation** (`aircraft.schema.json`, `aircraft-avionics.schema.json`, `aircraft-loadouts.schema.json`, `aircraft-ai.schema.json`, `aircraft-cockpit.schema.json`, `signatures.schema.json`, `countermeasures.schema.json`, `damage.schema.json`).
2. **Physical cross-checks**:
   - `defaultFuelKg <= fuelCapacityKg`, `reheatThrustSeaLevelN >= dryThrustSeaLevelN`, `militaryDetent < reheatDetent`.
   - `inletTempFadeEndK > inletTempFadeStartK`, `heatSoak.refTempK > heatSoak.soakStartK`.
   - Strictly increasing Mach breakpoints in every aerodynamic & propulsion lookup table.
   - Strictly increasing azimuth/elevation breakpoints in every radar signature table.
   - Unique station IDs; every loadout references valid stations; every weapon & countermeasure ID exists on disk (also enforced by `tests/architecture.test.ts`).
   - At most one steering nosewheel unit (`gear.units[].steer`).
3. **Mandatory Provenance Rule**: Every leaf numeric/string parameter must be covered by an entry in `provenance[]` labelled `"cited"` or `"estimated"` with a note. Unlabelled fields throw a plain-English `AircraftDataError`.

---

## 3. Complete `aircraft.json` Section-by-Section Blueprint

### 3.1 `mass` — Weight, Fuel & Inertia
```json
"mass": {
  "emptyKg": 24834,
  "crewKg": 200,
  "fuelCapacityKg": 11500,
  "defaultFuelKg": 10000,
  "referenceMassKg": 32000,
  "inertiaKgM2": { "ixx": 85000, "iyy": 480000, "izz": 540000, "ixz": 12000 }
}
```
- **Live Total Mass** (`src/sim/sim.ts`):
  $$m(t) = m_{\text{empty}} + m_{\text{crew}} + \max(m_{\text{fuel}}(t), 0) + m_{\text{stores}}$$
- **Live Inertia Tensor** (recomputed every RK4 step at `120 Hz`):
  - The clean airframe's inertia scales linearly with fuel state: $k = (m - m_{\text{stores}}) / m_{\text{ref}}$.
  - Every carried store (and any remaining fitted external pylon) adds exact point-mass moments of inertia about the clean CG: $I_{xx} += m_i(y_i^2 + z_i^2)$, $I_{yy} += m_i(x_i^2 + z_i^2)$, $I_{zz} += m_i(x_i^2 + y_i^2)$, $I_{xz} += m_i x_i z_i$.
- **Live CG Shift & Asymmetric Store Roll/Pitch Moment**:
  - Rather than freezing CG, `sim.ts` applies the exact specific-force torque from all off-CG stores: $\vec{M}_{\text{cg}} = \vec{a}_{\text{specific}} \times \sum (m_i \vec{r}_i)$.
  - Result: carrying a single heavy bomb on the left wing rolls the jet left automatically, and burning fuel or dropping bay bombs visibly shifts pitch trim and agility!

### 3.2 `geometry`
- `wingAreaM2` ($S$), `spanM` ($b$), `meanChordM` ($\bar{c}$), `lengthM`, `heightM`.
- `lengthM` is also used by `fitHull()` (`src/render/hull.ts`) to scale any imported `.glb` to exact real-world metres.

### 3.3 `aero` — 6-DOF Aerodynamics (`src/sim/aero.ts`)
All Mach tables (`Table`) are `[mach, value]` pairs linearly interpolated with clamped ends (`src/sim/tables.ts`):
- **Lift**: $C_L = (1 - \sigma) \cdot \big(C_{L\alpha}(M)(\alpha - \alpha_0) + \Delta C_{L,\text{flap}}\big) \cdot k_{\text{GE,lift}} + \sigma \cdot \sin(2\alpha)$, smoothly blending into post-stall flat-plate aerodynamics across `alphaStallDeg ± stallBlendDeg`.
- **Drag**:
  $$C_D = C_{D0}(M) + \big(K(M) C_{L,\text{wing}}^2 + K_{\text{flap}} \Delta C_{L,\text{flap}}^2\big) k_{\text{GE,ind}} + \Delta C_{D,\text{flap}} + C_{D,\text{gear}} \cdot \text{gearPos} + 0.068 \cdot \text{speedBrakePos}$$
  External store drag and windmilling dead-engine drag are added in `sim.ts` (see Section 4).
- **Ground Effect (`groundEffectFactors`)**: Below `1.25` wingspans AGL, Hoerner/Wieselsberger downwash suppression reduces induced drag ($k_{\text{GE,ind}}$) and boosts attached lift ($k_{\text{GE,lift}}$) during takeoff rotation and landing flare.
- **Flaps (`flaps[]`)**: Array of detents (index `0` = Clean/Up). Supports blown flaps (TSR-2) via small `kInduced` and non-zero `thrustLoss` (engine bleed air diverted to flap blowing).
- **Moments, Transonic Buffet & Mach Scaling**: Standard non-dimensionalized pitch ($C_m$, with optional `cm0Mach` transonic Mach tuck — omitted on TSR-2 which had virtually zero Mach tuck), roll ($C_l$), yaw ($C_n$), and side-force ($C_Y$) derivatives using $\hat{p} = \frac{pb}{2V}$, $\hat{q} = \frac{q\bar{c}}{2V}$, $\hat{r} = \frac{rb}{2V}$, with supersonic roll-authority / damping rolloff (`rollMachScale`, `dampMachScale`, `rudderMachScale`), transonic shock buffet (`transonicBuffet` around M0.92–1.08), and automatic sideslip-nulling rudder trim (`betaInt` in `controls.ts`) when `assist` is ON.

### 3.4 `propulsion` — Turbojet / Turbofan & Supersonic Intake (`src/sim/engine.ts`)
Each engine tracks spool speed $n \in [0.3, 1.0]$ and reheat fraction $r \in [0, 1]$ (reheat lights only when $n \ge 0.95$):
- **Supersonic Intake Physics**:
  - Ram total pressure ratio: $\delta_{t2} = \delta_{\text{amb}} (1 + 0.2 M^2)^{3.5} \cdot \text{intakeRecovery}(M)$ (optionally capped at `maxDeltaT2` to model structural compressor-case $P_3$ limits at high-dynamic-pressure sea-level overspeed).
  - Ram total temperature: $T_{t2} = T_{\text{amb}} (1 + 0.2 M^2)$, $\theta_{t2} = T_{t2} / 288.15\text{ K}$
- **Net Thrust**:
  $$T_{\text{max}} = T_{\text{SL}} \cdot \min(\delta_{t2}, \text{maxDeltaT2}) \cdot \min\!\left(\theta_{t2}^{-\text{inletTempExponent}}, \text{inletTempLapseMax}\right) \cdot \text{limiter}(T_{t2}, \text{heatSoak}) \cdot \text{thrustPerPt}(M)$$
- **Fuel Flow (Brayton-Cycle TSFC & Additive Afterburner)**:
  - Computed from un-bled core thrust ($T_{\text{dry}}$) and afterburner increment ($T_{\text{ab}}$) with ambient temperature scaling ($\sqrt{\theta_{\text{amb}}}$), an optional part-throttle cruise minimum bucket (`sfcMinDry` peaking efficiency around ~72% dry thrust, falling back to the quadratic low-throttle hook when omitted), an incremental afterburner TSFC anchored to `sfcReheat` at SLS full wet (with a light-off penalty at partial reheat and mild Mach rise), and an engine-size / pressure-scaled idle fuel floor:
    $$\dot{m}_{f,\text{dry}} = T_{\text{dry}} \cdot \text{sfcDry} \cdot \sqrt{\theta_{\text{amb}}} \cdot \text{sfcMachFactor}(M) \cdot k_{\text{pt}}$$
    $$\dot{m}_{f,\text{ab}} = T_{\text{ab}} \cdot \text{sfc}_{\text{ab,SL}} \cdot \sqrt{\theta_{\text{amb}}} \cdot \big(1 + 0.15(1 - r)\big) \cdot (1 + 0.06 M)$$
    $$\dot{m}_f = \max\!\left(\dot{m}_{f,\text{dry}} + \dot{m}_{f,\text{ab}},\ \dot{m}_{f,\text{idle,SL}} \cdot \max(\delta_{\text{amb}}^{0.7}, 0.25)\right)$$
  Multiplied per engine and deducted from `state.fuelKg` every `120 Hz` tick (plus battle-damage tank leaks). Also supports optional altitude-scheduled idle spool floors (`idleNByAltM`) and high-Mach coast-down RPM interlocks (`highMachIdle`) via `idleSpoolFloor()` / `stepEngine()`, and exports `solveTrimmedBurnAt()` and `estimateOptimalCruiseBurn()` so planners and cockpit gauges query the exact 6-DOF propulsion/aero equations.
- **Kinetic Heating (`heatSoak`)**: Accumulates while inlet total temperature is above `soakStartK`, at one budget (`budgetMinutes`) per `refTempK`, shaped by `heatExponent`; drains with `coolTimeConstantS` below it. `limiterDropK` is how far the inlet temperature ceiling falls at the limit. Two styles:
  - Without `releaseHeat`: power fades in as the budget passes 90 %; the cockpit warns from half the budget (long airframe-life limit).
  - With `releaseHeat` (TSR-2, ADR-007): full power until the budget is used up, then backed off until heat has fallen to `releaseHeat`. `warnFromHeat: 0` shows the countdown as soon as heating starts.
- **Engine-Out Asymmetric Yaw & Windmilling Drag**: Twin (`engineCount: 2`) and quad (`engineCount: 4`) aircraft compute real yaw torque from `lateralOffsetM` when one engine is damaged or destroyed, plus windmilling parasite drag and yaw (`windmillingDragAreaM2()`).
- **Fuel Balance**: Total fuel applies a subtle longitudinal CG shift as tanks burn down, and left/right wing-tank combat leaks (`fuelLeakLeftKgS` / `fuelLeakRightKgS`) create a realistic lateral roll imbalance (`fuelImbalanceKg`).

### 3.5 `gear`, `controls`, `assist`, `limits`
- **`gear`**: Spring-damper oleo struts (`attachM`, `freeLengthM`, `strokeM`, `springNPerM`, `dampCompressNsPerM`, `dampReboundNsPerM`), steering (`steer: true`), differential brakes (`left`/`right`), `crashPoints[]` for fuselage/wingtip/tail strikes, and optional `drawing` (`GearDrawing`) for animated 3D folding struts & spinning tyres.
- **`controls`**: Max surface deflections (`Deg`), hydraulic actuator slew rates (`DegPerS`), and `flapRatePerS`.
- **`assist`**: Flight control augmentation (`nzMax`, optional Mach-dependent `nzMaxByMach`, optional stores-weight `nzMaxHeavy`/`heavyStoresKg`, `nzMin`, `alphaLimitDeg`, `rollRateMaxDegPerS`, low-speed blend, ground tail-strike `groundPitchLimitDeg`, and overspeed throttle guard `overspeedBandKt`/`overspeedLeadS`).
- **`limits`**: `machMax`, structural placard speed `vmoKias` (calibrated/indicated airspeed — e.g. `900` kt for TSR-2), quadratic `overstress` breakup (`excessFrac`, `failTimeS`), `maxTouchdownSinkMs`, `maxGearSpeedMs`.

### 3.6 `stations`, `loadouts`, `signatures`, `damage`, `countermeasures`
- **`stations[]`** (limits on length, diameter, class and racks: `content/weapons/README.md`): Every weapon hardpoint (`kind`: `'bay' | 'pylon' | 'wingtip' | 'cheek'`, `posM: [fwd, right, down]`, `maxKg`, `pylonMassKg`, `pylonDragAreaM2`, plus optional F-111-style Multiple Ejection Rack caps `merMaxCount` (`1..6`) and `merMaxKg`).
- **`loadouts[]`**: Named store presets (`id`, `name`, `blurb`, `stores: [{ station, weapon, count? }]` where optional `count` (`1..6`) expands a wing pylon into a 3D TER or tandem 2×3 BRU-3/A MER cluster—e.g. TSR-2's `mer-tankbuster` preset carrying 24× AGM-65D Mavericks).
- **`signatures`**: Multi-band (`x`, `s`, `vhf`) azimuth/elevation radar RCS tables synthesized from `signatures.radar.shaping` (`intake`, `leadingEdgeSweepDeg`, `canopy`, `fins`, `skin`, `rotors`) via the 6-scatterer synthesizer in `src/sim/rcsModel.ts` / `tools/lab/rcs-bake.ts` (optionally fused with `.glb` Physical Optics hull matrices from `tools/rcs/rcs_po.py`), IR (`tailpipe`, `plume`, `skinPerMach2`), and visual presented area (`front`, `side`, `top`).
- **`damage`**: Hitbox zones (`parts[]`) mapping HP loss/fire/destruction to engine thrust loss, control authority loss, fuel leaks, wing lift asymmetry, ragged-panel drag, and avionics failure.
- **`countermeasures`**: Optional authentic dispenser fit (`dispensers[]` referencing `content/countermeasures/<id>`). **Omit completely** if the historical aircraft carried no dispensers (see `DECISIONS.md` ADR-004).

### 3.7 `visual` — 3D Model Fitting & Effects Anchors (`src/render/hull.ts`, `src/render/aircraftModel.ts`)
```json
"visual": {
  "model": "tsr2.glb",
  "yawDeg": 180,
  "noseToCgM": 16.2,
  "topAboveCgM": 4.2,
  "exhaustM": [[-13.5, -0.78, 0.25], [-13.5, 0.78, 0.25]],
  "exhaustRadiusM": 0.68,
  "cockpitEyeM": [6.5, 0, -1.15],
  "wingtipM": [[-9.2, -6.1, 0.45], [-9.2, 6.1, 0.45]],
  "vaporConeM": { "fromM": [-4.5, 0, 0.1], "toM": [-11.5, 0, 0.1], "radiusFromM": 1.2, "radiusToM": 4.2 }
}
```
- **Blender models with versions (ADR-139, `src/render/unitModels.ts`)**: a `.glb` whose top nodes are `lod0` to `lod3` is placed as it is, in metres, centre of gravity at 0, nose to -z. It is drawn by size on screen: lod0 from 220 px, lod1 from 60, lod2 from 15. Empty nodes mark places: `at_nozzle_1` (flame, scaled to the nozzle's radius), `at_seat_1`, `at_wingtip_1`, `at_station_<id>`. Nodes that move: `sf2_ctrl_<role>`, `gear` or `gear_<unit>_leg/_piston/_bogie`, `swing_l/r`, `prop_n`, `rotor_n`. `pylon_<station id>` shows only while that station carries something. An AI aircraft needs only the file `content/aircraft/<id>/<id>.glb`. Pack files with `node tools/pack-models.mjs <in> <out>`.
- **Automatic Fitting of other GLB files (`fitHull`)**: Rotates the `.glb` by `yawDeg`, scales uniformly so its Z-span equals `geometry.lengthM`, centers X symmetrically, places the nose at `z = -noseToCgM`, and places the fin tip at `y = +topAboveCgM`. Auto-enhances PBR materials with riveted skin micro-bump maps (`aircraftSkinMaps()`) and glass reflections.
- **Procedural PBR Fallback**: If no `.glb` is present (or `?hull=0`), `buildSimpleAircraftMesh(id, spec)` in `src/render/models/aircraftMeshes.ts` reads `spec.visual.procedural` (`archetype`, paint `scheme`, `badge`, intake/canard/wing/rotor shape flags) and `spec.geometry` dimensions (via `registeredAircraftSpec()` when `spec` is omitted) to draw a calibrated PBR procedural airframe with zero hardcoded per-aircraft tables.
- **Squadron Skins**: `applyHullSkin(hull, skinTextures)` swaps diffuse `.jpg`/`.png` textures onto matching GLB material names (`flipY = false`, `SRGBColorSpace`).

---

## 4. How Live Aerodynamic Weight, Drag & Fuel Work (In Flight & in the Loadout Maker)

Every weapon change—whether in a **Loadout Maker** UI before takeoff or mid-flight when missiles leave the rails—runs through the **exact same single source of truth** (`src/sim/weapons.ts` + `src/campaign/fuelPlan.ts`):

### 4.1 Internal vs. External Aerodynamic Drag (`src/sim/weapons.ts`)
1. **Internal Weapons (`station.kind === 'bay'`)**:
   - **Bay doors shut (`bayDoors = 0`)**: **0.000 m² drag** and **0.000 m² RCS**! Carrying 2.7 tonnes of bombs or 2× Sea Eagles inside the TSR-2 bay adds weight and inertia only—zero parasitic drag and zero supersonic wave drag.
   - **External weapons (`StoresRcsProfile`, `src/sim/rcsModel.ts` & `src/sim/signatures.ts`)**: `storesEffect()` accumulates a 3D multi-aspect external signature differentiated by all 10 `WeaponClass` types (`aam-ir` < `aam-sarh` < `bomb` / `bomb-retarded` < `agm-tv` / `agm-arm` / `cluster` < `lgb` < `ashm` / heavy `jp233` dispensers), station mounting (`bay` = `0`, `wingtip` low corner scatter, `cheek` partially shaded, `pylon` full underwing exposure), and multi-store TER/BRU-3/A MER corner-reflector gain (plus residual empty-pylon scatter). `storesRcsAt()` boosts quartering/ventral SAM-aspect returns while applying partial underwing masking in steep look-down air-to-air geometries, and `entityRcsAt()` feeds aspect-aware RCS into AI fighters, IADS, naval radars, AWACS, and missile seekers (so a clean TSR-2 keeps `~2.8 m²` frontal X-band RCS while 24× AGM-65D Mavericks on BRU-3/A MERs drive frontal/ventral RCS well above `20 m²`).
   - **Bay doors open (`bayDoors > 0`)**: Temporarily adds `BAY_DOOR_DRAG_M2 (0.9 m²) * bayDoors` plus exposed bay-store drag during the release window; returns to `0.000 m²` once shut.
2. **External Weapons (`pylon`, `cheek`, `wingtip`)**:
   - Low-Mach installed drag area per store:
     $$f_i = \big(\text{carriageDragAreaM2} + \text{launcherDragAreaM2} + \text{pylonDragAreaM2}\big) \times K_{\text{station}}$$
     where `STATION_DRAG_INTERFERENCE` is `pylon: 1.35`, `cheek: 1.15`, `wingtip: 1.00`.
   - **Transonic / Supersonic Wave-Drag Multiplier (`STORE_DRAG_MACH`)**:
     External ordnance breaks area-rule cross-section smoothness, scaling drag area by `1.00×` (≤ M0.78) → `1.65×` (M0.92) → **`2.75×`** (M1.08 peak) → `2.45×` (M1.35) → `2.15×` (M1.80) → `1.90×` (M2.50).
   - Applied every tick in `sim.ts`: $D_{\text{stores}} = \bar{q} \cdot f_{\text{total}} \cdot \text{storeDragFactor}(M)$, reflected in `sim.state.data.cd`, along with asymmetric store drag yaw/pitch torque from `stores.dragMomentM3`.
3. **Multiple Ejection Racks (F-111 BRU-3/A MER / TER) & Residual Empty-Pylon Drag**:
   - When a wing pylon declares `merMaxCount` / `merMaxKg` and carries `count > 1` stores, `resolveLoadout()` expands the entry into `count` individually-fireable `CarriedStore` slots in physical 3D TER (inverted-Y) or tandem 2×3 BRU-3/A MER offsets.
   - Only slot 0 (`rackIndex === 0`) owns the wing pylon plus MER/TER spine beam (`MER_BEAM_MASS_KG = 100 kg`, `MER_BEAM_DRAG_M2 = 0.055 m²`), while secondary slots (`1..5`) apply `0.5×` rail mass and `0.78×` tandem cluster wake shielding (`MER_EXTRA_STORE_DRAG_SCALE`) and skip duplicate pylons in 3D rendering (`merBeam` / `merRackSize` / `suppressPylon`).
   - Firing/dropping external ordnance removes the weapon's mass and `carriageDragAreaM2`, **but** keeps the fitted pylon (and MER/TER beam) bolted to the wing (`fittedStations` in `storesEffect()`). Internal bay drops leave zero residual drag once the doors close.

### 4.2 How Live Loadout Weight, Drag & Fuel Predictors Work (`src/campaign/fuelPlan.ts`)
When a pilot adds or removes a store on any station in the Loadout Maker:
1. **Instant Store Physics**: Call `storesEffect(customStores, 0)` → yields exact `massKg`, `dragAreaM2`, `rcsM2`, and lateral CG imbalance `cgOffset(effect, totalMassKg).y` (warns if asymmetric roll torque is excessive).
2. **Instant Internal Aux Tank Detection**: `hasEmptyBombBay(spec, stores)` checks whether all `bay` stations are empty. On TSR-2, an empty bomb bay automatically fits the **`+2,200 kg` internal auxiliary fuel tank** (`11,500 → 13,700 kg` total fuel). Placing even one weapon in `bay-1..6` removes the aux tank and updates available fuel live!
3. **Instant Cruise & Low-Level Fuel Burn (`estimateFuelBurnRates`)**:
   - Mid-cruise mass: $m_{\text{mid}} = m_{\text{empty}} + m_{\text{crew}} + m_{\text{stores}} + 0.52 \cdot m_{\text{fuel,avail}}$.
   - Queries `estimateOptimalCruiseBurn()` (`src/sim/engine.ts`) for both optimal high-altitude dry cruise (`7.5–11 km`) and tactical low-level transit (`150 m`) directly against the aircraft's live `dragCoefficient()`, `storeDragFactor(M)`, and Brayton-cycle `computeEngineOutput()`, yielding exact **`cruiseKgPerNm`**, **`lowLevelKgPerNm`**, **Combat Radius (NM)**, and per-waypoint fuel remaining across the entire planned route!
4. **Instant Dry-Supercruise & Dash Mach Check**:
   - Using `computeEngineOutput()` + `dragCoefficient()` + `storeDragFactor(M)` at reference altitude (e.g. `11,000 m`), we can directly solve where `totalThrust(M) >= cleanDrag(M) + storeDrag(M)` in `< 0.2 ms` to display live **Dry Supercruise capability (`YES · M1.22` vs. `NO — EXTERNAL DRAG`)** and **Max Reheat Dash Mach**!

---

## 5. Per-Aircraft AI Fighter Detection, Cockpit Limits & IADS Cueing (`src/sim/combat/fighterAi.ts`)

AI interceptors and escorts do **not** share generic range sliders; every airframe in `fighterAiSpecFor(aircraftId)` (`src/sim/combat/fighterAi.ts`) runs through authentic 1986 sensor physics against `signatures`, 4/3-Earth horizon (`K_RADAR` / `K_OPTICAL`), 3D terrain `lineOfSight()`, atmospheric rain/cloud transmission, and body-frame canopy geometry (`fighterUpFromState()`):

### 5.1 Three Independent Onboard Sensor Gates
1. **Airborne Radar (`FighterRadarSpec`, `evaluateFighterRadar`)**:
   - Models azimuth cone (`fovDeg`), vertical elevation bar limit (`elFovDeg`), reference/max clear-sky range (`refRangeM`, `maxRangeM`), look-down ground/sea clutter attenuation (`lookDownClutterDb`), **very-low-altitude `< 350 m AGL` multipath fade (`lowAltMultipathDb`)**, zero-Doppler notch (`notchMs`), Western X-band ECM scaling (`ecmVulnScale`), and Soviet `Lazur` radar-off EMCON (`emconSnapRangeM`).
2. **Passive IRST (`FighterIrstSpec`, `evaluateFighterIrst`)**:
   - Emits zero RF energy (silent on RWRs), scales rear vs. front hemisphere (`rearRangeM`, `frontRangeM`, `reheatMult`), enforces downward **nose-radome physical masking (`minElDeg`, e.g. `-15°` on `OLS-29`/`OEPS-27`)**, and attenuates in **look-down ground thermal clutter (`lookDownClutterScale`, default `0.45×` dry / `0.65×` reheat against `< 700 m AGL` jets)** and precipitation.
3. **Cockpit Mark-1 Eyeball (`FighterCockpitViewSpec`, `evaluateFighterVisual`)**:
   - Models rear headrest/canopy dead-six cone (`rearBlindHalfAngleDeg`), side-sill look factor (`sideLookFactor`), **cockpit floor / wing belly blind zone (`bellyBlindDeg`, blocking targets below `-16°..-24°` unless the fighter rolls/banks)**, **look-down ground/sea camouflage scaling (`lookDownCamoFactor`, default `0.26` against `< 600 m AGL` dry jets)**, crew-count visual acquisition dwell (`crewVisualDwellScale`: `1.0` single-seat vs. `0.70–0.72` two-crew Pilot+RIO/Nav), **daylight/twilight illumination scaling (`daylightVisualFactor`: `1.0` daylight → `0.18` night dry / `0.58` night reheat)**, **presented visual area scaling (`visualSizeFactor` from `signatures.visual.presentedAreaM2.side`, normalized to a `45 m²` fighter)**, **sunlit high-altitude contrails (`≥ 7,800 m`, `1.28×` bonus)**, and **sun-glare blind cone (`0.45×` within `dot > 0.97`)**.
4. **Wingman, WSO, RWR, Mountain LOS & Optical SAM Constraints**:
   - `WingmanDirector` (`src/sim/combat/wingman.ts`) and `WsoDirector` (`src/sim/avionics/wso.ts`) enforce pyramid-accelerated 32 m optical/radar `lineOfSight()`, terrain/hilltop target elevation offsets, weather transmission, daylight/size/rear-window arcs (`TSR-2` `4,500 m` rear vs. `F-14A` `12,500 m`), and sensor-gated ground designation without omniscient 32 km ESP or false RWR spikes on Lazur-EMCON fighters.
   - `aircraftHasRwr()` (`src/sim/combat/aiCrewCm.ts`) reads `avionics.json`'s `hasRwr`, excluding historical RWR-less airframes (`yak-38`, `an-12`, `an-22`, `mi-8`, `ka-27`, `hh-3e`), while the Lightning F.6 carries its war-fit RWR (ADR-079). Passive-IR `SA-13 Gopher` (`sa-13-telar`) produces zero RWR emission, is rejected by both player and AI `BAe ALARM` ARM locks, and homes via `observeHeat` + daylight photocontrast and throttle-aware flare seduction. Both in-flight SARH/TVM SAM seekers and TVM/command uplinks enforce full terrain LOS and midpoint ridge collision checks, while `FighterAi` and non-fighter AI flights scan terrain envelopes `1.5–9 s` ahead so healthy aircraft climb cleanly over mountains.
5. **Per-Aircraft Player Radar, Standoff EW, Cockpit MFD & SPO-15 Berioza EMCON Reward**:
   - `AirborneRadar(aircraftId)` (`src/sim/avionics/radar.ts`) binds each player/mod jet to the unified `radar` (+ optional `player`) section in `avionics.json` with clamped `rangeIndex` (`tsr2` **Blue Vixen** `52/185 km`, `5.5 dB` clutter; `f-15c` **AN/APG-63** `64/160 km`; `mig-29` **N019 Rubin** `42/110 km` AA-only; `lightning-f6` **AI.23B Airpass** `18/46.3 km`, `15.0 dB` clutter, RWS/STT-only, `<= 40 NM`) and 4/3-Earth SEA/GMTI horizon limits. `Tu-16K` barrage EW (`standoffJammerDb`) attenuates `AirborneRadar`, `AwacsController`, `NatoIads`, and Blue AI fighters along `±18°` jamming strobes within `160 km` and paints live `JAM` strobe bands onto the MFD B-scope.
   - `evaluateFighterRwrWarning()` (`src/sim/combat/fighterAi.ts`) uses each fighter's true `aircraftId` and models **SPO-15 Berioza** counter-detection: active STT radar locks anywhere in cone (`±62°`, out to `135 km`) trigger a `10 s` `rwrAlertS` (breaking Lazur EMCON to snap their own radar ON and investigate), and un-vectored fighters without GCI also react to search sweeps within `68 km`, whereas flying in EMCON (`radar OFF`) or sub-search stealth preserves surprise.

### 5.2 Per-Aircraft 1986 Fighter Detection Reference

| Aircraft (`id`) | Onboard Radar (Ref / Max) | Look-Down Clutter / Multipath | Notch / ECCM | IRST (`minElDeg`) | Cockpit Belly / Blind-Six / Crew Dwell |
| --- | --- | --- | --- | --- | --- |
| `f-14a` | **AN/AWG-9** (`145 / 215 km`) | `9.5 dB` / `+4.0 dB` | `22 m/s` · `0.72×` | None | `-24°` / `±24°` / `0.70×` |
| `f-15c` | **AN/APG-63** (`100 / 160 km`) | `6.3 dB` / `+2.5 dB` | `18 m/s` · `0.65×` | None | `-24°` / `±22°` / `1.0×` |
| `f-16a` | **AN/APG-66** (`53.5 / 92 km`) | `6.8 dB` / `+3.5 dB` | `21 m/s` · `0.75×` | None | `-28°` / `±18°` / `1.0×` |
| `ja-37` | **Ericsson PS-46/A** (`60 / 110 km`) | `21.0 dB` / `+7.5 dB` | `28 m/s` · `0.72×` | None | `-21°` / `±28°` / `1.0×` |
| `lightning-f6` | **AI.23B Airpass** (`28 / 45 km`) | `21.1 dB` / `+11.0 dB` | `35 m/s` · `1.00×` | None | `-17°` / `±32°` / `1.0×` |
| `mig-31` | **RP-31 Zaslon PESA** (`140 / 200 km`) | `15.5 dB` / `+4.5 dB` | `22 m/s` · `0.70×` | **8TP** (`-15°`) | `-16°` / `±45°` / `1.0×` |
| `mig-25pd` | **Sapfir-25 (N005)** (`85 / 115 km`) | `18.0 dB` / `+6.5 dB` | `28 m/s` · `0.90×` | **TP-23M** (`-14°`) | `-16°` / `±44°` / `1.0×` |
| `su-27s` | **N001 Mech** (`72 / 150 km`) | `14.3 dB` / `+5.5 dB` | `25 m/s` · `0.85×` | **OEPS-27** (`-15°`) | `-22°` / `±24°` / `1.0×` |
| `mig-29` | **N019 Rubin** (`66 / 110 km`) | `17.7 dB` / `+6.5 dB` | `26 m/s` · `0.90×` | **OLS-29** (`-15°`) | `-22°` / `±28°` / `1.0×` |
| `mig-23mld` | **Sapfir-23MLA-2 (N008)** (`62 / 80 km`) | `16.5 dB` / `+5.5 dB` | `30 m/s` · `1.00×` | **TP-23M** (`-14°`) | `-16°` / `±52°` / `1.0×` |
| `mig-21bis` | **RP-22SM Sapfir-21M** (`25 / 35 km`) | `22.0 dB` / `+10.0 dB` | `36 m/s` · `1.05×` | None | `-18°` / `±42°` / `1.0×` |
| `yak-38` | None (ship GCI + eyeball) | — | — | None | `-17°` / `±55°` / `1.0×` |

### 5.3 Coarse AAA Spot Vectors vs. Precision GCI / AWACS
- **High-Altitude Masking Failure**: A `200 ft AGL` dry-power striker flying directly below an interceptor falls outside airborne radar elevation bars, below IRST `minElDeg`, and inside the fuselage `bellyBlindDeg` cone — passing undetected unless the fighter banks steeply and closes inside ~`4 km` look-down camouflage range.
- **Temporary AAA Spot Relays**: When ground AAA/SPAAG (`zsu-23-4`, `m163-vads`, warship AAA, or `rapier-launcher`) acquires an intruder even briefly (`AaaSpotReport`), `SovietIads` (`12 s` intra-branch / `24 s` cross-branch, `±1,800–2,200 m` error) and `NatoIads` (`8 s`, `±1,600 m` error) relay a **`coarse: true`** corridor vector (`searchAltM`, `uncertaintyM`). The vectored fighter descends toward the general area and switches its radar ON to search (`coarseSearchActive = true`), **never** receiving a pinpoint missile lock until own radar, IRST, or Mark-1 eyeball actually acquires the aircraft.

---

## 6. Step-by-Step Checklist to Add a New Aircraft

See also the auto-discovered workspace skill [.agents/skills/add-aircraft/SKILL.md](file:///Users/ajomb/Library/CloudStorage/OneDrive-Personal/Programming/Flight%20Sim%20Cold%20War/.agents/skills/add-aircraft/SKILL.md).

1. **Create `content/aircraft/<id>/`** modular files (`aircraft.json` + `avionics.json`, plus `loadouts.json` and `ai.json` for fighters/strike aircraft) following Section 2 & 3 above and verify with `npx vite-node tools/lab/aircraft-audit.ts <id>` (zero `.ts` engine edits needed).
2. **Optional 3D Hull / Procedural Config**: Either bundle a licensed `<id>.glb` + set `visual` fitting offsets (`yawDeg`, `noseToCgM`, `topAboveCgM`, `exhaustM`), or configure `visual.procedural` directly in `aircraft.json`.
3. **If Player-Flyable** (only a complete, polished aircraft, and only once Alex has said yes: **ADR-107**):
   - Add `cockpit.json`, `radar.player`, `avionics.backseat`, and `role.blurb` (and wire dedicated 3D cockpit geometry in `src/render/cockpit/` if needed).
   - Run `npx vite-node tools/lab/aircraft-audit.ts <id>` and `npm run visual-qa`.
   - Set `"flyable": true` in `aircraft.json` only after explicit sign-off from Alex.
4. **Verify & Document**:
   - Add `<id>` to `ALL_AIRCRAFT_IDS` in `tests/fleet.test.ts`, update `ARCHITECTURE.md` / `DECISIONS.md` as needed, and run `npm run ship`.
