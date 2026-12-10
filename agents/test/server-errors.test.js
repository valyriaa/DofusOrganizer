'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer, createAdapter } = require(process.env.ORGANIZER_MCP_TEST_SERVER || '../server');

const token = 'test-token-with-at-least-24-characters';

async function connect(t, instances) {
    const recordingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-server-errors-'));
    t.after(() => fs.rmSync(recordingRoot, { recursive: true, force: true }));
    const server = await startServer({ instances, token, port: 0, recordingRoot });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
    const client = new Client({ name: 'error-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return client;
}

test('reports the missing process interface and can list older master/team containers', async t => {
    const c = { gameId: 101, vmContexts: [], isListening: true, mitmEnabled: true };
    const client = await connect(t, [{ gameId: 101, processName: 'Dofus Retro.exe', teamContainer: c }]);
    const result = await client.callTool({ name: 'list_contexts', arguments: {} });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, 'PROCESS_LIST_UNAVAILABLE');
    assert.match(result.content[0].text, /list_contexts failed:.*processList/);
    assert.match(result.content[0].text, /gameId=101/);
    assert.match(result.content[0].text, /Next step:/);
    await assert.rejects(client.readResource({ uri: 'organizer://contexts' }), /PROCESS_LIST_UNAVAILABLE/);

    c.master = { id: 'p1', pid: 1, index: 0 };
    c.team = [{ id: 'p2', pid: 2, index: 1 }];
    const success = await client.callTool({ name: 'list_contexts', arguments: {} });
    assert.equal(success.isError, undefined);
    assert.deepEqual(JSON.parse(success.content[0].text)[0].processes.map(p => p.pid), [1, 2]);
    c.master = undefined;
    c.team = [];
    const empty = await client.callTool({ name: 'list_contexts', arguments: {} });
    assert.deepEqual(JSON.parse(empty.content[0].text)[0].processes, []);
    assert.throws(() => createAdapter(undefined), /did not provide a list of game instances/);
});

test('tool failures include the operation, concrete cause, context and next step', async t => {
    const vm = new EventEmitter();
    Object.assign(vm, {
        initialized: true, hash: 'context1', process: { id: 'p', pid: 42, index: 0 },
        client: { type: 'world', server: 'server', isAlive: true }, instances: [],
        cacheKey: id => `${id}:account`,
        load() { throw new SyntaxError('Unexpected token'); },
        getScriptCache() { throw new Error('cache read failed'); }
    });
    const c = { gameId: 101, processList: [], vmContexts: [vm], getByPid: () => undefined };
    const client = await connect(t, [{ gameId: 101, processName: 'Dofus Retro.exe', teamContainer: c }]);
    const target = { gameId: 101, hash: 'context1', scriptId: 'observer' };
    const cases = [
        ['search_mappings', { gameId: 101, hash: 'context1', sessionId: 'not-open', investigationScope: 'Check a route mapping for the requested action.' }, 'OPEN_RECORDING_REQUIRED', /recording/],
        ['run_script', { ...target, source: 'bad syntax' }, 'SCRIPT_START_FAILED', /Unexpected token/],
        ['stop_script', target, 'SCRIPT_NOT_RUNNING', /not running/],
        ['read_cache', target, 'UNEXPECTED_ERROR', /cache read failed/],
        ['read_logs', { ...target, hash: 'old' }, 'VM_CONTEXT_NOT_FOUND', /not found/],
        ['call_script', { ...target, request: {} }, 'VM_SCRIPT_API_UNAVAILABLE', /live script requests/],
        ['start_recording', { ...target, sessionId: 'missing', source: 'x' }, 'VM_RECORDING_API_UNAVAILABLE', /packet events/],
        ['query_recording', { sessionId: 'no-such-recording', investigationScope: 'Review the recording requested by the user.' }, 'RECORDING_QUERY_FAILED', /was not found/],
        ['process_action', { gameId: 101, pid: 42, action: 'hide', args: [] }, 'PROCESS_NOT_FOUND', /not found/],
        ['process_action', { gameId: 101, pid: 42, action: 'click', args: ['wrong'] }, 'INVALID_ACTION_ARGUMENTS', /two numeric arguments/]
    ];
    for (const [name, args, code, cause] of cases) {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, true, name);
        assert.equal(result.structuredContent.error.code, code, name);
        assert.equal(result.structuredContent.error.tool, name);
        assert.match(result.content[0].text, cause);
        assert.match(result.content[0].text, /Next step:/);
        if (args.gameId !== undefined) assert.equal(result.structuredContent.error.context.gameId, 101);
    }
    const invalid = await client.callTool({ name: 'run_script', arguments: { ...target, scriptId: 'bad/id', source: 'x' } });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /run_script/);
    assert.match(invalid.content[0].text, /scriptId must be/);
    const invalidGame = await client.callTool({ name: 'read_cache', arguments: { ...target, gameId: 5 } });
    assert.equal(invalidGame.isError, true);
    assert.match(invalidGame.content[0].text, /gameId must be 1/);
    const missingGame = await client.callTool({ name: 'read_cache', arguments: { ...target, gameId: 1 } });
    assert.equal(missingGame.structuredContent.error.code, 'GAME_NOT_ACTIVE');
    vm.getScriptCache = () => ({});
    const noEvidence = await client.callTool({ name: 'packet_evidence', arguments: { ...target, investigationScope: 'Check whether this recorder has captured evidence.' } });
    assert.equal(noEvidence.structuredContent.error.code, 'RECORDER_EVIDENCE_UNAVAILABLE');
    const badRange = await client.callTool({ name: 'packet_evidence', arguments: { ...target, investigationScope: 'Check a time-filter validation error.', sinceMs: 10, untilMs: 5 } });
    assert.equal(badRange.structuredContent.error.code, 'INVALID_TIME_RANGE');
    vm.instances = ['observer'];
    const alreadyRunning = await client.callTool({ name: 'run_script', arguments: { ...target, source: 'x' } });
    assert.equal(alreadyRunning.structuredContent.error.code, 'SCRIPT_ALREADY_RUNNING');
    delete vm.getScriptCache;
    const missingCache = await client.callTool({ name: 'read_cache', arguments: target });
    assert.equal(missingCache.structuredContent.error.code, 'CACHE_API_UNAVAILABLE');
    c.getByPid = () => ({ pid: 42 });
    const missingAction = await client.callTool({ name: 'process_action', arguments: { gameId: 101, pid: 42, action: 'hide' } });
    assert.equal(missingAction.structuredContent.error.code, 'PROCESS_ACTION_UNAVAILABLE');
});

test('registry and context interface mismatches are not reported as empty lists', () => {
    assert.throws(() => createAdapter(undefined), /did not provide a list of game instances/);
    const adapter = createAdapter([{ gameId: 1, teamContainer: { gameId: 1, processList: [] } }]);
    assert.throws(() => adapter.list(), /did not expose its VM context list/);
    assert.throws(() => createAdapter([{}]).list(), /no team container/);
});

test('packet evidence exposes current Unity mappings and unresolved candidates without dump samples', async t => {
    const vm = new EventEmitter();
    const state = {
        sessionId: 'evidence-session', gameId: 1, realm: 'world', seenPackets: 1, droppedWindows: 0, errors: 0,
        windows: [{ startAt: 1000, droppedKinds: 0, kinds: [{
            type: 'type.ankama.com/req', mappedType: 'MapMovementRequest', direction: 'client', firstAt: 1000, lastAt: 1000, count: 1,
            valueEvidence: [
                { source: 'raw', path: ['a'], first: { event: 1, value: [10, 20] }, samples: [], last: { event: 1, value: [10, 20] } },
                { source: 'mapped', path: ['cells'], first: { event: 1, value: [10, 20] }, samples: [], last: { event: 1, value: [10, 20] } }
            ]
        }] }]
    };
    const gameClient = new EventEmitter();
    Object.assign(gameClient, { type: 'world', server: 'test-world', isAlive: true, netClient: { connected: true } });
    Object.assign(vm, {
        initialized: true, hash: 'world', process: { id: 'p1', pid: 1, index: 0 }, client: gameClient,
        instances: ['evidence-recorder'], getScriptCache: () => ({ recorder: state })
    });
    const c = { gameId: 1, processList: [], vmContexts: [vm], gameMappings: { world: {
        typeUrls: { req: { obf: 'obf.req' } }, messages: { 'obf.req': 'game.MapMovementRequest' },
        fields: { 'obf.req': { a: 'cells' } }, unresolved: [{ leaf: 'req', obf: 'obf.req', sample: { secret: 'must-not-be-returned' }, candidates: [{ orig: 'game.OtherRequest', score: 0.5 }] }]
    } } };
    const client = await connect(t, [{ gameId: 1, teamContainer: c }]);
    const opened = await client.callTool({ name: 'start_recording', arguments: {
        gameId: 1, hash: 'world', scriptId: 'evidence-recorder', sessionId: 'evidence-session'
    } });
    assert.equal(opened.isError, undefined, opened.content?.[0]?.text);
    const investigationScope = 'Check the user-approved movement fields in the open recording.';
    const summary = await client.callTool({ name: 'packet_evidence', arguments: { gameId: 1, hash: 'world', scriptId: 'evidence-recorder', investigationScope } });
    assert.equal(summary.isError, undefined, summary.content[0].text);
    const summaryEntry = JSON.parse(summary.content[0].text).entries[0];
    assert.equal(summaryEntry.valueEvidenceCount, 2);
    assert.equal(summaryEntry.valueEvidence, undefined);
    assert.equal(summaryEntry.fieldCandidates, undefined);
    const result = await client.callTool({ name: 'packet_evidence', arguments: { gameId: 1, hash: 'world', scriptId: 'evidence-recorder', investigationScope, detail: 'full' } });
    assert.equal(result.isError, undefined, result.content[0].text);
    const entry = JSON.parse(result.content[0].text).entries[0];
    assert.equal(entry.mapping.fields.a, 'cells');
    assert.equal(entry.mapping.candidates[0].original, 'game.OtherRequest');
    assert.deepEqual(entry.fieldCandidates[0].raw_path, ['a']);
    assert.equal(entry.fieldCandidates[0].status, 'hypothesis');
    assert.ok(!result.content[0].text.includes('must-not-be-returned'));
});
