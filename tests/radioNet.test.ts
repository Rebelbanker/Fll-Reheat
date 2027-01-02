import { expect, it } from 'vitest';
import { RadioNet, RadioSilence, heardInSilence, type WsoCallout } from '../src/sim';

it('lets one voice speak at a time, cuts in for a missile, drops what comes too late and repeats nothing', () => {
  const net = new RadioNet();
  const call = (callsign: string, text: string, more: Partial<WsoCallout> = {}): WsoCallout => ({ callsign, text, spoken: text, priority: 'normal', ...more });
  const plan: Array<[number, WsoCallout]> = [
    [20, call('SWORD 1', 'Tally Foxhound, diving to bounce!')],
    [21, call('WSO', 'Come right, heading 120, 480 knots. 40 miles, 5 minutes.', { prompt: true })],
    [22, call('SWORD 2', 'Fox Two, Sidewinder away on Foxhound!')],
    [23, call('WSO', "Sea Eagle's ready, Kirov, 40 miles.")],
    [24, call('WSO', 'Break left! Missile, 9 o\'clock, 4 miles.', { priority: 'urgent' })],
    [40, call('WSO', "Sea Eagle's ready, Kirov, 38 miles.")],
    [50, call('WSO', "Sea Eagle's ready, Kirov, 36 miles.")],
  ];
  const heard: string[] = [];
  for (let t = 0; t < 70; t += 0.05) {
    while (plan.length > 0 && plan[0]![0] <= t) net.call(plan.shift()![1], t);
    const c = net.next(t, false, () => 5);
    if (c) heard.push(`${Math.round(t)} ${c.text.slice(0, 10)}`);
  }
  expect(heard).toEqual(['20 Tally Foxh', '21 Come right', '24 Break left', '29 Sea Eagle\'']);
});

it('keeps the radio silent on the way to the target and opens it again behind the enemy', () => {
  const silence = new RadioSilence();
  silence.start(true);
  const events: string[] = [];
  for (let t = 0; t < 400; t++) {
    const ev = silence.step({ timeS: t, underWay: t > 5, done: false, weaponsLeft: t > 100 ? 0 : 2, threat: t > 90 && t < 130, targetM: Math.abs(t - 100) * 300, homeM: 90_000 });
    if (ev) events.push(`${t} ${ev}`);
  }
  expect(events).toEqual(['6 begin', '138 check-in', '234 open']);
  const from = (callsign: string, more: Partial<WsoCallout> = {}): boolean => heardInSilence({ callsign, text: '', spoken: '', priority: 'urgent', ...more });
  expect([from('WSO'), from('VULCAN 2'), from('MAGIC 01'), from('MAGIC 01', { breaksSilence: true }), from('VULCAN 2', { asked: true })]).toEqual([true, false, false, true, true]);
});
