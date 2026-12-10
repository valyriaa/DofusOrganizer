# IL2CPP runtime discovery examples

These examples use the `Il2cpp` VM global documented in [scripting.md](scripting.md#il2cpp). Select a connected Unity VM with MCP `list_contexts`, then provide one complete JavaScript block as `run_script` source. Auth and world VMs can refer to the same game process; select the realm appropriate to the task. The native bridge is process-scoped. Retro or a virtual process may not have an IL2CPP runtime.

Use these techniques with **any** available assembly and namespace: Unity engine classes, .NET runtime types, protobuf libraries, or application-specific classes. The native examples in `core/native/in-process/in-process.cpp` are a starting point for discovery patterns, not the limits of the VM API. For instance, the native exporter uses `Ankama.Dofus.Protocol` as an **assembly-name substring**; it is not necessarily the namespace of its classes.

`Il2cpp.assemblies({filter})` uses a case-sensitive substring, whereas the `assembly` option for classes and members is an **exact image name**, usually including `.dll`. `classes({namespace})` uses an exact namespace when it is nonempty, and `name` is a class-name substring. Omit `namespace` to search across namespaces; an empty namespace in a class-list query also searches across namespaces. For exact class/member lookup, supply the returned `namespace`, including `""` for the global namespace.

## Discover assemblies and sample their classes

This one-shot example checks the runtime, searches an assembly substring, and samples the first page of up to three matching assemblies. Change `assemblyFilter` for the user's task, such as `UnityEngine`, `Google.Protobuf`, `Ankama.Dofus.Protocol`, or `''` to list all assemblies. The result is discovery, not proof of a class's role or semantics.

```js
(async () => {
  try {
    const assemblyFilter = 'UnityEngine'; // Change to the desired substring, or '' for all images.
    const status = await Il2cpp.status();
    if (!status.available || !status.metadata || !status.threadAttachment) {
      Debug.warn('IL2CPP unavailable or metadata exports missing: ' + JSON.stringify(status));
      return;
    }

    const assemblies = await Il2cpp.assemblies({ filter: assemblyFilter, limit: 50 });
    const samples = [];
    for (const image of assemblies.items.slice(0, 3)) {
      const classes = await Il2cpp.classes({ assembly: image.name, limit: 10 });
      samples.push({ assembly: image.name, ...classes });
    }
    Debug.info(JSON.stringify({
      assemblyFilter,
      assemblyTotal: assemblies.total,
      assemblyNextOffset: assemblies.nextOffset,
      sampledAssemblies: samples.length,
      samples
    }));
  } catch (error) {
    Debug.error('IL2CPP discovery: ' + String(error.code || '') + ' ' + String(error.message || error));
  }
})();
```

If no assemblies match, report the empty result and check the game, process, initialization and spelling; do not invent an assembly. `assemblyNextOffset` covers the assembly page, while `sampledAssemblies` may be smaller than that page because this example inspects at most three images. Each class sample has its own `total` and `nextOffset`. Use the next example to paginate or search a selected image. Pending IL2CPP calls keep a one-shot script alive; it normally stops after the final call and logging complete.

## Inspect a discovered class and its members interactively

Run this block under a distinct script ID. It registers an `Agent` handler, so it stays alive until `stop_script` or disconnection. Use MCP `call_script` with the same game, VM hash and script ID. Every call returns `{ok, result}` or `{ok: false, code, message}`; failures are not empty results. Pagination is explicit and bounded.

```js
Agent.onRequest(async request => {
  try {
    if (!request || typeof request !== 'object') throw new Error('Request object required');
    const offset = request.offset === undefined ? 0 : request.offset;
    const limit = request.limit === undefined ? 20 : request.limit;
    let result;
    if (request.operation === 'assemblies') {
      result = await Il2cpp.assemblies({ filter: request.filter, offset, limit });
    } else if (request.operation === 'classes') {
      result = await Il2cpp.classes({
        assembly: request.assembly,
        namespace: request.namespace,
        name: request.name,
        offset, limit
      });
    } else if (['class', 'fields', 'methods', 'properties', 'relationships', 'enumValues', 'staticField'].includes(request.operation)) {
      if (typeof request.assembly !== 'string' || typeof request.namespace !== 'string' || typeof request.name !== 'string') {
        throw new Error('Use the exact assembly, namespace and name from a class listing');
      }
      const target = { assembly: request.assembly, namespace: request.namespace, name: request.name };
      if (request.operation === 'class') result = await Il2cpp.class(target);
      else if (request.operation === 'staticField') result = await Il2cpp.staticField({ ...target, field: request.field });
      else result = await Il2cpp[request.operation]({ ...target, filter: request.filter, offset, limit });
    } else {
      throw new Error('Unknown operation');
    }
    return { ok: true, result };
  } catch (error) {
    return { ok: false, code: error.code || null, message: String(error.message || error) };
  }
});
```

Example `call_script` **request payloads** (the outer MCP call still needs `gameId`, `hash`, `scriptId` and `request`):

```json
{"operation":"assemblies","filter":"UnityEngine","limit":20}
```

```json
{"operation":"classes","assembly":"<exact image name from assemblies>","name":"<current class-name substring>","offset":0,"limit":20}
```

To search a known exact namespace in an image, add `"namespace": "UnityEngine"` (or another current namespace). To search across namespaces, omit that property. `name` can also be omitted to list all classes in the selected image and namespace.

```json
{"operation":"methods","assembly":"<returned image name>","namespace":"<returned namespace, or empty string>","name":"<returned exact class name>","filter":"<method-name substring>","offset":0,"limit":20}
```

The angle-bracket values are placeholders: replace them with current discovery results, not remembered obfuscated names. Request `class`, `fields`, `properties`, `relationships`, or `enumValues` with the same exact class identity; `filter` applies to member and enum constant names. Follow `nextOffset` until it is `null` when completeness matters. Methods expose `name`, `returnType`, `static`, `flags`, `implementationFlags` and a `parameters` array of type names. Compare all parameter types and counts when names have overloads; these are metadata, not callable method handles. Fields expose names, types, static status and flags, **not their values**. Properties expose names, return types where available, and readability/writability, **not their values**. Member results list declared members.

`relationships` returns the immediate `parent`, paginated directly declared `interfaces`, a type name, and enum/value-type/generic/inflated flags. Inspect each returned parent or interface separately for deeper relationships. Generic arguments may appear in the type name; they are not returned as a structured list. `enumValues` returns the underlying integer type and a paginated `values` page of names and values. Signed or unsigned 64-bit values are decimal strings; do not convert them to a JavaScript number. For a scalar static value use `Il2cpp.staticField({assembly, namespace, name, field})` with the exact declared field name; see [scripting.md](scripting.md#il2cpp) for supported types and initialization limitations. These operations may require a newer DLL and specific available IL2CPP exports.

For example, after discovering the correct image, inspect the exact class `UnityEngine.Application` and its `get_unityVersion` methods, or search a runtime image for namespace `System` and class `String`, then inspect its method overloads and properties. Actual image names and member availability depend on the runtime. A runtime-version query is directly available as `Il2cpp.unityVersion()`; metadata for a getter alone does not make arbitrary invocation available.

## Optional: find anchors used by native packet-locator heuristics

For a packet-related task, the native code looks for `ChannelDuplexHandler`/`ChannelHandlerAdapter` in a `DotNetty.Transport` assembly, `IMessage` in a `Google.Protobuf` assembly, and then searches candidate classes in `Core` assemblies. The same discovery pattern works for other libraries and class names: replace the filters and names with the task's targets. Discover the anchors instead of assuming exact DLL names:

```js
(async () => {
  try {
    const groups = [
      { assemblyFilter: 'DotNetty.Transport', names: ['ChannelDuplexHandler', 'ChannelHandlerAdapter'] },
      { assemblyFilter: 'Google.Protobuf', names: ['IMessage'] },
      { assemblyFilter: 'Core', names: [] }
    ];
    const results = [];
    for (const group of groups) {
      const images = await Il2cpp.assemblies({ filter: group.assemblyFilter, limit: 20 });
      const anchors = [];
      for (const image of images.items.slice(0, 3)) {
        for (const name of group.names) {
          const page = await Il2cpp.classes({ assembly: image.name, name, limit: 20 });
          anchors.push({ assembly: image.name, searchedName: name, ...page });
        }
      }
      results.push({ assemblyFilter: group.assemblyFilter, images, anchors });
    }
    Debug.info(JSON.stringify(results));
  } catch (error) {
    Debug.error('IL2CPP anchor search: ' + String(error.code || '') + ' ' + String(error.message || error));
  }
})();
```

Each anchor search is a name substring and may return unrelated or generic classes; inspect the returned namespace and assembly. The result samples at most three images per group, and every page has its own `nextOffset`. `Core` is only an assembly substring; discover and select an exact image and class before using the interactive inspector above. For a selected candidate, inspect `methods` with `filter: "Decode"` and `fields`; a field is a static literal candidate when its `flags` contain `0x10` and `0x40`. Compare method names, return types, and parameter signatures across candidates and pages.

The native wrapper locator additionally checks inheritance, reads a literal string, and identifies a parameter type. The auth locator also checks inheritance/interface assignability and a method signature. The protobuf exporter reads static field-number values and uses richer type/enum metadata. `relationships` can inspect immediate parents and interfaces; `enumValues` and `staticField` can read supported scalar constants, but the VM API does not expose instance fields, object references, an assignability check, or export/locator functions. These examples only find candidates; they cannot reproduce or confirm either locator or a protobuf schema. Runtime packet mapping/schema investigation with MCP `search_mappings` or `inspect_protocol_schema` is recording-scoped; outside a recording use confirmed mappings only and ask the user to open a recording if a protocol question blocks the action. Current image/class/member names are version-specific evidence; do not publish them as durable semantic mappings.
