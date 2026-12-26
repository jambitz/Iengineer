---
name: latency
description: Use when touching the telemetry hot path, spotter, worker messaging, audio, streaming, or when investigating slowness.
---
# Latency

## Budgets (p95)
- Spotter: under 200 ms from data frame to audio start.
- Engineer: under 2 s from button release to first audio.

## Rules
- Measure before optimizing. Log a timestamp at each stage with a turn id.
- Hot path: no disk or network I/O, no per-frame Zod parsing, few allocations.
- Validate with Zod at boundaries (files, LLM, config), not inside the 60 Hz loop.
- Send the main thread only what changed, at the rate consumers need.
- Stream LLM output into TTS sentence by sentence.
- Pre-record spotter phrases.
- Bound every queue and drop stale radio messages.
