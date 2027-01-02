"""Project 1559V replenishment ship (Boris Chilikin), by 1986 without its guns. Shape and places from photographs of Dnestr and Boris Butoma (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-chilikin', 162.3, 9.0

def gantry(s, k, h, w=6.6, out=4.6):
    """A portal of two box posts; the cross beam reaches out over both sides, with a walkway on top and hose gear below."""
    y = s.bow(k); z = s.zd(k) - .05; W = 'white'
    for m in (1, -1):
        s.prism([(m * w - .95, y - .9), (m * w + .95, y - .9), (m * w + .95, y + .9), (m * w - .95, y + .9)], [(m * w - .8, y - .75), (m * w + .8, y - .75), (m * w + .8, y + .75), (m * w - .8, y + .75)], z, z + h, W, 'wall')
        P = [(m * w, y), (m * (w + out), y)]; a, b = sorted((m * w, m * (w + out))); s.prism([(a, y - .6), (b, y - .6), (b, y + .6), (a, y + .6)], [(a, y - .6), (b, y - .6), (b, y + .6), (a, y + .6)], z + h - .6, z + h, W, 'plain', floor=True); s.bar((m * w, y, z + h - 2.4), (m * (w + out * .9), y, z + h - .5), .3, W)
        ropes(s, (m * (w + out - .4), y, z + h - .6), (m * (w + .3), y, z + 2.5)); s.cyl(.3, .3, (m * (w + out - .5), y - .3, z + h - 1.1), (m * (w + out - .5), y + .3, z + h - 1.1), 'dark', 10)
        if s.d:
            s.cyl(.17, .17, (m * (w - 1.3), y + 1.1, z + h - 1.5), (m * (w - 1.3), y + 1.6, z + 1.0), 'black', 8); s.cyl(.17, .17, (m * (w - 1.9), y + 1.1, z + h - 1.5), (m * (w - 1.9), y + 1.8, z + 1.0), 'black', 8)
        ladder(s, (m * (w - .6), y - 1.05, z), (m * (w - .6), y - 1.0, z + h), .5); s.box(1.8, 2.4, 1.5, m * (w - 2.8), y + .4, z, 'grey'); s.box(.9, .9, 2.0, m * (w - 2.8), y + 2.9, z, 'dark')
    s.box(2 * w, 1.5, 1.7, 0, y, z + h - 1.7, W, 'wall', floor=True); L = w + out
    for d in (-.6, .6): s.rail([(-L, y + d, z + h), (L, y + d, z + h)])
    s.cyl(.16, .1, (0, y, z + h), (0, y, z + h + 5), W, 8); s.cyl(.5, .5, (0, y, z + h + 2.5), (0, y, z + h + 2.7), W, 8)
def build(s):
    Y = s.bow; M = (1, -1); W = dict(paint='white')
    s.hull(deck=[(0, 12.4), (10, 11.2), (22, 10.1), (40, 9.4), (80, 8.9), (130, 9.0), (162.3, 9.6)], half_deck=[(0, .9), (.03, 3.6), (.07, 6.2), (.12, 8.6), (.18, 10.2), (.26, 10.7), (.86, 10.6), (.95, 9.0), (1, 7.0)],
           half_wl=[(0, .1), (.05, 2.1), (.11, 5.6), (.19, 9.1), (.28, 10.6), (.8, 10.6), (.92, 7.0), (1, 2.5)], draught=DRAUGHT, rake=7.0, transom=4.0, boot=1.0, flare=1.4, ports=(.7, .94), paint='steel')
    z = s.zd; forecastle(s, (5, 13, 17, 98, 157), (7, 14)); breakwater(s, 16.5, 5, 1); bulwark(s, .6, 14, 1.2, 'steel')
    # the gallery in the ship's side: three long openings between frames
    for m in M:
        for a, b in ((57, 66.5), (68, 86.5), (88, 100)):
            s.box(.12, b - a, 3.5, m * 10.64, Y((a + b) / 2), 4.5, 'black')
            s.box(.3, b - a + .6, .35, m * 10.66, Y((a + b) / 2), 4.2, 'steel'); s.rail([(m * 10.75, Y(a), 4.5), (m * 10.75, Y(b), 4.5)])
            if s.d == 2: [s.box(.2, .25, 3.5, m * 10.66, Y(a + j * 3.1), 4.5, 'dark') for j in range(1, int((b - a) / 3.1) + 1)]
    # foredeck: two round platforms where guns used to stand, the crane, houses
    for m in M:
        s.cyl(2.9, 2.9, (m * 4.2, Y(24), 9.9), (m * 4.2, Y(24), 12.3), 'white', 22, row='wall'); s.cyl(3.3, 3.3, (m * 4.2, Y(24), 12.3), (m * 4.2, Y(24), 12.5), 'hullgreen', 22); s.cyl(1.0, .9, (m * 4.2, Y(24), 12.5), (m * 4.2, Y(24), 12.9), 'hullgreen', 14)
        if s.d == 2: s.rail([(m * 4.2 + 3.1 * math.cos(i * math.pi / 6), Y(24) + 3.1 * math.sin(i * math.pi / 6), 12.5) for i in range(12)], True)
        with s.at(m * 2.2, Y(37), 9.4): deckcrane(s, 2.6, 11, 'white', 3, r=.55)
        s.cyl(.6, .6, (m * 7.2, Y(51), 9.1), (m * 7.2, Y(51), 15), 'white', 12)
    s.house(9.5, Y(33), Y(28), 9.7, 12.2, cut=.5, **W); s.house(12, Y(43), Y(39), 9.3, 11.9, cut=.3, **W)
    gantry(s, 46.5, 16.5); gantry(s, 77, 16.5)
    s.house(7.5, Y(62), Y(54), 8.9, 12.0, cut=.3, **W); s.house(5.0, Y(60), Y(55), 12.0, 14.3, cut=.3, **W); s.house(11.5, Y(92), Y(80), 8.9, 13.6, cut=.2, **W)
    pipes(s, (1.0, 1.6, 2.2), 36, 53, 9.7); pipes(s, (-5.0, -5.6), 48, 79, 9.5)
    for k in (64.5, 68, 71.5):
        for x in (-3.6, 0, 3.6): s.cyl(.9, .9, (x, Y(k), 8.9), (x, Y(k), 9.9), 'hullgreen', 12)
    for m in M:
        for k in (49, 58, 66, 73, 84, 94): s.cyl(.14, .14, (m * 9.4, Y(k), 8.9), (m * 9.4, Y(k), 11.2), 'white', 6)
        for k in (57.5, 70): s.cyl(.55, .55, (m * 8.0, Y(k) - 1, 9.9), (m * 8.0, Y(k) + 1, 9.9), 'canvas', 12)
    # superstructure: one white block across the ship, flat in front, its lower deck running on to the stern
    zz = 8.9; s.house(20.9, Y(158.5), Y(103), zz, zz + 2.9, cut=.9, slope=.02, **W); s.box(21.0, 26, .9, 0, Y(141), zz + .9, 'black') if s.d else None
    for m in M: [s.box(.3, .5, 1.2, m * 10.45, Y(k), zz + .8, 'white') for k in range(129, 155, 5)]
    zz += 2.9
    for a, b in ((127, 103.6), (126, 103.9), (124, 104.2)): s.house(20.0, Y(a), Y(b), zz, zz + 2.7, cut=1.3, slope=.02, front=.05, **W); zz += 2.7
    s.house(20.6, Y(113), Y(104.4), zz, zz + 2.8, cut=1.5, windows=1.3, wrap=7, front=.05, slope=.02, **W); t = zz + 2.8
    s.house(12, Y(122), Y(113), zz, zz + 2.6, cut=.5, **W); s.cyl(2.5, 2.4, (0, Y(112.5), t), (0, Y(112.5), t + 3.2), 'white', 18, row='wall'); s.cyl(3.3, 3.3, (0, Y(112.5), t + 3.2), (0, Y(112.5), t + 3.45), 'white', 18)
    K = Y(112.5); s.cyl(.75, .45, (0, K, t + 3), (0, K, t + 15), 'white', 14); s.cyl(.3, .15, (0, K, t + 15), (0, K, t + 23), 'white', 8)
    for h, w in ((14.2, 4.6), (17.5, 2.6), (19.5, 2.3), (21.4, 2.0)): spar(s, K, t + h, w, .7)
    for h, w in ((6.0, 3.0), (9.0, 2.6), (11.8, 2.2)):
        s.box(1.7, 2.6, .18, 0, K + 1.4, t + h, 'white', floor=True)
        with s.at(0, K + 1.9, t + h + .18): navscanner(s, w)
    # round funnel, white with the red band, black top
    F = Y(131); s.house(12.5, Y(140), Y(124), 11.8, 17.2, cut=.8, **W)
    for a, b, c, r in ((17.2, 22.6, 'white', 3.1), (22.6, 24.4, 'red', 3.1), (24.4, 25.2, 'white', 3.1), (25.2, 27.0, 'black', 3.05)): s.cyl(r, r - .08, (0, F, a), (0, F, b), c, 24)
    s.cyl(2.5, 2.5, (0, F, 27.0), (0, F, 27.05), 'black', 16); [s.cyl(.5, .5, (x, F + y, 27), (x, F + y, 27.9), 'dark', 10) for x, y in ((-.9, .6), (.9, .6), (0, -1))]; s.mark('funnel', 0, F, 28.3)
    if s.d: [s.box(.08, 1.2, 1.1, m * 3.1, F, 22.95, 'yellow') for m in M]
    for m in M:
        for k in (131, 141):
            with s.at(m * 8.7, Y(k), 13.0): boat(s, 8.5, 'orange')
            for j in (-2.8, 2.8): s.bar((m * 7.9, Y(k) + j, 11.8), (m * 8.2, Y(k) + j, 16.0), .16, 'white'); s.bar((m * 8.2, Y(k) + j, 16.0), (m * 9.5, Y(k) + j, 15.8), .13, 'white')
        for k in (147.5, 150):
            with s.at(m * 7.4, Y(k), 11.8): raft(s)
        antenna(s, (m * 8, Y(112), t), 8); s.cyl(.8, .8, (m * 4, Y(146), 11.8), (m * 4, Y(146), 14.6), 'white', 12)
        s.rail([(m * 9.6, Y(127.5), 11.8), (m * 9.0, Y(152), 11.8), (m * 6.6, Y(158), 11.8)])
    with s.at(0, Y(150), 11.8): deckcrane(s, 2.6, 8, 'white', 4, r=.5)
    scatter(s, 27, 100, n=24); scatter(s, 159, 161.5, n=3)
    if s.d: [s.text('БОРИС ЧИЛИКИН', 1.1, s._side, Y(17), 8.4, m) for m in M]
    for k, h in ((134, 20), (110, 18), (60, 11)): s.mark('fire', 0, Y(k), h)
