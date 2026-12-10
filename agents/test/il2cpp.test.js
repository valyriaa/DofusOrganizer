'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const createIl2cpp = require('../../core/il2cpp');

test('IL2CPP requests validate inputs, preserve errors and hold a script reference', async () => {
    let resolve;
    let received;
    const controller = { alive: true, queue: 0 };
    let collections = 0;
    const bridge = createIl2cpp({ il2cppQuery: query => { received = query; return new Promise(r => { resolve = r; }); } }, () => {}, controller, () => collections++);
    const result = bridge.api.methods({ assembly: 'Game.dll', namespace: '', name: 'Widget', limit: 4 });
    assert.equal(controller.queue, 1);
    await Promise.resolve();
    assert.deepEqual(received, { operation: 'methods', assembly: 'Game.dll', namespace: '', name: 'Widget', offset: 0, limit: 4 });
    resolve({ items: [{ name: 'Run', parameters: ['System.Int64'] }], total: 1, nextOffset: null });
    assert.equal((await result).items[0].parameters[0], 'System.Int64');
    assert.equal(controller.queue, 0);
    assert.equal(collections, 1);
    await assert.rejects(bridge.api.methods({ name: 'Widget' }), /assembly and class name/);
    await assert.rejects(bridge.api.classes({ limit: 501 }), /between 1 and 500/);
    await assert.rejects(bridge.api.classes({ name: 'bad\0name' }), /without NUL/);
    await assert.rejects(bridge.api.classes({ unknown: true }), /Unknown IL2CPP option/);
    assert.equal(controller.queue, 0);
});

test('stopping cancels pending IL2CPP requests and ignores late replies', async () => {
    let resolve;
    const controller = { alive: true, queue: 0 };
    const bridge = createIl2cpp({ il2cppQuery: () => new Promise(r => { resolve = r; }) }, () => {}, controller, () => {});
    const pending = bridge.api.status();
    await Promise.resolve();
    controller.alive = false;
    bridge.dispose();
    await assert.rejects(pending, { code: 'IL2CPP_REQUEST_CANCELLED' });
    assert.equal(controller.queue, 0);
    resolve({ available: true });
    await Promise.resolve();
    assert.equal(controller.queue, 0);
});

test('native bridge error codes are preserved', async () => {
    const error = Object.assign(new Error('not ready'), { code: 'IL2CPP_NOT_READY' });
    const bridge = createIl2cpp({ il2cppQuery: () => Promise.reject(error) }, () => {}, { alive: true, queue: 0 }, () => {});
    await assert.rejects(bridge.api.status(), { code: 'IL2CPP_NOT_READY', message: 'not ready' });
    const unavailable = createIl2cpp({}, () => {}, { alive: true, queue: 0 }, () => {});
    await assert.rejects(unavailable.api.status(), { code: 'IL2CPP_BRIDGE_UNAVAILABLE' });
});

test('Unity version API calls the unityVersion bridge operation', async () => {
    let received;
    const bridge = createIl2cpp({ il2cppQuery: async query => {
        received = query;
        return { version: '6000.3.16f1' };
    } }, () => {}, { alive: true, queue: 0 }, () => {});
    assert.deepEqual(await bridge.api.unityVersion(), { version: '6000.3.16f1' });
    assert.deepEqual(received, { operation: 'unityVersion', offset: 0, limit: 100 });
    bridge.dispose();
});

test('class relationship and enum requests use exact class identities', async () => {
    const requests = [];
    const bridge = createIl2cpp({ il2cppQuery: async query => { requests.push(query); return { items: [] }; } }, () => {}, { alive: true, queue: 0 }, () => {});
    const target = { assembly: 'Game.dll', namespace: '', name: 'Example' };
    await bridge.api.relationships(target);
    await bridge.api.enumValues({ ...target, offset: 2, limit: 4 });
    await bridge.api.staticField({ ...target, field: 'Constant' });
    assert.deepEqual(requests.map(query => query.operation), ['relationships', 'enumValues', 'staticField']);
    assert.equal(requests[0].namespace, '');
    assert.equal(requests[1].offset, 2);
    assert.equal(requests[2].filter, 'Constant');
    await assert.rejects(bridge.api.enumValues({ name: 'Example' }), /assembly and class name/);
    await assert.rejects(bridge.api.staticField({ ...target, field: '' }), /exact field name/);
    await assert.rejects(bridge.api.fields({ ...target, field: 'Constant' }), /only supported/);
});
