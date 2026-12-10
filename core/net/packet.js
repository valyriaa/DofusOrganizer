const ProtoMessage = require('./proto');
const { loadMappings, loadRealmMappings } = require('./mapping/dofus/mappings');

function GamePacket(protoMessage, mappings) {

    if (!(protoMessage instanceof ProtoMessage)) {
        throw new Error('invalid protoMessage type.');
    }

    mappings = mappings && (mappings[protoMessage.realm?.realmKey] || mappings);
    this.props = {};

    for (let prop of Object.entries(protoMessage.toJSON())) {
        const [key, value] = prop;
        this[key] = value;
    }

    Object.defineProperties(this, {
        raw: {
            get: () => protoMessage.buffer,
        },
        asObject: {
            value: () => protoMessage.toJSON(),
            configurable: false,
            writable: false
        },
        asMappedObject: {
            value: () => GamePacket.map(this),
            configurable: false,
            writable: false
        },
        from: {
            value: protoMessage.fromType,
            configurable: false,
            writable: false
        },
        realm: {
            value: protoMessage.realm?.realmKey || "?",
            configurable: false,
            writable: false
        },
        type: {
            value: protoMessage.type,
            configurable: false,
            writable: false
        },
        mappedType: {
            value: mappings ? mappings.mappedType(protoMessage.type) : protoMessage.type,
            configurable: false,
            writable: false
        },
        proto: {
            value: protoMessage,
            configurable: false,
            writable: false
        },
        mappings: {
            value: mappings,
            configurable: false,
            writable: false
        }
    });

    Object.freeze(this);
}

GamePacket.fromBuffer = function (buffer, from, realm, mappings) {
    return new GamePacket(new ProtoMessage(buffer, from, realm, mappings), mappings);
}

GamePacket.loadMappings = loadMappings;
GamePacket.loadRealmMappings = loadRealmMappings;

GamePacket.map = function (packet) {
    if (!(packet instanceof GamePacket)) {
        return packet;
    }
    const data = packet.asObject();
    if (!packet.mappings || !packet.proto.realm) return data;
    const mapped = packet.mappings.transform(packet.proto.realm.root, packet.type, data);
    return { ...mapped, '@mappedType': packet.mappedType };
}

GamePacket.unmap = function (type, data, mappings) {
    if (!mappings) throw new Error('realm mappings are not loaded.');
    const realm = ProtoMessage.getRealm(mappings.realm);
    if (!realm) throw new Error(`realm ${mappings.realm} is not initialized.`);
    return mappings.transform(realm.root, type, data || {}, true);
}

function worldRequestFields(wrapper, mappings, requestField) {
    const wrapperPath = wrapper.fullName.replace(/^\./, '');
    const originalWrapper = mappings.messages[wrapperPath];
    if (!originalWrapper) throw new Error(`Missing original mapping for world wrapper '${wrapperPath}'.`);
    const separator = originalWrapper.lastIndexOf('.');
    const requestPaths = new Set([
        separator < 0 ? 'Request' : `${originalWrapper.slice(0, separator)}.Request`,
        `${originalWrapper}.Request`
    ]);
    const fields = wrapper.fieldsArray.filter(field => field.resolvedType?.fieldsArray);
    const wrapperMapping = mappings.fields[wrapperPath] || {};
    let candidates = requestField
        ? fields.filter(field => field.name === requestField)
        : fields.filter(field => wrapperMapping[field.name] === 'request');
    if (!requestField && !candidates.length) {
        candidates = fields.filter(field => {
            const childPath = field.resolvedType.fullName.replace(/^\./, '');
            return requestPaths.has(mappings.messages[childPath]);
        });
    }
    if (candidates.length !== 1) {
        throw new Error(`Cannot uniquely identify the request field of world wrapper '${wrapperPath}' from the mappings.`);
    }

    const field = candidates[0];
    const child = field.resolvedType;
    const childMapping = mappings.fields[child.fullName.replace(/^\./, '')] || {};
    function selectField(predicate, originalName) {
        const matching = child.fieldsArray.filter(predicate);
        const mapped = matching.filter(item => childMapping[item.name] === originalName);
        if (mapped.length === 1) return mapped[0];
        return matching.length === 1 ? matching[0] : null;
    }
    const uid = selectField(item => item.type === 'int32' && !item.repeated, 'uid');
    const content = selectField(item => !item.repeated && (item.type === 'Any' || item.resolvedType?.fullName === '.google.protobuf.Any'), 'content');
    if (!uid || !content || !content.resolvedType) {
        throw new Error(`Cannot identify the UID and Any fields of world request '${child.fullName}'.`);
    }
    return { field, uid, content };
}

GamePacket.from = function (uid, realm, type, data, mappings, options = {}) {
    mappings = mappings && (mappings[realm] || mappings);
    if (mappings && mappings.realm !== realm) throw new Error(`Mappings do not match realm '${realm}'.`);
    const wrapperType = mappings && mappings.urlFor(type);
    if (!wrapperType) {
        throw new Error(`unmapped type '${type}'`);
    }
    if (realm === "world") {
        const reqType = Object.keys(data).shift();
        // Unresolved obfuscated URLs can still be encoded using the loaded schema.
        const requestType = mappings.urlFor(reqType) ||
            (typeof reqType === 'string' && reqType.startsWith('type.ankama.com/') ? reqType : undefined);
        if (!requestType) throw new Error(`unmapped type '${reqType}'`);
        const createRequestPacket = ProtoMessage.createType(
            realm,
            requestType,
            GamePacket.unmap(reqType, data[reqType], mappings),
            mappings
        );

        const encodedRequestValue = createRequestPacket.$type.encode(createRequestPacket).finish();
        const wrapper = ProtoMessage.lookupType(realm, wrapperType, mappings);
        const requestField = wrapper === ProtoMessage.getRealm(realm)?.wrapper ? options.requestField : undefined;
        const { field, uid: uidField, content } = worldRequestFields(wrapper, mappings, requestField);
        const anyType = content.resolvedType;
        const typeUrlField = anyType.fields.type_url ? 'type_url' : 'typeUrl';
        if (!anyType.fields[typeUrlField] || !anyType.fields.value) {
            throw new Error(`Invalid Any type '${anyType.fullName}'.`);
        }
        const payloadContent = anyType.create({ [typeUrlField]: requestType, value: encodedRequestValue });
        const request = field.resolvedType.create({ [uidField.name]: `${uid}`, [content.name]: payloadContent });
        const unmapped = { [field.name]: request };
        const worldRequest = ProtoMessage.createType(
            realm,
            wrapperType,
            unmapped,
            mappings
        );

        return new GamePacket(new ProtoMessage(worldRequest, "client", realm, mappings), mappings);
    }

    return new GamePacket(
        ProtoMessage.createRaw(
            realm,
            wrapperType,
            GamePacket.unmap(type, { request: { uuid: `${uid}`, ...data } }, mappings),
            mappings
        ),
        mappings
    );
}

GamePacket.Disconnected = (gameId, disconnectData) => {
    switch (gameId) {
        case 1:
            return new GamePacket(ProtoMessage.Disconnected(disconnectData.from, disconnectData.realm));
        default:
            return {};
    }
}

module.exports = GamePacket;
