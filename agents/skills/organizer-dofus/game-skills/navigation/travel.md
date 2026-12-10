---
name: travel-and-teleportation
description: Plan travel to a destination using known walking routes and available teleportation potions or other verified travel methods.
game: shared
game_version: null
status: guidance
---

# Travel and teleportation

For map-to-map execution by destination or direction, follow [navigating](navigating.md).

This is a planning workflow, not a catalog of actual potions or a ready-made map. Use the current game's applicable skills and shared recordings retrieved through MCP, verified live mappings and external Search/user sources to identify real destinations, items and routes. Do not assume that a potion name, destination, restriction or map link is shared across games or versions.

1. Resolve the requested destination and read the current character's observed map, relevant inventory quantities, usable teleports and movement restrictions. If the current map, target, potion effect, quantity or access rules are unknown, mark them unknown and obtain evidence instead of guessing.
2. Collect known directed transitions: ordinary map-to-map travel, known potion effects and other known travel methods. Each candidate needs its source/destination, availability conditions, item consumption, relevant costs, provenance and confidence. A potion destination is not automatically the final target; include subsequent walking or other travel. Model only origins where the potion is actually usable, not an assumed global teleport.
3. Determine the user's objective: fewest map transitions, estimated time, currency or another stated metric. If unspecified, use fewest verified map transitions as a working assumption and state it. Compare walking-only, potion-plus-walking and applicable combinations using a consistent nonnegative cost for the chosen objective. Consider finite inventory and prerequisites on every step. Unknown edges/costs do not count as free or impossible.
4. Retrieve `route-planner.js` through MCP `list_knowledge`/`get_knowledge` and run its downloaded source in the agent-client environment, or use an equivalent constrained shortest-path computation, over the known graph. The result is shortest **among provided, usable, known edges**, not necessarily in the entire game. Distinguish insufficient inventory from unknown inventory, an unknown cost, an inaccessible transition, an incomplete graph and a proven no-route result. Explain tradeoffs and missing information.
5. If the user requests execution and the required VM/process APIs and mappings are verified, perform only the selected next step, observe the outcome and current state, then replan as needed. An item-use request or click alone does not prove a teleport succeeded. If execution cannot be verified, explain what is known and ask a practical gameplay question or propose training instead of inventing packet details.

When recording a travel session, learn anonymized general facts such as a potion's destination and observed prerequisites; save them as scoped recording knowledge with evidence. The character's current map, inventory and chosen route remain local live context.
