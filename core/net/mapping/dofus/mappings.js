const fs = require('fs').promises;
const path = require('path');
const protobuf = require('protobufjs');

const DEFAULT_OUT = path.join(__dirname, '..', 'out');

class RealmMappings {
    constructor(realm, data) {
        if (data.realm !== realm || !data.messages || !data.fields || !data.typeUrls || !data.locals) {
            throw new Error(`Invalid mapper output for realm '${realm}'.`);
        }
        this.realm = realm;
        this.messages = data.messages;
        this.fields = data.fields;
        this.typeUrls = data.typeUrls;
        this.locals = data.locals;
        this.unresolved = Array.isArray(data.unresolved) ? data.unresolved : null;
        this.protocolVersion = data.protocolVersion || null;
        this.typeEvidence = data.typeEvidence || {};
        this.fieldEvidence = data.fieldEvidence || {};
        this.confirmedPacketTypes = {};
        Object.defineProperties(this, {
            sourceData: { value: data, writable: true, configurable: true },
            outputDirectory: { value: null, writable: true, configurable: true }
        });
        this.originalToObfuscated = new Map();
        for (const [obfuscated, original] of Object.entries(this.messages)) {
            this.originalToObfuscated.set(original, obfuscated);
        }
    }

    urlFor(type) {
        if (typeof type !== 'string') return undefined;
        if (type.startsWith('type.ankama.com/')) {
            const info = this.typeUrls[type.split('/').pop()];
            return info && this.messages[info.obf] ? type : undefined;
        }
        const obfuscated = this.originalToObfuscated.get(type);
        if (obfuscated) return `type.ankama.com/${obfuscated.split('.').pop()}`;
        const url = this.locals[type];
        const info = typeof url === 'string' && this.typeUrls[url.split('/').pop()];
        return info && this.messages[info.obf] ? url : undefined;
    }

    mappedType(type) {
        const info = this.typeUrls[String(type || '').split('/').pop()];
        const original = info && this.messages[info.obf];
        return original ? original.split('.').pop() : type;
    }

    isPacketTypeConfirmed(type, direction = null) {
        const url = String(type || '').startsWith('type.ankama.com/') ? type : this.urlFor(type);
        if (!url) return false;
        const confirmation = this.confirmedPacketTypes[url];
        const leaf = url.split('/').pop();
        const info = this.typeUrls[leaf];
        const semantic = info && this.messages[info.obf];
        if (confirmation && confirmation.protocolVersion === this.protocolStatus?.runtimeVersion &&
            confirmation.semanticType === semantic && (!direction || confirmation.direction === direction)) return true;
        const evidence = info && this.typeEvidence?.[info.obf];
        return this.protocolStatus?.verified === true && ['manual', 'anchor'].includes(evidence?.method);
    }

    lookupType(root, name) {
        const url = this.urlFor(name) || name;
        const leaf = String(url || '').split('/').pop();
        const info = this.typeUrls[leaf];
        const fullName = info && info.obf;
        try {
            return root.lookupType(fullName || name);
        } catch {
            return null;
        }
    }

    transform(root, typeName, value, reverse = false) {
        const type = this.lookupType(root, typeName);
        if (!type) return value;
        const preferObfuscated = reverse && typeof typeName === 'string' && typeName.startsWith('type.ankama.com/');
        return this._transformValue(root, type, value, reverse, preferObfuscated);
    }

    _transformValue(root, type, value, reverse, preferObfuscated) {
        if (value == null || typeof value !== 'object' || Buffer.isBuffer(value)) return value;
        if (Array.isArray(value)) return value.map(item => this._transformValue(root, type, item, reverse, preferObfuscated));
        if (!(type instanceof protobuf.Type)) return value;

        // Any objects represented with @type carry a different message schema.
        if (type.fullName === '.google.protobuf.Any' && value['@type']) {
            const inner = this.lookupType(root, value['@type']);
            if (inner) return this._transformValue(root, inner, value, reverse, preferObfuscated);
        }

        const fields = this.fields[type.fullName.replace(/^\./, '')] || {};
        const reverseFields = reverse ? Object.fromEntries(Object.entries(fields).map(([a, b]) => [b, a])) : null;
        const result = {};
        for (const [key, item] of Object.entries(value)) {
            const obfuscatedKey = reverse
                ? (preferObfuscated && Object.prototype.hasOwnProperty.call(type.fields, key) ? key : (reverseFields[key] || key))
                : key;
            const mappedKey = reverse ? obfuscatedKey : (fields[key] || key);
            const field = type.fields[obfuscatedKey];
            const child = field && field.resolvedType;
            if (field && field.map && item && typeof item === 'object' && !Array.isArray(item)) {
                result[mappedKey] = Object.fromEntries(Object.entries(item).map(([k, v]) => [k, this._transformValue(root, child, v, reverse, preferObfuscated)]));
            } else {
                result[mappedKey] = this._transformValue(root, child, item, reverse, preferObfuscated);
            }
        }
        return result;
    }
}

async function loadRealmMappings(realm, outDir = DEFAULT_OUT) {
    if (!['auth', 'world'].includes(realm)) throw new Error(`Unknown realm '${realm}'.`);
    const file = path.join(outDir, realm, 'mapping.json');
    let data;
    try {
        data = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        throw new Error(`Cannot load mapper output '${file}': ${error.message}`);
    }
    if (!Array.isArray(data.unresolved)) {
        try {
            data.unresolved = JSON.parse(await fs.readFile(path.join(outDir, realm, 'unresolved.json'), 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') throw new Error(`Cannot load unresolved mappings for '${realm}': ${error.message}`);
            data.unresolved = [];
        }
    }
    const mappings = new RealmMappings(realm, data);
    mappings.outputDirectory = path.dirname(path.resolve(file));
    return mappings;
}

async function loadMappings(outDir = DEFAULT_OUT) {
    const [auth, world] = await Promise.all([
        loadRealmMappings('auth', outDir),
        loadRealmMappings('world', outDir)
    ]);
    return { auth, world };
}

module.exports = { loadMappings, loadRealmMappings, RealmMappings };
