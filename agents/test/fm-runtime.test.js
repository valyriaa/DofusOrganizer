'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const RetroPacket = require('../../core/net/mapping/retro');
const mappingSource = require('../../app/assets/retroMappings.json');

test('Retro world VM auto-loads FM controller and exposes the FM API', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-fm-runtime-'));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    const originalLoad = Module._load;
    let ScriptVM, vm, peerVm;
    try {
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') return {};
            if (request === './net/packet' && parent?.filename.endsWith(`${path.sep}vm.js`)) return {};
            return originalLoad.apply(this, arguments);
        };
        ScriptVM = require('../../core/vm');
        Module._load = originalLoad;
        process.stdin.pause();

        const mappings = JSON.parse(JSON.stringify(mappingSource));
        mappings.protocolStatus = RetroPacket.mappingStatus(mappings);
        const sent = [];
        const client = new EventEmitter();
        Object.assign(client, {
            pid: 77, type: 'world', isAlive: true, netClient: { connected: true },
            store: { type: 'world', server: 'allisteria' },
            mappings, mappingStatus: mappings.protocolStatus,
            async send(type, data) { sent.push({ type, wire: RetroPacket.PackPacket({ ...data, message: type }, mappings) }); }
        });
        const gameProcess = { id: 'fm-runtime-test', pid: 77, game_id: 101, env: { ACCOUNT_ID: '12345' }, channel: new EventEmitter() };
        vm = new ScriptVM();
        vm.initialize(gameProcess, client);

        const observerId = 'organizer-state-101-world-77';
        const fmControllerId = 'organizer-fm-101-world-77';
        assert.ok(vm.instances.includes(observerId));
        assert.ok(vm.instances.includes(fmControllerId));
        vm.load("Agent.onRequest(async request => request.action === 'keys' ? Object.keys(FM).sort() : await FM.getStats({ stage: 'all' }));", 'fm-api-probe');
        const beforeSelection = await vm.requestScript('fm-api-probe', {});
        assert.equal(beforeSelection.controller.game, 'dofus-retro-world');
        assert.equal(beforeSelection.controller.inventory.stale, true);

        const raw = 'ASK|1614889|Hiiprandi|61|10|0|100|5f5f5f|ffffff|5b045b|f306bb6~2298~1~~7d#e2##0d0+226,7c#4##0d0+4,73#6##0d0+6|0';
        client.emit('packet', { ...RetroPacket.UnpackPacket(raw, mappings), fromType: 'server' });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal((await vm.requestScript('fm-api-probe', {})).controller.inventory.stale, false);
        assert.deepEqual(JSON.parse(JSON.stringify(await vm.requestScript('fm-api-probe', { action: 'keys' }))), [
            'game', 'getStats', 'runPrepForItem', 'runStrategyForItem', 'runTrainingForItems'
        ]);
        assert.deepEqual(sent, []);

        const ack = { ...RetroPacket.UnpackPacket('ECK3|3;164', mappings), raw: 'ECK3|3;164', fromType: 'server' };
        client.emit('packet', ack);
        await new Promise(resolve => setImmediate(resolve));
        const status = await vm.requestScript('fm-api-probe', {});
        assert.equal(status.controller.exchangeOpen, true);
        assert.equal(status.controller.lastAcknowledgement.result, 'open_confirmed');

        const sharedKey = `fm-runtime-server-price-test-${Date.now()}`;
        vm.load(`Agent.onRequest(() => { PersistentCache.set('${sharedKey}', { allisteria: { '7435': 1234 } }); return PersistentCache.get('${sharedKey}'); });`, 'persistent-cache-writer');
        assert.deepEqual(JSON.parse(JSON.stringify(await vm.requestScript('persistent-cache-writer', {}))), {
            allisteria: { '7435': 1234 }
        });

        const peerClient = new EventEmitter();
        Object.assign(peerClient, {
            pid: 78, type: 'world', isAlive: true, netClient: { connected: true },
            store: { type: 'world', server: 'allisteria' }, mappings,
            mappingStatus: mappings.protocolStatus,
            async send() {}
        });
        peerVm = new ScriptVM();
        peerVm.initialize({ id: 'fm-runtime-peer', pid: 78, game_id: 101, env: { ACCOUNT_ID: '67890' }, channel: new EventEmitter() }, peerClient);
        peerVm.load(`Agent.onRequest(() => PersistentCache.get('${sharedKey}'));`, 'persistent-cache-reader');
        assert.deepEqual(JSON.parse(JSON.stringify(await peerVm.requestScript('persistent-cache-reader', {}))), {
            allisteria: { '7435': 1234 }
        });

        await peerVm.stop();
        peerVm = null;
        await vm.stop();
        vm = null;
        const storeFile = path.join(home, '.dofus-organizer', process.env.IID || 'default', 'store.properties');
        assert.match(fs.readFileSync(storeFile, 'utf8'), /persistent_cache_v1\s*=/);
    } finally {
        Module._load = originalLoad;
        if (peerVm) await peerVm.stop();
        if (vm) await vm.stop();
        process.env.HOME = previousHome;
        process.env.USERPROFILE = previousUserProfile;
        fs.rmSync(home, { recursive: true, force: true });
    }
});
