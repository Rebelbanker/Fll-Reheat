# How the flames of wrecks were made (build fire1, ADR-119)
1. Clone https://github.com/dgreenheck/threejs-fire-pro (MIT, commit c284f0b), npm ci. Copy src/engine, change every r16float and rg16float to rgba16float and drop the texture-formats-tier1 check (the cloud's software chip lacks it), add entry.ts.txt as entry.ts, build with v.config.mjs.
2. `npm i webgpu` (Dawn for Node). VK_ICD_FILENAMES=/opt/lavapipe/lvp_icd.json MESA_SHADER_CACHE_DIR=... node sim.mjs final.json OUT (about 4 min, 76 frames).
3. bake.py OUT content/fx -> fires.bin (64-frame loop, 3.2 s, last 12 frames blended into the first 12), fires.json.
