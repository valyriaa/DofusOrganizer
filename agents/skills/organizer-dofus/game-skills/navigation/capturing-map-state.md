---
name: capturing-map-state
description: Capture and correlate current Unity movement requests, map snapshots and server movement events.
game: shared
game_version: null
status: guidance
---

# Automatic live state and map movement

The application starts `early-state-observer.js` automatically for each new VM connection. It stores the latest decoded map snapshot, actors, selected character identity, matched Self cell/orientation, and matching movement updates in that script's `Cache`. It does not write packet dumps or retain raw packet bytes.

## Read the current state

1. Call `list_contexts` once and select the current game/process/world VM. A new auth context is not a world-map context. If world is not connected yet, tell the player and wait for their connection; don't poll, sleep, or start watchers.
2. Call MCP `read_world_state` with that `gameId` and VM `hash`. Confirm `observerRunning: true` and `observerBuild: 4`. The default summary returns `available`, `status`, map ID, actor counts, selected character and Self position/orientation. Use `detail: "full"` only if the task needs the full decoded snapshot/actors. Check freshness and Self identity before stating current values. On Unity, the observer reads packet objects using the live mapping instance supplied by the network client; it does not validate or curate mappings. Self is matched from selected-character identity to `MapComplementaryInformationEvent.actors`; only movement/orientation events for that actor update Self. If selection identity is absent and the user explicitly provided their character name, a unique current account-matched `selfCandidate` can identify Self: call `confirm_self_identity` with its `actorId` and that name. If visible names exist they must match; if they are unavailable, the explicit player confirmation is sufficient. Never infer Self from cell alone. Other actor events update the actor table, not Self. A persisted snapshot from before reconnect is marked stale and cannot be confirmed.
3. If the observer is missing/stopped or the build marker is absent/old, ask the operator to rebuild and launch the updated app; do not start substitute watchers. If the observer is running but awaiting its first map packet, wait for a normal game-state update instead of recording the session.
4. If an initial snapshot is not in cache yet, tell the player exactly which fact is still missing. Do not derive Self from a negative/positive ID convention, a recent event, or position alone. Do not create an ad-hoc observer; the early observer is already running.

5. The observer retains the complete decoded Unity map snapshot and selected-character data, plus latest positions for actors seen in that map. Retro's protocol adapter records recent map/character/position route data without claiming fields it cannot identify. Raw packets and an event-by-event dump are separate recording data.

## Move to a neighboring map

Movement is one shared flow: **read current map/Self → choose the requested neighbor → plan a cell path to its exit → move → confirm Self movement/rendering → request transition → confirm new map → replan**. Only map formats, cell geometry, exit rules and packet encoding vary by game/version.

For ordinary movement, use the injected game-specific `Map` API. `Map.path()`/`Map.move()` handle cells; `Map.changeMap()` plans map exits and uses the persistent navigator. The map files are looked up by ID from disk and shared through the host cache. Use existing confirmed protocol fields for ordinary movement. If a necessary mapping is absent or unresolved, tell the user to open a recording session before investigating it; if a map asset is unavailable, report that blocker rather than guessing.

Packet recording is a separate user/assistant-requested activity. Do not start `start_recording` just to answer current map/cell or perform ordinary movement. If recording is explicitly requested as its own task, use `recorder.js` and query both outgoing and incoming directions.
