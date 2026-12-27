/**
 * Raw iRacing SDK enum values the engine decodes.
 *
 * They live here instead of being imported from `@irsdk-node/types` so that
 * `engine` can stay free of SDK imports (only `telemetry` may import the SDK).
 * Values are copied from `@irsdk-node/types`'s `dist/types/defines.d.ts`
 * (`TrackLocation`, `GlobalFlags`); check that file before changing them.
 */

/** `GlobalFlags.Caution`: the global caution flag is active. */
export const SESSION_FLAGS_CAUTION = 16384;

/** `GlobalFlags.Checkered`: the race has reached the checkered flag. */
export const SESSION_FLAGS_CHECKERED = 1;

/** `GlobalFlags.White`: the race is on its final lap. */
export const SESSION_FLAGS_WHITE = 2;

/** `TrackLocation.NotInWorld`: the car is not on the track (for example, being reset). */
export const TRACK_LOCATION_NOT_IN_WORLD = -1;

/** `TrackLocation.OnTrack`. */
export const TRACK_LOCATION_ON_TRACK = 3;
