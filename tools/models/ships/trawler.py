"""Icelandic stern trawler of the 1970s, 47 m. A typical ship, not one drawing (SOURCES.md)."""
from fittings import *
ID, LENGTH, DRAUGHT = 'civ-trawler', 47.0, 4.3

def build(s):
    s.pal = {'grey': 'white', 'deck': 'hullgreen', 'canvas': 'green', 'pad': 'hullgreen'}
    Y = s.bow; M = (1, -1)
    s.hull(deck=[(0, 7.0), (4, 6.2), (12, 5.4), (27, 5.0), (27, 2.9), (47, 3.1)], half_deck=[(0, .3), (.05, 1.7), (.12, 3.1), (.2, 4.0), (.3, 4.45), (.9, 4.4), (1, 4.1)], half_wl=[(0, .05), (.08, .9), (.18, 2.4), (.3, 3.8), (.45, 4.3), (.85, 4.1), (1, 3.0)],
           draught=DRAUGHT, rake=4.6, transom=.6, paint='hullblue', bottom='hullred', boottop='hullred', boot=.5, flare=1.7, ports=(.18, .55))
    z = s.zd; forecastle(s, (3, 6, 24), (3.5, 6)); breakwater(s, 7.6, 2.6, 1, .7, sweep=1.5)
    s.house(7.2, Y(25.5), Y(11.5), 5.1, 7.6, cut=.8, slope=.05); s.house(6.0, Y(20.5), Y(12.2), 7.6, 10.1, cut=1.0, windows=1.1, wrap=6, front=-.12, slope=.05); t = 10.1
    s.prism([(-.45, Y(18.6)), (.45, Y(18.6)), (.45, Y(17.4)), (-.45, Y(17.4))], [(-.25, Y(18.4)), (.25, Y(18.4)), (.25, Y(17.7)), (-.25, Y(17.7))], t, t + 5, 'yellow'); spar(s, Y(18), t + 3.9, 1.8, .6)
    with s.at(0, Y(17.2), t + 1.7): navscanner(s, 2.0)
    with s.at(1.6, Y(14.5), t): navscanner(s, 1.5)
    s.box(1.5, 2.6, 3.0, 1.9, Y(23.4), 7.6, 'yellow', slope=.1, front=.3); s.box(1.4, 2.1, .7, 1.9, Y(23.5), 10.6, 'black'); s.mark('funnel', 1.9, Y(23.5), 11.5)
    with s.at(-2.2, Y(23), 7.6): boat(s, 5, 'orange')
    bulwark(s, 27.05, 46.9, 1.3, 'hullblue')
    for m in M:
        with s.at(m * 2.6, Y(19.9), 7.6 + 2.5): raft(s, 1)
        antenna(s, (m * 2.4, Y(13), t), 5, .04)
        # bulwarks of the working deck, gallows posts and trawl boards
        s.prism([(m * 3.3 - .4, Y(43.2)), (m * 3.3 + .4, Y(43.2)), (m * 3.3 + .4, Y(42.2)), (m * 3.3 - .4, Y(42.2))], [(m * 3.0 - .3, Y(44.2)), (m * 3.0 + .3, Y(44.2)), (m * 3.0 + .3, Y(43.4)), (m * 3.0 - .3, Y(43.4))], 3.0, 9.0, 'yellow')
        with s.at(m * 3.9, Y(46.0), 2.9, roll=m * 4): s.box(.2, 2.2, 3.0, 0, 0, 0, 'rust', 'wall')
        s.prism([(m * 2.4 - .25, Y(30)), (m * 2.4 + .25, Y(30)), (m * 2.4 + .25, Y(29.4)), (m * 2.4 - .25, Y(29.4))], [(m * 2.2 - .2, Y(30)), (m * 2.2 + .2, Y(30)), (m * 2.2 + .2, Y(29.5)), (m * 2.2 - .2, Y(29.5))], 3, 8.6, 'yellow'); ropes(s, (m * 2.2, Y(29.8), 8.4), (m * 3.0, Y(43.8), 8.8), .03); ropes(s, (m * 1.6, Y(28.6), 4.0), (m * 3.0, Y(43.9), 7.8), .03)
        with s.at(m * 1.9, Y(28.7), 3.0): s.cyl(.65, .65, (-.9, 0, .9), (.9, 0, .9), 'dark', 12); s.box(.15, 1.5, 1.7, -1, 0, 0, 'hullgreen'); s.box(.15, 1.5, 1.7, 1, 0, 0, 'hullgreen')
    s.box(7.0, .9, .9, 0, Y(43.8), 8.8, 'yellow'); s.box(5.2, .6, .6, 0, Y(29.7), 8.4, 'yellow'); s.cyl(.06, .05, (0, Y(43.8), 9.6), (0, Y(43.8), 12.5), 'yellow', 6)
    with s.at(0, Y(39), 3.0): s.cyl(1.0, 1.0, (-2, 0, 1.1), (2, 0, 1.1), 'green', 14); [s.cyl(1.3, 1.3, (x - .06, 0, 1.1), (x + .06, 0, 1.1), 'yellow', 14) for x in (-2, 2)]
    s.quad((2.0, Y(40), 3.12), (2.0, Y(46.9), 3.12), (-2.0, Y(46.9), 3.12), (-2.0, Y(40), 3.12), 'rust', 'deck') if False else s.box(3.6, 6.4, .12, 0, Y(43.6), 3.0, 'steel'); s.box(3.4, .3, 2.6, 0, Y(46.72), .5, 'steel', 'wall')
    for x, y, c in ((1.6, 34, 'orange'), (-1.8, 35.5, 'hullblue'), (2.6, 33, 'yellow'), (-2.7, 33.4, 'orange')): s.box(1.2, .8, .8, x, Y(y), 3.0, c)
    if s.d: [s.text('RE 73', .9, s._side, Y(9), 3.3, m) for m in M]
    s.mark('fire', 0, Y(20), 8)
