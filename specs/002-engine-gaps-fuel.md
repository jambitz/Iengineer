# Spec 002: Engine - gaps, pace, catch estimate and fuel

## Goal
Turn frames into trustworthy numbers that the spotter and the engineer can report.

## Scope
In: gap to the car ahead and behind, battle state with adjacent cars, clean-lap pace, laps to catch or be caught, fuel per lap and laps of fuel left, pace-drop warning, fastest lap of each session, estimated laps remaining.
Out: side-by-side spotting, flags announcements, tire wear modelling, pit strategy, LLM, voice.

## Before implementing
Compare the current `Frame` and session contracts with the inputs below. Propose any additions (with the SDK variable and the type file that declares it) and extend the recorder first. Say whether existing recordings still work.

Inputs: session time, session type and flags, player car index, fuel liters, per-car lap, lap distance fraction, best lap time, driver name, session laps and time remaining, class, on pit road and track surface.

## API (`src/engine`, pure)
`createEngine(config)` returns `update(frame, session): EngineState`. State lives in the instance; the same input sequence gives the same output. No clock, I/O or SDK imports.

Every value is `{ status: "ok", value, sampleCount }` or `{ status: "unknown", reason }`.

## Definitions
**Progress**: `lap + lapDistFraction`. Guard against the lap counter and the fraction updating on different frames at the line.

**Order**: cars of the player's class sorted by progress. Do not rely on official position, which can lag during a lap. Ahead/behind means the adjacent car in this order.

**Gap (seconds)**: keep a bounded history of (progress, sessionTime) per car, and interpolate.
- Behind: now minus the time the player was at the rival's current progress.
- Ahead: now minus the time the rival was at the player's current progress.
- A difference of one lap or more is reported as `lapsApart` as well.

**Battle**: `battleAhead` and `battleBehind` are known booleans derived from the corresponding adjacent same-class gap when that gap is known. A battle is active at an absolute gap of 1.0 s or less; unknown gaps remain unknown.

**Clean lap**: complete, not the opening lap (lap 0), no pit road, no off-track, no caution, no reset or tow, and at most 107% of the median of that car's previous clean laps. Player incidents exclude the lap if the data is available. With no previous clean laps, the speed filter has no baseline and the otherwise-valid lap is accepted. A lap's clean decision is fixed when it completes; later laps do not reclassify it.

**Pace**: median of the last 5 clean laps; at least 3 required. Confidence is `low` with 3-4 samples and `normal` with 5.

**Closing rate (s/lap)**: chaser's opponent pace minus chaser's pace. Positive means closing.

**Laps to catch**: `gapSeconds / closingRate`. Both cars need at least 3 clean laps. Confidence is `low` when either car has 3-4 samples and `normal` when both have 5. If closing rate is below 0.1 s/lap, return `{ closing: false }`. If the result exceeds the laps remaining, flag `beforeFinish: false`; unknown laps remaining gives `beforeFinish: unknown`.

**Pace drop**: median pace only; recent laps are not weighted. Separately, compare the median of the first 5 clean laps of the stint with the median of the last 5. Needs 10 clean laps. If the latest is slower by 0.5 s or more, emit `paceDrop` with both medians, once per stint until it grows by another 0.5 s. Reset on pit stop. The cause is not measured: report it as possible tire wear, never as fact (traffic, track temperature or driving can also explain it).

**Fastest lap**: for practice, qualifying and race, the driver with the lowest valid best lap time, overall and in the player's class. Emit an event when the holder or time changes. Available in all three session types. Reset on session change.

**Laps remaining**: in lap-limited races use the session value. In timed races estimate from time remaining and the leader's clean-lap pace, counting the lap that finishes after time expires, and mark it `estimated: true`. If clean-lap pace is not yet available, use the leader's `CarIdxLastLapTime` only after the current lap index is at least 2, and mark that estimate low confidence. This ensures the opening lap (lap 0) is not used. Do not use `CarIdxBestLapTime` for this fallback because the SDK does not identify which lap produced that best time. Once the white flag is active, report 1; once checkered is active, report 0. Do not interpret the iRacing overtime timer reset as new race time. Print the session type/limits, reported lap/time remaining, flags, clean leader pace, and leader lap/last-lap inputs with each lap. If neither pace source is available, report unknown unless a white/checkered flag resolves the finish state.

**Fuel per lap**: median of the last 5 clean laps with no refuel; at least 2 required.
**Laps of fuel**: `fuelLiters / fuelLitersPerLap`, not rounded.

## Edge cases
First lap and race start; rival in pits or gone from the world; rival overtakes (change of target resets nothing in car histories); lapped cars; multiclass; player tow or reset; refuel; session change (clear all state); gap in frames or disconnect; practice and qualifying (order by progress is meaningless: return unknown for gaps and catch, but still report fastest lap).

## Acceptance criteria
- [ ] Synthetic test: constant speeds give gaps within 0.05 s of the exact value.
- [ ] Synthetic test: 3.0 s gap and 0.5 s/lap closing gives 6 laps.
- [ ] Synthetic test: 2.5 L/lap and 25 L gives 10.0 laps.
- [ ] Synthetic test: adjacent same-class gaps at or below 1.0 s report battle; wider or unknown gaps do not.
- [ ] Timed race with the white/checkered overtime timer reset never reports the reset duration as multiple race laps.
- [ ] When clean leader pace is unavailable, timed laps remaining uses the leader's last completed non-opening lap at low confidence; an opening-lap time alone is insufficient.
- [ ] Opening lap is excluded; pace and catch remain unknown before 3 clean laps and confidence is low at 3-4, normal at 5.
- [ ] The first otherwise-valid clean lap is accepted when there is no 107% baseline and is not retrospectively reclassified.
- [ ] Unknown catch reasons identify cars by number/name when available and refer to the player as `you`.
- [ ] Every edge case above has a test.
- [ ] Pace drop: a 0.6 s slowdown after 10 clean laps emits one warning; a 0.3 s one emits none.
- [ ] Fastest lap is reported with the right driver in practice, qualifying and race, and resets between them.
- [ ] Timed race: estimated laps remaining is within 1 lap of the actual result on a synthetic race.
- [ ] Replaying the same recording twice gives identical output.
- [ ] On a real race recording, gaps are within 0.3 s of the values noted from the in-sim relative display.
- [ ] Engine processes a frame in under 2 ms (p95).
- [ ] `pnpm engine <recording>` prints each completed lap's time and clean status, named adjacent-car gaps, catch estimates and rates in both directions, pace and confidence, fuel per lap and fuel laps left, race laps remaining with confidence when applicable and its inputs, and fastest lap. Unknown estimates include their reason; available sample counts are shown except for fastest lap.

## Decisions
1. Pace uses the median; pace drop is a separate warning.
2. No gaps in practice or qualifying; fastest lap is reported in every session.
3. Timed races estimate laps remaining.
