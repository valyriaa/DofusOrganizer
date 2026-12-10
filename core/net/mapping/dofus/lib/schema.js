const protobuf = require('protobufjs');
const fs = require('fs');
const path = require('path');

const PRIMITIVES = new Set([
    'double', 'float', 'int32', 'int64', 'uint32', 'uint64',
    'sint32', 'sint64', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64',
    'bool', 'string', 'bytes',
]);

const NUMERIC = new Set([
    'double', 'float', 'int32', 'int64', 'uint32', 'uint64',
    'sint32', 'sint64', 'fixed32', 'fixed64', 'sfixed32', 'sfixed64',
]);

const LONG_TYPES = new Set(['int64', 'uint64', 'sint64', 'fixed64', 'sfixed64']);

let nextId = 1;

function collectProtoFiles(p) {
    const stat = fs.statSync(p);
    if (!stat.isDirectory()) return [p];
    return fs.readdirSync(p, { withFileTypes: true }).flatMap(e => {
        const full = path.join(p, e.name);
        return e.isDirectory() ? collectProtoFiles(full) : e.name.endsWith('.proto') ? [full] : [];
    });
}

function pathOf(node) {
    const parts = [];
    let cur = node;
    while (cur && cur.name) {
        parts.unshift(cur.name);
        cur = cur.parent;
    }
    return parts.join('.');
}

function leafOf(nodeOrPath) {
    const p = typeof nodeOrPath === 'string' ? nodeOrPath : pathOf(nodeOrPath);
    return p.split('.').pop();
}

function collectAll(node, out = []) {
    if (node instanceof protobuf.Type || node instanceof protobuf.Enum) out.push(node);
    if (node.nestedArray) node.nestedArray.forEach(c => collectAll(c, out));
    return out;
}

function isAnyField(field) {
    if (!field) return false;
    if (field.type === 'Any') return true;
    return typeof field.type === 'string' && /(^|\.)google\.protobuf\.Any$/.test(field.type);
}

function kindOfField(field) {
    if (isAnyField(field)) return 'any';
    if (PRIMITIVES.has(field.type)) return field.type;
    if (field.resolvedType instanceof protobuf.Enum) return 'enum';
    return 'msg';
}

function isLongKind(kind) {
    return LONG_TYPES.has(kind);
}

function typeKind(node) {
    if (node instanceof protobuf.Enum) return 'enum';
    if (node instanceof protobuf.Type) return 'msg';
    return 'unknown';
}

function loadSchema(dir) {
    const root = new protobuf.Root();
    return root.load(collectProtoFiles(dir), { keepCase: true }).then(() => {
        const types = collectAll(root);
        for (const t of types) {
            if (!t._pmId) t._pmId = nextId++;
            t._pmPath = pathOf(t);
            t._pmLeaf = leafOf(t);
            t._pmKind = typeKind(t);
        }
        const byPath = new Map();
        for (const t of types) byPath.set(t._pmPath, t);
        return { dir, root, types, byPath };
    });
}

function fieldInfo(field) {
    return {
        id: field.id,
        name: field.name,
        type: field.type,
        kind: kindOfField(field),
        repeated: !!field.repeated,
        optional: !!field.optional,
        oneof: field.partOf ? field.partOf.name : null,
        oneofIds: field.partOf ? field.partOf.fieldsArray.map(f => f.id).sort((a, b) => a - b) : null,
        index: field.index,
        resolved: field.resolvedType ? pathOf(field.resolvedType) : null,
        long: PRIMITIVES.has(field.type) && isLongKind(field.type),
    };
}

function typeInfo(node, depth = 0, seen = new Set()) {
    if (!node) return null;
    if (node instanceof protobuf.Enum) {
        return {
            path: pathOf(node),
            leaf: leafOf(node),
            kind: 'enum',
            values: Object.entries(node.values).map(([name, value]) => ({ name, value })),
        };
    }
    if (!(node instanceof protobuf.Type)) return null;
    const info = {
        path: pathOf(node),
        leaf: leafOf(node),
        kind: 'msg',
        fields: node.fieldsArray.map(fieldInfo),
    };
    if (depth > 0 && !seen.has(node._pmId)) {
        const nextSeen = new Set(seen);
        nextSeen.add(node._pmId);
        info.children = {};
        for (const field of node.fieldsArray) {
            if (field.resolvedType && !isAnyField(field)) {
                const childPath = pathOf(field.resolvedType);
                if (!info.children[childPath]) {
                    info.children[childPath] = typeInfo(field.resolvedType, depth - 1, nextSeen);
                }
            }
        }
    }
    return info;
}

function findTypeByLeaf(schema, leaf) {
    return schema.types.find(t => t._pmLeaf === leaf) || null;
}

function findTypeByUrl(schema, url) {
    if (!url) return null;
    const leaf = String(url).split('/').pop();
    return findTypeByLeaf(schema, leaf);
}

module.exports = {
    protobuf,
    PRIMITIVES,
    NUMERIC,
    LONG_TYPES,
    collectProtoFiles,
    pathOf,
    leafOf,
    collectAll,
    isAnyField,
    kindOfField,
    isLongKind,
    typeKind,
    loadSchema,
    fieldInfo,
    typeInfo,
    findTypeByLeaf,
    findTypeByUrl,
};
