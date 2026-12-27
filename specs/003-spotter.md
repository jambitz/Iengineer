# Spec 003: Spotter

## Goal
Timely, correct radio calls with fixed rules and pre-generated audio. No LLM, no network.

## Scope
In: side-by-side calls, flags, last lap and laps remaining, gap and fuel updates, mandatory repair, priority queue, radio filter, playback.
Out: push-to-talk, LLM, coaching, pit strategy, locating damage by car part.

## Before implementing
Check the installed `@irsdk-node/types` definitions for `CarLeftRight` and `GlobalFlags` in `node_modules/@irsdk-node/types/dist/types/defines.d.ts`, and telemetry variable names in `node_modules/@irsdk-node/types/dist/types/telemetry.gen.d.ts`. Add missing data to the contract and recorder first. Run playback tests on Windows with the sim running.

## Design
- Follow the current repo layout. Rules are pure: `(frame, engineState) -> Call[]`.
- `Call`: `id`, `priority`, `phraseIds`, `createdAt`, `isStillValid(state)`.
- `voice` owns the queue and playback behind an `AudioOutput` interface.

## Calls
| Priority | Call | Rule |
|---|---|---|
| 1 (interrupts) | car left, car right, three wide, two cars left/right | on change of `CarLeftRight` |
| 1 | clear | only after a side call, stable for 250 ms |
| 2 | yellow, blue, white, checkered | once per flag activation |
| 2 | mandatory repair, box | once per activation |
| 3 | last lap, laps remaining | at the line; say "about" if estimated |
| 4 | gap ahead/behind, catch estimate, fuel | after each lap, spoken on the next straight |
| 4 | battle ahead/behind | once when the engine reports an adjacent same-class battle (absolute gap <= 1.0 s) |
| 4 | fuel low | once when fuel laps left < race laps remaining + 0.5 |

Phase 3 reports gaps per lap only; sector reporting is deferred. Engine values must be known before speaking. Prefix estimated or explicitly low-confidence values with "about"; never infer missing values. Report fractional gaps, catches, and fuel laps to the nearest tenth using number clips.

`CarLeftRight` values map as follows: `CarLeft` (2), `CarRight` (3), both sides / three-wide (4), two cars left (5), and two cars right (6). Speak on transitions into these values, including the first observed side value. `Clear` (1) is debounced for 250 ms after a side call; `Off` (0) and null are unknown, not clear. For flags, a yellow activation is the combined active state of `Yellow`, `YellowWaving`, `Caution`, or `CautionWaving`, preventing duplicate yellow calls when those bits overlap. Blue, white, and checkered use their corresponding `GlobalFlags` bits. Null flags do not create an edge; reset activation tracking on session changes.

For a known `Race` session, suppress a blue activation while the player's lap is unknown or at most 1: iRacing reports lap 0 before the start and lap 1 for the opening lap. Track the suppressed activation normally, so it is not deferred into lap 2; a later blue call requires the bit to deactivate and rise again.

## Behavior
- The first side call is immediate; only `clear` is debounced.
- Validate calls both when enqueued and before playback. The queue holds at most 32 calls; on overflow, discard the lowest-priority queued call. Priority 1 interrupts active lower-priority playback; priority 4 expires after 5 s.
- Silent when off track in garage, on pit road (except repair) or disconnected.
- Unknown engine values are never spoken. Low confidence is phrased as tentative.
- "Straight" means absolute steering angle <= 0.10 rad and throttle >= 0.80 continuously for 1 s. The spotter rules expose these thresholds as configuration.

## Audio
- English. Phrases are listed in one file; `pnpm voices` generates them with Gemini Live (`gemini-3.8-live`, voice `Kore`) into `assets/voice-gemini/` and verifies each clip's transcription before accepting it. Approved WAVs are copied to `assets/voice/`. Generation happens offline before driving; playback must not use the network or load a model.
- Numbers are composed from clips; check that joins sound natural.
- Radio filtering is selectable: `light` uses a 300-3000 Hz band-pass, `medium` narrows it to 400-2800 Hz, and `heavy` uses a 500-2500 Hz band-pass with cascaded biquads, strong compression and saturation. Heavy mode adds a low-level static bed only during an open transmission; it stops before the closing clip.
- `pnpm voices` writes unfiltered phrase and click WAVs. At startup, apply the selected filter once to each phrase and configured beep clip, then resample to the selected output format and apply a 5 ms fade-in/out to avoid boundary pops. `IENGINEER_RADIO_INTENSITY` controls the filter blend from 0 (bypass) to 1 (full effect).
- Radio beeps are configurable for both opening and closing: `none` (default), `single` (short high tone), `double` (two tones), or `squelch` (noise burst without a tone). `IENGINEER_RADIO_BEEP` selects the spotter preset; `none` removes the clips entirely, without adding replacement silence or delay. Priority-1 calls omit the opening clip and begin immediately; other priorities include it.
- Clips are loaded at startup; resample them to the selected device's preferred rate and duplicate mono to stereo there, not during playback. No new process or disk access per call.
- `AudioOutput` abstracts playback. The selected backend is `audify@1.10.1`/RtAudio: one persistent PCM16 stream at the selected device's preferred sample rate and up to two output channels. Request 10 ms frames and use the frame size negotiated by RtAudio for exact PCM writes. Submit clip chunks without JS-timer pacing, then wait for the clip duration to preserve playback sequencing. Audify 1.10.1 does not expose RtAudio callback underflow status to JavaScript, so report underruns as unavailable rather than infer a count. An interrupt clears queued audio and stops feeding the lower-priority call; it does not stop, close, or reopen the native stream. The stream is closed after playback shuts down.
- Audify's `write` queues PCM frames; queue submission is not audible onset. Timing events must distinguish write submission from measured audio onset.
- Audify's release provides N-API prebuilds for Windows x64 and macOS x64/arm64. Node 24.24 supports N-API 10. The install script falls back to a CMake source build if no compatible prebuild is available.
- `IENGINEER_AUDIO_DEVICE_ID` selects an Audify output device by the ID shown by `pnpm radio-test --list-devices`; omit it or set `-1` to use the system default.

## CLI
`pnpm spotter` (live) and `pnpm spotter --replay <file>` use the same call rules. Replay is maximum-speed and log-only by default. `pnpm spotter --replay <file> --audio` replays at real-time speed and plays calls through the configured audio output; pending calls drain before audio closes. Log each call with session number/time, call and priority, and the triggering input (`CarLeftRight` previous/current value or `SessionFlags` previous/current mask and activated bit). A clear log records the last observed side value as its previous value.
`pnpm radio-test` lists output devices and their supported/preferred sample rates, requires raw assets generated by `pnpm voices`, plays a priority-4 gap message, then interrupts it with a priority-1 car-left call and prints timing events. `--filter light|medium|heavy` selects the radio filter (default `medium`); `--beep none|single|double|squelch` selects the opening and closing beeps (default `none`). For example, `pnpm radio-test --filter heavy --beep double`. `--only car-left` or `--only gap-update` plays one call without interruption; `--delay <ms>` sets the delay before the priority-1 call (default 2000 ms). Use `--list-devices` to list devices without playback.

## Acceptance criteria
- [ ] Each row of the table has tests, including priority and interruption.
- [ ] Every generated call log includes session time and the input transition or EngineState values that triggered it.
- [ ] Phase-3 metrics are spoken only after a straight has held for 1 s; unknown values are never spoken.
- [ ] A race-opening blue activation is suppressed and does not defer into a later lap; later blue activations are announced.
- [ ] Clear logs report the side state that preceded clear.
- [ ] Replaying a recording twice gives the same calls.
- [ ] No flicker: alternating input within 250 ms never produces repeated `clear`.
- [ ] p95 from frame to audio start under 200 ms on Windows; report how it was measured.
- [ ] 20 minute race against AI: no wrong side calls, no crash, no noticeable FPS drop.

## Fixture coverage
`fixtures/ff1600-race.jsonl.gz` contains Clear/CarLeft/CarRight transitions, Blue only on lap 1, and White and Checkered activations. `fixtures/ff1600-race-full.jsonl.gz` contains Clear/CarLeft/CarRight transitions and Blue only on lap 1; its Blue bit is active from 32.083 to 33.817 s while the player is P1. The full recording has 301 null `SessionFlags` frames after its previous known mask and before that first Blue sample. With opening-lap suppression, neither recording validates a later, actionable Blue call. Neither fixture contains Yellow, `Off`, three-wide, or two-cars-left/right values; the full recording also lacks White and Checkered. Use synthetic frames to test missing cases.

## Decisions
1. The iRacing spotter is not kept for damage details; disable it once this spotter is validated. Damage is not located by car part.
2. Gap updates are given once per completed lap; sector reporting is deferred.
3. Pre-generated spotter clips use Gemini Live (`gemini-3.8-live`, voice `Kore`). `kokoro-js` has been removed (see spec 004).
4. Use `audify`/RtAudio for playback. `speaker` is the alternative if Windows compatibility or measured latency is unacceptable.

## Latency validation
Record monotonic timestamps with a call ID at frame receipt, call creation, enqueue, dequeue, and first output write. The first-write timestamp measures submission to Audify's RtAudio queue, not audible onset. On Windows, run the sim and capture output through WASAPI loopback; identify the generated radio-open click in the capture, align capture and frame clocks, and calculate frame-to-audible-click p95 over a race-length run. Report the measured p95 against the 200 ms criterion. This hardware measurement remains outstanding.
