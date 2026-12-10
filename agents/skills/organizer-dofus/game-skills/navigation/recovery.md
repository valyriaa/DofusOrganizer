---
name: navigation-transition-recovery
description: Recover an unconfirmed map transition by refreshing state and repositioning at the exit.
game: shared
game_version: null
status: guidance
---

# Navigation transition recovery

When a transition appears to fail after movement, the player requested a short move away from the exit, then a move back to the edge before retrying. This workflow is shared conceptually; validate each game's cell rules and current packet format.

1. Refresh the current map, actor position and blockers. A movement event, timeout or socket write alone does not establish whether the renderer or map change finished. If the destination map has already arrived, continue there instead of sending a duplicate transition.
2. When the character is confirmed at the expected exit and the renderer is ready, resolve any pending movement completion using the current, independently observed protocol. Select a safe adjacent interior cell.
3. Move one short step away and confirm it; wait for completion. Move back to the intended exit and confirm it; wait again. Refresh and replan if the exit or nearby cells become blocked.
4. Retry the verified map-change request once and confirm the new map and entry cell before continuing the remaining trajectory. If the result remains ambiguous, retain the current state and report the blocker rather than repeatedly replaying the request.

The player manually repositioned during the observed incident. The persistent Unity controller's automated recovery has simulation coverage but has not yet been independently confirmed in a live incident. Keep movement, recovery and checkpoint actions within one persistent controller when the runtime supports it.
