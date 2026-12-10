'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const RetroPacket = require('../../core/net/mapping/retro');
const { RetroMapAssetStore } = require('../core/retro-map-assets');
const { createMapApi } = require('../core/map-api');

const mappings = require('../../app/assets/retroMappings.json');
const mappingStatus = RetroPacket.mappingStatus(mappings);
Object.assign(mappings, { protocolStatus: mappingStatus });
const mapDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-map-api-assets-'));
process.once('exit', () => fs.rmSync(mapDirectory, { recursive: true, force: true }));
const cellFields = [
    'active', 'line_of_sight', 'movement', 'ground_level', 'ground_slope', 'ground_id',
    'ground_flip', 'ground_rotation', 'object1_id', 'object1_flip', 'object1_rotation',
    'object2_id', 'object2_flip', 'object2_interactive'
];
function writeMapFixture(mapId, width, height, exits = [], { blockedCells = [], walkableCells = null } = {}) {
    const cellCount = width * height + (width - 1) * (height - 1);
    const cellsData = Array.from({ length: cellCount }, (_, cellId) => {
        const row = new Array(cellFields.length).fill(0);
        row[0] = 1;
        row[2] = cellId === 0 || blockedCells.includes(cellId) ||
            (walkableCells && !walkableCells.includes(cellId)) ? 0 : 1;
        if (exits.includes(cellId)) row[8] = 1030;
        return row;
    });
    fs.writeFileSync(path.join(mapDirectory, `${mapId}.json`), JSON.stringify({
        format: 'dofus-retro-map-info', format_version: 1, map_id: mapId,
        metadata: { width, height }, cell_count: cellCount, cell_fields: cellFields,
        cell_data_status: 'decoded', cells_data: cellsData, move_end_cells: []
    }));
}
writeMapFixture(4221, 19, 22, [28], { blockedCells: [120] });
writeMapFixture(7425, 15, 16, [189]);
writeMapFixture(7426, 15, 17, [21, 247, 318, 456, 312]);
writeMapFixture(7441, 15, 16);
writeMapFixture(7442, 19, 22, [], { walkableCells: [100, 101, 102] });

test('Retro map assets normalize extracted cells and plan a walkable path', () => {
    const assets = new RetroMapAssetStore();
    assert.equal(assets.boot([mapDirectory]).ready, true);

    const map = assets.load(4221);
    assert.equal(map.cells.length, 796);
    assert.equal(map.cells[0].active, true);
    assert.equal(map.cells[0].movement, 0);
    const topExit = map.exitCells.find(exit => exit.cellId === 28);
    assert.equal(topExit.direction, 'top');
    assert.equal(topExit.kind, 'directional_candidate');
    assert.equal(assets.getExitCells(7425).candidates.find(exit => exit.cellId === 189).direction, 'left');
    const map7426Exits = assets.getExitCells(7426).candidates;
    assert.equal(map7426Exits.find(exit => exit.cellId === 21).direction, 'top');
    assert.equal(map7426Exits.find(exit => exit.cellId === 247).direction, 'left');
    assert.equal(map7426Exits.find(exit => exit.cellId === 318).direction, 'right');
    assert.equal(map7426Exits.find(exit => exit.cellId === 456).direction, 'bottom');
    assert.equal(map7426Exits.find(exit => exit.cellId === 312).direction, null);

    const result = assets.planPath({ mapId: 4221, start: 100, target: 101, blocked: [] });
    assert.equal(result.status, 'candidate');
    assert.deepEqual(result.cells, [100, 101]);
    assert.equal(result.steps, 1);
    assert.equal(result.request, 'GA001abL');
    assert.equal(assets.planPath({ mapId: 4221, start: 100, target: 120, blocked: [] }).status, 'no_known_path',
        'terrain cells marked non-walkable remain unavailable');
});

test('Retro Map paths through actor-occupied cells while preserving terrain and explicit blockers', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 7442,
        currentMapIdObservedAt: now - 500,
        map: { mapId: 7442, observedAt: now - 500, loadedAt: now - 400, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:7', identity: { id: 7 }, position: null },
        actorPositions: {
            '0:7': { actorId: 7, cellId: 100, mapId: 7442 },
            '0:8': { actorId: 8, cellId: 101, mapId: 7442 }
        },
        retro: {
            mapLoadedAt: now - 400,
            position: { mapId: 7442, cellId: 100, actorId: 7, observedAt: now - 300, stale: false },
            connectionActorId: 7,
            connectionActorKey: '0:7',
            pendingMovement: null
        }
    };
    const calls = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 77,
        vm: { instances: ['organizer-navigation-101-world-77'] },
        getState: () => state,
        mappings: () => mappings,
        assets,
        requestNavigator: async request => {
            calls.push(request);
            return { phase: 'completed', result: { status: 'completed', mapId: 7442, cellId: request.destination } };
        }
    });

    const throughActorPath = api.path({ target: 102 });
    assert.equal(throughActorPath.status, 'candidate');
    assert.deepEqual(throughActorPath.cells, [100, 101, 102], 'the actor-occupied middle cell remains traversable');
    assert.equal(api.path({ target: 101 }).status, 'candidate', 'an actor-occupied destination remains traversable');
    assert.equal(api.path({ target: 102, blocked: [101] }).status, 'no_known_path',
        'explicit blocked cells still constrain the route');

    const moved = await api.move({ target: 102 });
    assert.equal(moved.result.status, 'completed');
    assert.equal(calls[0].destination, 102);
    assert.deepEqual(calls[0].cells, [100, 101, 102]);
});

test('Retro Map API sends a planned move only from fresh correlated world state', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 4221,
        currentMapIdObservedAt: now - 500,
        map: { mapId: 4221, observedAt: now - 500, loadedAt: now - 400, stale: false, snapshot: { actors: [] } },
        character: { idKey: null, identity: null, position: null },
        actorPositions: { '0:7': { actorId: 7, cellId: 100, mapId: 4221 } },
        retro: {
            mapLoadedAt: now - 400,
            position: { mapId: 4221, cellId: 100, actorId: 7, observedAt: now - 300, stale: false },
            connectionActorId: 7,
            connectionActorKey: '0:7',
            pendingMovement: null
        }
    };
    const calls = [];
    let transitionResult = null;
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 77,
        vm: { instances: ['organizer-navigation-101-world-77'] },
        getState: () => state,
        mappings: () => mappings,
        assets,
        requestNavigator: async request => {
            calls.push(request);
            return transitionResult || { phase: 'completed', result: { status: 'completed', destination: request.destination } };
        }
    });

    const pathResult = api.path({ target: 101 });
    assert.equal(pathResult.status, 'candidate');
    assert.deepEqual(pathResult.cells, [100, 101]);
    assert.equal(api.exitCells(4221).candidates.find(exit => exit.cellId === 28).direction, 'top');

    const result = await api.move({ target: 101 });
    assert.equal(result.result.status, 'completed');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].operation, 'move');
    assert.equal(calls[0].mapId, 4221);
    assert.equal(calls[0].startCell, 100);
    assert.equal(calls[0].actorId, 7);
    assert.equal(calls[0].destination, 101);

    await assert.rejects(api.changeMap({ exitCell: 101, targetMapId: 4224 }), /without the expected map transition/);
    transitionResult = { phase: 'map_changed', result: { status: 'map_changed', mapId: 4224 } };
    const changed = await api.changeMap({ exitCell: 101, targetMapId: 4224 });
    assert.equal(changed.result.status, 'map_changed');
    assert.equal(calls.at(-1).expectedMapId, 4224);

    state.retro.position.stale = true;
    await assert.rejects(api.move({ target: 102 }), /not freshly correlated/);
});

test('Retro Map.move replans after a transient no-path result and continues the requested move', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 4221, currentMapIdObservedAt: now - 500,
        map: { mapId: 4221, observedAt: now - 500, loadedAt: now - 400, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:7', identity: { id: 7, name: 'RetryTest' }, position: null },
        actorPositions: {
            '0:7': { actorId: 7, cellId: 100, mapId: 4221 },
            '0:8': { actorId: 8, cellId: 101, mapId: 4221 }
        },
        retro: {
            mapLoadedAt: now - 400, connectionActorId: 7, connectionActorKey: '0:7', pendingMovement: null,
            position: { mapId: 4221, cellId: 100, actorId: 7, observedAt: now - 300, stale: false }
        }
    };
    const sent = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 791,
        vm: { instances: ['organizer-navigation-101-world-791'] },
        getState: () => state, mappings: () => mappings, assets,
        requestNavigator: async request => {
            sent.push(request);
            const at = Date.now();
            state.actorPositions['0:7'].cellId = request.destination;
            state.retro.position = { mapId: request.mapId, cellId: request.destination, actorId: 7, observedAt: at, stale: false };
            return { phase: 'completed', result: { status: 'completed', mapId: request.mapId, destination: request.destination } };
        }
    });
    setTimeout(() => { delete state.actorPositions['0:8']; }, 300);

    const result = await api.move({ target: 101, timeoutMs: 1000, totalTimeoutMs: 5000 });

    assert.equal(result.result.status, 'completed');
    assert.equal(result.result.destination, 101);
    assert.equal(sent.length, 1);
    assert.equal(state.retro.position.cellId, 101);
});

test('Retro Map.move treats a late observer position as confirmation without resending the movement', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 4221, currentMapIdObservedAt: now - 500,
        map: { mapId: 4221, observedAt: now - 500, loadedAt: now - 400, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:7', identity: { id: 7, name: 'LateAckTest' }, position: null },
        actorPositions: { '0:7': { actorId: 7, cellId: 100, mapId: 4221 } },
        retro: {
            mapLoadedAt: now - 400, connectionActorId: 7, connectionActorKey: '0:7', pendingMovement: null,
            position: { mapId: 4221, cellId: 100, actorId: 7, observedAt: now - 300, stale: false }
        }
    };
    const sent = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 792,
        vm: { instances: ['organizer-navigation-101-world-792'] },
        getState: () => state, mappings: () => mappings, assets,
        requestNavigator: async request => {
            sent.push(request);
            setTimeout(() => {
                const at = Date.now();
                state.actorPositions['0:7'].cellId = request.destination;
                state.retro.position = { mapId: request.mapId, cellId: request.destination, actorId: 7, observedAt: at, stale: false };
            }, 150);
            return { phase: 'timed_out', result: { status: 'timed_out', destination: request.destination } };
        }
    });

    const result = await api.move({ target: 101, timeoutMs: 1000, totalTimeoutMs: 5000 });

    assert.equal(result.phase, 'completed');
    assert.equal(result.result.confirmedBy, 'fresh_observer_state');
    assert.equal(result.result.cellId, 101);
    assert.equal(sent.length, 1, 'a late movement confirmation must not trigger a duplicate movement request');
});

test('Retro Map.changeMap steps away from an inactive exit and retries the confirmed transition', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 7425, currentMapIdObservedAt: now - 500,
        map: { mapId: 7425, observedAt: now - 500, loadedAt: now - 400, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:7', identity: { id: 7, name: 'ExitRetryTest' }, position: null },
        actorPositions: { '0:7': { actorId: 7, cellId: 441, mapId: 7425 } },
        retro: {
            mapLoadedAt: now - 400, connectionActorId: 7, connectionActorKey: '0:7', pendingMovement: null,
            position: { mapId: 7425, cellId: 441, actorId: 7, observedAt: now - 300, stale: false }
        }
    };
    const sent = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 793,
        vm: { instances: ['organizer-navigation-101-world-793'] },
        getState: () => state, mappings: () => mappings, assets,
        requestNavigator: async request => {
            sent.push(request);
            const at = Date.now();
            if (sent.length === 1) {
                state.actorPositions['0:7'].cellId = request.destination;
                state.retro.position = { mapId: 7425, cellId: request.destination, actorId: 7, observedAt: at, stale: false };
                return { phase: 'timed_out', result: { status: 'timed_out', destination: request.destination } };
            }
            if (sent.length === 2) {
                state.actorPositions['0:7'].cellId = request.destination;
                state.retro.position = { mapId: 7425, cellId: request.destination, actorId: 7, observedAt: at, stale: false };
                return { phase: 'completed', result: { status: 'completed', mapId: 7425, destination: request.destination } };
            }
            state.currentMapId = 7409;
            state.currentMapIdObservedAt = at;
            state.map = { mapId: 7409, observedAt: at, loadedAt: at + 1, stale: false, snapshot: { actors: [] } };
            state.retro.mapLoadedAt = at + 1;
            state.actorPositions['0:7'].cellId = 300;
            state.retro.position = { mapId: 7409, cellId: 300, actorId: 7, observedAt: at + 2, stale: false };
            return { phase: 'map_changed', result: { status: 'map_changed', mapId: 7409 } };
        }
    });

    const result = await api.changeMap({ direction: 'left', targetMapId: 7409, timeoutMs: 1000, totalTimeoutMs: 8000 });

    assert.equal(result.result.status, 'map_changed');
    assert.equal(result.result.mapId, 7409);
    assert.equal(sent.length, 3, 'the controller must step off the exit and retry after a missed transition');
    assert.equal(sent[0].destination, 189);
    assert.notEqual(sent[1].destination, 189);
    assert.equal(sent[2].destination, 189);
});

test('Retro Map API refuses movement when its versioned mapping status is unverified', async () => {
    let navigatorCalled = false;
    const unverified = {
        ...mappings,
        protocolStatus: { ...mappingStatus, verified: false, status: 'unverified' }
    };
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 78,
        vm: { instances: ['organizer-navigation-101-world-78'] },
        getState: () => ({}),
        mappings: () => unverified,
        requestNavigator: async () => { navigatorCalled = true; return { phase: 'completed' }; }
    });
    await assert.rejects(api.move({ target: 101 }), /versioned packet mapping/);
    assert.equal(navigatorCalled, false);
});

test('Retro observer correlates GDM/GDK, GM actors, movement action, and client acknowledgement', () => {
    const observers = [];
    const cache = {};
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const context = {
        Buffer,
        ArrayBuffer,
        Map: { exitCells: mapId => assets.getExitCells(mapId) },
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: null },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 101, ACCOUNT_ID: 0, pid: 77 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    assert.equal(observers.length, 1);
    const observe = observers[0];
    const emit = (raw, fromType) => observe({ ...RetroPacket.UnpackPacket(raw, mappings), fromType });

    emit('GDM|4221|20200101000000', 'server');
    emit('GM|+100;3;0;7;Msrff', 'server');
    emit('GDK', 'server');
    emit('GA001abb', 'client');
    emit('GA0;1;7;abKabb', 'server');
    emit('GKK0', 'client');

    const state = cache.world_state;
    assert.equal(state.currentMapId, 4221);
    assert.equal(state.map.exitCellsStatus, 'loaded');
    assert.equal(state.map.exitCells.find(exit => exit.cellId === 28).direction, 'top');
    assert.ok(state.retro.mapLoadedAt >= state.retro.mapDataAt);
    assert.equal(state.retro.connectionActorId, 7);
    assert.equal(state.retro.position.cellId, 65);
    assert.equal(state.retro.position.source, 'retro_client_GKK_ack');
    assert.equal(state.actorPositions['0:7'].cellId, 65);

    // The server action reports the actual starting cell. Trust that correlated
    // actor/request pair even when the cached position was left behind by a
    // previous navigator-driven movement.
    emit('GA001abb', 'client');
    emit('GA0;1;7;abKabb', 'server');
    assert.equal(state.retro.position.cellId, 100);
    emit('GKK0', 'client');
    assert.equal(state.retro.position.cellId, 65);

    // Navigator sends are not necessarily observable as decoded client GA
    // packets; the matching server action for an already-correlated actor must
    // advance the cached position without a pending outgoing request.
    emit('GA0;1;7;akpakqbkJ', 'server');
    assert.equal(state.retro.position.cellId, 655);
    emit('GKK0', 'client');
    assert.equal(state.retro.position.cellId, 675);
});

test('Retro observer keeps confirmed Self fresh for partial and unsolicited server movement actions', () => {
    const observers = [];
    const cache = {};
    const context = {
        Buffer,
        ArrayBuffer,
        Map: { exitCells: () => ({ status: 'loaded', candidates: [] }) },
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: null },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 101, ACCOUNT_ID: 0, pid: 77 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];
    const emit = (raw, fromType) => observe({ ...RetroPacket.UnpackPacket(raw, mappings), fromType });
    observe({
        fromType: 'server', manager: 'Account', handler: 'onCharacterSelected',
        id: 7, name: 'Self', level: 1, items: [],
        segments: ['7', 'Self', '1', '0', '0', '100', '0', '0', '0']
    });
    emit('GDM|4221|20200101000000', 'server');
    emit('GDK', 'server');

    let state = cache.world_state;
    assert.equal(state.character.identity.id, 7);
    assert.equal(state.character.idKey, '0:7');
    assert.equal(state.retro.connectionActorKey, null);

    // Confirmed character identity must associate an unsolicited server move
    // with Self even before the map's GM actor snapshot has arrived.
    emit('GA0;1;7;abKabb', 'server');
    state = cache.world_state;
    assert.equal(state.retro.connectionActorKey, '0:7');
    assert.equal(state.retro.position.cellId, 100);
    assert.equal(state.retro.pendingMovement.destination, 65);
    assert.equal(state.retro.pendingRequest, null);

    emit('GKK0', 'client');
    assert.equal(state.retro.position.cellId, 65);
    assert.equal(state.character.position.cellId, 65);
    assert.equal(state.character.position.selfConfirmedByIdentity, true);

    // The server accepted only the first segment of this request. That still
    // advances Self instead of leaving the observer at the old position.
    emit('GA001abcdeF', 'client');
    emit('GA0;1;7;abbabc', 'server');
    assert.equal(state.retro.position.cellId, 65);
    assert.equal(state.retro.position.source, 'retro_client_GA_response');
    assert.equal(state.retro.pendingMovement.destination, 66);
    assert.equal(state.retro.pendingRequest, null);
    emit('GKK0', 'client');
    assert.equal(state.retro.position.cellId, 66);
    assert.equal(state.character.position.cellId, 66);

    // A later movement from the already-confirmed Self actor remains
    // authoritative even if it does not correspond to the outstanding client path.
    emit('GA001abC', 'client');
    emit('GA0;1;7;abccdD', 'server');
    assert.equal(state.retro.position.cellId, 66);
    assert.equal(state.retro.position.source, 'retro_server_GA_action');
    assert.equal(state.retro.pendingMovement.destination, 221);
    assert.equal(state.retro.pendingRequest, null);

    emit('GKK0', 'client');
    assert.equal(state.retro.position.cellId, 221);
    assert.equal(state.character.position.cellId, 221);
});

test('Retro Map.changeMap chooses a directional exit and waits for a live map change', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 7425,
        currentMapIdObservedAt: now - 200,
        map: { mapId: 7425, observedAt: now - 200, loadedAt: now - 100, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:2024730', identity: { id: 2024730, name: 'Tricomaaa' }, position: null },
        actorPositions: {},
        retro: {
            mapDataAt: now - 200,
            mapLoadedAt: now - 100,
            position: { mapId: 7425, cellId: 441, actorId: 2024730, observedAt: now - 50, stale: false },
            connectionActorId: 2024730,
            connectionActorKey: '0:2024730',
            pendingMovement: null
        }
    };
    const calls = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 79,
        vm: { instances: ['organizer-navigation-101-world-79'] },
        getState: () => state,
        mappings: () => mappings,
        assets,
        requestNavigator: async request => {
            calls.push(request);
            return { phase: 'map_changed', result: { status: 'map_changed', mapId: 7409 } };
        }
    });

    const result = await api.changeMap({ direction: 'left' });
    assert.equal(result.result.status, 'map_changed');
    assert.equal(result.result.mapId, 7409);
    assert.deepEqual(result.transitions, [{
        direction: 'left', exitCell: 189, candidateCount: 1, fromMapId: 7425, toMapId: 7409
    }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].destination, 189);
    assert.equal(calls[0].expectedMapId, null);
    assert.equal(calls[0].waitForMapTransition, true);
});

test('Retro Map.changeMap follows an exact direction sequence using preloaded exits', async () => {
    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const now = Date.now();
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: now - 1000 },
        currentMapId: 7426,
        currentMapIdObservedAt: now - 200,
        map: { mapId: 7426, observedAt: now - 200, loadedAt: now - 100, stale: false, snapshot: { actors: [] } },
        character: { idKey: '0:2024730', identity: { id: 2024730, name: 'Tricomaaa' }, position: null },
        actorPositions: {},
        retro: {
            mapDataAt: now - 200,
            mapLoadedAt: now - 100,
            position: { mapId: 7426, cellId: 326, actorId: 2024730, observedAt: now - 50, stale: false },
            connectionActorId: 2024730,
            connectionActorKey: '0:2024730',
            pendingMovement: null
        }
    };
    const calls = [];
    const arrivals = [{ mapId: 7425, cellId: 441 }, { mapId: 7409, cellId: 274 }];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 80,
        vm: { instances: ['organizer-navigation-101-world-80'] },
        getState: () => state,
        mappings: () => mappings,
        assets,
        requestNavigator: async request => {
            calls.push(request);
            const arrival = arrivals[calls.length - 1];
            const arrivedAt = Date.now();
            state.currentMapId = arrival.mapId;
            state.currentMapIdObservedAt = arrivedAt;
            state.map = { mapId: arrival.mapId, observedAt: arrivedAt, loadedAt: arrivedAt + 1, stale: false, snapshot: { actors: [] } };
            state.retro.mapDataAt = arrivedAt;
            state.retro.mapLoadedAt = arrivedAt + 1;
            state.retro.position = { mapId: arrival.mapId, cellId: arrival.cellId, actorId: 2024730, observedAt: arrivedAt + 2, stale: false };
            return { phase: 'map_changed', result: { status: 'map_changed', mapId: arrival.mapId } };
        }
    });

    const result = await api.changeMap({ directions: ['top', 'left'], mapIds: [7425, 7409] });
    assert.equal(result.phase, 'completed');
    assert.equal(result.mapsCompleted, 2);
    assert.deepEqual(result.transitions.map(item => [item.direction, item.exitCell, item.toMapId]), [
        ['top', 21, 7425], ['left', 189, 7409]
    ]);
    assert.deepEqual(calls.map(call => [call.mapId, call.destination, call.expectedMapId, call.waitForMapTransition]), [
        [7426, 21, 7425, true], [7425, 189, 7409, true]
    ]);
});

test('Retro observer confirms a fresh client-correlated actor without a GM actor snapshot row', () => {
    const observers = [];
    const cache = {};
    let handleRequest;
    const context = {
        Buffer,
        ArrayBuffer,
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world', server: 'allisteria' }),
            mappings: () => mappings,
            client: { mappingStatus: null },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest: callback => { handleRequest = callback; } },
        Environment: { GAME_ID: 101, ACCOUNT_ID: 0, pid: 78 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const emit = (raw, fromType) => observers[0]({ ...RetroPacket.UnpackPacket(raw, mappings), fromType });

    emit('GDM|7760|20200101000000', 'server');
    emit('GDK', 'server');
    emit('GA001abb', 'client');
    emit('GA0;1;2024730;abKabb', 'server');
    emit('GKK0', 'client');

    const beforeConfirmation = cache.world_state;
    assert.equal(beforeConfirmation.map.snapshot.actors.length, 0);
    assert.equal(beforeConfirmation.character.candidate.connectionMatched, true);
    assert.equal(beforeConfirmation.retro.position.cellId, 65);

    const confirmation = handleRequest({
        operation: 'identify_self', actorId: 2024730, characterName: 'Tricomaaa', confirmed: true
    });
    assert.equal(confirmation.confirmed, true);
    assert.equal(confirmation.position.cellId, 65);
    assert.equal(cache.world_state.character.identity.name, 'Tricomaaa');
    assert.equal(cache.world_state.character.identitySource, 'user_confirmed_retro_connection_actor');
    assert.equal(cache.world_state.character.position.selfConfirmedByIdentity, true);
});

test('Retro observer initializes the connection position from the matching startup GM actor', async () => {
    const observers = [];
    const cache = {};
    const context = {
        Buffer,
        ArrayBuffer,
        Map: { exitCells: mapId => ({ mapId, status: 'loaded', candidates: [] }) },
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world', server: 'allisteria' }),
            mappings: () => mappings,
            client: { mappingStatus: null },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 101, ACCOUNT_ID: 0, pid: 80 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];
    const emit = (raw, fromType) => observe({ ...RetroPacket.UnpackPacket(raw, mappings), fromType });

    emit('ASK|2024730|Tricomaaa|34|10|0|100|7d8578|-1|-1|2a~1d0b~16d~~70#1##;2b~2298~1~~7d#55##0d0+85', 'server');
    emit('GDM|7441|20200101000000', 'server');
    emit('GM|+407;1;0;2024730;Tricomaaa', 'server');
    emit('GDK', 'server');

    let state = cache.world_state;
    assert.equal(state.character.identity.id, 2024730);
    assert.equal(state.character.identity.name, 'Tricomaaa');
    assert.equal(state.character.identity.level, 34);
    assert.equal(state.character.identitySource, 'character_selection_event');
    assert.equal(state.character.position.mapId, 7441);
    assert.equal(state.character.position.cellId, 407);
    assert.equal(state.character.position.source, 'map_snapshot');
    assert.equal(state.retro.connectionActorId, 2024730);
    assert.equal(state.retro.connectionActorKey, '0:2024730');
    assert.equal(state.retro.position.mapId, 7441);
    assert.equal(state.retro.position.cellId, 407);
    assert.equal(state.retro.position.source, 'retro_GM_confirmed_identity');
    assert.equal(state.character.inventory.stale, false);
    assert.equal(state.character.inventory.itemCount, 2);
    assert.equal(state.character.inventory.quantitiesByTemplateId['7435'], 365);
    assert.deepEqual(Array.from(state.character.inventory.uidsByTemplateId['8856']), [43]);

    const assets = new RetroMapAssetStore();
    assets.boot([mapDirectory]);
    const navigatorCalls = [];
    const api = createMapApi({
        gameId: 101, realm: 'world', pid: 80,
        vm: { instances: ['organizer-navigation-101-world-80'] },
        getState: () => state,
        mappings: () => mappings,
        assets,
        requestNavigator: async request => {
            navigatorCalls.push(request);
            return { phase: 'completed', result: { status: 'completed', mapId: request.mapId, destination: request.destination } };
        }
    });
    const mapStatus = await api.status();
    assert.equal(mapStatus.worldState.connectionPosition.actorId, 2024730);
    assert.equal(mapStatus.worldState.connectionPosition.cellId, 407);
    const movement = await api.move({ target: 408 });
    assert.equal(movement.result.status, 'completed');
    assert.equal(navigatorCalls[1].startCell, 407);
    assert.equal(navigatorCalls[1].actorId, 2024730);

    observe({
        header: 'As', type: 'A', action: 's', manager: 'Account', handler: 'onStats',
        message: 'AccountStatsMessage', fromType: 'server', xp: 1200, kamas: 50,
        statsPoints: 2, spellPoints: 3, life: 90, lifeMax: 100,
        characteristics: { strength: { base: 4, equipment: 1 } }
    });
    state = cache.world_state;
    assert.equal(state.character.stats.xp, 1200);
    assert.equal(state.character.stats.lifeMax, 100);
    assert.equal(state.character.stats.characteristics.strength.base, 4);
    assert.equal(state.character.inventory.kamas, 50);
    assert.equal(state.character.inventory.kamasStale, false);
    assert.ok(state.latestStateByRoute['Account.onStats']);

    observe({ manager: 'Items', handler: 'onQuantity', fromType: 'server', uid: 42, quantity: 364 });
    observe({ manager: 'Items', handler: 'onMovement', fromType: 'server', uid: 43, position: 6 });
    observe({ manager: 'Items', handler: 'onChange', fromType: 'server', items: [
        { uid: 43, templateId: 8856, quantity: 1, position: 6, stats: '7d#56##0d0+86' }
    ] });
    observe({ manager: 'Items', handler: 'onAdd', fromType: 'server', items: [
        { uid: 44, templateId: 7433, quantity: 171, position: -1, stats: '73#1##' }
    ] });
    observe({ manager: 'Items', handler: 'onRemove', fromType: 'server', uid: 42 });

    state = cache.world_state;
    assert.equal(state.character.inventory.itemCount, 2);
    assert.equal(state.character.inventory.itemsByUid['43'].position, 6);
    assert.equal(state.character.inventory.itemsByUid['43'].stats, '7d#56##0d0+86');
    assert.equal(state.character.inventory.quantitiesByTemplateId['7435'], undefined);
    assert.equal(state.character.inventory.quantitiesByTemplateId['7433'], 171);
    assert.equal(state.character.inventory.lastMutation.route, 'Items.onRemove');
    assert.equal(state.character.inventory.stale, false);
});

function createRetroNavigatorHarness() {
    const observers = [];
    const sent = [];
    const cache = {};
    let handleRequest;
    const context = {
        Buffer,
        Cache: { get(key, fallback) { return cache[key] ?? fallback; }, set(key, value) { cache[key] = value; } },
        Net: {
            mappings: () => mappings,
            client: { mappingStatus },
            any: callback => observers.push(callback),
            sendRaw: async value => { sent.push(value); }
        },
        Agent: { onRequest: callback => { handleRequest = callback; } },
        Electron: { available: true, evaluate: async () => { throw new Error('Movement should not use client post-processing'); } },
        setTimeout,
        clearTimeout,
        Date
    };
    const source = fs.readFileSync(path.join(__dirname, '../game-skills/retro-navigation-vm.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'retro-navigation-vm.js' });
    return {
        cache, sent, request: request => handleRequest(request),
        emit(raw, fromType) { observers[0]({ ...RetroPacket.UnpackPacket(raw, mappings), fromType }); }
    };
}

test('Retro navigator ignores another actor action and completes on this client acknowledgement', async () => {
    const harness = createRetroNavigatorHarness();
    const resultPromise = harness.request({
        operation: 'move', mapId: 4221, actorId: 7,
        startCell: 100, destination: 65, cells: [100, 65], path: 'abb'
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(harness.sent, ['GA001abb']);

    harness.emit('GA0;1;8;abKabb', 'server');
    assert.equal(harness.cache.retro_navigation.phase, 'waiting_server_action');
    harness.emit('GA0;1;7;abKabb', 'server');
    harness.emit('GKK0', 'client');

    const result = await resultPromise;
    assert.equal(result.result.status, 'completed');
    assert.equal(result.result.actorId, 7);
    assert.equal(result.position.cellId, 65);
});

test('Retro navigator completes cross-map movement only after the map-loaded packet', async () => {
    const harness = createRetroNavigatorHarness();
    const resultPromise = harness.request({
        operation: 'move', mapId: 4221, actorId: 7,
        startCell: 100, destination: 65, cells: [100, 65], path: 'abb', expectedMapId: 4224
    });
    await new Promise(resolve => setImmediate(resolve));
    harness.emit('GA0;1;7;abKabb', 'server');
    harness.emit('GKK0', 'client');
    assert.equal(harness.cache.retro_navigation.phase, 'waiting_map_transition');
    harness.emit('GA;2;7;4224', 'server');
    harness.emit('GDM|4224|20200101000000', 'server');
    assert.equal(harness.cache.retro_navigation.phase, 'waiting_map_loaded');
    harness.emit('GDK', 'server');

    const result = await resultPromise;
    assert.equal(result.result.status, 'map_changed');
    assert.equal(result.result.mapId, 4224);
});

test('Retro navigator waits briefly for a map transition arriving after the client acknowledgement', async () => {
    const harness = createRetroNavigatorHarness();
    const resultPromise = harness.request({
        operation: 'move', mapId: 4221, actorId: 7,
        startCell: 100, destination: 65, cells: [100, 65], path: 'abb'
    });
    await new Promise(resolve => setImmediate(resolve));
    harness.emit('GA0;1;7;abKabb', 'server');
    harness.emit('GKK0', 'client');
    assert.equal(harness.cache.retro_navigation.phase, 'waiting_map_transition');
    await new Promise(resolve => setTimeout(resolve, 50));
    harness.emit('GA;2;7;', 'server');
    harness.emit('GDM|4224|20200101000000', 'server');
    harness.emit('GDK', 'server');

    const result = await resultPromise;
    assert.equal(result.result.status, 'map_changed');
    assert.equal(result.result.mapId, 4224);
});

test('Retro navigator can wait for a directional exit when destination map ID is not known yet', async () => {
    const harness = createRetroNavigatorHarness();
    const resultPromise = harness.request({
        operation: 'move', mapId: 7425, actorId: 7, startCell: 100,
        destination: 65, cells: [100, 65], path: 'abb', waitForMapTransition: true
    });
    await new Promise(resolve => setImmediate(resolve));
    harness.emit('GA0;1;7;abKabb', 'server');
    harness.emit('GKK0', 'client');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(harness.cache.retro_navigation.phase, 'waiting_map_transition');
    assert.ok(harness.cache.retro_navigation.pending);
    harness.emit('GDM|7409|20200101000000', 'server');
    harness.emit('GDK', 'server');

    const result = await resultPromise;
    assert.equal(result.result.status, 'map_changed');
    assert.equal(result.result.mapId, 7409);
});
