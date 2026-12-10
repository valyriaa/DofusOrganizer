'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFmApi } = require('../core/fm-api');
const { scriptIdFor } = require('../core/fm-controller');

test('FM API exposes only prep, strategy, and stats agent actions', async () => {
    const scriptId = scriptIdFor(101, 'world', 77);
    const vm = { instances: [scriptId] };
    const requests = [];
    const api = createFmApi({
        vm, gameId: 101, realm: 'world', pid: 77,
        getState: () => ({ connection: { connected: true, realm: 'world' } }),
        requestController: async request => { requests.push(request); return { status: 'queued', operation: request.operation }; }
    });

    assert.equal(api.game, 'dofus-retro');
    assert.deepEqual(Object.keys(api).sort(), ['game', 'getStats', 'runPrepForItem', 'runStrategyForItem', 'runTrainingForItems']);
    assert.equal(api.status, undefined);
    assert.equal(api.queryItems, undefined);
    assert.equal(api.BuyRunesBatch, undefined);
    assert.equal(api.WithdrawRunesFromBank, undefined);
    await api.runPrepForItem({ templateId: 8856, itemCount: 10 });
    await api.runStrategyForItem({ templateId: 8856, instanceIndex: 1, targetPercentOfMax: 100 });
    await api.runTrainingForItems({ templateId: 8856, itemCount: 3, sortByEffectId: '7d' });
    await api.getStats({ stage: 'prep' });
    assert.deepEqual(requests, [
        { operation: 'run_prep_for_item', templateId: 8856, itemCount: 10 },
        { operation: 'run_strategy_for_item', templateId: 8856, instanceIndex: 1, targetPercentOfMax: 100 },
        { operation: 'run_training_for_items', templateId: 8856, itemCount: 3, sortByEffectId: '7d' },
        { operation: 'get_stats', stage: 'prep' }
    ]);
});

test('FM API refuses calls without a connected Retro world and a running controller', async () => {
    const scriptId = scriptIdFor(101, 'world', 77);
    const vm = { instances: [] };
    let connected = true;
    const api = createFmApi({
        vm, gameId: 101, realm: 'world', pid: 77,
        getState: () => ({ connection: { connected, realm: 'world' } }),
        requestController: async () => assert.fail('request must not be dispatched')
    });
    await assert.rejects(api.runPrepForItem({ templateId: 8856 }), /FM controller is not running/);
    vm.instances.push(scriptId);
    connected = false;
    await assert.rejects(api.getStats(), /connected Retro world/);
});
