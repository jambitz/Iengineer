# Spec 004: Conversational radio

## Current direction (supersedes Kokoro, STT and TTS notes below)
- Engineer: `gemini-3.8-live` with tools replaces STT, the text LLM and Kokoro. Text-only `ask` stays until that path works.
- Spotter: local playback of clips pre-generated with `gemini-3.8-live`, voice `Kore` (the TTS free tier allows too few requests). No network while driving.
- Phases: (1) spotter clips, (2) engineer on replay, (3) push-to-talk and wheel binding, (4) live session.
- Phase 1: `pnpm voices [--limit n] [--only ids] [--delay-ms n]` writes `assets/voice-gemini/`. A clip is accepted only if its transcription matches the phrase. Verified clips are cached; quota errors stop the run and it resumes later. Approved WAVs have been copied to `assets/voice/` and `kokoro-js` (plus `--provider kokoro`) has been removed.
- Direction claims (closing or pulling away) stay as regression evals.


## Goal
Hold a button, ask the engineer, get a short, correct spoken answer while driving.

## Scope
In: push-to-talk, speech-to-text, LLM with tools, streaming speech (Gemini Live), shared radio queue, evals.
Out: corner coaching, pit strategy, wake word, proactive LLM messages.

## Flow
button -> microphone -> STT -> LLM + tools -> sentence by sentence TTS -> radio queue

## Phases (approve and verify each one)
1. **Text only**: `pnpm ask --replay <file> --at <session-seconds> [--session <number>] "question"` answers in text. No audio.
2. **Speech output**: stream the answer through the existing voice chain.
3. **Voice input**: keyboard push-to-talk and STT.
4. **Wheel button** and live session.

## Tools (read-only, values from EngineState)
`get_gaps`, `get_pace`, `get_catch_estimate`, `get_fuel`, `get_race_status` (laps remaining, position, fastest lap).
Each returns values with units, confidence and data age, or `unknown` with a reason.

## Rules
- The LLM never calculates or invents numbers. Unknown is said as unknown.
- English answers, at most two short sentences unless asked for detail.
- Spotter calls (priority 1) always interrupt the engineer; the interrupted answer is not replayed.
- A new button press cancels the current answer.
- The spotter keeps working if the network or the LLM fails; say "radio problem" once.
- Maximum 3 tool rounds and a configurable timeout.
- API keys only in `.env`, never committed or logged.
- LLM and STT sit behind interfaces.

## LLM provider: Gemini API, free tier
- Use the stable `gemini-3.5-flash-lite` model by default; `IENGINEER_GEMINI_MODEL` may override it.
- Use the official JS SDK with tool calling and streaming; verify its API in the installed types.
- Keep interactions stateless on the server (`store: false`), retain client-side step history, and preserve streamed thought signatures for function-call continuations.
- Disable SDK retries; on provider failure or timeout, say "Radio problem." once.
- Unit tests and CI use a fake LLM. Real-model evals run on demand to save quota.
- Free-tier content may be used by Google and read by reviewers: send car numbers instead of driver names, and no personal data.

## Phase 1 implementation
- The `pnpm ask` command selects an unambiguous replay session by session time, feeds Engine only frames from that session through the requested time, and reports snapshot age with tool results.
- If multiple sessions contain the requested time, the command lists the matching session ranges and requires `--session`.
- Five read-only EngineState tools are available: `get_gaps`, `get_pace`, `get_catch_estimate`, `get_fuel`, and `get_race_status`.
- Tool results carry units and data age; applicable estimates also include confidence and sample count. Unknown values retain a reason.
- Tool results contain car numbers, not driver names. Catch-estimate unknown reasons are anonymized before sending data to Gemini.
- Set `GEMINI_API_KEY` in `.env` or the environment. The optional `IENGINEER_LLM_TIMEOUT_MS` defaults to 10000.
- Node.js 22 or newer is required by the installed Google GenAI SDK.

## Phase 2 implementation: engineer on replay (Gemini Live)
One-shot voice answers over a replay using `gemini-3.8-live` with tools. Keeps `pnpm ask` unchanged until Phase 2 works end-to-end.

### CLI & configuration
- Command: `pnpm ask-live --replay <file> --at <session-seconds> [--session <number>] [--filter light|medium|heavy] [--beep none|single|double|squelch] [--no-audio] "question"`.
- Reuses `readReplaySnapshot`, `createRaceTools`, `ENGINEER_SYSTEM_INSTRUCTION`, and `createLiveConnect`.
- Env vars:
  - `GEMINI_API_KEY` (required, in `.env` or environment).
  - `IENGINEER_LIVE_MODEL` (default `gemini-3.8-live`).
  - `IENGINEER_VOICE` (default `Kore`).
  - `IENGINEER_LLM_TIMEOUT_MS` (default `10000`).
  - Audio: `IENGINEER_AUDIO_DEVICE_ID`, `IENGINEER_RADIO_BEEP` (default `none`), `IENGINEER_RADIO_INTENSITY` (default `1`).
- `--filter` defaults to `medium`; `--no-audio` runs the full Live + tool flow and prints the transcript and timing log without opening an audio device.
- English only (matching `ENGINEER_SYSTEM_INSTRUCTION` and spec 003). One question per run; multi-turn and mic/push-to-talk wait for Phase 3.

### Live session & tool loop
Verified against the installed `@google/genai` types (`v1beta` endpoint):
- Open one WebSocket session per command via `ai.live.connect` with:
  - `responseModalities: [Modality.AUDIO]`
  - `outputAudioTranscription: {}`
  - `systemInstruction: ENGINEER_SYSTEM_INSTRUCTION`
  - `speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName` set from `IENGINEER_VOICE`
  - `tools` declaring the 5 read-only anonymized tools from `createRaceTools(snapshot.engineState, snapshot.snapshotAgeMs)`
- Send the driver's question via `session.sendRealtimeInput({ text })`.
- On `message.toolCall.functionCalls`: execute each matching `RaceTool` and send `session.sendToolResponse({ functionResponses })` with matching `id` and `name`. Unknown tool names or invalid inputs return `{ status: "unknown", reason }` instead of throwing.
- On `message.toolCallCancellation.ids`: skip sending responses for cancelled IDs and do not execute pending work for them.
- Cap tool rounds at 3 per turn and enforce a single configurable timeout (`IENGINEER_LLM_TIMEOUT_MS`) covering connect, tools, and response completion.
- On provider error, premature close, or timeout: abort active audio output, close the Live session, and report `"Radio problem."` once. No SDK retries.
- Never send driver names or personal data (guaranteed by `createRaceTools`).
- Keep the Live client behind an interface so unit tests run against a fake session without API calls.

### Streaming audio playback & interruption
- Stream incoming `audio/pcm;rate=24000` (Int16LE) chunks from `serverContent.modelTurn.parts` directly to audio output as they arrive; do not buffer the full turn before playback starts.
- Extend `AudioOutput` / `AudifyAudioOutput` with a streaming playback path over the single persistent RtAudio stream (opening/closing the stream only at startup/shutdown, never on interrupt).
- Process chunks with a stateful streaming radio filter (preserving biquad state across chunk boundaries to avoid clicks), resample and upmix mono-to-stereo to match the device's preferred format, play configured opening/closing beeps (opening omitted only for priority-1 spotter calls), and in `heavy` mode mix the static bed between open and close beeps. Apply a short fade-in/out on start, end, and abort.
- Passing an `AbortSignal` models a priority-1 spotter interruption: immediately stop forwarding chunks, call `clearOutputQueue()`, close the Live session, and never replay the interrupted answer. Handle `serverContent.interrupted` by clearing queued playback the same way.
- Print the `serverContent.outputTranscription.text` transcript (and accumulate it for evals).

### Latency logging
- Emit monotonic timestamps (`performance.now()`) tagged with a turn ID for: `question-sent`, `session-connected`, `tool-call-start`/`tool-call-end` (with tool name), `first-audio-chunk`, `output-write-start`, and `turn-complete`.
- Target p95 under 2 s from `question-sent` to `output-write-start`. Record `output-write-start` as submission to Audify's queue, distinct from measured audible onset (same rule as spec 003).

### Testing & evals
- Unit tests (fake Live session, fake audio output, no network):
  - Single- and multi-round tool execution, matching `id`/`name`, unknown tool/invalid args, tool cancellation, and 3-round cap.
  - Timeout, error, and early close report `"Radio problem."` once and close the session.
  - Streaming PCM chunk decode and ordering without waiting for `turnComplete`.
  - Stateful streaming radio filter produces continuous output across chunk boundaries (matching whole-buffer filtering).
  - AbortSignal / P1 interruption stops forwarding chunks, clears queued audio, closes the session, and does not replay.
  - CLI option parsing for `ask-live`.
- Real-model evals (run on demand only to save quota): reuse cases from `evals/phase-1.json` (including unknown values and out-of-scope questions) and verify numbers in `outputTranscription` match tool results with zero invented numbers.

### Phase 2 acceptance criteria
- [ ] `pnpm ask-live` answers a replay question in English with streaming filtered audio and printed transcript using tool results.
- [ ] Unknown values and out-of-scope questions are reported honestly with zero invented numbers.
- [ ] A priority-1 abort interrupts a streaming answer immediately, clears queued audio, closes the session, and does not replay.
- [ ] Network failure, Live error, or timeout reports `"Radio problem."` once without affecting spotter logic.
- [ ] Latency log prints all stages from `question-sent` to `output-write-start` (target p95 under 2 s).
- [ ] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass without calling the real API.

## Phase 3 implementation: push-to-talk and wheel binding
Adds voice input over a persistent `gemini-3.8-live` session using `audify` for microphone capture, behind a `PttInput` interface. Split into two steps so mic + Live PTT can be verified before adding a wheel dependency:
- **Phase 3a (no new dependencies)**: `audify` mic capture, persistent Live session with manual activity signals, `PttInput` + keyboard dev fallback, running over a replay snapshot.
- **Phase 3b (Windows wheel binding, dependency approved separately)**: `node-hid` adapter implementing `PttInput` (SDL was dropped: its DirectInput exclusive access removed the sim's force feedback) plus `pnpm bind-ptt` storing local config (not committed).

### Microphone capture (`audify` / `RtAudio`)
- Capture mono Int16 PCM through a single `RtAudio` input stream (`openStream(null, inputParams, RTAUDIO_SINT16, sampleRateHz, frameSize, streamName, inputCallback, null, 0)`).
- Select device via `IENGINEER_AUDIO_INPUT_DEVICE_ID` (omit or `-1` for `getDefaultInputDevice()`).
- Resample captured mono PCM to `16000 Hz` (`audio/pcm;rate=16000`) when the input device's preferred sample rate differs (e.g. `48000 Hz`).
- Buffer/send audio only while PTT is active; no disk I/O and no network audio traffic while idle.
- Reuse the Phase 2 `StreamingRadioProcessor` and `AudifyAudioOutput.playStream` for playback (single persistent output stream, stateful radio filter, beeps, `heavy` static bed, `AbortSignal` interruption).

### Push-to-talk (`PttInput`)
- Interface emits `press` and `release` events.
- Hold to talk, release to send. Presses shorter than `250 ms` are ignored: discard buffered audio and send nothing to Live.
- Buffer the first `250 ms` of audio while waiting to confirm the hold; once confirmed, send `activityStart` and flush that buffer so the opening syllable is not clipped, then stream live chunks until release.
- Pressing PTT while the engineer is speaking immediately interrupts the active answer (abort audio output, call `clearOutputQueue()`, discard remaining output without replaying) and begins capturing the new question.
- Keyboard fallback for development: since POSIX/macOS terminals do not reliably emit key-up events, the TTY fallback toggles capture on keypress (start / stop, enforcing the `250 ms` minimum). Wheel buttons emit true `press` / `release`.
- Silent capture (RMS below configurable threshold) discards the turn and reports `"Say again."` without sending to Live.

### Persistent Gemini Live session
Verified against the installed `@google/genai` types (`v1beta` endpoint):
- Open one persistent WebSocket session at startup with:
  - `responseModalities: [Modality.AUDIO]`
  - `inputAudioTranscription: {}`
  - `outputAudioTranscription: {}`
  - `realtimeInputConfig: { automaticActivityDetection: { disabled: true } }`
  - `systemInstruction: ENGINEER_SYSTEM_INSTRUCTION`
  - `speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName` from `IENGINEER_VOICE` (default `Kore`)
  - `tools` declared from `createRaceTools`
- Turn protocol:
  - After hold ≥ `250 ms`: `session.sendRealtimeInput({ activityStart: {} })`, then PCM chunks via `session.sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } })`.
  - On release: `session.sendRealtimeInput({ activityEnd: {} })`.
  - Handle `toolCall` + pre-tool `generationComplete`/`turnComplete` using the `awaitingPostToolResponse` rule from Phase 2 (ignore `turnComplete` until actual post-tool audio PCM or non-empty `outputTranscription.text` arrives).
  - Reset per-turn state (`transcript`, `toolRounds`, `awaitingPostToolResponse`, `firstAudioRecorded`, `cancelledToolIds`) cleanly between turns.
  - Keep tool round cap at 3 per turn and single turn timeout (`IENGINEER_LLM_TIMEOUT_MS`, default `10000`).
- Lifecycle & resilience:
  - Reconnect cleanly on `goAway` or unexpected disconnect between turns.
  - On error, premature close, or timeout during an active turn: stop playback, report `"Radio problem."` once, and recover the session for the next press without crashing or affecting the spotter.
  - Print both `inputAudioTranscription` and `outputAudioTranscription` for inspection.

### CLI & wheel binding
- Phase 3a command: `pnpm ptt-live --replay <file> --at <session-seconds> [--session <number>] [--filter light|medium|heavy] [--beep none|single|double|squelch] [--list-input-devices]`.
- Reuses `GEMINI_API_KEY`, `IENGINEER_LIVE_MODEL`, `IENGINEER_VOICE`, `IENGINEER_LLM_TIMEOUT_MS`, `IENGINEER_AUDIO_DEVICE_ID`, `IENGINEER_AUDIO_INPUT_DEVICE_ID`, `IENGINEER_RADIO_BEEP`, `IENGINEER_RADIO_INTENSITY`.
- Phase 3b command: `pnpm bind-ptt` ("Press the button you want to use"): ignores axis movement and buttons already held at start, saves device name/GUID and button index in local gitignored config (e.g. `ptt.local.json`). Missing device at startup logs a warning and keeps the spotter running (falling back to keyboard if enabled).

### Latency logging
- Emit monotonic timestamps (`performance.now()`) tagged with `turnId`: `ptt-press`, `ptt-release`, `activity-start-sent`, `activity-end-sent`, `tool-call-start`/`tool-call-end` (with tool name), `input-transcript`, `first-audio-chunk`, `output-write-start`, and `turn-complete`.
- Target p95 under 2 s from `ptt-release` to `output-write-start` (still distinct from measured audible onset).

### Testing & Phase 3 acceptance criteria
- Unit tests (fake mic, fake `PttInput`, fake Live session, fake audio output, no API or hardware):
  - Presses < 250 ms send no Live messages.
  - First 250 ms of PCM is buffered and flushed after `activityStart`.
  - Streaming mono resampling (e.g. 48 kHz → 16 kHz) preserves continuity across chunk boundaries.
  - Silent capture skips Live and reports `"Say again."`.
  - Multi-turn persistent session handles `toolCall` + pre-tool `generationComplete`/`turnComplete` on every turn and resets state cleanly.
  - New `press` mid-answer interrupts playback, clears queued audio, does not replay, and starts a new turn.
  - Reconnect on `goAway`/disconnect; active-turn error/timeout reports `"Radio problem."` once.
  - Phase 3b binding logic (fake joystick events): ignores axes and already-held buttons, persists device ID/name + button index, warns on missing device at startup.
- [ ] Phase 3a: `pnpm ptt-live` answers spoken questions over a replay snapshot with streaming filtered audio, printing both transcripts and timing stages.
- [ ] Phase 3a: Presses < 250 ms are ignored; silent input reports `"Say again."`; pressing PTT mid-answer interrupts and replaces it cleanly.
- [ ] Phase 3a: Persistent session survives multiple turns and recovers from `goAway`/disconnect without crashing.
- [ ] Phase 3b (Windows): `pnpm bind-ptt` binds a real wheel button and triggers PTT while iRacing has focus.
- [ ] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass without calling the real API.

## Phase 4 implementation: live session (spotter + engineer)
Integrates the `gemini-3.8-live` PTT engineer into `pnpm spotter` behind an opt-in `--engineer` flag, sharing one telemetry loop and one persistent `AudifyAudioOutput` stream.

### CLI & opt-in behavior
- Command: `pnpm spotter --engineer` (live) or `pnpm spotter --replay <file> --audio --engineer` (real-time replay).
- Without `--engineer`, `pnpm spotter` performs zero network calls and opens no microphone (unchanged behavior).
- `--engineer` with `--replay` requires `--audio`.

### Shared radio arbitration (`SharedRadioArbiter`)
- Spotter calls (`RadioQueue`, priorities 1–4) and engineer streaming answers (`LiveEngineerSession` + `StreamingRadioProcessor`) share a single persistent `AudifyAudioOutput` stream and never overlap playback.
- Spotter **priority 1** (side calls: car left/right, three wide, two cars left/right, clear) and **priority 2** (flags, mandatory repair/box) immediately interrupt an active engineer response: abort the engineer's `AbortSignal`, clear queued audio (`clearOutputQueue()`), call `interruptActiveTurn()`, and never replay the interrupted answer.
- Spotter **priority 3 and 4** (laps remaining, gaps, catch, fuel, battle) wait until the active engineer response finishes before playing.
- A new PTT press while the engineer is speaking interrupts and replaces the engineer response cleanly (same rule as Phase 3).

### Live telemetry tools (`createLiveRaceTools`)
- Wraps `createRaceTools` behind a snapshot getter `() => ({ state, dataAgeMs }) | undefined`.
- Every tool call executed during a race reads the latest `EngineState` and computes fresh `dataAgeMs = Math.max(0, Math.round(now() - lastFrameAtMs))`.
- Before the first telemetry frame arrives, tools return `{ status: "unknown", reason: "no telemetry received yet" }`.

### Fault tolerance (spotter never stops)
- Missing `GEMINI_API_KEY`, network failure, Live connect/turn error, or timeout: warn and report `"Radio problem."` once, and keep the spotter running normally.
- Missing microphone device at startup: warn and keep the spotter running normally.
- Connect the Live session without blocking the 60 Hz telemetry/spotter loop.

### Testing & Phase 4 acceptance criteria
- Unit tests (fake audio, fake Live session, no network):
  - P1 and P2 spotter calls immediately interrupt an active engineer answer without replaying it.
  - P3 and P4 spotter calls wait for an active engineer answer to finish and never overlap on the output stream.
  - `createLiveRaceTools` returns unknown before telemetry arrives and reflects updated `EngineState` + `dataAgeMs` on subsequent calls.
  - `parseSpotterOptions` supports `--engineer` and rejects `--engineer` with log-only `--replay`.
- [ ] `pnpm spotter --engineer` runs spotter and PTT engineer together on one shared audio stream without affecting spotter latency when the network fails.
- [ ] P1 and P2 spotter calls interrupt a streaming engineer answer immediately without replaying.
- [ ] Tool calls during a session return fresh live `EngineState` values and `dataAgeMs`.
- [ ] `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass without calling the real API.

## Latency
Log: button release, transcript, first token, first audio. Target p95 under 2 s to first audio; report each stage. Voice processing must not block telemetry (worker if needed). Measure FPS impact.

## Evals
At least 20 cases over fixtures: question, expected tool, expected numbers, including unknown data, out-of-scope questions and misheard input. `evals/phase-1.json` contains the text/tool/number cases; fixture-backed tests verify expected tool data and unknowns without API calls.

## Acceptance criteria
- [ ] All eval numbers match tool results; no invented values.
- [ ] A side call interrupts a long answer.
- [ ] Network failure does not affect the spotter.
- [ ] Latency report from a live session on Windows.

## Pending polish (from spec 003)
Number phrases are slow: generate whole numbers as single clips ("point nine", no leading "zero") and trim silence.

## Decisions
1. Driver and engineer speak English.
2. STT runs locally, no API: Moonshine base through `sherpa-onnx-node`. Fallback to compare: Whisper `base.en`. Check licenses and install on Windows and macOS.
3. The push-to-talk button is bound by pressing it.

## Push-to-talk binding
- `pnpm bind-ptt`: "Press the button you want to use". Ignore axis movement and buttons already held at start.
- Save device name/GUID and button index in local config (not committed).
- Must work while iRacing has focus. Propose a joystick library and verify it on Windows with the real wheel.
- Missing device at startup: warn and keep the spotter running.
- Hold to talk, release to send. Ignore presses shorter than 250 ms.
- Keyboard fallback for development.

## STT notes
- Load the model at startup; run off the telemetry thread.
- Test with real recordings over engine noise: numbers, driver car numbers and racing words.
- Empty or unintelligible input: "say again", without calling the LLM.
