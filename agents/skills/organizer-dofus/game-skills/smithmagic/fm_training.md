---
name: fm-training
description: Prepare stock and run sequential, evidence-preserving Retro smithmagic training across requested items.
game: retro
game_version: null
status: confirmed
---

# FM_Training

## User-directed execution only

- Perform only the FM action the user explicitly requests. Do not independently inspect inventory, item stats, runes, prices, maps, bank stock, strategy behavior, or prior results; do not investigate or analyze unless the user asks.
- For a multi-item training request, send exactly one `FM.runTrainingForItems` signal with the requested template, count, ordering, target, and allowed item-up budget. The FM controller owns rune preparation/restocking, item strategies, exchange cleanup, and per-item archives.
- Do not send a separate prep or per-item strategy signal for a batch. Do not poll with `FM.getStats`, monitor logs, steer, restart, or analyze after `training_started`. Let the controller finish unattended. If Organizer/context reloads while its persistent batch is still `running`, reissue the same `trainingSessionId` to resume it. Retrieve or report archived results only when the user asks.
- Nonfatal per-item outcomes are handled by the batch controller; do not interrupt or manually retry them. If the requested signal itself returns a fatal/blocking result, relay that result and stop. Do not perform extra investigation to diagnose it unless asked.

Use this workflow when the user asks to train or compare Strat #1 across several Retro items. It uses the injected `FM` API in a connected Retro world VM (game ID `101`). The agent-facing operations are `FM.runPrepForItem`, `FM.runStrategyForItem`, `FM.runTrainingForItems`, and `FM.getStats`; for a multi-item job, send one `runTrainingForItems` signal and let the controller sequence items and archive their snapshots. Do not call low-level exchange, bank, market, inventory, or fusion methods. Never construct or send raw game packets. Follow [`retro-smithmagic.md`](retro-smithmagic.md) for item/rune data, mapping requirements, and FM action details.

## Training contract

- The training coordinator runs one strategy at a time. Never start another batch while prep, restocking, a strategy, or a training batch is active.
- Give all runs in one requested training batch the same unique `trainingSessionId`; each strategy invocation creates its own independent `runId`.
- Use `patternScope: 'profession'` unless the user specifically asks for item-only learning. Profession scope lets evidence transfer between item templates; item scope creates a narrower overlay.
- Use the requested `targetPercentOfMax` consistently across comparable runs. Public strategy runs default to **95%** and accept integer targets from **95–100%**; do not silently change the user's requested threshold.
- The **Session Total Budget** caps actual wallet outflow across a batch, including restocking and Zaapi fees. Pass `sessionBudgetKamas` to set it explicitly (`budgetKamas` is a compatibility alias); otherwise it defaults to `maxItemUpBudgetKamas × selected itemCount`, capped by the fresh wallet and the hard **1,000,000-Kamas** maximum. A new `trainingSessionId` starts a fresh session budget; resuming that ID restores the saved cap and spend rather than resetting either.
- The separate **item-up budget** compares strategy rune consumption, not market cash outlay. It is the sum of consumed rune counts per template multiplied by that rune's last confirmed bought unit price for the current Dofus server. Unknown prices are conservatively valued at the hard 10,000-Kamas rune-unit ceiling. Rasboulaire template `8856` defaults to an item-up ceiling of **120,000 Kamas**; pass `maxItemUpBudgetKamas` in a new training request to choose that batch's per-item ceiling, including values above the default. The item-up ceiling is distinct from the Session Total Budget. The chosen value is saved with the batch and must match when resuming it.
- Keep one stable `itemBudgetId` for each logical item throughout its batch, including physical UID changes and retries. The controller persists observed UID aliases plus an exact fingerprint of the latest confirmed item stats; after reconnect it rebinds a budget only when the current inventory has one unique fingerprint match. If multiple indistinguishable items match or a progressed item has no saved match, stop rather than transfer its budget to another belt. Terminal `completed` and `fatal_error` batches release identity locks but retain ledgers, UID history, costs, run IDs, manifests, errors, and archives. A `running` batch resumes with the same `trainingSessionId` and reconciles each unfinished logical item against fresh inventory. Standalone strategy retries continue using their existing budget unless the user requests a new batch.
- Last-bought rune unit prices are shared persistently by Organizer and keyed by server name. Only if the user asks to review prices, use `FM.getStats({ stage: 'all' }).controller.serverRunePrices`. Each run's `itemUpBudget` and attempt rows record consumed-rune counts, cost and price source; compare result quality against that cost only when the user asks for result analysis, not against a mandatory 100% finish.
- A batch makes one catalog-based prep pass for its unfinished items before the first strategy. It deposits unrelated rune stacks only when needed for pod space, withdraws available planned runes in a pod-aware batch, and sends all uncovered market requests through one grouped market visit. If relevant stock remains banked because it cannot all fit, that quantity is recorded as reserved bank stock; later bank trips are allowed only for requested runes confirmed in the same-context snapshot. A new controller or character selection requires a fresh bank read.
- The batch controller archives every strategy's complete stats and fusion snapshots. Do not retrieve or review them until the user asks; when asked, use the saved batch archive rather than manually sequencing per-item requests.
- When the user asks for analysis, distinguish incomplete/interrupted outcomes from completed outcomes. The pattern store accumulates observed attempts when a run is finalized; terminal partial or timeout runs may contribute recorded attempts, while a recovered interrupted run is marked interrupted without being finalized into pattern aggregates. Do not interpret this evidence unless asked.
- Keep the requested batch moving through every nonfatal per-item result. The coordinator runs one bounded strategy per selected logical item; `target_reached`, `item_up_budget_exhausted`, `no_legal_rune`, timeouts, and recoverable restock stops are archived for that item, then it clears the exchange and advances. On reload, resume with the same `trainingSessionId`; the controller resolves each unfinished item from its current UID or unique saved stats fingerprint and carries forward that item’s budget. It stops safely if the identity cannot be uniquely recovered. Do not launch manual per-item retries from the outer agent.
- A single `runStrategyForItem` can leave its item/rune staged after a terminal stop; the batch coordinator verifies and closes that exchange between requested items. For a manually resumed single-item run, verify fresh inventory, exchange rows, and `pending: null`; do not use low-level exchange cleanup or send a different UID while a stale item is staged.

## 1. Identify the training set

Do not inspect inventory before a batch. Pass the user's requested template and item count to `FM.runTrainingForItems`; the controller selects current UIDs. For Rasboulaire, use `sortByEffectId: '7d'` and `sortDirection: 'asc'` when the user requests the three lowest-Vitality belts. Do not independently rank or report item stats unless asked.

Choose a unique batch ID, for example `FM_Training-2026-11-23-Rasboulaire-A`, and pass it as `trainingSessionId`. Do not gather or log extra state proactively. If the user asks for a report, use the controller's saved batch archive.

## 2. Rune preparation is controller-owned

For a training batch, do not call `FM.runPrepForItem` separately. The batch coordinator runs one internal stock-preparation pass sized to the unfinished selected items, before starting the first strategy. It reuses the confirmed bank snapshot, preserves relevant bank stock when all of it cannot fit in carried pods, and buys only the portion not covered by carried or known bank stock. Per-item strategies retain pod-aware bank refills for any relevant stock left banked. Use `FM.runPrepForItem` only when the user explicitly asks for a standalone stock-preparation action.

```js
const prep = await FM.runPrepForItem({
  templateId: 8856,
  itemCount: 6,
  targetPercentOfMax: 95
});
```

When the user explicitly requests standalone preparation, use the requested count and target in one `FM.runPrepForItem` signal. Do not add an unrequested stock inspection or strategy run.

## 3. Run the selected items in one signal

Send one batch request. For Rasboulaire, specify lowest Vitality (`0x7d`) and the requested count. Each starting UID receives its own stable item budget ID, which follows replacement UIDs and cannot be reset by a retry.

```js
const started = await FM.runTrainingForItems({
  templateId: 8856,
  itemCount: 3,
  sortByEffectId: '7d',
  targetPercentOfMax: 95,
  maxItemUpBudgetKamas: 200000,
  sessionBudgetKamas: 500000, // optional explicit total cash ceiling
  totalTimeoutMs: 600000,
  trainingSessionId: 'FM_Training-2026-11-24-Rasboulaire-Low3-95',
  patternScope: 'profession'
});
```

`training_started` means the persistent coordinator accepted or resumed the batch. Stop after this response; do not poll `getStats` or steer the run. If interrupted by reload, reissue the same `trainingSessionId` to resume. The controller archives each run's full stats and fusion snapshots; retrieve them only if the user later requests results.

The coordinator archives each terminal run and safely clears the smithmagic exchange between items. Nonfatal item results do not stop the batch; only fatal unsafe states stop the whole session. Review archived snapshots only when the user asks for them.

## 4. Review evidence and patterns — only when requested

Only if the user asks for results or analysis, use the saved per-run responses and requested `strategyKnowledge` data to compare like-for-like evidence. Otherwise do not review or interpret the archive. The store reports each pattern's scope, context key, run and attempt counts, outcome counts, target progress rate, mean target gain/collateral loss/net weight/reliquat deltas, and sampled unit rune cost. Run summaries include item template/UID, target, status/reason, restocks, retry cycles, and timestamps. Per-attempt data includes the observed fusion outcome and item/stat/reliquat/weight/cost evidence available for that attempt.

Respect the pattern context: mapping version, weight-profile version, effect, rune tier, target band, value band, item-load band, reliquat band, and configured weights determine which observations are comparable. Do not merge evidence across different contexts as if they were the same result. Profession patterns are shared across templates only when their context matches; item-scoped patterns are overlays for their own template.

A pattern becomes confirmed only after at least **3 distinct finalized run IDs and 3 attempts** in that pattern context. A run contributes its recorded attempts when the optimizer finalizes it; some terminal results may be partial or timeouts, so check run status before comparing or describing the evidence. The store applies a run's evidence at finalization, so a pattern reaching its threshold during the third run becomes available to later planning, not retroactively to earlier attempts in that run. Treat unconfirmed patterns as observations, not established guidance. Candidate difficulty and observed outcomes are comparative evidence, not guaranteed success probabilities.

## Expected reports — only when requested

When the user requests a report, provide the following two tables **for each run**. Keep all stat values; do not collapse the per-fusion history into averages.

### Table 1 — fusion-by-fusion snapshots

One row per confirmed fusion. `Before stats` and `After stats` contain every tracked stat as `current/max`. Include the rune and observed outcome for that fusion.

| Run ID | Starting UID | Fusion # | Rune / outcome | Before stats (all stats) | After stats (all stats) | Kamas burned* (fusion / cumulative) |
|---|---:|---:|---|---|---|---:|
| `<run>` | `<uid>` | 1 | `<rune>` / `<outcome>` | `vitality …; wisdom …; agility …; …` | `vitality …; wisdom …; agility …; …` | `<incremental> / <cumulative>` |

### Table 2 — final stats against the requested target

One row per item. Each stat cell is `final current / 95%-goal (current % of max)`. Use the requested target in place of 95% when it differs. The goal is the controller's discrete target value, which may round up to the stat maximum.

| Run ID | Starting UID → final UID | Status | Fusions | Vitality | Wisdom | Agility | Crit. hits | Damage aug. | Range | Prospecting | Water res. | Earth res. | Damage | Kamas burned* (cumulative) |
|---|---|---|---:|---|---|---|---|---|---|---|---|---|---|---:|
| `<run>` | `<uid> → <uid>` | `<status>` | `<count>` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<current>/<goal> (<%>)` | `<cumulative>` |

`Kamas burned` is the fusion rune-cost valuation used by the per-item budget: show each fusion's incremental valuation and cumulative `itemUpCostAfterKamas`; use the final item's cumulative item-up valuation in Table 2. It is not market cash outlay. If the user asks for market spending too, report Session Total Budget cash outlay separately. Include the batch ID, requested target, attempt/outcome counts, and per-item status with the tables. Keep the archived full JSON available; do not add strategy analysis unless requested.

## Data access note

When the user requests an archive or report, `FM.getStats({ stage: 'training', includeTrainingData: true })` exposes the batch archive, including all per-fusion snapshots. Do not retrieve it proactively. The pattern cache is useful for continuing the optimizer's evidence, but it is not a substitute for the training archive.
