// The words of tsr2manual.html, chapter by chapter. Plain and short: this is a game that is easy to fly, not a study simulator.
// Numbers here are the game's own; the file each one lives in is named beside it, so it can be checked when that file changes.

const K = (k) => `<kbd>${k}</kbd>`;
/** One system: what it is for, how to use it, what happens by itself. */
const sys = (id, title, lead, rows) => `<section class="sys" id="${id}"><h3>${title}</h3><p>${lead}</p><dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl></section>`;

export const PREFACE = () => `<header><p class="kick">Aircrew manual</p><h1>TSR-2 GR.4</h1>
<p class="lead">A 1986 strike aircraft that never was: the TSR-2 as it might have become, updated together with the F-15E. You fly. Your navigator, in the seat behind, looks after almost everything else.</p>
<div class="quick"><h2>Off the ground in one minute</h2><ol>
<li>You start on the runway, engines running, flaps set, parking brake on.</li>
<li>Press ${K('8')} for full power with reheat. The brake lets go by itself. Keep straight with ${K(',')} and ${K('.')}.</li>
<li>At 140 knots hold ${K('\u2193')}. She lifts off at about 160 knots, 600 metres down the runway.</li>
<li>Press ${K('G')} for wheels up, then ${K('V')} for flaps up.</li>
<li>Press ${K('9')} to come out of reheat, and ${K('A')} to let the autopilot fly the route.</li>
<li>To come back, press ${K('/')} and fly at the circle. ${K('H')} shows the keys at any time.</li></ol></div></header>`;

export const CHAPTERS = [
  { id: 'rules', title: 'Three things to know', html: `
<ul class="plain"><li><b>Nothing breaks by itself.</b> No switch in the wrong place can hurt you, nor can pulling hard or flying too fast. Only the enemy, or the ground, damages the aircraft.</li>
<li><b>The navigator is on your side.</b> He drops chaff and flares, works the jammer, stops fuel leaks, fights fires, brings back displays and switches on the ice protection. You can always do it yourself first.</li>
<li><b>Every switch can be clicked.</b> A click does the same as the key. Many switches are only for show: they move, click and tell you their name, and do nothing more. The drawings in this manual number the ones that work.</li></ul>` },

  { id: 'war', title: 'The war goes on', html: `
<p>The campaign has one clock and it never waits for you. A flight of 50 minutes costs the war 50 minutes. The clock stops only when you pause it or close the game.</p>
<h3>Between flights</h3>
<ul class="plain"><li><b>Run and Fast</b> let the clock go. It stops by itself for big news.</li>
<li><b>Skip to next mission</b> takes you to the next moment you can fly, or to the next new job.</li>
<li><b>Your jet needs two hours</b> after a landing. <b>Take another jet</b> gets you up after 45 minutes, with a more tired crew. <b>Sleep 6 h</b> is what helps against that.</li>
<li><b>Missions come and go.</b> One appears when something has been seen and is gone when the chance has passed.</li></ul>
<h3>In the air</h3>
<ul class="plain"><li><b>Listen to the radio.</b> MAGIC 01 and LOKI tell you what happens elsewhere, as far as NATO can know it. It is all true.</li>
<li><b>Troops may call for help.</b> Press ${K('W')} to steer to them, or fly on. Saying no costs nothing.</li>
<li><b>The home runway can be hit.</b> Then your steering leads to the nearest NATO field. Land there.</li>
<li><b>It gets dark at night.</b> Flights leave at the true hour. Soviet columns crawl with their lights on.</li></ul>` },

  { id: 'flying', title: 'A flight from start to finish', html: `
<p>On the first flight of the campaign the navigator talks you through all of this, from the take-off to the parachute. A card on the left says what to do next and a yellow ring marks the switch. Turn it off on the card, or on and off in the ${K('H')} menu.</p>
<h3>Speeds to remember</h3>
<table class="facts"><tbody>
<tr><th scope="row">Pull back for take-off</th><td>140 kt</td></tr><tr><th scope="row">Leaves the ground</th><td>about 160 kt</td></tr>
<tr><th scope="row">Flaps up before</th><td>230 kt</td></tr><tr><th scope="row">Terrain following works above</th><td>250 kt</td></tr>
<tr><th scope="row">Good speed at low level</th><td>450 to 600 kt</td></tr><tr><th scope="row">Fastest</th><td>900 kt, or Mach 2.35 high up</td></tr>
<tr><th scope="row">On the approach</th><td>140 kt light, 150 kt with bombs, nose about 6 degrees up, wheels down, flaps LAND. Airbrakes are not needed; with them out the engines work harder and blow more air over the flaps, which adds lift</td></tr><tr><th scope="row">Brake parachute below</th><td>200 kt, on the runway</td></tr>
</tbody></table>
<h3>Low level</h3>
<p>This is what the TSR-2 is for. Get above 250 knots with wheels and flaps up, press ${K('K')} and she follows the ground by herself. You steer left and right. ${K('Shift+K')} changes the height, ${K('Shift+L')} how hard she pulls. Low means a radar cannot see far: watch the circles on the map shrink as you go down.</p>
<h3>Coming home and landing</h3>
<ol><li>Press ${K('/')}. A circle appears on the head-up display. Put the flight path marker (the small aircraft symbol) in it, or press ${K('A')} and the autopilot does so.</li>
<li>Eight miles out the steering changes to the runway by itself: the circle now leads you down the 3 degree slope.</li>
<li>Below 230 knots: ${K('G')} for wheels, ${K('F')} until the flaps say LAND. Hold 140 to 150 knots. ${K('Shift+U')} holds the speed for you. With the wheels down your seat goes up a little, so you see the runway over the nose.</li>
<li>At 200 ft the autopilot says "Your landing" and lets go. Keep the marker on the start of the runway, bring the power to idle (${K('0')}) just before you touch, and hold her there.</li>
<li>On the ground: ${K('B')} for the brakes and ${K('Shift+Space')} for the parachute. ${K('P')} when you have stopped.</li></ol>` },

  { id: 'cockpit', title: 'The cockpit', html: (p) => `
<p>Drag the mouse to look round, turn the wheel to zoom, double-click to look ahead again. Rest the mouse on anything to read its name. ${p.counts()}.</p>
${p.overview()}
<p class="hint">In the drawings, <span class="dot">1</span> marks a control that works. Controls without a number are for show. For knobs, click the right half to turn right and the left half to turn left; knobs that work a system step to the next position with each click.</p>
${p.panels()}` },

  { id: 'displays', title: 'Head-up display and screens', html: (p) => `
<div id="hud"><h3>Head-up display</h3>
<ul class="plain"><li><b>Flight path marker</b>, the small circle with wings: where the aircraft is really going. Put it on something and you will fly there.</li>
<li><b>Left box</b>: speed in knots, with Mach, g and angle of attack under it. <b>Right box</b>: height in feet, with height above the ground (R) over it and climb rate under it.</li>
<li><b>Bottom left</b>: mode and throttle. <b>Bottom right</b>: next waypoint, bearing and miles.</li>
<li><b>Tunnel of boxes</b> (${K('J')}): fly through them to the runway.</li>
<li><b>Left side, under the speed</b>: what is damaged, worst first. The top line flashes.</li>
<li><b>Middle, above the W mark</b>: STALL, TOO SLOW, GEAR, OVERSPEED and SHOOT.</li>
<li><b>Big X and PULL UP</b>: pull now.</li></ul>
<p>Too much on it? Turn the DECLUT knob. ${K('F3')} brings it closer.</p></div>
${p.shot('home', 'Steering home. HOME BIKF and the miles stand under the heading scale. The circle, or the arrow at the edge, shows where to point the flight path marker.')}
<h3>The three screens</h3>
<p>The buttons round each screen are live; the words beside them say what they do.</p>
<table class="facts"><tbody>
<tr><th scope="row">ADI</th><td>Big horizon with speed and height</td></tr><tr><th scope="row">TFR</th><td>The ground ahead, seen from the side, and the path terrain following will take</td></tr>
<tr><th scope="row">HSI</th><td>Compass, way to the beacon, time to go, wind</td></tr><tr><th scope="row">ENG</th><td>Engines and fuel</td></tr>
<tr><th scope="row">MAP</th><td>Moving map: a chart projected from film, with route, runways and threat circles. RNG sets 10 to 160 miles</td></tr><tr><th scope="row">RDR</th><td>Radar. MOD changes the mode, RNG the range, LCK locks</td></tr>
<tr><th scope="row">FLIR</th><td>The navigator's camera on the target</td></tr><tr><th scope="row">FUEL</th><td>Fuel in each tank, and how far it takes you</td></tr>
</tbody></table>
<p>AUTO on the left screen lets it change its page with the mode you are in. Press it again for MAN and it stays where you put it.</p>` },

  { id: 'systems', title: 'The systems', html: (p) => [
    sys('s-ap', 'Autopilot', 'Four holds. Use them one at a time, or press one key for the usual pair.', [
      ['Everyday use', `${K('A')} follows the route and holds the height. With steering home on, it flies you home instead. ${K('A')} again switches it all off.`],
      ['One at a time', `The HDG, ALT, MACH and TRK buttons on the left console: heading, height, speed, route. ${K('Shift+U')} is the speed button. ${K('Shift+A')} only keeps the wings level.`],
      ['Turn', 'The HDG SET knob on the main panel turns the held heading 10 degrees at a time.'],
      ['Letting go', 'Move the stick and heading and height let go. Move the throttle and the speed lets go. The head-up display says what is still on, such as AP NAV/ALT/SPD.'],
      ['Works', 'in the air, above 100 ft.']]),
    sys('s-tfr', 'Terrain following', 'Flies the aircraft up and down over the ground at the height you set, day, night or in cloud. You steer and work the throttle.', [
      ['Switch on', `${K('K')}, or the TFR switch. STBY means it waits: get above 250 knots with wheels and flaps up.`],
      ['Height', `${K('Shift+K')}: 100, 200, 500 or 1,000 ft.`],
      ['Ride', `${K('Shift+L')}: soft is comfortable, hard stays closest to the hills.`],
      ['Switch off', `${K('K')} again, or move the stick up or down.`],
      ['FLY UP', 'The ground ahead is too steep. She pulls by herself. Help her.']]),
    sys('s-assist', 'Stability assist', 'The flight computer between your stick and the controls. It is on, and best left on.', [
      ['What it does', 'Trims for you: let go and she keeps the climb and the bank you left her in, and holds height in turns up to about 60 degrees. She never levels herself. Stops you pulling into a stall, limits the g to 6.6 (5 with a heavy load) and eases the throttles back at 900 knots. If you hold more than about 5 g for a few seconds, your sight greys out until you ease off. LIM on the head-up display means it is holding the power back.'],
      ['Off', `${K('U')}. You then move the controls directly. She can stall, and nothing limits the speed. Flying too fast still does no damage.`]]),
    sys('s-home', 'Way home', 'Leads you to the home airfield, and then down to the runway.', [
      ['Use', `${K('/')} goes round: home, runway, off. Or press TCN (home) or ILS (runway) on the up-front controller.`],
      ['Home', 'takes you to a point 8 miles out, lined up with the runway end that needs the least turning. There it changes to the runway by itself.'],
      ['Runway', 'leads you down the centre line at 3 degrees.'],
      ['With the autopilot', `${K('A')} flies either of them. It gives you the aircraft back at 200 ft.`]])
      + p.shot('runway', 'Steering to the runway, with the tunnel. Keep the flight path marker in the circle all the way down.'),
    sys('s-land', 'Wheels, parachute, lamp', 'What you need on the runway.', [
      ['Wheels', `${K('G')}, the lever on the left console, or the three green lights. The voice says "Landing gear" when you are low and slow without them.`],
      ['Parachute', `${K('Shift+Space')}, or the CHUTE switch. It opens on the runway only, below 200 knots, and shortens your landing run by about a quarter. It falls off below 15 knots, or when you press again. There is one.`],
      ['Lamp', 'The LAMP switch: off, taxi, landing. It shines only while the wheels are down.'],
      ['Wheels will not come down', `The hydraulics are hit. Press ${K('G')}, then ${K('G')} again: that pulls the emergency handle on the left wall. After that the wheels stay down.`]]),
    sys('s-ice', 'Ice', 'Ice grows on the wings in cold cloud when you fly slowly. It makes the aircraft heavier, slower to climb and quicker to stall.', [
      ['Normally', 'the navigator switches the protection on when ice starts, and off when it has gone.'],
      ['Yourself', `${K('Shift+I')}, or the ANTI-ICE switch on the right console. Switch it off in ice and he leaves it off.`],
      ['Best cure', 'Speed. Air rubbing on the wings warms them: at a few hundred knots ice melts or never forms. Do not fly slowly through cold cloud.'],
      ['Cost', 'About 2 per cent of your thrust while it is on.']]),
    sys('s-def', 'Self-defence', 'The navigator does all of this unless you tell him not to.', [
      ['Radar warning', 'The round screen on the left lower panel shows who has you on radar. Up is ahead. A tone and MISSILE on the warning panel mean one is on its way.'],
      ['Chaff and flares', `${K('C')} for chaff, against radar. ${K('X')} for flares, against heat. The PROGRAM knob sets 1 to 4 for each press. You carry 60 and 30. Come out of reheat before you use flares.`],
      ['CMDS switch', 'AUTO: the navigator drops them for you. MAN: only you do.'],
      ['Jammer', `OFF, SBY or JAM. In SBY, where it starts, he switches it on when a radar locks on. ${K('Z')} switches it by hand. It is built in, so you always have it. It hides you from missile, gun and fighter radars, best when they are ahead or behind and half as well from the side. Old missiles like the SA-6 suffer most, the SA-10 and SA-11 least. Long-range search radars do not notice it. A Sky Shadow pod adds power.`],
      ['Flare jettison', 'The guarded FLR JETT switch throws out six flares at once.'],
      ['Threat circles', 'On the map, a red circle round each known missile site shows how far it can reach you <i>at the height you fly now</i>. Its line is thick, and the inside tinted, once you are in it. Ships and moving launchers appear once your radar warning has heard them.']])
      + p.shot('threats', 'Threat circles on the centre screen. Go lower and they shrink.'),
    sys('s-light', 'Lights', 'For night flying.', [
      ['Green cockpit', `${K('Shift+G')}. Easier on the eyes at night.`],
      ['Dimmers', 'PANEL, CONSOLE, FLOOD and WARN on the right console. HUD BRT, beside the up-front controller, for the head-up display.'],
      ['Night vision', `${K('Shift+F')} draws a heat picture of the ground on the head-up display.`],
      ['Outside', `${K('N')}: navigation lights off, flashing or steady. Every flight starts with them off.`]])
      + p.shot('night', 'The cockpit at night.'),
    sys('s-fire', 'Fire bottles', 'Two bottles. One press puts out every fire on board and uses one.', [
      ['Use', `${K('Shift+H')}, or the red button on the left strip.`],
      ['If you wait', 'the navigator reminds you after 5 seconds and fires a bottle after 12.']]),
  ].join('') },

  { id: 'weapons', title: 'Weapons', html: (p) => `
<p>You choose what the aircraft carries before the flight. MASTER ARM (${K('M')}) must say ARMED; it starts that way.</p>
<h3>Bombs, the simple way</h3>
<ol><li>${K('\\')} picks the bomb, ${K('E')} the target. A box marks it on the head-up display.</li><li>${K(']')} sets how many bombs go with one press.</li>
<li>Fly at the box. The bomb sight, a circle at the end of a line, shows where a bomb would land if you let go now.</li><li>When the sight touches the target, press ${K('Enter')}. The bay doors open and shut by themselves.</li></ol>
<p>${K('Shift+D')} sets the fuze: instant for vehicles and buildings, delay for runways, bunkers and bridges.</p>
<h3 id="s-runway">Shutting a runway</h3>
<p>A runway is shut while no clear strip long enough is left on it. Engineers then mend it.</p>
<ol><li><b>Paveways</b>, the safer way: hit it near the middle from height. Shut for about 5 hours.</li>
<li><b>JP233</b>, the longer-lasting way, 8 to 12 hours: take the Runway Attack load and pick the runway with ${K('E')}. Line up along it 8 km out, below 300 feet, press ${K('Enter')} and hold straight. It releases by itself.</li>
<li>Make one pass and go home. The first one surprises the guns, the second does not.</li></ol>
<h3 id="s-toss">Toss bombing</h3>
<p>Throw the bombs from kilometres away and never fly over the target.</p>
<ol><li>Pick a bomb and a target, then press ${K('Shift+Enter')}, or the TOSS switch.</li><li>Fly level at the target, low and fast. PULL IN counts down the seconds. TURN LEFT or RIGHT lines you up.</li>
<li>At PULL, pull up firmly, about 4 g. The bombs let go by themselves when RELEASE IN reaches zero.</li><li>Roll over and leave. Toss switches itself off; press it again for the next target.</li></ol>
<p>It works for free-falling bombs. Laser-guided bombs and missiles do not need it.</p>
${p.shot('toss', 'Toss bombing: the countdown to the pull-up.')}
<h3>Missiles and guided weapons</h3>
<ul class="plain"><li><b>Aircraft</b>: ${K('Backspace')} picks a missile, ${K('T')} the target. Fire with ${K('Enter')} at SHOOT.</li>
<li><b>Laser-guided bombs</b>: the navigator holds the laser on the target. Drop, then turn away gently so his camera can still see it.</li>
<li><b>Maverick, Sea Eagle, ALARM</b>: pick with ${K('\\')}, pick a target, and fire when the head-up display shows a lock.</li></ul>
<p><b>Unidentified ships</b> on the radar are trawlers and coasters. The navigator never picks one for you. Fly within 5 miles, or point the camera pod at it, and he reads its name. A mission in which you sink one does not count as a success.</p>
<h3>Getting rid of weapons</h3>
<table class="facts"><tbody><tr><th scope="row">Everything on the pylons</th><td>${K('Shift+J')}, or CLEAR STORES on the right strip. Air-to-air missiles stay.</td></tr>
<tr><th scope="row">One pylon</th><td>Turn the PYLON knob on the right console to it, then press SEL JETT. The other pylons keep theirs.</td></tr></tbody></table>` },

  { id: 'navigator', title: 'Your navigator', html: `
<p>He talks to you as WSO. He does these by himself:</p>
<table class="facts"><thead><tr><th>When</th><th>He</th></tr></thead><tbody>
<tr><td>A radar locks on</td><td>switches the jammer on (switch at SBY)</td></tr><tr><td>A missile is launched</td><td>calls which way to break, drops chaff and flares (switch at AUTO)</td></tr>
<tr><td>Ice starts to form</td><td>switches the ice protection on, and off again later</td></tr><tr><td>A fuel tank is holed</td><td>shuts it off, in about 15 seconds</td></tr>
<tr><td>A screen goes dark</td><td>brings it back, in about 20 seconds, if it can be saved</td></tr><tr><td>A fire burns for 12 seconds</td><td>uses a bottle</td></tr>
<tr><td>You drop a laser-guided bomb</td><td>holds the laser on the target</td></tr><tr><td>You release from the bay</td><td>opens and shuts the doors</td></tr></tbody></table>
<h3>What he tells you</h3>
<p>The order comes first, then the reason. When he says nothing, there is nothing you need to do.</p>
<table class="facts"><thead><tr><th>He says</th><th>It means</th></tr></thead><tbody>
<tr><td>"Come right, heading 085, 480 knots, up to 15,000 feet. 46 miles, 6 minutes"</td><td>The next leg of the route you planned in the briefing. The speed is what your speed display should show. On a strike it brings you over the target on time.</td></tr>
<tr><td>"We're 30 seconds late. Push it up to 510 knots"</td><td>Change speed to be over the target on time.</td></tr>
<tr><td>"One minute, next turn right 30 degrees"</td><td>A corner of your route is near. At "turn now" he sets the next point himself. ${K('W')} picks another point if you want to go a different way.</td></tr>
<tr><td>"SA-6 ahead, 20 miles. Come right 30 degrees"</td><td>A known missile site is on your way, and this turn goes round it.</td></tr>
<tr><td>"SA-6 locked on. Get low"</td><td>A missile radar follows you. Low, or behind a hill, it loses you.</td></tr>
<tr><td>"Spike"</td><td>A fighter's radar is locked on to you.</td></tr>
<tr><td>"Put it on the beam"</td><td>A missile is still far off. Turn until it comes from the side.</td></tr>
<tr><td>"Break left!"</td><td>Turn as hard as you can, now.</td></tr>
<tr><td>"We're clean"</td><td>Nobody is locked on to you any more.</td></tr>
<tr><td>"One minute"</td><td>One minute to the target. He checks the master arm.</td></tr>
<tr><td>"Contrail, 2 o'clock high, 40 miles"</td><td>He sees the white trail of an enemy aircraft, long before the aircraft itself. Your wingman calls them too, and what any NATO crew sees goes on your map. Enemy pilots use trails the same way.</td></tr>
<tr><td>"We're leaving a trail. Go below 24,000 feet to lose it"</td><td>Your own trail shows the enemy where you are. The weather briefing gives the heights where trails form.</td></tr>
<tr><td>"Bingo fuel"</td><td>Go home now. He works it out from the distance home and what is in the tanks.</td></tr></tbody></table>
<p>Only one voice speaks at a time. A missile warning cuts everybody else off, a call that comes too late is dropped, and other people's radio traffic is heard only when it is quiet.</p>
<p>He also counts the chaff and flares, says when the last weapon has gone and looks at the three green gear lights before you land.</p>
<h3 id="s-menu">Giving orders: the command menu</h3>
<p>${K('Tab')}, then a number for who, then a number for what. So ${K('Tab')} ${K('1')} ${K('1')} sends your wingman at your target. ${K('0')} goes back and ${K('Tab')} closes it. You can click the lines too. On a stick, push the thumb hat up or down to pick a line, right to choose it and left to go back.</p>
<table class="facts"><tbody><tr><th scope="row">1 Wingman</th><td>Attack my target, cover me, rejoin, fly the route and attack, go home.</td></tr>
<tr><th scope="row">2 Navigator</th><td>Say heading and speed, next ground target, nearest missile site, lock the nearest fighter, what the radar looks for, report systems.</td></tr>
<tr><th scope="row">3 Radar controller</th><td>Nearest enemy, the whole picture, who is my target, the way home, stop routine calls.</td></tr>
<tr><th scope="row">4 Tower</th><td>Request landing, wind and runway.</td></tr>
<tr><th scope="row">5 Radio silence</th><td>On or off.</td></tr><tr><th scope="row">6 Voices</th><td>All, essential only, or off.</td></tr></tbody></table>
<h3 id="s-silence">Radio silence</h3>
<p>Once the war has started, strike and reconnaissance flights go out in radio silence. You hear your navigator, and nobody else unless a fighter comes for you, one of ours is hit or lost, or troops ask you for help. You can still call anyone and get an answer. When you are off the target your wingman checks in once, and the radio comes back when you are clear of the enemy or near home. ${K('Tab')} ${K('5')} switches it by hand.</p>
<p>${K('Shift+C')} points him at what you are looking at. ${K('Shift+N')} skips the quiet part of a flight: on the way out you come back about 40 nautical miles or more from the target, outside the reach of the missiles there, at 200 ft with terrain following on.</p>` },

  { id: 'damage', title: 'When you are hit', html: (p) => `
<p>Look at the warning panel, right of the main panel. Listen to the navigator. Most things can be lived with.</p>
${p.shot('damage', 'After a very bad hit: every screen and the head-up display are dark. The standby dials still work, and the warning panel says what is wrong.')}
<table class="facts dmg"><thead><tr><th>What you see</th><th>What it means</th><th>What to do</th></tr></thead><tbody>
<tr><td><b class="r">FIRE</b></td><td>Something is burning. It gets worse.</td><td>${K('Shift+H')} at once.</td></tr>
<tr><td><b class="r">L ENGINE, R ENGINE</b></td><td>That engine is weak or stopped.</td><td>Fly on the other one. Drop your stores if you cannot hold height: ${K('Shift+J')}.</td></tr>
<tr><td><b class="a">FUEL LEAK</b></td><td>A tank is holed.</td><td>The navigator shuts it off. If the tank is gone he can only slow it: go home.</td></tr>
<tr><td><b class="a">HYD 1, HYD 2</b></td><td>Hydraulic pressure lost. The controls answer slowly.</td><td>Fly gently, make wide turns.</td></tr>
<tr><td><b class="r">GEAR JAM</b></td><td>The wheels will not move.</td><td>For landing: ${K('G')}, then ${K('G')} again.</td></tr>
<tr><td><b class="a">DISPLAY</b></td><td>One or more screens are dark: the right one first, then the left, then the centre.</td><td>Wait 20 seconds. The standby dials always work.</td></tr>
<tr><td><b class="a">CONTROLS</b></td><td>Part of the wings or tail is damaged.</td><td>Stay away from hard turns. Land a little faster.</td></tr></tbody></table>
<p>If she cannot be saved, eject: ${K('Shift+Esc')} or ${K('Shift+X')}.</p>` },

  { id: 'warnings', title: 'Warnings', html: `
<h3>The warning panel</h3>
<p>Top row: act now. Middle rows: what is broken. Bottom row: what is switched on.</p>
<div class="cwp" role="img" aria-label="The 15 lights of the warning panel">
${[['FIRE', 'r'], ['RWR LOCK', 'r'], ['TFR OFF', 'a'], ['L ENGINE', 'r'], ['R ENGINE', 'r'], ['LOW FUEL', 'a'], ['HYD 1', 'a'], ['HYD 2', 'a'], ['GEAR JAM', 'r'], ['DISPLAY', 'a'], ['CONTROLS', 'a'], ['ICE PROT', 'g'], ['BAY OPEN', 'a'], ['MSTR ARM', 'a'], ['BLC ON', 'g']].map(([t, c]) => `<span class="${c}">${t}</span>`).join('')}</div>
<ul class="plain"><li><b>RWR LOCK</b> becomes <b>MISSILE</b>, flashing, when one is launched at you.</li><li><b>TFR OFF</b>: you are below 1,500 ft and flying by hand. It becomes <b>FLY UP</b> when terrain following wants you to climb.</li>
<li><b>LOW FUEL</b> below 2,200 kg, red below 900 kg. It says <b>FUEL LEAK</b> while you are losing fuel.</li><li><b>ICE PROT</b>, green: the ice protection is on. It turns to <b>ICE</b>, amber then red, when ice has built up.</li><li><b>BLC ON</b>: air is blown over the flaps, so they lift more.</li></ul>
<h3>The voice</h3>
<table class="facts"><tbody><tr><th scope="row">"Pull up, pull up"</th><td>The ground is about five seconds away.</td></tr><tr><th scope="row">"Missile, missile"</th><td>One is coming. Turn hard, chaff and flares.</td></tr>
<tr><th scope="row">"Fire, left engine"</th><td>Or right. ${K('Shift+H')}.</td></tr><tr><th scope="row">"Low height"</th><td>Below 150 ft and going down, wheels up. Silent while terrain following flies.</td></tr>
<tr><th scope="row">"Landing gear"</th><td>Low and slow without wheels.</td></tr><tr><th scope="row">"Fuel low"</th><td>Below 1,500 kg.</td></tr></tbody></table>` },

  { id: 'keys', title: 'Keys', html: (p) => `
<p>${K('H')} shows this list in the game, too.</p>${p.keyboard()}
<p class="hint">On a Mac, the F keys need ${K('fn')} unless you switch on "Use F1, F2, etc. keys as standard function keys" in System Settings. ${K('1')} to ${K('6')} do the same as the most useful ones.</p>
<div class="lists">${p.keyList()}</div>` },
  { id: 'joystick', title: 'Joystick and limits', html: `
<p>Plug it in and press any button on it. Most sticks and game controllers fly the aircraft at once. If something moves the wrong way, or the throttle works the rudder, set it up:</p>
<ol><li>Press ${K('H')} and choose the Joystick tab. The game is paused and the stick's buttons do nothing while you are there.</li>
<li>Choose "Set up step by step" and move each lever as asked. A stick without a twist grip or pedals: choose Skip for the rudder.</li>
<li>Press a button on the stick. Its line lights up; pick what it should do.</li></ol>
<p>Dead zone is how far the stick can move before anything happens: raise it if the aircraft wanders with your hand off the stick. "Soft around the centre" makes small movements gentler. The thumb hat looks around. Your choices are remembered in this browser.</p>
<h3 id="s-hotasx">Thrustmaster T.Flight HOTAS X</h3>
<p>The game knows this one and sets it up by itself. Put the small switch on the base to PC before you plug it in, and leave the stick and throttle in the middle while you do. Press the HOME button until its light is red: the rocker on the throttle then works the rudder, as twisting the stick does.</p>
<table class="list"><thead><tr><th>Button</th><th>Does</th><th>With button 10 held</th></tr></thead><tbody><tr><td>1 (trigger)</td><td>Gun</td><td>Gun</td></tr><tr><td>2</td><td>Drop or fire the chosen weapon</td><td>Same</td></tr><tr><td>3</td><td>Next ground target</td><td>Attack mode (master mode)</td></tr><tr><td>4</td><td>Next air target</td><td>Ask the navigator</td></tr><tr><td>5</td><td>Next air-to-ground weapon</td><td>Next air-to-air weapon</td></tr><tr><td>6</td><td>Landing gear</td><td>Parking brake</td></tr><tr><td>7</td><td>Flaps up a step</td><td>Head-up display night picture</td></tr><tr><td>8</td><td>Flaps down a step</td><td>Brake parachute</td></tr><tr><td>9</td><td>Flare and chaff</td><td>Put out a fire</td></tr><tr><td>10</td><td>Airbrakes, on letting go</td><td>Hold this for the second set</td></tr><tr><td>11 (SE)</td><td>Cockpit view</td><td>Keep the target in sight</td></tr><tr><td>12 (ST)</td><td>Pause</td><td>Command menu</td></tr></tbody></table>
<h3 id="s-limits">How hard you can pull</h3>
<p>The aircraft starts to shake as you near the stall. A little shaking is fine; heavy shaking means ease off. Ice on the wings brings it on earlier.</p>
<p>On the keyboard the flight computer is guarded: pull and roll as you like, she will not spin. On a joystick you get the full envelope: a little more pull, but if you roll or use the rudder while pulling hard, the nose slices sideways and she spins. A straight pull only makes her sink.</p>
<p><b>If she spins, let go of the stick.</b> The nose drops and the spin stops; then level the wings and pull out gently. Allow 5,000 ft, more when heavy. You can choose either computer for either kind of control at the top of the Joystick tab.</p>
<p class="hint">The throttle lever takes over when you move it. Until then the keys set the power.</p>` },
];
