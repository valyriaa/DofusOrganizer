# Reusable map navigation

The shared gameplay workflow is in `skills/organizer-dofus/game-skills/navigation/navigating.md`. Unity's current implementation is exposed through the injected `Map` API and backed by an auto-started persistent navigator. Cell geometry, exit masks and protocol fields remain game/version-specific.

For a single cell move or one directional map hop, reuse a fresh World hash/state and call the injected `Map` API; do not reload the navigation skill, relist contexts, or reread state unless it is stale or the connection changed. Expose the awaited API call through a short `Agent.onRequest` handler and invoke it with `call_script`; then stop the handler. The API delegates to the auto-started persistent navigator. A completed finite map-change result with its final map ID confirms arrival. Load the longer navigation workflow for multi-hop/destination searches, cycles or blockers. `early-state-observer.js` and the world navigator are automatically running; do not start watchers or recording just to find Self/map/cell. Organizer selects the `maps_out` directory at boot; map JSON is looked up by ID and normalized data is cached once on the host for reuse across VMs.

## Automatically available in the game VM

Each Unity world VM starts `navigation-vm.js` automatically. The native JavaScript `Map` constructor remains usable (`new Map()` works) and gains Organizer static methods: `Map.status()`, `Map.get(mapId)`, `Map.path(options)`, `Map.move(options)`, and `Map.changeMap(options)`.

`Map.move()` with no target chooses a random reachable cell. Use `Map.move({random:true,count:n})` or `Map.move({targets:[...]})` to execute a sequence of same-map moves in one awaited API call; each path is replanned from the latest confirmed position and the next request waits 500 ms per traversed cell in the prior movement event (excluding its starting cell). `Map.path()` previews a candidate route. `Map.changeMap()` accepts a destination map ID, a direction sequence, a map-ID sequence, or a direction to follow until blocked. Finite map routes await final arrival; cyclic routes remain in progress. These methods use fresh observer state, dynamic occupancy, shared map assets and the current confirmed packet adapter. Confirming mappings during a recording refreshes the running navigator. On an intermediate map arrival, the navigator waits 2.5 seconds for map rendering, then replans directly from the confirmed arrival cell to the next exit. Before a map-change request, it waits 500 ms per traversed cell in the server movement event and also honors a configured renderer-completion signal. If a transition request fails, it tries alternate exits up to two times.

`Map.status()` reports current navigator and shared asset-cache status. A direction inferred from a movement path is marked as inferred.

## Retro map navigation

Retro world VMs expose `Map.status()`, `Map.get(mapId)`, `Map.exitCells(mapId?)`, `Map.path(options)`, `Map.move(options)`, and `Map.changeMap(options)`. A GDM event automatically loads the current map asset and its directional exit candidates into the shared cache. `Map.exitCells()` returns the current map's edge-adjacent candidates by top/right/bottom/left, plus non-directional marker candidates; extracted assets do not specify authoritative destination links.

Use `await Map.changeMap({ direction: 'left' })` or an exact `directions` sequence. The persistent Retro navigator moves to the nearest reachable candidate on that side and waits for GDM/GDK before completing the hop. It returns the observed destination map ID; pass `targetMapId` or `mapIds` to assert expected destinations. `{ exitCell, targetMapId }` remains available for explicit pairs. A marker/direction match alone does not prove a neighbor transition, and a completed same-map `Map.move()` is not a map-hop success.

For a same-map cell move, `Map.path()` previews a candidate and `Map.move()` executes it through the persistent navigator. Retro actor-occupied cells remain walkable; static terrain and interactive-cell rules still apply, and callers may supply explicit extra blocked cells. The controller rechecks Self's start cell and adjacency, sends one request and waits for server movement confirmation.

## Optional route diagnostics

`prepare-navigation.js` remains available for host-side route diagnostics. Ordinary movement should use `Map.changeMap()` so the shared asset cache and persistent VM controller handle the trajectory.

```text
node prepare-navigation.js --start <map-id> --directions right,left,up,up
node prepare-navigation.js --start <map-id> --maps <next-map-id>,<next-map-id>
node prepare-navigation.js --start <map-id> --target <destination-map-id>
node prepare-navigation.js --start <map-id> --until right
```

Use `--map-dir` for a different map folder. The map-ID list must describe successive adjacent maps; `--target` searches the known map graph, which can take longer. A direction sequence may revisit a map. `--until` examines the chain until it encounters a boundary, an information gap or a cycle; a cycle is represented explicitly so the VM can continue rather than treating it as an impossible transition.

Prepared route data can be passed to the persistent navigator for diagnostics or custom controller tests. Ordinary user movement uses the `Map` API instead.

The preparer reports `missing_asset`, `unknown_neighbor`, `ambiguous_zero_neighbor`, `no_exit`, `not_adjacent` and other outcomes separately; none should automatically be described as proof that no map exists. With automatic recovery enabled, a missing completion signal or a verified map-change failure causes a state refresh, a short move away from the exit, a move back, and another transition attempt. A job resuming from an already stalled movement can use `recoverOnStart: true` only with explicit `rendererConfirmed: true`. Without automatic recovery, a missing completion signal pauses; `confirm_renderer` requires explicit confirmation and an observed completion packet. `operation: "stop"` cancels future steps but cannot retract a request already sent.

Recording uses the separate built-in recorder; it does not attach to or stop the navigator. After reconnecting, the app automatically starts a fresh world navigator for the new VM.
