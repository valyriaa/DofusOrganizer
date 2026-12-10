'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { encodeBits } = require('../diagnostics/il2cpp-map/legacy-prepare-right-maps');

test('right-map traversal plans around blockers and waits for movement acknowledgement', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'diagnostics', 'il2cpp-map', 'legacy-travel-right.js'), 'utf8');
    const sent = [], timers = [];
    let observer, request;
    const sandbox = {
        Cache: { set() {} },
        Agent: { onRequest(handler) { request = handler; } },
        Net: {
            any(handler) { observer = handler; },
            unwrap(payload) {
                const type = Object.keys(payload)[0], data = payload[type];
                return { type, asObject: () => data };
            },
            async sendPacket(packet) { sent.push({ type: packet.type, data: packet.asObject() }); },
        },
        setTimeout(fn) { timers.push(fn); },
        setInterval() {},
        Buffer,
    };
    vm.runInNewContext(source, sandbox);
    const transition = Array(560).fill('0');
    transition[377] = '1';
    const maps = [{ id: 10, rightNeighbor: 20, movementBits: encodeBits(Array(560).fill(1)),
                    transitionBits: encodeBits(transition.map(value => value === '1')), rightExits: [377] }];
    await request({ operation: 'start', actorLow: 1, actorHigh: 0, maps,
                    movementType: 'type.ankama.com/move', changeType: 'type.ankama.com/change',
                    mapInfoType: 'type.ankama.com/info', movementFinishedType: 'type.ankama.com/done',
                    statedCellField: 'cell' });
    assert.equal(sent.length, 1);
    function snapshot(mapId, cell) {
        return { from: 'target', mappedType: 'MapComplementaryInformationEvent', type: 'snapshot',
                 asMappedObject: () => ({ map_id: { low: mapId, high: 0 }, actors: [
                     { actor_id: { low: 1, high: 0 }, disposition: { cell_id: cell, direction: 0 } },
                     { actor_id: { low: 2, high: 0 }, disposition: { cell_id: 365 } },
                 ], stated_elements: [] }) };
    }
    observer(snapshot(10, 364));
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    let state = await request({ operation: 'status' });
    assert.equal(state.phase, 'moving');
    assert.ok(!state.pending.cells.includes(365));
    assert.equal(sent[1].type, 'type.ankama.com/move');
    observer({ from: 'target', mappedType: 'MapMovementEvent', type: 'movement',
               asMappedObject: () => ({ character_id: { low: 1, high: 0 }, cells: state.pending.cells }) });
    assert.equal((await request({ operation: 'status' })).phase, 'waiting_animation');
    assert.equal(sent.length, 2);
    observer({ from: 'client', type: 'type.ankama.com/done' });
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent[2].type, 'type.ankama.com/change');
    assert.equal(sent[2].data.fwat, 20);
    observer(snapshot(20, 364));
    state = await request({ operation: 'status' });
    assert.equal(state.phase, 'done');
    assert.equal(state.snapshot.mapId, 20);
});
