'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { encodeBits, prepareTrajectory, routeToMap } = require('../game-skills/prepare-navigation');

function map(id, neighbors, exits = {}) {
    const cells = Array.from({ length: 560 }, (_, cellNumber) => ({ cellNumber, mov: 1, mapChangeData: 0 }));
    for (const [cell, flag] of Object.entries(exits)) cells[Number(cell)].mapChangeData = flag;
    return { id, data: { leftNeighbourId: -1, rightNeighbourId: -1, topNeighbourId: -1,
                         bottomNeighbourId: -1, ...neighbors }, cells };
}

const testPacketRoles = {
    snapshot: 'map_snapshot',
    event: 'map_movement_event',
    movement: 'map_movement_event',
    'type.ankama.com/move-event': 'map_movement_event',
    'type.ankama.com/done': 'movement_renderer_completion',
    'type.ankama.com/current': 'map_announcement',
    'type.ankama.com/ack': 'completion_response',
    'type.ankama.com/echo': 'chat_event'
};
const testRoleDirections = {
    map_snapshot: 'server_to_client', map_movement_event: 'server_to_client',
    movement_renderer_completion: 'client_to_server', map_announcement: 'server_to_client',
    completion_response: 'server_to_client', chat_event: 'server_to_client'
};
function createMappingFixture() {
    const protocolStatus = { status: 'verified', verified: true, runtimeVersion: 'navigation-test' };
    const confirmedPacketTypes = {};
    for (const [type, role] of Object.entries(testPacketRoles)) {
        const storedRole = ['map_snapshot', 'map_movement_event'].includes(role) ? null : role;
        confirmedPacketTypes[type] = { typeUrl: type, protocolVersion: protocolStatus.runtimeVersion, direction: testRoleDirections[role], role: storedRole };
    }
    return {
        protocolStatus, confirmedPacketTypes,
        isPacketTypeConfirmed(type, direction) {
            const record = confirmedPacketTypes[type];
            return record?.protocolVersion === protocolStatus.runtimeVersion && record.direction === direction;
        }
    };
}
function mapTestPacket(mappings, packet) {
    const role = testPacketRoles[packet.type];
    if (role) packet.mappingRole = role;
    return packet;
}
function installPacketMappingFixture(mappings, observerRef) {
    const observer = observerRef();
    return packet => observer(mapTestPacket(mappings, packet));
}

test('mixed directions preserve explicit revisits and destination-map routing', () => {
    const maps = new Map([
        [10, map(10, { rightNeighbourId: 20, topNeighbourId: 30 }, { 377: 1, 7: 224 })],
        [20, map(20, { leftNeighbourId: 10 }, { 364: 56 })],
        [30, map(30, { bottomNeighbourId: 10 }, { 546: 14 })],
    ]);
    const loadMap = id => maps.get(id) || null;
    const result = prepareTrajectory({ startMapId: 10, directions: ['right', 'left', 'up'], loadMap });
    assert.equal(result.status, 'prepared');
    assert.deepEqual(result.steps.map(step => [step.from, step.to, step.direction]),
                     [[10, 20, 'right'], [20, 10, 'left'], [10, 30, 'up']]);
    assert.equal(result.terminal.status, 'complete');
    assert.deepEqual(routeToMap(loadMap, 20, 30).directions, ['left', 'up']);
    assert.deepEqual(prepareTrajectory({ startMapId: 10, mapIds: [20, 10, 30], loadMap })
        .steps.map(step => step.direction), ['right', 'left', 'up']);
    assert.equal(prepareTrajectory({ startMapId: 20, mapIds: [30], loadMap }).terminal.status, 'not_adjacent');
    assert.deepEqual(prepareTrajectory({ startMapId: 10, directions: ['up', 'down'], loadMap })
        .steps.map(step => step.to), [30, 10]);
});

test('until-direction reports boundary, missing data and cycles distinctly', () => {
    const a = map(10, { rightNeighbourId: 20 }, { 377: 1 });
    const b = map(20, { rightNeighbourId: -1 }, { 377: 1 });
    let maps = new Map([[10, a], [20, b]]);
    let loadMap = id => maps.get(id) || null;
    let result = prepareTrajectory({ startMapId: 10, until: 'right', loadMap });
    assert.equal(result.steps.length, 1);
    assert.equal(result.terminal.status, 'no_neighbor');
    maps = new Map([[10, a]]); loadMap = id => maps.get(id) || null;
    result = prepareTrajectory({ startMapId: 10, until: 'right', loadMap });
    assert.equal(result.terminal.status, 'missing_asset');
    b.data.rightNeighbourId = 10; maps.set(20, b);
    result = prepareTrajectory({ startMapId: 10, until: 'right', loadMap });
    assert.equal(result.terminal.status, 'cycle');
    assert.equal(result.terminal.repeatIndex, 0);
    b.cells[377].mapChangeData = 0;
    result = prepareTrajectory({ startMapId: 10, until: 'right', loadMap });
    assert.equal(result.terminal.status, 'no_exit');
    assert.equal(result.terminal.nextMapId, 10, 'a listed neighbor is not misreported as absent');
});

test('persistent VM navigator executes a mixed trajectory and accepts a second job', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, now = 10000;
    const sandbox = {
        Buffer, Date: { now: () => now },
        Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) {
                const type = Object.keys(payload)[0], data = payload[type];
                return { type, asObject: () => data };
            },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
            async send() {},
        },
        setTimeout(fn, delay) { timers.push({ fn, delay }); },
        setInterval() {},
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = { movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
                       mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
                       movementCellsField: 'cellsX', movementMapField: 'mapX', movementCautiousField: 'careX',
                       changeDestinationField: 'destX', changeAutoField: 'autoX', mapInfoIdField: 'infoX',
                       statedCellField: 'cell', statedOnMapField: 'onMap' };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    assert.equal(sent.length, 0);
    function step(from, to, direction, exitCell) {
        const transition = Array(560).fill(0); transition[exitCell] = 1;
        return { from, to, direction, movementBits: encodeBits(Array(560).fill(1)),
                 transitionBits: encodeBits(transition), exitCells: [exitCell] };
    }
    function adjacentTransitionStep(from, to, direction, start, exitCell) {
        const movement = Array(560).fill(0), transition = Array(560).fill(0);
        movement[start] = 1; movement[exitCell] = 1; transition[exitCell] = 1;
        return { from, to, direction, movementBits: encodeBits(movement),
                 transitionBits: encodeBits(transition), exitCells: [exitCell] };
    }
    const routeCompletion = request({ operation: 'start', startMapId: 10,
        steps: [step(10, 20, 'right', 377), adjacentTransitionStep(20, 10, 'left', 364, 378)],
        terminal: { status: 'complete' }, waitForCompletion: true });
    function snapshot(mapId, cell) {
        return { from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
                 asMappedObject: () => ({ map_id: { low: mapId, high: 0 }, actors: [
                     { actor_id: { low: 1, high: 0 }, disposition: { cell_id: cell, direction: 0 } },
                     { actor_id: { low: 2, high: 0 }, disposition: { cell_id: 365 } },
                 ], stated_elements: [{ cell: 366, onMap: false }] }) };
    }
    async function runTimer() {
        assert.ok(timers.length);
        const timer = timers.shift();
        now += timer.delay;
        timer.fn();
        await new Promise(resolve => setImmediate(resolve));
    }
    function finishMovement(status) {
        emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'event',
                   asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: status.pending.cells }) });
    }
    emit(snapshot(10, 364)); await runTimer();
    let state = await request({ operation: 'status' });
    assert.equal(state.phase, 'moving');
    assert.ok(!state.pending.cells.includes(365));
    assert.equal(sent[1].type, 'type.ankama.com/move');
    assert.ok(Array.isArray(sent[1].data.cellsX));
    finishMovement(state);
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_renderer');
    assert.equal(sent.length, 2, 'no transition before renderer completion');
        emit({ from: 'client', type: 'type.ankama.com/done' }); await runTimer();
    assert.equal(sent[2].data.destX, 20);
    emit(snapshot(20, 364));
    assert.equal(timers[0].delay, 2500, 'wait for intermediate map rendering before replanning');
    await runTimer();
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'moving');
    assert.equal(state.pending.from, 20, 'replan from the confirmed intermediate map');
    assert.equal(state.pending.start, 364, 'replan from the confirmed arrival cell');
    assert.equal(state.pending.destination, 378, 'directly target the next map exit');
    assert.equal(state.pending.warmup, undefined);
    finishMovement(state);
    emit({ from: 'client', type: 'type.ankama.com/done' }); await runTimer();
    assert.equal(sent[4].data.destX, 10);
    emit(snapshot(10, 377));
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'completed');
    assert.equal(state.history.filter(item => item.event === 'arrived').length, 2);
    assert.equal((await routeCompletion).phase, 'completed', 'the awaited route resolves only after the final map arrives');
    await request({ operation: 'start', startMapId: 10, steps: [], terminal: { status: 'no_exit' } });
    emit(snapshot(10, 377));
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'completed');
    assert.equal(state.terminal.status, 'no_exit');
    await request({ operation: 'start', startMapId: 10, steps: [step(10, 20, 'right', 377), step(20, 10, 'left', 336)],
                    terminal: { status: 'cycle', repeatIndex: 0 } });
    emit(snapshot(10, 364)); await runTimer();
    state = await request({ operation: 'status' }); finishMovement(state);
    emit({ from: 'client', type: 'type.ankama.com/done' }); await runTimer();
    emit(snapshot(20, 364)); await runTimer();
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'moving');
    assert.equal(state.pending.from, 20);
    assert.equal(state.pending.warmup, undefined);
    finishMovement(state);
    emit({ from: 'client', type: 'type.ankama.com/done' }); await runTimer();
    emit(snapshot(10, 377));
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'settling');
    assert.equal(state.index, 0, 'cycle continues instead of treating a helper limit as a boundary');
});

test('auto-running navigator refreshes packet adapters from the live versioned mapping instance', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    let request;
    const mappings = { protocolStatus: { runtimeVersion: '6.0-test' }, confirmedPacketTypes: {} };
    const sandbox = {
        Buffer, Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        Net: { mappings: () => mappings, any() {}, unwrap() {}, async sendPacket() {} },
        setTimeout() {}, setInterval() {}
    };
    vm.runInNewContext(source, sandbox);
    assert.equal((await request({ operation: 'status' })).movementConfirmed, false);
    mappings.confirmedPacketTypes.move = {
        protocolVersion: '6.0-test', typeUrl: 'type.ankama.com/jok',
        semanticType: 'com.ankama.dofus.server.game.protocol.gamemap.MapMovementRequest',
        direction: 'client_to_server', fields: { cells: 'fwbw', map_id: 'fwbx' }
    };
    let refreshed = await request({ operation: 'refresh_mappings' });
    assert.equal(refreshed.movementMapping.movementType, 'type.ankama.com/jok');
    await request({ operation: 'configure', actorLow: 42, actorHigh: 0 });
    assert.equal((await request({ operation: 'status' })).movementConfirmed, true);

    mappings.confirmedPacketTypes.change = {
        protocolVersion: '6.0-test', typeUrl: 'type.ankama.com/change',
        semanticType: 'com.ankama.dofus.server.game.protocol.gamemap.MapChangeRequest',
        direction: 'client_to_server', role: 'map_transition', fields: { map_id: 'dest' }
    };
    refreshed = await request({ operation: 'refresh_mappings' });
    assert.equal(refreshed.movementMapping.changeType, 'type.ankama.com/change');
});

test('map transition waits 500 ms per traversed movement cell and retries from different exits at most twice', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, now = 10000, changeAttempts = 0;
    const sandbox = {
        Buffer, Date: { now: () => now }, Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) {
                const type = Object.keys(payload)[0], data = payload[type];
                return { type, asObject: () => data };
            },
            async sendPacket(packet) {
                sent.push({ type: packet.type, data: packet.asObject() });
                if (packet.type === 'type.ankama.com/change' && ++changeAttempts <= 2) throw new Error('simulated failed map transition');
            },
            async send() {}
        },
        setTimeout(fn, delay) { timers.push({ fn, delay }); return timers.length; },
        setInterval() {}
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = {
        movementType: 'type.ankama.com/move', movementCellsField: 'cells', movementMapField: 'map',
        changeType: 'type.ankama.com/change', changeDestinationField: 'destination',
         movementFinishedType: 'type.ankama.com/done',
         rendererTimeoutMs: 1000, responseTimeoutMs: 10000, settleTimeoutMs: 30000
    };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    const steps = [{ from: 10, to: 20, direction: 'right', movementBits: encodeBits(Array(560).fill(1)),
        transitionBits: encodeBits(Array(560).fill(0)), exitCells: [70, 84, 98] }];
    const seed = { mapId: 10, position: { cellId: 0, stale: false }, actorPositions: [], interactiveCells: [] };
    await request({ operation: 'start', startMapId: 10, steps, seed });
    const runNextTimer = async expectedDelay => {
        const timer = timers.shift();
        assert.ok(timer, 'navigator scheduled the next step');
        if (expectedDelay !== undefined) assert.equal(timer.delay, expectedDelay);
        now += timer.delay;
        timer.fn();
        await new Promise(resolve => setImmediate(resolve));
    };
    const reportMovement = async () => {
        const current = await request({ operation: 'status' });
        const pending = current.pending;
        assert.ok(pending);
        const movedCells = pending.cells;
        emit({ from: 'target', type: 'type.ankama.com/move-event', mappedType: 'MapMovementEvent',
            asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: movedCells }) });
        const movementEventAt = now;
        const waiting = await request({ operation: 'status' });
        const expectedDelay = Math.max(1, movedCells.length - 1) * 500;
        assert.equal(waiting.mapChangeNotBefore, movementEventAt + expectedDelay);
        assert.equal(waiting.deadline, movementEventAt + Math.max(1000, expectedDelay + 10000));
        emit({ from: 'client', type: 'type.ankama.com/done' });
        assert.equal(timers[0].delay, expectedDelay);
        await runNextTimer(expectedDelay);
        return { movedCells, result: await request({ operation: 'status' }) };
    };

    await runNextTimer(0); // plan and send to the first exit
    const firstExit = (await request({ operation: 'status' })).pending.destination;
    let attempt = await reportMovement();
    assert.equal(changeAttempts, 1);
    assert.equal(attempt.result.mapChangeRetryCount, 1);

    await runNextTimer(0); // plan a path to a different exit
    const secondExit = (await request({ operation: 'status' })).pending.destination;
    assert.notEqual(secondExit, firstExit);
    attempt = await reportMovement();
    assert.equal(changeAttempts, 2);
    assert.equal(attempt.result.mapChangeRetryCount, 2);

    await runNextTimer(0); // second retry is the final allowed alternate exit
    const thirdExit = (await request({ operation: 'status' })).pending.destination;
    assert.notEqual(thirdExit, firstExit);
    assert.notEqual(thirdExit, secondExit);
    await reportMovement();
    assert.equal(changeAttempts, 3);
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_map');
    assert.equal(sent.filter(packet => packet.type === 'type.ankama.com/move').length, 3);
});

test('missing renderer signal pauses without changing maps and resumes after explicit confirmation', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, interval, now = 10000;
    const sandbox = {
        Buffer, Date: { now: () => now }, Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        GamePacket: { fromBuffer() { return { type: 'type.ankama.com/done', from: 'client', mappingRole: 'movement_renderer_completion' }; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) { const type = Object.keys(payload)[0]; return { type, asObject: () => payload[type] }; },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
            async send() { sent.push({ type: 'completion' }); },
        },
        setTimeout(fn) { timers.push(fn); },
        setInterval(fn) { interval = fn; },
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = { movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
        mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
        completionResponseType: 'type.ankama.com/ack', movementCellsField: 'cells', movementMapField: 'map',
        changeDestinationField: 'destination', mapInfoIdField: 'id', rendererTimeoutMs: 1000 };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    const transitions = Array(560).fill(0); transitions[377] = 1;
    const steps = [{ from: 10, to: 20, direction: 'right', movementBits: encodeBits(Array(560).fill(1)),
                     transitionBits: encodeBits(transitions), exitCells: [377] }];
    await request({ operation: 'start', startMapId: 10, steps });
    emit({ from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
        asMappedObject: () => ({ map_id: { low: 10, high: 0 }, actors: [
            { actor_id: { low: 1, high: 0 }, disposition: { cell_id: 364, direction: 0 } },
        ], stated_elements: [] }) });
    timers.shift()(); await new Promise(resolve => setImmediate(resolve));
    let state = await request({ operation: 'status' });
    emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'event',
        asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: state.pending.cells }) });
    state = await request({ operation: 'status' });
    now = state.deadline + 1; interval();
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'paused_renderer');
    assert.equal(sent.length, 2, 'timeout alone never sends a map change');
    await assert.rejects(request({ operation: 'confirm_renderer', packetBase64: 'AA==' }), /explicit confirmation/);
    await request({ operation: 'confirm_renderer', confirmed: true, packetBase64: 'AA==' });
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_completion_response');
    emit({ from: 'target', type: 'type.ankama.com/ack' });
    timers.shift()(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent[sent.length - 1].type, 'type.ankama.com/change');
});

test('an idle configured navigator synchronizes and tracks self without starting travel', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const mappings = createMappingFixture();
    let observer, request;
    const sent = [];
    const sandbox = {
        Buffer, Cache: { set() {} }, Agent: { onRequest(handler) { request = handler; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) { const type = Object.keys(payload)[0]; return { type, asObject: () => payload[type] }; },
            async sendPacket(packet) { sent.push(packet); },
        },
        setTimeout() {}, setInterval() {},
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = { movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
        mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
        movementCellsField: 'cells', movementMapField: 'map', changeDestinationField: 'dest',
        mapInfoIdField: 'id', mapAnnouncementType: 'type.ankama.com/current', mapAnnouncementField: 'map' };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    await request({ operation: 'sync', mapId: 10 });
    assert.equal(sent.length, 1);
    emit({ from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
        asMappedObject: () => ({ map_id: { low: 10, high: 0 }, actors: [
            { actor_id: { low: 1, high: 0 }, disposition: { cell_id: 364, direction: 2 } },
        ], stated_elements: [] }) });
    let state = await request({ operation: 'status' });
    assert.equal(state.phase, 'ready');
    assert.equal(state.currentMapId, 10);
    assert.equal(state.position.cellId, 364);
    assert.equal(state.position.direction, 2);
    emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'event',
        asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: [364, 365, 366] }) });
    state = await request({ operation: 'status' });
    assert.equal(state.position.cellId, 366);
    assert.equal(state.position.direction, 0);
    assert.equal(state.position.directionSource, 'inferred_from_last_step');
    emit({ from: 'target', type: 'type.ankama.com/current', asMappedObject: () => ({ map: { low: 20, high: 0 } }) });
    state = await request({ operation: 'status' });
    assert.equal(state.currentMapId, 20);
    assert.equal(state.position, null, 'old cell and direction are invalidated on map change');
});

test('one persistent navigator recovers via a short move and confirms chat before continuing', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, now = 10000;
    const sandbox = {
        Buffer, Date: { now: () => now }, Cache: { set() {} }, Agent: { onRequest(handler) { request = handler; } },
        GamePacket: { fromBuffer() { return { type: 'type.ankama.com/done', from: 'client', mappingRole: 'movement_renderer_completion' }; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) { const type = Object.keys(payload)[0]; return { type, asObject: () => payload[type] }; },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
            async send() { sent.push({ type: 'completion' }); },
        },
        setTimeout(fn, delay = 0) { timers.push({ fn, delay }); }, setInterval() {},
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = { movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
        mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
        completionResponseType: 'type.ankama.com/ack', completionPacketBase64: 'AA==', autoRecover: true,
        movementCellsField: 'cells', movementMapField: 'map', changeDestinationField: 'destination', mapInfoIdField: 'id',
        chat: { requestType: 'type.ankama.com/chat', textField: 'text', channelField: 'channel',
                eventType: 'type.ankama.com/echo', eventTextField: 'text', eventChannelField: 'channel', senderField: 'sender' } };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    function step(from, to, exitCell) {
        const flags = Array(560).fill(0); flags[exitCell] = 1;
        return { from, to, direction: 'right', movementBits: encodeBits(Array(560).fill(1)),
                 transitionBits: encodeBits(flags), exitCells: [exitCell] };
    }
    await request({ operation: 'start', startMapId: 10, steps: [step(10, 20, 377), step(20, 30, 377)],
        recoverOnStart: true, rendererConfirmed: true, actions: [{ afterStep: 1, type: 'chat', text: 'helloooo', channel: 0 }] });
    function snapshot(mapId, cell) {
        return { from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
            asMappedObject: () => ({ map_id: { low: mapId, high: 0 }, actors: [
                { actor_id: { low: 1, high: 0 }, disposition: { cell_id: cell, direction: 0 } },
            ], stated_elements: [] }) };
    }
    async function tick() {
        assert.ok(timers.length);
        const timer = timers.shift();
        now += timer.delay;
        timer.fn();
        await new Promise(resolve => setImmediate(resolve));
    }
    function movement(cells) {
        emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'event',
            asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells }) });
    }
    function animationDone() { emit({ from: 'client', type: 'type.ankama.com/done' }); }
    emit(snapshot(10, 377)); await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_completion_response');
    emit({ from: 'target', type: 'type.ankama.com/ack' }); await tick();
    let state = await request({ operation: 'status' });
    assert.equal(state.phase, 'recovery_moving_out');
    assert.equal(state.recovery.exitCell, 377);
    assert.notEqual(state.recovery.interiorCell, 377);
    const interior = state.recovery.interiorCell;
    movement([377, interior]); animationDone(); await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'recovery_moving_back');
    movement([interior, 377]); animationDone();
    assert.equal(timers[0].delay, 500, 'one traversed cell requires 500 ms before map change');
    await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_map');
    assert.equal(sent[sent.length - 1].data.destination, 20);
    emit(snapshot(20, 364)); await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_chat');
    const chatIndex = sent.findIndex(item => item.type === 'type.ankama.com/chat');
    assert.equal(sent[chatIndex].data.text, 'helloooo');
    assert.equal(sent.some(item => item.type === 'type.ankama.com/change' && item.data.destination === 30), false);
    emit({ from: 'target', type: 'type.ankama.com/echo', asMappedObject: () => ({ text: 'helloooo', channel: 0, sender: { low: 1, high: 0 } }) });
    await tick();
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'moving');
    assert.equal(state.pending.warmup, undefined);
    movement(state.pending.cells); animationDone(); await tick();
    assert.equal(sent[sent.length - 1].data.destination, 30);
    emit(snapshot(30, 364));
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'completed');
    assert.ok(state.history.some(item => item.event === 'chat_confirmed'));
    assert.ok(state.history.some(item => item.event === 'recovery_back_confirmed'));
});

test('renderer timeout triggers a refreshed short-move recovery to the map exit', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, interval, now = 10000;
    const sandbox = {
        Buffer, Date: { now: () => now }, Cache: { set() {} }, Agent: { onRequest(handler) { request = handler; } },
        GamePacket: { fromBuffer() { return { type: 'type.ankama.com/done', from: 'client', mappingRole: 'movement_renderer_completion' }; } },
        Net: {
            any(handler) { observer = handler; }, mappings: () => mappings,
            unwrap(payload) { const type = Object.keys(payload)[0]; return { type, asObject: () => payload[type] }; },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
            async send() { sent.push({ type: 'completion' }); },
        },
        setTimeout(fn, delay = 0) { timers.push({ fn, delay }); }, setInterval(fn) { interval = fn; },
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    const protocol = { movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
        mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
        completionResponseType: 'type.ankama.com/ack', completionPacketBase64: 'AA==', autoRecover: true,
        changeFailureType: 'type.ankama.com/fail', changeFailureCodeField: 'code', changeFailureCode: -15,
        movementCellsField: 'cells', movementMapField: 'map', changeDestinationField: 'destination',
        mapInfoIdField: 'id', rendererTimeoutMs: 1000 };
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol });
    const flags = Array(560).fill(0); flags[377] = 1;
    await request({ operation: 'start', startMapId: 10, steps: [{ from: 10, to: 20, direction: 'right',
        movementBits: encodeBits(Array(560).fill(1)), transitionBits: encodeBits(flags), exitCells: [377] }] });
    function snapshot(cell) {
        return { from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
            asMappedObject: () => ({ map_id: { low: 10, high: 0 }, actors: [
                { actor_id: { low: 1, high: 0 }, disposition: { cell_id: cell, direction: 0 } },
            ], stated_elements: [] }) };
    }
    function movement(cells) {
        emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'event',
            asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells }) });
    }
    function ack() { emit({ from: 'client', type: 'type.ankama.com/done' }); }
    async function tick() {
        assert.ok(timers.length);
        const timer = timers.shift();
        now += timer.delay;
        timer.fn();
        await new Promise(resolve => setImmediate(resolve));
    }
    emit(snapshot(364)); await tick();
    let state = await request({ operation: 'status' });
    movement(state.pending.cells);
    state = await request({ operation: 'status' });
    now = state.deadline + 1; interval(); await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'refreshing_recovery');
    emit(snapshot(377)); await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_completion_response');
    emit({ from: 'target', type: 'type.ankama.com/ack' }); await tick();
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'recovery_moving_out');
    const interior = state.recovery.interiorCell;
    movement([377, interior]); ack(); await tick();
    movement([interior, 377]); ack();
    assert.equal(timers[0].delay, 500, 'one traversed cell requires 500 ms before map change');
    await tick();
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_map');
});

test('persistent navigator moves along a planner path on the current map and waits for server/render confirmation', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'game-skills', 'navigation-vm.js'), 'utf8');
    const sent = [], timers = [];
    const mappings = createMappingFixture();
    let observer, request, now = 10000;
    const sandbox = {
        Buffer,
        Date: { now: () => now },
        Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        Net: {
            mappings: () => mappings,
            any(handler) { observer = handler; },
            unwrap(payload) {
                const type = Object.keys(payload)[0], data = payload[type];
                return { type, asObject: () => data };
            },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
            async send() {}
        },
        setTimeout(fn, delay) { timers.push({ fn, delay }); },
        setInterval() {}
    };
    vm.runInNewContext(source, sandbox);
    const emit = installPacketMappingFixture(mappings, () => observer);
    await request({ operation: 'configure', actorLow: 1, actorHigh: 0, protocol: {
        movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
        mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
        movementCellsField: 'cellsX', movementMapField: 'mapX', changeDestinationField: 'destX', mapInfoIdField: 'infoX'
    } });
    emit({ from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
        asMappedObject: () => ({ map_id: { low: 123, high: 0 }, actors: [
            { actor_id: { low: 1, high: 0 }, disposition: { cell_id: 10, direction: 0 } },
            { actor_id: { low: 2, high: 0 }, disposition: { cell_id: 11, direction: 0 } }
        ] }) });
    await assert.rejects(request({ operation: 'move_path', mapId: 123, cells: [10, 11] }), /occupied\/interactive cell/);
    const started = request({ operation: 'move_path', mapId: 123, cells: [10, 24], waitForCompletion: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await request({ operation: 'status' })).phase, 'moving');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'type.ankama.com/move');
    emit({ from: 'target', mappedType: 'MapMovementEvent', type: 'movement',
        asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: [10, 24] }) });
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_renderer');
    emit({ from: 'client', type: 'type.ankama.com/done' });
    const completion = timers.shift();
    assert.equal(completion.delay, 500);
    now += completion.delay;
    completion.fn();
    await new Promise(resolve => setImmediate(resolve));
    const finished = await started;
    assert.equal(finished.phase, 'completed');
    assert.equal((await request({ operation: 'status' })).phase, 'completed');
    assert.equal(sent.length, 1, 'a same-map cell move must not send a map-change request');
});
