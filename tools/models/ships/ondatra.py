"""Project 1176 landing craft (Ondatra). Shape from photographs of D-704 and sister craft, sizes as published (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-ondatra', 24.5, 1.5

def build(s):
    Y = s.bow; M = (1, -1); D = 1.0
    s.hull(deck=[(0, 2.2), (2, 1.9), (5, 1.6), (24.5, 1.55)], half_deck=[(0, 2.35), (.06, 2.5), (.14, 2.62), (.3, 2.72), (.95, 2.72), (1, 2.6)], half_wl=[(0, 1.9), (.08, 2.2), (.2, 2.5), (.5, 2.6), (1, 2.4)],
           draught=DRAUGHT, rake=1.5, transom=.9, flare=1.0, boot=.4, boottop='hullred', bottom='hullred', rails=False, deckpaint='steel', ports=(1, 1))
    # bulwarks with their ribs, sweeping up to the tall cheeks beside the ramp
    for m in M:
        P = [(.15, 4.3), (.8, 3.9), (1.8, 3.4), (3.2, 3.0), (5, 2.8), (13.6, 2.7)]; x = lambda k: m * (2.42 if k < 1 else 2.5 if k < 3 else 2.62)
        for (a, za), (b, zb) in zip(P, P[1:]):
            for d in (0, -.1 * m):
                q = [(x(a) + d, Y(a), s.zd(a) - .1), (x(b) + d, Y(b), s.zd(b) - .1), (x(b) + d, Y(b), zb), (x(a) + d, Y(a), za)]; s.quad(*(q if (m > 0) != (d == 0) else q[::-1]), 'grey', 'wall')
            s.bar((x(a), Y(a), za), (x(b), Y(b), zb), .12)
        if s.d == 2:
            for i in range(14): k = .6 + i * .95; h = [za + (zb - za) * (k - a) / (b - a) for (a, za), (b, zb) in zip(P, P[1:]) if a <= k <= b][0]; s.prism([(m * 2.1 - .05, Y(k) - .05), (m * 2.1 + .05, Y(k) - .05), (m * 2.1 + .05, Y(k) + .05), (m * 2.1 - .05, Y(k) + .05)], [(m * 2.44 - .05, Y(k) - .05), (m * 2.44 + .05, Y(k) - .05), (m * 2.44 + .05, Y(k) + .05), (m * 2.44 - .05, Y(k) + .05)], 1.6, h - .05, 'grey')
        s.bar((m * 2.72, Y(4), 1.55), (m * 2.76, Y(24), 1.5), .16, 'grey')
        for k in (3.5, 13): s.cyl(.1, .1, (m * 2.5, Y(k), 2.7), (m * 2.5, Y(k), 3.3), 'black', 8)
        # engine casings with their rounded shells, on both quarters
        s.prism([(m * 1.85 - .75, Y(23.0)), (m * 1.85 + .75, Y(23.0)), (m * 1.85 + .75, Y(17.2)), (m * 1.85 - .75, Y(17.2))], [(m * 1.75 - .5, Y(22.5)), (m * 1.75 + .5, Y(22.5)), (m * 1.75 + .5, Y(18.2)), (m * 1.75 - .5, Y(18.2))], 1.5, 2.9, 'grey', 'plain')
        s.rail([(m * 2.5, Y(23.2), 1.55), (m * 2.4, Y(24.3), 1.55), (0, Y(24.3), 1.55)]); bollards(s, m * 2.1, Y(23.7), 1.55); bollards(s, m * 2.2, Y(4.6), 1.6)
    with s.at(0, Y(.35), 1.0, pitch=-8): s.box(4.3, .2, 3.1, 0, 0, 0, 'grey', 'wall', floor=True); [s.box(.14, .16, 3.0, x, -.16, 0, 'grey') for x in (-1.6, -.8, 0, .8, 1.6)] if s.d == 2 else None
    with s.at(0, Y(8.6), 1.55): tank(s)
    # the tall wheelhouse: working deck below, bridge above, gear on its roof
    s.house(3.3, Y(19.4), Y(14.6), 1.5, 6.3, slope=.06, front=.1, cut=.15, windows=3.55, wrap=2); s.box(3.5, 4.9, .14, 0, Y(17), 6.3, 'grey', floor=True); s.house(2.6, Y(21.0), Y(19.4), 1.5, 5.0, slope=.05); s.rail([(1.2, Y(19.5), 5.0), (1.2, Y(20.9), 5.0), (-1.2, Y(20.9), 5.0), (-1.2, Y(19.5), 5.0)])
    if s.d:
        for x in (-.75, .75): s.box(.85, .12, .85, x, Y(14.53), 3.7, 'grey'); s.box(.45, .2, .35, x, Y(14.5), 2.6, 'dark')
    for m in M:
        s.box(.1, .8, 1.8, m * 1.66, Y(17.6), 1.7, 'grey')
        if s.d: [s.cyl(.36, .36, (m * 1.66, Y(16), 4.1), (m * 1.78, Y(16), 4.1), 'red', 12), s.cyl(.2, .2, (m * 1.70, Y(16), 4.1), (m * 1.80, Y(16), 4.1), 'grey', 10)]
        antenna(s, (m * 1.5, Y(15.0), 6.4), 5, .04)
    s.box(1.5, 2.2, .8, .5, Y(17.9), 6.4, 'grey', slope=.15, front=.4)
    for x, y in ((-.3, -.3), (.3, -.3), (.3, .3), (-.3, .3)): s.bar((-.6 + x * 1.3, Y(15.9) + y * 1.3, 6.4), (-.6 + x * .7, Y(15.9) + y * .7, 7.6), .07)
    s.cyl(.35, .62, (-.6, Y(15.9), 7.6), (-.6, Y(15.9), 7.95), 'radome', 14); s.cyl(.62, .62, (-.6, Y(15.9), 7.95), (-.6, Y(15.9), 8.3), 'radome', 14)
    s.cyl(.3, .36, (.9, Y(16.9), 7.5), (.9, Y(16.3), 7.55), 'grey', 12); s.cyl(.05, .05, (.9, Y(16.7), 7.0), (.9, Y(16.7), 7.4), 'grey', 6)
    s.cyl(.08, .05, (0, Y(17.4), 6.4), (0, Y(17.4), 11.0), 'grey', 8); spar(s, Y(17.4), 9.7, 1.1, .4); s.bar((1.1, Y(17.4), 9.75), (0, Y(17.4), 10.6), .05); s.bar((-1.1, Y(17.4), 9.75), (0, Y(17.4), 10.6), .05)
    s.mark('funnel', 0, Y(22.5), 3.2)
    if s.d: [s.text('677', .75, s._side, Y(20.5), .74, m) for m in M]
    s.mark('fire', 0, Y(18), 4.5)
