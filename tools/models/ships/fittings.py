"""Guns, launchers, radars and deck gear of 1986, each drawn at the ship's current place (s.at(...)), pointing forward (+Y).
Sizes are the published ones where known, else read from memory of photographs: see SOURCES.md."""
import math
from mathutils import Vector

def ak130(s):
    """Twin 130 mm AK-130: a rounded house 5.5 m across and 3.1 m high, barrels 7 m."""
    s.cyl(3.4, 3.4, (0, 0, -.3), (0, 0, 1.0), 'grey', 28)
    with s.at(0, 0, 1.0), s.part('gun', axis=[0, 1, 0], min=-2.6, max=2.6):
        n = 16 if s.d == 2 else 10 if s.d else 6; rows = ((2.65, 0), (2.7, .9), (2.45, 1.9), (1.75, 2.75), (.9, 3.1)); P = lambda r, z, i: (r * math.sin(2 * math.pi * i / n) * -1, r * math.cos(2 * math.pi * i / n) * (1.0 if math.cos(2 * math.pi * i / n) < .3 else 1.08), z)
        for (r0, z0), (r1, z1) in zip(rows, rows[1:]):
            for i in range(n): s.quad(P(r0, z0, i), P(r0, z0, i + 1), P(r1, z1, i + 1), P(r1, z1, i), 'grey', cell=9, u0=i, smooth=True)
        s.cap([P(.9, 3.1, i) for i in range(n)], 'grey', 'plain'); s.box(1.9, 1.7, 1.5, 0, 2.05, .9, 'grey', slope=.1, front=.5)
        for x in (-.5, .5):
            s.cyl(.25, .24, (x, 2.6, 1.6), (x, 4.0, 1.72), 'dark', 10); s.cyl(.14, .11, (x, 4.0, 1.72), (x, 8.6, 2.1), 'steel', 10); s.cyl(.17, .17, (x, 8.3, 2.08), (x, 8.7, 2.11), 'dark', 10)
        if s.d == 2: s.cyl(.35, .3, (-.9, -.4, 2.9), (-.9, -.4, 3.5), 'grey', 10); s.box(.8, .12, 1.5, 0, -2.6, .3, 'dark')
        s.mark('gun', 0, 8.6, 2.1)

def ak630(s):
    with s.part('ciws', axis=[0, 1, 0], min=-3, max=3):
        s.cyl(.85, .8, (0, 0, 0), (0, 0, .9), 'grey', 14); s.ball(.82, 0, 0, .9, 'grey', .95, 0, 14); s.cyl(.17, .15, (0, .6, 1.15), (0, 1.95, 1.3), 'dark', 8); s.mark('ciws', 0, 1.9, 1.3)

def uragan(s):
    """Single-arm launcher MS-196 with one missile on the rail."""
    with s.part('launcher', axis=[0, 1, 0], min=-3.1, max=3.1):
        s.cyl(1.5, 1.35, (0, 0, 0), (0, 0, .7), 'grey', 18); s.box(1.3, 1.5, 1.5, 0, 0, .7, 'grey', slope=.15)
        s.box(.5, 4.6, .45, .0, .5, 1.95, 'grey'); s.cyl(.2, .2, (0, -2.1, 1.75), (0, 2.6, 1.75), 'white', 8); s.cyl(.2, 0, (0, 2.6, 1.75), (0, 3.5, 1.75), 'white', 8)
        for x in (-1, 1): s.box(.04, 1.5, .5, x * .33, -.6, 1.5, 'white')
        s.mark('launcher', 0, 2, 2)

def moskit(s, side):
    """Four Moskit tubes, two over two, in one ribbed casing 10.4 m long, raised 12 degrees."""
    with s.at(0, 0, 1.1, pitch=12):
        s.box(3.5, 10.0, 3.5, 0, 0, 0, 'grey', 'wall', floor=True)
        for y in (-4.9, -2.5, 0, 2.5, 4.85): s.box(3.7, .25, 3.7, 0, y, -.1, 'grey', floor=True)
        for i in (-.86, .86):
            for z in (.9, 2.6):
                for m in (-1, 1): s.cyl(.78, .74, (i, m * 4.9, z), (i, m * 5.25, z), 'grey', 16)
        s.mark('launcher', 0, 5.2, 1.7)
    for y, h in ((-3.6, .6), (3.0, 1.9)): s.box(3.0, .5, h, 0, y, 0, 'grey')

def rbu1000(s):
    s.cyl(.8, .7, (0, 0, 0), (0, 0, .8), 'grey', 12)
    with s.at(0, 0, 1.35, pitch=12):
        for i in (-1, 1):
            for z in (-.38, 0, .38): s.cyl(.17, .17, (i * .42, -.9, z), (i * .42, 1.0, z), 'grey', 8)
        s.box(.5, .8, 1.0, 0, -.1, -.5, 'grey')

def torpedo2(s):
    """Twin 533 mm tubes."""
    s.cyl(1.0, 1.0, (0, 0, 0), (0, 0, .5), 'grey', 14)
    for x in (-.42, .42): s.cyl(.36, .36, (x, -3.9, .95), (x, 3.9, .95), 'grey', 12); s.cyl(.4, .4, (x, 3.6, .95), (x, 3.95, .95), 'grey', 12)
    s.box(1.5, 1.6, .8, 0, -.6, 1.1, 'grey', slope=.2)

def fregat(s):
    """MR-710 (Top Steer): an upper slotted dish and a smaller one behind, back to back, on one shaft."""
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=1.4):
        s.cyl(.4, .35, (0, 0, 0), (0, 0, 2.2), 'grey', 10)
        with s.at(0, 1.5, 2.2, pitch=14): _plate(s, 4.6, 5.3, .7, 'lattice')
        with s.at(0, -1.9, 2.3, yaw=180): _plate(s, 3.6, 1.6, .5, 'lattice')
        s.box(.6, 3.2, .5, 0, -.2, 2.0, 'grey')
def plate_(s, *a): _plate(s, *a)
def _plate(s, w, h, bend, paint):
    """A curved mesh reflector facing +Y."""
    
    if s.far: w, h = w * .9, h * .9
    if max(w, h) < s.small * .8: return
    n = 8 if s.d == 2 else 4 if s.d else 2 if not s.far else 1; P = lambda i, z, o=0: (w * (i / n - .5), bend * (2 * i / n - 1) ** 2 + o, z)
    for i in range(n):
        s.quad(P(i + 1, -h / 2), P(i, -h / 2), P(i, h / 2), P(i + 1, h / 2), paint, 'lattice', u0=w * i / n, cell=9); s.quad(P(i, -h / 2, -.08), P(i + 1, -h / 2, -.08), P(i + 1, h / 2, -.08), P(i, h / 2, -.08), paint, 'lattice', u0=w * i / n, cell=9)
        if s.d == 2:
            for z in (-h / 2, h / 2): s.bar(P(i, z), P(i + 1, z), .06)
    if s.d == 2:
        for z in (-.25, .25): s.bar((-w * .4, -.15, z * h), (w * .4, -.15, z * h), .07)

def palm(s, w=2.4):
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=2.4): s.box(.35, .35, .4, 0, 0, 0, 'grey'); s.box(w, .22, .28, 0, 0, .4, 'white')

def orekh(s):
    """MR-90 (Front Dome): a dome on a stubby pedestal, the illuminator for Uragan."""
    s.cyl(.6, .5, (0, 0, 0), (0, 0, .8), 'grey', 12); s.box(1.0, .8, .9, 0, -.15, .7, 'grey'); s.cyl(.66, .66, (0, -.1, 1.25), (0, .55, 1.25), 'grey', 14); s.ball(.66, 0, .5, 1.25, 'radome', 1, -90, 14)
def vympel(s):
    """MR-123 (Bass Tilt): a drum on a pedestal."""
    s.cyl(.5, .45, (0, 0, 0), (0, 0, .7), 'grey', 10); s.cyl(.8, .8, (0, -.35, 1.3), (0, .35, 1.3), 'grey', 16); s.cyl(.72, .55, (0, .35, 1.3), (0, .55, 1.3), 'radome', 16)
def lev(s):
    """MR-184 (Kite Screech) for the 130 mm and 100 mm guns: a cabin on a stalk with a dish and its horn."""
    s.cyl(.45, .4, (0, 0, 0), (0, 0, 1.3), 'grey', 12); s.box(1.5, 1.9, 1.3, 0, -.2, 1.2, 'grey', slope=.15); s.cyl(.25, 1.0, (0, .8, 1.9), (0, 1.35, 1.9), 'grey', 18); s.bar((0, 1.3, 1.9), (0, 2.5, 1.9), .07); s.box(.5, .7, .6, 0, -1.5, 1.5, 'dark')
def ecm(s, side):
    """Bell-family jammer and listening domes on a small sponson."""
    s.box(1.0, 1.1, .25, 0, 0, 0, 'grey'); s.cyl(.4, .4, (0, 0, .25), (0, 0, 1.0), 'radome', 12); s.ball(.4, 0, 0, 1.0, 'radome', .9, 0, 12)

def raft(s, n=2):
    for i in range(n): s.cyl(.32, .32, (0, i * 1.55, .45), (0, i * 1.55 + 1.3, .45), 'white', 10); s.box(.5, 1.2, .25, 0, i * 1.55 + .65, 0, 'grey')
def boat(s, L=8, paint='grey'):
    w = L * .3; s.prism([(-w * .3, -L * .48), (w * .3, -L * .48), (w * .3, L * .25), (0, L * .44), (-w * .3, L * .25)], [(-w / 2, -L / 2), (w / 2, -L / 2), (w / 2, L * .2), (0, L / 2), (-w / 2, L * .2)], .5, 1.6, paint, 'plain', 'white')
    s.box(w * .7, L * .45, .9, 0, -L * .05, 1.6, 'white', slope=.2, front=.5)
    if s.d == 2:
        for y in (-L * .35, L * .3): s.bar((w * .75, y, 0), (w * .75, y, 2.6), .11); s.bar((w * .75, y, 2.6), (0, y, 3.1), .1); s.bar((0, y, 3.1), (0, y, 1.6), .03)
def whip(s, h=8, lean=0): s.cyl(.07, .02, (0, 0, 0), (0, lean, h), 'grey', 5, False); s.cyl(.14, .12, (0, 0, 0), (0, 0, .7), 'grey', 6)
def bollards(s, x, y, z):
    if s.d == 0: return
    for m in (1, -1):
        for dy in (-.45, .45): s.cyl(.19, .19, (m * x, y + dy, z), (m * x, y + dy, z + .6), 'black', 8)
        s.box(.6, 1.5, .1, m * x, y, z, 'black')
def capstan(s, x, y, z): s.cyl(.55, .4, (x, y, z), (x, y, z + .5), 'dark', 12); s.cyl(.6, .6, (x, y, z + .5), (x, y, z + .8), 'dark', 12)
def chain(s, x, y0, y1, z):
    if s.d == 2: s.box(.28, y1 - y0, .12, x, (y0 + y1) / 2, z, 'black')
def reel(s): s.cyl(.5, .5, (-.7, 0, .7), (.7, 0, .7), 'canvas', 12); [s.cyl(.62, .62, (x, 0, .7), (x + .06, 0, .7), 'grey', 12) for x in (-.75, .69)]
def crane(s, L=9):
    s.cyl(.45, .4, (0, 0, 0), (0, 0, 2.6), 'grey', 10); s.bar((0, 0, 2.6), (0, L, 3.4), .2); s.bar((0, -.3, 3.3), (0, L, 3.5), .05)
def pad(s, r, y, z, w, l):
    """Landing pad: dark non-slip paint, a white ring and dashes."""
    s.quad((-w / 2, y - l / 2, z), (w / 2, y - l / 2, z), (w / 2, y + l / 2, z), (-w / 2, y + l / 2, z), 'pad', 'deck')
    if not s.d: return
    n = 40
    for R in (r, r * .22 if s.d == 2 else r):
        for i in range(n):
            a, b = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n; q = lambda t, k: (k * math.cos(t), y + k * math.sin(t), z + .03); s.quad(q(a, R - .3), q(a, R), q(b, R), q(b, R - .3), 'white', cell=99)
def ladder(s, a, b, w=.6):
    """A stair between two points."""
    a, b = Vector(a), Vector(b); u = Vector((0, 0, 1)).cross(b - a).normalized() * w / 2
    if s.d == 2:
        for m in (-1, 1): s.bar(a + u * m, b + u * m, .05); s.bar(a + u * m + Vector((0, 0, .95)), b + u * m + Vector((0, 0, .95)), .025)
        n = int((b - a).length / .3)
        for i in range(1, n): p = a + (b - a) * i / n; s.bar(p - u, p + u, .04)
def clutter(s, pts):
    """Lockers, vents and mushroom heads scattered on a deck."""
    if s.d < 2: return
    for x, y, z in pts:
        k = s.r.random()
        if k < .4: s.box(s.r.uniform(.5, 1.1), s.r.uniform(.6, 1.6), s.r.uniform(.5, 1.1), x, y, z, 'grey')
        elif k < .7: s.cyl(.2, .2, (x, y, z), (x, y, z + .7), 'grey', 8); s.cyl(.42, .3, (x, y, z + .6), (x, y, z + .85), 'grey', 10)
        elif k < .85: s.box(.9, .9, .18, x, y, z, 'dark')
        else: s.at(x, y, z, s.r.choice([0, 90])); reel(s); s.__exit__()
def ring(s, r, y, z, w=.3, x=0, n=40):
    """A white painted circle."""
    n = 40 if s.d == 2 else 20
    if not s.d: return
    for i in range(n):
        a, b = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n; q = lambda t, k: (x + k * math.cos(t), y + k * math.sin(t), z); s.quad(q(a, r - w), q(a, r), q(b, r), q(b, r - w), 'white', cell=99)

# ---- the wider fleet -------------------------------------------------------------------------------------------------
def drum(s, r0, r1, h, paint='grey', n=14, z=0, y=0, x=0): s.cyl(r0, r1, (x, y, z), (x, y, z + h), paint, n)
def turret(s, w, l, h, barrels, reach, r, spread=.6, name='gun', elev=.03, base=0, back=.25, front=.5, cut=.7, slope=.25, zb=None):
    """A gun house with flat faces: w x l x h, `barrels` tubes reaching `reach` metres ahead of its centre."""
    if base: s.cyl(base, base, (0, 0, -.4), (0, 0, .35), 'grey', 24)
    with s.at(0, 0, .35 if base else 0), s.part(name, axis=[0, 1, 0], min=-2.5, max=2.5):
        a, b = w / 2, l / 2; zb = zb or h * .5
        B = [(-a + cut * .6, -b), (a - cut * .6, -b), (a, -b + cut), (a, b - cut), (a - cut, b), (-a + cut, b), (-a, b - cut), (-a, -b + cut)]
        T = [(x * (1 - 2 * slope / w), (y + b) * (1 - (front + back) / l) - b + back) for x, y in B]; s.prism(B, T, 0, h, 'grey', 'plain', 'grey', 'plain')
        if s.d == 2: s.box(.7, .1, h * .6, a * .4, -b - .04, .25, 'dark'); s.cyl(.3, .25, (-a * .5, -b * .3, h), (-a * .5, -b * .3, h + .35), 'grey', 10)
        for i in range(barrels):
            x = (i - (barrels - 1) / 2) * spread; L = reach - b; s.cyl(r * 1.9, r * 1.6, (x, b - front * .6, zb), (x, b + L * .25, zb + L * elev * .25), 'dark', 10); s.cyl(r * 1.15, r, (x, b + L * .25, zb + L * elev * .25), (x, b + L, zb + L * elev), 'steel', 8)
        s.mark(name, 0, reach, zb + elev * (reach - b))
def ak726(s): turret(s, 3.1, 4.4, 2.3, 2, 6.0, .09, .55, base=1.75, cut=1.1, front=.7)            # twin 76 mm
def ak100(s): turret(s, 3.3, 5.6, 2.7, 1, 7.4, .12, base=2.0, cut=1.2, front=1.1)                     # single 100 mm
def ak725(s): turret(s, 2.9, 3.4, 1.8, 2, 4.6, .07, .5, base=1.5, cut=.9, front=.5, name='aagun')     # twin 57 mm
def ak230(s):                                                                                         # twin 30 mm
    with s.part('ciws', axis=[0, 1, 0], min=-3, max=3):
        s.cyl(.85, .8, (0, 0, 0), (0, 0, .5), 'grey', 14); s.ball(.85, 0, 0, .5, 'grey', .95, 0, 14)
        for x in (-.2, .2): s.cyl(.05, .04, (x, .6, .85), (x, 2.0, .95), 'dark', 6)
        s.mark('ciws', 0, 2, .95)
def mk5bis(s, blast=True):
    """Triple 152 mm MK-5bis."""
    s.cyl(3.5, 3.5, (0, 0, -1), (0, 0, .3), 'grey', 28); turret(s, 7.0, 7.6, 2.6, 3, 10.4, .15, 1.45, elev=.035, front=1.6, cut=1.6, slope=.35)
def sm5(s):
    """Twin 100 mm SM-5-1 with its bulky shield."""
    turret(s, 4.4, 4.8, 2.9, 2, 6.0, .1, .9, name='aagun', base=1.9, front=.7, cut=1.0, elev=.06)
def v11(s):
    """Twin 37 mm V-11 on an open mount."""
    drum(s, .9, .8, .5)
    with s.at(0, 0, .5), s.part('aagun', axis=[0, 1, 0], min=-3, max=3):
        s.box(1.9, .12, 1.4, 0, .7, 0, 'grey'); s.box(1.5, 1.4, .6, 0, -.2, .1, 'grey')
        for x in (-.25, .25): s.cyl(.06, .05, (x, .6, .9), (x, 2.8, 1.15), 'dark', 6)
def rbu6000(s):
    """Twelve tubes in a horseshoe."""
    drum(s, .85, .6, .9)
    with s.at(0, 0, 1.55), s.part('rbu', axis=[0, 1, 0], min=-3, max=3):
        with s.at(0, 0, 0, pitch=14):
            for i in range(12 if s.d == 2 else 0): a = math.radians(-60 + 300 * i / 11); s.cyl(.14, .14, (.68 * math.cos(a), -.9, .68 * math.sin(a)), (.68 * math.cos(a), .95, .68 * math.sin(a)), 'grey', 7)
            s.cyl(.55 if s.d == 2 else .8, .55 if s.d == 2 else .8, (0, -.6, 0), (0, .6, 0), 'dark' if s.d == 2 else 'grey', 12)
def torpedo(s, n=5, L=7.8):
    drum(s, 1.1, 1.0, .5); w = .66
    with s.at(0, 0, 0), s.part('tubes', axis=[0, 1, 0], min=-2, max=2):
        for i in range(n): x = (i - (n - 1) / 2) * w; s.cyl(.3, .3, (x, -L / 2, .95), (x, L / 2, .95), 'grey', 10)
        s.box(n * w, .3, .75, 0, L * .3, .6, 'grey'); s.box(n * w * .9, 1.4, .8, 0, -L * .12, 1.15, 'grey', slope=.25)
def metel4(s, tilt=20, L=7.3, w=4.1, h=2.1):
    """KT-106 four tubes abreast (Krivak)."""
    drum(s, 1.7, 1.6, .7)
    with s.at(0, 0, .7), s.part('launcher', axis=[0, 1, 0], min=-2.2, max=2.2):
        with s.at(0, -.3, .25, pitch=tilt * .4): s.box(w, L, h, 0, 0, 0, 'grey', 'wall', floor=True); [s.quad((x - .42, L / 2 + .02, .45), (x + .42, L / 2 + .02, .45), (x + .42, L / 2 + .02, 1.65), (x - .42, L / 2 + .02, 1.65), 'dark') for x in (1.5, .5, -.5, -1.5)] if s.d else None; s.mark('launcher', 0, L / 2, h / 2)
def metel22(s, L=8.0, tilt=15):
    """KT-100 two over two, fixed under the bridge wings (Kresta II, Udaloy); raised forward."""
    with s.at(0, 0, 0, pitch=tilt):
        s.box(2.5, L * .55, 2.6, 0, -L * .12, 0, 'grey', 'wall', floor=True)
        for x in (-.63, .63):
            for z in (.65, 1.92): s.cyl(.6, .6, (x, -L / 2, z), (x, L / 2, z), 'grey', 14); s.cyl(.66, .66, (x, L / 2 - .5, z), (x, L / 2, z), 'grey', 14)
        s.mark('launcher', 0, L / 2, 1.3)
def volna(s):
    """ZIF-101 twin arm launcher with two V-600 missiles."""
    with s.part('launcher', axis=[0, 1, 0], min=-3.1, max=3.1):
        drum(s, 1.6, 1.4, .8, n=18); s.box(1.1, 1.3, 1.5, 0, 0, .8, 'grey', slope=.15); s.cyl(.3, .3, (-1.3, 0, 1.95), (1.3, 0, 1.95), 'grey', 10)
        for x in (-1.15, 1.15):
            with s.at(x, 0, 1.95, pitch=10):
                s.box(.3, 4.6, .35, 0, .3, 0, 'grey'); s.cyl(.27, .27, (0, -2.2, -.35), (0, .2, -.35), 'white', 8); s.cyl(.19, .17, (0, .2, -.35), (0, 2.9, -.35), 'white', 8); s.cyl(.17, 0, (0, 2.9, -.35), (0, 3.6, -.35), 'white', 8)
                for k in (-1, 1): s.box(.9, .7, .03, 0, -1.9, -.36, 'white')
        s.mark('launcher', 0, 3, 2.2)
def shtorm(s):
    """B-187A twin arm launcher, missiles below deck."""
    with s.part('launcher', axis=[0, 1, 0], min=-3.1, max=3.1):
        drum(s, 1.7, 1.5, .8, n=18); s.box(1.5, 1.7, 1.5, 0, 0, .8, 'grey', slope=.2)
        for x in (-1.05, 1.05): s.box(.55, 5.2, .6, x, .4, 2.0, 'grey'); s.box(.2, 4.8, .25, x, .4, 1.75, 'steel')
        s.box(2.4, .6, .5, 0, 0, 2.0, 'grey'); s.mark('launcher', 0, 3, 2.2)
def osa(s, up=False):
    """ZIF-122: lid flush with its ring while stowed."""
    drum(s, 1.5, 1.45, .6, n=18); drum(s, 1.25, 1.15, .22, n=16, z=.6); s.mark('launcher', 0, 0, 1)
def dish(s, r, depth=.25, paint='lattice', n=16):
    """A round dish facing +Y from the origin."""
    if 2 * r < s.small or s.far: return
    n = n if s.d == 2 else 8; s.cyl(r * .35, r, (0, 0, 0), (0, depth * r, 0), paint, n, False); q = lambda k, i, y: (k * math.cos(2 * math.pi * i / n), y, k * math.sin(2 * math.pi * i / n))
    for i in range(n): s.quad(q(r, i, depth * r), q(r, i + 1, depth * r), q(r * .3, i + 1, .05), q(r * .3, i, .05), paint, cell=99, smooth=True)
    s.cap([q(r * .3, i, .05) for i in range(n)][::-1], paint, 'plain')
    if s.d == 2: s.bar((0, 0, 0), (0, r * .9, 0), .05); s.cyl(.14, .1, (0, r * .75, 0), (0, r * .95, 0), 'dark', 6)
def yatagan(s):
    """Peel Group (4R90) for Volna: two big and two small dish horns on a stalk."""
    drum(s, .6, .5, 1.5); s.box(1.3, 1.2, 1.9, 0, 0, 1.5, 'grey', slope=.1)
    with s.at(0, .5, 4.0): _plate(s, 4.2, 1.5, .5, 'lattice')
    with s.at(1.5, .5, 2.2): _plate(s, 1.3, 3.2, .3, 'lattice')
    with s.at(-1.2, .6, 2.7): dish(s, .7)
    with s.at(-1.2, .6, 1.5): dish(s, .5)
    s.bar((-1.5, .2, 2.6), (1.5, .2, 2.6), .15); s.bar((0, .2, 2), (0, .3, 4.2), .15)
def grom(s):
    """Head Lights (Grom-M): two big dishes side by side, smaller ones above."""
    drum(s, 1.2, 1.1, .9, n=16); s.box(2.0, 1.6, 1.6, 0, 0, .9, 'grey', slope=.1)
    for x in (-1.75, 1.75):
        with s.at(x, .6, 2.0): dish(s, 1.55, n=20)
        s.bar((0, .2, 1.9), (x, .6, 2.0), .22)
    for x in (-.8, .8):
        with s.at(x, .5, 3.5): dish(s, .75)
    s.box(1.5, .8, 1.5, 0, 0, 2.4, 'grey', slope=.1)
def volna3r41(s):
    """Top Dome: a 4 m hemisphere leaning on its cabin."""
    drum(s, 1.9, 1.7, 1.5, n=18); s.box(3.0, 2.6, 2.0, 0, -.2, 1.0, 'grey', slope=.2)
    with s.at(0, .1, 3.3, pitch=-60 + 30):
        s.cyl(2.05, 2.05, (0, 0, -.9), (0, 0, .15), 'grey', 24)
        s.ball(2.0, 0, 0, .15, 'radome', .95, 0, 24)
    for x in (-.9, .9): s.ball(.35, x, 1.3, 1.5, 'radome', 1, -90, 10)
def popgroup(s):
    """4R33 (Pop Group) for Osa: a drum with a dish and two small ones."""
    drum(s, .9, .8, .7); s.cyl(1.0, 1.0, (0, -.2, .7), (0, -.2, 2.0), 'grey', 16)
    with s.at(0, .8, 1.4): dish(s, .85)
    for x in (-1.0, 1.0):
        with s.at(x, .5, 1.5): dish(s, .35, n=10)
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=3.1), s.at(0, 0, 2.5): _plate(s, 2.0, .6, .2, 'lattice')
    s.cyl(.15, .15, (0, 0, 2), (0, 0, 2.5), 'grey', 8)
def owl(s):
    """MR-105 (Owl Screech / Hawk Screech): a cabin with one dish."""
    drum(s, .55, .5, .8); s.box(1.5, 1.2, 1.3, 0, -.3, .8, 'grey', slope=.1)
    with s.at(0, .4, 1.5): dish(s, .95)
def muffcob(s):
    """MR-103 (Muff Cob) for 57 mm."""
    drum(s, .5, .45, .7); s.cyl(.7, .75, (0, -.5, 1.3), (0, .5, 1.3), 'grey', 14); s.ball(.72, 0, .45, 1.3, 'radome', 1, -90, 12)
def topsail(s, w=8.6, h=7.0):
    """MR-600 Voskhod (Top Sail): a tall curved mesh, tilted back, with its feed boom."""
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=.7):
        drum(s, .6, .5, 1.6, n=12)
        with s.at(0, .6, 1.6 + h * .28, pitch=18): _plate(s, w, h, 1.0, 'lattice'); s.bar((0, -.3, -h * .4), (0, -.3, h * .45), .18)
        s.bar((0, .4, 1.5), (0, 3.0, 1.0), .15); s.box(1.6, .3, .3, 0, 3.0, .9, 'grey'); s.box(.9, 2.0, .7, 0, -.9, 1.2, 'grey')
def toppair(s):
    """MR-800 Flag (Top Pair): Top Sail with Big Net on its back."""
    topsail(s, 8.4, 6.2)
    with s.at(0, -2.3, 2.1, yaw=180), s.part('radar', axis=[0, 1, 0], spin=True, rate=.7): _plate(s, 6.4, 2.0, .9, 'lattice'); s.bar((0, 0, -.6), (0, 2.1, -.9), .1); s.bar((0, 0, 0), (0, -2.2, 0), .18)
def headnet(s, c=False):
    """MR-310 / MR-302 (Head Net C): two long mesh dishes back to back, one tilted."""
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=1.3):
        drum(s, .35, .3, 1.2, n=10)
        for yaw, roll in ((0, 0), (180, 30)):
            with s.at(0, 0, 1.9, yaw=yaw, roll=roll), s.at(0, .9, 0, pitch=8): _plate(s, 5.6, 1.5, .7, 'lattice'); s.bar((0, 0, -.5), (0, 1.5, -.8), .07)
        s.box(.6, 1.6, .5, 0, 0, 1.4, 'grey')
def bignet(s):
    """MR-500 Kliver (Big Net)."""
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=.8):
        drum(s, .35, .3, 1.3, n=10); 
        with s.at(0, .8, 2.0, pitch=8): _plate(s, 7.6, 2.2, 1.0, 'lattice'); s.bar((0, 0, -.9), (0, 2.4, -1.1), .09)
def strutpair(s):
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=1.6):
        drum(s, .3, .25, 1.0, n=8)
        for yaw in (0, 180):
            with s.at(0, 0, 1.7, yaw=yaw), s.at(0, .6, 0): _plate(s, 3.8, 1.5, .5, 'lattice')
def crosssword(s):
    """3R95 (Cross Sword): flat array, dish over it."""
    drum(s, 1.6, 1.5, .8, n=18); s.box(2.6, 2.2, 1.9, 0, -.1, .8, 'grey', slope=.15); s.cyl(.95, .95, (0, 1.0, 1.7), (0, 1.25, 1.7), 'radome', 16)
    for x in (-1.0, 1.0): s.cyl(.3, .3, (x, 1.0, 1.1), (x, 1.2, 1.1), 'radome', 8)
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=3.1), s.at(0, 0, 3.4): _plate(s, 2.6, .9, .3, 'lattice')
    s.cyl(.2, .2, (0, 0, 2.7), (0, 0, 3.3), 'grey', 8)
def satcom(s, r=1.2): drum(s, r * .5, r * .5, r * .7); s.ball(r, 0, 0, r * 1.4, 'radome')
def bell(s, n=2, r=.45):
    """Side Globe or Bell drums, one above the other, on an outrigger."""
    for i in range(n): s.cyl(r, r, (0, 0, i * r * 2.6), (0, 0, i * r * 2.6 + r * 1.2), 'radome', 12); s.ball(r, 0, 0, i * r * 2.6 + r * 1.2, 'radome', .7, 0, 12)
def sideglobe(s, n=4, step=2.3, r=.95):
    for i in range(n): s.ball(r, 0, 0, i * step, 'radome', 1, -90, 14); s.box(.5, .5, .3, 0, 0, i * step - .15, 'grey')
def hatchgrid(s, nx, ny, px, py, r, z=.0, paint='grey', h=.3):
    """Round launcher lids in a grid, each with its rim."""
    for i in range(nx):
        for j in range(ny):
            x, y = (i - (nx - 1) / 2) * px, (j - (ny - 1) / 2) * py; s.cyl(r, r * .93, (x, y, z), (x, y, z + h), paint, 16)
            if s.d == 2: s.bar((x - r * .7, y, z + h + .04), (x + r * .7, y, z + h + .04), .06)
def s300drum(s, R=2.1):
    """One B-204 revolver: eight lids in a ring round a hub."""
    s.cyl(R, R, (0, 0, 0), (0, 0, .25), 'grey', 26)
    if s.d:
        for i in range(8): a = 2 * math.pi * (i + .5) / 8; s.cyl(.56, .52, (1.42 * math.cos(a), 1.42 * math.sin(a), .25), (1.42 * math.cos(a), 1.42 * math.sin(a), .45), 'grey' , 12)
        s.cyl(.5, .5, (0, 0, .25), (0, 0, .5), 'dark', 10)
    s.mark('launcher', 0, 0, .6)
def bazalt2(s, L=12.6, r=1.12, tilt=9):
    """Two Bazalt tubes side by side."""
    with s.at(0, 0, 1.0, pitch=tilt):
        for x in (-1.2, 1.2):
            s.cyl(r, r, (x, -L / 2, r), (x, L / 2, r), 'grey', 18, row='wall'); s.cyl(r * 1.1, r * 1.1, (x, L / 2 - .9, r), (x, L / 2, r), 'grey', 18); s.cyl(r * 1.1, r * 1.1, (x, -L / 2, r), (x, -L / 2 + .6, r), 'grey', 18); s.cyl(r * 1.06, r * 1.06, (x, 0, r), (x, .35, r), 'grey', 18)
            s.ball(r * .96, x, L / 2 - .25, r, 'grey', 1, -90, 12)
        s.mark('launcher', 0, L / 2, r)
    for y, h in ((-L * .3, .7), (L * .3, 2.6)): s.box(3.6, .6, h, 0, y, 0, 'grey')
def ka27(s, paint='grey', fold=True):
    """A Kamov on deck, nose forward."""
    H = [(-.5, 0), (.5, 0), (.95, .5), (.95, 1.9), (.5, 2.4), (-.5, 2.4), (-.95, 1.9), (-.95, .5)]; n = len(H); S = [(-3.1, .55, .7), (-2.0, 1, .35), (2.2, 1, .3), (3.3, .8, .3), (4.0, .4, .45)]
    for (y0, k0, u0), (y1, k1, u1) in zip(S, S[1:]):
        for i in range(n):
            a, b = H[i], H[(i + 1) % n]; p = lambda q, k, y, u: (q[0] * k, y, u + .25 + q[1] * k); s.quad(p(b, k0, y0, u0), p(a, k0, y0, u0), p(a, k1, y1, u1), p(b, k1, y1, u1), 'glass' if y0 >= 2.2 and q_up(a, b) else paint, cell=99, smooth=True)
    s.cap([(x * .4, 4.0, .7 + z * .4) for x, z in H][::-1], paint, 'plain')
    s.box(1.2, 3.4, .7, 0, -.1, 2.6, paint, slope=.2, front=.5, back=.5); s.box(.9, 3.3, .8, 0, -4.2, 1.9, paint, slope=.15); s.box(4.4, 1.0, .1, 0, -5.5, 2.3, paint)
    for x in (-2.2, 2.2): s.box(.1, 1.3, 1.9, x, -5.6, 1.5, paint)
    s.cyl(.14, .12, (0, 0, 3.2), (0, 0, 4.9), 'dark', 8)
    for z in (3.6, 4.7):
        for k in (-.12, 0, .12): s.box(.32, 5.9, .05, k * 8, -3.2, z, 'dark')
    for x, y in ((-1.3, -1.3), (1.3, -1.3), (-.6, 2.3), (.6, 2.3)): s.cyl(.28, .28, (x - .1, y, .28), (x + .1, y, .28), 'black', 10); s.bar((x * .6, y, .9), (x, y, .3), .07)
def q_up(a, b): return (a[1] + b[1]) > 1.6
def yak38(s, no='21'):
    """A Yak-38 on deck with folded wings, nose forward: dark blue over green, lift engine door open behind the cockpit."""
    R = [(-8.0, .33, 1.95, 1), (-6.6, .55, 1.85, 1), (-4.0, .74, 1.75, 1), (-1.5, .8, 1.7, 1), (1.5, .8, 1.7, 1.05), (3.6, .66, 1.72, 1.15), (5.2, .52, 1.66, 1.15), (6.8, .3, 1.56, 1.05), (7.7, .1, 1.5, 1)]; n = 14 if s.d == 2 else 8
    P = lambda y, r, z, k, i: (r * math.cos(2 * math.pi * i / n), y, z + r * k * math.sin(2 * math.pi * i / n)); two = lambda w, c='navyblue': (s.quad(*w, c, cell=99), s.quad(*w[::-1], c, cell=99))
    for a, b in zip(R, R[1:]):
        for i in range(n): s.quad(P(*a, i + 1), P(*a, i), P(*b, i), P(*b, i + 1), 'yakgreen' if n * .55 <= i < n * .95 else 'radome' if b is R[-1] else 'navyblue', cell=99, smooth=True)
    s.cyl(.05, .02, (0, 7.6, 1.5), (0, 8.5, 1.5), 'steel', 5); s.cyl(.3, .3, (0, -7.95, 1.95), (0, -8.02, 1.95), 'black', 10)
    for k, (y, h, w) in enumerate(((5.5, .12, .28), (4.9, .52, .36), (4.1, .62, .38), (3.4, .42, .34))): pass
    C = [(5.6, .02, .2), (5.0, .5, .36), (4.3, .62, .4), (3.5, .5, .36), (2.9, .05, .25)]                      # canopy
    A = lambda c, i: (c[2] * math.cos(math.pi * i / 6), c[0], 2.17 + c[1] * math.sin(math.pi * i / 6))
    for a, b in zip(C[1:], C):
        for i in range(6): s.quad(A(a, i + 1), A(a, i), A(b, i), A(b, i + 1), 'canopy', cell=99, smooth=True)
    if s.d == 2: s.box(.86, .07, .5, 0, 4.72, 2.2, 'navyblue', slope=.2); s.quad((-.5, .9, 2.45), (.5, .9, 2.45), (.5, 1.5, 3.35), (-.5, 1.5, 3.35), 'navyblue'); s.quad((.5, .9, 2.45), (-.5, .9, 2.45), (-.5, 1.5, 3.35), (.5, 1.5, 3.35), 'steel'); s.box(.9, 1.5, .05, 0, 2.1, 2.5, 'black')
    for m in (-1, 1):
        S = lambda *w: [tuple((m * x, y, z)) for x, y, z in (w if m > 0 else w[::-1])]
        q = [(.62, 3.3, 1.2), (1.3, 3.0, 1.15), (1.35, 3.1, 2.3), (.62, 3.4, 2.35)]; s.quad(*S(*q)[::-1], 'black', cell=99)                     # intake and its trunk
        b = [(.6, -2.2, 1.2), (.75, -2.2, 1.2), (.75, -2.2, 2.1), (.6, -2.2, 2.1)]; s.quad(*S(b[1], q[1], q[2], b[2])[::-1] if False else S(b[1], q[1], q[2], b[2]), 'navyblue', cell=99); s.quad(*S(b[2], q[2], q[3], b[3]), 'navyblue', cell=99); s.quad(*S(b[0], q[0], q[1], b[1])[::-1], 'yakgreen', cell=99)
        w = [(.75, 1.4, 2.1), (.75, -3.0, 2.1), (2.25, -2.9, 1.95), (2.25, -.3, 1.95)]; s.quad(*S(*w)[::-1], 'navyblue', cell=99); s.quad(*S(*[(x, y, z - .14) for x, y, z in w]), 'yakgreen', cell=99)
        w = [(2.25, -.3, 1.95), (2.25, -2.9, 1.95), (1.75, -2.9, 3.75), (1.75, -1.7, 3.75)]; s.quad(*S(*w), 'yakgreen', cell=99); s.quad(*S(*w)[::-1], 'navyblue', cell=99)
        w = [(.45, -5.9, 2.1), (.45, -7.6, 2.1), (2.25, -8.3, 1.8), (2.25, -7.5, 1.8)]; s.quad(*S(*w)[::-1], 'navyblue', cell=99); s.quad(*S(*w), 'yakgreen', cell=99)
        w = [(.07, -4.6, 2.4), (.05, -7.7, 2.3), (.02, -8.5, 4.35), (.02, -7.35, 4.35)]; s.quad(*S(*w)[::-1] if False else S(*w), 'navyblue', cell=99)
        s.cyl(.33, .33, (m * 1.25 - .11, -2.2, .33), (m * 1.25 + .11, -2.2, .33), 'black', 10); s.bar((m * 1.2, -2.2, .35), (m * .7, -1.9, 1.3), .07, 'steel')
        if s.d == 2:
            star = [((.5 if i % 2 == 0 else .2) * math.sin(math.pi * i / 5), (.5 if i % 2 == 0 else .2) * math.cos(math.pi * i / 5)) for i in range(10)]
            for y, z, x in ((-7.5, 3.35, .07),): s.face([(m * x, y + a * m, z + c) for a, c in star], [(.95, .03)] * 10, 'red')
            cu = None
    if s.d == 2:
        for m in (-1, 1):
            for i, ch in enumerate(no): x0 = .25 * (i - .5) * 2; digit(s, ch, .62, lambda u, v, m=m, x0=x0: (m * (1.33 - .02 * 0 + .03 - (3.05 - (2.1 - m * (-(x0 + u)))) * .105), 2.1 - m * (-(x0 + u)), 1.4 + v), m)
    s.cyl(.27, .27, (-.1, 5.0, .27), (.1, 5.0, .27), 'black', 10); s.bar((0, 5.0, .3), (0, 5.0, 1.3), .06, 'steel')
SEG = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg'}
def digit(s, ch, h, at, m):
    """A figure of straight strokes on the surface at(along, up)."""
    w, t = h * .5, h * .15; a, b = -w / 2, w / 2
    R = {'a': (a, h - t, b, h), 'd': (a, 0, b, t), 'g': (a, (h - t) / 2, b, (h + t) / 2), 'f': (a, h / 2, a + t, h), 'b': (b - t, h / 2, b, h), 'e': (a, 0, a + t, h / 2), 'c': (b - t, 0, b, h / 2)}
    for k in SEG[ch]: x0, y0, x1, y1 = R[k]; s.face([at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], [(.95, .03), (.951, .03), (.951, .031), (.95, .031)], 'white')
def tug(s, paint='yellow'):
    """A low deck tractor."""
    s.box(1.5, 3.2, .55, 0, 0, .35, paint, front=.15); s.box(1.3, 1.0, .35, 0, .9, .9, paint, front=.2); s.box(.7, .5, .6, -.3, -.3, .9, 'black', back=.1); s.bar((0, -1.6, .5), (0, -3.6, .35), .06, 'dark')
    for x in (-1, 1): [s.cyl(.36, .36, (x * .72 - .13, y, .36), (x * .72 + .13, y, .36), 'black', 10) for y in (1.0, -1.0)]
def man(s, paint='canvas', helmet='white'):
    """A standing deckhand, 1.75 m."""
    for x in (-.1, .1): s.box(.16, .2, .85, x, 0, 0, 'dark')
    s.box(.46, .26, .62, 0, 0, .85, paint, slope=.04); [s.box(.11, .15, .6, x, .03, .85, paint) for x in (-.28, .28)]; s.ball(.13, 0, 0, 1.62, helmet, 1.1, -90, 8)
def trolley(s):
    s.box(1.0, 2.6, .12, 0, 0, .4, 'steel'); [s.cyl(.2, .2, (x - .05, y, .2), (x + .05, y, .2), 'black', 8) for x in (-.45, .45) for y in (-1, 1)]; [s.cyl(.17, .17, (x, -1.1, .7), (x, 1.1, .7), 'canvas', 8) for x in (-.25, .25)]
def antenna(s, a, h, r=.07): s.cyl(r, r * .4, a, (a[0], a[1], a[2] + h), 'grey', 6, False)
def spar(s, y, z, w, h=1.2):
    """A yard with aerials at its ends."""
    for m in (-1, 1): s.bar((0, y, z), (m * w, y, z + .1), .1); s.cyl(.12, .1, (m * w, y, z), (m * w, y, z + h), 'radome', 8)
def cable(s, a, b): 
    if s.d == 2: s.ribbon(Vector(a), Vector(b), .035, 'black')
def breakwater(s, m, w, out, h=.9, sweep=4):
    """A V shaped breakwater `m` metres from the bow, half width w."""
    Y, z = s.bow, s.zd
    for k in (1, -1):
        A, B = (0, Y(m)), (k * w, Y(m + sweep)); a, b = (A, B) if k < 0 else (B, A); za, zb = (z(m), z(m + sweep)) if k < 0 else (z(m + sweep), z(m))
        s.quad((*b, zb), (*a, za), (*a, za + h), (*b, zb + h), 'grey'); s.quad((*a, za), (*b, zb), (*b, zb + h), (*a, za + h), 'grey')
def forecastle(s, bl, anchors=(7, 18), extra=()):
    """Capstans, chains, bollards and staffs common to every bow."""
    Y, z = s.bow, s.zd
    for m in (1, -1):
        capstan(s, m * 1.3, Y(anchors[1]), z(anchors[1])); chain(s, m * 1.3, Y(anchors[1] - .6), Y(anchors[0]), z((anchors[0] + anchors[1]) / 2))
    for k in bl: bollards(s, s.hb(k) - .8, Y(k), z(k))
    s.cyl(.05, .03, (0, Y(1.0), z(1)), (0, Y(.5), z(1) + 3.5), 'grey', 6); s.cyl(.05, .03, (0, Y(s.L - .6), z(s.L - .6)), (0, Y(s.L - .2), z(s.L) + 3.5), 'grey', 6)
def scatter(s, a, b, z=None, n=12, edge=.7):
    """Deck gear along both edges between a and b metres from the bow."""
    r = s.r; clutter(s, [(r.choice((1, -1)) * (s.hb(m) - edge - r.random() * .5), s.bow(m), s.zd(m) if z is None else z) for m in (r.uniform(a, b) for _ in range(n))])
def stripe(s, a, b, z, w=.25, paint='white'):
    """A painted line from a to b (x, y)."""
    if not s.d: return
    d = Vector((b[0] - a[0], b[1] - a[1], 0)).normalized(); u = Vector((-d.y, d.x, 0)) * w / 2; A, B = Vector((*a, z)), Vector((*b, z)); s.quad(A - u, A - u if False else B - u, B + u, A + u, paint, cell=99)
def truck(s, paint='canvas'):
    """An army lorry on deck: bonnet, cab with its panes, canvas tilt on a wooden bed."""
    s.box(1.1, 6.4, .28, 0, 0, .75, 'dark'); s.box(1.5, 1.3, .95, 0, 2.75, 1.0, paint, slope=.12, front=.12); s.box(2.3, 1.35, .7, 0, 1.45, 1.0, paint); s.box(2.3, 1.35, .75, 0, 1.45, 1.7, paint, slope=.14, front=.18, back=.03)
    s.box(2.4, 4.0, .6, 0, -1.35, 1.1, paint); s.prism([(-1.2, -3.35), (1.2, -3.35), (1.2, .65), (-1.2, .65)], [(-1.15, -3.33), (1.15, -3.33), (1.15, .63), (-1.15, .63)], 1.7, 2.5, 'pad', 'plain'); s.prism([(-1.15, -3.33), (1.15, -3.33), (1.15, .63), (-1.15, .63)], [(-.7, -3.3), (.7, -3.3), (.7, .6), (-.7, .6)], 2.5, 2.9, 'pad', 'plain', 'pad')
    if s.d == 2:
        s.box(1.7, .06, .42, 0, 2.05, 1.85, 'black', slope=.06); [s.box(.05, .8, .4, x * 1.1, 1.45, 1.85, 'black') for x in (-1, 1)]; s.box(2.1, .15, .25, 0, 3.45, .8, 'dark'); [s.box(.45, 1.15, .1, x * .98, 2.7, 1.12, paint) for x in (-1, 1)]
    for x in (-1, 1):
        for y in (2.65, -1.1, -2.35): s.cyl(.5, .5, (x - .16, y, .5), (x + .16, y, .5), 'black', 12); s.cyl(.24, .24, (x * 1.17, y, .5), (x * 1.19, y, .5), paint, 8) if s.d == 2 else None
def tank(s, paint='canvas'):
    """A T-55 as deck cargo: tracks round their wheels, sloped bow, low cast turret with cupola and long gun."""
    for m in (-1, 1):
        for w, p, e in ((.58, 'black', 0), ): s.prism([(m * 1.32 - w / 2, -2.5), (m * 1.32 + w / 2, -2.5), (m * 1.32 + w / 2, 2.4), (m * 1.32 - w / 2, 2.4)], [(m * 1.32 - w / 2, -3.05), (m * 1.32 + w / 2, -3.05), (m * 1.32 + w / 2, 3.05), (m * 1.32 - w / 2, 3.05)], 0, .55, p); s.box(w, 6.1, .28, m * 1.32, 0, .55, p, front=.25, back=.25)
        if s.d == 2: [s.cyl(.4, .4, (m * 1.5, y, .43), (m * 1.64, y, .43), paint, 12) for y in (-2.05, -1.1, -.2, .7, 1.75)]
        s.box(.72, 5.9, .07, m * 1.33, 0, .88, paint); s.box(.5, 1.5, .28, m * 1.35, .9, .95, paint); s.box(.5, 1.2, .25, m * 1.35, -1.2, .95, paint)
        if s.d == 2: s.cyl(.27, .27, (m * .1, -3.1, 1.15), (m * 1.15, -3.1, 1.15), paint, 10)
    s.prism([(-1.0, -2.9), (1.0, -2.9), (1.0, 2.2), (-1.0, 2.2)], [(-1.0, -3.0), (1.0, -3.0), (1.0, 3.0), (-1.0, 3.0)], .35, .8, paint); s.prism([(-1.0, -3.0), (1.0, -3.0), (1.0, 3.0), (-1.0, 3.0)], [(-1.0, -2.8), (1.0, -2.8), (1.0, 1.9), (-1.0, 1.9)], .8, 1.3, paint, 'plain', paint)
    n = 16 if s.d == 2 else 8 if s.d else 6; E = lambda a, b, c: [(a * math.cos(2 * math.pi * i / n), c + b * math.sin(2 * math.pi * i / n)) for i in range(n)]
    for a, b, z0, z1 in ((E(1.12, 1.3, .35), E(1.05, 1.2, .32), 1.3, 1.62), (E(1.05, 1.2, .32), E(.78, .9, .2), 1.62, 1.95), (E(.78, .9, .2), E(.4, .5, .1), 1.95, 2.1)): s.prism(a, b, z0, z1, paint, 'plain', paint)
    s.cyl(.3, .27, (-.45, .05, 1.95), (-.45, .05, 2.22), paint, 10); s.cyl(.28, .26, (.45, 0, 1.95), (.45, 0, 2.15), paint, 10)
    s.cyl(.11, .085, (0, 1.4, 1.68), (0, 5.6, 1.78), paint, 8); s.cyl(.13, .13, (0, 5.1, 1.77), (0, 5.6, 1.78), paint, 8)
    if s.d == 2: s.bar((.45, .2, 2.25), (.45, 1.3, 2.4), .05, 'dark'); s.box(.35, .2, .25, .45, 1.15, 1.75, 'dark')
def reel_at(s, x, y, z):
    with s.at(x, y, z): reel(s)
def podkat(s, w=5.2):
    """MR-350 style low flyer radar: a long thin curved mesh."""
    with s.part('radar', axis=[0, 1, 0], spin=True, rate=3.1): drum(s, .3, .25, .8, n=8); s.at(0, .3, 1.1); _plate(s, w, .7, .6, 'lattice'); s.__exit__()
def funnel(s, x, y0, y1, z0, z1, w, slope=.3, rake=.6, cap=1.2, grille=None):
    """A gas turbine funnel block from y0 (aft) to y1 with its dark cap and uptakes."""
    a = w / 2; s.prism([(x - a, y0), (x + a, y0), (x + a, y1), (x - a, y1)], [(x - a + slope, y0 + rake * .3), (x + a - slope, y0 + rake * .3), (x + a - slope, y1 - rake), (x - a + slope, y1 - rake)], z0, z1, 'grey', 'wall', 'grey')
    s.box(w - 2 * slope + .1, y1 - y0 - rake * 1.3 + .1, cap, x, (y0 + y1) / 2 - rake * .35, z1, 'dark', slope=.08, front=.1, back=.05, roof='black'); n = max(1, int((y1 - y0) / 2.2))
    if s.d: [s.box((w - 2 * slope) * .7, .9, .35, x, y0 + rake * .3 + (k + .5) * (y1 - y0 - rake * 1.3) / n, z1 + cap, 'black') for k in range(n)]
    if grille and s.d:
        for m in (-1, 1): X = x + m * (a + .03); P = [(X, y0 + .8, z0 + grille[0]), (X, y1 - 1.2, z0 + grille[0]), (X - m * slope * .6, y1 - 1.4, z0 + grille[1]), (X - m * slope * .6, y0 + .9, z0 + grille[1])]; s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), 'grey', 'grille')
    s.mark('funnel', x, (y0 + y1) / 2, z1 + cap + .3)

BOXES = ('hullred', 'hullblue', 'rust', 'hullgreen', 'steel', 'orange', 'white')
def container(s, x, y, z, L=12.2, paint=None, n=1):
    """A 40 or 20 foot container lying fore and aft (n stacked)."""
    for k in range(n if s.d else 1): s.box(2.44, L, 2.59 * (1 if s.d else n) - .04, x, y, z + k * 2.6, paint or s.r.choice(BOXES), 'wall')
def stacks(s, xs, ms, z, high, L=12.2):
    """Rows of containers: across at xs, centred ms metres from the bow. The far version shows each row as one block."""
    for m in ms:
        if s.d == 0: s.box(xs[-1] - xs[0] + 2.5, L, 2.6 * high, (xs[0] + xs[-1]) / 2, s.bow(m), z, s.r.choice(BOXES), 'wall'); continue
        for x in xs: container(s, x, s.bow(m), z, L, n=s.r.randint(max(1, high - 1), high))
def hatch(s, w, a, b, z, h=1.3, paint='grey', x=0):
    """A cargo hatch from a to b metres from the bow: coaming, cover panels."""
    s.box(w, b - a, h, x, s.bow((a + b) / 2), z, paint, 'wall', roof='hatch')
    if s.d == 2:
        for k in range(1, int((b - a) / 3.2)): s.box(w + .15, .22, .16, x, s.bow(a + k * (b - a) / int((b - a) / 3.2)), z + h, paint)
        for m in (-1, 1): [s.box(.18, .14, h, x + m * (w / 2 + .09), s.bow(a + k), z, paint) for k in range(1, int(b - a), 2)]
def deckcrane(s, h, reach, paint='grey', tilt=12, r=.75):
    """A pedestal crane, its jib stowed along +y."""
    s.cyl(r, r * .85, (0, 0, 0), (0, 0, h), paint, 14); s.box(r * 2.5, r * 3, 2.2, 0, 0, h, paint, slope=.15, front=.4); s.box(r * 1.4, .08, .8, 0, r * 1.4, h + .9, 'glass')
    with s.at(0, r, h + .7, pitch=tilt):
        if s.d: [s.bar((x, 0, 0), (x * .4, reach, 0), .13, paint) for x in (-r, r)]; [s.bar((-r * (1 - .6 * k / 8), reach * k / 8, 0), (r * (1 - .6 * (k + 1) / 8), reach * (k + 1) / 8, 0), .07, paint) for k in range(8)]
        else: s.box(r * 1.2, reach, .3, 0, reach / 2, 0, paint)
    if s.d: s.cyl(.05, .05, (0, r * .5, h + 3.2), (0, reach * .97, h + .7 + reach * .2), 'dark', 4); s.bar((0, -r, h + 2), (0, r * .5, h + 3.3), .12, paint)
def pipes(s, xs, a, b, z, paint='grey', r=.17):
    if s.d: [s.cyl(r, r, (x, s.bow(a), z), (x, s.bow(b), z), paint, 6) for x in xs]; [s.box(abs(xs[-1] - xs[0]) + .6, .2, .5, (xs[0] + xs[-1]) / 2, s.bow(a + k * 5), z - .6, 'grey') for k in range(1, int((b - a) / 5))]
def bulwark(s, a, b, h, paint, step=3.0):
    """A solid plate rail along the deck edge, a to b metres from the bow."""
    if s.far: return
    n = max(1, int((b - a) / (step if s.d == 2 else step * 3)))
    for i in range(n):
        p, q = a + (b - a) * i / n, a + (b - a) * (i + 1) / n
        for m in (1, -1):
            (x0, y0, z0), (x1, y1, z1) = s.edge(p), s.edge(q); A, B = (m * (x0 + .01), y0, z0), (m * (x1 + .01), y1, z1); up = lambda v: (v[0], v[1], v[2] + h); P = [B, A, up(A), up(B)]; I = [(v[0] - m * .14, v[1], v[2]) for v in P]
            s.quad(*(P if m > 0 else [P[1], P[0], P[3], P[2]]), paint, cell=99); s.quad(*(I if m < 0 else [I[1], I[0], I[3], I[2]]), paint, cell=99); T = [P[3], P[2], I[2], I[3]]; s.quad(*(T if m > 0 else T[::-1]), paint, cell=99)
def ropes(s, a, b, r=.05): s.cyl(r, r, a, b, 'dark', 4) if s.d else None
def navscanner(s, w=2.4):
    drum(s, .15, .12, 1.0, n=6); palm(s, w) if False else s.at(0, 0, 1.0); palm(s, w); s.__exit__()

def _near(f):
    """Small gear is left out of the farthest version."""
    return lambda s, *a, **k: None if s.far else f(s, *a, **k)
for _n in ('ropes navscanner ka27 yak38 tug man trolley boat raft reel capstan crane rbu6000 rbu1000 torpedo torpedo2 ak630 ak230 v11 orekh vympel lev ecm bell owl muffcob popgroup yatagan ladder ring stripe spar antenna satcom s300drum truck tank whip chain podkat strutpair').split(): globals()[_n] = _near(globals()[_n])
