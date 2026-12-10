# Observing and retaining state

Start with `list_contexts` and `read_world_state`. Use existing confirmed mappings during ordinary operation; mapping/schema/dump investigation is recording-scoped. If an unknown mapping blocks the task and no recording is open, tell the user to open one and stop investigating. Ask what Self facts are useful; choose a small set of verified fields from specific live message types. Avoid treating the last actor in a map packet as Self without a confirmed identity link. Track provenance and timestamps, and invalidate facts as the character, server or connection changes.

## Identity packet discovery for new versions

If the selected-character identity packet is unclear, ask the user for the exact character name they are selecting or have selected. In the same open recording session, first review compact packet evidence, then search captured payloads for that name case-insensitively in both directions. Do not search only mapped semantic types: the name-bearing packet may be unmapped, obfuscated or falsely mapped. Inspect matching packets one by one, compare their current-version schemas, and correlate the character ID with the outgoing selection request and the matching actor in the fresh map snapshot. Treat the name as a packet-search clue, not proof of Self; never reuse a prior connection's cached name as fresh identity.

## Retro first-world initialization

The incoming `Account.onCharacterSelected` response initializes the selected character's identity, level and equipped-item snapshot. `Account.onStats` initializes XP, currency, points, life/energy and characteristics only when that message is observed; absent stats are unknown, not zero. GDM supplies the current map, and a GM actor row whose actor ID exactly matches the selected character ID supplies its cell and direction. GDK marks the map load complete. When the selection response and matching GM row are fresh, the observer can establish Self position without a manual movement. If the selection response or actor match is absent, retain the missing identity/position rather than choosing an actor by order or proximity.

## Unity initial world state

The observer handles `CharacterSelectionEvent` for selected identity/basic character data and the confirmed World `CharacterSelectionRequest.character_id` for the freshly selected ID. The request alone does not establish a fresh name or level; do not reuse a prior session's name. `CharacterCharacteristicsEvent.stats` supplies characteristics. Characteristics may arrive before the first map snapshot; retain them pending a fresh selected ID or unique account-matched actor, then attach them to that candidate. `MapComplementaryInformationEvent` supplies the map and actors; use the selected identity ID or current process-account match to identify the actor before setting position. On a new VM session, mark prior identity, stats and position stale until fresh packets arrive. A Unity World recording started soon after connection includes bounded startup pre-roll, which can retain the early character-list packet for evaluation.

## Retro character initialization

On Retro, the server `Account.onCharacterSelected` response is the selected character source for ID, name, level, appearance and equipped items. `Account.onStats` fills the structured stats snapshot when that packet is actually received. GDM initializes the current map, and a GM actor row with the selected character ID initializes cell/direction. Do not wait for a manual movement to identify Self when the selection response and a matching live GM actor are present. Stats absent from `read_world_state` remain unknown; a blank/unknown Basics message is not a zero-stat snapshot. The observer also keeps initial weight, spells, restrictions, specialization and mount-XP routes when those packets arrive.

The following is a pattern, not a ready-made packet mapping. Replace the predicate and extraction with verified game/version-specific logic. It keeps one latest fact per selected key, with a 24-hour expiry; it does not keep packets or event histories. `read_cache` can retrieve `self` while this observer is running.

```js
const DAY = 24 * 60 * 60 * 1000;
function prune(facts, now) {
  for (const key of Object.keys(facts)) {
    if (!facts[key] || now - facts[key].observedAt >= DAY) delete facts[key];
  }
  return facts;
}
function extractVerifiedFacts(packet) {
  // Return only verified scalar facts, e.g. { level: 42 }, for matching packets.
  // An empty object is intentional until mappings and identity are established.
  return {};
}
Net.any(packet => {
  const now = Date.now();
  const facts = prune(Cache.get('self', {}), now);
  const selected = extractVerifiedFacts(packet);
  for (const [key, value] of Object.entries(selected)) {
    facts[key] = { value, observedAt: now, source: packet.mappedType || packet.handler || packet.type };
  }
  Cache.set('self', facts);
});
setInterval(() => Cache.set('self', prune(Cache.get('self', {}), Date.now())), 60 * 1000);
```

Filter expired values when consuming them too: the observer may have stopped or the application may have been offline. If identifying fields require an actor ID, establish that link first and record its evidence. For useful queries across multiple characters, inspect each account/realm separately and combine only explicitly selected facts in the agent's external context.

## Example: last observed sales-channel speaker

For Unity the checked-in `world/chat.proto` declares `ChatChannelMessageEvent`, `sender_name` and `channel`, and defines `SALES = 5`. Confirm the current realm's mappings for the event and fields before starting this example. It records only the latest sender and observation time, not chat text or a packet history:

```js
const DAY = 24 * 60 * 60 * 1000;
function expireLastSpeaker() {
  const last = Cache.get('last_sales_speaker');
  if (last && Date.now() - last.observedAt >= DAY) Cache.delete('last_sales_speaker');
}
expireLastSpeaker();
Net.register('ChatChannelMessageEvent', packet => {
  try {
    if (packet.from !== 'target') return;
    const chat = packet.asMappedObject();
    if (chat.channel !== 5 || !chat.sender_name) return;
    Cache.set('last_sales_speaker', { name: chat.sender_name, observedAt: Date.now() });
  } catch (error) {
    Debug.error('Chat observer: ' + String(error.message || error));
  }
});
setInterval(expireLastSpeaker, 60 * 1000);
```

Call MCP `read_cache` for the same game/hash/script ID and check `observedAt` against the current time before answering. Absence means no matching packet was retained, not that nobody spoke. `packet.from === 'target'` uses Unity's actual incoming-direction spelling. If fields remain obfuscated, identify and verify them before adapting this code.

For Retro the bundled route table currently identifies `cM` as manager `Chat`, handler `onMessage`; the parsed `message` is chat text. The commercial channel value is not established by the bundled mapping. Replace the placeholder **only after verifying the Retro channel** from live evidence or external sources:

```js
const SALES_CHANNEL = 'SET_VERIFIED_RETRO_CHANNEL';
const DAY = 24 * 60 * 60 * 1000;
function expireLastSpeaker() {
  const last = Cache.get('last_sales_speaker');
  if (last && Date.now() - last.observedAt >= DAY) Cache.delete('last_sales_speaker');
}
expireLastSpeaker();
Net.any(packet => {
  try {
    if (packet.fromType !== 'server' || packet.manager !== 'Chat' || packet.handler !== 'onMessage') return;
    if (packet.channel !== SALES_CHANNEL || !packet.senderName) return;
    Cache.set('last_sales_speaker', { name: packet.senderName, observedAt: Date.now() });
  } catch (error) {
    Debug.error('Chat observer: ' + String(error.message || error));
  }
});
setInterval(expireLastSpeaker, 60 * 1000);
```

Check the current Retro mapping rather than assuming its routes stay unchanged. Use separate script IDs for Unity and Retro and for different realms.
