// Automatically started Unity navigation controller. The injected Map API
// configures it from fresh Self state and the live confirmed mapping adapter.
// Map assets are host-loaded and shared; this VM does not read map files.
let config = null;
let phase = 'unconfigured';
let position = null;
let currentMapId = null;
let entities = new Map();
let interactiveCells = [];
let steps = [];
let index = 0;
let pending = null;
let terminal = null;
let deadline = 0;
let generation = 0;
let history = [];
let actions = [];
let completedActions = new Set();
let pendingAction = null;
let recovery = null;
let completionAction = null;
let recoverOnStart = false;
let mapChangeNotBefore = 0;
let mapChangeRetryCount = 0;
let failedExitCells = new Set();
let rendererFinished = false;
let moveCompletionWaiter = null;
let navigationCompletionWaiter = null;
const MAP_CHANGE_DELAY_PER_CELL_MS = 500;
const liveMappings = typeof Net.mappings === 'function' ? Net.mappings() : null;
let mappingAdapter = null;
let mappingRefreshedAt = null;

function summary() {
    return {
        phase, currentMapId, position, index, stepCount: steps.length,
        pending, pendingAction, recovery, terminal, history, deadline, configured: !!config,
        protocolVersion: mappingAdapter?.protocolVersion || null, movementConfirmed: !!mappingAdapter,
        mapChangeRetryCount, mapChangeNotBefore
    };
}
function refreshedAdapter(mappings = liveMappings) {
    const version = mappings?.protocolStatus?.runtimeVersion;
    const confirmations = Object.values(mappings?.confirmedPacketTypes || {});
    const movement = confirmations.find(item => item?.protocolVersion === version && item.direction === 'client_to_server' &&
        item.semanticType?.split('.').pop() === 'MapMovementRequest' && item.fields?.cells && item.fields?.map_id);
    if (!movement) { mappingAdapter = null; mappingRefreshedAt = Date.now(); return null; }
    const change = confirmations.find(item => item?.protocolVersion === version && item.direction === 'client_to_server' &&
        /MapChange.*Request$/.test(item.semanticType?.split('.').pop() || '') &&
        (item.fields?.map_id || item.fields?.mapId || item.fields?.destination_map_id));
    mappingAdapter = {
        movementType: movement.typeUrl,
        movementCellsField: movement.fields.cells,
        movementMapField: movement.fields.map_id,
        mapFieldEncoding: 'long',
        ...(change ? {
            changeType: change.typeUrl,
            changeDestinationField: change.fields.map_id || change.fields.mapId || change.fields.destination_map_id
        } : {}),
        protocolVersion: version
    };
    mappingRefreshedAt = Date.now();
    if (config) config = { ...config, ...mappingAdapter };
    return mappingAdapter;
}
refreshedAdapter();
function publish() { Cache.set('navigation', summary()); }
function movementDelayForCells(cells) { return Math.max(1, cells.length - 1) * MAP_CHANGE_DELAY_PER_CELL_MS; }
function settleNavigationCompletion(error = null) {
    const waiter = navigationCompletionWaiter;
    navigationCompletionWaiter = null;
    if (!waiter) return;
    if (error) waiter.reject(error instanceof Error ? error : new Error(String(error)));
    else waiter.resolve(summary());
}
function setPhase(value, timeout = 0) {
    phase = value;
    deadline = timeout ? Date.now() + timeout : 0;
    publish();
    if (value === 'completed') settleNavigationCompletion();
    else if (value === 'blocked' || value === 'stopped') settleNavigationCompletion(new Error(`Navigation ${value}`));
}
function record(event, extra = {}) {
    history.push({ event, ...extra, at: Date.now() });
    if (history.length > 1000) history.shift();
}
function rejectMoveCompletion(error) {
    const waiter = moveCompletionWaiter;
    moveCompletionWaiter = null;
    if (waiter) waiter.reject(error instanceof Error ? error : new Error(String(error)));
}
function halt(reason, extra = {}) {
    generation++;
    record('stopped', { reason, ...extra });
    setPhase('stopped');
    rejectMoveCompletion(reason);
}
function isSelf(id) { return id && id.low === config.actorLow && id.high === config.actorHigh; }
function actorKey(id) {
    return id && Number.isInteger(id.low) && Number.isInteger(id.high) ? `${id.low}:${id.high}` : null;
}
function number64(value) {
    if (Number.isSafeInteger(value)) return value;
    if (typeof value === 'string') { const number = Number(value); return Number.isSafeInteger(number) ? number : null; }
    if (value && Number.isInteger(value.low) && Number.isInteger(value.high)) {
        const number = (value.low >>> 0) + value.high * 4294967296;
        return Number.isSafeInteger(number) ? number : null;
    }
    return null;
}
function decodeBits(value) {
    if (typeof value !== 'string') throw new Error('Map bitset must be base64');
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== 70 || bytes.toString('base64') !== value) throw new Error('Invalid map bitset');
    let result = '';
    for (let i = 0; i < 560; i++) result += (bytes[i >> 3] & (1 << (i & 7))) ? '1' : '0';
    return result;
}
function neighbors(id) {
    const row = Math.floor(id / 14), col = id % 14, odd = row % 2 === 1;
    const offsets = [[0, 1], [1, odd ? 1 : 0], [2, 0], [1, odd ? 0 : -1],
    [0, -1], [-1, odd ? 0 : -1], [-2, 0], [-1, odd ? 1 : 0]];
    const result = [];
    for (let direction = 0; direction < offsets.length; direction++) {
        const r = row + offsets[direction][0], c = col + offsets[direction][1];
        if (r >= 0 && r < 40 && c >= 0 && c < 14) result.push({ cell: r * 14 + c, direction });
    }
    return result;
}
function finalDirection(cells) {
    if (cells.length < 2) return null;
    const from = cells[cells.length - 2], to = cells[cells.length - 1];
    if (!Number.isInteger(from) || from < 0 || from >= 560) return null;
    return neighbors(from).find(item => item.cell === to)?.direction ?? null;
}
function plan(step, start, excludedExits = new Set()) {
    const exits = new Set(step.exitCells.filter(cell => !excludedExits.has(cell))), blocked = new Set([...entities.values(), ...interactiveCells]);
    blocked.delete(start);
    const previous = new Map([[start, null]]), queue = [start];
    let target = null;
    for (let i = 0; i < queue.length; i++) {
        const here = queue[i];
        if (exits.has(here) && !blocked.has(here)) { target = here; break; }
        for (const next of neighbors(here)) {
            if (previous.has(next.cell) || blocked.has(next.cell) || step.movement[next.cell] !== '1') continue;
            if (step.transition[next.cell] === '1' && !exits.has(next.cell)) continue;
            previous.set(next.cell, { cell: here, direction: next.direction });
            queue.push(next.cell);
        }
    }
    if (target === null) return null;
    const cells = [target], directions = [];
    for (let at = target; at !== start;) {
        const previousStep = previous.get(at);
        directions.push(previousStep.direction); at = previousStep.cell; cells.push(at);
    }
    cells.reverse(); directions.reverse();
    const packed = [];
    for (let i = 0; i < directions.length; i++) {
        if (i === 0 || directions[i] !== directions[i - 1]) packed.push((directions[i] << 12) | cells[i]);
    }
    if (directions.length) packed.push((directions[directions.length - 1] << 12) | target);
    return { start, destination: target, cells, packed };
}
function encodeCellPath(cells) {
    const directions = [];
    for (let index = 0; index < cells.length - 1; index++) {
        const step = neighbors(cells[index]).find(item => item.cell === cells[index + 1]);
        if (!step) throw new Error(`Cell path is not adjacent at index ${index}`);
        directions.push(step.direction);
    }
    const packed = [];
    for (let index = 0; index < directions.length; index++) {
        if (index === 0 || directions[index] !== directions[index - 1]) {
            packed.push((directions[index] << 12) | cells[index]);
        }
    }
    if (directions.length) packed.push((directions[directions.length - 1] << 12) | cells[cells.length - 1]);
    return { directions, packed };
}
function finishCellMove() {
    if (phase !== 'waiting_renderer' || !pending?.cellOnly) return;
    record('cell_move_completed', { mapId: currentMapId, destination: pending.destination, cells: pending.cells });
    pending = null;
    mapChangeNotBefore = 0;
    rendererFinished = false;
    setPhase('completed');
    const waiter = moveCompletionWaiter;
    moveCompletionWaiter = null;
    if (waiter) waiter.resolve(summary());
}
function scheduleCellMoveCompletion() {
    if (phase !== 'waiting_renderer' || !pending?.cellOnly || !rendererFinished) return;
    schedule(Math.max(config.postAnimationWaitMs, mapChangeNotBefore - Date.now()), finishCellMove);
}
function schedule(delay, action) {
    const token = generation;
    setTimeout(() => {
        if (generation !== token) return;
        Promise.resolve().then(action).catch(error => halt(String(error.message || error)));
    }, delay);
}
async function sendChecked(type, fields, check) {
    const packet = Net.unwrap({ [type]: fields }, -1);
    const decoded = packet.asObject();
    if (packet.type !== type || !check(decoded)) throw new Error('Packet type or fields failed round-trip validation');
    await Net.sendPacket(packet);
}
async function requestSnapshot(mapId) {
    if (!config.mapInfoType || !config.mapInfoIdField) throw new Error('Map snapshot request mapping is not confirmed for this runtime');
    const fields = { [config.mapInfoIdField]: mapId };
    await sendChecked(config.mapInfoType, fields, decoded => decoded[config.mapInfoIdField] === mapId);
}
function nextAction() {
    const actionIndex = actions.findIndex((action, i) => action.afterStep === index && !completedActions.has(i));
    return actionIndex < 0 ? null : { ...actions[actionIndex], actionIndex };
}
async function runActionOrPlan() {
    if (phase !== 'settling') return;
    const action = nextAction();
    if (!action) { await planAndMove(); return; }
    if (!config.chat) throw new Error('Chat protocol is not configured');
    const fields = { [config.chat.textField]: action.text, [config.chat.channelField]: action.channel };
    if (config.chat.attachmentsField) fields[config.chat.attachmentsField] = config.chat.attachments || {};
    pendingAction = action;
    setPhase('waiting_chat', config.responseTimeoutMs);
    await sendChecked(config.chat.requestType, fields, decoded =>
        decoded[config.chat.textField] === action.text && decoded[config.chat.channelField] === action.channel);
    record('chat_sent', { afterStep: index, text: action.text, channel: action.channel });
    publish();
}
async function sendMovement(from, to, packed, nextPhase) {
    if ((packed[0] & 4095) !== from || (packed[packed.length - 1] & 4095) !== to) {
        throw new Error('Movement endpoints do not match the planned path');
    }
    const mapValue = config.mapFieldEncoding === 'number' ? currentMapId : config.mapFieldEncoding === 'string' ? String(currentMapId)
        : { low: currentMapId >>> 0, high: Math.floor(currentMapId / 4294967296), unsigned: false };
    const fields = { [config.movementCellsField]: packed, [config.movementMapField]: mapValue };
    if (config.movementCautiousField) fields[config.movementCautiousField] = config.movementCautiousValue ?? false;
    setPhase(nextPhase, config.responseTimeoutMs);
    await sendChecked(config.movementType, fields, decoded =>
        JSON.stringify(decoded[config.movementCellsField]) === JSON.stringify(packed) &&
        number64(decoded[config.movementMapField]) === currentMapId);
}
function recoveryBlocked() {
    return new Set([...entities.values(), ...interactiveCells]);
}
async function acknowledgeFor(action) {
    if (!config.completionPacketBase64 || !config.completionResponseType) throw new Error('Movement completion packet is not configured');
    const raw = Buffer.from(config.completionPacketBase64, 'base64');
    const packet = GamePacket.fromBuffer(raw, 'client', 'world', Net.mappings());
    if (packet.type !== config.movementFinishedType) throw new Error('Completion packet does not match the observed type');
    completionAction = action;
    setPhase('waiting_completion_response', config.responseTimeoutMs);
    await Net.send(config.movementFinishedType, raw.toString('hex'));
}
async function beginRecovery(reason, acknowledge) {
    if (!pending || !position || currentMapId !== pending.from || position.cellId !== pending.destination) {
        throw new Error('Cannot recover without a confirmed position at the expected exit');
    }
    recovery = { reason, exitCell: pending.destination, interiorCell: null };
    record('recovery_started', { mapId: currentMapId, exitCell: pending.destination, reason });
    if (acknowledge) await acknowledgeFor('recovery_out');
    else { setPhase('recovery_ready_out', config.responseTimeoutMs); await recoveryMoveOut(); }
}
async function recoveryMoveOut() {
    if (phase !== 'recovery_ready_out' || !recovery || !pending || !position || position.cellId !== recovery.exitCell) return;
    const step = steps[index], blocked = recoveryBlocked();
    const preferred = { right: 4, left: 0, up: 2, down: 6 }[pending.direction];
    const candidates = neighbors(recovery.exitCell).filter(item => !blocked.has(item.cell) &&
        step.movement[item.cell] === '1' && step.transition[item.cell] === '0');
    candidates.sort((a, b) => (a.direction === preferred ? -1 : 0) - (b.direction === preferred ? -1 : 0));
    if (!candidates.length) { record('recovery_no_safe_cell'); setPhase('blocked'); return; }
    const move = candidates[0];
    recovery.interiorCell = move.cell;
    const packed = [(move.direction << 12) | recovery.exitCell, (move.direction << 12) | move.cell];
    record('recovery_move_out', { from: recovery.exitCell, to: move.cell });
    await sendMovement(recovery.exitCell, move.cell, packed, 'recovery_moving_out');
}
async function recoveryMoveBack() {
    if (phase !== 'recovery_ready_back' || !recovery || !pending || !position || position.cellId !== recovery.interiorCell) return;
    if (recoveryBlocked().has(recovery.exitCell)) { record('recovery_exit_occupied'); setPhase('blocked'); return; }
    const reverse = neighbors(recovery.interiorCell).find(item => item.cell === recovery.exitCell);
    if (!reverse) throw new Error('Recovery exit is no longer adjacent');
    const packed = [(reverse.direction << 12) | recovery.interiorCell, (reverse.direction << 12) | recovery.exitCell];
    record('recovery_move_back', { from: recovery.interiorCell, to: recovery.exitCell });
    await sendMovement(recovery.interiorCell, recovery.exitCell, packed, 'recovery_moving_back');
}
async function refreshForRecovery(reason, acknowledge) {
    if (!pending) throw new Error('No pending transition to recover');
    recovery = { reason, acknowledge, exitCell: pending.destination, interiorCell: null };
    setPhase('refreshing_recovery', config.responseTimeoutMs);
    await requestSnapshot(pending.from);
}
function completeOrRepeat() {
    if (index < steps.length) return false;
    if (terminal?.status === 'cycle') {
        const repeatIndex = terminal.repeatIndex;
        if (!Number.isInteger(repeatIndex) || repeatIndex < 0 || repeatIndex >= steps.length ||
            steps[repeatIndex].from !== currentMapId) throw new Error('Invalid cycle continuation');
        index = repeatIndex;
        record('cycle_restarted', { mapId: currentMapId, repeatIndex });
        return false;
    }
    record('completed', { terminal });
    setPhase('completed');
    return true;
}
async function planAndMove() {
    if (phase !== 'settling') return;
    if (completeOrRepeat()) return;
    const step = steps[index];
    if (!position || currentMapId !== step.from || !Number.isInteger(position.cellId)) {
        halt('Current map or position no longer matches the next step'); return;
    }
    const route = plan(step, position.cellId, failedExitCells);
    if (!route) { record(failedExitCells.size ? 'no_alternate_exit' : 'no_known_path', { mapId: currentMapId, direction: step.direction, failedExitCells: [...failedExitCells] }); setPhase('blocked'); return; }
    mapChangeNotBefore = 0;
    rendererFinished = false;
    pending = { from: step.from, to: step.to, direction: step.direction, ...route };
    record('planned', {
        from: step.from, to: step.to, direction: step.direction,
        exitCell: route.destination, cells: route.cells
    });
    if (recoverOnStart) {
        recoverOnStart = false;
        if (route.start !== route.destination) throw new Error('Stalled recovery requires the player at the expected exit');
        await beginRecovery('previous movement completion missing', true);
        return;
    }
    if (!route.packed.length) { setPhase('waiting_renderer', config.rendererTimeoutMs); schedule(500, changeMap); return; }
    await sendMovement(route.start, route.destination, route.packed, 'moving');
}
function scheduleMapChangeAfterMovement() {
    if (!['waiting_renderer', 'waiting_recovery_back_renderer'].includes(phase) || !pending || pending.cellOnly || !rendererFinished) return;
    const scheduledPhase = phase;
    const delay = Math.max(config.postAnimationWaitMs, mapChangeNotBefore - Date.now());
    schedule(delay, () => {
        if (phase !== scheduledPhase || !pending || pending.cellOnly) return;
        if (phase === 'waiting_recovery_back_renderer') setPhase('waiting_renderer', config.rendererTimeoutMs);
        return changeMap();
    });
}
function confirmedMovementEvent(cells, at) {
    const movementDelay = movementDelayForCells(cells);
    mapChangeNotBefore = at + movementDelay;
    rendererFinished = !config.movementFinishedType;
    const timeout = Math.max(config.rendererTimeoutMs, movementDelay + config.responseTimeoutMs);
    setPhase('waiting_renderer', timeout);
    if (pending?.cellOnly) scheduleCellMoveCompletion();
    else scheduleMapChangeAfterMovement();
}
function retryMapTransition(reason) {
    if (!pending || pending.cellOnly) { halt(reason); return; }
    if (mapChangeRetryCount >= 2) {
        record('map_change_retries_exhausted', { from: pending.from, to: pending.to, failedExitCells: [...failedExitCells], reason });
        pending = null;
        setPhase('blocked');
        return;
    }
    const failedExit = pending.destination;
    failedExitCells.add(failedExit);
    mapChangeRetryCount++;
    record('map_change_retry', { from: pending.from, to: pending.to, failedExit, retry: mapChangeRetryCount, reason });
    pending = null;
    rendererFinished = false;
    mapChangeNotBefore = 0;
    setPhase('settling', config.settleTimeoutMs);
    schedule(config.postAnimationWaitMs, planAndMove);
}
async function changeMap() {
    if (phase !== 'waiting_renderer' || !pending) return;
    if (!config.changeType || !config.changeDestinationField) throw new Error('Map transition request mapping is not confirmed for this runtime');
    const destination = pending.to;
    const fields = { [config.changeDestinationField]: destination };
    if (config.changeAutoField) fields[config.changeAutoField] = false;
    setPhase('waiting_map', config.responseTimeoutMs);
    try {
        await sendChecked(config.changeType, fields, decoded => decoded[config.changeDestinationField] === destination &&
            (!config.changeAutoField || decoded[config.changeAutoField] === false));
    } catch (error) {
        retryMapTransition(`change request failed: ${String(error.message || error)}`);
        return;
    }
    record('map_change_requested', { from: pending.from, to: destination, direction: pending.direction });
    publish();
}
function observeSnapshot(data, at) {
    const mapId = number64(data.map_id), actors = Array.isArray(data.actors) ? data.actors : [];
    const actor = actors.find(item => isSelf(item.actor_id));
    if (mapId === null || !actor || !Number.isInteger(actor.disposition?.cell_id)) return;
    const previousPhase = phase;
    const lateArrivalDuringRecovery = previousPhase === 'refreshing_recovery' && pending && mapId === pending.to;
    if (previousPhase === 'waiting_map' || previousPhase === 'stalled_map' || lateArrivalDuringRecovery) {
        if (!pending || mapId !== pending.to) { halt('Unexpected map after transition', { observedMapId: mapId }); return; }
        record('arrived', {
            from: pending.from, mapId, direction: pending.direction,
            cellId: actor.disposition.cell_id
        });
        index++;
        pending = null;
        mapChangeRetryCount = 0;
        failedExitCells.clear();
        mapChangeNotBefore = 0;
        rendererFinished = false;
    } else if (previousPhase === 'awaiting_snapshot' && steps.length && mapId !== steps[0].from) {
        halt('Current map does not match the prepared trajectory', { observedMapId: mapId }); return;
    } else if (['moving', 'waiting_renderer', 'paused_renderer', 'waiting_completion_response',
        'recovering_out', 'recovery_moving_out', 'recovery_moving_back',
        'waiting_recovery_out_renderer', 'waiting_recovery_back_renderer', 'waiting_chat'].includes(previousPhase)) {
        if (currentMapId !== null && mapId !== currentMapId) { halt('Map changed unexpectedly', { observedMapId: mapId }); return; }
    }
    currentMapId = mapId;
    position = {
        cellId: actor.disposition.cell_id, direction: actor.disposition.direction ?? null,
        source: 'map_snapshot', observedAt: at
    };
    entities = new Map();
    for (const item of actors) {
        if (isSelf(item.actor_id)) continue;
        const key = actorKey(item.actor_id), cell = item.disposition?.cell_id;
        if (key && Number.isInteger(cell)) entities.set(key, cell);
    }
    interactiveCells = [];
    if (config.statedCellField) {
        for (const item of data.stated_elements || []) {
            if (config.statedOnMapField && item[config.statedOnMapField] === false) continue;
            if (Number.isInteger(item[config.statedCellField])) interactiveCells.push(item[config.statedCellField]);
        }
    }
    if (previousPhase === 'refreshing_recovery' && !lateArrivalDuringRecovery) {
        if (!pending || mapId !== pending.from || position.cellId !== pending.destination) {
            halt('Recovery snapshot did not confirm the expected exit', { observedMapId: mapId, cellId: position.cellId }); return;
        }
        const reason = recovery.reason, acknowledge = recovery.acknowledge;
        setPhase('recovery_pending', config.responseTimeoutMs);
        schedule(0, () => beginRecovery(reason, acknowledge));
    } else if (previousPhase === 'awaiting_snapshot' || previousPhase === 'waiting_map' || previousPhase === 'stalled_map' || lateArrivalDuringRecovery) {
        if (!nextAction() && completeOrRepeat()) return;
        setPhase('settling', config.settleTimeoutMs);
        schedule(index < steps.length ? config.mapEntryRenderWaitMs : config.renderWaitMs, runActionOrPlan);
    } else publish();
}

Net.any(packet => {
    try {
        if (!config) return;
        const type = packet.type, mapped = packet.mappedType, at = Date.now();
        if (packet.from === 'client') {
            if ((phase === 'waiting_renderer' || phase === 'paused_renderer') && type === config.movementFinishedType) {
                if (pending?.cellOnly) {
                    rendererFinished = true;
                    setPhase('waiting_renderer', Math.max(config.rendererTimeoutMs,
                        mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                    scheduleCellMoveCompletion();
                } else {
                    rendererFinished = true;
                    setPhase('waiting_renderer', Math.max(config.rendererTimeoutMs, mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                    scheduleMapChangeAfterMovement();
                }
            } else if (phase === 'waiting_recovery_out_renderer' && type === config.movementFinishedType) {
                setPhase('recovery_ready_back', config.responseTimeoutMs);
                schedule(config.postAnimationWaitMs, recoveryMoveBack);
            } else if (phase === 'waiting_recovery_back_renderer' && type === config.movementFinishedType) {
                rendererFinished = true;
                setPhase('waiting_recovery_back_renderer', Math.max(config.rendererTimeoutMs, mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                scheduleMapChangeAfterMovement();
            }
            return;
        }
        if (packet.from !== 'target') return;
        if (phase === 'waiting_completion_response' && type === config.completionResponseType) {
            const action = completionAction;
            completionAction = null;
            record('completion_response_observed', { action });
            if (action === 'recovery_out') {
                setPhase('recovery_ready_out', config.responseTimeoutMs);
                schedule(config.postAnimationWaitMs, recoveryMoveOut);
            } else if (action === 'recovery_back') {
                setPhase('recovery_ready_back', config.responseTimeoutMs);
                schedule(config.postAnimationWaitMs, recoveryMoveBack);
            } else if (action === 'cell_move') {
                rendererFinished = true;
                setPhase('waiting_renderer', Math.max(config.rendererTimeoutMs,
                    mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                scheduleCellMoveCompletion();
            } else {
                if (pending?.cellOnly) {
                    rendererFinished = true;
                    setPhase('waiting_renderer', Math.max(config.rendererTimeoutMs,
                        mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                    scheduleCellMoveCompletion();
                } else {
                    rendererFinished = true;
                    setPhase('waiting_renderer', Math.max(config.rendererTimeoutMs, mapChangeNotBefore - Date.now() + config.responseTimeoutMs));
                    scheduleMapChangeAfterMovement();
                }
            }
            return;
        }
        if (phase === 'waiting_chat' && config.chat && type === config.chat.eventType) {
            const data = packet.asObject();
            if (pendingAction && data[config.chat.eventTextField] === pendingAction.text &&
                data[config.chat.eventChannelField] === pendingAction.channel && isSelf(data[config.chat.senderField])) {
                completedActions.add(pendingAction.actionIndex);
                record('chat_confirmed', { afterStep: index, text: pendingAction.text, channel: pendingAction.channel });
                pendingAction = null;
                setPhase('settling', config.settleTimeoutMs);
                schedule(config.postAnimationWaitMs, runActionOrPlan);
            }
            return;
        }
        if (phase === 'waiting_map' && config.changeFailureType === type) {
            const raw = packet.asObject();
            if (raw[config.changeFailureCodeField] === config.changeFailureCode) {
                record('map_change_failed', { from: pending?.from, to: pending?.to });
                retryMapTransition('server rejected map transition');
                return;
            }
        }
        if (config.mapAnnouncementType && type === config.mapAnnouncementType) {
            const announced = number64(packet.asMappedObject()[config.mapAnnouncementField]);
            if (announced !== null) {
                currentMapId = announced; position = null; entities.clear(); interactiveCells = [];
                if ((phase === 'waiting_map' || phase === 'stalled_map') && pending && announced !== pending.to) {
                    halt('Unexpected map announcement', { observedMapId: announced }); return;
                }
                publish();
            }
            return;
        }
        if (mapped === 'MapComplementaryInformationEvent') { observeSnapshot(packet.asMappedObject(), at); return; }
        if (mapped === 'MapMovementRefusedEvent' && phase === 'moving') { halt('Movement refused'); return; }
        if (mapped === 'MapMovementEvent') {
            const data = packet.asMappedObject(), cells = Array.isArray(data.cells) ? data.cells : [];
            if (!cells.length || !Number.isInteger(cells[cells.length - 1])) return;
            if (!isSelf(data.character_id)) {
                const key = actorKey(data.character_id);
                if (key) entities.set(key, cells[cells.length - 1]);
                return;
            }
            if (phase === 'recovery_moving_out' || phase === 'recovery_moving_back') {
                const movingOut = phase === 'recovery_moving_out';
                const from = movingOut ? recovery?.exitCell : recovery?.interiorCell;
                const to = movingOut ? recovery?.interiorCell : recovery?.exitCell;
                if (cells[0] !== from || cells[cells.length - 1] !== to) {
                    halt('Recovery movement ended at an unexpected cell', { cells }); return;
                }
                const direction = finalDirection(cells);
                position = {
                    cellId: to, direction, directionSource: direction === null ? 'unknown' : 'inferred_from_last_step',
                    source: 'movement_destination', observedAt: at
                };
                record(movingOut ? 'recovery_out_confirmed' : 'recovery_back_confirmed', { cells });
                if (movingOut) {
                    setPhase('waiting_recovery_out_renderer', config.rendererTimeoutMs);
                } else {
                    const movementDelay = movementDelayForCells(cells);
                    mapChangeNotBefore = at + movementDelay;
                    rendererFinished = !config.movementFinishedType;
                    const timeout = Math.max(config.rendererTimeoutMs, movementDelay + config.responseTimeoutMs);
                    setPhase('waiting_recovery_back_renderer', timeout);
                    scheduleMapChangeAfterMovement();
                }
            } else if (phase === 'moving' || phase === 'stalled_movement') {
                if (!pending || cells[0] !== pending.start || cells[cells.length - 1] !== pending.destination) {
                    halt('Movement ended at an unexpected cell', { cells }); return;
                }
                const direction = finalDirection(cells);
                position = {
                    cellId: pending.destination, direction,
                    directionSource: direction === null ? 'unknown' : 'inferred_from_last_step',
                    source: 'movement_destination', observedAt: at
                };
                record('movement_confirmed', { mapId: pending.from, cells });
                confirmedMovementEvent(cells, at);
            } else {
                const direction = finalDirection(cells);
                position = {
                    cellId: cells[cells.length - 1], direction,
                    directionSource: direction === null ? 'unknown' : 'inferred_from_last_step',
                    source: 'movement_destination', observedAt: at
                };
                if (['settling', 'waiting_renderer', 'paused_renderer', 'waiting_completion_response',
                    'waiting_recovery_out_renderer', 'waiting_recovery_back_renderer', 'waiting_chat'].includes(phase)) {
                    halt('Character moved outside the active step', { cells }); return;
                }
                publish();
            }
            return;
        }
        if (mapped === 'MapChangeOrientationEvent') {
            const data = packet.asMappedObject();
            if (isSelf(data.actor_id) && position && Number.isInteger(data.direction)) {
                position.direction = data.direction; position.directionSource = 'orientation_event'; position.observedAt = at; publish();
            }
        }
    } catch (error) { halt(String(error.message || error)); }
});

setInterval(() => {
    try {
        if (!deadline || Date.now() <= deadline) return;
        if (phase === 'waiting_renderer') {
            record('renderer_signal_missing');
            if (pending?.cellOnly) {
                setPhase('paused_renderer');
                if (pending.cellOnly) rejectMoveCompletion('Renderer completion signal timed out');
            }
            else if (config.autoRecover) {
                setPhase('recovery_pending', config.responseTimeoutMs);
                schedule(0, () => refreshForRecovery('renderer signal missing', true));
            } else setPhase('paused_renderer');
        }
        else if (phase === 'waiting_recovery_out_renderer' && config.autoRecover) {
            record('recovery_out_signal_missing'); setPhase('recovery_pending', config.responseTimeoutMs);
            schedule(0, () => acknowledgeFor('recovery_back'));
        }
        else if (phase === 'waiting_recovery_back_renderer' && config.autoRecover) {
            record('recovery_back_signal_missing'); setPhase('recovery_pending', config.responseTimeoutMs);
            schedule(0, () => acknowledgeFor('change'));
        }
        else if (phase === 'moving') {
            record('movement_confirmation_delayed'); setPhase('stalled_movement');
            rejectMoveCompletion('Movement confirmation timed out');
        }
        else if (phase === 'waiting_map') {
            record('map_confirmation_delayed');
            retryMapTransition('map change confirmation timed out');
        }
        else if (phase === 'waiting_chat') { record('chat_confirmation_delayed'); setPhase('paused_chat'); }
        else halt(`Timed out during ${phase}`);
    } catch (error) { halt(String(error.message || error)); }
}, 1000);

Agent.onRequest(async request => {
    if (request?.operation === 'status') return summary();
    if (request?.operation === 'stop') { halt('Stopped by caller'); return summary(); }
    if (request?.operation === 'refresh_mappings') return { ...summary(), movementMapping: refreshedAdapter(liveMappings) };
    if (request?.operation === 'configure') {
        if (!['unconfigured', 'ready', 'completed', 'blocked', 'stopped'].includes(phase)) throw new Error('Cannot configure during a job');
        const p = request.protocol || refreshedAdapter(liveMappings);
        const validType = value => typeof value === 'string' && /^type\.ankama\.com\/[a-zA-Z0-9_.]+$/.test(value);
        if (!Number.isInteger(request.actorLow) || !Number.isInteger(request.actorHigh) || !p ||
            !validType(p.movementType) || !['movementCellsField', 'movementMapField'].every(key => typeof p[key] === 'string' && p[key].length > 0) ||
            (p.changeType !== undefined && (!validType(p.changeType) || typeof p.changeDestinationField !== 'string')) ||
            (p.mapInfoType !== undefined && (!validType(p.mapInfoType) || typeof p.mapInfoIdField !== 'string'))) {
            throw new Error('A confirmed movement mapping and valid actor identity are required');
        }
        const bounded = (name, fallback, min, max) => {
            const value = p[name] === undefined ? fallback : p[name];
            if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
            return value;
        };
        if (p.mapFieldEncoding !== undefined && !['long', 'number', 'string'].includes(p.mapFieldEncoding)) throw new Error('Invalid mapFieldEncoding');
        if (p.autoRecover && (typeof p.completionPacketBase64 !== 'string' || typeof p.completionResponseType !== 'string')) {
            throw new Error('Automatic recovery requires an observed completion packet and response type');
        }
        if (p.chat && (!['requestType', 'textField', 'channelField', 'eventType', 'eventTextField', 'eventChannelField', 'senderField']
            .every(key => typeof p.chat[key] === 'string' && p.chat[key].length > 0))) throw new Error('Invalid chat protocol');
        config = {
            ...p, actorLow: request.actorLow, actorHigh: request.actorHigh,
            mapFieldEncoding: p.mapFieldEncoding || 'long',
            renderWaitMs: bounded('renderWaitMs', 0, 0, 60000),
            mapEntryRenderWaitMs: bounded('mapEntryRenderWaitMs', 2500, 0, 60000),
            postAnimationWaitMs: bounded('postAnimationWaitMs', 0, 0, 60000),
            rendererTimeoutMs: bounded('rendererTimeoutMs', 60000, 1000, 300000),
            responseTimeoutMs: bounded('responseTimeoutMs', 20000, 1000, 300000),
            settleTimeoutMs: bounded('settleTimeoutMs', 70000, 1000, 360000)
        };
        generation++; steps = []; index = 0; pending = null; terminal = null; history = [];
        actions = []; completedActions = new Set(); pendingAction = null; recovery = null; completionAction = null; recoverOnStart = false;
        mapChangeNotBefore = 0; mapChangeRetryCount = 0; failedExitCells = new Set(); rendererFinished = false;
        currentMapId = null; position = null; entities.clear(); interactiveCells = [];
        if (request.seed) {
            currentMapId = number64(request.seed.mapId);
            const seededPosition = request.seed.position;
            if (currentMapId === null || !seededPosition || !Number.isInteger(seededPosition.cellId) || seededPosition.stale) {
                throw new Error('Navigator seed requires a fresh map and confirmed Self cell');
            }
            position = { ...seededPosition };
            for (const actor of request.seed.actorPositions || []) {
                if (Number.isInteger(actor?.cellId)) entities.set(String(entities.size), actor.cellId);
            }
            interactiveCells = (request.seed.interactiveCells || []).filter(Number.isInteger);
        }
        setPhase('ready'); return summary();
    }
    if (request?.operation === 'move_path') {
        if (!config || !['ready', 'completed', 'blocked', 'stopped'].includes(phase) || !position || !Number.isInteger(currentMapId)) {
            throw new Error('Cell movement requires a configured idle navigator with a fresh map snapshot and Self position');
        }
        if (request.waitForCompletion !== undefined && typeof request.waitForCompletion !== 'boolean') {
            throw new Error('waitForCompletion must be a boolean');
        }
        if (request.waitForCompletion === true && moveCompletionWaiter) throw new Error('A move completion is already being awaited');
        if (request.mapId !== currentMapId || !Array.isArray(request.cells) || request.cells.length < 1 ||
            request.cells.length > 560 || !request.cells.every(cell => Number.isInteger(cell) && cell >= 0 && cell < 560) ||
            request.cells[0] !== position.cellId) throw new Error('Cell path must start at the current Self cell on the current map');
        const { directions, packed } = encodeCellPath(request.cells);
        const blocked = new Set([...entities.values(), ...interactiveCells]);
        if (request.cells.slice(1).some(cell => blocked.has(cell))) throw new Error('Candidate path intersects a currently occupied/interactive cell; refresh and replan');
        if (!packed.length) {
            record('cell_move_already_at_target', { mapId: currentMapId, cellId: position.cellId });
            setPhase('completed');
            return summary();
        }
        if (Array.isArray(request.candidatePackedPath) && JSON.stringify(request.candidatePackedPath) !== JSON.stringify(packed)) {
            throw new Error('Candidate packed path does not match the supplied adjacent cell sequence');
        }
        const target = request.cells[request.cells.length - 1];
        mapChangeNotBefore = 0;
        rendererFinished = false;
        generation++; pending = {
            from: currentMapId, to: currentMapId, direction: null, start: position.cellId,
            destination: target, cells: request.cells.slice(), packed, cellOnly: true
        };
        let completionPromise = null, waiter = null;
        if (request.waitForCompletion === true) {
            completionPromise = new Promise((resolve, reject) => {
                waiter = { resolve, reject };
                moveCompletionWaiter = waiter;
            });
        }
        record('cell_move_planned', { mapId: currentMapId, from: position.cellId, to: target, cells: pending.cells, directions });
        try { await sendMovement(position.cellId, target, packed, 'moving'); }
        catch (error) {
            if (waiter && moveCompletionWaiter === waiter) moveCompletionWaiter = null;
            halt(String(error.message || error));
            throw error;
        }
        if (completionPromise) return completionPromise;
        return summary();
    }
    if (request?.operation === 'confirm_renderer') {
        if (phase !== 'paused_renderer' || !pending || request.confirmed !== true ||
            typeof request.packetBase64 !== 'string' || typeof config.completionResponseType !== 'string') {
            throw new Error('Renderer confirmation requires a paused movement, explicit confirmation and observed completion packet');
        }
        completionAction = pending?.cellOnly ? 'cell_move' : 'change';
        setPhase('waiting_completion_response', config.responseTimeoutMs);
        try { await Net.send('observed-movement-completion', Buffer.from(request.packetBase64, 'base64').toString('hex')); }
        catch (error) { halt(String(error.message || error)); }
        return summary();
    }
    if (request?.operation === 'sync') {
        if (!config || !['ready', 'completed', 'blocked', 'stopped'].includes(phase) ||
            !Number.isSafeInteger(request.mapId) || request.mapId < 0) {
            throw new Error('Sync requires an idle navigator and current map ID');
        }
        await requestSnapshot(request.mapId);
        return { status: 'sync_requested' };
    }
    if (request?.operation !== 'start' || !config || !['ready', 'completed', 'blocked', 'stopped'].includes(phase)) {
        throw new Error('Configure first; start requires an idle navigator');
    }
    if (request.waitForCompletion !== undefined && typeof request.waitForCompletion !== 'boolean') {
        throw new Error('waitForCompletion must be a boolean');
    }
    if (request.waitForCompletion === true && request.terminal?.status === 'cycle') {
        throw new Error('Cannot await completion of a cyclic navigation route');
    }
    if (request.waitForCompletion === true && navigationCompletionWaiter) {
        throw new Error('A navigation completion is already being awaited');
    }
    if (!Array.isArray(request.steps) || !Number.isSafeInteger(request.startMapId) || request.startMapId < 0) throw new Error('Invalid trajectory');
    const decodedSteps = request.steps.map(step => {
        if (!step || !Number.isSafeInteger(step.from) || !Number.isSafeInteger(step.to) ||
            !['left', 'right', 'up', 'down'].includes(step.direction) || !Array.isArray(step.exitCells) ||
            !step.exitCells.length || !step.exitCells.every(id => Number.isInteger(id) && id >= 0 && id < 560)) throw new Error('Invalid trajectory step');
        return { ...step, movement: decodeBits(step.movementBits), transition: decodeBits(step.transitionBits) };
    });
    if (decodedSteps.length && decodedSteps[0].from !== request.startMapId) throw new Error('First step does not start at requested map');
    for (let i = 1; i < decodedSteps.length; i++) if (decodedSteps[i - 1].to !== decodedSteps[i].from) throw new Error('Trajectory is not contiguous');
    if (request.terminal?.status === 'cycle' &&
        (!Number.isInteger(request.terminal.repeatIndex) || request.terminal.repeatIndex < 0 ||
            request.terminal.repeatIndex >= decodedSteps.length ||
            decodedSteps[decodedSteps.length - 1].to !== decodedSteps[request.terminal.repeatIndex].from)) {
        throw new Error('Invalid cycle continuation');
    }
    const requestedActions = request.actions || [];
    if (!Array.isArray(requestedActions) || requestedActions.some(action => !action || action.type !== 'chat' ||
        !Number.isInteger(action.afterStep) || action.afterStep < 0 || action.afterStep > decodedSteps.length ||
        typeof action.text !== 'string' || !action.text || !Number.isInteger(action.channel)) ||
        (requestedActions.length && !config.chat)) throw new Error('Invalid trajectory actions or missing chat configuration');
    if (request.recoverOnStart && (!config.autoRecover || request.rendererConfirmed !== true)) {
        throw new Error('Starting recovery requires automatic recovery and explicit renderer confirmation');
    }
    if (request.seed) {
        const seedMapId = number64(request.seed.mapId);
        if (seedMapId !== request.startMapId || !request.seed.position || !Number.isInteger(request.seed.position.cellId) || request.seed.position.stale) {
            throw new Error('Navigator start seed must be fresh and match the requested map');
        }
    } else if (!config.mapInfoType || !config.mapInfoIdField) throw new Error('Map snapshot request mapping is not confirmed for this runtime');
    let completionPromise = null;
    if (request.waitForCompletion === true) {
        completionPromise = new Promise((resolve, reject) => { navigationCompletionWaiter = { resolve, reject }; });
    }
    generation++; steps = decodedSteps; index = 0; pending = null; terminal = request.terminal || null; history = [];
    actions = requestedActions; completedActions = new Set(); pendingAction = null; recovery = null; completionAction = null;
    recoverOnStart = request.recoverOnStart === true;
    mapChangeNotBefore = 0; mapChangeRetryCount = 0; failedExitCells = new Set(); rendererFinished = false;
    currentMapId = null; position = null; entities.clear(); interactiveCells = [];
    if (request.seed) {
        currentMapId = number64(request.seed.mapId);
        position = { ...request.seed.position };
        for (const actor of request.seed.actorPositions || []) if (Number.isInteger(actor?.cellId)) entities.set(String(entities.size), actor.cellId);
        interactiveCells = (request.seed.interactiveCells || []).filter(Number.isInteger);
        setPhase('settling', config.settleTimeoutMs);
        schedule(config.renderWaitMs, runActionOrPlan);
    } else {
        setPhase('awaiting_snapshot', config.responseTimeoutMs);
        try { await requestSnapshot(request.startMapId); }
        catch (error) { halt(String(error.message || error)); }
    }
    if (completionPromise) return completionPromise;
    return summary();
});
