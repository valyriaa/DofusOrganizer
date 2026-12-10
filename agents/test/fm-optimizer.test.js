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

test('one persistent max-stat strategy replans in the VM after EC and reaches its target without fusing maxed damage', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-fm-optimizer-'));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    const originalLoad = Module._load;
    let vm;
    try {
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        Module._load = function (request, parent, isMain) {
            if (request === 'electron') return {};
            if (request === './net/packet' && parent?.filename.endsWith(`${path.sep}vm.js`)) return {};
            return originalLoad.apply(this, arguments);
        };
        const ScriptVM = require('../../core/vm');
        Module._load = originalLoad;
        process.stdin.pause();

        const mappings = JSON.parse(JSON.stringify(mappingSource));
        mappings.protocolStatus = RetroPacket.mappingStatus(mappings);
        const client = new EventEmitter();
        let beltUid = 1001;
        let wisdom = 34;
        let damageAugmentation = 15;
        let runeQuantity = 33;
        let runeDoPerQuantity = 10;
        let fuseCount = 0;
        let lastRuneTemplateId = null;
        let lastRuneAckAt = null;
        const fuseDelays = [];
        const sent = [];
        const currentStats = () => `7d#12c##0d0+300,7c#${wisdom.toString(16)}##0d0+${wisdom},77#36##0d0+54,73#6##0d0+6,8a#${damageAugmentation.toString(16)}##0d0+${damageAugmentation},75#1##0d0+1,b0#f##0d0+15,79#7##0d0+7`;
        const emitPacket = raw => client.emit('packet', {
            ...RetroPacket.UnpackPacket(raw, mappings), raw, fromType: 'server'
        });
        const itemPacket = item => client.emit('packet', {
            ...RetroPacket.UnpackPacket('OA', mappings), fromType: 'server', items: [item]
        });

        Object.assign(client, {
            pid: 88, type: 'world', isAlive: true, netClient: { connected: true },
            store: { type: 'world', server: 'allisteria' }, mappings, mappingStatus: mappings.protocolStatus,
            async send(type, data) {
                const wire = RetroPacket.PackPacket({ ...data, message: type }, mappings);
                sent.push({ type, wire });
                if (type === 'LocalMovementMessage') {
                    const match = wire.match(/^EMO([+-])(\d+)\|(\d+)$/);
                    assert.ok(match, `unexpected movement request ${wire}`);
                    const [, sign, uid, quantity] = match;
                    setImmediate(() => {
                        if (sign === '+' && Number(uid) === 2000) {
                            runeQuantity -= Number(quantity);
                            lastRuneTemplateId = 1546;
                            lastRuneAckAt = Date.now();
                            emitPacket(`OQ${uid}|${runeQuantity}`);
                        } else if (sign === '+' && Number(uid) === 2001) {
                            runeDoPerQuantity -= Number(quantity);
                            lastRuneTemplateId = 7436;
                            lastRuneAckAt = Date.now();
                            emitPacket(`OQ${uid}|${runeDoPerQuantity}`);
                        }
                        emitPacket(`EMKO${sign}${uid}|${quantity}`);
                    });
                } else if (type === 'ExchangeReadyMessage') {
                    setImmediate(() => {
                        fuseDelays.push(lastRuneAckAt === null ? null : Date.now() - lastRuneAckAt);
                        const oldUid = beltUid;
                        fuseCount += 1;
                        if (lastRuneTemplateId === 1546) {
                            if (fuseCount === 1) damageAugmentation -= 1;
                            else wisdom += 3;
                        } else if (lastRuneTemplateId === 7436) {
                            damageAugmentation += 1;
                        }
                        beltUid += 1;
                        emitPacket('EK');
                        emitPacket(`OR${oldUid}`);
                        itemPacket({ uid: beltUid, templateId: 8856, quantity: 1, position: -1, stats: currentStats() });
                        const outcomeCode = fuseCount === 1 ? 'EC' : 'SC';
                        client.emit('packet', {
                            fromType: 'server', manager: 'Exchange', handler: 'onCraft', message: 'CraftMessage',
                            ok: outcomeCode !== 'EC', outcomeCode, payload: outcomeCode,
                            raw: outcomeCode === 'EC' ? 'EcEF' : `ECc${outcomeCode}`
                        });
                    });
                }
            }
        });
        const gameProcess = { id: 'fm-optimizer-test', pid: 88, game_id: 101, env: { ACCOUNT_ID: '67890' }, channel: new EventEmitter() };
        vm = new ScriptVM();
        vm.initialize(gameProcess, client);

        const initialStats = currentStats();
        const selected = {
            ...RetroPacket.UnpackPacket('ASK|1|Tester|100|10|0|100|5f5f5f|ffffff|5b045b|', mappings),
            fromType: 'server',
            items: [
                { uid: beltUid, templateId: 8856, quantity: 1, position: -1, stats: initialStats },
                { uid: 2000, templateId: 1546, quantity: runeQuantity, position: -1, stats: '' },
                { uid: 2001, templateId: 7436, quantity: runeDoPerQuantity, position: -1, stats: '' }
            ]
        };
        client.emit('packet', selected);
        await new Promise(resolve => setImmediate(resolve));
        emitPacket('ECK3|3;164');
        await new Promise(resolve => setImmediate(resolve));

        client.emit('packet', {
            fromType: 'server', manager: 'Account', handler: 'onStats', message: 'AccountStatsMessage', ok: true, kamas: 100000
        });
        await new Promise(resolve => setImmediate(resolve));
        vm.load("Agent.onRequest(async () => { const started = await FM.runStrategyForItem({ templateId: 8856, instanceIndex: 0, effectIds: ['7c'], targetPercentOfMax: 100, totalTimeoutMs: 600000, ackTimeoutMs: 2000, settleDelayMs: 0 }); let stats; do { await new Promise(resolve => setTimeout(resolve, 25)); stats = await FM.getStats({ stage: 'strategy' }); } while (stats.strategy.status === 'running'); return { started, stats }; });", 'fm-persistent-strategy-probe');
        const strategyRun = await vm.requestScript('fm-persistent-strategy-probe', {}, 20000);

        assert.equal(strategyRun.started.status, 'strategy_started');
        assert.equal(strategyRun.started.deadline - strategyRun.started.startedAt, 600000);
        assert.equal(strategyRun.stats.strategy.status, 'completed');
        const result = strategyRun.stats.strategy.result;
        assert.equal(result.status, 'target_reached', JSON.stringify(result));
        assert.equal(result.attempts.length, 3);
        assert.deepEqual(JSON.parse(JSON.stringify(result.attempts.map(attempt => [attempt.beltUidBefore, attempt.beltUidAfter]))), [[1001, 1002], [1002, 1003], [1003, 1004]]);
        assert.ok(result.attempts.every(attempt => attempt.runeTemplateId === 1546));
        assert.equal(result.attempts[0].outcome.code, 'EC');
        assert.equal(result.finalPlan.effects.find(effect => effect.effectId === '0x7c').current, 40);
        assert.match(result.reason, /100% catalog-maximum target/);
        assert.equal(fuseDelays.length, 3);
        assert.ok(fuseDelays.every(delayMs => delayMs >= 1000 && delayMs <= 1550), `expected randomized 1000-1500ms rune/fuse delay, got ${fuseDelays}`);
        assert.deepEqual(sent.map(entry => entry.wire), [
            'EMO+1001|1', 'EMO+2000|1', 'EK',
            'EMO+1002|1', 'EMO+2000|1', 'EK',
            'EMO+1003|1', 'EMO+2000|1', 'EK'
        ]);
        const effectNames = Object.fromEntries(result.finalPlan.effects.map(effect => [effect.effectId, effect.name]));
        assert.equal(effectNames['0x7c'], 'wisdom');
        assert.equal(effectNames['0x79'], undefined);
        assert.deepEqual(JSON.parse(JSON.stringify(result.finalPlan.unresolvedEffectIds)), []);
        assert.equal(strategyRun.stats.controller.exchangeOpen, true);
        assert.equal(strategyRun.stats.controller.pending, null);
        assert.equal(strategyRun.stats.controller.optimizationRunning, false);
        assert.equal(strategyRun.stats.controller.sessionBudget.consumedRunes[1546], 3);
        assert.equal(sent.some(entry => entry.type === 'BigStoreBuyMessage'), false);
    } finally {
        Module._load = originalLoad;
        if (vm) await vm.stop();
        process.env.HOME = previousHome;
        process.env.USERPROFILE = previousUserProfile;
        fs.rmSync(home, { recursive: true, force: true });
    }
});
