---
name: retro-fm-explore-budget
description: Reusable cost-aware smithmagic exploration using a tracked Kamas-and-rune Explore Budget.
game: retro
game_version: null
status: confirmed
---

# Explore Budget workflow

An **Explore Budget** is the fresh Kamas balance plus the live inventory of relevant items and runes at the start of an experiment. It is a ledger, not an instruction to spend everything blindly. Existing rune stacks are in-kind capital; spend cash only when the selected strategy needs a rune that is no longer held. The hard rune purchase limit is **400,000 Kamas per unit for every mapped rune type**.

## Reusable procedure

1. **Snapshot truth and inventory.** Read `FM.status()` and `FM.queryItems()`. For each item template, use `organizer-dofus_get_retro_item` / `items.json` for its complete `statsTemplate` and maxima. Read each instance's live stats separately. A template effect missing from one instance is zero on that instance; it does not remove the effect from the template. Do not reinterpret an extra live effect as a template effect without a confirmed mapping.
2. **Start the budget.** With fresh inventory and `Account.onStats`, call `FM.beginExploreBudget({ budgetKamas: status.inventory.kamas })`. This records starting Kamas and rune quantities; confirmed market buys and runes used in confirmed fusions are added to its ledger. The available cash for a buy is bounded by both the current wallet and the unspent starting allocation.
3. **State the target.** Default “perfect/max stats” means each mapped effect reaches its `items.json` maximum. The planner reports natural max separately from the current instance value. Do not silently substitute a 90% threshold.
4. **Use inventory capital first.** The current baseline policy prefers an already-held rune that can advance a deficit, then selects a strong increment that fits under the natural max. This tends to reduce market spend and number of attempts. It is a starting heuristic, not a proven globally cheapest rune choice; compare price per stat increment and rune weight when market offers are available.
5. **Run one long strategy job, then analyze its completed result.** Call `FM.startStrategy()` once. The persistent FM controller stages the item/rune, waits for each server result, chooses the next rune from updated effects/reliquat, and loops for up to 10 minutes. The outer agent analyzes the full result only after the job finishes. Each confirmed rune placement is followed by a randomized 500–3,000 ms wait before the fuse. Record before/after stats, rune quantity, Kamas, outcome, and collateral deltas. Continue from the new UID after SC, SN, or an acknowledged EC. Regression is data for the next decision, not a strategic stop.
6. **Use reliquat as a candidate discount.** Estimate net reliquat from the weight removed by collateral stats minus the weight of the rune that landed. Low-weight rune progress may consume this remaining weight without further stat loss. The available Retro state feed does not expose a verified persistent reliquat counter, so record this as an estimate and do not assume it survives moving, closing, or reopening the exchange.
7. **Restock only when needed.** If the planned rune stack is empty, `FM.startStrategy` requests one unit through `FM.BuyRunes`, checks the live offer against the 400,000-Kamas hard cap and remaining Explore Budget, then returns to the smithmagic interactive. A price above the cap or insufficient cash is a strategic stop. Never retry an ambiguous purchase; reconcile live inventory and kamas first.
8. **Resume after full strategy completion.** A `strategy_timeout` means analyze the completed 10-minute run and, if appropriate, start another strategy from fresh status. `FM.optimizeToMax()` remains available for one short batch of up to eight fusions when running a brief controlled comparison. Resolve current UIDs after every reconnect or craft. The smithmagic dialog stays open across normal fusions; close it only when leaving to buy runes or another external task.
9. **Close the record.** Summarize the final stats against catalog maxima, total confirmed purchases and Kamas spent, runes consumed from starting inventory, observed SC/SN/EC rates, estimated reliquat use, and any unachievable natural-max increments. Close the ledger with `FM.endExploreBudget()` when the exploration session is done.

Only server-confirmed game state is used for budget accounting. Unknown map state, stale inventory, unverified mapping, ambiguous acknowledgements, or unavailable market/map data are technical blockers requiring recovery; they are never treated as a successful craft or purchase.

## Strategy notes drawn from `./ZFM/`

- `articles/3.html` describes the three decision factors as outcome, priority, and reliquat. It recommends raising useful lines progressively rather than perfecting one line while the rest of the item is weak; it also explains that lowering a heavy line can make subsequent runes easier.
- `videos/6.txt` (Dofus 1.29/Retro-oriented) explains rune weight, the pool created when a heavier stat is removed than the rune that lands, keeping useful low-weight lines as sinks, and leaving Over/Exo work until the end because later runes tend to target over/exo stats.
- `articles/4.html` contains a rune-weight table. Treat it as a reference only; confirm a weight against the active Retro rules before using it in automation. Newer Dofus sources such as the modern reliquat UI discussion are not proof of identical Retro behavior.
- `videos/1.txt` focuses largely on Retro smithmagic profession leveling and low-cost XP; its job-level advice is not an item-maximization strategy. `articles/2.html` includes Transcendence/modern-version material and is not assumed to apply to Retro.
- Candidate cost measures for future experiments: Kamas per successful stat point; rune weight per stat point; observed collateral weight removed; and expected additional attempts after an SN/EC. A raw “strongest rune first” rule does not establish minimum Kamas cost.

## VM strategy function shape

`OLD_DEPRICATRED_JS.js` is a different codebase and is read here only as a functional-writing example. Its useful design pattern is a **single scheduled VM job** that builds a live effect/rune model, stages the item once, then loops: wait for the previous craft result, refresh effect deltas and the reliquat estimate, choose the next rune from that updated state, stage it, fuse, and repeat. The controller, not the outer agent, reacts to each result; the outer agent inspects the completed long run once and chooses the next strategy afterward.

For the current implementation, one `FM.startStrategy()` call starts that long VM strategy job. It keeps the smithmagic dialog open across normal fusions, does one item/rune/fuse transaction at a time, validates each returned UID and stats, and decides the next rune from the latest effect state. Each placement starts a sampled 500–3,000 ms rune-to-fuse delay. It returns after target/near-target completion, a price/funds stop, a technical blocker, or the 10-minute timeout. On a replacement-confirmed EC, it reconciles old in-memory exchange rows and puts the fresh replacement UID back into the still-open tool; closing is reserved for leaving to buy runes or another external task.

The legacy example also treats rune grade/weight and special/optional lines as strategy inputs, tracks failed attempts and credit, and uses a low-cost line as a balance aid. Those ideas become hypotheses here: compute from `items.json`, the active Retro rune mapping, fresh stock, and observed fusion deltas; do not copy its hard-coded values or wire calls. In particular, the historic script's fixed 300 ms pause is superseded by the current 500–3,000 ms randomized requirement.

## Rasboulaire sample — Explore Budget start snapshot

Captured from fresh Retro inventory for template `8856`, `Ceinture Rasboulaire du Rasboul`. The catalog definition has these ten effects and maxima: vitality 300, wisdom 40, agility 60, critical hits 6, damage augmentation 15, range 1, prospecting 15, earth resistance 10, water resistance 10, and damage 7. Live effect `0x70` appears on these instances but is outside that catalog template; it is left untouched and is never aliased to damage `0x79`.

| Current UID | Vita | Wis | Agi | Crit | Do % | Range | PP | Earth % | Water % | Do | Extra `0x70` |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `373581800` | 287 | 18 | 13 | 5 | 4 | 1 | 4 | 9 | 6 | 0 | 6 |
| `373581801` | 236 | 30 | 55 | 5 | 5 | 0 | 12 | 8 | 8 | 0 | 6 |
| `378715427` | 224 | 40 | 60 | 6 | 13 | 1 | 3 | 1 | 10 | 0 | 5 |

The per-instance zeroes above mean the stat is absent from that instance, not from the item template. In particular, damage `0x79` is a template stat even though it is absent on all three current instances; Rune Do `7435` can add it from zero. The middle belt has no Range instance stat; Rune Po `7438` can add its template Range from zero.

### Explore Budget at snapshot time

- Kamas: **8,840,170**.
- Rune Vi `1523`: 104; Pa Vi `1548`: 1,243; Ra Vi `1554`: 280; Pa Sa `1546`: 615.
- Rune Age `1524`, Pa Age `1549`, Ra Age `1555`: **0 each**.
- Cri `7433`: 171; Do `7435`: 365; Do Per `7436`: 393; Po `7438`: 100.
- Prospe `7451`: 105; Ré Per Terre `7459`: 53; Ré Per Eau `7560`: 22.

These stacks cover many expected Rasboulaire repairs, but the agility rune tiers are absent. Their live one-unit prices have not yet been compared, so do not declare the strongest tier the cheapest strategy.

### Observed fusion and strategy clue

One confirmed fusion used Rune Prospe `7451`: prospecting went `2 → 3`, while damage augmentation went `15 → 13` (SN/collateral loss). One Rune Prospe was consumed, no Kamas were spent, and the replacement belt UID became `375019398`. If using standard reference weights of 3 for Prospecting and 15 per Damage Augmentation point, this corresponds to an estimated `30 − 3 = 27` net reliquat. That estimate was not observed as a Retro UI counter and the exchange was later closed/reopened, so it is a clue for a future same-session test—not a guaranteed reusable pool.

After the Explore Budget began, Damage-first was a poor opener on the third belt. Four Rune Do attempts all left Damage at `0`; together they lowered Wisdom `40 → 26` and Vitality `224 → 174`. No Kamas were spent. A subsequent core-stat profile excluded Damage, Damage Augmentation, and Prospecting. Across its 25-fusion batch, Earth rose `1 → 9`, Water `7 → 9`, Vitality `172 → 254`, and Wisdom `25 → 33`; collateral left Agility at `52` and Critical hits at `5`. A following Ra Vi SN raised Vitality `254 → 284`, while Agility fell `52 → 50` and Wisdom changed `36 → 35`. The exclusion was a flawed experiment: collateral still damaged the omitted Damage Augmentation and Prospecting lines, which fell to zero. Future priority experiments must keep all template effects monitored, even while deferring particular rune lines. This profile cost 25 fusions and is not yet a cost-optimal result.

The prior Explore Budget ledger recorded **35 consumed rune units**, zero purchases, and zero Kamas spent. That stock snapshot was refreshed after reconnect. The following two eight-fusion runs were brief experiments, not the intended long strategy; the user later clarified that eight was not the long-run cap.

- **Full-template batch:** Damage-first retries left Damage at `0`; the belt ended at Vita `141`, Wisdom `34`, Agility `47`, Crit `5`, Damage% `1`, PP `0`, Earth `8`, Water `8`, Damage `0`.
- **Damage-deferred experiment:** Damage `0x79` was removed from the *choice set* for this comparison; it remained part of the catalog and was checked in the resulting instance stats. The batch raised Damage% `1 → 4` and PP `0 → 4`, while Vita fell `141 → 129`, Agility `47 → 45`, Water `8 → 7`, and Earth `8 → 7`. This is a measured profile, not yet a recommendation; future profiles must continue checking every template effect after the batch.
- Current batch budget use: Do `7435` ×4, Do Per `7436` ×6, Prospe `7451` ×6; cash spend and market purchases remain zero.

The source now offers `FM.startStrategy()` as one background run up to 10 minutes, plus `FM.optimizeToMax()` for an optional short comparison batch. It keeps smithmagic open through fusions and EC replacements, samples a 500–3,000 ms rune-to-fuse delay, and returns the full strategy analysis only after completion. Focused FM/API tests pass. These final API changes were made after the current Organizer runtime started and require a rebuild/restart before use.

### Live sample state after the recorded batches

| Current UID | Vita | Wis | Agi | Crit | Do % | Range | PP | Earth % | Water % | Do | Extra `0x70` |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `378715425` | 287 | 18 | 13 | 5 | 4 | 1 | 4 | 9 | 6 | 0 | 6 |
| `378715426` | 236 | 30 | 55 | 5 | 5 | 0 | 12 | 8 | 8 | 0 | 6 |
| `383989799` | 129 | 34 | 45 | 5 | 4 | 1 | 4 | 7 | 7 | 0 | 7 |

Kamas remain **8,840,170**. Rune Age `1524`, Pa Age `1549`, and Ra Age `1555` are still absent. The next planned Rune Ra Age restock was blocked: `Map.status()` had `connectionPosition: null`, and a one-cell `Map.move({ random: true, count: 1 })` failed with `SCRIPT_REQUEST_FAILED: Retro move 1/1 ended in send_failed`; navigator history says outgoing route `ùD` is absent from the versioned mapping. No Rune Age was purchased. A later context check showed no active world VM, then the user reconnected. The newest context is connected again, but the map position still lacks a client-correlation. **To investigate this, open a recording session.** Until movement is confirmed, market restocking remains blocked.

### First strategy comparisons to run

1. Avoid repeating the same heavy Damage rune after repeated zero-progress ECs. Compare the lower-weight-first pass against Damage-first data, using batches of at most eight fusions while keeping all template effects monitored.
2. Agility is `50/60` on the active sample and no Rune Age tiers are held. The next optimizer batch needs Rune Ra Age; market access is blocked until a fresh client-correlated map position is available.
3. Compare live Rune Age, Pa Age and Ra Age prices under the hard cap, then compare unit-price-per-point against rune-weight/attempt outcomes. Do not buy multiple tiers in advance.
4. Track whether collateral loss to the heavy `0x8a` line can be converted into low-weight target progress within the same uninterrupted smithmagic sequence.
5. Record when a discrete rune increment cannot land exactly on the natural maximum (for example, a +3-only Wisdom step). Keep natural-perfect and any overmage experiment separate; do not overmage automatically.

This Rasboulaire record is one sample. Reuse the Explore Budget procedure for another item only after loading that item's own `items.json` definition and confirming the active Retro effect/rune mappings.
