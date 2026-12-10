const protobuf = require("protobufjs");
const path = require('path');
const fs = require('fs').promises;

const packagesMapping = {
    "auth": "Ankama.Dofus.Protocol.Connection",
    "world": "Ankama.Dofus.Protocol.Game"
};

function lookupTypeByName(root, name) {
    const qualified = String(name).split('/').pop().replace(/^\./, '');
    try {
        return root.lookupType(qualified);
    } catch (error) {
        const leaf = qualified.split('.').pop();
        const candidates = [];
        const visit = node => {
            if (node instanceof protobuf.Type && node.name === leaf) candidates.push(node);
            if (node.nestedArray) node.nestedArray.forEach(visit);
        };
        visit(root);
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1) {
            throw new Error(`Ambiguous protobuf type '${name}': ${candidates.map(type => type.fullName).join(', ')}`);
        }
        throw error;
    }
}

module.exports = class ProtoMessage {

    #messageBuffer;
    #message;
    #fields = [];
    #fromType;
    #realmKey;
    #typeName;
    #typeValue;
    #mappings;

    static #realms = new Map();

    static Disconnected = (fromType, realmKey) => new ProtoMessage(Buffer.alloc(0), fromType, realmKey);

    constructor(message, fromType, realmKey, mappings) {

        this.#fromType = fromType;
        this.#realmKey = realmKey;
        this.#mappings = mappings && (mappings[realmKey] || mappings);

        if (message instanceof protobuf.Message) {
            this.#message = message;
            this.#messageBuffer = message.$type.encode(this.#message).finish();
        }
        else {
            this.#messageBuffer = Buffer.isBuffer(message) ? message : Buffer.from(message, "hex");

            if (!this.realm || !this.realm.wrapper) {
                return;
            }

            this.#message = this.realm.wrapper.decode(this.#messageBuffer);
        }

        if (this.realm) {

            this.#typeName = this.realm.wrapper._urlName || this.realm.wrapper.name;

            if (this.#realmKey == "world") {
                this.#initializeProps(this.subMessageField);
            }
        }
    }

    get type() {
        return this.#typeName;
    }

    get realm() {
        return ProtoMessage.#realms.get(this.#realmKey);
    }

    get fields() {
        return this.#fields;
    }

    get fromType() {
        return this.#fromType;
    }

    get size() {
        return this.#messageBuffer.length;
    }

    get buffer() {
        return this.#messageBuffer;
    }

    get message() {
        return this.#message;
    }

    get subMessage() {
        return this.#typeValue;
    }

    get subMessageField() {
        return this.#getSubMessageField();
    }

    get subMessageUid() {
        return this.#getSubMessageUid();
    }

    static prepareFrame(buffer) {
        const lengthPrefix = ProtoMessage.encodeVarint(buffer.length);
        return Buffer.concat([lengthPrefix, buffer]);
    }

    static encodeVarint(value) {
        const bytes = [];
        while (value > 127) {
            bytes.push((value & 0x7f) | 0x80);
            value >>>= 7;
        }
        bytes.push(value);
        return Buffer.from(bytes);
    }

    static readVarint(buffer, offset = 0) {
        let result = 0;
        let shift = 0;
        let pos = offset;
        while (true) {
            if (pos >= buffer.length) return null;

            const byte = buffer[pos++];
            result |= (byte & 0x7f) << shift;

            if ((byte & 0x80) === 0) {
                return { value: result, length: pos - offset };
            }

            shift += 7;
        }
    }

    static createType(realmkey, typeName, request = {}, mappings) {
        const realm = ProtoMessage.#realms.get(realmkey);
        if (!realm) {
            throw new Error(`realm ${realmkey} is not initialized.`);
        }
        else if (!realm.wrapper) {
            throw new Error(`wrapper for realm ${realmkey} is not initialized.`);
        }
        let type;
        try {
            type = ProtoMessage.lookupType(realmkey, typeName, mappings);
        } catch {
            throw new Error(`type '${typeName}' not found in realm ${realmkey}.`);
        }

        return type.create(request);
    }

    static createRaw(realmkey, typeName, request = {}, mappings) {
        let type, realm = ProtoMessage.#realms.get(realmkey);
        if (!realm) {
            throw new Error(`realm ${realmkey} is not initialized.`);
        }
        try {
            type = ProtoMessage.lookupType(realmkey, typeName, mappings);
        } catch {
            throw new Error(`type '${typeName}' not found in realm ${realmkey}.`);
        }
        return new ProtoMessage(type.create(request), "client", realmkey, mappings);
    }

    static getRealm(realmKey) {
        return ProtoMessage.#realms.get(realmKey);
    }

    static lookupType(realmKey, typeName, mappings) {
        const realm = ProtoMessage.#realms.get(realmKey);
        if (!realm) throw new Error(`realm ${realmKey} is not initialized.`);
        mappings = mappings && (mappings[realmKey] || mappings);
        const mapped = mappings && mappings.lookupType(realm.root, typeName);
        if (mapped) return mapped;
        const protoType = typeName.replace('type.ankama.com/', `${packagesMapping[realmKey]}.`);
        try {
            return realm.root.lookupType(protoType);
        } catch (error) {
            if (!typeName.startsWith('type.ankama.com/')) throw error;
            return lookupTypeByName(realm.root, typeName);
        }
    }

    static async createRealms(realmsPath) {
        const map = new Map();

        let wrappers = {};
        let wrappersPath = path.join(realmsPath, "wrappers.json");

        try {
            wrappers = JSON.parse(await fs.readFile(wrappersPath, 'utf8'));
        } catch (error) {
            console.warn(`inexisstant or invalid wrappers file '${wrappersPath}'`);
            console.error(error);
            // find it
        }

        for (let realmKey of Object.keys(packagesMapping)) {

            const realmPath = path.join(realmsPath, realmKey);
            const wrapperName = wrappers[realmKey];

            let entries;
            try {
                entries = await fs.readdir(realmPath);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                console.warn(`proto realm '${realmKey}' missing at ${realmPath}.`);
                continue;
            }
            const protoFiles = entries.filter(file => file.endsWith(".proto")).map(file => path.join(realmPath, file));

            const root = new protobuf.Root();
            await root.load(protoFiles, { keepCase: true });
            root.resolveAll();

            let wrapper = wrapperName ? lookupTypeByName(root, wrapperName) : null;

            if (wrapper && !wrapper._urlName) {
                wrapper._urlName = `type.ankama.com/${wrapper.name}`;
            }

            map.set(realmKey, {
                root,
                wrapper,
                realmKey
            });

            console.info(`proto realm '${realmKey}' initialized.`);
        }

        ProtoMessage.#realms = map;

        return map;
    }

    toJSON() {
        if (!this.realm?.wrapper) {
            return this.#message || {};
        }
        if (this.#typeValue && this.#realmKey != 'auth') {
            const MessageType = this.#typeValue.$type;
            return MessageType.toObject(this.#typeValue, {
                enums: Number,
                defaults: true
            });
        }
        return this.realm.wrapper.toObject(this.#message, { enums: Number });
    }

    #initializeProps(targetAny) {
        const { type_url, value } = targetAny || {};

        this.#typeName = type_url || this.#typeName;
        this.#typeValue = value || null;

        if (this.#typeName && this.#typeValue) {
            if (!(this.#typeValue instanceof protobuf.Message)) {
                try {
                    const MessageType = ProtoMessage.lookupType(this.#realmKey, this.#typeName, this.#mappings);
                    this.#typeValue = MessageType.decode(this.#typeValue);
                } catch (err) {
                    console.error(`Failed to decode type [${this.#typeName}].`);
                    this.#typeValue = null;
                }
            }
        }
    }

    #getSubMessageField() {
        if (!this.#message) {
            return null;
        }
        const propkey = Object.keys(this.#message).filter(e => this.#isValidWorldSubMessage(e)).shift();
        const currentProp = this.#message[propkey];
        if (!propkey || !currentProp) return null;
        const field = this.#message.$type.fields[propkey];
        if (!field || !field.resolvedType) {
            return;
        }
        const targetAny = Object.values(field.resolvedType.fields).filter(f =>
            currentProp[f.name] && (f.type.toLowerCase() == "any" || f.resolvedType?.fullName === '.google.protobuf.Any')
        ).shift();
        if (!targetAny) return null;
        return currentProp[targetAny.name];
    }

    #isValidWorldSubMessage(e) {
        const message = this.#message[e];
        if (!message ||
            typeof message != 'object' ||
            Array.isArray(message)) {
            return false;
        }
        return true;
    }

    #getSubMessageUid() {
        if (!this.#message) {
            return null;
        }
        const propkey = Object.keys(this.#message).filter(e => typeof this.#message[e] == 'object' && !!this.#message[e]).shift();
        const currentProp = this.#message[propkey];
        if (!propkey || !currentProp) return null;
        const field = this.#message.$type.fields[propkey];
        if (!field || !field.resolvedType) {
            return;
        }
        const targetInt = Object.values(field.resolvedType.fields).filter(f => currentProp[f.name] && f.type.toLowerCase() == "int32").shift();
        if (!targetInt) return null;
        return currentProp[targetInt.name];
    }
}
