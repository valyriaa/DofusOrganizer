'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
// Electron 26 embeds Node 18, where Web Crypto may not be global.
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
const { McpServer, ResourceTemplate } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { McpError, ErrorCode } = require('@modelcontextprotocol/sdk/types.js');
const { z } = require('zod');
const { inspectPacketEvidence } = require('./recordings/packet-evidence');
const { createDumpStore } = require('./recordings/dump-store');
const { createSchemaInspector } = require('./recordings/schema-inspect');
const { createKnowledgeCatalog } = require('./knowledge-catalog');
const { scriptIdFor: stateObserverScriptId } = require('./core/early-state-observer');
const { scriptIdFor: navigationScriptId } = require('./core/navigation-controller');
const { accountKey, worldSelfCandidate } = require('./core/world-self-candidate');
const { createRetroItemCatalog } = require('./core/retro-item-catalog');
const { obfuscatedPathFor, writeConfirmation, applyConfirmed } = require('../core/net/mapping/dofus/versioned');

const SCRIPT_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_BODY = 128 * 1024;

class ToolFailure extends Error {
    constructor(code, message, nextStep, context = {}) {
        super(message);
        this.code = code;
        this.nextStep = nextStep;
        this.context = context;
    }
}

const NEXT_STEPS = {
    list_contexts: 'Check the application log and ensure the app and MCP server were built from the same version; restart or rebuild them if needed.',
    clock: 'Check the application log and retry.',
    search_mappings: 'Check the selected game and realm, enable MITM, and wait for mappings to load.',
    inspect_protocol_schema: 'Check the app protocol assets, exported game version and selected realm/type.',
    run_script: 'Check the script and current VM with list_contexts and read_logs before retrying.',
    stop_script: 'Use list_contexts to verify the VM and running script.',
    read_cache: 'Use list_contexts to select a current VM and check the script ID.',
    call_script: 'Verify the script is running and has registered an Agent request handler.',
    start_recording: 'Check the VM, script ID, session ID and recording directory.',
    stop_recording: 'Check the session ID using list_recordings.',
    list_recordings: 'Check the application recording directory and its permissions.',
    query_recording: 'Check the recording session, filters and application log.',
    packet_evidence: 'Check the recorder script ID, VM context and requested time range.',
    read_logs: 'Use list_contexts to select a current VM and check the script ID.',
    process_action: 'Use list_contexts to verify the game, PID and process readiness.',
    list_knowledge: 'Check the administrator-installed knowledge directory and its file permissions.',
    get_knowledge: 'Call list_knowledge and select a currently available item ID.',
    get_retro_item: 'Copy items.json to ~/.dofus-organizer/items.json or set ORGANIZER_RETRO_ITEMS_FILE, then restart Organizer-Dofus.',
    read_world_state: 'Check the selected VM hash and confirm that the automatic state observer is running.',
    confirm_packet_mapping: 'Open a learning/recording session, capture the relevant packet, then confirm its exact evidence before stopping the session.'
};

function errorInfo(tool, error, args = {}) {
    const context = {};
    for (const key of ['gameId', 'realm', 'hash', 'scriptId', 'sessionId', 'pid', 'action']) {
        if (args[key] !== undefined && ['string', 'number'].includes(typeof args[key])) context[key] = args[key];
    }
    if (error instanceof ToolFailure) {
        for (const [key, value] of Object.entries(error.context)) if (value !== undefined) context[key] = value;
    }
    return {
        code: error instanceof ToolFailure ? error.code : 'UNEXPECTED_ERROR',
        tool,
        message: error?.message || String(error),
        context,
        next_step: error instanceof ToolFailure ? error.nextStep : (NEXT_STEPS[tool] || 'Check the application log and retry.')
    };
}

function errorText(info) {
    const context = Object.entries(info.context).map(([key, value]) => `${key}=${value}`).join(', ');
    return `[${info.code}] ${info.tool} failed: ${info.message}${context ? `\nContext: ${context}` : ''}\nNext step: ${info.next_step}`;
}

function json(value) {
    const ancestors = [];
    return JSON.stringify(value, function (key, item) {
        if (typeof item === 'bigint') return item.toString();
        if (!item || typeof item !== 'object') return item;
        while (ancestors.length && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(item)) return '[circular]';
        ancestors.push(item);
        return item;
    }, 2);
}

function liveMappingStatus(container, vm) {
    const mappings = vm.client?.mappings || container.gameMappings?.[vm.client?.type];
    const status = {
        ...(container.dofusProtocolStatus || {}),
        ...(vm.client?.mappingStatus || {}),
        ...(mappings?.protocolStatus || {})
    };
    if (mappings && mappings.confirmedPacketTypes) {
        status.confirmedPacketTypes = Object.keys(mappings.confirmedPacketTypes);
        status.confirmedPacketTypeCount = status.confirmedPacketTypes.length;
    }
    return Object.keys(status).length ? status : null;
}

function enrichInventoryItems(items, itemCatalog) {
    return Array.isArray(items) ? items.map(item => itemCatalog.enrichItem(item)) : [];
}

function enrichFullWorldState(state, itemCatalog) {
    const inventory = state?.character?.inventory;
    if (!inventory) return state;
    const items = enrichInventoryItems(inventory.items, itemCatalog);
    const itemsByUid = {};
    for (const item of items) itemsByUid[String(item.uid)] = item;
    return {
        ...state,
        character: {
            ...state.character,
            identity: state.character.identity ? { ...state.character.identity, items } : state.character.identity,
            inventory: { ...inventory, items, itemsByUid }
        }
    };
}

function summarizeWorldState(state, processAccountId, itemCatalog) {
    if (!state || typeof state !== 'object') return null;
    const identity = state.character?.identity;
    const basic = identity?.character_basic_information || {};
    const actors = state.map?.snapshot?.actors;
    const snapshot = state.map?.snapshot || {};
    const inventory = state.character?.inventory;
    return {
        schema: state.schema,
        freshness: state.freshness,
        connection: state.connection,
        mappingStatus: state.mappingStatus || null,
        currentMapId: state.currentMapId ?? state.map?.mapId ?? null,
        currentMapIdFresh: Number.isFinite(state.currentMapIdObservedAt) && state.currentMapIdObservedAt >= (state.connection?.sessionStartedAt || 0),
        mapIdSource: state.mapIdSource || null,
        map: state.map ? {
            mapId: state.map.mapId,
            subareaId: state.map.subareaId,
            observedAt: state.map.observedAt,
            stale: !!state.map.stale,
            actorCount: Array.isArray(actors) ? actors.length : 0,
            interactiveCount: Array.isArray(snapshot.interactive_elements) ? snapshot.interactive_elements.length : 0,
            statedElementCount: Array.isArray(snapshot.stated_elements) ? snapshot.stated_elements.length : 0,
            obstacleCount: Array.isArray(snapshot.obstacles) ? snapshot.obstacles.length : 0,
            fightCount: Array.isArray(snapshot.fights) ? snapshot.fights.length : 0,
            exitCellsStatus: state.map.exitCellsStatus || null,
            exitCellCount: Array.isArray(state.map.exitCells) ? state.map.exitCells.length : 0,
            latestMapUpdatesStale: !!state.latestMapUpdatesStale
        } : null,
        character: {
            identity: identity ? {
                id: identity.id ?? identity.actor_id ?? null,
                name: basic.name ?? identity.name ?? null,
                level: basic.level ?? identity.level ?? null,
                inventoryItemCount: inventory?.itemCount ?? (Array.isArray(identity.items) ? identity.items.length : null),
                stale: !!state.character.identityStale,
                observedAt: state.character.identityObservedAt ?? null
            } : null,
            position: state.character?.position || null,
            identitySource: state.character?.identitySource || null,
            loadingCompleteAt: state.character?.loadingCompleteAt ?? null,
            stats: state.character?.stats || null,
            statsObservedAt: state.character?.statsObservedAt ?? null,
            statsSource: state.character?.statsSource || null,
            statsActorId: state.character?.statsActorId ?? null,
            statsMapId: state.character?.statsMapId ?? null,
            statsStale: !!state.character?.statsStale,
            inventoryWeight: state.character?.inventoryWeight || null,
            inventoryWeightObservedAt: state.character?.inventoryWeightObservedAt ?? null,
            inventoryWeightStale: state.character?.inventoryWeightStale ?? null,
            inventory: inventory ? {
                items: enrichInventoryItems(inventory.items, itemCatalog),
                itemCount: inventory.itemCount ?? null,
                totalQuantity: inventory.totalQuantity ?? null,
                uidsByTemplateId: inventory.uidsByTemplateId || {},
                quantitiesByTemplateId: inventory.quantitiesByTemplateId || {},
                kamas: inventory.kamas ?? null,
                kamasStale: inventory.kamasStale !== false,
                snapshotObservedAt: inventory.snapshotObservedAt ?? null,
                kamasObservedAt: inventory.kamasObservedAt ?? null,
                updatedAt: inventory.updatedAt ?? null,
                source: inventory.source || null,
                stale: inventory.stale !== false,
                revision: inventory.revision ?? 0,
                lastMutation: inventory.lastMutation || null
            } : null,
            spellCount: Array.isArray(state.character?.spells) ? state.character.spells.length : null,
            spellsObservedAt: state.character?.spellsObservedAt ?? null,
            spellOptions: state.character?.spellOptions || null,
            specialization: state.character?.specialization || null,
            restrictions: state.character?.restrictions || null,
            mountXP: state.character?.mountXP || null
        },
        selfCandidate: worldSelfCandidate(state, processAccountId),
        selfIdentityConfirmed: !!state.character?.idKey && !!identity && state.character.identityStale !== true,
        actorPositionCount: Object.keys(state.actorPositions || {}).length,
        latestMovementRequest: state.latestMovementRequest || null,
        latestStateRoutes: Object.keys(state.latestStateByRoute || {}),
        latestStateByRouteStale: !!state.latestStateByRouteStale,
        captureErrors: state.captureErrors || 0
    };
}

function createAdapter(instances, options = {}) {
    if (!Array.isArray(instances)) {
        throw new ToolFailure('INVALID_INSTANCE_REGISTRY', 'The application did not provide a list of game instances to the MCP server.', 'Start MCP from the main application with its instances array; rebuild and restart the app if its components are from different versions.');
    }
    const logs = new Map();
    const dumps = createDumpStore(options.recordingRoot);
    const schemas = createSchemaInspector(options.protocolRoots);
    const knowledge = createKnowledgeCatalog({ bundledRoot: options.bundledKnowledgeRoot, knowledgeRoot: options.knowledgeRoot });
    const retroItems = createRetroItemCatalog({ file: options.retroItemsFile });
    const watched = new WeakSet();
    const containers = () => instances.map((instance, index) => {
        if (!instance || !instance.teamContainer || typeof instance.teamContainer !== 'object') {
            throw new ToolFailure('INSTANCE_CONTAINER_MISSING', `Game instance ${index} has no team container.`, NEXT_STEPS.list_contexts, { instanceIndex: index });
        }
        return instance.teamContainer;
    });
    const contextsOf = container => {
        if (!Array.isArray(container.vmContexts)) {
            throw new ToolFailure('VM_CONTEXT_LIST_UNAVAILABLE', 'The game container did not expose its VM context list.', NEXT_STEPS.list_contexts, { gameId: container.gameId });
        }
        return container.vmContexts;
    };
    const initialized = vm => !!(vm && (vm.initialized || (vm.initialized === undefined && vm.process && vm.client)));
    const scriptsOf = vm => {
        if (!Array.isArray(vm.instances)) throw new ToolFailure('VM_SCRIPT_LIST_UNAVAILABLE', 'The VM does not expose its running script list.', NEXT_STEPS.list_contexts, { hash: vm.hash });
        return vm.instances;
    };
    const processesOf = container => {
        if (Array.isArray(container.processList)) return container.processList;
        // Older containers expose the same process set as master + team.
        const team = container.team;
        if ('master' in container && Array.isArray(team)) {
            return [...new Set([container.master, ...team].filter(Boolean))];
        }
        throw new ToolFailure('PROCESS_LIST_UNAVAILABLE', 'The game container does not expose processList or the older master/team process interface.', NEXT_STEPS.list_contexts, { gameId: container.gameId });
    };
    const findContainer = gameId => {
        const available = containers();
        const index = available.findIndex((item, i) => (item.gameId ?? instances[i].gameId) === gameId);
        const container = available[index];
        if (!container) throw new ToolFailure('GAME_NOT_ACTIVE', `Game ${gameId} is not active in this application.`, 'Call list_contexts to see active games; start the application with the desired game selected.');
        return container;
    };
    const findVm = (gameId, hash) => {
        const vm = contextsOf(findContainer(gameId)).find(item => item && item.hash === hash && initialized(item));
        if (!vm) throw new ToolFailure('VM_CONTEXT_NOT_FOUND', 'The VM context was not found or is no longer connected.', 'Call list_contexts and select a current VM hash; check that MITM and the game connection are active.');
        if (!vm.process || !vm.client) throw new ToolFailure('VM_CONTEXT_INCOMPLETE', 'The selected VM is missing process or client information.', NEXT_STEPS.list_contexts, { gameId, hash });
        return vm;
    };
    const resolveRecordingTarget = ({ gameId, hash }) => {
        if (gameId !== undefined && hash) {
            const container = findContainer(gameId);
            return { gameId, hash, container, vm: findVm(gameId, hash) };
        }
        const matches = [];
        const available = containers();
        available.forEach((container, index) => {
            const candidateGameId = container.gameId ?? instances[index].gameId;
            if (gameId !== undefined && gameId !== candidateGameId) return;
            for (const vm of contextsOf(container)) {
                if (!initialized(vm) || !vm.client?.isAlive || (hash && vm.hash !== hash)) continue;
                if (!hash && vm.client.type !== 'world') continue;
                matches.push({ gameId: candidateGameId, hash: vm.hash, container, vm });
            }
        });
        if (matches.length !== 1) {
            if (matches.length === 0) throw new ToolFailure('RECORDING_CONTEXT_NOT_FOUND', 'No connected world context is available to record.', 'Connect the game world and retry; if multiple games are running, select the game and VM with list_contexts.');
            throw new ToolFailure('RECORDING_CONTEXT_AMBIGUOUS', 'More than one connected world context is available.', 'Use list_contexts and specify the desired gameId and VM hash.');
        }
        return matches[0];
    };
    const watch = vm => {
        if (watched.has(vm)) return;
        watched.add(vm);
        vm.on('output', entry => {
            let entries = logs.get(vm.hash);
            if (!entries) logs.set(vm.hash, entries = []);
            entries.push({ time: new Date().toISOString(), sourceId: entry.sourceId, api: entry.api, action: entry.action, level: entry.logType, output: String(entry.output ?? '').slice(0, 8192) });
            if (entries.length > 100) entries.shift();
        });
        vm.once('stopped', () => logs.delete(vm.hash));
    };
    const adapter = {
        listKnowledge(args) { return knowledge.list(args); },
        retroItem({ templateId }) {
            const catalog = retroItems.status();
            if (!catalog.available) throw new ToolFailure('RETRO_ITEM_CATALOG_UNAVAILABLE', catalog.error || 'The Retro item catalog is unavailable.', NEXT_STEPS.get_retro_item, { file: catalog.file });
            const item = retroItems.get(templateId);
            return { templateId: Number(templateId), found: !!item, item, catalog };
        },
        worldState({ gameId, hash, detail = 'summary' }) {
            const vm = findVm(gameId, hash);
            const scriptId = stateObserverScriptId(gameId, vm.client.type, vm.process.pid);
            const running = scriptsOf(vm).includes(scriptId);
            let state = null;
            if (typeof vm.getScriptCache === 'function') state = vm.getScriptCache(scriptId).world_state ?? null;
            else if (typeof vm.readCache === 'function') {
                const result = vm.readCache(scriptId, 'world_state');
                state = result.found ? result.value : null;
            } else throw new ToolFailure('CACHE_API_UNAVAILABLE', 'This VM does not expose the script Cache API.', 'Rebuild and restart the app with matching VM and MCP versions.');
            const view = detail === 'full' ? enrichFullWorldState(state, retroItems) : summarizeWorldState(state, vm.process.env?.ACCOUNT_ID, retroItems);
            const selfCandidate = worldSelfCandidate(state, vm.process.env?.ACCOUNT_ID);
            if (view && detail !== 'full') view.observer = { ...(view.observer || {}), running };
            return {
                gameId, hash, realm: vm.client.type, scriptId, observerRunning: running,
                observerBuild: state?.observer?.build ?? null,
                mappingStatus: liveMappingStatus(findContainer(gameId), vm),
                retroItemCatalog: retroItems.status(),
                selfCandidate,
                available: !!state,
                status: running ? (state?.freshness || 'awaiting_first_state_packet') : 'observer_not_running',
                detail,
                state: view
            };
        },
        async confirmSelfIdentity({ gameId, hash, actorId, characterName }) {
            const vm = findVm(gameId, hash);
            const scriptId = stateObserverScriptId(gameId, vm.client.type, vm.process.pid);
            if (!scriptsOf(vm).includes(scriptId)) throw new ToolFailure('STATE_OBSERVER_NOT_RUNNING', 'The automatic map-state observer is not running on this VM.', 'Update/rebuild/restart the app; do not substitute a temporary watcher.');
            const state = typeof vm.getScriptCache === 'function' ? vm.getScriptCache(scriptId).world_state :
                (typeof vm.readCache === 'function' ? vm.readCache(scriptId, 'world_state').value : null);
            if (!state) throw new ToolFailure('WORLD_STATE_UNAVAILABLE', 'The observer has no cached world state yet.', 'Wait for a current map snapshot, then read_world_state again.');
            const candidate = worldSelfCandidate(state, vm.process.env?.ACCOUNT_ID);
            const visibleNames = candidate?.nameCandidates || [];
            const visibleNameMismatch = visibleNames.length > 0 && !visibleNames.some(name => name.toLowerCase() === characterName.trim().toLowerCase());
            if (!candidate || accountKey(candidate.actorId) !== accountKey(actorId) ||
                visibleNameMismatch) {
                throw new ToolFailure('SELF_CANDIDATE_MISMATCH', 'The actor ID does not match the current unique account-matched map candidate, or its visible name conflicts with the user-confirmed name.', 'Use the current unique selfCandidate only; do not identify Self by cell alone.');
            }
            if (typeof vm.requestScript !== 'function') throw new ToolFailure('VM_SCRIPT_API_UNAVAILABLE', 'The VM does not expose live script requests.', 'Rebuild and restart the app with matching VM and MCP versions.');
            try {
                return { scriptId, ...(await vm.requestScript(scriptId, { operation: 'identify_self', actorId, characterName, confirmed: true }, 5000)) };
            } catch (error) {
                throw new ToolFailure('SELF_IDENTITY_CONFIRMATION_FAILED', `Could not attach the user-confirmed character to the current map actor: ${error.message}`, 'Refresh read_world_state; confirm a name/actor candidate from its current map snapshot.');
            }
        },
        getKnowledge(id) {
            const item = knowledge.get(id);
            if (!item) throw new ToolFailure('KNOWLEDGE_NOT_FOUND', 'The requested knowledge item is not installed or is invalid.', NEXT_STEPS.get_knowledge);
            return item;
        },
        list() {
            const available = containers();
            return instances.map(({ gameId, processName }, index) => {
                const c = available[index];
                try {
                    const processes = processesOf(c);
                    const contexts = contextsOf(c);
                    if (processes.some(p => !p || typeof p !== 'object')) {
                        throw new ToolFailure('INVALID_PROCESS_ENTRY', 'The game container returned an invalid process entry.', NEXT_STEPS.list_contexts, { gameId });
                    }
                    const activeContexts = contexts.filter(initialized);
                    for (const vm of activeContexts) {
                        if (!vm.process || !vm.client || typeof vm.hash !== 'string' || !vm.hash || !Array.isArray(vm.instances)) {
                            throw new ToolFailure('VM_CONTEXT_INCOMPLETE', 'An initialized VM is missing its hash, process, client or script information.', NEXT_STEPS.list_contexts, { gameId, hash: vm.hash });
                        }
                    }
                    return {
                        gameId, processName, listening: c.isListening, mitmEnabled: c.mitmEnabled,
                        protocolStatus: c.dofusProtocolStatus || null,
                        processes: processes.map(p => ({ id: p.id, pid: p.pid, index: p.index, ready: !!p.channel?.isReady, width: p.width, height: p.height })),
                        contexts: activeContexts.map(vm => ({ hash: vm.hash, id: vm.process.id, pid: vm.process.pid, index: vm.process.index, realm: vm.client.type, server: vm.client.server, connected: !!vm.client.isAlive, mappingStatus: liveMappingStatus(c, vm), scripts: vm.instances }))
                    };
                } catch (error) {
                    if (error instanceof ToolFailure) throw error;
                    throw new ToolFailure('INSTANCE_READ_FAILED', `Could not read the game instance: ${error?.message || String(error)}`, NEXT_STEPS.list_contexts, { gameId, processName });
                }
            });
        },
        mappings({ gameId, realm, query = '', offset = 0, limit = 50 }) {
            const c = findContainer(gameId);
            const mappings = gameId === 1 ? c.gameMappings?.[realm] : c.gameMappings;
            if (!mappings) throw new ToolFailure('MAPPINGS_UNAVAILABLE', 'Mappings are not available for this game and realm.', 'Enable MITM, wait for mapping initialization, and verify the selected game and realm.');
            const protocolStatus = gameId === 1 ? mappings.protocolStatus || c.dofusProtocolStatus || null : null;
            const needle = query.toLowerCase();
            const entries = [];
            if (gameId === 1) {
                for (const section of ['messages', 'fields', 'typeUrls', 'locals']) {
                    for (const [key, value] of Object.entries(mappings[section] || {})) {
                        if (!needle || `${key} ${json(value)}`.toLowerCase().includes(needle)) {
                            const entry = { section, key, value };
                            if (section === 'messages') {
                                const leaf = key.split('.').pop();
                                const url = `type.ankama.com/${leaf}`;
                                entry.mappingEvidence = mappings.typeEvidence?.[key] || null;
                                entry.confirmedForVersion = !!mappings.isPacketTypeConfirmed?.(url);
                                entry.confirmation = mappings.confirmedPacketTypes?.[url] || null;
                                entry.sendAllowed = !!mappings.isPacketTypeConfirmed?.(url, 'client_to_server');
                                entry.versionStatus = protocolStatus?.status || 'unverified';
                            } else if (section === 'fields') {
                                entry.fieldEvidence = mappings.fieldEvidence?.[key] || null;
                            }
                            entries.push(entry);
                        }
                    }
                }
                for (const value of mappings.unresolved || []) {
                    if (!needle || json(value).toLowerCase().includes(needle)) entries.push({ section: 'unresolved', value, confirmedForVersion: false, versionStatus: protocolStatus?.status || 'unverified' });
                }
            } else {
                for (const section of ['types', 'coreRoutes', 'handlers']) {
                    for (const [key, value] of Object.entries(mappings[section] || {})) {
                        if (!needle || `${key} ${json(value)}`.toLowerCase().includes(needle)) entries.push({ section, key, value });
                    }
                }
            }
            return { gameId, realm: gameId === 1 ? realm : null, protocolStatus, total: entries.length, offset, entries: entries.slice(offset, offset + limit) };
        },
        async inspectSchema({ gameId, realm, side, type, refresh }) {
            if (gameId !== 1) throw new ToolFailure('SCHEMA_UNSUPPORTED', 'Retro uses a text protocol rather than these Unity protobuf schemas.', 'Use search_mappings and the Retro parser/encoder for the selected game.');
            findContainer(gameId);
            try { return await schemas.inspect({ realm, side, type, refresh }); }
            catch (error) { throw new ToolFailure('SCHEMA_INSPECTION_FAILED', `Could not inspect the ${side} ${realm} schema: ${error.message}`, NEXT_STEPS.inspect_protocol_schema); }
        },
        run({ gameId, hash, scriptId, source }) {
            const vm = findVm(gameId, hash);
            if (!vm.client.isAlive) throw new ToolFailure('VM_DISCONNECTED', 'The selected VM client is disconnected.', 'Reconnect the game and use list_contexts to select its new VM hash.');
            if (scriptsOf(vm).includes(scriptId)) throw new ToolFailure('SCRIPT_ALREADY_RUNNING', 'The script is already running in this VM context.', 'Stop the existing script or choose a different script ID.');
            // ScriptVM's debug registry is keyed by script and account across realms.
            if (typeof vm.cacheKey !== 'function' || typeof vm.load !== 'function' || typeof vm.on !== 'function' || typeof vm.once !== 'function' || typeof vm.off !== 'function') throw new ToolFailure('VM_SCRIPT_API_UNAVAILABLE', 'The selected VM does not expose the script API expected by this MCP server.', NEXT_STEPS.list_contexts, { hash });
            const key = vm.cacheKey(scriptId);
            for (const c of containers()) for (const other of contextsOf(c)) {
                if (other !== vm && initialized(other)) {
                    if (typeof other.cacheKey !== 'function') throw new ToolFailure('VM_SCRIPT_API_UNAVAILABLE', 'Another active VM does not expose the script API needed to check account conflicts.', NEXT_STEPS.list_contexts, { hash: other.hash });
                    if (other.cacheKey(scriptId) === key && scriptsOf(other).includes(scriptId)) {
                        throw new ToolFailure('SCRIPT_ID_IN_USE', 'This script ID is already running for this account in another context.', 'Stop the existing script or choose a different script ID.');
                    }
                }
            }
            watch(vm);
            const newLogs = [];
            const capture = entry => {
                if (entry.sourceId === scriptId) newLogs.push({ sourceId: entry.sourceId, api: entry.api, action: entry.action, level: entry.logType, output: String(entry.output ?? '').slice(0, 8192) });
            };
            vm.on('output', capture);
            try { vm.load(source, scriptId); }
            catch (error) { throw new ToolFailure('SCRIPT_START_FAILED', `The VM could not start the script: ${error?.message || String(error)}`, 'Check the script syntax, selected context and read_logs; fix the cause before retrying.'); }
            finally { vm.off('output', capture); }
            const failure = newLogs.find(entry => entry.sourceId === scriptId && entry.api === 'vm' && entry.action === 'start' && entry.level === 'error');
            if (failure) throw new ToolFailure('SCRIPT_START_FAILED', `The script failed during startup: ${failure.output}`, 'Check the script and read_logs; fix the cause before retrying.');
            return { scriptId, running: scriptsOf(vm).includes(scriptId), logs: newLogs };
        },
        async stop({ gameId, hash, scriptId }) {
            const vm = findVm(gameId, hash);
            if (!scriptsOf(vm).includes(scriptId)) throw new ToolFailure('SCRIPT_NOT_RUNNING', 'The script is not running in this VM context.', 'Call list_contexts and select a running script ID.');
            if (typeof vm.stopScript !== 'function') throw new ToolFailure('VM_SCRIPT_API_UNAVAILABLE', 'The selected VM does not expose its stop-script API.', NEXT_STEPS.list_contexts, { hash });
            await vm.stopScript(scriptId, 'cancelled by MCP');
            return { stopped: true };
        },
        cache({ gameId, hash, scriptId, key }) {
            const vm = findVm(gameId, hash);
            if (typeof vm.readCache === 'function') return { scriptId, ...vm.readCache(scriptId, key) };
            if (typeof vm.getScriptCache !== 'function') throw new ToolFailure('CACHE_API_UNAVAILABLE', 'This VM does not expose the script cache API.', 'Rebuild and restart the app with matching VM and MCP versions.');
            const values = vm.getScriptCache(scriptId);
            if (key === undefined) return { scriptId, values };
            const found = Object.prototype.hasOwnProperty.call(values, key);
            return { scriptId, found, value: found ? values[key] : null };
        },
        async callScript({ gameId, hash, scriptId, request, timeoutMs }) {
            const vm = findVm(gameId, hash);
            if (typeof vm.requestScript !== 'function') throw new ToolFailure('VM_SCRIPT_API_UNAVAILABLE', 'The VM does not expose live script requests.', 'Rebuild and restart the app with matching VM and MCP versions.');
            try { return { scriptId, result: (await vm.requestScript(scriptId, request, timeoutMs)) ?? null }; }
            catch (error) { throw new ToolFailure('SCRIPT_REQUEST_FAILED', `The live script request failed: ${error?.message || String(error)}`, NEXT_STEPS.call_script); }
        },
        async startRecording(args = {}) {
            const { gameId: requestedGameId, hash: requestedHash, source, options: recorderOptions = {}, purpose = 'training' } = args;
            const target = resolveRecordingTarget({ gameId: requestedGameId, hash: requestedHash });
            const { gameId, hash, vm, container } = target;
            const suffix = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
            const scriptId = args.scriptId || `recorder-${gameId}-${vm.process.pid}-${suffix}`;
            const sessionId = args.sessionId || `recording-${gameId}-${vm.process.pid}-${suffix}`;
            if (!vm.client.isAlive) throw new ToolFailure('VM_DISCONNECTED', 'The selected VM client is disconnected.', 'Reconnect the game and select its new VM hash.');
            if (typeof vm.client.on !== 'function' || typeof vm.client.off !== 'function' || typeof vm.on !== 'function' || typeof vm.once !== 'function' || typeof vm.off !== 'function') throw new ToolFailure('VM_RECORDING_API_UNAVAILABLE', 'The selected VM cannot expose packet events.', NEXT_STEPS.list_contexts);
            const alreadyRunning = scriptsOf(vm).includes(scriptId);
            let recorderSource = source;
            if (!alreadyRunning && !recorderSource) {
                const bundledRoot = options.bundledKnowledgeRoot || __dirname;
                const recorderFile = path.join(bundledRoot, 'skills', 'organizer-dofus', 'scripts', 'recorder.js');
                try { recorderSource = fs.readFileSync(recorderFile, 'utf8'); }
                catch (error) { throw new ToolFailure('RECORDER_SOURCE_UNAVAILABLE', `The built-in recorder could not be loaded: ${error.message}`, 'Rebuild/restart the app with bundled recording tools, or provide recorder.js source.'); }
            }
            const protocolStatus = container.dofusProtocolStatus || null;
            const packetHistory = typeof vm.getPacketHistory === 'function' ? vm.getPacketHistory() : [];
            const packetHistoryDropped = Number(vm.packetHistoryDropped) || 0;
            let session;
            try { session = await dumps.start({ sessionId, scriptId, gameId, vm, container, purpose, protocolStatus, packetHistory, packetHistoryDropped }); }
            catch (error) {
                if (error.code === 'EEXIST') throw new ToolFailure('RECORDING_EXISTS', `Recording session '${sessionId}' already exists.`, 'Use a new session ID or query the existing recording.');
                throw new ToolFailure('RECORDING_START_FAILED', `Could not start the packet dump: ${error.message}`, NEXT_STEPS.start_recording);
            }
            try {
                let startedScript = false;
                if (!alreadyRunning) {
                    const configuredSource = `globalThis.RECORDER_OPTIONS = ${JSON.stringify({ ...recorderOptions, sessionId })};\n${recorderSource}`;
                    const result = adapter.run({ gameId, hash, scriptId, source: configuredSource });
                    if (!result.running) throw new Error('The recorder script stopped during startup.');
                    startedScript = true;
                }
                if (typeof vm.clearPacketHistory === 'function') vm.clearPacketHistory();
                return {
                    sessionId, gameId, hash, scriptId, purpose, protocolStatus, startedScript,
                    status: 'recording', startedAt: session.meta.startedAt,
                    preRollPacketCount: session.preRollPacketCount,
                    preRollDropped: session.preRollDropped,
                    dumpPath: require('node:path').join(session.dir, 'dumps.json')
                };
            } catch (error) {
                await session.close('failed').catch(() => { });
                throw new ToolFailure('RECORDER_START_FAILED', `The recording could not start: ${error?.message || String(error)}`, 'Check read_logs and the recorder script; use a new session ID to retry.');
            }
        },
        async confirmPacketMapping({ gameId, hash, sessionId, typeUrl, semanticType, direction, evidenceSeq, fields = {} }) {
            if (gameId !== 1) throw new ToolFailure('MAPPING_CONFIRMATION_UNSUPPORTED', 'Versioned packet mapping confirmation currently supports Unity only.', 'Use the Unity protocol recorder and current world/auth schemas.');
            if (!['client_to_server', 'server_to_client'].includes(direction)) throw new ToolFailure('INVALID_MAPPING_DIRECTION', 'Direction must be client_to_server or server_to_client.', 'Use the direction observed in the open recording session.');
            const vm = findVm(gameId, hash);
            const container = findContainer(gameId);
            const version = container.dofusProtocolStatus?.runtimeVersion;
            let recording;
            try { recording = await dumps.get(sessionId); }
            catch {
                throw new ToolFailure('OPEN_RECORDING_REQUIRED', 'To evaluate or confirm a packet mapping, open a learning/recording session first.', NEXT_STEPS.confirm_packet_mapping);
            }
            const meta = recording.meta;
            if (meta.status !== 'recording' || !recording.session || recording.session.closePromise) {
                throw new ToolFailure('OPEN_RECORDING_REQUIRED', 'This recording session is closed. Open a learning/recording session to evaluate or confirm a packet mapping.', NEXT_STEPS.confirm_packet_mapping);
            }
            if (!version) throw new ToolFailure('PROTOCOL_VERSION_UNAVAILABLE', 'The current Dofus runtime version is unavailable.', NEXT_STEPS.confirm_packet_mapping);
            if (meta.protocolVersion !== version || meta.gameId !== gameId || meta.realm !== vm.client.type || meta.hash !== hash) {
                throw new ToolFailure('RECORDING_SCOPE_MISMATCH', 'The open recording belongs to a different VM, realm or Dofus version.', 'Use an open recording on the current live VM and protocol version.');
            }
            const observedDirection = direction === 'client_to_server' ? 'out' : 'in';
            const observed = await dumps.query(sessionId, { direction: observedDirection, type: typeUrl, limit: 100, order: 'oldest' });
            const packet = observed.entries.find(entry => entry.seq === evidenceSeq);
            if (!packet) throw new ToolFailure('MAPPING_EVIDENCE_NOT_FOUND', `Packet sequence ${evidenceSeq} with type ${typeUrl} was not found in the requested direction.`, 'Query the open recording session and use an exact observed type, direction and sequence.');

            const mappings = container.gameMappings?.[vm.client.type];
            if (!mappings) throw new ToolFailure('MAPPINGS_UNAVAILABLE', 'Current realm mappings are unavailable.', NEXT_STEPS.search_mappings);
            const obfuscatedType = obfuscatedPathFor(mappings, typeUrl);
            if (!obfuscatedType) throw new ToolFailure('OBFUSCATED_TYPE_NOT_FOUND', `The current obfuscated schema has no type for ${typeUrl}.`, 'Export the current protocol and inspect the raw type in the open recording session.');
            let originalSchema, obfuscatedSchema;
            try {
                [originalSchema, obfuscatedSchema] = await Promise.all([
                    schemas.inspect({ realm: vm.client.type, side: 'original', type: semanticType }),
                    schemas.inspect({ realm: vm.client.type, side: 'obfuscated', type: obfuscatedType })
                ]);
            } catch (error) { throw new ToolFailure('MAPPING_SCHEMA_VALIDATION_FAILED', `Could not validate the selected types against current schemas: ${error.message}`, NEXT_STEPS.confirm_packet_mapping); }
            if (originalSchema.ambiguous || originalSchema.type?.kind !== 'message' || obfuscatedSchema.ambiguous || obfuscatedSchema.type?.kind !== 'message') {
                throw new ToolFailure('MAPPING_SCHEMA_AMBIGUOUS', 'Both semantic and obfuscated packet types must resolve to one message in the current schemas.', 'Use exact full type names from inspect_protocol_schema.');
            }
            const originalFields = new Map(originalSchema.type.fields.map(field => [field.name, field]));
            const rawFields = new Map(obfuscatedSchema.type.fields.map(field => [field.name, field]));
            const schemaWarnings = [];
            const observedPayload = packet.payload && typeof packet.payload === 'object' ? packet.payload : {};
            const wireFields = obfuscatedSchema.type.fields.map(field => {
                const observed = Object.prototype.hasOwnProperty.call(observedPayload, field.name);
                const value = observedPayload[field.name];
                const item = { name: field.name, number: field.number, type: field.type, repeated: field.repeated, observed };
                if (observed && ((field.type === 'bool' && value === false) ||
                    (['int32', 'uint32', 'sint32', 'fixed32', 'sfixed32', 'int64', 'uint64', 'sint64', 'fixed64', 'sfixed64', 'float', 'double'].includes(field.type) && value === 0) ||
                    (field.type === 'string' && value === ''))) item.observedDefault = value;
                return item;
            });
            for (const [semanticField, rawField] of Object.entries(fields)) {
                const original = originalFields.get(semanticField), raw = rawFields.get(rawField);
                if (!original || !raw) throw new ToolFailure('MAPPING_FIELD_NOT_FOUND', `Field mapping ${semanticField} -> ${rawField} does not exist in both current schemas.`, 'Inspect the current original/obfuscated schemas and use exact field names.');
                if (original.type !== raw.type || original.repeated !== raw.repeated) schemaWarnings.push(`${semanticField} (${original.type}${original.repeated ? '[]' : ''}) differs from ${rawField} (${raw.type}${raw.repeated ? '[]' : ''}); construct the confirmed raw shape, not the stale semantic encoder shape.`);
            }
            const registryFile = require('node:path').join(options.protocolRoots?.obfuscated || '', 'confirmed-packet-mappings.json');
            if (!options.protocolRoots?.obfuscated) throw new ToolFailure('MAPPING_REGISTRY_UNAVAILABLE', 'The app did not expose a writable versioned mapping registry.', 'Rebuild/restart MCP with the app protocol roots configured.');
            const confirmation = writeConfirmation({
                protocolRoot: options.protocolRoots.obfuscated, protocolVersion: version, realm: vm.client.type,
                typeUrl, obfuscatedType, semanticType: originalSchema.type.name, direction, fields, wireFields, sessionId, evidenceSeq
            });
            applyConfirmed(mappings, { [typeUrl]: confirmation }, version);
            const navigatorId = navigationScriptId(gameId, vm.client.type, vm.process.pid);
            let navigatorRefresh = { running: scriptsOf(vm).includes(navigatorId), refreshed: false };
            if (navigatorRefresh.running && typeof vm.requestScript === 'function') {
                try {
                    navigatorRefresh = { running: true, refreshed: true, result: await vm.requestScript(navigatorId, { operation: 'refresh_mappings' }, 5000) };
                } catch (error) {
                    navigatorRefresh = { running: true, refreshed: false, error: error.message };
                }
            }
            return { confirmation, protocolStatus: container.dofusProtocolStatus, schemaWarnings, registryFile, navigatorRefresh };
        },
        async stopRecording({ sessionId }) {
            let item;
            try { item = await dumps.get(sessionId); }
            catch (error) { throw new ToolFailure('RECORDING_NOT_FOUND', error.message, NEXT_STEPS.stop_recording); }
            if (!item.session) throw new ToolFailure('RECORDING_NOT_ACTIVE', 'This recording is not active in the current application.', 'Use query_recording to inspect its saved dump.');
            const session = item.session;
            try {
                if (!session.closePromise && scriptsOf(session.vm).includes(session.meta.scriptId)) await session.vm.stopScript(session.meta.scriptId, 'recording stopped');
                await session.close('stopped');
                return { sessionId, status: session.meta.status, packetCount: session.meta.packetCount, dumpPath: require('node:path').join(session.dir, 'dumps.json') };
            } catch (error) { throw new ToolFailure('RECORDING_STOP_FAILED', `Could not finish recording: ${error?.message || String(error)}`, 'Check the application log and preserve the existing dump.'); }
        },
        async listRecordings() { return dumps.list(); },
        async queryRecording({ sessionId, ...query }) {
            if (query.sinceMs !== undefined && query.untilMs !== undefined && query.sinceMs > query.untilMs) throw new ToolFailure('INVALID_TIME_RANGE', 'sinceMs is later than untilMs.', 'Provide a valid time range in Unix milliseconds.');
            try { return await dumps.query(sessionId, query); }
            catch (error) { throw new ToolFailure('RECORDING_QUERY_FAILED', `Could not query recording: ${error?.message || String(error)}`, 'Check the session ID, dump file and application log.'); }
        },
        closeRecordings() { return dumps.closeAll(); },
        packetEvidence({ detail = 'summary', ...args }) {
            const vm = findVm(args.gameId, args.hash);
            if (typeof vm.getScriptCache !== 'function') throw new ToolFailure('CACHE_API_UNAVAILABLE', 'This VM does not expose the script cache API.', 'Rebuild and restart the app with matching VM and MCP versions.');
            if (args.sinceMs !== undefined && args.untilMs !== undefined && args.sinceMs > args.untilMs) throw new ToolFailure('INVALID_TIME_RANGE', 'sinceMs is later than untilMs.', 'Provide a valid time range in Unix milliseconds.');
            const state = vm.getScriptCache(args.scriptId).recorder;
            if (!state || !Array.isArray(state.windows)) throw new ToolFailure('RECORDER_EVIDENCE_UNAVAILABLE', 'The selected script has no recorder evidence in Cache.', 'Start the recorder on this VM, wait for relevant packets, and use its script ID.');
            const result = inspectPacketEvidence(state, args);
            if (args.gameId === 1) {
                const mappings = findContainer(args.gameId).gameMappings?.[vm.client.type] || vm.client.mappings;
                for (const entry of result.entries) {
                    const leaf = String(entry.type || '').split('/').pop();
                    const info = mappings?.typeUrls?.[leaf];
                    const unresolved = Array.isArray(mappings?.unresolved) ? mappings.unresolved.find(item => item && (item.leaf === leaf || (info?.obf && item.obf === info.obf))) : null;
                    const obfuscated = info?.obf || unresolved?.obf;
                    entry.mapping = {
                        obfuscatedType: obfuscated || null,
                        mappedType: obfuscated ? mappings?.messages?.[obfuscated] || null : null,
                        fields: obfuscated ? { ...(mappings?.fields?.[obfuscated] || {}) } : {},
                        candidates: Array.isArray(unresolved?.candidates) ? unresolved.candidates.filter(Boolean).slice(0, 10).map(candidate => ({ original: candidate.orig, score: candidate.score })) : []
                    };
                }
            }
            if (detail !== 'full') {
                result.entries = result.entries.map(entry => ({
                    windowStart: entry.windowStart,
                    type: entry.type,
                    mappedType: entry.mappedType,
                    handler: entry.handler,
                    direction: entry.direction,
                    firstAt: entry.firstAt,
                    lastAt: entry.lastAt,
                    count: entry.count,
                    fieldCandidateCount: entry.fieldCandidates?.length || 0,
                    valueEvidenceCount: entry.valueEvidence?.length || 0,
                    mapping: entry.mapping || null
                }));
            }
            return result;
        },
        logs({ gameId, hash, scriptId }) {
            findVm(gameId, hash);
            return (logs.get(hash) || []).filter(entry => !scriptId || entry.sourceId === scriptId);
        },
        async processAction({ gameId, pid, action, args = [] }) {
            const container = findContainer(gameId);
            const p = typeof container.getByPid === 'function' ? container.getByPid(pid) : processesOf(container).find(item => item.pid === pid);
            if (!p) throw new ToolFailure('PROCESS_NOT_FOUND', 'The process was not found in the selected game.', 'Call list_contexts and choose a current PID for this game.');
            const methods = { click: 'click', raw_click: 'ClickRawWindowAt', type: 'type', hide: 'hide', show: 'show', resize: 'resize', close: 'close' };
            if (typeof p[methods[action]] !== 'function') throw new ToolFailure('PROCESS_ACTION_UNAVAILABLE', `The process does not support the '${action}' action.`, 'Check the selected game and rebuild the app if its process interface is outdated.');
            try { await p[methods[action]](...args); }
            catch (error) { throw new ToolFailure('PROCESS_ACTION_FAILED', `The '${action}' action failed: ${error?.message || String(error)}`, 'Check the process readiness and application log before retrying.'); }
            return { ok: true };
        }
    };
    return adapter;
}

const context = {
    gameId: z.number({ required_error: 'gameId is required: use 1 for Unity or 101 for Retro.', invalid_type_error: 'gameId must be a number: 1 for Unity or 101 for Retro.' }).int().refine(value => value === 1 || value === 101, 'gameId must be 1 (Unity) or 101 (Retro).'),
    hash: z.string({ required_error: 'VM hash is required; call list_contexts.' }).min(1, 'VM hash must not be empty; call list_contexts.')
};
const scriptId = z.string({ required_error: 'scriptId is required.' }).regex(SCRIPT_ID, 'scriptId must be 1–64 letters, digits, underscores or hyphens.');

function createMcpServer(adapter) {
    const server = new McpServer({ name: 'organizer-dofus', version: '1.5.0' }, {
        instructions: [
            'Use list_knowledge/get_knowledge only when the task needs a specific gameplay procedure or helper. Answer simple capability/status questions directly without tools. Fetch one relevant skill and only the helper needed for the requested action; do not load broad recording or navigation guides for a simple question.',
            'Investigation is recording-scoped. Outside an open recording, give fast operational answers/actions using fresh cached state and already-confirmed mappings only. Do not call search_mappings, inspect_protocol_schema or packet_evidence, compare packet dumps, or explore hypotheses. If an unknown mapping or behavior blocks the action, say “To investigate this, open a recording session” and stop investigating. Inside an open recording, keep investigation narrow to the demonstrated action and exact packets.',
            'Fast path for simple movement: if the current World VM hash and state are already fresh in this conversation, reuse them; do not repeat list_contexts/read_world_state or fetch knowledge for a single cell move or one directional map hop. Run a small Agent.onRequest handler that awaits Map.move/Map.changeMap, invoke it once with call_script, then stop the handler. Map APIs use the auto-started persistent navigator. A completed result with the final map ID confirms a finite map route; reread state only if the result is incomplete or the next action needs the new position. Load navigating guidance for multi-hop/destination routes, cycles, or unresolved assets only.',
            'Answer capability questions like “do you know how to move?” directly without tools. If the user asks what you are doing or why you are stuck, pause the workflow and answer from the last verified state before using more tools. For an actual movement request, use the existing live context/state and only the relevant helper. Confirm observerRunning=true and observerBuild=6. For Unity startup, use fresh CharacterSelectionEvent identity/basic data, CharacterCharacteristicsEvent.stats, and MapComplementaryInformationEvent plus the matching actor for initial position; do not reuse stale character identity/stats after reconnect. For Retro startup, use the incoming Account.onCharacterSelected data for selected identity/basic data and the complete inventory snapshot, Account.onStats when it is actually observed for stats and kamas, GDM for map ID, and the matching GM actor for initial cell/direction; do not wait for a manual move when those fresh same-connection packets establish Self. Treat the live Retro inventory as authoritative only while inventory.stale=false; resolve current UIDs from template IDs after every reconnect and account for Items.onAdd/onChange/onRemove/onQuantity/onMovement mutations. Otherwise, if character.identity is missing but the user explicitly provides their character name and the current selfCandidate is a unique process-account match, call confirm_self_identity once with its actorId and the provided name; if the candidate contains visible names, they must agree. A failed confirmation leaves identity unresolved; do not claim it succeeded, retry repeatedly or infer Self from cell alone. The state observer consumes the live mapping instance but does not validate or curate mappings. Never send an unconfirmed candidate; an exact type with sendAllowed=true for the installed runtime may be used. Mapping evaluation belongs inside an explicitly open learning/recording session; if none is open, tell the user to open a recording session. Do not start a separate mapping-only recording.',
            'ProtoMapper typeEvidence methods such as deterministic, propagate, fuzzy-weak and llm are hypotheses, not send permission. Only inside an open recording, use search_mappings/inspect_protocol_schema to evaluate the demonstrated packet and inspect its sendAllowed status. Send only when sendAllowed is true. Confirmation is saved for and reused with that game protocol version. Read versioned-packet-mappings.md for the exact workflow.',
            'If the user asks only to open a recording session, call start_recording directly; it chooses the sole connected world VM, generates IDs and loads the built-in recorder. Do not load training/learning guides, create a journal, list old recordings, or poll logs/status after a successful start. Load recording/learning guidance only when the user asks to learn/evaluate an activity. Mapping evaluation remains inside that open session: use query_recording for the exact evidence and confirm before stopping it. If a recording was not requested/opened, tell the user to open one. For packet analysis, use compact packet_evidence first, then query_recording filtered by exact type/direction; request full evidence only for specific field samples. Attribute a movement event to Self only when its actor ID exactly matches confirmed Self; same cell or close timing is not enough. Use the supplied persistent navigation controller; never write an ad hoc packet sender. If required data/tools are unavailable, state that blocker instead of inventing a controller.',
            'For Unity map actions, use the injected Map API and its auto-started persistent navigator. Map.move({target}) moves to a cell; Map.move({random:true,count:n}) or Map.move({targets:[...]}) executes a same-map sequence in one awaited call, replanning from each confirmed position and waiting 500 ms per traversed movement-event cell before the next request. On intermediate map arrivals, wait 2.5 seconds for rendering, then plan directly from the confirmed arrival cell to the next exit. Finite Map.changeMap routes await the final map arrival; it accepts a destination map ID, directions, mapIds or until-direction route. For Retro, Map.exitCells() preloads directional exit candidates with each GDM; use Map.changeMap({direction}) or an exact directions list to select reachable candidates and wait for live GDM/GDK arrival. The returned destination map ID is learned live; targetMapId/mapIds optionally assert expectations. Asset edge labels are candidates, not proof of a neighbor transition. These methods return promises: await them. A run_script lifecycle result only describes script execution, not movement success. For a batch, verify movesCompleted equals the request count; for a finite map route, report success only after final arrival is confirmed. An unbounded cyclic route may return in progress, so never report success unless the navigator completes at the requested destination/stop condition. Do not fetch/run a planner or create a controller. Reuse fresh cached state. If a confirmed mapping, identity, or map asset is missing, state the exact blocker; packet/schema investigation must wait for an open recording.',
            'Retro smithmagic exposes exactly four agent actions through the injected FM API: FM.runPrepForItem(options), FM.runStrategyForItem(options), FM.runTrainingForItems(options), and FM.getStats({stage}). Do not call low-level exchange, bank, market, planning, or budget methods directly. Each requested operation uses a Session Total Budget for actual Kamas outflow, including Zaapi fees. For training, the default session ceiling is maxItemUpBudgetKamas multiplied by selected item count; sessionBudgetKamas (budgetKamas compatibility alias) may set it explicitly. All session cash remains capped by the live wallet and the hard 1,000,000-Kamas maximum; no option may raise it. Rune bundle total-price caps remain fixed at x1: 10,000 Kamas, x10: 50,000 Kamas, and x100: 400,000 Kamas. One prep signal computes required stock from the item catalog with every item stat treated as zero, plans all legal rune tiers, applies a minimum stock of 30 units per relevant rune template, opens a fresh bank session and waits for a settled full storage list, withdraws confirmed available stock, then buys remaining deficits under those caps. Fixed effects such as Range include their restoration rune (Rune Po); x1 purchases are used only when the listed x10 bundle total exceeds 50,000 Kamas. One strategy signal prepares the selected item tool and starts its persistent response-driven optimizer. One runTrainingForItems signal selects and runs a requested item batch sequentially in the FM controller, archiving each terminal run and full fusion snapshots without outer-agent polling/steering; it continues after nonfatal per-item terminals and only halts the batch on fatal unsafe state. Use getStats for complete inventory/item stats, target plan, bank/market status, preparation progress/results, strategy and training-batch progress/results, Kamas and pod capacity. Prep does not read live target-item stats; strategy does. Writes use only structured sends authorized by the active Retro mapping. Never construct raw GA/EM/EK/ER/EH packets or send them directly.',
            'For multi-item Retro smithmagic training, archive every terminal per-item result and keep the requested batch moving. The batch coordinator runs one bounded strategy per selected UID: target_reached, item_up_budget_exhausted, no_legal_rune, timeouts and restock blockers are recorded for that item, then it safely clears the exchange and advances to the next item. Do not launch manual per-item retries from the outer agent. Continue only while fresh FM.getStats confirms inventoryStale=false, pending=null, optimizer idle, and no stale/different target UID in the exchange. Halt the entire batch only for fatal unsafe conditions such as disconnection/stale state, unverified mapping, ambiguous pending writes, or unusable UID identity.',
            'Retro smithmagic strategy defaults to targetPercentOfMax=95 and accepts 95–100. Its item-up budget is separate from the Session Total Budget: value each consumed rune at the current server-scoped last confirmed purchase price (unknown prices conservatively use the 10,000-Kamas hard unit cap), accumulate by rune template, and stop before maxItemUpBudgetKamas is exceeded. Rasboulaire template 8856 defaults to a 120,000-Kamas item-up ceiling; pass maxItemUpBudgetKamas in each new strategy/training request to set its non-negative safe-integer ceiling. A training batch without an explicit sessionBudgetKamas defaults to maxItemUpBudgetKamas times selected item count, capped by wallet and 1,000,000 Kamas. Reuse the returned itemBudgetId when resuming the same logical item so replacement UIDs and new runIds do not reset consumed-rune cost; a resumed batch must retain its saved item-up and session cash caps. Market bundle caps remain fixed. Include itemUpBudget and consumed-rune counts/costs in strategy comparisons.',
            'Use source returned by get_knowledge for downloaded game helpers. For a simple one-off Map API action, an inline short Agent.onRequest handler is enough; run it in the selected VM and await it with call_script rather than fetching a helper. Keep agent-host Node.js helpers in the client runtime and pass their output to the game VM only when the skill documents that workflow.',
            'Keep the live workflow small: select one current world context, use one capture script when needed, then one persistent navigator. Do not create repeated diagnostic scripts or poll contexts with sleeps; report a missing world context and wait for the user to connect.',
            'If list_knowledge or get_knowledge is absent from the connected server tool list, this is an outdated Organizer-Dofus MCP server. Stop before gameplay, ask the operator to update/rebuild and restart the application hosting MCP, then reconnect the MCP client. Restarting only the client does not update the server.',
            'After reading a skill, revalidate only the technical fact needed for the next action. Reuse fresh context/state; do not repeat list_contexts, fetch full world snapshots or search mappings unless the required data is absent, stale or unresolved.'
        ].join('\n')
    });
    function tool(name, description, inputSchema, fn, readOnly = false, rawText = false) {
        server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly } }, async args => {
            try {
                const result = await fn(args);
                if (rawText) {
                    const { content: text, ...metadata } = result;
                    return { content: [{ type: 'text', text: String(text ?? '') }], structuredContent: metadata };
                }
                return { content: [{ type: 'text', text: json(result) ?? 'null' }] };
            } catch (error) {
                const info = errorInfo(name, error, args);
                return { isError: true, content: [{ type: 'text', text: errorText(info) }], structuredContent: { error: info } };
            }
        });
    }
    tool('list_contexts', 'List active games, processes and live VM contexts. Use a VM hash to select a connection.', {}, () => adapter.list(), true);
    tool('clock', 'Read the application host clock for correlating observations with player comments. Returns Unix milliseconds and UTC time.', {}, () => {
        const unixMs = Date.now();
        return { unixMs, utc: new Date(unixMs).toISOString() };
    }, true);
    tool('list_knowledge', 'MCP-first entry point for gameplay knowledge. Use a short skill/helper filename or distinctive term, optionally filter kind/game, then call get_knowledge only for relevant items. Search is token-ranked; an exact filename returns exact matches first.', {
        query: z.string().max(200).default(''), kind: z.enum(['skill', 'record', 'helper']).optional(), game: z.enum(['unity', 'retro']).optional(), version: z.string().min(1).max(100).optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50)
    }, args => adapter.listKnowledge(args), true);
    tool('get_knowledge', 'Download one complete skill, portable record or helper by its list_knowledge ID. The result text is the artifact itself; metadata is separate. Game-VM JavaScript can be passed to run_script; Node.js helpers run on the agent host as documented. This tool does not execute source.', {
        id: z.string().regex(/^(skill|record|helper)-(bundled|admin)-[a-f0-9]{24}$/)
    }, args => adapter.getKnowledge(args.id), true, true);
    tool('get_retro_item', 'Look up one cached Dofus Retro item definition by stable template ID. The catalog is loaded once per Organizer-Dofus process from ~/.dofus-organizer/items.json.', {
        templateId: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)])
    }, args => adapter.retroItem(args), true);
    tool('read_world_state', 'Read the automatically maintained per-VM map/character state. Defaults to a compact summary for quick movement decisions; set detail="full" to retrieve the complete cached map snapshot and actor data. This does not create a packet dump or start a script.', {
        ...context, detail: z.enum(['summary', 'full']).default('summary')
    }, args => adapter.worldState(args), true);
    tool('confirm_self_identity', 'Confirm the current unique process-account-matched map actor as Self using a character name the user has explicitly provided. If the map exposes visible actor names, they must agree. Updates the observer identity and position cache; does not send a game packet.', {
        ...context,
        actorId: z.union([z.number().int(), z.string().min(1).max(100), z.object({ low: z.number().int(), high: z.number().int() })]),
        characterName: z.string().min(1).max(200)
    }, args => adapter.confirmSelfIdentity(args));
    tool('search_mappings', 'During an open recording, search live Unity mappings including unresolved candidates, or Retro routes and handlers. Paginated; an unmapped candidate is not a confirmed mapping.', {
        gameId: context.gameId, realm: z.enum(['auth', 'world']).default('world'), query: z.string().max(200).default(''), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50)
    }, args => adapter.mappings(args), true);
    tool('inspect_protocol_schema', 'During an open recording, inspect a Unity original or current obfuscated protobuf type: field numbers, types, repeated/map/oneof information or enum values. Schema-only; does not map using packet dumps.', {
        gameId: context.gameId, realm: z.enum(['auth', 'world']), side: z.enum(['original', 'obfuscated']), type: z.string().min(1).max(500), refresh: z.boolean().default(false)
    }, args => adapter.inspectSchema(args), true);
    tool('run_script', 'Run JavaScript in one live game VM. Source uses the VM sandbox APIs; scriptId scopes persistent Cache. Handlers or timers keep the script running.', {
        ...context, scriptId, source: z.string().min(1).max(65536)
    }, args => adapter.run(args));
    tool('stop_script', 'Stop a running script in a live VM.', { ...context, scriptId }, args => adapter.stop(args));
    tool('read_cache', 'Read a key or all values from the selected script/account Cache while the script is running or after it stopped. This does not stop the script.', { ...context, scriptId, key: z.string().max(500).optional() }, args => adapter.cache(args), true);
    tool('call_script', 'Send a request to a running Agent.onRequest handler and await its response without stopping the script. Useful for awaiting one-off Map API actions.', { ...context, scriptId, request: z.unknown(), timeoutMs: z.number().int().min(1).max(60000).default(10000) }, args => adapter.callScript(args));
    tool('start_recording', 'Open a learning/recording session. If gameId/hash and IDs are omitted, selects the only connected world VM, creates script/session IDs, and loads the built-in recorder. Captures client-outgoing and server-incoming packets; packet mappings may be evaluated and confirmed while it remains open.', {
        gameId: context.gameId.optional(), hash: context.hash.optional(), scriptId: scriptId.optional(),
        sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
        source: z.string().min(1).max(65536).optional(), options: z.record(z.unknown()).optional()
    }, args => adapter.startRecording(args));
    tool('confirm_packet_mapping', 'Evaluate and confirm an agent-reviewed packet type and optional field mapping from an exact packet sequence in the same open learning/recording session. Saves the confirmation for this game protocol version.', {
        ...context, sessionId: scriptId, typeUrl: z.string().regex(/^type\.ankama\.com\/[a-zA-Z0-9_.]+$/), semanticType: z.string().min(1).max(500),
        direction: z.enum(['client_to_server', 'server_to_client']), evidenceSeq: z.number().int().positive(), fields: z.record(z.string().min(1).max(200)).default({})
    }, args => adapter.confirmPacketMapping(args));
    tool('stop_recording', 'Stop an active recording, stop its script and flush its packet dump.', { sessionId: scriptId }, args => adapter.stopRecording(args));
    tool('list_recordings', 'List active and saved packet-dump sessions, including their server-side paths.', {}, () => adapter.listRecordings(), true);
    tool('query_recording', 'Query captured packets without stopping an open recording. Historical dumps are for explicit replay-analysis requests. Use exact type/direction/time filters; results are paginated by sequence.', {
        sessionId: scriptId, direction: z.enum(['in', 'out', 'unknown']).optional(), type: z.string().min(1).max(500).optional(), contains: z.string().min(1).max(1000).optional(), sinceMs: z.number().int().min(0).optional(), untilMs: z.number().int().min(0).optional(), cursor: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(100).default(20), order: z.enum(['newest', 'oldest']).default('newest')
    }, args => adapter.queryRecording(args), true);
    tool('packet_evidence', 'During an open recording, inspect bounded field evidence and mapping hypotheses. Defaults to a compact summary; use detail="full" only when exact field samples are needed. Filter by type and time.', {
        ...context, scriptId, type: z.string().min(1).max(200).optional(), sinceMs: z.number().int().min(0).optional(), untilMs: z.number().int().min(0).optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(5), detail: z.enum(['summary', 'full']).default('summary')
    }, args => adapter.packetEvidence(args), true);
    tool('read_logs', 'Read up to 100 recent VM output entries observed since this MCP server started watching the VM. Logs are cleared on disconnect.', { ...context, scriptId: scriptId.optional() }, args => adapter.logs(args), true);
    tool('process_action', 'Control a process window. click/raw_click and resize take two numeric args; type takes one string; hide/show/close take none.', {
        gameId: context.gameId, pid: z.number().int(), action: z.enum(['click', 'raw_click', 'type', 'hide', 'show', 'resize', 'close']), args: z.array(z.union([z.string(), z.number()])).max(2).default([])
    }, args => {
        const a = args.args;
        const valid = ['click', 'raw_click', 'resize'].includes(args.action) ? a.length === 2 && a.every(n => typeof n === 'number' && Number.isFinite(n)) : args.action === 'type' ? a.length === 1 && typeof a[0] === 'string' : a.length === 0;
        if (!valid) throw new ToolFailure('INVALID_ACTION_ARGUMENTS', `Invalid arguments for process action '${args.action}'.`, 'Use two numeric arguments for click, raw_click or resize; one string for type; and no arguments for hide, show or close.');
        return adapter.processAction(args);
    });
    server.registerResource('contexts', 'organizer://contexts', { description: 'Current game processes and VM contexts', mimeType: 'application/json' }, async uri => {
        try { return { contents: [{ uri: uri.href, mimeType: 'application/json', text: json(adapter.list()) }] }; }
        catch (error) {
            const info = errorInfo('organizer://contexts', error);
            throw new McpError(ErrorCode.InternalError, errorText(info), info);
        }
    });
    server.registerResource('knowledge', 'organizer://knowledge', { description: 'First page of the reusable knowledge catalog; use list_knowledge for search and pagination.', mimeType: 'application/json' }, async uri => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: json(adapter.listKnowledge({})) }] }));
    server.registerResource('knowledge-item', new ResourceTemplate('organizer://knowledge/{id}', { list: undefined }), { description: 'Read an installed knowledge item by the ID returned in the catalog.' }, async (uri, variables) => {
        try {
            const item = adapter.getKnowledge(variables.id);
            return { contents: [{ uri: uri.href, mimeType: item.mimeType, text: item.content }] };
        } catch (error) {
            const info = errorInfo('organizer://knowledge/{id}', error);
            throw new McpError(ErrorCode.InvalidParams, errorText(info), info);
        }
    });
    return server;
}

function startServer({ instances, token, port = 38471, recordingRoot, protocolRoots, bundledKnowledgeRoot, knowledgeRoot, retroItemsFile }) {
    if (typeof token !== 'string' || token.length < 24) throw new Error('MCP token must contain at least 24 characters.');
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid MCP port.');
    const adapter = createAdapter(instances, { recordingRoot, protocolRoots, bundledKnowledgeRoot, knowledgeRoot, retroItemsFile });
    const expected = Buffer.from(`Bearer ${token}`);
    const server = http.createServer(async (req, res) => {
        const fail = (status, code, message) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
        const host = req.headers.host || '';
        const supplied = Buffer.from(req.headers.authorization || '');
        // if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) || req.headers.origin || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
            fail(403, -32000, 'MCP authentication failed. Supply the same bearer token configured in ORGANIZER_MCP_TOKEN.');
            return;
        }
        if (req.url !== '/mcp') return fail(404, -32000, 'Unknown MCP endpoint. Use /mcp.');
        if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            return fail(405, -32000, 'This stateless MCP endpoint accepts POST requests.');
        }
        let stage = 'reading the request';
        try {
            let size = 0;
            const chunks = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > MAX_BODY) return fail(413, -32000, `MCP request exceeds the ${MAX_BODY}-byte limit.`);
                chunks.push(chunk);
            }
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
            catch { return fail(400, -32700, 'The MCP request body is not valid JSON.'); }
            stage = 'initializing the MCP transport';
            const mcp = createMcpServer(adapter);
            const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
            res.on('close', () => { mcp.close().catch(() => { }); });
            await mcp.connect(transport);
            stage = 'handling the MCP request';
            await transport.handleRequest(req, res, body);
        } catch (error) {
            console.error(`[MCP] ${stage} failed:`, error);
            if (!res.headersSent) fail(500, -32603, `MCP failed while ${stage}: ${error?.message || String(error)}. Check the application log for details.`);
        }
    });
    server.on('close', () => { adapter.closeRecordings().catch(error => console.error('[MCP] closing recordings failed:', error.message)); });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', () => {
            server.off('error', reject);
            server.on('error', error => console.error('[MCP] server error:', error.message));
            resolve(server);
        });
    });
}

module.exports = { startServer, createAdapter, createMcpServer };
