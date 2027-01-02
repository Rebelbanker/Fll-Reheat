"""Writes src/sim/combat/shipMounts.ts from the gun markers in content/targets/ship-*/*.glb:  python tools/models/ships/mounts.py   (from the repo's top folder)"""
import json, struct, glob
o = ["// Where each ship's guns stand, in metres from mid length at the waterline: [ahead, to starboard, up].", "// Made from the markers in content/targets/<id>/<id>.glb by tools/models/ships/mounts.py; do not edit by hand.",
     "export type ShipMount = readonly [number, number, number];", "export const SHIP_MOUNTS: Readonly<Record<string, Partial<Record<'gun' | 'aagun' | 'ciws', readonly ShipMount[]>>>> = {"]
for f in sorted(glob.glob('content/targets/*/*.glb')):
    b = open(f, 'rb').read(); b = __import__('gzip').decompress(b) if b[:2] == b'\x1f\x8b' else b; n = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + n]); k = {}
    if 'skin:ships' not in [m.get('name') for m in j['materials']]: continue
    for x in j['nodes']:
        q = x['name'].split('_')
        if q[0] == 'at' and q[1] in ('gun', 'aagun', 'ciws'): t = x['translation']; k.setdefault(q[1], []).append([round(-t[2], 1) + 0, round(t[0], 1) + 0, round(t[1], 1) + 0])
    if k: o.append(f"  '{f.split('/')[-2]}': {{ " + ', '.join(f'{a}: {json.dumps(v)}' for a, v in k.items()) + ' },')
open('src/sim/combat/shipMounts.ts', 'w').write('\n'.join(o + ['};']) + '\n')
