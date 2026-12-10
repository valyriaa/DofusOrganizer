const fs = require('fs');
const path = require('path');
const { protobuf, PRIMITIVES, leafOf, isAnyField, findTypeByUrl } = require('./schema');

function generateLocals(matches, fieldMaps, obfSchema, urlPrefix = 'type.ankama.com') {
    const locals = {};

    function recurse(obfPath, urlBase, visited) {
        if (visited.has(obfPath)) return;
        const nextVisited = new Set(visited);
        nextVisited.add(obfPath);

        const origPath = matches.get(obfPath);
        if (!origPath) return;
        const obfNode = obfSchema.byPath.get(obfPath);
        if (!(obfNode instanceof protobuf.Type)) return;

        const fm = fieldMaps.get(obfPath);
        if (!fm) return;

        for (const field of obfNode.fieldsArray) {
            const origFieldName = fm.get(field.name);
            if (!origFieldName) continue;
            const fieldUrl = `${urlBase}.${field.name}`;
            locals[`${urlPrefix}/${fieldUrl}`] = origFieldName;

            if (field.resolvedType && !isAnyField(field)) {
                const childPath = field.resolvedType._pmPath;
                if (matches.has(childPath)) recurse(childPath, fieldUrl, nextVisited);
            }
        }
    }

    for (const [obfPath, origPath] of matches) {
        const obfLeaf = leafOf(obfPath);
        const origLeaf = leafOf(origPath);
        const url = `${urlPrefix}/${obfLeaf}`;
        locals[url] = origLeaf;
        locals[origLeaf] = url;
        recurse(obfPath, obfLeaf, new Set());
    }

    return Object.fromEntries(
        Object.entries(locals).sort(([a], [b]) => {
            const da = (a.split('/')[1] || '').split('.').length;
            const db = (b.split('/')[1] || '').split('.').length;
            return da !== db ? da - db : a.localeCompare(b);
        })
    );
}

function buildTypeUrls(matches, obfSchema) {
    const out = {};
    for (const [obfPath, origPath] of matches) {
        const leaf = leafOf(obfPath);
        if (!out[leaf]) {
            out[leaf] = { obf: obfPath, orig: origPath, origLeaf: leafOf(origPath) };
        }
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

function rewriteProto(source, matches, fieldMaps) {
    const renames = new Map();
    for (const [obfPath, origPath] of matches) {
        const obfLeaf = leafOf(obfPath);
        const origLeaf = leafOf(origPath);
        if (obfLeaf) renames.set(obfLeaf, origLeaf);
    }
    for (const fm of fieldMaps.values()) {
        for (const [obfName, origName] of fm) {
            if (!renames.has(obfName)) renames.set(obfName, origName);
        }
    }
    const keys = [...renames.keys()].sort((a, b) => b.length - a.length);
    if (!keys.length) return source;
    const pattern = new RegExp(`\\b(${keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');
    return source.replace(pattern, token => renames.get(token) || token);
}

function decodeDump(dump, obfSchema, matches, fieldMaps, realm) {
    function decodeValue(type, value) {
        if (value === null || value === undefined) return value;
        if (Array.isArray(value)) return value.map(item => decodeValue(type, item));
        if (!(type instanceof protobuf.Type) || typeof value !== 'object') return value;

        const fm = fieldMaps.get(type._pmPath);
        const out = {};
        for (const key of Object.keys(value)) {
            if (key === '@type') {
                const inner = findTypeByUrl(obfSchema, value[key]);
                out[key] = value[key];
                if (inner) out['@origType'] = matches.get(inner._pmPath) || null;
                continue;
            }
            const field = type.fieldsArray.find(f => f.name === key);
            const newKey = (fm && fm.get(key)) || key;
            if (!field) {
                out[newKey] = decodeValue(null, value[key]);
                continue;
            }
            if (isAnyField(field)) {
                if (value[key] && typeof value[key] === 'object' && value[key]['@type']) {
                    const inner = findTypeByUrl(obfSchema, value[key]['@type']);
                    out[newKey] = decodeValue(inner, value[key]);
                } else {
                    out[newKey] = decodeValue(null, value[key]);
                }
                continue;
            }
            if (field.resolvedType && field.resolvedType instanceof protobuf.Type) {
                out[newKey] = decodeValue(field.resolvedType, value[key]);
            } else {
                out[newKey] = value[key];
            }
        }
        return out;
    }

    return dump.map(entry => {
        if (entry.realm && entry.realm !== realm) return entry;
        const type = findTypeByUrl(obfSchema, entry.type);
        if (!type) return entry;
        return {
            ...entry,
            origType: matches.get(type._pmPath) || null,
            payload: decodeValue(type, entry.payload),
        };
    });
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function mapToObject(map) {
    return Object.fromEntries([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function mapsToObjects(maps) {
    return Object.fromEntries(
        [...maps.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, map]) => [key, mapToObject(map)])
    );
}

module.exports = {
    generateLocals,
    buildTypeUrls,
    rewriteProto,
    decodeDump,
    writeJson,
    mapToObject,
    mapsToObjects,
};
