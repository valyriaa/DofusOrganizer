'use strict';

const fs = require('node:fs');
const path = require('node:path');
const protobuf = require('protobufjs');

function protoFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        return entry.isDirectory() ? protoFiles(file) : entry.name.endsWith('.proto') ? [file] : [];
    }).sort();
}

function typesIn(node, out = []) {
    if (node instanceof protobuf.Type || node instanceof protobuf.Enum) out.push(node);
    if (node.nestedArray) for (const child of node.nestedArray) typesIn(child, out);
    return out;
}

function describe(type) {
    const name = type.fullName.replace(/^\./, '');
    if (type instanceof protobuf.Enum) return { name, kind: 'enum', values: { ...type.values } };
    return {
        name, kind: 'message',
        fields: type.fieldsArray.map(field => ({
            number: field.id, name: field.name, type: field.type,
            resolvedType: field.resolvedType?.fullName?.replace(/^\./, '') || null,
            repeated: !!field.repeated, map: !!field.map, keyType: field.keyType || null,
            oneof: field.partOf?.name || null
        })).sort((a, b) => a.number - b.number)
    };
}

function createSchemaInspector(roots = {}) {
    const cache = new Map();
    async function inspect({ realm, side, type, refresh = false }) {
        if (!['auth', 'world'].includes(realm) || !['original', 'obfuscated'].includes(side)) throw new Error('Select auth/world and original/obfuscated.');
        const base = roots[side];
        if (!base) throw new Error(`The ${side} protocol directory is not configured in the running app.`);
        const key = `${side}:${realm}`;
        if (refresh) cache.delete(key);
        if (!cache.has(key)) {
            const loading = (async () => {
                const directory = path.join(base, realm);
                const files = protoFiles(directory);
                if (!files.length) throw new Error(`No .proto files are available for ${side} ${realm}.`);
                const root = new protobuf.Root();
                await root.load(files, { keepCase: true });
                root.resolveAll();
                return typesIn(root);
            })();
            cache.set(key, loading);
            loading.catch(() => { if (cache.get(key) === loading) cache.delete(key); });
        }
        const types = await cache.get(key);
        const query = String(type).replace(/^type\.ankama\.com\//, '').replace(/^\./, '');
        let matches = types.filter(item => item.fullName.replace(/^\./, '') === query);
        if (!matches.length) matches = types.filter(item => item.name === query);
        if (!matches.length) throw new Error(`Type '${type}' was not found in the ${side} ${realm} schema.`);
        if (matches.length > 1) return { realm, side, query: type, ambiguous: true, candidates: matches.map(item => item.fullName.replace(/^\./, '')).sort() };
        return { realm, side, query: type, ambiguous: false, type: describe(matches[0]) };
    }
    return { inspect };
}

module.exports = { createSchemaInspector };
