# AI Race Engineer for iRacing

Voice race engineer and spotter written in TypeScript. Runs on Windows next to the sim.
Read `docs/vision.md` for goals and the matching file in `specs/` before changing code.

## Architecture
telemetry (worker thread) -> engine (pure) -> agent (LLM + tools) -> voice

One package; modules live in `src/<module>`:

- `src/contracts`: shared Zod schemas and types. Depends on nothing internal.
- `src/telemetry`: the only module that imports `irsdk-node` (an optional dependency, dynamically imported). Also records and replays.
- `src/engine`: pure functions. No I/O, no clock reads, no randomness.
- `src/agent`: LLM loop and tools. Calls the engine and never reads the SDK.
- `src/voice`: push-to-talk, speech-to-text, text-to-speech, radio queue.
- `src/app`: wires the modules together.

## Module boundaries (enforced by ESLint)
- Only `src/telemetry` may import `irsdk-node`.
- `src/engine` imports only `src/contracts`, and performs no I/O.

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
