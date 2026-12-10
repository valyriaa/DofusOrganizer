'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const RetroPacket = require('../../core/net/mapping/retro');
const mappingSource = require('../../app/assets/retroMappings.json');
const persistentServerCache = new Map();
let harnessServerCounter = 0;
const TRAINING_PREP_RUNE_TEMPLATES = [1521, 1523, 1524, 1546, 1548, 1549, 1552, 1554, 1555,
    7433, 7435, 7436, 7438, 7451, 7459, 7560, 10618, 10619, 10662];

function trainingPrepRuneStacks(quantity = 500) {
    return TRAINING_PREP_RUNE_TEMPLATES.map((templateId, index) => ({
        uid: 71000 + index, templateId, quantity, position: -1, stats: '', type: 78
    }));
}

function itemIdentityFingerprint(templateId, stats, quantity = 1) {
    return JSON.stringify([1, templateId, quantity, String(stats || '').split(',').map(value => value.trim()).filter(Boolean).sort()]);
}

function createBuyHarness({
    startMapId = 8731, startCell = null, blockedCells = [], offerPrices = [389999, 400001], offerTierPrices = null, startKamas = 9230169,
    runeTemplateId = 1557, runeQuantity = 20, runeName = 'Rune Ga Pa', runeStats = '6f#1##', runePoQuantity = 100,
    beltStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,70#6##0d0+6',
    beltTemplateId = 8856, beltTypeId = 10, beltUid = 3000, beltName = 'Ceinture Rasboulaire du Rasboul',
    exitCandidates = [{ cellId: 10, direction: 'right', kind: 'directional_candidate' }], openMarketAckDrops = 0,
    hasConnectionPosition = true, lateFuseDelayMs = 0, lateLocalMovementAckDelayMs = 0, runeFuseRandomValue = null,
    fuseResultCodes = [], fuseCollateralChanges = [], extraRuneStacks = [], extraBeltItems = [], bankStorageItems = [], bankStorageInitialItems = null,
    bankStorageFollowupDelayMs = 0, compactEmptyBankMovement = false, dropBankInventoryAck = false,
    staleZaapiPositionReads = 0, fastSettleDelays = false, agentActionsOnly = false,
    marketPurchaseAckDrops = [], marketPurchaseTimeouts = [],
    transientNoPathCalls = {}, occupiedCells = [],
    initialCache = null,
    serverName = null,
    inventoryWeight = { current: 100, max: 12561, observedAt: Date.now() }, tableFootprintCell = null,
    interactiveCellId = 200
} = {}) {
    const testServerName = serverName || `allisteria-fm-test-${++harnessServerCounter}`;
    const mappings = JSON.parse(JSON.stringify(mappingSource));
    mappings.protocolStatus = RetroPacket.mappingStatus(mappings);
    let observer, requestHandler;
    let currentMapId = startMapId, currentCell = startCell ?? (startMapId === 8731 ? 100 : 300), listingCalls = 0, purchaseCount = 0, openMarketRequests = 0;
    let stalePositionReads = 0;
    const pathCallsByTarget = Object.create(null);
    const sent = [], transitions = [], events = [], moves = [];
    const item = { uid: 2000, templateId: runeTemplateId, quantity: runeQuantity, position: -1, stats: runeStats, name: runeName, type: 78 };
    const belt = {
        uid: beltUid, templateId: beltTemplateId, quantity: 1, position: -1,
        stats: beltStats,
        name: beltName, type: beltTypeId
    };
    let currentBeltUid = belt.uid, currentBeltStats = beltStats, lastRuneTemplateId = null, lastRuneAckAt = null, fuseCount = 0;
    const marketProducts = new Map([[runeTemplateId, item]]), listingTemplateIds = new Map();
    let nextMarketRuneUid = 5000;
    const bankItems = bankStorageItems.map(bankItem => ({ ...bankItem }));
    let nextBankInventoryUid = 900000;
    let nextBankStorageUid = 950000;
    let mockMarketDialogOpen = false;
    let mockBankExchangeOpen = false;
    const runeDo = { uid: 4001, templateId: 7435, quantity: 365, position: -1, stats: '70#1##', name: 'Rune Do', type: 78 };
    const runePo = { uid: 4002, templateId: 7438, quantity: runePoQuantity, position: -1, stats: '75#1##', name: 'Rune Po', type: 78 };
    const worldState = {
        connection: { realm: 'world', connected: true, sessionStartedAt: 1000 },
        currentMapId,
        character: {
            inventory: { stale: false, revision: 1, items: [item, belt, ...extraBeltItems, runeDo, runePo, ...extraRuneStacks], lastMutation: null },
            inventoryWeight: {
                current: inventoryWeight.current ?? null, max: inventoryWeight.max ?? null,
                ...(inventoryWeight.currentValue === undefined ? {} : { currentValue: inventoryWeight.currentValue }),
                ...(inventoryWeight.maxValue === undefined ? {} : { maxValue: inventoryWeight.maxValue }),
                ...(inventoryWeight.reportedValues === undefined ? {} : { reportedValues: inventoryWeight.reportedValues }),
                ...(inventoryWeight.raw === undefined ? {} : { raw: inventoryWeight.raw }),
                observedAt: inventoryWeight.observedAt ?? null
            },
            inventoryWeightObservedAt: inventoryWeight.observedAt ?? null,
            inventoryWeightStale: inventoryWeight.stale === true,
            stats: { kamas: startKamas }, statsObservedAt: 1000
        },
        map: { mapId: currentMapId, observedAt: 1000, stale: false, snapshot: {} },
        retro: { position: { mapId: currentMapId, cellId: currentCell, stale: false, observedAt: 1000 }, mapLoadedAt: Date.now() }
    };
    const emit = raw => observer({ ...RetroPacket.UnpackPacket(raw, mappings), raw, fromType: 'server' });
    const statValue = (stats, effectId) => {
        const token = String(stats || '').split(',').find(part => part.split('#')[0]?.toLowerCase() === effectId);
        return token ? (parseInt(token.split('#')[1], 16) || 0) : 0;
    };
    const replaceStat = (stats, effectId, value) => {
        const parts = String(stats || '').split(',');
        const index = parts.findIndex(part => part.split('#')[0]?.toLowerCase() === effectId);
        const token = `${effectId}#${Number(value).toString(16)}##0d0+${value}`;
        if (index < 0) parts.push(token);
        else parts[index] = token;
        return parts.join(',');
    };
    const emitAccountStats = kamas => observer({
        fromType: 'server', manager: 'Account', handler: 'onStats', message: 'AccountStatsMessage', ok: true, kamas
    });
    const mapCells = Array.from({ length: 600 }, (_, cellId) => ({
        cellId, active: true, movement: 1, object2Interactive: false
    }));
    const MapApi = {
        async status() {
            const positionStale = stalePositionReads > 0;
            if (positionStale) stalePositionReads -= 1;
            return { game: 'dofus-retro', worldState: {
                currentMapId,
                mapLoadedAt: worldState.retro.mapLoadedAt,
                connectionPosition: hasConnectionPosition
                    ? { mapId: currentMapId, cellId: currentCell, actorId: 1614889, stale: positionStale }
                    : null
            } };
        },
        async exitCells(mapId) {
            return { mapId, status: 'loaded', candidates: exitCandidates };
        },
        path(options) {
            const targetKey = String(options.target);
            pathCallsByTarget[targetKey] = (pathCallsByTarget[targetKey] || 0) + 1;
            if ((transientNoPathCalls[targetKey] || []).includes(pathCallsByTarget[targetKey])) {
                return { status: 'no_known_path', destination: options.target, transient: true };
            }
            if (blockedCells.includes(options.target) || options.blocked?.includes(options.target)) {
                return { status: 'no_known_path', destination: options.target };
            }
            const difference = Math.abs(options.startCell - options.target);
            return { status: 'candidate', steps: options.startCell === options.target ? 0 : difference <= 14 ? 1 : 5, destination: options.target };
        },
        async changeMap(options) {
            transitions.push(options.exitCell ?? options.direction);
            if (options.direction === 'right' || options.exitCell === 395) currentMapId = 8757;
            else if (options.exitCell === 325) currentMapId = 5703;
            else if (options.exitCell === 351) currentMapId = 4308;
            else if (options.exitCell === 431) currentMapId = 8731;
            else if (options.direction === 'left') currentMapId = 8731;
            else currentMapId = options.targetMapId ?? 8731;
            events.push({ type: 'map_changed', mapId: currentMapId });
            currentCell = currentMapId === 8731 ? 100 : 300;
            worldState.currentMapId = currentMapId;
            worldState.map.mapId = currentMapId;
            worldState.retro.position = { mapId: currentMapId, cellId: currentCell, stale: false, observedAt: Date.now() };
            worldState.retro.mapLoadedAt = Date.now();
            const result = { phase: 'completed', result: { status: 'map_changed', mapId: currentMapId }, toMapId: currentMapId };
            if (options.targetMapId !== undefined) assert.equal(currentMapId, options.targetMapId);
            return result;
        },
        async move(options) {
            assert.equal(options.mapId, currentMapId);
            moves.push({ from: currentCell, to: options.target });
            events.push('tool_approach_move');
            currentCell = options.target;
            worldState.retro.position.cellId = currentCell;
            worldState.retro.position.observedAt = Date.now();
            return { phase: 'completed', result: { status: 'completed', mapId: currentMapId, cellId: currentCell } };
        },
        async get(mapId) {
            const interactiveCell = mapId === 8731 ? interactiveCellId : mapId === 8757 ? 521 : mapId === 4308 ? 438 : null;
            const cells = mapCells.map(cell => ({
                ...cell, object2Interactive: cell.cellId === interactiveCell
            }));
            if (mapId === startMapId && Number.isInteger(tableFootprintCell) && cells[tableFootprintCell]) {
                cells[tableFootprintCell].movement = 0;
            }
            return { map_id: mapId, metadata: { width: 14, height: 20 }, cells };
        }
    };
    const Net = {
        client: { type: 'world', isAlive: true, mappingStatus: mappings.protocolStatus },
        getStore: () => ({ type: 'world', server: testServerName }),
        mappings: () => mappings,
        any(callback) { observer = callback; },
        async send(message, data) {
            const wire = RetroPacket.PackPacket({ ...data, message }, mappings);
            const decoded = RetroPacket.UnpackPacket(wire, mappings);
            RetroPacket.assertVersionedOutgoing(decoded, mappings, { mode: 'structured' });
            sent.push(wire);
            setImmediate(() => {
                if (message === 'ActionsMessage' && wire === 'GA500521;157') {
                    emit('Wc8757|4308;20|8757;20');
                } else if (message === 'ActionsMessage' && wire === 'GA500438;157') {
                    emit('Wc4308|8757;20|4308;20');
                } else if (message === 'SubwayUseErrorMessage' && /^Wu\d+$/.test(wire)) {
                    currentMapId = Number(wire.slice(2));
                    currentCell = 300;
                    stalePositionReads = staleZaapiPositionReads;
                    worldState.currentMapId = currentMapId;
                    worldState.map.mapId = currentMapId;
                    worldState.retro.position = { mapId: currentMapId, cellId: currentCell, stale: false, observedAt: Date.now() };
                    worldState.retro.mapLoadedAt = Date.now();
                    events.push({ type: 'zaapi_arrival', mapId: currentMapId });
                } else if (message === 'DialogCreateMessage' && wire === 'DC-6') {
                    emit('DCK-6');
                    emit('DQ318;158|259;329');
                } else if (message === 'DialogReplyMessage' && wire === 'DR318|259') {
                    emit('ECK5');
                    mockBankExchangeOpen = true;
                    const encodeStorageItems = entries => entries.map(entry =>
                        `O${entry.uid.toString(16)}~${entry.templateId.toString(16)}~${entry.quantity.toString(16)}~~${entry.stats || ''}`
                    ).join(';');
                    const storageItems = encodeStorageItems(bankStorageInitialItems ?? bankItems);
                    emit(`EL${storageItems}`);
                    if (bankStorageInitialItems !== null) {
                        setTimeout(() => emit(`EL${encodeStorageItems(bankItems)}`), bankStorageFollowupDelayMs);
                    }
                } else if (message === 'LocalMovementMessage' && wire.startsWith('EMO-')) {
                    assert.equal(mockBankExchangeOpen, true, 'bank withdrawals must remain in the same open bank session');
                    const [, uidText, quantityText] = wire.match(/^EMO-(\d+)\|(\d+)$/) || [];
                    assert.ok(uidText && quantityText, `unexpected bank withdrawal ${wire}`);
                    const storageUid = Number(uidText), quantity = Number(quantityText);
                    events.push({ type: 'bank_transfer', direction: 'withdraw', bankOpen: mockBankExchangeOpen, wire });
                    const stored = bankItems.find(candidate => candidate.uid === storageUid);
                    assert.ok(stored && stored.quantity >= quantity, `missing bank storage UID ${storageUid}`);
                    stored.quantity -= quantity;
                    const inventoryItem = {
                        uid: nextBankInventoryUid++, templateId: stored.templateId, quantity,
                        position: -1, stats: stored.stats, name: stored.name, type: 78
                    };
                    if (!dropBankInventoryAck) {
                        worldState.character.inventory.items.push(inventoryItem);
                        worldState.character.inventory.revision += 1;
                        worldState.character.inventory.lastMutation = { route: 'Items.onAdd', observedAt: Date.now() };
                        observer({ fromType: 'server', manager: 'Items', handler: 'onAdd', message: 'ItemsAddMessage', ok: true, items: [inventoryItem] });
                        const oldWeight = worldState.character.inventoryWeight.current;
                        if (Number.isSafeInteger(oldWeight)) {
                            worldState.character.inventoryWeight.current = oldWeight + quantity;
                            worldState.character.inventoryWeight.observedAt = Date.now();
                            worldState.character.inventoryWeightObservedAt = worldState.character.inventoryWeight.observedAt;
                            observer({ fromType: 'server', manager: 'Items', handler: 'onWeight', message: 'ItemsWeightMessage', current: oldWeight + quantity, max: worldState.character.inventoryWeight.max });
                        }
                    }
                    if (compactEmptyBankMovement && stored.quantity === 0) emit(`EsKO-${storageUid}`);
                    else emit(`EsKO+${storageUid}|${stored.quantity}|${stored.templateId}|${stored.stats || ''}`);
                } else if (message === 'LocalMovementMessage' && wire.startsWith('EMO+') && mockBankExchangeOpen) {
                    events.push({ type: 'bank_transfer', direction: 'deposit', bankOpen: mockBankExchangeOpen, wire });
                    const [, uidText, quantityText] = wire.match(/^EMO\+(\d+)\|(\d+)$/) || [];
                    assert.ok(uidText && quantityText, `unexpected bank deposit ${wire}`);
                    const uid = Number(uidText), quantity = Number(quantityText);
                    const carried = worldState.character.inventory.items.find(candidate => candidate.uid === uid);
                    assert.ok(carried && carried.type === 78 && carried.quantity >= quantity, `missing carried rune UID ${uid}`);
                    let stored = bankItems.find(candidate => candidate.templateId === carried.templateId);
                    if (!stored) {
                        stored = { uid: nextBankStorageUid++, templateId: carried.templateId, quantity: 0, stats: carried.stats, name: carried.name, type: 78 };
                        bankItems.push(stored);
                    }
                    stored.quantity += quantity;
                    const inventoryBefore = carried.quantity;
                    if (carried.quantity === quantity) {
                        worldState.character.inventory.items = worldState.character.inventory.items.filter(candidate => candidate.uid !== uid);
                        observer({ fromType: 'server', manager: 'Items', handler: 'onRemove', message: 'ItemsRemoveMessage', uid });
                    } else {
                        carried.quantity -= quantity;
                        observer({ fromType: 'server', manager: 'Items', handler: 'onQuantity', message: 'ItemsQuantityMessage', uid, quantity: carried.quantity });
                    }
                    worldState.character.inventory.revision += 1;
                    worldState.character.inventory.lastMutation = { route: inventoryBefore === quantity ? 'Items.onRemove' : 'Items.onQuantity', observedAt: Date.now() };
                    const oldWeight = worldState.character.inventoryWeight.current;
                    if (Number.isSafeInteger(oldWeight)) {
                        worldState.character.inventoryWeight.current = oldWeight - quantity;
                        worldState.character.inventoryWeight.observedAt = Date.now();
                        worldState.character.inventoryWeightObservedAt = worldState.character.inventoryWeight.observedAt;
                        observer({ fromType: 'server', manager: 'Items', handler: 'onWeight', message: 'ItemsWeightMessage', current: oldWeight - quantity, max: worldState.character.inventoryWeight.max });
                    }
                    emit(`EsKO+${stored.uid}|${stored.quantity}|${stored.templateId}|${stored.stats || ''}`);
                } else if (wire === 'ER11|-1') {
                    openMarketRequests += 1;
                    events.push('open_market_request');
                    if (openMarketRequests > openMarketAckDrops) {
                        mockMarketDialogOpen = true;
                        emit('ECK11|1,10,100;78;2.0;1000;16;-1;336');
                    }
                } else if (message === 'LocalMovementMessage' && wire.startsWith('EMO')) {
                    const [, sign, uidText, quantityText] = wire.match(/^EMO([+-])(\d+)\|(\d+)\s*$/) || [];
                    assert.ok(sign && uidText && quantityText, `unexpected exchange movement ${wire}`);
                    const uid = Number(uidText), quantity = Number(quantityText);
                    const movedInventoryItem = worldState.character.inventory.items.find(candidate => candidate.uid === uid);
                    if (sign === '+' && movedInventoryItem?.type === 78) {
                        movedInventoryItem.quantity = Math.max(0, movedInventoryItem.quantity - quantity);
                        worldState.character.inventory.revision += 1;
                        worldState.character.inventory.lastMutation = { route: 'Items.onQuantity', observedAt: Date.now() };
                        lastRuneTemplateId = movedInventoryItem.templateId;
                        lastRuneAckAt = Date.now();
                        emit(`OQ${movedInventoryItem.uid}|${movedInventoryItem.quantity}`);
                    }
                    if (lateLocalMovementAckDelayMs > 0) {
                        setTimeout(() => emit(`EMKO${sign}${uid}|${quantity}`), lateLocalMovementAckDelayMs);
                    } else emit(`EMKO${sign}${uid}|${quantity}`);
                } else if (message === 'ExchangeReadyMessage') {
                    setImmediate(() => {
                        fuseCount += 1;
                        const outcomeCode = fuseResultCodes[fuseCount - 1] || 'SC';
                        const oldUid = currentBeltUid;
                        const runeIncrements = {
                            1519: ['76', 1], 1545: ['76', 3], 1551: ['76', 10],
                            1523: ['7d', 3], 1548: ['7d', 10], 1554: ['7d', 30],
                            1524: ['77', 1], 1549: ['77', 3], 1555: ['77', 10],
                            7438: ['75', 1], 7433: ['73', 1], 7435: ['79', 1], 7436: ['8a', 1],
                            10618: ['8a', 3], 10619: ['8a', 10], 7459: ['d2', 1], 7560: ['d3', 1]
                        };
                        const landedRune = runeIncrements[lastRuneTemplateId];
                        if (outcomeCode !== 'EC' && landedRune) {
                            currentBeltStats = replaceStat(currentBeltStats, landedRune[0], statValue(currentBeltStats, landedRune[0]) + landedRune[1]);
                        }
                        const collateralChange = fuseCollateralChanges[fuseCount - 1];
                        if (collateralChange) {
                            const effectId = String(collateralChange.effectId).replace(/^0x/i, '').toLowerCase();
                            currentBeltStats = replaceStat(currentBeltStats, effectId,
                                statValue(currentBeltStats, effectId) + Number(collateralChange.delta));
                        }
                        currentBeltUid += 1;
                        if (lastRuneAckAt !== null) events.push({ type: 'fuse_delay_ms', elapsed: Date.now() - lastRuneAckAt });
                        emit('EK');
                        emit(`OR${oldUid}`);
                        observer({
                            fromType: 'server', manager: 'Items', handler: 'onAdd', message: 'ItemsAddMessage', ok: true,
                            items: [{ uid: currentBeltUid, templateId: beltTemplateId, quantity: 1, position: -1, stats: currentBeltStats, name: beltName, type: beltTypeId }]
                        });
                        observer({
                            fromType: 'server', manager: 'Exchange', handler: 'onCraft', message: 'CraftMessage',
                            ok: outcomeCode !== 'EC', outcomeCode, payload: outcomeCode,
                            resultTemplateId: beltTemplateId, raw: outcomeCode === 'EC' ? 'EcEF' : `EcK;${beltTemplateId}`
                        });
                    });
                } else if (wire.startsWith('GA500')) {
                    events.push('open_belt_request');
                    const skillId = Number(wire.match(/^GA500\d+;(\d+)$/)?.[1] || 164);
                    emit(`ECK3|3;${skillId}`);
                }
                else if (wire === 'EHT78') {
                    const types = [...new Set([runeTemplateId, 1519, 1521, 1523, 1548, 1554, 1524, 1549, 1555, 1545, 1547, 1550, 1551, 1552, 1553, 1556, 1546, 7433, 7434, 7435, 7436, 7438, 7442, 7443, 7444, 7445, 7448, 7449, 7450, 7451, 7452, 7453, 7454, 7455, 7456, 7457, 7458, 7459, 7460, 7560, 10618, 10619, 10662])];
                    emit(`EHL78|${types.join(';')}`);
                } else if (/^EHl\d+$/.test(wire)) {
                    const listedTemplateId = Number(wire.slice(3));
                    events.push({ type: 'market_listing_request', templateId: listedTemplateId, marketOpen: mockMarketDialogOpen });
                    listingCalls += 1;
                    const listingUid = 21813223 + listingCalls;
                    listingTemplateIds.set(listingUid, listedTemplateId);
                    const unitPrice = offerPrices[Math.min(listingCalls - 1, offerPrices.length - 1)];
                    const tierPrices = Array.isArray(offerTierPrices?.[0])
                        ? offerTierPrices[Math.min(listingCalls - 1, offerTierPrices.length - 1)]
                        : (offerTierPrices || [unitPrice, unitPrice * 10, unitPrice * 100]);
                    emit(`EHl${listedTemplateId}|${listingUid};${runeStats};${tierPrices.map(price => `${price},0`).join(';')};${listedTemplateId}`);
                } else if (/^EHP\d+$/.test(wire)) emit(`${wire}|391227`);
                else if (wire.startsWith('EHB')) {
                    const [, listingUid, quantity, price] = wire.match(/^EHB(\d+)\|(\d+)\|(\d+)$/) || [];
                    assert.ok(listingUid && quantity && price);
                    const bundleUnits = [1, 10, 100][Number(quantity) - 1];
                    assert.ok(bundleUnits);
                    purchaseCount += 1;
                    const currentPurchaseIndex = purchaseCount;
                    const purchasedTemplateId = listingTemplateIds.get(Number(listingUid)) ?? runeTemplateId;
                    setImmediate(() => {
                        if (marketPurchaseTimeouts.includes(currentPurchaseIndex)) return;
                        if (!marketPurchaseAckDrops.includes(currentPurchaseIndex)) {
                            emit(`EHm-${listingUid}`);
                            emit(`EHm+${listingUid}|${purchasedTemplateId}|${runeStats}|${price},0|3878885,0|39999999,0`);
                        }
                        let product = marketProducts.get(purchasedTemplateId);
                        if (!product) {
                            product = {
                                uid: nextMarketRuneUid++, templateId: purchasedTemplateId, quantity: 0,
                                position: -1, stats: runeStats, name: `Rune ${purchasedTemplateId}`, type: 78
                            };
                            marketProducts.set(purchasedTemplateId, product);
                            worldState.character.inventory.items.push(product);
                            observer({ fromType: 'server', manager: 'Items', handler: 'onAdd', message: 'ItemsAddMessage', ok: true, items: [product] });
                        }
                        const oldWeight = worldState.character.inventoryWeight.current;
                        if (Number.isSafeInteger(oldWeight)) {
                            worldState.character.inventoryWeight.current = oldWeight + bundleUnits;
                            worldState.character.inventoryWeight.observedAt = Date.now();
                            worldState.character.inventoryWeightObservedAt = worldState.character.inventoryWeight.observedAt;
                            observer({
                                fromType: 'server', manager: 'Items', handler: 'onWeight', message: 'ItemsWeightMessage',
                                current: worldState.character.inventoryWeight.current,
                                max: worldState.character.inventoryWeight.max
                            });
                        }
                        product.quantity += bundleUnits;
                        worldState.character.inventory.revision += 1;
                        worldState.character.inventory.lastMutation = { route: 'Items.onQuantity', observedAt: Date.now() };
                        emit(`OQ${product.uid}|${product.quantity}`);
                        worldState.character.stats.kamas -= Number(price);
                        worldState.character.statsObservedAt = Date.now();
                        emitAccountStats(worldState.character.stats.kamas);
                    });
                } else if (wire === 'EV') {
                    events.push({ type: 'exchange_leave_request', mapId: currentMapId, marketOpen: mockMarketDialogOpen });
                    mockMarketDialogOpen = false;
                    mockBankExchangeOpen = false;
                    emit('EV');
                }
            });
        }
    };
    const caches = new Map(initialCache instanceof Map ? initialCache : []);
    caches.set('world_state', worldState);
    const testMath = Object.create(Math);
    if (runeFuseRandomValue !== null) testMath.random = () => runeFuseRandomValue;
    const context = {
        RETRO_FM_BOOTSTRAP: worldState,
        Environment: { GAME_ID: 101 }, Net, Map: MapApi,
        Math: testMath,
        Cache: { get: (key, fallback) => caches.has(key) ? caches.get(key) : fallback, set: (key, value) => caches.set(key, value) },
        PersistentCache: {
            get(key, fallback = null) {
                return persistentServerCache.has(key)
                    ? JSON.parse(JSON.stringify(persistentServerCache.get(key))) : fallback;
            },
            set(key, value) { persistentServerCache.set(key, JSON.parse(JSON.stringify(value))); },
            delete(key) { persistentServerCache.delete(key); },
            keys() { return [...persistentServerCache.keys()]; }
        },
        Debug: { info() {}, warn() {} },
        Agent: { onRequest(callback) { requestHandler = callback; } },
        setTimeout(callback, ms, ...args) {
            if (ms === 2500) return setTimeout(() => { events.push('market_map_settled'); callback(...args); }, 0);
            if (fastSettleDelays && ms === 10000) return setTimeout(() => { events.push({ type: 'bank_close_settle_wait', ms }); callback(...args); }, 0);
            if (lateFuseDelayMs && ms >= 1000 && ms <= 1500) return setTimeout(callback, ms + lateFuseDelayMs, ...args);
            if (fastSettleDelays && ms >= 2000 && ms <= 3000) return setTimeout(() => { events.push({ type: 'purchase_settle_wait', ms }); callback(...args); }, 0);
            return setTimeout(callback, ms, ...args);
        },
        clearTimeout, setInterval, clearInterval, console
    };
    const source = fs.readFileSync(path.join(__dirname, '../game-skills/retro_fm.js'), 'utf8');
    const controllerSource = agentActionsOnly ? source : source.replace(
        'Agent.onRequest(handleRequest);', 'Agent.onRequest(handleInternalRequest);'
    );
    if (!agentActionsOnly && controllerSource === source) throw new Error('FM test harness could not bind the private internal controller handler.');
    vm.runInNewContext(controllerSource, context, { filename: 'retro_fm.js' });
    return {
        call: request => requestHandler(request),
        emitServer: emit,
        emitPacket: packet => observer(packet),
        emitClient: raw => observer({ ...RetroPacket.UnpackPacket(raw, mappings), raw, fromType: 'client' }),
        preopenMarket: () => { mockMarketDialogOpen = true; emit('ECK11|1,10,100;78;2.0;1000;16;-1;336'); },
        precacheMarketQueries: () => {
            const types = [...new Set([runeTemplateId, 1546, 1549, 7433])];
            const tierPrices = Array.isArray(offerTierPrices?.[0]) ? offerTierPrices[0] :
                (offerTierPrices || [offerPrices[0], offerPrices[0] * 10, offerPrices[0] * 100]);
            emit(`EHL78|${types.join(';')}`);
            emit(`EHl${runeTemplateId}|21813224;${runeStats};${tierPrices.map(price => `${price},0`).join(';')};${runeTemplateId}`);
            emit(`EHP${runeTemplateId}|391227`);
        },
        sent, transitions, events, moves, caches, serverName: testServerName, persistentCache: persistentServerCache,
        get item() { return item; }, get kamas() { return worldState.character.stats.kamas; },
        get mapId() { return currentMapId; }, get cellId() { return currentCell; }, get purchaseCount() { return purchaseCount; },
        get openMarketRequests() { return openMarketRequests; }, get fuseCount() { return fuseCount; },
        get currentBeltUid() { return currentBeltUid; }, get currentBeltStats() { return currentBeltStats; }
    };
}

test('FM.openMarket is independently callable without a client-correlated cell, waits for render, and retries one missing acknowledgement', async () => {
    const harness = createBuyHarness({ startMapId: 8757, openMarketAckDrops: 1, hasConnectionPosition: false });
    const opened = await harness.call({
        operation: 'open_market', targetId: -1, marketMapId: 8757,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, settleDelayMs: 0
    });

    assert.equal(opened.status, 'market_open_confirmed');
    assert.equal(opened.attempts, 2);
    assert.equal(harness.openMarketRequests, 2);
    assert.ok(harness.events.indexOf('market_map_settled') < harness.events.indexOf('open_market_request'));

    const category = await harness.call({ operation: 'market_type_list', typeId: 78, settleDelayMs: 0 });
    assert.equal(category.status, 'acknowledged');
    assert.ok(category.ack);
});

test('FM.openBelt moves to a reachable free approach cell before sending the tool action and waits for ECK3', async () => {
    const blockedCells = [201, 227, 213, 199, 186, 173];
    const harness = createBuyHarness({ startMapId: 8731, startCell: 100, blockedCells, fastSettleDelays: true });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(opened.status, 'open_confirmed', JSON.stringify(opened));
    assert.equal(opened.approachCell, 214);
    assert.equal(harness.cellId, 214);
    assert.deepEqual(harness.moves, [{ from: 100, to: 214 }]);
    assert.ok(harness.events.indexOf('tool_approach_move') < harness.events.indexOf('open_belt_request'));
    assert.ok(harness.sent.includes('GA500200;164'));
    const status = await harness.call({ operation: 'status' });
    const settle = status.recentHistory.find(event => event.event === 'smithmagic_post_arrival_settle_wait');
    assert.deepEqual(settle && { mapId: settle.mapId, cellId: settle.cellId, waitMs: settle.waitMs }, {
        mapId: 8731, cellId: 214, waitMs: 3000
    });
});

test('FM.openBelt can move to an art-table approach cell shared with another actor', async () => {
    const occupiedApproachCells = [199, 186, 214];
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, tableFootprintCell: 201,
        occupiedCells: occupiedApproachCells, fastSettleDelays: true
    });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200, interactiveCellId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(opened.status, 'open_confirmed', JSON.stringify(opened));
    assert.ok(occupiedApproachCells.includes(opened.approachCell));
    assert.equal(harness.cellId, opened.approachCell);
    assert.deepEqual(harness.moves, [{ from: 100, to: opened.approachCell }]);
    assert.ok(harness.sent.includes('GA500200;164'));
});

test('FM.openBelt retries a transient approach path failure before sending the tool action', async () => {
    const blockedCells = [201, 227, 213, 199, 186, 173];
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, blockedCells, fastSettleDelays: true,
        transientNoPathCalls: { 214: [3] }
    });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(opened.status, 'open_confirmed', JSON.stringify(opened));
    assert.equal(opened.approachCell, 214);
    assert.deepEqual(harness.moves, [{ from: 100, to: 214 }]);
    assert.ok(harness.sent.includes('GA500200;164'));
});

test('FM.openBelt does not send from an uncorrelated map snapshot position', async () => {
    const harness = createBuyHarness({ startMapId: 8731, hasConnectionPosition: false });
    const result = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200
    });

    assert.equal(result.status, 'needs_position');
    assert.equal(harness.sent.some(wire => wire.startsWith('GA500')), false);
});

test('FM.openItem uses the recorded item-type skill for boots through the generic tool mapping', async () => {
    const itemDefinition = {
        id: 9000, name: 'Test Bottes', type: 11, level: 50,
        statsTemplate: '7d#1#5#0#1d5+1'
    };
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, beltTemplateId: 9000, beltTypeId: 11,
        beltName: 'Test Bottes', beltStats: '7d#3##0d0+3'
    });
    const opened = await harness.call({
        operation: 'open_item', templateId: 9000, instanceIndex: 0, itemDefinition,
        interactiveElementId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000,
        mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(opened.status, 'open_confirmed');
    assert.equal(opened.itemType, 11);
    assert.equal(opened.skillId, 163);
    assert.ok(harness.sent.includes('GA500200;163'));
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.exchangeOpen, true);
    assert.equal(status.target.selectedItem.uid, 3000);
});

test('FM.plan treats the Rasboulaire live damage field as current and absent template effects as zero', async () => {
    const maxed = createBuyHarness({ beltStats: '70#7##0d0+7' });
    await maxed.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['79'], targetPercentOfMax: 90
    });
    const maxedPlan = (await maxed.call({ operation: 'plan' })).plan;
    const damage = maxedPlan.effects.find(effect => effect.effectId === '0x79');
    assert.equal(damage.current, 7);
    assert.equal(damage.sourceEffectId, '0x70');
    assert.equal(damage.status, 'at_target');
    assert.equal(damage.nextRune, null);
    assert.equal(maxedPlan.nextAction.command, 'status');

    const absent = createBuyHarness({
        beltTemplateId: 9001, beltTypeId: 11, beltName: 'Generic boots', beltStats: '7d#3##0d0+3'
    });
    await absent.call({
        operation: 'set_target', templateId: 9001, instanceIndex: 0,
        itemDefinition: { id: 9001, name: 'Generic boots', type: 11, level: 20, statsTemplate: '79#5#7#0#1d3+4' },
        effectIds: ['79'], targetPercentOfMax: 90
    });
    const absentPlan = (await absent.call({ operation: 'plan' })).plan;
    const absentDamage = absentPlan.effects.find(effect => effect.effectId === '0x79');
    assert.equal(absentDamage.current, 0);
    assert.equal(absentDamage.currentAbsent, true);
    assert.equal(absentDamage.status, 'below_target');
});

test('FM.startStrategy sends no fuse when every selected effect, including aliased damage, already meets 90%', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startKamas: 100000,
        beltStats: '7d#10e##0d0+270,7c#24##0d0+36,77#36##0d0+54,73#6##0d0+6,8a#e##0d0+14,75#1##0d0+1,b0#e##0d0+14,70#7##0d0+7'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['7d', '7c', '77', '73', '8a', '75', 'b0', '79'], targetPercentOfMax: 90
    });
    assert.equal(selected.status, 'target_set');
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 90, totalTimeoutMs: 60000, ackTimeoutMs: 2000, settleDelayMs: 0
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 5000;
    do {
        await new Promise(resolve => setTimeout(resolve, 10));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.attempts.length, 0);
    assert.equal(harness.fuseCount, 0);
    assert.equal(harness.sent.includes('EK'), false);
});

test('FM.plan weighs rune tiers against current item load and the item-level switch threshold', async () => {
    const definition = {
        id: 9002, name: 'Generic boots', type: 11, level: 10,
        statsTemplate: '76#0#12c#0#1d300+0,77#0#3c#0#1d60+0'
    };
    const light = createBuyHarness({
        beltTemplateId: 9002, beltTypeId: 11, beltName: 'Generic boots', beltStats: '77#a##0d0+10'
    });
    await light.call({
        operation: 'set_target', templateId: 9002, instanceIndex: 0, itemDefinition: definition,
        effectIds: ['77'], targetPercentOfMax: 90
    });
    const lightPlan = (await light.call({ operation: 'plan' })).plan;
    assert.equal(lightPlan.nextAction.templateId, 1549, JSON.stringify(lightPlan.nextAction));
    assert.equal(lightPlan.nextAction.runeWeight, 3);
    assert.equal(lightPlan.itemWeight.knownWeight, 10);

    const heavy = createBuyHarness({
        beltTemplateId: 9002, beltTypeId: 11, beltName: 'Generic boots', beltStats: '76#c8##0d0+200,77#a##0d0+10'
    });
    await heavy.call({
        operation: 'set_target', templateId: 9002, instanceIndex: 0,
        itemDefinition: { ...definition, level: 190 }, effectIds: ['77'], targetPercentOfMax: 90
    });
    const heavyPlan = (await heavy.call({ operation: 'plan' })).plan;
    assert.equal(heavyPlan.nextAction.templateId, 1555, JSON.stringify(heavyPlan.nextAction));
    assert.equal(heavyPlan.nextAction.runeWeight, 10);
    assert.equal(heavyPlan.itemWeight.knownWeight, 210);
});

test('FM.plan applies the updated percentage-resistance and added rune-tier weights', async () => {
    const templateId = 9005;
    const definition = {
        id: templateId, name: 'Updated weight profile boots', type: 11, level: 10,
        statsTemplate: 'd2#0#5#0#1d5+0,d3#0#5#0#1d5+0,d4#0#5#0#1d5+0,d5#0#5#0#1d5+0,d6#0#5#0#1d5+0,' +
            'f0#0#5#0#1d5+0,f1#0#5#0#1d5+0,f2#0#5#0#1d5+0,f3#0#5#0#1d5+0,f4#0#5#0#1d5+0,' +
            '8a#0#f#0#1d15+0,ae#0#c8#0#1d200+0,b0#0#1e#0#1d30+0'
    };
    const harness = createBuyHarness({
        beltTemplateId: templateId, beltTypeId: 11, beltName: definition.name,
        beltStats: 'd2#1##0d0+1,d3#1##0d0+1,d4#1##0d0+1,d5#1##0d0+1,d6#1##0d0+1,' +
            'f0#1##0d0+1,f1#1##0d0+1,f2#1##0d0+1,f3#1##0d0+1,f4#1##0d0+1,' +
            '8a#1##0d0+1,ae#a##0d0+10,b0#1##0d0+1'
    });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition: definition,
        effectIds: ['d2', 'd3', 'd4', 'd5', 'd6', 'f0', 'f1', 'f2', 'f3', 'f4', '8a', 'ae', 'b0']
    });
    assert.equal(selected.status, 'target_set');
    assert.equal(selected.itemWeight.coverage, 'complete');
    assert.equal(selected.itemWeight.knownWeight, 51);

    const plan = (await harness.call({ operation: 'plan' })).plan;
    const effect = id => plan.effects.find(candidate => candidate.effectId === `0x${id}`);
    for (const id of ['d2', 'd3', 'd4', 'd5', 'd6']) {
        assert.equal(effect(id).weightPerPoint, 4);
        assert.equal(effect(id).runeChoices[0].weight, 4);
    }
    for (const [id, templateRuneId] of [['f0', 7455], ['f1', 7454], ['f2', 7453], ['f3', 7452], ['f4', 7456]]) {
        assert.equal(effect(id).nextRune.templateId, templateRuneId);
        assert.equal(effect(id).nextRune.weight, 5);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(effect('8a').runeChoices.filter(rune => [10618, 10619].includes(rune.templateId))
        .map(rune => [rune.templateId, rune.value, rune.weight]))), [[10618, 3, 6], [10619, 10, 20]]);
    assert.ok(effect('ae').runeChoices.some(rune => rune.templateId === 7450 && rune.value === 100 && rune.weight === 10));
    assert.ok(effect('b0').runeChoices.some(rune => rune.templateId === 10662 && rune.value === 3 && rune.weight === 9));

    const vitalityDefinition = {
        id: 9006, name: 'Vitality weight test boots', type: 11, level: 10,
        statsTemplate: '7d#0#1e#0#1d30+0'
    };
    const vitalityHarness = createBuyHarness({
        beltTemplateId: 9006, beltTypeId: 11, beltName: vitalityDefinition.name,
        beltStats: '7d#0##0d0+0'
    });
    await vitalityHarness.call({
        operation: 'set_target', templateId: 9006, instanceIndex: 0,
        itemDefinition: vitalityDefinition, effectIds: ['7d']
    });
    const vitalityPlan = (await vitalityHarness.call({ operation: 'plan' })).plan.effects[0];
    assert.deepEqual(JSON.parse(JSON.stringify(vitalityPlan.runeChoices.map(rune => [rune.templateId, rune.weight]))),
        [[1523, 0.75], [1548, 2.5], [1554, 7.5]]);
});

test('FM.openBelt preserves the explicitly selected target effects', async () => {
    const harness = createBuyHarness({ startMapId: 8731, startCell: 100 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['7d', '7c'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');

    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');

    const status = await harness.call({ operation: 'status' });
    assert.deepEqual(JSON.parse(JSON.stringify(status.target.effectIds)), ['7d', '7c']);
});

test('manual fusion flow captures the staged belt, reconciles each replacement, and budgets one rune per craft', async () => {
    const beltStats = '7d#64##0d0+100,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,70#6##0d0+6';
    const harness = createBuyHarness({
        startMapId: 8731, startKamas: 100000, runeTemplateId: 1554, runeQuantity: 3,
        runeName: 'Rune Ra Vi', runeStats: '7d#1e##', beltStats
    });
    const budget = await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    assert.equal(budget.status, 'budget_started');

    harness.emitServer('ECK3|3;164');
    harness.emitServer('EMKO+3000|1');
    harness.emitServer('EMKO+2000|3');
    const staged = await harness.call({ operation: 'status' });
    assert.deepEqual(JSON.parse(JSON.stringify(staged.exchangeItems.map(row => [row.uid, row.templateId, row.quantity]))), [
        [2000, 1554, 3], [3000, 8856, 1]
    ]);

    let beltUid = 3000;
    let runeQuantity = 3;
    const beltWithVitality = vitality => beltStats.replace('7d#64##0d0+100', `7d#${vitality.toString(16)}##0d0+${vitality}`);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
        harness.emitClient('EK');
        if (attempt === 1) {
            const beforeFirstFuse = await harness.call({ operation: 'status' });
            assert.equal(beforeFirstFuse.pending?.manual, true, JSON.stringify({ pending: beforeFirstFuse.pending, target: beforeFirstFuse.target, exchangeItems: beforeFirstFuse.exchangeItems }));
            assert.equal(beforeFirstFuse.pending?.before?.belt?.uid, 3000, JSON.stringify({ pending: beforeFirstFuse.pending, target: beforeFirstFuse.target, exchangeItems: beforeFirstFuse.exchangeItems }));
            assert.equal(beforeFirstFuse.target.selectedItem?.uid, 3000,
                JSON.stringify({ pending: beforeFirstFuse.pending, target: beforeFirstFuse.target, exchangeItems: beforeFirstFuse.exchangeItems }));
        }
        runeQuantity -= 1;
        harness.emitServer(`OQ2000|${runeQuantity}`);
        const afterRuneMutation = await harness.call({ operation: 'status' });
        assert.equal(afterRuneMutation.pending?.manual, true,
            JSON.stringify({ stage: 'rune_quantity', pending: afterRuneMutation.pending, lastAcknowledgement: afterRuneMutation.lastAcknowledgement, recentHistory: afterRuneMutation.recentHistory }));
        harness.emitServer(`OR${beltUid}`);
        const afterBeltRemoval = await harness.call({ operation: 'status' });
        assert.equal(afterBeltRemoval.pending?.manual, true,
            JSON.stringify({ stage: 'belt_removal', pending: afterBeltRemoval.pending, lastAcknowledgement: afterBeltRemoval.lastAcknowledgement, replacementWatch: afterBeltRemoval.replacementWatch, recentHistory: afterBeltRemoval.recentHistory }));
        assert.equal(afterBeltRemoval.replacementWatch?.oldUid, beltUid,
            JSON.stringify({ stage: 'belt_removal', target: afterBeltRemoval.target, replacementWatch: afterBeltRemoval.replacementWatch }));
        beltUid += 1;
        harness.emitPacket({
            fromType: 'server', manager: 'Items', handler: 'onAdd', message: 'ItemsAddMessage', ok: true,
            items: [{ uid: beltUid, templateId: 8856, quantity: 1, position: -1, stats: beltWithVitality(100 + 30 * attempt) }]
        });
        const afterReplacement = await harness.call({ operation: 'status' });
        assert.equal(afterReplacement.target.selectedItem?.uid, beltUid,
            JSON.stringify({ target: afterReplacement.target, lastUidReplacement: afterReplacement.lastUidReplacement, replacementWatch: afterReplacement.replacementWatch, pending: afterReplacement.pending, lastAcknowledgement: afterReplacement.lastAcknowledgement, recentHistory: afterReplacement.recentHistory }));
        harness.emitServer('EcK;8856');

        const status = await harness.call({ operation: 'status' });
        assert.equal(status.pending, null);
        assert.equal(status.exchangeOpen, true);
        assert.equal(status.target.selectedItem?.uid, beltUid,
            JSON.stringify({ target: status.target, exchangeItems: status.exchangeItems, lastUidReplacement: status.lastUidReplacement }));
        assert.equal(status.sessionBudget.consumedRunes[1554], attempt);
        assert.equal(status.sessionBudget.currentRuneInventory[1554] ?? 0, runeQuantity);
    }

    const finalStatus = await harness.call({ operation: 'status' });
    assert.deepEqual(JSON.parse(JSON.stringify(finalStatus.exchangeItems.map(row => [row.uid, row.templateId, row.quantity]))), [[3003, 8856, 1]]);
    assert.equal(finalStatus.lastEvidence.before.belt.uid, 3002);
    assert.equal(finalStatus.lastEvidence.after.belt.uid, 3003);
    assert.equal(finalStatus.sessionBudget.ledger.filter(row => row.type === 'rune_consumed').length, 3);
});

test('FM.startStrategy batches every understocked legal agility tier before resuming the same VM loop', async () => {
    for (const initialRuneQuantity of [0, 1]) {
        const harness = createBuyHarness({
            startMapId: 8731, startCell: 100, startKamas: 100000,
            runeTemplateId: 1555, runeQuantity: initialRuneQuantity,
            runeName: 'Rune Ra Age', runeStats: '77#a##', offerPrices: [100],
            fastSettleDelays: true,
            beltStats: '7d#12c##0d0+300,7c#28##0d0+40,77#28##0d0+40,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,79#7##0d0+7,70#7##0d0+7'
        });
        const budget = await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
        assert.equal(budget.status, 'budget_started');
        const selected = await harness.call({
            operation: 'set_target', templateId: 8856, instanceIndex: 0,
            effectIds: ['77'], targetPercentOfMax: 100
        });
        assert.equal(selected.status, 'target_set');
        const opened = await harness.call({
            operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
            ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
        });
        assert.equal(opened.status, 'open_confirmed');

        const started = await harness.call({
            operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
            targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
            interactiveElementId: 200, interactiveCellId: 200
        });
        assert.equal(started.status, 'strategy_started');
        let completed;
        const deadline = Date.now() + 65000;
        do {
            await new Promise(resolve => setTimeout(resolve, 25));
            completed = await harness.call({ operation: 'strategy_result' });
        } while (completed.status === 'running' && Date.now() < deadline);

        assert.equal(completed.status, 'completed', JSON.stringify(completed));
        const result = completed.result;
        assert.equal(result.status, 'target_reached', JSON.stringify(result));
        assert.equal(result.attempts.length, 2);
        assert.deepEqual(JSON.parse(JSON.stringify(result.attempts.map(attempt => attempt.runeTemplateId))), [1555, 1555]);
        assert.equal(result.finalPlan.effects.find(effect => effect.effectId === '0x77').current, 60);
        assert.equal(result.restocks.length, 1);
        assert.deepEqual(JSON.parse(JSON.stringify(result.restocks[0].requests.map(entry => [entry.templateId, entry.quantity]))), [
            [1524, 21], [1549, 7], [1555, initialRuneQuantity === 0 ? 3 : 2]
        ]);
        assert.equal(result.restocks[0].purchasedQuantity, 50,
            'the low-price x10 bundles may exceed the exact per-tier deficit');
        const selectedTierCheck = result.stockChecks.find(check => check.templateId === 1555);
        assert.equal(selectedTierCheck.status, initialRuneQuantity === 0 ? 'out_of_stock' : 'low_stock');
        assert.equal(selectedTierCheck.purchaseQuantity, initialRuneQuantity === 0 ? 3 : 2);
        assert.equal(harness.purchaseCount, 5);
        assert.equal(harness.fuseCount, 2);
        assert.equal(harness.mapId, 8731);
        const finalStatus = await harness.call({ operation: 'status' });
        assert.equal(finalStatus.exchangeOpen, true);
        assert.equal(finalStatus.pending, null);
        assert.equal(finalStatus.optimizationRunning, false);
        assert.equal(finalStatus.sessionBudget.purchasedRunes[1555], 10);
        assert.equal(finalStatus.sessionBudget.consumedRunes[1555], 2);
        assert.equal(finalStatus.sessionBudget.currentRuneInventory[1555], initialRuneQuantity === 0 ? 8 : 9);
    }
});

test('FM.startStrategy reuses rune stock across carried stacks and buys only the missing legal tier', async () => {
    const templateId = 9003;
    const itemDefinition = {
        id: templateId, name: 'Heavy vitality belt', type: 10, level: 190,
        statsTemplate: '7d#0#12c#0#1d300+0'
    };
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1554, runeQuantity: 0, runeName: 'Rune Ra Vi', runeStats: '7d#1e##',
        beltTemplateId: templateId, beltTypeId: 10, beltName: itemDefinition.name,
        beltStats: '7d#fa##0d0+250', offerPrices: [100], runeFuseRandomValue: 0, fastSettleDelays: true,
        extraRuneStacks: [
            { uid: 4101, templateId: 1523, quantity: 3, position: -1, stats: '7d#3##', name: 'Rune Vi', type: 78 },
            { uid: 4102, templateId: 1523, quantity: 5, position: -1, stats: '7d#3##', name: 'Rune Vi', type: 78 },
            { uid: 4103, templateId: 1548, quantity: 1, position: -1, stats: '7d#a##', name: 'Rune Pa Vi', type: 78 },
            { uid: 4104, templateId: 1548, quantity: 2, position: -1, stats: '7d#a##', name: 'Rune Pa Vi', type: 78 }
        ]
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d'], targetPercentOfMax: 90
    });
    assert.equal(selected.status, 'target_set');
    const plan = await harness.call({ operation: 'plan' });
    const vitality = plan.plan.effects.find(effect => effect.effectId === '0x7d');
    assert.deepEqual(JSON.parse(JSON.stringify(vitality.runeChoices.map(rune => [rune.templateId, rune.available, rune.stockStatus]))), [
        [1523, 8, 'sufficient'], [1548, 3, 'sufficient'], [1554, 0, 'out_of_stock']
    ]);

    const opened = await harness.call({
        operation: 'open_item', templateId, instanceIndex: 0, itemDefinition,
        interactiveElementId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000,
        mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId, instanceIndex: 0, itemDefinition,
        targetPercentOfMax: 90, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 65000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.restocks[0].requests.map(entry => [entry.templateId, entry.quantity]))), [[1554, 2]]);
    assert.equal(completed.result.restocks[0].purchasedQuantity, 10, 'use the x10 listing when its total price is below the x1-only threshold');
    assert.equal(harness.purchaseCount, 1);
    const finalStatus = await harness.call({ operation: 'status' });
    assert.equal(finalStatus.inventory.runeQuantities['1523'], 8);
    assert.equal(finalStatus.inventory.runeQuantities['1548'], 3);
    assert.equal(finalStatus.inventory.runeQuantities['1554'], 9);
});

test('FM.startStrategy batches low-stock rune tiers for multiple effects into one HDV trip', async () => {
    const templateId = 9005;
    const itemDefinition = {
        id: templateId, name: 'Balanced boots', type: 11, level: 10,
        statsTemplate: '7d#0#5#0#1d5+0,76#0#5#0#1d5+0'
    };
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1523, runeQuantity: 0, runeName: 'Rune Vi', runeStats: '7d#3##',
        beltTemplateId: templateId, beltTypeId: 11, beltName: itemDefinition.name,
        beltStats: '7d#2##0d0+2,76#4##0d0+4', offerPrices: [100], runeFuseRandomValue: 0, fastSettleDelays: true
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d', '76'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const plan = await harness.call({ operation: 'plan' });
    const understocked = plan.plan.effects.filter(effect => effect.nextRune && ['low_stock', 'out_of_stock'].includes(effect.nextRune.stockStatus));
    assert.equal(understocked.length, 2, JSON.stringify(plan.plan.effects));
    assert.notEqual(understocked[0].nextRune.templateId, understocked[1].nextRune.templateId);

    const opened = await harness.call({
        operation: 'open_item', templateId, instanceIndex: 0, itemDefinition, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId, instanceIndex: 0, itemDefinition,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 65000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.stockChecks.length, 2);
    assert.equal(completed.result.restocks.length, 1);
    assert.equal(completed.result.restocks[0].requests.length, 2);
    assert.equal(completed.result.restocks[0].purchasedQuantity, 20,
        'two low-price x10 bundles satisfy the four-rune target stock');
    assert.deepEqual(harness.transitions, [395, 325, 351, 431, 'right', 431]);
    assert.equal(harness.openMarketRequests, 1);
});

test('FM.startStrategy auto-buys the weight-selected normal, Pa, and Ra rune tiers for different items', async () => {
    const cases = [
        {
            templateId: 9001, type: 11, name: 'Low-tier boots', level: 10,
            statsTemplate: '7d#0#5#0#1d5+0', stats: '7d#2##0d0+2', effectId: '7d',
            targetPercentOfMax: 90, runeTemplateId: 1523, runeName: 'Rune Vi', runeStats: '7d#3##',
            expectedValue: 5, expectedStockPlan: [[1523, 2]], expectedPurchasedQuantity: 10
        },
        {
            templateId: 9002, type: 11, name: 'Pa-tier boots', level: 10,
            statsTemplate: '7d#0#1e#0#1d30+0,75#1#0#0#0d0+1', stats: '7d#a##0d0+10,75#1##0d0+1', effectId: '7d',
            targetPercentOfMax: 90, runeTemplateId: 1548, runeName: 'Rune Pa Vi', runeStats: '7d#a##',
            expectedValue: 30, expectedFusions: 2, expectedStockPlan: [[1523, 7], [1548, 3]], expectedPurchasedQuantity: 20
        },
        {
            templateId: 9003, type: 10, name: 'Heavy high-level belt', level: 190,
            statsTemplate: '7d#0#12c#0#1d300+0',
            stats: '7d#fa##0d0+250', effectId: '7d', targetPercentOfMax: 90,
            runeTemplateId: 1554, runeName: 'Rune Ra Vi', runeStats: '7d#1e##', expectedValue: 280,
            expectedStockPlan: [[1523, 8], [1548, 3], [1554, 2]], expectedPurchasedQuantity: 30
        }
    ];

    for (const scenario of cases) {
        const itemDefinition = {
            id: scenario.templateId, name: scenario.name, type: scenario.type,
            level: scenario.level, statsTemplate: scenario.statsTemplate
        };
        const harness = createBuyHarness({
            startMapId: 8731, startCell: 100, startKamas: 100000,
            runeTemplateId: scenario.runeTemplateId, runeQuantity: 0,
            runeName: scenario.runeName, runeStats: scenario.runeStats,
            beltTemplateId: scenario.templateId, beltTypeId: scenario.type,
            beltName: scenario.name, beltStats: scenario.stats,
            offerPrices: [100], runeFuseRandomValue: 0, fastSettleDelays: true
        });
        const budget = await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
        assert.equal(budget.status, 'budget_started');
        const selected = await harness.call({
            operation: 'set_target', templateId: scenario.templateId, instanceIndex: 0,
            itemDefinition, effectIds: [scenario.effectId], targetPercentOfMax: scenario.targetPercentOfMax
        });
        assert.equal(selected.status, 'target_set');
        const opened = await harness.call({
            operation: 'open_item', templateId: scenario.templateId, instanceIndex: 0, itemDefinition,
            interactiveElementId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
        });
        assert.equal(opened.status, 'open_confirmed');
        assert.equal(opened.skillId, scenario.type === 11 ? 163 : 164);

        const started = await harness.call({
            operation: 'start_strategy', templateId: scenario.templateId, instanceIndex: 0,
            targetPercentOfMax: scenario.targetPercentOfMax, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
            interactiveElementId: 200, interactiveCellId: 200
        });
        assert.equal(started.status, 'strategy_started');
        let completed;
        const deadline = Date.now() + 65000;
        do {
            await new Promise(resolve => setTimeout(resolve, 25));
            completed = await harness.call({ operation: 'strategy_result' });
        } while (completed.status === 'running' && Date.now() < deadline);

        assert.equal(completed.status, 'completed');
        assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
        assert.equal(completed.result.attempts[0].runeTemplateId, scenario.runeTemplateId);
        assert.deepEqual(JSON.parse(JSON.stringify(completed.result.restocks[0].requests.map(entry => [entry.templateId, entry.quantity]))), scenario.expectedStockPlan);
        assert.equal(completed.result.restocks[0].purchasedQuantity, scenario.expectedPurchasedQuantity);
        assert.equal(completed.result.finalPlan.effects.find(effect => effect.effectId === `0x${scenario.effectId}`).current, scenario.expectedValue);
        assert.equal(harness.fuseCount, scenario.expectedFusions || 1);
    }
});

test('FM Strat #1 blocks unknown item weights and accepts explicit effect/rune weight overrides', async () => {
    const templateId = 9004;
    const itemDefinition = {
        id: templateId, name: 'Unknown-effect boots', type: 11, level: 10,
        statsTemplate: '7d#0#5#0#1d5+0,123#0#5#0#1d5+0'
    };
    const harness = createBuyHarness({
        startMapId: 8731, startKamas: 100000, beltTemplateId: templateId,
        beltTypeId: 11, beltName: itemDefinition.name,
        beltStats: '7d#2##0d0+2,123#1##0d0+1'
    });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition, effectIds: ['7d']
    });
    assert.equal(selected.status, 'target_set');
    assert.equal(selected.itemWeight.coverage, 'partial');
    assert.deepEqual(JSON.parse(JSON.stringify(selected.itemWeight.unknownEffectIds)), ['0x123']);
    assert.ok(selected.weightBlockers.includes('0x7d'));

    const opened = await harness.call({
        operation: 'open_item', templateId, instanceIndex: 0, itemDefinition,
        interactiveElementId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const started = await harness.call({
        operation: 'start_strategy', templateId, instanceIndex: 0, targetPercentOfMax: 100,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 5000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'weight_profile_incomplete');
    assert.equal(harness.fuseCount, 0);

    const overridden = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d'], effectWeightOverrides: { 123: 2 }, runeWeightOverrides: { 1523: 2 }
    });
    assert.equal(overridden.status, 'target_set');
    assert.equal(overridden.itemWeight.coverage, 'complete');
    assert.equal(overridden.weightBlockers.length, 0);
    const vitalityPlan = overridden.effects.find(effect => effect.effectId === '0x7d');
    assert.equal(vitalityPlan.status, 'below_target');
    assert.equal(vitalityPlan.nextRune.templateId, 1523);
    assert.equal(vitalityPlan.nextRune.weight, 2);
    const invalidOverride = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d'], effectWeightOverrides: { 123: null }
    });
    assert.equal(invalidOverride.status, 'invalid_command');
});

test('FM.startStrategy allows a late rune-settle timer wakeup when the exchange is still valid', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1555, runeQuantity: 3,
        runeName: 'Rune Ra Age', runeStats: '77#a##',
        offerPrices: [100],
        fastSettleDelays: true,
        lateFuseDelayMs: 3500, runeFuseRandomValue: 0,
        beltStats: '7d#12c##0d0+300,7c#28##0d0+40,77#28##0d0+40,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,79#7##0d0+7,70#7##0d0+7'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await harness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['77'], targetPercentOfMax: 100 });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');

    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(harness.fuseCount, 2);
    const fuseDelays = harness.events.filter(event => event?.type === 'fuse_delay_ms').map(event => event.elapsed);
    assert.equal(fuseDelays.length, 2);
    assert.ok(fuseDelays.some(elapsed => elapsed > 3000), `expected a late timer wakeup to exceed 3000ms, got ${fuseDelays}`);
});

test('FM.startStrategy retries every deferred rune tier after a no-progress cycle', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1555, runeQuantity: 40, runeName: 'Rune Ra Age', runeStats: '77#a##',
        extraRuneStacks: [
            { uid: 4003, templateId: 1549, quantity: 40, position: -1, stats: '77#3##', name: 'Rune Pa Age', type: 78 },
            { uid: 4004, templateId: 1524, quantity: 40, position: -1, stats: '77#1##', name: 'Rune Age', type: 78 }
        ],
        fuseResultCodes: ['EC', 'EC', 'EC', 'EC', 'EC', 'EC', 'SC'],
        beltStats: '77#32##0d0+50'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['77'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');

    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 2000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.attempts.map(attempt => attempt.runeTemplateId))), [1555, 1555, 1549, 1549, 1524, 1524, 1555]);
    assert.ok(completed.result.attempts.slice(0, 6).every(attempt => attempt.targetDelta === 0));
    assert.equal(completed.result.attempts[6].targetDelta, 10);
    assert.equal(completed.result.retryCycles, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.lastRetryCycle.effectIds)), ['0x77']);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.lastRetryCycle.deferredRuneTemplateIds)), [1555, 1549, 1524]);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.excludedRunes)), {});
    assert.equal(completed.result.finalPlan.effects.find(effect => effect.effectId === '0x77').current, 60);
    assert.equal(harness.fuseCount, 7);
});

test('FM.startStrategy waits for late local-movement acknowledgements before retrying or stopping', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1524, runeQuantity: 30, runeName: 'Rune Age', runeStats: '77#1##',
        beltStats: '77#3b##0d0+59', lateLocalMovementAckDelayMs: 1200,
        fuseResultCodes: ['SC']
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['77'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.attempts.length, 1);
    assert.equal(harness.sent.filter(wire => wire === 'EMO+3000|1').length, 1);
    assert.equal(harness.sent.filter(wire => wire === 'EMO+2000|1').length, 1);
    assert.equal(harness.fuseCount, 1);
});

test('FM.startStrategy uses the actual small rune requirement instead of forcing a 30-unit restock', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 7438, runeQuantity: 29, runePoQuantity: 0,
        runeName: 'Rune Po', runeStats: '75#1##', beltStats: '75#0##0d0+0'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['75'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const plan = await harness.call({ operation: 'plan' });
    const range = plan.plan.effects.find(effect => effect.effectId === '0x75');
    assert.equal(range.nextRune.stockUpTarget, 2);
    assert.equal(range.nextRune.stockStatus, 'sufficient');

    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.restocks.length, 0);
    assert.equal(completed.result.bankWithdrawals.length, 0);
    assert.equal(completed.result.attempts.length, 1);
    assert.equal(completed.result.finalPlan.effects.find(effect => effect.effectId === '0x75').current, 1);
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.fuseCount, 1);
});

test('FM Strat #1 accepts the 40% carry-stock floor when a rune requirement exceeds 30', async () => {
    const templateId = 9007;
    const itemDefinition = {
        id: templateId, name: 'High resistance belt', type: 10, level: 50,
        statsTemplate: 'd2#0#64#0#1d100+0'
    };
    const harness = createBuyHarness({
        startMapId: 8731, startKamas: 100000,
        runeTemplateId: 7459, runeQuantity: 41, runeName: 'Rune Ré Per Terre', runeStats: 'd2#1##',
        beltTemplateId: templateId, beltTypeId: 10, beltName: itemDefinition.name,
        beltStats: 'd2#0##0d0+0'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['d2'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const plan = await harness.call({ operation: 'plan' });
    const earthResistance = plan.plan.effects.find(effect => effect.effectId === '0xd2');
    assert.equal(earthResistance.runeChoices[0].estimatedUnitsNeeded, 100);
    assert.equal(earthResistance.runeChoices[0].stockUpTarget, 41);
    assert.equal(earthResistance.runeChoices[0].stockStatus, 'sufficient');
});

test('FM patterns are profession-wide and require three independent runs before influencing plans', async () => {
    const templateId = 9010;
    const itemDefinition = {
        id: templateId, name: 'Pattern test belt', type: 10, level: 10,
        statsTemplate: '7d#0#5#0#1d5+0'
    };
    const trainingSessionId = 'FM_Training-pattern-test';
    let initialCache = new Map();
    let latestPattern = null;

    for (let runIndex = 1; runIndex <= 3; runIndex++) {
        const harness = createBuyHarness({
            startMapId: 8731, startCell: 214, startKamas: 5000000,
            runeTemplateId: 1523, runeQuantity: 30, runeName: 'Rune Vi', runeStats: '7d#3##',
            beltTemplateId: templateId, beltTypeId: 10, beltName: itemDefinition.name,
            beltStats: '7d#2##0d0+2', fastSettleDelays: true, initialCache, agentActionsOnly: true
        });
        const started = await harness.call({
            operation: 'run_strategy_for_item', templateId, instanceIndex: 0, itemDefinition,
            effectIds: ['7d'], targetPercentOfMax: 100, trainingSessionId,
            totalTimeoutMs: 600000, openTimeoutMs: 30000,
            interactiveElementId: 200, interactiveCellId: 200
        });
        assert.equal(started.status, 'strategy_started');
        assert.ok(harness.sent.includes('GA500200;164'), 'long strategy timeout must not leak into the bounded tool-open request');
        let stats;
        const deadline = Date.now() + 15000;
        do {
            await new Promise(resolve => setTimeout(resolve, 25));
            stats = await harness.call({ operation: 'get_stats', stage: 'strategy', includeTrainingData: true });
        } while (stats.strategy.status === 'running' && Date.now() < deadline);

        assert.equal(stats.strategy.status, 'completed');
        assert.equal(stats.strategy.result.status, 'target_reached');
        assert.equal(stats.strategy.result.trainingSessionId, trainingSessionId);
        assert.equal(stats.controller.sessionBudget.startingKamas, 120000,
            'a standalone Strat run defaults to one item-up ceiling per selected item');
        assert.equal(stats.strategy.result.attempts.length, 1);
        assert.ok(stats.strategy.result.attempts[0].patternKeys?.length,
            JSON.stringify(stats.strategy.result.attempts[0]));
        latestPattern = stats.strategyKnowledge.patterns.find(pattern =>
            pattern.scope === 'profession' && pattern.effectId === '0x7d' && pattern.runeTemplateId === 1523);
        assert.ok(latestPattern, JSON.stringify(stats.strategyKnowledge));
        assert.equal(latestPattern.runCount, runIndex);
        assert.equal(latestPattern.confirmed, runIndex >= 3);
        assert.equal(stats.strategyKnowledge.latestRun.attempts.length, 1);

        initialCache = new Map([...harness.caches.entries()].filter(([key]) =>
            key === 'retro_fm_strategy_patterns_v1' || key.startsWith('retro_fm_training_attempt_v1:')));
    }

    const planHarness = createBuyHarness({
        startMapId: 8731, startCell: 214, startKamas: 100000,
        runeTemplateId: 1523, runeQuantity: 30, runeName: 'Rune Vi', runeStats: '7d#3##',
        beltTemplateId: templateId, beltTypeId: 10, beltName: itemDefinition.name,
        beltStats: '7d#2##0d0+2', initialCache
    });
    const selected = await planHarness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const plan = await planHarness.call({ operation: 'plan' });
    const patternEvidence = plan.plan.effects.find(effect => effect.effectId === '0x7d')?.nextRune?.patternEvidence;
    assert.equal(patternEvidence.status, 'confirmed');
    assert.equal(patternEvidence.sourceScope, 'profession');
    assert.equal(patternEvidence.runCount, 3);
});

test('FM Strat #1 uses a confirmed profession-wide poor-tier pattern on another item template', async () => {
    const templateId = 9008;
    const itemDefinition = {
        id: templateId, name: 'Pattern reuse belt', type: 10, level: 182,
        statsTemplate: '7d#0#12c#0#1d300+0'
    };
    const profileKey = 'smithmagic|retro-static-v8|retro-user-supplied-v1|7d|1554|100|mid|moderate|none|0.25|7.5';
    const itemProfileKey = `smithmagic|item:${templateId}|retro-static-v8|retro-user-supplied-v1|7d|1554|100|mid|moderate|none|0.25|7.5`;
    const initialCache = new Map([['retro_fm_strategy_patterns_v1', {
        version: 1, profession: 'smithmagic', updatedAt: Date.now(), runs: [],
        patterns: {
            [profileKey]: {
                key: profileKey, scope: 'profession', itemTemplateId: null,
                effectId: '0x7d', runeTemplateId: 1554,
                context: {
                    targetBand: 100, valueBand: 'mid', itemLoadBand: 'moderate', reliquatBand: 'none',
                    effectWeightPerPoint: 0.25, runeWeight: 7.5
                },
                runIds: ['training-1', 'training-2', 'training-3'], runCount: 3, attemptCount: 12,
                outcomes: { EC: 12, SN: 0, SC: 0 }, targetProgressAttempts: 0,
                targetGainWeight: 0, collateralLossWeight: 0, netWeightDelta: 0,
                reliquatDelta: 0, runeWeightTotal: 90, unitCostKamas: 0, costSamples: 0
            },
            [itemProfileKey]: {
                key: itemProfileKey, scope: 'item', itemTemplateId: templateId,
                effectId: '0x7d', runeTemplateId: 1554,
                context: {
                    targetBand: 100, valueBand: 'mid', itemLoadBand: 'moderate', reliquatBand: 'none',
                    effectWeightPerPoint: 0.25, runeWeight: 7.5
                },
                runIds: ['item-training-1', 'item-training-2', 'item-training-3'], runCount: 3, attemptCount: 12,
                outcomes: { EC: 0, SN: 0, SC: 12 }, targetProgressAttempts: 12,
                targetGainWeight: 90, collateralLossWeight: 0, netWeightDelta: 90,
                reliquatDelta: 0, runeWeightTotal: 90, unitCostKamas: 0, costSamples: 0
            }
        }
    }]]);
    const harness = createBuyHarness({
        startMapId: 8731, startKamas: 100000,
        runeTemplateId: 1554, runeQuantity: 50, runeName: 'Rune Ra Vi', runeStats: '7d#1e##',
        beltTemplateId: templateId, beltTypeId: 10, beltName: itemDefinition.name,
        beltStats: '7d#b4##0d0+180', itemDefinition,
        extraRuneStacks: [
            { uid: 4101, templateId: 1523, quantity: 50, position: -1, stats: '7d#3##', name: 'Rune Vi', type: 78 },
            { uid: 4102, templateId: 1548, quantity: 50, position: -1, stats: '7d#a##', name: 'Rune Pa Vi', type: 78 }
        ],
        initialCache
    });
    const selected = await harness.call({
        operation: 'set_target', templateId, instanceIndex: 0, itemDefinition,
        effectIds: ['7d'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const plan = await harness.call({ operation: 'plan' });
    const vitality = plan.plan.effects.find(effect => effect.effectId === '0x7d');
    assert.equal(vitality.nextRune.templateId, 1548,
        `the repeated poor Ra Vi result should move the selection to Pa Vi: ${JSON.stringify(vitality.runeChoices)}`);
    const raVi = vitality.runeChoices.find(rune => rune.templateId === 1554);
    assert.equal(raVi.patternEvidence.status, 'confirmed');
    assert.equal(raVi.patternEvidence.sourceScope, 'profession');
    assert.ok(raVi.strategyDifficultyScore > raVi.difficultyScore);

    const itemSpecificPlan = await harness.call({ operation: 'plan', patternScope: 'item' });
    const itemSpecificVitality = itemSpecificPlan.plan.effects.find(effect => effect.effectId === '0x7d');
    assert.equal(itemSpecificVitality.nextRune.templateId, 1554);
    assert.equal(itemSpecificVitality.nextRune.patternEvidence.sourceScope, 'item');
});

test('FM.startStrategy reopens deferred tiers after a collateral stat changes the item', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1555, runeQuantity: 40, runeName: 'Rune Ra Age', runeStats: '77#a##',
        extraRuneStacks: [
            { uid: 4003, templateId: 1549, quantity: 40, position: -1, stats: '77#3##', name: 'Rune Pa Age', type: 78 },
            { uid: 4004, templateId: 1524, quantity: 40, position: -1, stats: '77#1##', name: 'Rune Age', type: 78 }
        ],
        fuseResultCodes: ['EC', 'EC', 'EC', 'SC'],
        fuseCollateralChanges: [null, null, { effectId: '7c', delta: -1 }],
        beltStats: '77#32##0d0+50,7c#25##0d0+37'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const selected = await harness.call({
        operation: 'set_target', templateId: 8856, instanceIndex: 0,
        effectIds: ['77'], targetPercentOfMax: 100
    });
    assert.equal(selected.status, 'target_set');
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');

    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        targetPercentOfMax: 100, totalTimeoutMs: 60000, ackTimeoutMs: 2000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed');
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.attempts.map(attempt => attempt.runeTemplateId))), [1555, 1555, 1549, 1555]);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.attempts[2].changedStatIds)), ['0x7c']);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.attempts[2].reopenedEffectIds)), ['0x77']);
    assert.equal(completed.result.attempts[3].runeTemplateId, 1555);
    assert.equal(completed.result.finalPlan.effects.find(effect => effect.effectId === '0x77').current, 60);
    assert.equal(harness.fuseCount, 4);
});

test('FM.BuyRunes purchases one unit at a time under the cap and returns near the smithmagic interactive', async () => {
    const harness = createBuyHarness({ offerPrices: [10000, 10001], fastSettleDelays: true });
    const result = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 2 });

    assert.equal(result.status, 'price_cap_exceeded');
    assert.equal(result.purchasedQuantity, 1);
    assert.equal(result.purchases[0].unitPrice, 10000);
    assert.ok(result.marketMapSettleWaitMs >= 2490 && result.marketMapSettleWaitMs <= 2500,
        `expected the bounded render settle to be about 2500ms, got ${result.marketMapSettleWaitMs}`);
    assert.equal(harness.purchaseCount, 1);
    assert.equal(harness.item.quantity, 21);
    assert.equal(harness.kamas, 9220169);
    assert.equal(harness.mapId, 8731);
    assert.deepEqual(harness.transitions, ['right', 'left']);
    assert.ok(harness.cellId !== 100);
    assert.equal(harness.sent.filter(wire => wire.startsWith('EHB')).length, 1);
    assert.ok(harness.sent.includes('ER11|-1'));
    assert.ok(harness.sent.includes('EHT78'));
    assert.equal(harness.sent.filter(wire => wire === 'EHl1557').length, 2);
    assert.equal(harness.sent.at(-1), 'EV');
});

test('FM.BuyRunes can leave and return through demonstrated non-directional exit cells', async () => {
    const harness = createBuyHarness({
        offerPrices: [6000],
        exitCandidates: [{ cellId: 395, direction: null, kind: 'non_directional_candidate' }]
    });
    const result = await harness.call({
        operation: 'buy_runes', type: 1557, quantity: 1,
        marketMapId: 8757, exitCell: 395, returnDirection: 'top', returnExitCell: 431, interactiveCellId: 200
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.marketMapId, 8757);
    assert.equal(result.smithmagicMapId, 8731);
    assert.deepEqual(harness.transitions, [395, 431]);
    assert.equal(harness.mapId, 8731);
    assert.ok(harness.cellId !== 100);
    assert.equal(result.return.exitCell, 431);
    assert.ok(harness.events.indexOf('market_map_settled') < harness.events.indexOf('open_market_request'));
});

test('FM.BuyRunes skips travel and market opening when already in the open Big Store', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, offerPrices: [6000], offerTierPrices: [[6000, 60000, 600000]]
    });
    harness.preopenMarket();
    const result = await harness.call({
        operation: 'buy_runes', type: 'GA PA', quantity: 1,
        smithmagicMapId: 8731, returnDirection: 'left'
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.purchasedQuantity, 1);
    assert.equal(harness.sent.includes('ER11|-1'), false);
    assert.equal(harness.sent.includes('EHT78'), true);
    assert.deepEqual(harness.transitions, ['left']);
    assert.equal(harness.mapId, 8731);
});

test('FM.BuyRunes reuses a fresh category/list/average query already completed in the open market', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, offerPrices: [6000], offerTierPrices: [[6000, 60000, 600000]]
    });
    harness.preopenMarket();
    harness.precacheMarketQueries();
    const result = await harness.call({
        operation: 'buy_runes', type: 1557, quantity: 1,
        smithmagicMapId: 8731, returnDirection: 'left'
    });

    assert.equal(result.status, 'completed');
    assert.equal(harness.sent.includes('ER11|-1'), false);
    assert.equal(harness.sent.includes('EHT78'), false);
    assert.equal(harness.sent.includes('EHl1557'), true, 'the listing is refreshed after the confirmed purchase');
    assert.equal(harness.sent.includes('EHP1557'), false);
    assert.equal(harness.sent.filter(wire => wire.startsWith('EHB')).length, 1);
    assert.equal(harness.mapId, 8731);
});

test('FM.BuyRunes waits 2–3 seconds and refreshes the open market listing after each buy', async () => {
    const harness = createBuyHarness({ offerPrices: [9999, 9000], fastSettleDelays: true, runeFuseRandomValue: 0 });
    const result = await harness.call({ operation: 'buy_runes', type: 'GA PA', quantity: 2, ackTimeoutMs: 1000, settleDelayMs: 0 });

    assert.equal(result.status, 'completed');
    assert.equal(result.purchasedQuantity, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(result.purchases.map(purchase => purchase.quantity))), [1, 1]);
    assert.equal(harness.purchaseCount, 2);
    assert.equal(harness.item.quantity, 22);
    assert.equal(harness.kamas, 9211170);
    assert.equal(harness.sent.filter(wire => wire.startsWith('EHB')).length, 2);
    assert.equal(harness.mapId, 8731);
    assert.equal(result.purchaseSettleDelays.length, 2);
    assert.ok(result.purchaseSettleDelays.every(entry => entry.waitMs >= 2000 && entry.waitMs <= 3000));
    assert.equal(result.listingRefreshes.length, 2);
    assert.ok(result.listingRefreshes.every(entry => entry.marketOpen === true && entry.afterSettleDelayMs >= 2000));
    const listingRequests = harness.events.filter(event => event?.type === 'market_listing_request' && event.templateId === 1557);
    assert.equal(listingRequests.length, 3, 'initial listing plus one in-dialog refresh after each purchase');
    assert.ok(listingRequests.slice(1).every(event => event.marketOpen === true));
});

test('FM.BuyRunes confirms exact inventory and Kamas deltas when the market acknowledgement is missing', async () => {
    const harness = createBuyHarness({
        offerPrices: [100], runeTemplateId: 1557, runeQuantity: 0,
        marketPurchaseAckDrops: [1], fastSettleDelays: true, startKamas: 100000
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });

    const result = await harness.call({
        operation: 'buy_runes', type: 1557, quantity: 1,
        ackTimeoutMs: 1000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasedQuantity, 10);
    assert.equal(harness.item.quantity, 10);
    assert.equal(harness.kamas, 99000);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.pending, null);
    assert.equal(status.sessionBudget.spentKamas, 1000);
    assert.equal(status.sessionBudget.purchasedRunes['1557'], 10);
});

test('FM.BuyRunesBatch buys multiple rune types in one market visit and keeps a movement pod free', async () => {
    const harness = createBuyHarness({ offerPrices: [100], runeTemplateId: 1557, runeQuantity: 0, startKamas: 100000 });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    const result = await harness.call({
        operation: 'buy_runes_batch',
        requests: [{ type: 1557, quantity: 1 }, { type: 7433, quantity: 2 }],
        marketMapId: 8757, exitCell: 10, returnDirection: 'left'
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasedQuantity, 20, 'use x10 bundles when their listed price is within the threshold, even when that exceeds the exact deficit');
    assert.equal(result.results.length, 2);
    assert.deepEqual(harness.transitions, ['right', 'left']);
    assert.equal(harness.openMarketRequests, 1);
    assert.equal(harness.purchaseCount, 2);
    assert.equal(harness.mapId, 8731);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.market.dailyVisits.visits, 1);
    assert.equal(status.market.dailyVisits.remainingTowardTarget, 1);
    assert.equal(status.inventory.podCapacity.current, 120);
    assert.equal(status.inventory.podCapacity.max, 12561);
    assert.equal(status.inventory.podCapacity.free, 12441);
    assert.equal(status.inventory.runeQuantities['7433'], 10);
});

test('FM.BuyRunesBatch can close the market and stay on the market map for stock-only preparation', async () => {
    const harness = createBuyHarness({ offerPrices: [100], runeTemplateId: 1557, runeQuantity: 0, startKamas: 100000 });
    const result = await harness.call({
        operation: 'buy_runes_batch', requests: [{ type: 1557, quantity: 2 }],
        marketMapId: 8757, exitCell: 10, returnDirection: 'left', stayAtMarket: true,
        ackTimeoutMs: 1000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasedQuantity, 10);
    assert.equal(result.stayedAtMarket, true);
    assert.equal(result.finalMapId, 8757);
    assert.equal(result.marketOpen, false);
    assert.deepEqual(harness.transitions, ['right']);
    assert.equal(harness.mapId, 8757);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.market.mapId, 8757);
});

test('FM.BuyRunesBatch continues after one timed-out rune buy and closes for reconciliation', async () => {
    const harness = createBuyHarness({
        offerPrices: [100], runeTemplateId: 1557, runeQuantity: 0,
        marketPurchaseTimeouts: [1], fastSettleDelays: true, startKamas: 100000
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });

    const result = await harness.call({
        operation: 'buy_runes_batch',
        requests: [{ type: 1557, quantity: 1 }, { type: 7433, quantity: 1 }],
        marketMapId: 8757, exitCell: 10, returnDirection: 'left', stayAtMarket: true,
        ackTimeoutMs: 1000, totalTimeoutMs: 15000, settleDelayMs: 0
    });

    assert.equal(result.status, 'partial', JSON.stringify(result));
    assert.equal(result.results.length, 2, 'the first timeout must not stop the next planned buy');
    assert.equal(result.results[0].status, 'purchase_unconfirmed');
    assert.equal(result.results[1].status, 'completed_at_market');
    assert.equal(result.marketOpen, false, 'the batch closes the Big Store before stock reconciliation');
    assert.equal(result.finalMapId, 8757);
    assert.equal(harness.purchaseCount, 2);
    assert.equal(harness.mapId, 8757);
    assert.equal(harness.item.quantity, 0, 'an unconfirmed timeout is not assumed to have succeeded');
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.pending, null);
    assert.equal(status.market.unresolvedPurchases.length, 1);
    assert.equal(status.inventory.runeQuantities['7433'], 10);
});

test('FM.BuyRunesBatch continues past per-rune total timeouts and closes the market', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, offerPrices: [100], runeTemplateId: 1557, runeQuantity: 0,
        fastSettleDelays: true, startKamas: 100000
    });
    harness.preopenMarket();

    const result = await harness.call({
        operation: 'buy_runes_batch', requests: [{ type: 1557, quantity: 1 }, { type: 7433, quantity: 1 }],
        marketMapId: 8757, smithmagicMapId: 8731, returnDirection: 'left',
        stayAtMarket: true, ackTimeoutMs: 2000, totalTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'partial', JSON.stringify(result));
    assert.equal(result.results.length, 2, 'one rune timeout must not skip later planned requests');
    assert.ok(result.results.every(entry => entry.status === 'total_timeout'), JSON.stringify(result));
    assert.equal(result.marketOpen, false, 'the store closes before returning a timeout result');
    assert.ok(harness.sent.includes('EV'));
    assert.equal(harness.purchaseCount, 0, 'no purchase is sent when its confirmation window exceeds the remaining time');
});

test('FM.BuyRunesBatch validates a request above 1,000 units against pod capacity before market actions', async () => {
    const harness = createBuyHarness({
        offerPrices: [100], runeTemplateId: 1523, runeQuantity: 0,
        runeName: 'Rune Vi', runeStats: '7d#3##', startKamas: 1000000,
        inventoryWeight: { current: 100, max: 1000, observedAt: Date.now() },
        fastSettleDelays: true, runeFuseRandomValue: 0
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 1000000 });
    const result = await harness.call({
        operation: 'buy_runes_batch', requests: [{ type: 1523, quantity: 1255 }],
        marketMapId: 8757, exitCell: 10, returnDirection: 'left', interactiveCellId: 200,
        ackTimeoutMs: 1000, settleDelayMs: 0
    });

    assert.equal(result.status, 'pod_capacity_insufficient', JSON.stringify(result));
    assert.equal(result.requests.reduce((sum, entry) => sum + entry.quantity, 0), 1255);
    assert.equal(result.requests.length, 13);
    assert.equal(result.podsNeeded, 1255);
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.transitions.length, 0);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.runeQuantities['1523'], 0);
    assert.equal(status.inventory.podCapacity.status, 'known');
    assert.equal(status.inventory.podCapacity.free, 900);
});

test('FM.WithdrawRunesFromBank reuses a bank stack and returns to the open smithmagic exchange', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100,
        staleZaapiPositionReads: 2,
        fastSettleDelays: true,
        bankStorageInitialItems: [], bankStorageFollowupDelayMs: 100,
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await harness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['77'] });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200,
        interactiveCellId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');

    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7448, quantity: 10 }],
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.bankSnapshot.itemCount, 1);
    assert.ok(result.bankSnapshot.revision >= 2, 'bank snapshot must include the delayed complete storage message');
    assert.equal(result.withdrawals.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(result.withdrawals.map(item => [item.templateId, item.storageUid, item.quantity, item.storageQuantityAfter]))), [
        [7448, 41535668, 10, 251]
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.remainingRequests)), []);
    assert.deepEqual(harness.transitions, [395, 325, 351, 431]);
    assert.equal(harness.mapId, 8731);
    assert.ok(harness.sent.includes('Wu4308'));
    assert.ok(harness.sent.includes('Wu8757'));
    assert.ok(harness.sent.includes('DC-6'));
    assert.ok(harness.sent.includes('DR318|259'));
    assert.ok(harness.sent.includes('EMO-41535668|10'));
    assert.equal(harness.purchaseCount, 0);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.runeQuantities['7448'], 10);
    assert.equal(status.bank.runeQuantities['7448'], 251);
    assert.equal(status.exchangeOpen, true);
    assert.equal(status.bank.open, false);
    assert.equal(status.market.dailyVisits.visits, 0);
});

test('FM.WithdrawRunesFromBank confirms a full-stack withdrawal from the compact EsKO-UID removal acknowledgement', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startCell: 300, fastSettleDelays: true, compactEmptyBankMovement: true,
        bankStorageItems: [{ uid: 41535668, templateId: 1552, quantity: 1, stats: '7c#a##', name: 'Rune Ra Sa', type: 78 }]
    });
    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 1552, quantity: 1 }],
        smithmagicMapId: 8731, reopenSmithmagic: false, returnToMarketMap: true,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(JSON.parse(JSON.stringify(result.withdrawals.map(item => [item.templateId, item.storageUid, item.quantity, item.storageQuantityAfter, item.inventoryQuantityAfter]))), [
        [1552, 41535668, 1, 0, 1]
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.remainingRequests)), []);
    assert.equal(harness.sent.includes('EMO-41535668|1'), true);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.runeQuantities['1552'], 1);
    assert.equal(status.bank.runeQuantities['1552'], undefined);
});

test('FM bank stock transfer keeps deposits and withdrawals in one delayed open session', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startCell: 300, fastSettleDelays: true,
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7448, quantity: 10 }],
        depositRequests: [{ uid: 2000, templateId: 1557, quantity: 5 }],
        smithmagicMapId: 8731, reopenSmithmagic: false, returnToMarketMap: true,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.deposits.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(result.deposits.map(item => [item.templateId, item.inventoryUid, item.quantity, item.inventoryQuantityAfter]))), [
        [1557, 2000, 5, 15]
    ]);
    assert.equal(result.withdrawals.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(result.withdrawals.map(item => [item.templateId, item.storageUid, item.quantity, item.storageQuantityAfter]))), [
        [7448, 41535668, 10, 251]
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.bankTransferDelays.map(entry => entry.kind))), ['deposit', 'withdraw']);
    assert.ok(result.bankTransferDelays.every(entry => entry.delayMs >= 1000 && entry.delayMs <= 3000));
    const transferEvents = harness.events.filter(event => event?.type === 'bank_transfer');
    assert.deepEqual(JSON.parse(JSON.stringify(transferEvents.map(event => [event.direction, event.bankOpen]))), [
        ['deposit', true], ['withdraw', true]
    ]);
    const depositSent = harness.sent.indexOf('EMO+2000|5');
    const withdrawalSent = harness.sent.indexOf('EMO-41535668|10');
    const closeSent = harness.sent.indexOf('EV');
    assert.ok(depositSent >= 0 && withdrawalSent > depositSent && closeSent > withdrawalSent);
    assert.equal(result.bankCloseSettleDelayMs, 10000);
    assert.equal(result.return.mapId, 8757);
    assert.deepEqual(harness.transitions, [351]);
    assert.equal(harness.mapId, 8757);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.runeQuantities['1557'], 15);
    assert.equal(status.inventory.runeQuantities['7448'], 10);
    assert.equal(status.inventory.podCapacity.current, 105);
    assert.equal(status.bank.runeQuantities['1557'], 5);
    assert.equal(status.bank.runeQuantities['7448'], 251);
    assert.equal(status.bank.open, false);
    assert.equal(status.exchangeOpen, false);
});

test('FM bank stock preparation preserves relevant runes, deposits only for pod space, and avoids the Zaapi bank-room entry cell', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startCell: 300, fastSettleDelays: true,
        runeTemplateId: 7435, runeQuantity: 1, runeName: 'Rune Do', runeStats: '70#1##',
        extraRuneStacks: [{ uid: 4101, templateId: 1557, quantity: 20, position: -1, stats: '6f#1##', name: 'Rune Ga Pa', type: 78 }],
        inventoryWeight: { current: 12559, max: 12561, observedAt: Date.now() },
        bankStorageItems: [{ uid: 41535668, templateId: 7435, quantity: 10, stats: '70#1##', name: 'Rune Do', type: 78 }],
        blockedCells: [439, 452, 465, 451, 424, 411]
    });
    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7435, quantity: 2 }],
        depositUnnecessaryRunesForCapacity: true, protectedTemplateIds: [7435, 7438],
        reopenSmithmagic: false, returnToMarketMap: true,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.deepEqual(JSON.parse(JSON.stringify(result.deposits.map(item => [item.templateId, item.quantity]))), [[1557, 1]]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.withdrawals.map(item => [item.templateId, item.quantity]))), [[7435, 2]]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.bankTransferDelays.map(item => item.kind))), ['deposit', 'withdraw']);
    assert.ok(result.bankTransferDelays.every(item => item.delayMs >= 1000 && item.delayMs <= 3000));
    const transfers = harness.events.filter(event => event?.type === 'bank_transfer');
    assert.ok(transfers.every(event => event.bankOpen === true), JSON.stringify(transfers));
    assert.equal(harness.moves.some(move => move.to === 437), false, 'never walk onto the known bank-room entry cell');
    assert.ok(harness.moves.some(move => move.to === 425), 'the safe alternate Zaapi approach is used');
    assert.equal(harness.mapId, 8757);
});

test('FM bank stock preparation withdraws a pod-limited fair share and leaves the confirmed remainder banked', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startCell: 300, fastSettleDelays: true,
        inventoryWeight: { current: 10, max: 50, observedAt: Date.now() },
        bankStorageItems: [
            { uid: 41535668, templateId: 7448, quantity: 100, stats: 'ae#a##', name: 'Rune Ini', type: 78 },
            { uid: 41535669, templateId: 7433, quantity: 100, stats: '73#1##', name: 'Rune Cri', type: 78 }
        ]
    });
    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [
            { type: 7448, quantity: 100 }, { type: 7433, quantity: 100 }
        ],
        allowPartialForPods: true, reopenSmithmagic: false, returnToMarketMap: true,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'partial', JSON.stringify(result));
    assert.deepEqual(JSON.parse(JSON.stringify(result.withdrawals.map(row => [row.templateId, row.quantity]))), [
        [7433, 20], [7448, 19]
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(result.capacityDeferredRequests)), [
        { type: 7433, quantity: 80 }, { type: 7448, quantity: 81 }
    ]);
    assert.equal(result.podCapacityAfterDeposits.free - result.withdrawals.reduce((sum, row) => sum + row.quantity, 0), 1,
        'keep the movement pod free after withdrawing the largest fair share that fits');
    assert.equal(result.bankItems.find(row => row.templateId === 7433).quantity, 80);
    assert.equal(result.bankItems.find(row => row.templateId === 7448).quantity, 81);
    assert.equal(harness.purchaseCount, 0, 'pod-limited stock stays in bank for later pod-aware refill rather than being rebought');
});

test('FM.WithdrawRunesFromBank can prepare stock and return without opening smithmagic', async () => {
    const harness = createBuyHarness({
        startMapId: 4308, startCell: 300,
        staleZaapiPositionReads: 2,
        fastSettleDelays: true,
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    const result = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7448, quantity: 10 }],
        smithmagicMapId: 8731, reopenSmithmagic: false, returnToMarketMap: true,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.return.exchangeOpen, false);
    assert.equal(result.return.smithmagicReopened, false);
    assert.equal(result.return.mapId, 8757);
    assert.equal(result.bankCloseSettleDelayMs, 10000);
    const settleIndex = harness.events.findIndex(event => event?.type === 'bank_close_settle_wait' && event.ms === 10000);
    const bankLeaveIndex = harness.events.findIndex(event => event?.type === 'exchange_leave_request' && event.mapId === 5703);
    assert.ok(settleIndex >= 0 && bankLeaveIndex > settleIndex);
    assert.deepEqual(harness.transitions, [325, 351]);
    assert.equal(harness.mapId, 8757);
    assert.equal(harness.sent.includes('GA500200;164'), false);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.runeQuantities['7448'], 10);
    assert.equal(status.exchangeOpen, false);
});

test('FM.runeStockFor_rasbouBelt plans ten belts across all legal rune tiers without sending game actions in dry-run mode', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startKamas: 1000000, runeTemplateId: 1557, runeQuantity: 20,
        beltTemplateId: 9000,
        beltStats: '7d#0##0d0+0,7c#0##0d0+0,77#0##0d0+0,73#0##0d0+0,8a#0##0d0+0,75#0##0d0+0,b0#0##0d0+0,d3#0##0d0+0,d2#0##0d0+0,70#0##0d0+0',
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    const result = await harness.call({ operation: 'rune_stock_for', templateId: 8856, itemCount: 10, dryRun: true });

    assert.equal(result.status, 'planned', JSON.stringify(result));
    assert.equal(result.itemCount, 10);
    assert.equal(result.itemPlans[0].source, 'catalog_zero_stats');
    assert.ok(result.itemPlans[0].effects.every(effect => effect.current === 0), 'prep must use zero baselines, never live item stats');
    assert.equal(result.targets.length, 19);
    assert.equal(result.totalRequestedStock, result.targets.reduce((sum, row) => sum + row.targetQuantity, 0));
    assert.ok(result.targets.every(row => row.targetQuantity === Math.max(30, row.maxEstimatedPerItem * 10 + 1)));
    assert.equal(result.targets.find(row => row.templateId === 7438)?.targetQuantity, 30,
        'fixed Range still requires the minimum Rune Po stock for possible zero-stat instances');
    assert.ok(result.targets.some(row => row.templateId === 1523));
    assert.ok(result.targets.some(row => row.templateId === 1548));
    assert.ok(result.targets.some(row => row.templateId === 1554));
    assert.ok(result.targets.some(row => row.templateId === 1524));
    assert.ok(result.targets.some(row => row.templateId === 1549));
    assert.ok(result.targets.some(row => row.templateId === 1555));
    assert.ok(result.targets.some(row => row.templateId === 10618));
    assert.ok(result.targets.some(row => row.templateId === 10662));
    assert.deepEqual(JSON.parse(JSON.stringify(result.depositRequests)), [],
        'no carried runes are deposited when free pods already cover the required stock');
    assert.equal(result.protectedTemplateIds.length, result.targets.length);
    assert.ok(result.withdrawalRequests.length > 0);
    assert.equal(harness.sent.length, 0);
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.fuseCount, 0);
});

test('FM public prep action plans from zero without requiring or reading a target item instance', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, beltTemplateId: 9000, agentActionsOnly: true,
        inventoryWeight: { current: 600, max: 12561, observedAt: Date.now() }
    });
    const prep = await harness.call({ operation: 'run_prep_for_item', templateId: 8856, itemCount: 10, dryRun: true });

    assert.equal(prep.status, 'planned', JSON.stringify(prep));
    assert.equal(prep.itemPlans[0].source, 'catalog_zero_stats');
    assert.ok(prep.itemPlans[0].effects.every(effect => effect.current === 0));
    assert.equal(prep.targets.find(row => row.templateId === 7438)?.targetQuantity, 30);
    assert.equal(prep.targets.every(row => row.targetQuantity >= 30), true);
    assert.equal(harness.sent.length, 0);
    assert.equal((await harness.call({ operation: 'status' })).status, 'invalid_command');
    assert.equal((await harness.call({ operation: 'buy_runes', type: 7438, quantity: 1 })).status, 'invalid_command');

    const stats = await harness.call({ operation: 'get_stats', stage: 'prep' });
    assert.equal(stats.status, 'complete');
    assert.equal(stats.stage, 'prep');
    assert.equal(stats.controller.inventory.targetCandidateCount, 0);
});

test('FM.runPrepForItem starts a fresh budget and completes its internal stock workflow through one action', async () => {
    const stockTemplates = [1521, 1523, 1524, 1546, 1548, 1549, 1552, 1554, 1555,
        7433, 7435, 7436, 7438, 7451, 7459, 7560, 10618, 10619, 10662];
    const harness = createBuyHarness({
        startMapId: 8757, startKamas: 5000000, beltTemplateId: 9000, agentActionsOnly: true,
        inventoryWeight: { current: 2000, max: 12561, observedAt: Date.now() },
        extraRuneStacks: stockTemplates.map((templateId, index) => ({
            uid: 7000 + index, templateId, quantity: 150, position: -1, stats: '', type: 78
        }))
    });
    const started = await harness.call({
        operation: 'run_prep_for_item', templateId: 8856, itemCount: 1,
        sessionBudgetKamas: 70000
    });

    assert.equal(started.status, 'prep_started', JSON.stringify(started));
    assert.equal(started.budget.status, 'budget_started');
    assert.equal(started.sessionBudgetKamas, 70000);
    assert.equal(started.budget.sessionBudget.startingKamas, 70000);
    let stats;
    const deadline = Date.now() + 5000;
    do {
        stats = await harness.call({ operation: 'get_stats', stage: 'prep' });
        if (stats.preparation.status === 'running') await new Promise(resolve => setTimeout(resolve, 0));
    } while (stats.preparation.status === 'running' && Date.now() < deadline);

    assert.equal(stats.preparation.result.status, 'already_stocked', JSON.stringify(stats.preparation));
    assert.equal(harness.sent.length, 0);
    assert.equal((await harness.call({ operation: 'get_stats', stage: 'all' })).status, 'complete');
});

test('FM.runeStockFor_rasbouBelt leaves relevant runes carried when pods are sufficient', async () => {
    const harness = createBuyHarness({
        startMapId: 5703, startKamas: 1000000, runeTemplateId: 1557, runeQuantity: 20,
        beltStats: '7d#0##0d0+0,7c#0##0d0+0,77#0##0d0+0,73#0##0d0+0,8a#0##0d0+0,75#0##0d0+0,b0#0##0d0+0,d3#0##0d0+0,d2#0##0d0+0,70#0##0d0+0',
        offerPrices: [100], fastSettleDelays: true, runeFuseRandomValue: 0,
        interactiveCellId: 356,
        inventoryWeight: { current: 600, max: 12561, observedAt: Date.now() },
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    const result = await harness.call({
        operation: 'rune_stock_for', templateId: 8856, itemCount: 1,
        ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.ok(result.targets.length >= 10);
    assert.deepEqual(JSON.parse(JSON.stringify(result.deposits)), []);
    assert.ok(result.marketResult?.purchasedQuantity > 0, JSON.stringify(result));
    assert.equal(result.marketResult.stayedAtMarket, true);
    assert.equal(result.finalMapId, 8757);
    assert.equal(harness.fuseCount, 0);
    assert.ok(harness.purchaseCount > 0);
    const bankDepositWire = harness.sent.findIndex(wire => wire.startsWith('EMO+'));
    const bankWithdrawWire = harness.sent.findIndex(wire => wire.startsWith('EMO-'));
    const bankCloseWire = harness.sent.indexOf('EV');
    assert.equal(bankDepositWire, -1, 'no deposit is needed when current pod room covers target rune stock');
    if (bankWithdrawWire >= 0) assert.ok(bankCloseWire > bankWithdrawWire);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.bank.open, false);
    assert.equal(status.market.dailyVisits.visits, 1);
    assert.equal(status.inventory.podCapacity.status, 'known');
});

test('FM.runeStockFor leaves pod-limited requested stock banked and does not rebuy it', async () => {
    const planningHarness = createBuyHarness({
        startMapId: 8757, beltTemplateId: 9000,
        inventoryWeight: { current: 1000, max: 1030, observedAt: Date.now() }
    });
    const plan = await planningHarness.call({ operation: 'rune_stock_for', templateId: 8856, itemCount: 10, dryRun: true });
    assert.equal(plan.status, 'planned', JSON.stringify(plan));
    const selectedTarget = plan.targets.slice().sort((a, b) => b.bankShortage - a.bankShortage)[0];
    const targetStacks = plan.targets.filter(row => row.templateId !== selectedTarget.templateId)
        .map((row, index) => ({
            uid: 82000 + index, templateId: row.templateId,
            quantity: Math.max(0, row.targetQuantity - row.carriedQuantity),
            position: -1, stats: '', type: 78
        })).filter(row => row.quantity > 0);
    const selectedBankQuantity = selectedTarget.targetQuantity - selectedTarget.carriedQuantity;
    assert.ok(selectedBankQuantity > 50, 'the selected reserve exceeds the available carry pods');

    const harness = createBuyHarness({
        startMapId: 5703, startCell: 300, fastSettleDelays: true,
        interactiveCellId: 356,
        beltTemplateId: 9000,
        inventoryWeight: { current: 1000, max: 1030, observedAt: Date.now() },
        extraRuneStacks: targetStacks,
        bankStorageItems: [{
            uid: 41535668, templateId: selectedTarget.templateId, quantity: selectedBankQuantity,
            stats: '', name: selectedTarget.name, type: 78
        }]
    });
    const result = await harness.call({
        operation: 'rune_stock_for', templateId: 8856, itemCount: 10,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.ok(result.bankReservedQuantity > 0, JSON.stringify(result));
    assert.equal(result.remaining.filter(row => row.bankReserved > 0).length, 1);
    assert.equal(result.marketResult, null, 'the bank-reserved remainder is not sent to market');
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.sent.filter(wire => wire === 'DC-6').length, 1, 'the full bank snapshot is loaded once');
    assert.equal(harness.sent.includes('ER11|-1'), false, 'a market trip is unnecessary while the bank covers the planned stock');
});

test('FM.runeStockFor retries in a fresh market session when reconciled missing stock exceeds 20%', async () => {
    const allStockTemplates = [1521, 1523, 1524, 1546, 1548, 1549, 1552, 1554, 1555,
        7433, 7435, 7436, 7438, 7451, 7459, 7560, 10618, 10619, 10662];
    const missingTemplates = new Set([1521, 1523, 1524, 1546, 1548, 1549]);
    const harness = createBuyHarness({
        startMapId: 5703, startKamas: 1000000, runeTemplateId: 1557, runeQuantity: 20,
        offerPrices: [100],
        beltStats: '7d#0##0d0+0,7c#0##0d0+0,77#0##0d0+0,73#0##0d0+0,8a#0##0d0+0,75#0##0d0+0,b0#0##0d0+0,d3#0##0d0+0,d2#0##0d0+0,70#0##0d0+0',
        extraRuneStacks: allStockTemplates.filter(templateId => !missingTemplates.has(templateId)).map((templateId, index) => ({
            uid: 8000 + index, templateId, quantity: 500, position: -1, stats: '', type: 78
        })),
        marketPurchaseTimeouts: [1, 2, 3, 4, 5, 6],
        fastSettleDelays: true, interactiveCellId: 356,
        inventoryWeight: { current: 2000, max: 12561, observedAt: Date.now() }
    });

    const result = await harness.call({
        operation: 'rune_stock_for', templateId: 8856, itemCount: 1,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.marketPasses.length, 2, JSON.stringify(result.marketPasses));
    assert.ok(result.marketPasses[0].missingPercentAfter > 0.2, JSON.stringify(result.marketPasses));
    assert.equal(result.marketPasses[1].missingUnitsAfter, 0);
    assert.equal(result.remaining.length, 0);
    assert.equal(result.finalMapId, 8757);
    assert.equal(harness.mapId, 8757);
    assert.equal(harness.sent.filter(wire => wire === 'ER11|-1').length, 2,
        'the retry opens a fresh Big Store session after the first one was closed and reconciled');
});

test('FM.WithdrawRunesFromBank reports partial bank stock and does not retry an ambiguous inventory acknowledgement', async () => {
    const partialHarness = createBuyHarness({
        startMapId: 8731, startCell: 100,
        fastSettleDelays: true,
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 5, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    await partialHarness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await partialHarness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['77'] });
    await partialHarness.call({ operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200, interactiveCellId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0 });
    const partial = await partialHarness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7448, quantity: 10 }],
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(partial.status, 'partial', JSON.stringify(partial));
    assert.deepEqual(JSON.parse(JSON.stringify(partial.remainingRequests)), [{ type: 7448, quantity: 5 }]);
    assert.equal(partialHarness.sent.filter(wire => wire.startsWith('EMO-')).length, 1);

    const ambiguousHarness = createBuyHarness({
        startMapId: 8731, startCell: 100, dropBankInventoryAck: true,
        bankStorageItems: [{ uid: 41535668, templateId: 7448, quantity: 261, stats: 'ae#a##', name: 'Rune Ini', type: 78 }]
    });
    await ambiguousHarness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await ambiguousHarness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['77'] });
    await ambiguousHarness.call({ operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200, interactiveCellId: 200, ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0 });
    const ambiguous = await ambiguousHarness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7448, quantity: 10 }],
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(ambiguous.status, 'acknowledgement_ambiguous');
    assert.equal(ambiguous.pending?.operation, 'withdraw_bank');
    assert.equal(ambiguousHarness.sent.filter(wire => wire.startsWith('EMO-')).length, 1);
    assert.equal(ambiguousHarness.mapId, 5703);
});

test('FM.startStrategy uses the confirmed workshop exit after bank restock when the map edge has no direction', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 1555, runeQuantity: 1, runeName: 'Rune Ra Age', runeStats: '77#a##',
        fastSettleDelays: true,
        exitCandidates: [{ cellId: 395, direction: null, kind: 'asset_candidate' }],
        beltStats: '7d#12c##0d0+300,7c#28##0d0+40,77#28##0d0+40,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,79#7##0d0+7,70#7##0d0+7',
        offerPrices: [100], runeFuseRandomValue: 0,
        bankStorageItems: [
            { uid: 5101, templateId: 1524, quantity: 21, stats: '77#1##', name: 'Rune Age', type: 78 },
            { uid: 5102, templateId: 1549, quantity: 7, stats: '77#3##', name: 'Rune Pa Age', type: 78 }
        ]
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await harness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['77'], targetPercentOfMax: 100 });
    const opened = await harness.call({
        operation: 'open_belt', templateId: 8856, instanceIndex: 0, interactiveElementId: 200, interactiveCellId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed');
    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0, targetPercentOfMax: 100,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0, interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started');
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed', JSON.stringify(completed));
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.bankWithdrawals.length, 1);
    assert.equal(completed.result.bankWithdrawals[0].status, 'partial');
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.bankWithdrawals[0].withdrawals.map(row => [row.templateId, row.quantity]))), [
        [1524, 21], [1549, 7]
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(completed.result.restocks[0].requests.map(row => [row.templateId, row.quantity]))), [[1555, 2]]);
    assert.equal(completed.result.restocks[0].purchasedQuantity, 10, 'use the x10 listing when its total price is below the x1-only threshold');
    assert.equal(harness.purchaseCount, 1);
    assert.equal(harness.events.filter(event => event === 'open_belt_request').length, 2,
        'open once for the requested FM run and once after restocking; do not reopen between bank and HDV');
    assert.deepEqual(harness.transitions, [395, 325, 351, 431, 395, 431]);
    assert.equal(harness.mapId, 8731);
});

test('FM.startStrategy reuses a complete same-context bank snapshot instead of repeating an empty-bank trip', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 100, startKamas: 100000,
        runeTemplateId: 7560, runeQuantity: 0, runeName: 'Rune Ré Per Eau', runeStats: 'd3#1##',
        bankStorageItems: [], offerPrices: [100], fastSettleDelays: true,
        exitCandidates: [{ cellId: 395, direction: null, kind: 'asset_candidate' }],
        beltStats: '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d3#9##0d0+9,d2#a##0d0+10,79#7##0d0+7,70#7##0d0+7'
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 100000 });
    await harness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0, effectIds: ['d3'], targetPercentOfMax: 100 });

    const firstBankCheck = await harness.call({
        operation: 'withdraw_runes_from_bank', requests: [{ type: 7560, quantity: 1 }],
        smithmagicMapId: 8731, interactiveElementId: 200, interactiveCellId: 200,
        reopenSmithmagic: false, returnToMarketMap: false,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(firstBankCheck.status, 'partial', JSON.stringify(firstBankCheck));
    assert.deepEqual(JSON.parse(JSON.stringify(firstBankCheck.withdrawals)), []);
    assert.equal(harness.sent.filter(wire => wire === 'DC-6').length, 1);

    const opened = await harness.call({
        operation: 'open_item', templateId: 8856, instanceIndex: 0,
        interactiveElementId: 200, interactiveCellId: 200,
        ackTimeoutMs: 1000, totalTimeoutMs: 10000, mapTimeoutMs: 5000, settleDelayMs: 0
    });
    assert.equal(opened.status, 'open_confirmed', JSON.stringify(opened));
    const started = await harness.call({
        operation: 'start_strategy', templateId: 8856, instanceIndex: 0,
        effectIds: ['d3'], targetPercentOfMax: 100,
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, mapTimeoutMs: 5000, settleDelayMs: 0,
        interactiveElementId: 200, interactiveCellId: 200
    });
    assert.equal(started.status, 'strategy_started', JSON.stringify(started));
    let completed;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 25));
        completed = await harness.call({ operation: 'strategy_result' });
    } while (completed.status === 'running' && Date.now() < deadline);

    assert.equal(completed.status, 'completed', JSON.stringify(completed));
    assert.equal(completed.result.status, 'target_reached', JSON.stringify(completed.result));
    assert.equal(completed.result.bankWithdrawals.length, 1);
    assert.equal(completed.result.bankWithdrawals[0].cachedSnapshotReused, true);
    assert.equal(harness.sent.filter(wire => wire === 'DC-6').length, 1, 'known-empty bank snapshot should avoid a second bank trip');
    assert.equal(harness.purchaseCount, 1, 'the missing rune should go straight to the market after the cached empty-bank check');
});

test('FM.BuyRunes refuses rune purchases when session pod telemetry is stale or capacity is insufficient', async () => {
    const stale = createBuyHarness({ inventoryWeight: { current: 100, max: 12561, observedAt: Date.now(), stale: true } });
    const staleResult = await stale.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
    assert.equal(staleResult.status, 'pod_capacity_unknown');
    assert.deepEqual(stale.transitions, []);
    assert.equal(stale.purchaseCount, 0);

    const full = createBuyHarness({ inventoryWeight: { current: 12560, max: 12561, observedAt: Date.now() } });
    const fullResult = await full.call({ operation: 'buy_runes', type: 1557, quantity: 2 });
    assert.equal(fullResult.status, 'pod_capacity_insufficient');
    assert.deepEqual(full.transitions, []);
    assert.equal(full.purchaseCount, 0);

    const missingTimestamp = createBuyHarness({ inventoryWeight: { current: 100, max: 12561, observedAt: null } });
    const missingTimestampResult = await missingTimestamp.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
    assert.equal(missingTimestampResult.status, 'pod_capacity_unknown');
    assert.deepEqual(missingTimestamp.transitions, []);
});

test('FM.BuyRunes accepts an older pod snapshot while the current session observer marks it non-stale', async () => {
    const harness = createBuyHarness({
        offerPrices: [100], inventoryWeight: { current: 100, max: 12561, observedAt: Date.now() - 30 * 60 * 1000 }
    });
    const result = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasedQuantity, 10);
    assert.ok(result.podCapacity.ageMs > 5 * 60 * 1000);
});

test('FM.BuyRunes accepts a confirmed maxPods override only when live maximum telemetry is invalid', async () => {
    const harness = createBuyHarness({
        offerPrices: [100], inventoryWeight: { current: 8550, max: 650, observedAt: Date.now() }
    });
    const result = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 1, maxPods: 12561 });
    assert.equal(result.status, 'completed');
    assert.equal(result.podCapacity.source, 'user_override_for_invalid_live_max');
    assert.equal(result.podCapacity.max, 12561);
    assert.equal(result.remainingPodsAfterPlan, 4010);
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.podCapacity.status, 'unknown');
    assert.equal(status.inventory.lastPurchasePodCapacityCheck.max, 12561);
});

test('FM.status reads currentValue/maxValue pod aliases and retains the complete server tuple', async () => {
    const harness = createBuyHarness({
        inventoryWeight: {
            current: null, max: 650, currentValue: 8550, maxValue: 12561,
            reportedValues: [8550, 650, 12561, 6100], raw: 'Ow8550|650|12561|6100',
            observedAt: Date.now()
        }
    });
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.podCapacity.status, 'known');
    assert.equal(status.inventory.podCapacity.current, 8550);
    assert.equal(status.inventory.podCapacity.max, 12561);
    assert.equal(status.inventory.podCapacity.currentValue, 8550);
    assert.equal(status.inventory.podCapacity.maxValue, 12561);
    assert.deepEqual(JSON.parse(JSON.stringify(status.inventory.podCapacity.reportedValues)), [8550, 650, 12561, 6100]);
    assert.equal(status.inventory.podCapacity.raw, 'Ow8550|650|12561|6100');
});

test('FM controller refreshes the complete pod snapshot on every Items.onWeight event', async () => {
    const harness = createBuyHarness({
        inventoryWeight: {
            current: 8550, max: 12561, currentValue: 8550, maxValue: 12561,
            reportedValues: [8550, 650, 12561, 6100], raw: 'Ow8550|650|12561|6100',
            observedAt: Date.now()
        }
    });
    let status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.podCapacity.current, 8550);
    assert.equal(status.inventory.podCapacity.max, 12561);

    harness.emitPacket({
        fromType: 'server', manager: 'Items', handler: 'onWeight', message: 'WeightMessage',
        current: 8545, max: 12561, currentValue: 8545, maxValue: 12561,
        reportedValues: [8545, 650, 12561, 6100], raw: 'Ow8545|650|12561|6100'
    });
    status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.podCapacity.current, 8545);
    assert.equal(status.inventory.podCapacity.max, 12561);

    harness.emitPacket({
        fromType: 'server', manager: 'Items', handler: 'onWeight', message: 'WeightMessage',
        current: 8545, max: 11571, currentValue: 8545, maxValue: 11571,
        reportedValues: [8545, 650, 11571, 6100], raw: 'Ow8545|650|11571|6100'
    });
    status = await harness.call({ operation: 'status' });
    assert.equal(status.inventory.podCapacity.current, 8545);
    assert.equal(status.inventory.podCapacity.max, 11571);
    assert.deepEqual(JSON.parse(JSON.stringify(status.inventory.podCapacity.reportedValues)), [8545, 650, 11571, 6100]);
});

test('FM.BuyRunes reports the two-visit daily target but does not enforce it', async () => {
    const harness = createBuyHarness({ offerPrices: [100], startKamas: 100000 });
    for (let visit = 0; visit < 3; visit += 1) {
        const result = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
        assert.equal(result.status, 'completed');
    }
    assert.deepEqual(harness.transitions, ['right', 'left', 'right', 'left', 'right', 'left']);
    assert.equal(harness.purchaseCount, 3);
    const visits = (await harness.call({ operation: 'status' })).market.dailyVisits;
    assert.equal(visits.visits, 3);
    assert.equal(visits.dailyTarget, 2);
    assert.equal(visits.targetEnforced, false);
    assert.equal(visits.overTarget, true);
    assert.equal(visits.remainingTowardTarget, 0);
});

test('FM.BuyRunes uses the observed 100-rune tier and confirms its total price and inventory delta', async () => {
    const harness = createBuyHarness({
        startKamas: 5000000,
        runeTemplateId: 7433,
        runeQuantity: 170,
        runeName: 'Rune Cri',
        runeStats: '73#1##',
        offerTierPrices: [[1192, 7688, 75848]]
    });
    await harness.call({ operation: 'begin_session_budget', budgetKamas: 1000000 });

    const result = await harness.call({ operation: 'buy_runes', type: 7433, quantity: 100 });

    assert.equal(result.status, 'completed');
    assert.equal(result.purchasedQuantity, 100);
    assert.equal(result.purchases.length, 1);
    assert.equal(result.purchases[0].quantity, 100);
    assert.equal(result.purchases[0].marketQuantity, 3);
    assert.equal(result.purchases[0].unitPrice, 758.48);
    assert.equal(result.purchases[0].totalPrice, 75848);
    assert.equal(harness.purchaseCount, 1);
    assert.equal(harness.item.quantity, 270);
    assert.equal(harness.kamas, 4924152);
    assert.deepEqual(harness.sent.filter(wire => wire.startsWith('EHB')), ['EHB21813224|3|75848']);

    const status = await harness.call({ operation: 'status' });
    assert.equal(status.sessionBudget.spentKamas, 75848);
    assert.equal(status.sessionBudget.purchasedRunes['7433'], 100);
});

test('FM.BuyRunes falls back to x1 units when the x10 listing total exceeds 50,000 Kamas', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, startKamas: 1000000,
        runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [6000], offerTierPrices: [[6000, 50001, 1000000]], fastSettleDelays: true
    });
    const result = await harness.call({ operation: 'buy_runes', type: 1524, quantity: 10 });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasePolicy.x10BundleThreshold, 50000);
    assert.equal(result.purchasePolicy.mode, 'single_units_x10_over_threshold');
    assert.equal(result.purchasePolicy.x10BundlePrice, 50001);
    assert.equal(result.purchasedQuantity, 10);
    assert.equal(result.purchases.length, 10);
    assert.ok(result.purchases.every(purchase => purchase.marketQuantity === 1 && purchase.quantity === 1));
});

test('FM.BuyRunes retains bundle selection when the x10 listing total is at most 50,000 Kamas', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, startKamas: 1000000,
        runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [6000], offerTierPrices: [[6000, 50000, 1000000]], fastSettleDelays: true
    });
    const result = await harness.call({ operation: 'buy_runes', type: 1524, quantity: 10 });

    assert.equal(result.status, 'completed', JSON.stringify(result));
    assert.equal(result.purchasePolicy.mode, 'value_based_market_tiers');
    assert.equal(result.purchasePolicy.x10BundlePrice, 50000);
    assert.equal(result.purchasedQuantity, 10);
    assert.deepEqual(JSON.parse(JSON.stringify(result.purchases.map(purchase => [purchase.marketQuantity, purchase.quantity]))), [[2, 10]]);
});

test('FM.BuyRunes accepts the x100 tier at 400,000 Kamas and falls back when it exceeds the cap', async () => {
    const atCap = createBuyHarness({
        startMapId: 8757, startKamas: 1000000,
        runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [6000], offerTierPrices: [[6000, 50000, 400000]], fastSettleDelays: true
    });
    const atCapResult = await atCap.call({ operation: 'buy_runes', type: 1524, quantity: 100 });
    assert.equal(atCapResult.status, 'completed', JSON.stringify(atCapResult));
    assert.deepEqual(JSON.parse(JSON.stringify(atCapResult.purchases.map(purchase => [purchase.marketQuantity, purchase.quantity, purchase.totalPrice]))), [[3, 100, 400000]]);

    const overCap = createBuyHarness({
        startMapId: 8757, startKamas: 1000000,
        runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [10001], offerTierPrices: [[10001, 50000, 400001]], fastSettleDelays: true
    });
    const overCapResult = await overCap.call({ operation: 'buy_runes', type: 1524, quantity: 100 });
    assert.equal(overCapResult.status, 'completed', JSON.stringify(overCapResult));
    assert.equal(overCapResult.purchasedQuantity, 100);
    assert.ok(overCapResult.purchases.every(purchase => purchase.marketQuantity === 2 && purchase.quantity === 10),
        'the x100 offer above 400,000 Kamas must be excluded in favor of capped x10 bundles');
});

test('FM.BuyRunes does not use x1 when no x10 reference price is listed', async () => {
    const harness = createBuyHarness({
        startMapId: 8757, startKamas: 1000000,
        runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [6000], offerTierPrices: [[6000, 0, 0]], fastSettleDelays: true
    });
    const result = await harness.call({
        operation: 'buy_runes', type: 1524, quantity: 1,
        marketMapId: 8757, smithmagicMapId: 8731, returnDirection: 'left'
    });

    assert.equal(result.status, 'out_of_stock');
    assert.equal(result.purchasePolicy.mode, 'bundle_only_x10_price_unavailable');
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.sent.some(wire => wire.startsWith('EHB')), false);
});

test('FM.BuyRunes cannot raise the hard per-unit cap for any rune template', async () => {
    const harness = createBuyHarness();
    const result = await harness.call({ operation: 'buy_runes', type: 1549, quantity: 1, maxUnitPrice: 10001 });
    assert.equal(result.status, 'hard_price_cap_exceeded');
    assert.equal(result.hardMaxUnitPrice, 10000);
    assert.deepEqual(harness.sent, []);
    assert.deepEqual(harness.transitions, []);
});

test('Session Total Budget defaults to one million Kamas and rejects a larger allocation', async () => {
    const capped = createBuyHarness({ startKamas: 5000000 });
    const started = await capped.call({ operation: 'begin_session_budget' });
    assert.equal(started.status, 'budget_started');
    assert.equal(started.sessionBudget.startingKamas, 1000000);

    const raised = createBuyHarness({ startKamas: 5000000 });
    const rejected = await raised.call({ operation: 'begin_session_budget', budgetKamas: 1000001 });
    assert.equal(rejected.status, 'invalid_command');
    assert.deepEqual(raised.sent, []);

    const prepHarness = createBuyHarness({ startKamas: 5000000, agentActionsOnly: true });
    const prepRejected = await prepHarness.call({
        operation: 'run_prep_for_item', templateId: 8856, itemCount: 6, budgetKamas: 1000001
    });
    assert.equal(prepRejected.status, 'invalid_command', JSON.stringify(prepRejected));
    assert.deepEqual(prepHarness.sent, []);

    const strategyHarness = createBuyHarness({ startKamas: 5000000, agentActionsOnly: true });
    const strategyRejected = await strategyHarness.call({
        operation: 'run_strategy_for_item', templateId: 8856, instanceIndex: 0,
        budgetKamas: 1000001, targetPercentOfMax: 100
    });
    assert.equal(strategyRejected.status, 'invalid_command', JSON.stringify(strategyRejected));
    assert.deepEqual(strategyHarness.sent, []);
});

test('Session Total Budget counts observed non-rune Kamas outflow against its ceiling', async () => {
    const harness = createBuyHarness({ startKamas: 5000000 });
    const started = await harness.call({ operation: 'begin_session_budget' });
    assert.equal(started.sessionBudget.startingKamas, 1000000);

    harness.emitPacket({
        fromType: 'server', manager: 'Account', handler: 'onStats', message: 'AccountStatsMessage',
        ok: true, kamas: 4999774
    });
    const stats = await harness.call({ operation: 'status' });
    assert.equal(stats.sessionBudget.totalCashOutflow, 226);
    assert.equal(stats.sessionBudget.untrackedCashOutflow, 226);
    assert.equal(stats.sessionBudget.cashAvailable, 999774);
});

test('Session Total Budget caps cumulative x100/x10 spending at one million Kamas', async () => {
    const harness = createBuyHarness({
        startKamas: 5000000, runeTemplateId: 1524, runeQuantity: 0, runeName: 'Rune Age', runeStats: '77#1##',
        offerPrices: [10000], offerTierPrices: [[10000, 50000, 400000]], fastSettleDelays: true
    });
    const started = await harness.call({ operation: 'begin_session_budget' });
    assert.equal(started.sessionBudget.startingKamas, 1000000);

    const first = await harness.call({ operation: 'buy_runes', type: 1524, quantity: 100 });
    const second = await harness.call({ operation: 'buy_runes', type: 1524, quantity: 100 });
    const third = await harness.call({ operation: 'buy_runes', type: 1524, quantity: 100 });
    assert.equal(first.status, 'completed');
    assert.equal(second.status, 'completed');
    assert.equal(third.status, 'budget_exhausted');
    const stats = await harness.call({ operation: 'status' });
    assert.equal(stats.sessionBudget.spentKamas, 1000000);
    assert.equal(stats.sessionBudget.cashAvailable, 0);
    assert.equal(harness.kamas, 4000000);
});

test('Session Total Budget records current cash and confirmed rune purchases', async () => {
    const harness = createBuyHarness({ offerPrices: [1200], startKamas: 5000000 });
    const started = await harness.call({ operation: 'begin_session_budget' });
    assert.equal(started.status, 'budget_started');
    assert.equal(started.sessionBudget.name, 'Session Total Budget');
    assert.equal(started.sessionBudget.startingKamas, 1000000);
    assert.equal(started.sessionBudget.startingRuneInventory['7435'], 365);

    const purchase = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
    assert.equal(purchase.status, 'completed');
    const status = await harness.call({ operation: 'status' });
    assert.equal(status.sessionBudget.spentKamas, 12000);
    assert.equal(status.sessionBudget.purchasedRunes['1557'], 10);
    assert.equal(status.sessionBudget.cashAvailable, 988000);
    assert.equal(status.sessionBudget.ledger[0].type, 'rune_purchase');
});

test('confirmed rune purchases update last-bought prices globally per game server', async () => {
    const serverName = 'fm-global-rune-price-test';
    const storeKey = 'retro_fm_server_last_bought_rune_prices_v1';
    const first = createBuyHarness({ serverName, offerPrices: [1200], fastSettleDelays: true });
    first.persistentCache.delete(storeKey);

    const bought = await first.call({ operation: 'buy_runes', type: 1557, quantity: 1, settleDelayMs: 0 });
    assert.equal(bought.status, 'completed');
    const firstPrice = (await first.call({ operation: 'status' })).serverRunePrices.pricesByTemplateId['1557'];
    assert.equal(firstPrice.unitPriceKamas, 1200);
    assert.equal(firstPrice.quantity, 10);
    assert.equal(firstPrice.source, 'last_confirmed_market_purchase');

    const sameServer = createBuyHarness({ serverName });
    const sharedPrice = (await sameServer.call({ operation: 'status' })).serverRunePrices.pricesByTemplateId['1557'];
    assert.deepEqual(JSON.parse(JSON.stringify(sharedPrice)), JSON.parse(JSON.stringify(firstPrice)));

    const otherServer = createBuyHarness({ serverName: 'another-fm-test-server' });
    assert.equal((await otherServer.call({ operation: 'status' })).serverRunePrices.pricesByTemplateId['1557'], undefined);
});

test('item-up rune cost budget counts confirmed fusions and carries across retries of the same item', async () => {
    const serverName = 'fm-item-up-budget-test';
    const harness = createBuyHarness({
        agentActionsOnly: true,
        serverName,
        beltStats: '7d#12c##0d0+300,7c#22##0d0+34,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,70#6##0d0+6,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7',
        extraRuneStacks: [{ uid: 6100, templateId: 1546, quantity: 10, position: -1, stats: '7c#3##', name: 'Rune Pa Sa', type: 78 }],
        fuseResultCodes: ['EC', 'SC', 'SC'], runeFuseRandomValue: 0, interactiveCellId: 356
    });
    harness.persistentCache.set('retro_fm_server_last_bought_rune_prices_v1', {
        version: 1,
        updatedAt: Date.now(),
        servers: {
            [serverName]: {
                '1546': {
                    templateId: 1546, unitPriceKamas: 2000, totalPriceKamas: 20000, quantity: 10,
                    marketQuantity: 2, listingUid: 1, lastBoughtAt: Date.now(), source: 'last_confirmed_market_purchase'
                }
            }
        }
    });
    const options = {
        templateId: 8856, instanceIndex: 0, effectIds: ['7c'],
        maxItemUpBudgetKamas: 4000, itemBudgetId: 'rasbou-item-uid-3000',
        totalTimeoutMs: 60000, ackTimeoutMs: 1000, settleDelayMs: 0
    };

    const tooLowTarget = await harness.call({ operation: 'run_strategy_for_item', ...options, targetPercentOfMax: 90 });
    assert.equal(tooLowTarget.status, 'invalid_command');
    const negativeItemCap = await harness.call({ operation: 'run_strategy_for_item', ...options, maxItemUpBudgetKamas: -1 });
    assert.equal(negativeItemCap.status, 'invalid_command');

    const started = await harness.call({ operation: 'run_strategy_for_item', ...options });
    assert.equal(started.status, 'strategy_started', JSON.stringify(started));
    assert.equal(started.targetPercentOfMax, 95, '95% is the default target for the agent-facing strategy');
    assert.equal(started.maxItemUpBudgetKamas, 4000);

    let stats;
    const deadline = Date.now() + 12000;
    do {
        await new Promise(resolve => setTimeout(resolve, 10));
        stats = await harness.call({ operation: 'get_stats', stage: 'strategy' });
    } while (stats.strategy.status === 'running' && Date.now() < deadline);
    assert.equal(stats.strategy.result.status, 'item_up_budget_exhausted', JSON.stringify(stats.strategy.result));
    assert.equal(stats.strategy.result.attempts.length, 2);
    assert.equal(stats.strategy.result.itemUpBudget.spentRuneCostKamas, 4000);
    assert.equal(stats.strategy.result.itemUpBudget.currentLastBoughtPriceValuationKamas, 4000);
    assert.equal(stats.strategy.result.itemUpBudget.consumedRuneCounts['1546'], 2);
    assert.equal(stats.strategy.result.attempts.every(attempt => attempt.runeUnitPriceKamas === 2000), true);
    assert.equal(harness.fuseCount, 2);
    const itemBudgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(options.itemBudgetId)}`;
    const fusedItemLedger = harness.persistentCache.get(itemBudgetKey);
    assert.equal(fusedItemLedger.lastTargetUid, harness.currentBeltUid);
    assert.equal(fusedItemLedger.lastTargetFingerprint, itemIdentityFingerprint(8856, harness.currentBeltStats));
    assert.deepEqual(JSON.parse(JSON.stringify(fusedItemLedger.uidHistory.map(entry => entry.uid))), [3000, 3001, 3002]);

    const replacementUid = harness.currentBeltUid;
    const resetAttempt = await harness.call({
        operation: 'run_strategy_for_item', ...options, instanceIndex: 0, itemBudgetId: 'a-new-budget-must-not-reset'
    });
    assert.equal(resetAttempt.status, 'invalid_command');
    assert.match(resetAttempt.reason, /cannot reset its item-up budget/);

    const resumed = await harness.call({
        operation: 'run_strategy_for_item', ...options, instanceIndex: 0, targetPercentOfMax: 99
    });
    assert.equal(resumed.status, 'strategy_started', JSON.stringify(resumed));
    assert.equal(resumed.targetPercentOfMax, 99);
    let resumedStats;
    const resumedDeadline = Date.now() + 5000;
    do {
        await new Promise(resolve => setTimeout(resolve, 10));
        resumedStats = await harness.call({ operation: 'get_stats', stage: 'strategy' });
    } while (resumedStats.strategy.status === 'running' && Date.now() < resumedDeadline);
    assert.equal(resumedStats.strategy.result.status, 'item_up_budget_exhausted');
    assert.equal(resumedStats.strategy.result.initialTargetUid, replacementUid);
    assert.equal(resumedStats.strategy.result.attempts.length, 0);
    assert.equal(resumedStats.strategy.result.itemUpBudget.spentRuneCostKamas, 4000);
    assert.equal(resumedStats.strategy.result.finalPlan.effects.find(effect => effect.effectId === '0x7c').goal, 40);
    assert.equal(harness.fuseCount, 2, 'resuming the same item must not reset the consumed-rune budget');
});

test('FM.runStrategyForItem resumes an item budget on a unique matching fingerprint after UID churn', async () => {
    const serverName = 'fm-standalone-uid-churn-test';
    const itemBudgetId = 'FM_Training-standalone-uid-churn:8856:3000';
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const fingerprint = itemIdentityFingerprint(8856, maxedStats);
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltUid: 4100, beltStats: maxedStats, interactiveCellId: 356
    });
    const budgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(itemBudgetId)}`;
    harness.persistentCache.set(budgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856, itemBudgetId,
        initialUid: 3000, lastTargetUid: 3099, initialFingerprint: fingerprint, lastTargetFingerprint: fingerprint,
        uidHistory: [{ uid: 3000, fingerprint }, { uid: 3099, fingerprint }], identityLockActive: true,
        maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 20000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 20000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-previous-session-run'], updatedAt: Date.now()
    });

    const started = await harness.call({
        operation: 'run_strategy_for_item', templateId: 8856, instanceIndex: 0,
        itemBudgetId, targetPercentOfMax: 95, maxItemUpBudgetKamas: 200000,
        totalTimeoutMs: 60000, interactiveElementId: 200, interactiveCellId: 356
    });
    assert.equal(started.status, 'strategy_started', JSON.stringify(started));
    assert.equal(started.maxItemUpBudgetKamas, 200000);
    let stats;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 20));
        stats = await harness.call({ operation: 'get_stats', stage: 'strategy' });
    } while (stats.strategy.status === 'running' && Date.now() < deadline);

    assert.equal(stats.strategy.result.status, 'target_reached', JSON.stringify(stats.strategy.result));
    assert.equal(stats.strategy.result.initialTargetUid, 4100);
    assert.equal(stats.strategy.result.itemUpBudget.spentRuneCostKamas, 20000);
    assert.equal(stats.strategy.result.itemUpBudget.maxItemUpBudgetKamas, 200000);
    const resumedLedger = harness.persistentCache.get(budgetKey);
    assert.equal(resumedLedger.lastTargetUid, 4100);
    assert.equal(resumedLedger.lastTargetFingerprint, fingerprint);
    assert.equal(resumedLedger.maxItemUpBudgetKamas, 200000);
    assert.deepEqual(JSON.parse(JSON.stringify(resumedLedger.runIds)), [
        'retro-fm-previous-session-run', stats.strategy.result.runId
    ]);
    assert.equal(harness.fuseCount, 0);
});

test('FM.runTrainingForItems runs a sorted batch end-to-end and archives readable before/after fusion snapshots', async () => {
    const highBeltUid = 4000;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const lowerBeltStats = '7d#11a##0d0+282,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const priorSessionBudget = {
        version: 1, name: 'Session Total Budget', active: true, startedAt: Date.now() - 10000,
        startingKamas: 100000, maxBudgetKamas: 1000000, observedStartingKamas: 9230169,
        spentKamas: 95000, startingRuneInventory: {}, purchasedRunes: {}, consumedRunes: {}, ledger: []
    };
    const harness = createBuyHarness({
        agentActionsOnly: true,
        serverName: 'fm-training-batch-test',
        beltStats: lowerBeltStats,
        extraBeltItems: [{ uid: highBeltUid, templateId: 8856, quantity: 1, position: -1, stats: maxedStats, name: 'Ceinture Rasboulaire du Rasboul', type: 10 }],
        extraRuneStacks: [
            ...trainingPrepRuneStacks(),
            { uid: 7001, templateId: 1523, quantity: 40, position: -1, stats: '7d#3##', name: 'Rune Vi', type: 78 },
            { uid: 7002, templateId: 1548, quantity: 2, position: -1, stats: '7d#a##', name: 'Rune Pa Vi', type: 78 }
        ],
        initialCache: new Map([['retro_fm_session_budget_v1', priorSessionBudget]]),
        fuseResultCodes: ['SC'], runeFuseRandomValue: 0, interactiveCellId: 356
    });

    const started = await harness.call({
        operation: 'run_training_for_items',
        templateId: 8856,
        itemCount: 2,
        sortByEffectId: 'vitality',
        targetPercentOfMax: 95,
        maxItemUpBudgetKamas: 200000,
        totalTimeoutMs: 60000,
        trainingSessionId: 'FM_Training-batch-snapshot-test'
    });
    assert.equal(started.status, 'training_started', JSON.stringify(started));
    assert.equal(started.maxItemUpBudgetKamas, 200000);
    assert.equal(started.sessionTotalBudgetKamas, 400000);
    assert.equal(started.sessionBudget.startingKamas, 400000,
        'a new batch replaces prior cash state with item-up ceiling times selected item count');
    assert.equal(started.sessionBudget.spentKamas, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(started.items.map(item => item.uid))), [3000, highBeltUid]);

    let stats;
    const deadline = Date.now() + 60000;
    do {
        await new Promise(resolve => setTimeout(resolve, 20));
        stats = await harness.call({ operation: 'get_stats', stage: 'training', includeTrainingData: true });
    } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);
    assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
    assert.equal(stats.trainingBatch.results[0].itemUpBudget.maxItemUpBudgetKamas, 200000);
    assert.equal(stats.trainingBatch.preparation.status, 'already_stocked');
    assert.equal(stats.trainingBatch.preparation.request.itemCount, 1,
        'the batch prepares once for the unfinished item count instead of issuing per-item stock-ups');
    assert.equal(harness.sent.includes('DC-6'), false, 'a sufficient carried stock avoids a redundant bank trip');
    assert.equal(harness.sent.includes('ER11|-1'), false, 'a sufficient carried stock avoids redundant market trips');
    assert.deepEqual(JSON.parse(JSON.stringify(stats.trainingBatch.results.map(result => [result.initialUid, result.status, result.attemptCount]))), [
        [3000, 'target_reached', 1], [highBeltUid, 'target_reached', 0]
    ]);
    assert.equal(stats.trainingBatch.archives.length, 2);
    assert.equal(stats.trainingBatch.archives.some(archive => archive.stats.trainingBatch.archives !== undefined), false,
        'per-run snapshots must not recursively embed earlier batch archives');
    const firstRun = stats.trainingBatch.archives[0].stats.strategy.result;
    assert.deepEqual(JSON.parse(JSON.stringify(firstRun.attempts[0].statValuesBefore)), {
        vitality: 282, wisdom: 40, agility: 60, criticalHits: 6, damageAugmentationPercent: 15,
        range: 1, prospecting: 15, earthResistancePercent: 10, waterResistancePercent: 10, damage: 7
    });
    assert.deepEqual(JSON.parse(JSON.stringify(firstRun.attempts[0].statValuesAfter)), {
        vitality: 292, wisdom: 40, agility: 60, criticalHits: 6, damageAugmentationPercent: 15,
        range: 1, prospecting: 15, earthResistancePercent: 10, waterResistancePercent: 10, damage: 7
    });
    assert.equal(stats.trainingBatch.results[0].itemBudgetId, started.items[0].itemBudgetId);
    assert.equal(harness.fuseCount, 1);
});

test('FM.runTrainingForItems continues the batch after a nonfatal item-up budget stop', async () => {
    const highBeltUid = 4000;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const lowerBeltStats = '7d#11a##0d0+282,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({
        agentActionsOnly: true,
        serverName: 'fm-training-nonfatal-stop-test',
        beltStats: lowerBeltStats,
        extraBeltItems: [{ uid: highBeltUid, templateId: 8856, quantity: 1, position: -1, stats: maxedStats, name: 'Ceinture Rasboulaire du Rasboul', type: 10 }],
        fuseResultCodes: ['SC'], runeFuseRandomValue: 0, interactiveCellId: 356
    });
    const started = await harness.call({
        operation: 'run_training_for_items', templateId: 8856, itemCount: 2,
        sortByEffectId: 'vitality', targetPercentOfMax: 95,
        maxItemUpBudgetKamas: 0, totalTimeoutMs: 60000,
        trainingSessionId: 'FM_Training-batch-nonfatal-stop-test'
    });
    assert.equal(started.status, 'training_started', JSON.stringify(started));

    let stats;
    const deadline = Date.now() + 60000;
    do {
        await new Promise(resolve => setTimeout(resolve, 20));
        stats = await harness.call({ operation: 'get_stats', stage: 'training' });
    } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);

    assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
    assert.deepEqual(JSON.parse(JSON.stringify(stats.trainingBatch.results.map(result => [result.initialUid, result.status]))), [
        [3000, 'item_up_budget_exhausted'], [highBeltUid, 'target_reached']
    ]);
    assert.equal(harness.fuseCount, 0);
});

test('completed FM batches release legacy item-budget locks while preserving old ledgers and archives', async () => {
    const serverName = 'fm-training-budget-release-legacy-compat-test';
    const oldBudgetId = 'FM_Training-legacy-completed:8856:2999';
    const oldBudgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(oldBudgetId)}`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({ agentActionsOnly: true, serverName, beltStats: maxedStats, fastSettleDelays: true, interactiveCellId: 356 });
    harness.persistentCache.set(oldBudgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856,
        itemBudgetId: oldBudgetId, initialUid: 2999, lastTargetUid: 3000,
        maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 48000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 48000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-old-completed-run'],
        lastRunStatus: 'item_up_budget_exhausted', updatedAt: Date.now()
    });

    async function runBatch(trainingSessionId) {
        const started = await harness.call({
            operation: 'run_training_for_items', templateId: 8856, itemUids: [3000], itemCount: 1,
            targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, totalTimeoutMs: 60000,
            trainingSessionId
        });
        assert.equal(started.status, 'training_started', JSON.stringify(started));
        let stats;
        const deadline = Date.now() + 30000;
        do {
            await new Promise(resolve => setTimeout(resolve, 20));
            stats = await harness.call({ operation: 'get_stats', stage: 'training' });
        } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);
        assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
        assert.equal(stats.trainingBatch.results[0].status, 'target_reached');
        assert.equal(stats.trainingBatch.archives.length, 1);
        assert.equal(stats.trainingBatch.archives[0].stats.strategy.result.status, 'target_reached');
        return { started, stats };
    }

    const first = await runBatch('FM_Training-budget-release-first');
    const oldLedgerAfterFirst = harness.persistentCache.get(oldBudgetKey);
    assert.equal(oldLedgerAfterFirst.identityLockActive, false);
    assert.equal(oldLedgerAfterFirst.spentRuneCostKamas, 48000, 'releasing a binding must retain historical cost data');
    assert.deepEqual(oldLedgerAfterFirst.consumedRuneCounts, { '1548': 2 });
    assert.equal(harness.persistentCache.has(oldBudgetKey), true, 'the old budget ledger must not be deleted');
    const firstBudgetId = first.started.items[0].itemBudgetId;
    const firstLedgerKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(firstBudgetId)}`;
    const firstLedger = harness.persistentCache.get(firstLedgerKey);
    assert.ok(firstLedger);
    assert.equal(firstLedger.identityLockActive, false);
    const firstBatchHistoryKey = `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent('FM_Training-budget-release-first')}`;
    const firstBatchHistory = harness.persistentCache.get(firstBatchHistoryKey);
    assert.equal(firstBatchHistory.status, 'completed');
    assert.ok(firstBatchHistory.budgetLocksReleasedAt);

    const second = await runBatch('FM_Training-budget-release-second');
    assert.notEqual(second.started.items[0].itemBudgetId, firstBudgetId);
    const secondLedgerKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(second.started.items[0].itemBudgetId)}`;
    assert.equal(harness.persistentCache.get(secondLedgerKey).identityLockActive, false);
    assert.equal(harness.fuseCount, 0);
});

test('completed FM batches release item-budget identity locks without deleting budget history', async () => {
    const serverName = 'fm-training-budget-release-test';
    const oldBudgetId = 'FM_Training-legacy-completed:8856:3000';
    const oldBudgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(oldBudgetId)}`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltStats: maxedStats,
        interactiveCellId: 356, fastSettleDelays: true
    });
    harness.persistentCache.set(oldBudgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856,
        itemBudgetId: oldBudgetId, initialUid: 3000, lastTargetUid: 3000,
        maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 48000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 48000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-old-completed-run'],
        lastRunStatus: 'item_up_budget_exhausted', updatedAt: Date.now()
    });

    async function runMaxedItemBatch(trainingSessionId) {
        const started = await harness.call({
            operation: 'run_training_for_items', templateId: 8856, itemUids: [3000], itemCount: 1,
            targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, totalTimeoutMs: 60000,
            trainingSessionId
        });
        assert.equal(started.status, 'training_started', JSON.stringify(started));
        let stats;
        const deadline = Date.now() + 30000;
        do {
            await new Promise(resolve => setTimeout(resolve, 20));
            stats = await harness.call({ operation: 'get_stats', stage: 'training' });
        } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);
        assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
        assert.equal(stats.trainingBatch.results[0].status, 'target_reached');
        return { started, stats };
    }

    const first = await runMaxedItemBatch('FM_Training-budget-release-first');
    const releasedLegacyLedger = harness.persistentCache.get(oldBudgetKey);
    assert.equal(releasedLegacyLedger.identityLockActive, false);
    assert.equal(releasedLegacyLedger.identityLockReleasedByBatchId, first.started.batchId);
    assert.equal(releasedLegacyLedger.spentRuneCostKamas, 48000);
    assert.deepEqual(releasedLegacyLedger.consumedRuneCounts, { '1548': 2 });
    assert.equal(harness.persistentCache.has(oldBudgetKey), true, 'release must preserve the old ledger');

    const firstBudgetId = first.started.items[0].itemBudgetId;
    const firstLedgerKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(firstBudgetId)}`;
    assert.equal(harness.persistentCache.get(firstLedgerKey).identityLockActive, false);
    const firstBatchHistoryKey = `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(first.started.batchId)}`;
    const firstBatchHistory = harness.persistentCache.get(firstBatchHistoryKey);
    assert.equal(firstBatchHistory.status, 'completed');
    assert.ok(firstBatchHistory.budgetLocksReleasedAt);
    assert.equal(firstBatchHistory.results[0].status, 'target_reached');

    const second = await runMaxedItemBatch('FM_Training-budget-release-second');
    assert.notEqual(second.started.items[0].itemBudgetId, firstBudgetId);
    const secondLedgerKey = `retro_fm_item_up_budget_v1:fm-training-budget-release-test:character-unknown:8856:${encodeURIComponent(second.started.items[0].itemBudgetId)}`;
    assert.equal(harness.persistentCache.get(secondLedgerKey).identityLockActive, false);
    assert.equal(harness.fuseCount, 0);
});

test('FM.runTrainingForItems resumes a changed physical UID by its persisted logical-item fingerprint', async () => {
    const serverName = 'fm-training-resume-uid-churn-test';
    const batchId = 'FM_Training-interrupted-resume-test';
    const itemBudgetId = `${batchId}:8856:3000`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltUid: 3100, beltStats: maxedStats,
        interactiveCellId: 356, fastSettleDelays: true
    });
    const budgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(itemBudgetId)}`;
    harness.persistentCache.set(budgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856,
        itemBudgetId, initialUid: 3000, lastTargetUid: 3099,
        initialFingerprint: itemIdentityFingerprint(8856, maxedStats),
        lastTargetFingerprint: itemIdentityFingerprint(8856, maxedStats),
        uidHistory: [{ uid: 3000, fingerprint: itemIdentityFingerprint(8856, maxedStats) }, { uid: 3099, fingerprint: itemIdentityFingerprint(8856, maxedStats) }],
        identityLockActive: true, maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 20000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 20000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-interrupted-run'],
        updatedAt: Date.now()
    });
    harness.persistentCache.set(
        `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(batchId)}`,
        {
            version: 1, status: 'running', batchId, trainingSessionId: batchId,
            templateId: 8856, targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000,
            patternScope: 'profession', sortEffectId: '0x7d', sortDirection: 'asc',
            startedAt: Date.now() - 10000, updatedAt: Date.now() - 1000, finishedAt: null,
            currentPosition: 1, currentItemUid: 3000, resumeCount: 0,
            strategyOptions: { interactiveElementId: 356, interactiveCellId: 356 },
            sessionBudget: {
                version: 1, name: 'Session Total Budget', active: true, startedAt: Date.now() - 10000,
                startingKamas: 1000000, maxBudgetKamas: 1000000, observedStartingKamas: 9230169,
                spentKamas: 0, startingRuneInventory: {}, purchasedRunes: {}, consumedRunes: {}, ledger: [],
                maxRuneUnitPrice: 10000,
                maxMarketTotalPriceByUnits: { 1: 10000, 10: 50000, 100: 400000 }
            },
            selectedItems: [{
                uid: 3000, templateId: 8856, startingStats: maxedStats, sortValue: 300,
                itemBudgetId, status: 'running', runId: 'retro-fm-interrupted-run', finalUid: 3100, archiveKey: null,
                currentTargetUid: 3099, initialFingerprint: itemIdentityFingerprint(8856, maxedStats),
                currentTargetFingerprint: itemIdentityFingerprint(8856, maxedStats)
            }],
            results: [], fatalError: null, releasedLegacyItemBudgetIds: [], budgetLocksReleasedAt: null,
            releasedItemBudgetIds: []
        }
    );

    const resumed = await harness.call({
        operation: 'run_training_for_items', templateId: 8856, itemCount: 1,
        targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000,
        trainingSessionId: batchId, patternScope: 'profession'
    });
    assert.equal(resumed.status, 'training_started', JSON.stringify(resumed));
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.batchId, batchId);
    assert.equal(resumed.items[0].uid, 3100);
    assert.equal(resumed.items[0].initialUid, 3000);
    assert.equal(resumed.items[0].identityFingerprintMatched, true);

    let stats;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 20));
        stats = await harness.call({ operation: 'get_stats', stage: 'training', includeTrainingData: true });
    } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);

    assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
    assert.equal(stats.trainingBatch.results.length, 1);
    assert.equal(stats.trainingBatch.results[0].initialUid, 3000);
    assert.equal(stats.trainingBatch.results[0].finalUid, 3100);
    assert.equal(stats.trainingBatch.results[0].status, 'target_reached');
    assert.equal(stats.trainingBatch.selectedItems[0].currentTargetUid, 3100);
    const resumedLedger = harness.persistentCache.get(budgetKey);
    assert.deepEqual(resumedLedger.runIds, ['retro-fm-interrupted-run', stats.trainingBatch.results[0].runId]);
    assert.equal(resumedLedger.spentRuneCostKamas, 20000);
    assert.equal(resumedLedger.lastTargetUid, 3100);
    assert.deepEqual(JSON.parse(JSON.stringify(resumedLedger.uidHistory.map(entry => entry.uid))), [3000, 3099, 3100]);
    assert.equal(resumedLedger.identityLockActive, false);
    assert.equal(harness.fuseCount, 0);
    const resumedHistory = harness.persistentCache.get(
        `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(batchId)}`
    );
    assert.equal(resumedHistory.totalTimeoutMs, 600000,
        'a legacy manifest without its timeout safely resumes with the default and persists it going forward');
});

test('FM.runTrainingForItems resumes an interrupted batch on its persisted replacement UID and budget', async () => {
    const serverName = 'fm-training-resume-direct-uid-test';
    const batchId = 'FM_Training-interrupted-resume-direct-uid-test';
    const itemBudgetId = `${batchId}:8856:3000`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltUid: 3100, beltStats: maxedStats,
        interactiveCellId: 356, fastSettleDelays: true
    });
    const budgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(itemBudgetId)}`;
    const now = Date.now();
    harness.persistentCache.set(budgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856,
        itemBudgetId, initialUid: 3000, lastTargetUid: 3100, identityLockActive: true,
        maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 20000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 20000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-interrupted-run'],
        updatedAt: now
    });
    harness.persistentCache.set(
        `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(batchId)}`,
        {
            version: 1, status: 'running', batchId, trainingSessionId: batchId,
            templateId: 8856, targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000,
            patternScope: 'profession', totalTimeoutMs: 60000, sortEffectId: '0x7d', sortDirection: 'asc',
            startedAt: now - 10000, updatedAt: now - 1000, finishedAt: null,
            currentPosition: 1, currentItemUid: 3000, resumeCount: 0,
            strategyOptions: { interactiveElementId: 356, interactiveCellId: 356 },
            sessionBudget: {
                version: 1, name: 'Session Total Budget', active: true, startedAt: now - 10000,
                startingKamas: 1000000, maxBudgetKamas: 1000000, observedStartingKamas: 9230169,
                spentKamas: 0, startingRuneInventory: {}, purchasedRunes: {}, consumedRunes: {}, ledger: [],
                maxRuneUnitPrice: 10000,
                maxMarketTotalPriceByUnits: { 1: 10000, 10: 50000, 100: 400000 }
            },
            selectedItems: [{
                uid: 3000, templateId: 8856, startingStats: maxedStats, sortValue: 300,
                itemBudgetId, status: 'running', runId: 'retro-fm-interrupted-run', finalUid: 3100,
                archiveKey: null, currentTargetUid: 3100
            }],
            results: [], fatalError: null, releasedLegacyItemBudgetIds: [], budgetLocksReleasedAt: null,
            releasedItemBudgetIds: []
        }
    );

    const resumed = await harness.call({
        operation: 'run_training_for_items', templateId: 8856, itemCount: 1,
        targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, totalTimeoutMs: 60000,
        trainingSessionId: batchId, patternScope: 'profession'
    });
    assert.equal(resumed.status, 'training_started', JSON.stringify(resumed));
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.batchId, batchId);

    let stats;
    const deadline = Date.now() + 30000;
    do {
        await new Promise(resolve => setTimeout(resolve, 20));
        stats = await harness.call({ operation: 'get_stats', stage: 'training', includeTrainingData: true });
    } while (stats.trainingBatch.status === 'running' && Date.now() < deadline);

    assert.equal(stats.trainingBatch.status, 'completed', JSON.stringify(stats.trainingBatch));
    assert.equal(stats.trainingBatch.results.length, 1);
    assert.equal(stats.trainingBatch.results[0].initialUid, 3000);
    assert.equal(stats.trainingBatch.results[0].finalUid, 3100);
    assert.equal(stats.trainingBatch.results[0].status, 'target_reached');
    const resumedLedger = harness.persistentCache.get(budgetKey);
    assert.deepEqual(resumedLedger.runIds, ['retro-fm-interrupted-run', stats.trainingBatch.results[0].runId]);
    assert.equal(resumedLedger.spentRuneCostKamas, 20000);
    assert.equal(resumedLedger.identityLockActive, false);
    assert.equal(harness.fuseCount, 0);
});

test('FM.runTrainingForItems refuses ambiguous duplicate item fingerprints during resume', async () => {
    const serverName = 'fm-training-resume-ambiguous-test';
    const batchId = 'FM_Training-interrupted-ambiguous-test';
    const itemBudgetId = `${batchId}:8856:3000`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const fingerprint = itemIdentityFingerprint(8856, maxedStats);
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltUid: 3100, beltStats: maxedStats,
        extraBeltItems: [{ uid: 3101, templateId: 8856, quantity: 1, position: -1, stats: maxedStats, name: 'Ceinture Rasboulaire du Rasboul', type: 10 }],
        interactiveCellId: 356, fastSettleDelays: true
    });
    const budgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(itemBudgetId)}`;
    harness.persistentCache.set(budgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856, itemBudgetId,
        initialUid: 3000, lastTargetUid: 3099, initialFingerprint: fingerprint,
        lastTargetFingerprint: fingerprint, uidHistory: [{ uid: 3099, fingerprint }],
        identityLockActive: true, maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 20000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 20000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-interrupted-run'], updatedAt: Date.now()
    });
    harness.persistentCache.set(
        `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(batchId)}`,
        {
            version: 1, status: 'running', batchId, trainingSessionId: batchId, templateId: 8856,
            targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, patternScope: 'profession',
            totalTimeoutMs: 60000, startedAt: Date.now() - 10000, updatedAt: Date.now() - 1000,
            currentPosition: 1, currentItemUid: 3000, resumeCount: 0,
            sessionBudget: {
                version: 1, name: 'Session Total Budget', active: true, startedAt: Date.now() - 10000,
                startingKamas: 1000000, maxBudgetKamas: 1000000, observedStartingKamas: 9230169,
                spentKamas: 0, startingRuneInventory: {}, purchasedRunes: {}, consumedRunes: {}, ledger: [],
                maxRuneUnitPrice: 10000, maxMarketTotalPriceByUnits: { 1: 10000, 10: 50000, 100: 400000 }
            },
            selectedItems: [{
                uid: 3000, templateId: 8856, startingStats: maxedStats, initialFingerprint: fingerprint,
                currentTargetUid: 3099, currentTargetFingerprint: fingerprint, itemBudgetId,
                status: 'running', runId: 'retro-fm-interrupted-run', finalUid: null, archiveKey: null
            }],
            results: [], fatalError: null
        }
    );

    const resumed = await harness.call({
        operation: 'run_training_for_items', templateId: 8856, itemCount: 1,
        targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, totalTimeoutMs: 60000,
        trainingSessionId: batchId, patternScope: 'profession'
    });

    assert.equal(resumed.status, 'fatal_error', JSON.stringify(resumed));
    assert.equal(resumed.identityReconciliation.status, 'ambiguous');
    assert.deepEqual(JSON.parse(JSON.stringify(resumed.identityReconciliation.candidateUids)), [3100, 3101]);
    assert.equal(harness.sent.length, 0, 'no game action is sent when two current items share the saved identity fingerprint');
    assert.equal(harness.persistentCache.get(budgetKey).identityLockActive, false);
});

test('FM.runTrainingForItems stops a progressed legacy resume when the UID changed and no fingerprint was saved', async () => {
    const serverName = 'fm-training-resume-legacy-identity-test';
    const batchId = 'FM_Training-interrupted-legacy-identity-test';
    const itemBudgetId = `${batchId}:8856:3000`;
    const maxedStats = '7d#12c##0d0+300,7c#28##0d0+40,77#3c##0d0+60,73#6##0d0+6,8a#f##0d0+15,75#1##0d0+1,b0#f##0d0+15,d2#a##0d0+10,d3#a##0d0+10,79#7##0d0+7';
    const harness = createBuyHarness({
        agentActionsOnly: true, serverName, beltUid: 3100, beltStats: maxedStats,
        interactiveCellId: 356, fastSettleDelays: true
    });
    const budgetKey = `retro_fm_item_up_budget_v1:${serverName}:character-unknown:8856:${encodeURIComponent(itemBudgetId)}`;
    harness.persistentCache.set(budgetKey, {
        version: 1, server: serverName, characterId: null, templateId: 8856, itemBudgetId,
        initialUid: 3000, lastTargetUid: 3099, identityLockActive: true,
        maxItemUpBudgetKamas: 120000, spentRuneCostKamas: 20000,
        consumedRuneCounts: { '1548': 2 }, runeCostKamasByTemplateId: { '1548': 20000 },
        priceSources: { '1548': 'server_last_bought' }, runIds: ['retro-fm-legacy-interrupted-run'], updatedAt: Date.now()
    });
    harness.persistentCache.set(
        `retro_fm_training_batch_history_v1:${serverName}:character-unknown:${encodeURIComponent(batchId)}`,
        {
            version: 1, status: 'running', batchId, trainingSessionId: batchId, templateId: 8856,
            targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, patternScope: 'profession',
            totalTimeoutMs: 60000, startedAt: Date.now() - 10000, updatedAt: Date.now() - 1000,
            currentPosition: 1, currentItemUid: 3000, resumeCount: 0,
            sessionBudget: {
                version: 1, name: 'Session Total Budget', active: true, startedAt: Date.now() - 10000,
                startingKamas: 1000000, maxBudgetKamas: 1000000, observedStartingKamas: 9230169,
                spentKamas: 0, startingRuneInventory: {}, purchasedRunes: {}, consumedRunes: {}, ledger: [],
                maxRuneUnitPrice: 10000, maxMarketTotalPriceByUnits: { 1: 10000, 10: 50000, 100: 400000 }
            },
            selectedItems: [{
                uid: 3000, templateId: 8856, startingStats: maxedStats,
                itemBudgetId, status: 'running', runId: 'retro-fm-legacy-interrupted-run',
                currentTargetUid: 3099
            }],
            results: [], fatalError: null
        }
    );

    const resumed = await harness.call({
        operation: 'run_training_for_items', templateId: 8856, itemCount: 1,
        targetPercentOfMax: 95, maxItemUpBudgetKamas: 120000, totalTimeoutMs: 60000,
        trainingSessionId: batchId, patternScope: 'profession'
    });

    assert.equal(resumed.status, 'fatal_error', JSON.stringify(resumed));
    assert.equal(resumed.identityReconciliation.status, 'missing');
    assert.equal(resumed.identityReconciliation.expectedUid, 3099);
    assert.match(resumed.reason, /could not be safely mapped|does not uniquely match/i);
    assert.equal(harness.sent.length, 0, 'no writes are sent when legacy progressed identity cannot be proven');
    assert.equal(harness.persistentCache.get(budgetKey).identityLockActive, false);
});

test('Session Total Budget refuses a market purchase when its cash allocation cannot cover the unit', async () => {
    const harness = createBuyHarness({ offerPrices: [1200] });
    const started = await harness.call({ operation: 'begin_session_budget', budgetKamas: 0 });
    assert.equal(started.status, 'budget_started');

    const result = await harness.call({ operation: 'buy_runes', type: 1557, quantity: 1 });
    assert.equal(result.status, 'budget_exhausted');
    assert.equal(result.cashAvailable, 0);
    assert.equal(harness.purchaseCount, 0);
    assert.equal(harness.kamas, 9230169);
    assert.equal(harness.sent.some(wire => wire.startsWith('EHB')), false);
});

test('FM.plan reads the Rasboulaire live damage alias and treats other absent template effects as zero', async () => {
    const harness = createBuyHarness();
    const selected = await harness.call({ operation: 'set_target', templateId: 8856, instanceIndex: 0 });
    assert.equal(selected.status, 'target_set');
    const response = await harness.call({ operation: 'plan' });
    const effects = response.plan.effects;
    const range = effects.find(effect => effect.effectId === '0x75');
    const damage = effects.find(effect => effect.effectId === '0x79');
    const prospecting = effects.find(effect => effect.effectId === '0xb0');
    assert.equal(range.current, 0);
    assert.equal(range.nextRune.templateId, 7438);
    assert.equal(damage.current, 6);
    assert.equal(damage.sourceEffectId, '0x70');
    assert.equal(damage.nextRune.templateId, 7435);
    assert.equal(prospecting.current, 0);
    assert.equal(prospecting.nextRune.templateId, 10662);
    assert.equal(response.plan.unresolvedEffectIds.length, 0);
});

test('FM.GetTargetWorkCell selects a reachable cell outside a 1x2 art-table footprint', async () => {
    const harness = createBuyHarness({ startMapId: 8731, startCell: 201, tableFootprintCell: 201 });
    harness.emitClient('GA500200;164');
    harness.emitServer('ECK3|3;164');

    const result = await harness.call({ operation: 'get_target_work_cell', type: 'belt' });
    assert.equal(result.status, 'work_cell_selected', JSON.stringify(result));
    assert.equal(result.itemType, 10);
    assert.equal(result.interactiveElementId, 200);
    assert.equal(result.interactiveCellId, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(result.footprintCellIds)), [200, 201]);
    assert.ok(!result.footprintCellIds.includes(result.cellId));
    assert.equal(harness.moves.length, 0, 'work-cell planning is read-only');
});

test('FM.GetTargetWorkCell rejects a requested type without a matching observed smithmagic tool', async () => {
    const harness = createBuyHarness({ startMapId: 8731, startCell: 200 });
    harness.emitClient('GA500200;164');
    harness.emitServer('ECK3|3;164');

    const result = await harness.call({ operation: 'get_target_work_cell', type: 'ring' });
    assert.equal(result.status, 'needs_tool_observation');
    assert.deepEqual(harness.moves, []);
});

test('FM.GetTargetWorkCell reuses the confirmed map-scoped belt tool after controller restart', async () => {
    const harness = createBuyHarness({
        startMapId: 8731, startCell: 381, interactiveCellId: 356, tableFootprintCell: 370
    });

    const result = await harness.call({ operation: 'get_target_work_cell', type: 'belt' });
    assert.equal(result.status, 'work_cell_selected', JSON.stringify(result));
    assert.equal(result.mapId, 8731);
    assert.equal(result.interactiveElementId, 356);
    assert.equal(result.interactiveCellId, 356);
    assert.equal(result.cellId, 384);
    assert.deepEqual(JSON.parse(JSON.stringify(result.footprintCellIds)), [356, 370]);
    const difference = Math.abs(result.cellId - result.interactiveCellId);
    assert.ok(difference === 1 || difference % 14 === 0, 'selected tool cell must not be diagonal from the interactive anchor');
    assert.deepEqual(harness.sent, []);
});
