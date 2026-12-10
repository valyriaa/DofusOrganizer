'use strict';

const fs = require('node:fs');
const path = require('node:path');

const GAME_ID = 101;
const RELATIVE_SOURCE = path.join('game-skills', 'retro_fm.js');
const sourceCache = new Map();

function scriptIdFor(gameId, realm, pid = 0) {
    const safeRealm = String(realm || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '-');
    const safePid = String(Number.isInteger(pid) ? pid : 0).replace('-', 'n');
    return `organizer-fm-${gameId}-${safeRealm}-${safePid}`;
}

function sourcePath(options = {}) {
    const appDir = options.appDir || __dirname;
    const resourcesPath = options.resourcesPath || process.resourcesPath;
    const candidates = [
        path.join(appDir, '..', 'agents', RELATIVE_SOURCE),
        path.join(appDir, 'agent-knowledge', RELATIVE_SOURCE),
        resourcesPath && path.join(resourcesPath, 'app', 'agent-knowledge', RELATIVE_SOURCE)
    ].filter(Boolean);
    for (const candidate of candidates) {
        try { if (fs.lstatSync(candidate).isFile()) return path.resolve(candidate); }
        catch { }
    }
    throw new Error(`Retro FM controller source is missing; checked ${candidates.join(', ')}`);
}

function loadSource(options = {}) {
    const file = sourcePath(options);
    const stat = fs.statSync(file);
    const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cached = sourceCache.get(file);
    if (!cached || cached.signature !== signature) {
        sourceCache.set(file, { signature, source: fs.readFileSync(file, 'utf8') });
    }
    return sourceCache.get(file).source;
}

function inventoryBootstrap(worldState) {
    const connection = worldState?.connection;
    const inventory = worldState?.character?.inventory;
    if (connection?.realm !== 'world' || connection?.connected !== true || inventory?.stale !== false || !Array.isArray(inventory.items)) {
        return null;
    }
    return {
        connection: { realm: connection.realm, connected: connection.connected },
        character: { inventory: {
            items: inventory.items,
            stale: inventory.stale,
            revision: inventory.revision ?? 0,
            lastMutation: inventory.lastMutation ?? null
        }, inventoryWeight: worldState.character?.inventoryWeight ?? null,
        inventoryWeightObservedAt: worldState.character?.inventoryWeightObservedAt ?? null,
        inventoryWeightStale: worldState.character?.inventoryWeightStale !== false,
        stats: {
            kamas: Number.isSafeInteger(worldState.character?.stats?.kamas) ? worldState.character.stats.kamas : null,
            statsObservedAt: worldState.character?.statsObservedAt ?? null
        } }
    };
}

function startFmController(vm, gameId, realm, options = {}) {
    if (!vm || typeof vm.load !== 'function' || !vm.initialized) throw new Error('Cannot start FM controller before VM initialization.');
    if (gameId !== GAME_ID || realm !== 'world') return { scriptId: null, started: false, supported: false };
    const scriptId = scriptIdFor(gameId, realm, vm.process?.pid);
    if (Array.isArray(vm.instances) && vm.instances.includes(scriptId)) return { scriptId, started: false, supported: true };
    const bootstrap = inventoryBootstrap(options.initialWorldState);
    const helperSource = loadSource(options);
    const body = helperSource.replace(/^'use strict';\s*/, '');
    const source = `'use strict';\nconst RETRO_FM_BOOTSTRAP = ${JSON.stringify(bootstrap)};\n${body}`;
    vm.load(source, scriptId);
    if (Array.isArray(vm.instances) && !vm.instances.includes(scriptId)) throw new Error(`FM controller '${scriptId}' stopped during startup.`);
    return { scriptId, started: true, supported: true, inventoryBootstrapped: bootstrap !== null };
}

module.exports = { scriptIdFor, sourcePath, loadSource, inventoryBootstrap, startFmController };
