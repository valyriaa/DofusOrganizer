---
name: retro-smithmagic
description: Use the controller-owned Retro smithmagic FM API under the user's explicit instructions.
game: retro
game_version: null
status: confirmed
---

# Dofus Retro Smithmagic

Use the injected `FM` API in a connected Dofus Retro **world** VM (game ID `101`). Organizer starts one persistent FM controller per world VM. The agent-facing FM API has exactly four actions: `runPrepForItem`, `runStrategyForItem`, `runTrainingForItems`, and `getStats`. All bank, market, tool, item, rune, fusion, and budget operations are internal controller steps; never call low-level FM actions directly. Writes use only structured sends authorized by the active versioned Retro mapping. Never construct or send raw `GA`, `EM`, `EK`, `ER`, `EH`, `EV`, `Wu`, `DC` or `DR` packets.

## User-directed execution only

- Perform only the FM action the user explicitly requests. Do not independently inspect inventory, stats, runes, prices, maps, bank stock, strategy behavior, or past results; do not investigate or analyze unless asked.
- For a multi-item training request, send exactly one `FM.runTrainingForItems` signal. Do not send a separate prep or per-item strategy signal. The FM controller owns all required preparation/restocking, item runs, exchange cleanup, and result archives.
- After `training_started`, stop. Do not poll `getStats`, monitor logs, steer, restart, or review outcomes unless the user asks. Nonfatal item outcomes are handled by the controller. If the requested FM call itself returns a fatal/blocking result, relay it and stop without extra diagnosis. If Organizer reloads while the persisted batch remains `running`, reissue the same `trainingSessionId` to resume it.
- Use `FM.runPrepForItem`, `FM.runStrategyForItem`, or `FM.getStats` only when the user explicitly requests that action or asks for progress/results.

The separate **item-up budget** values only runes consumed by confirmed fusions, using the last confirmed bought unit price for each rune template on the current server. `PersistentCache` shares this price table across accounts/controllers for that server. Unknown rune prices use the hard 10,000-Kamas unit ceiling as a conservative estimate. Rasboulaire (`8856`) defaults to a consumed-rune ceiling of **120,000 Kamas**; set `maxItemUpBudgetKamas` in a new strategy or training request to choose that run's non-negative safe-integer ceiling, including a value above the default. A stable `itemBudgetId` represents one logical item; its ledger records the initial item fingerprint, latest confirmed fingerprint, and observed UID aliases. Confirmed `Items` mutations, exchange returns, and fusions advance the current UID without resetting the budget. After reconnect, the controller prefers the exact current UID, otherwise it rebinds only to one unique item with the saved exact stats fingerprint. Ambiguous duplicates or missing fingerprints on a progressed legacy item stop resume safely; never match by template order or approximate stats. Terminal `completed` and `fatal_error` batches release per-item identity locks for future batches without deleting or overwriting old ledgers, UID history, costs, run IDs, completion records, errors, or snapshots. A new standalone strategy can set a different ceiling with an explicit option while preserving the item's accumulated rune cost; a resumed training batch must keep its saved ceiling. This is a rune-valuation budget, separate from the Session Total Budget for cash outflow.

## Verified Rasboulaire effects and runes

For Ceinture Rasboulaire du Rasboul, item template `8856`, `items.json` is the source of the item effects and maxima:

| Effect ID | Effect | Catalog range (max target) | Rune template(s) and increment |
|---|---|---:|---|
| `0x7d` | Vitality | 251–300 (300) | Rune Vi `1523` +3; Rune Pa Vi `1548` +10; Rune Ra Vi `1554` +30 |
| `0x7c` | Wisdom | 31–40 (40) | Rune Pa Sa `1546` +3 |
| `0x77` | Agility | 41–60 (60) | Rune Age `1524` +1; Rune Pa Age `1549` +3; Rune Ra Age `1555` +10 |
| `0x73` | Critical hits | 4–6 (6) | Rune Cri `7433` +1 |
| `0x8a` | Damage augmentation % | 11–15 (15) | Rune Do Per `7436` +1; Rune Pa Do Per `10618` +3; Rune Ra Do Per `10619` +10 |
| `0x75` | Range | 1 (1) | Rune Po `7438` +1 |
| `0xb0` | Prospecting | 11–15 (15) | Rune Prospe `7451` +1; Rune Pa Prospe `10662` +3 |
| `0xd2` | Earth resistance % | 6–10 (10) | Rune Ré Per Terre `7459` +1 |
| `0xd3` | Water resistance % | 6–10 (10) | Rune Ré Per Eau `7560` +1 |
| `0x79` | Damage | 5–7 (7) | Rune Do `7435` +1 |

The prep calculation deliberately starts **every target effect at zero**, regardless of which item instances are currently carried. It uses the item template, not live item stats, to project stock for the requested item count. Fixed effects such as Range still receive their restoration rune. Prep targets a minimum stock of **30 units per relevant rune template**; existing carried quantities reduce the remaining bank/market deficit.

For Strat, live item effects come from the current confirmed item UID and its raw stats. A template effect absent from that instance is zero. In `retro-static-v8`, semantic damage `0x79` can be encoded on live inventory as `0x70`; use this alias only for templates defining `0x79` when canonical `0x79` is absent. Never merge other raw effect IDs without a confirmed mapping.

## Rune and item weights

Strat #1 uses its version-specific Retro weight profile. The ZFM material explicitly warns that some Retro rune weights differ from Dofus 2.0; the generic weight tables are not substituted for Retro values without validation. Weight per point estimates current item weight; the rune column is the total weight of one rune at that tier.

| Stat / rune family | Weight / point | Normal rune (+stat / weight) | Pa rune (+stat / weight) | Ra rune (+stat / weight) |
|---|---:|---:|---:|---:|
| Strength / Intelligence / Chance / Agility | 1 | +1 / 1 | +3 / 3 | +10 / 10 |
| Wisdom (Sa) | 3 | +1 / 3 | +3 / 9 | +10 / 30 |
| Vitality (Vi) | 0.25 | +3 / 0.75 | +10 / 2.5 | +30 / 7.5 |
| Pods | 0.25 | +10 / 2.5 | +30 / 7.5 | +100 / 25 |
| Initiative (Ini) | 0.1 | +10 / 1 | +30 / 3 | +100 / 10 |
| Damage % (Do Per) | 2 | +1 / 2 | +3 / 6 | +10 / 20 |
| Trap damage % (Pi Per) | 2 | +1 / 2 | +3 / 6 | +10 / 20 |
| Prospecting (Prospe) | 3 | +1 / 3 | +3 / 9 | — |
| Flat resistances (Earth, Water, Fire, Air, Neutral) | 5 | +1 / 5 | — | — |
| Percentage resistances (Earth, Water, Fire, Air, Neutral) | 4 | +1 / 4 | — | — |
| Trap damage (Pi) | 15 | +1 / 15 | +3 / 45 | — |
| Damage (Do) / heals (So) | 20 | +1 / 20 | — | — |
| Critical hit / summon / reflected damage (Do Ren) | 30 | +1 / 30 | — | — |
| Range (Po) | 51 | +1 / 51 | — | — |
| Movement points (PM) | 90 | +1 / 90 | — | — |
| Action points (PA) | 100 | +1 / 100 | — | — |

The controller reports unknown nonzero live effects as unknown, never as zero. Strat blocks writes when effect or rune weight coverage is incomplete. Candidate difficulty is a relative ranking, not a claimed success probability. The value switch reference is `rune increment × 20`; tiers above the natural maximum are never selected.

Strat #1 replans from every confirmed item replacement. A rune tier with repeated no-progress outcomes is temporarily deferred so other legal tiers can be tried, then becomes eligible again after the available tiers complete a retry cycle. Any observed item-stat or reliquat change clears stale deferrals because it changes the item's forging context. For live strategy stock, a tier needing 30 or fewer runes requires its actual estimated units plus the reserve; if the estimate plus reserve exceeds 30, Strat proceeds with at least 40% of that quantity and internally restocks when carried stock drops below the floor. This lets the strategy handle later rune replenishment rather than stopping just because the full projected stock is not carried. Strat continues revisiting unfinished effects until they reach target or the configured time limit; a few unchanged attempts do not permanently mark a stat as finished or impossible.

Retro movement for workshop, market and bank legs retries path planning and movement confirmation from fresh Self position, with bounded backoff inside the operation deadline. A late observer position/map-arrival confirmation is accepted without duplicating the previous movement request. If an exit cell is reached but its map transition is delayed, the controller steps away and re-approaches before retrying the transition. Workshop work-cell movement tries the remaining reachable candidates after a transient path failure. Exchange writes remain response-driven: an ambiguous fusion or purchase is reconciled from live state rather than blindly resent.

## Confirmed workshop and restock route

The observed Allisteria smithmagic tool actions use action code `500`; belt item type `10` uses skill `164`, boots type `11` use skill `163`. The current map's `interactiveElementId` and `interactiveCellId` are resolved by the controller; do not hardcode them for agent actions. The art-table approach-cell selector excludes diagonal cells relative to the interactive anchor and chooses the nearest reachable cardinally aligned cell outside the full table footprint. Other actors may share that walkable approach cell; actor occupancy alone must not reject it. Footprint, map walkability, reachability, interactive cells and map-transition exclusions still apply.

From smithmagic map `8731`, exit cell `395` was confirmed to arrive at market map `8757`. From `8757`, exit cell `431` was confirmed to return to `8731`. The controller uses those demonstrated transitions and the persistent Map navigator. On the Zaapi hub, bank-room entry cell `437` is blocked while approaching the Zaapi.

After every bank open, prep requires the current session's full `Exchange.onList` snapshot and a 1.5-second quiet period before resolving storage UIDs. Full-stack removal acknowledgement `EsKO-<storageUid>` is correlated with the current bank row and the inventory delta. A bank transfer is counted only after both sides are confirmed. Deposits/withdrawals remain in one open bank session, with a 1–3 second delay between transfers and a 10-second settle after the final withdrawal. Relevant rune templates are protected from automatic deposits; only unrelated runes may be deposited when needed to free pods. When the complete requested withdrawal exceeds available pods, batch prep withdraws the largest balanced set that fits, preserves the confirmed remainder in its bank snapshot, and does not buy that still-banked quantity. A later bank trip may refill only a requested template present in that snapshot.

Every FM preparation, strategy, or training run has a Session Total Budget for actual cash outflow, including confirmed rune purchases and observed wallet decreases such as Zaapi fees. Pass `sessionBudgetKamas` to set the total explicitly (`budgetKamas` remains a compatibility alias); when omitted, standalone prep/strategy use `maxItemUpBudgetKamas × itemCount`, and a training batch uses `maxItemUpBudgetKamas × selected item count`. The result is capped by the fresh wallet and **1,000,000 Kamas**. A new training session starts a fresh cap; resuming the same `trainingSessionId` restores its saved cap and spending. Separately, each confirmed fusion charges one consumed rune at its server-scoped last-bought unit price against that item's `maxItemUpBudgetKamas` ceiling. The public strategy target defaults to **95%** and accepts integer `targetPercentOfMax` values from **95–100**. The hard total-price caps are **10,000 Kamas for x1**, **50,000 for x10**, and **400,000 for x100**; they are fixed global purchase guardrails, not per-run overrides. The market policy uses x1 only when the cheapest listed x10 bundle total is **over 50,000 Kamas**; otherwise eligible x10/x100 tiers are compared by unit value. If no x10 reference price is listed, x1 is not eligible. Prep continues through each planned rune purchase when an individual buy is rejected or times out, recording unresolved purchases rather than blindly resending them. After the first pass, it closes the Big Store and recalculates carried stock, including timed-out buys. It reopens for one fresh market pass only if more than 20% of the target stock is still missing. An exact inventory and Kamas delta can confirm a purchase even when its market acknowledgement was missed.

## Agent-facing FM actions

These are the only four callable `FM` actions. Supply the requested action in one call; the persistent controller performs the necessary internal steps. Do not make extra `getStats` calls to inspect items, runes, prices, or progress unless the user requests them.

### `FM.runPrepForItem(options)`

One signal plans and prepares all required rune stock for an item. `templateId: 8856` defaults to the catalog Rasboulaire definition; other templates require the current item definition (`id`, `name`, `type`, `level`, `statsTemplate`). Prep does not require a target item instance and does not inspect live item stats. A multi-item training signal runs this planner once for the unfinished items before the first strategy, then lets the batch strategies draw from the carried stock and any confirmed bank reserve.

```js
const started = await FM.runPrepForItem({
  templateId: 8856,
  itemCount: 10,
  targetPercentOfMax: 95,
  budgetKamas: 500000 // optional smaller ceiling; default is min(fresh wallet, 1,000,000)
});
```

`itemCount` defaults to 10. The target defaults to **95%** of catalog maxima; use `targetPercentOfMax` from 95 to 100. Prep starts a new Session Total Budget capped by the lesser of the live wallet and **1,000,000 Kamas**; a smaller explicit `sessionBudgetKamas` may be supplied. When omitted, it derives the cap from the selected template's item-up default times `itemCount`. It plans from zero stats, adds a shared reserve and applies `MIN_STOCK_RUN_VALUE = 30` per relevant rune template. It opens the bank only when a complete same-context snapshot is unavailable, relevant requested stock remains there, or unrelated rune deposits are needed for pods. It withdraws as much confirmed available stock as fits while preserving the movement pod, recalculates uncovered deficits after bank transfers, and market-buys only quantities not covered by carried or known bank stock. Market requests are grouped into one visit under the fixed per-tier total caps (**x1: 10,000; x10: 50,000; x100: 400,000 Kamas**); a fresh market pass is considered only when reconciliation leaves more than 20% uncovered. It leaves the character on map `8757` and never opens smithmagic or fuses. It returns `prep_started`; use `FM.getStats({ stage: 'prep' })` only when the user requests a progress/result check. `dryRun: true` returns the plan without sending game actions. For a batch, do not call this separately; the batch performs one internal pass before starting item strategies.

### `FM.runStrategyForItem(options)`

One signal selects a current item instance, opens its confirmed smithmagic tool if needed, and starts the persistent response-driven strategy under its Session Total Budget. If more than one matching item is carried, pass `instanceIndex` explicitly only when the user requests a standalone item strategy. The strategy uses that item's live stats, performs acknowledged fusions one at a time, and internally handles bank/market restocking. Target defaults to **95%**; pass any integer `targetPercentOfMax` from 95 through 100. `maxItemUpBudgetKamas` defaults to the selected template's configured default (Rasboulaire: **120,000 Kamas**) and may be set per run to any non-negative safe integer. `sessionBudgetKamas` may set the separate total cash ceiling; when omitted, the default is the item-up ceiling for one selected item. `itemBudgetId` defaults from the starting UID and is returned by `strategy_started`; reuse it when resuming the same logical item. The controller resolves the budget to its current UID through the saved fingerprint, preserving its consumed-rune cost across reconnects and UID changes. An explicit option on a new standalone strategy updates that item's ceiling without resetting accumulated cost; a resumed training batch must keep its saved ceiling. The return is `strategy_started`; use `FM.getStats({ stage: 'strategy' })` for progress/results only when the user asks.

```js
const started = await FM.runStrategyForItem({
  templateId: 8856,
  instanceIndex: 0,
  targetPercentOfMax: 95,
  maxItemUpBudgetKamas: 100000,
  itemBudgetId: 'FM_Training-2026-11-24-Rasboulaire-A-uid-39864374',
  totalTimeoutMs: 600000
});
```

### `FM.runTrainingForItems(options)`

One signal starts a controller-owned sequential batch. The controller selects current UIDs once (by `itemUids`, or by `templateId`, `itemCount`, and optional `sortByEffectId`/`sortDirection`), assigns a distinct stable `itemBudgetId` to each starting item, runs one strategy per selected item, captures the full result/fusion snapshots, and clears the exchange before moving to the next item. Per-item budget/timeout/restock outcomes are archived and the batch continues through the remaining selected UIDs; only fatal unsafe state such as ambiguous pending writes, stale inventory, disconnect, or an unverified mapping halts the batch. When the batch completes normally, its item-budget bindings are released for a future batch; the historical ledgers and archives remain available.

```js
const started = await FM.runTrainingForItems({
  templateId: 8856,
  itemCount: 3,
  sortByEffectId: '7d', // lowest Vitality first
  targetPercentOfMax: 95,
  maxItemUpBudgetKamas: 120000,
  totalTimeoutMs: 600000,
  trainingSessionId: 'FM_Training-2026-11-24-Rasboulaire-Low3-95',
  patternScope: 'profession'
});
```

`training_started` acknowledges a new or resumed batch. Stop after this response; do not poll or steer the batch. A still-`running` batch resumes by reissuing the same `trainingSessionId` after reload. The controller retains complete per-run and fusion-by-fusion snapshots. Retrieve them with `FM.getStats({ stage: 'training', includeTrainingData: true })` only if the user later asks for progress or a report.

### `FM.getStats(options?)`

Read-only full snapshot, available only when requested by the user. `stage` accepts `all` (default), `prep`, `strategy`, or `training`; each response includes the controller/inventory snapshot plus preparation status/result, strategy status/result, training-batch progress/archives, item stats, rune quantities, the current server's last-bought rune price table, item-up budget, bank/market state, Kamas, and pod telemetry.

```js
const stats = await FM.getStats({ stage: 'all' });
```

No raw packet construction or low-level FM command is part of the agent-facing API. Relay the exact status or fatal error returned by the requested FM call; do not make extra diagnostic calls unless the user asks.
