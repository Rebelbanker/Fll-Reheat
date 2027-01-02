# Build CHASE1: steady views of other aircraft, missiles and bombs (2027-01-02)

Alex saw the chase views of other aircraft stutter. It was a bug in the game.

- Cause: the simulation takes 100 steps a second, the screen shows 60 pictures. Aircraft were drawn between two steps, but the cameras that follow them used the last step, so the aircraft jumped by up to 2.5 m against the camera.
- Fix: camera and drawing share one moment (`toThreeAt` in `src/render/frames.ts`, `ahead` in `src/main.ts`). Other aircraft also turn smoothly between steps. ADR-143.
- Checked in the cloud, in the real game: a Bear followed from the side moved 4 to 8 pixels a picture before, 0 after. Type check and whole test suite pass, one new test. Frame rate not measured.
- Installed on the Mac and in Play-Full-Reheat.html on 2027-01-02, not committed. The old files are in `shots/chase1/mac/before-install/`.
