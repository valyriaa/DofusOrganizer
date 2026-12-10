'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('GamePacket uses a statically resolvable Dofus mappings module', () => {
    const packetFile = path.join(__dirname, '../../core/net/packet.js');
    const source = fs.readFileSync(packetFile, 'utf8');
    assert.match(source, /require\(['"]\.\/mapping\/dofus\/mappings['"]\)/);
    assert.doesNotMatch(source, /require\.resolve\(['"]\.\/mapping\/dofus\/mappings/);
    assert.equal(typeof require('../../core/net/packet'), 'function');
});
