# sync.sh: new exports -> shared files, packed files, gun places, patch
set -e
cd /home/claude/rebelbanker/full-reheat; M=/mnt/project-files/models/ships; P=/mnt/project-files/staging/ships1/ships1.patch
for i in "$@"; do rm -rf /tmp/one /tmp/onep; mkdir -p /tmp/one/$i; cp /tmp/ships/out/$i/$i.glb /tmp/one/$i/; node tools/pack-models.mjs /tmp/one /tmp/onep; cp /tmp/one/$i/$i.glb $M/glb/$i/; cp /tmp/onep/$i/$i.glb $M/glb-packed/$i/; cp /tmp/onep/$i/$i.glb content/targets/$i/; done
python3 tools/models/ships/mounts.py
python3 - <<'P'
import re
p='/mnt/project-files/staging/ships1/ships1.patch'; s=open(p).read(); new={l.split("'")[1]:l for l in open('src/sim/combat/shipMounts.ts') if l.startswith("  'ship")}
old=re.findall(r"(?m)^\+  '(ship-[^']+)': .*$",s); assert sorted(old)==sorted(new),(old,list(new))
s=re.sub(r"(?m)^\+  '(ship-[^']+)': .*$",lambda m:'+'+new[m[1]].rstrip('\n'),s); open(p,'w').write(s)
P
grep alligator $P | head -2; npx vitest run tests/shipModels.test.ts 2>&1 | grep -a "Tests\|Error"
