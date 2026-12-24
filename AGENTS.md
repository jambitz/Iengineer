# AI Race Engineer for iRacing

Voice race engineer and spotter written in TypeScript. Runs on Windows next to the sim.
Read `docs/vision.md` for goals and the matching file in `specs/` before changing code.

## Architecture
telemetry (worker thread) -> engine (pure) -> agent (LLM + tools) -> voice

- `contracts`: shared Zod schemas and types. Depends on nothing internal.
- `telemetry`: the only package that imports `irsdk-node`. Also records and replays.
- `engine`: pure functions. No I/O, no clock reads, no randomness.
- `agent`: LLM loop and tools. Calls the engine and never reads the SDK.
- `voice`: push-to-talk, speech-to-text, text-to-speech, radio queue.
- `apps/engineer`: wires the packages together.

## Hard rules
- The LLM never calculates. Every number it says comes from a tool result.
- The spotter path never waits on an LLM or a network call.
- Never block the main thread.
- Missing or stale data is reported as unknown, never guessed.
- Never invent SDK variables. Check the installed type definitions first.
- Units go in names: `gapSeconds`, `fuelLiters`, `speedMps`.

## Working agreement
- Work from one spec at a time. If the spec is ambiguous, ask.
- Plan first, then write a failing test, then implement.
- Keep diffs small. Ask before adding a dependency.
- A task is done when `pnpm typecheck`, `pnpm lint` and `pnpm test` pass.
- Never weaken or delete a test to make it pass.
