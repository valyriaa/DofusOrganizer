'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RELATIVE_SOURCE = path.join('skills', 'organizer-dofus', 'scripts', 'early-state-observer.js');
const sourceCache = new Map();

function scriptIdFor(gameId, realm, pid = 0) {
    const safeRealm = String(realm || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '-');
    const safePid = String(Number.isInteger(pid) ? pid : 0).replace('-', 'n');
    return `organizer-state-${gameId}-${safeRealm}-${safePid}`;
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
        try {
            if (fs.lstatSync(candidate).isFile()) return path.resolve(candidate);
        } catch { }
    }
    throw new Error(`Automatic state observer source is missing; checked ${candidates.join(', ')}`);
}

function loadSource(options) {
    const file = sourcePath(options);
    if (!sourceCache.has(file)) sourceCache.set(file, fs.readFileSync(file, 'utf8'));
    return sourceCache.get(file);
}

function startEarlyStateObserver(vm, gameId, realm, options = {}) {
    if (!vm || typeof vm.load !== 'function' || !vm.initialized) throw new Error('Cannot start state observer before VM initialization.');
    const scriptId = scriptIdFor(gameId, realm, vm.process?.pid);
    if (Array.isArray(vm.instances) && vm.instances.includes(scriptId)) return { scriptId, started: false };
    vm.load(loadSource(options), scriptId);
    if (Array.isArray(vm.instances) && !vm.instances.includes(scriptId)) {
        throw new Error(`Observer '${scriptId}' stopped during startup.`);
    }
    return { scriptId, started: true };
}

module.exports = { scriptIdFor, sourcePath, loadSource, startEarlyStateObserver };
