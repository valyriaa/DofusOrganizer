# Packet scripting: receive, construct and send

This reference describes the assembled `core/vm.js`, `core/net/games/{dofus,retro}.js`, `core/net/packet.js`, and the copy-code design in the development source `frontend/packet-script.js`. The latter is outside the assembled `orgpub` tree; do not assume a particular installed UI has the copy button. Replace illustrative types/values with ones verified from the current realm's live mappings, schema and capture. A send writes to the game server; defining a function does not send until called.

## Receive

```js
// Replace with the exact captured raw type URL or confirmed mapped type.
const packetType = 'CONFIRMED_TYPE_OR_TYPE_URL';
Net.register(packetType, packet => {
  try {
    const payload = typeof packet.asMappedObject === 'function'
      ? packet.asMappedObject() : packet;
    // Inspect only the fields needed for the task, not every complete packet.
    Debug.info('Observed ' + (packet.mappedType || packet.handler || packet.type));
  } catch (error) {
    Debug.error('Packet handler: ' + String(error.message || error));
  }
});
```

`Net.register(name, callback)` matches `packet.type` **or** `packet.mappedType`, and `Net.any(callback)` matches all packets on that VM connection, including locally emitted sends. Registering the same name again replaces that script's callback; another `Net.any` replaces its previous global callback. `Net.unregister(name)` removes a named registration, not the global `any` registration. Stop the script to remove all its handlers. The callback may be `async`; return/await its work and catch recoverable errors inside it. The runtime awaits each matching handler for one packet, but separate incoming packet events can overlap. Avoid slow awaits, reentrancy or uncontrolled concurrent sends inside a handler.

Unity emits `GamePacket` instances. `packet.type` is usually an obfuscated `type.ankama.com/...` URL for decoded world submessages; `packet.mappedType` is the known original leaf name when mapped, otherwise the raw type. `packet.from` is `client` for outgoing and `target` for incoming. `packet.realm` is `auth` or `world`; `packet.raw` is a Buffer of protobuf message bytes **without** the length frame. `packet.asObject()` returns the decoded obfuscated form; `packet.asMappedObject()` applies available type/field mappings and adds `@mappedType`. For world packets the decoded object is generally the Any inner message; auth is the wrapper with `request`, `response` or `event`. Decode failures and incomplete mappings can leave obfuscated fields or a wrapper instead of expected contents. Do not interpret `@mappedType` as proof every field is mapped.

Retro emits parsed plain objects, not `GamePacket`: typically `header`, `type`, `action`, `manager`, `handler`, `raw` (string), `fromType` (`client` or `server`) and decoded fields. `mappedType` is set from `message`. In `ChatMessageMessage`, parsing replaces `message` with the chat text; consequently `mappedType` is also the text. Use the verified `manager`/`handler`/`header` plus `Net.any` to identify chat, not `Net.register('ChatMessageMessage', ...)`. `channel`, `senderName`, `senderId`, and `message` are available on parsed chat. The checked-in Unity `chat.proto` defines `SALES = 5`; it is not evidence of a Retro channel value.

## Copy-code pattern and direction

`frontend/packet-script.js` builds a named `Net.register` receiver using the captured raw packet type and `asMappedObject()` when present. The generated receiver logs the whole payload; narrow it to task-relevant fields before using it as a long-running observer. Its direction rule identifies `direction: 'in'` or, when direction is absent, `from: 'target'/'server'` as incoming. **An incoming capture produces only a receive handler**; it does not generate a replay or `sendPayload` example. For an outgoing capture it also defines `sendCapturedPacket()` and comments out its invocation. Depending on available capture data, this function uses Retro raw text, Unity base64-to-hex raw replay, or an editable payload. Its Unity mapped helper removes `@type`/`@mappedType`; world payloads are keyed by request type, while auth payloads use the inner `request` and omit `uuid`. Byte arrays become `Buffer.from([...])`; bigints are rendered as strings; circular payloads cannot be copied.

A captured response/event is not automatically a valid client request. A raw outgoing packet may contain stale IDs, nonces or context. Use current mappings and protocol definitions to decide whether a request is valid; never infer an outgoing command solely from an incoming packet.

## Send API compatibility

All send calls are asynchronous and require an alive VM and connected network client. Catch their rejected promises. The VM forwards the arguments shown below; the first `type` argument to `Net.send` is **ignored by both current game clients**, so it does not select the protobuf/Retro message.

| VM call | Unity | Retro |
|---|---|---|
| `Net.send(type, data)` | An object is converted with `client.unwrap(data)` and sent; a string is interpreted as **hex-encoded unframed protobuf bytes**. | `data` is a Retro packet object with `message` plus encoder fields, or `{message, payload}` when a raw payload is supported. If `data` is `undefined`, the client uses the first argument as the object. |
| `Net.sendPacket(packet)` | Sends an actual `GamePacket`, frames it, and emits a client packet event. | Unsupported: Retro client has no `sendPacket`; reject/catch the resulting method error. |
| `Net.sendRaw(data)` | Unsupported: Unity client has `sendRawBuffer`, but the VM wrapper calls `client.sendRaw`, which Unity does not implement. Use `Net.send(type, hexString)` instead. | Converts `data` with `Buffer.from(data, 'utf8')`, sends raw text bytes and appends `0x0a 0x00`; emits a parsed client packet event. |
| `Net.unwrap(payload, uid)` | Constructs a `GamePacket`; **does not send it**. The wrapper's parameter names are misleading: the first forwarded argument is the payload, the second is the UID. | Unsupported: Retro has no `unwrap`. |
| `Net.sendPayload(payload, responseType, timeoutMs)` | Sends one request and waits for a matching response; see limitations below. | Unsupported: Retro has no public `sendPayload` method. |
| `Net.mappings()` | Returns the active realm's `RealmMappings`, if available. | Returns `undefined`: Retro client has no `mappings` getter. Use confirmed routes for ordinary actions; investigate `search_mappings` only inside an open recording. |
| `Net.close()` | Closes the proxy connection. | Closes the proxy connection. |

The wrapper declares `Net.unwrap(type, data)` but calls `client.unwrap(type, data)`. For Unity that means `Net.unwrap(payload, uid)`; the VM wrapper forwards only two arguments, so it cannot supply Unity's optional `customType` third argument. `Net.client` exposes the underlying client, but prefer the documented wrapper and don't assume undocumented internals are stable.

### Unity mapped world payload

The world data object has **one top-level request type key**. `GamePacket.from` uses `Object.keys(data).shift()`, so putting metadata or another key first changes the encoded type. Fields are inside that key, not beside it. For example, the checked-in `world/chat.proto` declares `ChatChannelMessageRequest` with `content`, `channel`, and repeated `object` (and channel `SALES = 5`). This is a schema illustration, not confirmation that the current version maps it or that sending it is appropriate:

```js
// Define only. Call with verified current mappings and intentionally chosen data.
async function sendWorldExample(content, channel) {
  const payload = { ChatChannelMessageRequest: { content, channel, object: [] } };
  await Net.send('ChatChannelMessageRequest', payload);
}

// Same payload as a constructed GamePacket, for explicit packet handling:
async function sendConstructedWorld(content, channel) {
  const payload = { ChatChannelMessageRequest: { content, channel, object: [] } };
  const packet = Net.unwrap(payload, -1);
  await Net.sendPacket(packet);
}
```

Unity looks up `WorldMessage`, unmapps the inner fields, encodes them into a protobuf `Any`, builds the request envelope with UID `-1` by default, and sends a length-prefixed protobuf frame. The client's first valid client-originated world request can teach it the wrapper request field; otherwise the mapping/schema fallback must identify it uniquely. `Net.unwrap` uses this connection-specific choice; `GamePacket.from(uid, 'world', 'WorldMessage', payload, Net.mappings())` is lower-level and does not automatically receive the learned field. `GamePacket.from` can also accept `{ 'type.ankama.com/OBFUSCATED': { obfuscated_field: value } }` for an unresolved inner type **if** that type exists in the loaded schema; a valid wrapper mapping and usable fields are still required. Unresolved does not mean understood.

### Unity mapped auth payload

For auth, provide the **inner request object**; the runtime constructs the `AuthMessage.request` wrapper and inserts `uuid` (by default `'-1'`). This is a shape from the checked-in `auth.proto`, not a promise the current obfuscated mapping is available:

```js
async function sendAuthPing() {
  await Net.send('AuthMessage', { ping: {} });
}
```

For both realms, use the field spelling actually exposed by the live mapped object/schema. The original protos contain a mixture of snake_case and camelCase. Do not pass an incoming `response` or an already wrapped full `AuthMessage` as the inner request. Reverse mapping is schema-based and may leave unresolved names unchanged; use only observed/verified obfuscated field names in that case.

An auth receive handler can register the currently observed wrapper type, then inspect the relevant response field:

```js
// Use the observed auth wrapper URL or confirmed mapped name for this connection.
Net.register('AuthMessage', packet => {
  try {
    if (packet.from !== 'target') return;
    const message = packet.asMappedObject();
    if (message.response && message.response.pong) Debug.info('Received auth pong');
  } catch (error) {
    Debug.warn('Auth receive failed: ' + String(error.message || error));
  }
});
```

If the wrapper is unresolved, register its observed raw URL and inspect verified obfuscated response fields instead. This example doesn't send a ping and does not assume each incoming auth packet is a pong.

### Unity raw replay

The copy-code generator converts its base64 capture of unframed bytes to hex; the Unity client converts hex back to bytes and adds a fresh length frame. `packet.raw` inside a VM is already a Buffer, so use its `.toString('hex')` directly. These are alternate inputs to `Net.send`, not Retro text:

```js
async function replayUnityBase64(packetType, capturedBase64) {
  const raw = Buffer.from(capturedBase64, 'base64');
  await Net.send(packetType, raw.toString('hex'));
}
```

For a reliable raw replay the bytes must be the protobuf **message**, not an already framed socket buffer. Raw Unity sends emit a separate dump event rather than the normal synthetic packet event; an active packet dump records those bytes. Verify direction and freshness before calling; a successful socket write does not prove the server accepted it.

### Unity request/response

```js
async function requestWorldExample(payload, expectedMappedResponseType) {
  try {
    const response = await Net.sendPayload(payload, expectedMappedResponseType, 3500);
    Debug.info('Response: ' + JSON.stringify(response));
    return response;
  } catch (error) {
    Debug.warn('Request failed: ' + String(error.message || error));
    return null;
  }
}
```

For world, `responseType` must match the received `response.mappedType`; the result is `asMappedObject()`. For auth, it must be the mapped **field name** under `response`, e.g. `pong` for the checked-in auth schema, not `Pong`; the result is that field's value. A falsy selected response value is ignored and the waiter continues. It checks server-originated decoded packets by type/field, **not UID**, and has one `#currentCb` slot per connection: serialize `sendPayload` calls and do not assume a matching packet is correlated with a particular request. Default timeout is 10,000 ms; a timeout or disconnect rejects. No waiter survives a disconnect. A missing/null `responseType` currently reaches an undefined `data` variable after initiating the send, so it can reject even though bytes were sent. For fire-and-forget use `Net.send`, not `sendPayload` without a response type. Do not blindly retry an ambiguous failure.

### Retro structured and raw sends

`core/net/mapping/retro.js` resolves `message` through the current Retro route/handler mapping. It uses a named encoder if one exists, otherwise accepts a string `payload`; the selected route supplies the prefix, unless a valid `_prefix` was provided. An unknown route or missing usable payload throws `Unmapped message type`. The raw helper sends the text as given then appends newline plus NUL; don't append those terminators yourself.

```js
async function sendRetroStructured(messageName, encodedFields) {
  await Net.send(messageName, { ...encodedFields, message: messageName });
}
async function sendRetroRaw(rawText) {
  await Net.sendRaw(rawText);
}
```

Use existing confirmed routes/mappings during ordinary actions. Investigate `search_mappings`, `ENCODERS` or `PackPacket` only inside an open recording session; if an unknown route blocks the action and no session is open, tell the user to open one. A decoded chat packet's `message` contains the text rather than its route name; build a new object with the actual encoder message name when sending. The private Retro `#request` is not an available VM request/response API; write a `Net.register`/`Net.any` handler and an explicit timeout if the task needs one.

## `GamePacket` helpers

- `GamePacket.map(packet)` returns the mapped Unity object; non-GamePacket inputs are returned unchanged. `GamePacket.unmap(type, data, mappings)` performs the inverse for a loaded Unity realm, throwing if the mapping or realm is unavailable. These helpers do not send.
- `GamePacket.from(uid, realm, wrapperType, data, mappings, options?)` builds a Unity packet. `GamePacket.fromBuffer(buffer, from, realm, mappings)` decodes unframed protobuf bytes. `GamePacket.loadMappings(outDir)` / `loadRealmMappings(realm, outDir)` are asynchronous mapping loaders, not live packet-history access. Loading different mappings does not change the active client's mappings.
- `packet.asMappedObject()`, `packet.asObject()`, `packet.raw`, `packet.proto` and `packet.mappings` are available on Unity instances. The packet object itself is frozen. These APIs do not create equivalent Retro packets.


/*

# Interactives

On identification for every interactive, from now on, you may ask on any interactive you face in a map and wait a comment.
e.g : Assistant : i found an interactive maybe at the top right of the map what is it ? 

Note: this only if the nature/type/definition of that specific interactive is not trained not yet

-------

# Map cells

also about the walkable cells : 
as obvious "WalkableCells" = (totalCells) - (occupiedcells) - (unavailableCells)


lets focus on the map cells for now okay ? 


*/
