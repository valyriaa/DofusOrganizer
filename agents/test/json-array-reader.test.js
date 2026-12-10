'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { readPacketArray } = require('../recordings/json-array-reader');

async function readChunks(text, size) {
    const bytes = Buffer.from(text, 'utf8');
    const chunks = [];
    for (let index = 0; index < bytes.length; index += size) chunks.push(bytes.subarray(index, index + size));
    const packets = [];
    for await (const packet of readPacketArray(Readable.from(chunks))) packets.push(packet);
    return packets;
}

test('reads nested packets with escapes and UTF-8 split across chunk boundaries', async () => {
    const packets = [
        { seq: 1, payload: { message: 'héllo 🐉 "quotes" \\ } [', cells: [1, { x: 2 }] } },
        { seq: 2, payload: { empty: [], nested: { value: false } } }
    ];
    const input = ` \n${JSON.stringify(packets)}\t`;
    for (const size of [1, 2, 7, 1024]) assert.deepEqual(await readChunks(input, size), packets);
    assert.deepEqual(await readChunks(' [ ] ', 1), []);
});

test('rejects incomplete or malformed packet arrays', async () => {
    for (const input of ['', '{}', '[{},]', '[{"value":[1,2]}', '[{"value":1]', '[{"value":"\\q"}]', '[] trailing', '[42]']) {
        await assert.rejects(readChunks(input, 1), /Invalid JSON packet dump/);
    }
});

test('reads a large packet without changing its content', async () => {
    const packet = { seq: 1, payload: { message: '界'.repeat(40000), cells: Array.from({ length: 5000 }, (_, index) => index) } };
    const result = await readChunks(JSON.stringify([packet]), 4093);
    assert.deepEqual(result, [packet]);
});
