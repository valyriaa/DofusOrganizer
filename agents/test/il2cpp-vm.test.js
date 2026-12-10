'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('IL2CPP work keeps a real script alive until its result is consumed', async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-il2cpp-vm-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const originalHome = process.env.HOME;
    const originalProfile = process.env.USERPROFILE;
    const load = Module._load;
    let ScriptVM;
    try {
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') return {};
            if (request === './net/packet' && parent.filename.endsWith(`${path.sep}vm.js`)) return {};
            return load.apply(this, arguments);
        };
        ScriptVM = require('../../core/vm');
        process.stdin.pause();
    } finally {
        Module._load = load;
        process.env.HOME = originalHome;
        process.env.USERPROFILE = originalProfile;
    }
    let complete;
    const channel = new EventEmitter();
    const processMock = { pid: 100, game_id: 1, env: { ACCOUNT_ID: 'test' }, channel, il2cppQuery: () => new Promise(resolve => { complete = resolve; }) };
    const client = new EventEmitter();
    Object.assign(client, { pid: 100, type: 'world', isAlive: true, netClient: { connected: true } });
    const vm = new ScriptVM();
    vm.initialize(processMock, client);
    const script = vm.load("Il2cpp.status().then(value => Cache.set('status', value)).catch(e => Debug.error(e.message));", 'bridge');
    assert.equal(script.running, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(script.running, true);
    const stopped = once(script, 'stopped');
    complete({ available: true });
    await stopped;
    assert.deepEqual(vm.readCache('bridge', 'status').value, { available: true });
    await vm.stop();
});

test('IL2CPP cancellation aborts the underlying process request', async () => {
    let signal;
    const controller = { alive: true, queue: 0 };
    const createIl2cpp = require('../../core/il2cpp');
    const bridge = createIl2cpp({ il2cppQuery: (_, value) => { signal = value; return new Promise(() => {}); } }, () => {}, controller, () => {});
    const request = bridge.api.status();
    await Promise.resolve();
    controller.alive = false;
    bridge.dispose();
    await assert.rejects(request, { code: 'IL2CPP_REQUEST_CANCELLED' });
    assert.equal(signal.aborted, true);
});
