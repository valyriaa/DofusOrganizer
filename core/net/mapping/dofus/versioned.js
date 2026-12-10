'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION_FILE = 'mapping-version.json';
const CONFIRMED_FILE = 'confirmed-packet-mappings.json';

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function assessVersion({ protocolRoot, runtimeVersion, settingsVersion }) {
    const manifest = readJson(path.join(protocolRoot, VERSION_FILE));
    const mappingVersions = {};
    for (const realm of ['auth', 'world']) {
        const mapping = readJson(path.join(protocolRoot, `${realm}-mapping`, realm, 'mapping.json'));
        mappingVersions[realm] = mapping?.protocolVersion || null;
    }
    const mismatches = [];
    if (runtimeVersion && settingsVersion && runtimeVersion !== settingsVersion) mismatches.push('settings_version_mismatch');
    if (manifest?.protocolVersion && runtimeVersion && manifest.protocolVersion !== runtimeVersion) mismatches.push('manifest_version_mismatch');
    for (const realm of ['auth', 'world']) {
        if (mappingVersions[realm] && runtimeVersion && mappingVersions[realm] !== runtimeVersion) mismatches.push(`${realm}_mapping_version_mismatch`);
    }
    const complete = !!runtimeVersion && settingsVersion === runtimeVersion &&
        manifest?.protocolVersion === runtimeVersion &&
        mappingVersions.auth === runtimeVersion && mappingVersions.world === runtimeVersion;
    return {
        status: complete ? 'verified' : mismatches.length ? 'mismatch' : 'unverified',
        verified: complete,
        runtimeVersion: runtimeVersion || null,
        mappingVersion: manifest?.protocolVersion || settingsVersion || null,
        settingsVersion: settingsVersion || null,
        manifestVersion: manifest?.protocolVersion || null,
        mappingVersions,
        mismatches
    };
}

function loadConfirmed(protocolRoot, protocolVersion) {
    const data = readJson(path.join(protocolRoot, CONFIRMED_FILE));
    if (!data || data.format !== 'organizer-dofus-confirmed-packet-mappings' ||
        data.format_version !== 1 || data.protocolVersion !== protocolVersion || !data.realms || typeof data.realms !== 'object') {
        return { protocolVersion, realms: {} };
    }
    return data;
}

function obfuscatedPathFor(mapping, typeUrl) {
    const leaf = String(typeUrl || '').split('/').pop();
    const typeInfo = mapping.typeUrls?.[leaf];
    if (typeInfo?.obf) return typeInfo.obf;
    const unresolved = mapping.unresolved?.find(item => item?.leaf === leaf || String(item?.obf || '').split('.').pop() === leaf);
    if (unresolved?.obf) return unresolved.obf;
    return Object.keys(mapping.messages || {}).find(key => key.split('.').pop() === leaf) || null;
}

function applyConfirmed(mapping, records, protocolVersion) {
    mapping.confirmedPacketTypes = mapping.confirmedPacketTypes || {};
    if (!mapping.typeEvidence) mapping.typeEvidence = {};
    if (!mapping.fieldEvidence) mapping.fieldEvidence = {};
    for (const [typeUrl, record] of Object.entries(records || {})) {
        if (!record || record.protocolVersion !== protocolVersion || !record.obfuscatedType || !record.semanticType) continue;
        const obf = record.obfuscatedType;
        const leaf = String(typeUrl).split('/').pop();
        mapping.messages[obf] = record.semanticType;
        mapping.typeUrls[leaf] = { obf, orig: record.semanticType, origLeaf: record.semanticType.split('.').pop() };
        mapping.locals[typeUrl] = record.semanticType.split('.').pop();
        mapping.locals[record.semanticType.split('.').pop()] = typeUrl;
        if (record.fields && typeof record.fields === 'object') {
            mapping.fields[obf] = Object.fromEntries(Object.entries(record.fields).map(([semantic, raw]) => [raw, semantic]));
            if (!mapping.fieldEvidence[obf]) mapping.fieldEvidence[obf] = {};
            for (const [semantic, raw] of Object.entries(record.fields)) {
                mapping.fieldEvidence[obf][raw] = { method: 'agent-confirmed', semanticField: semantic, confirmedAt: record.confirmedAt, sessionId: record.sessionId };
            }
        }
        mapping.typeEvidence[obf] = { method: 'agent-confirmed', confidence: 1, confirmedAt: record.confirmedAt, sessionId: record.sessionId };
        mapping.originalToObfuscated?.set(record.semanticType, obf);
        mapping.confirmedPacketTypes[typeUrl] = record;
    }
    if (mapping.protocolStatus) {
        mapping.protocolStatus.confirmedPacketTypeCount = Object.keys(mapping.confirmedPacketTypes).length;
        mapping.protocolStatus.confirmedPacketTypes = Object.keys(mapping.confirmedPacketTypes);
    }
    return mapping;
}

function writeConfirmation({ protocolRoot, protocolVersion, realm, typeUrl, obfuscatedType, semanticType, direction, fields, sessionId, evidenceSeq }) {
    if (!protocolRoot || !protocolVersion || !['auth', 'world'].includes(realm)) throw new Error('A current protocol root, version and realm are required.');
    const file = path.join(protocolRoot, CONFIRMED_FILE);
    const data = loadConfirmed(protocolRoot, protocolVersion);
    if (!data.realms[realm]) data.realms[realm] = {};
    const record = {
        protocolVersion, typeUrl, obfuscatedType, semanticType, direction,
        fields: fields || {}, sessionId, evidenceSeq,
        confirmedAt: new Date().toISOString(), confirmation: 'agent_reviewed_mapping_session'
    };
    data.realms[realm][typeUrl] = record;
    fs.mkdirSync(protocolRoot, { recursive: true });
    const temp = path.join(protocolRoot, `.${CONFIRMED_FILE}.${crypto.randomBytes(8).toString('hex')}.tmp`);
    fs.writeFileSync(temp, JSON.stringify({ format: 'organizer-dofus-confirmed-packet-mappings', format_version: 1, protocolVersion, realms: data.realms }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
    return record;
}

module.exports = { VERSION_FILE, CONFIRMED_FILE, readJson, assessVersion, loadConfirmed, obfuscatedPathFor, applyConfirmed, writeConfirmation };
