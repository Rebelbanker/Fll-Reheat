"""Project 1155, Udaloy. Places and heights read off a side and top colour drawing (SOURCES.md); number 480 as drawn there."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-udaloy', 163.0, 5.2

def build(s):
    Y = s.bow; M = (1, -1); z = s.hull(deck=[(0, 8.9), (20, 8.4), (40, 7.5), (60, 6.7), (90, 6.2), (108, 6.0), (108, 3.75), (163, 3.75)],
        half_deck=[(0, .3), (.03, 2.9), (.062, 5.3), (.12, 7.4), (.18, 8.5), (.25, 9.3), (.37, 9.6), (.85, 9.5), (1, 8.6)],
        half_wl=[(0, .02), (.06, 1.4), (.14, 3.7), (.25, 6.4), (.38, 8.4), (.52, 9.0), (.68, 8.9), (.85, 8.2), (1, 7.0)], draught=DRAUGHT, rake=13, transom=2.2) or s.zd
    forecastle(s, (16, 24, 36), (3, 15.5))
    for m in M:
        with s.at(m * 2.9, Y(11), z(11)): reel(s)
        for k in (20, 22.8):
            with s.at(m * 2.8, Y(k), 10.0): s300drum(s, 1.25)
    s.house(5.0 * 2, Y(24.6), Y(18.5), 8.2, 10.0, cut=1.5, fit=False, front=.1); s.box(2.3, 8.5, 2.3, 0, Y(22), 8.0, 'grey', front=.8)
    drum(s, 2.9, 2.8, 2.0, y=Y(36.3), z=7.6, n=26)
    with s.at(0, Y(36), 9.5): ak100(s)
    a, b, c = Y(56), Y(43), Y(39.3); o = [(-7.2, a), (7.2, a), (7.2, b), (3.5, c), (-3.5, c), (-7.2, b)]; s.prism(o, [(x * .99, y) for x, y in o], 6.6, 10.0, 'grey', 'wall', 'deck'); s.rail([(7.1, a, 10), (7.1, b, 10), (3.5, c, 10), (-3.5, c, 10), (-7.1, b, 10), (-7.1, a, 10)])
    for m in M:
        for k in (42, 47, 52): s.port(m * 7.22, Y(k + 2), 8.4, m)
    drum(s, 2.9, 2.8, .6, y=Y(46.5), z=10, n=26)
    with s.at(0, Y(46.3), 10.5): ak100(s)
    antenna(s, (0, Y(51.5), 10), 3.5, .12)
    for m in M:
        with s.at(m * 7.5, Y(59.7), 7.6): metel22(s, 7.6, 10)
        s.box(2.6, 1.2, 1.4, m * 7.5, Y(61), 6.5, 'grey')
    # bridge
    s.house(15.2, Y(79), Y(63.5), 6.3, 13, front=.1); s.house(11.5, Y(64.5), Y(57), 6.6, 13, cut=2, front=.1, fit=False); s.house(12.2, Y(78.5), Y(58), 13, 16.5, cut=2.4, windows=1.2, wrap=7, front=-.4, slope=-.1); t = 16.5
    with s.at(0, Y(62.5), t): podkat(s, 5.3)
    for m in M:
        with s.at(m * 3.3, Y(58.9), t): orekh(s)
        s.box(2.2, 3.4, .2, m * 6.8, Y(60.5), 12.9, 'grey', floor=True); s.box(.5, 9, 1.0, m * 6.3, Y(72), 13, 'grey')
        with s.at(m * 5.4, Y(74.5), t): ecm(s, m)
        antenna(s, (m * 2.2, Y(59), t), 6); s.box(1.8, 3, 3.2, m * 7.0, Y(76), 6.3, 'grey', roof='deck')
    s.prism([(-1.7, Y(70)), (1.7, Y(70)), (1.7, Y(65.5)), (-1.7, Y(65.5))], [(-1.1, Y(69.5)), (1.1, Y(69.5)), (1.1, Y(67)), (-1.1, Y(67))], t, 21.9, 'grey', 'wall'); s.box(3.2, 4.4, .2, 0, Y(68.7), 21.9, 'grey', floor=True)
    with s.at(0, Y(68), 22.1): lev(s)
    s.ball(.75, 0, Y(70.8), 23.1, 'radome'); s.lattice(1.0, .8, t, 20.3, 0, Y(72.4), 3, .07); s.box(2.4, .3, .3, 0, Y(72.4), 20.3, 'grey')
    s.lattice(4.4, 2.0, t, 24.8, 0, Y(75.8), 4, .13, lean=1.0, d0=4.4, d1=1.8); s.box(3.0, 7.0, .35, 0, Y(76.6), 24.8, 'grey', floor=True); s.rail([(-1.5, Y(80), 25.1), (1.5, Y(80), 25.1), (1.5, Y(73), 25.1), (-1.5, Y(73), 25.1)], True); s.lattice(.7, .4, 25.1, 29.2, 0, Y(80.3), 4, .05); drum(s, .5, .4, 1.3, z=25, y=Y(76.8))
    with s.at(0, Y(76.8), 26): strutpair(s)
    spar(s, Y(76.5), 24.9, 4.6); spar(s, Y(76.5), 21, 3.6)
    # forward funnels
    s.house(13.2, Y(89.5), Y(78.5), 6.1, 9.0)
    for m in M:
        funnel(s, m * 3.3, Y(85.3), Y(79.7), 9.0, 16.2, 4.2, .35, .8, 1.2, (.3, 2.2))
        with s.at(m * 8.2, Y(83.4), 6.2): boat(s, 7.4, 'grey')
        with s.at(m * 5.4, Y(86.5), 9): raft(s, 2)
    # after block
    o = [(-9.2, Y(106)), (-8, Y(109.5)), (8, Y(109.5)), (9.2, Y(106)), (9.2, Y(93)), (7.4, Y(90)), (-7.4, Y(90)), (-9.2, Y(93))]; s.prism(o, o, 6.0, 8.5, 'grey', 'wall', 'deck'); s.rail([(x * .99, y, 8.5) for x, y in o], True)
    s.house(12.2, Y(105.5), Y(92), 8.5, 11.4, cut=.5)
    for m in M:
        for k, a in ((93.3, 0), (107.6, 180)):
            with s.at(m * 7.9, Y(k), 8.5, yaw=a): ak630(s)
        with s.at(m * 7.9, Y(100), 8.5): vympel(s)
        drum(s, 1.5, 1.4, 1.2, x=m * 4.2, y=Y(97.6), z=11.4, n=20); s.ball(1.85, m * 4.2, Y(97.6), 13.0, 'radome', .95, -30, 22)
        funnel(s, m * 3.25, Y(106), Y(100.5), 8.5, 14.4, 4.3, .3, .5, 1.1, (2.6, 4.6)); s.box(4.2, 2.4, 3.6, m * 3.25, Y(107.1), 8.5, 'grey', slope=.2, back=1.6)
    s.lattice(5.4, 2.4, 11.4, 24.6, 0, Y(95.6), 5, .14, lean=1.4, d0=5.2, d1=2.4); s.box(3.4, 3.6, .9, 0, Y(97), 24.2, 'grey', floor=True); s.box(2.2, 6.4, .35, 0, Y(99), 26.6, 'grey', floor=True); s.cyl(.5, .4, (0, Y(97), 25), (0, Y(97), 27.6), 'grey', 10); s.lattice(.8, .4, 26.9, 33, 0, Y(101), 5, .06)
    for zz in (14.6, 16.8): s.cyl(1.0, 1.0, (0, Y(97.4), zz), (0, Y(97.4), zz + 1.5), 'grey', 14); s.box(3.8, 3.4, .15, 0, Y(97), zz - .15, 'grey', floor=True)
    with s.at(0, Y(97), 27.4): strutpair(s)
    spar(s, Y(97), 26.6, 5.0); spar(s, Y(97), 21, 4.2)
    # torpedo tubes, crane, after Kinzhal
    for m in M:
        with s.at(m * 7.7, Y(117), 3.75): torpedo(s, 4)
        with s.at(m * 5.4, Y(112.5), 3.75, yaw=90): reel(s)
    drum(s, 1.0, .9, 4.4, y=Y(112.3), z=3.7); s.box(1.9, 2.2, 1.8, 0, Y(112.5), 8.0, 'grey', slope=.2)
    for m in M: s.bar((m * .5, Y(111.5), 9), (m * .25, Y(104.5), 12.6), .14); s.bar((m * .3, Y(113), 9.8), (m * .25, Y(105), 12.7), .04)
    s.house(5.4, Y(121.4), Y(117), 3.7, 8.4, fit=False, cut=.8)
    for m in M:
        with s.at(m * 1.4, Y(119.4), 8.4): s300drum(s, 1.22)
    s.house(12.4, Y(129), Y(122), 3.7, 9.6, cut=2.4)
    for k in (124, 126.5):
        with s.at(0, Y(k), 9.6): s300drum(s, 1.2)
    for m in M:
        with s.at(m * 4.3, Y(125.4), 9.6): rbu6000(s)
    # hangar with its two sloping roofs, and the pad
    s.prism([(-6.4, Y(145.5)), (6.4, Y(145.5)), (6.4, Y(127.5)), (-6.4, Y(127.5))], [(-6.3, Y(145.2)), (6.3, Y(145.2)), (6.3, Y(127.5)), (-6.3, Y(127.5))], 3.7, 10.2, 'grey', 'wall', 'grey'); s.box(3.2, 16, .6, 0, Y(136), 10.2, 'grey'); s.lattice(1.0, .6, 10.8, 16, 0, Y(132.5), 5, .06)
    drum(s, 1.4, 1.2, .5, y=Y(140.8), z=10.8, n=18)
    with s.at(0, Y(140.8), 11.2): podkat(s, 5.2)
    with s.at(0, Y(144), 10.2, yaw=180): owl(s) if False else s.box(1.2, 1.2, 1.4, 0, 0, 0, 'grey')
    for m in M:
        s.quad(*[(m * 5.4, Y(145.26), 4.0), (m * .6, Y(145.26), 4.0), (m * .6, Y(145.26), 9.3), (m * 5.4, Y(145.26), 9.3)][::m], 'grey', 'wall'); s.box(2.4, 16, .2, m * 7.6, Y(137.5), 6.2, 'grey', roof='deck', floor=True)
        for k in (131, 136, 141, 145): s.bar((m * 8.6, Y(k), 3.8), (m * 8.6, Y(k), 6.3), .1)
        s.rail([(m * 8.7, Y(145.4), 6.4), (m * 8.7, Y(129.6), 6.4)])
        with s.at(m * 8, Y(139), 6.4): raft(s, 3)
        for k in (133.5, 144.5): s.box(1.5, 1.6, 1.4, m * 7.3, Y(k), 6.4, 'grey')
    o = [(-5.6, Y(162.5)), (5.6, Y(162.5)), (5.6, Y(145.4)), (-5.6, Y(145.4))]; s.prism(o, o, 3.7, 6.3, 'grey', 'wall', 'pad')
    ring(s, 4.4, Y(156.5), 6.34, .25); ring(s, 1.5, Y(156.5), 6.34, .2); stripe(s, (0, Y(152)), (0, Y(146.5)), 6.34, .25); [stripe(s, (m * 2.5, Y(146)), (m * 2.5, Y(162)), 6.34, .12, 'dark') for m in M]
    if s.d == 2:
        for m in M: a, b = Vector((m * 5.6, Y(162), 6.2)), Vector((m * 5.6, Y(146), 6.2)); u = Vector((m * 1.5, 0, .35)); s.quad(a, b, b + u, a + u, 'lattice', 'lattice'); s.quad(b, a, a + u, b + u, 'lattice', 'lattice')
    scatter(s, 26, 56, n=10); scatter(s, 110, 126, n=4, edge=3.6); scatter(s, 147, 162, n=6, edge=1.2); [bollards(s, s.hb(k) - .7, Y(k), z(k)) for k in (110, 150, 160)]
    if s.d: [s.text('480', 3.4, s._side, Y(48), 1.9, m) for m in M]
    for m, h in ((70, 13), (102, 11), (136, 8)): s.mark('fire', 0, Y(m), h)
