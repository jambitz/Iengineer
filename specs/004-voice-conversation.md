# Spec 004: Conversational radio

## Current direction (supersedes Kokoro, STT and TTS notes below)
- Engineer: `gemini-3.8-live` with tools replaces STT, the text LLM and Kokoro. Text-only `ask` stays until that path works.
- Spotter: local playback of clips pre-generated with `gemini-3.8-live`, voice `Kore` (the TTS free tier allows too few requests). No network while driving.
- Phases: (1) spotter clips, (2) engineer on replay, (3) push-to-talk and wheel binding, (4) live session.
- Phase 1: `pnpm voices [--limit n] [--only ids] [--delay-ms n]` writes `assets/voice-gemini/`. A clip is accepted only if its transcription matches the phrase. Verified clips are cached; quota errors stop the run and it resumes later. After approval by ear, copy the WAVs to `assets/voice/`; only then remove `kokoro-js` (`--provider kokoro` until then).
- Direction claims (closing or pulling away) stay as regression evals.


## Goal
Hold a button, ask the engineer, get a short, correct spoken answer while driving.

## Scope
In: push-to-talk, speech-to-text, LLM with tools, streaming Kokoro speech, shared radio queue, evals.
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

## Latency
Log: button release, transcript, first token, first audio. Target p95 under 2 s to first audio; report each stage. Kokoro must not block telemetry (worker if needed). Measure FPS impact.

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
2. STT runs locally, no API: Moonshine base through `sherpa-onnx-node`. Fallback to compare: Whisper `base.en`. Check licenses, install on Windows and macOS, and coexistence with the ONNX Runtime used by Kokoro.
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
