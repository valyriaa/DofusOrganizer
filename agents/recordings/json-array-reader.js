'use strict';

// Dump files are JSON arrays of packet objects. Parse one object at a time so
// querying does not load the entire recording into memory.
async function* readPacketArray(source) {
    let state = 'array';
    let stack = [];
    let inString = false;
    let escaped = false;
    let parts = [];

    const invalid = message => new SyntaxError(`Invalid JSON packet dump: ${message}`);
    const whitespace = byte => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;

    for await (const input of source) {
        const chunk = Buffer.isBuffer(input) ? input : Buffer.from(input);
        let start = state === 'packet' ? 0 : -1;
        for (let index = 0; index < chunk.length; index++) {
            const byte = chunk[index];
            if (state === 'packet') {
                if (inString) {
                    if (escaped) escaped = false;
                    else if (byte === 0x5c) escaped = true;
                    else if (byte === 0x22) inString = false;
                } else if (byte === 0x22) {
                    inString = true;
                } else if (byte === 0x7b || byte === 0x5b) {
                    stack.push(byte);
                } else if (byte === 0x7d || byte === 0x5d) {
                    const expected = byte === 0x7d ? 0x7b : 0x5b;
                    if (stack.pop() !== expected) throw invalid('mismatched brackets');
                    if (!stack.length) {
                        parts.push(chunk.subarray(start, index + 1));
                        let packet;
                        try { packet = JSON.parse(Buffer.concat(parts).toString('utf8')); }
                        catch (error) { throw invalid(error.message); }
                        parts = [];
                        state = 'separator';
                        start = -1;
                        yield packet;
                    }
                }
                continue;
            }

            if (whitespace(byte)) continue;
            if (state === 'array') {
                if (byte !== 0x5b) throw invalid('expected an array');
                state = 'first';
            } else if (state === 'first' || state === 'next') {
                if (byte === 0x5d && state === 'first') {
                    state = 'done';
                } else if (byte === 0x7b) {
                    state = 'packet';
                    stack = [byte];
                    inString = false;
                    escaped = false;
                    start = index;
                } else {
                    throw invalid('expected a packet object');
                }
            } else if (state === 'separator') {
                if (byte === 0x2c) state = 'next';
                else if (byte === 0x5d) state = 'done';
                else throw invalid('expected a comma or closing bracket');
            } else {
                throw invalid('unexpected data after the array');
            }
        }
        if (state === 'packet') parts.push(chunk.subarray(start));
    }
    if (state !== 'done') throw invalid('unexpected end of input');
}

module.exports = { readPacketArray };
