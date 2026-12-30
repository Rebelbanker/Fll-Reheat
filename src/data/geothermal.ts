// Iceland's geothermal sites that throw up visible steam (Build C4b): the power stations and the big natural fields.
// Positions are the sites' own coordinates (Wikipedia and the stations' pages) put on the game's local plane (x east, y north, metres from
// Keflavik) with the same azimuthal-equidistant projection the world tiles use (tools/world/common.py), rounded to 10 m. The plumes are
// only for looking at: nothing in the simulation reads them.

export interface GeothermalSite {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Local plane, metres east and north of Keflavik. */
  x: number;
  y: number;
  /** `plant`: a power station (a few large, steady columns); `field`: natural vents and mud pots (low, ragged wisps). */
  kind: 'plant' | 'field';
  /** 0..1: how much steam the site gives (sets the puff rate and size). */
  strength: number;
  /** The steam comes from vents scattered this far (metres) around the point. */
  spreadM: number;
}

export const GEOTHERMAL_SITES: readonly GeothermalSite[] = [
  { id: 'svartsengi', name: 'Svartsengi power plant and Blue Lagoon', lat: 63.87889, lon: -22.43278, x: 8490, y: -11820, kind: 'plant', strength: 1.0, spreadM: 250 },
  { id: 'reykjanes', name: 'Reykjanes power plant', lat: 63.82639, lon: -22.68194, x: -3760, y: -17680, kind: 'plant', strength: 0.9, spreadM: 250 },
  { id: 'seltun', name: 'Seltún and Krýsuvík', lat: 63.895, lon: -22.05694, x: 26950, y: -9920, kind: 'field', strength: 0.55, spreadM: 250 },
  { id: 'hellisheidi', name: 'Hellisheiði power plant', lat: 64.03722, lon: -21.40083, x: 58870, y: 6380, kind: 'plant', strength: 1.0, spreadM: 900 },
  { id: 'nesjavellir', name: 'Nesjavellir power plant', lat: 64.10806, lon: -21.25639, x: 65760, y: 14420, kind: 'plant', strength: 0.9, spreadM: 700 },
  { id: 'hveragerdi', name: 'Hveragerði hot springs', lat: 64.0007, lon: -21.1894, x: 69290, y: 2520, kind: 'field', strength: 0.45, spreadM: 400 },
  { id: 'geysir', name: 'Geysir and Strokkur', lat: 64.3137, lon: -20.2995, x: 111550, y: 38660, kind: 'field', strength: 0.35, spreadM: 150 },
  { id: 'hveravellir', name: 'Hveravellir', lat: 64.8653, lon: -19.55667, x: 144510, y: 101600, kind: 'field', strength: 0.35, spreadM: 250 },
  { id: 'hverir', name: 'Hverir and Námafjall', lat: 65.641, lon: -16.811, x: 266460, y: 196800, kind: 'field', strength: 0.8, spreadM: 450 },
  { id: 'krafla', name: 'Krafla power plant', lat: 65.70389, lon: -16.77306, x: 267550, y: 203950, kind: 'plant', strength: 0.8, spreadM: 600 },
  { id: 'theistareykir', name: 'Þeistareykir power plant', lat: 65.89056, lon: -16.96306, x: 257000, y: 223900, kind: 'plant', strength: 0.7, spreadM: 500 },
];
