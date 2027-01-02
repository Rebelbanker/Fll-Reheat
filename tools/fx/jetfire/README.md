# How the flames of burning aircraft were made (build airfire1)
A lump that burns in a fast stream of air, worked out with the solver of our explosions (`../bake_explosions.py`).
1. `python3 jet.py OUT 40 4 190 192 life=1.1 cool=1.15 gust=.6 curl=.6` (under a minute).
2. `python3 bakej.py OUT ../../../content/fx` writes `jetfire.bin`: a loop of 32 frames, the last 8 of 40 blended into the first 8.
`look.py` and `lookj.py` make the pictures, `src/render/airFires.ts` plays them.
