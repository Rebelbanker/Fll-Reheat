# Dogfight lab after AI overhaul stage 1 (2026-12-04): AI fighters on the full flight model

Runs per fight: 20.

## Spotting with no controller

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

## The aeroplanes

What each could do: half internal fuel and a full set of missiles, worked out from its data file.

| Type | Top speed 500 ft (kt / Mach) | Without reheat (kt) | Top Mach high | Climb at sea level (m/s) | Sustained turn (deg/s, g) | Patrol fuel (kg/min) | Patrol endurance (min) | Range high (km) |
|---|---|---|---|---|---|---|---|---|
| yak-38 | 558 / 0.85 | 558 | 0.00 | 90 | 7.1, 2.4 | 47 | 53 | 0 |
| mig-23mld | 733 / 1.11 | 641 | 2.35 | 229 | 14.2, 4.9 | 35 | 98 | 1769 |
| mig-29 | 816 / 1.23 | 634 | 2.25 | 288 | 18.5, 5.9 | 40 | 79 | 1490 |
| su-27s | 753 / 1.14 | 627 | 2.35 | 257 | 17.6, 5.0 | 52 | 164 | 2898 |
| mig-31 | 816 / 1.23 | 776 | 2.83 | 227 | 10.7, 4.4 | 75 | 196 | 2722 |
| lightning-f6 | 703 / 1.06 | 703 | 2.05 | 257 | 12.8, 4.9 | 52 | 89 | 1364 |
| f-15c | 806 / 1.22 | 637 | 2.50 | 246 | 18.4, 5.0 | 42 | 132 | 2230 |
| f-4j | 753 / 1.14 | 608 | 2.17 | 154 | 12.6, 3.9 | 55 | 99 | 1709 |
| tornado-f3 | 806 / 1.22 | 707 | 2.20 | 180 | 9.1, 4.1 | 44 | 114 | 1037 |
| sea-harrier | 621 / 0.94 | 621 | 0.96 | 199 | 16.1, 5.5 | 21 | 98 | 1642 |

## What the AI pilot makes of them

| Type | Chase speed 500 ft (kt) | Chase speed 30,000 ft (kt / Mach) | Height kept off the target, low / high (m) | Chase burn 500 ft (kg/min) | Patrol speed (kt) | Patrol burn (kg/min) | Fuel at spawn (kg) | Patrol endurance (min) | Break turn (deg/s) | Speed lost in 6 s break (kt) | Best climb (m/s) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| yak-38 | 555 | 524 / 0.89 | 221 / 6 | 93 | 411 | 44 | 1,950 | 45 | 7.1 | -6 | 109 |
| mig-23mld | 663 | 845 / 1.43 | 221 / 4 | 103 | 467 | 34 | 3,500 | 104 | 12.4 | 4 | 123 |
| mig-29 | 664 | 848 / 1.44 | 221 / 3 | 127 | 449 | 32 | 3,300 | 102 | 16.1 | 13 | 130 |
| su-27s | 662 | 845 / 1.43 | 221 / 3 | 182 | 460 | 53 | 6,800 | 128 | 16.5 | 24 | 126 |
| mig-31 | 705 | 1,207 / 2.04 | 223 / 1,611 | 184 | 510 | 125 | 12,500 | 100 | 7.6 | -28 | 117 |
| lightning-f6 | 677 | 864 / 1.46 | 222 / 5 | 131 | 516 | 77 | 4,200 | 55 | 10.1 | -18 | 126 |
| f-15c | 665 | 848 / 1.44 | 296 / 297 | 150 | 455 | 51 | 5,800 | 113 | 16.7 | 32 | 115 |
| f-4j | 641 | 784 / 1.33 | 222 / 4 | 141 | 463 | 55 | 5,500 | 99 | 12.8 | 16 | 111 |
| tornado-f3 | 671 | 791 / 1.34 | 225 / 1,481 | 77 | 494 | 59 | 5,400 | 91 | 5.6 | -36 | 114 |
| sea-harrier | 602 | 533 / 0.90 | 171 / 1 | 65 | 440 | 19 | 2,200 | 115 | 13.9 | -4 | 124 |

## Fights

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
| ltg-yak38 | 18 s / 43 s | 114 s / never | 2.0 / 0.0 | 100 % / - | 0 % / - | 100 % / - | 0.0 / 0.0 | 0.0 / 2.0 | 0 | 1.5 |
| ltg-mig23 | 8 s / 8 s | 156 s / 66 s | 3.3 / 5.5 | 5 % / 1 % | 95 % / 91 % | 63 % / 43 % | 0.0 / 0.0 | 0.1 / 0.1 | 0 | 0.3 |
| ltg-mig29 | 8 s / 8 s | 214 s / 59 s | 0.1 / 9.6 | 0 % / 23 % | 100 % / 72 % | 100 % / 37 % | 0.0 / 3.6 | 2.0 / 0.0 | 0 | 0.1 |
| ltg-su27 | 8 s / 8 s | 96 s / 53 s | 0.3 / 11.7 | 0 % / 22 % | 100 % / 73 % | 100 % / 28 % | 0.0 / 0.4 | 2.0 / 0.0 | 0 | 0.8 |
| ltg-mig31 | 8 s / 0 s | 123 s / 5 s | 3.0 / 6.1 | 62 % / 0 % | 0 % / 94 % | 34 % / 39 % | 0.0 / 0.0 | 0.0 / 1.4 | 0 | 1.6 |
| chase-mig23 | - / 19 s | - / 130 s | - / 3.8 | - / 0 % | - / 0 % | - / 0 % | - / 0.0 | 0.0 / 0.0 | 0 | 4.3 |
| chase-mig29 | - / 0 s | - / 30 s | - / 8.0 | - / 13 % | - / 0 % | - / 0 % | - / 0.0 | 0.1 / 0.0 | 0 | 0.2 |
| chase-mig31 | - / 0 s | - / never | - / 0.0 | - / - | - / - | - / - | - / 0.0 | 0.0 / 0.0 | 0 | 8.8 |
| chase-mig31-far | - / 0 s | - / 98 s | - / 2.0 | - / 0 % | - / 0 % | - / 0 % | - / 0.0 | 0.0 / 0.0 | 0 | 10.2 |
| meet-mig29 | - / 19 s | - / 89 s | - / 3.2 | - / 31 % | - / 0 % | - / 100 % | - / 0.0 | 1.0 / 0.0 | 0 | 0.7 |
| meet-yak38 | - / 43 s | - / 100 s | - / 2.7 | - / 43 % | - / 0 % | - / 0 % | - / 0.0 | 0.7 / 0.0 | 0 | 0.9 |

## Speed, height and fuel in the fights

| Scenario | Side | Type | Top speed (kt) | Mean speed (kt) | Lowest (ft) | Fuel used (kg) |
|---|---|---|---|---|---|---|
| ltg-yak38 | blue | lightning-f6 | 814 | 650 | 8,567 | 626 |
| ltg-yak38 | red | yak-38 | 527 | 442 | 8,445 | 205 |
| ltg-mig23 | blue | lightning-f6 | 1,100 | 748 | 3,897 | 1,907 |
| ltg-mig23 | red | mig-23mld | 1,030 | 642 | 9,049 | 1,561 |
| ltg-mig29 | blue | lightning-f6 | 896 | 670 | 12 | 778 |
| ltg-mig29 | red | mig-29 | 875 | 661 | 4,844 | 1,111 |
| ltg-su27 | blue | lightning-f6 | 847 | 678 | 1,686 | 755 |
| ltg-su27 | red | su-27s | 840 | 650 | 3,046 | 1,521 |
| ltg-mig31 | blue | lightning-f6 | 1,213 | 623 | 2,927 | 1,487 |
| ltg-mig31 | red | mig-31 | 1,542 | 673 | 21,792 | 2,441 |
| chase-mig23 | red | mig-23mld | 761 | 683 | 1,357 | 1,423 |
| chase-mig23 | blue | tsr2 | 600 | 600 | 200 | 276 |
| chase-mig29 | red | mig-29 | 809 | 729 | 797 | 2,271 |
| chase-mig29 | blue | tsr2 | 600 | 600 | 200 | 272 |
| chase-mig31 | red | mig-31 | 924 | 675 | 8,567 | 2,614 |
| chase-mig31 | blue | tsr2 | 600 | 600 | 200 | 276 |
| chase-mig31-far | red | mig-31 | 1,118 | 885 | 8,567 | 3,839 |
| chase-mig31-far | blue | tsr2 | 600 | 600 | 200 | 276 |
| meet-mig29 | red | mig-29 | 777 | 605 | 2,205 | 652 |
| meet-mig29 | blue | tsr2 | 600 | 600 | 200 | 134 |
| meet-yak38 | red | yak-38 | 567 | 470 | 820 | 315 |
| meet-yak38 | blue | tsr2 | 600 | 600 | 200 | 175 |
