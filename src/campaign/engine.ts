// Operation Northern Watch (March 1986) — Dynamic Iceland Invasion Campaign Engine facade.
// Decomposed into focused, single-responsibility modules while preserving 100% of existing public exports:
//   - types.ts        : Core campaign state types, interfaces, and Iceland theater constants
//   - oob.ts          : Initial OOBs, clock helpers, accounting, airhead staging & amphibious offloads
//   - campaignWeather.ts : The moving lows and fronts on the campaign clock (from sim/synoptic.ts)
//   - capZones.ts     : Western NATO airfield SAM belts & progressive Soviet CAP ring geometry
//   - sovietReaction.ts : What the Soviets know of the TSR-2s, and how fleet and landing react
//   - missions.ts     : Dynamic tasking board generation & 3D campaign world target spawning
//   - warClock.ts     : The war clock: everything that happens outside the player's flight, in five-minute steps
//   - warMarch.ts     : Sieges, the march of both sides and the fighting between them
//   - warNews.ts      : What NATO hears of it, for the radio, the ops room and the debrief
//   - opsRoom.ts      : The clock between flights: run, skip, sleep, and when the jet is ready
//   - turnResolver.ts : Brings a flight home: losses, kills, the squadron's books and the debrief
//   - scars.ts        : Craters and wrecks that stay on the ground between flights
//   - intel.ts        : What NATO knows of the Soviet side: located batteries, rough counts, sightings kept between missions
//   - sortieResult.ts : Judges a sortie on its briefed target and writes the before-and-after lines of the debrief
//   - presets.ts      : Developer stage jump presets & localStorage persistence
//   - quickCombat.ts  : The never-saved "Quick Start with Combat" battlefield and its tasking

export * from './types';
export * from './state';
export * from './campaignWeather';
export * from './placement';
export * from './bridges';
export * from './scars';
export * from './supply';
export * from './samSites';
export * from './sovietReaction';
export * from './intel';
export * from './sortieResult';
export * from './ato';
export * from './airheadAircraft';
export * from './rampAircraft';
export * from './capZones';
export * from './missions';
export * from './packages';
export * from './forecast';
export * from './storyEvents';
export * from './northernWatchStory';
export * from './endings';
export * from './warClock';
export * from './warNews';
export * from './turnResolver';
export * from './opsRoom';
export * from './presets';
export * from './quickCombat';
export * from './osloTheater';
export * from './theaterPacks';
