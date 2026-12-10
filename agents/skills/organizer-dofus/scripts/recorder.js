// Paste into MCP run_script. Optionally prepend:
// globalThis.RECORDER_OPTIONS = { sessionId: 'fight-01', watch: [] };
// This records bounded field evidence, not individual packets or raw payloads.
(function () {
    const input = globalThis.RECORDER_OPTIONS || {};
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.slice(0, 80) : 'default';
    const windowMs = Math.max(1000, Math.min(30000, Number(input.windowMs) || 5000));
    const maxWindows = Math.max(1, Math.min(360, Math.floor(Number(input.maxWindows) || 120)));
    const historyMs = Math.max(1000, Math.min(86400000, Number(input.historyMs) || 86400000));
    const maxKinds = 20;
    const maxFields = 20;
    const maxEvidenceFields = 16;
    const maxSamples = 4;
    const watch = Array.isArray(input.watch) ? input.watch.slice(0, 12) : [];
    let captureValues = input.captureValues !== false;
    const store = Net.getStore();
    const realm = String(store.type || '?').slice(0, 80);
    const gameId = Environment.GAME_ID;
    const now = Date.now();
    const previous = Cache.get('recorder');
    const state = previous && previous.sessionId === sessionId && previous.gameId === gameId && previous.realm === realm && Array.isArray(previous.windows)
        ? previous
        : { sessionId, gameId, realm, startedAt: now, windows: [], seenPackets: 0, droppedWindows: 0, errors: 0 };

    function prune(time) {
        const before = state.windows.length;
        state.windows = state.windows.filter(item => item && item.lastAt > time - historyMs);
        state.droppedWindows += before - state.windows.length;
        while (state.windows.length > maxWindows) {
            state.windows.shift();
            state.droppedWindows++;
        }
    }

    function shape(value) {
        if (value === null) return 'null';
        if (Array.isArray(value)) return 'array';
        if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return 'bytes';
        return typeof value;
    }

    function describeFields(value, list, prefix, depth) {
        if (!value || typeof value !== 'object' || depth > 2 || list.length >= maxFields) return;
        let entries;
        try { entries = Object.entries(value).slice(0, maxFields); } catch { return; }
        for (const [key, child] of entries) {
            if (list.length >= maxFields) break;
            const path = prefix ? `${prefix}.${key}` : key;
            const kind = shape(child);
            if (!list.some(item => item.path === path && item.kind === kind)) list.push({ path: path.slice(0, 160), kind });
            if (kind === 'object' && depth < 2) describeFields(child, list, path, depth + 1);
        }
    }

    function selectedValue(value) {
        if (value === null || typeof value === 'boolean') return value;
        if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
        if (typeof value === 'string') return value.slice(0, 96);
        if (typeof value === 'bigint') return value.toString();
        if (Array.isArray(value) && value.length <= 16 && value.every(item => typeof item === 'number' && Number.isFinite(item))) return value.slice();
        if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
            const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            return { encoding: 'hex', value: bytes.subarray(0, 64).toString('hex'), length: bytes.length, truncated: bytes.length > 64 };
        }
        if (value && typeof value === 'object' && Number.isInteger(value.low) && Number.isInteger(value.high)) {
            return { low: value.low, high: value.high, unsigned: !!value.unsigned };
        }
        return undefined;
    }

    // Keep small representative numeric values so an agent can investigate
    // unknown fields without retaining entire packets or a packet-by-packet log.
    function numericValue(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return { kind: 'number', value };
        if (typeof value === 'boolean') return { kind: 'boolean', value };
        if (typeof value === 'bigint') return { kind: 'integer_string', value: value.toString() };
        if (typeof value === 'string' && /^-?\d{1,40}$/.test(value)) return { kind: 'numeric_string', value };
        if (Array.isArray(value) && value.slice(0, 64).every(item => typeof item === 'number' && Number.isFinite(item))) {
            return { kind: 'number_array', value: value.slice(0, 64), length: value.length, truncated: value.length > 64 };
        }
        if (value && typeof value === 'object' && Number.isInteger(value.low) && Number.isInteger(value.high)) {
            return { kind: 'long', value: { low: value.low, high: value.high, unsigned: !!value.unsigned } };
        }
        return null;
    }

    function rememberEvidence(entry, source, parts, sample, time, eventId) {
        if (!entry.valueEvidence) entry.valueEvidence = [];
        let field = entry.valueEvidence.find(item => item.source === source && JSON.stringify(item.path) === JSON.stringify(parts));
        if (!field) {
            if (entry.valueEvidence.filter(item => item.source === source).length >= maxEvidenceFields) { entry.droppedEvidenceFields = (entry.droppedEvidenceFields || 0) + 1; return; }
            field = { source, path: parts.slice(), kind: sample.kind, observations: 0, samples: [], droppedSamples: 0 };
            entry.valueEvidence.push(field);
        }
        if (field.last?.event === eventId) return;
        const observation = { event: eventId, at: time, ...sample };
        field.observations++;
        if (!field.first) field.first = JSON.parse(JSON.stringify(observation));
        field.last = JSON.parse(JSON.stringify(observation));
        const signature = JSON.stringify(sample);
        if (!field.samples.some(item => JSON.stringify({ kind: item.kind, value: item.value, ...(item.length === undefined ? {} : { length: item.length, truncated: item.truncated }) }) === signature)) {
            if (field.samples.length < maxSamples) field.samples.push(JSON.parse(JSON.stringify(observation)));
            else field.droppedSamples++;
        }
    }

    function collectEvidence(entry, source, object, time, eventId) {
        let scanned = 0;
        function visit(value, path, depth) {
            if (!value || typeof value !== 'object' || Buffer.isBuffer(value) || ArrayBuffer.isView(value) || depth > 2 || scanned >= 128) return;
            let properties;
            try { properties = Object.entries(value).slice(0, 64); } catch { return; }
            for (const [key, child] of properties) {
                if (scanned++ >= 128) break;
                if (key.startsWith('@') || /^(raw|payload|message|content|token|password|secret|credentials|uuid|account)$/i.test(key)) continue;
                const parts = path.concat(key.slice(0, 80));
                const sample = numericValue(child);
                if (sample) {
                    rememberEvidence(entry, source, parts, sample, time, eventId);
                } else if (Array.isArray(child) && depth < 2) {
                    if (child.length > 3) entry.droppedArrayItems = (entry.droppedArrayItems || 0) + child.length - 3;
                    child.slice(0, 3).forEach((item, index) => {
                        if (item && typeof item === 'object') visit(item, parts.concat(String(index)), depth + 1);
                    });
                } else if (child && typeof child === 'object') visit(child, parts, depth + 1);
            }
        }
        visit(object, [], 0);
    }

    function saveSelected(entry, identifiers, raw, mapped, time, eventId) {
        for (const item of watch) {
            if (!item || typeof item.type !== 'string' || !identifiers.includes(item.type)) continue;
            if (!Array.isArray(item.path) || item.path.length === 0 || item.path.length > 4 || !item.path.every(part => typeof part === 'string' && part.length <= 80)) continue;
            let value = item.source === 'raw' ? raw : mapped;
            for (const part of item.path) {
                if (value == null || !Object.prototype.hasOwnProperty.call(value, part)) { value = undefined; break; }
                value = value[part];
            }
            const original = value;
            value = selectedValue(original);
            if (value === undefined) continue;
            const source = item.source === 'raw' ? 'raw' : 'mapped';
            const path = item.path.join('.');
            const index = entry.values.findIndex(v => v.source === source && v.path === path);
            const selected = { source, path, value, observedAt: time, event: eventId };
            if (typeof original === 'string') { selected.length = original.length; selected.truncated = original.length > 96; }
            if (index < 0 && entry.values.length < 12) entry.values.push(selected);
            else if (index >= 0) entry.values[index] = selected;
            // Explicit watches also retain bounded change samples, including text/bytes.
            const automatic = numericValue(original);
            const sample = automatic || { kind: 'watched', value };
            const existing = entry.valueEvidence?.find(field => field.source === source && JSON.stringify(field.path) === JSON.stringify(item.path));
            if (!existing?.last || existing.last.event !== eventId) rememberEvidence(entry, source, item.path, sample, time, eventId);
        }
    }

    function observe(packet) {
        try {
            const time = Date.now();
            const unity = typeof packet?.asObject === 'function';
            const raw = unity ? packet.asObject() : packet;
            const mapped = unity && typeof packet.asMappedObject === 'function' ? packet.asMappedObject() : raw;
            const type = String(unity ? packet.type || '?' : packet.header || packet.type || '?').slice(0, 160);
            // Retro mappedType can be chat text; use route metadata instead.
            const mappedType = unity ? String(packet.mappedType || type).slice(0, 160) : '';
            const handler = unity ? '' : [packet.manager, packet.handler].filter(Boolean).join('.').slice(0, 160);
            const direction = String(unity ? packet.from || '?' : packet.fromType || '?').slice(0, 20);
            const bucketStart = Math.floor(time / windowMs) * windowMs;
            let bucket = state.windows.find(item => item.startAt === bucketStart);
            if (!bucket) {
                bucket = { startAt: bucketStart, lastAt: time, kinds: [], droppedKinds: 0 };
                state.windows.push(bucket);
            }
            bucket.lastAt = time;
            state.seenPackets++;
            let entry = bucket.kinds.find(item => item.type === type && item.mappedType === mappedType && item.handler === handler && item.direction === direction);
            if (!entry) {
                if (bucket.kinds.length >= maxKinds) {
                    bucket.droppedKinds++;
                    prune(time);
                    Cache.set('recorder', state);
                    return;
                }
                entry = { type, mappedType, handler, direction, firstAt: time, lastAt: time, count: 0, rawFields: [], mappedFields: [], values: [] };
                bucket.kinds.push(entry);
            }
            entry.count++;
            entry.lastAt = time;
            describeFields(raw, entry.rawFields, '', 0);
            if (unity) describeFields(mapped, entry.mappedFields, '', 0);
            saveSelected(entry, [type, mappedType, handler], raw, mapped, time, state.seenPackets);
            const chat = unity ? /chat/i.test(mappedType) : packet.manager === 'Chat';
            if (realm === 'world' && captureValues && !chat) {
                collectEvidence(entry, 'raw', raw, time, state.seenPackets);
                if (unity) collectEvidence(entry, 'mapped', mapped, time, state.seenPackets);
            }
            prune(time);
            Cache.set('recorder', state);
        } catch (error) {
            state.errors++;
            Cache.set('recorder', state);
            Debug.warn('Recorder could not summarize a packet: ' + String(error.message || error));
        }
    }

    prune(now);
    Cache.set('recorder', state);
    Net.any(observe);
    if (typeof Agent !== 'undefined') {
        Agent.onRequest(request => {
            if (request?.operation === 'status') return { sessionId, gameId, realm, seenPackets: state.seenPackets, windows: state.windows.length, errors: state.errors, watchCount: watch.length, captureValues };
            if (request?.operation === 'summary') return state;
            if (request?.operation === 'cache' && typeof request.key === 'string') return Cache.get(request.key);
            if (request?.operation === 'set_watch') {
                if (!Array.isArray(request.watch) || request.watch.length > 12 || request.watch.some(item => !item || typeof item.type !== 'string' || !item.type || (item.source !== undefined && !['raw', 'mapped'].includes(item.source)) || !Array.isArray(item.path) || !item.path.length || item.path.length > 4 || !item.path.every(part => typeof part === 'string' && part.length <= 80))) throw new Error('watch must contain at most 12 valid type/source/path entries.');
                watch.splice(0, watch.length, ...request.watch.map(item => ({ type: item.type, source: item.source || 'mapped', path: item.path.slice() })));
                return { watchCount: watch.length };
            }
            if (request?.operation === 'set_capture' && typeof request.enabled === 'boolean') { captureValues = request.enabled; return { captureValues }; }
            throw new Error('Unsupported recorder request; use status, summary, cache, set_watch or set_capture.');
        });
    }
    setInterval(() => { prune(Date.now()); Cache.set('recorder', state); }, 60000);
    Debug.info('Recorder ready: ' + sessionId);
})();
