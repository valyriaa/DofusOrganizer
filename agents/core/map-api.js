'use strict';

const { getMapAssets } = require('./map-assets');
const { getRetroMapAssets } = require('./retro-map-assets');

const MAX_BATCH_MOVES = 100;
const MAX_RETRO_MOVE_ATTEMPTS = 4;
const RETRO_MOVE_RETRY_DELAYS_MS = [250, 500, 1000];
const RETRO_MOVE_LATE_CONFIRMATION_GRACE_MS = 1500;

function actorParts(value) {
    if (value && Number.isInteger(value.low) && Number.isInteger(value.high)) return { low: value.low, high: value.high };
    if (Number.isSafeInteger(value)) {
        const high = Math.floor(value / 4294967296);
        return { low: value - high * 4294967296, high };
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value)) return actorParts(Number(value));
    return null;
}

function currentWorldState(getState) {
    const state = getState();
    const startedAt = state?.connection?.sessionStartedAt || 0;
    const position = state?.character?.position;
    const mapIsFresh = state?.map && !state.map.stale && Number.isFinite(state.map.observedAt) &&
        state.map.observedAt >= startedAt && state.map.mapId === state.currentMapId;
    const positionIsFresh = state?.character?.idKey && position && !position.stale &&
        position.mapId === state.currentMapId && Number.isInteger(position.cellId) &&
        Number.isFinite(position.observedAt) && position.observedAt >= startedAt;
    const pendingRequest = state?.latestMovementRequest;
    if (!mapIsFresh || !positionIsFresh ||
        (pendingRequest && pendingRequest.mapId === state.currentMapId && pendingRequest.observedAt > position.observedAt)) {
        throw new Error('Map API needs a fresh map snapshot and confirmed Self position; wait for any pending move to be acknowledged.');
    }
    return state;
}

function movementProtocol(mappings) {
    const runtimeVersion = mappings?.protocolStatus?.runtimeVersion;
    const record = Object.values(mappings?.confirmedPacketTypes || {}).find(item =>
        item && item.protocolVersion === runtimeVersion && item.direction === 'client_to_server' &&
        item.semanticType?.split('.').pop() === 'MapMovementRequest');
    const cellsField = record?.fields?.cells;
    const mapField = record?.fields?.map_id;
    if (!record || !cellsField || !mapField) {
        throw new Error('Map movement is not confirmed for this runtime. To investigate it, open a recording session.');
    }
    const change = Object.values(mappings?.confirmedPacketTypes || {}).find(item =>
        item && item.protocolVersion === runtimeVersion && item.direction === 'client_to_server' &&
        /MapChange.*Request$/.test(item.semanticType?.split('.').pop() || '') &&
        (item.fields?.map_id || item.fields?.mapId || item.fields?.destination_map_id));
    const wireFields = record.wireFields || [];
    const mapWireField = wireFields.find(field => field.name === mapField);
    const cautiousField = record.fields.cautious || wireFields.find(field => field.type === 'bool' && field.observed &&
        !Object.values(record.fields).includes(field.name))?.name;
    const cautious = wireFields.find(field => field.name === cautiousField);
    return {
        movementType: record.typeUrl,
        movementCellsField: cellsField,
        movementMapField: mapField,
        mapFieldEncoding: mapWireField?.type === 'string' ? 'string' : mapWireField && !/64|fixed64/.test(mapWireField.type) ? 'number' : 'long',
        ...(cautiousField ? { movementCautiousField: cautiousField, movementCautiousValue: cautious?.observedDefault ?? false } : {}),
        ...(change ? {
            changeType: change.typeUrl,
            changeDestinationField: change.fields.map_id || change.fields.mapId || change.fields.destination_map_id
        } : {}),
        runtimeVersion
    };
}

function seedFromState(state) {
    const identity = state.character?.identity;
    const actorId = actorParts(identity?.id ?? identity?.actor_id);
    const position = state.character?.position;
    if (!state.character?.idKey || !actorId || !position || position.stale || position.mapId !== state.currentMapId || position.cellId == null) {
        throw new Error('Map movement needs a fresh position for confirmed Self.');
    }
    const selfKey = state.character.idKey;
    const actorPositions = Object.entries(state.actorPositions || {})
        .filter(([key, value]) => key !== selfKey && Number.isInteger(value?.cellId))
        .map(([, value]) => ({ cellId: value.cellId }));
    const interactiveCells = (state.map.snapshot?.interactive_elements || [])
        .map(item => item?.cell_id)
        .filter(Number.isInteger);
    return {
        actorLow: actorId.low,
        actorHigh: actorId.high,
        seed: { mapId: state.currentMapId, position, actorPositions, interactiveCells }
    };
}

function createUnityMapApi({ vm, gameId, realm, pid, getState, mappings, requestNavigator }) {
    const assets = getMapAssets();
    const requireNavigator = async () => {
        if (!vm.instances.includes(`organizer-navigation-${gameId}-${realm}-${pid}`)) {
            throw new Error('Persistent navigator is not running in this VM. Rebuild/restart the app to load the built-in Map API.');
        }
        return requestNavigator;
    };
    function routeOptions(options = {}) {
        const state = currentWorldState(getState);
        const mapId = options.mapId ?? state.currentMapId;
        const start = options.start ?? state.character?.position?.cellId;
        if (!Number.isInteger(start)) throw new Error('Map path planning needs the current confirmed Self cell.');
        const actorBlocked = Object.values(state.actorPositions || {}).map(item => item?.cellId)
            .filter(cell => Number.isInteger(cell) && cell !== start);
        const elementBlocked = [...(state.map.snapshot?.stated_elements || []), ...(state.map.snapshot?.interactive_elements || [])]
            .map(item => item?.cell_id).filter(Number.isInteger);
        const blocked = options.blocked ?? [...new Set([...actorBlocked, ...elementBlocked])];
        return { state, mapId, start, blocked };
    }
    async function configureNavigator(state) {
        const parts = seedFromState(state);
        const protocol = movementProtocol(mappings());
        await (await requireNavigator())({ operation: 'configure', ...parts, protocol });
        return { ...parts, protocol };
    }
    return {
        game: 'dofus-unity',
        assets: () => assets.status(),
        get: mapId => assets.getMap(mapId),
        refresh: async () => (await requireNavigator())({ operation: 'refresh_mappings' }),
        path(options = {}) {
            const { mapId, start, blocked } = routeOptions(options);
            return assets.planCellPath({
                mapId, start, target: options.target, randomReachable: options.random === true || options.target === undefined,
                blocked, mode: options.mode || 'roleplay', avoidTransitions: options.avoidTransitions !== false,
                allowTargetTransition: options.allowTargetTransition === true,
                maxSteps: options.maxSteps
            });
        },
        async status() {
            const navigator = await requireNavigator();
            return { game: 'dofus-unity', assets: assets.status(), navigator: await navigator({ operation: 'status' }) };
        },
        async move(options = {}) {
            const targets = options.targets;
            if (targets !== undefined && (!Array.isArray(targets) || !targets.length || targets.length > MAX_BATCH_MOVES ||
                !targets.every(cell => Number.isInteger(cell) && cell >= 0 && cell < 560))) {
                throw new Error(`targets must contain 1-${MAX_BATCH_MOVES} valid map cell IDs`);
            }
            if (targets !== undefined && (options.count !== undefined || options.target !== undefined || options.random === true)) {
                throw new Error('Provide either targets or a single/random movement request');
            }
            const moveCount = targets?.length ?? (options.count ?? 1);
            if (!Number.isInteger(moveCount) || moveCount < 1 || moveCount > MAX_BATCH_MOVES) {
                throw new Error(`count must be an integer between 1 and ${MAX_BATCH_MOVES}`);
            }
            if (moveCount > 1 && options.target !== undefined) {
                throw new Error('Multiple moves require random destinations or a targets array');
            }

            const completedMoves = [];
            let lastResult = null, navigator = null;
            for (let index = 0; index < moveCount; index++) {
                const moveOptions = { ...options };
                delete moveOptions.count;
                delete moveOptions.targets;
                if (targets !== undefined) {
                    moveOptions.target = targets[index];
                    moveOptions.random = false;
                }
                const { state, mapId, start, blocked } = routeOptions(moveOptions);
                const path = assets.planCellPath({
                    mapId, start, target: moveOptions.target,
                    randomReachable: moveOptions.random === true || moveOptions.target === undefined,
                    blocked, mode: moveOptions.mode || 'roleplay', avoidTransitions: moveOptions.avoidTransitions !== false,
                    allowTargetTransition: moveOptions.allowTargetTransition === true,
                    maxSteps: moveOptions.maxSteps
                });
                if (path.status !== 'candidate') throw new Error(`Map move ${index + 1}/${moveCount} has no path: ${path.status}`);
                if (index === 0) {
                    await configureNavigator(state);
                    navigator = await requireNavigator();
                }
                try {
                    lastResult = await navigator({
                        operation: 'move_path', mapId, cells: path.cells,
                        candidatePackedPath: path.candidatePackedPath, waitForCompletion: true
                    });
                } catch (error) {
                    throw new Error(`Map move ${index + 1}/${moveCount} failed after ${completedMoves.length} completed: ${String(error.message || error)}`);
                }
                if (lastResult.phase !== 'completed') {
                    throw new Error(`Map move ${index + 1}/${moveCount} ended in ${lastResult.phase || 'an unknown phase'}`);
                }
                completedMoves.push({ from: start, to: path.cells[path.cells.length - 1], steps: path.steps });
            }
            return moveCount === 1 ? lastResult : {
                ...lastResult,
                movesCompleted: completedMoves.length,
                moves: completedMoves
            };
        },
        async changeMap(options = {}) {
            if (options.waitForCompletion !== undefined && typeof options.waitForCompletion !== 'boolean') {
                throw new Error('waitForCompletion must be a boolean');
            }
            const state = currentWorldState(getState);
            const startMapId = state.currentMapId;
            const protocol = movementProtocol(mappings());
            if (!protocol.changeType || !protocol.changeDestinationField) {
                throw new Error('Map transition is not confirmed for this runtime. To investigate it, open a recording session.');
            }
            if (options.direction !== undefined && options.directions !== undefined) {
                throw new Error('Provide direction or directions, not both');
            }
            if (options.mapId !== undefined && options.targetMapId !== undefined && options.mapId !== options.targetMapId) {
                throw new Error('mapId and targetMapId disagree');
            }
            const route = assets.prepareMapRoute({
                startMapId,
                directions: options.directions ?? (options.direction !== undefined ? [options.direction] : undefined),
                mapIds: options.mapIds,
                until: options.until,
                targetMapId: options.targetMapId ?? options.mapId
            });
            if (route.status !== 'prepared' || !route.steps.length) throw new Error(`Map route unavailable: ${route.terminal?.status || route.status}`);
            if (route.terminal?.status === 'cycle' && options.waitForCompletion === true) {
                throw new Error('A cyclic map route cannot complete while the direction remains traversable');
            }
            const seed = seedFromState(state);
            await (await requireNavigator())({ operation: 'configure', ...seed, protocol });
            const waitForCompletion = options.waitForCompletion ?? (route.terminal?.status !== 'cycle');
            const navigator = await requireNavigator();
            return navigator({
                operation: 'start', ...route, seed: seedFromState(state).seed, waitForCompletion
            });
        }
    };
}

function retroPosition(state, mapId) {
    const candidate = state?.retro?.position;
    if (candidate && candidate.mapId === mapId && candidate.stale !== true && Number.isInteger(candidate.cellId) &&
        Number.isFinite(candidate.observedAt) && candidate.observedAt >= (state.connection?.sessionStartedAt || 0)) {
        return candidate;
    }
    const identity = state?.character?.identity;
    const position = state?.character?.position;
    if (state?.character?.idKey && identity && position && position.mapId === mapId && position.stale !== true &&
        Number.isInteger(position.cellId) && Number.isFinite(position.observedAt) &&
        position.observedAt >= (state.connection?.sessionStartedAt || 0)) return position;
    return null;
}

function currentRetroWorldState(getState, { requirePosition = true } = {}) {
    const state = getState?.() || {};
    const startedAt = state.connection?.sessionStartedAt || 0;
    if (state.connection?.connected !== true || state.connection.realm !== 'world') {
        throw new Error('Retro Map API requires a connected world VM.');
    }
    const mapId = Number.isSafeInteger(state.currentMapId) ? state.currentMapId :
        (Number.isSafeInteger(state.map?.mapId) ? state.map.mapId : null);
    const mapObservedAt = state.currentMapIdObservedAt ?? state.map?.observedAt;
    if (mapId === null || !Number.isFinite(mapObservedAt) || mapObservedAt < startedAt || state.map?.stale === true) {
        throw new Error('Retro Map API needs a fresh GDM map-data packet; wait for the current map to load.');
    }
    const mapLoadedAt = state.retro?.mapLoadedAt ?? state.map?.loadedAt;
    if (!Number.isFinite(mapLoadedAt) || mapLoadedAt < mapObservedAt) {
        throw new Error('Retro Map API is waiting for the GDK map-loaded packet.');
    }
    const position = retroPosition(state, mapId);
    if (requirePosition && (!position || state.retro?.pendingMovement)) {
        throw new Error('Retro starting cell is not freshly correlated to this client. Move once in-game or confirm Self before moving with the Map API.');
    }
    return { state, mapId, position };
}

function retroBlockedCells(options = {}) {
    return Array.isArray(options.blocked) ? [...new Set(options.blocked)] : [];
}

function createRetroMapApi({ vm, gameId, realm, pid, getState, mappings, requestNavigator, assets: providedAssets } = {}) {
    const assets = providedAssets || getRetroMapAssets();
    const navigatorScriptId = `organizer-navigation-${gameId}-${realm}-${String(Number.isInteger(pid) ? pid : 0).replace('-', 'n')}`;
    const requireNavigator = async () => {
        if (!vm || !Array.isArray(vm.instances) || !vm.instances.includes(navigatorScriptId)) {
            throw new Error('Persistent Retro navigator is not running in this VM. Rebuild/restart the app to load the Retro Map API.');
        }
        if (typeof requestNavigator !== 'function') throw new Error('Retro navigator request channel is unavailable.');
        return requestNavigator;
    };

    function plan(options = {}) {
        const state = getState?.() || {};
        const mapId = options.mapId ?? state.currentMapId ?? state.map?.mapId;
        if (!Number.isSafeInteger(mapId) || mapId < 0) throw new Error('Retro path planning needs a map ID.');
        const map = assets.load(mapId);
        const position = retroPosition(state, mapId);
        const start = options.startCell ?? options.start ?? position?.cellId;
        if (!Number.isInteger(start)) throw new Error('Retro path planning needs a start cell or a fresh client-correlated position.');
        const blocked = retroBlockedCells(options);
        return assets.planPath({
            mapId,
            start,
            target: options.target,
            randomReachable: options.random === true || options.target === undefined,
            blocked,
            mode: options.mode || 'roleplay',
            maxSteps: options.maxSteps,
            avoidInteractive: options.avoidInteractive !== false,
            random: options.randomFn
        });
    }

    function exitCells(mapId) {
        const state = getState?.() || {};
        const id = mapId ?? state.currentMapId ?? state.map?.mapId;
        if (!Number.isSafeInteger(id) || id < 0) throw new Error('Retro exit lookup needs a current or explicit map ID.');
        return assets.getExitCells(id);
    }

    function exitPlan(mapId, startCell, direction, options) {
        if (!['top', 'right', 'bottom', 'left'].includes(direction)) {
            throw new Error('direction must be top, right, bottom, or left');
        }
        const exitData = assets.getExitCells(mapId);
        if (exitData.status !== 'loaded') {
            throw new Error(`Retro exits for map ${mapId} are unavailable (${exitData.status}).`);
        }
        const candidates = exitData.candidates.filter(exit => exit.kind === 'directional_candidate' && exit.direction === direction);
        if (!candidates.length) throw new Error(`Map ${mapId} has no directional exit candidate toward ${direction}.`);
        const reachable = [];
        for (const exit of candidates) {
            const path = plan({ ...options, mapId, startCell, target: exit.cellId });
            if (path.status === 'candidate' && path.path) reachable.push({ exit, path });
        }
        if (!reachable.length) {
            if (candidates.some(exit => exit.cellId === startCell)) {
                throw new Error(`Already standing on the ${direction} exit cell; step away and approach it again to activate the transition.`);
            }
            throw new Error(`No reachable ${direction} exit candidate from cell ${startCell} on map ${mapId}.`);
        }
        reachable.sort((a, b) => a.path.steps - b.path.steps || a.exit.cellId - b.exit.cellId);
        return { ...reachable[0], candidateCount: candidates.length };
    }

    async function moveWithRetries(options = {}) {
        const activeMappings = typeof mappings === 'function' ? mappings() : mappings;
        if (activeMappings?.protocolStatus?.verified !== true) {
            throw new Error('Retro Map API requires a verified versioned packet mapping before movement.');
        }
        const targets = options.targets;
        if (targets !== undefined && (!Array.isArray(targets) || !targets.length || targets.length > MAX_BATCH_MOVES ||
            !targets.every(cell => Number.isInteger(cell) && cell >= 0))) {
            throw new Error(`targets must contain 1-${MAX_BATCH_MOVES} non-negative Retro cell IDs`);
        }
        if (targets !== undefined && (options.count !== undefined || options.target !== undefined || options.random === true)) {
            throw new Error('Provide either targets or a single/random Retro movement request');
        }
        const count = targets?.length ?? (options.count ?? 1);
        if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_MOVES) {
            throw new Error(`count must be an integer between 1 and ${MAX_BATCH_MOVES}`);
        }
        if (count > 1 && options.target !== undefined) throw new Error('Multiple Retro moves require random destinations or a targets array');

        const navigator = await requireNavigator();
        const attemptTimeoutMs = Number.isSafeInteger(options.timeoutMs) ? Math.max(1000, Math.min(options.timeoutMs, 60000)) : 25000;
        const defaultTotalTimeoutMs = attemptTimeoutMs * MAX_RETRO_MOVE_ATTEMPTS +
            RETRO_MOVE_RETRY_DELAYS_MS.reduce((sum, delayMs) => sum + delayMs, 0) +
            RETRO_MOVE_LATE_CONFIRMATION_GRACE_MS * MAX_RETRO_MOVE_ATTEMPTS;
        const totalTimeoutMs = Number.isSafeInteger(options.totalTimeoutMs)
            ? Math.max(1000, Math.min(options.totalTimeoutMs, 600000))
            : Math.min(600000, defaultTotalTimeoutMs);
        const deadline = Date.now() + totalTimeoutMs;
        const completedMoves = [];
        let lastResult = null;

        async function waitForOutcome(fromMapId, destination, expectedMapId, timeoutMs) {
            const until = Date.now() + Math.max(0, timeoutMs);
            while (Date.now() <= until) {
                const state = getState?.() || {};
                const mapId = Number.isSafeInteger(state.currentMapId) ? state.currentMapId :
                    (Number.isSafeInteger(state.map?.mapId) ? state.map.mapId : null);
                const mapObservedAt = state.currentMapIdObservedAt ?? state.map?.observedAt;
                const mapLoadedAt = state.retro?.mapLoadedAt ?? state.map?.loadedAt;
                const mapReady = mapId !== null && Number.isFinite(mapObservedAt) &&
                    mapObservedAt >= (state.connection?.sessionStartedAt || 0) &&
                    Number.isFinite(mapLoadedAt) && mapLoadedAt >= mapObservedAt && !state.map?.stale;
                const arrivedPosition = mapReady ? retroPosition(state, mapId) : null;
                if (mapId !== null && mapId !== fromMapId && arrivedPosition) {
                    return { status: 'map_changed', mapId, expectedMapId: expectedMapId ?? null };
                }
                const position = mapId === fromMapId ? retroPosition(state, mapId) : null;
                if (position && position.cellId === destination) return { status: 'cell_arrived', mapId, cellId: destination };
                if (Date.now() === until) break;
                await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(1, until - Date.now()))));
            }
            return null;
        }

        function observedMapChange(mapId, fromMapId, destination, attempt) {
            return {
                phase: 'map_changed',
                result: { status: 'map_changed', mapId, fromMapId, destinationCell: destination, confirmedBy: 'fresh_observer_state', attempt },
                retried: attempt > 1
            };
        }

        async function moveOne(target, moveOptions, canReapproach = true) {
            const expectedMapId = Number.isSafeInteger(moveOptions.expectedMapId) ? moveOptions.expectedMapId : null;
            let lastFailure = 'movement was not confirmed';
            let previousPath = null;
            for (let attempt = 1; attempt <= MAX_RETRO_MOVE_ATTEMPTS && Date.now() < deadline; attempt++) {
                let location;
                try { location = currentRetroWorldState(getState, { requirePosition: true }); }
                catch (error) {
                    lastFailure = String(error?.message || error);
                    const backoff = RETRO_MOVE_RETRY_DELAYS_MS[Math.min(attempt - 1, RETRO_MOVE_RETRY_DELAYS_MS.length - 1)];
                    if (Date.now() + backoff < deadline) await new Promise(resolve => setTimeout(resolve, backoff));
                    continue;
                }

                const { state, mapId, position } = location;
                if (expectedMapId !== null && mapId === expectedMapId && mapId !== moveOptions.mapId) {
                    return observedMapChange(mapId, moveOptions.mapId ?? mapId, target, attempt);
                }
                if (moveOptions.mapId !== undefined && moveOptions.mapId !== mapId) {
                    if (moveOptions.waitForMapTransition === true) return observedMapChange(mapId, moveOptions.mapId, target, attempt);
                    throw new Error(`Retro move is on map ${mapId}, not requested map ${moveOptions.mapId}`);
                }

                if (position.cellId === target) {
                    if (expectedMapId === null && moveOptions.waitForMapTransition !== true) {
                        return { phase: 'completed', result: { status: 'already_at_target', mapId, cellId: target }, path: previousPath };
                    }
                    const lateTransition = await waitForOutcome(mapId, target, expectedMapId,
                        Math.min(RETRO_MOVE_LATE_CONFIRMATION_GRACE_MS, Math.max(0, deadline - Date.now())));
                    if (lateTransition?.status === 'map_changed') {
                        if (expectedMapId !== null && lateTransition.mapId !== expectedMapId) {
                            throw new Error(`Retro exit reached map ${lateTransition.mapId}, expected ${expectedMapId}`);
                        }
                        return observedMapChange(lateTransition.mapId, mapId, target, attempt);
                    }
                    if (canReapproach && attempt < MAX_RETRO_MOVE_ATTEMPTS) {
                        let retreatCell = previousPath?.cells?.length > 1 ? previousPath.cells[previousPath.cells.length - 2] : null;
                        if (!Number.isInteger(retreatCell) || retreatCell === target) {
                            const retreatPath = plan({ ...moveOptions, mapId, startCell: target, target: undefined, random: true });
                            retreatCell = retreatPath.status === 'candidate' ? retreatPath.destination : null;
                        }
                        if (Number.isInteger(retreatCell) && retreatCell !== target) {
                            const retreat = await moveOne(retreatCell, {
                                ...moveOptions, mapId, target: retreatCell, expectedMapId: null, waitForMapTransition: false
                            }, false);
                            if (retreat.phase === 'completed' && ['completed', 'already_at_target'].includes(retreat.result?.status)) {
                                lastFailure = `exit cell ${target} was reached but no map transition followed; stepped away to ${retreatCell} before retrying`;
                                continue;
                            }
                            if (retreat.phase === 'map_changed') return retreat;
                            lastFailure = `could not safely step away from inactive exit cell ${target}`;
                        }
                    }
                    lastFailure = `already at exit cell ${target}, but the expected map transition was not observed`;
                    continue;
                }

                let candidate;
                try { candidate = plan({ ...moveOptions, mapId, startCell: position.cellId, target }); }
                catch (error) { lastFailure = String(error?.message || error); candidate = null; }
                if (!candidate || candidate.status !== 'candidate') {
                    lastFailure = `no known path from cell ${position.cellId} to ${target} (${candidate?.status || 'planning_error'})`;
                    const backoff = RETRO_MOVE_RETRY_DELAYS_MS[Math.min(attempt - 1, RETRO_MOVE_RETRY_DELAYS_MS.length - 1)];
                    if (Date.now() + backoff < deadline) await new Promise(resolve => setTimeout(resolve, backoff));
                    continue;
                }
                previousPath = candidate;
                if (!candidate.path) {
                    if (expectedMapId === null && moveOptions.waitForMapTransition !== true) {
                        return { phase: 'completed', result: { status: 'already_at_target', mapId, cellId: target }, path: candidate };
                    }
                    lastFailure = `no movement is available to reactivate exit cell ${target}`;
                    continue;
                }

                let result;
                try {
                    result = await navigator({
                        operation: 'move', mapId, startCell: position.cellId,
                        actorId: state.retro?.connectionActorId ?? null,
                        destination: candidate.destination, cells: candidate.cells, path: candidate.path,
                        expectedMapId, waitForMapTransition: moveOptions.waitForMapTransition === true,
                        timeoutMs: Math.min(attemptTimeoutMs, Math.max(1000, deadline - Date.now()))
                    });
                } catch (error) {
                    lastFailure = String(error?.message || error);
                }

                const resultMapId = Number.isSafeInteger(result?.result?.mapId) ? result.result.mapId :
                    (Number.isSafeInteger(result?.toMapId) ? result.toMapId : null);
                if (result?.result?.status === 'map_changed' || result?.phase === 'map_changed') {
                    if (expectedMapId !== null && resultMapId !== expectedMapId) {
                        throw new Error(`Retro exit reached map ${resultMapId ?? 'unknown'}, expected ${expectedMapId}`);
                    }
                    return result;
                }
                if (result?.phase === 'completed' && ['completed', 'already_at_target'].includes(result.result?.status) &&
                    expectedMapId === null && moveOptions.waitForMapTransition !== true) return result;
                if (result?.phase === 'completed' && expectedMapId !== null && result.result?.status !== 'map_changed') {
                    lastFailure = 'movement completed without the expected map transition';
                    const backoff = RETRO_MOVE_RETRY_DELAYS_MS[Math.min(attempt - 1, RETRO_MOVE_RETRY_DELAYS_MS.length - 1)];
                    if (attempt < MAX_RETRO_MOVE_ATTEMPTS && Date.now() + backoff < deadline) {
                        await new Promise(resolve => setTimeout(resolve, backoff));
                    }
                    continue;
                }

                const observed = await waitForOutcome(mapId, target, expectedMapId,
                    Math.min(RETRO_MOVE_LATE_CONFIRMATION_GRACE_MS, Math.max(0, deadline - Date.now())));
                if (observed?.status === 'map_changed') {
                    if (expectedMapId !== null && observed.mapId !== expectedMapId) {
                        throw new Error(`Retro exit reached map ${observed.mapId}, expected ${expectedMapId}`);
                    }
                    return observedMapChange(observed.mapId, mapId, target, attempt);
                }
                if (observed?.status === 'cell_arrived') {
                    if (expectedMapId === null && moveOptions.waitForMapTransition !== true) {
                        return { ...(result || {}), phase: 'completed', result: { status: 'completed', mapId, cellId: target, confirmedBy: 'fresh_observer_state' } };
                    }
                    lastFailure = `arrived at exit cell ${target}, but its map transition confirmation was late or missing`;
                } else if (!lastFailure || lastFailure === 'movement was not confirmed') {
                    lastFailure = result?.result?.error || result?.phase || 'movement confirmation is late';
                }
                const backoff = RETRO_MOVE_RETRY_DELAYS_MS[Math.min(attempt - 1, RETRO_MOVE_RETRY_DELAYS_MS.length - 1)];
                if (attempt < MAX_RETRO_MOVE_ATTEMPTS && Date.now() + backoff < deadline) {
                    await new Promise(resolve => setTimeout(resolve, backoff));
                }
            }
            throw new Error(`Retro move to ${target} did not confirm after ${MAX_RETRO_MOVE_ATTEMPTS} attempts: ${lastFailure}`);
        }

        for (let index = 0; index < count; index++) {
            const { mapId, position } = currentRetroWorldState(getState, { requirePosition: true });
            if (options.mapId !== undefined && options.mapId !== mapId) {
                throw new Error(`Retro move ${index + 1}/${count} is on current map ${mapId}, not requested map ${options.mapId}`);
            }
            const moveOptions = { ...options, mapId };
            delete moveOptions.count;
            delete moveOptions.targets;
            if (targets !== undefined) {
                moveOptions.target = targets[index];
                moveOptions.random = false;
            }
            let target = moveOptions.target;
            if (moveOptions.random === true || target === undefined) {
                const candidate = plan({ ...moveOptions, startCell: position.cellId, random: true });
                if (candidate.status !== 'candidate') throw new Error(`Retro move ${index + 1}/${count} has no reachable random destination: ${candidate.status}`);
                target = candidate.destination;
                moveOptions.random = false;
            }
            if (!Number.isInteger(target) || target < 0) throw new Error(`Retro move ${index + 1}/${count} needs a valid target cell`);
            moveOptions.target = target;
            const result = await moveOne(target, moveOptions);
            lastResult = result;
            if (result.result?.status === 'map_changed') {
                if (moveOptions.expectedMapId !== undefined && moveOptions.expectedMapId !== null && result.result.mapId !== moveOptions.expectedMapId) {
                    throw new Error(`Retro map transition reached ${result.result.mapId}, expected ${moveOptions.expectedMapId}`);
                }
                completedMoves.push({ from: position.cellId, to: target, mapId: result.result.mapId });
                if (index + 1 < count) break;
                continue;
            }
            if (moveOptions.expectedMapId !== undefined && moveOptions.expectedMapId !== null) {
                throw new Error(`Retro exit-cell move completed without the expected map transition to ${moveOptions.expectedMapId}`);
            }
            if (result.phase !== 'completed' || !['completed', 'already_at_target'].includes(result.result?.status)) {
                throw new Error(`Retro move ${index + 1}/${count} ended in ${result.result?.status || result.phase || 'an unknown phase'}`);
            }
            completedMoves.push({ from: position.cellId, to: target, steps: result.path?.steps ?? null });
        }
        if (count === 1) return { ...lastResult, path: lastResult?.path || null };
        return { ...lastResult, movesCompleted: completedMoves.length, moves: completedMoves };
    }

    return {
        game: 'dofus-retro',
        assets: () => assets.status(),
        get: mapId => assets.getMap(mapId),
        refresh: async () => ({ game: 'dofus-retro', assets: assets.status() }),
        path: plan,
        move: moveWithRetries,
        async changeMap(options = {}) {
            if (options.direction !== undefined && options.directions !== undefined) {
                throw new Error('Provide direction or directions, not both.');
            }
            const directions = options.directions ?? (options.direction !== undefined ? [options.direction] : null);
            const attemptTimeoutMs = Number.isSafeInteger(options.timeoutMs) ? Math.max(1000, Math.min(options.timeoutMs, 60000)) : 25000;
            const routeSteps = directions?.length ?? 1;
            const defaultTotalTimeoutMs = (attemptTimeoutMs * MAX_RETRO_MOVE_ATTEMPTS +
                RETRO_MOVE_RETRY_DELAYS_MS.reduce((sum, delayMs) => sum + delayMs, 0) +
                RETRO_MOVE_LATE_CONFIRMATION_GRACE_MS * MAX_RETRO_MOVE_ATTEMPTS) * routeSteps;
            const totalTimeoutMs = Number.isSafeInteger(options.totalTimeoutMs)
                ? Math.max(1000, Math.min(options.totalTimeoutMs, 600000))
                : Math.min(600000, defaultTotalTimeoutMs);
            const routeDeadline = Date.now() + totalTimeoutMs;

            async function exitPlanWithRetry(expectedStartMapId, direction) {
                let lastError = null;
                for (let attempt = 1; attempt <= MAX_RETRO_MOVE_ATTEMPTS && Date.now() < routeDeadline; attempt++) {
                    try {
                        const current = currentRetroWorldState(getState, { requirePosition: true });
                        if (current.mapId !== expectedStartMapId) {
                            throw new Error(`Current map changed from ${expectedStartMapId} to ${current.mapId} while retrying the ${direction} exit.`);
                        }
                        return exitPlan(current.mapId, current.position.cellId, direction, options);
                    }
                    catch (error) {
                        lastError = error;
                        const backoff = RETRO_MOVE_RETRY_DELAYS_MS[Math.min(attempt - 1, RETRO_MOVE_RETRY_DELAYS_MS.length - 1)];
                        if (attempt < MAX_RETRO_MOVE_ATTEMPTS && Date.now() + backoff < routeDeadline) {
                            await new Promise(resolve => setTimeout(resolve, backoff));
                        }
                    }
                }
                throw new Error(`Could not plan a reachable ${direction} exit after ${MAX_RETRO_MOVE_ATTEMPTS} attempts: ${String(lastError?.message || lastError || 'route timeout')}`);
            }
            if (directions !== null) {
                if (!Array.isArray(directions) || !directions.length || directions.length > MAX_BATCH_MOVES ||
                    !directions.every(direction => ['top', 'right', 'bottom', 'left'].includes(direction))) {
                    throw new Error(`directions must contain 1-${MAX_BATCH_MOVES} values from top, right, bottom, left.`);
                }
                const expectedMaps = options.mapIds ?? (options.targetMapId !== undefined ? [options.targetMapId] : null);
                if (expectedMaps !== null && (!Array.isArray(expectedMaps) || expectedMaps.length !== directions.length ||
                    !expectedMaps.every(mapId => Number.isSafeInteger(mapId) && mapId >= 0))) {
                    throw new Error('mapIds must contain one non-negative map ID per direction.');
                }
                const transitions = [];
                for (let index = 0; index < directions.length; index++) {
                    const { mapId } = currentRetroWorldState(getState, { requirePosition: true });
                    const { exit, candidateCount } = await exitPlanWithRetry(mapId, directions[index]);
                    const remainingMs = Math.max(1000, routeDeadline - Date.now());
                    const transition = await moveWithRetries({
                        mapId, target: exit.cellId, expectedMapId: expectedMaps?.[index] ?? null,
                        waitForMapTransition: true, timeoutMs: Math.min(attemptTimeoutMs, remainingMs),
                        totalTimeoutMs: remainingMs
                    });
                    if (transition.result?.status !== 'map_changed') {
                        throw new Error(`Retro ${directions[index]} exit cell ${exit.cellId} on map ${mapId} did not confirm a map transition (${transition.result?.status || transition.phase || 'unknown'}).`);
                    }
                    transitions.push({ direction: directions[index], exitCell: exit.cellId, candidateCount, fromMapId: mapId, toMapId: transition.result.mapId });
                }
                return { ...transitions.at(-1), transitions, mapsCompleted: transitions.length, phase: 'completed', result: { status: 'map_changed', mapId: transitions.at(-1).toMapId } };
            }

            const targetMapId = options.targetMapId ?? options.mapId;
            if (targetMapId !== undefined && (!Number.isSafeInteger(targetMapId) || targetMapId < 0)) {
                throw new Error('targetMapId must be a non-negative map ID.');
            }
            if (!Number.isInteger(options.exitCell) || options.exitCell < 0) {
                throw new Error('Retro Map.changeMap needs a direction or an explicit exitCell.');
            }
            const { mapId } = currentRetroWorldState(getState, { requirePosition: true });
            const remainingMs = Math.max(1000, routeDeadline - Date.now());
            const result = await moveWithRetries({
                mapId, target: options.exitCell, expectedMapId: targetMapId ?? null,
                waitForMapTransition: true, timeoutMs: Math.min(attemptTimeoutMs, remainingMs),
                totalTimeoutMs: remainingMs
            });
            if (result.result?.status !== 'map_changed') {
                throw new Error(`Retro exit cell ${options.exitCell} on map ${mapId} did not confirm a map transition (${result.result?.status || result.phase || 'unknown'}).`);
            }
            return { ...result, exitCell: options.exitCell, fromMapId: mapId, toMapId: result.result.mapId };
        },
        async status() {
            const state = getState?.() || null;
            const navigator = await requireNavigator();
            const mapId = state?.currentMapId ?? state?.map?.mapId;
            let exitCells = null;
            if (Number.isSafeInteger(mapId)) {
                try { exitCells = assets.getExitCells(mapId); }
                catch (error) { exitCells = { mapId, status: 'unavailable', candidates: [], error: String(error?.message || error) }; }
            }
            return { game: 'dofus-retro', assets: assets.status(), worldState: state ? {
                currentMapId: state.currentMapId ?? null,
                mapLoadedAt: state.retro?.mapLoadedAt ?? null,
                connectionPosition: state.retro?.position ?? null,
                connectionActorId: state.retro?.connectionActorId ?? null,
                pendingMovement: state.retro?.pendingMovement ?? null,
                exitCells,
            } : null, navigator: await navigator({ operation: 'status' }) };
        },
        exitCells,
    };
}

function createMapApi(options) {
    if (options.gameId === 1 && options.realm === 'world') return createUnityMapApi(options);
    if (options.gameId === 101 && options.realm === 'world') return createRetroMapApi(options);
    const unavailable = () => { throw new Error(`Map API is unavailable for game ${options.gameId}, realm ${options.realm}.`); };
    return { game: 'unsupported', assets: () => ({ ready: false }), get: unavailable, path: unavailable, move: unavailable, changeMap: unavailable };
}

module.exports = { actorParts, movementProtocol, seedFromState, createMapApi };
