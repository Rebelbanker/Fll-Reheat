# Build aircraft14: our 14 Blender aircraft in the game (2027-01-02)
- Alex: "For now put our Blender models in game". Stand-ins until better hand-made models come. Made on sweep1 and chase1. ADR-139.
- TSR-2, Lightning, F-14, F-15, F-16, JA 37, MiG-21, 23, 25, 29, 31, Su-25, Su-27, Yak-38, with the weapon, rack and missile models. The other 16 aircraft, ships and vehicles are as before.
- src/render/unitModels.ts loads them: four versions by size on screen. The scripts that make them are in tools/models/aircraft.
- `npm run model` would write the OLD TSR-2 over content/aircraft/tsr2/tsr2.glb: do not run it.
- Checked in the cloud: type check, whole test suite, cockpit before and after, each aircraft in flight.
