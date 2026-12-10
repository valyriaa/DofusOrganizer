'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer } = require(process.env.ORGANIZER_MCP_TEST_SERVER || '../server');
const protobuf = require('protobufjs');

test('a decoded default value does not imply the field appeared on the wire', () => {
    const type = new protobuf.Type('Synthetic')
        .add(new protobuf.Field('first', 1, 'int64'))
        .add(new protobuf.Field('second', 2, 'int64'));
    const wire = type.encode({ first: 42 }).finish();
    const decoded = type.toObject(type.decode(wire), { defaults: true, longs: String });
    assert.equal(decoded.second, '0');
    const reader = protobuf.Reader.create(wire);
    const tags = [];
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        tags.push(tag >>> 3);
        reader.skipType(tag & 7);
    }
    assert.deepEqual(tags, [1]);
});

test('schema inspection compares semantic and current field numbers without packet dumps', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-schema-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const original = path.join(root, 'original');
    const obfuscated = path.join(root, 'obfuscated');
    fs.mkdirSync(path.join(original, 'world'), { recursive: true });
    fs.mkdirSync(path.join(obfuscated, 'world'), { recursive: true });
    fs.writeFileSync(path.join(original, 'world', 'messages.proto'), 'syntax="proto3"; package game; message EnterRequest { int64 owner = 1; }');
    const current = path.join(obfuscated, 'world', 'messages.proto');
    fs.writeFileSync(current, 'syntax="proto3"; package wire; message first { int64 a = 1; int64 b = 2; }');
    const vm = new EventEmitter();
    const gameClient = new EventEmitter();
    Object.assign(gameClient, { type: 'world', server: 'test-world', isAlive: true, netClient: { connected: true } });
    Object.assign(vm, {
        initialized: true, hash: 'schema-world', process: { id: 'schema-process', pid: 42, index: 0 },
        client: gameClient, instances: ['schema-recorder'], getScriptCache: () => ({})
    });
    const container = { gameId: 1, processList: [], vmContexts: [vm], dofusProtocolStatus: { runtimeVersion: 'test-version' }, gameMappings: { world: {} } };
    const token = 'test-token-with-at-least-24-characters';
    const server = await startServer({ instances: [{ gameId: 1, teamContainer: container }], token, port: 0, protocolRoots: { original, obfuscated }, recordingRoot: path.join(root, 'recordings') });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const client = new Client({ name: 'schema-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    const sessionId = 'schema-recording';
    const started = await client.callTool({ name: 'start_recording', arguments: {
        gameId: 1, hash: vm.hash, scriptId: 'schema-recorder', sessionId
    } });
    assert.equal(started.isError, undefined, started.content?.[0]?.text);
    const call = async args => {
        const result = await client.callTool({ name: 'inspect_protocol_schema', arguments: {
            gameId: 1, hash: vm.hash, sessionId, investigationScope: 'Compare the demonstrated request against the current schema.', realm: 'world', ...args
        } });
        assert.equal(result.isError, undefined, result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    const semantic = await call({ side: 'original', type: 'EnterRequest' });
    assert.deepEqual(semantic.type.fields.map(field => [field.number, field.name, field.type]), [[1, 'owner', 'int64']]);
    const observed = await call({ side: 'obfuscated', type: 'type.ankama.com/first' });
    assert.deepEqual(observed.type.fields.map(field => [field.number, field.name, field.type]), [[1, 'a', 'int64'], [2, 'b', 'int64']]);
    fs.writeFileSync(current, 'syntax="proto3"; package wire; message second { int64 x = 1; int64 y = 2; }');
    const updated = await call({ side: 'obfuscated', type: 'second', refresh: true });
    assert.deepEqual(updated.type.fields.map(field => [field.number, field.name]), [[1, 'x'], [2, 'y']]);
    const missing = await client.callTool({ name: 'inspect_protocol_schema', arguments: {
        gameId: 1, hash: vm.hash, sessionId, investigationScope: 'Check the type from the approved demonstration.', realm: 'world', side: 'original', type: 'Missing'
    } });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /not found/);
});
