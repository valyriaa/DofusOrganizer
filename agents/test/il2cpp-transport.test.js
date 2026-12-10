'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const Module = require('node:module');
const path = require('node:path');
const childProcess = require('node:child_process');
const hook = require('../../core/hook');

function hookHarness(bridgePresent = true) {
    let receiver, freed = 0, fail = false;
    const responses = [];
    const nullPointer = { isNull: () => true };
    const string = value => ({ value, isNull: () => false, readUtf8String() { return this.value; } });
    const exports = {
        organizer_il2cpp_bridge_version: () => 1,
        organizer_il2cpp_query: (op, assembly, ns, name, filter, offset, limit, out) => {
            assert.equal(op.value, 'classes');
            assert.equal(ns.value, '');
            assert.equal(limit, 5);
            out.writePointer(string(JSON.stringify(fail ? { code: 'IL2CPP_NOT_READY', message: 'not ready' } : { items: [{ name: 'Class' }], total: 1, nextOffset: null })));
            return fail ? 1 : 0;
        },
        organizer_il2cpp_free: () => { freed++; },
    };
    const module = {
        getExportByName: name => exports[name] || (() => 0),
        findExportByName: name => bridgePresent ? exports[name] || null : null,
    };
    const context = {
        IN_PROCESS_DLL_PATH: 'test.dll', Module: { load: () => module }, Process: { pointerSize: 8 },
        NativeFunction: function (fn) { return fn; }, NativeCallback: function (fn) { return fn; },
        Memory: {
            alloc: () => ({ pointer: nullPointer, writePointer(p) { this.pointer = p; }, readPointer() { return this.pointer; } }),
            allocUtf8String: string,
        },
        ptr: value => value === 0 ? nullPointer : value,
        recv: (type, fn) => { assert.equal(type, 'request'); receiver = fn; },
        send: message => responses.push(message), console, setInterval, clearInterval, setTimeout, clearTimeout,
    };
    vm.runInNewContext(hook(1), context);
    return {
        request: () => { receiver({ payload: { id: 'req-0', action: 'il2cpp_query', params: [{ operation: 'classes', namespace: '', offset: 0, limit: 5 }] } }); return responses.pop(); },
        setFailure: () => { fail = true; }, freed: () => freed,
    };
}

test('Frida bridge copies native results, frees buffers and reports structured failures', () => {
    const harness = hookHarness();
    const success = harness.request();
    assert.equal(success.ok, true);
    assert.equal(success.data.items[0].name, 'Class');
    assert.equal(harness.freed(), 1);
    harness.setFailure();
    const failure = harness.request();
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, 'IL2CPP_NOT_READY');
    assert.equal(harness.freed(), 2);
    const old = hookHarness(false).request();
    assert.equal(old.ok, false);
    assert.equal(old.error.code, 'IL2CPP_BRIDGE_UNAVAILABLE');
});

test('channel rejects late replies and releases its lock after posting fails', async () => {
    const originalLoad = Module._load;
    const originalSetTimeout = global.setTimeout;
    const originalClearTimeout = global.clearTimeout;
    const timers = [];
    let IngameProcess;
    try {
        Module._load = function (request, parent, isMain) {
            if (parent?.filename.endsWith(`${path.sep}core${path.sep}process.js`)) {
                if (request === 'child_process') return { ...childProcess, execSync: () => '12345' };
                if (['./native', 'pngjs', './proxy', './net/games/retro', './net/games/dofus'].includes(request)) return {};
            }
            return originalLoad.apply(this, arguments);
        };
        IngameProcess = require('../../core/process');
        global.setTimeout = (fn, ms) => { if (ms === 30000) { const timer = { fn }; timers.push(timer); return timer; } return originalSetTimeout(fn, ms); };
        global.clearTimeout = timer => { if (timer && timer.fn) timer.cleared = true; else originalClearTimeout(timer); };
        const signal = () => ({ callbacks: [], connect(fn) { this.callbacks.push(fn); }, fire(...args) { for (const fn of this.callbacks) fn(...args); } });
        const session = { detached: signal(), isDetached: () => false };
        const posted = [];
        const script = { message: signal(), destroyed: signal(), isDestroyed: false, post(msg) { if (this.fail) throw new Error('post failed'); posted.push(msg.payload); } };
        const channel = new IngameProcess.DofusProcessChannel({ pid: 123, game_id: 1, session, script });
        script.message.fire({ type: 'send', payload: { type: 'ready', env: {} } });
        const first = channel.process('il2cpp_query', {});
        await new Promise(resolve => setImmediate(resolve));
        timers[0].fn();
        await assert.rejects(first, /timedout/);
        const second = channel.process('il2cpp_query', {});
        await new Promise(resolve => setImmediate(resolve));
        assert.notEqual(posted[0].id, posted[1].id);
        script.message.fire({ type: 'send', payload: { id: posted[0].id, ok: true, data: 'late' } });
        script.message.fire({ type: 'send', payload: { id: posted[1].id, ok: false, error: { code: 'IL2CPP_NOT_READY', message: 'not ready' } } });
        await assert.rejects(second, { code: 'IL2CPP_NOT_READY', message: 'not ready' });
        script.fail = true;
        await assert.rejects(channel.process('test'), /post failed/);
        script.fail = false;
        const last = channel.process('test');
        await new Promise(resolve => setImmediate(resolve));
        script.message.fire({ type: 'send', payload: { id: posted[2].id, ok: true, data: 42 } });
        assert.equal((await last).data, 42);
        const active = channel.process('test');
        await new Promise(resolve => setImmediate(resolve));
        const aborter = new AbortController();
        const queued = channel.processIl2cpp({}, aborter.signal);
        aborter.abort();
        script.message.fire({ type: 'send', payload: { id: posted[3].id, ok: true } });
        await active;
        await assert.rejects(queued, /cancelled/);
        assert.equal(posted.length, 4);
        const abortActive = new AbortController();
        const cancelled = channel.processIl2cpp({}, abortActive.signal);
        await new Promise(resolve => setImmediate(resolve));
        abortActive.abort();
        await assert.rejects(cancelled, /cancelled/);
        script.message.fire({ type: 'send', payload: { id: posted[4].id, ok: true, data: 'late' } });
    } finally {
        Module._load = originalLoad;
        global.setTimeout = originalSetTimeout;
        global.clearTimeout = originalClearTimeout;
    }
});
