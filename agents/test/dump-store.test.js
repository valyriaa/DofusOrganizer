'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDumpStore } = require('../recordings/dump-store');

function fixture() {
    const client = new EventEmitter();
    Object.assign(client, { type: 'world', server: 'test', isAlive: true });
    const vm = new EventEmitter();
    Object.assign(vm, { hash: 'vm', process: { pid: 42 }, client });
    return { vm, client, container: { gameMappings: { handlers: { 'Chat.onMessage': { message: 'ChatMessageMessage' } } } } };
}

test('records complete packets and queries chat live without stopping the session', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const session = await store.start({ sessionId: 'fight-1', scriptId: 'recorder', gameId: 101, vm, container });
    t.after(() => store.closeAll());
    const text = 'hello from me';
    client.emit('packet', { header: 'cM', type: 'c', manager: 'Chat', handler: 'onMessage', message: text, mappedType: text, fromType: 'client', raw: 'cM|' + text });
    client.emit('packet', { header: 'GA', type: 'G', manager: 'Game', handler: 'onAction', fromType: 'server', cells: Array.from({ length: 200 }, (_, i) => i), raw: 'raw-in' });
    const result = await store.query('fight-1', { contains: text, direction: 'out', limit: 10 });
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].payload.message, text);
    assert.equal(result.entries[0].messageType, 'ChatMessageMessage');
    assert.equal(result.entries[0].raw.data, 'cM|' + text);
    assert.equal((await store.query('fight-1', { type: 'ChatMessageMessage', direction: 'out' })).entries.length, 1);
    assert.equal(session.meta.status, 'recording');
    const incoming = await store.query('fight-1', { direction: 'in', type: 'GA' });
    assert.equal(incoming.entries[0].payload.cells.length, 200);
    client.emit('packet-dump', { raw: Buffer.from([0, 255]), from: 'target', decodeError: 'bad protobuf' });
    const latest = await store.query('fight-1', { limit: 2 });
    assert.equal(latest.entries[0].raw.data, 'AP8=');
    assert.match(latest.entries[0].captureErrors[0], /bad protobuf/);
    assert.equal(latest.nextCursor, latest.entries[1].seq);
    const previous = await store.query('fight-1', { limit: 2, cursor: latest.nextCursor });
    assert.equal(previous.entries[0].payload.message, text);
    const first = await store.query('fight-1', { order: 'oldest', limit: 1 });
    const next = await store.query('fight-1', { order: 'oldest', limit: 1, cursor: first.nextCursor });
    assert.equal(first.entries[0].seq, 1);
    assert.equal(next.entries[0].seq, 2);
    const file = path.join(root, 'fight-1', 'dumps.json');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).length, 3);
    await session.close('stopped');
    const reopened = createDumpStore(root);
    assert.equal((await reopened.query('fight-1', { contains: text })).entries[0].payload.message, text);
    assert.equal((await reopened.list())[0].status, 'stopped');
});

test('snapshots remain queryable while further packets are being appended', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const session = await store.start({ sessionId: 'live', scriptId: 'recorder', gameId: 1, vm, container });
    t.after(() => store.closeAll());
    for (let i = 0; i < 20; i++) client.emit('packet', { type: 'sample', from: 'client', raw: Buffer.from([i]), value: i });
    const first = store.query('live', { limit: 5 });
    for (let i = 20; i < 60; i++) client.emit('packet', { type: 'sample', from: 'target', raw: Buffer.from([i]), value: i });
    assert.ok((await first).entries.length > 0);
    const all = await store.query('live', { order: 'oldest', limit: 100 });
    assert.equal(all.entries.length, 60);
    assert.equal(all.entries[0].seq, 1);
    assert.equal(all.entries[59].seq, 60);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'live', 'dumps.json'), 'utf8')).length, 60);
    await session.close('stopped');
});

test('Unity dumps retain raw bytes and complete raw/mapped decoded objects', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const session = await store.start({ sessionId: 'unity', scriptId: 'recorder', gameId: 1, vm, container });
    t.after(() => store.closeAll());
    const shared = { id: 7 };
    client.emit('packet', {
        type: 'type.ankama.com/abc', mappedType: 'MapMovementEvent', from: 'target', raw: Buffer.from([1, 2, 3]),
        asObject: () => ({ raw_field: 123n, first: shared, second: shared }),
        asMappedObject: () => ({ cells: Array.from({ length: 300 }, (_, i) => i), character_id: 123n })
    });
    const entry = (await store.query('unity', { type: 'MapMovementEvent' })).entries[0];
    assert.equal(entry.raw.data, 'AQID');
    assert.equal(entry.raw.encoding, 'base64');
    assert.equal(entry.payload.raw_field, '123');
    assert.equal(entry.payload.second.id, 7);
    assert.equal(entry.mappedPayload.cells.length, 300);
    client.emit('packet', {
        type: 'type.ankama.com/chat', mappedType: 'ChatChannelMessageRequest', from: 'client', raw: Buffer.from([4]),
        asObject: () => ({ obfuscated_message: 'hello from me' }),
        asMappedObject: () => ({ content: 'hello from me', channel: 0 })
    });
    const chat = await store.query('unity', { direction: 'out', contains: 'hello from me' });
    assert.equal(chat.entries[0].mappedPayload.content, 'hello from me');
    await session.close('stopped');
});

test('recording sessions include timestamped VM startup pre-roll and deduplicate live overlap', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-preroll-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const startupPacket = {
        type: 'type.ankama.com/jns', mappedType: 'CharacterListWithRemodelingEvent', from: 'target',
        raw: Buffer.from([1, 2, 3]),
        asObject: () => ({ fvzd: [{ gcaw: 42 }] }),
        asMappedObject: () => ({ characters: [{ actor_id: 42 }] })
    };
    const session = await store.start({
        sessionId: 'startup-preroll', scriptId: 'recorder', gameId: 1, vm, container,
        packetHistory: [{ packet: startupPacket, observedAt: 1234 }], packetHistoryDropped: 2
    });
    t.after(() => store.closeAll());

    assert.equal(session.preRollPacketCount, 1);
    assert.equal(session.preRollDropped, 2);
    client.emit('packet', startupPacket);
    client.emit('packet', { type: 'later', from: 'target', raw: Buffer.from([4]) });

    const packets = await store.query('startup-preroll', { order: 'oldest', limit: 10 });
    assert.equal(packets.entries.length, 2);
    assert.equal(packets.entries[0].timestamp, 1234);
    assert.equal(packets.entries[0].mappedType, 'CharacterListWithRemodelingEvent');
    assert.equal(packets.entries[1].type, 'later');
    assert.equal(packets.entries[0].seq, 1);
    assert.equal(packets.entries[1].seq, 2);
    await session.close('stopped');
});

test('script stop closes the dump and a corrupt file reports an error', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const session = await store.start({ sessionId: 'stopped', scriptId: 'recorder', gameId: 101, vm, container });
    client.emit('packet', { type: 'first', fromType: 'server' });
    vm.emit('vm-stopped', { id: 'recorder' });
    await session.closePromise;
    client.emit('packet', { type: 'later', fromType: 'server' });
    assert.equal((await store.query('stopped')).entries.length, 1);
    assert.equal(session.meta.status, 'stopped');
    fs.writeFileSync(path.join(root, 'stopped', 'dumps.json'), '[{"broken":]');
    await assert.rejects(store.query('stopped'), /expected|Parser|JSON/i);
    fs.writeFileSync(path.join(root, 'stopped', 'dumps.json'), '[{"seq":1}X');
    await assert.rejects(store.query('stopped'), /missing closing bracket/i);
});

test('concurrent starts cannot attach two dumps to the same VM script', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, container } = fixture();
    const results = await Promise.allSettled([
        store.start({ sessionId: 'first', scriptId: 'recorder', gameId: 101, vm, container }),
        store.start({ sessionId: 'second', scriptId: 'recorder', gameId: 101, vm, container })
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    await results.find(result => result.status === 'fulfilled').value.close('stopped');
});

test('serialization failures retain available raw bytes and report the error', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dumps-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = createDumpStore(root);
    const { vm, client, container } = fixture();
    const session = await store.start({ sessionId: 'bad-payload', scriptId: 'recorder', gameId: 1, vm, container });
    client.emit('packet', {
        from: 'target', raw: Buffer.from([5, 6]),
        asObject: () => ({ value: { toJSON() { throw new Error('cannot serialize'); } } })
    });
    const packet = (await store.query('bad-payload')).entries[0];
    assert.equal(packet.raw.data, 'BQY=');
    assert.equal(packet.direction, 'in');
    assert.match(packet.captureErrors[0], /cannot serialize/);
    await session.close('stopped');
});
