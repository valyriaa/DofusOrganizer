// Automatically started by Organizer for each live game/realm VM.
// This caches state only; packet mapping/validation belongs to the network client.
const SCHEMA = 2;
const OBSERVER_BUILD = 6;
const SESSION_STARTED_AT = Date.now();
const state = Cache.get('world_state', {});
const store = Net.getStore() || {};
state.schema = SCHEMA;
state.observer = {
    build: OBSERVER_BUILD,
    startedAt: SESSION_STARTED_AT,
    lastHeartbeatAt: SESSION_STARTED_AT,
    trackedTimer: true,
    packetObserverRegistered: false,
    requestHandlerRegistered: false,
    registrationErrors: 0
};
state.connection = {
    gameId: Environment.GAME_ID,
    realm: store.type || null,
    server: store.server || null,
    pid: Environment.pid,
    connected: true,
    sessionStartedAt: SESSION_STARTED_AT,
    lastPacketAt: null
};
refreshMappingInstance();
delete state.unconfirmedPacketTypes;
delete state.unconfirmedPacketTypesStale;
state.freshness = 'awaiting_state_packet';
state.currentMapId = state.currentMapId ?? state.map?.mapId ?? null;
state.currentMapIdObservedAt = state.currentMapIdObservedAt || null;
if (state.map) state.map.stale = true;
if (state.character?.candidate) state.character.candidate.stale = true;
if (state.character?.position) state.character.position.stale = true;
if (state.character?.identity) state.character.identityStale = true;
if (state.character?.stats) state.character.statsStale = true;
if (state.character?.pendingStats) state.character.pendingStats.stale = true;
state.character = state.character || { identity: null, position: null };
state.character.inventoryWeightStale = true;
state.character.inventory = normalizeInventoryState(state.character.inventory);
state.character.inventory.stale = true;
state.map = state.map || null;
state.actorPositions = state.actorPositions || {};
state.latestStateByRoute = state.latestStateByRoute || {};
state.retro = state.retro || {};
state.retro.position = null;
state.retro.pendingRequest = null;
state.retro.pendingMovement = null;
state.retro.connectionActorId = null;
state.retro.connectionActorKey = null;
state.retro.mapDataAt = null;
state.retro.mapLoadedAt = null;
state.latestStateByRouteStale = true;
state.latestMapUpdates = state.latestMapUpdates || {};
state.latestMapUpdatesStale = true;
state.captureErrors = 0;
Cache.set('world_state', state);

let copyNodes = 0;
function clone(value, depth = 0, seen = new Set()) {
    if (depth === 0) copyNodes = 0;
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value !== 'object') return undefined;
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return { byteLength: value.byteLength };
    if (depth > 14 || ++copyNodes > 30000) return '[truncated]';
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    let result;
    if (Array.isArray(value)) result = value.map(item => clone(item, depth + 1, seen));
    else if (Number.isInteger(value.low) && Number.isInteger(value.high)) {
        result = { low: value.low, high: value.high, unsigned: !!value.unsigned };
    } else {
        result = {};
        for (const [key, item] of Object.entries(value)) result[key] = clone(item, depth + 1, seen);
    }
    seen.delete(value);
    return result;
}
function idKey(value) {
    if (Number.isSafeInteger(value)) {
        const high = Math.floor(value / 4294967296);
        const low = value - high * 4294967296;
        return `${high >>> 0}:${low >>> 0}`;
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value)) {
        const number = Number(value);
        if (Number.isSafeInteger(number)) return idKey(number);
        return value;
    }
    if (value && Number.isInteger(value.low) && Number.isInteger(value.high)) {
        return `${value.high >>> 0}:${value.low >>> 0}`;
    }
    return null;
}
function safeInteger(value) {
    if (Number.isSafeInteger(value)) return value;
    if (typeof value === 'string' && /^-?\d+$/.test(value)) {
        const number = Number(value);
        return Number.isSafeInteger(number) ? number : null;
    }
    if (value && Number.isInteger(value.low) && Number.isInteger(value.high)) {
        const number = (value.low >>> 0) + value.high * 4294967296;
        return Number.isSafeInteger(number) ? number : null;
    }
    return null;
}
function normalizeInventoryItem(item) {
    if (!item || typeof item !== 'object' || item.kind === 'G') return null;
    const uid = safeInteger(item.uid);
    if (uid === null) return null;
    return {
        uid,
        templateId: safeInteger(item.templateId),
        quantity: safeInteger(item.quantity) ?? 0,
        position: safeInteger(item.position) ?? -1,
        stats: typeof item.stats === 'string' ? item.stats : ''
    };
}
function normalizeInventoryState(previous) {
    const inventory = previous && typeof previous === 'object' ? previous : {};
    const itemsByUid = {};
    const previousItems = Array.isArray(inventory.items) ? inventory.items : Object.values(inventory.itemsByUid || {});
    for (const value of previousItems) {
        const item = normalizeInventoryItem(value);
        if (item) itemsByUid[String(item.uid)] = item;
    }
    return {
        items: [], itemsByUid, uidsByTemplateId: {}, quantitiesByTemplateId: {},
        itemCount: 0, totalQuantity: 0,
        kamas: safeInteger(inventory.kamas),
        kamasStale: inventory.kamasStale !== false,
        snapshotObservedAt: inventory.snapshotObservedAt || null,
        kamasObservedAt: inventory.kamasObservedAt || null,
        updatedAt: inventory.updatedAt || null,
        source: inventory.source || null,
        stale: inventory.stale !== false,
        revision: safeInteger(inventory.revision) ?? 0,
        lastMutation: inventory.lastMutation || null
    };
}
function rebuildInventoryIndexes() {
    const inventory = state.character.inventory;
    const items = Object.values(inventory.itemsByUid).sort((a, b) => a.uid - b.uid);
    const uidsByTemplateId = {}, quantitiesByTemplateId = {};
    let totalQuantity = 0;
    for (const item of items) {
        const templateKey = item.templateId === null ? 'unknown' : String(item.templateId);
        (uidsByTemplateId[templateKey] ||= []).push(item.uid);
        quantitiesByTemplateId[templateKey] = (quantitiesByTemplateId[templateKey] || 0) + item.quantity;
        totalQuantity += item.quantity;
    }
    inventory.items = items;
    inventory.uidsByTemplateId = uidsByTemplateId;
    inventory.quantitiesByTemplateId = quantitiesByTemplateId;
    inventory.itemCount = items.length;
    inventory.totalQuantity = totalQuantity;
    if (state.character.identity) state.character.identity.items = items;
}
function replaceRetroInventory(items, at) {
    const previous = state.character.inventory || {};
    const inventory = normalizeInventoryState({
        kamas: previous.kamas,
        kamasObservedAt: previous.kamasObservedAt,
        revision: (safeInteger(previous.revision) ?? 0) + 1
    });
    for (const value of items || []) {
        const item = normalizeInventoryItem(value);
        if (item) inventory.itemsByUid[String(item.uid)] = item;
    }
    inventory.snapshotObservedAt = at;
    inventory.updatedAt = at;
    inventory.source = 'Account.onCharacterSelected';
    inventory.stale = false;
    state.character.inventory = inventory;
    rebuildInventoryIndexes();
}
function markInventoryMutation(route, at, details = {}) {
    const inventory = state.character.inventory;
    inventory.revision = (safeInteger(inventory.revision) ?? 0) + 1;
    inventory.updatedAt = at;
    inventory.lastMutation = { route, observedAt: at, ...details };
}
function upsertRetroInventory(items, route, at) {
    const inventory = state.character.inventory;
    const touched = [], unhandledCurrencyPayloads = [];
    if (!Array.isArray(items)) {
        inventory.stale = true;
        markInventoryMutation(route, at, { resolved: false, parseFailure: true });
        return;
    }
    for (const value of items || []) {
        if (value?.kind === 'G') {
            unhandledCurrencyPayloads.push(value.raw ?? null);
            inventory.kamasStale = true;
            continue;
        }
        const item = normalizeInventoryItem(value);
        if (!item) { inventory.stale = true; continue; }
        inventory.itemsByUid[String(item.uid)] = item;
        touched.push(item.uid);
    }
    markInventoryMutation(route, at, { uids: touched, unhandledCurrencyPayloads });
    rebuildInventoryIndexes();
}
function updateRetroInventoryQuantity(packet, at) {
    const inventory = state.character.inventory;
    const uid = retroPacketInteger(packet, 'uid', 0), quantity = retroPacketInteger(packet, 'quantity', 1);
    if (uid === null || quantity === null) {
        inventory.stale = true;
        markInventoryMutation('Items.onQuantity', at, { resolved: false, parseFailure: true });
        return;
    }
    const key = String(uid), item = inventory.itemsByUid[key];
    if (!item) inventory.stale = true;
    else if (quantity <= 0) delete inventory.itemsByUid[key];
    else item.quantity = quantity;
    markInventoryMutation('Items.onQuantity', at, { uid, quantity, resolved: !!item });
    rebuildInventoryIndexes();
}
function updateRetroInventoryPosition(packet, at) {
    const inventory = state.character.inventory;
    const uid = retroPacketInteger(packet, 'uid', 0), position = retroPacketInteger(packet, 'position', 1) ?? -1;
    if (uid === null) {
        inventory.stale = true;
        markInventoryMutation('Items.onMovement', at, { resolved: false, parseFailure: true });
        return;
    }
    const item = inventory.itemsByUid[String(uid)];
    if (!item) inventory.stale = true;
    else item.position = position;
    markInventoryMutation('Items.onMovement', at, { uid, position, resolved: !!item });
    rebuildInventoryIndexes();
}
function removeRetroInventoryItem(packet, at) {
    const inventory = state.character.inventory, uid = retroPacketInteger(packet, 'uid', 0);
    if (uid === null) {
        inventory.stale = true;
        markInventoryMutation('Items.onRemove', at, { resolved: false, parseFailure: true });
        return;
    }
    const existed = !!inventory.itemsByUid[String(uid)];
    if (!existed) inventory.stale = true;
    delete inventory.itemsByUid[String(uid)];
    markInventoryMutation('Items.onRemove', at, { uid, resolved: existed });
    rebuildInventoryIndexes();
}
function refreshMappingInstance() {
    // Packet decoding uses this live client instance; the observer only mirrors its status.
    const mappings = Net.mappings();
    state.mappingStatus = Net.client?.mappingStatus || mappings?.protocolStatus || null;
    return mappings;
}
function commit(at) {
    state.connection.lastPacketAt = at;
    Cache.set('world_state', state);
}
function selectedCharacter(character, at, source = 'character_selection_event') {
    if (!character || typeof character !== 'object') return;
    const id = character.id ?? character.character_id ?? character.actor_id;
    if (id === undefined || id === null) return;
    state.character.identity = clone(character);
    state.character.idKey = idKey(id);
    state.character.identityStale = false;
    state.character.position = null;
    state.character.identityObservedAt = at;
    state.character.identitySource = source;
    state.character.candidate = null;
    state.character.stats = null;
    state.character.statsObservedAt = null;
    state.character.statsSource = null;
    state.character.statsActorId = null;
    state.character.statsStale = false;
    state.character.pendingStats = null;
    state.character.inventoryWeight = null;
    state.character.inventoryWeightObservedAt = null;
    state.character.inventoryWeightStale = true;
    state.character.spells = null;
    state.character.spellsObservedAt = null;
    state.character.spellOptions = null;
    state.character.specialization = null;
    state.character.restrictions = null;
    state.character.mountXP = null;
    state.character.inventory = normalizeInventoryState({
        revision: ((safeInteger(state.character.inventory?.revision) ?? 0) + 1)
    });
    state.character.inventory.stale = true;
    if (state.map && !state.map.stale && Number.isFinite(state.map.observedAt) && state.map.observedAt >= at) {
        updateSelfPositionFromMap(at);
    }
}
function accountIdsIn(value, depth = 0, found = []) {
    if (!value || typeof value !== 'object' || depth > 10 || found.length >= 8) return found;
    for (const [key, child] of Object.entries(value)) {
        if (/^account_?id$/i.test(key)) {
            const id = idKey(child);
            if (id) found.push(id);
        } else if (child && typeof child === 'object') accountIdsIn(child, depth + 1, found);
    }
    return found;
}
function actorNameCandidates(actor) {
    const named = actor?.actor_information?.role_play_actor?.named_actor;
    if (!named || typeof named !== 'object') return [];
    const names = [];
    function visit(value, depth = 0) {
        if (!value || typeof value !== 'object' || depth > 8 || names.length >= 4) return;
        for (const [key, child] of Object.entries(value)) {
            if (typeof child === 'string' && child && /^(name|character_?name)$/i.test(key) && !names.includes(child)) names.push(child);
            else if (child && typeof child === 'object') visit(child, depth + 1);
        }
    }
    visit(named);
    return names;
}
function retroConnectionPosition(actorKey) {
    const candidate = state.character.candidate;
    const position = state.retro?.position;
    const currentMapId = state.currentMapId;
    const sessionStartedAt = state.connection?.sessionStartedAt || 0;
    const mapIsFresh = state.map && !state.map.stale && state.map.mapId === currentMapId &&
        Number.isFinite(state.currentMapIdObservedAt) && state.currentMapIdObservedAt >= sessionStartedAt &&
        Number.isFinite(state.retro.mapDataAt) && state.retro.mapDataAt >= sessionStartedAt &&
        Number.isFinite(state.retro.mapLoadedAt) && state.retro.mapLoadedAt >= state.retro.mapDataAt;
    if (!mapIsFresh || candidate?.connectionMatched !== true || candidate.stale ||
        idKey(candidate.actorId) !== actorKey || idKey(state.retro.connectionActorId) !== actorKey ||
        idKey(position?.actorId) !== actorKey || position.mapId !== currentMapId || position.stale === true ||
        !Number.isInteger(position.cellId) || !Number.isFinite(position.observedAt) ||
        position.observedAt < sessionStartedAt || !Number.isFinite(candidate.observedAt) ||
        candidate.observedAt < sessionStartedAt) return null;
    return position;
}
function updateSelfCandidate(actors, at) {
    const accountKey = idKey(Environment.ACCOUNT_ID);
    if (!accountKey) return;
    const matches = actors.filter(actor => accountIdsIn(actor?.actor_information).includes(accountKey));
    state.character.candidateAmbiguousCount = Math.max(0, matches.length - 1);
    if (matches.length !== 1) { state.character.candidate = null; return; }
    const actor = matches[0];
    const key = idKey(actor.actor_id), latest = key ? state.actorPositions[key] : null;
    state.character.candidate = {
        actorId: clone(actor.actor_id), nameCandidates: actorNameCandidates(actor),
        cellId: latest?.cellId ?? safeInteger(actor.disposition?.cell_id),
        direction: latest?.direction ?? safeInteger(actor.disposition?.direction),
        observedAt: at, source: 'unique_actor_account_id_match', confirmed: false, stale: false
    };
    attachPendingUnityStats();
}
function attachPendingUnityStats() {
    const pending = state.character.pendingStats;
    if (!pending || pending.stale || !Number.isFinite(pending.observedAt) ||
        pending.observedAt < (state.connection?.sessionStartedAt || 0)) return;
    let actorId = null;
    if (state.character.identity && !state.character.identityStale &&
        Number.isFinite(state.character.identityObservedAt) && state.character.identityObservedAt >= (state.connection?.sessionStartedAt || 0)) {
        actorId = state.character.identity.id ?? state.character.identity.actor_id ?? null;
    } else if (state.character.candidate && !state.character.candidate.stale &&
        state.character.candidate.source === 'unique_actor_account_id_match') {
        actorId = state.character.candidate.actorId;
    }
    if (!actorId) return;
    state.character.stats = clone(pending.stats);
    state.character.statsObservedAt = pending.observedAt;
    state.character.statsSource = pending.source;
    state.character.statsActorId = clone(actorId);
    state.character.statsMapId = state.currentMapId ?? state.map?.mapId ?? null;
    state.character.statsStale = false;
    state.character.pendingStats = null;
}
function identifySelf(request) {
    if (request?.confirmed !== true || typeof request.characterName !== 'string' || !request.characterName.trim() || !request.actorId) {
        throw new Error('Self identification requires an explicit user-confirmed name and actor ID.');
    }
    const candidate = state.character.candidate;
    const actorKey = idKey(request.actorId);
    const visibleNames = candidate?.nameCandidates || [];
    const visibleNameMismatch = visibleNames.length > 0 && !visibleNames.some(name => name.toLowerCase() === request.characterName.trim().toLowerCase());
    if (!candidate || candidate.stale || idKey(candidate.actorId) !== actorKey || visibleNameMismatch) {
        throw new Error('The actor/name pair is not a current unique account-matched map candidate.');
    }
    const actor = state.map?.snapshot?.actors?.find(item => idKey(item.actor_id) === actorKey);
    const connectionPosition = retroConnectionPosition(actorKey);
    if (!actor && !connectionPosition) throw new Error('The confirmed actor is no longer in the current map snapshot.');
    const confirmedActorId = actor?.actor_id ?? state.retro.connectionActorId;
    state.character.idKey = actorKey;
    const identitySource = connectionPosition ? 'user_confirmed_retro_connection_actor' : 'user_confirmed_map_actor';
    state.character.identity = { id: clone(confirmedActorId), name: request.characterName.trim(), source: identitySource };
    state.character.identitySource = identitySource;
    state.character.identityObservedAt = Date.now();
    candidate.confirmed = true;
    if (connectionPosition) {
        state.character.position = {
            mapId: connectionPosition.mapId,
            cellId: connectionPosition.cellId,
            direction: connectionPosition.direction ?? candidate.direction ?? null,
            source: 'retro_connection_actor',
            stale: false,
            observedAt: connectionPosition.observedAt,
            selfConfirmedByIdentity: true
        };
        state.freshness = 'fresh_self_identity_and_map';
    } else updateSelfPositionFromMap(state.character.identityObservedAt);
    state.character.identityStale = false;
    attachPendingUnityStats();
    if (state.character.stats && state.character.statsActorId && state.character.statsActorId !== actorKey) {
        state.character.statsStale = true;
    } else if (state.character.stats) state.character.statsStale = false;
    Cache.set('world_state', state);
    return { confirmed: true, position: state.character.position };
}
function updateSelfPositionFromMap(at) {
    if (!state.map || state.map.stale || !state.character.idKey || state.character.identityStale || !Array.isArray(state.map.snapshot?.actors)) return;
    const actor = state.map.snapshot.actors.find(item => idKey(item?.actor_id) === state.character.idKey);
    if (!actor || !actor.disposition) return;
    state.character.position = {
        mapId: state.map.mapId,
        cellId: safeInteger(actor.disposition.cell_id),
        direction: safeInteger(actor.disposition.direction),
        source: 'map_snapshot',
        stale: false,
        observedAt: at
    };
    state.freshness = 'fresh_self_identity_and_map';
}
function observeMapSnapshot(data, at) {
    const mapId = safeInteger(data.map_id);
    const actors = Array.isArray(data.actors) ? data.actors : [];
    state.map = {
        mapId,
        subareaId: safeInteger(data.subarea_id),
        snapshot: clone(data),
        stale: false,
        observedAt: at
    };
    state.currentMapId = mapId;
    state.currentMapIdObservedAt = at;
    state.mapIdSource = 'map_snapshot';
    state.freshness = 'fresh_map_snapshot';
    state.latestMapUpdates = {};
    state.latestMapUpdatesStale = false;
    state.actorPositions = {};
    for (const actor of actors) {
        const key = idKey(actor?.actor_id), cellId = safeInteger(actor?.disposition?.cell_id);
        if (!key || cellId === null) continue;
        state.actorPositions[key] = {
            actorId: clone(actor.actor_id),
            cellId,
            direction: safeInteger(actor.disposition.direction),
            observedAt: at,
            source: 'map_snapshot'
        };
    }
    updateSelfCandidate(actors, at);
    updateSelfPositionFromMap(at);
}
function observeMovement(data, at) {
    const actorId = data.character_id ?? data.actor_id;
    const key = idKey(actorId);
    const cells = Array.isArray(data.cells) ? data.cells.map(safeInteger).filter(Number.isSafeInteger) : [];
    if (!key || !cells.length) return;
    const position = {
        actorId: clone(actorId),
        mapId: state.currentMapId ?? null,
        mapIdFresh: Number.isFinite(state.currentMapIdObservedAt) && state.currentMapIdObservedAt >= SESSION_STARTED_AT,
        cellId: cells[cells.length - 1],
        path: cells,
        direction: safeInteger(data.direction),
        observedAt: at,
        source: 'server_movement_event'
    };
    state.actorPositions[key] = position;
    if (key === state.character.idKey && !state.character.identityStale) {
        state.character.position = { ...position, stale: false, selfConfirmedByIdentity: true };
        state.freshness = 'fresh_self_movement';
    }
}
function observeOrientation(data, at) {
    const key = idKey(data.actor_id ?? data.character_id);
    const direction = safeInteger(data.direction);
    if (!key || direction === null) return;
    const previous = state.actorPositions[key];
    if (previous) state.actorPositions[key] = { ...previous, direction, directionObservedAt: at };
    if (key === state.character.idKey && !state.character.identityStale && state.character.position) {
        state.character.position = { ...state.character.position, direction, directionSource: 'server_orientation_event', stale: false, observedAt: at };
        state.freshness = 'fresh_self_orientation';
    }
}
function observeUnity(packet, data, type, at) {
    if (Environment.GAME_ID !== 1) {
        if (packet.from === 'client' && type === 'MapMovementRequest') {
            const mapId = safeInteger(data.map_id);
            state.latestMovementRequest = { mapId, cells: clone(data.cells), observedAt: at, source: 'client_outgoing_request' };
            if (mapId !== null) { state.currentMapId = mapId; state.currentMapIdObservedAt = at; state.mapIdSource = 'client_outgoing_movement_request'; }
            return;
        }
        if (packet.from === 'target' && /CharacterSelectionEvent$/.test(type)) selectedCharacter(data.success?.character || data.character, at);
        else if (packet.from === 'target' && type === 'MapComplementaryInformationEvent') observeMapSnapshot(data, at);
        else if (packet.from === 'target' && type === 'MapMovementEvent') observeMovement(data, at);
        else if (packet.from === 'target' && type === 'MapChangeOrientationEvent') observeOrientation(data, at);
        return;
    }
    if (packet.from === 'client' && type === 'MapMovementRequest') {
        const mapId = safeInteger(data.map_id);
        state.latestMovementRequest = {
            mapId,
            cells: clone(data.cells),
            observedAt: at,
            source: 'client_outgoing_request'
        };
        if (mapId !== null) {
            state.currentMapId = mapId;
            state.currentMapIdObservedAt = at;
            state.mapIdSource = 'client_outgoing_movement_request';
        }
        return;
    }
    if (/CharacterSelectionRequest$/.test(type) && packet.from === 'client' && data.character_id !== undefined) {
        selectedCharacter({ id: data.character_id }, at, 'character_selection_request');
        return;
    }
    if (packet.from !== 'target') return;
    if (/CharacterSelectionEvent$/.test(type)) selectedCharacter(data.success?.character || data.character, at);
    else if (type === 'CharacterCharacteristicsEvent' && data.stats && typeof data.stats === 'object') {
        state.character.pendingStats = {
            stats: clone(data.stats), observedAt: at,
            source: 'CharacterCharacteristicsEvent', stale: false
        };
        attachPendingUnityStats();
    }
    else if (type === 'CharacterLoadingCompleteEvent') state.character.loadingCompleteAt = at;
    else if (type === 'MapComplementaryInformationEvent' || type === 'FightMapInformationEvent') observeMapSnapshot(data, at);
    else if (type === 'MapMovementEvent') observeMovement(data, at);
    else if (type === 'MapChangeOrientationEvent') observeOrientation(data, at);
    else if (/^(Interactive|Stated|MapObstacle).*?(Event|Update)$/.test(type)) {
        state.latestMapUpdates[type] = { observedAt: at, data: clone(data) };
        state.latestMapUpdatesStale = false;
        const updates = Object.keys(state.latestMapUpdates);
        if (updates.length > 32) delete state.latestMapUpdates[updates[0]];
        if (state.map) state.map.updatesByType = state.latestMapUpdates;
    }
}
const RETRO_HASH = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
const isRetroHandler = (packet, manager, handler) => packet?.manager === manager && packet?.handler === handler;

function retroCellCodeToId(code) {
    if (typeof code !== 'string' || code.length !== 2) return null;
    const high = RETRO_HASH.indexOf(code[0]), low = RETRO_HASH.indexOf(code[1]);
    return high < 0 || low < 0 ? null : high * 64 + low;
}

function retroFields(packet) {
    if (Array.isArray(packet?.segments)) {
        if (packet.segments.length === 1 && Array.isArray(packet.segments[0])) return packet.segments[0].map(String);
        return packet.segments.map(value => Array.isArray(value) ? value.map(String) : String(value ?? ''));
    }
    return typeof packet?.payload === 'string' ? packet.payload.replace(/[\r\n\0]+$/g, '').split(';') : [];
}

function retroPayload(packet) {
    if (typeof packet?.payload === 'string') return packet.payload.replace(/[\r\n\0]+$/g, '');
    const fields = retroFields(packet);
    return fields.length ? fields.join(';') : '';
}

function retroMapData(packet, at) {
    const segments = Array.isArray(packet.segments) ? packet.segments : [];
    const mapId = safeInteger(Array.isArray(segments[0]) ? segments[0][0] : segments[0]);
    if (mapId === null) return;
    const date = typeof segments[1] === 'string' ? segments[1] : null;
    const previousMapId = state.currentMapId;
    state.currentMapId = mapId;
    state.currentMapIdObservedAt = at;
    state.mapIdSource = 'retro_GDM';
    state.map = {
        mapId, date, source: 'retro_GDM', observedAt: at, stale: false,
        loading: true,
        snapshot: { map_id: mapId, actors: [], stated_elements: [], interactive_elements: [] }
    };
    try {
        const exitData = typeof Map.exitCells === 'function' ? Map.exitCells(mapId) : null;
        state.map.exitCells = exitData?.candidates || [];
        state.map.exitCellsStatus = exitData?.status || 'map_api_unavailable';
        state.map.exitCellsLoadedAt = at;
    } catch (error) {
        state.map.exitCells = [];
        state.map.exitCellsStatus = 'unavailable';
        state.map.exitCellsError = String(error?.message || error);
    }
    state.retro.mapDataAt = at;
    state.retro.mapLoadedAt = null;
    state.retro.position = null;
    state.actorPositions = {};
    if (state.retro.pendingMovement) state.retro.pendingMovement.mapChangedTo = mapId;
    if (previousMapId !== mapId) state.freshness = 'fresh_retro_map_data';
}

function retroMapLoaded(at) {
    state.retro.mapLoadedAt = at;
    if (state.map) {
        state.map.loading = false;
        state.map.loadedAt = at;
        state.map.stale = false;
    }
    state.freshness = 'fresh_retro_map_loaded';
}

function parseRetroInventoryItem(raw) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw) return null;
    const fields = raw.split('~');
    if (fields.length < 4 || !fields[0] || !fields[1] || !fields[2] ||
        !/^[0-9a-f]+$/i.test(fields[0]) || !/^[0-9a-f]+$/i.test(fields[1]) || !/^[0-9a-f]+$/i.test(fields[2])) return null;
    if (fields[3] && !/^[0-9a-f]+$/i.test(fields[3])) return null;
    return {
        uid: parseInt(fields[0], 16),
        templateId: parseInt(fields[1], 16),
        quantity: parseInt(fields[2], 16),
        position: fields[3] ? parseInt(fields[3], 16) : -1,
        stats: fields.slice(4).join('~')
    };
}

function retroPacketSegments(packet) {
    if (Array.isArray(packet?.segments) && packet.segments.length) return packet.segments;
    if (typeof packet?.payload === 'string' && packet.payload !== '') return packet.payload.split('|');
    return null;
}

function retroPacketInteger(packet, key, index) {
    const segments = retroPacketSegments(packet);
    let value = packet?.[key];
    if (value === undefined || value === null) value = segments?.[index];
    if (Array.isArray(value)) value = value[0];
    return safeInteger(typeof value === 'string' ? value.trim() : value);
}

function retroMutationItems(packet, routeName) {
    const segments = retroPacketSegments(packet);
    if (Array.isArray(packet?.items) && (packet.items.length > 0 || !segments)) return packet.items;
    if (!segments) return Array.isArray(packet?.items) ? packet.items : null;

    const values = [];
    for (const segment of segments) {
        for (const value of (Array.isArray(segment) ? segment : [segment])) {
            if (typeof value === 'string' && value) values.push(value);
        }
    }
    if (!values.length) return null;

    const items = [];
    for (const value of values) {
        for (let group of value.split('*')) {
            if (!group) continue;
            if (routeName === 'Items.onAdd' && group[0] === 'G') {
                items.push({ kind: 'G', raw: group.slice(1) });
                continue;
            }
            if (routeName === 'Items.onAdd' && group[0] === 'O') group = group.slice(1);
            for (const rawItem of group.split(';').filter(Boolean)) {
                const item = parseRetroInventoryItem(rawItem);
                if (!item) return null;
                items.push(item);
            }
        }
    }
    return items;
}

function retroCharacterSelectionFields(packet) {
    let fields = Array.isArray(packet?.segments) ? packet.segments : null;
    if ((!fields || fields.length < 9) && typeof packet?.payload === 'string') fields = packet.payload.split('|');
    if (!fields || fields.length < 9) return null;
    const field = (index, key) => packet?.[key] ?? (typeof fields[index] === 'string' ? fields[index] : null);
    return {
        id: field(0, 'id') ?? field(0, 'character_id'),
        name: field(1, 'name'),
        level: field(2, 'level'),
        guild: field(3, 'guild'),
        sex: field(4, 'sex'),
        gfxID: field(5, 'gfxID'),
        color1: field(6, 'color1'),
        color2: field(7, 'color2'),
        color3: field(8, 'color3'),
        itemsSegment: fields.length > 9 ? fields[9] : undefined
    };
}

function retroSelectedInventoryItems(packet, selectionFields) {
    const itemSegment = selectionFields?.itemsSegment;
    const hasItemSegment = selectionFields && itemSegment !== undefined;
    if (Array.isArray(packet?.items) && (packet.items.length > 0 || !hasItemSegment)) return packet.items;

    // Some live Retro VM packet objects expose the ASK item list only in the
    // generic segments array, rather than as the parsed `items` property.
    if (Array.isArray(itemSegment)) return itemSegment.filter(value => value !== '').map(parseRetroInventoryItem).filter(Boolean);
    if (typeof itemSegment === 'string') return itemSegment.split(';').filter(Boolean).map(parseRetroInventoryItem).filter(Boolean);

    // `payload` starts after ASK|. Requiring its item-list field prevents an
    // unparsed selection event from being mistaken for an empty inventory.
    if (typeof packet?.payload === 'string') {
        const fields = packet.payload.split('|');
        if (fields.length > 9) return fields[9].split(';').filter(Boolean).map(parseRetroInventoryItem).filter(Boolean);
    }
    return Array.isArray(packet?.items) ? packet.items : null;
}

function retroSelectedCharacter(packet, at) {
    const selection = retroCharacterSelectionFields(packet);
    const snapshotItems = retroSelectedInventoryItems(packet, selection);
    const items = (snapshotItems || []).map(item => ({
        uid: item?.uid ?? null,
        templateId: item?.templateId ?? null,
        quantity: item?.quantity ?? null,
        position: item?.position ?? null,
        stats: typeof item?.stats === 'string' ? item.stats : ''
    }));
    selectedCharacter({
        id: safeInteger(selection?.id),
        name: typeof selection?.name === 'string' ? selection.name : null,
        level: safeInteger(selection?.level) ?? selection?.level ?? null,
        guild: selection?.guild ?? null,
        sex: selection?.sex ?? null,
        gfxID: selection?.gfxID ?? null,
        color1: selection?.color1 ?? null,
        color2: selection?.color2 ?? null,
        color3: selection?.color3 ?? null,
        items
    }, at);
    if (snapshotItems) replaceRetroInventory(items, at);
    state.retro.position = null;
    state.retro.connectionActorId = null;
    state.retro.connectionActorKey = null;
    state.retro.pendingMovement = null;
    state.retro.pendingRequest = null;
    state.retro.mapTransitionPacketAt = null;
    state.latestMovementRequest = null;
}

function retroCharacterStats(packet, at) {
    const fields = [
        'xp', 'xpLow', 'xpHigh', 'kamas', 'statsPoints', 'spellPoints', 'alignment', 'fakeAlignment',
        'alignmentValue', 'rankValue', 'honour', 'disgrace', 'pvpEnabled', 'life', 'lifeMax', 'energy',
        'energyMax', 'initiative', 'prospecting', 'characteristics', 'characteristicsById'
    ];
    const stats = {};
    for (const field of fields) if (packet[field] !== undefined) stats[field] = clone(packet[field]);
    state.character.stats = stats;
    state.character.statsObservedAt = at;
    state.character.statsSource = 'Account.onStats';
    state.character.statsActorId = state.character.idKey ? clone(state.character.identity?.id ?? null) : null;
    state.character.statsStale = false;
    if (packet.kamas !== undefined) {
        state.character.inventory.kamas = safeInteger(packet.kamas);
        state.character.inventory.kamasStale = false;
        state.character.inventory.kamasObservedAt = at;
        state.character.inventory.updatedAt = at;
    }
}

function retroActorRows(packet) {
    const segments = Array.isArray(packet.segments) ? packet.segments : [];
    return segments.map(value => Array.isArray(value) ? value.map(String) : String(value ?? '').split(';'));
}

function retroSnapshotActors() {
    return Object.values(state.actorPositions || {})
        .filter(actor => actor?.mapId === state.currentMapId && actor.actorId !== undefined)
        .map(actor => ({
            actor_id: clone(actor.actorId),
            name: actor.name || null,
            disposition: { cell_id: actor.cellId, direction: actor.direction }
        }));
}

function retroMovementEvent(packet, at) {
    for (const row of retroActorRows(packet)) {
        const marker = String(row[0] ?? '');
        if (marker.startsWith('-')) {
            const removedId = safeInteger(marker.slice(1));
            const removedKey = idKey(removedId);
            if (removedKey) delete state.actorPositions[removedKey];
            continue;
        }
        if (!marker.startsWith('+')) continue;

        const cellId = safeInteger(marker.slice(1));
        const direction = safeInteger(row[1]);
        const actorId = safeInteger(row[3]);
        if (cellId === null || actorId === null) continue;
        const key = idKey(actorId);
        if (!key) continue;
        const actor = {
            actorId: clone(actorId), cellId, direction,
            name: typeof row[4] === 'string' ? row[4] : null,
            mapId: state.currentMapId,
            observedAt: at,
            source: 'retro_GM'
        };
        state.actorPositions[key] = actor;

        if (key === state.retro.connectionActorKey) {
            state.retro.position = {
                mapId: state.currentMapId, cellId, direction,
                actorId: clone(actorId), observedAt: at, stale: false, source: 'retro_GM_connection_actor'
            };
            if (state.retro.pendingMovement?.mapChangedTo === state.currentMapId) state.retro.pendingMovement = null;
        }
        if (key === state.character.idKey && state.character.identityStale !== true) {
            const identityObservedAt = state.character.identityObservedAt;
            const mapDataAt = state.retro.mapDataAt;
            const currentMapObservedAt = state.currentMapIdObservedAt;
            const identityName = state.character.identity?.name;
            const actorNameMatches = !identityName || !actor.name || actor.name === identityName;
            const currentSessionMatch = Number.isFinite(identityObservedAt) && identityObservedAt >= (state.connection?.sessionStartedAt || 0) &&
                Number.isFinite(mapDataAt) && mapDataAt >= identityObservedAt &&
                Number.isFinite(currentMapObservedAt) && currentMapObservedAt >= identityObservedAt &&
                state.map?.stale !== true && state.map?.mapId === state.currentMapId;
            if (currentSessionMatch && actorNameMatches) {
                // Account.onCharacterSelected identifies this exact actor ID.
                // Use the same-connection GM actor as the initial Retro Self
                // position after reconnect, before any movement request exists.
                state.retro.connectionActorId = clone(actorId);
                state.retro.connectionActorKey = key;
                state.retro.position = {
                    mapId: state.currentMapId, cellId, direction,
                    actorId: clone(actorId), observedAt: at, stale: false,
                    source: 'retro_GM_confirmed_identity'
                };
                state.character.position = {
                    mapId: state.currentMapId, cellId, direction,
                    actorId: clone(actorId), observedAt: at, stale: false, selfConfirmedByIdentity: true,
                    source: 'retro_GM_confirmed_identity'
                };
                state.freshness = 'fresh_self_movement';
            }
        }
    }

    const actors = retroSnapshotActors();
    state.map = {
        ...(state.map || {}), mapId: state.currentMapId, observedAt: at, stale: false,
        snapshot: { map_id: state.currentMapId, actors, stated_elements: [], interactive_elements: [] },
        actorCount: actors.length
    };
    if (state.character.idKey) updateSelfPositionFromMap(at);
}

function retroClientMovementRequest(packet, at) {
    const body = retroPayload(packet);
    if (!body.startsWith('001')) return;
    const path = body.slice(3);
    if (!path || path.length % 3 !== 0 || !/^(?:[a-h][a-zA-Z0-9_-]{2})+$/.test(path)) return;
    state.retro.pendingRequest = { mapId: state.currentMapId, path, observedAt: at };
    state.latestMovementRequest = { mapId: state.currentMapId, path, observedAt: at, source: 'retro_client_GA001' };
}

function retroServerMovementAction(packet, at) {
    const request = state.retro.pendingRequest;
    const fields = retroFields(packet);
    if (fields.length < 4 || fields[1] !== '1') return;
    const actorId = safeInteger(fields[2]);
    const serverPath = fields.slice(3).join(';');
    if (actorId === null || !serverPath.startsWith('a')) return;
    const startCell = retroCellCodeToId(serverPath.slice(1, 3));
    const path = serverPath.slice(3);
    if (startCell === null || !path || path.length % 3 !== 0 || !/^(?:[a-h][a-zA-Z0-9_-]{2})+$/.test(path)) return;

    const key = idKey(actorId);
    if (!key) return;
    const identityActorMatches = state.character.identityStale !== true && state.character.idKey === key;
    const connectionActorMatches = state.retro.connectionActorKey === key;
    const selfActorMatches = identityActorMatches || connectionActorMatches;
    if (state.retro.connectionActorKey && !connectionActorMatches && !identityActorMatches) return;
    const requestIsRecent = request && request.mapId === state.currentMapId &&
        Number.isFinite(request.observedAt) && at >= request.observedAt && at - request.observedAt <= 10000;
    const requestPathMatches = requestIsRecent && path === request.path;
    const requestPathIsAcceptedPrefix = requestIsRecent && typeof request.path === 'string' && request.path.startsWith(path);
    // Retro may acknowledge only the walkable prefix of a client movement path.
    // Once Self is correlated to this actor, every server movement action for
    // that actor is authoritative even when the accepted path differs.
    const requestMatches = requestPathMatches || (selfActorMatches && requestPathIsAcceptedPrefix);
    // Navigator sends can bypass the decoded client-packet observer. Once the
    // client actor is known, the server action itself still reports that actor's
    // start cell and accepted path, so use it to keep position in sync.
    if (!selfActorMatches && !requestPathMatches) return;
    const destination = retroCellCodeToId(path.slice(-2));
    if (destination === null) return;

    state.retro.connectionActorId = clone(actorId);
    state.retro.connectionActorKey = key;
    state.retro.pendingMovement = {
        mapId: state.currentMapId, actionId: fields[0], actorId: clone(actorId),
        startCell, destination, requestPath: requestMatches ? request.path : null,
        serverPath, observedAt: at
    };
    state.retro.position = {
        mapId: state.currentMapId, cellId: startCell, actorId: clone(actorId),
        observedAt: at, stale: false, source: requestMatches ? 'retro_client_GA_response' : 'retro_server_GA_action'
    };
    const actor = state.actorPositions[key];
    state.character.candidate = {
        actorId: clone(actorId), nameCandidates: actor?.name ? [actor.name] : [],
        cellId: startCell, direction: actor?.direction ?? null, observedAt: at,
        source: requestMatches ? 'retro_client_GA_response' : 'retro_server_GA_action', confirmed: false, stale: false,
        connectionMatched: true
    };
    state.character.candidateAmbiguousCount = 0;
    state.latestMovementRequest = {
        ...(requestMatches ? request : { mapId: state.currentMapId, path, observedAt: at }),
        actorId: clone(actorId), destination, serverPath, serverActionAt: at,
        source: requestMatches ? 'retro_client_GA_response' : 'retro_server_GA_action'
    };
    if (requestMatches || selfActorMatches) state.retro.pendingRequest = null;
    state.freshness = 'fresh_retro_connection_position';
}

function retroClientMovementAck(packet, at) {
    const movement = state.retro.pendingMovement;
    if (!movement) return;
    const match = retroPayload(packet).match(/^K(-?\d+)$/);
    if (!match || String(match[1]) !== String(movement.actionId)) return;
    state.retro.position = {
        mapId: movement.mapId, cellId: movement.destination, actorId: clone(movement.actorId),
        observedAt: at, stale: false, source: 'retro_client_GKK_ack'
    };
    state.retro.pendingMovement.clientAcknowledgedAt = at;
    const actorKey = idKey(movement.actorId);
    if (actorKey && state.actorPositions[actorKey]) {
        state.actorPositions[actorKey] = { ...state.actorPositions[actorKey], cellId: movement.destination, observedAt: at };
    }
    if (state.latestMovementRequest?.serverPath === movement.serverPath) {
        state.latestMovementRequest = { ...state.latestMovementRequest, clientAcknowledgedAt: at };
    }
    if (actorKey && state.character.idKey === actorKey) {
        state.character.position = { ...state.retro.position, selfConfirmedByIdentity: true };
        state.freshness = 'fresh_self_movement';
    }
    state.retro.pendingMovement = null;
}

function observeRetro(packet, at) {
    const route = `${packet.manager || ''}.${packet.handler || packet.header || packet.type || ''}`;
    const from = packet.fromType || null;

    if (from === 'server' && isRetroHandler(packet, 'Account', 'onCharacterSelected')) retroSelectedCharacter(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Account', 'onStats')) retroCharacterStats(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onAdd')) upsertRetroInventory(retroMutationItems(packet, 'Items.onAdd'), 'Items.onAdd', at);
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onChange')) upsertRetroInventory(retroMutationItems(packet, 'Items.onChange'), 'Items.onChange', at);
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onRemove')) removeRetroInventoryItem(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onQuantity')) updateRetroInventoryQuantity(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onMovement')) updateRetroInventoryPosition(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Account', 'onNewLevel')) {
        const level = safeInteger(packet.level ?? packet.newLevel);
        if (level !== null && state.character.identity) state.character.identity = { ...state.character.identity, level };
    }
    else if (from === 'server' && isRetroHandler(packet, 'Items', 'onWeight')) {
        const rawCurrent = safeInteger(packet.currentValue ?? packet.current);
        const rawMax = safeInteger(packet.maxValue ?? packet.max);
        const current = rawCurrent !== null && rawCurrent >= 0 ? rawCurrent : null;
        const max = rawMax !== null && rawMax > 0 ? rawMax : null;
        state.character.inventoryWeight = {
            current, max,
            currentValue: current, maxValue: max,
            reportedValues: Array.isArray(packet.reportedValues) ? clone(packet.reportedValues) : null,
            raw: typeof packet.raw === 'string' ? packet.raw : null
        };
        state.character.inventoryWeightObservedAt = at;
        state.character.inventoryWeightStale = current === null || max === null;
    }
    else if (from === 'server' && isRetroHandler(packet, 'Spells', 'onList')) {
        state.character.spells = Array.isArray(packet.spells) ? clone(packet.spells) : [];
        state.character.spellsObservedAt = at;
    }
    else if (from === 'server' && isRetroHandler(packet, 'Spells', 'onChangeOption')) {
        state.character.spellOptions = { canSeeAllSpells: packet.canSeeAllSpells ?? null, observedAt: at };
    }
    else if (from === 'server' && isRetroHandler(packet, 'Specialization', 'onSet')) {
        state.character.specialization = { value: packet.payload ?? packet.specialization ?? null, observedAt: at };
    }
    else if (from === 'server' && isRetroHandler(packet, 'Account', 'onRestrictions')) {
        state.character.restrictions = { payload: packet.payload ?? null, observedAt: at };
    }
    else if (from === 'server' && isRetroHandler(packet, 'Mount', 'onXP')) {
        state.character.mountXP = { payload: packet.payload ?? null, observedAt: at };
    }
    else if (from === 'server' && isRetroHandler(packet, 'Game', 'onMapData')) retroMapData(packet, at);
    else if (from === 'server' && isRetroHandler(packet, 'Game', 'onMapLoaded')) retroMapLoaded(at);
    else if (from === 'server' && isRetroHandler(packet, 'Game', 'onMovement')) retroMovementEvent(packet, at);
    else if (from === 'client' && packet.header === 'GA' && packet.action === 'A') retroClientMovementRequest(packet, at);
    else if (from === 'server' && packet.header === 'GA' && packet.action === 'A') retroServerMovementAction(packet, at);
    else if (from === 'client' && packet.header === 'GK') retroClientMovementAck(packet, at);
    else if (from === 'server' && packet.header === 'GA' && retroPayload(packet).startsWith(';2;')) {
        const fields = retroFields(packet);
        const actorId = safeInteger(fields[2]);
        if (actorId !== null && idKey(actorId) === state.retro.connectionActorKey) {
            state.retro.mapTransitionPacketAt = at;
        }
    }

    if (!/(map|character|context|actor|position|movement|account|stats|weight|spell|item|mount|restriction|specialization)/i.test(route) || /chat/i.test(route)) return;
    const entry = { route, from, observedAt: at };
    if (isRetroHandler(packet, 'Game', 'onMapData')) {
        entry.mapId = state.currentMapId;
        const segments = packet.segments || [];
        entry.date = typeof segments[1] === 'string' ? segments[1] : null;
    } else {
        entry.data = clone(packet);
    }
    state.latestStateByRoute[route] = entry;
    state.latestStateByRouteStale = false;
    const routes = Object.keys(state.latestStateByRoute);
    if (routes.length > 32) {
        routes.sort((a, b) => state.latestStateByRoute[a].observedAt - state.latestStateByRoute[b].observedAt);
        delete state.latestStateByRoute[routes[0]];
    }
    if (/character|self/i.test(route)) state.character.latestEvent = entry;
}

function observePacket(packet) {
    try {
        const at = Date.now();
        const type = String(packet.mappedType || packet.type || '');
        if (type === 'disconnected' || packet.disconnected === true) {
            state.connection.connected = false;
            state.connection.disconnectedAt = at;
            state.freshness = 'stale_disconnected';
            if (state.character) state.character.inventoryWeightStale = true;
            Cache.set('world_state', state);
            return;
        }
        if (typeof packet.asMappedObject !== 'function') {
            observeRetro(packet, at);
            commit(at);
            return;
        }
        const data = packet.asMappedObject();
        observeUnity(packet, data, type, at);
        commit(at);
    } catch (error) {
        state.captureErrors++;
        Cache.set('world_state', state);
        if (state.captureErrors <= 3) Debug.warn('Automatic state observer: ' + String(error.message || error));
    }
}

function answerRequest(request) {
    if (request?.operation === 'status' || request?.operation === undefined) {
        refreshMappingInstance();
        Cache.set('world_state', state);
        return Cache.get('world_state');
    }
    if (request?.operation === 'identify_self') return identifySelf(request);
    throw new Error('Supported operation: status');
}
function registerPacketObserver() {
    if (state.observer.packetObserverRegistered) return;
    try {
        Net.any(observePacket);
        state.observer.packetObserverRegistered = true;
    } catch (error) {
        state.observer.registrationErrors++;
        state.observer.lastRegistrationError = String(error.message || error);
        if (state.observer.registrationErrors <= 3) Debug.warn('Automatic state observer registration: ' + state.observer.lastRegistrationError);
    }
}
function registerRequestHandler() {
    if (state.observer.requestHandlerRegistered) return;
    try {
        Agent.onRequest(answerRequest);
        state.observer.requestHandlerRegistered = true;
    } catch (error) {
        state.observer.registrationErrors++;
        state.observer.lastRegistrationError = String(error.message || error);
        if (state.observer.registrationErrors <= 3) Debug.warn('Automatic state status handler: ' + state.observer.lastRegistrationError);
    }
}
// Keep the observer explicitly referenced for the lifetime of this VM. The
// packet handler also references it, but this heartbeat guards against runtime
// handler bookkeeping changes, retries registration if the client was not ready
// at VM initialization, and checkpoints the latest snapshot in Cache.
setInterval(() => {
    try {
        if (state.connection.connected) {
            registerPacketObserver();
            registerRequestHandler();
            state.observer.lastHeartbeatAt = Date.now();
            Cache.set('world_state', state);
        }
    } catch (error) {
        state.captureErrors++;
        if (state.captureErrors <= 3) Debug.warn('Automatic state cache checkpoint: ' + String(error.message || error));
    }
}, 10000);
registerPacketObserver();
registerRequestHandler();
Cache.set('world_state', state);
Debug.info('Automatic map/character state observer ready, build ' + OBSERVER_BUILD);
