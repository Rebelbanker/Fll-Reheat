# Builds fire1 and airfire1: real fire on wrecks, ships and aircraft (ADR-119, ADR-131)
- Ground and ships: `src/render/wreckFires.ts`, pictures `content/fx/fires.bin` baked with Fire Pro (`tools/fx/wreckfire/`).
- Aircraft: `src/render/airFires.ts`, pictures `content/fx/jetfire.bin` baked with our explosion solver (`tools/fx/jetfire/`). Size follows the aircraft's length and what burns (`KINDS`); `slim(speed)` makes it thin and long in fast air. Below 28 m/s the fire stands up and `wreckFires.ts` draws it.
- `?fire=0` shows the older look of both.
- M2 Max, at night: 12 burning wrecks on High 43 fps, old and new; beside a burning Tu-95 on High about 58 fps, old and new; Low at the screen's limit.
