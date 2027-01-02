"""Soviet merchant ro-ro of the Inzhener Machulskiy type. Sized as in the game; the layout is an estimate (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-roro', 140.0, 6.2

def build(s):
    s.pal = {'grey': 'white', 'deck': 'hullgreen', 'canvas': 'steel'}
    Y = s.bow; M = (1, -1); D = 9.0
    s.hull(deck=[(0, 13.2), (10, 12.5), (19, 12.0), (19, D), (140, D)], half_deck=[(0, .6), (.04, 3.4), (.09, 6.0), (.15, 8.2), (.23, 9.5), (.88, 9.6), (1, 8.6)], half_wl=[(0, .1), (.06, 1.8), (.14, 4.9), (.24, 7.9), (.36, 9.4), (.8, 9.5), (1, 7.0)],
           draught=DRAUGHT, rake=7.5, transom=2.0, paint='hullblack', bottom='hullred', boottop='hullred', boot=1.0, flare=1.6, ports=(.75, .9))
    z = s.zd; forecastle(s, (5, 12, 16, 134), (7, 13)); s.cyl(.35, .22, (0, Y(16), 12), (0, Y(16), 22), 'cream', 10); spar(s, Y(16), 19.5, 2.2); s.box(8, 1.5, .1, 0, Y(18), 12, 'grey')
    stacks(s, (-6.9, -4.3, -1.7, .9), (30, 43.5, 57, 70.5, 84), D + .1, 2)
    for k in (26, 34.5, 43, 51.5, 60, 68.5, 77, 86):
        with s.at(5.2, Y(k), D + .05): truck(s)
        with s.at(8.0, Y(k + 1), D + .05): truck(s, 'hullgreen')
    # accommodation aft
    s.house(18.6, Y(126), Y(95), D, 11.9, slope=0, front=.2); z0 = 11.9
    for w, a, b in ((17.6, 124, 96), (16.6, 120, 97), (15.8, 117, 97.6)): s.house(w, Y(a), Y(b), z0, z0 + 2.7, front=.25, cut=.6, slope=.05); z0 += 2.7
    s.house(18.9, Y(106), Y(97.4), z0, z0 + 2.8, cut=1.4, windows=1.2, wrap=7, front=-.15, slope=.02); t = z0 + 2.8
    s.cyl(.5, .3, (0, Y(104), t), (0, Y(104), t + 8), 'cream', 12); spar(s, Y(104), t + 5.5, 3.2)
    with s.at(0, Y(102.9), t + 3.4): s.box(.5, 1.6, .15, 0, -.4, -.15, 'cream'); navscanner(s, 3.2)
    with s.at(0, Y(99.8), t): navscanner(s, 2.4)
    s.house(7.4, Y(119), Y(110), z0 - 2.7, z0 + 1.2, cut=1.2, paint='cream', fit=False, roof='dark'); s.box(7.6, 7.8, 2.0, 0, Y(114.7), z0 + 1.2, 'red', slope=.25, front=.4, back=.1); s.box(7.1, 7.3, 1.3, 0, Y(114.8), z0 + 3.2, 'black', slope=.1); s.mark('funnel', 0, Y(114.8), z0 + 5)
    if s.d:
        for m in M: s.disc(.01, 0, 0, 0, 'red', 3) if False else s.box(.06, 1.3, .9, m * 3.68, Y(114.6), z0 + 1.8, 'yellow')
    for m in M:
        for k in (111, 102):
            with s.at(m * 8.6, Y(k), 14.8): boat(s, 8.5, 'orange')
            for j in (-2.8, 2.8): s.bar((m * 7.9, Y(k) + j, 14.6), (m * 8.3, Y(k) + j, 18.0), .17); s.bar((m * 8.3, Y(k) + j, 18.0), (m * 9.3, Y(k) + j, 17.9), .14)
        s.cyl(1.0, .9, (m * 7.6, Y(129), D), (m * 7.6, Y(129), D + 3.2), 'cream', 12); antenna(s, (m * 7, Y(104), t), 7)
    # stern ramp folded up on its frame, starboard quarter as on the class
    with s.at(1.5, Y(139.0), D - 5.5, pitch=6): s.box(9.0, .7, 13.0, 0, 0, 0, 'steel', 'wall'); [s.box(.35, .5, 12.6, x, -.45, .2, 'steel') for x in (-4, -2, 0, 2, 4)] if s.d else None
    for m in M: s.box(.9, 1.0, 9.0, 1.5 + m * 5.2, Y(137.2), D, 'cream'); ropes(s, (1.5 + m * 5.2, Y(137.2), D + 9), (1.5 + m * 4.2, Y(140.3), D + 6.5))
    s.box(11.4, 1.0, .9, 1.5, Y(137.2), D + 8.6, 'cream')
    with s.at(-7.0, Y(91), D): deckcrane(s, 7.5, 12, 'cream', 4)
    scatter(s, 124, 136, n=8)
    if s.d:
        for m in M: s.text('ИНЖЕНЕР МАЧУЛЬСКИЙ', 1.1, s._side, Y(14), 6.9, m)
    for k, h in ((114, 21), (70, 10), (40, 10)): s.mark('fire', 0, Y(k), h)
