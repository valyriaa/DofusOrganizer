# Script creation and VM API reference

## Where the script runs

Each `ScriptVM` is attached to one process and one network connection (`auth` or `world`). Each loaded script gets a Node `vm.createContext()` JavaScript global environment. Scripts run in the application's process, not in the agent process and not in the game client's JavaScript context. They get standard JavaScript objects plus the globals listed below. Do not assume Node's `require`, `process`, `fs`, `fetch`, browser DOM, `window`, or `console` are supplied. Use `Debug` and `Http`. `Electron` is a Dofus Retro-only CDP API; its evaluation code runs in the Retro client window, not in the VM context.

Pick a game, account/process, realm and current VM hash from MCP `list_contexts`. `run_script` expects `{gameId, hash, scriptId, source}` and executes `source` directly as a `vm.Script`; it is a **script**, not an ES module. Top-level `await`, `import`, and `export` are not valid here. A script ID uses only letters, digits, `_` or `-` and is at most 64 characters for MCP; it identifies its cache and logs. Reuse the same ID to resume that script's account cache, and choose a distinct ID for each game/realm where needed. Never assume the same ID is safe to run concurrently on the same account in different VMs: debug registry keys are script/account, not VM hash.

MCP passes source directly to `vm.load`; it does not add UI helpers. By contrast `app/instance.js`'s UI execution path reads an existing saved script, expands single-quoted `'use::name'` preloads, collects single-quoted `'name=value'` directives into frozen `__args`, initializes `_globals.__server` and a shared `_globals.__serverQueue`, and wraps code in a synchronous try/catch and short cooldown timers. The UI parser's value conversion is limited and has edge cases; do not depend on it in MCP scripts. `__args`, `_globals`, the preloads, and UI cooldown are **not** supplied by MCP. UI wrapper `__stop(...)` stops the entire VM, not just that script. See [execution.md](execution.md).

### A minimal persistent observer

```js
// Source supplied to run_script; no top-level await.
Net.any(packet => {
  try {
    // Derive a small verified fact here; this example only counts observations.
    const count = Cache.get('observations', 0);
    Cache.set('observations', count + 1);
  } catch (error) {
    Debug.error('Observer: ' + String(error.message || error));
  }
});
Debug.info('Observer registered');
```

It stays running because it owns a network handler. `read_cache` and `read_logs` use the same game/hash/ID; neither stops it. `stop_script` stops it. For state rather than a counter, use [observation.md](observation.md)'s timestamped, one-day retention pattern. A script started later only sees future packets, plus its own existing Cache values; `query_recording` can inspect packets captured separately since its recording session started.

### Talk to a running script

`read_cache` accepts an optional `key` and reads that script/account's current `Cache` without disposing or restarting the script. For request/response behavior, a script can register one `Agent.onRequest(fn)` handler; `Agent.offRequest()` removes it. The handler itself keeps the script referenced. MCP `call_script` invokes it with a JSON request and returns its result; a timeout reports an error but does not cancel asynchronous work already started by the handler.

```js
Agent.onRequest(request => {
  if (request.operation === 'status') return { current: Cache.get('self') };
  throw new Error('Unknown operation');
});
```

The bundled recorder implements `status`, `summary`, `cache`, `set_watch` and `set_capture` operations. An older already-running script without an `Agent` handler can still be read through `read_cache`; `call_script` reports that no handler is registered.

### A one-shot asynchronous task

Pending promises and `Net.send` are not counted as VM references. Install a timer **synchronously before** starting an asynchronous IIFE, handle rejection, and explicitly stop the script through MCP when done:

```js
// A timer keeps the script alive while asynchronous work is pending.
setInterval(() => {}, 30000);
(async () => {
  try {
    const response = await Http.get('https://example.com/');
    if (response.error) Debug.warn('HTTP: ' + response.error);
    else Debug.info('HTTP status: ' + response.status);
  } catch (error) {
    Debug.error('Task: ' + String(error.message || error));
  }
})();
```

The URL is illustrative; use an external Search skill/user-specified source for game knowledge. The timer intentionally continues until `stop_script`; it does not automatically stop on completion. Avoid printing credentials, tokens or entire packets.

## Globals and calls

### `Environment` and `Debug`

`Environment` is a snapshot made from the process environment plus `GAME_ID`, `pid`, and `isVirtualProcess` (true for negative PID). `Proccess` also exposes `id`, `pid`, `index`, `env`, `account`, `height`, `width`. These objects may contain sensitive account/environment information: read only needed properties.

`Debug.info(value)`, `.warn(value)`, `.error(value)` send one argument to the VM output/log. Convert structured values explicitly, e.g. `Debug.info(JSON.stringify({ pid: Environment.pid }))`; do not depend on console formatting. Logs include script ID/PID and are written to `~/.dofus-organizer/<IID>/logs/<scriptId>/log_<timestamp>.txt`. MCP's `read_logs` is an in-memory bounded view starting when the server watches a VM; it is not the full log file or packet history.

### `Cache`, `Temp`, `StaticCache`, `PersistentCache`

All expose synchronous `get(key, defaultValue = null)`, `set(key, value)`, `delete(key)` and `keys()`:

```js
const state = Cache.get('self', {});
state.level = { value: 10, observedAt: Date.now() }; // replace with a verified observation
Cache.set('self', state);
// Cache.delete('self');
```

- `Cache` keys are prefixed with script ID and `ACCOUNT_ID`, falling back to PID. The script's entries load when it starts and are saved when it is disposed/stopped; `set` itself does not flush to disk. MCP `read_cache` returns these values for an existing VM even after its script stops. Values must be JSON-serializable; circular values or BigInt can prevent persistence. Keep them compact and versioned as appropriate.
- `Temp` uses the same script/account key prefix within one VM and lasts until that VM disconnects/stops; it is not persisted and is not returned by MCP `read_cache`. It may survive an individual script stop while the VM stays alive.
- `StaticCache` is an in-memory map shared across all scripts, accounts, realms and games in the process; no automatic script/account prefix or disk persistence. Use explicit keys and only when sharing is intentional.
- `PersistentCache` is shared across all scripts, accounts, realms and games for the Organizer instance, and is backed by `store.properties`. Use explicit versioned keys and include the needed game/server/character context in each record. Its synchronous `set` updates the shared store; normal VM disposal or application shutdown flushes the store to disk. Values must be JSON-serializable.
- Current persisted `Cache` key construction does **not** include the game ID or realm. If the same account identifier and script ID are reused across games/realms, keys can collide. Use distinct IDs for different games/realms; don't rely on game isolation implicit in the key.
- `keys()` currently enumerates the underlying VM map and returns only the final colon-separated segment; it does not properly filter to the calling script and loses prefixes. `StaticCache.keys()` has the same colon truncation. Use known keys for reliable scoped reads; do not use this method to infer isolation.

### `Net`

`Net.getStore()` returns the current client's store or `{}`; server/type may be accessors rather than enumerable keys. Retro populates selected data such as `characters`, `currentCharacter` or `servers` as relevant packets arrive; availability and completeness are not guaranteed. Unity's store is not a complete player-state API. Read specific keys when present, not credentials or a full store dump.

`Net.register(name, fn)`, `Net.any(fn)`, `Net.unregister(name)`, `Net.send(type, data)`, `Net.sendPacket(packet)`, `Net.unwrap(payload, uid)`, `Net.sendPayload(payload, responseType, timeoutMs)`, `Net.sendRaw(data)`, `Net.mappings()`, and `Net.close()` are described in detail, including game differences and examples, in [packets.md](packets.md). `Net.client` is the underlying game client, not a generic Node socket. Avoid relying on internal methods and private data.

```js
const store = Net.getStore();
Debug.info('Connection: ' + store.type + ' / ' + store.server);
if (Environment.GAME_ID === 1) {
  const mappings = Net.mappings();
  // urlFor and mappedType are methods on Unity RealmMappings, if loaded.
  const wrapper = store.type === 'world' ? 'WorldMessage' : 'AuthMessage';
  if (mappings) Debug.info('Wrapper URL: ' + String(mappings.urlFor(wrapper)));
}
```

`RealmMappings` also has `realm`, `messages`, `fields`, `typeUrls`, `locals`, `unresolved`, `urlFor(name)`, `mappedType(type)`, and schema-based `transform(...)`. It is the active connection's mapping, not a guarantee that all names were resolved. Use `WorldMessage` only in a world context; in auth check `AuthMessage`. `Net.close()` explicitly tears down the proxied connection and causes VM cleanup; it does not just unregister a handler.

### `Proccess` (intentional spelling)

`await Proccess.click(x, y)`, `await Proccess.ClickRawWindowAt(x, y)`, `await Proccess.type(text)`, `await Proccess.hide()`, `await Proccess.resize(width, height)` and `await Proccess.close()` delegate to the selected game's process and reject if the client/script is no longer alive. `click` and `type` wait for matching input confirmation and retry; `ClickRawWindowAt` sends an unconfirmed raw click. Process-channel requests may time out. The VM wrapper has no `show()` method; MCP `process_action` does expose `show`. Determine window dimensions and coordinates before using them.

```js
async function clickKnownPoint(x, y) {
  try { await Proccess.ClickRawWindowAt(x, y); }
  catch (error) { Debug.warn('Click failed: ' + String(error.message || error)); }
}
```

This only defines a function. For an invoked asynchronous task, follow the lifetime pattern above.

### `Electron` (Dofus Retro only)

`Electron` provides CDP access to the connected Dofus Retro Electron window. It is not available for Dofus Unity or other games. Check `Electron.available` before use; it reports whether this Retro process has a linked CDP channel. The game process can close between the check and a call, so handle rejected promises.

- `await Electron.evaluate(expressionOrFunction, ...args)` evaluates an expression in the Retro client window and returns its value. A function is serialized and called in the page; it cannot capture variables from the VM. Pass values explicitly as arguments.
- `await Electron.send(method, params = {})` sends a raw CDP command and returns that command's result object. Prefer `evaluate` for page expressions.

```js
if (Environment.GAME_ID === 101 && Electron.available) {
  (async () => {
    try {
      const page = await Electron.evaluate(() => ({
        title: document.title,
        url: location.href
      }));
      Debug.info(JSON.stringify(page));

      const frameTree = await Electron.send('Page.getFrameTree');
      Debug.info('Main frame: ' + frameTree.frameTree.frame.url);
    } catch (error) {
      Debug.warn('Retro Electron CDP: ' + String(error.message || error));
    }
  })();
} else {
  Debug.warn('Electron CDP is only available for a connected Dofus Retro process.');
}
```

The function passed to `evaluate` runs in the game page, where `window` and the DOM may be used. Those globals are not exposed directly to the VM script. See [runtime](runtime.md) for process/VM selection.

### `Il2cpp`

`Il2cpp.status()` reports runtime availability and capabilities; `Il2cpp.unityVersion()` reads the Unity version via the managed `UnityEngine.Application.unityVersion` getter, with a legacy internal-call fallback. The status `runtimeVersion` flag indicates that required exports for at least one path are present, not that a usable getter is guaranteed. `Il2cpp.assemblies({filter, offset, limit})`, `Il2cpp.classes({assembly, namespace, name, offset, limit})`, and `Il2cpp.fields(...)`, `.methods(...)`, `.properties(...)` return `{items, total, nextOffset}`. The latter three, `Il2cpp.class(...)`, `.relationships(...)` and `.enumValues(...)` require the exact `assembly` and class `name`; supply `namespace` (including `""` for the global namespace) to disambiguate. `name` is a substring for class listings and exact for class lookup. `filter` is a substring for assembly/member listings. `limit` defaults to 100 and is at most 500. Metadata reflects declared members; method parameter types distinguish overloads.

`relationships(target)` returns the immediate parent, a paginated `interfaces` page, `type` name and `enum`, `valueType`, `generic` and `inflated` flags. The type name may display generic arguments, but there is no separate structured generic-arguments API. `enumValues(target)` returns `{underlyingType, values: {items, total, nextOffset}}` for a verified enum; 64-bit values are decimal strings to preserve precision. Both require their specific runtime exports and report errors when unavailable. Enum constants do not expose arbitrary static or instance field values.

`staticField({assembly, namespace, name, field})` reads a single exact declared static field when its value is a supported primitive, enum, or string. It returns `{name, type, value}`; 64-bit integers are decimal strings, and `System.Char` is a numeric UTF-16 code unit. Object references, structs, thread-static fields, non-finite floats and strings over 4096 UTF-16 units are unsupported. The call does not explicitly run a class initializer: an uninitialized static can reflect a default rather than the value the game will later set. A returned static value is a single observation, not a consistent snapshot.

```js
(async () => {
  try {
    const status = await Il2cpp.status();
    if (status.available) Debug.info(JSON.stringify(await Il2cpp.assemblies({ limit: 20 })));
  } catch (error) { Debug.warn('IL2CPP: ' + String(error.message || error)); }
})();
```

An outstanding IL2CPP request keeps the script alive and is rejected if the script stops. The process must have a compatible rebuilt native DLL and an initialized IL2CPP runtime; missing exports and unsupported environments report errors. The API supports metadata, enum constants and certain scalar static values; it does not yet expose managed object access, invocation, mutation, or method observation. No pointers are exposed.

For runnable assembly and namespace discovery, paginated class/member inspection, overloads, and examples across Unity, .NET and game assemblies, see [IL2CPP examples](il2cpp.md).

### `Http`

`await Http.get(url, headers = {})` and `await Http.post(url, body, headers = {})` return `{status, headers, body}` with a text body, or normally resolve `{error: message}` for request errors. Check `error` and HTTP status; parse JSON yourself in a try/catch. POST object bodies are JSON-stringified and default to `Content-Type: application/json` unless that exact header is provided. This implementation chooses Node HTTP/HTTPS by URL, does not implement browser `fetch`/automatic redirect handling, and uses a five-minute request timeout. Stopping the script aborts active HTTP requests. A guard failure before the request is started can reject rather than return `{error}`.

```js
async function postJson(url, body) {
  try {
    const result = await Http.post(url, body, { 'Content-Type': 'application/json' });
    if (result.error) throw new Error(result.error);
    if (result.status < 200 || result.status >= 300) throw new Error('HTTP ' + result.status);
    return JSON.parse(result.body);
  } catch (error) {
    Debug.warn('POST failed: ' + String(error.message || error));
    return null;
  }
}
```

This defines a helper; when invoking it from top-level source, keep the script referenced as in the one-shot example above.

### Timers and cancellation

`setTimeout(fn, ms)` and `setInterval(fn, ms)` register tracked timers and return IDs; `clearTimeout(id)`, `clearInterval(id)`, and `clearAllTimers()` clear them. `setTimeoutWithCancellation(fn, onCancel, ms)` registers a timeout and a cancellation callback; `cancelAll()` invokes pending cancellation callbacks. Explicit `stopScript` calls `cancelAll`; normal completion and VM disconnect follow different cleanup paths, so do not rely on cancellation callbacks for essential persistence. Cancel callbacks do not themselves replace clear/stop logic. Timers attempted after guard failure return no ID.

Timer callbacks are invoked without a protective try/catch; handle synchronous exceptions and rejected asynchronous work inside them. The implementation does not remove cleared timer IDs from its tracking set and clearing the same ID repeatedly can decrement its reference counter again. Avoid repeated clear calls or manually mixing `clearAllTimers` and individual clears. See [execution.md](execution.md) for lifecycle consequences.

### `Queue`

`Queue` is `core/sourcer.js`, an in-memory work queue, not network history or automatically persistent Cache. `new Queue(items = [], max = undefined, repeat = false, predicate = undefined)`; `count`, `add(item)`, `addUnique(item)`, `prioritize(item)`, `next(predicate?)`, `return(itemOrArray)`, `has(itemOrPredicate)`, `includes(item)`, `stillHas()`, `stillHasPredicate(predicate)`, `countOf(predicate)`, `first()`, `last()`, `popAll()`, `remove(item)`, `removePredicate(predicate)`, `forceRemovePredicate(predicate)`, `clear(predicate?)`, `clone()`, `asGenerator(predicate?)`, `serialize(serializer)`, and `enableHistory(hashFn)`/`had(...)` are implemented. `add` accepts strings, objects or functions, not bare numbers; a configured maximum silently rejects overflow. History is an optional queue-consumption feature, not packet tracking, and cannot be enabled on repeatable queues. Some inspection methods count only ordinary items, not priority/repeat items; check `sourcer.js` when those distinctions matter. Do not store live `Queue` objects in persistent Cache: persist JSON data and reconstruct them.

```js
const work = new Queue([], 10);
work.add({ kind: 'inspect' });
if (work.stillHas()) Debug.info(JSON.stringify(work.next()));
```

### `Buffer`, `GamePacket`, and internal hooks

`Buffer` is Node's Buffer API, e.g. `Buffer.from(base64, 'base64').toString('hex')`; avoid assuming captured frames and message bytes are the same. `GamePacket` and all network send/receive examples are in [packets.md](packets.md). `dispose()` and `__stop(reason)` are runtime lifecycle hooks, not ordinary script APIs; don't call them as a substitute for MCP `stop_script`. In particular `__stop` stops the VM and all its scripts.
