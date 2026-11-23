import { ShaderChunk } from 'three';

// Ground haze: a layer of thicker air near the sea and the ground.
//
// The scene's fog is one even density, so looking down from altitude and looking along the ground showed the same clarity. Real haze lies low: dust,
// salt and damp collect in the lowest few hundred metres, so from the cockpit the far ground and sea turn milky and pale towards the horizon while
// the sky overhead and a ridge poking up out of the layer stay crisp, and an aircraft climbing out of it sees the world sharpen.
//
// It is done in the shared fog code, so every thing the fog already touches (terrain, sea, trees, buildings, roads, the runway lights) gets it
// with no change to its own shader. The fog's density (squared, as in FogExp2) is multiplied by (1 + A * m), where m is the average, along the ray from
// the camera to the point, of exp(-height / H): 1 at sea level, 0.37 at a height of H, nothing high up. That average has a closed form, so each pixel
// costs one exp or two. The layer's thickness follows the scene fog's own density, so weather that thickens the fog (rain, cloud) thickens it too.

/** Scale height of the layer, metres: the haze density falls to 1/e of its sea-level value at this height. */
export const HAZE_SCALE_M = 320;
/** How much the fog's density squared is multiplied by at sea level, over the fog's own (1 + A). */
export const HAZE_STRENGTH = 2.2;

/** The average of exp(-h / scale) for a straight ray from height `hc` to height `hp` (metres above sea level; below the sea counts as at it). */
export function hazeMean(hc: number, hp: number, scaleM = HAZE_SCALE_M): number {
  const k = 1 / scaleM;
  const a = Math.max(hc, 0);
  const b = Math.max(hp, 0);
  const d = (b - a) * k;
  if (Math.abs(d) < 0.01) return Math.exp(-0.5 * (a + b) * k);
  return (Math.exp(-a * k) - Math.exp(-b * k)) / d;
}

/** How much the fog's density squared is multiplied by along that ray (1 = no extra haze). */
export function hazeFactor(hc: number, hp: number, strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): number {
  return 1 + strength * hazeMean(hc, hp, scaleM);
}

/** Fog amount (0..1) of the scene fog with the layer: FogExp2's law with its density squared scaled by `hazeFactor`. */
export function hazyFog(density: number, depthM: number, hc: number, hp: number, strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): number {
  return 1 - Math.exp(-density * density * depthM * depthM * hazeFactor(hc, hp, strength, scaleM));
}

const PARS_VERTEX = (): string => /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying float vFogY;
#endif
`;

const VERTEX = (): string => /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	// Height of this point in the world: the camera's, plus the up part of the view-space step to the point (the view matrix's second column).
	vFogY = cameraPosition.y + dot( viewMatrix[ 1 ].xyz, mvPosition.xyz );
#endif
`;

const PARS_FRAGMENT = (strength: number, scaleM: number): string => /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying float vFogY;
	#define SF2_GROUND_HAZE
	#define SF2_HAZE_A ${strength.toFixed(3)}
	// Average of exp(-h / scale) along the ray from the camera (height hc) to a point (height hp).
	float sf2HazeMean( float hc, float hp ) {
		const float k = ${(1 / scaleM).toFixed(6)};
		float a = max( hc, 0.0 );
		float b = max( hp, 0.0 );
		float d = ( b - a ) * k;
		if ( abs( d ) < 0.01 ) return exp( -0.5 * ( a + b ) * k );
		return ( exp( -a * k ) - exp( -b * k ) ) / d;
	}
	float sf2HazeFactor() { return 1.0 + SF2_HAZE_A * sf2HazeMean( cameraPosition.y, vFogY ); }
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;

const FRAGMENT = (): string => /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth * sf2HazeFactor() );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	#endif
	// Height-stratified aerial perspective: mountain ridges & upper air scatter cooler Rayleigh blue, low valleys pool warmer silver sea-mist.
	float altBlue = smoothstep( 120.0, 1100.0, max( vFogY, 0.0 ) ) * smoothstep( 3000.0, 26000.0, vFogDepth );
	vec3 aerialCol = mix( fogColor, fogColor * vec3( 0.86, 0.94, 1.11 ), altBlue * 0.65 );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, aerialCol, fogFactor );
#endif
`;

let original: { pv: string; v: string; pf: string; f: string } | null = null;

/**
 * Replace three's fog code with the hazy version. Call once, before anything is drawn (programs already compiled keep the old fog). Pass
 * `strength` 0 to leave the fog as it was. Returns whether the layer is on.
 */
export function installGroundHaze(strength = HAZE_STRENGTH, scaleM = HAZE_SCALE_M): boolean {
  const chunks = ShaderChunk as unknown as Record<string, string>;
  if (!original) original = { pv: chunks.fog_pars_vertex!, v: chunks.fog_vertex!, pf: chunks.fog_pars_fragment!, f: chunks.fog_fragment! };
  if (!(strength > 0) || !Number.isFinite(strength)) {
    chunks.fog_pars_vertex = original.pv;
    chunks.fog_vertex = original.v;
    chunks.fog_pars_fragment = original.pf;
    chunks.fog_fragment = original.f;
    return false;
  }
  chunks.fog_pars_vertex = PARS_VERTEX();
  chunks.fog_vertex = VERTEX();
  chunks.fog_pars_fragment = PARS_FRAGMENT(strength, scaleM);
  chunks.fog_fragment = FRAGMENT();
  return true;
}

/** The GLSL that gives the layer's extra factor on a fog density squared, for shaders with their own fog sums (it needs the fog chunks above to be in the shader). */
export const HAZE_GLSL_FACTOR = 'sf2HazeFactor()';
