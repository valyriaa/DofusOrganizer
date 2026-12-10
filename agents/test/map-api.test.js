'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bootMapAssets, getMapAssets } = require('../core/map-assets');
const { createMapApi } = require('../core/map-api');

function fixtureMap(id, neighbors = {}, exits = {}) {
    const cellsData = Array.from({ length: 560 }, (_, cellNumber) => ({
        cellNumber, mov: 1, mapChangeData: exits[cellNumber] || 0,
        nonWalkableDuringRP: false, nonWalkableDuringFight: false
    }));
    return { id, mapData: { cellsData, ...neighbors } };
}

test('Map API looks up map IDs on disk, batches movement sequences and delegates routes to the persistent navigator', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-map-api-'));
    process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, '10.json'), JSON.stringify(fixtureMap(10, { rightNeighbourId: 20 }, { 13: 1 })));
    fs.writeFileSync(path.join(root, '20.json'), JSON.stringify(fixtureMap(20, { leftNeighbourId: 10 }, { 546: 56 })));
    assert.equal(bootMapAssets([root]).ready, true);
    const assets = getMapAssets();
    assert.equal(assets.status().cachedMapCount, 0, 'boot selects the asset directory without reading map bodies');
    assert.equal(assets.load(10), assets.load(10), 'a parsed map is shared in the host cache');

    const state = {
        currentMapId: 10, mapIdSource: 'map_snapshot',
        connection: { sessionStartedAt: 100 },
        map: { mapId: 10, observedAt: 200, stale: false, snapshot: { stated_elements: [], interactive_elements: [] } },
        character: { idKey: '0:7', identity: { id: { low: 7, high: 0 } }, position: { mapId: 10, cellId: 100, stale: false, observedAt: 200 } },
        actorPositions: { '0:7': { cellId: 100 }, '0:8': { cellId: 101 } }
    };
    const mappings = {
        protocolStatus: { runtimeVersion: '6.0_test' },
        confirmedPacketTypes: {
            movement: { protocolVersion: '6.0_test', typeUrl: 'type.ankama.com/move', semanticType: 'MapMovementRequest',
                direction: 'client_to_server', fields: { cells: 'packed', map_id: 'map' },
                wireFields: [{ name: 'map', type: 'int64' }, { name: 'careful', type: 'bool', observed: true, observedDefault: false }] },
            change: { protocolVersion: '6.0_test', typeUrl: 'type.ankama.com/change', semanticType: 'MapChangeRequest',
                direction: 'client_to_server', role: 'map_transition', fields: { map_id: 'destination' } }
        }
    };
    const calls = [];
    const vm = { instances: ['organizer-navigation-1-world-77'] };
    const api = createMapApi({
        gameId: 1, realm: 'world', pid: 77, vm,
        getState: () => state,
        mappings: () => mappings,
        requestNavigator: async request => {
            calls.push(request);
            if (request.operation === 'move_path') {
                const observedAt = state.character.position.observedAt + 1;
                const cellId = request.cells[request.cells.length - 1];
                state.character.position = { mapId: request.mapId, cellId, stale: false, observedAt };
                state.actorPositions['0:7'] = { cellId };
                state.latestMovementRequest = { mapId: request.mapId, observedAt: observedAt - 1 };
                return { phase: 'completed', currentMapId: request.mapId, position: { cellId } };
            }
            return { phase: 'completed' };
        }
    });

    const route = api.path({ target: 102 });
    assert.equal(route.status, 'candidate');
    assert.equal(route.cells[0], 100);
    assert.ok(!route.cells.includes(101), 'the current actor table blocks occupied cells');
    const moved = await api.move({ target: 102 });
    assert.equal(moved.phase, 'completed');
    assert.equal(calls[0].operation, 'configure');
    assert.equal(calls[0].protocol.movementType, 'type.ankama.com/move');
    assert.equal(calls[0].protocol.movementCautiousField, 'careful');
    assert.equal(calls[1].operation, 'move_path');
    assert.equal(calls[1].mapId, 10);
    assert.equal(calls[1].waitForCompletion, true);

    calls.length = 0;
    const batch = await api.move({ random: true, count: 3 });
    const batchPaths = calls.filter(call => call.operation === 'move_path');
    assert.equal(batch.movesCompleted, 3);
    assert.equal(calls.filter(call => call.operation === 'configure').length, 1, 'configure once for the whole batch');
    assert.equal(batchPaths.length, 3);
    assert.equal(batchPaths[0].cells[0], 102);
    assert.equal(batchPaths[0].waitForCompletion, true);
    for (let index = 1; index < batchPaths.length; index++) {
        assert.equal(batchPaths[index].cells[0], batchPaths[index - 1].cells.at(-1), 'replan from each confirmed destination');
    }

    calls.length = 0;
    const targetedBatch = await api.move({ targets: [103, 104] });
    assert.equal(targetedBatch.movesCompleted, 2);
    assert.deepEqual(calls.filter(call => call.operation === 'move_path').map(call => call.cells[call.cells.length - 1]), [103, 104]);

    state.mapIdSource = 'client_outgoing_movement_request';
    state.currentMapIdObservedAt = 300;
    state.character.position = { mapId: 10, cellId: 102, stale: false, observedAt: 400 };
    state.latestMovementRequest = { mapId: 10, observedAt: 350 };
    assert.equal(api.path({ target: 103 }).start, 102, 'confirmed same-map movement remains a valid fresh start');

    calls.length = 0;
    const changed = await api.changeMap({ mapId: 20 });
    assert.equal(changed.phase, 'completed');
    assert.equal(calls[1].operation, 'start');
    assert.equal(calls[1].steps[0].to, 20);
    assert.equal(calls[1].waitForCompletion, true, 'finite map routes await the final arrival');

    calls.length = 0;
    const directions = await api.changeMap({ directions: ['right', 'left'] });
    assert.equal(directions.phase, 'completed');
    assert.deepEqual(calls[1].steps.map(step => step.to), [20, 10]);

    calls.length = 0;
    const mapIds = await api.changeMap({ mapIds: [20, 10] });
    assert.equal(mapIds.phase, 'completed');
    assert.deepEqual(calls[1].steps.map(step => step.to), [20, 10]);
    assert.equal(api.assets().cachedMapCount, 2, 'route planning loads only the maps it requested');
});

test('Map API refuses to send without a confirmed runtime movement mapping', async () => {
    const api = createMapApi({
        gameId: 1, realm: 'world', pid: 78,
        vm: { instances: ['organizer-navigation-1-world-78'] },
        getState: () => ({ currentMapId: 10, mapIdSource: 'map_snapshot', connection: { sessionStartedAt: 100 },
            map: { mapId: 10, observedAt: 200, stale: false, snapshot: {} },
            character: { idKey: '0:7', identity: { id: { low: 7, high: 0 } }, position: { mapId: 10, cellId: 100, stale: false, observedAt: 200 } }, actorPositions: {} }),
        mappings: () => ({ protocolStatus: { runtimeVersion: '6.0_test' }, confirmedPacketTypes: {} }),
        requestNavigator: async () => { throw new Error('should not reach navigator'); }
    });
    await assert.rejects(api.move({ target: 101 }), /open a recording session/);
});
