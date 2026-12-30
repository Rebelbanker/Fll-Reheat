# Outside textures and models (Build C1)

Every texture or model that Full Reheat did not make itself comes in through `register.json`, one entry per asset.
The project's licence rules: CC0 first, CC BY 4.0 with credit, nothing whose licence forbids sharing the raw files
(no Megascans/Fab, Textures.com, TurboSquid or "free for games" licences, nothing taken from another game).

## Adding a material

1. Find it (ambientCG or Poly Haven first). Read the licence **on the asset's own page**.
2. Add an entry to `register.json`, status `candidate`, for example:
   ```json
   {
     "id": "acg-moss002", "name": "Moss 002", "kind": "material", "source": "ambientCG",
     "page": "https://ambientcg.com/view?id=Moss002", "assetId": "Moss002", "licence": "CC0-1.0", "author": "ambientCG (Lennart Demes)",
     "download": { "url": "https://ambientcg.com/get?file=Moss002_2K-PNG.zip", "file": "Moss002_2K-PNG.zip", "unzip": true },
     "layer": "moss-lava", "usedBy": "C3", "status": "candidate"
   }
   ```
   (Check the download address on the page; the example shows the shape, not a checked asset.)
3. `npx tsx tools/assets/fetch.ts --record acg-moss002` downloads it to `assets/src/acg-moss002/`, saves `SOURCE.txt` and
   `LICENSE.txt` beside it, and writes its SHA-256 into the register (later runs check it).
4. `npx tsx tools/assets/pack.ts` makes `world/mat/<layer>_a.ktx2`, `<layer>_b.ktx2` and `world/mat/materials.json`.
5. `npx tsx tools/assets/attribution.ts` rewrites the credits section of `ATTRIBUTION.md`.
6. Set the status to `in repo` when the game uses it, `shipped` when a release includes it.

`npx tsx tools/assets/fetch.ts --check` only checks the register. The tests check it too, and that `ATTRIBUTION.md` matches it.

## Layer layout

- `_a` (sRGB): RGB albedo, A height.
- `_b` (linear): R, G normal X and Y (OpenGL style, Z rebuilt in the shader), B roughness, A ambient occlusion.

Missing maps get defaults (mid height, roughness 0.8, no occlusion, flat normal). Encoding is Basis Universal UASTC
with Zstandard and mipmaps (`--etc1s` for much smaller, lower-quality files); three's `KTX2Loader` transcodes it to BC7
on Mac and Windows.

## Compressed ground pictures

`python3 tools/assets/pack_bc7.py` makes the BC7 files the game prefers on High and Ultra (needs numpy and etcpak). Run it after every change to a picture in `world/mat`.
