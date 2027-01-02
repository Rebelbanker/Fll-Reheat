"""Project 775 (Ropucha I). Places and heights read off a small side and top drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-ropucha', 112.5, 3.7

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 7.6), (6, 6.9), (14, 5.9), (26, 5.1), (38, 4.7), (60, 4.6), (85, 4.7), (112.5, 5.0)],
           half_deck=[(0, 3.6), (.035, 4.6), (.09, 6.0), (.14, 6.8), (.2, 7.3), (.3, 7.5), (.9, 7.4), (1, 6.8)],
           half_wl=[(0, .15), (.05, 1.6), (.12, 4.2), (.2, 6.2), (.3, 7.2), (.45, 7.5), (.85, 7.4), (1, 6.5)], draught=DRAUGHT, rake=6.0, transom=1.0, flare=1.2, ports=(.3, .8))
    z = s.zd; [bollards(s, s.hb(k) - .7, Y(k), z(k)) for k in (4, 12, 30, 96, 108)]; breakwater(s, 7.6, 4.2, 1, sweep=2)
    for m in M:
        for k in (5.3, 7.5): capstan(s, m * 3.6, Y(k), z(k))
        s.quad(*[(m * .15, Y(-.05), 6.9), (m * 3.3, Y(-.05), 7.2), (m * .9, Y(5.6), 1.2), (m * .15, Y(5.6), 1.2)][::-m], 'dark') if False else None
        A, B, C = (m * 2.3, Y(37.5), z(30)), (m * 2.3, Y(9.5), z(9.5)), .5
        for k0, k1 in ((37.5, 27), (27, 18), (18, 9.5)): a, b = (m * 2.3, Y(k0)), (m * 2.3, Y(k1)); s.box(.25, abs(k0 - k1), .9, m * 2.3, Y((k0 + k1) / 2), z((k0 + k1) / 2) - .3, 'grey')
    for k in (14.2, 18, 21.7, 25.4): s.box(4.3, 3.5, .45, 0, Y(k), z(k) - .1, 'grey', roof='deck')
    for m in M:
        with s.at(m * 4.7, Y(33.3), z(33)): drum(s, .8, .7, 1.6); s.box(1.5, 1.8, 1.2, 0, 0, 1.3, 'grey'); s.bar((0, .6, 2), (m * 1.2, 4.6, 3.4), .15)
    s.house(9.0, Y(46), Y(38.8), 4.5, 7.7, cut=2, front=.1)
    for k, a in ((42.6, 0), (96.3, 180)):
        drum(s, 2.0, 2.0, .9, y=Y(k), z=7.6, n=22)
        with s.at(0, Y(k), 8.4, yaw=a): ak725(s)
    # the side walls stand flush with the hull
    s.house(14.9, Y(84.5), Y(45.2), 4.5, 7.1, slope=0, front=.6); s.house(12.4, Y(80), Y(50), 7.1, 9.6, cut=.5); s.house(9.2, Y(77), Y(54), 9.6, 12.0, cut=1.6); s.house(12.6, Y(68), Y(60.2), 12.0, 13.4, cut=3.0, fit=False); s.house(8.8, Y(73.5), Y(60), 12.0, 14.7, cut=2.4, windows=1.3, wrap=6, front=-.1, slope=.02); t = 14.7
    for m in M:
        for k in range(46, 80, 2):
            if not 62 < k < 69:
                with s.at(m * 6.9, Y(k), 7.1, yaw=90): s.cyl(.33, .33, (-.0, -.6, .42), (0, .6, .42), 'white', 8) if s.d else None
        s.box(1.9, 5.5, .2, m * 6.5, Y(65), 9.5, 'grey', floor=True); antenna(s, (m * 3.6, Y(68), t), 8); antenna(s, (m * 3.5, Y(60.8), t), 6)
    s.lattice(2.6, 1.6, t - 2, 23, 0, Y(75), 5, .11, lean=.3); s.box(2.8, 5.2, .25, 0, Y(75.8), 23, 'grey', floor=True); s.rail([(-1.4, Y(78.3), 23.2), (1.4, Y(78.3), 23.2), (1.4, Y(73.3), 23.2), (-1.4, Y(73.3), 23.2)], True); drum(s, .4, .35, .9, y=Y(75.4), z=23.2)
    with s.at(0, Y(75.4), 24): strutpair(s)
    s.lattice(.6, .3, 23.2, 28, 0, Y(78.2), 4, .05); spar(s, Y(75), 21.2, 3.8)
    with s.at(0, Y(72.6), 21.4): s.box(.5, 2.4, .2, 0, .6, -.2, 'grey'); palm(s, 2.4)
    s.cyl(.22, .15, (0, Y(61.3), t), (0, Y(61.3), 21.4), 'grey', 8); s.ball(.7, 0, Y(62.6), 20.1, 'radome'); spar(s, Y(61.3), 18.6, 2.6)
    with s.at(0, Y(61.3), 21.2): palm(s, 1.8)
    # two funnels at the sides with a bridge between them
    s.house(9.6, Y(84.6), Y(78.5), 7.1, 10.4)
    for m in M: funnel(s, m * 3.5, Y(84.6), Y(80.2), 10.4, 15.2, 2.5, .15, .5, .9, (1, 2.6))
    s.box(4.6, 4.2, .25, 0, Y(82.5), 14.4, 'grey', floor=True)
    # after house
    o = [(-5.9, Y(84)), (-5.9, Y(96.5)), (-2.9, Y(100.2)), (-2.9, Y(103)), (2.9, Y(103)), (2.9, Y(100.2)), (5.9, Y(96.5)), (5.9, Y(84))]; s.prism(o, o, 4.6, 7.6, 'grey', 'wall', 'deck'); s.rail([(x * .98, y, 7.6) for x, y in o]); s.house(5.8, Y(92.5), Y(84.4), 7.6, 11.8); s.cyl(.9, .8, (0, Y(90.4), 11.8), (0, Y(90.4), 16), 'grey', 12); s.cyl(1.7, 1.7, (0, Y(90.4), 16), (0, Y(90.4), 16.2), 'grey', 16)
    with s.at(0, Y(90.4), 16.2): muffcob(s)
    with s.at(-5.8, Y(88.3), 4.7): boat(s, 6.5, 'grey')
    for m in M: antenna(s, (m * 2.6, Y(87.5), 11.8), 8); ladder(s, (m * 2.2, Y(105), 4.9), (m * 2.2, Y(102.9), 7.6))
    s.box(6.4, .3, 4.3, 0, Y(112.0), .5, 'grey', 'wall'); s.bar((-3.3, Y(112.2), 4.7), (-3.3, Y(110), 6.4), .15); s.bar((3.3, Y(112.2), 4.7), (3.3, Y(110), 6.4), .15)
    with s.at(4.8, Y(102.8), 4.9): reel(s)
    scatter(s, 10, 38, n=8); scatter(s, 97, 110, n=10)
    if s.d: [s.text('012', 2.4, s._side, Y(24), 1.9, m) for m in M]
    for m, h in ((66, 12), (82, 10), (30, 5)): s.mark('fire', 0, Y(m), h)
