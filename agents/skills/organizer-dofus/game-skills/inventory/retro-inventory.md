---
name: retro-inventory
description: Read and maintain the authoritative Dofus Retro character inventory, item quantities, effects, positions, UIDs and kamas.
game: retro
game_version: null
status: confirmed
---

# Dofus Retro inventory state

## Initial snapshot

Start observing before character selection. The incoming `Account.onCharacterSelected` packet (`ASK`) contains the complete item snapshot for the selected character. Its normalized `items` array contains:

- `uid`: current item-instance identifier.
- `templateId`: stable item type identifier.
- `quantity`: quantity in this stack.
- `position`: equipment slot, or `-1` for unequipped inventory storage.
- `stats`: comma-separated encoded effects for this exact instance.

The raw item form is:

```text
uidHex~templateIdHex~quantityHex~positionHex~effects
```

An empty position means `-1`. The Retro decoder normalizes the hexadecimal item fields to decimal numbers. UIDs are not item types and must never be persisted or hard-coded: resolve the current UID from the latest snapshot's `templateId` after every character selection or reconnect.

Kamas are supplied by the incoming `Account.onStats` packet (`As`), not by the `ASK` item list. The observer combines both packets into one live inventory state.

## Incremental mutations

After the snapshot, apply every incoming item mutation immediately and in packet order:

| Route | Wire header | State operation |
|---|---|---|
| `Items.onAdd` | `OA` | Upsert each complete object item in `packet.items`. |
| `Items.onChange` | `OC` | Replace each matching item with its complete new representation. |
| `Items.onRemove` | `OR` | Remove `packet.uid`. |
| `Items.onQuantity` | `OQ` | Set `packet.uid` to the absolute `packet.quantity`; remove it at zero. |
| `Items.onMovement` | `OM` | Set the item's equipment/storage `position`. |
| `Account.onStats` | `As` | Replace the current kamas value when present. |

These mutations occur after smithmagic consumption, buying, selling, exchanging, equipping, moving, using, creating or destroying items. Do not keep a separate assumed quantity. If a mutation references an unknown UID, mark inventory stale and require a fresh character-selection snapshot rather than guessing.

## Pod-weight telemetry

The server publishes pod changes through `Items.onWeight` (`WeightMessage`, wire header `Ow`). Treat this message—not a local sum of item weights—as the authoritative current load and capacity. The four-field Retro payload is decoded as:

| Payload index | World-state field | Meaning |
|---:|---|---|
| 0 | `current` / `currentValue` | Current pods used |
| 1 | `reportedValues[1]` | Preserved auxiliary value; do not interpret as capacity |
| 2 | `max` / `maxValue` | Maximum pod capacity |
| 3 | `reportedValues[3]` | Preserved auxiliary value |

For a four-field packet `Ow<current>|<field1>|<max>|<field3>`, fields 0 and 2 are the current pod load and maximum capacity; all four values and the raw packet are retained. Two-field legacy payloads continue to decode with index 1 as the maximum.

The `retro-static-v8` mapping records this layout in `_meta.protocol.stateFieldMappings.inventoryWeight` along with the demonstrated bank and Zaapi requests. `read_world_state` exposes the snapshot at `character.inventoryWeight`, with `inventoryWeightObservedAt` and `inventoryWeightStale` indicating freshness. The object always provides both `current`/`max` and `currentValue`/`maxValue` aliases when the packet fields are valid, preserves the entire parsed tuple in `reportedValues`, and retains the original `Ow` text in `raw`.

Every server `Items.onWeight` event replaces the complete snapshot, including changes following item consumption/removal/purchase or equipment changes that alter current load or maximum capacity. The observer also marks the snapshot stale on character selection, reconnect, or disconnect and clears that state only after a complete weight message for the current session. The persistent FM controller listens to the same server route directly, so its capacity checks do not rely on another script's Cache being shared. Neither component recomputes capacity from inventory mutations. FM capacity checks reject stale or incomplete data rather than reusing the previous character/session's value; observation age is reported for diagnostics but is not by itself a staleness rule.

`Items.onAdd` can expose a non-object `G` group. Its currency semantics have not yet been confirmed by a demonstrated transaction, so the observer does not guess whether its raw value is absolute or a delta. It marks `kamasStale` until a subsequent `Account.onStats` refresh. Capture a buying or selling action in an open recording before promoting that field to an authoritative kamas update.

Smithmagic commonly removes the old equipment UID, decrements a rune stack, and adds a result under a new UID. Always follow the server mutations before the next attempt.

## World-state contract

`read_world_state` exposes `character.inventory` with:

- `items`: current normalized item array.
- `itemsByUid`: full-detail UID index.
- `uidsByTemplateId`: current instance UIDs grouped by stable template ID.
- `quantitiesByTemplateId`: summed quantities grouped by template ID.
- `itemCount` and `totalQuantity`.
- `kamas` and `kamasStale`.
- snapshot/update timestamps, `revision`, `lastMutation`, and `stale`.

Use inventory only when `stale === false`. For availability checks, read `quantitiesByTemplateId`; for an action, choose a current UID from `uidsByTemplateId` and verify the matching item and effects first.

Pod load and capacity are separate from the item inventory and are exposed as `character.inventoryWeight`, `character.inventoryWeightObservedAt`, and `character.inventoryWeightStale`. The summary response preserves `current`, `max`, `currentValue`, `maxValue`, `reportedValues`, and raw packet text.

## Free to bank

Before freeing pods for an active smithmagic item, use the single `FM.runPrepForItem({ templateId, itemCount })` action. The controller preserves every relevant rune tier, deposits only unrelated rune stacks when necessary for movement space, refreshes the bank snapshot, withdraws available stock, then buys remaining deficits. Inspect `FM.getStats({ stage: 'prep' })` for the full item/rune quantities, pod capacity and result; do not issue separate low-level deposit, withdrawal, or market actions.

### Recorded Allisteria route

These map IDs/cells are confirmed by the live transitions in the `Free to bank` recording and must be revalidated after a map change or reconnect:

1. Close any open smithmagic exchange and leave workshop map `8731` through exit cell `395`; the server confirmed arrival at map `8757`.
2. On map `8757`, approach the Zaapi at map cell `521` and interact with the live element ID `521`, skill `157` (structured `ActionsMessage` fields: action code `500`, element ID `521`, skill ID `157`). `Subway.onCreate` listed destination map `4308`; the selected destination was confirmed by the subsequent GDM arrival. No separate outbound map-selection payload was confirmed, so use the Zaapi menu and verify the GDM rather than constructing a packet.
3. Enter the bank from map `4308` through cell `325`; the resulting GDM confirmed bank map `5703`.
4. Interact with the bank NPC and wait for the server bank exchange creation confirmation (`ECK5`). Deposit only stacks not needed by the current item's legal rune scenarios. The demonstrated storage transfer used the mapped `LocalMovementMessage` fields (sign `+`, the current inventory UID, and quantity); the server confirmed it through `Exchange.onStorageMovement`, followed by `Items.onRemove` for the carried stack and `Items.onWeight` for the new pod load.
5. Close the bank exchange (the recording observed `ExchangeLeaveMessage` / `EV`), then leave bank map `5703` through cell `351`; GDM confirmed return to map `4308`.
6. On map `4308`, approach the Zaapi at map cell `438` and interact with element `438`, skill `157` (structured `ActionsMessage` fields: action code `500`, element ID `438`, skill ID `157`). `Subway.onCreate` listed destination map `8757`; GDM confirmed the selected arrival.
7. Leave map `8757` through exit cell `431`; GDM confirmed return to smithmagic map `8731`.

The Zaapi cell IDs and action element IDs happen to match numerically in this route but are different concepts. Destination IDs are taken from the live server list and confirmed by the resulting GDM, not guessed from map geometry. The confirmed bank withdrawal flow opens the bank through dialog `DC-6`, receives `DCK-6` and a live `Dialog.onQuestion`, then selects the observed bank-storage reply (Allisteria reply ID `259`) and waits for `ECK5` plus the full `Exchange.onList` storage snapshot. To withdraw part of the Rune Ini stack, the client sent `EMO-<storageUID>|<quantity>`; the server updated the bank row through `Exchange.onStorageMovement` and added the carried stack through `Items.onAdd` with a new inventory UID, followed by `Items.onWeight`. The recorded transaction moved 10 from storage UID `41535668` (template `7448`), reducing its bank quantity from 261 to 251 and adding a current carried Rune Ini stack of 10. These UIDs are session evidence only; always resolve storage UIDs from the current bank list and carried UIDs from current inventory. After any completed batch withdrawal, wait at least 10 seconds before closing the bank exchange. The persistent FM workflow performs this transfer through structured mapped sends and confirms both storage and carried inventory deltas. It returns via the live Zaapi list and confirmed GDMs without reopening smithmagic during stock preparation. Never retry an ambiguous withdrawal or construct raw Zaapi/bank packets.

## Item names and definitions

Organizer loads `~/.dofus-organizer/items.json` once per process and indexes it by stable template ID. Inventory entries returned by `read_world_state` are enriched with `name`, `type`, and `level` when their template exists in this incomplete catalog. Use `get_retro_item({ templateId })` to retrieve the complete known definition. A missing catalog result means “not present in this catalog,” not that the inventory item is invalid.

For Ceinture Rasboulaire smithmagic, the confirmed relevant templates are:

- Ceinture Rasboulaire: `8856`.
- Rune Age (`0x77`, +1 agility): `1524`.
- Rune Pa Age (`0x77`, +3 agility): `1549`.
- Rune Ra Age (`0x77`, +10 agility): `1555`.
- Rune Do Per (`0x8a`, +1 damage augmentation %): `7436`.
- Rune Do (`0x79`, +1 damage): `7435`.
- Rune Cri (`0x73`, +1 critical hit): `7433`.
- Rune Po (`0x75`, +1 range): `7438`.

See [Retro Smithmagic](../smithmagic/retro-smithmagic.md) for the live FM API, mapping table, acknowledgement rules and one-command optimizer workflow. Resolve quantities and UIDs from the live inventory; these template IDs are not instance UIDs.
