'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer, createAdapter } = require(process.env.ORGANIZER_MCP_TEST_SERVER || '../server');

const token = 'test-token-with-at-least-24-characters';

function fixture() {
    const vm = new EventEmitter();
    Object.assign(vm, {
        hash: 'context1', initialized: true, process: { id: 'p1', pid: 42, index: 0 },
        client: { type: 'world', server: 'test', isAlive: true }, instances: [],
        cacheKey: id => `${id}:account`, getScriptCache: () => ({ self: { level: 5 } }),
        load(source, id) {
            this.instances.push(id);
            this.emit('output', { sourceId: id, api: 'Debug', action: 'info', logType: 'info', output: source });
        },
        async stopScript(id) { this.instances = this.instances.filter(item => item !== id); }
    });
    const actions = [];
    const proc = { id: 'p1', pid: 42, index: 0, channel: { isReady: true }, ClickRawWindowAt: async (...args) => actions.push(args) };
    const container = {
        gameId: 101, isListening: true, mitmEnabled: true, processList: [proc], vmContexts: [vm],
        gameMappings: { handlers: { 'Chat.onMessage': { message: 'ChatMessageMessage' } }, types: { c: 'Chat' }, coreRoutes: {} },
        getByPid: pid => pid === 42 ? proc : undefined
    };
    return { vm, actions, instances: [{ gameId: 101, processName: 'Dofus Retro.exe', teamContainer: container }] };
}

test('Streamable HTTP client can inspect, run and stop scripts and control a process', async t => {
    const data = fixture();
    const server = await startServer({ instances: data.instances, token, port: 0 });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
    t.after(() => client.close());
    const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, undefined, result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    assert.ok((await client.listTools()).tools.some(item => item.name === 'run_script'));
    const before = Date.now();
    const clock = await call('clock');
    assert.ok(clock.unixMs >= before && clock.unixMs <= Date.now());
    assert.equal(new Date(clock.unixMs).toISOString(), clock.utc);
    assert.equal((await call('list_contexts'))[0].contexts[0].hash, 'context1');
    const noRecordingSearch = await client.callTool({ name: 'search_mappings', arguments: {
        gameId: 101, hash: 'context1', sessionId: 'not-open', investigationScope: 'Identify a route for a requested live action.'
    } });
    assert.equal(noRecordingSearch.isError, true);
    assert.equal(noRecordingSearch.structuredContent.error.code, 'OPEN_RECORDING_REQUIRED');
    const target = { gameId: 101, hash: 'context1', scriptId: 'observer' };
    assert.equal((await call('run_script', { ...target, source: 'Net.any(() => {});' })).running, true);
    assert.equal((await call('read_logs', target))[0].output, 'Net.any(() => {});');
    assert.equal((await call('read_cache', target)).values.self.level, 5);
    await call('process_action', { gameId: 101, pid: 42, action: 'raw_click', args: [10, 20] });
    assert.deepEqual(data.actions, [[10, 20]]);
    assert.equal((await call('stop_script', target)).stopped, true);
    const resource = await client.readResource({ uri: 'organizer://contexts' });
    assert.equal(JSON.parse(resource.contents[0].text)[0].gameId, 101);
});

test('endpoint reports authentication failures and accepts the configured token', async t => {
    const server = await startServer({ instances: [], token, port: 0 });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}/mcp`;
    for (const [headers, expected] of [[{}, 403], [{ Authorization: 'Bearer incorrect' }, 403], [{ Authorization: `Bearer ${token}` }, 400]]) {
        const response = await new Promise((resolve, reject) => {
            const request = http.request(url, { method: 'POST', headers }, response => {
                let text = '';
                response.on('data', chunk => text += chunk);
                response.on('end', () => resolve({ status: response.statusCode, text }));
            });
            request.on('error', reject);
            request.end();
        });
        assert.equal(response.status, expected);
        assert.match(response.text, expected === 403 ? /authentication failed/i : /not valid JSON/);
    }
});

test('mapping search requires a matching open recording and returns live mappings', async t => {
    const world = {
        messages: { 'obf.A': 'game.Character' },
        fields: { 'obf.A': { x: 'level' } },
        typeUrls: {}, locals: {}, unresolved: [{ obfuscated: 'obf.B', candidates: ['game.Character'] }]
    };
    const vm = new EventEmitter();
    const gameClient = new EventEmitter();
    Object.assign(gameClient, { type: 'world', server: 'test-world', isAlive: true, netClient: { connected: true } });
    const process = { id: 'p1', pid: 42, index: 0 };
    Object.assign(vm, { initialized: true, hash: 'context1', process, client: gameClient, instances: ['recorder'], getScriptCache: () => ({}) });
    const container = { gameId: 1, gameMappings: { world }, processList: [process], vmContexts: [vm] };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-mapping-search-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const adapter = createAdapter([{ gameId: 1, processName: 'Dofus.exe', teamContainer: container }], { recordingRoot: root });
    await assert.rejects(
        adapter.mappings({ gameId: 1, hash: 'context1', sessionId: 'absent', investigationScope: 'Inspect a request mapping.' }),
        error => error.code === 'OPEN_RECORDING_REQUIRED'
    );
    await adapter.startRecording({ gameId: 1, hash: 'context1', scriptId: 'recorder', sessionId: 'mapping-session' });
    const args = { gameId: 1, hash: 'context1', sessionId: 'mapping-session', investigationScope: 'Inspect the approved mapping question.', realm: 'world', query: 'character' };
    const result = await adapter.mappings({ ...args, offset: 0, limit: 1 });
    assert.equal(result.total, 2);
    assert.equal(result.entries[0].section, 'messages');
    assert.equal((await adapter.mappings({ ...args, offset: 1, limit: 1 })).entries[0].section, 'unresolved');
    await assert.rejects(adapter.mappings({ ...args, realm: 'auth' }), /not available/);
    await adapter.closeRecordings();
});
