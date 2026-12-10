'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer } = require(process.env.ORGANIZER_MCP_TEST_SERVER || '../server');
const { startEarlyStateObserver } = require('../core/early-state-observer');
const RetroPacket = require('../../core/net/mapping/retro');
const retroMappings = require('../../app/assets/retroMappings.json');
retroMappings.protocolStatus = RetroPacket.mappingStatus(retroMappings);
retroMappings.confirmedPacketTypes = {
    map: { typeUrl: 'map', protocolVersion: 'all', direction: 'server_to_client', role: 'map_snapshot' },
    movement: { typeUrl: 'movement', protocolVersion: 'all', direction: 'server_to_client', role: 'map_movement_event' },
    request: { typeUrl: 'request', protocolVersion: 'all', direction: 'client_to_server', role: 'map_movement' },
    selection: { typeUrl: 'selection', protocolVersion: 'all', direction: 'server_to_client', role: 'character_selection_event' }
};
retroMappings.isPacketTypeConfirmed = (type, direction) => retroMappings.confirmedPacketTypes[type]?.direction === direction;

function unityMappingFixture(runtimeVersion) {
    const protocolStatus = { status: 'verified', verified: true, runtimeVersion, mappingVersion: runtimeVersion };
    const confirmedPacketTypes = {
        'type.ankama.com/map': { typeUrl: 'type.ankama.com/map', protocolVersion: runtimeVersion, direction: 'server_to_client', role: 'map_snapshot' },
        'type.ankama.com/movement': { typeUrl: 'type.ankama.com/movement', protocolVersion: runtimeVersion, direction: 'server_to_client', role: 'map_movement_event' },
        'type.ankama.com/request': { typeUrl: 'type.ankama.com/request', protocolVersion: runtimeVersion, direction: 'client_to_server', role: 'map_movement' },
        'type.ankama.com/selection': { typeUrl: 'type.ankama.com/selection', protocolVersion: runtimeVersion, direction: 'server_to_client', role: 'character_selection_event' }
    };
    return {
        protocolStatus, confirmedPacketTypes,
        isPacketTypeConfirmed(type, direction) { return confirmedPacketTypes[type]?.direction === direction; }
    };
}

test('real VM observes packets, isolates Cache and delegates process methods', async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-vm-test-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    const load = Module._load;
    let ScriptVM;
    try {
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') return {};
            if (request === './net/packet' && parent.filename.endsWith(`${path.sep}vm.js`)) return {};
            return load.apply(this, arguments);
        };
        ScriptVM = require('../../core/vm');
        process.stdin.pause();
    } finally {
        Module._load = load;
        process.env.HOME = previousHome;
        process.env.USERPROFILE = previousUserProfile;
    }
    const calls = [];
    const electronCalls = [];
    const channel = new EventEmitter();
    const proc = {
        id: 'p', pid: 100, index: 0, game_id: 101, env: { ACCOUNT_ID: '12345' }, channel,
        click: async (...args) => calls.push(args),
        electronChannel: {
            evaluate: async (...args) => { electronCalls.push(['evaluate', ...args]); return 'mock title'; },
            send: async (...args) => { electronCalls.push(['send', ...args]); return { product: 'Chrome' }; }
        }
    };
    const client = new EventEmitter();
    Object.assign(client, {
        pid: 100, type: 'world', isAlive: true, netClient: { connected: true }, store: { type: 'world', server: 'test' },
        mappings: retroMappings, mappingStatus: retroMappings.protocolStatus
    });
    const vm = new ScriptVM();
    vm.initialize(proc, client);
    vm.load("Agent.onRequest(async () => ({ available: Electron.available, title: await Electron.evaluate(() => document.title, 'extra'), version: await Electron.send('Browser.getVersion') }));", 'electron-api-probe');
    const electronProbe = await vm.requestScript('electron-api-probe', {});
    assert.equal(JSON.stringify(electronProbe), JSON.stringify({ available: true, title: 'mock title', version: { product: 'Chrome' } }));
    assert.equal(electronCalls[0][0], 'evaluate');
    assert.equal(electronCalls[0][2], 'extra');
    assert.deepEqual(electronCalls[1], ['send', 'Browser.getVersion', {}]);
    await vm.stopScript('electron-api-probe');
    vm.load("Agent.onRequest(() => { let writable = true; try { Net.mappings().protocolStatus.verified = false; } catch { writable = false; } return { status: Net.client.mappingStatus.status, hasRawTransport: 'netClient' in Net.client, mappingWritable: writable, hiddenPrototype: Object.getPrototypeOf(Net.mappings()) === null }; });", 'network-boundary-probe');
    const networkBoundary = await vm.requestScript('network-boundary-probe', {});
    assert.equal(networkBoundary.status, 'verified');
    assert.equal(networkBoundary.hasRawTransport, false, 'VM scripts cannot reach the unguarded socket transport');
    assert.equal(networkBoundary.mappingWritable, false, 'VM scripts cannot promote or edit the active mapping status');
    assert.equal(networkBoundary.hiddenPrototype, true, 'mapping snapshots do not expose a mutable mapping prototype');
    await vm.stopScript('network-boundary-probe');
    const automaticState = startEarlyStateObserver(vm, 101, 'world', { appDir: path.join(__dirname, '../../app') });
    assert.equal(automaticState.started, false);
    assert.ok(vm.instances.includes(automaticState.scriptId));

    const pendingProcess = { ...proc, id: 'pending', pid: 99, game_id: 1, env: { ACCOUNT_ID: 'pending' }, channel: new EventEmitter() };
    const pendingClient = new EventEmitter();
    Object.assign(pendingClient, {
        pid: 99, type: 'world', isAlive: false, netClient: { connected: false },
        mappings: unityMappingFixture('3.4.1'), mappingStatus: unityMappingFixture('3.4.1').protocolStatus
    });
    const pendingVm = new ScriptVM();
    pendingVm.initialize(pendingProcess, pendingClient);
    const pendingObserverId = 'organizer-state-1-world-99';
    assert.ok(pendingVm.instances.includes(pendingObserverId), 'the observer starts before the socket reports ready');
    pendingClient.emit('packet', { type: 'type.ankama.com/map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: { low: 501, high: 0 }, actors: [] }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(pendingVm.instances.includes(pendingObserverId));
    assert.equal(pendingVm.getScriptCache(pendingObserverId).world_state.map.mapId, 501);
    await pendingVm.stop();

    const unityProcess = { ...proc, id: 'unity', pid: 103, game_id: 1, channel: new EventEmitter() };
    const unityMappings = unityMappingFixture('3.4.1');
    const unityClient = new EventEmitter();
    Object.assign(unityClient, {
        pid: 103, type: 'world', isAlive: true, netClient: { connected: true },
        store: { type: 'world', server: 'test' }, mappings: unityMappings, mappingStatus: unityMappings.protocolStatus
    });
    const unityVm = new ScriptVM();
    unityVm.initialize(unityProcess, unityClient);
    const unityObserver = startEarlyStateObserver(unityVm, 1, 'world', { appDir: path.join(__dirname, '../../app') });
    const unityNavigatorId = 'organizer-navigation-1-world-103';
    assert.ok(unityVm.instances.includes(unityNavigatorId), 'the persistent navigator auto-starts with the world VM');
    unityVm.load("Agent.onRequest(() => ({ game: Map.game, move: typeof Map.move, changeMap: typeof Map.changeMap, nativeMapWorks: new Map([[1, 2]]).get(1) }));", 'map-api-probe');
    const mapApiProbe = await unityVm.requestScript('map-api-probe', {}, 5000);
    assert.equal(mapApiProbe.game, 'dofus-unity');
    assert.equal(mapApiProbe.move, 'function');
    assert.equal(mapApiProbe.changeMap, 'function');
    assert.equal(mapApiProbe.nativeMapWorks, 2);
    await unityVm.stopScript('map-api-probe');
    unityClient.emit('packet', { type: 'type.ankama.com/map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: 701, actors: [{ actor_id: 12, disposition: { cell_id: 20, direction: 2 } }] }) });
    await new Promise(resolve => setImmediate(resolve));
    let unityState = unityVm.getScriptCache(unityObserver.scriptId).world_state;
    assert.equal(unityState.map.mapId, 701);
    assert.equal(unityState.mappingStatus.runtimeVersion, '3.4.1');
    assert.equal(unityState.unconfirmedPacketTypes, undefined);

    unityClient.mappings = unityMappingFixture('3.4.2');
    unityClient.mappingStatus = unityClient.mappings.protocolStatus;
    unityClient.emit('packet', { type: 'type.ankama.com/movement', mappedType: 'MapMovementEvent', from: 'target',
        asMappedObject: () => ({ character_id: 42, cells: [20, 21], direction: 3 }) });
    await new Promise(resolve => setImmediate(resolve));
    unityState = unityVm.getScriptCache(unityObserver.scriptId).world_state;
    assert.equal(unityState.mappingStatus.runtimeVersion, '3.4.2');
    await unityVm.requestScript(unityObserver.scriptId, { operation: 'status' });
    unityState = unityVm.getScriptCache(unityObserver.scriptId).world_state;
    assert.equal(unityState.mappingStatus.runtimeVersion, '3.4.2');
    assert.equal(unityState.actorPositions['0:42'].cellId, 21);
    await unityVm.stop();

    const container = { gameId: 101, isListening: true, mitmEnabled: true, processList: [proc], vmContexts: [vm] };
    const token = 'test-token-with-at-least-24-characters';
    const server = await startServer({ instances: [{ gameId: 101, processName: 'Dofus Retro.exe', teamContainer: container }], token, port: 0, recordingRoot: path.join(home, 'recordings') });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const mcp = new Client({ name: 'vm-test', version: '1.0.0' });
    const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
    await mcp.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => mcp.close());
    const call = async (name, args) => {
        const result = await mcp.callTool({ name, arguments: args });
        assert.equal(result.isError, undefined, result.content[0].text);
        return JSON.parse(result.content[0].text);
    };
    const selectedCharacter = {
        id: 42,
        character_basic_information: { name: 'Synthetic Character', level: 10 }
    };
    client.emit('packet', { type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: { low: 123, high: 0, unsigned: false }, subarea_id: 9,
            actors: [
                { actor_id: { low: 12, high: 0, unsigned: false }, disposition: { cell_id: 20, direction: 6 }, actor_information: { role_play_actor: { named_actor: { name: 'Synthetic Character', title: 'Not the character name', account_id: 12345 } } } },
                { actor_id: { low: 19, high: 0, unsigned: false }, disposition: { cell_id: 30, direction: 2 }, actor_information: {} }
            ], interactive_elements: [{ element_id: 5 }], stated_elements: [{ cell_id: 22 }] }) });
    await new Promise(resolve => setImmediate(resolve));
    const candidateState = await call('read_world_state', { gameId: 101, hash: vm.hash });
    assert.equal(candidateState.state.character.identity, null);
    assert.equal(candidateState.selfCandidate.nameCandidates[0], 'Synthetic Character');
    assert.equal(candidateState.selfCandidate.nameCandidates.length, 1);
    const wrongName = await mcp.callTool({ name: 'confirm_self_identity', arguments: {
        gameId: 101, hash: vm.hash, actorId: candidateState.selfCandidate.actorId, characterName: 'Different Character'
    } });
    assert.equal(wrongName.isError, true);
    assert.equal(wrongName.structuredContent.error.code, 'SELF_CANDIDATE_MISMATCH');
    const confirmedSelf = await call('confirm_self_identity', {
        gameId: 101, hash: vm.hash, actorId: candidateState.selfCandidate.actorId, characterName: 'Synthetic Character'
    });
    assert.equal(confirmedSelf.confirmed, true);
    assert.equal(confirmedSelf.position.cellId, 20);
    assert.equal(vm.getScriptCache(automaticState.scriptId).world_state.character.identitySource, 'user_confirmed_map_actor');
    client.emit('packet', { type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: { low: 123, high: 0, unsigned: false }, actors: [
            { actor_id: { low: 12, high: 0, unsigned: false }, disposition: { cell_id: 20, direction: 6 }, actor_information: { role_play_actor: { named_actor: { name: 'Synthetic Character', account_id: 12345 } } } },
            { actor_id: { low: 63, high: 0, unsigned: false }, disposition: { cell_id: 21, direction: 6 }, actor_information: { role_play_actor: { named_actor: { name: 'Synthetic Character', account_id: 12345 } } } }
        ] }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(vm.getScriptCache(automaticState.scriptId).world_state.character.candidateAmbiguousCount, 1);
    const ambiguous = await mcp.callTool({ name: 'confirm_self_identity', arguments: {
        gameId: 101, hash: vm.hash, actorId: candidateState.selfCandidate.actorId, characterName: 'Synthetic Character'
    } });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structuredContent.error.code, 'SELF_CANDIDATE_MISMATCH');
    client.emit('packet', { type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: { low: 123, high: 0, unsigned: false }, actors: [
            { actor_id: { low: 12, high: 0, unsigned: false }, disposition: { cell_id: 20, direction: 6 }, actor_information: { role_play_actor: { named_actor: { account_id: 12345 } } } },
            { actor_id: { low: 49, high: 0, unsigned: false }, disposition: { cell_id: 30, direction: 2 }, actor_information: {} }
        ] }) });
    await new Promise(resolve => setImmediate(resolve));
    const noVisibleName = await call('read_world_state', { gameId: 101, hash: vm.hash });
    assert.deepEqual(noVisibleName.selfCandidate.nameCandidates, []);
    const explicitNameConfirmation = await call('confirm_self_identity', {
        gameId: 101, hash: vm.hash, actorId: noVisibleName.selfCandidate.actorId, characterName: 'Synthetic Character'
    });
    assert.equal(explicitNameConfirmation.confirmed, true);
    assert.equal(explicitNameConfirmation.position.cellId, 20);
    client.emit('packet', { type: 'selection', mappedType: 'CharacterSelectionEvent', from: 'target',
        asMappedObject: () => ({ success: { character: selectedCharacter } }) });
    client.emit('packet', { type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: { low: 123, high: 0, unsigned: false }, subarea_id: 9,
            actors: [
                { actor_id: { low: 49, high: 0, unsigned: false }, disposition: { cell_id: 20, direction: 6 }, actor_information: { role_play_actor: { named_actor: { name: 'Synthetic Character', account_id: 12345 } } } },
                { actor_id: { low: 90, high: 0, unsigned: false }, disposition: { cell_id: 30, direction: 2 }, actor_information: {} }
            ], interactive_elements: [{ element_id: 5 }], stated_elements: [{ cell_id: 22 }] }) });
    await new Promise(resolve => setImmediate(resolve));
    let state = vm.getScriptCache(automaticState.scriptId).world_state;
    assert.equal(state.observer.build, 6);
    assert.equal(state.observer.trackedTimer, true);
    assert.equal(state.map.mapId, 123);
    assert.equal(state.map.snapshot.interactive_elements.length, 1);
    assert.equal(state.character.identity.character_basic_information.name, 'Synthetic Character');
    assert.equal(state.character.position.cellId, 20);
    assert.equal(state.character.position.direction, 6);
    client.emit('packet', { type: 'movement', mappedType: 'MapMovementEvent', from: 'target',
        asMappedObject: () => ({ character_id: { low: 99, high: 0, unsigned: false }, cells: [30, 31], direction: 3 }) });
    client.emit('packet', { type: 'movement', mappedType: 'MapMovementEvent', from: 'target',
        asMappedObject: () => ({ character_id: { low: 42, high: 0, unsigned: false }, cells: [20, 21], direction: 7 }) });
    client.emit('packet', { type: 'request', mappedType: 'MapMovementRequest', from: 'client',
        asMappedObject: () => ({ map_id: '123', cells: [20, 21] }) });
    await new Promise(resolve => setImmediate(resolve));
    state = vm.getScriptCache(automaticState.scriptId).world_state;
    assert.equal(state.actorPositions['0:99'].cellId, 31);
    assert.equal(state.character.position.actorId.low, 42);
    assert.equal(state.character.position.cellId, 21);
    assert.equal(state.character.position.direction, 7);
    assert.equal(state.latestMovementRequest.mapId, 123);
    const target = { gameId: 101, hash: vm.hash, scriptId: 'observer' };
    const currentWorldState = await call('read_world_state', { gameId: 101, hash: vm.hash });
    assert.equal(currentWorldState.observerRunning, true);
    assert.equal(currentWorldState.observerBuild, 6);
    assert.equal(currentWorldState.state.character.position.cellId, 21);
    assert.equal(currentWorldState.state.map.snapshot, undefined);
    const completeWorldState = await call('read_world_state', { gameId: 101, hash: vm.hash, detail: 'full' });
    assert.equal(completeWorldState.state.map.snapshot.interactive_elements[0].element_id, 5);
    const quickRecording = await call('start_recording', {});
    assert.equal(quickRecording.gameId, 101);
    assert.equal(quickRecording.hash, vm.hash);
    assert.equal(quickRecording.status, 'recording');
    assert.ok(quickRecording.startedScript);
    await call('stop_recording', { sessionId: quickRecording.sessionId });
    await call('run_script', { ...target, source: "Cache.set('mapApiProbe', { game: Map.game, move: typeof Map.move, changeMap: typeof Map.changeMap }); Net.any(p => Cache.set('self', { level: p.level })); Agent.onRequest(r => { Temp.set('command', r.command); return { command: Temp.get('command'), current: Cache.get('self') }; }); Proccess.click(10, 20);" });
    const retroMapApi = await call('read_cache', { ...target, key: 'mapApiProbe' });
    assert.equal(retroMapApi.value.game, 'dofus-retro');
    assert.equal(retroMapApi.value.move, 'function');
    const attached = await call('start_recording', { ...target, sessionId: 'attached' });
    assert.equal(attached.startedScript, false);
    client.emit('packet', { type: 'sample', level: 12, fromType: 'server' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await call('read_cache', target)).values.self.level, 12);
    assert.equal((await call('read_cache', { ...target, key: 'self' })).value.level, 12);
    const reply = await call('call_script', { ...target, request: { command: 'inspect' } });
    assert.equal(reply.result.command, 'inspect');
    assert.equal(reply.result.current.level, 12);
    assert.ok(vm.instances.includes('observer'));
    assert.equal((await call('read_cache', { ...target, key: 'missing' })).found, false);
    assert.deepEqual(calls, [[10, 20]]);
    assert.equal(Object.keys(vm.getScriptCache('other')).length, 0);
    const proc2 = { ...proc, id: 'p2', pid: 101, env: { ACCOUNT_ID: 'b' }, channel: new EventEmitter() };
    const client2 = new EventEmitter();
    Object.assign(client2, {
        pid: 101, type: 'world', isAlive: true, netClient: { connected: true },
        mappings: retroMappings, mappingStatus: retroMappings.protocolStatus
    });
    const vm2 = new ScriptVM();
    vm2.initialize(proc2, client2);
    const automaticState2 = startEarlyStateObserver(vm2, 101, 'world', { appDir: path.join(__dirname, '../../app') });
    assert.equal(automaticState2.started, false);
    assert.notEqual(automaticState2.scriptId, automaticState.scriptId);
    container.vmContexts.push(vm2);
    const target2 = { ...target, hash: vm2.hash };
    await call('run_script', { ...target2, source: "Net.any(p => Cache.set('self', { level: p.level }));" });
    client2.emit('packet', { type: 'sample', level: 30 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await call('read_cache', { ...target2, key: 'self' })).value.level, 30);
    assert.equal((await call('read_cache', { ...target, key: 'self' })).value.level, 12);

    const retroEmit = (raw, fromType) => client2.emit('packet', { ...RetroPacket.UnpackPacket(raw, retroMappings), fromType });
    retroEmit('ASK|2024730|Tricomaaa|34|10|0|100|7d8578|-1|-1|2a~1d0b~16d~~70#1##;2b~2298~1~~7d#55##0d0+85', 'server');
    retroEmit('As1200,1000,2000|50|2|3|0~0,0,0,0,0,0|90,100|1000,1000|10|100', 'server');
    retroEmit('GDM|7760|20200101000000', 'server');
    retroEmit('GDK', 'server');
    retroEmit('GA001abb', 'client');
    retroEmit('GA0;1;2024730;abKabb', 'server');
    retroEmit('GKK0', 'client');
    await new Promise(resolve => setImmediate(resolve));
    const retroCandidateState = await call('read_world_state', { gameId: 101, hash: vm2.hash });
    assert.equal(retroCandidateState.selfCandidate.actorId, 2024730);
    assert.equal(retroCandidateState.selfCandidate.match, 'unique_retro_client_connection_actor');
    assert.equal(retroCandidateState.selfCandidate.cellId, 65);
    assert.equal(retroCandidateState.state.character.inventory.stale, false);
    assert.equal(retroCandidateState.state.character.inventory.quantitiesByTemplateId['7435'], 365);
    assert.equal(retroCandidateState.state.character.inventory.kamas, 50);
    assert.equal(retroCandidateState.state.character.inventory.kamasStale, false);
    const retroConfirmed = await call('confirm_self_identity', {
        gameId: 101, hash: vm2.hash, actorId: 2024730, characterName: 'Tricomaaa'
    });
    assert.equal(retroConfirmed.confirmed, true);
    assert.equal(retroConfirmed.position.cellId, 65);
    assert.equal(retroConfirmed.position.source, 'retro_connection_actor');

    await Promise.all([call('stop_script', target), call('stop_script', target2)]);
    const attachedDump = await call('query_recording', { sessionId: 'attached', investigationScope: 'Inspect the user-approved captured sample.', type: 'sample' });
    assert.equal(attachedDump.status, 'stopped');
    assert.equal(attachedDump.entries[0].payload.level, 12);
    const store = fs.readFileSync(path.join(home, '.dd-organize', 'default', 'store.properties'), 'utf8');
    const saved = JSON.parse(Buffer.from(store.split('=')[1].trim(), 'hex').toString('utf8'));
    const vmReloaded = new ScriptVM();
    vmReloaded.initialize(proc, client);
    assert.equal(vmReloaded.getScriptCache('observer').self.level, 12);
    assert.deepEqual(saved.map(entry => entry[0]).sort(), [
        'observer:12345:mapApiProbe',
        'observer:12345:self',
        'observer:b:self',
        'organizer-state-1-world-103:12345:world_state',
        'organizer-state-1-world-99:pending:world_state',
        `${quickRecording.scriptId}:12345:recorder`
    ]);
    await vmReloaded.stop();
    const recorderSource = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/recorder.js'), 'utf8');
    const recorderTarget = { gameId: 101, hash: vm.hash, scriptId: 'recorder-retro' };
    const started = await call('start_recording', { ...recorderTarget, sessionId: 'fight', source: recorderSource });
    assert.equal(started.startedScript, true);
    assert.equal(started.status, 'recording');
    client.emit('packet', { header: 'cM', type: 'c', manager: 'Chat', handler: 'onMessage', message: 'private text', mappedType: 'private text', fromType: 'server' });
    await new Promise(resolve => setImmediate(resolve));
    const recording = (await call('read_cache', { ...recorderTarget, investigationScope: 'Inspect the approved active recording summary.' })).values.recorder;
    assert.equal(recording.sessionId, 'fight');
    assert.equal(recording.windows[0].kinds[0].handler, 'Chat.onMessage');
    assert.ok(!JSON.stringify(recording).includes('private text'));
    assert.ok((await call('clock', {})).unixMs >= recording.windows[0].kinds[0].lastAt);
    client.emit('packet', { header: 'GA', type: 'G', manager: 'Game', handler: 'onAction', fromType: 'server', cellId: 12, cells: [10, 12] });
    await new Promise(resolve => setImmediate(resolve));
    const evidence = await call('packet_evidence', { ...recorderTarget, investigationScope: 'Inspect movement fields in the user-approved recording.', type: 'GA', detail: 'full' });
    assert.equal(evidence.total, 1);
    const cell = evidence.entries[0].valueEvidence.find(field => field.path[0] === 'cellId');
    assert.equal(cell.first.value, 12);
    assert.equal(cell.last.value, 12);
    assert.equal(cell.samples[0].value, 12);
    const changedWatch = await call('call_script', { ...recorderTarget, request: { operation: 'set_watch', watch: [{ type: 'cM', source: 'raw', path: ['message'] }] } });
    assert.equal(changedWatch.result.watchCount, 1);
    client.emit('packet', { header: 'cM', type: 'c', manager: 'Chat', handler: 'onMessage', message: 'hello from me', mappedType: 'hello from me', fromType: 'client', raw: 'cM|hello from me' });
    const chat = await call('query_recording', { sessionId: 'fight', investigationScope: 'Verify the user-requested chat message in the active recording.', contains: 'hello from me', direction: 'out' });
    assert.equal(chat.entries[0].payload.message, 'hello from me');
    const liveCache = (await call('read_cache', { ...recorderTarget, investigationScope: 'Inspect the approved active recording evidence.', key: 'recorder' })).value;
    assert.equal(liveCache.windows.flatMap(window => window.kinds).find(kind => kind.direction === 'client').values[0].value, 'hello from me');
    assert.equal((await call('call_script', { ...recorderTarget, request: { operation: 'status' } })).result.sessionId, 'fight');
    assert.ok(vm.instances.includes('recorder-retro'));
    const stopped = await call('stop_recording', { sessionId: 'fight' });
    assert.equal(stopped.packetCount, 3);
    assert.equal(JSON.parse(fs.readFileSync(stopped.dumpPath, 'utf8')).length, 3);
    assert.equal((await call('query_recording', { sessionId: 'fight', investigationScope: 'Verify the user-requested chat message in the active recording.', contains: 'hello from me' })).entries[0].payload.message, 'hello from me');
    const interactive = { gameId: 101, hash: vm.hash, scriptId: 'interactive' };
    assert.equal((await call('run_script', { ...interactive, source: 'Agent.onRequest(() => new Promise(() => {}));' })).running, true);
    const timeout = await mcp.callTool({ name: 'call_script', arguments: { ...interactive, request: {}, timeoutMs: 20 } });
    assert.equal(timeout.isError, true);
    assert.match(timeout.content[0].text, /timed out/);
    assert.ok(vm.instances.includes('interactive'));
    const waiting = mcp.callTool({ name: 'call_script', arguments: { ...interactive, request: {}, timeoutMs: 1000 } });
    await new Promise(resolve => setTimeout(resolve, 20));
    await call('stop_script', interactive);
    const interrupted = await waiting;
    assert.equal(interrupted.isError, true);
    assert.match(interrupted.content[0].text, /stopped while handling/);
    await vm.stop();
    const vmAfterReconnect = new ScriptVM();
    vmAfterReconnect.initialize(proc, client);
    const recovered = vmAfterReconnect.getScriptCache(automaticState.scriptId).world_state;
    assert.equal(recovered.map.mapId, 123);
    assert.equal(recovered.map.snapshot.interactive_elements[0].element_id, 5);
    assert.equal(recovered.map.stale, true);
    assert.equal(recovered.character.position.cellId, 21);
    assert.equal(recovered.character.position.stale, true);
    assert.equal(recovered.freshness, 'awaiting_state_packet');
    container.vmContexts.push(vmAfterReconnect);
    const staleWorldState = await call('read_world_state', { gameId: 101, hash: vmAfterReconnect.hash });
    assert.equal(staleWorldState.state.map.stale, true);
    assert.equal(staleWorldState.selfCandidate, null);
    const staleConfirmation = await mcp.callTool({ name: 'confirm_self_identity', arguments: {
        gameId: 101, hash: vmAfterReconnect.hash, actorId: candidateState.selfCandidate.actorId, characterName: 'Synthetic Character'
    } });
    assert.equal(staleConfirmation.isError, true);
    assert.equal(staleConfirmation.structuredContent.error.code, 'SELF_CANDIDATE_MISMATCH');
    await vmAfterReconnect.stop();
    const procAfterProcessRestart = { ...proc, id: 'p-after-restart', pid: 102, env: { ACCOUNT_ID: '12345' }, channel: new EventEmitter() };
    const clientAfterProcessRestart = new EventEmitter();
    Object.assign(clientAfterProcessRestart, { pid: 102, type: 'world', isAlive: true, netClient: { connected: true }, store: { type: 'world', server: 'test' } });
    const vmAfterProcessRestart = new ScriptVM();
    vmAfterProcessRestart.initialize(procAfterProcessRestart, clientAfterProcessRestart);
    const restartedStateScriptId = startEarlyStateObserver(vmAfterProcessRestart, 101, 'world', { appDir: path.join(__dirname, '../../app') }).scriptId;
    const recoveredAfterPidChange = vmAfterProcessRestart.getScriptCache(restartedStateScriptId).world_state;
    assert.equal(recoveredAfterPidChange.map.mapId, 123);
    assert.equal(recoveredAfterPidChange.character.position.cellId, 21);
    assert.equal(recoveredAfterPidChange.map.stale, true);
    assert.equal(recoveredAfterPidChange.character.position.stale, true);
    await vmAfterProcessRestart.stop();
    await vm2.stop();
});

test('Retro VM two-argument structured sends remain blocked unless the versioned mapping authorizes the route', async () => {
    class FakeNetClient extends EventEmitter {
        constructor() { super(); this.options = { hostname: 'world' }; this.pid = 7; this.connected = true; this.sent = []; }
        async sendToTarget(buffer) { this.sent.push(buffer); }
    }
    const load = Module._load;
    let Retro;
    try {
        Module._load = function (request, parent, isMain) {
            if (request === '../../proxy' && parent.filename.endsWith(`${path.sep}retro.js`)) return { GameProcessNetClient: FakeNetClient };
            return load.apply(this, arguments);
        };
        Retro = require('../../core/net/games/retro');
    } finally { Module._load = load; }
    const mappings = require('../../app/assets/retroMappings.json');
    const codec = require('../../core/net/mapping/retro');
    const network = new FakeNetClient();
    const client = new Retro({}, network, { mappings });
    const data = { message: 'WeightMessage', current: 5, max: 10 };
    await assert.rejects(client.send('ignored', data), /not authorized for this send mode/);
    assert.equal(network.sent.length, 0);
    assert.equal(typeof codec.PackPacket(data, mappings), 'string');
});
