---
name: map-cells-and-interactives
description: Track walkable and occupied cells and identify unknown interactives in Dofus Unity.
game: unity
game_version: null
status: guidance
---

# Map cells and interactives

The player defines walkable cells as total map cells minus occupied cells and unavailable cells. Track occupancy as live, changing state and distinguish it from unavailable terrain. Unknown cells are not confirmed walkable. A map information snapshot supplies actors, interactives and other dynamic information, but does not by itself establish a complete terrain or walkability map. Use confirmed movement paths as evidence of traversability at the time, and find a reliable source for the cell universe and unavailable terrain before claiming a complete walkable set.

To determine the actual cell universe and terrain, inspect the current game's authoritative map assets or a verified data source in addition to observed map updates. A complementary-information event can describe dynamic actors and interactives without containing the complete static cell/terrain data. Do not assume a fixed cell range, asset format or location from a previous session.

Compare current movement requests, server movement events and schema definitions to establish whether and how a path encodes cells and facing. Correlate confirmed movement of the current actor with the prior position; a particular numeric encoding or observed path is not a universal mapping. Refresh map, position and occupancy as they change. Allow time for rendering and movement to finish before the next action. An unanswered movement request is not confirmation of movement.

When an interactive's nature has not yet been learned, the player permits asking what it is and waiting for their answer. Reuse previously trained identifications where applicable; don't ask again for an already identified interactive without a reason. Descriptions of screen locations require an actual visual observation.
