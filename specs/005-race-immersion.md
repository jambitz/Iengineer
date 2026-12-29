# Spec 005: Race information and immersion

## Principle
Code detects events and computes values. The voice only reports them. Unknown is never spoken.

## Phase 1: driver data for the engineer (implemented)
`get_field` for any driver by number or name; lap times as m:ss.s; own incidents; session-aware answers. Names are sent only with `IENGINEER_SEND_DRIVER_NAMES=true`.

## Phase 2: spotter calls (local clips, implemented except the incident limit)
- Laps remaining at half distance, then 4, 3, 2 and 1. Once each.
- Each new incident with the running total; warn near the incident limit (record `IncidentLimit`).
- Lap times over 60 s spoken with minutes.
- Fuel not enough to finish.
- Practice: lap time and personal best. Qualifying: lap time, position and gap to pole. No race gap calls outside a race.

## Phase 3: proactive engineer (Gemini Live, implemented except worst sector)
- Start: grid position and quickest drivers (only from recorded times).
- New fastest lap with name and number.
- Finish-line comment on position; overtakes; podium in reach; win only when the player crosses the line.
- Car ahead off track; rival pitting.
- End of race: positions gained, best lap, consistency, incidents, worst sector.

## Phase 4: new recorded data
Own damage flags (`EngineWarnings`, repair times), track temperature and wetness, sectors, rival repair flag. Verify each in the installed types, extend the recorder first. Part-level damage is not available.

## Radio discipline
Priority order: safety, flags, player events, rivals, colour. Minimum 8 s between non-urgent messages, straights only, drop stale messages, one comment per event.
