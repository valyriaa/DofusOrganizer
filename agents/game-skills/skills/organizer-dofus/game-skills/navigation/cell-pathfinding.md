---
name: unity-cell-pathfinding
description: Plan and verify movement to a cell using extracted map data and current game state.
game: unity
game_version: null
status: observed
---

# Cell pathfinding

1. **Observe Self.** Use fresh `read_world_state` with confirmed Self identity, map, cell and orientation. Dynamic blockers come from the current actor/interactable snapshot; a movement event's actor ID must match Self exactly.
2. **Plan through the Map API.** `Map.path({target: cellId})` previews a candidate; `Map.path({random:true})` selects any random reachable cell. The host looks up `<mapId>.json` directly and caches normalized map data shared across VMs. Missing or incompatible map assets are a blocker, not walkable terrain.
3. **Execute through the persistent navigator.** `Map.move({target: cellId})` or `Map.move({random:true})` rechecks Self's start cell and dynamic occupancy, then sends via the already-running navigator. `Map.changeMap({direction})` or `Map.changeMap({mapId})` plans to a map exit. Do not fetch or run a separate planner/controller for ordinary actions.
4. **Use confirmed mappings only.** The Map API reads the current game-specific mapping adapter. If the required mapping is unconfirmed, do not investigate packets or schemas outside a recording; tell the user to open a recording session.
5. **Confirm.** Match the server movement event's actor ID to Self and the requested destination. An outgoing write alone is not success. If the navigator reports refusal, unexpected position or no server confirmation, report that exact state and stop rather than building a replacement controller.

The Map API and persistent navigator are loaded automatically in Unity world VMs. They use shared host-side assets and the current confirmed packet adapter; map geometry/exit assumptions remain specific to the active game's asset format.
