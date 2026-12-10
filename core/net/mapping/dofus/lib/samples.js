const protobuf = require('protobufjs');
const { findTypeByUrl, isAnyField } = require('./schema');

function truncateValue(value, depth = 0) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return value.length > 120 ? `${value.slice(0, 117)}...` : value;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
        const items = value.slice(0, 3).map(v => truncateValue(v, depth + 1));
        if (value.length > 3) items.push(`...${value.length - 3} more`);
        return items;
    }
    if (typeof value === 'object') {
        if ('low' in value && 'high' in value) return value;
        if (depth >= 4) return '{...}';
        const out = {};
        for (const key of Object.keys(value).slice(0, 20)) {
            out[key] = truncateValue(value[key], depth + 1);
        }
        return out;
    }
    return value;
}

function collectSamples(obfSchema, dump, realm, options = {}) {
    const maxSamples = options.maxSamples || 3;
    const samplesByPath = new Map();
    const directionsByPath = new Map();

    function addSample(type, data, direction) {
        if (!type || !(type instanceof protobuf.Type) || !data || typeof data !== 'object') return;
        const sample = {};
        let has = false;
        for (const field of type.fieldsArray) {
            if (Object.prototype.hasOwnProperty.call(data, field.name)) {
                sample[field.name] = truncateValue(data[field.name]);
                has = true;
            }
        }
        if (!has) return;
        const key = type._pmPath;
        if (!samplesByPath.has(key)) samplesByPath.set(key, []);
        const list = samplesByPath.get(key);
        if (list.length < maxSamples) list.push(sample);
        if (!directionsByPath.has(key)) directionsByPath.set(key, new Set());
        directionsByPath.get(key).add(direction);
    }

    function walk(type, data, direction, seen) {
        if (!type || !(type instanceof protobuf.Type) || !data || typeof data !== 'object') return;
        addSample(type, data, direction);
        for (const field of type.fieldsArray) {
            const value = data[field.name];
            if (value === null || value === undefined) continue;
            if (isAnyField(field)) {
                const inner = Array.isArray(value) ? value : [value];
                for (const item of inner) {
                    if (!item || typeof item !== 'object' || !item['@type']) continue;
                    const innerType = findTypeByUrl(obfSchema, item['@type']);
                    const innerKey = innerType ? innerType._pmPath : null;
                    if (!innerType || seen.has(innerKey)) continue;
                    const nextSeen = new Set(seen);
                    nextSeen.add(innerKey);
                    walk(innerType, item, direction, nextSeen);
                }
                continue;
            }
            if (!field.resolvedType || !(field.resolvedType instanceof protobuf.Type)) continue;
            const nextKey = field.resolvedType._pmPath;
            if (seen.has(nextKey)) continue;
            const nextSeen = new Set(seen);
            nextSeen.add(nextKey);
            const items = Array.isArray(value) ? value : [value];
            for (const item of items) walk(field.resolvedType, item, direction, nextSeen);
        }
    }

    for (const entry of dump) {
        if (entry.realm && entry.realm !== realm) continue;
        const type = findTypeByUrl(obfSchema, entry.type);
        if (!type) continue;
        walk(type, entry.payload, entry.direction, new Set([type._pmPath]));
    }

    return { samplesByPath, directionsByPath };
}

module.exports = { truncateValue, collectSamples };
