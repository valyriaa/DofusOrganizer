const events = require('events');
const ProtoMessage = require('../proto');
const { GameProcessNetClient } = require('../../proxy');
const GamePacket = require('../packet');
const crypto = require('crypto');

const SERVER_REG = /dofus2-ga-(.+?).ankama-games.com/gm
const AUTH_SERVER = "dofus2-co-production.ankama-games.com";

module.exports = class DofusUnityClient extends events.EventEmitter {

    #process;
    #netClient;
    #type;
    #packetMappings = {};
    #currentCb;
    #store = {};
    #worldRequestField;
    #mappingStatus;

    static get AUTHSERVER() {
        return AUTH_SERVER;
    }

    constructor(process, client, cfg = {}) {
        super();

        if (!client || !(client instanceof GameProcessNetClient)) {
            throw new Error(`client must be instance of 'GameProcessNetClient'`);
        }

        this.#process = process;
        this.#netClient = client;
        this.#type = this.#netClient.options.hostname == AUTH_SERVER
            ?
            "auth"
            :
            "world";

        this.#packetMappings = cfg.mappings?.[this.#type] || cfg.mappings;
        this.#mappingStatus = cfg.protocolStatus?.realms?.[this.#type] || this.#packetMappings?.protocolStatus || cfg.protocolStatus || {
            status: 'unverified', verified: false, runtimeVersion: null, mappingVersion: null
        };

        Object.defineProperty(this.#store, "server", {
            get: () => this.server
        });
        Object.defineProperty(this.#store, "type", {
            get: () => this.#type
        });

        this.#netClient.onClientData = this.#onClientData.bind(this);
        this.#netClient.onTargetData = this.#onTargetData.bind(this);

        this.#netClient.on('close', this.#onDisconnected.bind(this));

        this._targetBuffer = Buffer.alloc(0);
        this._clientBuffer = Buffer.alloc(0);
    }

    get store() {
        return this.#store;
    }

    get pid() {
        return this.#netClient.pid;
    }

    get server() {
        if (this.#type == "auth") {
            return this.#type;
        }
        if (!this.__server) {
            let t = SERVER_REG.exec(this.#netClient.options.hostname);
            if (t) {
                this.__server = t[1];
            }
            else {
                this.__server = this.#netClient.options.hostname.replace('dofus2-ga-', '').replace('.ankama-games.com', '');
            }
        }
        return this.__server;
    }

    get process() {
        return this.#process;
    }

    get netClient() {
        return this.#netClient;
    }

    get type() {
        return this.#type;
    }

    get isAlive() {
        return this.#netClient.connected;
    }

    get mappings() {
        return this.#packetMappings;
    }

    get mappingStatus() {
        return this.#mappingStatus;
    }

    #assertPacketMappingConfirmed(packet) {
        if (this.#packetMappings?.isPacketTypeConfirmed?.(packet?.type, 'client_to_server')) return;
        const runtime = this.#mappingStatus.runtimeVersion || 'unknown';
        const mapped = this.#mappingStatus.mappingVersion || this.#mappingStatus.settingsVersion || 'unknown';
        const evidence = this.#packetMappings?.typeEvidence;
        const leaf = String(packet?.type || '').split('/').pop();
        const obf = this.#packetMappings?.typeUrls?.[leaf]?.obf;
        const method = obf ? evidence?.[obf]?.method : null;
        if (!this.#mappingStatus.verified) {
            throw new Error(`Outgoing Unity packet blocked: protocol mapping version mismatch/unverified (runtime ${runtime}, mapping ${mapped}). Evaluate and confirm this packet type during an open learning/recording session for the runtime version.`);
        }
        throw new Error(`Outgoing Unity packet type '${packet?.type || 'unknown'}' is not confirmed for protocol ${runtime} (current mapping method: ${method || 'unverified'}). Evaluate and confirm it during an open learning/recording session before sending.`);
    }

    close() {
        return this.#netClient.close();
    }

    sendPayload(payload, responseType, timeout) {
        if (this.#type == "auth" && !this.#packetMappings?.urlFor('AuthMessage')) {
            return Promise.reject(new Error(`missing 'AuthMessage' packet mappings.`));
        }
        else if (this.#type == "world" && !this.#packetMappings?.urlFor('WorldMessage')) {
            return Promise.reject(new Error(`missing 'WorldMessage' packet mappings.`));
        }
        return this.#request(-1, payload, responseType, timeout);
    }

    send(_, data) {

        if (!this.isAlive) {
            throw new Error("client not connected.")
        }

        if (typeof data == "string") {
            return this.sendRawBuffer(data);
        }

        return this.sendPacket(this.unwrap(data));
    }

    unwrap(payload, uid = -1, customType = null) {
        const _type = customType || (this.#type == "world" ? "WorldMessage" : "AuthMessage");
        return GamePacket.from(uid, this.#type, _type, payload, this.#packetMappings, {
            requestField: this.#worldRequestField
        });
    }

    async handled(predicate) {
        try {
            const result = await predicate(this);
            return { success: true, ...result };
        }
        catch (error) {
            return { error: error.message, stack: error.stack };
        }
    }

    async sendPacket(packet) {

        if (!this.isAlive) {
            throw new Error("client not connected.")
        }
        if (!(packet instanceof GamePacket)) {
            throw new Error(`not a game packet.`);
        }
        this.#assertPacketMappingConfirmed(packet);

        const buffer = ProtoMessage.prepareFrame(packet.proto.buffer);

        await this.#netClient.sendToTarget(buffer);

        this.emit("packet", packet);

        console.log(`[Dofus3] Send client: ${packet.mappedType} ${buffer.toString('hex')}`);
    }

    async sendRawBuffer(rawHex) {

        if (!this.isAlive) {
            throw new Error("client not connected.")
        }

        const raw = Buffer.from(rawHex, 'hex');
        if (this.#mappingStatus) {
            let packet;
            try { packet = GamePacket.fromBuffer(raw, 'client', this.#type, this.#packetMappings); }
            catch (error) { throw new Error(`Outgoing raw packet cannot be matched to a confirmed versioned type: ${error.message}`); }
            this.#assertPacketMappingConfirmed(packet);
        }
        await this.#netClient.sendToTarget(ProtoMessage.prepareFrame(raw));
        this.emit('packet-dump', { raw, from: 'client', realm: this.type });

        console.log(`[Client][+][Send][${rawHex.slice(0, 10)}...]`);

        // this.emit("packet", packet);
    }

    #onClientData(buffer) {

        this._clientBuffer = Buffer.concat([
            this._clientBuffer,
            buffer
        ]);

        while (true) {
            const v = ProtoMessage.readVarint(this._clientBuffer, 0);
            if (!v) break;

            const { value: msgLen, length: varLen } = v;

            if (this._clientBuffer.length < varLen + msgLen) break;

            const messageBuffer = this._clientBuffer.slice(varLen, varLen + msgLen);

            try {
                const packet = new ProtoMessage(messageBuffer, "client", this.type, this.#packetMappings);

                this.#identifyWorldRequestField(packet);

                const gamePacket = new GamePacket(packet, this.#packetMappings);

                console.log(`[Dofus3] client: ${gamePacket.mappedType || packet.type}`);

                this.emit("packet", gamePacket);
            } catch (err) {
                this.emit('packet-dump', { raw: messageBuffer, from: 'client', realm: this.type, decodeError: err.message });
                console.error(
                    "Client Decode failed:",
                    err
                );

                console.error(
                    "Client Raw:",
                    messageBuffer.toString("hex")
                );
                console.error(
                    "Full Client Raw:",
                    this._clientBuffer.toString("hex")
                );
            }

            this._clientBuffer = this._clientBuffer.slice(varLen + msgLen);
        }
    }

    #identifyWorldRequestField(packet) {
        if (this.#type !== 'world' || this.#worldRequestField || !packet.message) return;
        const message = packet.message;
        const wrapper = packet.realm?.wrapper;
        if (!wrapper || message.$type !== wrapper) return;

        const candidates = [];
        for (const field of wrapper.fieldsArray) {
            if (!Object.prototype.hasOwnProperty.call(message, field.name)) continue;
            const envelope = message[field.name];
            const fields = field.resolvedType?.fieldsArray || [];
            const uidFields = fields.filter(f => f.type === 'int32' && !f.repeated && !f.map);
            const anyFields = fields.filter(f => !f.repeated && !f.map &&
                (f.type === 'Any' || f.resolvedType?.fullName === '.google.protobuf.Any'));
            if (uidFields.length !== 1 || anyFields.length !== 1 || !envelope) continue;
            const any = envelope[anyFields[0].name];
            if (typeof (any?.type_url || any?.typeUrl) !== 'string') continue;
            candidates.push(field.name);
        }
        if (candidates.length === 1) this.#worldRequestField = candidates[0];
    }

    #onTargetData(buffer) {

        this._targetBuffer = Buffer.concat([
            this._targetBuffer,
            buffer
        ]);

        while (true) {
            const v = ProtoMessage.readVarint(this._targetBuffer, 0);
            if (!v) break;

            const { value: msgLen, length: varLen } = v;

            if (this._targetBuffer.length < varLen + msgLen) break;

            const messageBuffer = this._targetBuffer.slice(varLen, varLen + msgLen);

            try {
                const packet = new ProtoMessage(messageBuffer, "target", this.type, this.#packetMappings);
                const gamePacket = new GamePacket(packet, this.#packetMappings);

                this.#currentCb?.(gamePacket);
                this.#internalProcessPacket(gamePacket);

                console.log(`[Dofus3] server: ${gamePacket.mappedType || packet.type} `);

                this.emit("packet", gamePacket);
            } catch (err) {
                this.emit('packet-dump', { raw: messageBuffer, from: 'target', realm: this.type, decodeError: err.message });

                console.error(
                    "Target Decode failed:",
                    err
                );

                console.error(
                    "Target Raw:",
                    messageBuffer.toString("hex")
                );
            }

            this._targetBuffer = this._targetBuffer.slice(varLen + msgLen);
        }
    }

    #request(uid, payload, responseKey, timeoutMs = 10000) {
        return new Promise(async (resolve, reject) => {
            let timeout, settled;

            const _settle = (cb, ...args) => {
                if (settled) {
                    return;
                }
                cb?.(...args);
                settled = true;
            }
            const cleanup = () => {
                timeout && clearTimeout(timeout);
                this.#currentCb = undefined;
                this.#netClient.removeListener('close', onDisconnect);
            };

            const onDisconnect = () => {
                cleanup();
                _settle(reject, new Error(`Account was disconnected.`));
            };

            timeout = setTimeout(() => {
                cleanup();
                _settle(reject, new Error(`Request timed out after ${timeoutMs / 1000}s`));
            }, timeoutMs);

            this.#netClient.once('close', onDisconnect);

            this.#currentCb = (response) => {
                const mapped = response.asMappedObject();

                let data;
                if (this.#type == "world") {
                    if (response.mappedType == responseKey) {
                        data = mapped || {};
                    }
                }
                else {
                    data = mapped.response?.[responseKey];
                }

                if (!data) return;

                cleanup();
                _settle(resolve, data);
            };

            try {
                const packet = this.unwrap(payload, uid);
                const task = this.sendPacket(packet);

                if (responseKey == null) {
                    cleanup();
                    _settle(resolve, data);
                }

                await task;

            } catch (err) {
                cleanup();
                _settle(reject, err);
            }
        });
    }

    #internalProcessPacket(packet) {
        switch (packet.mappedType) {
        }
    }

    #onDisconnected(closeData) {
        this.emit("disconnected", { realm: this.type, ...closeData });
    }
}
