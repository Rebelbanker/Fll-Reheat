"""Project 1171 (Alligator). Places and heights along the ship from the side drawing in SOURCES.md; widths from published beam and photographs."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-alligator', 113.0, 4.5

def build(s):
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 11.7), (6, 10.4), (12, 9.2), (21, 7.9), (32, 6.8), (47, 6.2), (58, 6.8), (65, 8.0), (72, 8.4), (113, 8.9)],
           half_deck=[(0, 1.6), (.03, 3.4), (.08, 5.4), (.14, 6.8), (.22, 7.6), (.3, 7.8), (.88, 7.7), (1, 6.6)],
           half_wl=[(0, .1), (.05, 1.5), (.12, 4.0), (.2, 6.2), (.3, 7.4), (.45, 7.8), (.85, 7.6), (1, 5.6)], draught=DRAUGHT, rake=3.4, transom=2.5, flare=1.3, ports=(.55, .9))
    z = s.zd; forecastle(s, (4, 10, 26, 104, 110), (5, 10)); breakwater(s, 11.6, 4.2, 1, sweep=2)
    # forecastle: the house with the rocket launcher on it
    s.house(6.4, Y(21), Y(14), 7.8, 11.7, cut=.5)
    with s.at(0, Y(18), 11.7):
        drum(s, 1.0, .9, .8); s.at(0, 0, 1.0, pitch=18); s.box(2.5, 3.0, .9, 0, .2, 0, 'grey', floor=True); [s.cyl(.1, .1, (x * .24, 1.69, .2 + j * .24), (x * .24, 1.73, .2 + j * .24), 'black', 6) for x in range(-4, 5) for j in range(3)] if s.d == 2 else None; s.mark('launcher', 0, 1.7, .5); s.__exit__()
    # the cargo deck: three hatches, lorries and tanks lashed down, the crane with its jib forward
    for a, b in ((23.5, 32), (36, 47), (54.5, 62)): hatch(s, 7.0, a, b, min(z(a), z(b)) - .05, .9)
    s.box(3.2, 3.2, 3.2, 0, Y(51), 6.2, 'grey', slope=.06)
    with s.at(0, Y(51), 9.4): deckcrane(s, 3.0, 14.5, tilt=9, r=.9)
    for m in M:
        s.bar((m * 1.5, Y(52.4), 9.4), (m * .25, Y(51.6), 17.9), .16)
        for k in (29.5, 36, 44, 57):
            with s.at(m * 5.7, Y(k), z(k), scale=.95): truck(s) if (k > 30) == (m > 0) else tank(s)
    s.box(1.4, 1.4, 2.2, 2.6, Y(33.5), 6.6, 'grey')
    # bridge block aft: gun platform ahead, open boat decks behind
    s.house(14.6, Y(92), Y(64), 8.0, 10.8, cut=1.6, slope=.05)
    drum(s, 2.0, 2.0, .6, y=Y(68), z=10.8, n=20); s.rail([(6.6, Y(70), 10.8), (6.0, Y(64.6), 10.8), (-6.0, Y(64.6), 10.8), (-6.6, Y(70), 10.8)])
    with s.at(0, Y(68), 11.4): ak725(s)
    s.house(12.6, Y(80), Y(70.8), 10.8, 15.3, cut=.8, slope=.03); s.house(9.0, Y(90), Y(80), 10.8, 15.0)
    s.box(13.6, 10, .22, 0, Y(85), 15.0, 'grey', floor=True); s.house(10.4, Y(83), Y(71.6), 15.3, 18.0, cut=.9); s.house(11.6, Y(80), Y(72), 18.0, 20.1, cut=2.0, windows=1.1, wrap=5, front=-.1, slope=.03)
    for m in M:
        s.rail([(m * 6.7, Y(80.2), 15.2), (m * 6.7, Y(89.8), 15.2), (0, Y(89.8), 15.2)])
        for k in (81, 85, 89.4): s.cyl(.12, .12, (m * 6.5, Y(k), 10.8), (m * 6.5, Y(k), 15.0), 'grey', 6)
        antenna(s, (m * 5.0, Y(73), 20.1), 5); antenna(s, (m * 4.9, Y(89.3), 15.2), 10)
        with s.at(m * 6.2, Y(85.5), 11.5): boat(s, 7.5, 'grey')
        for k in (93.5, 95.6, 97.7, 99.8):
            with s.at(m * 5.6, Y(k), 8.7): raft(s)
        with s.at(m * 4.4, Y(104), 8.8, yaw=180): v11(s)
        ladder(s, (m * 3, Y(94.3), 8.8), (m * 3, Y(92.1), 10.8))
    funnel(s, 0, Y(87.5), Y(83.2), 15.2, 19.6, 4.0, .25, .8, 1.0, (1.0, 2.8))
    with s.at(0, Y(92.6), 8.6): s.cyl(.3, .22, (0, 0, 0), (0, 0, 7.2), 'grey', 10); s.bar((0, 0, .8), (0, -5, 10.5), .2); s.cyl(.05, .05, (0, 0, 7.1), (0, -5, 10.5), 'dark', 4)
    s.lattice(2.4, 1.3, 20.1, 27.0, 0, Y(78.4), 5, .11, lean=.3); s.box(2.4, 2.4, .2, 0, Y(78.7), 27, 'grey', floor=True); spar(s, Y(78.6), 25.0, 4.0); s.cyl(.07, .04, (0, Y(79.6), 27), (0, Y(79.6), 29.8), 'grey', 6)
    with s.at(0, Y(78.5), 27.2): podkat(s, 3.4)
    s.cyl(.16, .14, (0, Y(75), 20.1), (0, Y(75), 23.4), 'grey', 8)
    with s.at(0, Y(75), 23.4): navscanner(s)
    with s.at(0, Y(73.2), 20.1): muffcob(s)
    for m in M: cable(s, (m * 2.5, Y(78.7), 25.1), (m * 4.9, Y(89.3), 25.0))
    # stern gate and its gear
    s.box(5.6, .35, 5.4, 0, Y(112.0), 2.6, 'grey', 'wall'); [s.box(.3, .6, 5.9, m * 3.1, Y(112.1), 2.5, 'grey') for m in M]; [s.bar((m * 3.1, Y(112), 8.9), (m * 3.1, Y(109.5), 12.2), .16) for m in M]; s.box(7, .3, .3, 0, Y(109.5), 12.0, 'grey')
    scatter(s, 24, 62, n=10, edge=.5); scatter(s, 103, 111, n=6)
    if s.d:
        for m in M: s.text('081', 2.6, s._side, Y(18), 4.2, m)
        for m in M: P = [(m * .25, Y(.05), 11.0), (m * .25, Y(3.2), 2.2)]; s.cyl(.07, .07, *P, 'dark', 4)
    for m, h in ((88, 16), (67, 12), (45, 7)): s.mark('fire', 0, Y(m), h)
