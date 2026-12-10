'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFmController, scriptIdFor, inventoryBootstrap } = require('../core/fm-controller');

test('FM controller starts once in Retro world and bootstraps fresh inventory in memory', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-fm-controller-'));
    try {
        const coreDir = path.join(root, 'core');
        const helperPath = path.join(root, 'agents', 'game-skills', 'retro_fm.js');
        fs.mkdirSync(coreDir, { recursive: true });
        fs.mkdirSync(path.dirname(helperPath), { recursive: true });
        fs.writeFileSync(helperPath, 'Agent.onRequest(() => ({ ready: true }));');

        const initialWorldState = {
            connection: { connected: true, realm: 'world' },
            character: {
                inventory: { stale: false, revision: 9, items: [{ uid: 10, templateId: 8856, quantity: 1 }] },
                inventoryWeight: {
                    current: 8550, max: 12561, currentValue: 8550, maxValue: 12561,
                    reportedValues: [8550, 650, 12561, 6100], raw: 'Ow8550|650|12561|6100'
                },
                inventoryWeightObservedAt: 5000,
                inventoryWeightStale: false
            }
        };
        const loaded = [];
        const vm = {
            initialized: true,
            process: { pid: 77 },
            instances: [],
            load(source, id) { loaded.push({ source, id }); this.instances.push(id); }
        };
        const started = startFmController(vm, 101, 'world', { appDir: coreDir, initialWorldState });
        assert.equal(started.scriptId, scriptIdFor(101, 'world', 77));
        assert.equal(started.started, true);
        assert.equal(started.supported, true);
        assert.equal(started.inventoryBootstrapped, true);
        const bootstrapLine = loaded[0].source.split('\n')[1];
        const bootstrap = JSON.parse(bootstrapLine.slice('const RETRO_FM_BOOTSTRAP = '.length, -1));
        assert.equal(bootstrap.connection.realm, 'world');
        assert.equal(bootstrap.character.inventory.items[0].templateId, 8856);
        assert.deepEqual(bootstrap.character.inventoryWeight.reportedValues, [8550, 650, 12561, 6100]);
        assert.equal(bootstrap.character.inventoryWeightStale, false);
        assert.match(loaded[0].source, /Agent\.onRequest/);

        const duplicate = startFmController(vm, 101, 'world', { appDir: coreDir, initialWorldState });
        assert.equal(duplicate.started, false);
        assert.equal(loaded.length, 1);
        assert.equal(startFmController(vm, 1, 'world', { appDir: coreDir }).supported, false);
        assert.equal(inventoryBootstrap({ connection: { realm: 'world', connected: true }, character: { inventory: { stale: true, items: [] } } }), null);

        fs.writeFileSync(helperPath, 'Agent.onRequest(() => ({ ready: true, revision: 2, openTimeoutMs: 30000 }));');
        const reconnectedVm = {
            initialized: true,
            process: { pid: 78 },
            instances: [],
            load(source, id) { loaded.push({ source, id }); this.instances.push(id); }
        };
        const reconnected = startFmController(reconnectedVm, 101, 'world', { appDir: coreDir, initialWorldState });
        assert.equal(reconnected.started, true);
        assert.match(loaded[1].source, /revision: 2, openTimeoutMs: 30000/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
