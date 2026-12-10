const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const protobuf = require('protobufjs');
const { generateLocals, buildTypeUrls } = require('../../core/net/mapping/dofus/lib/output');
const { propagateManualType, affectedTypes } = require('../../core/net/mapping/dofus/lib/manual');
const { RealmMappings } = require('../../core/net/mapping/dofus/mappings');

const ROOT = path.join(__dirname, '..');
let nextSchemaId = 1;

async function protoFiles(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries.map(entry => {
        const name = path.join(directory, entry.name);
        return entry.isDirectory() ? protoFiles(name) : entry.isFile() && entry.name.endsWith('.proto') ? [name] : [];
    }));
    return files.flat().sort();
}

async function loadSchema(directory) {
    const root = new protobuf.Root();
    await root.load(await protoFiles(directory), { keepCase: true });
    root.resolveAll();
    const types = [];
    const byPath = new Map();
    function visit(node) {
        if (node instanceof protobuf.Type || node instanceof protobuf.Enum) {
            node._pmId = nextSchemaId++;
            node._pmPath = node.fullName.replace(/^\./, '');
            node._pmLeaf = node.name;
            types.push(node);
            byPath.set(node._pmPath, node);
        }
        if (node.nestedArray) node.nestedArray.forEach(visit);
    }
    visit(root);
    return { root, types, byPath };
}

function typePath(type) {
    return type.fullName.replace(/^\./, '');
}

function resolveMessage(schema, name) {
    if (typeof name !== 'string' || !name) throw new Error('Packet type is required.');
    const namePart = name.split('/').pop().replace(/^\./, '');
    const direct = schema.byPath.get(namePart);
    if (direct instanceof protobuf.Type) return direct;
    if (namePart.includes('.')) throw new Error(`Unknown message type '${name}'.`);
    const matches = schema.types.filter(type => type instanceof protobuf.Type && type.name === namePart);
    if (matches.length !== 1) throw new Error(matches.length ? `Ambiguous message type '${name}'.` : `Unknown message type '${name}'.`);
    return matches[0];
}

function resolveFieldPath(packet, fieldName, mapping, obfuscated, original) {
    const root = resolveMessage(obfuscated, packet.packetType || packet.type);
    const originalPath = mapping.messages[typePath(root)];
    if (!originalPath) throw new Error('Select the original packet type before mapping fields.');
    let obfType = root;
    let origType = resolveMessage(original, originalPath);
    let value = packet.payload;
    const pathParts = Array.isArray(packet.fieldPath) && packet.fieldPath.length ? packet.fieldPath.map(String) : [String(fieldName)];
    if (pathParts[pathParts.length - 1] !== String(fieldName)) throw new Error('Field path does not match the selected field.');

    for (let index = 0; index < pathParts.length; index++) {
        const key = pathParts[index];
        const fieldMap = mapping.fields[typePath(obfType)] || {};
        const reverse = Object.entries(fieldMap).filter(([, mapped]) => mapped === key).map(([name]) => name);
        let name = packet.displayMapped && reverse.length === 1 ? reverse[0] : key;
        if (!obfType.fields[name] && reverse.length === 1) name = reverse[0];
        const field = obfType.fields[name];
        if (!field) throw new Error(`Unknown field '${key}' in '${typePath(obfType)}'.`);
        if (index === pathParts.length - 1) return { root, obfType, origType, field };

        const child = field.resolvedType;
        if (!(child instanceof protobuf.Type)) throw new Error(`Field '${key}' does not contain a message.`);
        const origField = origType?.fields[fieldMap[field.name]];
        let nextValue = value?.[key];
        if (field.map && index + 1 < pathParts.length - 1) {
            index++;
            nextValue = nextValue?.[pathParts[index]];
        } else if (field.repeated && /^\d+$/.test(pathParts[index + 1] || '') && index + 1 < pathParts.length - 1) {
            index++;
            nextValue = nextValue?.[pathParts[index]];
        }
        const innerType = typePath(child) === 'google.protobuf.Any' && nextValue?.['@type']
            ? resolveMessage(obfuscated, nextValue['@type'])
            : child;
        const mappedChild = mapping.messages[typePath(innerType)];
        const expectedChild = innerType === child && origField?.resolvedType instanceof protobuf.Type ? origField.resolvedType : null;
        origType = expectedChild || (mappedChild ? resolveMessage(original, mappedChild) : null);
        if (!(origType instanceof protobuf.Type)) throw new Error(`Select a mapped type for field '${key}' first.`);
        obfType = innerType;
        value = nextValue;
    }
    throw new Error('Field path is empty.');
}

async function readJson(file, optional = false) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        if (optional && error.code === 'ENOENT') return null;
        throw new Error(`Cannot read '${file}': ${error.message}`);
    }
}

function replaceContents(target, source) {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, source);
}

function containsAnyType(value, urls, seen = new Set()) {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || seen.has(value)) return false;
    seen.add(value);
    if (typeof value['@type'] === 'string' && urls.has(value['@type'])) return true;
    return Object.values(value).some(child => containsAnyType(child, urls, seen));
}

async function writeFiles(files) {
    const staged = [];
    try {
        for (const [file, value] of files) {
            const temp = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
            await fs.writeFile(temp, JSON.stringify(value, null, 2));
            staged.push([temp, file]);
        }
        for (const [temp, file] of staged) await fs.rename(temp, file);
    } finally {
        await Promise.all(staged.map(([temp]) => fs.rm(temp, { force: true })));
    }
}

function createSuggestionHandlers(options = {}) {
    const outputDir = options.outputDir || path.join(ROOT, 'out');
    const originalDir = options.originalDir || path.join(ROOT, 'original');
    const obfuscatedDir = options.obfuscatedDir || path.join(ROOT, 'obfsucated');
    const schemaCache = new Map();
    let pending = Promise.resolve();

    function realmOf(packet) {
        const realm = packet?.realm;
        if (realm !== 'auth' && realm !== 'world') throw new Error(`Unsupported packet realm '${realm}'.`);
        return realm;
    }

    function directory(realm, live) {
        return options.realmDirectories?.[realm] ||
            (options.outputDir ? path.join(outputDir, realm) : live?.outputDirectory) ||
            path.join(outputDir, realm);
    }

    async function firstDirectory(candidates) {
        for (const candidate of candidates) {
            try {
                if ((await fs.stat(candidate)).isDirectory()) return candidate;
            } catch (error) {
                if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
            }
        }
        throw new Error(`Schema directory not found: ${candidates.join(', ')}`);
    }

    async function schemas(realm, dir) {
        const originalPath = await firstDirectory(options.originalDir
            ? [path.join(originalDir, realm)]
            : [path.join(ROOT, 'assets', 'proto', realm), path.join(originalDir, realm)]);
        const obfuscatedPath = await firstDirectory(options.obfuscatedDir
            ? [path.join(obfuscatedDir, realm)]
            : [path.join(path.dirname(path.dirname(dir)), realm), path.join(obfuscatedDir, realm)]);
        const key = `${realm}\0${originalPath}\0${obfuscatedPath}`;
        if (!schemaCache.has(key)) {
            const task = Promise.all([
                loadSchema(obfuscatedPath),
                loadSchema(originalPath)
            ]).then(([obfuscated, original]) => ({ obfuscated, original }));
            schemaCache.set(key, task);
            task.catch(() => { if (schemaCache.get(key) === task) schemaCache.delete(key); });
        }
        return schemaCache.get(key);
    }

    async function liveFor(realm, packet) {
        const selected = typeof options.getMappings === 'function' ? await options.getMappings(realm, packet) : options.mappings?.[realm];
        const liveMappings = Array.isArray(selected) ? selected : selected ? [selected] : [];
        for (const live of liveMappings) {
            if (live.realm !== realm || !live.messages || !live.fields || !live.typeUrls || !live.locals || !(live.originalToObfuscated instanceof Map)) {
                throw new Error(`Invalid live mappings for '${realm}'.`);
            }
        }
        return liveMappings;
    }

    async function state(packet) {
        const realm = realmOf(packet);
        const liveMappings = await liveFor(realm, packet);
        const live = liveMappings[0];
        const dir = directory(realm, live);
        const [source, schema] = await Promise.all([
            live?.sourceData ? Promise.resolve(live.sourceData) : readJson(path.join(dir, 'mapping.json')),
            schemas(realm, dir)
        ]);
        const mapping = structuredClone(source);
        if (live) {
            mapping.messages = structuredClone(live.messages);
            mapping.fields = structuredClone(live.fields);
            mapping.typeUrls = structuredClone(live.typeUrls);
            mapping.locals = structuredClone(live.locals);
            if (Array.isArray(live.unresolved)) mapping.unresolved = structuredClone(live.unresolved);
        }
        if (mapping.realm !== realm || !mapping.messages || !mapping.fields) throw new Error(`Invalid mapping for '${realm}'.`);
        if (!Array.isArray(mapping.unresolved)) mapping.unresolved = await readJson(path.join(dir, 'unresolved.json'), true) || [];
        return { realm, dir, mapping, liveMappings, ...schema };
    }

    async function getSuggestionsFor(packet, fieldName) {
        realmOf(packet);
        await pending.catch(() => { });
        const { mapping, obfuscated, original } = await state(packet);
        const obfType = resolveMessage(obfuscated, packet.packetType || packet.type);
        if (fieldName !== undefined && fieldName !== null) {
            const { origType } = resolveFieldPath(packet, fieldName, mapping, obfuscated, original);
            return origType.fieldsArray.map(field => field.name);
        }
        const current = mapping.messages[typePath(obfType)];
        const unresolved = mapping.unresolved.find(item => item.obf === typePath(obfType));
        const candidates = (unresolved?.candidates || []).map(candidate => candidate.orig).filter(name => original.byPath.get(name) instanceof protobuf.Type);
        const all = original.types.filter(type => type instanceof protobuf.Type).map(typePath).sort();
        return [...new Set([current, ...candidates, ...all].filter(Boolean))];
    }

    async function applySuggestionFor(packet, originalTypeName, originalFieldName) {
        const realm = realmOf(packet);
        const previous = pending;
        const work = previous.catch(() => { }).then(async () => {
            const current = await state(packet);
            const { dir, mapping, liveMappings, obfuscated, original } = current;
            const obfType = resolveMessage(obfuscated, packet.packetType || packet.type);
            const obfPath = typePath(obfType);
            let rootOriginal;
            let added = false;
            const existingTypes = new Set(Object.keys(mapping.messages));
            let propagation = { displaced: [], resolved: [], changedTypes: [], conflicts: [] };
            if (originalFieldName === undefined || originalFieldName === null) {
                const originalType = resolveMessage(original, originalTypeName);
                rootOriginal = typePath(originalType);
                const old = mapping.messages[obfPath];
                added = !old;
                propagation = propagateManualType({ mapping, obfuscated, original, obfPath, originalPath: rootOriginal });
                mapping.manual.conflicts = propagation.conflicts;
            } else {
                rootOriginal = mapping.messages[obfPath];
                if (!rootOriginal) throw new Error('Select the original packet type before mapping fields.');
                if (originalTypeName !== rootOriginal && originalTypeName !== rootOriginal.split('.').pop()) {
                    throw new Error(`Packet type is mapped to '${rootOriginal}', not '${originalTypeName}'.`);
                }
                const fieldName = packet.fieldName || packet.fieldPath?.[packet.fieldPath.length - 1];
                const { obfType: owner, origType, field } = resolveFieldPath(packet, fieldName, mapping, obfuscated, original);
                if (typeof originalFieldName !== 'string' || !origType.fields[originalFieldName]) {
                    throw new Error(`Unknown field '${originalFieldName}' in '${typePath(origType)}'.`);
                }
                const ownerPath = typePath(owner);
                const fieldMap = { ...(mapping.fields[ownerPath] || {}) };
                mapping.manual ||= {};
                mapping.manual.types ||= {};
                mapping.manual.fields ||= {};
                mapping.manual.fields[ownerPath] ||= {};
                for (const [name, target] of Object.entries(fieldMap)) {
                    if (name === field.name || target !== originalFieldName) continue;
                    delete fieldMap[name];
                    delete mapping.manual.fields[ownerPath][name];
                    if (mapping.manual.autoFields?.[ownerPath]) delete mapping.manual.autoFields[ownerPath][name];
                }
                const occupying = owner.fields[originalFieldName];
                if (occupying && occupying.name !== field.name && !fieldMap[occupying.name]) {
                    throw new Error(`Field '${originalFieldName}' conflicts with an unmapped field; map that field first.`);
                }
                mapping.fields[ownerPath] = { ...fieldMap, [field.name]: originalFieldName };
                mapping.manual.fields[ownerPath][field.name] = originalFieldName;
                if (mapping.manual.autoFields?.[ownerPath]) delete mapping.manual.autoFields[ownerPath][field.name];
                propagation = propagateManualType({ mapping, obfuscated, original, obfPath, originalPath: rootOriginal });
                if (!propagation.changedTypes.includes(ownerPath)) propagation.changedTypes.push(ownerPath);
                mapping.manual.conflicts = propagation.conflicts;
            }

            const { displaced } = propagation;

            const matches = new Map(Object.entries(mapping.messages));
            const fieldMaps = new Map(Object.entries(mapping.fields).map(([name, fields]) => [name, new Map(Object.entries(fields))]));
            mapping.typeUrls = buildTypeUrls(matches, obfuscated);
            mapping.locals = generateLocals(matches, fieldMaps, obfuscated);
            mapping.generatedAt = new Date().toISOString();

            const report = await readJson(path.join(dir, 'report.json'), true);
            if (report) {
                report.unresolved = mapping.unresolved;
                if (report.stats && mapping.stats) report.stats = { ...mapping.stats };
                if (added && !displaced.length && report.byMethod) report.byMethod.manual = (report.byMethod.manual || 0) + 1;
                const propagated = propagation.resolved.filter(name => name !== obfPath && !existingTypes.has(name)).length;
                if (propagated && !displaced.length && report.byMethod) report.byMethod.propagate = (report.byMethod.propagate || 0) + propagated;
                report.lastManualPropagation = propagation;
                if (Array.isArray(report.matchedTopLevel)) report.matchedTopLevel = mapping.topLevel || [];
            }
            const files = [
                [path.join(dir, 'mapping.json'), mapping],
                [path.join(dir, 'fields.json'), mapping.fields],
                [path.join(dir, 'locals.json'), mapping.locals],
                [path.join(dir, 'unresolved.json'), mapping.unresolved],
            ];
            if (report) files.push([path.join(dir, 'report.json'), report]);
            const summaryFile = path.join(path.dirname(dir), 'summary.json');
            const summary = await readJson(summaryFile, true);
            if (summary?.[realm] && mapping.stats) {
                summary[realm].stats = { ...mapping.stats };
                files.push([summaryFile, summary]);
            }
            await writeFiles(files);

            for (const live of liveMappings) {
                replaceContents(live.messages, mapping.messages);
                replaceContents(live.fields, mapping.fields);
                replaceContents(live.typeUrls, mapping.typeUrls);
                replaceContents(live.locals, mapping.locals);
                const unresolved = structuredClone(mapping.unresolved);
                if (Array.isArray(live.unresolved)) {
                    live.unresolved.length = 0;
                    for (const item of unresolved) live.unresolved.push(item);
                } else {
                    live.unresolved = unresolved;
                }
                live.originalToObfuscated.clear();
                for (const [obf, orig] of Object.entries(mapping.messages)) live.originalToObfuscated.set(orig, obf);
                if ('sourceData' in live) {
                    live.sourceData = {
                        ...structuredClone(mapping),
                        messages: live.messages,
                        fields: live.fields,
                        typeUrls: live.typeUrls,
                        locals: live.locals,
                        unresolved: live.unresolved
                    };
                }
            }
            if (typeof options.onUpdated === 'function') await options.onUpdated(realm, mapping, packet);

            const raw = packet.rawPayload ?? packet.packet ?? packet.payload ?? {};
            const mapped = new RealmMappings(realm, mapping);
            const url = packet.packetType || `type.ankama.com/${obfType.name}`;
            const affected = affectedTypes(obfuscated, propagation.changedTypes);
            const affectedUrls = new Set(propagation.changedTypes.map(name => {
                const type = obfuscated.byPath.get(name);
                return type ? `type.ankama.com/${type.name}` : null;
            }).filter(Boolean));
            const updatedPackets = [];
            for (const related of Array.isArray(packet.relatedPackets) ? packet.relatedPackets : []) {
                if (related?.id == null || typeof related.packetType !== 'string' || related.rawPayload == null) continue;
                let type;
                try { type = resolveMessage(obfuscated, related.packetType); } catch (_) { continue; }
                if (!affected.has(typePath(type)) && !containsAnyType(related.rawPayload, affectedUrls)) continue;
                const originalName = mapping.messages[typePath(type)] || null;
                const mappedType = originalName ? mapped.mappedType(related.packetType) : related.packetType;
                updatedPackets.push({
                    id: related.id,
                    packetType: related.packetType,
                    originalTypeName: originalName,
                    mappedType,
                    mappedPacket: originalName
                        ? { ...mapped.transform(obfuscated.root, related.packetType, related.rawPayload), '@mappedType': mappedType }
                        : null
                });
            }
            return {
                originalTypeName: rootOriginal,
                mappedType: mapped.mappedType(url),
                mappedPacket: { ...mapped.transform(obfuscated.root, url, raw), '@mappedType': mapped.mappedType(url) },
                ...propagation,
                updatedPackets
            };
        });
        pending = work;
        try {
            return await work;
        } finally {
            if (pending === work) pending = Promise.resolve();
        }
    }

    return { getSuggestionsFor, applySuggestionFor, invalidateSchemas: () => schemaCache.clear() };
}

function registerSuggestionHandlers(ipcOrMappings, mappingsOrOptions, extraOptions = {}) {
    const isIpc = value => value && typeof value.handle === 'function';
    const isMappings = value => value && typeof value === 'object' &&
        ['auth', 'world'].some(realm => value[realm]?.messages && value[realm]?.fields);
    let ipcMain;
    let options;
    if (isIpc(ipcOrMappings)) {
        ipcMain = ipcOrMappings;
        options = isMappings(mappingsOrOptions)
            ? { ...extraOptions, mappings: mappingsOrOptions }
            : (mappingsOrOptions || {});
    } else {
        const gameMappings = ipcOrMappings;
        if (!isMappings(gameMappings)) throw new Error('Ready game mappings are required.');
        if (isIpc(mappingsOrOptions)) {
            ipcMain = mappingsOrOptions;
            options = { ...extraOptions, mappings: gameMappings };
        } else {
            options = { ...(mappingsOrOptions || {}), mappings: gameMappings };
            ipcMain = options.ipcMain || require('electron').ipcMain;
        }
    }
    if (!isIpc(ipcMain)) throw new Error('Electron ipcMain is required.');
    const handlers = createSuggestionHandlers(options);

    ipcMain.handle('getSuggestionsFor', (_event, packet, fieldName) => handlers.getSuggestionsFor(packet, fieldName));
    ipcMain.handle('applySuggestionFor', (_event, packet, type, fieldName) => handlers.applySuggestionFor(packet, type, fieldName));

    return {
        ...handlers,
        dispose() {
            ipcMain.removeHandler('getSuggestionsFor');
            ipcMain.removeHandler('applySuggestionFor');
        }
    };
}

module.exports = { ...createSuggestionHandlers(), createSuggestionHandlers, registerSuggestionHandlers };