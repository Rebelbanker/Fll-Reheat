# Build SHIPS1: new ships and ground vehicles (2027-01-02)

All 20 ship types and 36 ground vehicle types have new bodies made in Blender from drawings and photos, in place of the box shapes.

- One file per type in `content/targets/<id>/`, with four versions; the size on screen picks one. `src/render/unitModels.ts` loads them. ADR-139. The scripts for the ships are in `tools/models/ships`.
- Also: the thin dark dashes on aerials, rails and edges against the sky on High are gone (`src/render/airLight.ts`), and thin rods stay a pixel wide without MSAA.
- Goes on top of build aircraft14.
- Measured on the Mac, old against new: see `shots/ships1/out/log.txt` and `shots/ships1/out2/log.txt`.
- Not committed. The old files are in `shots/ships1/install/before-install/`.
