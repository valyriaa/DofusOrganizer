'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createHarness() {
    const observers = [], cache = {};
    const context = {
        Buffer, ArrayBuffer,
        Map: { exitCells: () => ({ status: 'loaded', candidates: [] }) },
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world', server: 'allisteria' }),
            mappings: () => ({}), client: {}, any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 101, ACCOUNT_ID: 0, pid: 80 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    return {
        cache,
        emit(packet) { observers[0]({ fromType: 'server', ...packet }); }
    };
}

test('Retro inventory snapshot remains current through item and kamas mutations', () => {
    const harness = createHarness();
    harness.emit({
        manager: 'Account', handler: 'onCharacterSelected', id: 1, name: 'Inventory Test', level: 1,
        items: [
            { uid: 42, templateId: 7435, quantity: 365, position: -1, stats: '70#1##' },
            { uid: 43, templateId: 8856, quantity: 1, position: -1, stats: '7d#55##0d0+85' }
        ]
    });
    let inventory = harness.cache.world_state.character.inventory;
    assert.equal(harness.cache.world_state.observer.build, 6);
    assert.equal(inventory.stale, false);
    assert.equal(inventory.kamasStale, true);
    assert.equal(inventory.quantitiesByTemplateId['7435'], 365);
    assert.deepEqual(Array.from(inventory.uidsByTemplateId['8856']), [43]);

    harness.emit({ manager: 'Account', handler: 'onStats', kamas: 50 });
    harness.emit({ manager: 'Items', handler: 'onQuantity', uid: 42, quantity: 364 });
    harness.emit({ manager: 'Items', handler: 'onMovement', uid: 43, position: 6 });
    harness.emit({ manager: 'Items', handler: 'onChange', items: [
        { uid: 43, templateId: 8856, quantity: 1, position: 6, stats: '7d#56##0d0+86' }
    ] });
    harness.emit({ manager: 'Items', handler: 'onAdd', items: [
        { uid: 44, templateId: 7433, quantity: 171, position: -1, stats: '73#1##' }
    ] });
    harness.emit({ manager: 'Items', handler: 'onRemove', uid: 42 });

    inventory = harness.cache.world_state.character.inventory;
    assert.equal(inventory.kamas, 50);
    assert.equal(inventory.kamasStale, false);
    assert.equal(inventory.itemCount, 2);
    assert.equal(inventory.itemsByUid['43'].position, 6);
    assert.equal(inventory.itemsByUid['43'].stats, '7d#56##0d0+86');
    assert.equal(inventory.quantitiesByTemplateId['7435'], undefined);
    assert.equal(inventory.quantitiesByTemplateId['7433'], 171);
    assert.equal(inventory.lastMutation.route, 'Items.onRemove');
    assert.equal(inventory.stale, false);
});

test('Retro observer attaches the current/max pod values from each Items.onWeight update to world stats', () => {
    const harness = createHarness();
    assert.equal(harness.cache.world_state.character.inventoryWeightStale, true);
    harness.emit({
        manager: 'Account', handler: 'onCharacterSelected', id: 1, name: 'Weight Test', level: 1,
        items: []
    });
    assert.equal(harness.cache.world_state.character.inventoryWeightStale, true);

    harness.emit({
        manager: 'Items', handler: 'onWeight', message: 'WeightMessage',
        current: 8550, max: 12561, currentValue: 8550, maxValue: 12561,
        reportedValues: [8550, 650, 12561, 6100], raw: 'Ow8550|650|12561|6100'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(harness.cache.world_state.character.inventoryWeight)), {
        current: 8550, max: 12561,
        currentValue: 8550, maxValue: 12561,
        reportedValues: [8550, 650, 12561, 6100], raw: 'Ow8550|650|12561|6100'
    });
    assert.equal(harness.cache.world_state.character.inventoryWeightStale, false);
    const firstObservedAt = harness.cache.world_state.character.inventoryWeightObservedAt;

    harness.emit({
        manager: 'Items', handler: 'onWeight', message: 'WeightMessage',
        current: 8560, max: 12671, currentValue: 8560, maxValue: 12671,
        reportedValues: [8560, 650, 12671, 6100], raw: 'Ow8560|650|12671|6100'
    });
    assert.equal(harness.cache.world_state.character.inventoryWeight.current, 8560);
    assert.equal(harness.cache.world_state.character.inventoryWeight.max, 12671);
    assert.ok(harness.cache.world_state.character.inventoryWeightObservedAt >= firstObservedAt);

    harness.emit({
        manager: 'Items', handler: 'onWeight', message: 'WeightMessage',
        current: 8560, max: null, currentValue: 8560, maxValue: null,
        reportedValues: [8560, 650, null, 6100], raw: 'Ow8560|650||6100'
    });
    assert.equal(harness.cache.world_state.character.inventoryWeight.max, null);
    assert.equal(harness.cache.world_state.character.inventoryWeightStale, true);

    harness.emit({ type: 'disconnected' });
    assert.equal(harness.cache.world_state.character.inventoryWeightStale, true);
});

test('Retro inventory becomes stale instead of guessing unknown mutations', () => {
    const harness = createHarness();
    harness.emit({ manager: 'Account', handler: 'onCharacterSelected', id: 1, name: 'Inventory Test', items: [] });
    harness.emit({ manager: 'Items', handler: 'onQuantity', uid: 999, quantity: 2 });
    assert.equal(harness.cache.world_state.character.inventory.stale, true);

    harness.emit({ manager: 'Account', handler: 'onCharacterSelected', id: 1, name: 'Inventory Test', items: [] });
    harness.emit({ manager: 'Account', handler: 'onStats', kamas: 50 });
    harness.emit({ manager: 'Items', handler: 'onAdd', items: [{ kind: 'G', raw: '75' }] });
    assert.equal(harness.cache.world_state.character.inventory.kamas, 50);
    assert.equal(harness.cache.world_state.character.inventory.kamasStale, true);
});

test('Retro observer decodes generic item mutation segments after smithmagic', () => {
    const harness = createHarness();
    const oldBeltUid = parseInt('f306bb6', 16);
    const runeUid = parseInt('f306bb7', 16);
    const newBeltUid = parseInt('f54bb92', 16);
    const resultStats = '7d#e2##0d0+226,7c#4##0d0+4,73#6##0d0+6';

    harness.emit({
        manager: 'Account', handler: 'onCharacterSelected',
        segments: ['1614889', 'Inventory Test', '61', '10', '0', '100', '5f5f5f', 'ffffff', '5b045b', [
            'f306bb6~2298~1~~7d#c4##0d0+196,7c#4##0d0+4,73#6##0d0+6',
            'f306bb7~612~11b~~7d#1e##'
        ], '0']
    });
    harness.emit({ manager: 'Items', handler: 'onRemove', payload: String(oldBeltUid), segments: [String(oldBeltUid)] });
    harness.emit({ manager: 'Items', handler: 'onQuantity', payload: `${runeUid}|282`, segments: [String(runeUid), '282'] });
    const newBelt = `f54bb92~2298~1~~${resultStats}`;
    harness.emit({ manager: 'Items', handler: 'onAdd', payload: `O${newBelt};`, segments: [[`O${newBelt}`, '']] });

    const inventory = harness.cache.world_state.character.inventory;
    assert.equal(inventory.stale, false);
    assert.equal(inventory.itemCount, 2);
    assert.equal(inventory.items.some(item => item.uid === oldBeltUid), false);
    assert.equal(inventory.items.find(item => item.uid === runeUid).quantity, 282);
    assert.equal(inventory.items.find(item => item.uid === newBeltUid).templateId, 8856);
    assert.equal(inventory.items.find(item => item.uid === newBeltUid).stats, resultStats);
    const beltUids = inventory.uidsByTemplateId['8856'];
    assert.equal(beltUids.length, 1);
    assert.equal(beltUids[0], newBeltUid);
});
