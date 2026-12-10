'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { inspectPacketEvidence } = require('../recordings/packet-evidence');

const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/recorder.js'), 'utf8');

function start(options = {}, saved, gameId = 1) {
    let time = 100000;
    let handler;
    let cleanup;
    const cache = new Map(saved ? [['recorder', saved]] : []);
    const logs = [];
    const context = vm.createContext({
        RECORDER_OPTIONS: options,
        Environment: { GAME_ID: gameId },
        Net: { getStore: () => ({ type: 'world' }), any: fn => { handler = fn; } },
        Cache: { get: key => cache.get(key) ?? null, set: (key, value) => cache.set(key, value) },
        Debug: { info: message => logs.push(message), warn: message => logs.push(message) },
        setInterval: fn => { cleanup = fn; }, Buffer,
        Date: class extends Date { static now() { return time; } }
    });
    new vm.Script(source).runInContext(context);
    return { cache, logs, packet: packet => handler(packet), at: value => { time = value; }, cleanup: () => cleanup() };
}

test('recorder aggregates Unity directions and captures explicitly watched values', () => {
    const rec = start({ sessionId: 'fight', watch: [{ type: 'MoveEvent', source: 'mapped', path: ['cell_id'] }] });
    const packet = {
        type: 'type.ankama.com/abc', mappedType: 'MoveEvent', from: 'target',
        asObject: () => ({ f1: 4, f2: 'private-content' }),
        asMappedObject: () => ({ cell_id: 4, content: 'private-content' })
    };
    rec.packet(packet);
    rec.at(101000);
    rec.packet(packet);
    const data = rec.cache.get('recorder');
    assert.equal(data.seenPackets, 2);
    assert.equal(data.windows.length, 1);
    const kind = data.windows[0].kinds[0];
    assert.equal(kind.count, 2);
    assert.equal(kind.direction, 'target');
    assert.equal(kind.firstAt, 100000);
    assert.equal(kind.lastAt, 101000);
    assert.equal(kind.values[0].value, 4);
    assert.ok(kind.rawFields.some(field => field.path === 'f1' && field.kind === 'number'));
    assert.ok(kind.mappedFields.some(field => field.path === 'cell_id'));
    assert.ok(!JSON.stringify(data).includes('private-content'));
});

test('movement evidence captures request and event field values and changes without a packet dump', () => {
    const rec = start({ sessionId: 'movement' });
    const request = cells => ({
        type: 'type.ankama.com/req', mappedType: 'MapMovementRequest', from: 'client',
        asObject: () => ({ a: cells, b: '1234' }),
        asMappedObject: () => ({ cells, map_id: '1234' })
    });
    const event = {
        type: 'type.ankama.com/evt', mappedType: 'MapMovementEvent', from: 'target',
        asObject: () => ({ c: [10, 20], d: { low: 42, high: 0, unsigned: false }, e: 2 }),
        asMappedObject: () => ({ cells: [10, 20], character_id: { low: 42, high: 0, unsigned: false }, direction: 2 })
    };
    rec.packet(request([10, 20]));
    rec.at(100053);
    rec.packet(event);
    rec.at(101000);
    rec.packet(request([20, 30]));
    const state = rec.cache.get('recorder');
    const evidence = inspectPacketEvidence(state);
    const sent = evidence.entries.find(entry => entry.mappedType === 'MapMovementRequest');
    const received = evidence.entries.find(entry => entry.mappedType === 'MapMovementEvent');
    assert.equal(received.firstAt - sent.firstAt, 53);
    assert.equal(sent.direction, 'client');
    assert.equal(received.direction, 'target');
    const cells = sent.valueEvidence.find(field => field.source === 'mapped' && field.path.join('.') === 'cells');
    assert.deepEqual([...cells.first.value], [10, 20]);
    assert.deepEqual([...cells.last.value], [20, 30]);
    assert.equal(cells.samples.length, 2);
    assert.equal(received.valueEvidence.find(field => field.source === 'mapped' && field.path[0] === 'direction').first.value, 2);
    assert.equal(received.valueEvidence.find(field => field.source === 'mapped' && field.path[0] === 'character_id').first.value.low, 42);
    assert.ok(sent.fieldCandidates.some(candidate => candidate.raw_path[0] === 'a' && candidate.mapped_path[0] === 'cells' && candidate.status === 'hypothesis'));
    assert.ok(sent.fieldCandidates.some(candidate => candidate.raw_path[0] === 'b' && candidate.mapped_path[0] === 'map_id'));
    assert.equal(Object.hasOwn(sent, 'packet'), false);
    assert.equal(inspectPacketEvidence(state, { type: 'MapMovementEvent' }).total, 1);
});

test('value sampling is bounded, can be disabled, and explicit watches preserve selected text and bytes', () => {
    const rec = start({ sessionId: 'test', watch: [
        { type: 'test', source: 'raw', path: ['label'] },
        { type: 'test', source: 'raw', path: ['bytes'] }
    ] });
    for (let i = 0; i < 7; i++) {
        rec.at(100000 + i);
        rec.packet({ type: 'test', fromType: 'client', label: `value-${i}`, bytes: Buffer.from([1, i]), number: i });
    }
    const entry = rec.cache.get('recorder').windows[0].kinds[0];
    const numeric = entry.valueEvidence.find(field => field.path[0] === 'number');
    assert.equal(numeric.samples.length, 4);
    assert.equal(numeric.droppedSamples, 3);
    assert.equal(numeric.last.value, 6);
    const label = entry.valueEvidence.find(field => field.path[0] === 'label');
    assert.equal(label.samples.length, 4);
    assert.equal(label.last.value, 'value-6');
    const bytes = entry.values.find(field => field.path === 'bytes').value;
    assert.equal(bytes.encoding, 'hex');
    assert.equal(bytes.value, '0106');
    rec.at(106000);
    rec.packet({ type: 'test', fromType: 'client', label: 'later', bytes: Buffer.from([1, 7]), number: 7 });
    const later = rec.cache.get('recorder').windows[1].kinds[0];
    assert.notEqual(entry.valueEvidence.find(field => field.path[0] === 'label').path, later.valueEvidence.find(field => field.path[0] === 'label').path);
    const disabled = start({ sessionId: 'disabled', captureValues: false });
    disabled.packet({ type: 'test', fromType: 'server', number: 7 });
    assert.equal(disabled.cache.get('recorder').windows[0].kinds[0].valueEvidence, undefined);
});

test('samples bounded nested actor information and reports omitted array elements', () => {
    const rec = start({ sessionId: 'actors' });
    rec.packet({
        type: 'type.ankama.com/map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asObject: () => ({ a: [{ id: 10, cell: 1 }, { id: 11, cell: 2 }, { id: 12, cell: 3 }, { id: 13, cell: 4 }] }),
        asMappedObject: () => ({ actors: [{ id: 10, cell: 1 }, { id: 11, cell: 2 }, { id: 12, cell: 3 }, { id: 13, cell: 4 }] })
    });
    const entry = rec.cache.get('recorder').windows[0].kinds[0];
    assert.ok(entry.valueEvidence.some(field => field.source === 'mapped' && field.path.join('.') === 'actors.0.cell' && field.first.value === 1));
    assert.ok(!entry.valueEvidence.some(field => field.path.join('.') === 'actors.3.cell'));
    assert.ok(entry.droppedArrayItems >= 1);
});

test('Retro chat content is not retained as a type, and old windows expire or roll off', () => {
    const rec = start({ sessionId: 'retro', windowMs: 1000, maxWindows: 2, historyMs: 10000 }, null, 101);
    const chat = { header: 'cM', type: 'c', manager: 'Chat', handler: 'onMessage', fromType: 'server', mappedType: 'private-chat', message: 'private-chat', channel: 'x' };
    rec.packet(chat);
    rec.at(101000);
    rec.packet(chat);
    rec.at(102000);
    rec.packet(chat);
    const data = rec.cache.get('recorder');
    assert.equal(data.windows.length, 2);
    assert.equal(data.droppedWindows, 1);
    assert.equal(data.windows[0].kinds[0].handler, 'Chat.onMessage');
    assert.ok(!JSON.stringify(data).includes('private-chat'));
    rec.at(120000);
    rec.cleanup();
    assert.equal(data.windows.length, 0);
    assert.equal(data.droppedWindows, 3);
});

test('same-session restart keeps summaries; failures do not stop the observer', () => {
    const first = start({ sessionId: 'fight' });
    first.packet({ type: 'obf', from: 'client', asObject: () => ({}), asMappedObject: () => ({}) });
    const saved = first.cache.get('recorder');
    const resumed = start({ sessionId: 'fight' }, saved);
    resumed.packet({ asObject() { throw new Error('decode failure'); } });
    assert.equal(resumed.cache.get('recorder').seenPackets, 1);
    assert.equal(resumed.cache.get('recorder').errors, 1);
    resumed.packet({ type: 'obf', from: 'client', asObject: () => ({}), asMappedObject: () => ({}) });
    assert.equal(resumed.cache.get('recorder').seenPackets, 2);
    const fresh = start({ sessionId: 'new' }, saved);
    assert.equal(fresh.cache.get('recorder').seenPackets, 0);
});
