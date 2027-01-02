"""Project 1826 intelligence ship (Balzam). Shape, places and colours from photographs of SSV-516 and SSV-493 (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-balzam', 105.5, 5.8

def blackmast(s, k, z0, z1, zp, rp, r=.55):
    """A tall pole mast in black with a broad aerial platform on brackets."""
    Y = s.bow; s.cyl(r, r * .8, (0, Y(k), z0), (0, Y(k), zp), 'black', 12); s.cyl(r * .75, r * .4, (0, Y(k), zp), (0, Y(k), z1), 'black', 10); s.cyl(rp * .55, rp * .6, (0, Y(k), zp), (0, Y(k), zp + .25), 'black', 14)
    for i in range(6):
        a = i * math.pi / 3; c, q = math.cos(a), math.sin(a); s.bar((c * r, Y(k) + q * r, zp - rp * .55), (c * rp, Y(k) + q * rp, zp + .1), .14, 'black'); s.bar((0, Y(k), zp + .2), (c * rp, Y(k) + q * rp, zp + .2), .12, 'black'); s.cyl(.22, .18, (c * rp, Y(k) + q * rp, zp + .1), (c * rp, Y(k) + q * rp, zp + 1.3), 'black', 8)
    if s.d == 2: s.rail([(rp * .6 * math.cos(i * math.pi / 5), Y(k) + rp * .6 * math.sin(i * math.pi / 5), zp + .25) for i in range(10)], True)
    for f in (.55, .8): h = zp + (z1 - zp) * f; s.cyl(.75, .8, (0, Y(k), h), (0, Y(k), h + .2), 'black', 10); [s.bar((0, Y(k), h), (m * 1.3, Y(k), h + .5), .09, 'black') for m in (1, -1)]
def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 11.6), (8, 10.4), (20, 9.1), (34, 8.3), (55, 7.8), (80, 7.6), (105.5, 7.8)], half_deck=[(0, .5), (.04, 2.9), (.1, 5.1), (.18, 6.8), (.28, 7.6), (.4, 7.75), (.85, 7.6), (1, 6.4)],
           half_wl=[(0, .05), (.06, 1.1), (.14, 3.0), (.25, 5.4), (.38, 7.1), (.55, 7.6), (.85, 6.8), (1, 4.6)], draught=DRAUGHT, rake=9.0, transom=1.8, boot=.7, flare=1.8, ports=(.5, .86), paint='steel')
    z = s.zd; forecastle(s, (5, 11, 18, 98, 103), (6, 12)); breakwater(s, 14.5, 4, 1, sweep=3)
    W = dict(paint='white')
    s.house(6.4, Y(25), Y(18.5), 8.8, 10.6, cut=1.2, **W)
    with s.at(0, Y(21), 10.6): ak630(s)
    # the first tier stands inside the side decks, the second reaches the ship's side amidships, where it roofs them
    s.house(11.6, Y(97), Y(24.5), 7.8, 11.1, cut=2.2, slope=.03, **W); s.house(12.0, Y(38.5), Y(27), 11.1, 14.4, cut=3.0, slope=.03, **W)
    s.house(15.0, Y(73.5), Y(38), 11.1, 14.5, cut=.4, slope=.02, front=.05, floor=True) if False else (s.box(15.0, 35.5, .2, 0, Y(55.75), 11.0, 'white', floor=True), s.house(15.0, Y(73.5), Y(38), 11.2, 14.5, cut=.4, slope=.02, front=.05, **W))
    s.house(13.4, Y(41.5), Y(28), 14.4, 17.5, cut=4.2, windows=1.5, wrap=8, front=.1, slope=.03, **W); s.house(9.4, Y(65), Y(41.3), 14.5, 17.3, cut=.5, **W)
    for m in M:
        for k in (26.5, 38.4): s.bar((m * 7.3, Y(k + 1.4), 11.1), (m * 7.45, Y(k), z(k)), .32, 'white')
        for i in range(8): s.cyl(.09, .09, (m * 7.3, Y(42 + i * 4.3), z(42 + i * 4.3)), (m * 7.3, Y(42 + i * 4.3), 11.05), 'white', 6)
        s.rail([(m * 7.3, Y(41.6), 14.5), (m * 7.3, Y(73.3), 14.5)]); s.rail([(m * 5.7, Y(74), 11.1), (m * 5.7, Y(96.8), 11.1)])
        if s.d == 2:
            for k in (45, 46.2, 52, 53.2, 59, 60.2, 66, 67.2): s.box(.06, .55, .75, m * 7.5, Y(k), 12.6, 'black')
        s.box(2.0, 2.8, .2, m * 7.0, Y(39), 14.4, 'white', floor=True)
    # radomes: one over the bridge, the larger one behind the pole mast
    for k, r, b, c in ((35.5, 3.6, 17.5, 21.6), (52.5, 4.3, 17.3, 21.9)):
        s.cyl(r * .72, r * .66, (0, Y(k), b), (0, Y(k), c - r * .6), 'white', 22, row='wall'); s.ball(r, 0, Y(k), c, 'radome', 1, -60, 26 if s.d == 2 else 14 if s.d else 10)
        if s.d == 2: s.rail([(r * 1.0 * math.cos(i * math.pi / 6), Y(k) + r * 1.0 * math.sin(i * math.pi / 6), b) for i in range(12)], True)
    # foremast: a white pole crowded with yards and navigation radars
    K = 43.6; s.cyl(.75, .5, (0, Y(K), 17.3), (0, Y(K), 30), 'white', 14); s.cyl(.4, .2, (0, Y(K), 30), (0, Y(K), 36.5), 'white', 10)
    for h, w in ((25.2, 5.2), (28.6, 3.0), (32.5, 2.0)): spar(s, Y(K), h, w); s.cyl(1.25, 1.35, (0, Y(K), h - .25), (0, Y(K), h), 'white', 12)
    for h, x in ((23.0, 0), (26.9, 0), (30.2, 0)):
        s.box(1.5, 2.2, .16, x, Y(K - 1.3), h, 'white', floor=True)
        with s.at(x, Y(K - 1.7), h + .16): navscanner(s, 2.6 if h < 25 else 2.0)
    s.cyl(.9, .9, (3.0, Y(38.5), 17.5), (3.0, Y(38.5), 19.6), 'white', 14)
    funnel(s, 0, Y(73), Y(65.8), 14.5, 20.0, 5.0, .2, 1.3, .9, (1.2, 3.4)); s.box(5.02, 5.6, .75, 0, Y(69.1), 18.6, 'orange') if s.d else None
    blackmast(s, 64.6, 14.5, 39.5, 26.5, 3.6); blackmast(s, 84, 18.0, 35, 24.2, 3.3, .5)
    s.cyl(.5, .5, (0, Y(84), 11.1), (0, Y(84), 18.1), 'white', 12); s.house(5.0, Y(87.5), Y(81), 11.1, 13.4, **W); [s.bar((m * 2.2, Y(78.5), 11.1), (m * .3, Y(83.4), 22.6), .2, 'white') for m in M]
    s.cyl(.55, .55, (1.9, Y(85.5), 24.4), (1.9, Y(85.5), 27.6), 'radome', 14)
    for m in M:
        for k in (76.5, 82.5 if m > 0 else 85):
            with s.at(m * 6.3, Y(k), 11.0): boat(s, 7.5 if k < 80 else 5.5, 'white')
        for k in (89.5, 92, 94.5):
            with s.at(m * 4.6, Y(k), 11.1): raft(s)
        for k, h, zz in ((30, 8, 17.5), (47, 7, 17.3), (62, 8, 17.3), (90.5, 9, 11.1), (101, 8, 7.9)): antenna(s, (m * 4.6, Y(k), zz), h)
        ladder(s, (m * 4.2, Y(99.2), 7.9), (m * 4.2, Y(97.1), 11.1)); cable(s, (m * 2, Y(64.6), 33), (m * 2, Y(84), 31))
    with s.at(3.6, Y(91), 11.1): deckcrane(s, 2.4, 7, tilt=5, r=.45)
    with s.at(0, Y(101.5), 7.9): s.at(0, 0, 0, yaw=90); reel(s); s.__exit__()
    scatter(s, 8, 18, n=6); scatter(s, 98, 104, n=6)
    if s.d: [s.text('ССВ-516', 2.0, s._side, Y(24), 4.2, m) for m in M]
    for k, h in ((66, 16), (34, 18), (90, 12)): s.mark('fire', 0, Y(k), h)
