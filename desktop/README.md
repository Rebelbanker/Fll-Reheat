# The Mac and Windows apps

An Electron app: a start window, and the game in its own full-screen window with its own copy of Chromium, so players need no browser, no
terminal and no server. The game itself is the ordinary `npm run build` output, unchanged.

- `main.cjs`: windows, the game's address (`fullreheat://game/`, never change it: settings and campaigns are stored under it), mods folder.
- `scenery.cjs`, `scenery.json`: the one-time download of the whole-Iceland and Oslo scenery, in checked parts, kept in the player's own app data folder.
- `start.html`, `preload.cjs`: the start window.
- `smoke.mjs`: installs a finished installer and checks that the game starts.

## Build

```bash
npm ci && npm run build          # in the folder above
cd desktop && npm ci
npm test
npm start                        # try it without an installer (FULL_REHEAT_SCENERY=/folder/holding/world uses scenery you already have)
npm run dist:mac                 # on a Mac:     release/Full-Reheat-Mac.dmg (Apple silicon and Intel in one)
npm run dist:win                 # on Windows:   release/Full-Reheat-Windows-Setup.exe
```

`.github/workflows/desktop.yml` does all of it on GitHub's machines. For a new version, change `version` in `package.json`.

## Publish

`publish.sh` did this for the first beta: double-clicked on the Mac beside the release files, it signs in once and uploads everything. By hand: download the two installers from the workflow run's page, make a GitHub release (a pre-release while this is a beta), attach them, and use
`RELEASE.md` as its text. The scenery release named in `scenery.json` must be public first.

## The scenery

The parts are files on the GitHub release `scenery-1`. Each holds `world/...` or `packs/oslo-1986/world/...`. If the scenery changes, make
the parts and `scenery.json` with `node desktop/pack-scenery.mjs <game folder> <output folder> scenery-2` and publish them under that new
name; the app then fetches all of it again.
Plain ground pictures that have a packed twin (`world/mat/*_a7.js`, `*_b7.js`) are left out: every Mac and PC graphics chip reads the packed ones.

## Signing

The installers are not signed with a paid certificate, so both systems warn the first time. With an Apple Developer ID (99 US dollars a year)
the Mac warning goes away: remove `identity`, `hardenedRuntime` and `notarize` from `electron-builder.yml` and give the build the certificate.
