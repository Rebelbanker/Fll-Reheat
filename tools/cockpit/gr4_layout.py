"""Layout of the TSR-2 GR.4 front cockpit: where every panel, switch, dial and display is, and what is painted on the panels.

Used by build_gr4.py (Blender). Has no Blender in it, so the panel art can be drawn on its own:  python3 gr4_layout.py out.png

EYE FRAME: the origin is the pilot's design eye point; points are written (x, y, d) in metres with x right, y up and d the
distance AHEAD of the eye. Each panel has its own flat coordinates: u right and v up from its centre, in metres.
"""
import json, math, random, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

PPM = 2000                 # pixels per metre of panel
ATLAS = (4096, 2048)
FONT = '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'
_fonts = {}


def font(px):
    px = max(6, int(round(px)))
    if px not in _fonts:
        _fonts[px] = ImageFont.truetype(FONT, px)
    return _fonts[px]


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


GREY = (104, 109, 109)        # panel plates (a mid grey like the photograph's)
BLACK = (30, 31, 31)
WHITE = (232, 235, 236)
YELLOW = (226, 180, 37)
GREEN = (142, 255, 173)
AMBER = (255, 196, 80)
RED = (255, 120, 105)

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
        self.d = ImageDraw.Draw(self.img)
        self.l = ImageDraw.Draw(self.lit)
        self.dials, self.lamps, self.displays = [], [], []
        PANELS.append(self)

    def at(self, u, v, w=0.0):
        return add(self.c, add(mul(self.right, u), add(mul(self.up, v), mul(self.normal, w))))

    def px(self, u, v): return ((u + self.w / 2) * PPM, (self.h / 2 - v) * PPM)

    # ---- painting ----
    def text(self, t, u, v, size=0.0046, col=WHITE, lit=True):
        f = font(size * PPM * 1.42)
        self.d.text(self.px(u, v), t, font=f, fill=col, anchor='mm')
        if lit:
            self.l.text(self.px(u, v), t, font=f, fill=255, anchor='mm')

    def rect(self, u, v, w, h, fill=None, line=None, lw=0.0008, r=0.0):
        x0, y0 = self.px(u - w / 2, v + h / 2)
        x1, y1 = self.px(u + w / 2, v - h / 2)
        self.d.rounded_rectangle([x0, y0, x1, y1], radius=r * PPM, fill=fill, outline=line, width=max(1, int(lw * PPM)))

    def plate(self, u, v, w, h, title=None, bg=BLACK, screws=True):
        """A separate black control plate let into the panel, with its title and quarter-turn fasteners."""
        self.rect(u, v, w + 0.0016, h + 0.0016, (46, 50, 54), r=0.0022)
        self.rect(u, v, w, h, bg, line=(58, 62, 66), r=0.002)
        if title:
            self.text(title, u, v + h / 2 - 0.0062, 0.0044)
        if screws and w > 0.08:
            for sx in (-1, 1):
                for sy in (-1, 1):
                    self.screw(u + sx * (w / 2 - 0.006), v + sy * (h / 2 - 0.006), 0.0031)

    def screw(self, u, v, r=0.003):
        x, y = self.px(u, v)
        R = r * PPM
        self.d.ellipse([x - R, y - R, x + R, y + R], fill=(118, 124, 128), outline=(30, 32, 34))
        a = random.uniform(0, math.pi)
        self.d.line([x - R * .75 * math.cos(a), y - R * .75 * math.sin(a), x + R * .75 * math.cos(a), y + R * .75 * math.sin(a)], fill=(28, 30, 32), width=max(1, int(R * .35)))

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

    def ticks(self, u, v, r, marks, size=0.0036):
        for deg, lab in marks:
            a = math.radians(deg)
            s, c = math.sin(a), math.cos(a)
            p = [*self.px(u + s * r, v + c * r), *self.px(u + s * (r + .003), v + c * (r + .003))]
            self.d.line(p, fill=WHITE, width=2)
            self.l.line(p, fill=255, width=2)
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
        self.rect(u, v, w + .0022, h + .0022, (8, 9, 10))
        self.rect(u, v, w, h, fill, line=(74, 78, 82))
        if legend:
            self.text(legend, u, v, size or min(0.0042, h * .4), col)
        self.ctl('push', id, u, v, label or legend, action, ['PRESS'], w=w, h=h, depth=depth)

    def round_push(self, id, u, v, r, label, action=None, col='red', collar=True):
        self.ctl('round_push', id, u, v, label, action, ['PRESS'], r=r, col=col, collar=collar)

    def lamp(self, id, u, v, w, h, action=None, label=None, ppm=1600):
        """A window whose words the game writes. With an action it is also a lit push button."""
        self.rect(u, v, w + .003, h + .003, (10, 11, 12), line=(66, 70, 74))
        self.lamps.append(dict(id=id, u=u, v=v, w=w, h=h, ppm=ppm))
        if action:
            self.ctl('lamp_push', 'btn_' + id, u, v, label or id, action, ['PRESS'], w=w, h=h)

    def dial(self, name, u, v, dia, square=True):
        """A round instrument whose face the game draws (names are the regions of its instrument picture)."""
        self.dials.append(dict(name=name, u=u, v=v, w=dia, h=dia, round=True, glow=False, flange=square))

    def lit_quad(self, name, u, v, w, h, action=None, label=None):
        self.rect(u, v, w + .004, h + .004, (10, 11, 12), line=(74, 78, 82))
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
    p.text('NIGHT VIS', -.117, .0385, .0033, GREEN); p.lamp('hudFlir', -.117, .023, .046, .020, 'do:hudFlirToggle', 'HUD Night Vision FLIR [Shift+F]')
    p.text('CKPT LTG', -.066, .0385, .0033, GREEN); p.lamp('nvis', -.066, .023, .042, .020, 'do:cockpitNvisToggle', 'Cockpit Lighting: DAY/NVIS [Shift+G]')
    p.lit_quad('ufc', .023, .0245, .112, .028)
    for i, (k, n, act) in enumerate([('COM', 'Radio menu [Tab]', 'do:radioMenu'), ('NAV', 'Next waypoint [W]', 'do:waypointNext'), ('IFF', 'IFF', None), ('TCN', 'TACAN, steer home [/]', 'do:steerHome'),
                                     ('ILS', 'ILS, steer to the runway [/]', 'do:steerRunway'), ('A/P', 'Autopilot [A]', 'do:autopilot')]):
        p.push('ufc_' + k.lower().replace('/', ''), .105 + (i % 3) * .026, .0335 - (i // 3) * .019, .022, .015, k, 'Up-front controller: ' + n, act, size=.0040)
    p.text('MASTER MODE', -.107, -.0015, .0032, GREEN)
    for i, (id, k, act) in enumerate([('modeNav', 'NAV', 'do:masterModeNav'), ('modeAa', 'A-A', 'do:masterModeAa'), ('modeAg', 'A-G', 'do:masterModeAg')]):
        p.lamp(id, -.155 + i * .048, -.018, .043, .021, act, f'Master Mode: {k} [Shift+Z]')
    p.text('CHAFF / FLARE', .023, -.0015, .0032); p.lamp('cmds', .023, -.018, .112, .021, ppm=1500)
    p.ctl('pad', 'btn_chaff', -.006, -.018, 'Dispense Chaff [C]', 'do:dispenseChaff', ['PRESS'], w=.054, h=.024)
    p.ctl('pad', 'btn_flare', .052, -.018, 'Dispense Flare [X]', 'do:dispenseFlare', ['PRESS'], w=.054, h=.024)
    p.text('BAY', .112, -.0015, .0032, AMBER); p.lamp('bayMode', .112, -.018, .052, .021, 'do:bayDoors', 'Internal Weapons Bay AUTO/OPEN [D]')
    p.text('WSO', .160, -.0015, .0032, GREEN); p.lamp('wsoCue', .160, -.018, .034, .021, 'do:cueWso', 'Cue AI WSO to HUD Boresight [Shift+C]')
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
        p.text(lab, u, -.1225, .0047)
    p.rect(0, -.088, .128, .068, (72, 79, 84), line=(48, 52, 56), r=.004)
    p.knob('alt_baro', -.040, -.080, 'Altimeter pressure setting', [(-60, ''), (0, ''), (60, '')], r=.0085, angle=20, text='mb SET')
    p.knob('hdg_set', .040, -.080, 'Heading to hold: turn it 10 degrees left or right', [(-60, ''), (0, ''), (60, '')], r=.0085, angle=-30, action='do:heading', text='HDG SET')
    p.push('sadi_cage', 0, -.080, .026, .018, 'CAGE', 'Standby attitude: fast erect')
    p.rect(0, -.143, .200, .016, BLACK, r=.002)
    p.text('BAC  TSR.2  GR.4   XR 227', 0, -.143, .0050)
    p.text('IAS LIMIT 900 KT   GEAR 250 KT', .208, -.146, .0047, YELLOW, False)
    p.text('NO SMOKING   CHECK FUEL', -.208, -.146, .0047, YELLOW, False)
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
            p.text('BLOWN FLAPS  /  BLC', 0, .0275, .0049, GREEN)
            p.lit_quad('flap', 0, .006, .180, .032, 'do:flapCycle', 'Blown Flaps / BLC [F / V]')
            p.plate(0, -.066, .196, .092, 'TERRAIN FOLLOWING')
            p.push('tfr_on', -.046, -.049, .076, .022, 'TFR ON / OFF', 'TFR Autopilot ON/OFF [K]', 'do:tfrToggle')
            p.push('tfr_alt', .046, -.049, .076, .022, 'CLEARANCE', 'TFR Clearance 100/200/500/1000 ft [Shift+K]', 'do:tfrClearance')
            p.lamp('frontTfr', 0, -.084, .172, .034)
        else:
            # nothing above v = .083: from the pilot's eye the sloping strip covers the top outer corner
            p.text('CENTRAL WARNING', -.020, .0885, .0049)
            p.lit_quad('caution', 0, .0450, .194, .076)
            p.text('OLYMPUS 22R   /   FUEL', 0, .0020, .0049, GREEN)
            p.lit_quad('emd', 0, -.0480, .194, .088)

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
        pl.rect(u, .462, .011, .096, (6, 6, 7), r=.004)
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
    pl.rect(-.010, -.178, .110, .026, (12, 7, 3), line=(96, 100, 104))
    pl.text('243.000', -.010, -.178, .0125, (255, 179, 71))
    for i in range(4): pl.knob(f'uhf_f{i + 1}', -.055 + i * .030, -.210, f'UHF frequency digit {i + 1}', [], r=.0072, angle=i * 50, below=False)
    pl.knob('uhf_mode', -.110, -.205, 'UHF mode', [(-90, 'OFF'), (-30, 'T/R'), (30, 'ADF'), (90, 'GRD')], r=.009, angle=-30, text='MODE')
    pl.knob('uhf_vol', .108, -.205, 'UHF volume', [(-120, ''), (0, ''), (120, '')], r=.008, angle=70, text='VOL')
    pl.toggle('uhf_tone', .070, -.246, 'UHF tone', None, ('OFF', 'TONE'), text='TONE', names=False)
    pl.toggle('uhf_sql', .030, -.246, 'UHF squelch', None, ('OFF', 'ON'), pos=1, text='SQL')
    pl.plate(0, -.350, w - .02, .135, 'IFF  /  SSR')
    for i, k in enumerate(('M1', 'M2', 'M3/A', 'M4')):
        pl.toggle('iff_' + k.lower().replace('/', ''), -.095 + i * .036, -.330, 'IFF mode ' + k[1:], None, ('OUT', 'ON'), pos=1, text=k)
    pl.knob('iff_master', .092, -.330, 'IFF master', [(-90, 'OFF'), (-30, 'SBY'), (30, 'NORM'), (90, 'EMER')], r=.010, angle=30, text='MASTER')
    pl.rect(-.040, -.385, .110, .022, (12, 7, 3), line=(96, 100, 104)); pl.text('3 4 1 2', -.040, -.385, .0105, (255, 179, 71))
    pl.push('iff_ident', .060, -.390, .040, .020, 'IDENT', 'IFF ident')
    pl.plate(0, -.487, w - .02, .110, 'VOICE RECORDER  /  CCTV')
    pl.toggle('cvr', -.080, -.492, 'Voice recorder', None, ('OFF', 'ON'), pos=1, text='CVR')
    pl.toggle('hudcam', -.030, -.492, 'HUD camera', None, ('OFF', 'AUTO', 'ON'), pos=0, text='HUD CAM')
    pl.push('rec_event', .040, -.492, .040, .022, 'EVENT', 'Event marker')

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
    pr.toggle('jammer', -.095, .166, 'Sky Shadow jammer: off, navigator, on [Z]', 'do:jammerSwitch', ('OFF', 'SBY', 'JAM'), pos=0, text='JAM')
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
    pr.ctl('handwheel', 'oxy_main', -.075, -.325, 'Oxygen main valve', None, ['SHUT', 'OPEN'], r=.030)
    pr.toggle('oxy_100', .010, -.300, 'Oxygen air mix', None, ('AIRMIX', '100%'), pos=1, text='MIX', names=False)
    pr.toggle('oxy_emerg', .060, -.300, 'Oxygen emergency', None, ('NORM', 'EMERG'), guard='red', text='EMERG', names=False)
    pr.toggle('oxy_test', .108, -.300, 'Oxygen flow test', None, ('OFF', 'TEST'), text='TEST')
    pr.rect(.060, -.360, .130, .030, (12, 13, 14), line=(90, 94, 98)); pr.text('FLOW   CONTENTS  7/8', .060, -.360, .0062)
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
    for u in (-.020, .020): p.rect(u, -.010, .010, .300, (4, 4, 5), r=.004)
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
        p.toggle('hp_cock_' + k.lower(), .185 + i * .046, -.026, f'HP fuel cock {k}', None, ('SHUT', 'OPEN'), pos=1, text='HP ' + k)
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
        u, v = -.300 + (i % 5) * .043, .046 - (i // 5) * .046
        p.ctl('breaker', 'cb_' + k.lower().replace(' ', '_'), u, v, 'Circuit breaker ' + k, None, ['OUT', 'IN'])
        p.text(k, u, v - .0145, .0036)
    p.plate(.010, .005, .160, .130, 'CAPTIONS')
    p.push('cwp_test', -.030, .010, .042, .026, 'TEST', 'Warning lamp test'); p.push('cwp_dim', .030, .010, .042, .026, 'DIM / BRT', 'Warning lamp dim', size=.0038)
    p.toggle('hold_temp', .010, -.040, 'Intake temperature caption', None, ('OFF', 'ON'), text='', names=False)
    p.rect(.220, 0, .230, .180, (58, 63, 68), line=(40, 44, 48), r=.004)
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
            p.rect(-.022, .020, .056, .036, BLACK, line=(60, 64, 68), r=.002); p.text('CANOPY', -.022, .030, .0046); p.text('LOCKED', -.022, .018, .0056, GREEN)
            p.rect(-.022, -.026, .056, .036, BLACK, line=(60, 64, 68), r=.002); p.text('SEAT', -.022, -.016, .0046); p.text('LIVE', -.022, -.028, .0056, AMBER)
            p.round_push('canopy_switch', .034, .000, .0125, 'Canopy open / close', None)
            p.text('CANOPY', .034, .024, .0038)
        for sx in (-1, 1):
            for sy in (-1, 1): p.screw(sx * .053, sy * .048)
    return PANELS, CONTROLS


def weather(img, seed):
    """Light wear on the paint: mottling, faint scratches and grime towards the edges."""
    rng = np.random.default_rng(seed)
    a = np.asarray(img, np.float32)
    H, W = a.shape[:2]
    n = Image.fromarray(rng.integers(0, 256, (max(2, H // 40), max(2, W // 40)), np.uint8)).resize((W, H), Image.BICUBIC)
    m = Image.fromarray(rng.integers(0, 256, (H // 2, W // 2), np.uint8)).resize((W, H), Image.BILINEAR)
    f = 1 + (np.asarray(n, np.float32) - 128) / 128 * .05 + (np.asarray(m, np.float32) - 128) / 128 * .035
    y, x = np.mgrid[0:H, 0:W].astype(np.float32)
    e = np.minimum(np.minimum(x, W - x), np.minimum(y, H - y)) / 26
    f *= .78 + .22 * np.clip(e, 0, 1)
    out = Image.fromarray(np.clip(a * f[..., None], 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(out, 'RGBA')
    for _ in range(int(W * H / 26000)):
        x0, y0, an, L = rng.uniform(0, W), rng.uniform(0, H), rng.uniform(0, 6.3), rng.uniform(6, 46)
        d.line([x0, y0, x0 + math.cos(an) * L, y0 + math.sin(an) * L], fill=(200, 205, 208, int(rng.uniform(14, 50))), width=1)
    return out


def pack():
    """Put every panel into one picture; sets panel.uv = (u0, v0, u1, v1) with v up."""
    col = Image.new('RGB', ATLAS, GREY)
    lit = Image.new('L', ATLAS, 0)
    turned = {'conL', 'conR'}
    x = y = shelf = 0
    order = sorted(PANELS, key=lambda p: -(p.W if p.name in turned else p.H))
    for i, p in enumerate(order):
        a, b = weather(p.img, i), p.lit
        p.turned = p.name in turned
        if p.turned:
            a, b = a.transpose(Image.ROTATE_90), b.transpose(Image.ROTATE_90)
        w, h = a.size
        if x + w + 8 > ATLAS[0]:
            x, y, shelf = 0, y + shelf + 8, 0
        assert y + h <= ATLAS[1], (p.name, x, y, w, h)
        col.paste(a, (x, y)); lit.paste(b, (x, y))
        p.uv = (x / ATLAS[0], 1 - (y + h) / ATLAS[1], (x + w) / ATLAS[0], 1 - y / ATLAS[1])
        x += w + 8
        shelf = max(shelf, h)
    return col, lit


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
    c, l = pack()
    c.save(sys.argv[1]); l.save(sys.argv[1].replace('.png', '-lit.png'))
    ids = [c['id'] for c in CONTROLS]
    assert len(ids) == len(set(ids)), [i for i in ids if ids.count(i) > 1]
    print(len(PANELS), 'panels', len(ids), 'controls', len([i for i in ids if not i.startswith('osb')]), 'without display buttons')
