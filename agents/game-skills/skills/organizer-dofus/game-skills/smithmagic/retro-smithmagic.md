---
name: retro-smithmagic
description: Inspect Retro inventory, plan and perform acknowledged smithmagic actions through the persistent FM API.
game: retro
game_version: null
status: confirmed
---

# Dofus Retro Smithmagic

Use the injected `FM` API in a connected Dofus Retro **world** VM (game ID `101`). Organizer starts one persistent FM controller per world VM. The methods are asynchronous: always `await` them. This API routes writes through the active versioned Retro mapping and structured encoders; never construct or send raw `GA`, `EM`, `EK`, `ER`, `EH` or `EV` packets. Rune-market sending requires `retro-static-v4` and an FM controller loaded from that revision; reconnect/restart Organizer after installing it.

For the reusable cash-and-inventory process and the Rasboulaire experiment ledger, also follow [`retro-fm-explore-budget.md`](retro-fm-explore-budget.md).

## Verified Rasboulaire effects and runes

For Ceinture Rasboulaire du Rasboul, item template `8856`, `items.json` is the source of the item effects and maxima. The normal perfect-stat target is the exact catalog maximum:

| Effect ID | Effect | Catalog range (max target) | Rune template(s) and increment |
|---|---|---:|---:|---|
| `0x7d` | Vitality | 251–300 (300) | Rune Vi `1523` +3; Rune Pa Vi `1548` +10; Rune Ra Vi `1554` +30 |
| `0x7c` | Wisdom | 31–40 (40) | Rune Pa Sa `1546` +3 |
| `0x77` | Agility | 41–60 (60) | Rune Age `1524` +1; Rune Pa Age `1549` +3; Rune Ra Age `1555` +10 |
| `0x73` | Critical hits | 4–6 (6) | Rune Cri `7433` +1 |
| `0x8a` | Damage augmentation % | 11–15 (15) | Rune Do Per `7436` +1 |
| `0x75` | Range | 1 (1) | Rune Po `7438` +1 |
| `0xb0` | Prospecting | 11–15 (15) | Rune Prospe `7451` +1 |
| `0xd2` | Earth resistance % | 6–10 (10) | Rune Ré Per Terre `7459` +1 |
| `0xd3` | Water resistance % | 6–10 (10) | Rune Ré Per Eau `7560` +1 |
| `0x79` | Damage | 5–7 (7) | Rune Do `7435` +1 |

The item instance's current effects are not a substitute for the item definition. If an effect appears in the `items.json` `statsTemplate` but is absent from a particular instance's live stats, that instance currently has zero of that effect. Effect `0x70` is outside the Rasboulaire template and must not be treated as an alias for damage `0x79`; unknown extra effects are preserved and not modified by the planner.

The Rune Age templates are known from the item catalog, but they are usable only when their stacks appear in fresh live inventory. Do not assume a purchase has arrived until inventory mutations show it.

## Start with fresh state

```js
const status = await FM.status();
if (status.game !== 'dofus-retro-world' || !status.connected) throw new Error('Connect a Retro world VM first.');
if (status.mapping.verified !== true) throw new Error('The active Retro mapping is not verified.');
if (status.inventory.stale !== false) throw new Error('A fresh authoritative inventory is required.');

const belts = await FM.queryItems({ templateId: 8856, limit: 20 });
const runeStacks = await FM.queryItems({
  templateIds: [1524, 1549, 1555, 7436, 7435, 1523, 1548, 1554, 1546, 7433, 7438, 7451, 7459, 7560],
  limit: 100
});
const plan = await FM.plan();
```

Start or resume an **Explore Budget** after checking fresh Kamas and inventory:

```js
const budget = status.exploreBudget?.active
  ? status.exploreBudget
  : await FM.beginExploreBudget({ budgetKamas: status.inventory.kamas });
```

The budget snapshot records its starting Kamas and rune quantities, confirmed purchases and consumed runes. Existing rune stacks are in-kind capital and are used before buying more. The global hard market ceiling is **400,000 Kamas per rune unit** for every mapped rune; callers cannot raise it. `FM.endExploreBudget()` closes the ledger without changing the wallet or inventory.

Inventory item UIDs are instance-specific. Select from the current `queryItems`/`status` result after every reconnect; never reuse a saved UID. `queryItems` supports `templateId`, `templateIds`, `nameContains`, supported `typeId`s, criteria, and a result limit. Rune inventory should be queried by template IDs; `typeId: 78` is not in the controller's supported `typeId` filter.

If several matching belts exist, select an `instanceIndex` explicitly. `setTarget` defaults to the catalog definition for Rasboulaire; other supported belts require their current item definition (`id`, `name`, `type`, `statsTemplate`) from `organizer-dofus_get_retro_item`.

## API reference and manual sequence

| API | Use |
|---|---|
| `FM.status()` | Read mapping verification, inventory freshness/revision/current UIDs, target, exchange contents, pending request and latest acknowledgement/outcome. |
| `FM.queryItems(options)` | Find current item instances and quantities. Check `candidateCount`, matches and returned UIDs. |
| `FM.setTarget({ templateId, instanceIndex, itemDefinition?, effectIds? })` | Select a current belt UID and catalog effects. Omit `itemDefinition` for Rasboulaire. |
| `FM.plan()` | Read current values from the live item instance, compare them to `items.json` maxima, show absent template effects as zero, list unresolved mappings, and choose the next held rune or a needed restock. Re-plan after every confirmed fusion. |
| `FM.openBelt({ templateId, instanceIndex, interactiveElementId, itemDefinition? })` | Open the belt smithmagic exchange using the current map's observed smithmagic tool ID. If `status.exchangeOpen` is already true, do not open it again. |
| `FM.putItem({ quantity? })` | Put the selected current belt into an already-open exchange. Default quantity is 1. |
| `FM.putRune({ templateId, quantity? })` | Put a currently held, mapped rune into the exchange. Default quantity is 1. |
| `FM.removeItem({ templateId, quantity? })` | Remove an item currently in the exchange by template ID; the controller resolves its current UID. |
| `FM.fuseOnce({ count?: 1 })` | Request exactly one fusion. It requires server-confirmed belt and rune placement. Batching is disabled. |
| `FM.close()` | Request closure of the open exchange; verify `exchangeOpen === false` and the close acknowledgement with `FM.status()`. |
| `FM.optimizeToMax(options?)` | Run one analyzed batch of up to 8 fusions toward exact `items.json` maxima. It continues after confirmed EC/SN outcomes and collateral regression. |
| `FM.startStrategy(options?)` | Start one background VM strategy that loops until its target/close target, a price/funds stop, a technical blocker, or its timeout (10 minutes by default). |
| `FM.strategyResult()` | Read minimal progress while that strategy is running; fetch its full result after it finishes. |
| `FM.optimizeTo90(options?)` | Compatibility option for an explicit 90%-of-maximum target. |
| `FM.beginExploreBudget(options?)` / `FM.endExploreBudget()` | Start or close a reusable cash-and-inventory ledger for an exploration session. |
| `FM.BuyRunes(type, quantity, options?)` | Buy a bounded number of a mapped rune, then return to the smithmagic map and a random reachable cell adjacent to its interactive. Lowercase alias: `FM.buyRunes(...)`. |

`openBelt` requires the actual `interactiveElementId` observed for the smithmagic tool on the current map; do not guess one. It returns `already_open` if the exchange is confirmed open, `needs_interactive_element` if the ID was not supplied, or `awaiting_server_ack` while opening. Other expected non-send statuses include `target_set`, `ambiguous_item`, `needs_item_selection`, `inventory_depleted`, `blocked`, and `send_rejected`.

For manual one-at-a-time work:

1. Confirm `mapping.verified === true`, `inventory.stale === false`, select the target, and confirm `exchangeOpen === true` (opening requires the observed current-map interactive ID).
2. Read `FM.plan()`. It uses the current item's `items.json` template as the effect/max truth; an omitted instance effect is zero only when the template defines that effect.
3. If the selected belt UID is not in `exchangeItems`, call `await FM.putItem({ quantity: 1 })`. If the planned rune is not there, call `await FM.putRune({ templateId, quantity: 1 })`.
4. These movement calls return after sending, normally with `status: 'awaiting_server_ack'`. Before continuing, use `FM.status()` until the pending operation clears and the exact UID/template/quantity is confirmed in `exchangeItems`. Stop on a rejection or timeout; do not blindly resend.
5. Call `await FM.fuseOnce({ count: 1 })` only after both placements are confirmed. The controller waits a random 500–3,000 ms from the server-confirmed rune placement before sending the fuse. Wait until pending clears, the craft outcome is observed, inventory revision advances, and `lastUidReplacement` identifies the old UID and a new current Rasboulaire UID. A request result or fuse-ready acknowledgement alone is not a completed fusion.
6. Re-read status and plan. A confirmed EC/SN or target-stat regression is logged but is not a strategic stop: continue from the observed replacement UID and replan. After a confirmed replacement, the controller reconciles the exchange's old item/rune rows in memory, keeps the smithmagic dialog open, and places the fresh replacement UID before the next rune. Never reuse the previous UID. Stop on an ambiguous acknowledgement, stale state, or a missing replacement because another write would no longer be safe.
7. Close the exchange with `FM.close()` when appropriate.

## Long strategy and analyzed batches

```js
// Select the item and open smithmagic once before starting.
const started = await FM.startStrategy({
  templateId: 8856,
  instanceIndex: 2,
  targetPercentOfMax: 100,
  totalTimeoutMs: 600000
});
// This strategyResult request is read-only and can be used to wait/check.
// It returns the complete effect/attempt analysis only after full completion.
const result = await FM.strategyResult();
```

`startStrategy` submits one long-running strategy job to the persistent FM controller. It performs the item/rune/fuse/acknowledge/replan loop in the VM for up to 10 minutes; the next rune decision is made from each server result inside the strategy, without outer-agent instructions per fusion. It returns `strategy_started` promptly. While running, `strategyResult()` exposes only minimal progress; inspect the full result after the strategy stops. Its default target is 100% of each `items.json` maximum; `targetPercentOfMax: 90` is an explicit near-max target. `totalTimeoutMs` accepts 60,000–600,000 ms.

Use `FM.optimizeToMax({ maxAttempts: 1..8, totalTimeoutMs: 5000..55000 })` for a deliberate short exploration batch that will be analyzed before another batch. The strategy interface and the batch interface share the same response-driven fusion logic. `optimizeTo90` remains the compatibility short-batch variant for an explicit 90% target.

The strategy refuses stale inventory, unverified mappings, an already-pending action, a closed exchange, unexpected/duplicate exchange items, or unconfirmed acknowledgements. It continues after confirmed EC/SN outcomes and regressions, using each fresh replacement UID and the next plan without closing the smithmagic dialog. **After every acknowledged rune placement it waits a randomized 500–3,000 ms before fusing.** When a selected rune is out of stock, it uses `BuyRunes` at the global cap, checks Kamas against the active Explore Budget, and closes the exchange only to leave for the market; it reopens on return. Strategic stops are target/near-target completion, a price above cap, no available funds, or the configured 10-minute timeout. A missing mapping, missing route data, stale state, or ambiguous acknowledgement is a technical blocker to report and recover from. The full result includes attempts, restocks, and final plan.

## Running through a VM request handler

`FM` is injected into VM scripts, not Node.js scripts. A temporary request handler can expose one awaited action to `call_script`:

```js
Agent.onRequest(async request => {
  switch (request?.action) {
    case 'status': return await FM.status();
    case 'items': return await FM.queryItems(request.options || {});
    case 'plan': return await FM.plan();
    case 'setTarget': return await FM.setTarget(request.options || {});
    case 'open': return await FM.openBelt(request.options || {});
    case 'putItem': return await FM.putItem(request.options || {});
    case 'putRune': return await FM.putRune(request.options || {});
    case 'removeItem': return await FM.removeItem(request.options || {});
    case 'fuseOnce': return await FM.fuseOnce(request.options || {});
    case 'optimize': return await FM.optimizeTo90(request.options || {});
    case 'optimizeToMax': return await FM.optimizeToMax(request.options || {});
    case 'startStrategy': return await FM.startStrategy(request.options || {});
    case 'strategyResult': return await FM.strategyResult();
    case 'buyRunes': return await FM.BuyRunes(request.type, request.quantity, request.options || {});
    case 'beginExploreBudget': return await FM.beginExploreBudget(request.options || {});
    case 'endExploreBudget': return await FM.endExploreBudget();
    case 'close': return await FM.close();
    default: throw new Error('Unsupported FM action');
  }
});
```

For the long strategy, call the handler once with `action: 'startStrategy'`; it returns `strategy_started` while the persistent FM controller continues the full job. Later `strategyResult` requests only retrieve progress/final output; they do not resend a fusion or restart the strategy. Analyze the full attempt list once the status is `completed`. `optimizeToMax` and `optimizeTo90` are short-batch alternatives. For manual actions, continue only from the confirmed `FM.status()` state; do not create a packet sender or bypass the persistent controller.

## Rune market purchase workflow

```js
const result = await FM.BuyRunes(1557, 2);
// Equivalent rune-name form:
const sameResult = await FM.BuyRunes('Rune Ga Pa', 2);
// Explicit per-unit cap for another mapped rune:
const capped = await FM.BuyRunes(1549, 3, { maxUnitPrice: 1200 });
```

`type` is a mapped rune template ID or its exact catalog name (for example, `1557` or `'GA PA'`); it is not inventory type `78`. `quantity` is the number of **additional units** to buy in this call (1–20). Every mapped rune uses a **hard maximum of 400,000 kamas per unit**, including explicit `maxUnitPrice` options; an attempt to raise it is rejected before a market action. Caps are applied to the selected one-unit offer price, not the market-average price.

`BuyRunes` requires a verified active Retro mapping, fresh inventory and Account stats with current kamas. With an active Explore Budget, each confirmed purchase is debited from that snapshot; otherwise it will not spend more than the current wallet balance. It performs one market purchase of quantity `1` at a time, waits for the matching market-list update plus inventory and kamas deltas, refreshes the listing, and checks both the cap and available funds before each next unit. This is deliberate: the demonstrated buy mapping covers a one-unit purchase, so the helper does not send unobserved multi-unit purchase packets. If the cheapest one-unit listing exceeds the cap, it buys nothing further and returns `price_cap_exceeded`.

The one-call workflow is:

1. Record the current smithmagic map as the return destination. If the smithmagic exchange is open, close it with a confirmed `EV` acknowledgement.
2. Read `Map.exitCells()` and choose a random directional candidate; use `Map.changeMap()` and wait for a live map arrival. The market/NPC map is learned from that arrival, not from asset geometry.
3. If the Big Store is not already open, request it and require the `Exchange.onCreate` confirmation. If the market is already open, skip this request. If a prior market map and listing/category state are current, reuse them; otherwise refresh the server lists.
4. Verify the requested template is in the server's rune category (`typeId: 78`), fetch its current offer list and market average, and select the lowest one-unit listing under the cap.
5. Buy one unit through the structured FM controller. Wait for the server market-list update, the rune inventory quantity/add delta and the `Account.onStats` kamas change before counting that unit as purchased. Never retry an ambiguous or timed-out purchase automatically.
6. Stop at the requested quantity, price cap, out-of-stock condition, or any acknowledgement mismatch. Close the Big Store, return via the reverse observed map direction with the smithmagic map ID asserted, then choose a random reachable walkable neighbor of the smithmagic interactive cell and await movement confirmation.

The controller skips the outbound hop when the market is already open or the current map matches a market map learned earlier in the same VM session. It skips the category/list request when matching fresh results are already cached. When called on a known smithmagic map, it uses that map as the return destination and learns the adjacent market map live. If already on the market map after a reconnect, or if the return exit direction is not cached, supply route context rather than letting it guess:

```js
await FM.BuyRunes(1557, 2, {
  marketMapId: knownMarketMapId,
  smithmagicMapId: knownSmithmagicMapId,
  returnDirection: 'left',
  interactiveCellId: beltToolCellId,
  maxUnitPrice: 400000
});
```

`interactiveCellId` here is a **map cell ID** used to select the cell adjacent to the tool; it is not the interactive-element ID used by `FM.openBelt`. A previously confirmed market-open state, cached category list and fresh same-template item listing are skipped. `FM.status()` exposes `marketOpen`, learned map/return route, listed template IDs, live offers, average price, last purchase, current Kamas, and per-template caps.

Possible results include `completed`, `price_cap_exceeded`, `out_of_stock`, `rune_not_listed`, `needs_price_cap`, `needs_smithmagic_map`, `needs_return_route`, `ack_timeout`, `purchase_confirmation_mismatch`, `return_unconfirmed`, and `returned_but_not_near_interactive`. A timed-out buy may already have reached the server; inspect inventory, kamas and `lastMarketPurchase` before trying again.
