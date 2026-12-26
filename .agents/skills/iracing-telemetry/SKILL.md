---
name: iracing-telemetry
description: Use for any code that reads, records, replays or interprets iRacing SDK data, including gaps, laps, fuel, tires, flags, pit status or spotter logic.
---
# iRacing telemetry

## Before writing code
Open the installed `irsdk-node` and `@irsdk-node/types` definitions. They are the source of truth for method and variable names. Do not rely on memory.

## Reading
- `waitForData(timeoutMs)` is synchronous: call it only inside the telemetry worker.
- Telemetry values are arrays: `telemetry.Speed.value[0]`.
- `CarIdx*` arrays are indexed by car index, not by race position.
- Session info changes rarely. Do not parse it on every frame.

## Data limits
- Rivals expose no pedal inputs. Derive their speed from lap distance over time.
- Tire wear and temperatures refresh only at pit stops. Estimate live degradation from lap times.
- `LapDistPct` wraps at the start/finish line. Handle the wrap in every delta.

## Edge cases to test
Disconnect and reconnect, session change, pit entry and exit, tow or reset, lapped cars, multiclass, cars leaving the world, yellow flags.

## Clean laps
Exclude pit, off-track, incident and caution laps from pace and fuel averages. Use the median of recent clean laps.
