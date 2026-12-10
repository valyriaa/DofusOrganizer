'use strict';

function samplesByEvent(field) {
    const samples = new Map();
    for (const item of [field.first, ...(field.samples || []), field.last]) {
        if (item && Number.isSafeInteger(item.event)) {
            samples.set(item.event, JSON.stringify({ value: item.value, length: item.length, truncated: item.truncated }));
        }
    }
    return samples;
}

function fieldCandidates(fields) {
    const raw = fields.filter(field => field.source === 'raw');
    const mapped = fields.filter(field => field.source === 'mapped');
    const candidates = [];
    for (const from of raw) {
        const rawSamples = samplesByEvent(from);
        for (const to of mapped) {
            const mappedSamples = samplesByEvent(to);
            let comparisons = 0, matches = 0;
            for (const [event, value] of rawSamples) {
                if (!mappedSamples.has(event)) continue;
                comparisons++;
                if (value === mappedSamples.get(event)) matches++;
            }
            if (matches) candidates.push({ raw_path: [...from.path], mapped_path: [...to.path], matching_observations: matches, compared_observations: comparisons, status: 'hypothesis' });
        }
    }
    return candidates.sort((a, b) => b.matching_observations - a.matching_observations || a.compared_observations - b.compared_observations).slice(0, 30);
}

function inspectPacketEvidence(state, options = {}) {
    if (!state || !Array.isArray(state.windows)) throw new Error('The selected script has no recorder evidence in Cache.');
    const { type, sinceMs, untilMs, offset = 0, limit = 10 } = options;
    if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) throw new Error('sinceMs must not be later than untilMs.');
    const entries = [];
    for (const window of state.windows) {
        if (!window || !Array.isArray(window.kinds)) continue;
        for (const kind of window.kinds) {
            if (!kind) continue;
            if (type && ![kind.type, kind.mappedType, kind.handler].includes(type)) continue;
            if (sinceMs !== undefined && kind.lastAt < sinceMs) continue;
            if (untilMs !== undefined && kind.firstAt > untilMs) continue;
            const fields = Array.isArray(kind.valueEvidence) ? kind.valueEvidence : [];
            entries.push({
                windowStart: window.startAt, type: kind.type, mappedType: kind.mappedType,
                handler: kind.handler, direction: kind.direction, firstAt: kind.firstAt,
                lastAt: kind.lastAt, count: kind.count, rawFields: kind.rawFields || [],
                mappedFields: kind.mappedFields || [], hasValueEvidence: fields.length > 0, valueEvidence: fields,
                watchedValues: kind.values || [], droppedKinds: window.droppedKinds || 0,
                droppedEvidenceFields: kind.droppedEvidenceFields || 0,
                droppedArrayItems: kind.droppedArrayItems || 0,
                fieldCandidates: fieldCandidates(fields)
            });
        }
    }
    entries.sort((a, b) => b.lastAt - a.lastAt);
    return {
        sessionId: state.sessionId, gameId: state.gameId, realm: state.realm,
        seenPackets: state.seenPackets, droppedWindows: state.droppedWindows,
        errors: state.errors, total: entries.length, offset,
        entries: entries.slice(offset, offset + limit),
        note: 'Samples are bounded evidence, not complete packet history; field candidates are hypotheses, not confirmed mappings. Time filters select overlapping groups; check each sample timestamp.'
    };
}

module.exports = { inspectPacketEvidence, fieldCandidates };
