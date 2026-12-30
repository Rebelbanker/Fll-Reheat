# Stage 0 baseline: what the AI does today

Recorded 2026-12-04 on the code as of Stage 0 (after the no-controller spotting fix, before any Stage 1 change).
Reproduce with `npm run lab` (20 runs per fight; same seeds, same numbers). Compare later stages against this file.
The 11 fights give the same results with and without the spotting fix, because both sides have a ground controller in all of them.

## What stands out

1. **Enemy fighters are far too fast down low.** At 500 ft the AI reaches: MiG-23MLD 1,090 kt (published about 730 to 755), MiG-29 1,156 (810), Su-27S 1,222 (about 750), MiG-31 1,539 (810), F-4J 995 (about 760). Published figures are the working values in `claude/AI-AIRCRAFT-DOSSIER.md`.
2. **No fighter follows a target below about 1,300 ft.** The chase aim point has a floor of 400 m. The MiG-31 never aims below 8,000 m, so it climbs away while chasing a low target.
3. **Patrols never settle.** The patrol mode uses 72 % of full-reheat thrust, so a patrolling fighter keeps accelerating (MiG-29: about 860 kt and 16 minutes of fuel).
4. **A passive TSR-2 at 200 ft is not safe.** Runs in which it is shot down: MiG-23 chase all, MiG-29 head-on all, MiG-29 chase 7 in 10, Yak-38 head-on 7 in 10, MiG-31 none. It uses no countermeasures and does not manoeuvre.
5. **In head-on pair fights the Lightnings lose badly to the MiG-29 and Su-27** (1.3 and 1.9 of 2 aircraft per fight; the Soviets lose none), beat the Yak-38 and MiG-31, and mostly draw with the MiG-23.
6. **Countermeasures defeat most missiles** in fighter-against-fighter fights with the MiG-23, MiG-29 and Su-27 (76 to 100 % decoyed).
7. **Nobody sees directly behind** beyond 0.3 km. From 5,000 m the Yak-38, MiG-23, Lightning and Sea Harrier never find a target at 60 m. Eyes use the target's side area from every direction.
8. No aircraft flew into the ground in any of the 220 runs.

The 12 km MiG-31 chase never fires because that start is next to the MiG-31's 11 km minimum missile range; the 40 km chase is the fairer one (about 2 missiles a run, none hit).

## Full report

Runs per fight: 20.

### Spotting with no controller

Farthest range (km) at which each type picks up a silent, non-reheating TSR-2, and by what.

- **head-on:** Ahead, coming at it, both 5,000 m
- **tail:** Ahead, flying away, both 5,000 m
- **beam:** 45° right, crossing, both 5,000 m
- **look-down:** Target at 60 m, fighter at 5,000 m, head-on
- **low-low:** Both 150 m, head-on
- **behind:** Directly behind, same height

| Type | head-on | tail | beam | look-down | low-low | behind |
|---|---|---|---|---|---|---|
| yak-38 | 17.8 visual | 17.8 visual | 17.8 visual | - | 17.8 visual | 0.3 visual |
| mig-23mld | 29.0 radar | 29.0 radar | 29.0 radar | - | 17.5 visual | 0.3 visual |
| mig-29 | 41.3 radar | 41.3 radar | 41.3 radar | 18.5 radar | 21.3 radar | 0.3 visual |
| su-27s | 53.3 radar | 53.3 radar | 53.3 radar | 27.3 radar | 30.3 radar | 0.3 visual |
| mig-31 | 82.5 radar | 82.5 radar | 82.5 radar | 49.5 radar | 53.0 radar | 0.3 visual |
| lightning-f6 | 22.3 visual | 22.3 visual | 22.3 visual | - | 22.3 visual | 0.3 visual |
| f-15c | 92.3 radar | 92.3 radar | 92.3 radar | 71.3 radar | 73.8 radar | 0.3 visual |
| f-4j | 46.0 radar | 46.0 radar | 46.0 radar | 22.8 radar | 25.5 radar | 0.3 visual |
| tornado-f3 | 77.8 radar | 77.8 radar | 77.8 radar | 47.5 radar | 51.0 radar | 0.3 visual |
| sea-harrier | 26.5 radar | 26.5 radar | 26.5 radar | - | 20.5 visual | 0.3 visual |

### Movement

| Type | Chase speed 500 ft (kt) | Chase speed 30,000 ft (kt / Mach) | Chase burn 500 ft (kg/min) | Patrol speed (kt) | Patrol burn (kg/min) | Fuel at spawn (kg) | Patrol endurance (min) | Break turn (deg/s) | Speed lost in 6 s break (kt) | Best climb (m/s) |
|---|---|---|---|---|---|---|---|---|---|---|
| yak-38 | 572 | 514 / 0.87 | 99 | 519 | 55 | 1,950 | 35 | 9.1 | 50 | 101 |
| mig-23mld | 1,090 | 974 / 1.65 | 402 | 665 | 143 | 3,500 | 25 | 13.6 | 73 | 121 |
| mig-29 | 1,156 | 1,033 / 1.75 | 448 | 864 | 208 | 3,300 | 16 | 14.1 | 9 | 123 |
| su-27s | 1,222 | 1,092 / 1.85 | 624 | 747 | 238 | 6,800 | 29 | 14.1 | 6 | 120 |
| mig-31 | 1,539 | 1,388 / 2.35 | 910 | 467 | 230 | 12,500 | 54 | 9.1 | 9 | 115 |
| lightning-f6 | 1,185 | 1,211 / 2.05 | 519 | 514 | 156 | 4,200 | 27 | 13.0 | 43 | 111 |
| f-15c | 1,192 | 1,329 / 2.25 | 551 | 717 | 193 | 5,800 | 30 | 14.1 | -3 | 115 |
| f-4j | 995 | 1,152 / 1.95 | 414 | 617 | 168 | 5,500 | 33 | 13.9 | 38 | 109 |
| tornado-f3 | 1,321 | 1,181 / 2.00 | 392 | 530 | 113 | 5,400 | 48 | 8.9 | 2 | 111 |
| sea-harrier | 599 | 551 / 0.93 | 137 | 564 | 71 | 2,200 | 31 | 13.8 | 5 | 117 |

### Fights

Each side has a ground controller. Pairs of numbers are blue / red. Blue is the Lightning pair or the scripted TSR-2.
The TSR-2 flies straight at a set height with no countermeasures, so it shows what today’s enemies can do to a passive target, not your odds.
"Decoyed" counts missiles whose seeker was pulled off by a flare, chaff or the sun at some point. Times are medians.

- **ltg-yak38:** 2 Lightning v 2 Yak-38, head-on, 3,000 m
- **ltg-mig23:** 2 Lightning v 2 MiG-23MLD, head-on, 5,000 m
- **ltg-mig29:** 2 Lightning v 2 MiG-29, head-on, 5,000 m
- **ltg-su27:** 2 Lightning v 2 Su-27S, head-on, 5,000 m
- **ltg-mig31:** 2 Lightning v 2 MiG-31, head-on, 9,000 m
- **chase-mig23:** 2 MiG-23MLD from 12 km astern of a TSR-2 at 200 ft, 600 kt
- **chase-mig29:** 2 MiG-29 from 12 km astern of a TSR-2 at 200 ft, 600 kt
- **chase-mig31:** 2 MiG-31 from 12 km astern of a TSR-2 at 200 ft, 600 kt
- **chase-mig31-far:** 2 MiG-31 from 40 km astern of a TSR-2 at 200 ft, 600 kt
- **meet-mig29:** 2 MiG-29 meeting a TSR-2 head-on (TSR-2 at 200 ft, 600 kt)
- **meet-yak38:** 2 Yak-38 meeting a TSR-2 head-on (TSR-2 at 200 ft, 600 kt)

| Scenario | First contact (blue / red) | First shot | Missiles per run | Hit | Decoyed | Fired from front | Gun bursts per run | Losses per run | Ground crashes | Closest (km) |
|---|---|---|---|---|---|---|---|---|---|---|
| ltg-yak38 | 18 s / 43 s | 124 s / never | 2.0 / 0.0 | 100 % / - | 0 % / - | 100 % / - | 0.0 / 0.0 | 0.0 / 2.0 | 0 | 0.9 |
| ltg-mig23 | 8 s / 8 s | 99 s / 70 s | 3.4 / 5.4 | 1 % / 1 % | 97 % / 97 % | 81 % / 54 % | 0.0 / 0.0 | 0.1 / 0.1 | 0 | 0.3 |
| ltg-mig29 | 8 s / 8 s | 86 s / 60 s | 2.5 / 8.0 | 0 % / 16 % | 100 % / 84 % | 92 % / 48 % | 0.0 / 3.6 | 1.3 / 0.0 | 0 | 0.0 |
| ltg-su27 | 8 s / 8 s | 88 s / 55 s | 1.4 / 8.0 | 0 % / 24 % | 100 % / 76 % | 81 % / 54 % | 0.0 / 1.6 | 1.9 / 0.0 | 0 | 0.1 |
| ltg-mig31 | 8 s / 0 s | 129 s / 5 s | 4.0 / 8.0 | 55 % / 0 % | 0 % / 100 % | 75 % / 25 % | 0.0 / 0.0 | 0.0 / 2.0 | 0 | 1.2 |
| chase-mig23 | - / 19 s | - / 82 s | - / 1.0 | - / 100 % | - / 0 % | - / 0 % | - / 0.0 | 1.0 / 0.0 | 0 | 4.5 |
| chase-mig29 | - / 0 s | - / 21 s | - / 7.0 | - / 13 % | - / 0 % | - / 0 % | - / 0.0 | 0.7 / 0.0 | 0 | 0.4 |
| chase-mig31 | - / 0 s | - / never | - / 0.0 | - / - | - / - | - / - | - / 0.0 | 0.0 / 0.0 | 0 | 5.0 |
| chase-mig31-far | - / 0 s | - / 66 s | - / 2.1 | - / 0 % | - / 0 % | - / 0 % | - / 0.0 | 0.0 / 0.0 | 0 | 8.3 |
| meet-mig29 | - / 19 s | - / 78 s | - / 2.0 | - / 49 % | - / 0 % | - / 100 % | - / 0.0 | 1.0 / 0.0 | 0 | 0.8 |
| meet-yak38 | - / 43 s | - / 99 s | - / 2.0 | - / 56 % | - / 0 % | - / 20 % | - / 0.0 | 0.7 / 0.0 | 0 | 0.7 |

### Speed, height and fuel in the fights

| Scenario | Side | Type | Top speed (kt) | Mean speed (kt) | Lowest (ft) | Fuel used (kg) |
|---|---|---|---|---|---|---|
| ltg-yak38 | blue | lightning-f6 | 1,052 | 654 | 8,567 | 676 |
| ltg-yak38 | red | yak-38 | 539 | 359 | 8,445 | 151 |
| ltg-mig23 | blue | lightning-f6 | 1,254 | 811 | 3,097 | 1,525 |
| ltg-mig23 | red | mig-23mld | 1,023 | 787 | 8,736 | 1,013 |
| ltg-mig29 | blue | lightning-f6 | 744 | 504 | 11,634 | 764 |
| ltg-mig29 | red | mig-29 | 1,102 | 939 | 13,130 | 1,189 |
| ltg-su27 | blue | lightning-f6 | 735 | 517 | 11,848 | 639 |
| ltg-su27 | red | su-27s | 1,149 | 886 | 13,584 | 1,086 |
| ltg-mig31 | blue | lightning-f6 | 517 | 400 | 18,125 | 489 |
| ltg-mig31 | red | mig-31 | 727 | 551 | 26,297 | 686 |
| chase-mig23 | red | mig-23mld | 1,085 | 795 | 1,811 | 523 |
| chase-mig23 | blue | tsr2 | 600 | 600 | 200 | 122 |
| chase-mig29 | red | mig-29 | 1,152 | 1,032 | 1,368 | 1,359 |
| chase-mig29 | blue | tsr2 | 600 | 600 | 200 | 227 |
| chase-mig31 | red | mig-31 | 1,522 | 1,050 | 5,955 | 2,136 |
| chase-mig31 | blue | tsr2 | 600 | 600 | 200 | 276 |
| chase-mig31-far | red | mig-31 | 1,419 | 1,093 | 8,567 | 1,946 |
| chase-mig31-far | blue | tsr2 | 600 | 600 | 200 | 276 |
| meet-mig29 | red | mig-29 | 1,152 | 831 | 1,307 | 517 |
| meet-mig29 | blue | tsr2 | 600 | 600 | 200 | 113 |
| meet-yak38 | red | yak-38 | 576 | 418 | 1,276 | 231 |
| meet-yak38 | blue | tsr2 | 600 | 600 | 200 | 188 |
