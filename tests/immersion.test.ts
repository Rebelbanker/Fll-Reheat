import { describe, expect, it } from 'vitest';
import { groundContent } from '../src/data/ground';
import { newCampaign, resolveCampaignTurn } from '../src/campaign/engine';
import { makeDetailedGroundMesh } from '../src/render/models/groundMeshes';
import { RadioChatterDirector } from '../src/sim';
import {
  classifyCallsignChannel, isRafFlightCallsign, polishRadioSpeech, resolveCallsignNationality, voiceTrafficLabel,
} from '../src/ui/crewComms';

describe('Immersion Suite — ATC, Tactical Radio Chatter, Voice Filter, Rotating Radars & Pilot Roster', () => {
  it('1. Generates Keflavik Tower departure/approach/landing ATC and ambient NATO chatter (holding chatter during combat)', () => {
    const rc = new RadioChatterDirector();
    const baseInput = {
      timeS: 4,
      playerCallsign: 'Vulcan 1',
      playerPos: { x: 0, y: 0, z: 40 },
      playerSpeedMs: 25,
      playerThrottle: 0.85,
      playerWeightOnWheels: true,
      playerCrashed: false,
      hasBeenAirborne: false,
      inCombat: false,
      hostilitiesOpen: true,
      weatherLabel: 'Fair',
      windFromDeg: 280,
      windKt: 14,
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: 0, y: 0, runwayId: '29' },
      friendlyAirfields: [{ id: 'BIKF', name: 'Keflavik', x: 0, y: 0 }],
      friendlyCallsigns: ['REACH 41', 'EAGLE 1', 'TRIDENT 4', 'LIGHTNING 1'],
    };

    // Takeoff roll -> Tower departure clearance (category: 'atc')
    rc.step(baseInput);
    const dep = rc.drainCallouts();
    expect(dep.length).toBe(1);
    expect(dep[0]!.callsign).toBe('BIKF TWR');
    expect(dep[0]!.category).toBe('atc');
    expect(dep[0]!.text).toContain('cleared for takeoff');

    // In hot combat at t = 65 s -> ambient chatter held back!
    rc.step({ ...baseInput, timeS: 65, playerWeightOnWheels: false, hasBeenAirborne: true, playerPos: { x: 120_000, y: 0, z: 1000 }, inCombat: true });
    expect(rc.drainCallouts().length).toBe(0);

    // Clear of combat at t = 70 s -> ambient NATO GIUK chatter plays (category: 'chatter')
    rc.step({ ...baseInput, timeS: 70, playerWeightOnWheels: false, hasBeenAirborne: true, playerPos: { x: 120_000, y: 0, z: 1000 }, inCombat: false });
    const amb = rc.drainCallouts();
    expect(amb.length).toBe(1);
    expect(amb[0]!.category).toBe('chatter');

    // Returning inside 15 NM of Keflavik (heading inbound!) -> Approach clearance (category: 'atc')
    rc.step({ ...baseInput, timeS: 90, playerWeightOnWheels: false, hasBeenAirborne: true, playerPos: { x: 24_000, y: 0, z: 900 }, playerVel: { x: -180, y: 0, z: 0 }, inCombat: false });
    const app = rc.drainCallouts();
    expect(app.some((c) => c.callsign === 'BIKF APP' && c.category === 'atc')).toBe(true);

    // Live NATO SAM engagement callouts (category: 'tactical')
    rc.notifyNatoSamLaunch(100, 'MIM-23B Improved HAWK');
    rc.notifyNatoSamHit('MIM-23B Improved HAWK', 'BACKFIRE 1 (Tu-22M3)');
    const samCalls = rc.drainCallouts();
    expect(samCalls.length).toBe(2);
    expect(samCalls[0]!.callsign).toBe('KEFLAVIK SAM');
    expect(samCalls[0]!.category).toBe('tactical');
    expect(samCalls[1]!.text).toContain('Splash one');
  });

  it('2. Exposes clear Voice Traffic Filter labels (All / Essential Only / Muted)', () => {
    expect(voiceTrafficLabel('all')).toContain('ALL');
    expect(voiceTrafficLabel('essential')).toContain('ESSENTIAL');
    expect(voiceTrafficLabel('muted')).toContain('MUTED');
  });

  it('3. Tracks persistent RAF Squadron Pilot Roster, sortie counts, kills & DFC/DSO decorations across campaign turns', () => {
    const c1 = newCampaign('normal', 1986);
    expect(c1.squadron.roster).toBeDefined();
    expect(c1.squadron.roster!.length).toBe(6);
    expect(c1.squadron.roster![0]!.isPlayer).toBe(true);

    // Turn 1 recon -> Turn 2 hot
    const c2 = resolveCampaignTurn(c1, {
      missionId: 't1-recon',
      kind: 'RECON',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    expect(c2.squadron.roster![0]!.sorties).toBe(1);
    expect(c2.squadron.roster![1]!.sorties).toBe(1);

    // Turn 2 anti-ship strike: sink 3 Soviet ships + 1 air kill -> earns DFC & DSO!
    const desoShips = c2.taskForces.find((tf) => tf.role === 'amphibious')!.ships.slice(0, 3).map((s) => s.uid);
    const c3 = resolveCampaignTurn(c2, {
      missionId: 't2-ashm',
      kind: 'ANTI-SHIP',
      destroyedUids: desoShips,
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 1,
      destroyedAirIds: ['yak-38'],
    });
    const lead = c3.squadron.roster![0]!;
    expect(lead.sorties).toBe(2);
    expect(lead.navalKills).toBe(3);
    expect(lead.airKills).toBe(1);
    expect(lead.medals).toContain('DFC');
    expect(lead.medals).toContain('DSO');
  });

  it('4. Tags NATO I-HAWK and Soviet EWR/SAM ground radar meshes with live rotating dish animation metadata', () => {
    const types = groundContent().types;
    for (const id of ['ihawk-radar', 'ewr-bar-lock', 'ewr-spoon-rest', 'sa-8-telar']) {
      const t = types.find((x) => x.id === id)!;
      expect(t).toBeDefined();
      const mesh = makeDetailedGroundMesh(t)!;
      expect(mesh).not.toBeNull();
      const hasRotor = mesh.children.some((ch) => typeof ch.userData.spinRadS === 'number' && ch.userData.spinRadS > 0);
      expect(hasRotor).toBe(true);
    }
  });

  it('5. Classifies 4 radio channels (ICS / Flight / AWACS / ATC), RAF accents, natural TTS speech & outbound ATC guard', () => {
    expect(classifyCallsignChannel('WSO')).toBe('ics');
    expect(classifyCallsignChannel('VULCAN 2')).toBe('flight');
    expect(classifyCallsignChannel('BANSHEE 1')).toBe('flight');
    expect(classifyCallsignChannel('SWORD 1')).toBe('flight');
    expect(classifyCallsignChannel('MAGIC 01')).toBe('awacs');
    expect(classifyCallsignChannel('LOKI')).toBe('awacs');
    expect(classifyCallsignChannel('BIKF TWR')).toBe('atc');

    expect(isRafFlightCallsign('BANSHEE 1')).toBe(true);
    expect(isRafFlightCallsign('SWORD 1')).toBe(true);
    expect(isRafFlightCallsign('VULCAN 2')).toBe(true);
    expect(isRafFlightCallsign('EAGLE 1')).toBe(false);

    // Exact nationality & BCP-47 locale matching across 1986 NATO coalition forces
    expect(resolveCallsignNationality('WSO', 'en-GB')).toEqual({ nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' });
    expect(resolveCallsignNationality('RIO', 'en-US')).toEqual({ nationality: 'us-nato', lang: 'en-US', serviceTag: 'USN' });
    expect(resolveCallsignNationality('BANSHEE 1', 'en-GB')).toEqual({ nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' });
    expect(resolveCallsignNationality('SWORD 1', 'en-GB')).toEqual({ nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' });
    expect(resolveCallsignNationality('MAGIC 01', 'en-GB')).toEqual({ nationality: 'us-nato', lang: 'en-US', serviceTag: 'USAF' });
    expect(resolveCallsignNationality('LOKI', 'en-GB')).toEqual({ nationality: 'us-nato', lang: 'en-US', serviceTag: 'USAF' });
    expect(resolveCallsignNationality('BIKF TWR', 'en-GB')).toEqual({ nationality: 'us-nato', lang: 'en-US', serviceTag: 'USN' });
    expect(resolveCallsignNationality('BIRK TWR', 'en-GB')).toEqual({ nationality: 'iceland-atc', lang: 'en-IE', serviceTag: 'ISL' });
    expect(resolveCallsignNationality('KEFLAVIK SAM', 'en-GB', 'Rapier missile away!')).toEqual({ nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' });
    expect(resolveCallsignNationality('KEFLAVIK SAM', 'en-GB', 'MIM-23B I-HAWK engaging!')).toEqual({ nationality: 'us-nato', lang: 'en-US', serviceTag: 'US' });

    const polished = polishRadioSpeech('BANSHEE 1, MAGNUM on SA-10 at 14 NM — SEAD TOT open, MiG-29 & Su-27S RTB BIKF');
    expect(polished).toContain('S A ten');
    expect(polished).toContain('14 miles');
    expect(polished).toContain('seed');
    expect(polished).toContain('time on target');
    expect(polished).toContain('Mig twenty-nine');
    expect(polished).toContain('Flanker');
    expect(polished).toContain('return to base Keflavik');

    // Climbing OUTBOUND away from Reykjavik (BIRK) must NEVER trigger Approach clearance or hardcode "Keflavik Tower"!
    const rc = new RadioChatterDirector();
    rc.step({
      timeS: 5, playerCallsign: 'Devil 1', playerPos: { x: 35_000, y: 15_000, z: 20 }, playerVel: { x: 25, y: 0, z: 0 },
      playerSpeedMs: 25, playerThrottle: 0.9, playerWeightOnWheels: true, playerCrashed: false, hasBeenAirborne: false,
      inCombat: false, hostilitiesOpen: true, weatherLabel: 'Fair', windFromDeg: 280, windKt: 14,
      homeAirfield: { id: 'BIRK', name: 'Reykjavik', x: 35_000, y: 15_000, runwayId: '01' },
      friendlyAirfields: [{ id: 'BIRK', name: 'Reykjavik', x: 35_000, y: 15_000 }],
      friendlyCallsigns: ['DEVIL 1'],
    });
    const twr = rc.drainCallouts();
    expect(twr[0]!.spoken).toContain('Reykjavik Tower');
    expect(twr[0]!.spoken).not.toContain('Keflavik Tower');

    // Outbound climb 12 NM east of BIRK heading EAST (+x, moving AWAY) -> zero approach clearance & zero own-callsign chatter!
    rc.step({
      timeS: 60, playerCallsign: 'Devil 1', playerPos: { x: 57_000, y: 15_000, z: 2500 }, playerVel: { x: 240, y: 0, z: 10 },
      playerSpeedMs: 240, playerThrottle: 0.9, playerWeightOnWheels: false, playerCrashed: false, hasBeenAirborne: true,
      inCombat: false, hostilitiesOpen: true, weatherLabel: 'Fair', windFromDeg: 280, windKt: 14,
      homeAirfield: { id: 'BIRK', name: 'Reykjavik', x: 35_000, y: 15_000, runwayId: '01' },
      friendlyAirfields: [{ id: 'BIRK', name: 'Reykjavik', x: 35_000, y: 15_000 }],
      friendlyCallsigns: ['DEVIL 1'],
    });
    expect(rc.drainCallouts()).toHaveLength(0);
  });
});
