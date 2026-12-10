'use strict';

const { getMapAssets } = require('./map-assets');
const { getRetroMapAssets } = require('./retro-map-assets');

const MAX_BATCH_MOVES = 100;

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

function retroBlockedCells(state, map, options = {}) {
    if (Array.isArray(options.blocked)) return [...new Set(options.blocked)];
    const ownKey = state.retro?.connectionActorKey || state.character?.idKey || null;
    const actors = Object.entries(state.actorPositions || {})
        .filter(([key, actor]) => key !== ownKey && actor?.mapId === map.mapId && Number.isInteger(actor.cellId))
        .map(([, actor]) => actor.cellId);
    const interactive = (map.cells || []).filter(cell => cell.object2Interactive).map(cell => cell.cellId);
    return [...new Set([...actors, ...interactive])];
}

function createRetroMapApi({ vm, gameId, realm, pid, getState, requestNavigator, assets: providedAssets } = {}) {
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
        const blocked = retroBlockedCells(state, map, options);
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

    async function move(options = {}) {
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
        const completedMoves = [];
        let lastResult = null;
        for (let index = 0; index < count; index++) {
            const { state, mapId, position } = currentRetroWorldState(getState, { requirePosition: true });
            if (options.mapId !== undefined && options.mapId !== mapId) {
                throw new Error(`Retro move ${index + 1}/${count} is on current map ${mapId}, not requested map ${options.mapId}`);
            }
            const moveOptions = { ...options, mapId, startCell: position.cellId };
            delete moveOptions.count;
            delete moveOptions.targets;
            if (targets !== undefined) {
                moveOptions.target = targets[index];
                moveOptions.random = false;
            }
            const candidate = plan(moveOptions);
            if (candidate.status !== 'candidate') throw new Error(`Retro move ${index + 1}/${count} has no path: ${candidate.status}`);
            if (!candidate.path) {
                lastResult = { phase: 'completed', result: { status: 'already_at_target', mapId, cellId: position.cellId }, path: candidate };
                completedMoves.push({ from: position.cellId, to: position.cellId, steps: 0 });
                continue;
            }
            try {
                lastResult = await navigator({
                    operation: 'move', mapId, startCell: position.cellId,
                    actorId: state.retro?.connectionActorId ?? null,
                    destination: candidate.destination, cells: candidate.cells, path: candidate.path,
                    expectedMapId: options.expectedMapId ?? null,
                    waitForMapTransition: options.waitForMapTransition === true,
                    timeoutMs: options.timeoutMs
                });
            } catch (error) {
                throw new Error(`Retro move ${index + 1}/${count} failed after ${completedMoves.length} completed: ${String(error.message || error)}`);
            }
            if (lastResult.result?.status === 'map_changed') {
                if (options.expectedMapId !== null && options.expectedMapId !== undefined && lastResult.result.mapId !== options.expectedMapId) {
                    throw new Error(`Retro map transition reached ${lastResult.result.mapId}, expected ${options.expectedMapId}`);
                }
                completedMoves.push({ from: position.cellId, to: candidate.destination, steps: candidate.steps, mapId: lastResult.result.mapId });
                if (index + 1 < count) break;
                continue;
            }
            if (options.expectedMapId !== undefined && options.expectedMapId !== null) {
                throw new Error(`Retro exit-cell move completed without the expected map transition to ${options.expectedMapId}`);
            }
            if (lastResult.phase !== 'completed' || lastResult.result?.status !== 'completed') {
                throw new Error(`Retro move ${index + 1}/${count} ended in ${lastResult.result?.status || lastResult.phase || 'an unknown phase'}`);
            }
            completedMoves.push({ from: position.cellId, to: candidate.destination, steps: candidate.steps });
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
        move,
        async changeMap(options = {}) {
            if (options.direction !== undefined && options.directions !== undefined) {
                throw new Error('Provide direction or directions, not both.');
            }
            const directions = options.directions ?? (options.direction !== undefined ? [options.direction] : null);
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
                    const { mapId, position } = currentRetroWorldState(getState, { requirePosition: true });
                    const { exit, candidateCount } = exitPlan(mapId, position.cellId, directions[index], options);
                    const transition = await move({
                        mapId, target: exit.cellId, expectedMapId: expectedMaps?.[index] ?? null,
                        waitForMapTransition: true, timeoutMs: options.timeoutMs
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
            const { mapId, position } = currentRetroWorldState(getState, { requirePosition: true });
            if (options.exitCell === position.cellId) {
                throw new Error('Already standing on the supplied exitCell; step away and approach it again to activate the transition.');
            }
            const result = await move({
                mapId, target: options.exitCell, expectedMapId: targetMapId ?? null,
                waitForMapTransition: true, timeoutMs: options.timeoutMs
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
