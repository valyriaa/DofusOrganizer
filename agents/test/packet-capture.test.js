'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const path = require('node:path');

class FakeNet extends EventEmitter {
    constructor() { super(); this.options = { hostname: 'world' }; this.connected = true; this.pid = 7; this.sent = []; }
    async sendToTarget(buffer) { this.sent.push(buffer); }
}

test('Unity raw sends and decode failures emit full bytes for the recorder', async () => {
    class FakeProto {
        constructor() { throw new Error('invalid protobuf'); }
        static prepareFrame(buffer) { return Buffer.concat([Buffer.from([buffer.length]), buffer]); }
        static readVarint(buffer) { return buffer.length ? { value: buffer[0], length: 1 } : null; }
    }
    const load = Module._load;
    let Unity;
    try {
        Module._load = function (request, parent, isMain) {
            if (parent.filename.endsWith(`${path.sep}dofus.js`)) {
                if (request === '../../proxy') return { GameProcessNetClient: FakeNet };
                if (request === '../proto') return FakeProto;
                if (request === '../packet') return class GamePacket {
                    constructor() { }
                    static fromBuffer() { return { type: 'type.ankama.com/test-capture' }; }
                };
            }
            return load.apply(this, arguments);
        };
        Unity = require('../../core/net/games/dofus');
    } finally { Module._load = load; }
    const network = new FakeNet();
    const mappingStatus = { status: 'verified', verified: true, runtimeVersion: 'test', mappingVersion: 'test' };
    const mappings = { protocolStatus: mappingStatus, isPacketTypeConfirmed: () => true };
    const client = new Unity({}, network, { mappings, protocolStatus: mappingStatus });
    const packets = [];
    client.on('packet-dump', packet => packets.push(packet));
    await client.sendRawBuffer('6162');
    assert.deepEqual(packets[0].raw, Buffer.from('ab'));
    assert.equal(packets[0].from, 'client');
    network.onTargetData(Buffer.from([2, 0x63, 0x64]));
    assert.deepEqual(packets[1].raw, Buffer.from('cd'));
    assert.equal(packets[1].from, 'target');
    assert.equal(packets[1].decodeError, 'invalid protobuf');
});

test('Retro blocks raw sends when the versioned mapping is missing', async () => {
    const load = Module._load;
    let Retro;
    try {
        Module._load = function (request, parent, isMain) {
            if (request === '../../proxy' && parent.filename.endsWith(`${path.sep}retro.js`)) return { GameProcessNetClient: FakeNet };
            return load.apply(this, arguments);
        };
        Retro = require('../../core/net/games/retro');
    } finally { Module._load = load; }
    const network = new FakeNet();
    const client = new Retro({}, network);
    const packets = [];
    client.on('packet-dump', packet => packets.push(packet));
    await assert.rejects(client.sendRaw(Buffer.from('hello')), /no versioned mapping/);
    assert.equal(network.sent.length, 0);
    assert.equal(packets.length, 0);
});
