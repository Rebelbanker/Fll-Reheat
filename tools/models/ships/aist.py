"""Project 1232.1 hovercraft (Aist). Places and heights from the side drawing in SOURCES.md; widths are estimates."""
from fittings import *
ID, LENGTH, DRAUGHT = 'ship-aist', 47.3, .3

def propeller(s, r=1.85, face=1):
    """Four blades with their boss; the shaft points along +y."""
    s.cyl(.34, .12, (0, 0, 0), (0, .8 * face, 0), 'grey', 12)
    for k in range(4):
        with s.at(0, .25 * face, 0, roll=k * 90 + 20): a = [(-.17, -.1, .2), (.17, .1, .2), (.13, .05, r), (-.13, -.05, r)]; s.quad(*a, 'dark', cell=99); s.quad(*[(x, y + .02, z) for x, y, z in a[::-1]], 'dark', cell=99)      # a little apart, or the two sides would merge
def build(s):
    Y = s.bow; M = (1, -1); O = lambda w, a, b, c, d: [(-w, Y(b)), (w, Y(b)), (w, Y(a + d)), (w - c, Y(a)), (-w + c, Y(a)), (-w, Y(a + d))]
    # skirt: the lower fingers, then the bulge, which reaches forward as it rises
    s.prism(O(7.6, 4.6, 45.4, 4.2, 6.5), O(7.9, 4.2, 45.8, 4.2, 6.5), .02, .9, 'black', 'plain', None); s.prism(O(7.9, 6.6, 45.8, 3.6, 5.5), O(8.75, 5.2, 46.4, 3.4, 5.0), .9, 1.8, 'black', 'plain', None); s.prism(O(8.75, 5.2, 46.4, 3.4, 5.0), O(8.2, 4.4, 45.9, 3.2, 4.8), 1.8, 2.75, 'black', 'plain', None)
    if s.d == 2:
        for m in M:
            for i in range(28): s.box(.4, 1.06, .85, m * 7.68, Y(12 + i * 1.212), .03, 'black')
    # buoyancy box with the side decks, higher at the bow
    s.prism(O(8.2, 4.4, 45.9, 3.2, 4.8), O(8.0, 4.0, 45.8, 3.0, 4.6), 2.75, 4.25, 'grey', 'wall', 'deck')
    for m in M:
        P = lambda a, b, w=7.95: [(min(m * 4.9, m * w), Y(b)), (max(m * 4.9, m * w), Y(b)), (max(m * 4.9, m * w), Y(a)), (min(m * 4.9, m * w), Y(a))]
        s.prism(P(9.0, 14.5), P(9.0, 9.2), 4.24, 5.2, 'grey', 'wall', 'deck'); s.prism(P(6.6, 9.0), P(6.9, 9.0), 4.24, 5.2, 'grey', 'wall', 'deck')
        for k in (7.3, 8.4): s.box(.06, .8, .6, m * 7.95, Y(k), 4.45, 'black')
        s.rail([(m * 7.7, Y(14.6), 4.25), (m * 7.7, Y(45.4), 4.25)])
        for k in (43.2, 44.4): s.box(.06, .95, .95, m * 8.1, Y(k), 2.95, 'dark')
    # the prow under the deck and the long hull of the ship proper
    s.prism(O(4.6, 4.3, 12, 4.3, 6.0), O(4.9, 2.4, 12, 4.5, 6.4), .9, 4.26, 'grey', 'wall', None)
    s.prism(O(4.9, 2.4, 45.2, 4.5, 6.4), O(5.1, .05, 44.4, 4.9, 6.6), 4.25, 7.1, 'grey', 'wall', 'deck')
    for m in M:
        s.rail([(m * 5.0, Y(31), 7.1), (m * 5.0, Y(6.8), 7.1), (m * .5, Y(.6), 7.1)])
        if s.d == 2:
            for k, h in ((4.4, 6.2), (9.6, 6.0), (10.8, 6.05), (12.2, 6.1), (14.0, 6.1), (19.0, 6.0), (22.3, 6.1), (24.6, 6.0), (27, 5.9), (28, 5.9), (13.4, 5.0), (28.7, 5.1)): s.box(.1, .42, .5, m * (4.99 if k > 7 else 3.2), Y(k), h - .25, 'black')
            for k in (34.0, 35.0):
                for h in (5.0, 5.6): s.cyl(.32, .32, (m * 4.95, Y(k), h), (m * 5.06, Y(k), h), 'black', 10)
        s.box(.12, 1.0, 1.9, m * 4.97, Y(21.2), 4.3, 'dark'); ladder(s, (m * 5.25, Y(23), 4.3), (m * 5.15, Y(23), 7.1))
        for k in (17.5, 40):
            with s.at(m * 6.4, Y(k), 4.3): boat(s, 5.0, 'grey')
        for k in (23.5, 30.2):
            with s.at(m * 6.6, Y(k), 4.3): raft(s)
        # engine rooms: the bulge below the propellers, louvres, exhausts
        s.box(.5, 8.4, .75, m * 5.25, Y(34.9), 6.3, 'grey', 'wall', floor=True); s.box(.1, 4.6, .9, m * 4.98, Y(41.5), 5.2, 'dark')
        s.cyl(.5, .5, (m * 3.2, Y(43.4), 7.6), (m * 3.2, Y(45.0), 7.7), 'dark', 12); s.mark('funnel', m * 3.2, Y(45.2), 7.8)
        for k, f, q in ((37.2, 1, 37.5), (32.5, -1, 32.2)):                                                            # the propellers face each other
            s.prism([(m * 4.0 - .5, Y(k + 1.0)), (m * 4.0 + .5, Y(k + 1.0)), (m * 4.0 + .5, Y(k - 1.0)), (m * 4.0 - .5, Y(k - 1.0))], [(m * 4.0 - .32, Y(k + .8)), (m * 4.0 + .32, Y(k + .8)), (m * 4.0 + .32, Y(k - .8)), (m * 4.0 - .32, Y(k - .8))], 7.1, 10.1, 'grey')
            for a, b, r0, r1 in ((-2.0, -1.2, .12, .5), (-1.2, .6, .5, .66), (.6, 1.7, .66, .42)): s.cyl(r0, r1, (m * 4.0, Y(q) + a * f, 10.6), (m * 4.0, Y(q) + b * f, 10.6), 'grey', 14)
            with s.at(m * 4.0, Y(q) + 1.7 * f, 10.6): propeller(s, 2.85, f)
        # fins with their rudders
        F = lambda a0, b0, a1, b1, t0=.28, t1=.16: ([(m * 3.5 - t0, Y(b0)), (m * 3.5 + t0, Y(b0)), (m * 3.5 + t0, Y(a0)), (m * 3.5 - t0, Y(a0))], [(m * 3.5 - t1, Y(b1)), (m * 3.5 + t1, Y(b1)), (m * 3.5 + t1, Y(a1)), (m * 3.5 - t1, Y(a1))])
        s.prism(*F(41.5, 43.6, 44.3, 45.7), 7.1, 15.2, 'grey', 'wall'); s.prism(*F(43.8, 46.3, 45.8, 47.2, .2, .12), 7.6, 15.2, 'grey', 'wall')
        for h in (9, 11.5, 14): s.box(.5, .3, .18, m * 3.5, Y(43.7 + (h - 7.1) * .25), h, 'dark')
        with s.at(m * 2.5, Y(5.0), 7.1): drum(s, .95, .9, .5); s.at(0, 0, .5); ak230(s); s.__exit__()
        antenna(s, (m * 2.6, Y(26.2), 8.3), 6); antenna(s, (m * 2.4, Y(13.2), 9.1), 6.5); antenna(s, (m * 1.6, Y(10.6), 9.1), 6.5)
    # low roof over the hold, aft; the deckhouse and wheelhouse forward
    s.prism([(-3.1, Y(43.4)), (3.1, Y(43.4)), (3.1, Y(20.1)), (-3.1, Y(20.1))], [(-2.7, Y(43.0)), (2.7, Y(43.0)), (2.7, Y(20.9)), (-2.7, Y(20.9))], 7.08, 8.35, 'grey', 'wall', 'deck')
    if s.d:
        for k in (24, 28): s.cyl(.95, .95, (0, Y(k), 8.33), (0, Y(k), 8.7), 'grey', 16); s.cyl(.8, .8, (0, Y(k), 8.7), (0, Y(k), 8.72), 'black', 14)
    s.house(6.2, Y(18.2), Y(10.9), 7.08, 9.1, slope=.04); s.house(6.6, Y(11.1), Y(5.9), 7.08, 9.1, cut=1.3, windows=.8, wrap=4, slope=.06, front=.15); s.house(3.4, Y(17.6), Y(14.2), 9.1, 10.05)
    with s.at(0, Y(16.9), 10.1): muffcob(s)
    s.lattice(1.9, 1.3, 9.0, 12.3, 0, Y(19.2), 3, .09, lean=-.2); s.box(1.9, 1.9, 2.0, 0, Y(19.2), 7.1, 'grey'); s.box(1.9, 3.8, .22, 0, Y(19.8), 12.3, 'grey', floor=True); s.cyl(.14, .1, (0, Y(21.2), 12.5), (0, Y(21.2), 16.2), 'grey', 8); spar(s, Y(21.2), 14.4, 1.4, .6)
    with s.at(0, Y(18.4), 12.5): s.cyl(.14, .14, (0, 0, 0), (0, 0, .6), 'grey', 8); s.at(0, 0, .6); navscanner(s, 2.3); s.__exit__()
    s.cyl(.12, .12, (0, Y(20.2), 12.5), (0, Y(20.2), 14.4), 'white', 8); s.cyl(.5, .5, (0, Y(8), 9.1), (0, Y(8), 9.9), 'grey', 12)
    # bow doors and stern ramp
    if s.d: s.bar((0, Y(.12), 7.0), (0, Y(2.45), 4.3), .05, 'dark'); s.bar((0, Y(2.45), 4.3), (0, Y(4.3), 1.0), .05, 'dark')
    s.box(4.4, .2, 2.5, 0, Y(45.3), 4.3, 'steel', 'wall')
    if s.d:
        for m in M: s.text('615', 1.5, lambda y, zz: 4.93 + (zz - 4.25) * .07, Y(25.4), 4.6, m)
    for k, h in ((35, 9), (14, 10)): s.mark('fire', 0, Y(k), h)
