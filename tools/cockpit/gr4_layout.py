"""Layout of the TSR-2 GR.4 front cockpit: where every panel, switch, dial and display is, and what is painted on the panels.

Used by build_gr4.py (Blender). Has no Blender in it, so the panel art can be drawn on its own:  python3 gr4_layout.py out.png

EYE FRAME: the origin is the pilot's design eye point; points are written (x, y, d) in metres with x right, y up and d the
distance AHEAD of the eye. Each panel has its own flat coordinates: u right and v up from its centre, in metres.
"""
import json, math, random, sys
import os
from PIL import Image, ImageDraw
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engrave

SS = 2                     # panels are drawn this many times finer than the finished picture, then scaled down
FINAL_PPM = 3000           # pixels per metre of panel in the finished picture
PPM = FINAL_PPM * SS       # pixels per metre while drawing
ATLAS = (6144, 3072)
# Heights in the relief picture (128 is the paint; one step is 0.01 mm): a plate laid on the panel, a window sunk into it.
RAISED, SUNK = 188, 40


# ---------------- vectors in the eye frame ----------------
def sub(a, b): return tuple(p - q for p, q in zip(a, b))
def add(a, b): return tuple(p + q for p, q in zip(a, b))
def mul(a, k): return tuple(p * k for p in a)
def dot(a, b): return sum(p * q for p, q in zip(a, b))
def norm(a):
    n = math.sqrt(dot(a, a))
    return tuple(p / n for p in a)
def cross(a, b):
    """Cross product of (x, y, d) vectors; d runs forward (three.js -z), so the sign is turned round to keep right x up = towards the pilot."""
    ax, ay, az = a[0], a[1], -a[2]
    bx, by, bz = b[0], b[1], -b[2]
    x, y, z = ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx
    return (x, y, -z)


GREY = (101, 105, 104)        # panel plates (a mid grey like the photograph's)
BLACK = (37, 37, 36)          # satin black, gone a little brown with age
WHITE = (214, 213, 203)       # engraved lettering, filled with paint that has yellowed
YELLOW = (204, 158, 40)
GREEN = (120, 196, 142)
AMBER = (240, 184, 92)
RED = (238, 104, 82)

PANELS = []


def wall_half(d):
    """Half-width of the cockpit wall just under the sill, d ahead of the eye (30 mm more at console height)."""
    return .530 - .055 * d if d < .2 else .519 - (d - .2) * .10


CONTROLS = []


class Panel:
    def __init__(self, name, w, h, centre, right, up, bg=GREY):
        self.name, self.w, self.h, self.c = name, w, h, centre
        self.right = norm(right)
        self.normal = norm(cross(self.right, up))
        self.up = cross(self.normal, self.right)
        self.W, self.H = int(round(w * PPM)), int(round(h * PPM))
        self.img = Image.new('RGB', (self.W, self.H), bg)
        self.lit = Image.new('L', (self.W, self.H), 0)      # what glows at night: the legends
        self.hgt = Image.new('L', (self.W, self.H), 128)    # relief
        self.gls = Image.new('L', (self.W, self.H), 158 if bg == GREY else 138)    # roughness of the paint, 0 to 255
        self.cut = Image.new('L', (self.W, self.H), 0)      # where the engraver's cutter went
        self.d = ImageDraw.Draw(self.img)
        self.c_ = ImageDraw.Draw(self.cut)
        self.l = ImageDraw.Draw(self.lit)
        self.z = ImageDraw.Draw(self.hgt)
        self.g = ImageDraw.Draw(self.gls)
        self.screws = []
        self.dials, self.lamps, self.displays = [], [], []
        PANELS.append(self)

    def at(self, u, v, w=0.0):
        return add(self.c, add(mul(self.right, u), add(mul(self.up, v), mul(self.normal, w))))

    def px(self, u, v): return ((u + self.w / 2) * PPM, (self.h / 2 - v) * PPM)

    # ---- painting ----
    def text(self, t, u, v, size=0.0046, col=WHITE, lit=True):
        """Engraved words; size is roughly the height of the letters."""
        h = size * PPM * .92
        engrave.write(self.d, self.px(u, v), t, h, col)
        engrave.write(self.c_, self.px(u, v), t, h, 255, .19)
        engrave.write(self.g, self.px(u, v), t, h, 200)
        if lit: engrave.write(self.l, self.px(u, v), t, h, 255)

    def rect(self, u, v, w, h, fill=None, line=None, lw=0.0008, r=0.0, relief=None, rough=None):
        x0, y0 = self.px(u - w / 2, v + h / 2)
        x1, y1 = self.px(u + w / 2, v - h / 2)
        box = [x0, y0, x1, y1]
        self.d.rounded_rectangle(box, radius=r * PPM, fill=fill, outline=line, width=max(1, int(lw * PPM)))
        if relief is not None: self.z.rounded_rectangle(box, radius=r * PPM, fill=relief)
        if rough is not None: self.g.rounded_rectangle(box, radius=r * PPM, fill=rough)

    def window(self, u, v, w, h):
        """The dark rebate a lamp, legend or button sits in."""
        self.rect(u, v, w + .0014, h + .0014, (52, 53, 52), r=.0012, relief=150)
        self.rect(u, v, w, h, (9, 9, 9), r=.0008, relief=SUNK, rough=120)

    def plate(self, u, v, w, h, title=None, bg=BLACK, screws=True):
        """A separate black control plate let into the panel, with its title and quarter-turn fasteners."""
        self.rect(u, v, w + 0.0014, h + 0.0014, (20, 20, 19), r=0.0024, relief=70)
        self.rect(u, v, w, h, bg, r=0.002, relief=RAISED, rough=138)
        if title:
            self.text(title, u, v + h / 2 - 0.0062, 0.0041)
        if screws and w > 0.08:
            for sx in (-1, 1):
                for sy in (-1, 1):
                    self.screw(u + sx * (w / 2 - 0.006), v + sy * (h / 2 - 0.006), 0.0031)

    def screw(self, u, v, r=0.003):
        """A quarter-turn fastener. The head is modelled in Blender; here is its dished seat and the ring worn round it."""
        x, y = self.px(u, v)
        R = r * PPM
        self.d.ellipse([x - R * 1.32, y - R * 1.32, x + R * 1.32, y + R * 1.32], fill=(58, 59, 58))
        self.z.ellipse([x - R * 1.32, y - R * 1.32, x + R * 1.32, y + R * 1.32], fill=88)
        self.screws.append((u, v, r, random.uniform(0, 180)))

    def stripes(self, u, v, w, h, step=0.007):
        tile = Image.new('RGB', (int(w * PPM), int(h * PPM)), YELLOW)
        td = ImageDraw.Draw(tile)
        s, H = step * PPM, h * PPM
        x = -H - s
        while x < w * PPM + H:
            td.polygon([(x, H), (x + s, H), (x + s + H, 0), (x + H, 0)], fill=(18, 18, 18))
            x += 2 * s
        x0, y0 = self.px(u - w / 2, v + h / 2)
        self.img.paste(tile, (int(x0), int(y0)))
        self.g.rectangle([x0, y0, x0 + tile.width, y0 + tile.height], fill=150)

    def ticks(self, u, v, r, marks, size=0.0036):
        for deg, lab in marks:
            a = math.radians(deg)
            s, c = math.sin(a), math.cos(a)
            p = [*self.px(u + s * r, v + c * r), *self.px(u + s * (r + .003), v + c * (r + .003))]
            n = max(2, int(.0006 * PPM))
            self.d.line(p, fill=WHITE, width=n); self.l.line(p, fill=255, width=n); self.c_.line(p, fill=255, width=n)
            if lab:
                k = r + .0062 + .0011 * len(lab) * abs(s)
                self.text(lab, u + s * k, v + c * k, size)

    # ---- things that stand on the panel ----
    def ctl(self, kind, id, u, v, label, action=None, states=None, **kw):
        CONTROLS.append(dict(id=id, kind=kind, panel=self.name, u=round(u, 4), v=round(v, 4), label=label, action=action, states=states or [], **kw))

    def toggle(self, id, u, v, label, action=None, states=('OFF', 'ON'), pos=-1, guard=None, text=None, names=True, size=0.0036):
        """Bat-handle switch: up is the last state. guard 'red' or 'stripe' adds a hinged cover."""
        self.text(text if text is not None else label, u, v + .0205, size)
        if names:
            if states[-1] != 'ON' or len(states) > 2:
                self.text(states[-1], u, v + .0145, size * .85)
                self.text(states[0], u, v - .0145, size * .85)
        self.ctl('toggle', id, u, v, label, action, list(states), pos=pos, guard=guard)

    def knob(self, id, u, v, label, marks, r=0.008, h=0.013, angle=0, action=None, states=None, text=None, size=0.0036, below=True):
        self.ticks(u, v, r * 1.25, marks)
        if below:
            self.text(text if text is not None else label, u, v - r * 1.25 - .0085, size)
        named = [m for m in marks if m[1]]
        self.ctl('knob', id, u, v, label, action, states or [m[1] for m in named], r=r, h=h, angle=angle, angles=[m[0] for m in named])

    def push(self, id, u, v, w, h, legend, label=None, action=None, size=None, col=WHITE, fill=(34, 37, 40), depth=0.004):
        """A square push button. Its legend is painted here and carried on the button's top."""
        self.window(u, v, w + .0022, h + .0022)
        self.rect(u, v, w, h, fill, relief=128, rough=112)
        if legend:
            self.text(legend, u, v, size or min(0.0042, h * .4), col)
        self.ctl('push', id, u, v, label or legend, action, ['PRESS'], w=w, h=h, depth=depth)

    def round_push(self, id, u, v, r, label, action=None, col='red', collar=True):
        self.ctl('round_push', id, u, v, label, action, ['PRESS'], r=r, col=col, collar=collar)

    def lamp(self, id, u, v, w, h, action=None, label=None, ppm=1600):
        """A window whose words the game writes. With an action it is also a lit push button."""
        self.window(u, v, w + .003, h + .003)
        self.lamps.append(dict(id=id, u=u, v=v, w=w, h=h, ppm=ppm))
        if action:
            self.ctl('lamp_push', 'btn_' + id, u, v, label or id, action, ['PRESS'], w=w, h=h)

    def dial(self, name, u, v, dia, square=True):
        """A round instrument whose face the game draws (names are the regions of its instrument picture)."""
        self.dials.append(dict(name=name, u=u, v=v, w=dia, h=dia, round=True, glow=False, flange=square))

    def lit_quad(self, name, u, v, w, h, action=None, label=None):
        self.window(u, v, w + .004, h + .004)
        self.dials.append(dict(name=name, u=u, v=v, w=w, h=h, round=False, glow=True))
        if action:
            self.ctl('lamp_push', 'btn_' + name, u, v, label, action, ['PRESS'], w=w, h=h)

    def display(self, id, u, v, size, screen):
        self.displays.append(dict(id=id, u=u, v=v, size=size, screen=screen))
        side = (size - screen) / 2
        names = ['TOP', 'RIGHT', 'BOTTOM', 'LEFT']
        for i in range(20):
            k = i % 5
            a = -screen / 2 + screen * (.16 + .17 * k)
            o = screen / 2 + side * .5
            bu, bv = [(a, o), (o, -a), (a, -o), (-o, -a)][i // 5]
            CONTROLS.append(dict(id=f'osb_{id}_{i:02d}', kind='osb', panel=self.name, u=round(u + bu, 4), v=round(v + bv, 4), label=f'{names[i // 5]} {k + 1}', action=None, states=['PRESS'], display=id, index=i))


def build():
    random.seed(4)
    PANELS.clear(); CONTROLS.clear()

    # ---------------- up-front controller, in the box under the head-up display (the photo's caption panel) ----------------
    t = math.radians(14)
    p = Panel('ufc', .36, .090, (0, -.272, .700), (1, 0, 0), (0, math.cos(t), math.sin(t)), BLACK)
    p.knob('hud_brt', -.160, .021, 'HUD brightness', [(-120, ''), (0, ''), (120, '')], r=.0075, angle=60, text='HUD BRT', size=.0032)
    p.text('NIGHT VIS', -.117, .0385, .0033); p.lamp('hudFlir', -.117, .023, .046, .020, 'do:hudFlirToggle', 'HUD Night Vision FLIR [Shift+F]')
    p.text('CKPT LTG', -.066, .0385, .0033); p.lamp('nvis', -.066, .023, .042, .020, 'do:cockpitNvisToggle', 'Cockpit Lighting: DAY/NVIS [Shift+G]')
    p.lit_quad('ufc', .023, .0245, .112, .028)
    for i, (k, n, act) in enumerate([('COM', 'Radio menu [Tab]', 'do:radioMenu'), ('NAV', 'Next waypoint [W]', 'do:waypointNext'), ('IFF', 'IFF', None), ('TCN', 'TACAN, steer home [/]', 'do:steerHome'),
                                     ('ILS', 'ILS, steer to the runway [/]', 'do:steerRunway'), ('A/P', 'Autopilot [A]', 'do:autopilot')]):
        p.push('ufc_' + k.lower().replace('/', ''), .105 + (i % 3) * .026, .0335 - (i // 3) * .019, .022, .015, k, 'Up-front controller: ' + n, act, size=.0040)
    p.text('MASTER MODE', -.107, -.0015, .0032)
    for i, (id, k, act) in enumerate([('modeNav', 'NAV', 'do:masterModeNav'), ('modeAa', 'A-A', 'do:masterModeAa'), ('modeAg', 'A-G', 'do:masterModeAg')]):
        p.lamp(id, -.155 + i * .048, -.018, .043, .021, act, f'Master Mode: {k} [Shift+Z]')
    p.text('CHAFF / FLARE', .023, -.0015, .0032); p.lamp('cmds', .023, -.018, .112, .021, ppm=1500)
    p.ctl('pad', 'btn_chaff', -.006, -.018, 'Dispense Chaff [C]', 'do:dispenseChaff', ['PRESS'], w=.054, h=.024)
    p.ctl('pad', 'btn_flare', .052, -.018, 'Dispense Flare [X]', 'do:dispenseFlare', ['PRESS'], w=.054, h=.024)
    p.text('BAY', .112, -.0015, .0032); p.lamp('bayMode', .112, -.018, .052, .021, 'do:bayDoors', 'Internal Weapons Bay AUTO/OPEN [D]')
    p.text('WSO', .160, -.0015, .0032); p.lamp('wsoCue', .160, -.018, .034, .021, 'do:cueWso', 'Cue AI WSO to HUD Boresight [Shift+C]')
    for sx in (-1, 1): p.screw(sx * .174, -.039); p.screw(sx * .174, .039)

    # ---------------- the two sloping strips either side of it (the photo's fire buttons and round holes) ----------------
    inner, outer = (.205, -.258, .715), (.505, -.372, .500)
    for s, name in ((-1, 'stripL'), (1, 'stripR')):
        a, b = (s * inner[0], *inner[1:]), (s * outer[0], *outer[1:])
        right = sub(a, b) if s < 0 else sub(b, a)
        c = mul(add(a, b), .5)
        eye = norm(mul(c, -1))
        r = norm(right)
        n = norm(sub(eye, mul(r, dot(eye, r))))
        up = cross(n, r)
        L = math.sqrt(dot(right, right))
        p = Panel(name, L, .070, c, right, up)
        k = -s          # k * u is measured towards the middle of the cockpit
        if s < 0:
            p.lit_quad('mwarn', .160, .012, .062, .026)
            p.text('WARNING', .160, -.012, .0044, RED)
            p.lit_quad('firel', .094, .012, .056, .026)
            p.stripes(.030, .012, .060, .034)
            p.text('FIRE BOTTLES', .030, -.0125, .0044, RED)
            p.round_push('fire_ext', .045, .012, .0105, 'Halon Fire Extinguisher [Shift+H]', 'do:extinguishFire')
            p.lamp('exting', .004, .012, .040, .020, None)
            p.toggle('ldg_lamp', -.032, -.002, 'Landing lamp', 'do:landingLamp', ('OFF', 'TAXI', 'LAND'), pos=-1, text='LAMP')
            p.toggle('wipe', -.064, -.002, 'Windscreen rain clearance', None, ('OFF', 'ON'), text='RAIN')
            p.toggle('demist', -.094, -.002, 'Windscreen demist', None, ('OFF', 'ON'), pos=1, text='DEMIST')
            p.dial('aoa', -.150, .000, .050, False)
            p.text('SMITHS', .094, -.013, .0039, (170, 176, 180), False)
        else:
            p.lit_quad('mcaution', -.160, .012, .062, .026, 'mcaution', 'Reset Master Caution')
            p.text('PRESS TO RESET', -.160, -.012, .0039, AMBER)
            p.stripes(-.098, .010, .030, .044)
            p.toggle('master_arm', -.098, .010, 'Master Arm SAFE/ARM [M]', 'do:masterArm', ('SAFE', 'ARM'), guard='red', text='', names=False)
            p.text('MASTER ARM', -.072, -.0215, .0047, AMBER)
            p.lamp('armFront', -.056, .010, .046, .024)
            p.stripes(.000, .010, .038, .038)
            p.round_push('jettison', .000, .010, .0115, 'Emergency Stores Jettison [Shift+J]', 'do:jettisonStores')
            p.text('CLEAR STORES', .002, -.0215, .0044, RED)
            p.round_push('g_reset', .042, .008, .006, 'Accelerometer reset', None, 'black', False); p.text('G RESET', .042, -.0085, .0042)
            p.knob('hud_dec', .080, .006, 'HUD declutter', [(-50, 'N'), (0, 'R'), (50, 'M')], r=.0075, angle=0, text='DECLUT')
            p.dial('gmeter', .150, .000, .050, False)
        for u in (-L / 2 + .008, L / 2 - .008): p.screw(u, .027); p.screw(u, -.027)

    # ---------------- main panel ----------------
    t = math.radians(16)
    p = Panel('centre', .62, .325, (0, -.526, .800), (1, 0, 0), (0, math.cos(t), math.sin(t)))
    p.display('L', -.209, .058, .158, .122)
    p.display('C', 0, .054, .190, .148)
    p.display('R', .209, .058, .158, .122)
    for n, u, lab in (('asi', -.262, 'KNOTS'), ('sadi', -.188, 'STBY ATT'), ('alt', -.114, 'ALTITUDE'), ('vvi', .114, 'CLIMB'), ('hdg', .188, 'HEADING'), ('clock', .262, 'CLOCK')):
        p.dial(n, u, -.082, .058)
        p.text(lab, u, -.1268, .0047)
    p.rect(0, -.088, .128, .068, (92, 96, 95), r=.004, relief=RAISED)
    p.knob('alt_baro', -.040, -.080, 'Altimeter pressure setting', [(-60, ''), (0, ''), (60, '')], r=.0085, angle=20, text='mb SET')
    p.knob('hdg_set', .040, -.080, 'Heading to hold: turn it 10 degrees left or right', [(-60, ''), (0, ''), (60, '')], r=.0085, angle=-30, action='do:heading', text='HDG SET')
    p.push('sadi_cage', 0, -.080, .026, .018, 'CAGE', 'Standby attitude: fast erect')
    p.rect(0, -.143, .200, .016, BLACK, r=.002, relief=RAISED, rough=138)
    p.text('BAC  TSR.2  GR.4   XR 227', 0, -.143, .0050)
    p.text('IAS LIMIT 900 KT   GEAR 250 KT', .208, -.1475, .0047, YELLOW, False)
    p.text('NO SMOKING   CHECK FUEL', -.208, -.1475, .0047, YELLOW, False)
    for u in (-.302, .302):
        for v in (-.154, -.05, .154): p.screw(u, v)

    # ---------------- lower side panels, turned towards the pilot ----------------
    yaw = math.radians(32)
    t = math.radians(14)
    for s, name in ((-1, 'wingL'), (1, 'wingR')):
        c = (s * (.318 + .105 * math.cos(yaw)), -.562, .775 - .105 * math.sin(yaw))
        p = Panel(name, .21, .235, c, (math.cos(yaw), 0, -s * math.sin(yaw)), (0, math.cos(t), math.sin(t)))
        if s < 0:
            p.text('UNDERCARRIAGE', -.050, .106, .0049)
            p.lit_quad('gear', -.050, .070, .084, .058, 'gear', 'Landing Gear UP/DOWN [G]')
            p.dial('rwr', .055, .070, .066)
            p.text('BLOWN FLAPS / BLC', -.046, .0290, .0040)
            p.lit_quad('flap', 0, .006, .180, .032, 'do:flapCycle', 'Blown Flaps / BLC [F / V]')
            p.plate(0, -.066, .196, .092, 'TERRAIN FOLLOWING')
            p.push('tfr_on', -.046, -.049, .076, .022, 'TFR ON / OFF', 'TFR Autopilot ON/OFF [K]', 'do:tfrToggle')
            p.push('tfr_alt', .046, -.049, .076, .022, 'CLEARANCE', 'TFR Clearance 100/200/500/1000 ft [Shift+K]', 'do:tfrClearance')
            p.lamp('frontTfr', 0, -.084, .172, .034)
        else:
            # nothing above v = .083: from the pilot's eye the sloping strip covers the top outer corner
            p.text('CENTRAL WARNING', -.020, .0885, .0049)
            p.lit_quad('caution', 0, .0450, .194, .076)
            p.text('OLYMPUS 22R / FUEL', 0, .0014, .0034)
            p.lit_quad('emd', 0, -.0490, .194, .088)

    # ---------------- consoles ----------------
    cin, cout, cy, d0, d1 = .27, .565, -.60, -.50, .62
    w, h = cout - cin, d1 - d0
    pl = Panel('conL', w, h, (-(cin + cout) / 2, cy, (d0 + d1) / 2), (1, 0, 0), (0, 0, 1))
    thr = -w / 2 + .094
    iu = thr + .062 + (w / 2 - thr - .062) / 2
    pw = w / 2 - thr - .062 - .010
    # landing group: gear and flap levers forward, with the lamp repeater
    pl.plate(iu, .455, pw, .190, 'LANDING')
    pl.ctl('lever_wheel', 'gear_lever', iu - .042, .462, 'Landing Gear Lever [G]', 'gear', ['UP', 'DOWN'])
    pl.ctl('lever_flap', 'flap_lever', iu + .040, .462, 'Blown Flaps Lever (UP/T-O/LAND) [F / V]', 'do:flapCycle', ['UP', 'T-O', 'LAND'])
    for u, lab in ((iu - .042, 'GEAR'), (iu + .040, 'FLAP')):
        pl.rect(u, .462, .011, .096, (6, 6, 6), r=.004, relief=0)
        pl.text(lab, u, .519, .0042)
    pl.text('DOWN', iu - .020, .502, .0036); pl.text('UP', iu - .020, .422, .0036)
    pl.text('LAND', iu + .018, .502, .0036); pl.text('T-O', iu + .020, .462, .0036); pl.text('UP', iu + .020, .422, .0036)
    pl.toggle('antiskid', iu - .040, .388, 'Anti-skid', None, ('OFF', 'ON'), pos=1, text='SKID')
    pl.toggle('nws', iu, .388, 'Nosewheel steering', None, ('LO', 'HI'), pos=-1, text='NWS')
    pl.toggle('brake_chute', iu + .040, .388, 'Brake parachute [Shift+Space]', 'do:brakeChute', ('STOWED', 'STREAM'), pos=-1, guard='stripe', text='CHUTE', names=False)
    # terrain following
    pl.plate(iu, .285, pw, .130, 'TERRAIN FOLLOWING')
    pl.toggle('tfr_master', iu - .052, .318, 'TFR Autopilot ON/OFF [K]', 'do:tfrToggle', ('OFF', 'ON'), text='TFR')
    pl.lamp('tfr', iu + .020, .320, .080, .028)
    pl.knob('tfr_clearance', iu - .038, .262, 'TFR Clearance [Shift+K]', [(-90, '100'), (-30, '200'), (30, '500'), (90, '1000')], r=.0095, action='do:tfrClearance', text='CLEAR FT')
    pl.knob('tfr_ride', iu + .040, .262, 'TFR Ride Soft/Med/Hard [Shift+L]', [(-60, 'SOFT'), (0, 'MED'), (60, 'HARD')], r=.0095, action='do:tfrRide', text='RIDE')
    # autopilot / stability
    pl.plate(iu, .150, pw, .120, 'AUTOSTABS  /  AUTOPILOT')
    for i, k in enumerate(('PITCH', 'ROLL', 'YAW')):
        pl.toggle('stab_' + k.lower(), iu - .044 + i * .044, .164, 'Autostabiliser ' + k.lower(), None, ('OFF', 'ON'), pos=1, text=k)
    for i, (k, n, act) in enumerate((('HDG', 'heading hold', 'do:apHeading'), ('ALT', 'height hold', 'do:apAltitude'), ('MACH', 'speed hold [Shift+U]', 'do:apSpeed'), ('TRK', 'route hold', 'do:apTrack'))):
        pl.push('ap_' + k.lower(), iu - .048 + i * .032, .116, .028, .018, k, f'Autopilot {n}', act)
    # fuel
    pl.plate(iu, .018, pw, .130, 'FUEL')
    for i, k in enumerate(('FWD', 'AFT', 'WING')):
        pl.toggle('pump_' + k.lower(), iu - .044 + i * .044, .042, 'Fuel pump ' + k.lower(), None, ('OFF', 'ON'), pos=1, text=k)
    pl.toggle('xfeed', iu - .044, -.014, 'Fuel crossfeed', None, ('SHUT', 'OPEN'), text='X-FEED', names=False)
    pl.toggle('fuel_dump', iu, -.014, 'Fuel dump', None, ('OFF', 'DUMP'), guard='red', text='DUMP', names=False)
    pl.knob('bingo', iu + .044, -.014, 'Bingo fuel set', [(-90, '1'), (0, '3'), (90, '5')], r=.0075, angle=-20, text='BINGO')
    # trims behind the throttles
    pl.plate(thr, -.083, .118, .100, 'TRIM', screws=False)
    pl.knob('trim_yaw', thr - .028, -.075, 'Rudder trim', [(-60, 'L'), (0, ''), (60, 'R')], r=.0095, text='YAW')
    pl.knob('trim_roll', thr + .028, -.075, 'Aileron trim', [(-60, 'L'), (0, ''), (60, 'R')], r=.0095, text='ROLL')
    pl.toggle('trim_stby', thr, -.112, 'Standby pitch trim', None, ('NU', 'ND'), pos=0, text='', size=.0036)
    # radio, IFF
    pl.plate(0, -.205, w - .02, .135, 'UHF  RADIO')
    pl.window(-.010, -.178, .110, .026)
    pl.text('243.000', -.010, -.178, .0125, (255, 179, 71))
    for i in range(4): pl.knob(f'uhf_f{i + 1}', -.055 + i * .030, -.210, f'UHF frequency digit {i + 1}', [], r=.0072, angle=i * 50, below=False)
    pl.knob('uhf_mode', -.110, -.205, 'UHF mode', [(-90, 'OFF'), (-30, 'T/R'), (30, 'ADF'), (90, 'GRD')], r=.009, angle=-30, text='MODE')
    pl.knob('uhf_vol', .108, -.205, 'UHF volume', [(-120, ''), (0, ''), (120, '')], r=.008, angle=70, text='VOL')
    pl.toggle('uhf_tone', .070, -.246, 'UHF tone', None, ('OFF', 'TONE'), text='TONE', names=False)
    pl.toggle('uhf_sql', .030, -.246, 'UHF squelch', None, ('OFF', 'ON'), pos=1, text='SQL')
    pl.plate(0, -.350, w - .02, .135, 'IFF  /  SSR')
    for i, k in enumerate(('M1', 'M2', 'M3/A', 'M4')):
        pl.toggle('iff_' + k.lower().replace('/', ''), -.068 + i * .031, -.330, 'IFF mode ' + k[1:], None, ('OUT', 'ON'), pos=1, text=k)
    pl.knob('iff_master', -.112, -.330, 'IFF master', [(-90, 'OFF'), (-30, 'SBY'), (30, 'NORM'), (90, 'EMER')], r=.010, angle=30, text='MASTER')
    pl.window(.030, -.387, .110, .022); pl.text('3 4 1 2', .030, -.387, .0105, (255, 179, 71))
    pl.push('iff_ident', -.092, -.390, .040, .020, 'IDENT', 'IFF ident')
    pl.plate(0, -.487, w - .02, .110, 'STOWAGE', screws=False)      # behind the seat's rail: nothing to press here
    # voice recorder and camera, beside the trims where they can be seen
    pl.plate(iu, -.092, pw, .080, 'RECORDER')
    pl.toggle('cvr', iu - .042, -.098, 'Voice recorder', None, ('OFF', 'ON'), pos=1, text='CVR')
    pl.toggle('hudcam', iu - .004, -.098, 'HUD camera', None, ('OFF', 'AUTO', 'ON'), pos=0, text='CAM')
    pl.push('rec_event', iu + .040, -.098, .034, .020, 'EVENT', 'Event marker')

    pr = Panel('conR', w, h, ((cin + cout) / 2, cy, (d0 + d1) / 2), (1, 0, 0), (0, 0, 1))
    pr.plate(0, .345, w - .02, .185, 'WEAPON  CONTROL')
    for i, (id, lab, act, st, gd) in enumerate([
        ('trigger_mode', 'A-A / A-G', 'do:triggerToggle', ('A-A', 'A-G'), None), ('bay_doors', 'BAY', 'do:bayDoors', ('AUTO', 'OPEN'), None),
        ('fuze', 'FUZE', 'do:fuzeToggle', ('INST', 'DLY'), None), ('toss', 'TOSS', 'do:tossToggle', ('OFF', 'ON'), None)]):
        nm = {'trigger_mode': 'Trigger Mode A-A/A-G', 'bay_doors': 'Internal Weapons Bay AUTO/OPEN [D]', 'fuze': 'Bomb Fuze Instant/Delay [Shift+D]', 'toss': 'Toss bombing: automatic release [Shift+Enter]'}[id]
        pr.toggle(id, -.105 + i * .046, .390, nm, act, st, text=lab, guard=gd, names=gd is None)
    pr.lamp('arm', 0, .345, .238, .034, ppm=1400)
    for i, (k, act, n) in enumerate([('TYPE', 'do:weaponAgNext', 'Next weapon type'), ('RIPPLE', 'do:rippleNext', 'Ripple quantity'), ('INTVL', 'do:rippleIntervalNext', 'Ripple interval'), ('TGT', 'do:targetGroundNext', 'Next ground target'), ('NEAR', 'do:targetGroundClosest', 'Closest ground target')]):
        pr.push('wpn_' + k.lower(), -.104 + i * .034, .304, .030, .020, k, n, act, size=.0038)
    pr.stripes(.103, .304, .052, .042)
    pr.round_push('sel_jett', .103, .304, .0125, 'Jettison the stores on the pylon picked by the PYLON knob', 'do:jettisonPylon')
    pr.text('SEL JETT', .103, .331, .0038)
    pr.text('PYLON', .098, .404, .0036)
    pr.knob('pylon_sel', .098, .384, 'Pylon to jettison', [(-100, 'LO'), (-50, 'LI'), (0, 'ALL'), (50, 'RI'), (100, 'RO')], r=.0085, angle=0, action='do:pylonSelect', states=['LEFT OUTER', 'LEFT INNER', 'ALL', 'RIGHT INNER', 'RIGHT OUTER'], below=False, size=.0030)
    pr.plate(0, .180, w - .02, .125, 'ELECTRONIC  WARFARE')
    for i, k in enumerate(('PWR', 'TEST', 'MODE', 'PRI')): pr.push('rwr_' + k.lower(), -.105 + i * .034, .212, .030, .018, k, 'Radar warning ' + k.lower())
    pr.toggle('jammer', -.095, .166, 'Jammer: off, navigator, on [Z]', 'do:jammerSwitch', ('OFF', 'SBY', 'JAM'), pos=0, text='JAM')
    pr.toggle('cm_auto', -.045, .166, 'Navigator drops chaff and flares', 'do:cmAuto', ('MAN', 'AUTO'), pos=-1, text='CMDS')
    pr.toggle('cm_jett', .005, .166, 'Flare jettison: six flares at once', 'do:flareJettison', ('OFF', 'JETT'), guard='red', text='FLR JETT', names=False)
    pr.knob('cm_prog', .085, .172, 'Chaff and flares per press', [(-90, '1'), (-30, '2'), (30, '3'), (90, '4')], r=.010, angle=-30, action='do:cmProgram', text='PROGRAM')
    # the photo's grid of round controls: the lighting and air-conditioning block
    pr.plate(-.035, .010, .205, .190, 'LIGHTING  /  CABIN  AIR')
    grid = [('lt_panel', 'PANEL', 'Panel lighting'), ('lt_console', 'CONSOLE', 'Console lighting'), ('lt_flood', 'FLOOD', 'Flood lighting'),
            ('lt_warn', 'WARN', 'Warning lamp dimmer'), ('cab_temp', 'TEMP', 'Cabin temperature'), ('cab_flow', 'FLOW', 'Cabin air flow'),
            ('suit_temp', 'SUIT', 'Air-ventilated suit temperature'), ('g_suit', 'G SUIT', 'Anti-g suit valve')]
    for i, (id, k, n) in enumerate(grid):
        pr.knob(id, -.110 + (i % 4) * .050, .058 - (i // 4) * .044, n, [(-120, ''), (-60, ''), (0, ''), (60, ''), (120, '')], r=.0088, angle=-90 + (i * 53) % 190, text=k)
    pr.toggle('nav_lights', -.110, -.052, 'Navigation Lights [N]', 'do:navLights', ('OFF', 'FLASH', 'STEADY'), text='NAV LTS', names=False)
    pr.lamp('nav', -.050, -.054, .084, .020)
    pr.toggle('anticoll', .022, -.052, 'Anti-collision lights', None, ('OFF', 'ON'), pos=1, text='A-COLL')
    pr.toggle('formation', .052, -.052, 'Formation lights', None, ('OFF', 'ON'), text='FORM')
    pr.stripes(.106, .010, .062, .190, .009)
    pr.plate(0, -.165, w - .02, .125, 'ENGINE  /  AIR  INTAKE')
    for i, (id, k, n) in enumerate([('intake_l', 'INTAKE L', 'Left intake cone'), ('intake_r', 'INTAKE R', 'Right intake cone'), ('anti_ice', 'ANTI-ICE', 'Ice protection [Shift+I]'), ('pitot', 'PITOT HT', 'Pitot heat'), ('ram_air', 'RAM AIR', 'Ram air')]):
        pr.toggle(id, -.108 + i * .054, -.148, n, 'do:antiIce' if id == 'anti_ice' else None, ('MAN', 'AUTO') if i < 2 else ('OFF', 'ON'), pos=1 if i < 4 else -1, text=k)
    for i, (id, k) in enumerate([('gen_l', 'GEN L'), ('gen_r', 'GEN R'), ('batt', 'BATT'), ('apu', 'APU'), ('hyd', 'HYD')]):
        pr.toggle(id, -.108 + i * .054, -.198, {'gen_l': 'Left alternator', 'gen_r': 'Right alternator', 'batt': 'Battery', 'apu': 'Auxiliary power unit', 'hyd': 'Hydraulic pumps'}[id], None, ('OFF', 'ON'), pos=-1 if id == 'apu' else 1, text=k)
    pr.plate(0, -.320, w - .02, .155, 'OXYGEN')
    pr.ctl('handwheel', 'oxy_main', .092, -.325, 'Oxygen main valve', None, ['SHUT', 'OPEN'], r=.030)
    pr.toggle('oxy_100', -.050, -.300, 'Oxygen air mix', None, ('AIRMIX', '100%'), pos=1, text='MIX', names=False)
    pr.toggle('oxy_emerg', -.008, -.300, 'Oxygen emergency', None, ('NORM', 'EMERG'), guard='red', text='EMERG', names=False)
    pr.toggle('oxy_test', .034, -.300, 'Oxygen flow test', None, ('OFF', 'TEST'), text='TEST')
    pr.window(-.020, -.366, .124, .030); pr.text('FLOW   CONTENTS  7/8', -.020, -.366, .0060)
    pr.plate(0, -.482, w - .02, .120, 'STOWAGE', screws=False)
    pr.ctl('bar_handle', 'canopy_release', -w / 2 - .010, .185, 'Canopy emergency release bar', None, ['STOWED', 'PULL'], length=.24)
    for q in (pl, pr):
        for sx in (-1, 1):
            for k in range(9): q.screw(sx * (w / 2 - .0045), -h / 2 + .02 + k * (h - .04) / 8, .0024)

    # ---------------- the box at the front of the right console (the photo's grey box): navigation computer ----------------
    t = math.radians(76)          # leaning back from upright
    p = Panel('boxR', .27, .150, (.417, -.5665, .5210), (1, 0, 0), (0, math.cos(t), math.sin(t)))
    p.plate(0, 0, .258, .138, 'INERTIAL  NAVIGATION')
    p.lit_quad('ins', -.060, .008, .118, .068)
    keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'ENT']
    for i, k in enumerate(keys):
        p.push('ins_' + k.lower(), .032 + (i % 3) * .025, .040 - (i // 3) * .0205, .0205, .0165, k, 'INS key ' + k, size=.0040 if len(k) > 1 else .0056)
    p.knob('ins_mode', .110, .020, 'INS mode', [(-90, ''), (-30, 'ALN'), (30, 'NAV'), (90, '')], r=.0085, angle=30, text='MODE')
    for i, k in enumerate(('POS', 'WPT', 'WIND', 'FIX')): p.push('ins_' + k.lower(), -.106 + i * .031, -.047, .027, .017, k, 'INS page ' + k)

    # ---------------- throttle quadrant top ----------------
    p = Panel('quadrant', .118, .400, (-cout + .094, cy + .0555, .250), (1, 0, 0), (0, 0, 1), BLACK)
    for u in (-.020, .020): p.rect(u, -.010, .010, .300, (4, 4, 4), r=.004, relief=0)
    for t_, v in (('MAX', .120), ('REHEAT', .092), ('MIL', .062), ('IDLE', -.120), ('HP OFF', -.160)): p.text(t_, .046, v, .0036, AMBER if t_ in ('MAX', 'REHEAT') else WHITE)
    p.rect(0, .076, .060, .003, (255, 138, 42))
    p.knob('throttle_friction', -.044, -.165, 'Throttle friction', [], r=.008, angle=0, below=False); p.text('FRICT', -.042, -.186, .0034)
    for k, v in (('L', .185), ('R', .185)): p.text(k, -.020 if k == 'L' else .020, v, .0050)

    # ---------------- wall panels ----------------
    def wall(name, s):
        d0w, d1w, y0, y1 = -.36, .34, -.578, -.362
        def pt(y, d): return (s * (wall_half(d) + .030 * (-.347 - y) / .253 - .006), y, d)
        ym, dm = (y0 + y1) / 2, (d0w + d1w) / 2
        fwd = sub(pt(ym, .2), pt(ym, d0w))
        return Panel(name, d1w - d0w, y1 - y0, pt(ym, dm), fwd if s < 0 else mul(fwd, -1), sub(pt(y1, dm), pt(y0, dm)))
    p = wall('wallL', -1)
    p.plate(.235, .010, .190, .150, 'ENGINE  START')
    for i, k in enumerate('LR'):
        p.push('start_' + k.lower(), .185 + i * .046, .030, .036, .024, 'START ' + k, 'Engine start ' + k, size=.0040)
        p.toggle('hp_cock_' + k.lower(), .222 + i * .035, -.026, f'HP fuel cock {k}', None, ('SHUT', 'OPEN'), pos=1, text='HP ' + k)
    p.toggle('ignition', .292, -.026, 'Ignition', None, ('OFF', 'ON'), pos=1, text='IGN')
    p.toggle('start_master', .292, .032, 'Start master', None, ('OFF', 'ON'), guard='red', text='MASTER', names=False)
    p.stripes(.065, .010, .090, .060); p.ctl('pull', 'emerg_gear', .065, .010, 'Emergency gear lowering [G when the gear is jammed]', 'do:emergencyGear', ['IN', 'PULL'], w=.060)
    p.text('EMERG U/C  PULL', .065, -.032, .0042)
    p.plate(-.110, .005, .180, .130, 'TELEBRIEF  /  INTERCOM')
    p.knob('ics_vol', -.150, .010, 'Intercom volume', [(-120, ''), (0, ''), (120, '')], r=.010, angle=40, text='I/C')
    p.toggle('ics_mode', -.105, .010, 'Intercom', None, ('PTT', 'HOT'), pos=1, text='MIC')
    p.push('telebrief', -.060, .012, .034, .024, 'BRIEF', 'Telebrief')
    p.text('DO NOT EXCEED 250 KT GEAR DOWN', -.268, .070, .0036, YELLOW, False)
    p.stripes(-.275, -.010, .090, .060); p.ctl('pull', 'canopy_jett', -.275, -.010, 'Canopy jettison', None, ['IN', 'PULL'], w=.060)
    p.text('CANOPY JETTISON', -.275, -.052, .0042)
    p = wall('wallR', 1)
    p.plate(-.215, .005, .230, .170, 'CIRCUIT  BREAKERS')
    names = ['HUD', 'MFD L', 'MFD C', 'MFD R', 'RWR', 'INS', 'TFR', 'UHF', 'IFF', 'BAY', 'FLAP', 'GEAR', 'TRIM', 'PUMP', 'LAMP']
    for i, k in enumerate(names):
        u, v = -.284 + (i % 5) * .040, .046 - (i // 5) * .046
        p.ctl('breaker', 'cb_' + k.lower().replace(' ', '_'), u, v, 'Circuit breaker ' + k, None, ['OUT', 'IN'])
        p.text(k, u, v - .0145, .0036)
    p.plate(.010, .005, .160, .130, 'CAPTIONS')
    p.push('cwp_test', -.030, .010, .042, .026, 'TEST', 'Warning lamp test'); p.push('cwp_dim', .030, .010, .042, .026, 'DIM / BRT', 'Warning lamp dim', size=.0038)
    p.toggle('hold_temp', .010, -.040, 'Intake temperature caption', None, ('OFF', 'ON'), text='', names=False)
    p.rect(.220, 0, .230, .180, (84, 88, 87), r=.004, relief=RAISED)
    p.text('FLIGHT REFERENCE CARDS', .220, .070, .0050); p.text('AP 101B-3101-14', .220, .056, .0040, WHITE, False)

    # ---------------- the two boxes on the sills, by the windscreen arch ----------------
    for s, name in ((-1, 'podL'), (1, 'podR')):
        c = (s * .466, -.338, .300)
        n = norm(add(norm(mul(c, -1)), (0, .10, -.10)))
        right = norm(cross((0, 1, 0), n))
        p = Panel(name, .120, .110, c, right, cross(n, right))
        if s < 0:
            p.dial('fuel', 0, .008, .070); p.text('FUEL  x1000 KG', 0, -.044, .0040)
        else:
            p.window(-.022, .020, .056, .036); p.text('CANOPY', -.022, .030, .0046); p.text('LOCKED', -.022, .018, .0056, GREEN)
            p.window(-.022, -.026, .056, .036); p.text('SEAT', -.022, -.016, .0046); p.text('LIVE', -.022, -.028, .0056, AMBER)
            p.round_push('canopy_switch', .034, .000, .0125, 'Canopy open / close', None)
            p.text('CANOPY', .034, .024, .0038)
        for sx in (-1, 1):
            for sy in (-1, 1): p.screw(sx * .053, sy * .048)
    return PANELS, CONTROLS


def blur(a, r):
    """Box blur, three times over (close to a Gaussian)."""
    r = max(1, int(r))
    for ax in (0, 1, 0, 1):
        n = a.shape[ax]
        c = np.cumsum(np.pad(a, [(r + 1, r) if k == ax else (0, 0) for k in (0, 1)], mode='edge'), axis=ax, dtype=np.float64)
        a = ((np.take(c, range(2 * r + 1, 2 * r + 1 + n), ax) - np.take(c, range(n), ax)) / (2 * r + 1)).astype(np.float32)
    return a


def cloud(rng, H, W, cell):
    """Smooth random blotches about `cell` pixels across, -1 to 1."""
    a = Image.fromarray(rng.random((max(2, H // cell + 2), max(2, W // cell + 2)), np.float32)).resize((W, H), Image.BICUBIC)
    return np.asarray(a, np.float32) * 2 - 1


def finish(p, seed):
    """The panel's pictures at their finished size: colour, night light, surface normals, and shade / roughness / metal. The wear is where hands
    and tools go: polished round the controls, dirt left in the corners, paint gone from proud edges."""
    rng = np.random.default_rng(seed)
    size = (p.W // SS, p.H // SS); W, H = size
    small = lambda im: np.asarray(im.resize(size, Image.BOX), np.float32)
    col, z, rough = small(p.img) / 255, small(p.hgt), small(p.gls) / 255
    mm = FINAL_PPM / 1000
    grain = (rng.random((H, W), np.float32) - .5)
    fine = blur(grain, 1) * 3
    c1, c2, c3 = cloud(rng, H, W, int(45 * mm)), cloud(rng, H, W, int(9 * mm)), cloud(rng, H, W, int(1.6 * mm))
    # handled: near the controls
    hand = np.zeros((H, W), np.float32)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    for c in CONTROLS:
        if c['panel'] != p.name or c['kind'] in ('osb', 'bar_handle'): continue
        x, y = (c['u'] + p.w / 2) * FINAL_PPM, (p.h / 2 - c['v']) * FINAL_PPM
        hand = np.maximum(hand, np.exp(-((xx - x) ** 2 + (yy - y) ** 2) / (2 * (11 * mm) ** 2)))
    hand *= np.clip(.75 + .6 * c2, 0, 1.2)
    around = blur(z, .9 * mm)
    low = np.clip((around - z) / 60, 0, 1)                     # corners and the foot of plates
    proud = np.clip((z - around) / 26 - .55, 0, 1) * (z > 150)      # the rims of raised plates
    for_edge = np.minimum(np.minimum(xx, W - xx), np.minimum(yy, H - yy)) / mm
    proud = np.maximum(proud, np.clip(1.3 - for_edge, 0, 1) * (p.name not in ('conL', 'conR', 'ufc')))
    chip = np.clip((proud * .9 + c3 * .8 + c2 * .5 + c1 * .3 - 1.12) * 5, 0, 1) * (proud > .02)
    lum = col.mean(2, keepdims=True)
    f = 1 + .045 * c1 + .035 * c2 + .05 * fine
    col = col * f[..., None]
    col = col + (.055 * hand * np.clip(1 - lum[..., 0] * 2.2, 0, 1))[..., None]       # black paint greys where it is rubbed
    dirt = np.clip(low * .8 + np.clip(1 - for_edge / 5, 0, 1) * .25 * (.6 + .6 * c2), 0, .75)
    col = col * (1 - .55 * dirt[..., None]) + np.array([.070, .062, .050]) * (.35 * dirt[..., None])
    col = col * (1 - chip[..., None]) + np.array([.50, .51, .50]) * chip[..., None]
    out = Image.fromarray(np.clip(col * 255, 0, 255).astype(np.uint8))
    scr = Image.new('L', size, 0); d = ImageDraw.Draw(scr)
    for _ in range(int(W * H / 60000)):
        x0, y0, an, L = rng.uniform(0, W), rng.uniform(0, H), rng.normal(.4, .7), rng.exponential(5 * mm)
        d.line([x0, y0, x0 + math.cos(an) * L, y0 + math.sin(an) * L], fill=int(rng.uniform(20, 90)), width=1)
    s_ = np.asarray(scr, np.float32) / 255 * (.4 + hand)
    out = Image.fromarray(np.clip(np.asarray(out, np.float32) + (s_ * 70)[..., None], 0, 255).astype(np.uint8))
    rough = rough + .05 * c2 + .05 * c1 + .04 * fine - .17 * hand + .18 * dirt - .12 * chip - .1 * s_
    orm = np.stack([np.ones_like(rough), np.clip(rough, .25, .95), chip * .8], 2)
    hz = z * .01 - small(p.cut) / 255 * .22 + fine * .012 - s_ * .02 - chip * .03         # millimetres
    gy, gx = np.gradient(hz * mm)
    n = np.stack([-gx, gy, np.ones_like(gx)], 2); n /= np.linalg.norm(n, axis=2, keepdims=True)
    to8 = lambda a: Image.fromarray(np.clip(a * 255 + .5, 0, 255).astype(np.uint8))
    return out, p.lit.resize(size, Image.BOX), n, to8(orm)


def pack():
    """Put every panel into one set of pictures; sets panel.uv = (u0, v0, u1, v1) with v up. Returns colour, night light, normals and shade / roughness / metal."""
    col, lit = Image.new('RGB', ATLAS, GREY), Image.new('L', ATLAS, 0)
    nrm, orm = Image.new('RGB', ATLAS, (128, 128, 255)), Image.new('RGB', ATLAS, (255, 150, 0))
    turned = {'conL', 'conR'}
    x = y = shelf = 0
    order = sorted(PANELS, key=lambda p: -(p.W if p.name in turned else p.H))
    for i, p in enumerate(order):
        a, b, n, o = finish(p, i)
        p.turned = p.name in turned
        if p.turned:                   # the picture turns a quarter anticlockwise, and the slopes in it with it
            a, b, o = (q.transpose(Image.ROTATE_90) for q in (a, b, o))
            n = np.rot90(n); n = np.stack([-n[..., 1], n[..., 0], n[..., 2]], 2)
        n = Image.fromarray(np.clip(n * 127.5 + 128, 0, 255).astype(np.uint8))
        w, h = a.size
        if x + w + 8 > ATLAS[0]:
            x, y, shelf = 0, y + shelf + 8, 0
        assert y + h <= ATLAS[1], (p.name, x, y, w, h)
        for big, q in ((col, a), (lit, b), (nrm, n), (orm, o)): big.paste(q, (x, y))
        p.uv = (x / ATLAS[0], 1 - (y + h) / ATLAS[1], (x + w) / ATLAS[0], 1 - y / ATLAS[1])
        x += w + 8
        shelf = max(shelf, h)
    return col, lit, nrm, orm


def uv_at(p, u, v):
    """Atlas texture coordinates of a point on a panel."""
    a, b = u / p.w + .5, v / p.h + .5
    u0, v0, u1, v1 = p.uv
    if p.turned:                       # turned a quarter anticlockwise: panel right points up, panel up points left
        a, b = 1 - b, a
    return (u0 + a * (u1 - u0), v0 + b * (v1 - v0))


def manifest():
    r = lambda t: [round(x, 5) for x in (t[0], t[1], -t[2])]     # to three.js axes (x right, y up, -z forward)
    return dict(
        note='Made by tools/cockpit/build_gr4.py. Do not edit by hand: change gr4_layout.py. Eye frame, three.js axes (x right, y up, -z forward), metres.',
        panels={p.name: dict(center=r(p.c), right=r(p.right), up=r(p.up), normal=r(p.normal), w=round(p.w, 4), h=round(p.h, 4), dials=p.dials, lamps=p.lamps, displays=p.displays) for p in PANELS},
        controls=CONTROLS)


if __name__ == '__main__':
    build()
    for q, n in zip(pack(), ('', '-lit', '-normal', '-orm')): q.save(sys.argv[1].replace('.png', n + '.png'))
    ids = [c['id'] for c in CONTROLS]
    assert len(ids) == len(set(ids)), [i for i in ids if ids.count(i) > 1]
    print(len(PANELS), 'panels', len(ids), 'controls', len([i for i in ids if not i.startswith('osb')]), 'without display buttons')
