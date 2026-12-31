# Copies the parts of the aeronautic library the game uses into src/vendor/aeronautic, with our two changes to them.
#   git clone https://github.com/Romainlg29/aeronautic CLONE && python3 -I tools/vendor/aeronautic.py CLONE src/vendor/aeronautic      (update `sha` below)
import re,os,sys,shutil
src,dst=sys.argv[1],sys.argv[2]
sha='1ab4698a84f2cc0f0442e5331271c4128bd96b8c'
imp=re.compile(r'((?:import|export)\s+(?:type\s+)?(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s+from\s+)"([^"]+)"',re.S)
strip=lambda t: re.sub(r'/\*.*?\*/',lambda m:' '*len(m[0]),t,flags=re.S)
def names(stmt):
    m=re.search(r'\{([^}]*)\}',stmt,re.S); 
    return [n.strip().replace('type ','').split(' as ')[0] for n in m[1].split(',') if n.strip()] if m else []
def resolve(f,spec):
    p=os.path.normpath(os.path.join(os.path.dirname(f),spec)); return p+'.ts' if os.path.exists(p+'.ts') else p+'/index.ts'
seen=set(); core=set()
def walk(f):
    if f in seen: return
    seen.add(f); t=strip(open(f).read())
    for m in imp.finditer(t):
        if m[2].startswith('.'): walk(resolve(f,m[2]))
        elif m[2]=='@aeronautic/core': core.update(names(m[1]))
P=src+'/packages/'
for r in ['engine-sound/src/index.ts','engine-sound/src/physics.ts','wing-vapor/src/index.ts','wing-vapor/src/physics.ts','afterburner/src/index.ts']: walk(P+r)
# where does core export each name
idx=strip(open(P+'core/src/index.ts').read()); where={}
def exports(f):
    t=strip(open(f).read())
    for m in imp.finditer(t):
        if m[1].startswith('export') and m[2].startswith('.'):
            g=resolve(f,m[2]); 
            for n in names(m[1]): where[n]=g
exports(P+'core/src/index.ts')
lines={}
for n in sorted(core):
    walk(where[n]); lines.setdefault(where[n],[]).append(n)
shutil.rmtree(dst,ignore_errors=True)
head='// @ts-nocheck\n// From aeronautic (https://github.com/Romainlg29/aeronautic, commit %s), MIT, Copyright (c) 2026 Romain Le Gall. See LICENSE in src/vendor/aeronautic.\n'%sha[:7]
for f in seen:
    if f.endswith('core/src/index.ts'): continue
    pk,rest=os.path.relpath(f,P).split('/src/')
    out=f'{dst}/{pk}/{rest}'; os.makedirs(os.path.dirname(out),exist_ok=True)
    up='../'*rest.count('/')
    t=open(f).read()
    t=re.sub(r'(from\s+)"@aeronautic/core"',lambda m:f'{m[1]}"{up}../core/index"',t) 
    open(out,'w').write(head+t)
o=head+'// Only the parts of the core package that the sound, the vapour and the flames use.\n'
typ=lambda n,f: bool(re.search(r'export type (\{[^}]*\b%s\b|%s\b)'%(n,n),open(f).read()))
for f,ns in sorted(lines.items()):
    rel='./'+os.path.relpath(f,P+'core/src')[:-3]
    o+='export { %s } from "%s";\n'%(', '.join(('type ' if typ(n,f) else '')+n for n in ns),rel)
open(dst+'/core/index.ts','w').write(o)
shutil.copy(src+'/LICENSE',dst+'/LICENSE')
print(len(seen)); print(o)
# Full Reheat's own changes. 1: the shocks' noise grows as the jet passes the speed of sound, instead of starting at full level.
f=dst+'/engine-sound/noise/jetNoise.ts'; t=open(f).read()
a='    decibels(strength / (1 + strength)) +\n'; assert t.count(a)==1
open(f,'w').write(t.replace(a,a+'    // Changed for Full Reheat: grows from nothing at the speed of sound\n    decibels(Math.max(smoothstep(1, 1.25, run.jetMach), 1e-6)) +\n'))
# 2: the pattern each pixel's walk is offset by repeats every four pixels, so that wingVapour.ts can average it away without a trace.
f=dst+'/wing-vapor/material/viewRay.ts'; t=open(f).read()
a=t[t.index('  const jitter = fract('):t.index('  // Where along the ray each part can fog at all')]
b='''  // Changed for Full Reheat: a four by four ordered pattern
  const px = screenCoordinate.x.floor().mod(4);
  const py = screenCoordinate.y.floor().mod(4);
  const hx = px.div(2).floor();
  const hy = py.div(2).floor();
  const bits = (x: FloatNode, y: FloatNode) =>
    x.add(y).mod(2).mul(2).add(y);
  const jitter = bits(px.mod(2), py.mod(2))
    .mul(4)
    .add(bits(hx, hy))
    .add(0.5)
    .div(16);

'''
t=t.replace(a,b).replace('  fract,\n','').replace('  vec2,\n','')
open(f,'w').write(t)
