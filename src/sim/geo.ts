// Latitude and longitude against the theatre's flat map. The world tiles use an azimuthal-equidistant projection centred on the home
// airfield, so distances and bearings from there are true; this is the same projection on a round Earth, good to about 0.3 percent.

const R = 6_371_000;
const RAD = Math.PI / 180;

export interface GeoOrigin {
  lat: number;
  lon: number;
}

/** Theatre metres (east, north) of a place on the globe. */
export function latLonToXY(o: GeoOrigin, lat: number, lon: number): { x: number; y: number } {
  const p0 = o.lat * RAD;
  const p = lat * RAD;
  const dl = (lon - o.lon) * RAD;
  const cosC = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(dl);
  const c = Math.acos(Math.max(-1, Math.min(1, cosC)));
  const k = c < 1e-9 ? 1 : c / Math.sin(c);
  return { x: R * k * Math.cos(p) * Math.sin(dl), y: R * k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(dl)) };
}

/** The place on the globe of theatre metres (east, north). */
export function xyToLatLon(o: GeoOrigin, x: number, y: number): { lat: number; lon: number } {
  const rho = Math.hypot(x, y);
  if (rho < 1e-6) return { lat: o.lat, lon: o.lon };
  const c = rho / R;
  const p0 = o.lat * RAD;
  const lat = Math.asin(Math.cos(c) * Math.sin(p0) + (y * Math.sin(c) * Math.cos(p0)) / rho);
  const lon = o.lon * RAD + Math.atan2(x * Math.sin(c), rho * Math.cos(p0) * Math.cos(c) - y * Math.sin(p0) * Math.sin(c));
  return { lat: lat / RAD, lon: (((lon / RAD + 180) % 360) + 360) % 360 - 180 };
}
