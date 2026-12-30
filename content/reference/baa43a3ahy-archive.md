# `@BaA43A3aHY` Cold War Aviation, Radar, Propulsion & Flight Performance Archive

> **Purpose**: Permanent, source-cited repository archive of Cold War fighter aerodynamics, structural limits, jet engines, airborne radars, IRSTs, RWRs, air-to-air missiles, and installed flight-performance benchmarks compiled from `@BaA43A3aHY` (`https://x.com/BaA43A3aHY` — *"Posting about the MiG-23 and other aircraft. Aerodynamics, Structures, Engines & Performance."*).  
> **Companion machine-readable JSON**: [`content/reference/expansion-fighters.json`](./expansion-fighters.json) (`src/data/expansionCatalog.ts`) + pure-sim sensor presets (`src/sim/combat/expansionSensors.ts`).  
> **Pinned Master Index**: `https://x.com/BaA43A3aHY/status/1776688175181680753` (*Thread of threads*).

---

## 1. Airborne Radars, IRST, RWR, Datalinks & Avionics

### 1.1 Radar Weights & Antenna Sizes
Sources: Sep 6 & Dec 19, 2026 (`status/2096538196771279240`, `status/2134381371003179363`, `status/2134380414429278482`, `status/1944125272242237763`, `status/1908772116205355215`, `status/1959156507712336288`, `status/1838988817216450829`, `status/1885198468068630766`).

| Aircraft | Radar | Weight (kg) | % of Empty Wt | Antenna / Notes |
| --- | --- | --- | --- | --- |
| MiG-21F-13 | `Kvant` (SRD-5) | `30.0` | `0.61%` (4,893 kg) | Radar rangefinder |
| MiG-21FL | `R-2L` | `163.0` | `3.17%` (5,139 kg) | — |
| MiG-21bis (Type 75A) | `RP-22SMA` | `196.3` | `3.36%` (5,843 kg) | Includes `16.3 kg` power supply |
| MiG-21-93 | `Kopyo` | `165.0` | `2.87%` (~5,750 kg est.) | Upgrade radar |
| MiG-23MS | `Almaz-23` | `262.5` | `2.52%` (10,430 kg) | Freed bay volume for fuel |
| MiG-23M | `Sapfir-23D-III` (`323D-III`) | `564.5` | `5.18%` (10,890 kg) | — |
| MiG-23MF (`23-11MF A`) | `Sapfir-23E` (`323E`) | `641.0` | `5.90%` (10,860 kg) | Export 323D-III |
| MiG-23ML (`23-12A`) | `Sapfir-23MLAE` (`N003E`) | `475.0` | `4.64%` (10,230 kg) | — |
| MiG-23MLD (`23-22A`) | `Sapfir-23MLAE-2` (`N008E`) | `360.0` | `3.55%` (10,150 kg) | — |
| MiG-23-98 | `Moskit-23` | `100.0` (~100–110) | `1.00%` (~10,050 kg est.) | Upgrade radar (`status/2067547219369078839`) |
| MiG-25P | `RP-25 Smerch` | `600.0` | `3.19%` (18,800 kg) | p. 322 MiG-25P flight/combat manual |
| MiG-25PD | `Sapfir-25` (`N005`) | `337.0` | — | Paired w/ `TP-26Sh1` |
| MiG-29 (9.12) | `N019 Rubin` | `350.0` | `3.21%` (10,900 kg) | — |
| MiG-29S (9.13) | `N019M Topaz` | `380.0` | `3.39%` (11,200 kg) | — |
| MiG-31 | `N007 Zaslon` | `1,495.0` | `6.42%` (23,280 kg) | PESA |
| Su-27SK | `N001E` | `550.0` | `3.26%` (16,870 kg) | `107.5 cm` dia (`S = 0.9076 m²`) |
| Su-30SM | `N011M Bars (V)` | `650.0` | `3.39%` (19,185 kg) | — |
| Su-35S | `N035 Irbis-E` | `480.0` | `2.53%` (19,000 kg) | — |
| F-4E | `AN/APQ-120` | `290.3` | — | `45.72 × 68.58 cm` (`S = 0.2463 m²`) |
| F-16A | `AN/APG-66` | `134.3` | — | `48.77 × 75.20 cm` (`S = 0.2880 m²`) |
| F-16C | `AN/APG-68` | `164.2` | — | — |
| F/A-18A | `AN/APG-65` | `155.6` | — | `71.12 cm` dia (`S = 0.3973 m²`) |
| F-15A/C/E | `AN/APG-63/70/71` | `234.0` | — | `91.44 cm` dia (`S = 0.6567 m²`) |
| F-4J | `AN/AWG-10` | `497.1` | — | `81.28 cm` dia (`S = 0.5189 m²`) |
| F-14A | `AN/AWG-9` | `598.7` (`494.0–524.5` w/o IRST/RIO displays) | — | `90.93 cm` dia (`S = 0.6494 m²`) |
| Mirage F1 | `Cyrano IV` | `158.0` | — | — |

### 1.2 `Sapfir-23` Family (`MiG-23M / MF / ML / MLD`)
Sources: `status/1832097388082950516` (*MiG-23ML or MiG-23MLA?*), `status/2123717160438808886`, `status/2132398677213794694`, `status/2134399921792954814`, `status/2134401239937126882`, `status/2134228344832933994`, `status/2134396409461805557`, `status/2134264675089240192`, `status/2134402345694089409`, `status/1949583983886696754`, `status/1949585975648170393`, `status/2134213507969360364`.

- **Variant / Radar / Sight Mapping**:
  - `MiG-23M`: `Sapfir-23D-III` (`izd. 323D-III`).
  - `MiG-23MF`: `Sapfir-23E` (`izd. 323E`, export `323D-III`); Iraqi/Libyan MFs adapted `AVM-23` + `APU-23M1E` in 1984 to fire `R-24` (`status/2133632918530511260`).
  - `MiG-23ML` (early `23-12`) & `MiG-23A`: `Sapfir-23ML` (`323ML`) + `ASP-23DTsM` (`ASP-23ML` on `23A`).
  - `MiG-23ML` (late `23-12`, colloquially `"MiG-23MLA"`, 1H 1978): `Sapfir-23MLA` (`N003` / `323MLA`) + `TP-23M` + `ASP-17ML` HUD/sight; first cleared for `R-24`. Export (`23-12A/B`): `Sapfir-23MLAE` (`N003E`) + `ASP-17MLE` + `TP-23M` + `SPO-10`.
  - `MiG-23MLD` (`23-18 / 23-18A` domestic): `Sapfir-23MLA-2` (`N008`) + `SPO-15LM`. Export (`23-22A/B`): `Sapfir-23MLAE-2` (`N008E`) + `SPO-15` (`status/1882522741276074205`, `status/2133862531022364905`).

- **`Sapfir-23MLAE` (`N003E`) Basic Performance Data** (`status/2134228344832933994`):
  - Target envelope: altitude **`50–25,000 m`**, speed **`500–2,500 km/h`**.
  - `BSV` (free space / high alt): vs Tu-16 **`72 km`** search / **`52 km`** track; vs MiG-21 **`53 km`** search / **`35 km`** track.
  - `MV` (*Малые Высоты* — low altitude / clutter): vs Tu-16 **`24 km`** search / **`14 km`** track; vs MiG-21 **`19 km`** search / **`10.5 km`** track.
  - `BSV-ΔH` (`Hs = 2 * Hc`, Tu-16 at `2.5–5 km`): **`54 km`** search / **`39.5 km`** track.
- **`Sapfir-23D-III` (`RP-23`) Modes & Gimbals (`VVS-Nr.: B 396313`, `@mrrpmia status/2134261571480080704`–`2134261586281837048`)**:
  - `BSV`: `>1.5 km` own / `>2.5 km` target; `±30°` az × `12°` bar, `+41° / -37°` manual el slew, `±52°` auto-track cone, `±70°` roll / `±35°` pitch antenna stabilization.
  - `BSV-ΔH`: `±4 km` altitude band suppression; `BSV-SC`: `2 μs` / `6 μs` MTI chaff & cloud clutter filter.
  - `SMV`: `<1.5 km` look-up (`600–2,500 m` target alt), manual slew only, `VHS 9 km / HHS 4.5 km / SC 7.5 km` chaff gates.
  - `MV`: `<1.5 km` look-down (`50–1,000 m` target alt), `±30° × -8.5°` fixed bar (**non-slewable**), `D_min = ΔH / sin 1.5°`.

- **Bomber Detection & Lock Comparison Diagram (`status/2134396409461805557`)**:
  - `Sapfir-23L`: High alt `35–50 km` (`25–35` lock / `35–50` detect); low-alt clutter `5–18 km` (`5–15` lock / `8–18` detect).
  - `Sapfir-23D-III`: High alt `35–55 km` (`30–35` lock / `40–55` detect); low-alt clutter `15–20 km` (`10–15` lock / `15–20` detect).
  - `Sapfir-23ML` & `Sapfir-23MLA`: High alt `52–72 km` (`52` lock / `72` detect); low-alt clutter `18–24 km` (`18` lock / `24` detect).
  - `Sapfir-23MLA-2` (`N008`): High alt `52–72 km`; low-alt clutter **`24 km` lock / `24 km` detect**.

- **`Sapfir-23E` (`323E`, East German Manual Table, `status/2134264675089240192`)**:
  - `BSW`: Tu-16 `40–55 / 30–35 km`; MiG-21 rear `30–40 / 25–35 km`; MiG-21 front `25–45 / 20–35 km`.
  - `BSW-ΔH` (rear): Tu-16 `20–30 / 15–25 km`; MiG-21 `20–30 / 10–20 km`.
  - `BSW-SC` (rear): Tu-16 `15–25 / 15–20 km`; MiG-21 `10–15 / 10–15 km`.
  - `SMW` (rear): Tu-16 `10–20 / 10–15 km`.
  - `MW` (rear): Tu-16 `15–20 / 10–15 km`; MiG-21 `10–20 / 5–15 km`.

- **`Sapfir-23D-III` vs `AN/APQ-120` & `Cyrano IV` (`status/2134402345694089409`, `H = 0–6 km`)**:
  - `Sapfir-23D-III` vs `F-4E`: `20 km` at `0.5–1.5 km` alt → `40 km` at `4.0–6.0 km`.
  - `AN/APQ-120` vs `MiG-23M`: `17 km` at `0.5–1.5 km` alt → `35–36 km` at `4.2 km`.
  - `Sapfir-23D-III` vs `Mirage F1`: `15 km` at `0.5–1.5 km` alt → `32–33 km` at `4.3–6.0 km`.
  - `Cyrano IV` vs `MiG-23M`: `~4–5 km` at `0.5 km` alt → `~33 km` at `4.3–6.0 km`.

- **1983 Czechoslovak Manual & Post-1982 Soviet MLD Manual (`σ_t = 3 m²`, `H = 0–15 km`)**:
  - `MiG-23MF`: `0 km` (`H=0`) → `~18 km` (`2 km`) → `32 km` (`4 km`) → `34–35 km` (`5–15 km`).
  - `MiG-23ML`: `20 km` (`H=0`) → `28 km` (`2.5 km`) → `42 km` (`4 km`) → `51–54 km` (`15 km`).
  - `MiG-23MLD`: `20 km` (`H=0`) → `29 km` (`2.5 km`) → `44 km` (`4 km`) → `50–51 km` (`15 km`).
  - `F-4E`: `0 km` (`H=0`) → `18 km` (`2 km`) → `35 km` (`4 km`) → `36–37 km` (`5–15 km`).
  - `F-16A` (`APG-66`): `32 km` (`H=0`) → `35 km` (`2 km`) → `44 km` (`4 km`) → `45–46 km` (`15 km`).
  - `F-15A` (`APG-63`): `78 km` (`H=0`) → `86 km` (`2 km`) → `97 km` (`4 km`) → `98–100 km` (`15 km`).
  - `Kfir C2` (`EL/M-2001B`): `22 km` (`H=0`) → `36 km` (`4 km`) → `55 km` (`15 km`).

### 1.3 `MiG-21` Radars & `Arab MiG-23MS`
- **`RP-21M` & `RP-22`** (`status/2134228347744068092`):
  - `RP-21M`: `17–19 km` vs Tu-28 and `14–17 km` vs Il-28 at `H = 8.5–10 km`.
  - `RP-22`: vs Tu-16 `27 km` (`8.5–10 km` alt) / `20 km` (`0.5–1.0 km` alt); vs MiG-21 `23 km` (`8.5–10 km`) / `11 km` (`0.5–1.0 km`).
- **`MiG-23MS` (Export `23-11`, Dec 3, 2024)**: `R29-300` engine + MiG-21bis avionics (`RP-22SM`, `ASP-PFD-21` sight, `SPO-10`, no IRST, `R-3S/R-13M/R-60` only — no `R-23`). Largest internal fuel capacity of any MiG-23 fighter (`status/1807307547910517023`).

### 1.4 IRST (`TP-23`, `TP-23M`, `OLS-29`/`KOLS`, `OEPS-27`) & Sights
- **`TP-23` Manual Table 3 (`H_Z = 10 km`, `status/2134237239580271068`)**:
  - Clear sky baseline: **Tu-16 `30–35 km`**, **MiG-23 `23 km`**.
  - Projected onto Earth's background: **Tu-16 `13 km`**, **MiG-23 `9 km`**.
  - Projected onto closed, low-contrast cloud layer: **Tu-16 `19 km`**, **MiG-23 `13 km`**.
  - Projected onto sunlit cumulus cloud: **Tu-16 `8 km`**, **MiG-23 `5–6 km`**.
  - Values increase considerably in afterburner; background disturbance falls sharply at night / below clouds.
- **`TP-23` Hardware & Scan Specs (`VVS-Nr.: B 396313`, `@mrrpmia status/2133505511014490182`–`2133511219457753119`)**:
  - Weight **`51 kg`** (`ASP-23D` ~`45 kg`); `±30°` az × `+3°..-12°` el gimbal; `32` scan lines, `13' × 36'` IFOV, `0.5°` angular resolution, `0.6 s` frame scan (`14 rev/s` 4-lens drum), `2.5–4°/s` max track rate, `6 min` warm-up, `2 h` continuous operation.
- **`OLS-27 / OEPS-27` (`Su-27`, cooled `InSb`, Table 1-2, `@mrrpmia status/2137561603939909841`–`2137561607228248153`)**:
  - `ЗПС` (rear) non-AB: **`50 km`** sunny / **`35 km`** cloudy; `M > 2.0` full power: **`100 km`** sunny / **`65 km`** cloudy; `KN` mode locks the first target detected.
- **`KOLS` vs `TP-23M` (`26Sh1`)**: Pilots report `TP-23M` had equal or slightly longer range than `KOLS` (`status/2064808673877127371`). `KOLS` uses a 14-element `PbSe` cross-array Peltier-cooled to `~ -80 °C` (`status/1974493290679373878`).
- **`ASP-17ML` "Metka" Cueing** (`status/1825963485383328092`): Manual pre-launch IR seeker steering for `R-60`, `R-60M`, `R-13M1`, and guidance for `Kh-23`/`Kh-23M`.

### 1.5 RWR, ECM, Datalink & `Su-27SK` Avionics Weights
- `SPO-10 Sirena-3M`: `MiG-21MF/bis`, `MiG-23MS/MF/ML`.
- `SPO-15LM` (`L006LM`): `MiG-23MLD` (`23-18` & `23-22`), Iraqi `MiG-25PD`, `MiG-29`, `Su-27S/SK`.
- `Lazur` datalink on tactical `MiG-23`s (`Raduga` on PVO `MiG-23P`).
- **`Su-27SK` (`Р.Е.` 1990–1994, `status/1944332541999067142`)**: `N001E` `550 kg`, `6231R-9` IFF interrogator `23 kg`, `6202R-1` IFF transponder `50 kg`, `SPO-15LM` `20 kg`, `11G6` receiver `20 kg`, `Gardeniya 1FEE` (`L203I-E`) pods `75 kg` (`Smalta` → `Sorbtsiya` ECM per `@mrrpmia status/2137561600580063577`).
- **`SPS-141` (`VVS-Nr.: C 484 450`, `@mrrpmia status/2136915197269061985`)**: Sweep-triggered TWS jammer mode (`ПЕРЕДАЧА` transmit on RWR illumination, `ПРИЕМ` off-sweep).
- **China `Q-6` (`Qiang-6`, `@mrrpmia status/2136435198917058942`–`2136435219901337696`)**: Swept-wing strike study blending `MiG-23BN/MS` aerodynamics with `F-111` (`AN/APQ-113`/`110`), powered by `WS-6` (`~122 kN`), cancelled 1989.
- **`Su-24M`** (`status/2110296927917002789`): `Orion-A` attack radar + `Relyef` TFR.

---

## 2. Master Jet Engine Comparison Tables (ISA Sea-Level Static) & Propulsion Mechanics

Sources: `status/1811032462429933679` (Jul 10–11, 2024), `status/2068057271288975590` (`AL-31F` Manual Table 1.1), `status/2115706190495715757` (Fuel endurance), `status/1801520779361710081`, `status/1821632465217212438`, `status/2043072913813713234`, `status/2130206420402393490`.

### 2.1 Soviet Jet Engines
| Engine | Aircraft | AB (kgf) | Mil (kgf) | Dry Wt (kg) | T/W | SFC AB | SFC Mil | SFC Min | PR | Bypass | Airflow (kg/s) | Stages / Spools |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `RD-500` | La-15 | — | `1,590` | `595` | `2.67` | — | `1.05` | — | `4.0` | `0` | `28.5` | `1 / 1` |
| `VK-1` | MiG-15bis | — | `2,700` | `872` | `3.10` | — | `1.07` | `1.05` | `4.42` | `0` | `51.0` | `1 / 1` |
| `VK-1F` | MiG-17F | `3,380` | `2,650` | `988` | `3.42` | `2.00` | `1.150` | `1.075` | `4.42` | `0` | `51.0` | `1 / 1` |
| `RD-9B` | MiG-19S | `3,250` | `2,600` | `695` | `4.68` | `1.60` | `0.93` | `0.86` | `7.14` | `0` | `43.5` | `9 / 1` |
| `AL-7F-1` | Su-7 | `9,600` | `6,800` | `2,010` | `4.78` | `2.256` | `0.958` | `0.912` | `9.1` | `0` | `114.0` | `9 / 1` |
| `R11F-300` | MiG-21F-13 | `5,750` | `3,900` | `1,065` | `5.40` | `2.30` | `0.94` | `0.91 (0.89)` | `8.9` | `0` | `63.7` | `6 / 2` |
| `R11F2-300` | MiG-21PF | `6,200` | `3,900` | `1,037` | `5.98` | `2.37` | `0.96` | `0.93` | `8.8` | `0` | `65.2` | `6 / 2` |
| `R11F2S-300` | MiG-21PFM / Su-15UT | `6,253` | `3,900` | `1,117` | `5.60` | `2.37` | `0.96` | `0.93` | `8.9` | `0` | `65.2` | `6 / 2` |
| `R21F-300` | Ye-8 | `7,200` | `4,700` | `1,250` | `5.76` | — | — | — | — | `0` | `74.0` | `6 / 2` |
| `R13-300` | MiG-21MF / Su-15TM | `6,600` | `4,100` | `1,132` | `5.83` | `2.25` | `0.96` | `0.91` | `9.25` | `0` | `67.0` | `8 / 2` |
| `R25-300` | MiG-21bis | `6,850` (`7,100` ChR) | `4,100` | `1,215` | `5.84` | `2.25` (`3.34` ChR) | `0.96` | `0.91` | `9.55` | `0` | `68.5` | `8 / 2` |
| `R27F2M-300` | MiG-23UB | `10,000` | `6,900` | `1,725` | `5.80` | `2.09` | `0.98` | `0.88` | `10.9` | `0` | `100.0` | `11 / 2` |
| `R29B-300` | MiG-23BN | `11,500` | `8,000` | `1,782` | `6.45` | `1.80` | `0.94` | `0.75` | `12.5` | `0` | `105.0` | `11 / 2` |
| `R29-300` | MiG-23M/MS/MF | `12,500` | `8,300` | `1,878.6` | `6.65` | `2.00` | `0.95` | `0.82` | `13.0` | `0` | `110.0` | `11 / 2` |
| `R35-300` | MiG-23ML/MLD | `13,000` | `8,550` | `1,794` | `7.25` | `1.96` | `0.96` | `0.80` | `13.1` | `0` | `110.5` | `11 / 2` |
| `AL-21F-3` | Su-17M4 | `11,200` | `7,800` | `1,720` | `6.51` | `1.86` | `0.88` | `0.76` | `14.5` | `0` | `104.5` | `14 / 1` |
| `AL-21F-3` | Su-24/M | `11,050` | `7,650` | `1,780` | `6.21` | `1.86` | `0.88` | `0.78` | `14.3` | `0` | `102.0` | `14 / 1` |
| `RD-33` | MiG-29 (9.12) | `8,300` | `5,040` | `1,050` | `7.90` | `2.05` | `0.77` | `0.70` | `21.98` | `0.49` | `76.5` | `13 / 2` |
| `AL-31F` | Su-27S | `12,500` | `7,770` | `1,520` | `8.22` | `1.92` | `0.75` | `0.67` | `22.87` | `0.571` | `112.0` | `13 / 2` |
| `R15BD-300` | MiG-25PD | `11,200` | `7,500` | `2,625` | `4.27` | `2.45` | `1.25` | — | — | `0` | — | — |
| `RD-36-51A` | Tu-144D | — | — | — | — | — | `0.88` | — | `15.8` | `0` | — | `14 / 1` |

*AL-31F Table 1.1 (`status/2068057271288975590`)*: `n_nd` 100% = `10,098 RPM`, `n_vd` 100% = `13,300 RPM`; Min AB `<= 8,450 kgf` (`0.93`); Min SFC `n_vd 85–90%`, `3,300–4,200 kgf` (`<= 0.67`); Idle `n_vd 70%`, `<= 250 kgf`, `430 kg/h`.

### 2.2 US & West European Jet Engines
- **US**:
  - `J57-P-21A` (F-100C/D): AB `16,000 lbf` (`7,257 kgf`), Mil `10,200 lbf` (`4,627 kgf`), Wt `5,160 lb` (`2,341 kg`), T/W `3.10`.
  - `J57-P-20` (F-8D/E/H/J): AB `18,000 lbf` (`8,165 kgf`); `J57-P-4A` `16,000 lbf` (F-8A), `J57-P-16` `16,900 lbf` (F-8C).
  - `J75-P-19W` (F-105D): AB `24,500 lbf` (`26,500` water inj.), Mil `16,100 lbf` (`7,303 kgf`), Wt `5,950 lb` (`2,699 kg`), T/W `4.12`.
  - `J75-P-17` (F-106A): AB `24,500 lbf` (`11,113 kgf`), Mil `16,100 lbf`, Wt `5,875 lb` (`2,665 kg`), T/W `4.17`.
  - `J79-GE-3A` (F-104A): AB `14,800 lbf` (`6,713 kgf`), Mil `9,600 lbf`, Wt `3,255 lb` (`1,476 kg`), T/W `4.55`.
  - `J79-GE-7` / `-11A` (F-104C/G): AB `15,800 lbf` (`7,167 kgf`), Mil `10,000 lbf`, Wt `3,380 / 3,560 lb` (`1,533 / 1,615 kg`), SFC `0.780` Norm / `0.840` Mil / `1.440` Min AB / `1.970` Max AB.
  - `J79-GE-8` (F-4B): AB `17,000 lbf` (`7,711 kgf`), Mil `10,900 lbf`, Wt `3,635 lb` (`1,649 kg`), T/W `4.68`.
  - `J79-GE-10` (F-4J): AB `17,859 lbf` (`8,101 kgf`), Mil `11,870 lbf` (`5,384 kgf`), Wt `3,855 lb` (`1,749 kg`), T/W `4.63`, SFC `0.840` Mil / `1.967` Max AB.
  - `J79-GE-17` (F-4E): AB `17,835 lbf` (`8,090 kgf`), Mil `11,905 lbf` (`5,400 kgf`), Wt `3,850 lb` (`1,746 kg`), SFC `0.840` Mil / `~1.97` Max AB.
  - `J79-GE-19` (F-104A/S): AB `17,900 lbf` (`8,119 kgf`).
  - `TF30-P-100` (F-111F): AB `25,100 lbf` (`11,385 kgf`), Mil `14,560 lbf` (`6,604 kgf`), Wt `3,985 lb` (`1,808 kg`), T/W `6.30`.
  - `TF30-P-412A / -414` (F-14A): AB `20,900 lbf` (`9,480 kgf`), Mil `12,350 lbf` (`5,602 kgf`), Wt `3,971 / 4,251 lb` (`1,801 / 1,928 kg`), SFC `0.631` MaxCont / `0.689` Mil / `2.780` Max AB.
  - `F100-PW-100` (F-15A): AB `23,840 lbf` (`10,814 kgf`), Mil `14,690 lbf` (`6,663 kgf`), Wt `3,036 lb` (`1,377 kg`), T/W `7.85`.
  - `F100-PW-200` (F-16A): AB `23,830 lbf` (`10,809 kgf`), Mil `14,670 lbf` (`6,654 kgf`), Wt `3,067 lb` (`1,391 kg`), T/W `7.77`.
  - `F100-PW-220` (F-15C/E, F-16C): F-15C AB `23,450 lbf` (`10,637 kgf`), Mil `14,370 lbf` (`6,518 kgf`), Wt `3,200 lb` (`1,451 kg`), SFC `0.67` MaxCont / `0.72` Mil / `2.29` Min AB / `2.17` Max AB.
  - `F100-PW-229` (F-15E / F-16C Blk 52): `29,100 lbf` (`13,200 kgf`).
  - `F110-GE-100` (F-16C): AB `24,850 lbf` (`11,272 kgf`), Mil `14,880 lbf` (`6,749 kgf`).
  - `F110-GE-400` (F-14D): AB `26,950 lbf` (`12,224 kgf`), Mil `16,333 lbf` (`7,409 kgf`), Wt `4,183 lb` (`1,897 kg`), SFC `0.576` (`0.57` Min) / `0.688` Mil / `2.104` Max AB.
  - `F404-GE-400` (F/A-18A): AB `16,000 lbf` (`7,257 kgf`), Dry wt `2,116 lb` (`960 kg`).
  - `J93-GE-3` (XB-70A): Single-spool, AB `28,000 lbf` (`12,701 kgf`), Min SFC `~0.70`, PR `8.75` (`11` stg), Airflow `261 lb/s` (`118.4 kg/s`) at `6,825 RPM`, Mach `3.2` / `95,000 ft`.
  - `Olympus 593` (Concorde): Twin-spool, PR `15.5`, `14` stages.
- **Western Europe**:
  - `RM6C` (J35F): AB `7,937 kgf` (`7,750–7,830` alt), Mil `5,772`, Wt `1,770 kg`, SFC `1.816` AB / `0.940` (`0.930`) Mil, PR `10` (`8.25`), Air `83` (`78`) kg/s, `16` stg.
  - `Avon Mk.301 / Mk.302` (Lightning F.3/F.6): AB `7,421 kgf`, Mil `5,715 kgf`, Wt `1,726 kg`, T/W `4.30`, SFC `1.85` AB / `0.95` Mil, OPR `8.43`, `16` stg.
  - `Atar 9B` (Mirage IIIC): AB `6,000 kgf`, Mil `4,250`, Wt `1,350 kg`, SFC `2.17` AB / `1.04` Mil / `0.94` Min, PR `5.5`, Air `68 kg/s`.
  - `Atar 9C` (Mirage IIIO/E): AB `6,000 kgf`, Mil `4,280`, Wt `1,413 kg`, SFC `2.033` AB / `1.016` Mil, PR `5.55`, Air `68 kg/s`.
  - `Atar 9K50` (Mirage F1): AB `7,200 kgf`, Mil `4,900`, Wt `1,574 kg`, SFC `1.99` AB / `0.98` Mil, PR `6.15`, Air `71.6 kg/s`.
  - `Spey Mk.168 / 202` (F-4K/M): AB `9,305.4 kgf` (`20,515 lbf`), Mil `5,692.6 kgf` (`12,250 lbf`), Wt `1,857 kg`, SFC `1.95` AB / `0.77` Mil / `0.63` Min, PR `19.5`, Bypass `0.7`, Air `95 kg/s`, `17 stg / 2 spool`.
  - `RB.199 Mk.104` (Tornado ADV): AB `7,438.9 kgf`, Mil `4,127.7 kgf`, Wt `975.7 kg`, SFC `2.50` AB / `1.15` Mil / `0.65` Min, PR `23.1`, Bypass `1.08`, Air `70 kg/s`, `12 stg / 3 spool`.
  - `M53 / M53-5 / M53-P2` (Mirage 2000): `M53-5` AB `9,000`, Mil `5,550`, Wt `1,450 kg`, SFC `2.05 / 0.87`, PR `9.0`, Bypass `0.35`, Air `86`; `M53-P2` AB `9,700`, Mil `6,560`, Wt `1,500 kg`, SFC `2.04 / 0.88`, PR `9.8`, Bypass `0.36`, Air `94`.
  - `EJ200 Mk.100`: AB `9,000`, Mil `6,000`, Wt `1,037 kg`, OPR `25.2`, Bypass `0.4`, TIT `1,755 K` (vs `R13/R25` `~1,300 K`).

### 2.3 Internal Fuel Endurance, Spool-Up, Interlocks & Inlets
- **Static Fuel Endurance (`status/2115706190495715757`)**:
  - `MiG-23ML` (`3,694 kg`): Cruise `52.3 min` (`0.80`) | Mil `27.0 min` (`0.96`) | Min AB `13.9 min` (`1.50`) | Max AB `8.7 min` (`1.96`, `25,480 kg/h`).
  - `MiG-23MF` (`4,084 kg`): Cruise `56.4 min` (`0.82`) | Mil `31.1 min` (`0.95`) | Min AB `16.7 min` (`1.50`) | Max AB `9.8 min` (`2.00`, `25,000 kg/h`).
  - `MiG-23BN` (`4,670 kg`): Cruise `88.9 min` (`0.75`) | Mil `37.3 min` (`0.94`) | Min AB `18.9 min` (`1.50`) | Max AB `13.5 min` (`1.80`, `20,700 kg/h`).
  - `MiG-21bis` (`2,400 kg`): Mil `36.6 min` (`0.96`) | Min AB `16.0 min` (`1.70`) | Max AB `9.3 min` (`2.25`) | **ChR** `6.1 min` (`3.34`, `23,714 kg/h`).
  - `MiG-29 9.12` (`3,376 kg`): Mil `26.1 min` (`0.77`) | Min AB `19.4 min` (`0.93`) | Max AB `6.0 min` (`2.05`, `34,030 kg/h`).
  - `Su-27S` (`9,400 kg`): Cruise `112.2 min` (`0.67`) | Mil `48.4 min` (`0.75`) | Min AB `35.9 min` (`0.93`) | Max AB `11.8 min` (`1.92`, `48,000 kg/h`).
  - `F-4J` (`13,586 lb`): Mil `40.9 min` (`0.840`) | Max AB `11.6 min` (`1.967`).
  - `F-15C` (`14,078 lb`): MaxCont `67.8 min` (`0.67`) | Mil `39.9 min` (`0.72`) | Min AB `8.6 min` (`2.29`) | 5-Min AB `8.2 min` (`2.17`).
  - `F-14A` (`16,158 lb`): MaxCont `71.1 min` (`0.631`) | Mil `57.0 min` (`0.689`) | Max AB `8.3 min` (`2.780`).
  - `F-14D` (`16,158 lb`): MaxCont `57.3 min` (`0.576`) | Mil `43.1 min` (`0.688`) | Max AB `8.5 min` (`2.104`).
  - `Lightning F.6` (`4,540 kg`): Mil `25.1 min` (`0.95`) | Max AB `9.9 min` (`1.85`).
- **Spool-Up & Interlocks**: `R11F-300` idle-to-Mil `11–14 s` / idle-to-AB `<= 20 s` (VEN lag, `<= 17 s` 0/neg-G); `R-95Sh` (`Su-25`, non-VEN) `~5.5–7.5 s` (`status/2034578779314495616`). `R29-300` idle `n1` vs alt: `0 km = 44%`, `4–6 km = 57%`, `10 km = 70%`, `>= 13 km = 100%` (`status/2007818128336797758`); high-Mach coast-down interlock holds `97 ± 1%` RPM at idle `> M 1.5` air / `> M 1.15` ground (`F100-PW-200` `> M 1.1`, `J79` `T2` CIT reset).
- **Supersonic Inlets**: `MiG-23` 4-shock (`3 oblique + 1 normal`, sharp lips + 2 guide vanes; deleted on `MiG-23BN`) vs `F-4` 3-shock (`2 oblique + 1 normal`); single-angle cone (`F-104/Lightning/B-58/Mirage III/F1`) vs double-angle cone (`Mirage 2000/Su-7/9/Tu-128/Yak-28P`); `J79` `LBDN` (`-5`) gave `+2%` M2 AB thrust & `+10%` subsonic range (`MGEN` on `-10/-17/-19`).

### 2.4 Mid-1950s Compressor Design (`R11F-300` vs `J79`) & High-PR Supersonic-Cruise Turbojets
Sources: `status/1818276491664425278`–`1818285332682670279`, `status/1818399815480623356`–`1818879833155186779`, `status/1765132736723886411`–`1765151427981193423`, `status/1840860494262878667`, `status/1957758308309176798`.

- **`R11F-300` vs `J79` Compressor & Nozzle Comparison**:
  - **PR / Stages / Loading**: `R11F-300` achieved `PR = 8.9` in `6` twin-spool stages (`3+3`, first `4` stages supersonic with `1st-stage` blade-tip `M 1.36`) — `1.48 PR/stage` (later `R13/R25-300` `PR = 9.25 / 9.55` in `3+5` stages + casing treatment). `J79-GE-5` to `-17` used `17` subsonic stages (`VIGV` + `VSV` in first `6` stages) for `PR = 12.1–13.5` (`0.72–0.79 PR/stage`). Other 1950s peers: `Atar 9B/C` `PR 5.50` (`9` stg), `Avon Mk.301R/RM6C` `PR 9.1–10` (`16` stg, `VIGV` + bleed), `AL-7F-1` `PR 9–9.5` (`9` supersonic stg, single `VSV` + casing treatment + bleed), `J57-P-20` `PR 12.5` (`9+7` stg), `J75-P-19W` `PR 12.0` (`8+7` stg).
  - **T/W Rankings**: `R11F2-300` `5.98`, `R11F-300` `5.40`, `AL-7F-1` `4.78`, `J79-GE-8` `4.71`, `Atar 9B` `4.44`, `RM6C` `4.38`, `J79-GE-5B` `4.29`, `Atar 9C` `4.25`, `J75-P-17` `4.17`.
  - **SFC & Nozzle Complexity**: Supersonic compressor traded range for T/W (`R11` min SFC `0.89–0.91` vs `J79-GE-8/11/15` `0.78` and `-10/17/19` `0.76`). `R11F-300` used a light nozzle whose actuator ring wasn't directly linked to the flaps (subsonic efficiency penalty); `J79-GE-5` (`B-58A`) used a complex low-base-drag nozzle. Early-model turbine inlet temperatures were `~877–924 °C`.
- **High-PR & Efficient Turbojets Sub-Thread (`J93-GE-3`, `Olympus 593`, `RD-36-51A`)**:
  - **`J93-GE-3` (`XB-70A`)**: Single-spool `Mach 3.2` afterburning turbojet; `28,000 lbf` SLS max thrust, `95,000 ft` ceiling, `PR = 8.75` (`11` stg), `261 lb/s` airflow at `6,825 RPM`, 2-stage air-cooled turbine, independent guided-expansion C-D nozzle (`7%` primary cooling bleed at max AB, up to `20%` for inlet matching). DTIC `Fig. 7` plots `~0.70` minimum hourly SFC *(note: parent commenter `@breadbasketbomb` mistakenly wrote `"hustler"` instead of Valkyrie)*.
  - **`Olympus 593` (`Concorde`)** & **`RD-36-51A` (`Tu-144D`)**: Highest-PR turbojets cited by `@BaA43A3aHY` (`status/1818419436925182035` — note tweet typed `"Tu-114D"` for `Tu-144D`). `Olympus 593`: `PR = 15.5` (`14` stages). `RD-36-51A`: `PR = 15.8` (`14` stages), take-off SFC `0.88 kg/kgf/h` (`status/1818879833155186779`), non-afterburning (short duct) with fixed central plug + translating outer nozzle cowl.
- **`Tu-144D` vs `Concorde` Table (`status/1765132736723886411`–`1765151427981193423`)**:
  - `Concorde`: Cruise `2,200 km/h`, approach `300 km/h`, runway `3,500 m`, range `6,300 km` (`90–108` pax), `L/D = 7.2 / 10` (supersonic/subsonic; Concorde B projected `~7.69`).
  - `Tu-144D` (`RD-36-51A`, `"57"` engines, `C_R = 1.27`): `G_TO = 207 t`, cruise `2,300 km/h`, approach `280 km/h`, runway `3,400 m`, range `6,300 km` (`70–150` pax), `L/D = 7.6 / 12` (flight `7.2 / 12`, max `~8.0`). *("61" `RD-36-61`: `G_TO = 205 t`, `C_R = 1.23`, runway `3,380 m`, `120–150` pax, `L/D = 7.8 / 12`.)* `Tu-144S` used afterburning `NK-144A` turbofans with multi-petal nozzles.
- **Axisymmetric Spike Inlets (`BAC TSR-2`) & `B-58C / J58`**:
  - `status/1840860494262878667` explicitly includes **`BAC TSR-2`** in `@BaA43A3aHY`'s TsAGI axisymmetric external-compression spike-inlet list alongside `MiG-21`, `Su-7/9/11/17`, `Yak-28`, `Tu-128`, `F-104`, `B-58`, `F-111`, `Mirage`, `Lightning`, `La-250`, `Ye-150/152`, `SR.177`, and `Bristol T.188`.
  - Proposed `B-58C` (`J58`) featured double-angle inlet spikes + plug nozzles (`status/1765135979872940277`, `status/1957758308309176798`).

---

## 3. Master Aircraft Weights, Fuel Capacities, Wing Areas & Loadings

Fuel densities (`status/1750178556045402119`, `status/2131052631300665760`): `T-1 = 0.830 kg/L`, `TS-1/RT = 0.785 kg/L`, `T-2 = 0.773 kg/L`, `JP-4 = 0.7789 kg/L`, `JP-5/8 = 0.8148 kg/L`, `AVTUR = 0.7726 kg/L`.

- **MiG-23 Internal Fuel Breakdown (`ρ = 0.83 kg/L`, `status/1752964209346859366`)**:
  - `MiG-23UB`: `3,520 kg / 4,240 L` (Tank #1 `1,010 kg`, #2 `720 kg`, #3 `620 kg`, #4 `390 kg`, Wing inbd `235 kg`, Wing outbd `355 kg`, Center `110 kg`, Unusable `80 kg`).
  - `MiG-23MF`: `4,075 kg / 4,910 L` (#1 `1,610 kg`, #2 `722 kg`, #3 `614 kg`, #4 `390 kg`, Wings/Center `739 kg`).
  - `MiG-23ML/MLD`: `3,685 kg / 4,440 L` (Tank #4 deleted = `0 L`).
- **Combat Weights (`status/1752958822308557215` thread, `status/2096540257751605583`, `status/1750169816575390149`)**:
  - `MiG-21` (`23 m²`): `F` `4,871 / 1,846 kg`, `F-13` `4,980 / 1,940 kg`, `PF` `5,150 / 2,120 kg`, `PFM` `5,150 / 2,120 kg`, `R` `5,340 / 2,320 kg`, `M` `5,584 / 2,224 kg`, `MF` `5,601 / 2,224 kg`, `bis` `5,843 / 2,400 kg` (`7,659 kg` w/ 5 min AB + 2× R-13M, `T/W 0.927`, `W/S 333`).
  - `MiG-23` (`37.2 m²` at `16°`, `34.16 m²` at `45°` ref): `M` `10,890 / 4,514–4,773 kg`, `MF` `10,860 / 4,075 kg`, `ML` `10,230 / 3,685 kg`, `MLD 23-22A` `10,150 / 3,685 kg`, `MS` `10,430 kg`, `BN` `10,476 kg`, `UB` `10,945 / 3,520 kg`.
  - `MiG-29 9.12` (`38.06 m²`): Empty `10,900 kg`, fuel `3,300–3,350 kg` (`3,899–4,300 L`), `13,625 kg` w/ 2× R-27R + 4× R-73 + 50% fuel (`T/W 1.218`, `W/S 358`). `9.13S`: `11,200 / 3,540 kg`.
  - `Su-27S/SK` (`62.0 m²`): Empty `16,380` (`SK` `16,870`) kg, fuel `9,400 kg` (`11,965 L`); `21,138 kg` w/ 5 min AB + 4× R-73 (`T/W 1.183`, `W/S 341`).
  - `MiG-31` (`61.6 m²`): Empty `23,280 kg`; `30,861 kg` at 50% TS-1 clean.
  - `Su-15UT/TM`: `TM` empty `10,800 kg`, `6,860 L` fuel, `36.6 m²`; `UT` `6,030 L`.
  - `Su-17`: `M` `9,862 / 4,340 L`, `M2` `10,600 / 4,550 L` (`38.5 / 34.45 m²`), `M3` `10,730 / 4,870 L`, `M4` `10,445 / 4,600 L` (`36.5 m²`).
  - `F-4` (`49.24 m²`): `B` `12,534–12,882 / 5,868 kg`, `N` `13,542 kg`, `J` `14,152` (or `13,800`) kg, `S` `14,571 kg`, `C` `13,440 / 5,877 kg`, `D` `13,338 kg`, `E Blk 41` `14,187 / 5,476 kg`, `E Blk 51` `14,718 kg`.
  - `F-104` (`18.22 m²`): `A` `5,775 / 2,642 kg`, `C` `5,787 / 2,642 kg`, `G` `6,239 / 2,642 kg`, `S-ASA-M` `6,760 / 2,642 kg`.
  - `F-106A` (`64.83 m²`): Basic `11,186` (`1964`) / `11,521` (`1973`) / `11,710 kg` (`1985`), fuel `4,464 kg`.
  - `F-8A–J` (`34.84 m²`): Combat `24,043–26,753 lb` (`T/W 0.665–0.709`, `W/S 313–348 kg/m²`).
  - `F-15A/C`: Operating `27,500 / 28,500 lb`, fuel `11,505 / 13,455 lb`; `F-16A Blk.15`: `7,218 / 3,161 kg` (`27.87 m²`); `F-14A/D`: Op `41,068 / 43,735 lb`, fuel `16,200 lb`; `F/A-18A`: Op `24,500 lb`, fuel `10,805 lb`.
  - `Mirage IIIC/O/E` (`34.85 m²`): `6,030/2,131`, `6,880/2,320`, `7,050/2,614 kg`; `Mirage F1AZ/C` (`25.0 m²`): `7,543 / 3,376 kg` (`C` `7,400 kg`); `Mirage 2000C`: `7,500 kg` / `3,950 L`; `J35D/F Draken` (`49.2 m²`): `7,425` / `8,250 kg`, fuel `2,178 kg`; `JA 37 Viggen`: `9,500–10,600 kg` / `~5,000–5,600 L`; `Lightning F.3/F.6` (`44.08 m²`): `12,188 / 2,359 kg` (`F.3`), `12,591 / 4,540 kg` (`F.6`); `Tornado IDS/F3`: `13,890 / 6,230 L` (`IDS`), `14,500 / 6,900 L` (`F3`).

---

## 4. Aerodynamics, Stability & Structural Envelopes

- **`L/D_max` (`status/1748716466487058569`)**: `F-111D (16°)` `15.8`, `Su-25` `13.2` clean / `11.4` combat, `MiG-23ML` `12.1` (`16°`) / `8.3` (`45°`) / `6.4` (`72°`), `Su-27` `11.6`, `MiG-29` `10.4`, `F-105D` `10.4`, `F-5E` `10.0`, `Su-24` `9.5` (`16°`) / `7.0` (`45°`) / `5.5` (`69°`), `F-104G` `9.2`, `F-4E` `8.58`, `MiG-25RB` `7.6` subsonic / `4.2` supersonic.
- **TsAGI Variable-Sweep `Cd0(M)` (`status/1762380766040801673`)**:
  - `15°`: `0.0155` (`M0.5`) → `0.036` (`M1.0`) → `0.044` (`M1.2`).
  - `25°`: `0.0155` (`M0.5`) → `0.031` (`M1.0`) → `0.041` (`M1.3`).
  - `40°`: `0.0160` (`M0.5`) → `0.025` (`M1.0`) → `0.036` (`M1.2`) → `0.033` (`M2.0`).
  - `55°`: `0.0165` (`M0.5`) → `0.021` (`M1.0`) → `0.032` (`M1.35`) → `0.027` (`M2.0`).
  - `70°`: `0.0175` (`M0.5`) → `0.019` (`M1.0`) → `0.026` (`M1.5`) → `0.023` (`M2.2`).
  - NASA CR-2144 clean `Cd0`: `F-4C` `0.0183`, `F-104A` `0.0150`, `MiG-21UM` (w/ 2× R-3S) `0.0168`.
- **MiG-23 Structural & Airfoil Evolution (`status/1767894894444462091`, `status/1774518061964521807`, `status/1748700546033172684`)**:
  - Wing sweep limits: `16°` (`M 0.85` / `850 km/h`, up to `M 1.2` / `800 km/h` permitted w/ reduced `n`), `45°` (`M 1.5` / `1,350 km/h`), `72°` (`M 2.35` placard — thrust-limited `M 2.54–2.6`; `1,350 km/h` on M, `1,400 km/h` on ML/MLD). SL max `M 1.15`.
  - Structural G limits: early `MiG-23M` `7.5G` → restricted `4–5G` (carry-through cracks) → restored `7.5G`; `MiG-23MF` `8.0G`; `MiG-23ML/MLD` `8.5G` (`M <= 0.85`), `7.5G` (`M > 0.85`), `7.0G` (supersonic w/ stores).
  - `MiG-23MLD` (`23-18`) high-AoA mods: `PVD-VG` pitot vortex generators + wing-glove lambda notches + deactivated `20°` LEDFs raise limit AoA from `28–32°` ind. (`~17–19°` true) to **`~50°` ind.**.
- **Directional Stability (`status/1763599850469859781`, `status/1870498806934851996`, `status/1873646758934557157`)**:
  - `MiG-23ML` `m_y^β` (clean, ventral fin down): `-0.0033` (`M0.3–0.6`) → `-0.0043` (`M1.25`) → `-0.0023` (`M2.35`) → `-0.0020` (`M2.5`). Drops to `-0.0017` at `M2.35` w/ 4 missiles, or `-0.0006..-0.0012` w/ fin folded + 2 missiles + 3× tanks.
  - `Su-17`: severe `Cn_β` loss / yaw departure above `18–20°` AoA.
  - `MiG-31`: leeward nose spoiler for high-AoA lateral/directional stability.

---

## 5. Flight Performance Benchmarks (STR, ITR, Climb & Acceleration)

- **Sustained Turn Rates (`STR`, `status/2087969724994928930`, `status/2129233512255619169`, `status/2130594734855147881`, `status/1958426789090664789`, `status/1907117293533888629`, `status/1936811832850923727`)**:
  - `MiG-23ML` (`33°`): `~16.8` (`SL`) / `15.8` (`3.3k`) → `11.6` (`15k`) → `7.5 °/s` (`25k`); (`45°`): `14.3` → `9.8` → `6.1 °/s` (`13.42 °/s` at `1 km`, `12,703 kg`; `MF` `12.12`, `UB` `10.37`).
  - `MiG-21bis` (`ChR` / `PF`): `13.0 / 12.4` (`3.3k`) → `9.8 / 9.5` (`15k`) → `6.2 / 5.9 °/s` (`30k`). `MiG-21F-13`: `9.8` (`5 km`) → `5.3` (`10 km`) → `3.7` (`12 km`) → `1.8 °/s` (`15 km`).
  - `MiG-29 (9.12)` (clean / armed): `19.1 / 16.7` (`3.3k`) → `13.3 / 11.9 °/s` (`15k`).
  - `MiG-31` (clean, `30,861 kg`): `11.2` (`3.3k`) → `7.0` (`16.4k`) → `2.7 °/s` (`32.8k`); `5.0G` max armed.
  - `Su-15UT / TM` (`1 km`): `n = 5.15 / 5.50` clean, `n = 4.75 / 5.10` w/ `2× R-98`.
  - `Tornado F3` (`60% fuel, 4× AIM-9L`): `15.0` (`SL`) → `12.75` (`5k`) → `10.65` (`10k`) → `8.85 °/s` (`15k`). (`IDS` at `5k`: `12.8 °/s`.)
  - `JA 37 Viggen` (`40% fuel, 4× AAM`): `13.2` (`SL`) → `11.5` (`5k`) → `9.85` (`10k`) → `8.35` (`15k`) → `5.9` (`25k`) → `3.7 °/s` (`35k`).
  - `F-5E` (`50% fuel, 2× AIM-9J`): `13.2` (`5k`) → `11.4` (`10k`) → `9.8` (`15k`) → `7.1 °/s` (`25k`).
  - `F-4J` (`37,500 lb`): `15.3` (`SL`) → `11.7` (`10k`) → `8.5` (`20k`) → `4.4` (`35k`) → `2.25 °/s` (`45k`); `F-4B`: `14.7 / 11.1 / 7.8 / 4.05 / 1.9 °/s`; `F-4E Blk 51`: `14.45 / 11.1 / 6.8 °/s` (`SL/10k/25k`).
  - `F-15A / C`: `18.75 / 17.85` (`SL`) → `7.7 / 7.3 °/s` (`30k`); `F-16A Blk.15`: `20.1` (`3.3k`) → `14.3` (`15k`) → `8.5 °/s` (`25k`); `F-16C Blk.50/52`: `21.7 / 21.4` (`SL`) → `8.2 / 7.9 °/s` (`30k`); `Mirage 2000C`: `17.8` (`SL`) → `12.0` (`15k`) → `6.6 °/s` (`30k`).
- **Max Instantaneous Turn Rates (`ITR` at `5,000 ft`, `status/2130626392513745112`)**:
  - `Mirage 2000C` `~27.0 °/s` (`29.5` SL → `15.0` 30k), `F-16C Blk 50/52` `~22.7 °/s`, `MiG-23MLD (33° / 45°)` `21.50 / 20.41 °/s` (`8.5G`), `F-4S` `20.02`, `F-4E Blk 51` `19.90`, `F-4B` `19.88`, `F-4D` `19.51`, `F-4J Blk 28/46` `18.69 / 18.01`, `F-4E Blk 41` `18.11`, `F-105D` `17.1 °/s`.
- **Supersonic Acceleration Benchmarks (`H = 12.2–13 km / 40,000 ft`, `status/2083577003697918247`, `status/2098510342347174368`, `status/2096938838820057221`)**:
  - `F-104S` (`M0.90 → 1.5 / 1.95 / 2.20`): `226 / 307 / 360 s`; `Lightning F.6` (`M0.90 → 1.5 / 1.95 / 2.10`): `229 / ~310 / ~360 s`.
  - `MiG-23MS` (`13,400 kg`): `M1.2 → 2.30` in `280 s` (`400 s` from `M0.85`); `MiG-21bis` (`7,500 kg`): `M1.2 → 2.00` in `256 s`; `JA 37 Viggen`: `M0.90 → 1.85` in `~350 s`.
  - `F-15A` clean (`38,000 lb`, `M0.82`): `M1.5` `88 s`, `M2.0` `183 s`, `M2.30` `335 s` (`4× AIM-7 + 4× AIM-9`: `145 s` to `M1.5`, `376 s` to `M1.91`); `F-15E (PW-229)` clean: `69 s` to `M1.5`, `115 s` to `M2.0`.
  - `F-104A` (`J79-19`, `35,000 ft`, `M0.90 → 2.00`): `112.5 s` (`16,800 lb`) to `136.5 s` (`19,200 lb`).
  - Low-alt `1 km`, `600 → 1,300 km/h`: `MiG-23ML` `~38 s`, `MiG-21bis` `~42 s`.
- **`F-4E Blk 31` Climb Rate (`41,185 lb` clean, `status/1836024515907785109`)**: `37,500 ft/min` (`5k`), `33,500` (`10k`), `24,500` (`20k`), `15,600` (`36k` at `M1.55–1.60`, `0` at `M2.07`), `10,800` (`40k` at `M1.48–1.60`, `0` at `M2.06`).

### 5.1 MiG-25PD/PDS vs. MiG-31 Operating Envelopes, G-Loads, Acceleration & Zaslon 10-Target Test
Sources: `@mrrpmia` (`https://x.com/mrrpmia/status/2137923483011269004`–`2137928042714730824`) & `@BaA43A3aHY` (`status/2137935701681279479`, `status/2138267414240592114`).

| Parameter | `MiG-25PD/PDS` (`FIG. 1` / `FIG. 10`) | `MiG-31` (`Рис. 3.1` / `Fig. 4.9`) |
| --- | --- | --- |
| High-Speed IAS / Mach Limit | `1,200 km/h` (`M 1.71` @ `10 km`; `1,000 km/h` & `M 1.5` w/ drop tank); `M 2.83` (`H = 16.7–21.6 km`) | `1,500 km/h` to `8 km` (`M 1.88`), stepping to `1,200 km/h` (`12–17.3 km`); `M 2.83` |
| Min Evolutionary IAS | `400 km/h` (`0–16 km`); `500–600 km/h` upper boundary | `450 km/h` (`0–5.3 km`) → `500 km/h` (`5.3–10 km`) |
| Service Ceiling (AB) | `22.4 km` clean (`24 t`), `21.5 km` (`4× R-40`, `25.8 t`), `21.0 km` (`2× R-40 + 4× R-60`, `25.2 t`) | `20.9 km` @ `M 2.50` / `20.6 km` @ `M 2.35` / `19.1 km` @ `M 2.83` (`4× R-33`, `29 t`) |
| Dry Mil Envelope (`33 t`) | — | Peak `~10.5 km` @ `M 0.90`; `H = 0` @ `M ~0.98–1.0` |
| Operational G-Limit (`n_y макс^э`) | `4.5 G` across envelope (`30 tf`: `3.0 G` avail. @ `20 km` `M 2.4`, `4.05 G` @ `M 2.83`) | `5.0 G` (`M < 0.80` & `M > 1.45`), `4.5 G` (`M 0.80–1.45`; `35 t`: `5.0 G` @ `15 km M 2.13` & `18 km M 2.77`) |
| Sustained G (`Fig. 4.10`, `34 t` AB) | — | `1 km M0.78`: `4.5 G` \| `5 km M0.94`: `3.3 G` \| `10 km M1.88`: `2.7 G` \| `15 km M2.0 / 2.3`: `1.35 / 1.6 G` |

- **Acceleration (`Fig. 4.3`, `FIG. 14`, `FIG. 15`, & `H = 8 km` Overlay)**:
  - **`H = 8 km` (`M 0.80 → 1.40`)**: `MiG-25PD` (`4× R-40D`, `30 t`) `0 → 10 s` (`M0.90`) → `29 s` (`1.00`) → `55 s` (`1.10`) → `77 s` (`1.20`) → `98 s` (`1.30`, `~32.5 km`, `~0.95 tf` fuel) → `120 s` (`1.40`) vs. `MiG-31` (`clean`, `31 t`) `0 → 10 s` (`0.90`) → `20 s` (`1.00`) → `40.5 s` (`1.20`) → `61 s` (`1.40`) → `71 s` (`1.50`) → `76 s` (`1.55`).
  - **`H = 2 km` (`MiG-31` clean, `31 t`)**: `M 0.51 → 0.60 / 0.80 / 0.90` in `~6 / 18 / 24 s`.
  - **`H = 18 km` (`M 2.35 → 2.60`)**: `MiG-25PD` (`4× R-40`, `25 t`) `~75 s` upper / `~90 s` lower boundary (`0.77–0.93 tf` from `M 2.2`, `60–75 km`) vs. `MiG-31` (`4× R-33`) `~160 s`. Low-alt (`< 5 km`): `MiG-25` `15–20 IAS/s` vs. `MiG-31` `19–20.5 IAS/s`.
- **`RP-31 Zaslon` 10-Target Flight Test (Feb 15, 1978, `status/2137928042714730824`)**: Across 10 inbound targets (`20–65 km` cross-range), initial detection marks span `~155–200 km` and continuous simultaneous tracks establish at `~110–160 km` (`#2` `200 / 160 km`, `#3` `193 / 140 km`, `#1` `190 / 127 km`, `#4` `190 / 130 km`, `#8` `187 / 160–118 km`, `#7` `180 / 146 km`, `#10` `180 / 112 km`, `#6` `156 / 122 km`, `#9` `155 / 110 km`).

---

## 6. Air-to-Air Weapons & Ground C2

- **SARH / Mid-Range IR (`R-23` Family)**: `R-23R` (`~13 km` SL / `25 km` high alt head-on; `3.5–4 km` SL / `10–11 km` at 15 km / `15 km` at 18 km tail-on; `VVS-Nr.: B 452266` polar `@mrrpmia status/2133572267611492523`: `8.5 km` SL → `25 km` cap at `7.5–20 km` front, `~5 km` at `15 km` → `11–12.5 km` at `20–23 km` rear, `~7.6 km` at `5 km` under active jamming; matches `AIM-7E-2`), `R-23T` (`5 km` alt polar: `8.2–8.7 km` rear, `5.2–6.0 km` dry / `7+ km` AB beam, `1.8–2.1 km` dry / `5.3 km` AB front), `R-24R` (`~18 km` SL / `33–34 km` at 10–18 km head-on; `6 km` SL / `12–13 km` at 15 km / `19–20 km` at 18 km tail-on; `243 kg`, `35 kg` WH; `<= 5G` target), `AIM-7F` (`18 km` SL / `45 km` high alt).
- **IR**: `R-3S` (`3.0–3.2 km` rear), `R-13M` (`4.2–4.3 km` rear; matches `AIM-9H`), `R-60/M` (`43.5 kg`, `2,095 × 120 mm`, `3.0 / 3.5 kg` WH, `600 m/s`, `~2.3 km` beam / `4.3–4.4 km` tail, `<= 8G` target, `<= M1.75` launch; Hungarian MiG-21bis A/G dive `20–30°`, `1.9–2.4 km` slant), `R-73` (`105 kg`, `7.4 kg` WH, cleared on `23-18` MLDs via `AKVS` + `P-72-1D` in 1984), `AIM-9L` (`2.5 km` at `25–30°`, `4.7 km` at `60°`, `6.2 km` at `120°`).
- **Ground C2**: Syrian `Vektor-2VE` (`status/2063013647723430365`): `14` SAM sites + `6` interceptors, `40` tracks over `250 km`.

---

## 7. Confirmed Gaps (Not Covered by `@BaA43A3aHY`)
No dedicated data posted yet for **`D-30F6`** (`MiG-31`), **`8TP / 8TK`** (`MiG-31` IRST) or full **`RP-31 Zaslon`** manual (`@mrrpmia status/2137928042714730824` future topic), **`R-195`** (`Su-25`), **`NK-25 / NK-32`** (`Tu-22M3 / Tu-160`), **`R27V-300 / RD-36-35FV`** (`Yak-38` lift jets), **`Pegasus`** (`Harrier`), **`Olympus 22R`** (`TSR-2`), or **ground SAM / Soviet naval radar parameters**.
