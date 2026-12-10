'use strict';

let phase = 'ready';
let currentMapId = null;
let position = null;
let pending = null;
let history = [];
let requestHandler = null;
const SAME_MAP_TRANSITION_GRACE_MS = 500;

function summary() {
    return {
        game: 'dofus-retro', phase, currentMapId, position,
        pending: pending ? {
            mapId: pending.mapId, startCell: pending.startCell, destination: pending.destination,
            path: pending.path, serverActionId: pending.serverActionId,
            serverActorId: pending.serverActorId, mapChangedTo: pending.mapChangedTo,
            expectedMapId: pending.expectedMapId, waitForMapTransition: pending.waitForMapTransition
        } : null,
        history: history.slice(-100), electronAvailable: Electron.available === true
    };
}

function publish() { Cache.set('retro_navigation', summary()); }

function record(event, detail = {}) {
    history.push({ event, ...detail, at: Date.now() });
    if (history.length > 500) history.shift();
    publish();
}

function packetPayload(packet) {
    if (typeof packet?.payload === 'string') return packet.payload.replace(/[\r\n\0]+$/g, '');
    if (Array.isArray(packet?.segments)) {
        const first = packet.segments.length === 1 ? packet.segments[0] : packet.segments;
        if (Array.isArray(first)) return first.map(value => value == null ? '' : String(value)).join(';');
        return String(first ?? '');
    }
    return '';
}

function decodeCellCode(code) {
    if (typeof code !== 'string' || code.length !== 2) return null;
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
    const high = alphabet.indexOf(code[0]), low = alphabet.indexOf(code[1]);
    return high < 0 || low < 0 ? null : high * 64 + low;
}

function finish(result) {
    const active = pending;
    if (!active) return;
    clearTimeout(active.timer);
    clearTimeout(active.sameMapTimer);
    pending = null;
    if (result.status === 'completed') {
        currentMapId = active.mapId;
        position = { mapId: active.mapId, cellId: active.destination, observedAt: Date.now(), source: 'retro_movement_ack' };
    } else if (result.status === 'map_changed') {
        currentMapId = result.mapId;
        position = null;
    }
    phase = result.status;
    record(result.status, { ...result, request: active.request, mapId: active.mapId });
    active.resolve({ ...summary(), result });
}

function fail(error, status = 'error') {
    const active = pending;
    phase = status;
    if (active) {
        clearTimeout(active.timer);
        clearTimeout(active.sameMapTimer);
        pending = null;
        active.resolve({ ...summary(), result: { status, error: String(error?.message || error) } });
    }
    record(status, { error: String(error?.message || error) });
}

function parseAction(packet) {
    const payload = packetPayload(packet);
    const parts = payload.split(';');
    if (parts.length < 4 || parts[1] !== '1') return null;
    const actorId = Number(parts[2]);
    if (!Number.isSafeInteger(actorId)) return null;
    return { gameActionId: parts[0], actorId, path: parts.slice(3).join(';') };
}

function parseMapId(packet) {
    const segments = packet?.segments;
    const value = Array.isArray(segments) && segments.length ? segments[0] : packetPayload(packet).split('|')[0];
    const mapId = Number(value);
    return Number.isSafeInteger(mapId) && mapId >= 0 ? mapId : null;
}

function tryCompleteSameMap() {
    if (!pending?.serverActionId || !pending.clientAckId) return;
    if (String(pending.serverActionId) !== String(pending.clientAckId)) return;
    if (pending.transitionPacketSeen || pending.mapChangedTo !== undefined) return;
    if (pending.waitForMapTransition || (pending.expectedMapId !== null && pending.expectedMapId !== undefined)) {
        phase = 'waiting_map_transition';
        publish();
        return;
    }
    if (pending.sameMapTimer) return;
    phase = 'waiting_map_transition';
    pending.sameMapTimer = setTimeout(() => {
        const active = pending;
        if (!active) return;
        active.sameMapTimer = null;
        if (active.transitionPacketSeen || active.mapChangedTo !== undefined) return;
        if (!active.serverActionId || !active.clientAckId ||
            String(active.serverActionId) !== String(active.clientAckId)) return;
        finish({ status: 'completed', mapId: active.mapId, startCell: active.startCell, destination: active.destination,
            actorId: active.serverActorId, acknowledgedActionId: active.clientAckId });
    }, SAME_MAP_TRANSITION_GRACE_MS);
    publish();
}

function observePacket(packet) {
    try {
        if (!packet || !pending) return;
        const header = String(packet.header || '');
        const direction = packet.fromType || (packet.from === 'target' ? 'server' : packet.from);

        if (direction === 'server' && header === 'GA') {
            const payload = packetPayload(packet);
            const transition = payload.match(/^;2;(-?\d+);/);
            if (transition && Number(transition[1]) === pending.serverActorId) {
                pending.transitionPacketSeen = true;
                clearTimeout(pending.sameMapTimer);
                pending.sameMapTimer = null;
                phase = 'waiting_map_data';
                record('map_transition_packet', { actorId: pending.serverActorId });
                return;
            }
            const action = parseAction(packet);
            if (action && action.path.endsWith(pending.path) &&
                (pending.actorId === null || pending.actorId === undefined || String(action.actorId) === String(pending.actorId))) {
                const startCell = action.path[0] === 'a' ? decodeCellCode(action.path.slice(1, 3)) : null;
                if (startCell !== pending.startCell) {
                    fail(new Error(`Movement response start cell mismatch: expected ${pending.startCell}, got ${startCell}`), 'rejected');
                    return;
                }
                pending.serverActionId = action.gameActionId;
                pending.serverActorId = action.actorId;
                pending.serverPath = action.path;
                phase = 'waiting_client_ack';
                record('server_movement_action', { actorId: action.actorId, path: action.path, actionId: action.gameActionId });
                tryCompleteSameMap();
            }
            return;
        }

        if (direction === 'client' && header === 'GK') {
            const body = packetPayload(packet);
            const match = body.match(/^K(-?\d+)$/);
            if (match && pending.serverActionId !== undefined) {
                pending.clientAckId = match[1];
                record('client_movement_ack', { actionId: match[1] });
                tryCompleteSameMap();
            }
            return;
        }

        if (direction === 'server' && packet.manager === 'Game' && packet.handler === 'onMapData') {
            const announcedMapId = parseMapId(packet);
            if (announcedMapId !== null && announcedMapId !== pending.mapId) {
                pending.mapChangedTo = announcedMapId;
                pending.mapDataAt = Date.now();
                clearTimeout(pending.sameMapTimer);
                pending.sameMapTimer = null;
                phase = 'waiting_map_loaded';
                record('map_data_after_move', { from: pending.mapId, to: announcedMapId });
            }
            return;
        }

        if (direction === 'server' && packet.manager === 'Game' && packet.handler === 'onMapLoaded' && pending.mapChangedTo !== undefined) {
            const mapId = pending.mapChangedTo;
            if (pending.expectedMapId !== null && pending.expectedMapId !== undefined && mapId !== pending.expectedMapId) {
                finish({ status: 'unexpected_map', mapId, expectedMapId: pending.expectedMapId });
            } else {
                finish({ status: 'map_changed', mapId, fromMapId: pending.mapId, destinationCell: pending.destination,
                    actorId: pending.serverActorId ?? null });
            }
        }
    } catch (error) {
        fail(error);
    }
}

Net.any(observePacket);

Agent.onRequest(async request => {
    if (request?.operation === 'status') return summary();
    if (request?.operation === 'stop') {
        fail(new Error('Stopped by caller'), 'stopped');
        return summary();
    }
    if (request?.operation !== 'move') throw new Error('Supported operations: status, move, stop');
    if (pending) throw new Error('Retro navigator is already handling a movement');
    if (typeof Electron === 'undefined' || Electron.available !== true) {
        phase = 'blocked';
        throw new Error('Electron.evaluate is unavailable for this Retro process');
    }

    const mapId = request.mapId;
    const startCell = request.startCell;
    const actorId = request.actorId ?? null;
    const destination = request.destination;
    const path = request.path;
    if (!Number.isSafeInteger(mapId) || mapId < 0 || !Number.isInteger(startCell) || startCell < 0 ||
        !Number.isInteger(destination) || destination < 0 || typeof path !== 'string' ||
        !path.length || path.length % 3 !== 0 || !/^[a-h][a-zA-Z0-9_-]{2}(?:[a-h][a-zA-Z0-9_-]{2})*$/.test(path)) {
        throw new Error('Retro movement requires a map ID, start/destination cells, and encoded direction-cell path');
    }

    const requestText = `GA001${path}`;
    const timeoutMs = Number.isInteger(request.timeoutMs) ? Math.min(Math.max(request.timeoutMs, 1000), 60000) : 25000;
    const completion = new Promise(resolve => {
        pending = {
            mapId, startCell, destination, path, request: requestText,
            actorId,
            expectedMapId: request.expectedMapId ?? null,
            waitForMapTransition: request.waitForMapTransition === true,
            timer: null, resolve
        };
    });

    pending.timer = setTimeout(() => {
        if (pending) finish({ status: 'timed_out', mapId, startCell, destination });
    }, timeoutMs);

    phase = 'preprocessing';
    record('movement_preprocessing', { mapId, startCell, destination, path });
    try {
        const processed = await Electron.evaluate(`applyPacketToSendPostProcessing(${JSON.stringify(requestText)})`);
        if (typeof processed !== 'string' || !processed.length) throw new Error('Packet post-processing returned no string');
        if (!pending) return completion;
        pending.processedLength = processed.length;
        await Net.sendRaw(processed);
        if (pending) {
            pending.sentAt = Date.now();
            phase = 'waiting_server_action';
            record('movement_sent', { mapId, startCell, destination, path, processedLength: processed.length });
        }
    } catch (error) {
        fail(error, 'send_failed');
    }
    return completion;
});

publish();
