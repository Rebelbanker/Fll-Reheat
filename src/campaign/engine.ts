// Operation Northern Watch (March 1986) — Dynamic Iceland Invasion Campaign Engine facade.
// Decomposed into focused, single-responsibility modules while preserving 100% of existing public exports:
//   - types.ts        : Core campaign state types, interfaces, and Iceland theater constants
//   - oob.ts          : Initial OOBs, clock/weather helpers, accounting, airhead staging & amphibious offloads
//   - capZones.ts     : Western NATO airfield SAM belts & progressive Soviet CAP ring geometry
//   - missions.ts     : Dynamic tasking board generation & 3D campaign world target spawning
//   - turnResolver.ts : Turn-by-turn strategic resolution, attrition, ground advance & victory/defeat
//   - presets.ts      : Developer stage jump presets & localStorage persistence
//   - quickCombat.ts  : The never-saved "Quick Start with Combat" battlefield and its tasking

export * from './types';
export * from './state';
export * from './placement';
export * from './ato';
export * from './capZones';
export * from './missions';
export * from './packages';
export * from './forecast';
export * from './storyEvents';
export * from './turnResolver';
export * from './presets';
export * from './quickCombat';
