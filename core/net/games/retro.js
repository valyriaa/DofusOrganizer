const events = require('events');
const { GameProcessNetClient } = require('../../proxy');
const RetroPacket = require('../mapping/retro');

const SERVER_REG = /dofusretro-ga-(.+?).ankama-games.com/gm
const AUTH_SERVER = "dofusretro-co-production.ankama-games.com";

module.exports = class DofusRetroClient extends events.EventEmitter {

    #process;
    #netClient;
    #type;
    #store = {};
    #packetMapping;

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
        this.#packetMapping = cfg?.mappings ?? cfg;

        this.#type = this.#netClient.options.hostname == AUTH_SERVER
            ?
            "auth"
            :
            "world";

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

    get pid() {
        return this.#netClient.pid;
    }

    get store() {
        return this.#store;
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
                this.__server = this.#netClient.options.hostname.replace('dofusretro-ga-', '').replace('.ankama-games.com', '');
            }
        }
        return this.__server;
    }

    get netClient() {
        return this.#netClient;
    }

    get mappings() {
        return this.#packetMapping;
    }

    get mappingStatus() {
        return RetroPacket.mappingStatus(this.#packetMapping);
    }

    get electron() {
        return this.#process.electronChannel;
    }

    get type() {
        return this.#type;
    }

    get isAlive() {
        return this.#netClient.connected;
    }

    get process() {
        return this.#process;
    }

    close() {
        return this.#netClient.close();
    }

    async send(data, payload) {
        const packetData = typeof data === 'string'
            ? { ...(payload && typeof payload === 'object' ? payload : {}), message: data }
            : data;
        const packetStr = RetroPacket.PackPacket(packetData, this.#packetMapping);
        const packet = RetroPacket.UnpackPacket(packetStr, this.#packetMapping);
        RetroPacket.assertVersionedOutgoing(packet, this.#packetMapping, { mode: 'structured', realm: this.#type });
        await this.#writeRaw(Buffer.from(packetStr));
    }

    async sendRaw(packetBuff) {
        const packet = RetroPacket.UnpackPacket(packetBuff.toString('utf8'), this.#packetMapping);
        RetroPacket.assertVersionedOutgoing(packet, this.#packetMapping, { mode: 'raw', realm: this.#type });
        await this.#writeRaw(packetBuff);
    }

    async sendMappedRaw(packet, expectedMappingVersion) {
        const status = RetroPacket.mappingStatus(this.#packetMapping);
        if (!status.verified) throw new Error('Outgoing Retro packet blocked: no versioned mapping is active.');
        if (expectedMappingVersion !== status.mappingVersion) throw new Error('Outgoing Retro packet blocked: mapping revision is stale.');
        await this.sendRaw(Buffer.from(packet, 'utf8'));
    }

    async #writeRaw(packetBuff) {
        const finalBuf = Buffer.concat([
            packetBuff,
            Buffer.from([0x0a, 0x00])
        ]);

        await this.#netClient.sendToTarget(finalBuf);

        const rawPacket = finalBuf.slice(0, finalBuf.indexOf(0x00));
        const packetStr = rawPacket.toString("utf-8");
        const packet = RetroPacket.UnpackPacket(packetStr, this.#packetMapping);

        packet.raw = packetStr.toString("utf8");
        packet.fromType = "client";
        packet.mappedType = packet.message;

        console.log('[Retro] client: ' + packet.message, rawPacket.toString("hex"))

        this.emit("packet", packet);
    }

    static #clientDecryptDel = Buffer.from([0xc3, 0xb9], 'hex');

    #onClientData(data) {
        this._clientBuffer = Buffer.concat([this._clientBuffer, data]);
        let index;
        while ((index = this._clientBuffer.indexOf(0x00)) !== -1) {

            const packetBuf = this._clientBuffer.slice(0, index);
            this._clientBuffer = this._clientBuffer.slice(index + 1);

            let buffer = packetBuf;
            let encryptedPacket;

            if (this.#type == "world") {
                let bufferIndex = packetBuf.lastIndexOf(DofusRetroClient.#clientDecryptDel);
                if (bufferIndex > -1) {
                    encryptedPacket = packetBuf.slice(bufferIndex + DofusRetroClient.#clientDecryptDel.length);
                    buffer = encryptedPacket;
                }
            }

            const rawPacket = buffer.toString("utf-8");
            const packet = RetroPacket.UnpackPacket(rawPacket, this.#packetMapping);

            packet.raw = packetBuf;
            
            if (encryptedPacket !== undefined) {
                packet.encrypted = encryptedPacket;
            }
            packet.fromType = "client";
            packet.mappedType = packet.message;

            console.log('[Retro] client: ' + packet.message)

            this.emit("packet", packet);
        }
    }

    #onTargetData(data) {
        this._targetBuffer = Buffer.concat([this._targetBuffer, data]);
        let index;
        while ((index = this._targetBuffer.indexOf(0x00)) !== -1) {

            const packetBuf = this._targetBuffer.slice(0, index);
            this._targetBuffer = this._targetBuffer.slice(index + 1);

            const rawPacket = packetBuf.toString("utf-8");
            const packet = RetroPacket.UnpackPacket(rawPacket, this.#packetMapping);

            packet.raw = rawPacket;
            packet.fromType = "server";
            packet.mappedType = packet.message;

            console.log('[Retro] server: ' + packet.message)

            this.emit("packet", packet);
        }
    }

    #onDisconnected() {

        this.emit("disconnected");
    }
}
