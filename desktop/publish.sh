#!/bin/bash
# Publishes the Full Reheat beta on GitHub: the scenery files, then the Mac and Windows apps. Safe to run again: it carries on where it stopped.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")" || exit 1
R=Rebelbanker/Full-Reheat
RUN=52311031121   # the GitHub run that built and tested the Windows installer
APP=v0.1.0-beta
stop() { echo; echo "STOPPED: $1"; echo "Nothing is broken. Double-click this file again to carry on, or tell Claude what it says above."; read -r -p "Press Return to close. "; exit 1; }

command -v gh >/dev/null || stop "GitHub's tool (gh) is missing."
if ! gh auth status --hostname github.com >/dev/null 2>&1; then
  echo "Sign in to GitHub once. A code is shown and copied for you: press Return, paste it in the browser, and approve."
  gh auth login --hostname github.com --git-protocol https --web --clipboard --scopes workflow || stop "The sign-in did not finish."
fi
[ "$(gh api repos/$R --jq .permissions.push)" = true ] || stop "This GitHub account cannot publish on $R. Sign in as Rebelbanker."

# make_release <tag> <branch> <title> <text file>: a hidden draft, unless it is there already
make_release() { gh release view "$1" -R $R >/dev/null 2>&1 || gh release create "$1" -R $R --draft --prerelease --target "$2" --title "$3" --notes-file "$4" >/dev/null; }
# on_github <tag> <file>: true when GitHub holds exactly this file
on_github() { [ "$(gh release view "$1" -R $R --json assets --jq ".assets[] | select(.name==\"$(basename "$2")\") | .digest")" = "sha256:$(shasum -a 256 "$2" | cut -d' ' -f1)" ]; }
send() { # <tag> <file>
  for try in 1 2 3 4; do
    if on_github "$1" "$2"; then echo "  done: $(basename "$2")"; return 0; fi
    echo "  sending $(basename "$2") ..."
    gh release upload "$1" "$2" -R $R --clobber || sleep $((try * 5))
  done
  on_github "$1" "$2"
}

echo; echo "1 of 3  Scenery (1.8 GB, this is the slow part; keep the Mac awake)"
[ "$(ls "1 scenery"/*.tgz | wc -l | tr -d ' ')" = 13 ] || stop "The 13 scenery files are not all here."
make_release scenery-1 main "Scenery files for the Full Reheat app" "scenery text.txt" || stop "Could not start the scenery release."
for f in "1 scenery"/*.tgz; do send scenery-1 "$f" || stop "Could not send $(basename "$f"). Check the internet connection."; done
gh release edit scenery-1 -R $R --draft=false --prerelease >/dev/null || stop "Could not publish the scenery."

echo; echo "2 of 3  Checking that players can download it"
want=$(shasum -a 256 "1 scenery/iceland-11.tgz" | cut -d' ' -f1)
for try in 1 2 3 4 5 6; do
  got=$(curl -sfL "https://github.com/$R/releases/download/scenery-1/iceland-11.tgz" | shasum -a 256 | cut -d' ' -f1)
  [ "$got" = "$want" ] && break
  sleep 10
done
[ "$got" = "$want" ] || stop "The scenery is not reachable for players yet."
echo "  yes"

echo; echo "3 of 3  Mac and Windows apps"
[ -f "2 app/Full-Reheat-Windows-Setup.exe" ] || { t=$(mktemp -d ./.windows.XXXXXX) && gh run download $RUN -R $R -n win -D "$t" && mv "$t/Full-Reheat-Windows-Setup.exe" "2 app/"; } || stop "Could not fetch the Windows installer."
make_release $APP desktop-app "Full Reheat 0.1.0 beta" "app text.txt" || stop "Could not start the app release."
for f in "2 app/Full-Reheat-Mac.dmg" "2 app/Full-Reheat-Windows-Setup.exe"; do send $APP "$f" || stop "Could not send $(basename "$f"). Check the internet connection."; done
gh release edit $APP -R $R --draft=false --prerelease >/dev/null || stop "Could not publish the apps."

echo; echo "ALL DONE. Players get it here: https://github.com/$R/releases/tag/$APP"
open "https://github.com/$R/releases/tag/$APP"
read -r -p "Press Return to close. "
