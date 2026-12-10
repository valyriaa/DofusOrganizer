'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-early-state-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;

const originalLoad = Module._load;
let ScriptVM;
try {
    Module._load = function (request, parent, isMain) {
        if (request === 'electron') return {};
        if (request === './net/packet' && parent?.filename.endsWith(`${path.sep}vm.js`)) return {};
        return originalLoad.apply(this, arguments);
    };
    ScriptVM = require('../../core/vm');
} finally {
    Module._load = originalLoad;
}
process.stdin.pause();

test('state observer captures the first packet before the socket reports ready', async () => {
    let vm;
    try {
        const processChannel = new EventEmitter();
        const gameProcess = {
            id: 'early-state', pid: 913, game_id: 1,
            env: { ACCOUNT_ID: '456' }, channel: processChannel
        };
        const mappingStatus = { status: 'verified', verified: true, runtimeVersion: 'startup-test' };
        const mappings = {
            protocolStatus: mappingStatus,
            confirmedPacketTypes: { selection: { protocolVersion: 'startup-test', direction: 'server_to_client', role: 'character_selection_event' } },
            isPacketTypeConfirmed: () => true
        };
        const client = new EventEmitter();
        Object.assign(client, {
            pid: gameProcess.pid, type: 'world', isAlive: false,
            store: { type: 'world', server: 'test' },
            netClient: { connected: false },
            mappings, mappingStatus
        });
        vm = new ScriptVM();
        vm.initialize(gameProcess, client);

        const observerId = 'organizer-state-1-world-913';
        assert.ok(vm.instances.includes(observerId), 'observer starts synchronously during VM initialization');
        const initialStatus = await vm.requestScript(observerId, { operation: 'status' });
        assert.equal(initialStatus.observer.requestHandlerRegistered, true, 'local Agent handler registers before socket readiness');

        client.emit('packet', {
            type: 'selection', mappedType: 'CharacterSelectionEvent', from: 'target',
            asMappedObject: () => ({ success: { character: {
                id: 88, character_basic_information: { name: 'EarlyObserverTest' }
            } } })
        });
        const startupPackets = vm.getPacketHistory();
        assert.equal(startupPackets.length, 1);
        assert.equal(startupPackets[0].packet.mappedType, 'CharacterSelectionEvent');
        await new Promise(resolve => setImmediate(resolve));

        const state = vm.getScriptCache(observerId).world_state;
        assert.equal(state.character.identity.character_basic_information.name, 'EarlyObserverTest');
        assert.equal(state.character.identityStale, false);
    } finally {
        if (vm) await vm.stop();
        process.env.HOME = previousHome;
        process.env.USERPROFILE = previousUserProfile;
        fs.rmSync(testHome, { recursive: true, force: true });
    }
});
