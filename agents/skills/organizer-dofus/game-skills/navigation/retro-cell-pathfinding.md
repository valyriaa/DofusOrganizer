---
name: retro-cell-pathfinding
description: Plan and verify Dofus Retro movement using extracted cell assets and client-correlated live position.
game: retro
game_version: null
status: guidance
---

# Retro cell pathfinding

1. Read the current Retro world state. `Map.path()` can preview a route from an explicit `startCell`; `Map.move()` requires a fresh loaded-map snapshot and a current position correlated to this client.
2. If the observer does not yet have a correlated starting cell, have the player move in-game and wait for the server action and client acknowledgement to appear in state. Do not guess the player's cell from another actor's map update.
3. Use `Map.path({ target: cellId })` to preview a candidate or `Map.path({ random: true })` for a reachable destination. Actor-occupied cells are walkable and do not block routes; terrain movement flags and interactive-cell avoidance still apply. An explicit `blocked` list can add caller-selected restrictions. `Map.move({ target: cellId })`, `Map.move({ random: true })`, and bounded `count`/`targets` batches execute through the persistent Retro navigator.
4. Confirm the navigator reports completion for the correlated actor and requested destination. A send alone is not success; stop on timeout, actor mismatch, stale state, or a missing map asset.
5. On each GDM, the observer preloads `Map.exitCells()` for the current map. It returns candidate marker cells plus their nearest edge classification. Use `Map.changeMap({ direction })` or an exact `directions` sequence to move through a reachable directional candidate; the API waits for live map arrival and returns the observed destination ID. `targetMapId`/`mapIds` are optional expectations, and `{ exitCell, targetMapId }` remains available for an explicitly known pair. No candidate for a side means no directional candidate is known; a candidate without a path is unreachable from this start; a successful path is not a confirmed exit until a live map transition arrives.

Treat an ordered Retro direction list as an exact itinerary: each direction selects a same-side candidate, and the sequence stops if that candidate is missing, unreachable, or fails to transition. `targetMapId`/`mapIds` are expected-arrival checks, not destination-map graph-search goals; without a known route, request directions or an explicit exit cell instead.

`Map.exitCells()` derives candidates from the map asset's exit-marker fields and the Retro cell-grid edge geometry. A unique marker within one cell of an edge is labeled top/right/bottom/left; interior or tied candidates have no direction and are not used by directional routes. The side classifier is cross-checked against live transitions in all four directions, but each marker remains a candidate until its own hop succeeds. A side label alone is not proof that the cell transitions to a neighbor: require the accepted actor movement and subsequent GDM/GDK, then compare the destination and renderer to distinguish an adjacent neighbor from a special/place map. House-property packets can describe houses on an ordinary map and are not proof of entry. Do not use older emulator movement-end scripts as a complete map list.

Retro assets are loaded from `ORGANIZER_RETRO_MAPS_DIR` or the extracted `diagnostics/retro/maps_out` directory. Use `Map.assets()` to check availability and `Map.get(mapId)` for normalized map data.
