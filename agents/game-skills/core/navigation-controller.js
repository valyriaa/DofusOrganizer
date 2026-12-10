'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RELATIVE_SOURCES = {
    1: path.join('game-skills', 'navigation-vm.js'),
    101: path.join('game-skills', 'retro-navigation-vm.js')
};
const sourceCache = new Map();

function scriptIdFor(gameId, realm, pid = 0) {
    const safeRealm = String(realm || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '-');
    const safePid = String(Number.isInteger(pid) ? pid : 0).replace('-', 'n');
    return `organizer-navigation-${gameId}-${safeRealm}-${safePid}`;
}

function sourcePath(options = {}, gameId = 1) {
    const relativeSource = RELATIVE_SOURCES[gameId];
    if (!relativeSource) throw new Error(`No navigation controller is installed for game ${gameId}`);
    const appDir = options.appDir || __dirname;
    const resourcesPath = options.resourcesPath || process.resourcesPath;
    const candidates = [
        path.join(appDir, '..', 'agents', relativeSource),
        path.join(appDir, 'agent-knowledge', relativeSource),
        resourcesPath && path.join(resourcesPath, 'app', 'agent-knowledge', relativeSource)
    ].filter(Boolean);
    for (const candidate of candidates) {
        try { if (fs.lstatSync(candidate).isFile()) return path.resolve(candidate); }
        catch { }
    }
    throw new Error(`Navigation controller source for game ${gameId} is missing; checked ${candidates.join(', ')}`);
}

function loadSource(options, gameId = 1) {
    const file = sourcePath(options, gameId);
    if (!sourceCache.has(file)) sourceCache.set(file, fs.readFileSync(file, 'utf8'));
    return sourceCache.get(file);
}

function startNavigationController(vm, gameId, realm, options = {}) {
    if (!vm || typeof vm.load !== 'function' || !vm.initialized) throw new Error('Cannot start navigator before VM initialization.');
    if (!RELATIVE_SOURCES[gameId] || realm !== 'world') return { scriptId: null, started: false, supported: false };
    const scriptId = scriptIdFor(gameId, realm, vm.process?.pid);
    if (Array.isArray(vm.instances) && vm.instances.includes(scriptId)) return { scriptId, started: false, supported: true };
    vm.load(loadSource(options, gameId), scriptId);
    if (Array.isArray(vm.instances) && !vm.instances.includes(scriptId)) throw new Error(`Navigator '${scriptId}' stopped during startup.`);
    return { scriptId, started: true, supported: true };
}

module.exports = { scriptIdFor, sourcePath, loadSource, startNavigationController };
