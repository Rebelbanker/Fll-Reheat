// Public surface of the simulation core. Nothing in src/sim may import the DOM or three.js
// (tests/architecture.test.ts enforces this), so the same code can run in a browser, in Node tests,
// and later on a multiplayer server.
export * from './vec';
export * from './attitude';
export * from './atmosphere';
export * from './tables';
export * from './aircraft';
export * from './aero';
export * from './engine';
export * from './thermal';
export * from './structure';
export * from './gear';
export * from './controls';
export * from './world';
export * from './sim';
export * from './scenario';
export * from './demoPilot';
export * from './clouds';
export * from './weather';
export * from './signatures';
export * from './weapons';
export * from './countermeasures';
export * from './sensors/lineOfSight';
export * from './sensors/transmission';
export * from './sensors/seeker';
export * from './sensors/observe';
export * from './battle/rng';
export * from './battle/battlespace';
export * from './battle/sensorCheck';
export * from './combat/damage';
export * from './combat/missileFlight';
export * from './combat/targetFlight';
export * from './combat/engagement';
