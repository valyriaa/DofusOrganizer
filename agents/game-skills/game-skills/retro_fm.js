'use strict';

// Dofus Retro Smithmagic helper. This file runs in the game VM, not Node.
// Every write is gated by the active Retro mapping's structured-send allowlist
// and exact command specification; no raw packet sender is used.
// Because VM Cache is script-scoped, launch source should be prefixed with a
// RETRO_FM_BOOTSTRAP literal from a fresh read_world_state. That snapshot is
// consumed only in memory and is never copied into persistent Cache.
(() => {
    const GAME_ID = 101;
    const EXAMPLE_BELT_TEMPLATE_ID = 8856;
    const EXAMPLE_BELT_NAME = 'Ceinture Rasboulaire du Rasboul';
    const EXAMPLE_BELT_TYPE = 10;
    const EXAMPLE_BELT_STATS_TEMPLATE = '7d#fb#12c#0#1d50+250,7c#1f#28#0#1d10+30,77#29#3c#0#1d20+40,73#4#6#0#1d3+3,8a#b#f#0#1d5+10,75#1#0#0#0d0+1,b0#b#f#0#1d5+10,d3#6#a#0#1d5+5,d2#6#a#0#1d5+5,79#5#7#0#1d3+4';
    const RUNE_MARKET_ITEM_TYPE = 78;
    const MAX_BUY_RUNES_PER_RUN = 20;
    const MAX_RUNE_UNIT_PRICE = 400000;
    const RUNE_FUSE_DELAY_MIN_MS = 500;
    const RUNE_FUSE_DELAY_MAX_MS = 3000;
    const MARKET_UNIT_PRICE_CAPS = Object.freeze({ 1557: MAX_RUNE_UNIT_PRICE });
    const EXPLORE_BUDGET_CACHE_KEY = 'retro_fm_explore_budget_v1';
    // These are inventory item.type IDs only; they are not map interactive types.
    const MAPPED_ITEMS_TYPES = Object.freeze({
        1: 'Amulet', 9: 'Ring', 11: 'Boots', 82: 'Shield', 17: 'Cloak', 10: 'Belt', 16: 'Hat',
        23: 'Dofus', 219: 'Emblem of Mastery', 81: 'Backpack', 151: 'Trophy',
        2: 'Weapons (Bow)', 3: 'Weapons (Wand)', 4: 'Weapons (Stick)', 5: 'Weapons (Dagger)',
        6: 'Weapons (Sword)', 7: 'Weapons (Hammer)', 8: 'Weapons (Shovel)', 19: 'Weapons (Ax)',
        20: 'Weapons (Tool)', 21: 'Weapons (Pickaxe)', 22: 'Weapons (Fake)', 102: 'Weapons (Crossbow)',
        114: 'Weapons (Magic Weapon)', 42: 'Treat', 94: 'Usable object', 33: 'Bread',
        13: 'XP Scroll/Parchment', 88: 'Magic stone', 12: 'Potion', 43: 'Spell Forget Potion', 76: 'Parchment'
    });
    const RESULT_CODES = ['EC', 'SN', 'SC'];
    const ROUTE_PREFIXES = {
        open_belt: 'GA',
        put_item: 'EMO',
        put_rune: 'EMO',
        remove_item: 'EMO',
        fuse_once: 'EK',
        close: 'EV',
        open_market: 'ER1',
        market_type_list: 'EHT',
        market_items_list: 'EHl',
        market_average_price: 'EHP',
        buy_rune: 'EHB'
    };
    // Names below are supported by Retro item-catalog rune templates.
    // Effect 0x70 is out of scope and is never aliased to catalog damage 0x79.
    const VERIFIED_EFFECTS = {
        '7d': { name: 'vitality', runes: [{ templateId: 1523, name: 'Rune Vi', value: 3 }, { templateId: 1548, name: 'Rune Pa Vi', value: 10 }, { templateId: 1554, name: 'Rune Ra Vi', value: 30 }] },
        '7c': { name: 'wisdom', runes: [{ templateId: 1546, name: 'Rune Pa Sa', value: 3 }] },
        '77': { name: 'agility', runes: [{ templateId: 1524, name: 'Rune Age', value: 1 }, { templateId: 1549, name: 'Rune Pa Age', value: 3 }, { templateId: 1555, name: 'Rune Ra Age', value: 10 }] },
        '73': { name: 'criticalHits', runes: [{ templateId: 7433, name: 'Rune Cri', value: 1 }] },
        '8a': { name: 'damageAugmentationPercent', runes: [{ templateId: 7436, name: 'Rune Do Per', value: 1 }] },
        '75': { name: 'range', runes: [{ templateId: 7438, name: 'Rune Po', value: 1 }] },
        '79': { name: 'damage', runes: [{ templateId: 7435, name: 'Rune Do', value: 1 }] },
        'b0': { name: 'prospecting', runes: [{ templateId: 7451, name: 'Rune Prospe', value: 1 }] },
        'd2': { name: 'earthResistancePercent', runes: [{ templateId: 7459, name: 'Rune Ré Per Terre', value: 1 }] },
        'd3': { name: 'waterResistancePercent', runes: [{ templateId: 7560, name: 'Rune Ré Per Eau', value: 1 }] }
    };
    const RUNE_CATALOG = {
        1523: { name: 'Rune Vi', effectId: '7d', value: 3 },
        1524: { name: 'Rune Age', effectId: '77', value: 1 },
        1548: { name: 'Rune Pa Vi', effectId: '7d', value: 10 },
        1549: { name: 'Rune Pa Age', effectId: '77', value: 3 },
        1554: { name: 'Rune Ra Vi', effectId: '7d', value: 30 },
        1555: { name: 'Rune Ra Age', effectId: '77', value: 10 },
        1546: { name: 'Rune Pa Sa', effectId: '7c', value: 3 },
        7433: { name: 'Rune Cri', effectId: '73', value: 1 },
        1557: { name: 'Rune Ga Pa', effectId: '6f', value: 1 },
        7435: { name: 'Rune Do', effectId: '79', value: 1 },
        7436: { name: 'Rune Do Per', effectId: '8a', value: 1 },
        7438: { name: 'Rune Po', effectId: '75', value: 1 },
        7451: { name: 'Rune Prospe', effectId: 'b0', value: 1 },
        7459: { name: 'Rune Ré Per Terre', effectId: 'd2', value: 1 },
        7560: { name: 'Rune Ré Per Eau', effectId: 'd3', value: 1 }
    };
    const UNRESOLVED_RUNE_TEMPLATES = {};
    const ROUTES = {
        inventory: ['Items.onAdd', 'Items.onChange', 'Items.onRemove', 'Items.onQuantity', 'Items.onMovement'],
        openAck: 'Exchange.onCreate',
        moveAck: 'Exchange.onLocalMovement',
        fuseAck: 'Exchange.onReady',
        fuseResult: 'Exchange.onCraft',
        closeAck: 'Exchange.onLeave',
        marketTypeList: 'Exchange.onBigStoreTypeItemsList',
        marketItemsList: 'Exchange.onBigStoreItemsList',
        marketAveragePrice: 'Exchange.onItemMiddlePriceInBigStore',
        marketItemsMovement: 'Exchange.onBigStoreItemsMovement'
    };
    const state = {
        inventory: { stale: true, items: [], revision: 0, lastMutation: null },
        exchangeOpen: false,
        exchangeOpenedAt: null,
        exchangeItems: {},
        marketOpen: false,
        marketOpenedAt: null,
        marketTypeId: null,
        marketTypeTemplates: [],
        marketListings: null,
        marketAveragePrice: null,
        marketServerMovement: null,
        lastMarketPurchase: null,
        marketMapId: null,
        marketRoute: null,
        smithMagicMapId: null,
        lastSmithmagicTool: null,
        kamas: null,
        kamasObservedAt: null,
        target: {
            templateId: EXAMPLE_BELT_TEMPLATE_ID,
            name: EXAMPLE_BELT_NAME,
            type: EXAMPLE_BELT_TYPE,
            category: MAPPED_ITEMS_TYPES[EXAMPLE_BELT_TYPE],
            statsTemplate: EXAMPLE_BELT_STATS_TEMPLATE,
            targetPercentOfMax: 100,
            instanceIndex: null,
            effectIds: []
        },
        selectedItemUid: null,
        replacementWatch: null,
        lastUidReplacement: null,
        runeFuseWindow: null,
        lastRuneFuseDelayMs: null,
        lastOutcome: null,
        lastCraftPacket: null,
        lastInfoMessage: null,
        lastAcknowledgement: null,
        lastEvidence: null,
        lastOptimization: null,
        lastStrategyResult: null,
        lastBuyRunes: null,
        exploreBudget: null,
        pending: null,
        history: []
    };
    const pendingAckWaiters = new Set();
    let optimizationRunning = false;
    let buyRunesRunning = false;

    function safeInteger(value) {
        if (Number.isSafeInteger(value)) return value;
        if (typeof value === 'string' && /^-?\d+$/.test(value)) {
            const parsed = Number(value);
            return Number.isSafeInteger(parsed) ? parsed : null;
        }
        return null;
    }

    function clone(value) {
        if (value === undefined) return undefined;
        return JSON.parse(JSON.stringify(value));
    }

    function itemCopy(item) {
        if (!item || typeof item !== 'object') return null;
        const uid = safeInteger(item.uid);
        const templateId = safeInteger(item.templateId);
        if (uid === null || templateId === null) return null;
        return {
            uid, templateId,
            quantity: safeInteger(item.quantity) ?? 0,
            position: safeInteger(item.position) ?? -1,
            stats: typeof item.stats === 'string' ? item.stats : '',
            name: typeof item.name === 'string' ? item.name : null,
            type: safeInteger(item.type),
            level: safeInteger(item.level)
        };
    }

    function parseRetroItemWire(raw) {
        if (raw && typeof raw === 'object') return raw;
        if (typeof raw !== 'string' || !raw) return null;
        const fields = raw.split('~');
        if (fields.length < 4 || !/^[0-9a-f]+$/i.test(fields[0]) || !/^[0-9a-f]+$/i.test(fields[1]) ||
            !/^[0-9a-f]+$/i.test(fields[2]) || (fields[3] && !/^[0-9a-f]+$/i.test(fields[3]))) return null;
        return {
            uid: parseInt(fields[0], 16), templateId: parseInt(fields[1], 16), quantity: parseInt(fields[2], 16),
            position: fields[3] ? parseInt(fields[3], 16) : -1, stats: fields.slice(4).join('~')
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

    function retroInventoryMutationItems(packet, routeName) {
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
                    const item = parseRetroItemWire(rawItem);
                    if (!item) return null;
                    items.push(item);
                }
            }
        }
        return items;
    }

    function retroCharacterSelectedItems(packet) {
        const segments = retroPacketSegments(packet);
        if (Array.isArray(packet?.items) && (packet.items.length > 0 || !segments)) return packet.items.map(itemCopy).filter(Boolean);
        if (!Array.isArray(segments) || segments.length <= 9) return null;
        const itemSegment = segments[9];
        const rawItems = Array.isArray(itemSegment) ? itemSegment.filter(value => value !== '') :
            typeof itemSegment === 'string' ? itemSegment.split(';').filter(Boolean) : null;
        if (!rawItems) return null;
        const items = [];
        for (const raw of rawItems) {
            const item = itemCopy(parseRetroItemWire(raw));
            if (!item) return null;
            items.push(item);
        }
        return items;
    }

    function resetForCharacterSelection(packet) {
        const items = retroCharacterSelectedItems(packet);
        state.inventory.items = [];
        state.inventory.stale = true;
        state.inventory.revision = (safeInteger(state.inventory.revision) ?? 0) + 1;
        state.inventory.lastMutation = null;
        state.exchangeOpen = false;
        state.exchangeOpenedAt = null;
        state.exchangeItems = {};
        state.marketOpen = false;
        state.marketOpenedAt = null;
        state.marketTypeId = null;
        state.marketTypeTemplates = [];
        state.marketListings = null;
        state.marketAveragePrice = null;
        state.marketServerMovement = null;
        state.lastMarketPurchase = null;
        state.marketMapId = null;
        state.marketRoute = null;
        state.smithMagicMapId = null;
        state.lastSmithmagicTool = null;
        state.kamas = safeInteger(packet?.kamas);
        state.kamasObservedAt = null;
        state.selectedItemUid = null;
        state.target.instanceIndex = null;
        state.replacementWatch = null;
        state.lastUidReplacement = null;
        state.runeFuseWindow = null;
        state.lastRuneFuseDelayMs = null;
        state.pending = null;
        state.lastAcknowledgement = null;
        state.lastOutcome = null;
        state.lastCraftPacket = null;
        state.lastEvidence = null;
        state.lastOptimization = null;
        state.lastStrategyResult = null;
        state.lastBuyRunes = null;
        if (!items) return false;
        for (const item of items) {
            if (item.templateId === state.target.templateId) {
                item.name ||= state.target.name;
                item.type ??= state.target.type;
            } else if (RUNE_CATALOG[item.templateId] || UNRESOLVED_RUNE_TEMPLATES[item.templateId]) {
                item.name ||= RUNE_CATALOG[item.templateId]?.name || 'Rune Do';
                item.type ??= 78;
            }
        }
        state.inventory.items = items;
        state.inventory.stale = false;
        state.inventory.lastMutation = { route: 'Account.onCharacterSelected', observedAt: Date.now() };
        return true;
    }

    function pushHistory(entry) {
        state.history.push({ ...entry, at: Date.now() });
        if (state.history.length > 50) state.history.shift();
    }

    function seedInventory(initialWorldState = null) {
        const world = initialWorldState || Cache.get('world_state', null);
        const inventory = world?.character?.inventory;
        if (Environment.GAME_ID !== GAME_ID || world?.connection?.realm !== 'world' ||
            world?.connection?.connected !== true || inventory?.stale !== false || !Array.isArray(inventory.items)) {
            state.inventory.stale = true;
            return false;
        }
        state.inventory.items = inventory.items.map(itemCopy).filter(Boolean);
        state.inventory.stale = false;
        state.inventory.revision = safeInteger(inventory.revision) ?? 0;
        state.inventory.lastMutation = inventory.lastMutation ? clone(inventory.lastMutation) : null;
        state.kamas = safeInteger(world?.character?.stats?.kamas);
        state.kamasObservedAt = state.kamas === null ? null : (world?.character?.statsObservedAt ?? Date.now());
        return true;
    }

    seedInventory(typeof RETRO_FM_BOOTSTRAP === 'undefined' ? null : RETRO_FM_BOOTSTRAP);
    restoreExploreBudget();

    function refreshKamas() {
        const world = Cache.get('world_state', null);
        const observedKamas = safeInteger(world?.character?.stats?.kamas);
        const observedAt = safeInteger(world?.character?.statsObservedAt);
        if (observedKamas !== null && (!state.kamasObservedAt || !observedAt || observedAt >= state.kamasObservedAt)) {
            state.kamas = observedKamas;
            state.kamasObservedAt = observedAt ?? Date.now();
        }
        return state.kamas;
    }

    function persistExploreBudget() {
        if (state.exploreBudget) Cache.set(EXPLORE_BUDGET_CACHE_KEY, clone(state.exploreBudget));
    }

    function restoreExploreBudget() {
        const saved = Cache.get(EXPLORE_BUDGET_CACHE_KEY, null);
        if (saved && saved.version === 1 && Number.isSafeInteger(saved.startingKamas) &&
            Number.isSafeInteger(saved.spentKamas) && saved.spentKamas >= 0 && Array.isArray(saved.ledger)) {
            state.exploreBudget = clone(saved);
        }
    }

    function exploreBudgetRemaining() {
        refreshKamas();
        if (state.kamas === null) return null;
        if (!state.exploreBudget?.active) return state.kamas;
        return Math.max(0, Math.min(state.kamas, state.exploreBudget.startingKamas - state.exploreBudget.spentKamas));
    }

    function exploreBudgetView() {
        if (!state.exploreBudget) return null;
        refreshInventory();
        return {
            ...clone(state.exploreBudget),
            currentKamas: refreshKamas(),
            cashAvailable: exploreBudgetRemaining(),
            currentRuneInventory: runeQuantities()
        };
    }

    function beginExploreBudget(request = {}) {
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) {
            return commandResult('begin_explore_budget', 'blocked', { reason: 'Fresh authoritative inventory and Account stats are required to snapshot the Explore Budget.' });
        }
        if (state.pending || optimizationRunning || buyRunesRunning) {
            return commandResult('begin_explore_budget', 'blocked', { reason: 'Wait for the active FM operation to finish before opening a new Explore Budget.' });
        }
        if (state.exploreBudget?.active && request.replace !== true) {
            return commandResult('begin_explore_budget', 'budget_already_active', { exploreBudget: exploreBudgetView() });
        }
        const budgetKamas = request.budgetKamas === undefined ? state.kamas : safeInteger(request.budgetKamas);
        if (budgetKamas === null || budgetKamas < 0 || budgetKamas > state.kamas) {
            return invalid('begin_explore_budget', 'budgetKamas must be a non-negative amount no greater than the fresh current Kamas balance.');
        }
        state.exploreBudget = {
            version: 1,
            name: 'Explore Budget',
            active: true,
            startedAt: Date.now(),
            startingKamas: budgetKamas,
            observedStartingKamas: state.kamas,
            spentKamas: 0,
            startingRuneInventory: runeQuantities(),
            purchasedRunes: {},
            consumedRunes: {},
            ledger: [],
            maxRuneUnitPrice: MAX_RUNE_UNIT_PRICE
        };
        persistExploreBudget();
        return commandResult('begin_explore_budget', 'budget_started', { exploreBudget: exploreBudgetView() });
    }

    function endExploreBudget() {
        if (!state.exploreBudget) return commandResult('end_explore_budget', 'no_active_budget');
        if (state.pending || optimizationRunning || buyRunesRunning) {
            return commandResult('end_explore_budget', 'blocked', { reason: 'Wait for the active FM operation to finish before closing the Explore Budget.' });
        }
        state.exploreBudget.active = false;
        state.exploreBudget.endedAt = Date.now();
        persistExploreBudget();
        return commandResult('end_explore_budget', 'budget_closed', { exploreBudget: exploreBudgetView() });
    }

    function getMappingInfo() {
        let mappings = null;
        try { mappings = Net.mappings(); } catch (_) { }
        const protocolStatus = Net.client?.mappingStatus || mappings?.protocolStatus || null;
        const protocol = mappings?._meta?.protocol || {};
        return { mappings, protocolStatus, protocol };
    }

    function cachedWorldState() {
        return Cache.get('world_state', null);
    }

    function currentMapIdFromCache() {
        const world = cachedWorldState();
        return safeInteger(world?.currentMapId ?? world?.map?.mapId);
    }

    function routeForPrefix(prefix, mappings) {
        const core = mappings?.coreRoutes;
        if (!core || typeof prefix !== 'string' || prefix.length < 2) return null;
        let node = core[prefix.charAt(0)];
        if (!node) return null;
        let route = node[prefix.charAt(1)] ?? node['*'];
        while (route && typeof route === 'object' && route.sub) {
            const key = prefix.charAt(route.subIndex);
            route = route.sub[key] ?? route.sub['*'];
        }
        return typeof route === 'string' ? route : null;
    }

    function routeStatus(operation) {
        const { mappings, protocolStatus, protocol } = getMappingInfo();
        const prefix = ROUTE_PREFIXES[operation];
        const route = prefix ? routeForPrefix(prefix, mappings) : null;
        const handler = route && mappings?.handlers?.[route];
        const rawOutgoingAuthorized = !!(route && Array.isArray(protocol.rawOutgoingRoutes) && protocol.rawOutgoingRoutes.includes(route));
        const structuredOutgoingAuthorized = !!(handler?.message && Array.isArray(protocol.structuredOutgoingMessages) &&
            protocol.structuredOutgoingMessages.includes(handler.message) && mappings?.encoders?.[handler.message]);
        const wireEvidence = ['put_item', 'put_rune', 'remove_item'].includes(operation)
            ? { requestExample: 'EMO±<current UID>|<quantity>', serverAckExample: 'EMKO+<current UID>|<quantity>' }
            : operation === 'open_belt' ? { requestExample: 'GA500<interactiveElementId>;164', clientPayloadExample: 'GA500356;164', serverAckRoute: 'Exchange.onCreate', serverAckExample: 'ECK3|3;164' }
                : operation === 'fuse_once' ? { requestExample: 'EK' }
                    : operation === 'close' ? { requestExample: 'EV' }
                        : operation === 'open_market' ? { requestExample: 'ER1|-1', serverAckRoute: 'Exchange.onCreate', serverAckExample: 'ECK11|1,10,100;78;...' }
                            : operation === 'market_type_list' ? { requestExample: 'EHT78', serverAckRoute: 'Exchange.onBigStoreTypeItemsList', serverAckExample: 'EHL78|<templateId>;...' }
                                : operation === 'market_items_list' ? { requestExample: 'EHl<templateId>', serverAckRoute: 'Exchange.onBigStoreItemsList' }
                                    : operation === 'market_average_price' ? { requestExample: 'EHP<templateId>', serverAckRoute: 'Exchange.onItemMiddlePriceInBigStore' }
                                        : operation === 'buy_rune' ? { requestExample: 'EHB<listingUid>|1|<unitPrice>', serverAckRoute: 'Exchange.onBigStoreItemsMovement', inventoryAckRoute: 'Items.onQuantity/Items.onAdd', currencyAckRoute: 'Account.onStats' }
                                            : {};
        if (!protocolStatus?.verified) {
            return {
                allowed: false, route, message: handler?.message || null, rawOutgoingAuthorized, structuredOutgoingAuthorized,
                evidence: wireEvidence, reason: 'The installed Retro versioned mapping is not verified.'
            };
        }
        if (!route || !handler?.message) {
            return { allowed: false, route, message: null, reason: `Observed prefix ${prefix || '(none)'} does not resolve to an exact mapped Retro route.` };
        }
        if (!structuredOutgoingAuthorized) {
            return {
                allowed: false, route, message: handler.message, rawOutgoingAuthorized, structuredOutgoingAuthorized, evidence: wireEvidence,
                reason: `Mapped route '${route}' is not authorized for documented Net.send: its message is absent from structuredOutgoingMessages or has no mapped encoder.`
            };
        }
        const sendSpec = protocol.smithmagicOutgoing?.[operation] || protocol.marketOutgoing?.[operation];
        const expectedPrefix = ROUTE_PREFIXES[operation];
        if (!sendSpec || sendSpec.route !== route || sendSpec.message !== handler.message || sendSpec.prefix !== expectedPrefix ||
            !sendSpec.fields || typeof sendSpec.fields !== 'object') {
            return {
                allowed: false, route, message: handler.message,
                reason: `Mapped message '${handler.message}' has no exact Smithmagic command-field mapping for '${operation}'.`
            };
        }
        if (operation === 'open_belt' && (sendSpec.fixedFields?.actionCode !== 500 || sendSpec.fixedFields?.skillId !== 164 ||
            sendSpec.fields.interactiveElementId !== 'interactiveElementId')) {
            return {
                allowed: false, route, message: handler.message,
                reason: 'The open mapping must use observed action code 500, the recorded interactiveElementId, and confirmed skill ID 164.'
            };
        }
        if (operation === 'open_market' && (sendSpec.prefix !== 'ER1' || sendSpec.fixedFields?.requestType !== 1 ||
            sendSpec.fields.targetId !== 'targetId')) {
            return { allowed: false, route, message: handler.message, reason: 'Big Store open requires the observed ER1|-1 request shape.' };
        }
        if (operation === 'market_type_list' && (sendSpec.prefix !== 'EHT' || sendSpec.fields.typeId !== 'typeId')) {
            return { allowed: false, route, message: handler.message, reason: 'Rune-market type listing must use the observed EHT type-ID request.' };
        }
        if (operation === 'market_items_list' && (sendSpec.prefix !== 'EHl' || sendSpec.fields.templateId !== 'templateId')) {
            return { allowed: false, route, message: handler.message, reason: 'Market item listings must use the observed EHl template-ID request.' };
        }
        if (operation === 'market_average_price' && (sendSpec.prefix !== 'EHP' || sendSpec.fields.templateId !== 'templateId')) {
            return { allowed: false, route, message: handler.message, reason: 'Market average-price requests must use the observed EHP template-ID request.' };
        }
        if (operation === 'buy_rune' && (sendSpec.prefix !== 'EHB' || sendSpec.fields.listingUid !== 'listingUid' ||
            sendSpec.fields.quantity !== 'quantity' || sendSpec.fields.price !== 'price')) {
            return { allowed: false, route, message: handler.message, reason: 'Rune purchases must use the observed EHB listing UID, one-unit quantity, and price fields.' };
        }
        return { allowed: true, route, message: handler.message, sendSpec, reason: null };
    }

    function parseTemplate(statsTemplate) {
        if (typeof statsTemplate !== 'string') return [];
        const result = [];
        for (const token of statsTemplate.split(',')) {
            const fields = token.split('#');
            if (fields.length < 5 || !/^[0-9a-f]+$/i.test(fields[0])) continue;
            const effectId = fields[0].toLowerCase();
            const low = parseInt(fields[1], 16);
            let high = parseInt(fields[2], 16);
            if (!Number.isFinite(low)) continue;
            if (!Number.isFinite(high) || high === 0) {
                const fixed = String(fields[4]).match(/^0d0\+(\d+)$/i);
                if (fixed) high = Number(fixed[1]);
                else if (high === 0) high = low;
            }
            if (!Number.isFinite(high)) continue;
            result.push({ effectId, min: low, max: high });
        }
        return result;
    }

    state.target.effectIds = parseTemplate(state.target.statsTemplate).map(effect => effect.effectId);

    function targetTemplateEffects() {
        return parseTemplate(state.target.statsTemplate);
    }

    function parseCurrentStats(stats) {
        const values = {};
        if (typeof stats !== 'string') return values;
        for (const token of stats.split(',')) {
            const fields = token.split('#');
            if (fields.length < 2 || !/^[0-9a-f]+$/i.test(fields[0])) continue;
            const value = parseInt(fields[1], 16);
            if (Number.isFinite(value)) values[fields[0].toLowerCase()] = value;
        }
        return values;
    }

    function currentWorldInventory() {
        const world = Cache.get('world_state', null);
        const inventory = world?.character?.inventory;
        if (world?.connection?.realm !== 'world' || world?.connection?.connected !== true ||
            inventory?.stale !== false || !Array.isArray(inventory.items)) return null;
        return inventory;
    }

    function refreshInventory() {
        const live = currentWorldInventory();
        if (!live) return;
        const liveRevision = safeInteger(live.revision) ?? 0;
        if (state.inventory.stale || liveRevision >= state.inventory.revision) {
            state.inventory.items = live.items.map(itemCopy).filter(Boolean);
            state.inventory.revision = liveRevision;
            state.inventory.stale = false;
            state.inventory.lastMutation = live.lastMutation ? clone(live.lastMutation) : state.inventory.lastMutation;
        }
    }

    function itemsForTemplate(templateId) {
        refreshInventory();
        if (state.inventory.stale) return [];
        return state.inventory.items.filter(item => item.templateId === templateId && item.quantity > 0)
            .sort((a, b) => a.uid - b.uid);
    }

    function resolveCurrentItem(templateId, instanceIndex = 0) {
        const candidates = itemsForTemplate(templateId);
        if (!Number.isInteger(instanceIndex) || instanceIndex < 0 || instanceIndex >= candidates.length) return null;
        return candidates[instanceIndex];
    }

    function selectedTargetItem() {
        refreshInventory();
        if (state.inventory.stale || state.selectedItemUid === null) return null;
        return state.inventory.items.find(item => item.uid === state.selectedItemUid && item.templateId === state.target.templateId && item.quantity > 0) || null;
    }

    function selectedTargetItemLocal() {
        if (state.inventory.stale || state.selectedItemUid === null) return null;
        return state.inventory.items.find(item => item.uid === state.selectedItemUid && item.templateId === state.target.templateId && item.quantity > 0) || null;
    }

    function runeQuantities() {
        refreshInventory();
        return runeQuantitiesLocal();
    }

    function runeQuantitiesLocal() {
        const values = {};
        if (state.inventory.stale) return values;
        for (const item of state.inventory.items) {
            if (!RUNE_CATALOG[item.templateId] && !UNRESOLVED_RUNE_TEMPLATES[item.templateId]) continue;
            values[item.templateId] = (values[item.templateId] || 0) + Math.max(0, item.quantity);
        }
        return values;
    }

    function snapshotBelt(item) {
        if (!item) return null;
        return { uid: item.uid, templateId: item.templateId, stats: item.stats, effects: parseCurrentStats(item.stats) };
    }

    function matchingAck(packet, routeKey) {
        if (packet?.fromType !== 'server' || !packet?.manager || !packet?.handler) return false;
        const { mappings } = getMappingInfo();
        const route = mappings?.handlers?.[routeKey];
        return packet.manager === route?.manager && packet.handler === route?.method && packet.message === route.message;
    }

    function classifyOutcome(value) {
        if (typeof value !== 'string') return null;
        const code = value.trim().toUpperCase();
        return RESULT_CODES.includes(code) ? { code, meaning: null } : null;
    }

    function recordOutcome(packet) {
        if (!matchingAck(packet, ROUTES.fuseResult)) return;
        const values = [packet.outcomeCode, packet.outcome, packet.result, packet.payload];
        let outcome = null;
        for (const value of values) {
            outcome = classifyOutcome(value);
            if (outcome) break;
        }
        const observedAt = Date.now();
        const nearbyInfo = state.lastInfoMessage && observedAt - state.lastInfoMessage.observedAt <= 2000
            ? clone(state.lastInfoMessage) : null;
        if (outcome) {
            state.lastOutcome = {
                ...outcome, status: 'classified', responseAccepted: packet.ok === true, route: ROUTES.fuseResult, observedAt,
                source: 'explicit_result_code'
            };
            if (state.pending?.operation === 'fuse_once') state.pending.outcome = outcome.code;
        } else {
            const raw = typeof packet.raw === 'string' ? packet.raw : '';
            const resultTemplate = String(packet.payload || '').match(/;([0-9]+)\s*$/);
            const serverRejected = packet.ok === false;
            state.lastOutcome = {
                code: null, meaning: null,
                status: serverRejected ? 'server_rejected' : 'unresolved', route: ROUTES.fuseResult,
                protocolFlag: raw.length >= 3 ? raw.charAt(2) : null,
                responseAccepted: packet.ok === true,
                resultTemplateId: resultTemplate ? Number(resultTemplate[1]) : null,
                raw, observedAt
            };
            if (nearbyInfo) state.lastOutcome.nearbyInfoMessage = nearbyInfo;
        }
        if (state.lastEvidence && (state.lastEvidence.startedAt == null || observedAt >= state.lastEvidence.startedAt)) {
            const classification = applyFusionClassification(state.lastEvidence, state.lastOutcome);
            if (!classification) state.lastEvidence.outcome = clone(state.lastOutcome);
            else state.lastOutcome = { ...state.lastOutcome, ...classification, status: 'classified_from_effect_delta' };
        }
        if (state.pending?.operation === 'fuse_once') {
            state.pending.acknowledgedAt ||= observedAt;
            state.pending.craftResult = clone(state.lastOutcome);
            if (state.lastOutcome.code) state.pending.outcome = state.lastOutcome.code;
            else if (state.lastOutcome.status === 'server_rejected') state.pending.outcome = 'server_rejected';
            maybeFinishPending();
        }
        pushHistory({ event: 'fusion_result', outcome: outcome?.code || 'unresolved', route: ROUTES.fuseResult });
    }

    function recordInfoMessage(packet) {
        if (packet?.fromType !== 'server' || packet.manager !== 'Infos' || packet.handler !== 'onMessage') return;
        state.lastInfoMessage = { route: 'Infos.onMessage', messages: clone(packet.messages || []), observedAt: Date.now() };
    }

    function compactFusionEvidence(before, after, outcome, startedAt = null) {
        return {
            before: before ? { belt: before.belt, runeQuantities: before.runeQuantities, exchangeItems: before.exchangeItems || [], inventoryRevision: before.inventoryRevision } : null,
            after: after ? { belt: after.belt, runeQuantities: after.runeQuantities, exchangeItems: after.exchangeItems || [], inventoryRevision: after.inventoryRevision } : null,
            outcome: outcome || null,
            startedAt,
            observedAt: Date.now()
        };
    }

    function classifyFusionEffects(evidence, craftResult) {
        if (!evidence?.before?.belt || !evidence?.after?.belt) return null;
        if (RESULT_CODES.includes(craftResult?.code) && craftResult?.source === 'explicit_result_code') {
            return { code: craftResult.code, source: 'explicit_result_code' };
        }
        const beforeEffects = evidence.before.belt.effects || {}, afterEffects = evidence.after.belt.effects || {};
        const runeTemplateIds = [...new Set((evidence.before.exchangeItems || []).filter(item => RUNE_CATALOG[item.templateId]).map(item => item.templateId))];
        const effectIds = [...new Set(runeTemplateIds.map(templateId => RUNE_CATALOG[templateId].effectId))];
        if (effectIds.length !== 1) {
            if (craftResult?.responseAccepted === false) return { code: 'EC', source: 'server_error_and_effect_delta', runeTemplateIds };
            return null;
        }
        const effectId = effectIds[0];
        const beforeValue = beforeEffects[effectId] ?? 0;
        const afterValue = afterEffects[effectId] ?? 0;
        const targetDelta = afterValue - beforeValue;
        const collateralChanges = [...new Set([...Object.keys(beforeEffects), ...Object.keys(afterEffects)])]
            .filter(id => id !== effectId && (beforeEffects[id] ?? 0) !== (afterEffects[id] ?? 0))
            .map(id => ({ effectId: `0x${id}`, before: beforeEffects[id] ?? 0, after: afterEffects[id] ?? 0, delta: (afterEffects[id] ?? 0) - (beforeEffects[id] ?? 0) }));
        let code = null;
        if (craftResult?.responseAccepted === false || (targetDelta <= 0 && collateralChanges.some(change => change.delta < 0))) code = 'EC';
        else if (targetDelta > 0) code = collateralChanges.length ? 'SN' : 'SC';
        if (!code) return null;
        return {
            code, source: 'retro_effect_delta', runeTemplateIds, targetEffectId: `0x${effectId}`,
            before: beforeValue, after: afterValue, targetDelta, collateralChanges
        };
    }

    function applyFusionClassification(evidence, craftResult) {
        const classification = classifyFusionEffects(evidence, craftResult);
        if (!classification) return null;
        evidence.classification = classification;
        evidence.outcome = { ...(craftResult || {}), ...classification };
        return classification;
    }

    function currentFusionSnapshot() {
        return {
            belt: snapshotBelt(selectedTargetItem()),
            runeQuantities: runeQuantities(),
            exchangeItems: Object.values(state.exchangeItems).map(item => ({ ...item })),
            inventoryRevision: state.inventory.revision
        };
    }

    function currentFusionSnapshotLocal() {
        return {
            belt: snapshotBelt(selectedTargetItemLocal()),
            runeQuantities: runeQuantitiesLocal(),
            exchangeItems: Object.values(state.exchangeItems).map(item => ({ ...item })),
            inventoryRevision: state.inventory.revision
        };
    }

    function settlePendingAckWaiters(operation, acknowledgement) {
        for (const waiter of [...pendingAckWaiters]) {
            if (waiter.operation !== operation || acknowledgement.acknowledgedAt < waiter.sentAt) continue;
            clearTimeout(waiter.timer);
            pendingAckWaiters.delete(waiter);
            waiter.resolve(clone(acknowledgement));
        }
    }

    function waitForPendingAck(operation, sentAt, timeoutMs) {
        const previous = state.lastAcknowledgement;
        if (!state.pending && previous?.operation === operation && previous.acknowledgedAt >= sentAt) {
            return Promise.resolve(clone(previous));
        }
        return new Promise(resolve => {
            const waiter = { operation, sentAt, resolve, timer: null };
            waiter.timer = setTimeout(() => {
                pendingAckWaiters.delete(waiter);
                resolve({ operation, result: 'ack_timeout', acknowledgedAt: null });
            }, timeoutMs);
            pendingAckWaiters.add(waiter);
            const latest = state.lastAcknowledgement;
            if (!state.pending && latest?.operation === operation && latest.acknowledgedAt >= sentAt) {
                clearTimeout(waiter.timer);
                pendingAckWaiters.delete(waiter);
                resolve(clone(latest));
            }
        });
    }

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function scheduleRuneFuseWindow(uid, templateId, quantity, acknowledgedAt) {
        if (!RUNE_CATALOG[templateId]) return;
        const delayMs = RUNE_FUSE_DELAY_MIN_MS + Math.floor(Math.random() * (RUNE_FUSE_DELAY_MAX_MS - RUNE_FUSE_DELAY_MIN_MS + 1));
        state.runeFuseWindow = { uid, templateId, quantity, acknowledgedAt, delayMs, notBefore: acknowledgedAt + delayMs };
        state.lastRuneFuseDelayMs = null;
    }

    function optimizeTo90(request = {}) {
        return startOptimization({ ...request, targetPercentOfMax: request.targetPercentOfMax ?? 90 }, 'optimize_to_90');
    }

    function optimizeToMax(request = {}) {
        return startOptimization({ ...request, targetPercentOfMax: request.targetPercentOfMax ?? 100 }, 'optimize_to_max');
    }

    function startStrategy(request = {}) {
        if (optimizationRunning || buyRunesRunning) {
            return Promise.resolve(commandResult('start_strategy', 'already_running', { reason: 'Another FM optimizer or market purchase run is already active.' }));
        }
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) {
            return Promise.resolve(commandResult('start_strategy', 'blocked', { reason: 'Fresh authoritative inventory and Account stats are required.' }));
        }
        if (state.pending) return Promise.resolve(commandResult('start_strategy', 'blocked', { reason: `A ${state.pending.operation} action is awaiting confirmation.` }));
        if (!state.exchangeOpen) return Promise.resolve(commandResult('start_strategy', 'blocked', { reason: 'Open the smithmagic exchange once before starting the strategy.' }));
        if (!state.exploreBudget?.active) return Promise.resolve(commandResult('start_strategy', 'budget_required', { reason: 'Start the Explore Budget before running the long strategy.' }));

        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? state.target.targetPercentOfMax ?? 100);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 600000);
        if (![90, 100].includes(targetPercentOfMax)) return Promise.resolve(invalid('start_strategy', 'targetPercentOfMax must be 90 or 100.'));
        if (totalTimeoutMs === null || totalTimeoutMs < 60000 || totalTimeoutMs > 600000) {
            return Promise.resolve(invalid('start_strategy', 'totalTimeoutMs must be between 60000 and 600000 ms (10 minutes maximum).'));
        }

        state.target.targetPercentOfMax = targetPercentOfMax;
        const startedAt = Date.now();
        optimizationRunning = true;
        state.lastStrategyResult = null;
        const strategyOptions = { ...request, targetPercentOfMax, maxAttempts: null, totalTimeoutMs };
        state.lastOptimization = {
            operation: 'optimize_to_max', status: 'running', targetPercentOfMax,
            maxAttempts: null, startedAt, attempts: [], restocks: [], targetTemplateId: state.target.templateId,
            strategyTimeoutMs: totalTimeoutMs
        };
        Promise.resolve()
            .then(() => runOptimizeToTarget(strategyOptions, 'optimize_to_max'))
            .then(result => { state.lastStrategyResult = clone(result); })
            .catch(error => {
                state.lastStrategyResult = commandResult('start_strategy', 'strategy_error', { reason: String(error?.message || error), startedAt, finishedAt: Date.now() });
            })
            .finally(() => { optimizationRunning = false; });
        return Promise.resolve(commandResult('start_strategy', 'strategy_started', {
            startedAt, deadline: startedAt + totalTimeoutMs, timeoutMs: totalTimeoutMs,
            targetPercentOfMax, targetTemplateId: state.target.templateId,
            targetUid: selectedTargetItem()?.uid ?? null,
            reason: 'The persistent FM controller is running the full response-driven strategy; inspect the final result after it completes.'
        }));
    }

    function strategyResult() {
        if (optimizationRunning) {
            const progress = state.lastOptimization || {};
            return commandResult('strategy_result', 'running', {
                startedAt: progress.startedAt ?? null,
                deadline: progress.strategyTimeoutMs ? (progress.startedAt + progress.strategyTimeoutMs) : null,
                confirmedFusions: progress.attempts?.length || 0,
                currentTargetUid: progress.currentTargetUid ?? progress.initialTargetUid ?? selectedTargetItem()?.uid ?? null,
                status: progress.status || 'running'
            });
        }
        if (state.lastStrategyResult) return commandResult('strategy_result', 'completed', { result: clone(state.lastStrategyResult) });
        return commandResult('strategy_result', 'not_started', { reason: 'No long-running FM strategy result is available in this controller session.' });
    }

    function startOptimization(request, operation) {
        if (optimizationRunning || buyRunesRunning) return Promise.resolve(commandResult(operation, 'already_running', { reason: 'Another FM optimizer or market purchase run is already active.' }));
        optimizationRunning = true;
        return runOptimizeToTarget(request, operation).finally(() => { optimizationRunning = false; });
    }

    async function runOptimizeToTarget(request = {}, operation) {
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? (operation === 'optimize_to_90' ? 90 : 100));
        const maxAttempts = request.maxAttempts === null ? null : safeInteger(request.maxAttempts ?? 8);
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 10000);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? (maxAttempts === null ? 600000 : 55000));
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 500);
        if (![90, 100].includes(targetPercentOfMax)) return invalid(operation, 'targetPercentOfMax must be 90 or 100; catalog maximum is the default perfect-stat target.');
        if (maxAttempts !== null && (maxAttempts < 1 || maxAttempts > 8)) return invalid(operation, 'maxAttempts must be between 1 and 8 for an analyzed batch, or null for the long strategy.');
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 30000) return invalid(operation, 'ackTimeoutMs must be between 1000 and 30000.');
        const maxTimeout = maxAttempts === null ? 600000 : 55000;
        const minTimeout = maxAttempts === null ? 60000 : 5000;
        if (totalTimeoutMs === null || totalTimeoutMs < minTimeout || totalTimeoutMs > maxTimeout) return invalid(operation, `totalTimeoutMs must be between ${minTimeout} and ${maxTimeout} ms.`);
        if (settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 3000) return invalid(operation, 'settleDelayMs must be between 0 and 3000.');

        refreshInventory();
        state.target.targetPercentOfMax = targetPercentOfMax;
        const startedAt = Date.now();
        const deadline = startedAt + totalTimeoutMs;
        const attemptLimit = maxAttempts ?? Number.MAX_SAFE_INTEGER;
        const progress = {
            operation, status: 'running', targetPercentOfMax, maxAttempts,
            startedAt, attempts: [], restocks: [], targetTemplateId: state.target.templateId
        };
        state.lastOptimization = clone(progress);

        function finish(status, reason, plan = planResult()) {
            const result = { ...clone(progress), status, reason, finishedAt: Date.now(), finalPlan: clone(plan) };
            state.lastOptimization = clone(result);
            return commandResult(operation, status, result);
        }

        async function sendAndWait(operation, options = {}, expectedItemMovement = null) {
            if (Date.now() >= deadline) return { error: 'total_timeout', result: null, acknowledgement: null };
            const initiatedAt = Date.now();
            const sent = await sendMapped(operation, { ...options, deadline }, expectedItemMovement);
            if (sent.status !== 'awaiting_server_ack') return { error: sent.status, result: sent, acknowledgement: null };
            const pendingSentAt = state.pending?.sentAt ?? initiatedAt;
            const remaining = Math.max(1, deadline - Date.now());
            const acknowledgement = await waitForPendingAck(operation, pendingSentAt, Math.min(ackTimeoutMs, remaining));
            if (acknowledgement.result === 'ack_timeout') return { error: 'ack_timeout', result: sent, acknowledgement };
            if (acknowledgement.result === 'server_rejected') return { error: 'server_rejected', result: sent, acknowledgement };
            if (settleDelayMs && operation !== 'put_rune') await delay(settleDelayMs);
            refreshInventory();
            return { error: null, result: sent, acknowledgement };
        }

        if (state.inventory.stale) return finish('blocked', 'Fresh authoritative Retro inventory is required.');
        if (state.pending) return finish('blocked', `A ${state.pending.operation} operation is already awaiting server confirmation.`);
        if (!state.exchangeOpen) return finish('blocked', 'Open the smithmagic exchange first; this optimizer will not guess a map interactiveElementId.');

        if (!selectedTargetItem()) {
            if (progress.attempts.length > 0) return finish('blocked', 'The selected belt UID is no longer current; the replacement could not be selected unambiguously.');
            const pickRequest = { ...request, templateId: request.templateId ?? state.target.templateId };
            if (pickRequest.instanceIndex === undefined) pickRequest.instanceIndex = 0;
            const picked = chooseTargetItem(pickRequest, operation);
            if (picked.result) return finish(picked.result.status || 'blocked', picked.result.reason || picked.result.status);
            progress.targetTemplateId = picked.targetItem.templateId;
            progress.initialTargetUid = picked.targetItem.uid;
        } else {
            progress.targetTemplateId = state.target.templateId;
            progress.initialTargetUid = selectedTargetItem().uid;
        }

        for (let attemptNumber = 0; attemptNumber < attemptLimit; attemptNumber += 1) {
            if (Date.now() >= deadline) return finish(maxAttempts === null ? 'strategy_timeout' : 'total_timeout', 'The optimizer reached its bounded run time.');
            if (state.inventory.stale) return finish('blocked', 'Inventory became stale; stopped before issuing another game action.');
            if (state.pending) return finish('blocked', `A ${state.pending.operation} operation is already awaiting server confirmation.`);

            const currentPlan = planResult();
            if (currentPlan.status === 'blocked' || currentPlan.status === 'needs_item_selection') {
                return finish(currentPlan.status, currentPlan.reason || currentPlan.nextAction);
            }
            const belowTarget = (currentPlan.effects || []).filter(effect => effect.status === 'below_target');
            const nextAction = currentPlan.nextAction;
            if ((currentPlan.unresolvedEffectIds || []).length) return finish('partial', 'The selected template has effects without confirmed Retro rune mappings.', currentPlan);
            if (!belowTarget.length) {
                if ((currentPlan.effects || []).some(effect => effect.status === 'no_legal_increment')) {
                    return finish('no_legal_rune', 'No verified rune increment can improve one or more remaining effects without exceeding their natural maxima.', currentPlan);
                }
                return finish('target_reached', `All confirmed belt effects meet the ${targetPercentOfMax}% catalog-maximum target.`, currentPlan);
            }
            if (!['put_rune', 'buy_runes'].includes(nextAction?.command)) {
                return finish('no_legal_rune', 'The current plan has below-target effects but no authorized rune action.', currentPlan);
            }

            let targetItem = selectedTargetItem();
            if (!targetItem) return finish('blocked', 'No current inventory belt UID is selected.');
            const exchangeValues = Object.values(state.exchangeItems);
            const beltItemsInExchange = exchangeValues.filter(item => item.templateId === state.target.templateId);
            const otherBeltItemsInExchange = exchangeValues.filter(item => item.templateId !== state.target.templateId && !RUNE_CATALOG[item.templateId]);
            if (otherBeltItemsInExchange.length) return finish('blocked', 'The exchange contains another non-rune item; stopped to avoid fusing unintended items.');
            if (beltItemsInExchange.some(item => item.uid !== targetItem.uid || item.quantity !== 1) || beltItemsInExchange.length > 1) {
                return finish('blocked', 'The exchange contains a different or duplicate belt UID; stopped rather than risk using a stale item.');
            }

            const runeTemplateId = safeInteger(nextAction.templateId);
            if (runeTemplateId === null || !RUNE_CATALOG[runeTemplateId]) return finish('blocked', 'The selected plan did not identify a verified rune template.');
            let rune = itemsForTemplate(runeTemplateId).find(item => item.quantity > 0);
            if (!rune) {
                const remainingMs = deadline - Date.now();
                if (remainingMs < 5000) return finish('total_timeout', 'The current bounded batch is too close to its deadline to safely complete a rune-market restock.');
                buyRunesRunning = true;
                let restock;
                try {
                    restock = await runBuyRunes({
                        type: runeTemplateId,
                        quantity: 1,
                        maxUnitPrice: safeInteger(request.maxRuneUnitPrice) ?? MAX_RUNE_UNIT_PRICE,
                        smithmagicMapId: state.smithMagicMapId ?? currentMapIdFromCache(),
                        interactiveCellId: safeInteger(request.interactiveCellId) ?? safeInteger(state.lastSmithmagicTool?.cellId),
                        marketMapId: state.marketMapId,
                        returnDirection: state.marketRoute?.returnDirection,
                        totalTimeoutMs: Math.min(50000, remainingMs),
                        ackTimeoutMs,
                        settleDelayMs
                    });
                } finally {
                    buyRunesRunning = false;
                }
                progress.restocks.push(clone(restock));
                if (restock.status === 'price_cap_exceeded') return finish('price_cap_exceeded', restock.reason, currentPlan);
                if (restock.status === 'budget_exhausted') return finish('budget_exhausted', restock.reason, currentPlan);
                if (restock.status !== 'completed') return finish('restock_blocked', `Could not restock ${RUNE_CATALOG[runeTemplateId].name}: ${restock.reason || restock.status}.`, currentPlan);
                refreshInventory();
                rune = itemsForTemplate(runeTemplateId).find(item => item.quantity > 0);
                if (!rune) return finish('restock_blocked', `The market reported completion but no fresh inventory stack appeared for rune ${runeTemplateId}.`, currentPlan);
                if (!state.exchangeOpen) {
                    const interactiveElementId = safeInteger(request.interactiveElementId) ?? safeInteger(state.lastSmithmagicTool?.interactiveElementId);
                    if (interactiveElementId === null) return finish('restock_blocked', 'Runes were purchased, but the current smithmagic interactiveElementId is unavailable to reopen the exchange.');
                    const opened = await sendAndWait('open_belt', { interactiveElementId });
                    if (opened.error || !state.exchangeOpen) return finish('restock_blocked', `Runes were purchased, but reopening smithmagic was not confirmed: ${opened.error || 'exchange_not_open'}.`);
                    targetItem = selectedTargetItem();
                    if (!targetItem) return finish('blocked', 'The selected Rasboulaire UID is no longer present after the market return.');
                }
            }

            if (!state.exchangeItems[String(targetItem.uid)]) {
                const putItem = await sendAndWait('put_item', { quantity: 1 }, {
                    sign: '+', uid: targetItem.uid, templateId: targetItem.templateId, quantity: 1
                });
                if (putItem.error) return finish(putItem.error, `Putting belt UID ${targetItem.uid} was not confirmed: ${putItem.acknowledgement?.result || putItem.result?.reason || putItem.error}.`);
                if (state.exchangeItems[String(targetItem.uid)]?.templateId !== state.target.templateId) {
                    return finish('blocked', `Server acknowledged the belt movement but UID ${targetItem.uid} is not confirmed in the exchange.`);
                }
            }

            const runesInExchange = Object.values(state.exchangeItems).filter(item => RUNE_CATALOG[item.templateId]);
            if (runesInExchange.some(item => item.templateId !== runeTemplateId || item.quantity !== 1) || runesInExchange.length > 1) {
                return finish('blocked', 'The exchange contains a different or duplicate rune; stopped rather than fuse an unintended rune.');
            }
            if (!runesInExchange.length) {
                rune = itemsForTemplate(runeTemplateId).find(item => item.quantity > 0);
                if (!rune) return finish('rune_depleted', `No current inventory stack for planned rune template ${runeTemplateId}.`, currentPlan);
                const putRune = await sendAndWait('put_rune', { templateId: runeTemplateId, quantity: 1 }, {
                    sign: '+', uid: rune.uid, templateId: runeTemplateId, quantity: 1
                });
                if (putRune.error) return finish(putRune.error, `Putting rune UID ${rune.uid} was not confirmed: ${putRune.acknowledgement?.result || putRune.result?.reason || putRune.error}.`);
                if (!Object.values(state.exchangeItems).some(item => item.templateId === runeTemplateId && item.quantity === 1)) {
                    return finish('blocked', 'Server acknowledged rune movement but the planned single rune is not confirmed in the exchange.');
                }
            }

            const beforeUid = targetItem.uid;
            const fuse = await sendAndWait('fuse_once', { count: 1 });
            if (fuse.error) return finish(fuse.error, `Fuse for belt UID ${beforeUid} did not complete with server confirmation: ${fuse.acknowledgement?.result || fuse.error}.`);
            const replacement = state.lastUidReplacement;
            const replacementItem = replacement && state.inventory.items.find(item => item.uid === replacement.newUid && item.templateId === state.target.templateId);
            if (!replacementItem || replacement.oldUid !== beforeUid || replacement.newUid === beforeUid) {
                return finish('blocked', `Fuse was acknowledged, but a fresh replacement UID for belt ${beforeUid} was not confirmed.`);
            }
            const outcome = state.lastOutcome || {};
            const afterValues = parseCurrentStats(replacementItem.stats);

            progress.attempts.push({
                index: progress.attempts.length + 1,
                beltUidBefore: beforeUid,
                beltUidAfter: replacement.newUid,
                runeTemplateId,
                acknowledgement: clone(fuse.acknowledgement),
                outcome: clone(state.lastOutcome),
                statsAfter: replacementItem.stats,
                inventoryRevision: state.inventory.revision,
                targetRegressions: (currentPlan.effects || []).flatMap(effect => {
                    const effectId = String(effect.effectId).toLowerCase().replace(/^0x/, '');
                    const after = afterValues[effectId] ?? 0;
                    return Number(effect.current) >= Number(effect.goal) && after < Number(effect.goal)
                        ? [{ effectId: effect.effectId, before: effect.current, after, goal: effect.goal }]
                        : [];
                })
            });
            progress.currentTargetUid = replacement.newUid;
            state.lastOptimization = { ...clone(progress), status: 'running', updatedAt: Date.now() };
            // A server-confirmed EC/SN or collateral regression is an observed
            // smithmagic result, not a reason to abandon the target. Replan from
            // the confirmed replacement UID and continue; technical/ambiguous
            // acknowledgements still stop before another write.
            // Replan at the top of the loop. If another fuse is needed, it will
            // explicitly put this newly-issued belt UID back into the exchange.
        }

        const finalPlan = planResult();
        const unresolved = finalPlan.unresolvedEffectIds?.length || 0;
        const stillBelow = (finalPlan.effects || []).some(effect => effect.status === 'below_target');
        return finish(stillBelow ? (maxAttempts === null ? 'strategy_timeout' : 'batch_limit_reached') : unresolved ? 'partial' : 'target_reached',
            stillBelow ? (maxAttempts === null ? 'The strategy reached its time limit with effects still below target.' : `This analyzed batch reached ${maxAttempts} one-at-a-time fusions; call the strategy again after reviewing it.`) :
                unresolved ? `Mapped effects reached ${targetPercentOfMax}%; unresolved catalog effects remain.` :
                    `All confirmed belt effects meet the ${targetPercentOfMax}% catalog-maximum target.`, finalPlan);
    }

    function normalizeRuneName(value) {
        return String(value || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/^rune\s*/, '').replace(/[^a-z0-9]/g, '');
    }

    function resolveRuneTemplateId(type) {
        const numeric = safeInteger(type);
        if (numeric !== null) return RUNE_CATALOG[numeric] ? numeric : null;
        const requested = normalizeRuneName(type);
        if (!requested) return null;
        for (const [templateId, rune] of Object.entries(RUNE_CATALOG)) {
            if (normalizeRuneName(rune.name) === requested) return Number(templateId);
        }
        return null;
    }

    const OPPOSITE_MAP_DIRECTION = Object.freeze({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' });

    async function marketApproachCells(mapId, currentCell, requestedInteractiveCellId = null) {
        const map = await Map.get(mapId);
        if (!Array.isArray(map?.cells) || map.cells.length === 0) return { error: `Map asset ${mapId} has no decoded cells.` };
        const interactiveCells = map.cells.filter(cell => cell?.object2Interactive === true || cell?.object2_interactive === 1)
            .map(cell => safeInteger(cell.cellId)).filter(Number.isSafeInteger);
        let targetInteractiveCell = requestedInteractiveCellId === null ? null : safeInteger(requestedInteractiveCellId);
        if (targetInteractiveCell !== null) {
            if (!interactiveCells.includes(targetInteractiveCell)) return { error: `Cell ${targetInteractiveCell} is not an interactive cell on map ${mapId}.` };
        } else if (interactiveCells.length === 1) {
            targetInteractiveCell = interactiveCells[0];
        } else {
            const rememberedCell = state.lastSmithmagicTool?.mapId === mapId ? safeInteger(state.lastSmithmagicTool.cellId) : null;
            if (rememberedCell === null && !interactiveCells.length) {
                return { error: `Map ${mapId} has no asset-confirmed smithmagic interactive cell or previously observed tool-use cell.` };
            }
            if (rememberedCell !== null && interactiveCells.length > 1) {
                const distances = [];
                for (const cellId of interactiveCells) {
                    const path = Map.path({ mapId, startCell: cellId, target: rememberedCell, avoidInteractive: false, blocked: [] });
                    if (path.status === 'candidate') distances.push({ cellId, steps: path.steps });
                }
                distances.sort((a, b) => a.steps - b.steps || a.cellId - b.cellId);
                if (!distances.length || (distances[1] && distances[0].steps === distances[1].steps)) {
                    return { error: `Map ${mapId} has multiple possible smithmagic interactives and the last successful tool-use cell does not disambiguate them; supply options.interactiveCellId.` };
                }
                targetInteractiveCell = distances[0].cellId;
            } else if (rememberedCell !== null) {
                // If assets omit interaction flags, the previously observed
                // successful user cell is still a safe local approach anchor.
                targetInteractiveCell = rememberedCell;
            } else {
                return { error: `Map ${mapId} has ${interactiveCells.length} interactive cells; supply options.interactiveCellId or demonstrate the target tool once.` };
            }
        }

        const width = safeInteger(map.metadata?.width);
        if (width === null || width < 2) return { error: `Map ${mapId} is missing usable grid-width metadata.` };
        const count = map.cells.length;
        const offsets = [1, width, width * 2 - 1, width - 1, -1, -width, -(width * 2 - 1), -width + 1];
        const neighbors = [...new Set(offsets.map(offset => targetInteractiveCell + offset))]
            .filter(cellId => cellId >= 0 && cellId < count && cellId !== targetInteractiveCell)
            .filter(cellId => {
                const cell = map.cells[cellId];
                return cell && (cell.active === true || cell.active === 1) && cell.movement !== 0 &&
                    cell.object2Interactive !== true && cell.object2_interactive !== 1;
            });
        const reachable = [];
        for (const cellId of neighbors) {
            const adjacent = Map.path({ mapId, startCell: targetInteractiveCell, target: cellId, avoidInteractive: false, blocked: [] });
            if (adjacent.status !== 'candidate' || adjacent.steps !== 1) continue;
            if (Number.isInteger(currentCell)) {
                const path = Map.path({ mapId, startCell: currentCell, target: cellId });
                if (path.status !== 'candidate') continue;
            }
            reachable.push(cellId);
        }
        return reachable.length ? { mapId, interactiveCellId: targetInteractiveCell, cells: reachable } :
            { error: `No walkable adjacent cell to smithmagic interactive cell ${targetInteractiveCell} is reachable on map ${mapId}.` };
    }

    function BuyRunes(type, quantity, options = {}) {
        if (buyRunesRunning || optimizationRunning) {
            return Promise.resolve(commandResult('buy_runes', 'already_running', { reason: 'An FM action is already active.' }));
        }
        buyRunesRunning = true;
        return runBuyRunes({ ...(options || {}), type, quantity }).finally(() => { buyRunesRunning = false; });
    }

    async function runBuyRunes(request = {}) {
        const templateId = resolveRuneTemplateId(request.type);
        const requestedQuantity = safeInteger(request.quantity ?? request.qty);
        const rawMaxUnitPrice = request.maxUnitPrice;
        const maxUnitPrice = rawMaxUnitPrice === undefined || rawMaxUnitPrice === null
            ? (templateId === null ? null : (MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE))
            : safeInteger(rawMaxUnitPrice);
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 8000);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 50000);
        const mapTimeoutMs = safeInteger(request.mapTimeoutMs ?? 15000);
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 250);
        if (templateId === null) return invalid('buy_runes', 'type must be a supported rune template ID or exact rune name.');
        if (requestedQuantity === null || requestedQuantity < 1 || requestedQuantity > MAX_BUY_RUNES_PER_RUN) {
            return invalid('buy_runes', `quantity must be between 1 and ${MAX_BUY_RUNES_PER_RUN} units.`);
        }
        if (maxUnitPrice !== null && maxUnitPrice > MAX_RUNE_UNIT_PRICE) {
            return commandResult('buy_runes', 'hard_price_cap_exceeded', { templateId, requestedMaxUnitPrice: maxUnitPrice, hardMaxUnitPrice: MAX_RUNE_UNIT_PRICE, reason: 'The per-unit rune price cap is a hard limit and cannot be raised by an option.' });
        }
        if (maxUnitPrice === null || maxUnitPrice < 1) {
            return commandResult('buy_runes', 'needs_price_cap', { templateId, runeName: RUNE_CATALOG[templateId].name, reason: 'Supply a positive per-unit maxUnitPrice no greater than the hard cap.' });
        }
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 20000 ||
            totalTimeoutMs === null || totalTimeoutMs < 5000 || totalTimeoutMs > 55000 ||
            mapTimeoutMs === null || mapTimeoutMs < 1000 || mapTimeoutMs > 30000 ||
            settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 2000) {
            return invalid('buy_runes', 'Use ackTimeoutMs 1000–20000, totalTimeoutMs 5000–55000, mapTimeoutMs 1000–30000 and settleDelayMs 0–2000.');
        }

        refreshInventory();
        refreshKamas();
        const mapping = getMappingInfo();
        if (mapping.protocolStatus?.verified !== true) return commandResult('buy_runes', 'blocked', { reason: 'The active versioned Retro mapping is not verified.' });
        if (state.inventory.stale) return commandResult('buy_runes', 'blocked', { reason: 'Fresh authoritative inventory is required before buying.' });
        if (state.pending) return commandResult('buy_runes', 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
        if (state.kamas === null) return commandResult('buy_runes', 'blocked', { reason: 'Fresh Account.onStats kamas are required before buying.' });

        const startedAt = Date.now(), deadline = startedAt + totalTimeoutMs;
        const progress = {
            operation: 'buy_runes', status: 'running', templateId, runeName: RUNE_CATALOG[templateId].name,
            requestedQuantity, maxUnitPrice, startedAt, purchasedQuantity: 0, purchases: []
        };
        function finish(status, reason, fields = {}) {
            const result = { ...clone(progress), status, reason, finishedAt: Date.now(), ...clone(fields) };
            state.lastBuyRunes = clone(result);
            return commandResult('buy_runes', status, result);
        }
        function remainingMs() { return Math.max(1, deadline - Date.now()); }

        async function sendAndWait(operation, options = {}) {
            if (Date.now() >= deadline) return { error: 'total_timeout', reason: 'The bounded purchase run time expired.' };
            if (state.pending) return { error: 'blocked', reason: `A ${state.pending.operation} operation is already pending.` };
            const initiatedAt = Date.now();
            const sent = await sendMapped(operation, options);
            if (sent.status !== 'awaiting_server_ack') return { error: sent.status, reason: sent.reason || sent.blocker?.reason || `${operation} did not send.`, response: sent };
            const pendingSentAt = state.pending?.sentAt ?? initiatedAt;
            const ack = await waitForPendingAck(operation, pendingSentAt, Math.min(ackTimeoutMs, remainingMs()));
            if (ack.result === 'ack_timeout') return { error: 'ack_timeout', reason: `${operation} was not acknowledged before timeout.`, ack };
            if (ack.result === 'server_rejected') return { error: 'server_rejected', reason: `${operation} was rejected by the server.`, ack };
            if (settleDelayMs) await delay(settleDelayMs);
            refreshInventory();
            refreshKamas();
            return { error: null, ack };
        }

        async function getMapPosition() {
            const status = await Map.status();
            const worldState = status?.worldState;
            const mapId = safeInteger(worldState?.currentMapId);
            const position = worldState?.connectionPosition;
            if (mapId === null || !position || position.stale === true ||
                safeInteger(position.mapId) !== mapId || safeInteger(position.cellId) === null) {
                throw new Error('A fresh client-correlated map position is required for BuyRunes navigation.');
            }
            return { mapId, cellId: safeInteger(position.cellId) };
        }

        async function leaveSmithmagicMap(originMapId) {
            if (state.exchangeOpen) {
                const closed = await sendAndWait('close');
                if (closed.error) return { error: closed.error, reason: `Could not close the smithmagic exchange before leaving: ${closed.reason}` };
                if (state.exchangeOpen) return { error: 'blocked', reason: 'The smithmagic exchange remains open.' };
            }
            const exitData = await Map.exitCells(originMapId);
            if (exitData?.status !== 'loaded' || !Array.isArray(exitData.candidates)) {
                return { error: 'exit_data_unavailable', reason: `No loaded exit candidates for smithmagic map ${originMapId}.` };
            }
            const candidates = exitData.candidates.filter(item => item.kind === 'directional_candidate' && OPPOSITE_MAP_DIRECTION[item.direction]);
            if (!candidates.length) return { error: 'no_exit', reason: `Map ${originMapId} has no usable directional exit candidate.` };
            const chosenDirection = candidates[Math.floor(Math.random() * candidates.length)].direction;
            const expectedMarketMapId = safeInteger(request.marketMapId ?? state.marketMapId);
            const transition = await Map.changeMap({
                direction: chosenDirection,
                ...(expectedMarketMapId === null ? {} : { targetMapId: expectedMarketMapId }),
                timeoutMs: Math.min(mapTimeoutMs, remainingMs())
            });
            const arrivedMapId = safeInteger(transition?.result?.mapId ?? transition?.toMapId);
            if (transition?.result?.status !== 'map_changed' || arrivedMapId === null) {
                return { error: 'exit_unconfirmed', reason: 'The selected exit did not produce a confirmed map arrival.', transition };
            }
            state.marketRoute = {
                originMapId, marketMapId: arrivedMapId, exitDirection: chosenDirection,
                returnDirection: OPPOSITE_MAP_DIRECTION[chosenDirection], observedAt: Date.now()
            };
            state.smithMagicMapId = originMapId;
            state.marketMapId = arrivedMapId;
            return { mapId: arrivedMapId, exitDirection: chosenDirection, returnDirection: OPPOSITE_MAP_DIRECTION[chosenDirection], transition };
        }

        async function returnToSmithmagicMap(originMapId, returnDirection) {
            const current = await getMapPosition();
            if (current.mapId === originMapId) return { mapId: originMapId, alreadyThere: true };
            if (!returnDirection) return { error: 'return_route_unknown', reason: 'The recorded departure direction cannot be reversed safely.' };
            const transition = await Map.changeMap({
                direction: returnDirection, targetMapId: originMapId,
                timeoutMs: Math.min(mapTimeoutMs, remainingMs())
            });
            const arrivedMapId = safeInteger(transition?.result?.mapId ?? transition?.toMapId);
            if (transition?.result?.status !== 'map_changed' || arrivedMapId !== originMapId) {
                return { error: 'return_unconfirmed', reason: `The reverse exit did not confirm return to smithmagic map ${originMapId}.`, transition };
            }
            return { mapId: arrivedMapId, direction: returnDirection, transition };
        }

        async function finishAtSmithmagicMap(status, reason, fields = {}) {
            if (state.pending) return finish('blocked', `Cannot safely leave the market while ${state.pending.operation} is awaiting acknowledgement.`, fields);
            if (state.marketOpen) {
                const closed = await sendAndWait('close');
                if (closed.error) return finish(closed.error, `Could not close the market exchange: ${closed.reason}`, fields);
            }
            const returned = await returnToSmithmagicMap(progress.smithmagicMapId, progress.returnDirection);
            if (returned.error) return finish(returned.error, returned.reason, { ...fields, return: returned });
            const position = await getMapPosition();
            const approaches = await marketApproachCells(progress.smithmagicMapId, position.cellId,
                safeInteger(request.interactiveCellId) ?? progress.interactiveCellId ?? null);
            if (approaches.error) return finish('returned_but_no_interactive_path', approaches.error, { ...fields, return: returned });
            const approachCell = approaches.cells[Math.floor(Math.random() * approaches.cells.length)];
            if (approachCell === position.cellId) {
                return finish(status, reason, { ...fields, return: returned, finalMapId: progress.smithmagicMapId, finalCellId: approachCell });
            }
            const movement = await Map.move({ target: approachCell, mapId: progress.smithmagicMapId, timeoutMs: Math.min(mapTimeoutMs, remainingMs()) });
            if (movement.phase !== 'completed' || !['completed', 'already_at_target'].includes(movement.result?.status)) {
                return finish('returned_but_not_near_interactive', 'Returned to the smithmagic map but the final nearby cell move was not confirmed.', { ...fields, return: returned, movement });
            }
            return finish(status, reason, { ...fields, return: returned, finalMapId: progress.smithmagicMapId, finalCellId: movement.result?.cellId ?? approachCell });
        }

        try {
            const mapPosition = await getMapPosition();
            const requestedOrigin = safeInteger(request.smithmagicMapId);
            const hintedMarketMap = safeInteger(request.marketMapId ?? state.marketMapId);
            const originMapId = requestedOrigin ?? state.smithMagicMapId ?? state.lastSmithmagicTool?.mapId ??
                state.marketRoute?.originMapId ?? ((state.marketOpen || mapPosition.mapId === hintedMarketMap) ? null : mapPosition.mapId);
            if (originMapId === null) return finish('needs_smithmagic_map', 'Supply smithmagicMapId or first open the belt tool so its current map is observed.');
            progress.smithmagicMapId = originMapId;

            const knownMarketMap = hintedMarketMap ?? state.marketRoute?.marketMapId;
            const returnDirection = request.returnDirection || state.marketRoute?.returnDirection ||
                (state.marketRoute?.exitDirection ? OPPOSITE_MAP_DIRECTION[state.marketRoute.exitDirection] : null);
            const atMarketMap = state.marketOpen || (knownMarketMap !== null && mapPosition.mapId === knownMarketMap) || mapPosition.mapId !== originMapId;
            if (atMarketMap && mapPosition.mapId !== originMapId && !returnDirection) {
                return finish('needs_return_route', 'Already away from smithmagic, but the route back is unknown; supply returnDirection or perform one BuyRunes run from smithmagic first.');
            }
            const preflight = await marketApproachCells(originMapId,
                mapPosition.mapId === originMapId ? mapPosition.cellId : null,
                safeInteger(request.interactiveCellId));
            if (preflight.error) return finish('blocked', preflight.error);
            progress.interactiveCellId = preflight.interactiveCellId;
            if (!atMarketMap) {
                const left = await leaveSmithmagicMap(originMapId);
                if (left.error) return finish(left.error, left.reason);
                progress.marketMapId = left.mapId;
                progress.exitDirection = left.exitDirection;
                progress.returnDirection = left.returnDirection;
            } else {
                progress.marketMapId = mapPosition.mapId;
                state.marketMapId = mapPosition.mapId;
                progress.returnDirection = returnDirection;
            }

            if (!state.marketOpen) {
                const opened = await sendAndWait('open_market', { requestType: 1, targetId: -1, marketMapId: progress.marketMapId });
                if (opened.error) {
                    if (state.pending) return finish(opened.error, `Opening the NPC Big Store failed: ${opened.reason}`);
                    return finishAtSmithmagicMap(opened.error, `Opening the NPC Big Store failed: ${opened.reason}`);
                }
                if (!state.marketOpen) return finish('blocked', 'The server did not confirm the Big Store exchange open.');
            }

            const categoryFresh = state.marketTypeId === RUNE_MARKET_ITEM_TYPE &&
                state.marketTypeTemplates.includes(templateId) && Date.now() - (state.marketOpenedAt || 0) < 120000;
            if (!categoryFresh) {
                const listedType = await sendAndWait('market_type_list', { typeId: RUNE_MARKET_ITEM_TYPE });
                if (listedType.error) {
                    if (state.pending) return finish(listedType.error, `Rune market type listing failed: ${listedType.reason}`);
                    return finishAtSmithmagicMap(listedType.error, `Rune market type listing failed: ${listedType.reason}`);
                }
            }
            if (state.marketTypeId !== RUNE_MARKET_ITEM_TYPE || !state.marketTypeTemplates.includes(templateId)) {
                return finishAtSmithmagicMap('rune_not_listed', `Rune template ${templateId} was not present in the server's rune-category list.`);
            }

            for (let unit = 0; unit < requestedQuantity; unit += 1) {
                if (Date.now() >= deadline) {
                    if (state.pending) return finish('total_timeout', 'The run reached its time limit with an operation still awaiting acknowledgement.');
                    return finishAtSmithmagicMap('total_timeout', 'Stopped at the bounded purchase runtime.');
                }
                if (state.pending) return finish('blocked', `A ${state.pending.operation} request remains pending.`);
                let listing = state.marketListings;
                if (!listing || listing.templateId !== templateId || Date.now() - listing.observedAt > 5000) {
                    const listed = await sendAndWait('market_items_list', { templateId });
                    if (listed.error) return finish(listed.error, `Listing rune offers failed: ${listed.reason}`);
                    listing = state.marketListings;
                }
                if (!listing || listing.templateId !== templateId) return finishAtSmithmagicMap('listing_unavailable', 'The server did not provide a current item listing.');

                if (!state.marketAveragePrice || state.marketAveragePrice.templateId !== templateId ||
                    Date.now() - state.marketAveragePrice.observedAt > 30000) {
                    const average = await sendAndWait('market_average_price', { templateId });
                    if (average.error) {
                        if (state.pending) return finish(average.error, `Average-price request failed: ${average.reason}`);
                        return finishAtSmithmagicMap(average.error, `Average-price request failed: ${average.reason}`);
                    }
                }
                progress.marketAveragePrice = state.marketAveragePrice?.averagePrice ?? progress.marketAveragePrice ?? null;

                const offers = (listing.offers || []).filter(offer => offer.templateId === templateId &&
                    Number.isSafeInteger(offer.listingUid) && offer.priceTiers?.length &&
                    Number.isSafeInteger(offer.priceTiers[0].price) && offer.priceTiers[0].price > 0)
                    .map(offer => ({ listingUid: offer.listingUid, unitPrice: offer.priceTiers[0].price, stats: offer.stats }))
                    .sort((a, b) => a.unitPrice - b.unitPrice || a.listingUid - b.listingUid);
                if (!offers.length) return finishAtSmithmagicMap('out_of_stock', `No one-unit market offer was available for rune template ${templateId}.`, {
                    marketAveragePrice: progress.marketAveragePrice
                });
                const cheapest = offers[0];
                if (cheapest.unitPrice > maxUnitPrice) {
                    return finishAtSmithmagicMap('price_cap_exceeded', `Cheapest one-unit offer is ${cheapest.unitPrice} kamas, above the ${maxUnitPrice} cap. No purchase was sent.`, {
                        observedOffer: cheapest, marketAveragePrice: progress.marketAveragePrice
                    });
                }
                const cashAvailable = exploreBudgetRemaining();
                if (cashAvailable === null || cheapest.unitPrice > cashAvailable) {
                    return finishAtSmithmagicMap('budget_exhausted', `The cheapest eligible unit costs ${cheapest.unitPrice} kamas, but only ${cashAvailable ?? 0} Explore Budget kamas are available. No purchase was sent.`, {
                        observedOffer: cheapest, cashAvailable: cashAvailable ?? 0, marketAveragePrice: progress.marketAveragePrice
                    });
                }

                const bought = await sendAndWait('buy_rune', {
                    templateId, listingUid: cheapest.listingUid, quantity: 1,
                    price: cheapest.unitPrice, maxUnitPrice
                });
                if (bought.error) {
                    if (state.pending) return finish(bought.error, `Rune purchase was not confirmed: ${bought.reason}. Do not blindly retry; the request may still be pending.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                    return finishAtSmithmagicMap(bought.error, `Rune purchase was not confirmed: ${bought.reason}.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                }
                if (bought.ack.result !== 'purchase_confirmed') {
                    return finishAtSmithmagicMap('purchase_confirmation_mismatch', 'The inventory and/or kamas delta did not exactly match the observed one-unit purchase price; stopped without retrying.', {
                        lastAcknowledgement: bought.ack, marketAveragePrice: progress.marketAveragePrice
                    });
                }
                progress.purchasedQuantity += 1;
                progress.purchases.push({
                    index: progress.purchasedQuantity, listingUid: cheapest.listingUid,
                    quantity: 1, unitPrice: cheapest.unitPrice, acknowledgement: clone(bought.ack)
                });
                state.marketListings = null;
                state.marketAveragePrice = null;
            }

            return finishAtSmithmagicMap('completed', `Bought ${progress.purchasedQuantity} ${RUNE_CATALOG[templateId].name} at or below ${maxUnitPrice} kamas each, returned to the smithmagic map, and moved near its interactive.`, {
                marketAveragePrice: progress.marketAveragePrice
            });
        } catch (error) {
            return finish('blocked', String(error?.message || error));
        }
    }

    function maybeFinishPending() {
        const pending = state.pending;
        if (!pending || !pending.acknowledgedAt) return;
        if (pending.operation === 'fuse_once' && !pending.craftResult) return;
        const serverRejected = pending.craftResult?.responseAccepted === false;
        const replacement = state.lastUidReplacement;
        const replacementObserved = pending.operation === 'fuse_once' &&
            !!pending.before?.belt && state.inventory.revision > (pending.before.inventoryRevision ?? -1) &&
            replacement?.templateId === pending.before.belt.templateId && replacement.oldUid === pending.before.belt.uid &&
            replacement.newUid !== replacement.oldUid &&
            state.inventory.items.some(item => item.uid === replacement.newUid && item.templateId === pending.before.belt.templateId);
        if (pending.operation === 'fuse_once' && !serverRejected && !replacementObserved) return;
        let purchaseResult = null;
        if (pending.operation === 'buy_rune') {
            const expected = pending.expectedPurchase;
            const currentQuantity = itemsForTemplate(expected.templateId).reduce((sum, item) => sum + item.quantity, 0);
            const currentKamas = refreshKamas();
            if (!pending.marketServerAckAt || state.inventory.revision <= pending.before.inventoryRevision ||
                currentQuantity < pending.before.quantity + expected.quantity || pending.before.kamas === null ||
                currentKamas === null || currentKamas >= pending.before.kamas) return;
            const charged = pending.before.kamas - currentKamas;
            purchaseResult = charged === expected.price * expected.quantity ? 'purchase_confirmed' : 'purchase_confirmation_mismatch';
            pending.chargedKamas = charged;
            pending.inventoryQuantityAfter = currentQuantity;
            pending.kamasAfter = currentKamas;
        }
        if (pending.operation === 'fuse_once') {
            const after = currentFusionSnapshot();
            state.lastEvidence = compactFusionEvidence(pending.before, after, pending.craftResult, pending.sentAt);
            const classification = applyFusionClassification(state.lastEvidence, pending.craftResult);
            if (classification) state.lastOutcome = { ...(state.lastOutcome || {}), ...classification, status: 'classified_from_effect_delta' };
            if (state.exploreBudget?.active) {
                for (const exchanged of pending.before?.exchangeItems || []) {
                    const templateId = safeInteger(exchanged.templateId);
                    if (templateId === null || !RUNE_CATALOG[templateId]) continue;
                    const used = safeInteger(exchanged.quantity) ?? 0;
                    if (!used) continue;
                    state.exploreBudget.consumedRunes[templateId] = (state.exploreBudget.consumedRunes[templateId] || 0) + used;
                    state.exploreBudget.ledger.push({
                        type: 'rune_consumed', templateId, name: RUNE_CATALOG[templateId].name,
                        quantity: used, beltUid: pending.before?.belt?.uid ?? null, at: Date.now()
                    });
                }
                persistExploreBudget();
            }
        }
        if (pending.operation === 'buy_rune' && purchaseResult === 'purchase_confirmed' && state.exploreBudget?.active) {
            const expected = pending.expectedPurchase;
            const templateId = String(expected.templateId);
            const chargedKamas = safeInteger(pending.chargedKamas) ?? 0;
            state.exploreBudget.spentKamas += chargedKamas;
            state.exploreBudget.purchasedRunes[templateId] = (state.exploreBudget.purchasedRunes[templateId] || 0) + expected.quantity;
            state.exploreBudget.ledger.push({
                type: 'rune_purchase', templateId: expected.templateId, name: RUNE_CATALOG[expected.templateId]?.name || null,
                quantity: expected.quantity, unitPrice: expected.price, chargedKamas, kamasAfter: pending.kamasAfter,
                at: Date.now()
            });
            persistExploreBudget();
        }
        state.lastAcknowledgement = {
            operation: pending.operation, acknowledgedAt: pending.acknowledgedAt,
            result: pending.operation === 'open_belt' ? 'open_confirmed' :
                pending.operation === 'open_market' ? 'market_open_confirmed' :
                    pending.operation === 'close' ? 'closed' :
                        pending.operation === 'buy_rune' ? purchaseResult :
                            ['put_item', 'put_rune', 'remove_item'].includes(pending.operation) ? 'item_movement_acknowledged' :
                                (pending.outcome || state.lastOutcome?.code || (pending.operation === 'fuse_once' ? (serverRejected ? 'server_rejected' : 'completed_unclassified') : 'acknowledged')),
            ...(pending.operation === 'open_belt' ? { evidence: 'ECK3|3;164' } : {}),
            ...(pending.operation === 'open_market' ? { evidence: 'ECK11|1,10,100;78;...' } : {}),
            ...(pending.operation === 'buy_rune' ? {
                templateId: pending.expectedPurchase.templateId, listingUid: pending.expectedPurchase.listingUid,
                quantity: pending.expectedPurchase.quantity, price: pending.expectedPurchase.price,
                chargedKamas: pending.chargedKamas, kamasAfter: pending.kamasAfter,
                inventoryQuantityAfter: pending.inventoryQuantityAfter
            } : {})
        };
        state.pending = null;
        if (pending.operation === 'fuse_once' && replacementObserved) {
            state.exchangeItems = {};
            state.runeFuseWindow = null;
            state.lastRuneFuseDelayMs = null;
        }
        if (pending.operation === 'open_market') state.marketOpen = true;
        if (pending.operation === 'close') state.marketOpen = false;
        if (pending.operation === 'buy_rune') state.lastMarketPurchase = clone(state.lastAcknowledgement);
        settlePendingAckWaiters(pending.operation, state.lastAcknowledgement);
        pushHistory({ event: 'operation_confirmed', operation: state.lastAcknowledgement.operation, result: state.lastAcknowledgement.result });
    }

    function handleAck(packet) {
        if (matchingAck(packet, ROUTES.openAck) && packet.raw === 'ECK3|3;164' && packet.ok !== false) {
            state.exchangeOpen = true;
            state.exchangeOpenedAt = Date.now();
            state.smithMagicMapId ??= currentMapIdFromCache();
            state.lastAcknowledgement = { operation: 'open_belt', acknowledgedAt: state.exchangeOpenedAt, result: 'open_confirmed', evidence: 'ECK3|3;164' };
            if (state.pending?.operation === 'open_belt') {
                state.pending.acknowledgedAt = state.exchangeOpenedAt;
                maybeFinishPending();
            }
            pushHistory({ event: 'exchange_open_confirmed', evidence: 'ECK3|3;164' });
            return;
        }
        if (matchingAck(packet, ROUTES.openAck) && packet.ok !== false && /^ECK11\|/.test(String(packet.raw || ''))) {
            state.marketOpen = true;
            state.marketOpenedAt = Date.now();
            state.marketMapId = state.pending?.marketMapId ?? currentMapIdFromCache() ?? state.marketMapId;
            if (state.pending?.operation === 'open_market') {
                state.pending.acknowledgedAt = state.marketOpenedAt;
                maybeFinishPending();
            } else {
                state.lastAcknowledgement = {
                    operation: 'open_market', acknowledgedAt: state.marketOpenedAt,
                    result: 'market_open_confirmed', evidence: 'ECK11'
                };
            }
            pushHistory({ event: 'market_open_confirmed', evidence: 'ECK11' });
            return;
        }
        if (matchingAck(packet, ROUTES.closeAck) && packet.ok !== false) {
            state.exchangeOpen = false;
            state.exchangeItems = {};
            state.runeFuseWindow = null;
            state.lastRuneFuseDelayMs = null;
            state.marketOpen = false;
            state.lastAcknowledgement = { operation: 'close', acknowledgedAt: Date.now(), result: 'closed' };
            if (state.pending?.operation === 'close') {
                state.pending.acknowledgedAt = state.lastAcknowledgement.acknowledgedAt;
                maybeFinishPending();
            }
            pushHistory({ event: 'exchange_closed' });
            return;
        }
        if (packet?.fromType === 'server' && packet.ok === false && state.pending?.operation === 'buy_rune' &&
            matchingAck(packet, ROUTES.marketItemsMovement)) {
            const rejected = state.pending;
            state.pending = null;
            state.lastAcknowledgement = {
                operation: 'buy_rune', result: 'server_rejected', acknowledgedAt: Date.now(),
                listingUid: rejected.expectedPurchase?.listingUid, templateId: rejected.expectedPurchase?.templateId
            };
            settlePendingAckWaiters('buy_rune', state.lastAcknowledgement);
            return;
        }
        if (packet?.fromType === 'server' && packet.ok !== false && state.pending?.operation === 'market_type_list' &&
            matchingAck(packet, ROUTES.marketTypeList)) {
            state.marketTypeId = safeInteger(packet.typeId);
            state.marketTypeTemplates = Array.isArray(packet.templateIds) ? packet.templateIds.map(safeInteger).filter(Number.isSafeInteger) : [];
            state.pending.acknowledgedAt = Date.now();
            maybeFinishPending();
            return;
        }
        if (packet?.fromType === 'server' && packet.ok !== false && state.pending?.operation === 'market_items_list' &&
            matchingAck(packet, ROUTES.marketItemsList)) {
            state.marketListings = {
                templateId: safeInteger(packet.templateId), offers: clone(packet.offers || []), observedAt: Date.now()
            };
            state.pending.acknowledgedAt = Date.now();
            maybeFinishPending();
            return;
        }
        if (packet?.fromType === 'server' && packet.ok !== false && state.pending?.operation === 'market_average_price' &&
            matchingAck(packet, ROUTES.marketAveragePrice)) {
            state.marketAveragePrice = {
                templateId: safeInteger(packet.templateId), averagePrice: safeInteger(packet.averagePrice), observedAt: Date.now()
            };
            state.pending.acknowledgedAt = Date.now();
            maybeFinishPending();
            return;
        }
        if (packet?.fromType === 'server' && state.pending?.operation === 'buy_rune' &&
            matchingAck(packet, ROUTES.marketItemsMovement)) {
            const listingUid = safeInteger(packet.listingUid);
            if (listingUid !== state.pending.expectedPurchase?.listingUid) return;
            state.marketServerMovement = clone(packet);
            state.pending.marketServerAckAt ||= Date.now();
            state.pending.acknowledgedAt ||= Date.now();
            maybeFinishPending();
            return;
        }
        if (matchingAck(packet, ROUTES.fuseAck) && packet.ok !== false && state.pending?.operation === 'fuse_once') {
            state.pending.acknowledgedAt = Date.now();
            maybeFinishPending();
            return;
        }
        if (matchingAck(packet, ROUTES.moveAck)) {
            if (packet.ok === false) {
                if (state.pending && ['put_item', 'put_rune', 'remove_item'].includes(state.pending.operation)) {
                    const rejected = state.pending;
                    state.pending = null;
                    state.lastAcknowledgement = { operation: packet.handler, result: 'server_rejected', observedAt: Date.now() };
                    settlePendingAckWaiters(rejected.operation, {
                        ...state.lastAcknowledgement, operation: rejected.operation, acknowledgedAt: state.lastAcknowledgement.observedAt
                    });
                }
                return;
            }
            const movement = String(packet.payload || '').match(/^(?:O)?([+-])(\d+)(?:\|(\d+))?$/i);
            if (!movement) return;
            const sign = movement[1], uid = Number(movement[2]), ackQuantity = movement[3] === undefined ? null : Number(movement[3]);
            const pending = state.pending && ['put_item', 'put_rune', 'remove_item'].includes(state.pending.operation) ? state.pending : null;
            const expected = pending?.expectedItemMovement;
            if (pending && (!expected || sign !== expected.sign || uid !== expected.uid)) return;
            const inventoryItem = state.inventory.items.find(item => item.uid === uid);
            const templateId = expected?.templateId ?? inventoryItem?.templateId ?? state.exchangeItems[String(uid)]?.templateId;
            if (templateId === null || templateId === undefined) { state.inventory.stale = true; return; }
            const key = String(uid);
            const acknowledgedAt = Date.now();
            if (movement[1] === '+') {
                const quantity = ackQuantity ?? expected?.quantity;
                if (quantity === null || quantity === undefined) return;
                state.exchangeItems[key] = { uid, templateId, quantity, acknowledgedAt };
                if (RUNE_CATALOG[templateId]) scheduleRuneFuseWindow(uid, templateId, quantity, acknowledgedAt);
            } else {
                const existing = state.exchangeItems[key];
                if (pending) {
                    if (existing && existing.quantity > expected.quantity) existing.quantity -= expected.quantity;
                    else delete state.exchangeItems[key];
                    if (state.exchangeItems[key]) state.exchangeItems[key].acknowledgedAt = acknowledgedAt;
                } else if (ackQuantity === null) delete state.exchangeItems[key];
                else return;
                state.runeFuseWindow = null;
                state.lastRuneFuseDelayMs = null;
            }
            if (pending) {
                pending.acknowledgedAt = acknowledgedAt;
                state.lastAcknowledgement = {
                    operation: pending.operation, acknowledgedAt, result: 'item_movement_acknowledged', templateId, uid,
                    quantity: pending.expectedItemMovement.quantity
                };
                maybeFinishPending();
            } else {
                state.lastAcknowledgement = { operation: 'manual_item_movement', acknowledgedAt, result: 'item_movement_acknowledged', templateId, uid, quantity: ackQuantity };
            }
        }
    }

    function observeManualFusionRequest(packet) {
        if (packet?.fromType !== 'client' || packet.manager !== 'Exchange' || packet.handler !== 'onReady' ||
            packet.message !== 'ExchangeReadyMessage' || state.pending) return;
        state.pending = {
            operation: 'fuse_once', manual: true, before: currentFusionSnapshotLocal(), sentAt: Date.now(),
            acknowledgedAt: null, outcome: null, craftResult: null
        };
        pushHistory({ event: 'manual_fusion_request_observed', route: 'Exchange.onReady' });
    }

    function applyItemMutation(packet) {
        if (packet?.fromType !== 'server' || !packet.manager || packet.manager !== 'Items') return;
        const routeName = `${packet.manager}.${packet.handler || ''}`;
        if (!ROUTES.inventory.includes(routeName)) return;
        const worldInventory = currentWorldInventory();
        if (!worldInventory && state.inventory.stale) return;

        const oldSelected = selectedTargetItemLocal();
        const replacementCandidates = [];
        let replacementEvidence = null;
        if (routeName === 'Items.onAdd' || routeName === 'Items.onChange') {
            const mutationItems = retroInventoryMutationItems(packet, routeName);
            if (!Array.isArray(mutationItems)) { state.inventory.stale = true; return; }
            for (const rawItem of mutationItems) {
                if (rawItem?.kind === 'G') continue;
                const item = itemCopy(rawItem);
                if (!item) { state.inventory.stale = true; continue; }
                const index = state.inventory.items.findIndex(current => current.uid === item.uid);
                if (index >= 0) {
                    const previous = state.inventory.items[index];
                    item.name ||= previous.name;
                    item.type ??= previous.type;
                    item.level ??= previous.level;
                    state.inventory.items[index] = item;
                }
                else {
                    if (item.templateId === state.target.templateId) {
                        item.name ||= state.target.name;
                        item.type ??= state.target.type;
                    } else if (RUNE_CATALOG[item.templateId] || UNRESOLVED_RUNE_TEMPLATES[item.templateId]) {
                        item.name ||= RUNE_CATALOG[item.templateId]?.name || 'Rune Do';
                        item.type ??= 78;
                    }
                    state.inventory.items.push(item);
                    if (state.replacementWatch && item.templateId === state.target.templateId && item.uid !== state.replacementWatch.oldUid) replacementCandidates.push(item);
                }
            }
            if (state.replacementWatch && replacementCandidates.length === 1) {
                const item = replacementCandidates[0];
                state.selectedItemUid = item.uid;
                state.lastUidReplacement = { templateId: state.target.templateId, oldUid: state.replacementWatch.oldUid, newUid: item.uid, observedAt: Date.now() };
                replacementEvidence = { before: state.replacementWatch.before, outcome: null, startedAt: state.replacementWatch.startedAt };
                state.replacementWatch = null;
            } else if (state.replacementWatch && replacementCandidates.length > 1) {
                state.lastUidReplacement = { templateId: state.target.templateId, oldUid: state.replacementWatch.oldUid, newUid: null, status: 'ambiguous_replacement', observedAt: Date.now() };
                state.replacementWatch = null;
            }
        } else if (routeName === 'Items.onRemove') {
            const uid = retroPacketInteger(packet, 'uid', 0);
            const index = uid === null ? -1 : state.inventory.items.findIndex(item => item.uid === uid);
            if (index < 0) { state.inventory.stale = true; return; }
            const removed = state.inventory.items[index];
            if (state.selectedItemUid === removed.uid && removed.templateId === state.target.templateId) {
                state.replacementWatch = { oldUid: removed.uid, before: currentFusionSnapshotLocal(), startedAt: Date.now() };
                state.selectedItemUid = null;
            }
            state.inventory.items.splice(index, 1);
        } else if (routeName === 'Items.onQuantity') {
            const uid = retroPacketInteger(packet, 'uid', 0), quantity = retroPacketInteger(packet, 'quantity', 1);
            const item = state.inventory.items.find(current => current.uid === uid);
            if (!item || quantity === null) { state.inventory.stale = true; return; }
            if (quantity <= 0) state.inventory.items = state.inventory.items.filter(current => current.uid !== uid);
            else item.quantity = quantity;
        } else if (routeName === 'Items.onMovement') {
            const uid = retroPacketInteger(packet, 'uid', 0), position = retroPacketInteger(packet, 'position', 1) ?? -1;
            const item = state.inventory.items.find(current => current.uid === uid);
            if (!item) { state.inventory.stale = true; return; }
            item.position = position;
        }
        state.inventory.revision += 1;
        state.inventory.lastMutation = { route: routeName, observedAt: Date.now() };
        if (replacementEvidence) {
            state.lastEvidence = compactFusionEvidence(replacementEvidence.before, currentFusionSnapshotLocal(), replacementEvidence.outcome, replacementEvidence.startedAt);
            if (state.lastOutcome?.observedAt && state.lastEvidence.startedAt !== null && state.lastOutcome.observedAt >= state.lastEvidence.startedAt) {
                const classification = applyFusionClassification(state.lastEvidence, state.lastOutcome);
                if (classification) state.lastOutcome = { ...(state.lastOutcome || {}), ...classification, status: 'classified_from_effect_delta' };
            }
        }
        if (['fuse_once', 'buy_rune'].includes(state.pending?.operation)) maybeFinishPending();
        if (oldSelected && !selectedTargetItemLocal() && !state.replacementWatch) state.selectedItemUid = null;
        pushHistory({ event: 'inventory_mutation', route: routeName, revision: state.inventory.revision });
    }

    function observeSmithmagicTool(packet) {
        if (packet?.fromType !== 'client' || packet.manager !== 'GameActions' || packet.handler !== 'onActions' ||
            safeInteger(packet.actionCode) !== 500 || safeInteger(packet.skillId) !== 164) return;
        const interactiveElementId = safeInteger(packet.interactiveElementId);
        if (interactiveElementId === null || interactiveElementId < 0) return;
        const mapId = currentMapIdFromCache();
        const world = cachedWorldState();
        const position = world?.retro?.position ?? world?.character?.position;
        const cellId = position && position.mapId === mapId && position.stale !== true ? safeInteger(position.cellId) : null;
        state.lastSmithmagicTool = { interactiveElementId, skillId: 164, mapId, cellId, observedAt: Date.now() };
        if (mapId !== null) state.smithMagicMapId = mapId;
    }

    function observeMarketState(packet) {
        if (packet?.fromType !== 'server') return;
        if (matchingAck(packet, ROUTES.marketTypeList)) {
            state.marketTypeId = safeInteger(packet.typeId);
            state.marketTypeTemplates = Array.isArray(packet.templateIds) ? packet.templateIds.map(safeInteger).filter(Number.isSafeInteger) : [];
        } else if (matchingAck(packet, ROUTES.marketItemsList)) {
            state.marketListings = { templateId: safeInteger(packet.templateId), offers: clone(packet.offers || []), observedAt: Date.now() };
        } else if (matchingAck(packet, ROUTES.marketAveragePrice)) {
            state.marketAveragePrice = { templateId: safeInteger(packet.templateId), averagePrice: safeInteger(packet.averagePrice), observedAt: Date.now() };
        } else if (matchingAck(packet, ROUTES.marketItemsMovement)) {
            state.marketServerMovement = clone(packet);
        }
    }

    function recordKamas(packet) {
        if (packet?.fromType !== 'server' || packet.manager !== 'Account' || packet.handler !== 'onStats') return;
        const kamas = safeInteger(packet.kamas);
        if (kamas === null) return;
        state.kamas = kamas;
        state.kamasObservedAt = Date.now();
        if (state.pending?.operation === 'buy_rune') maybeFinishPending();
    }

    function observePacket(packet) {
        try {
            if (packet?.fromType === 'server' && packet.manager === 'Account' && packet.handler === 'onCharacterSelected') {
                const seeded = resetForCharacterSelection(packet);
                pushHistory({ event: 'character_selected_inventory', parsed: seeded });
            }
            observeSmithmagicTool(packet);
            observeManualFusionRequest(packet);
            applyItemMutation(packet);
            observeMarketState(packet);
            handleAck(packet);
            recordInfoMessage(packet);
            recordOutcome(packet);
            recordKamas(packet);
        } catch (error) {
            Debug.warn('Retro Smithmagic observer: ' + String(error?.message || error));
        }
    }

    Net.any(observePacket);

    function normalizeEffectId(value) {
        if (Number.isSafeInteger(value) && value >= 0) return value.toString(16);
        if (typeof value === 'string') {
            const match = value.trim().match(/^(?:0x)?([0-9a-f]+)$/i);
            if (match) return parseInt(match[1], 16).toString(16);
        }
        return null;
    }

    function effectPlans(belt) {
        const currentValues = parseCurrentStats(belt?.stats || '');
        const templateById = {};
        for (const effect of targetTemplateEffects()) templateById[effect.effectId] = effect;
        const runesAvailable = runeQuantities();
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? 100;
        const plans = [];
        for (const effectId of state.target.effectIds) {
            const natural = templateById[effectId];
            const verified = VERIFIED_EFFECTS[effectId];
            if (!natural) {
                plans.push({ effectId: `0x${effectId}`, status: 'unresolved', reason: 'Effect is not in the selected item catalog statsTemplate.' });
                continue;
            }
            if (!verified) {
                plans.push({ effectId: `0x${effectId}`, min: natural.min, max: natural.max, status: 'unresolved', reason: 'Retro catalog effect name/rune mapping is not confirmed.' });
                continue;
            }
            // items.json defines which effects belong to the template. If the
            // instance wire omits one of those effects, that instance has 0 of
            // it; it does not mean the template lacks the effect.
            const current = currentValues[effectId] ?? 0;
            const goal = Math.max(natural.min, Math.ceil(natural.max * targetPercentOfMax / 100));
            const runeChoices = verified.runes.filter(rune => current + rune.value <= natural.max)
                .map(rune => ({ ...rune, available: runesAvailable[rune.templateId] || 0 }))
                .sort((a, b) => Number(b.available > 0) - Number(a.available > 0) || b.value - a.value);
            const nextRune = current < goal && runeChoices.length ? runeChoices[0] : null;
            plans.push({
                effectId: `0x${effectId}`, name: verified.name, min: natural.min, max: natural.max, goal, current,
                status: current >= goal ? 'at_target' : nextRune ? 'below_target' : 'no_legal_increment',
                nextRune: nextRune ? {
                    templateId: nextRune.templateId, name: nextRune.name,
                    value: nextRune.value, available: nextRune.available
                } : null,
                runeChoices: runeChoices.map(rune => ({ templateId: rune.templateId, name: rune.name, value: rune.value, available: rune.available }))
            });
        }
        return plans;
    }

    function parseInventoryHint(hint) {
        const parsed = { templateId: null, nameContains: null, criteria: [] };
        if (typeof hint !== 'string' || !hint.trim()) return parsed;
        if (/rasboulaire/i.test(hint)) {
            parsed.templateId = EXAMPLE_BELT_TEMPLATE_ID;
            parsed.nameContains = 'rasboulaire';
        }
        const vitality = hint.match(/\b(?:vita(?:lity)?|vitalit[eé])\s*[:=]?\s*(\d+)\b/i);
        if (vitality) parsed.criteria.push({ label: 'vitality', effectIds: ['7d'], operator: 'nearest', value: Number(vitality[1]) });
        const damage = hint.match(/\b(?:dommages?|damages?)\s*[:=]?\s*(\d+)\b/i) || hint.match(/\b(\d+)\s*(?:dommages?|damages?)\b/i);
        if (damage) {
            const value = Number(damage[1] || damage[2]);
            parsed.criteria.push({ label: 'damage', effectIds: ['79'], operator: 'eq', value, semanticMapping: 'catalog_verified' });
        }
        return parsed;
    }

    function normalizeInventoryCriteria(criteria) {
        if (criteria === undefined) return { criteria: [] };
        if (!Array.isArray(criteria)) return { error: 'criteria must be an array.' };
        const normalized = [];
        for (const criterion of criteria) {
            const inputIds = Array.isArray(criterion?.effectIds) ? criterion.effectIds : [criterion?.effectId];
            if (!inputIds.length || inputIds.some(value => normalizeEffectId(value) === null)) return { error: 'Each criterion requires effectId or effectIds.' };
            const effectIds = [...new Set(inputIds.map(normalizeEffectId))];
            const operator = criterion.operator || 'eq';
            if (!['eq', 'gte', 'lte', 'range', 'nearest'].includes(operator)) return { error: `Unsupported inventory criterion operator: ${operator}` };
            const entry = {
                label: typeof criterion.label === 'string' ? criterion.label : null, effectIds, operator,
                semanticMapping: effectIds.length > 1 ? 'unresolved' : (VERIFIED_EFFECTS[effectIds[0]] ? 'catalog_verified' : 'unresolved')
            };
            if (operator === 'range') {
                entry.min = safeInteger(criterion.min); entry.max = safeInteger(criterion.max);
                if (entry.min === null || entry.max === null || entry.min > entry.max) return { error: 'range criteria require valid min/max values.' };
            } else {
                entry.value = safeInteger(criterion.value);
                if (entry.value === null) return { error: `${operator} criteria require an integer value.` };
            }
            normalized.push(entry);
        }
        return { criteria: normalized };
    }

    function evaluateInventoryCriterion(values, criterion) {
        const observed = criterion.effectIds.filter(effectId => values[effectId] !== undefined)
            .map(effectId => ({ effectId: `0x${effectId}`, value: values[effectId] }));
        const isMatch = value => {
            if (criterion.operator === 'nearest') return true;
            if (criterion.operator === 'eq') return value === criterion.value;
            if (criterion.operator === 'gte') return value >= criterion.value;
            if (criterion.operator === 'lte') return value <= criterion.value;
            return value >= criterion.min && value <= criterion.max;
        };
        const matching = observed.filter(entry => isMatch(entry.value));
        let distance = null;
        if (criterion.value !== undefined && observed.length) distance = Math.min(...observed.map(entry => Math.abs(entry.value - criterion.value)));
        else if (criterion.operator === 'range' && observed.length) distance = Math.min(...observed.map(entry => entry.value < criterion.min ? criterion.min - entry.value : entry.value > criterion.max ? entry.value - criterion.max : 0));
        return {
            label: criterion.label, effectIds: criterion.effectIds.map(id => `0x${id}`), operator: criterion.operator,
            requested: criterion.operator === 'range' ? { min: criterion.min, max: criterion.max } : criterion.value,
            observed, matchedEffectIds: matching.map(entry => entry.effectId), matched: criterion.operator === 'nearest' ? observed.length > 0 : matching.length > 0,
            distance, semanticMapping: criterion.semanticMapping
        };
    }

    function queryInventory(request) {
        refreshInventory();
        if (state.inventory.stale) return commandResult('query_items', 'blocked', { reason: 'Fresh authoritative Retro inventory is required.' });
        const hint = parseInventoryHint(request.hint);
        const templateId = safeInteger(request.templateId ?? hint.templateId);
        const templateIds = request.templateIds === undefined ? null : request.templateIds.map(safeInteger);
        if (templateIds && templateIds.some(id => id === null || id < 0)) return invalid('query_items', 'templateIds must contain non-negative template IDs.');
        const typeId = safeInteger(request.typeId);
        if (typeId !== null && !MAPPED_ITEMS_TYPES[typeId]) return invalid('query_items', 'typeId must be a supported inventory item.type ID, not an interactive type.');
        if (request.typeId !== undefined && typeId === null) return invalid('query_items', 'typeId must be an integer inventory item.type ID.');
        const nameContains = typeof request.nameContains === 'string' ? request.nameContains.toLowerCase() : hint.nameContains;
        const suppliedCriteria = normalizeInventoryCriteria(request.criteria);
        if (suppliedCriteria.error) return invalid('query_items', suppliedCriteria.error);
        const criteria = [...hint.criteria, ...suppliedCriteria.criteria];
        const limit = safeInteger(request.limit ?? 20);
        if (limit === null || limit < 1 || limit > 100) return invalid('query_items', 'limit must be between 1 and 100.');

        const baseItems = state.inventory.items.filter(item => item.quantity > 0 &&
            (templateId === null || item.templateId === templateId) &&
            (!templateIds || templateIds.includes(item.templateId)) &&
            (typeId === null || item.type === typeId) &&
            (!nameContains || (item.name
                ? item.name.toLowerCase().includes(nameContains)
                : hint.templateId !== null && item.templateId === hint.templateId)));
        const candidates = baseItems.map(item => {
            const results = criteria.map(criterion => evaluateInventoryCriterion(parseCurrentStats(item.stats), criterion));
            const satisfied = results.filter(result => result.matched).length;
            const exactMatches = results.filter(result => result.operator === 'eq' && result.matched).length;
            const distance = results.reduce((sum, result) => sum + (result.distance ?? 0), 0);
            const templateItems = itemsForTemplate(item.templateId);
            return {
                uid: item.uid, templateId: item.templateId, typeId: item.type, typeName: MAPPED_ITEMS_TYPES[item.type] || null,
                name: item.name, quantity: item.quantity, position: item.position, stats: item.stats,
                instanceIndex: templateItems.findIndex(candidate => candidate.uid === item.uid),
                criteria: results, score: { satisfied, exactMatches, distance }
            };
        });
        candidates.sort((a, b) => b.score.satisfied - a.score.satisfied || b.score.exactMatches - a.score.exactMatches || a.score.distance - b.score.distance || a.uid - b.uid);
        const matches = candidates.filter(item => item.criteria.every(result => result.matched));
        const shown = candidates.slice(0, limit);
        const best = matches[0] || shown[0] || null;
        const second = matches[1];
        const ambiguousBest = !!(best && second && best.score.satisfied === second.score.satisfied &&
            best.score.exactMatches === second.score.exactMatches && best.score.distance === second.score.distance);
        return commandResult('query_items', matches.length ? 'matches' : (shown.length ? 'no_exact_match' : 'no_matches'), {
            filters: { templateId, templateIds, typeId, nameContains, hint: request.hint || null },
            criteria, candidateCount: candidates.length, matchCount: matches.length,
            items: shown, bestCandidate: best,
            nextAction: best && matches.length && !ambiguousBest && best.typeId === EXAMPLE_BELT_TYPE
                ? { operation: 'set_target', templateId: best.templateId, instanceIndex: best.instanceIndex }
                : null,
            ambiguity: criteria.some(criterion => criterion.semanticMapping === 'unresolved') ? 'Some effect IDs have unresolved names; returned values stay identified by raw effect ID.' : null
        });
    }

    function planResult() {
        refreshInventory();
        if (state.inventory.stale) return { status: 'blocked', reason: 'Fresh Retro inventory snapshot required.' };
        const targetItem = selectedTargetItem();
        if (!targetItem) {
            return {
                status: 'needs_item_selection',
                candidateCount: itemsForTemplate(state.target.templateId).length,
                nextAction: `set_target with templateId ${state.target.templateId} and an instanceIndex, then plan again.`
            };
        }
        const effects = effectPlans(targetItem);
        const eligible = effects.filter(effect => effect.status === 'below_target' && effect.nextRune);
        eligible.sort((a, b) => ((b.goal - b.current) / Math.max(1, b.max)) - ((a.goal - a.current) / Math.max(1, a.max)));
        const blockers = effects.filter(effect => effect.status === 'unresolved');
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? 100;
        let nextAction = null;
        if (eligible.length) {
            const effect = eligible[0];
            const hasRune = effect.nextRune.available > 0;
            nextAction = {
                command: hasRune ? 'put_rune' : 'buy_runes', templateId: effect.nextRune.templateId,
                effectId: effect.effectId, effectName: effect.name, quantity: 1,
                reason: hasRune
                    ? `Use one held ${effect.nextRune.name} that stays within this item's natural maximum; replan from the server result.`
                    : `No ${effect.nextRune.name} is held; restock one under the hard ${MAX_RUNE_UNIT_PRICE}-kamas unit cap and the active Explore Budget.`
            };
        } else if (blockers.length) {
            nextAction = { command: 'set_target', reason: 'Confirm unresolved Retro effect names before recommending runes.' };
        } else if (effects.some(effect => effect.status === 'no_legal_increment')) {
            nextAction = { command: 'status', reason: 'No verified rune increment can improve the remaining effect without exceeding its natural item maximum.' };
        } else {
            nextAction = { command: 'status', reason: `All confirmed target effects meet the ${targetPercentOfMax}% catalog maximum target.` };
        }
        return {
            status: blockers.length ? 'partial' : 'ready',
            targetItem: { templateId: targetItem.templateId, uid: targetItem.uid, name: state.target.name, type: state.target.type },
            targetPercentOfMax,
            effects,
            unresolvedEffectIds: blockers.map(effect => effect.effectId),
            nextAction,
            writeAuthorization: nextAction.command === 'buy_runes' ? routeStatus('buy_rune') :
                ['put_rune', 'put_item', 'remove_item', 'fuse_once', 'close', 'open_belt'].includes(nextAction.command)
                    ? routeStatus(nextAction.command) : null
        };
    }

    function commandResult(operation, status, fields = {}) {
        return { controller: 'retro-smithmagic', operation, status, ...fields };
    }

    function invalid(operation, reason) { return commandResult(operation, 'invalid_command', { reason }); }

    function validateQuantity(request) {
        const quantity = safeInteger(request.quantity ?? 1);
        if (quantity === null || quantity < 1) return { error: 'quantity must be a positive safe integer.' };
        if (quantity > 1 && request.operation === 'fuse_once') return { error: 'fuse_once is strictly one attempt; batching is disabled.' };
        return { quantity };
    }

    function chooseTargetItem(request, operation) {
        const templateId = safeInteger(request.templateId ?? state.target.templateId);
        if (templateId === null || templateId < 0) return { result: invalid(operation, 'templateId must be a non-negative integer.') };
        let definition;
        if (templateId === EXAMPLE_BELT_TEMPLATE_ID && request.itemDefinition === undefined) {
            definition = { id: EXAMPLE_BELT_TEMPLATE_ID, name: EXAMPLE_BELT_NAME, type: EXAMPLE_BELT_TYPE, statsTemplate: EXAMPLE_BELT_STATS_TEMPLATE };
        } else {
            definition = request.itemDefinition;
        }
        if (!definition || safeInteger(definition.id) !== templateId || typeof definition.name !== 'string' ||
            safeInteger(definition.type) === null || typeof definition.statsTemplate !== 'string' || !definition.statsTemplate) {
            return { result: invalid(operation, 'Supply this item’s current organizer-dofus_get_retro_item definition (id, name, type, statsTemplate).') };
        }
        const itemType = safeInteger(definition.type);
        if (!MAPPED_ITEMS_TYPES[itemType]) {
            return { result: invalid(operation, `Catalog item.type ${itemType} is not in the supported inventory item type map.`) };
        }
        if (itemType !== EXAMPLE_BELT_TYPE) {
            return { result: invalid(operation, 'This controller currently supports belt/ceinture FM only (inventory item.type 10).') };
        }
        if (operation === 'open_belt' && safeInteger(definition.type) !== EXAMPLE_BELT_TYPE) {
            return { result: invalid(operation, 'open_belt only accepts catalog item type 10 (belt).') };
        }
        const templateEffects = parseTemplate(definition.statsTemplate);
        if (!templateEffects.length) return { result: invalid(operation, 'The catalog statsTemplate did not contain parseable effect ranges.') };
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? state.target.targetPercentOfMax ?? 100);
        if (![90, 100].includes(targetPercentOfMax)) return { result: invalid(operation, 'targetPercentOfMax must be 90 or 100.') };
        state.target = {
            templateId, name: definition.name, type: itemType, category: MAPPED_ITEMS_TYPES[itemType], statsTemplate: definition.statsTemplate,
            targetPercentOfMax,
            instanceIndex: null, effectIds: templateEffects.map(effect => effect.effectId)
        };
        state.selectedItemUid = null;
        state.replacementWatch = null;
        const candidates = itemsForTemplate(templateId);
        if (state.inventory.stale) return { result: commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required.' }) };
        if (!candidates.length) return { result: commandResult(operation, 'inventory_depleted', { templateId }) };
        const index = request.instanceIndex === undefined ? (candidates.length === 1 ? 0 : null) : safeInteger(request.instanceIndex);
        if (index === null) return { result: commandResult(operation, 'ambiguous_item', { templateId, candidateCount: candidates.length, candidates: candidates.map((item, instanceIndex) => ({ instanceIndex, uid: item.uid, stats: item.stats })) }) };
        const targetItem = resolveCurrentItem(templateId, index);
        if (!targetItem) return { result: invalid(operation, 'instanceIndex does not identify a current item instance.') };
        state.target.instanceIndex = index;
        state.selectedItemUid = targetItem.uid;
        return { targetItem };
    }

    function normalizeRequestedEffects(values) {
        if (values === undefined) return { effectIds: targetTemplateEffects().map(effect => effect.effectId) };
        if (!Array.isArray(values) || values.some(value => normalizeEffectId(value) === null)) return { error: 'effectIds must be an array of numeric or hexadecimal effect IDs.' };
        const effectIds = [...new Set(values.map(normalizeEffectId))];
        if (effectIds.length === 0) return { error: 'effectIds must include at least one effect.' };
        return { effectIds };
    }

    async function sendMapped(operation, request, expectedItemMovement = null) {
        if (operation === 'buy_rune') {
            const templateId = safeInteger(request.templateId), quantity = safeInteger(request.quantity), price = safeInteger(request.price);
            const cap = safeInteger(request.maxUnitPrice ?? (MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE));
            if (!RUNE_CATALOG[templateId]) return invalid(operation, 'buy_rune requires a currently mapped rune template ID.');
            if (quantity !== 1) return invalid(operation, 'buy_rune is issued one unit at a time; BuyRunes repeats only after each confirmed purchase.');
            if (cap !== null && cap > MAX_RUNE_UNIT_PRICE) {
                return commandResult(operation, 'hard_price_cap_exceeded', { templateId, maxUnitPrice: cap, hardMaxUnitPrice: MAX_RUNE_UNIT_PRICE, reason: 'The hard per-unit rune cap cannot be raised.' });
            }
            if (cap === null || cap < 1) return commandResult(operation, 'needs_price_cap', { templateId, reason: 'A positive per-unit maxUnitPrice is required.' });
            if (price === null || price < 1 || price > cap) {
                return commandResult(operation, 'price_cap_exceeded', { templateId, price, maxUnitPrice: cap, reason: 'The selected one-unit offer is above the configured cap; no buy packet was sent.' });
            }
        }
        const authorization = routeStatus(operation);
        const resolvedItem = expectedItemMovement ? { templateId: expectedItemMovement.templateId, uid: expectedItemMovement.uid, quantity: expectedItemMovement.quantity } : null;
        if (!authorization.allowed) return commandResult(operation, 'blocked', { ...(resolvedItem ? { resolvedItem } : {}), blocker: authorization });
        if (operation === 'fuse_once') {
            const window = state.runeFuseWindow;
            if (!window || window.quantity !== 1 || !RUNE_CATALOG[window.templateId]) {
                return commandResult(operation, 'blocked', { reason: 'A fresh server-confirmed single-rune placement is required before fusion.' });
            }
            const exchangedRune = state.exchangeItems[String(window.uid)];
            if (!state.exchangeOpen || exchangedRune?.templateId !== window.templateId || exchangedRune.quantity !== 1) {
                return commandResult(operation, 'blocked', { reason: 'The acknowledged rune is not confirmed as a single rune in the open smithmagic exchange.' });
            }
            const waitMs = Math.max(0, window.notBefore - Date.now());
            const deadline = safeInteger(request.deadline);
            if (deadline !== null && Date.now() + waitMs >= deadline) {
                return commandResult(operation, 'total_timeout', { reason: 'The randomized rune-settle delay would exceed this optimization batch deadline.' });
            }
            if (waitMs) await delay(waitMs);
            const elapsedMs = Date.now() - window.acknowledgedAt;
            if (state.runeFuseWindow !== window || elapsedMs < RUNE_FUSE_DELAY_MIN_MS || elapsedMs > RUNE_FUSE_DELAY_MAX_MS ||
                !state.exchangeOpen || state.exchangeItems[String(window.uid)]?.quantity !== 1) {
                return commandResult(operation, 'blocked', { reason: `Rune-to-fuse delay/state was not valid (${elapsedMs} ms); re-place one rune before fusion.` });
            }
            state.lastRuneFuseDelayMs = elapsedMs;
            state.runeFuseWindow = null;
        }
        const mappedFields = authorization.sendSpec.fields;
        const fields = {};
        if (expectedItemMovement) {
            if (typeof mappedFields.sign !== 'string' || typeof mappedFields.uid !== 'string' || typeof mappedFields.quantity !== 'string') {
                return commandResult(operation, 'blocked', { ...(resolvedItem ? { resolvedItem } : {}), blocker: { reason: 'The installed Smithmagic field mapping does not define sign, UID and quantity fields.' } });
            }
            fields[mappedFields.sign] = expectedItemMovement.sign;
            fields[mappedFields.uid] = expectedItemMovement.uid;
            fields[mappedFields.quantity] = expectedItemMovement.quantity;
        } else if (operation === 'open_belt') {
            Object.assign(fields, authorization.sendSpec.fixedFields || {});
            for (const [requestField, messageField] of Object.entries(mappedFields)) {
                const value = safeInteger(request[requestField]);
                if (value === null || value < 0) {
                    return commandResult(operation, 'invalid_command', { blocker: { reason: `${requestField} must be a non-negative integer from the current map interaction.` } });
                }
                fields[messageField] = value;
            }
        } else if (['open_market', 'market_type_list', 'market_items_list', 'market_average_price', 'buy_rune'].includes(operation)) {
            Object.assign(fields, authorization.sendSpec.fixedFields || {});
            for (const [requestField, messageField] of Object.entries(mappedFields)) {
                const value = safeInteger(request[requestField]);
                const allowMinusOneTarget = operation === 'open_market' && requestField === 'targetId' && value === -1;
                if (value === null || (value < 0 && !allowMinusOneTarget)) {
                    return commandResult(operation, 'invalid_command', { blocker: { reason: `${requestField} must be a valid non-negative integer for this mapped market request.` } });
                }
                fields[messageField] = value;
            }
        } else if (Object.keys(mappedFields).length > 0) {
            return commandResult(operation, 'blocked', { ...(resolvedItem ? { resolvedItem } : {}), blocker: { reason: 'This command has mapped fields with no confirmed value source.' } });
        }
        const mappingInfo = getMappingInfo();
        const currentHandler = mappingInfo.mappings?.handlers?.[authorization.route];
        const ackRoute = operation === 'fuse_once' ? ROUTES.fuseAck :
            operation === 'close' ? ROUTES.closeAck :
                ['open_belt', 'open_market'].includes(operation) ? ROUTES.openAck :
                    operation === 'market_type_list' ? ROUTES.marketTypeList :
                        operation === 'market_items_list' ? ROUTES.marketItemsList :
                            operation === 'market_average_price' ? ROUTES.marketAveragePrice :
                                operation === 'buy_rune' ? ROUTES.marketItemsMovement : ROUTES.moveAck;
        if (operation === 'fuse_once') {
            state.lastUidReplacement = null;
            state.replacementWatch = null;
        }
        const before = operation === 'fuse_once' ? currentFusionSnapshot() :
            operation === 'buy_rune' ? {
                inventoryRevision: state.inventory.revision,
                quantity: itemsForTemplate(safeInteger(request.templateId)).reduce((sum, item) => sum + item.quantity, 0),
                kamas: refreshKamas()
            } : null;
        const pending = {
            operation, route: authorization.route, message: authorization.message, ackRoute, before, expectedItemMovement,
            expectedPurchase: operation === 'buy_rune' ? {
                templateId: safeInteger(request.templateId), listingUid: safeInteger(request.listingUid),
                quantity: safeInteger(request.quantity), price: safeInteger(request.price)
            } : null,
            marketMapId: operation === 'open_market' ? safeInteger(request.marketMapId) : null,
            marketServerAckAt: null, sentAt: Date.now(), acknowledgedAt: null, outcome: null
        };
        state.pending = pending;
        try {
            // Net.send is used only for an exact active mapped message whose
            // structured send authorization and encoder were checked above.
            await Net.send(currentHandler.message, { ...fields, message: currentHandler.message, _prefix: authorization.sendSpec.prefix });
            pending.sent = true;
            return commandResult(operation, 'awaiting_server_ack', { route: authorization.route, message: currentHandler.message });
        } catch (error) {
            state.pending = null;
            return commandResult(operation, 'send_rejected', { route: authorization.route, reason: String(error?.message || error) });
        }
    }

    async function handleRequest(request) {
        const operation = request?.operation;
        const allowed = ['status', 'query_items', 'open_belt', 'set_target', 'put_item', 'put_rune', 'remove_item', 'fuse_once', 'close', 'plan', 'optimize_to_90', 'optimize_to_max', 'start_strategy', 'strategy_result', 'buy_runes', 'begin_explore_budget', 'end_explore_budget'];
        if (!allowed.includes(operation)) return invalid(operation || null, `Supported operations: ${allowed.join(', ')}`);
        refreshInventory();

        if (operation === 'status') return getStatus();
        if (operation === 'query_items') return queryInventory(request);
        if (operation === 'plan') return commandResult(operation, 'complete', { plan: planResult() });
        if (operation === 'start_strategy') return startStrategy(request);
        if (operation === 'strategy_result') return strategyResult();
        if (operation === 'optimize_to_90') return optimizeTo90(request);
        if (operation === 'optimize_to_max') return optimizeToMax(request);
        if (operation === 'buy_runes') return BuyRunes(request.type, request.quantity ?? request.qty, request);
        if (operation === 'begin_explore_budget') return beginExploreBudget(request);
        if (operation === 'end_explore_budget') return endExploreBudget();
        if (optimizationRunning || buyRunesRunning) return commandResult(operation, 'blocked', { reason: 'An FM optimizer or rune-buy operation is active; wait for its confirmed result before issuing another write.' });
        if (state.pending) return commandResult(operation, 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });

        if (operation === 'set_target') {
            const picked = chooseTargetItem(request, operation);
            if (picked.result) return picked.result;
            const effects = normalizeRequestedEffects(request.effectIds);
            if (effects.error) return invalid(operation, effects.error);
            state.target.effectIds = effects.effectIds;
            return commandResult(operation, 'target_set', {
                targetItem: { templateId: picked.targetItem.templateId, uid: picked.targetItem.uid, name: state.target.name, type: state.target.type, instanceIndex: state.target.instanceIndex },
                targetPercentOfMax: state.target.targetPercentOfMax,
                effects: effectPlans(picked.targetItem)
            });
        }

        if (operation === 'open_belt') {
            const picked = chooseTargetItem(request, operation);
            if (picked.result) return picked.result;
            const targetItem = { templateId: picked.targetItem.templateId, uid: picked.targetItem.uid, name: state.target.name, type: state.target.type, instanceIndex: state.target.instanceIndex };
            if (state.marketOpen) return commandResult(operation, 'blocked', { targetItem, reason: 'Close the rune market exchange before opening smithmagic.' });
            if (state.exchangeOpen) return commandResult(operation, 'already_open', { targetItem, acknowledgementObserved: true });
            const authorization = routeStatus(operation);
            if (!authorization.allowed) return commandResult(operation, 'blocked', { targetItem, blocker: authorization });
            if (safeInteger(request.interactiveElementId) === null || safeInteger(request.interactiveElementId) < 0) {
                return commandResult(operation, 'needs_interactive_element', {
                    targetItem, blocker: 'Supply the current map interactiveElementId observed for the belt/boots smithmagic tool.'
                });
            }
            const result = await sendMapped(operation, request);
            return { ...result, ...(result.targetItem ? {} : { targetItem }) };
        }

        if (operation === 'fuse_once' && (request.count !== undefined && request.count !== 1)) {
            return invalid(operation, 'fuse_once accepts exactly one attempt; automatic batching and retries are disabled.');
        }
        const qty = validateQuantity(request);
        if (qty.error) return invalid(operation, qty.error);

        if (operation === 'put_item') {
            if (state.inventory.stale) return commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required.' });
            const targetItem = selectedTargetItem();
            if (!targetItem) return commandResult(operation, 'needs_item_selection', { reason: 'Select a current target item by template ID and instanceIndex first.' });
            if (targetItem.quantity < qty.quantity) return commandResult(operation, 'inventory_depleted', { templateId: targetItem.templateId, uid: targetItem.uid, available: targetItem.quantity, requested: qty.quantity });
            if (!state.exchangeOpen) return commandResult(operation, 'blocked', {
                resolvedItem: { templateId: targetItem.templateId, uid: targetItem.uid, quantity: qty.quantity },
                reason: 'No server-confirmed smithmagic exchange is open.', sendAuthorization: routeStatus(operation)
            });
            return sendMapped(operation, request, { sign: '+', uid: targetItem.uid, templateId: state.target.templateId, quantity: qty.quantity });
        }

        if (operation === 'put_rune') {
            const templateId = safeInteger(request.templateId);
            if (templateId === null) return invalid(operation, 'Supply a rune templateId from the current inventory.');
            if (UNRESOLVED_RUNE_TEMPLATES[templateId]) return commandResult(operation, 'blocked', { templateId, reason: UNRESOLVED_RUNE_TEMPLATES[templateId] });
            if (!RUNE_CATALOG[templateId]) return invalid(operation, 'Supply a rune templateId with a verified Retro catalog effect.');
            const available = itemsForTemplate(templateId);
            const total = available.reduce((sum, item) => sum + item.quantity, 0);
            if (state.inventory.stale) return commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required.' });
            if (total < qty.quantity) return commandResult(operation, 'inventory_depleted', { templateId, available: total, requested: qty.quantity });
            const rune = available.find(item => item.quantity >= qty.quantity);
            if (!rune) return commandResult(operation, 'quantity_split_required', {
                templateId, requested: qty.quantity,
                stacks: available.map(item => ({ uid: item.uid, quantity: item.quantity }))
            });
            if (!state.exchangeOpen) return commandResult(operation, 'blocked', {
                resolvedItem: { templateId, uid: rune.uid, quantity: qty.quantity },
                reason: 'No server-confirmed smithmagic exchange is open.', sendAuthorization: routeStatus(operation)
            });
            if (!selectedTargetItem()) return commandResult(operation, 'needs_item_selection', { reason: 'Select a current target item before adding a rune.' });
            return sendMapped(operation, request, { sign: '+', uid: rune.uid, templateId, quantity: qty.quantity });
        }

        if (operation === 'remove_item') {
            const templateId = safeInteger(request.templateId);
            if (templateId === null) return invalid(operation, 'remove_item requires a templateId; stale item UIDs are not accepted.');
            if (state.inventory.stale) return commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required.' });
            const current = itemsForTemplate(templateId);
            if (!current.length) return commandResult(operation, 'inventory_depleted', { templateId, available: 0 });
            const exchanged = current.map(item => ({ item, exchangeQuantity: state.exchangeItems[String(item.uid)]?.templateId === templateId ? state.exchangeItems[String(item.uid)].quantity : 0 }))
                .filter(entry => entry.exchangeQuantity > 0);
            if (!exchanged.length) return commandResult(operation, 'not_in_exchange', { templateId });
            const total = exchanged.reduce((sum, entry) => sum + entry.exchangeQuantity, 0);
            if (total < qty.quantity) return commandResult(operation, 'inventory_depleted', { templateId, available: total, requested: qty.quantity, location: 'smithmagic_exchange' });
            const selected = exchanged.find(entry => entry.exchangeQuantity >= qty.quantity);
            if (!selected) return commandResult(operation, 'quantity_split_required', {
                templateId, requested: qty.quantity,
                stacks: exchanged.map(entry => ({ uid: entry.item.uid, quantity: entry.exchangeQuantity }))
            });
            const item = selected.item;
            if (!state.exchangeOpen) return commandResult(operation, 'blocked', {
                resolvedItem: { templateId, uid: item.uid, quantity: qty.quantity },
                reason: 'No server-confirmed smithmagic exchange is open.', sendAuthorization: routeStatus(operation)
            });
            return sendMapped(operation, request, { sign: '-', uid: item.uid, templateId, quantity: qty.quantity });
        }

        if (operation === 'fuse_once') {
            if (!state.exchangeOpen) return commandResult(operation, 'blocked', { blocker: { reason: 'No server-confirmed smithmagic exchange is open.' }, sendAuthorization: routeStatus(operation) });
            const targetItem = selectedTargetItem();
            const beltPlaced = targetItem && state.exchangeItems[String(targetItem.uid)]?.templateId === state.target.templateId;
            const runePlaced = Object.values(state.exchangeItems).some(item => RUNE_CATALOG[item.templateId]);
            if (!beltPlaced || !runePlaced) return commandResult(operation, 'blocked', { reason: 'Await server-confirmed target item and rune placement before fusing.', automaticRetries: false, batchCount: 1 });
            return sendMapped(operation, request);
        }

        if (operation === 'close') {
            if (!state.exchangeOpen && !state.marketOpen) return commandResult(operation, 'already_closed', { exchangeOpen: false, marketOpen: false });
            return sendMapped(operation, request);
        }

        // Retain the generic mapped sender as a final guarded path for future
        // versioned mappings, but no command reaches it without authorization.
        return sendMapped(operation, request);
    }

    function getStatus() {
        refreshInventory();
        const { mappings, protocolStatus, protocol } = getMappingInfo();
        const targetCandidates = itemsForTemplate(state.target.templateId);
        const selected = selectedTargetItem();
        const routeAuthorization = {};
        for (const operation of ['open_belt', 'put_item', 'put_rune', 'remove_item', 'fuse_once', 'close', 'open_market', 'market_type_list', 'market_items_list', 'market_average_price', 'buy_rune']) {
            routeAuthorization[operation] = routeStatus(operation);
        }
        const relevantTemplateIds = [...new Set([state.target.templateId, ...Object.keys(RUNE_CATALOG).map(Number), ...Object.keys(UNRESOLVED_RUNE_TEMPLATES).map(Number)])];
        const currentUidsByTemplateId = {};
        for (const templateId of relevantTemplateIds) {
            currentUidsByTemplateId[String(templateId)] = itemsForTemplate(templateId).map(item => ({ uid: item.uid, quantity: item.quantity, position: item.position }));
        }
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? 100;
        const templateEffects = targetTemplateEffects().map(effect => {
            const verified = VERIFIED_EFFECTS[effect.effectId];
            const targetEffectPresent = selected ? parseCurrentStats(selected.stats)[effect.effectId] !== undefined : null;
            return {
                effectId: `0x${effect.effectId}`,
                name: verified?.name || null,
                min: effect.min, max: effect.max,
                goal: Math.max(effect.min, Math.ceil(effect.max * targetPercentOfMax / 100)),
                mapping: verified ? (targetEffectPresent === false ? 'catalog_verified_default_zero' : 'catalog_verified') : 'unresolved',
                ...(verified && targetEffectPresent === false ? { note: 'This effect is part of the items.json template but absent from this instance; current instance value is zero.' } : {}),
                ...(effect.effectId === '79' ? { note: 'Damage maps to Rune Do. Live effect 0x70 is separate and is never aliased.' } : {})
            };
        });
        const unresolvedEffectIds = templateEffects.filter(effect => !['catalog_verified', 'catalog_verified_default_zero'].includes(effect.mapping)).map(effect => effect.effectId);
        return commandResult('status', 'ready', {
            game: Environment.GAME_ID === GAME_ID && Net.client?.type === 'world' ? 'dofus-retro-world' : 'blocked_wrong_runtime',
            connected: Net.client?.isAlive === true,
            inventoryItemTypeMap: MAPPED_ITEMS_TYPES,
            mapping: {
                verified: protocolStatus?.verified === true,
                revision: protocolStatus?.mappingVersion || mappings?._meta?.mappingRevision || null,
                rawOutgoingRoutes: Array.isArray(protocol.rawOutgoingRoutes) ? protocol.rawOutgoingRoutes.slice() : [],
                structuredOutgoingMessages: Array.isArray(protocol.structuredOutgoingMessages) ? protocol.structuredOutgoingMessages.slice() : []
            },
            inventory: {
                stale: state.inventory.stale,
                itemCount: state.inventory.items.length,
                revision: state.inventory.revision,
                kamas: refreshKamas(),
                targetTemplateId: state.target.templateId,
                targetCandidateCount: targetCandidates.length,
                currentUidsByTemplateId,
                runeQuantities: runeQuantities()
            },
            target: { ...state.target, selectedItem: selected ? { uid: selected.uid, templateId: selected.templateId, stats: selected.stats } : null },
            exchangeOpen: state.exchangeOpen,
            marketOpen: state.marketOpen,
            market: {
                mapId: state.marketMapId,
                typeId: state.marketTypeId,
                listedTemplateIds: state.marketTypeTemplates.slice(),
                itemListings: state.marketListings ? clone(state.marketListings) : null,
                averagePrice: state.marketAveragePrice ? clone(state.marketAveragePrice) : null,
                lastServerMovement: state.marketServerMovement ? clone(state.marketServerMovement) : null,
                lastPurchase: state.lastMarketPurchase ? clone(state.lastMarketPurchase) : null,
                hardMaxRuneUnitPrice: MAX_RUNE_UNIT_PRICE,
                maxUnitPriceByTemplateId: Object.fromEntries(Object.keys(RUNE_CATALOG).map(templateId => [templateId, MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE])),
                smithmagicMapId: state.smithMagicMapId,
                lastSmithmagicTool: state.lastSmithmagicTool ? clone(state.lastSmithmagicTool) : null,
                returnRoute: state.marketRoute ? clone(state.marketRoute) : null
            },
            optimizationRunning,
            buyRunesRunning,
            runeFuseDelay: state.runeFuseWindow ? {
                templateId: state.runeFuseWindow.templateId,
                quantity: state.runeFuseWindow.quantity,
                sampledDelayMs: state.runeFuseWindow.delayMs,
                elapsedMs: Date.now() - state.runeFuseWindow.acknowledgedAt,
                remainingMs: Math.max(0, state.runeFuseWindow.notBefore - Date.now())
            } : null,
            lastRuneFuseDelayMs: state.lastRuneFuseDelayMs,
            exploreBudget: exploreBudgetView(),
            exchangeItems: Object.values(state.exchangeItems),
            routeAuthorization,
            catalog: {
                itemTemplateId: state.target.templateId, itemName: state.target.name, itemType: state.target.type, statsTemplate: state.target.statsTemplate, effects: templateEffects, unresolvedEffectIds,
                unresolvedRunes: Object.entries(UNRESOLVED_RUNE_TEMPLATES).map(([templateId, reason]) => ({ templateId: Number(templateId), reason }))
            },
            pending: state.pending ? clone(state.pending) : null,
            lastAcknowledgement: state.lastAcknowledgement ? clone(state.lastAcknowledgement) : null,
            lastOutcome: state.lastOutcome ? clone(state.lastOutcome) : null,
            lastCraftPacket: state.lastCraftPacket ? clone(state.lastCraftPacket) : null,
            lastUidReplacement: state.lastUidReplacement ? clone(state.lastUidReplacement) : null,
            lastEvidence: state.lastEvidence ? clone(state.lastEvidence) : null,
            lastOptimization: state.lastOptimization ? clone(state.lastOptimization) : null,
            lastBuyRunes: state.lastBuyRunes ? clone(state.lastBuyRunes) : null,
            recentHistory: state.history.slice(-10)
        });
    }

    Agent.onRequest(handleRequest);
    Cache.set('retro_fm_controller', { version: 1, startedAt: Date.now(), inventoryStale: state.inventory.stale });
    Debug.info('Retro Smithmagic controller ready; writes remain guarded by active versioned mapping authorization.');
})();
