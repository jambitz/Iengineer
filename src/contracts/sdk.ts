/**
 * Raw iRacing SDK enum values decoded by the application.
 *
 * They live here instead of being imported from `@irsdk-node/types` so that
 * `engine` can stay free of SDK imports (only `telemetry` may import the SDK).
 * Values are copied from `@irsdk-node/types`'s `dist/types/defines.d.ts`
 * (`TrackLocation`, `GlobalFlags`, `CarLeftRight`); check that file before changing them.
 */

/** `GlobalFlags.Caution`: the global caution flag is active. */
export const SESSION_FLAGS_CAUTION = 16384;

/** `GlobalFlags.CautionWaving`: the caution flag is being waved. */
export const SESSION_FLAGS_CAUTION_WAVING = 32768;

/** `GlobalFlags.Yellow`: the global yellow flag is active. */
export const SESSION_FLAGS_YELLOW = 8;

/** `GlobalFlags.YellowWaving`: the yellow flag is being waved. */
export const SESSION_FLAGS_YELLOW_WAVING = 256;

/** `GlobalFlags.Blue`: the global blue flag is active. */
export const SESSION_FLAGS_BLUE = 32;

/** `GlobalFlags.Checkered`: the race has reached the checkered flag. */
export const SESSION_FLAGS_CHECKERED = 1;

/** `GlobalFlags.White`: the race is on its final lap. */
export const SESSION_FLAGS_WHITE = 2;

/** `CarLeftRight.Off`: spotter state is inactive. */
export const CAR_LEFT_RIGHT_OFF = 0;

/** `CarLeftRight.Clear`: no car is alongside. */
export const CAR_LEFT_RIGHT_CLEAR = 1;

/** `CarLeftRight.CarLeft`: a car is to the driver's left. */
export const CAR_LEFT_RIGHT_LEFT = 2;

/** `CarLeftRight.CarRight`: a car is to the driver's right. */
export const CAR_LEFT_RIGHT_RIGHT = 3;

/** `CarLeftRight.CarLeftRight`: cars are on both sides. */
export const CAR_LEFT_RIGHT_BOTH_SIDES = 4;

/** `CarLeftRight.Cars2Left`: two cars are to the driver's left. */
export const CAR_LEFT_RIGHT_TWO_LEFT = 5;

/** `CarLeftRight.Cars2Right`: two cars are to the driver's right. */
export const CAR_LEFT_RIGHT_TWO_RIGHT = 6;

/** `TrackLocation.NotInWorld`: the car is not on the track (for example, being reset). */
export const TRACK_LOCATION_NOT_IN_WORLD = -1;

/** `TrackLocation.OnTrack`. */
export const TRACK_LOCATION_ON_TRACK = 3;

/** `TrackLocation.OffTrack`. */
export const TRACK_LOCATION_OFF_TRACK = 0;
