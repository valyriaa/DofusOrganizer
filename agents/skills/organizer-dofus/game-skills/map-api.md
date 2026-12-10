---
name: map-api
description: Use the Organizer Map API for game-specific map assets, cell paths and persistent movement.
game: shared
game_version: null
status: guidance
---

# Map API

The Organizer installs a game-specific `Map` API into each world VM and automatically starts its persistent navigator. Use the API instead of constructing a one-off packet sender.

## Fast path: one requested action

For a simple cell move or one map direction, use the latest fresh World hash and skip `list_contexts`, another state read, and skill lookup unless something changed. Since the Map API runs inside a game VM, expose the single awaited call with a temporary request handler, then use `call_script` to get its result:

```js
Agent.onRequest(async request => {
  if (request?.operation === 'changeMap') return await Map.changeMap(request.options);
  if (request?.operation === 'move') return await Map.move(request.options);
  throw new Error('Unsupported map action');
});
```

For example, call it with `{operation:'changeMap', options:{direction:'right'}}`. Stop the temporary handler after the request completes. The call delegates to the already-running navigator; a finite result with `phase: 'completed'` and a final `mapId` is sufficient confirmation. Read state again only if that result is absent/incomplete or another action needs the new position. Load `navigating.md` for multi-hop/destination searches, cycles, or blockers.

```js
await Map.status();
await Map.get(mapId);
await Map.path({ random: true });
await Map.move({ random: true });
await Map.move({ target: cellId });
await Map.move({ random: true, count: 6 });
await Map.move({ targets: [cellA, cellB, cellC] });
await Map.exitCells();
await Map.changeMap({ direction: 'right' });
await Map.changeMap({ direction: 'top' });
await Map.changeMap({ directions: ['top', 'left'] });
await Map.changeMap({ mapId: destinationMapId });
await Map.changeMap({ directions: ['right', 'right'] });
await Map.changeMap({ mapIds: [firstMapId, secondMapId] });

// Retro: an explicit cell can discover its destination, or validate one.
await Map.changeMap({ exitCell });
await Map.changeMap({ exitCell, targetMapId });
```

For Unity, `Map.move()` with no target selects a random reachable cell on the current map and avoids map-transition cells. `count` repeats random moves and `targets` runs explicit cell targets in one awaited call; the API refreshes position/blockers and replans each path through the persistent navigator. It waits 500 ms per traversed cell (excluding the starting cell) between same-map moves. `Map.changeMap()` accepts a destination map ID, ordered `directions`, ordered `mapIds`, or `until` one direction is blocked; it plans the full map route in one call. Finite routes await final arrival; cyclic routes remain in progress. On intermediate map arrivals, the navigator waits for rendering, then replans from the confirmed arrival cell. These operations require fresh Self/map state and the movement mapping confirmed for the installed protocol.

For Retro, `Map.path()` and `Map.move()` plan on the extracted cell grid. Actor-occupied cells are walkable and do not block routes; static terrain movement flags and interactive/move-end restrictions still apply. Callers may supply an explicit `blocked` list for additional restrictions. The observer initializes identity/basic character fields from the server `Account.onCharacterSelected` response, stats from `Account.onStats` when sent, map ID from GDM and position from the selected character's matching GM actor row. A manual move is only needed when those initial packets did not provide a fresh matching actor position. The navigator checks the server movement actor against the correlated client actor and awaits the client acknowledgement. On each Retro GDM, the observer preloads that map's extracted exit-marker candidates into the shared asset cache. `Map.exitCells()` reads the current map's candidates; pass a map ID to inspect another loaded asset. Unique marker cells close to one grid edge are labeled top/right/bottom/left; interior or ambiguous markers are returned without a direction. The side classifier is cross-checked against live transitions in all four directions, but individual marker cells remain candidates until their own live transition is confirmed.

Retro `Map.changeMap({ direction })` selects the nearest reachable candidate on that side, waits for a live map transition and returns the observed destination map ID. `directions` executes an exact ordered sequence and stops at the first missing, unreachable or non-transitioning exit. `targetMapId` or `mapIds` optionally assert expected destinations. An explicit `exitCell` can be used when the candidate is already known, with or without an expected destination. A GDM/GDK arrival is required for success; the asset marker or movement acknowledgement alone is not enough.

The Unity asset store uses `ORGANIZER_MAPS_DIR`. Retro looks in `ORGANIZER_RETRO_MAPS_DIR`, then the development checkout's `agents/diagnostics/retro/maps_out`, then the packaged app's agent-knowledge directory, and finally the user's `.dofus-organizer/retro/maps_out`. The large extracted map corpus is not copied into app packages automatically; packaged installs can point `ORGANIZER_RETRO_MAPS_DIR` at the extracted data or place it in the user-data fallback. Each store looks up `<mapId>.json` on demand and keeps a bounded shared cache; it does not load the corpus into the VM. Retro exit candidates are derived when each current map asset is loaded, not by scanning the full corpus. Check `Map.assets()` for directory/readiness and `Map.exitCells()` for the current map's cached candidates. Retro map JSON still has no authoritative transition destination metadata: live map arrival confirms a transition and its destination.
