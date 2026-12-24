# Spec 001: Telemetry recorder and replayer

## Goal
Develop and test everything else without iRacing running.

## Scope
In: connect, read, record, replay. Out: engine calculations, LLM, voice.

## Setup task
pnpm workspace, TypeScript strict, Vitest, ESLint, and the `typecheck`, `lint`, `test` scripts.

## Contract (`contracts`)
- `TelemetrySource`: `start()`, `stop()`, `onFrame(cb)`, `onSession(cb)`, `onStatus(cb)`.
- `Frame`: `sessionTimeSeconds`, player fields (speed, lap, lap distance, throttle, brake, steering, fuel) and per-car arrays (lap, lap distance, position, on pit road, track surface), plus `carLeftRight`.
- Two implementations: `LiveSource` (worker thread) and `ReplaySource`.

## Recording format
Gzipped JSON Lines. First line: header with `formatVersion`. Then `session` and `frame` records in order.

## Behavior
- Waits for the sim if it is not running and reconnects after a disconnect.
- Replay supports 1x and maximum speed.
- A truncated last line is skipped with a warning.
- Recording never stalls reading; dropped frames are counted and logged.

## CLI
`pnpm record --out <file>` and `pnpm replay <file> [--speed max]`

## Acceptance criteria
- [ ] A 10 minute session records with under 1% dropped frames.
- [ ] Replaying yields the same frames in the same order.
- [ ] Tests run on a machine without iRacing (replay only).
- [ ] Closing the sim mid-recording leaves a readable file.
