'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer } = require('../server');
const { assessVersion, loadConfirmed, applyConfirmed } = require('../../core/net/mapping/dofus/versioned');
const { RealmMappings } = require('../../core/net/mapping/dofus/mappings');

const token = 'versioned-mapping-test-token-24chars';

test('protocol mapping status requires runtime, settings, manifest and realm files to agree', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dofus-version-map-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'auth-mapping', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(root, 'world-mapping', 'world'), { recursive: true });
    fs.writeFileSync(path.join(root, 'mapping-version.json'), JSON.stringify({ protocolVersion: '3.4.1' }));
    for (const file of ['auth-mapping/auth/mapping.json', 'world-mapping/world/mapping.json']) {
        fs.writeFileSync(path.join(root, file), JSON.stringify({ protocolVersion: '3.4.1' }));
    }
    assert.equal(assessVersion({ protocolRoot: root, runtimeVersion: '3.4.1', settingsVersion: '3.4.1' }).status, 'verified');
    assert.equal(assessVersion({ protocolRoot: root, runtimeVersion: '3.4.2', settingsVersion: '3.4.1' }).status, 'mismatch');
    fs.unlinkSync(path.join(root, 'mapping-version.json'));
    assert.equal(assessVersion({ protocolRoot: root, runtimeVersion: '3.4.1', settingsVersion: '3.4.1' }).status, 'unverified');
});

test('an open learning recording confirms and versions its exact captured packet type', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dofus-mapping-session-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const originalWorld = path.join(root, 'schemas', 'original', 'world');
    const obfuscatedWorld = path.join(root, 'schemas', 'obfuscated', 'world');
    const protocolRoot = path.join(root, 'schemas', 'obfuscated');
    fs.mkdirSync(originalWorld, { recursive: true });
    fs.mkdirSync(obfuscatedWorld, { recursive: true });
    fs.writeFileSync(path.join(originalWorld, 'gamemap.proto'), 'syntax = "proto3"; package com.ankama.dofus.server.game.protocol.gamemap; message MapMovementRequest { repeated int32 cells = 1; string map_id = 2; bool cautious = 3; }');
    fs.writeFileSync(path.join(obfuscatedWorld, 'jok.proto'), 'syntax = "proto3"; package Ankama.Dofus.Protocol.Game; message jok { repeated int32 fwbw = 1; int64 fwbx = 2; bool fwby = 3; }');

    const vm = new EventEmitter();
    const client = new EventEmitter();
    Object.assign(client, { type: 'world', server: 'test-world', isAlive: true, netClient: { connected: true } });
    const process = { id: 'mapping-test', pid: 4201, index: 0, env: { ACCOUNT_ID: 'acct' }, channel: new EventEmitter() };
    const mappings = new RealmMappings('world', {
        realm: 'world', protocolVersion: 'old-version', messages: {}, fields: {}, typeUrls: {}, locals: {},
        typeEvidence: {}, fieldEvidence: {}, unresolved: [{ obf: 'Ankama.Dofus.Protocol.Game.jok', leaf: 'jok', candidates: [{ orig: 'com.ankama.dofus.server.game.protocol.gamemap.MapMovementRequest', score: 0.96 }] }]
    });
    mappings.protocolStatus = { status: 'mismatch', runtimeVersion: '3.4.1', mappingVersion: '3.3.9', verified: false };
    Object.assign(vm, {
        initialized: true, hash: 'mapping-vm', process, client, instances: ['organizer-navigation-1-world-4201'],
        cacheKey: id => `${id}:acct`, getScriptCache: () => ({}),
        async requestScript(id, request) {
            assert.equal(id, 'organizer-navigation-1-world-4201');
            assert.equal(request.operation, 'refresh_mappings');
            return { movementConfirmed: mappings.isPacketTypeConfirmed('type.ankama.com/jok', 'client_to_server') };
        },
        load(source, id) { this.instances.push(id); },
        async stopScript(id) { this.instances = this.instances.filter(item => item !== id); this.emit('vm-stopped', { id }); }
    });
    const container = {
        gameId: 1, processList: [process], vmContexts: [vm],
        dofusProtocolStatus: { status: 'mismatch', verified: false, runtimeVersion: '3.4.1', mappingVersion: '3.3.9', settingsVersion: '3.3.9' },
        gameMappings: { world: mappings }, getByPid: pid => pid === process.pid ? process : null
    };
    const server = await startServer({
        instances: [{ gameId: 1, processName: 'Dofus.exe', teamContainer: container }], token, port: 0,
        recordingRoot: path.join(root, 'recordings'),
        protocolRoots: { original: path.join(root, 'schemas', 'original'), obfuscated: path.join(root, 'schemas', 'obfuscated') }
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const mcp = new Client({ name: 'versioned-mapping-test', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => mcp.close());
    const call = async (name, args) => {
        const result = await mcp.callTool({ name, arguments: args });
        assert.equal(result.isError, undefined, result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    const withoutRecording = await mcp.callTool({ name: 'confirm_packet_mapping', arguments: {
        gameId: 1, hash: vm.hash, sessionId: 'no-open-recording', typeUrl: 'type.ankama.com/jok',
        investigationScope: 'Confirm the demonstrated movement request for the current protocol.',
        semanticType: 'MapMovementRequest', direction: 'client_to_server', evidenceSeq: 1
    } });
    assert.equal(withoutRecording.isError, true);
    assert.equal(withoutRecording.structuredContent.error.code, 'OPEN_RECORDING_REQUIRED');
    assert.match(withoutRecording.structuredContent.error.next_step, /open a learning\/recording session/i);
    const wrongRoleDirection = await mcp.callTool({ name: 'confirm_packet_mapping', arguments: {
        gameId: 1, hash: vm.hash, sessionId: 'no-open-recording', typeUrl: 'type.ankama.com/jok',
        investigationScope: 'Check the direction constraints for a state-event role.', semanticType: 'Snapshot',
        direction: 'client_to_server', evidenceSeq: 1, role: 'map_snapshot'
    } });
    assert.equal(wrongRoleDirection.isError, true);
    assert.equal(wrongRoleDirection.structuredContent.error.code, 'MAPPING_ROLE_DIRECTION_MISMATCH');
    const source = 'Debug.info("learning session recorder");';
    const sessionId = 'learning-recording';
    const start = await call('start_recording', {
        gameId: 1, hash: vm.hash, scriptId: 'learning-recorder', sessionId, source
    });
    assert.equal(start.purpose, 'training');
    assert.equal(start.protocolStatus.runtimeVersion, '3.4.1');
    client.emit('packet', {
        type: 'type.ankama.com/jok', mappedType: 'jok', from: 'client', raw: Buffer.from([1, 2, 3]),
        asObject: () => ({ fwbw: [20, 21], fwbx: { low: 153879811, high: 0 }, fwby: false }),
        asMappedObject: () => ({ fwbw: [20, 21], fwbx: { low: 153879811, high: 0 }, fwby: false, '@mappedType': 'jok' })
    });
    const captured = await call('query_recording', { sessionId, investigationScope: 'Inspect the demonstrated movement packet.', direction: 'out', type: 'type.ankama.com/jok' });
    assert.equal(captured.status, 'recording');
    assert.equal(captured.entries[0].seq, 1);
    const confirmed = await call('confirm_packet_mapping', {
        gameId: 1, hash: vm.hash, sessionId, typeUrl: 'type.ankama.com/jok',
        investigationScope: 'Confirm the demonstrated movement request for the current protocol.',
        semanticType: 'MapMovementRequest', direction: 'client_to_server', evidenceSeq: 1,
        fields: { cells: 'fwbw', map_id: 'fwbx', cautious: 'fwby' }, role: 'map_movement'
    });
    assert.equal(confirmed.confirmation.protocolVersion, '3.4.1');
    assert.equal(confirmed.confirmation.role, 'map_movement');
    assert.equal(confirmed.confirmation.obfuscatedType, 'Ankama.Dofus.Protocol.Game.jok');
    assert.ok(confirmed.schemaWarnings.some(message => /map_id/.test(message)));
    assert.equal(confirmed.navigatorRefresh.refreshed, true);
    assert.equal(confirmed.navigatorRefresh.result.movementConfirmed, true);
    assert.equal(mappings.isPacketTypeConfirmed('type.ankama.com/jok', 'client_to_server'), true);
    assert.equal(mappings.isPacketTypeConfirmed('type.ankama.com/jok', 'server_to_client'), false);
    applyConfirmed(mappings, { 'type.ankama.com/jnz': {
        protocolVersion: '3.4.1', typeUrl: 'type.ankama.com/jnz', obfuscatedType: 'Ankama.Dofus.Protocol.Game.jnz',
        semanticType: 'com.ankama.dofus.server.game.protocol.gamemap.MapMovementEvent', direction: 'server_to_client', fields: {}
    } }, '3.4.1');
    assert.equal(mappings.isPacketTypeConfirmed('type.ankama.com/jok', 'client_to_server'), true);
    assert.equal(mappings.isPacketTypeConfirmed('type.ankama.com/jnz', 'server_to_client'), true);
    const stored = loadConfirmed(protocolRoot, '3.4.1');
    assert.equal(stored.realms.world['type.ankama.com/jok'].sessionId, sessionId);
    const search = await call('search_mappings', {
        gameId: 1, hash: vm.hash, sessionId, investigationScope: 'Verify the newly confirmed movement mapping.',
        realm: 'world', query: 'jok', limit: 20
    });
    const confirmedEntry = search.entries.find(entry => entry.section === 'messages' && entry.key.endsWith('.jok'));
    assert.equal(search.protocolStatus.status, 'mismatch');
    assert.equal(confirmedEntry.mappingEvidence.method, 'agent-confirmed');
    assert.equal(confirmedEntry.confirmedForVersion, true);
    assert.equal(confirmedEntry.sendAllowed, true);
    const active = await call('list_contexts', {});
    assert.equal(active[0].protocolStatus.status, 'mismatch');
    assert.deepEqual(active[0].contexts[0].mappingStatus.confirmedPacketTypes.slice().sort(), [
        'type.ankama.com/jnz', 'type.ankama.com/jok'
    ]);
    await call('stop_recording', { sessionId });
    const closedConfirmation = await mcp.callTool({ name: 'confirm_packet_mapping', arguments: {
        gameId: 1, hash: vm.hash, sessionId, typeUrl: 'type.ankama.com/jok', semanticType: 'MapMovementRequest',
        investigationScope: 'Confirm the demonstrated movement request for the current protocol.',
        direction: 'client_to_server', evidenceSeq: 1, fields: {}
    } });
    assert.equal(closedConfirmation.isError, true);
    assert.equal(closedConfirmation.structuredContent.error.code, 'OPEN_RECORDING_REQUIRED');
    const toolNames = (await mcp.listTools()).tools.map(item => item.name);
    assert.ok(!toolNames.includes('start_mapping_recording'));
});

test('Unity client refuses stale/unconfirmed mapped sends and allows a version-confirmed raw type', async () => {
    class FakeNet extends EventEmitter {
        constructor() { super(); this.options = { hostname: 'dofus2-ga-test.ankama-games.com' }; this.connected = true; this.sent = []; }
        async sendToTarget(buffer) { this.sent.push(buffer); }
    }
    class FakeProto {
        static prepareFrame(buffer) { return Buffer.concat([Buffer.from([buffer.length]), buffer]); }
    }
    class FakePacket {
        constructor(type) { this.type = type; this.mappedType = 'MapMovementRequest'; this.proto = { buffer: Buffer.from([1, 2]) }; }
        static fromBuffer() { return new FakePacket('type.ankama.com/jok'); }
    }
    const load = Module._load;
    let DofusUnityClient;
    try {
        Module._load = function (request, parent, isMain) {
            if (parent.filename.endsWith(`${path.sep}dofus.js`)) {
                if (request === '../../proxy') return { GameProcessNetClient: FakeNet };
                if (request === '../proto') return FakeProto;
                if (request === '../packet') return FakePacket;
            }
            return load.apply(this, arguments);
        };
        DofusUnityClient = require('../../core/net/games/dofus');
    } finally { Module._load = load; }

    const mappings = {
        realm: 'world', protocolStatus: { status: 'mismatch', runtimeVersion: '3.4.1', mappingVersion: '3.3.9', verified: false },
        isPacketTypeConfirmed: () => false
    };
    const network = new FakeNet();
    const client = new DofusUnityClient({}, network, { mappings, protocolStatus: mappings.protocolStatus });
    await assert.rejects(client.sendPacket(new FakePacket('type.ankama.com/jok')), /mapping version mismatch/);
    assert.equal(network.sent.length, 0);

    mappings.confirmedPacketTypes = { 'type.ankama.com/jok': { protocolVersion: '3.4.1' } };
    mappings.isPacketTypeConfirmed = type => type === 'type.ankama.com/jok';
    await client.sendPacket(new FakePacket('type.ankama.com/jok'));
    assert.equal(network.sent.length, 1);

    mappings.protocolStatus = { status: 'verified', runtimeVersion: '3.4.1', mappingVersion: '3.4.1', verified: true };
    mappings.confirmedPacketTypes = {};
    mappings.isPacketTypeConfirmed = () => false;
    const verifiedButHeuristic = new DofusUnityClient({}, new FakeNet(), { mappings, protocolStatus: mappings.protocolStatus });
    await assert.rejects(verifiedButHeuristic.sendPacket(new FakePacket('type.ankama.com/lvk')), /not confirmed/);
});
